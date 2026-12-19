package db

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mo-gallery-desktop/appdata"
	"path/filepath"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"mo-gallery-desktop/articles"
)

// 文章本地存储分两层：
//
//	文件层（articles.Store）—— 唯一真相。一篇文章一个文件夹，正文与自带素材
//	                          都是工作区里的真实文件，可以直接查看、拷贝、进同步盘；
//	索引层（drafts.db）    —— 派生数据。LocalDraft 是「能快速列出文章」的索引行，
//	                          DraftLink 是素材关联表（文章 ↔ 本地资源库素材 ↔
//	                          云端照片 ↔ 站外链接）。
//
// 索引层可以整份从文件层重建（SyncDraftIndex），所以数据库损坏/丢失不会
// 带走作品，只会让列表短暂重建一次。

// DraftsStore 是文章工作区。为 nil 时表示还没初始化（requireDraftsStore 会
// 按默认位置惰性创建）。
var DraftsStore *articles.Store

// draftsConfigDir 记录 ConnectLocalDrafts 传入的配置目录，用来推出默认工作区。
var draftsConfigDir string

// DraftLink 是一条素材关联。
//
// 一条记录同时表达三种关系，靠 Source 区分：
//   - library：文章用到本地资源库里的某个素材（AssetID + LibraryID + RelPath）；
//   - local：拖入/粘贴的本地文件，字节在文章目录的 assets/<LocalName>；
//   - cloud：素材已经上传到云端（CloudPhotoID 指向云端照片）。
//
// 因此「本地资源库素材 ↔ 云端照片 ↔ 文章」三者的关联都在这里，而字节只在
// 各自的归属地存一份。
type DraftLink struct {
	DraftKey     string `gorm:"column:draftKey;type:text;not null;primaryKey"`
	EntryID      string `gorm:"column:entryId;type:text;not null;primaryKey"`
	Role         string `gorm:"column:role;type:text"`
	Source       string `gorm:"column:source;type:text;not null;index"`
	AssetID      string `gorm:"column:assetId;type:text;index"`
	LibraryID    string `gorm:"column:libraryId;type:text;index"`
	RelPath      string `gorm:"column:relPath;type:text"`
	FilePath     string `gorm:"column:filePath;type:text"`
	FileName     string `gorm:"column:fileName;type:text"`
	MimeType     string `gorm:"column:mimeType;type:text"`
	ByteSize     int64  `gorm:"column:byteSize"`
	ModifiedMS   int64  `gorm:"column:modifiedMs"`
	Hash         string `gorm:"column:hash;type:text"`
	LocalName    string `gorm:"column:localName;type:text"`
	PreviewURL   string `gorm:"column:previewUrl;type:text"`
	CloudPhotoID string `gorm:"column:cloudPhotoId;type:text;index"`
	Status       string `gorm:"column:status;type:text"`
	UpdatedAt    int64  `gorm:"column:updatedAt;not null;index"`
}

func (DraftLink) TableName() string { return "DraftLink" }

// draftIndexColumns 是「保存文章时允许写进索引行」的列。
//
// 正文列（tiptapContent/tiptapContentJson/milk_content/mo_content）刻意不在里面：
// 正文的真相是文件，索引行里残留的那一份只是从 SQLite 版本迁移过来的
// 回滚快照，保存新内容时不应该把它抹掉，也不应该用它覆盖文件。
var draftIndexColumns = []string{
	"kind", "resourceId", "title", "category", "tags",
	"isPublished", "cloudSynced", "contentDate",
	"savedAt", "metadataJson", "updatedAt", "editorType",
}

// DraftsWorkspaceDir 返回当前文章工作区目录。
func DraftsWorkspaceDir() string {
	if DraftsStore != nil {
		return DraftsStore.Root()
	}
	return defaultDraftsWorkspaceDir()
}

func defaultDraftsWorkspaceDir() string {
	if strings.TrimSpace(draftsConfigDir) == "" {
		return ""
	}
	return appdata.New(draftsConfigDir).Articles
}

// SetDraftsWorkspaceDir 设置文章工作区（系统设置项），必要时把已有文章迁过去。
func SetDraftsWorkspaceDir(dir string) error {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return errors.New("article workspace directory is required")
	}
	dir = filepath.Clean(dir)
	if DraftsStore == nil || DraftsStore.Root() != dir {
		store := DraftsStore
		if store == nil {
			store = articles.New(dir)
		} else if err := store.MigrateTo(dir); err != nil {
			return fmt.Errorf("move article workspace: %w", err)
		}
		DraftsStore = store
	}
	return SyncDraftIndex()
}

// ArticleStore 返回文章工作区（还没有就按默认位置惰性建一个 Store）。
//
// 内建 Agent 的只读文章工具走这里拿 store：List/Load 都不写盘，所以
// 「问一次有哪些文章」不会顺手在工作区里留下东西。
func ArticleStore() (*articles.Store, error) { return requireDraftsStore() }

func requireDraftsStore() (*articles.Store, error) {
	if DraftsStore != nil {
		return DraftsStore, nil
	}
	dir := defaultDraftsWorkspaceDir()
	if dir == "" {
		return nil, errors.New("article workspace is not initialized")
	}
	DraftsStore = articles.New(dir)
	return DraftsStore, nil
}

// SyncDraftIndex 让索引层与文件层对齐，两个方向都自愈：
//
//   - 文件夹在、索引行不在（同步盘带回了文章 / 索引丢了）→ 建索引行；
//   - 索引行在、文件夹不在（用户删了目录）→ 有正文快照就恢复成文章目录，
//     没有就把这个派生的索引行删掉。
func SyncDraftIndex() error {
	database, err := requireDraftsDB()
	if err != nil {
		return err
	}
	store, err := requireDraftsStore()
	if err != nil {
		return err
	}
	entries, err := store.List()
	if err != nil {
		return err
	}

	var rows []LocalDraftRecord
	if err := database.Find(&rows).Error; err != nil {
		return fmt.Errorf("read draft index: %w", err)
	}
	indexed := make(map[string]LocalDraftRecord, len(rows))
	for _, row := range rows {
		indexed[row.Key] = row
	}

	for _, entry := range entries {
		meta := entry.Meta
		if row, exists := indexed[entry.Key]; exists {
			// 索引行里的 cloudSynced 来自云端回执，可能比文件里的新（旧版本只写库）。
			// savedAt 一致就说明没有更新的本地改动，可以把它回填到文件里。
			if row.CloudSynced && !meta.CloudSynced && row.SavedAt == meta.SavedAt {
				if _, err := store.SetCloudSynced(entry.Key, meta.SavedAt); err != nil {
					return err
				}
				meta.CloudSynced = true
			}
			delete(indexed, entry.Key)
		}
		if err := writeIndexRecord(database, recordFromMeta(meta), draftIndexColumns); err != nil {
			return fmt.Errorf("index article %q: %w", entry.Key, err)
		}
	}

	// 剩下的是「索引里有、文件里没有」的条目。
	for key, row := range indexed {
		if recordHasBody(row) {
			if err := restoreArticleFromRecord(store, row); err != nil {
				return fmt.Errorf("restore article %q: %w", key, err)
			}
			continue
		}
		if err := DeleteLocalDraft(key); err != nil {
			return fmt.Errorf("drop stale draft index %q: %w", key, err)
		}
	}
	return nil
}

func recordHasBody(record LocalDraftRecord) bool {
	return record.TiptapContent != "" || record.TiptapContentJSON != nil || record.MilkContent != nil || record.MoContent != nil
}

// draftSnapshot 把这一次请求里出现的正文一并拷进索引行，并返回要写的列名。
//
// 索引里的正文只是「文章文件夹被外部删掉/工作区被换错」时的回滚快照，真相
// 始终是 content/ 下的文件：这里只快照请求真的带了的编辑器字段，另一个编辑器
// （或别的版本）写的正文不会被本次保存抹掉。
func draftSnapshot(record *LocalDraftRecord, payload map[string]json.RawMessage) ([]string, error) {
	columns := make([]string, 0, 3)
	if value, exists, err := draftString(payload, "tiptapContent"); err != nil {
		return nil, err
	} else if exists {
		record.TiptapContent = value
		columns = append(columns, "tiptapContent")
	}
	if raw, exists := payload["tiptapContentJson"]; exists {
		if string(raw) == "null" {
			record.TiptapContentJSON = nil
		} else {
			value := string(raw)
			record.TiptapContentJSON = &value
		}
		columns = append(columns, "tiptapContentJson")
	}
	if value, exists, err := draftString(payload, "milkContent"); err != nil {
		return nil, err
	} else if exists {
		milk := value
		record.MilkContent = &milk
		columns = append(columns, "milk_content")
	}
	if value, exists, err := draftString(payload, "moContent"); err != nil {
		return nil, err
	} else if exists {
		mo := value
		record.MoContent = &mo
		columns = append(columns, "mo_content")
	}
	return columns, nil
}

// draftIndexSnapshotColumns 是 draftIndexColumns 加上这次请求带来的正文列。
func draftIndexSnapshotColumns(bodyColumns []string) []string {
	columns := make([]string, 0, len(draftIndexColumns)+len(bodyColumns))
	columns = append(columns, draftIndexColumns...)
	columns = append(columns, bodyColumns...)
	return columns
}

// recordFromMeta 由 article.json 生成索引行。
func recordFromMeta(meta articles.Meta) LocalDraftRecord {
	key := strings.TrimSpace(meta.Key)
	record := LocalDraftRecord{
		Key:         key,
		Kind:        articles.KindFor(key),
		Title:       meta.Title,
		EditorType:  meta.EditorType,
		IsPublished: meta.IsPublished,
		CloudSynced: meta.CloudSynced,
		SavedAt:     meta.SavedAt,
		UpdatedAt:   meta.UpdatedAt,
	}
	if meta.Kind != "" {
		record.Kind = meta.Kind
	}
	if record.EditorType == "" {
		record.EditorType = "tiptap"
	}
	if record.SavedAt <= 0 {
		record.SavedAt = nowMS()
	}
	if record.UpdatedAt <= 0 {
		record.UpdatedAt = record.SavedAt
	}
	if value := strings.TrimSpace(meta.ResourceID); value != "" {
		resourceID := value
		record.ResourceID = &resourceID
	}
	if value := meta.Category; value != "" {
		category := value
		record.Category = &category
	}
	if value := meta.Tags; value != "" {
		tags := value
		record.Tags = &tags
	}
	if value := meta.ContentDate; value != "" {
		contentDate := value
		record.ContentDate = &contentDate
	} else if value := meta.CreatedAt; value != "" {
		// 沿用旧版的行为：没有 contentDate 时用 createdAt 填这一列。
		contentDate := value
		record.ContentDate = &contentDate
	}
	record.MetadataJSON = metadataFromExtra(meta.Extra)
	return record
}

func metadataFromExtra(extra map[string]json.RawMessage) string {
	if len(extra) == 0 {
		return "{}"
	}
	data, err := json.Marshal(extra)
	if err != nil {
		return "{}"
	}
	return string(data)
}

// restoreArticleFromRecord 用索引行里的正文快照把文章目录重建出来。
func restoreArticleFromRecord(store *articles.Store, record LocalDraftRecord) error {
	data, err := localDraftJSON(record)
	if err != nil {
		return err
	}
	payload, err := decodeLocalDraftPayload(data)
	if err != nil {
		return err
	}
	_, err = store.Save(record.Key, payload)
	return err
}

func writeIndexRecord(database *gorm.DB, record LocalDraftRecord, columns []string) error {
	return database.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "key"}},
		DoUpdates: clause.AssignmentColumns(columns),
	}).Create(&record).Error
}

// syncDraftLinks 用文章当前的关联清单整体替换索引表里这个键的记录。
func syncDraftLinks(database *gorm.DB, key string, links []articles.Link) error {
	if err := database.Delete(&DraftLink{}, "draftKey = ?", key).Error; err != nil {
		return fmt.Errorf("clear draft links: %w", err)
	}
	if len(links) == 0 {
		return nil
	}
	rows := make([]DraftLink, 0, len(links))
	for _, link := range links {
		row := DraftLink{
			DraftKey:     key,
			EntryID:      link.EntryID,
			Role:         link.Role,
			Source:       link.Source,
			AssetID:      link.AssetID,
			LibraryID:    link.LibraryID,
			RelPath:      link.RelPath,
			FilePath:     link.FilePath,
			FileName:     link.FileName,
			MimeType:     link.MimeType,
			ByteSize:     link.ByteSize,
			ModifiedMS:   link.ModifiedMS,
			Hash:         link.Hash,
			LocalName:    link.LocalName,
			PreviewURL:   link.PreviewURL,
			CloudPhotoID: link.CloudPhotoID,
			Status:       link.Status,
			UpdatedAt:    link.UpdatedAt,
		}
		if row.UpdatedAt <= 0 {
			row.UpdatedAt = nowMS()
		}
		rows = append(rows, row)
	}
	if err := database.Create(&rows).Error; err != nil {
		return fmt.Errorf("save draft links: %w", err)
	}
	return nil
}

func deleteDraftLinks(database *gorm.DB, key string) error {
	if err := database.Delete(&DraftLink{}, "draftKey = ?", key).Error; err != nil {
		return fmt.Errorf("delete draft links: %w", err)
	}
	return nil
}

// ListDraftLinks 返回一篇文章当前的素材关联（按最近更新排序）。
func ListDraftLinks(key string) ([]DraftLink, error) {
	database, err := requireDraftsDB()
	if err != nil {
		return nil, err
	}
	var rows []DraftLink
	if err := database.Where("draftKey = ?", strings.TrimSpace(key)).
		Order("updatedAt DESC").Find(&rows).Error; err != nil {
		return nil, fmt.Errorf("list draft links: %w", err)
	}
	return rows, nil
}

// SetDraftAssetCloudLink 记下某个素材条目对应的云端照片 ID。
//
// 本地优先的前提是「上传成功」这件事必须落得住：文章侧和索引侧各记一份，
// 关掉客户端、换一台机器（同步盘带回工作区）之后关联都还在。
func SetDraftAssetCloudLink(key, entryID, cloudPhotoID string) error {
	database, err := requireDraftsDB()
	if err != nil {
		return err
	}
	store, err := requireDraftsStore()
	if err != nil {
		return err
	}
	if err := store.SetCloudLink(key, entryID, cloudPhotoID); err != nil {
		return err
	}
	article, err := store.Load(key)
	if err != nil || article == nil {
		return err
	}
	return syncDraftLinks(database, article.Meta.Key, article.Links)
}

func nowMS() int64 {
	return time.Now().UnixMilli()
}

// ─── 本地素材（文章文件夹里的 assets/）─────────────────

// PutDraftAsset 把一条本地素材的字节写进文章文件夹，返回落盘后的文件名。
//
// 用户在编辑器里拖进一张图时调用一次。之后草稿只带这个文件名的指针，
// 字节始终只有工作区里这一份，不再随每次自动保存来回搬 base64。
func PutDraftAsset(key, entryID, fileName, mimeType string, data []byte) (string, error) {
	store, err := requireDraftsStore()
	if err != nil {
		return "", err
	}
	fileName = strings.TrimSpace(fileName)
	if fileName == "" {
		fileName = "asset"
	}
	// 剪贴板来源可能只有类型没有名字：补个扩展名，预览才认得出格式。
	if filepath.Ext(fileName) == "" {
		if extension := articles.ExtensionForMime(mimeType); extension != "" {
			fileName += extension
		}
	}
	return store.PutAsset(key, entryID, fileName, data)
}

// DeleteDraftAsset 删掉文章文件夹里的一条本地素材。
func DeleteDraftAsset(key, localName string) error {
	store, err := requireDraftsStore()
	if err != nil {
		return err
	}
	return store.DeleteAsset(key, localName)
}

// ArticleDir 返回一篇文章文件夹的绝对路径（不存在时返回空串）。
func ArticleDir(key string) string {
	store, err := requireDraftsStore()
	if err != nil {
		return ""
	}
	return store.DirOf(key)
}

// ArticleMetaPath 返回文章元数据文件的路径，供文件管理器定位。
func ArticleMetaPath(key string) string {
	dir := ArticleDir(key)
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, articles.MetaFileName)
}

// DraftAssetPath 返回一篇文章里某条本地素材的绝对路径。
//
// 给「把草稿内容填进平台网页」这类流程用：页面上的 `<input type=file>` 只认本机路径，
// 不能喂 `/__articles/...` 这种 URL。路径解析与越界校验都在 articles.Store.AssetPath 里，
// 这里只做 nil 工作区的兜底。
func DraftAssetPath(key, localName string) (string, error) {
	if DraftsStore == nil {
		return "", errors.New("article workspace is not initialized")
	}
	return DraftsStore.AssetPath(key, localName)
}

// ArticleAssets 把文章工作区接到 services.ArticleAssetSource 上。
//
// db 不能 import services（services/usage.go 已经依赖 db），所以这里刻意不引用
// 那个接口：只要方法签名一致，main 传 db.ArticleAssets{} 就会被结构匹配接住。
type ArticleAssets struct{}

// OpenArticleAsset 读一条本地素材的字节。
//
// 只服务已经初始化的那个工作区：一次素材请求不该顺手把默认目录建起来，
// 那会在用户毫无察觉的时候把「当前工作区」换掉。
func (ArticleAssets) OpenArticleAsset(key, localName string) (io.ReadSeekCloser, string, fs.FileInfo, error) {
	if DraftsStore == nil {
		return nil, "", nil, errors.New("article workspace is not initialized")
	}
	return DraftsStore.OpenAsset(key, localName)
}
