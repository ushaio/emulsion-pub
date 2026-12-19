package db

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/articles"
)

// 一像素 PNG，用来验证「素材字节落成真实文件」。
const testPNGBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="

func setupDraftsWorkspace(t *testing.T) (string, string) {
	t.Helper()
	CloseLocalDrafts()
	DraftsStore = nil
	draftsConfigDir = ""

	configDir := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "articles")
	if err := ConnectLocalDrafts(configDir); err != nil {
		t.Fatalf("connect local drafts: %v", err)
	}
	if err := SetDraftsWorkspaceDir(workspace); err != nil {
		t.Fatalf("set drafts workspace: %v", err)
	}
	t.Cleanup(func() {
		CloseLocalDrafts()
		DraftsStore = nil
		draftsConfigDir = ""
	})
	return configDir, workspace
}

func storyEditorPayload(key, body string, savedAt int64, withFile bool) string {
	files := "[]"
	if withFile {
		files = fmt.Sprintf(`[{"id":"f1","name":"a.png","type":"image/png","fileSize":68,"data":"%s"}]`, testPNGBase64)
	}
	return fmt.Sprintf(
		`{"id":%q,"title":"示例文章","editorType":"tiptap","tiptapContent":%q,"savedAt":%d,"files":%s}`,
		key, body, savedAt, files,
	)
}

func TestSaveLocalDraftWritesArticleFolder(t *testing.T) {
	_, workspace := setupDraftsWorkspace(t)
	const key = "story_editor_demo"
	payload := storyEditorPayload(key, "<p>正文</p>", 1_700_000_000_000, true)

	if err := SaveLocalDraft(key, payload); err != nil {
		t.Fatalf("save local draft: %v", err)
	}

	dir := ArticleDir(key)
	if dir == "" {
		t.Fatal("article folder was not created")
	}
	if !strings.HasPrefix(dir, workspace) {
		t.Fatalf("article folder %q is outside workspace %q", dir, workspace)
	}
	body, err := os.ReadFile(filepath.Join(dir, "content", "tiptap.html"))
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	if string(body) != "<p>正文</p>" {
		t.Fatalf("body on disk = %q", string(body))
	}
	// 纯文本落盘：不能出现 \u003c 这类转义。
	if strings.Contains(string(body), `\u003c`) {
		t.Fatalf("body was escaped: %q", string(body))
	}
	assets, err := os.ReadDir(filepath.Join(dir, "assets"))
	if err != nil || len(assets) != 1 {
		t.Fatalf("assets on disk = %v (err %v)", assets, err)
	}
	info, err := assets[0].Info()
	if err != nil || info.Size() == 0 {
		t.Fatalf("asset is empty: %v", err)
	}

	// 索引行仍然在。
	var record LocalDraftRecord
	if err := DraftsDB.Where("key = ?", key).Limit(1).Find(&record).Error; err != nil {
		t.Fatalf("read index row: %v", err)
	}
	// 索引行仍然在，并在正文列留一份回滚快照（文件夹被外部删掉时用它重建文章，
	// 参见 TestLostFolderRestoresFromIndexSnapshot）。
	if record.Key != key || record.SavedAt != 1_700_000_000_000 {
		t.Fatalf("unexpected index row: %+v", record)
	}
	if record.TiptapContent != "<p>正文</p>" {
		t.Fatalf("index snapshot should keep the body: %q", record.TiptapContent)
	}

	// 关联表里有这条本地素材。
	links, err := ListDraftLinks(key)
	if err != nil || len(links) != 1 {
		t.Fatalf("draft links = %v (err %v)", links, err)
	}
	if links[0].Source != articles.SourceLocal || links[0].LocalName == "" {
		t.Fatalf("unexpected draft link: %+v", links[0])
	}
}

func TestGetLocalDraftReturnsPointerNotBase64(t *testing.T) {
	_, _ = setupDraftsWorkspace(t)
	const key = "story_editor_pointer"
	if err := SaveLocalDraft(key, storyEditorPayload(key, "<p>hi</p>", 1_700_000_000_100, true)); err != nil {
		t.Fatalf("save local draft: %v", err)
	}
	data, err := GetLocalDraft(key)
	if err != nil {
		t.Fatalf("get local draft: %v", err)
	}
	if !strings.Contains(data, "<p>hi</p>") {
		t.Fatalf("body missing from draft json: %s", data)
	}
	if strings.Contains(data, testPNGBase64) || strings.Contains(data, `"data"`) {
		t.Fatalf("draft json still carries image bytes: %s", data)
	}
	if !strings.Contains(data, `"storedName"`) {
		t.Fatalf("draft json is missing the file pointer: %s", data)
	}
}

func TestLostDatabaseRebuildsFromFiles(t *testing.T) {
	configDir, workspace := setupDraftsWorkspace(t)
	const key = "story_editor_rebuild"
	payload := fmt.Sprintf(`{"id":%q,"title":"重建","editorType":"tiptap","tiptapContent":"<p>内容</p>","savedAt":1700000000200}`, key)
	if err := SaveLocalDraft(key, payload); err != nil {
		t.Fatalf("save local draft: %v", err)
	}

	// 模拟「数据库丢了」：关掉、删库、重连、重新对齐索引。
	CloseLocalDrafts()
	for _, suffix := range []string{"", "-wal", "-shm"} {
		_ = os.Remove(LocalDraftsPath(configDir) + suffix)
	}
	if err := ConnectLocalDrafts(configDir); err != nil {
		t.Fatalf("reconnect local drafts: %v", err)
	}
	if err := SetDraftsWorkspaceDir(workspace); err != nil {
		t.Fatalf("re-align workspace: %v", err)
	}

	keys, err := ListLocalDrafts()
	if err != nil {
		t.Fatalf("list local drafts: %v", err)
	}
	if len(keys) != 1 || keys[0] != key {
		t.Fatalf("keys after rebuild = %v", keys)
	}
	data, err := GetLocalDraft(key)
	if err != nil || !strings.Contains(data, "<p>内容</p>") {
		t.Fatalf("draft after rebuild = %q (err %v)", data, err)
	}
}

func TestIndexOnlyDraftIsRestoredIntoFolder(t *testing.T) {
	_, _ = setupDraftsWorkspace(t)
	const key = "quick_story_draft"
	// 旧版本留在 SQLite 里的正文快照：没有文件夹，只有索引行。
	record := LocalDraftRecord{
		Key:           key,
		Kind:          "quick_story",
		EditorType:    "tiptap",
		TiptapContent: "<p>旧稿</p>",
		SavedAt:       1_700_000_000_300,
		UpdatedAt:     1_700_000_000_300,
		MetadataJSON:  "{}",
	}
	if err := DraftsDB.Create(&record).Error; err != nil {
		t.Fatalf("seed index row: %v", err)
	}

	data, err := GetLocalDraft(key)
	if err != nil {
		t.Fatalf("get local draft: %v", err)
	}
	if !strings.Contains(data, "<p>旧稿</p>") {
		t.Fatalf("restored draft = %q", data)
	}
	if ArticleDir(key) == "" {
		t.Fatal("article folder was not restored from the index row")
	}
}

func TestIndexRowWithoutFolderOrBodyIsDropped(t *testing.T) {
	_, _ = setupDraftsWorkspace(t)
	const key = "story_editor_stale"
	if err := DraftsDB.Create(&LocalDraftRecord{
		Key: key, Kind: "story", EditorType: "tiptap", SavedAt: 1, UpdatedAt: 1, MetadataJSON: "{}",
	}).Error; err != nil {
		t.Fatalf("seed stale row: %v", err)
	}
	keys, err := ListLocalDrafts()
	if err != nil {
		t.Fatalf("list local drafts: %v", err)
	}
	if len(keys) != 0 {
		t.Fatalf("stale index rows survived: %v", keys)
	}
}

func TestMarkLocalDraftSyncedTouchesFileAndIndex(t *testing.T) {
	_, _ = setupDraftsWorkspace(t)
	const key = "story_editor_synced"
	if err := SaveLocalDraft(key, storyEditorPayload(key, "<p>同步</p>", 1_700_000_000_400, false)); err != nil {
		t.Fatalf("save local draft: %v", err)
	}
	if err := MarkLocalDraftSynced(key, 1_700_000_000_400); err != nil {
		t.Fatalf("mark synced: %v", err)
	}
	data, err := GetLocalDraft(key)
	if err != nil || !strings.Contains(data, `"cloudSynced":true`) {
		t.Fatalf("draft after mark synced = %q (err %v)", data, err)
	}
	article, err := DraftsStore.Load(key)
	if err != nil || article == nil || !article.Meta.CloudSynced {
		t.Fatalf("article.json was not updated: %+v (err %v)", article, err)
	}
	// 更新的自动保存不能被旧回执标记。
	if err := SaveLocalDraft(key, storyEditorPayload(key, "<p>同步</p>", 1_700_000_000_500, false)); err != nil {
		t.Fatalf("resave: %v", err)
	}
	if err := MarkLocalDraftSynced(key, 1_700_000_000_400); err != nil {
		t.Fatalf("stale mark synced: %v", err)
	}
	article, err = DraftsStore.Load(key)
	if err != nil || article == nil || article.Meta.CloudSynced {
		t.Fatalf("stale receipt marked newer content synced: %+v (err %v)", article, err)
	}
}

func TestRekeyLocalDraftMovesFolderAndLinks(t *testing.T) {
	_, _ = setupDraftsWorkspace(t)
	const oldKey, newKey = "story_editor_rekey", "story_editor_rekey_9"
	if err := SaveLocalDraft(oldKey, storyEditorPayload(oldKey, "<p>改键</p>", 1_700_000_000_600, true)); err != nil {
		t.Fatalf("save local draft: %v", err)
	}
	oldDir := ArticleDir(oldKey)
	if err := RekeyLocalDraft(oldKey, newKey, "9"); err != nil {
		t.Fatalf("rekey: %v", err)
	}
	if ArticleDir(oldKey) != "" {
		t.Fatal("old folder survived the rekey")
	}
	newDir := ArticleDir(newKey)
	if newDir == "" || newDir == oldDir {
		t.Fatalf("new folder missing: %q", newDir)
	}
	if _, err := os.Stat(filepath.Join(newDir, "assets")); err != nil {
		t.Fatalf("assets did not move: %v", err)
	}
	links, err := ListDraftLinks(newKey)
	if err != nil || len(links) != 1 {
		t.Fatalf("links after rekey = %v (err %v)", links, err)
	}
	if old, err := GetLocalDraft(oldKey); err != nil || old != "" {
		t.Fatalf("old key still readable: %q (err %v)", old, err)
	}
	data, err := GetLocalDraft(newKey)
	if err != nil || !strings.Contains(data, `"storyId":"9"`) {
		t.Fatalf("new key draft = %q (err %v)", data, err)
	}
}

func TestPutDraftAssetAndCloudLink(t *testing.T) {
	_, _ = setupDraftsWorkspace(t)
	const key = "story_editor_cloud"
	if err := SaveLocalDraft(key, storyEditorPayload(key, "<p>云</p>", 1_700_000_000_700, false)); err != nil {
		t.Fatalf("save local draft: %v", err)
	}
	name, err := PutDraftAsset(key, "f9", "clipboard", "image/png", decodeTestPNG(t))
	if err != nil {
		t.Fatalf("put draft asset: %v", err)
	}
	if !strings.HasSuffix(name, ".png") {
		t.Fatalf("asset name should carry an extension: %q", name)
	}
	payload := fmt.Sprintf(
		`{"id":%q,"tiptapContent":"<p>云</p>","savedAt":1700000000701,"files":[{"id":"f9","name":"clipboard.png","storedName":%q}]}`,
		key, name,
	)
	if err := SaveLocalDraft(key, payload); err != nil {
		t.Fatalf("save with stored name: %v", err)
	}
	links, err := ListDraftLinks(key)
	if err != nil || len(links) != 1 || links[0].LocalName != name {
		t.Fatalf("links = %v (err %v)", links, err)
	}
	if err := SetDraftAssetCloudLink(key, "f9", "photo-123"); err != nil {
		t.Fatalf("set cloud link: %v", err)
	}
	links, err = ListDraftLinks(key)
	if err != nil || len(links) != 1 || links[0].CloudPhotoID != "photo-123" {
		t.Fatalf("cloud link not recorded: %v (err %v)", links, err)
	}
	article, err := DraftsStore.Load(key)
	if err != nil || article == nil || len(article.Links) != 1 || article.Links[0].CloudPhotoID != "photo-123" {
		t.Fatalf("links.json was not updated: %+v (err %v)", article, err)
	}

	// 下一次自动保存：前端只带 entryId 与指针（甚至什么都不带），云关联必须还在。
	// 否则「本地上传 → 云端照片」这层关联会被每次自动保存冲掉。
	resave := fmt.Sprintf(
		`{"id":%q,"tiptapContent":"<p>云</p>","savedAt":1700000000702,"files":[{"id":"f9","name":"clipboard.png"}]}`,
		key,
	)
	if err := SaveLocalDraft(key, resave); err != nil {
		t.Fatalf("resave without cloud id: %v", err)
	}
	links, err = ListDraftLinks(key)
	if err != nil || len(links) != 1 {
		t.Fatalf("links after resave = %v (err %v)", links, err)
	}
	if links[0].CloudPhotoID != "photo-123" {
		t.Fatalf("cloud link lost across resave: %+v", links[0])
	}
	if links[0].LocalName != name {
		t.Fatalf("local pointer lost across resave: %+v", links[0])
	}
}

func TestLostFolderRestoresFromIndexSnapshot(t *testing.T) {
	_, _ = setupDraftsWorkspace(t)
	const key = "story_editor_snapshot"
	if err := SaveLocalDraft(key, storyEditorPayload(key, "<p>快照</p>", 1_700_000_000_750, false)); err != nil {
		t.Fatalf("save local draft: %v", err)
	}
	dir := ArticleDir(key)
	if dir == "" {
		t.Fatal("article folder was not created")
	}
	// 模拟「文章文件夹被外部删掉 / 被同步盘清掉」：索引行还在，正文只在快照里。
	if err := os.RemoveAll(dir); err != nil {
		t.Fatalf("drop article folder: %v", err)
	}
	if ArticleDir(key) != "" {
		t.Fatal("folder should be gone before the restore")
	}

	data, err := GetLocalDraft(key)
	if err != nil {
		t.Fatalf("get local draft: %v", err)
	}
	if !strings.Contains(data, "<p>快照</p>") {
		t.Fatalf("draft was not rebuilt from the index snapshot: %q", data)
	}
	if ArticleDir(key) == "" {
		t.Fatal("article folder was not rebuilt from the index snapshot")
	}
}

func TestSetDraftsWorkspaceDirMigratesArticles(t *testing.T) {
	_, workspace := setupDraftsWorkspace(t)
	const key = "story_editor_move"
	if err := SaveLocalDraft(key, storyEditorPayload(key, "<p>搬家</p>", 1_700_000_000_800, true)); err != nil {
		t.Fatalf("save local draft: %v", err)
	}
	target := filepath.Join(t.TempDir(), "articles-next")
	if err := SetDraftsWorkspaceDir(target); err != nil {
		t.Fatalf("move workspace: %v", err)
	}
	if DraftsWorkspaceDir() != target {
		t.Fatalf("workspace = %q", DraftsWorkspaceDir())
	}
	dir := ArticleDir(key)
	if !strings.HasPrefix(dir, target) {
		t.Fatalf("article did not move: %q", dir)
	}
	if _, err := os.Stat(filepath.Join(dir, "assets")); err != nil {
		t.Fatalf("assets missing after move: %v", err)
	}
	data, err := GetLocalDraft(key)
	if err != nil || !strings.Contains(data, "<p>搬家</p>") {
		t.Fatalf("draft after move = %q (err %v)", data, err)
	}
	// 旧工作区里不应该再留下内容。
	if entries, err := os.ReadDir(workspace); err == nil && len(entries) != 0 {
		t.Fatalf("old workspace still holds %d entries", len(entries))
	}
}

func decodeTestPNG(t *testing.T) []byte {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString(testPNGBase64)
	if err != nil {
		t.Fatalf("decode test png: %v", err)
	}
	return data
}
