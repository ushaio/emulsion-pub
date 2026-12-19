// Package articles 实现「一篇文章一个文件夹」的文章创作本地存储。
//
// 为什么把正文和素材从 SQLite 搬到文件：
//   - 用户要的是本地优先：文章必须是**可直接查看、可拷贝、可进同步盘**的真实文件，
//     而不是某个 .db 里的一行；SQLite 损坏或换机时不应该把作品一起带走；
//   - 正文（HTML/JSON/Markdown）和自带素材（原图字节）在文件里天然可分，
//     自动保存时不必每次把整张原图重新编码成 base64 塞进一行；
//   - 素材关联（本地资源库、云端照片）继续留在 drafts.db 的关联表里，
//     也就是「文件放内容、数据库放关系」：数据库可以从文件夹整份重建。
//
// 目录布局（<工作区>/<目录名>/）：
//
//	article.json          元数据；正文、素材字节都不在这里
//	links.json            素材关联清单（跟着文章走，可整目录拷走）
//	content/tiptap.html   正文（HTML，云端回填/发布口径）
//	content/tiptap.json   正文（TipTap 结构化 JSON）
//	content/milkdown.md   正文（Milkdown Markdown，纯文本可直接编辑）
//	assets/<entryId>__<名> 拖入/粘贴进来的本地文件字节
//
// 一个字段只在**请求里出现过**才被覆盖：另一个编辑器/旧版本写的正文不会被
// 半截保存抹掉，这与 SQLite 版 SaveLocalDraft 的语义刻意保持一致。
package articles

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"
	"unicode"
)

const (
	// FormatArticle 是 article.json 的格式标识。
	FormatArticle = "mo-gallery-article"
	// FormatLinks 是 links.json 的格式标识。
	FormatLinks = "mo-gallery-article-links"
	// Version 是当前写盘的格式版本。
	Version = 1

	MetaFileName   = "article.json"
	LinksFileName  = "links.json"
	ContentDirName = "content"
	AssetsDirName  = "assets"

	tiptapHTMLName = "tiptap.html"
	tiptapJSONName = "tiptap.json"
	milkdownName   = "milkdown.md"
	moContentName  = "mo-editor.json"

	// KindStory 叙事文章（story_editor_<storyId|draftId>）。
	KindStory = "story"
	// KindQuickStory 快速叙事（quick_story_draft）。
	KindQuickStory = "quick_story"

	// SourceLibrary 素材来自本地资源库：只记关联，不复制字节。
	SourceLibrary = "library"
	// SourceLocal 素材是拖入的本地文件：字节落在 assets/ 下。
	SourceLocal = "local"
	// SourceCloud 素材来自云端。
	SourceCloud = "cloud"
	// SourceExternal 站外链接等其它形式。
	SourceExternal = "external"

	// StatusOK 关联可用。
	StatusOK = "ok"
	// StatusMissing 关联的素材已找不到（资源库文件被删/移出库）。
	StatusMissing = "missing"
	// StatusMoved 素材还在库里，但相对路径已经变了。
	StatusMoved = "moved"
	// StatusChanged 素材内容与记录不一致（被改写/替换）。
	StatusChanged = "changed"
)

// Body 记录正文文件在文章目录内的相对路径。空字符串表示没有这个正文。
type Body struct {
	TiptapHTML string `json:"tiptapHtml,omitempty"`
	TiptapJSON string `json:"tiptapJson,omitempty"`
	Milkdown   string `json:"milkdown,omitempty"`
	MoContent  string `json:"moContent,omitempty"`
}

// Meta 是 article.json 的内容。
//
// Extra 兜住本结构认不出的草稿字段（封面、photoIds、selectedAlbumIds 等），
// 原样往返，避免为了「搬到文件」而丢掉前端契约里的任何字段。
type Meta struct {
	Format             string                     `json:"format"`
	Version            int                        `json:"version"`
	Key                string                     `json:"key"`
	Kind               string                     `json:"kind"`
	ResourceID         string                     `json:"resourceId,omitempty"`
	Title              string                     `json:"title"`
	EditorType         string                     `json:"editorType"`
	ContentEditorTypes []string                   `json:"contentEditorTypes,omitempty"`
	Body               Body                       `json:"body,omitempty"`
	IsPublished        bool                       `json:"isPublished"`
	CloudSynced        bool                       `json:"cloudSynced"`
	Category           string                     `json:"category,omitempty"`
	Tags               string                     `json:"tags,omitempty"`
	ContentDate        string                     `json:"contentDate,omitempty"`
	CreatedAt          string                     `json:"createdAt,omitempty"`
	SavedAt            int64                      `json:"savedAt"`
	UpdatedAt          int64                      `json:"updatedAt"`
	WritingHistory     []WritingEvent             `json:"writingHistory,omitempty"`
	Extra              map[string]json.RawMessage `json:"extra,omitempty"`
}

// Link 是一条素材关联。
//
// 两种形态共用一个结构，靠 Source 区分：
//   - SourceLibrary：本地资源库里的素材，只记 AssetID/LibraryID/RelPath/Hash，
//     **不复制字节**；真正读盘由资源库自己按 AssetID 现取，素材在库里挪了位置
//     也不影响打开（Status 会标出 moved/missing/changed）；
//   - SourceLocal：拖入/粘贴的本地文件，字节就在本目录 assets/LocalName 下。
type Link struct {
	EntryID      string          `json:"entryId"`
	Role         string          `json:"role,omitempty"`
	Source       string          `json:"source"`
	AssetID      string          `json:"assetId,omitempty"`
	LibraryID    string          `json:"libraryId,omitempty"`
	RelPath      string          `json:"relPath,omitempty"`
	FilePath     string          `json:"filePath,omitempty"`
	FileName     string          `json:"fileName,omitempty"`
	MimeType     string          `json:"mimeType,omitempty"`
	ByteSize     int64           `json:"byteSize,omitempty"`
	ModifiedMS   int64           `json:"modifiedMs,omitempty"`
	Hash         string          `json:"hash,omitempty"`
	LocalName    string          `json:"localName,omitempty"`
	PreviewURL   string          `json:"previewUrl,omitempty"`
	TakenAt      string          `json:"takenAt,omitempty"`
	Exif         json.RawMessage `json:"exif,omitempty"`
	CloudPhotoID string          `json:"cloudPhotoId,omitempty"`
	Status       string          `json:"status,omitempty"`
	UpdatedAt    int64           `json:"updatedAt,omitempty"`
}

// LinksFile 是 links.json 的内容。
type LinksFile struct {
	Format  string `json:"format"`
	Version int    `json:"version"`
	Key     string `json:"key"`
	Items   []Link `json:"items"`
}

// Article 是一篇加载到内存的文章。
type Article struct {
	Meta  Meta
	Links []Link
	// Dir 是文章目录的绝对路径；只有通过 Store 读出来的文章才有值。
	Dir string
	// bodyChanged 记录这次合并有没有真的改写正文文件，不参与序列化。
	// Store.Save 用它区分「只改了正文」和「整份保存空转」（见 writeMetaIfChanged）。
	bodyChanged bool
}

// Key 返回文章草稿键。
func (a *Article) Key() string {
	if a == nil {
		return ""
	}
	return a.Meta.Key
}

// KindFor 由草稿键推断文章类型，口径与 SQLite 版完全一致。
func KindFor(key string) string {
	switch {
	case strings.HasPrefix(key, "story_editor_"):
		return KindStory
	default:
		return KindQuickStory
	}
}

// resourceKeyFor 返回该类型文章在草稿 JSON 里承载业务 ID 的字段名。
func resourceKeyFor(kind string) string {
	switch kind {
	case KindStory:
		return "storyId"
	default:
		return ""
	}
}

// ─── 由草稿 JSON 写入 ────────────────────────────────────────────

func rawString(payload map[string]json.RawMessage, key string) (string, bool, error) {
	raw, ok := payload[key]
	if !ok || string(raw) == "null" {
		return "", false, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", false, fmt.Errorf("%s must be a string", key)
	}
	return value, true, nil
}

func rawBool(payload map[string]json.RawMessage, key string) (bool, bool, error) {
	raw, ok := payload[key]
	if !ok || string(raw) == "null" {
		return false, false, nil
	}
	var value bool
	if err := json.Unmarshal(raw, &value); err != nil {
		return false, false, fmt.Errorf("%s must be a boolean", key)
	}
	return value, true, nil
}

func rawInt64(payload map[string]json.RawMessage, key string) (int64, bool, error) {
	raw, ok := payload[key]
	if !ok || string(raw) == "null" {
		return 0, false, nil
	}
	var value int64
	if err := json.Unmarshal(raw, &value); err != nil {
		return 0, false, fmt.Errorf("%s must be an integer", key)
	}
	return value, true, nil
}

// normalizePayload 把历史字段名折叠成当前字段名。
//
// 「出现过的、改名后的字段」永远赢过它的旧别名 —— 与 SQLite 版
// decodeLocalDraftPayload 的兼容规则一致，空串与 null 也算出现过。
func normalizePayload(payload map[string]json.RawMessage) {
	for _, rename := range [][2]string{{"content", "tiptapContent"}, {"contentJson", "tiptapContentJson"}} {
		if _, exists := payload[rename[1]]; !exists {
			if legacy, ok := payload[rename[0]]; ok {
				payload[rename[1]] = legacy
			}
		}
		delete(payload, rename[0])
	}
}

// draftFields 是「已经落到 article.json 或 content/ 下的字段」，
// 其余字段一律进 Extra 原样往返。
var draftFields = []string{
	"id", "title", "editorType", "contentEditorTypes",
	"tiptapContent", "tiptapContentJson", "milkContent", "moContent",
	"isPublished", "cloudSynced", "savedAt",
	"category", "tags", "createdAt", "storyId",
	"contentDate", "files",
	"writingHistory", "writingAction",
}

// MergePayload 把一份草稿 JSON 合并进当前文章。
//
// 只覆盖请求里出现过的字段。返回的 linksChanged 表示调用方是否需要重写
// links.json（payload 里带了 files 字段才需要）。
func (a *Article) MergePayload(payload map[string]json.RawMessage, dir string) (linksChanged bool, err error) {
	normalizePayload(payload)

	if value, exists, err := rawString(payload, "title"); err != nil {
		return false, err
	} else if exists {
		a.Meta.Title = value
	}
	if value, exists, err := rawString(payload, "editorType"); err != nil {
		return false, err
	} else if exists {
		if value != "tiptap" && value != "milkdown" && value != "mo-editor" {
			return false, errors.New("draft editorType must be tiptap, milkdown or mo-editor")
		}
		a.Meta.EditorType = value
	}
	if raw, exists := payload["contentEditorTypes"]; exists && string(raw) != "null" {
		var types []string
		if err := json.Unmarshal(raw, &types); err != nil {
			return false, errors.New("draft contentEditorTypes must be an array of editor types")
		}
		a.Meta.ContentEditorTypes = types
	}
	if value, exists, err := rawString(payload, "category"); err != nil {
		return false, err
	} else if exists {
		a.Meta.Category = value
	}
	if value, exists, err := rawString(payload, "tags"); err != nil {
		return false, err
	} else if exists {
		a.Meta.Tags = value
	}
	if value, exists, err := rawString(payload, "createdAt"); err != nil {
		return false, err
	} else if exists {
		a.Meta.CreatedAt = value
	}
	if value, exists, err := rawString(payload, "contentDate"); err != nil {
		return false, err
	} else if exists {
		a.Meta.ContentDate = value
	}
	if value, exists, err := rawBool(payload, "isPublished"); err != nil {
		return false, err
	} else if exists {
		a.Meta.IsPublished = value
	}
	previousSavedAt, cloudSyncedPresent := a.Meta.SavedAt, false
	if value, exists, err := rawBool(payload, "cloudSynced"); err != nil {
		return false, err
	} else if exists {
		a.Meta.CloudSynced = value
		cloudSyncedPresent = true
	}
	if value, exists, err := rawInt64(payload, "savedAt"); err != nil {
		return false, err
	} else if exists && value > 0 {
		a.Meta.SavedAt = value
	}
	if a.Meta.SavedAt <= 0 {
		a.Meta.SavedAt = time.Now().UnixMilli()
	}
	// 内容版本变了就不再算「已同步」：同步状态只属于回执盖过的那一版 savedAt
	// （请求里显式带了 cloudSynced 时以请求为准，那是云端回填的场景）。
	if !cloudSyncedPresent && previousSavedAt > 0 && a.Meta.SavedAt != previousSavedAt {
		a.Meta.CloudSynced = false
	}
	a.Meta.UpdatedAt = time.Now().UnixMilli()
	a.Meta.Format = FormatArticle
	a.Meta.Version = Version
	a.Meta.Kind = KindFor(a.Meta.Key)

	// 业务 ID（storyId / blogId）：出现即写，空串表示「清掉关联」。
	resourceKey := resourceKeyFor(a.Meta.Kind)
	if resourceKey != "" {
		if value, exists, err := rawString(payload, resourceKey); err != nil {
			return false, err
		} else if exists {
			a.Meta.ResourceID = strings.TrimSpace(value)
		}
	}

	if err := a.mergeBody(payload, dir); err != nil {
		return false, err
	}
	if raw, exists := payload["files"]; exists {
		if string(raw) == "null" {
			a.Links = nil
		} else {
			links, err := a.mergeFiles(raw, dir, a.Links)
			if err != nil {
				return false, err
			}
			a.Links = links
		}
		linksChanged = true
	}

	extra := map[string]json.RawMessage{}
	for key, value := range a.Meta.Extra {
		extra[key] = value
	}
	for key, value := range payload {
		if containsDraftField(key) {
			continue
		}
		extra[key] = value
	}
	for key := range extra {
		if string(extra[key]) == "null" {
			delete(extra, key)
		}
	}
	if len(extra) == 0 {
		extra = nil
	}
	a.Meta.Extra = extra
	return linksChanged, nil
}

func containsDraftField(key string) bool {
	for _, field := range draftFields {
		if field == key {
			return true
		}
	}
	// 字段名与文章类型不匹配的业务 ID（例如快速叙事里混进 storyId）也按正文之外的
	// 契约字段处理，原样落进 Extra，免得被当成未知字段反复覆盖。
	return key == "storyId"
}

// mergeBody 按「出现过才覆盖」的规则写正文文件。
func (a *Article) mergeBody(payload map[string]json.RawMessage, dir string) error {
	if raw, exists := payload["tiptapContent"]; exists {
		value, _, err := rawString(payload, "tiptapContent")
		if err != nil {
			return err
		}
		if string(raw) == "null" {
			if err := removeArticleFile(dir, tiptapHTMLName); err != nil {
				return err
			}
			a.Meta.Body.TiptapHTML = ""
		} else {
			path, err := a.writeBody(dir, tiptapHTMLName, []byte(value))
			if err != nil {
				return err
			}
			a.Meta.Body.TiptapHTML = path
		}
	}
	if raw, exists := payload["tiptapContentJson"]; exists {
		if string(raw) == "null" {
			if err := removeArticleFile(dir, tiptapJSONName); err != nil {
				return err
			}
			a.Meta.Body.TiptapJSON = ""
		} else {
			if !json.Valid(raw) {
				return errors.New("draft tiptapContentJson must be valid JSON")
			}
			path, err := a.writeBody(dir, tiptapJSONName, []byte(raw))
			if err != nil {
				return err
			}
			a.Meta.Body.TiptapJSON = path
		}
	}
	if raw, exists := payload["milkContent"]; exists {
		if string(raw) == "null" {
			if err := removeArticleFile(dir, milkdownName); err != nil {
				return err
			}
			a.Meta.Body.Milkdown = ""
		} else {
			value, _, err := rawString(payload, "milkContent")
			if err != nil {
				return err
			}
			path, err := a.writeBody(dir, milkdownName, []byte(value))
			if err != nil {
				return err
			}
			a.Meta.Body.Milkdown = path
		}
	}
	// mo-editor 自己的记录：原生文档模型 JSON（与 milkContent 各存一份，互不覆盖）
	if raw, exists := payload["moContent"]; exists {
		if string(raw) == "null" {
			if err := removeArticleFile(dir, moContentName); err != nil {
				return err
			}
			a.Meta.Body.MoContent = ""
		} else {
			value, _, err := rawString(payload, "moContent")
			if err != nil {
				return err
			}
			path, err := a.writeBody(dir, moContentName, []byte(value))
			if err != nil {
				return err
			}
			a.Meta.Body.MoContent = path
		}
	}
	return nil
}

// writeBody 写一份正文文件，并记下这次合并是否真的改动了正文字节。
//
// 正文是唯一「内容不在 article.json 里」的部分，所以 Store.Save 想判断一次保存
// 是不是空转，只能靠这里逐字节比对的结果。
func (a *Article) writeBody(dir, name string, data []byte) (string, error) {
	path, changed, err := writeArticleFile(dir, name, data)
	if err != nil {
		return "", err
	}
	if changed {
		a.bodyChanged = true
	}
	return path, nil
}

// storedFileEntry 是草稿 files[] 里的一条。
//
// 空字段一律省略：本地文件在返回给前端时只带 storedName 指针，
// 不再回传 data（base64），避免自动保存/列表刷新时的内存与传输放大。
type storedFileEntry struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	Type         string          `json:"type,omitempty"`
	LastMod      int64           `json:"lastModified,omitempty"`
	TakenAt      string          `json:"takenAt,omitempty"`
	AssetID      string          `json:"assetId,omitempty"`
	FilePath     string          `json:"filePath,omitempty"`
	FileSize     int64           `json:"fileSize,omitempty"`
	Hash         string          `json:"hash,omitempty"`
	Exif         json.RawMessage `json:"exif,omitempty"`
	PreviewURL   string          `json:"previewUrl,omitempty"`
	LibraryID    string          `json:"libraryId,omitempty"`
	RelPath      string          `json:"relPath,omitempty"`
	StoredName   string          `json:"storedName,omitempty"`
	CloudPhotoID string          `json:"cloudPhotoId,omitempty"`
	Data         string          `json:"data,omitempty"`
}

// mergeFiles 把 files[] 转成关联清单；本地文件来源的字节在这里落盘。
//
// 与 SQLite 版的区别只有一个：字节不再写进数据库，而是写进 assets/，
// 清单里留 LocalName 指针。data 字段仍然接受（旧前端/迁移期兼容）。
//
// previous 是这篇文章上一次的关联：同一条 entryId 重新出现时，请求里没带的
// 字段（云端 photoId、落盘文件名、EXIF…）从旧关联继承。前端的 files[] 表达不
// 出某些历史条目时不会静默把它变成「没有字节」，字节因此不会被清扫误删。
func (a *Article) mergeFiles(raw json.RawMessage, dir string, previous []Link) ([]Link, error) {
	var entries []storedFileEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		return nil, errors.New("draft files must be an array")
	}
	existing := make(map[string]Link, len(previous))
	for _, link := range previous {
		existing[link.EntryID] = link
	}
	links := make([]Link, 0, len(entries))
	for _, entry := range entries {
		entryID := strings.TrimSpace(entry.ID)
		if entryID == "" {
			return nil, errors.New("draft file entry id is required")
		}
		link := Link{
			EntryID:      entryID,
			Role:         "pending",
			AssetID:      strings.TrimSpace(entry.AssetID),
			LibraryID:    strings.TrimSpace(entry.LibraryID),
			RelPath:      strings.TrimSpace(entry.RelPath),
			FilePath:     strings.TrimSpace(entry.FilePath),
			FileName:     entry.Name,
			MimeType:     entry.Type,
			ByteSize:     entry.FileSize,
			ModifiedMS:   entry.LastMod,
			Hash:         entry.Hash,
			PreviewURL:   entry.PreviewURL,
			TakenAt:      entry.TakenAt,
			CloudPhotoID: strings.TrimSpace(entry.CloudPhotoID),
			Status:       StatusOK,
			UpdatedAt:    time.Now().UnixMilli(),
		}
		if len(entry.Exif) > 0 && string(entry.Exif) != "null" {
			link.Exif = entry.Exif
		}
		switch {
		case link.AssetID != "":
			link.Source = SourceLibrary
		case entry.Data != "" || strings.TrimSpace(entry.StoredName) != "":
			link.Source = SourceLocal
		default:
			link.Source = SourceLocal
		}
		switch {
		case strings.TrimSpace(entry.StoredName) != "":
			link.LocalName = filepath.Base(strings.TrimSpace(entry.StoredName))
		case entry.Data != "" && dir != "":
			decoded, err := base64.StdEncoding.DecodeString(entry.Data)
			if err != nil {
				return nil, fmt.Errorf("decode draft file %q: %w", entryID, err)
			}
			name, err := writeAsset(dir, entryID, entry.Name, decoded)
			if err != nil {
				return nil, err
			}
			link.LocalName = name
			if link.ByteSize <= 0 {
				link.ByteSize = int64(len(decoded))
			}
			link.Source = SourceLocal
		}
		if prior, ok := existing[entryID]; ok {
			inheritFileLink(&link, prior, dir)
			if linkUnchangedExceptUpdatedAt(link, prior) {
				// 内容一模一样的关联沿用原来的 UpdatedAt：links.json 因此可以整篇
				// 跳过重写，这个字段也才真的表示「这条关联最后一次变更」。
				link.UpdatedAt = prior.UpdatedAt
			}
		}
		if link.LocalName == "" && link.AssetID == "" && link.CloudPhotoID == "" {
			// 既没有字节、也没有资源 ID、也没有云端关联的条目没有可打开的内容：
			// 保留元数据，标记成缺失，让列表里看得见而不是静默丢掉。
			link.Status = StatusMissing
		}
		links = append(links, link)
	}
	return links, nil
}

// linkUnchangedExceptUpdatedAt 判断两条关联除 UpdatedAt 外是否完全一致。
func linkUnchangedExceptUpdatedAt(current, previous Link) bool {
	current.UpdatedAt, previous.UpdatedAt = 0, 0
	return reflect.DeepEqual(current, previous)
}

// inheritFileLink 把上一次关联里、这次请求没带的字段补回来。
//
// 只补「请求里空着」的字段，绝不覆盖请求给的值：前端重新导入、换过预览地址的
// 场景必须以后到的为准。
func inheritFileLink(link *Link, prior Link, dir string) {
	if link.CloudPhotoID == "" {
		link.CloudPhotoID = prior.CloudPhotoID
	}
	if link.LocalName == "" && prior.LocalName != "" && dir != "" {
		// 请求里既没有 storedName 也没有字节，但上次落盘过这份素材：
		// 只有文件还在时才继续引用它，否则会留下一个打不开的指针。
		if _, err := os.Stat(filepath.Join(dir, AssetsDirName, prior.LocalName)); err == nil {
			link.LocalName = prior.LocalName
		}
	}
	if link.MimeType == "" {
		link.MimeType = prior.MimeType
	}
	if link.FileName == "" {
		link.FileName = prior.FileName
	}
	if link.ByteSize <= 0 {
		link.ByteSize = prior.ByteSize
	}
	if link.Hash == "" {
		link.Hash = prior.Hash
	}
	if len(link.Exif) == 0 {
		link.Exif = prior.Exif
	}
	if link.TakenAt == "" {
		link.TakenAt = prior.TakenAt
	}
	if link.PreviewURL == "" {
		link.PreviewURL = prior.PreviewURL
	}
	if link.LocalName != "" && link.Source == "" {
		link.Source = SourceLocal
	}
}

// ─── 渲染回草稿 JSON ─────────────────────────────────────────────

// DraftJSON 把文章渲染成前端契约里的草稿 JSON。
//
// 正文按文件是否存在决定是否出现：没写过的编辑器字段不出现，
// 与 SQLite 版把 NULL 列省略掉的行为一致。
func (a *Article) DraftJSON() (string, error) {
	if a == nil {
		return "", errors.New("article is nil")
	}
	payload := map[string]json.RawMessage{}
	set := func(key string, value any) error {
		encoded, err := marshalNoEscape(value)
		if err != nil {
			return err
		}
		payload[key] = encoded
		return nil
	}
	if err := set("id", a.Meta.Key); err != nil {
		return "", err
	}
	if err := set("title", a.Meta.Title); err != nil {
		return "", err
	}
	if err := set("editorType", a.Meta.EditorType); err != nil {
		return "", err
	}
	if len(a.Meta.ContentEditorTypes) > 0 {
		if err := set("contentEditorTypes", a.Meta.ContentEditorTypes); err != nil {
			return "", err
		}
	}
	if err := set("isPublished", a.Meta.IsPublished); err != nil {
		return "", err
	}
	if err := set("cloudSynced", a.Meta.CloudSynced); err != nil {
		return "", err
	}
	if err := set("savedAt", a.Meta.SavedAt); err != nil {
		return "", err
	}
	if err := set("writingHistory", a.Meta.WritingHistory); err != nil {
		return "", err
	}
	if a.Meta.Category != "" {
		if err := set("category", a.Meta.Category); err != nil {
			return "", err
		}
	}
	if a.Meta.Tags != "" {
		if err := set("tags", a.Meta.Tags); err != nil {
			return "", err
		}
	}
	if a.Meta.ContentDate != "" {
		if err := set("contentDate", a.Meta.ContentDate); err != nil {
			return "", err
		}
	}
	if a.Meta.CreatedAt != "" {
		if err := set("createdAt", a.Meta.CreatedAt); err != nil {
			return "", err
		}
	}
	if a.Meta.ResourceID != "" {
		if key := resourceKeyFor(a.Meta.Kind); key != "" {
			if err := set(key, a.Meta.ResourceID); err != nil {
				return "", err
			}
		}
	}
	// tiptapContent 是「永远存在」的列（缺省空串），其余正文按存在与否决定。
	html := ""
	if a.Meta.Body.TiptapHTML != "" {
		data, err := readArticleFile(a.Dir, a.Meta.Body.TiptapHTML)
		if err != nil {
			return "", err
		}
		html = string(data)
	}
	if err := set("tiptapContent", html); err != nil {
		return "", err
	}
	if a.Meta.Body.TiptapJSON != "" {
		data, err := readArticleFile(a.Dir, a.Meta.Body.TiptapJSON)
		if err != nil {
			return "", err
		}
		payload["tiptapContentJson"] = json.RawMessage(data)
	}
	if a.Meta.Body.Milkdown != "" {
		data, err := readArticleFile(a.Dir, a.Meta.Body.Milkdown)
		if err != nil {
			return "", err
		}
		if err := set("milkContent", string(data)); err != nil {
			return "", err
		}
	}
	if a.Meta.Body.MoContent != "" {
		data, err := readArticleFile(a.Dir, a.Meta.Body.MoContent)
		if err != nil {
			return "", err
		}
		if err := set("moContent", string(data)); err != nil {
			return "", err
		}
	}
	if len(a.Links) > 0 {
		files := make([]storedFileEntry, 0, len(a.Links))
		for _, link := range a.Links {
			if link.Role != "" && link.Role != "pending" {
				continue
			}
			files = append(files, link.DraftEntry())
		}
		if err := set("files", files); err != nil {
			return "", err
		}
	}
	for key, value := range a.Meta.Extra {
		if _, taken := payload[key]; taken {
			continue
		}
		payload[key] = value
	}
	encoded, err := marshalNoEscape(payload)
	if err != nil {
		return "", fmt.Errorf("encode local draft: %w", err)
	}
	return string(encoded), nil
}

// DraftEntry 把一条关联渲染成前端 files[] 里的条目。
//
// 本地文件来源只给 storedName 指针，不再回传 base64：预览走 /__articles/，
// 上传时前端按需取字节。
func (l Link) DraftEntry() storedFileEntry {
	entry := storedFileEntry{
		ID:           l.EntryID,
		Name:         l.FileName,
		Type:         l.MimeType,
		LastMod:      l.ModifiedMS,
		TakenAt:      l.TakenAt,
		AssetID:      l.AssetID,
		FilePath:     l.FilePath,
		FileSize:     l.ByteSize,
		Hash:         l.Hash,
		Exif:         l.Exif,
		PreviewURL:   l.PreviewURL,
		LibraryID:    l.LibraryID,
		RelPath:      l.RelPath,
		StoredName:   l.LocalName,
		CloudPhotoID: l.CloudPhotoID,
	}
	if entry.Type == "" && entry.StoredName != "" {
		entry.Type = mimeTypeForName(entry.StoredName)
	}
	return entry
}

// ─── 目录 / 文件名 ───────────────────────────────────────────────

// DirNameFor 由草稿键推出目录名。
//
// 常见键（blog_draft_*/story_editor_*/quick_story_draft）本身就是安全字符串，
// 直接当目录名，用户在同步盘里一眼能认出来。含特殊字符的键用可读化后的名字加
// 短哈希后缀，既不撞车也不会被路径分隔符带出工作区。
func DirNameFor(key string) string {
	safe := safeSegment(key)
	if safe == "" {
		safe = "draft"
	}
	if safe == key && len(key) <= 96 {
		return safe
	}
	return safe + "--" + shortHash(key)
}

func shortHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hexLower(sum[:6])
}

// safeAssetName 返回本地素材在 assets/ 下的文件名。
//
// 以 entryId 前缀保证不同条目的同名文件不互相覆盖，同时保留原文件名/扩展名，
// 让用户在文件管理器里能直接认出来。整体长度有上限，但**绝不切掉扩展名**：
// 扩展名丢了 MIME 也就丢了，/__articles 路由会伺服成未知类型。
func safeAssetName(entryID, fileName string) string {
	base := filepath.Base(fileName)
	base = strings.TrimSpace(base)
	if base == "" {
		base = "asset"
	}
	ext := filepath.Ext(base)
	stem := truncateRunes(safeSegment(strings.TrimSuffix(base, ext)), 64)
	if stem == "" {
		stem = "asset"
	}
	suffix := stem + strings.ToLower(ext)
	prefix := safeSegment(entryID)
	if prefix == "" {
		prefix = "entry"
	}
	const maxAssetName = 160
	if room := maxAssetName - 2 - len(suffix); len(prefix) > room {
		if room < 1 {
			// 后缀本身就超长（少见）：让后缀占满预算，至少保住前缀不撞名。
			suffix = truncateRunes(suffix, maxAssetName-2-len(prefix))
			if suffix == "" {
				suffix = "asset"
			}
		} else {
			prefix = truncateRunes(prefix, room)
		}
	}
	return prefix + "__" + suffix
}

// truncateRunes 按字符（不是字节）截断，避免把汉字切一半。
func truncateRunes(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}

// safeSegment 只保留跨平台安全的字符；空结果由调用方兜底。
func safeSegment(value string) string {
	var builder strings.Builder
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
			builder.WriteRune(r)
		case unicode.Is(unicode.Han, r):
			builder.WriteRune(r)
		default:
			builder.WriteRune('_')
		}
	}
	return strings.Trim(builder.String(), "._")
}
