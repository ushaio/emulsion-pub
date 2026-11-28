package articles

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"
)

// Store 是文章工作区。所有文章目录都挂在它的根目录下。
//
// Store 自身无状态缓存：文章目录是唯一真相，任何一次读取都直接落盘，
// 所以外部（同步盘、文件管理器、另一个版本的客户端）对目录的改动不会
// 被陈旧缓存挡住。
type Store struct {
	root string
	// rootMu 只保护 root 本身：迁移工作区时根目录会整体换掉，而读取路径的
	// 调用方（列表、预览、目录定位）大多不持有 mu，字串头被换到一半会读到坏指针。
	rootMu sync.RWMutex
	mu     sync.Mutex
}

// Entry 是列出文章时用的轻量索引项（只读 article.json）。
type Entry struct {
	Key  string
	Dir  string
	Meta Meta
}

// New 创建指向 root 的文章工作区。
func New(root string) *Store {
	return &Store{root: filepath.Clean(root)}
}

// Root 返回工作区根目录。
func (s *Store) Root() string {
	if s == nil {
		return ""
	}
	return s.baseDir()
}

// baseDir 在锁下读工作区根目录（迁移会换掉它）。
func (s *Store) baseDir() string {
	s.rootMu.RLock()
	defer s.rootMu.RUnlock()
	return s.root
}

// DirFor 返回某个草稿键对应的文章目录（不保证存在）。
func (s *Store) DirFor(key string) string {
	return filepath.Join(s.baseDir(), DirNameFor(key))
}

// DirOf 返回文章目录的绝对路径；文章不存在时返回空串。
func (s *Store) DirOf(key string) string {
	if s == nil || strings.TrimSpace(key) == "" {
		return ""
	}
	dir := s.findDir(strings.TrimSpace(key))
	if _, err := os.Stat(filepath.Join(dir, MetaFileName)); err != nil {
		return ""
	}
	return dir
}

// Exists 报告某个草稿键是否已经有文章目录。
func (s *Store) Exists(key string) bool {
	return s.DirOf(key) != ""
}

// Load 读取一篇文章；不存在时返回 (nil, nil)。
func (s *Store) Load(key string) (*Article, error) {
	if s == nil {
		return nil, errors.New("article store is not initialized")
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, errors.New("draft key is required")
	}
	dir := s.findDir(key)
	if _, err := os.Stat(filepath.Join(dir, MetaFileName)); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("read article directory: %w", err)
	}
	return s.loadDir(dir)
}

func (s *Store) loadDir(dir string) (*Article, error) {
	meta, err := readMeta(dir)
	if err != nil {
		return nil, err
	}
	links, err := readLinks(dir)
	if err != nil {
		return nil, err
	}
	return &Article{Meta: meta, Links: links, Dir: dir}, nil
}

func readMeta(dir string) (Meta, error) {
	data, err := os.ReadFile(filepath.Join(dir, MetaFileName))
	if err != nil {
		return Meta{}, fmt.Errorf("read %s: %w", MetaFileName, err)
	}
	var meta Meta
	if err := json.Unmarshal(data, &meta); err != nil {
		return Meta{}, fmt.Errorf("parse %s: %w", MetaFileName, err)
	}
	return meta, nil
}

func readLinks(dir string) ([]Link, error) {
	data, err := os.ReadFile(filepath.Join(dir, LinksFileName))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("read %s: %w", LinksFileName, err)
	}
	var file LinksFile
	if err := json.Unmarshal(data, &file); err != nil {
		return nil, fmt.Errorf("parse %s: %w", LinksFileName, err)
	}
	return file.Items, nil
}

// Save 合并一份草稿 JSON 并落盘，返回合并后的文章。
//
// 正文写 content/，本地素材字节写 assets/，其余字段进 article.json，
// 素材关联进 links.json —— 一次保存写清楚「哪份文件是内容、哪份是关系」。
func (s *Store) Save(key string, payload map[string]json.RawMessage) (*Article, error) {
	if s == nil {
		return nil, errors.New("article store is not initialized")
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, errors.New("draft key is required")
	}

	action, err := parseWritingAction(payload)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	dir := s.findDir(key)
	article, err := s.loadDir(dir)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		article = &Article{}
	}
	// 合并前的元数据：用来判断这次保存到底改没改东西（见 writeMetaIfChanged）。
	previousMeta := article.Meta
	previousLinks := append([]Link(nil), article.Links...)
	article.Meta.Key = key
	article.Dir = dir
	if article.Meta.EditorType == "" {
		article.Meta.EditorType = "tiptap"
	}

	linksChanged, err := article.MergePayload(payload, dir)
	if err != nil {
		return nil, err
	}
	if article.Meta.Key != key {
		return nil, errors.New("article key mismatch")
	}

	if linksChanged || len(article.Links) > 0 {
		if err := s.writeLinks(article); err != nil {
			return nil, err
		}
	}
	article.recordWriting(previousMeta, previousLinks, action, nowMS())
	if err := s.writeMetaIfChanged(article, previousMeta); err != nil {
		return nil, err
	}
	// 关联关系是「assets/ 里哪些文件还有用」的唯一依据：用户从正文里删掉一张图后
	// 保存，这份文件就该消失，否则工作区会越积越多用不到的原图。
	s.sweepUnreferencedAssets(article, linksChanged || len(article.Links) > 0)
	return article, nil
}

// assetSweepGrace 是素材写入后多久才允许被当作孤儿清扫的时间窗。
//
// 保存顺序是「先把字节写进 assets/，再保存引用它的草稿」，两次调用之间
// （以及并发的自动保存之间）存在短暂的不一致窗口：刚刚写下的文件绝不能被
// 当成孤儿删掉。超过这个窗口还没被任何一份 links.json 引用，才是真的没人要。
const assetSweepGrace = 10 * time.Minute

// sweepUnreferencedAssets 删掉 assets/ 里不再被关联引用的文件（尽力而为，不影响保存结果）。
//
// authoritative 为假表示当前内存里的关联列表不权威（例如这篇文章还没有 links.json），
// 此时一概不动磁盘，避免把刚导入还没落关联的素材删掉。
func (s *Store) sweepUnreferencedAssets(article *Article, authoritative bool) {
	if !authoritative {
		return
	}
	assets := filepath.Join(article.Dir, AssetsDirName)
	items, err := os.ReadDir(assets)
	if err != nil {
		return
	}
	referenced := make(map[string]struct{}, len(article.Links))
	for _, link := range article.Links {
		if name := strings.TrimSpace(link.LocalName); name != "" {
			referenced[name] = struct{}{}
		}
	}
	deadline := time.Now().Add(-assetSweepGrace)
	for _, item := range items {
		if item.IsDir() {
			continue
		}
		if _, ok := referenced[item.Name()]; ok {
			continue
		}
		info, err := item.Info()
		if err != nil || info.ModTime().After(deadline) {
			continue
		}
		_ = os.Remove(filepath.Join(assets, item.Name()))
	}
}

// writeMetaIfChanged 只在 article.json 的内容真的变了时才重写它。
//
// 自动保存每 2 秒跑一次，而绝大多数请求只改了正文（或者什么都没改）：照旧重写
// article.json 会让同步盘、备份工具和文件监视器跟着一直动。前端每次都会带一个
// 新的 savedAt、合并时也会刷新 updatedAt，所以这两个时间戳要排除在比较之外 ——
// 内容连同正文都没变，就不该假装「刚存过」，磁盘上的时间戳保持不动。
//
// 正文文件的字节是否变化由 writeArticleFile 逐字节比对后报上来（bodyChanged），
// 所以「只改了正文」的保存仍会推进 updatedAt，草稿在列表里的位置不会失灵。
func (s *Store) writeMetaIfChanged(article *Article, previous Meta) error {
	current := article.Meta
	current.UpdatedAt = previous.UpdatedAt
	current.SavedAt = previous.SavedAt
	if article.bodyChanged || !reflect.DeepEqual(current, previous) {
		return s.writeMeta(article)
	}
	article.Meta.UpdatedAt = previous.UpdatedAt
	article.Meta.SavedAt = previous.SavedAt
	return nil
}

func (s *Store) writeMeta(article *Article) error {
	article.Meta.Format = FormatArticle
	article.Meta.Version = Version
	article.Meta.Key = strings.TrimSpace(article.Meta.Key)
	article.Meta.Kind = KindFor(article.Meta.Key)
	if err := os.MkdirAll(article.Dir, 0o700); err != nil {
		return fmt.Errorf("create article directory: %w", err)
	}
	data, err := marshalIndentNoEscape(article.Meta)
	if err != nil {
		return fmt.Errorf("encode %s: %w", MetaFileName, err)
	}
	_, err = writeFileIfChanged(filepath.Join(article.Dir, MetaFileName), data)
	return err
}

func (s *Store) writeLinks(article *Article) error {
	if err := os.MkdirAll(article.Dir, 0o700); err != nil {
		return fmt.Errorf("create article directory: %w", err)
	}
	file := LinksFile{Format: FormatLinks, Version: Version, Key: article.Meta.Key, Items: article.Links}
	if file.Items == nil {
		file.Items = []Link{}
	}
	data, err := marshalIndentNoEscape(file)
	if err != nil {
		return fmt.Errorf("encode %s: %w", LinksFileName, err)
	}
	_, err = writeFileIfChanged(filepath.Join(article.Dir, LinksFileName), data)
	return err
}

// List 扫描工作区里所有文章（只读 article.json + links.json 的键）。
func (s *Store) List() ([]Entry, error) {
	if s == nil {
		return nil, errors.New("article store is not initialized")
	}
	root := s.baseDir()
	dirs, err := os.ReadDir(root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("list article workspace: %w", err)
	}
	entries := make([]Entry, 0, len(dirs))
	for _, item := range dirs {
		if !item.IsDir() {
			continue
		}
		dir := filepath.Join(root, item.Name())
		meta, err := readMeta(dir)
		if err != nil {
			// 不是文章目录（或写坏了一半）：跳过，不让一篇坏文章挡住整个列表。
			continue
		}
		if strings.TrimSpace(meta.Key) == "" {
			continue
		}
		entries = append(entries, Entry{Key: meta.Key, Dir: dir, Meta: meta})
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Meta.SavedAt > entries[j].Meta.SavedAt })
	return entries, nil
}

// Delete 删除一篇文章的整个目录。
func (s *Store) Delete(key string) error {
	if s == nil {
		return errors.New("article store is not initialized")
	}
	dir := s.DirOf(key)
	if dir == "" {
		return nil
	}
	if err := s.ensureInsideRoot(dir); err != nil {
		return err
	}
	// 目录名可能来自外部改名：只有 article.json 里的 key 真的是这一篇才删，
	// 否则宁可留着让人工处理，也不按猜测删目录。
	if meta, err := readMeta(dir); err == nil && strings.TrimSpace(meta.Key) != strings.TrimSpace(key) {
		return fmt.Errorf("refuse to delete %s: article key mismatch", dir)
	}
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("delete article directory: %w", err)
	}
	return nil
}

// Rename 重命名一篇草稿的目录并（可选）更新业务 ID。
func (s *Store) Rename(oldKey, newKey, resourceID string) error {
	if s == nil {
		return errors.New("article store is not initialized")
	}
	oldKey, newKey = strings.TrimSpace(oldKey), strings.TrimSpace(newKey)
	resourceID = strings.TrimSpace(resourceID)
	if oldKey == "" || newKey == "" {
		return errors.New("draft keys are required")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	dir := s.findDir(oldKey)
	if _, err := os.Stat(filepath.Join(dir, MetaFileName)); err != nil {
		// 目录不存在：只把业务 ID 写进数据库即可（由调用方负责），这里无事可做。
		return nil
	}
	if oldKey == newKey {
		return s.updateResourceID(dir, newKey, resourceID)
	}

	target := s.DirFor(newKey)
	if _, err := os.Stat(target); err == nil && target != dir {
		// 目标目录已存在：保留 savedAt 较新的那篇，另一篇让调用方按同一口径处理。
		existing, existingErr := s.loadDir(target)
		if existingErr != nil {
			return existingErr
		}
		source, sourceErr := s.loadDir(dir)
		if sourceErr != nil {
			return sourceErr
		}
		if existing.Meta.SavedAt >= source.Meta.SavedAt {
			if err := s.updateResourceID(target, newKey, resourceID); err != nil {
				return err
			}
			return s.Delete(oldKey)
		}
		if err := s.Delete(newKey); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return fmt.Errorf("create article workspace: %w", err)
	}
	if err := os.Rename(dir, target); err != nil {
		return fmt.Errorf("rename article directory: %w", err)
	}
	return s.updateResourceID(target, newKey, resourceID)
}

func (s *Store) updateResourceID(dir, key, resourceID string) error {
	article, err := s.loadDir(dir)
	if err != nil {
		return err
	}
	article.Meta.Key = key
	if article.Meta.Kind = KindFor(key); resourceKeyFor(article.Meta.Kind) != "" {
		article.Meta.ResourceID = resourceID
	}
	if err := s.writeMeta(article); err != nil {
		return err
	}
	if len(article.Links) > 0 {
		return s.writeLinks(article)
	}
	return nil
}

// PutAsset 把一份本地文件字节写入 assets/，返回文件名（相对 assets/）。
func (s *Store) PutAsset(key, entryID, fileName string, data []byte) (string, error) {
	if s == nil {
		return "", errors.New("article store is not initialized")
	}
	key, entryID = strings.TrimSpace(key), strings.TrimSpace(entryID)
	if key == "" || entryID == "" {
		return "", errors.New("draft key and entry id are required")
	}
	// 与 MigrateTo 互斥：迁移搬走目录的瞬间写进来的字节会落进旧根、随后被丢掉。
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := s.findDir(key)
	if err := os.MkdirAll(filepath.Join(dir, AssetsDirName), 0o700); err != nil {
		return "", fmt.Errorf("create article assets directory: %w", err)
	}
	name := safeAssetName(entryID, fileName)
	if err := writeFileAtomic(filepath.Join(dir, AssetsDirName, name), data); err != nil {
		return "", err
	}
	return name, nil
}

// AssetPath 解析并校验一条本地素材的绝对路径。
func (s *Store) AssetPath(key, localName string) (string, error) {
	if s == nil {
		return "", errors.New("article store is not initialized")
	}
	// 解析期间不让工作区根目录被换掉（OpenAsset / DeleteAsset 都经这里）。
	s.mu.Lock()
	defer s.mu.Unlock()
	dir := s.DirOf(key)
	if dir == "" {
		return "", fs.ErrNotExist
	}
	assets := filepath.Join(dir, AssetsDirName)
	name := filepath.Base(strings.TrimSpace(localName))
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		return "", errors.New("invalid article asset name")
	}
	path := filepath.Join(assets, name)
	if err := ensureInside(assets, path); err != nil {
		return "", err
	}
	return path, nil
}

// DeleteAsset 删掉文章目录里的一条本地素材。
//
// 用户把图片从正文里移除时调用，避免工作区里越积越多用不到的原图。
// 文件本来就不在（例如被同步盘删了）也算成功。
func (s *Store) DeleteAsset(key, localName string) error {
	path, err := s.AssetPath(key, localName)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("delete article asset: %w", err)
	}
	return nil
}

// SetCloudLink 在关联清单里记下一个条目对应的云端照片 ID。
//
// 这是「关联云端和本地」的落点：本地素材/本地文件上传成功后，文章侧只记
// photoId，真正的字节与云关联仍在资源库/云端各自那里。
func (s *Store) SetCloudLink(key, entryID, cloudPhotoID string) error {
	if s == nil {
		return errors.New("article store is not initialized")
	}
	key, entryID, cloudPhotoID = strings.TrimSpace(key), strings.TrimSpace(entryID), strings.TrimSpace(cloudPhotoID)
	if key == "" || entryID == "" {
		return errors.New("draft key and entry id are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	article, err := s.Load(key)
	if err != nil {
		return err
	}
	if article == nil {
		return nil
	}
	changed := false
	for index := range article.Links {
		if article.Links[index].EntryID == entryID {
			article.Links[index].CloudPhotoID = cloudPhotoID
			article.Links[index].UpdatedAt = nowMS()
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return s.writeLinks(article)
}

// SetCloudSynced 把文章标记为已同步到云端，但只在 savedAt 仍然匹配时生效。
//
// 自动保存可能已经写了更新的一版：这种情况必须原样保留，不能让一个稍早的
// 「已同步」回执把新内容误标成已同步。
func (s *Store) SetCloudSynced(key string, expectedSavedAt int64) (bool, error) {
	if s == nil {
		return false, errors.New("article store is not initialized")
	}
	key = strings.TrimSpace(key)
	if key == "" || expectedSavedAt <= 0 {
		return false, errors.New("draft key and expected saved at are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	article, err := s.Load(key)
	if err != nil || article == nil {
		return false, err
	}
	if article.Meta.SavedAt != expectedSavedAt || article.Meta.CloudSynced {
		return false, nil
	}
	article.Meta.CloudSynced = true
	article.Meta.UpdatedAt = nowMS()
	if err := s.writeMeta(article); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) findDir(key string) string {
	candidate := s.DirFor(key)
	if _, err := os.Stat(filepath.Join(candidate, MetaFileName)); err == nil {
		return candidate
	}
	// 目录被外部改名/移动过：扫一遍找回这一篇，免得把文章当成不存在。
	root := s.baseDir()
	dirs, err := os.ReadDir(root)
	if err != nil {
		return candidate
	}
	for _, item := range dirs {
		if !item.IsDir() {
			continue
		}
		dir := filepath.Join(root, item.Name())
		if meta, err := readMeta(dir); err == nil && strings.TrimSpace(meta.Key) == key {
			return dir
		}
	}
	return candidate
}

func (s *Store) ensureInsideRoot(path string) error {
	return ensureInside(s.baseDir(), path)
}

func ensureInside(base, path string) error {
	baseAbs, err := filepath.Abs(base)
	if err != nil {
		return err
	}
	pathAbs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if pathAbs == baseAbs || !strings.HasPrefix(pathAbs, baseAbs+string(os.PathSeparator)) {
		return fmt.Errorf("path %s escapes %s", pathAbs, baseAbs)
	}
	return nil
}

// ─── 文件工具 ────────────────────────────────────────────────────

// writeArticleFile 写一份正文文件，并报告字节是否真的变了。
func writeArticleFile(dir, name string, data []byte) (string, bool, error) {
	if dir == "" {
		return "", false, errors.New("article directory is required")
	}
	contentDir := filepath.Join(dir, ContentDirName)
	if err := os.MkdirAll(contentDir, 0o700); err != nil {
		return "", false, fmt.Errorf("create article content directory: %w", err)
	}
	changed, err := writeFileIfChanged(filepath.Join(contentDir, name), data)
	if err != nil {
		return "", false, err
	}
	return filepath.ToSlash(filepath.Join(ContentDirName, name)), changed, nil
}

func removeArticleFile(dir, name string) error {
	if dir == "" {
		return nil
	}
	err := os.Remove(filepath.Join(dir, ContentDirName, name))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove article content: %w", err)
	}
	return nil
}

// readArticleFile 读取正文文件；relPath 必须是目录内的相对路径。
func readArticleFile(dir, relPath string) ([]byte, error) {
	clean := filepath.Clean(filepath.FromSlash(relPath))
	if filepath.IsAbs(clean) || strings.HasPrefix(clean, "..") {
		return nil, fmt.Errorf("invalid article content path %q", relPath)
	}
	return os.ReadFile(filepath.Join(dir, clean))
}

func writeAsset(dir, entryID, fileName string, data []byte) (string, error) {
	if dir == "" {
		return "", errors.New("article directory is required")
	}
	assetsDir := filepath.Join(dir, AssetsDirName)
	if err := os.MkdirAll(assetsDir, 0o700); err != nil {
		return "", fmt.Errorf("create article assets directory: %w", err)
	}
	name := safeAssetName(entryID, fileName)
	if err := writeFileAtomic(filepath.Join(assetsDir, name), data); err != nil {
		return "", err
	}
	return name, nil
}

// writeFileIfChanged 写文件，但内容逐字节相同时直接返回：连 mtime 都不动。
//
// 自动保存每 2 秒跑一次，「只改了标题」「图片刚上传完又存一次」这类请求带来的
// 正文/元数据字节是重复的，重写只会无谓地唤醒文件监视器、同步盘与备份工具。
// 返回值报告这次到底有没有写盘，Save 用它判断整份保存是不是空转。
//
// assets/ 不走这里：素材的 mtime 是 sweepUnreferencedAssets 判断「刚写下来、
// 还不该被当成孤儿清掉」的依据，必须每次刷新。
func writeFileIfChanged(path string, data []byte) (bool, error) {
	if current, err := os.ReadFile(path); err == nil && bytes.Equal(current, data) {
		return false, nil
	}
	if err := writeFileAtomic(path, data); err != nil {
		return false, err
	}
	return true, nil
}

// writeFileAtomic 先写临时文件再改名：断电/崩溃时不会留下半截文章。
func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create directory: %w", err)
	}
	temp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	tempName := temp.Name()
	defer func() {
		_ = os.Remove(tempName)
	}()
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return fmt.Errorf("sync temp file: %w", err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tempName, path); err != nil {
		return fmt.Errorf("replace file: %w", err)
	}
	return nil
}

// OpenAsset 打开一条本地素材，返回内容、MIME 与文件信息。
func (s *Store) OpenAsset(key, localName string) (io.ReadSeekCloser, string, fs.FileInfo, error) {
	path, err := s.AssetPath(key, localName)
	if err != nil {
		return nil, "", nil, err
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, "", nil, err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return nil, "", nil, err
	}
	if info.IsDir() {
		_ = file.Close()
		return nil, "", nil, fs.ErrNotExist
	}
	return file, mimeTypeForName(path), info, nil
}

// conflictDirName 存放迁移时撞键的留档目录。
//
// 它在工作区根下、但自身不是一篇文章（List 只认根目录下一层里有 article.json
// 的文件夹），所以留档内容不会被当成第二篇同键文章。
const conflictDirName = "_conflicts"

// MigrateTo 把工作区整体搬到新根目录。
//
// 同一个卷内直接改名（近乎瞬时）；跨卷（同步盘在不同盘符）退化为
// 「复制 → 删除原目录」。整批是一个事务：任何一篇失败就把已经搬完的搬回去，
// 绝不留「一半在新目录、一半在旧目录」的状态。
func (s *Store) MigrateTo(newRoot string) error {
	if s == nil {
		return errors.New("article store is not initialized")
	}
	newRoot = filepath.Clean(newRoot)
	oldRoot := s.baseDir()
	if newRoot == oldRoot {
		return nil
	}
	// 整个搬迁期间独占：任何一次落盘（Save / PutAsset）都要等到新根生效之后，
	// 否则会写进正在被搬走的旧目录。
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(newRoot, 0o700); err != nil {
		return fmt.Errorf("create article workspace: %w", err)
	}
	// 先探一次可写性：只读、权限不足、路径过长都要在搬动任何一篇文章之前拒绝，
	// 否则会搬一半才发现搬不动（虽然能回滚，但白折腾一遍用户的大文件）。
	probe := filepath.Join(newRoot, ".mo-gallery-write-test")
	if err := os.WriteFile(probe, []byte("ok"), 0o600); err != nil {
		return fmt.Errorf("article workspace is not writable: %w", err)
	}
	_ = os.Remove(probe)
	entries, err := s.List()
	if err != nil {
		return err
	}
	// 每一步都记下逆操作，失败时倒序撤销：文章只能有一个位置，半搬状态会让
	// 「文件是唯一真相」的前提失效（旧目录少了、新目录多了，索引行会被判成孤儿）。
	var undo []func()
	abort := func(err error) error {
		for index := len(undo) - 1; index >= 0; index-- {
			undo[index]()
		}
		return err
	}
	moveDir := func(from, to string, key string) error {
		if err := os.Rename(from, to); err == nil {
			undo = append(undo, func() { _ = os.Rename(to, from) })
			return nil
		}
		if err := copyTree(from, to); err != nil {
			return fmt.Errorf("migrate article %s: %w", key, err)
		}
		if err := os.RemoveAll(from); err != nil {
			return fmt.Errorf("remove migrated article %s: %w", key, err)
		}
		undo = append(undo, func() {
			if err := copyTree(to, from); err == nil {
				_ = os.RemoveAll(to)
			}
		})
		return nil
	}
	for _, entry := range entries {
		target := filepath.Join(newRoot, filepath.Base(entry.Dir))
		if _, err := os.Stat(filepath.Join(target, MetaFileName)); err == nil {
			// 两边都有同一篇（换过工作区、或新根是带同键旧副本的同步盘/备份）：
			// 比 savedAt，新的那份留在工作区，旧的那份改名留档 —— 绝不删除。
			savedAt, ok := readSavedAt(target)
			if !ok || savedAt >= entry.Meta.SavedAt {
				if err := s.moveAside(entry.Dir, newRoot, &undo); err != nil {
					return abort(fmt.Errorf("keep conflicting article %s: %w", entry.Key, err))
				}
				continue
			}
			if err := s.moveAside(target, newRoot, &undo); err != nil {
				return abort(fmt.Errorf("keep conflicting article %s: %w", entry.Key, err))
			}
		}
		if err := moveDir(entry.Dir, target, entry.Key); err != nil {
			return abort(err)
		}
	}
	// 旧目录里除了文章文件夹可能还有用户自己的东西：只在确实空了时移除。
	_ = os.Remove(oldRoot)
	s.rootMu.Lock()
	s.root = newRoot
	s.rootMu.Unlock()
	return nil
}

// readSavedAt 读一篇（可能不在工作区里的）文章的 savedAt；读不出来时报 false。
func readSavedAt(dir string) (int64, bool) {
	meta, err := readMeta(dir)
	if err != nil {
		return 0, false
	}
	return meta.SavedAt, true
}

// moveAside 把撞键的那一份改名留档到 <newRoot>/_conflicts/ 下。
//
// 迁移不能删任何一份：用户可能在两个工作区里各写过一版，删掉的就是别人的稿子。
func (s *Store) moveAside(dir, newRoot string, undo *[]func()) error {
	conflicts := filepath.Join(newRoot, conflictDirName)
	if err := os.MkdirAll(conflicts, 0o700); err != nil {
		return fmt.Errorf("create conflict directory: %w", err)
	}
	base := fmt.Sprintf("%s--conflict-%s", filepath.Base(dir), time.Now().Format("20060102-150405"))
	aside := filepath.Join(conflicts, base)
	for index := 1; ; index++ {
		if _, err := os.Stat(aside); errors.Is(err, fs.ErrNotExist) {
			break
		}
		aside = filepath.Join(conflicts, fmt.Sprintf("%s-%d", base, index))
	}
	if err := os.Rename(dir, aside); err != nil {
		if err := copyTree(dir, aside); err != nil {
			return err
		}
		if err := os.RemoveAll(dir); err != nil {
			return err
		}
	}
	*undo = append(*undo, func() { _ = os.Rename(aside, dir) })
	return nil
}

func copyTree(source, target string) error {
	return filepath.WalkDir(source, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		destination := filepath.Join(target, rel)
		if entry.IsDir() {
			return os.MkdirAll(destination, 0o700)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return writeFileAtomic(destination, data)
	})
}
