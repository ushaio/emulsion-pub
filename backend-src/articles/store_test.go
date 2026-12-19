package articles

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	return New(t.TempDir())
}

func decodeDraft(t *testing.T, raw string) map[string]json.RawMessage {
	t.Helper()
	var payload map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatalf("decode draft json: %v", err)
	}
	return payload
}

func TestSaveWritesArticleFolder(t *testing.T) {
	store := newTestStore(t)
	key := "story_editor_draft_abc"
	png := base64.StdEncoding.EncodeToString([]byte("fake-png-bytes"))

	payload := map[string]json.RawMessage{
		"id":            json.RawMessage(`"` + key + `"`),
		"title":         json.RawMessage(`"草稿标题"`),
		"editorType":    json.RawMessage(`"tiptap"`),
		"storyId":       json.RawMessage(`"story-1"`),
		"tiptapContent": json.RawMessage(`"<p>正文</p>"`),
		"milkContent":   json.RawMessage(`"# 正文"`),
		"savedAt":       json.RawMessage(`1700000000000`),
		"coverPhotoId":  json.RawMessage(`"photo-9"`),
		"files": json.RawMessage(`[{"id":"entry-1","name":"相片.png","type":"image/png",` +
			`"lastModified":1700000000000,"data":"` + png + `"}]`),
	}
	article, err := store.Save(key, payload)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	dir := store.DirOf(key)
	if dir == "" {
		t.Fatal("expected article directory to exist")
	}
	if article.Meta.ResourceID != "story-1" || article.Meta.Title != "草稿标题" {
		t.Fatalf("unexpected meta: %+v", article.Meta)
	}
	for _, name := range []string{MetaFileName, LinksFileName, filepath.Join(ContentDirName, tiptapHTMLName), filepath.Join(ContentDirName, milkdownName)} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("expected %s: %v", name, err)
		}
	}
	// 一旦显式给了 id，目录名就是 key 本身（同步盘里可读）。
	if filepath.Base(dir) != key {
		t.Errorf("expected directory %q, got %q", key, filepath.Base(dir))
	}
	assets, err := os.ReadDir(filepath.Join(dir, AssetsDirName))
	if err != nil {
		t.Fatalf("read assets: %v", err)
	}
	if len(assets) != 1 || !strings.HasPrefix(assets[0].Name(), "entry-1__") {
		t.Fatalf("unexpected assets: %+v", assets)
	}
	content, err := os.ReadFile(filepath.Join(dir, AssetsDirName, assets[0].Name()))
	if err != nil {
		t.Fatalf("read asset: %v", err)
	}
	if string(content) != "fake-png-bytes" {
		t.Fatalf("asset bytes mismatch: %q", string(content))
	}

	raw, err := article.DraftJSON()
	if err != nil {
		t.Fatalf("render draft json: %v", err)
	}
	decoded := decodeDraft(t, raw)
	if string(decoded["tiptapContent"]) != `"<p>正文</p>"` {
		t.Errorf("tiptapContent not round-tripped: %s", decoded["tiptapContent"])
	}
	// 认不出的字段必须原样带出来，否则前端契约会掉字段。
	if string(decoded["coverPhotoId"]) != `"photo-9"` {
		t.Errorf("extra field lost: %s", decoded["coverPhotoId"])
	}
	// 本地文件不再回传 base64，只给指针。
	if _, exists := decoded["files"]; !exists {
		t.Fatal("files missing from draft json")
	}
	var files []map[string]json.RawMessage
	if err := json.Unmarshal(decoded["files"], &files); err != nil {
		t.Fatalf("decode files: %v", err)
	}
	if len(files) != 1 {
		t.Fatalf("unexpected files: %+v", files)
	}
	if string(files[0]["data"]) != "" {
		t.Errorf("base64 must not be returned: %s", files[0]["data"])
	}
	if !strings.HasPrefix(string(files[0]["storedName"]), `"entry-1__`) {
		t.Errorf("storedName missing: %s", files[0]["storedName"])
	}

	// 重新读一遍：内容仍从文件里恢复。
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("reload: %v %v", loaded, err)
	}
	again, err := loaded.DraftJSON()
	if err != nil {
		t.Fatalf("reload draft json: %v", err)
	}
	if string(decodeDraft(t, again)["tiptapContent"]) != `"<p>正文</p>"` {
		t.Errorf("reloaded content mismatch: %s", again)
	}
}

func TestPartialSaveKeepsOtherEditorBody(t *testing.T) {
	store := newTestStore(t)
	key := "story_editor_draft_partial"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"tiptapContent":     json.RawMessage(`"<p>tiptap</p>"`),
		"tiptapContentJson": json.RawMessage(`{"type":"doc"}`),
		"milkContent":       json.RawMessage(`"milkdown"`),
		"editorType":        json.RawMessage(`"tiptap"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	// 只改标题：另一个编辑器的正文不能被抹掉。
	if _, err := store.Save(key, map[string]json.RawMessage{
		"title": json.RawMessage(`"改个标题"`),
	}); err != nil {
		t.Fatalf("second save: %v", err)
	}
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load: %v %v", loaded, err)
	}
	raw, err := loaded.DraftJSON()
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	payload := decodeDraft(t, raw)
	if string(payload["tiptapContent"]) != `"<p>tiptap</p>"` {
		t.Errorf("tiptapContent lost: %s", payload["tiptapContent"])
	}
	if string(payload["milkContent"]) != `"milkdown"` {
		t.Errorf("milkContent lost: %s", payload["milkContent"])
	}
	if string(payload["tiptapContentJson"]) != `{"type":"doc"}` {
		t.Errorf("tiptapContentJson lost: %s", payload["tiptapContentJson"])
	}
	if string(payload["title"]) != `"改个标题"` {
		t.Errorf("title not updated: %s", payload["title"])
	}
}

func TestNullBodyRemovesFile(t *testing.T) {
	store := newTestStore(t)
	key := "quick_story_draft"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>x</p>"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if _, err := store.Save(key, map[string]json.RawMessage{
		"tiptapContentJson": json.RawMessage(`null`),
	}); err != nil {
		t.Fatalf("null save: %v", err)
	}
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load: %v %v", loaded, err)
	}
	if loaded.Meta.Body.TiptapJSON != "" {
		t.Errorf("expected json body cleared, got %q", loaded.Meta.Body.TiptapJSON)
	}
	if loaded.Meta.Body.TiptapHTML == "" {
		t.Error("html body should survive")
	}
}

func TestLegacyFieldAliases(t *testing.T) {
	store := newTestStore(t)
	key := "story_editor_new"
	// 旧字段名 content/contentJson 必须仍然被接受（老前端/老草稿）。
	if _, err := store.Save(key, map[string]json.RawMessage{
		"content":     json.RawMessage(`"<p>legacy</p>"`),
		"contentJson": json.RawMessage(`{"type":"doc","legacy":true}`),
		"storyId":     json.RawMessage(`"story-7"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load: %v %v", loaded, err)
	}
	if loaded.Meta.Kind != KindStory || loaded.Meta.ResourceID != "story-7" {
		t.Fatalf("unexpected meta: %+v", loaded.Meta)
	}
	raw, err := loaded.DraftJSON()
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	payload := decodeDraft(t, raw)
	if string(payload["tiptapContent"]) != `"<p>legacy</p>"` {
		t.Errorf("legacy content not migrated: %s", payload["tiptapContent"])
	}
	if string(payload["storyId"]) != `"story-7"` {
		t.Errorf("storyId missing: %s", payload["storyId"])
	}
}

func TestSaveRejectsBadEditorType(t *testing.T) {
	store := newTestStore(t)
	if _, err := store.Save("quick_story_draft", map[string]json.RawMessage{
		"editorType": json.RawMessage(`"word"`),
	}); err == nil {
		t.Fatal("expected editorType validation error")
	}
}

func TestListSkipsForeignDirectories(t *testing.T) {
	store := newTestStore(t)
	if _, err := store.Save("quick_story_draft", map[string]json.RawMessage{
		"title":   json.RawMessage(`"A"`),
		"savedAt": json.RawMessage(`1000`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if _, err := store.Save("story_editor_draft_b", map[string]json.RawMessage{
		"title":   json.RawMessage(`"B"`),
		"savedAt": json.RawMessage(`2000`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	// 同步盘里用户放的东西不能算文章，也不能让列表报错。
	if err := os.MkdirAll(filepath.Join(store.Root(), "我的照片"), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(store.Root(), "half-written"), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(store.Root(), "half-written", MetaFileName), []byte("{"), 0o600); err != nil {
		t.Fatalf("write broken meta: %v", err)
	}

	entries, err := store.List()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	// 最近保存的排在前面。
	if entries[0].Key != "story_editor_draft_b" {
		t.Errorf("unexpected order: %+v", entries)
	}
}

func TestDeleteAndRename(t *testing.T) {
	store := newTestStore(t)
	oldKey, newKey := "story_editor_new", "story_editor_story-3"
	if _, err := store.Save(oldKey, map[string]json.RawMessage{
		"title":         json.RawMessage(`"未命名"`),
		"tiptapContent": json.RawMessage(`"<p>body</p>"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if err := store.Rename(oldKey, newKey, "story-3"); err != nil {
		t.Fatalf("rename: %v", err)
	}
	if store.Exists(oldKey) {
		t.Error("old key should be gone")
	}
	renamed, err := store.Load(newKey)
	if err != nil || renamed == nil {
		t.Fatalf("load renamed: %v %v", renamed, err)
	}
	if renamed.Meta.ResourceID != "story-3" || renamed.Meta.Key != newKey {
		t.Fatalf("unexpected meta after rename: %+v", renamed.Meta)
	}
	raw, err := renamed.DraftJSON()
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if string(decodeDraft(t, raw)["tiptapContent"]) != `"<p>body</p>"` {
		t.Error("body lost across rename")
	}
	if err := store.Delete(newKey); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if store.Exists(newKey) {
		t.Error("article should be deleted")
	}
	// 删除不存在的文章是幂等的。
	if err := store.Delete(newKey); err != nil {
		t.Fatalf("second delete: %v", err)
	}
}

func TestRenameSameKeyOnlyUpdatesResourceID(t *testing.T) {
	store := newTestStore(t)
	key := "story_editor_draft_same"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"title": json.RawMessage(`"稿"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if err := store.Rename(key, key, "story-42"); err != nil {
		t.Fatalf("rename: %v", err)
	}
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load: %v %v", loaded, err)
	}
	if loaded.Meta.ResourceID != "story-42" {
		t.Fatalf("resource id not updated: %+v", loaded.Meta)
	}
}

func TestFindDirRecoversFromExternalRename(t *testing.T) {
	store := newTestStore(t)
	key := "quick_story_draft"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>x</p>"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	moved := filepath.Join(store.Root(), "我手动改的名字")
	if err := os.Rename(store.DirFor(key), moved); err != nil {
		t.Fatalf("external rename: %v", err)
	}
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load after external rename: %v %v", loaded, err)
	}
	if loaded.Dir != moved {
		t.Errorf("expected recovered dir %q, got %q", moved, loaded.Dir)
	}
}

func TestPathTraversalRejected(t *testing.T) {
	store := newTestStore(t)
	key := "quick_story_draft"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>x</p>"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	assets := filepath.Join(store.DirOf(key), AssetsDirName)
	for _, name := range []string{"../../secret.txt", `..\..\secret.txt`, "/etc/passwd", ".."} {
		path, err := store.AssetPath(key, name)
		if err != nil {
			// 平台差异（Linux 上反斜杠不是分隔符）允许直接拒绝。
			continue
		}
		// 允许「取 base 名」的宽容处理，但结果绝不能跑出 assets/。
		if !strings.HasPrefix(filepath.Clean(path), filepath.Clean(assets)+string(os.PathSeparator)) {
			t.Errorf("asset %q escaped article assets: %s", name, path)
		}
	}
	if _, err := store.AssetPath(key, ""); err == nil {
		t.Error("empty asset name must be rejected")
	}
}

func TestSetCloudLink(t *testing.T) {
	store := newTestStore(t)
	key := "story_editor_draft_cloud"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"files": json.RawMessage(`[{"id":"entry-9","name":"a.jpg","type":"image/jpeg",` +
			`"data":"` + base64.StdEncoding.EncodeToString([]byte("jpeg")) + `"}]`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if err := store.SetCloudLink(key, "entry-9", "cloud-photo-1"); err != nil {
		t.Fatalf("set cloud link: %v", err)
	}
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load: %v %v", loaded, err)
	}
	if len(loaded.Links) != 1 || loaded.Links[0].CloudPhotoID != "cloud-photo-1" {
		t.Fatalf("cloud link not recorded: %+v", loaded.Links)
	}
}

func TestMigrateToMovesWorkspace(t *testing.T) {
	store := newTestStore(t)
	oldRoot := store.Root()
	if _, err := store.Save("quick_story_draft", map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>keep me</p>"`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	newRoot := filepath.Join(t.TempDir(), "同步盘", "articles")
	if err := store.MigrateTo(newRoot); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if store.Root() != filepath.Clean(newRoot) {
		t.Fatalf("root not updated: %s", store.Root())
	}
	loaded, err := store.Load("quick_story_draft")
	if err != nil || loaded == nil {
		t.Fatalf("load after migrate: %v %v", loaded, err)
	}
	raw, err := loaded.DraftJSON()
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if string(decodeDraft(t, raw)["tiptapContent"]) != `"<p>keep me</p>"` {
		t.Error("content lost across migration")
	}
	if _, err := os.Stat(oldRoot); !os.IsNotExist(err) {
		t.Errorf("old root should be gone: %v", err)
	}
}

func TestDirNameForUnsafeKey(t *testing.T) {
	name := DirNameFor("story_editor_../evil")
	if strings.ContainsAny(name, `/\`) || strings.Contains(name, "..") {
		t.Fatalf("unsafe directory name: %q", name)
	}
	if name != DirNameFor("story_editor_../evil") {
		t.Fatal("directory name must be stable")
	}
	if name == DirNameFor("story_editor_../evil2") {
		t.Fatal("different keys must not collide")
	}
	// 常规键保持可读。
	if DirNameFor("story_editor_draft_123") != "story_editor_draft_123" {
		t.Fatalf("expected readable directory, got %q", DirNameFor("story_editor_draft_123"))
	}
}

func TestSaveFilesNullClearsLinks(t *testing.T) {
	store := newTestStore(t)
	key := "story_editor_draft_clear"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"files": json.RawMessage(`[{"id":"e1","name":"a.png","data":"` +
			base64.StdEncoding.EncodeToString([]byte("x")) + `"}]`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if _, err := store.Save(key, map[string]json.RawMessage{
		"files": json.RawMessage(`null`),
	}); err != nil {
		t.Fatalf("clear save: %v", err)
	}
	loaded, err := store.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load: %v %v", loaded, err)
	}
	if len(loaded.Links) != 0 {
		t.Fatalf("expected links cleared, got %+v", loaded.Links)
	}
}

func TestSaveSweepsUnreferencedAssets(t *testing.T) {
	store := newTestStore(t)
	key := "story_editor_draft_sweep"
	if _, err := store.Save(key, map[string]json.RawMessage{
		"files": json.RawMessage(`[{"id":"e1","name":"a.png","data":"` +
			base64.StdEncoding.EncodeToString([]byte("kept-bytes")) + `"}]`),
	}); err != nil {
		t.Fatalf("save: %v", err)
	}
	article, err := store.Load(key)
	if err != nil || article == nil {
		t.Fatalf("load: %v %v", article, err)
	}
	assets := filepath.Join(article.Dir, AssetsDirName)

	// 没人引用的老文件会被清掉；刚写下的孤儿还落在宽限期内，必须留下。
	orphan := filepath.Join(assets, "orphan__old.png")
	if err := os.WriteFile(orphan, []byte("orphan"), 0o600); err != nil {
		t.Fatalf("write orphan: %v", err)
	}
	stale := time.Now().Add(-2 * assetSweepGrace)
	if err := os.Chtimes(orphan, stale, stale); err != nil {
		t.Fatalf("age orphan: %v", err)
	}
	fresh := filepath.Join(assets, "orphan__fresh.png")
	if err := os.WriteFile(fresh, []byte("fresh"), 0o600); err != nil {
		t.Fatalf("write fresh orphan: %v", err)
	}

	// 不带 files 的保存：关联列表来自 links.json，同样要触发清扫。
	if _, err := store.Save(key, map[string]json.RawMessage{"title": json.RawMessage(`"标题"`)}); err != nil {
		t.Fatalf("second save: %v", err)
	}

	if _, err := os.Stat(orphan); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("expected stale orphan removed, stat err = %v", err)
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Fatalf("fresh orphan must survive the grace window: %v", err)
	}
	referenced := filepath.Join(assets, article.Links[0].LocalName)
	if _, err := os.Stat(referenced); err != nil {
		t.Fatalf("referenced asset must survive: %v", err)
	}
}

// 用户在设置里改工作区路径时，编辑器里的自动保存可能正在落盘：
// 两边必须排队，且保存不能写进正在被搬走的旧目录。
func TestSaveWhileMigrationIsRunning(t *testing.T) {
	base := t.TempDir()
	store := New(filepath.Join(base, "old"))
	key := "story_editor_1"
	payload := map[string]json.RawMessage{"title": json.RawMessage(`"标题"`)}
	if _, err := store.Save(key, payload); err != nil {
		t.Fatalf("save: %v", err)
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 50; i++ {
			_, _ = store.Save(key, payload)
			_, _ = store.PutAsset(key, "entry-1", "相片.png", []byte("bytes"))
			_, _ = store.List()
		}
	}()

	newRoot := filepath.Join(base, "new")
	if err := store.MigrateTo(newRoot); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	<-done

	if _, err := store.Save(key, payload); err != nil {
		t.Fatalf("save after migration: %v", err)
	}
	if _, err := os.Stat(filepath.Join(newRoot, DirNameFor(key), MetaFileName)); err != nil {
		t.Fatalf("article must live in the new root: %v", err)
	}
	if dir := store.DirOf(key); !strings.HasPrefix(dir, newRoot) {
		t.Fatalf("DirOf = %q, want under %q", dir, newRoot)
	}
	if _, err := os.Stat(filepath.Join(base, "old", DirNameFor(key), MetaFileName)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("old root must not keep the article, stat err = %v", err)
	}
}

// 迁移到「以前写过同一篇文章」的工作区：两边都有同一 key 时不能按名字覆盖，
// 要按 savedAt 留新的，旧的那份改名留档 —— 任何一份都不许被删掉。
func TestMigrateToKeepsNewerArticleOnConflict(t *testing.T) {
	source := newTestStore(t)
	targetRoot := filepath.Join(t.TempDir(), "目标工作区")
	target := New(targetRoot)
	const key = "story_editor_same"

	if _, err := target.Save(key, map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>旧稿</p>"`),
		"savedAt":       json.RawMessage(`1000`),
	}); err != nil {
		t.Fatalf("seed target: %v", err)
	}
	if _, err := source.Save(key, map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>新稿</p>"`),
		"savedAt":       json.RawMessage(`2000`),
	}); err != nil {
		t.Fatalf("seed source: %v", err)
	}

	if err := source.MigrateTo(targetRoot); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	loaded, err := source.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load after migrate: %v %v", loaded, err)
	}
	raw, err := loaded.DraftJSON()
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if got := string(decodeDraft(t, raw)["tiptapContent"]); got != `"<p>新稿</p>"` {
		t.Fatalf("newer article did not win the conflict: %s", got)
	}

	// 旧的那份进了留档目录，没有被 RemoveAll。
	asideDir := filepath.Join(targetRoot, conflictDirName)
	entries, err := os.ReadDir(asideDir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("conflict archive = %v (err %v)", entries, err)
	}
	archived := filepath.Join(asideDir, entries[0].Name())
	meta, err := readMeta(archived)
	if err != nil {
		t.Fatalf("read archived meta: %v", err)
	}
	if meta.SavedAt != 1000 {
		t.Fatalf("archived article has savedAt %d, want 1000", meta.SavedAt)
	}
	body, err := os.ReadFile(filepath.Join(archived, meta.Body.TiptapHTML))
	if err != nil || string(body) != "<p>旧稿</p>" {
		t.Fatalf("archived body = %q (err %v)", string(body), err)
	}

	// 留档目录不能被当成第二篇文章。
	articles, err := source.List()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(articles) != 1 || articles[0].Meta.Key != key {
		t.Fatalf("archive leaked into the article list: %+v", articles)
	}
}

// 老工作区里已有较新的一篇时，迁移进来的旧稿要留档，工作区仍然保留较新的那份。
func TestMigrateToArchivesOlderSourceArticle(t *testing.T) {
	source := newTestStore(t)
	targetRoot := filepath.Join(t.TempDir(), "目标工作区")
	target := New(targetRoot)
	const key = "story_editor_same"

	if _, err := target.Save(key, map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>较新</p>"`),
		"savedAt":       json.RawMessage(`5000`),
	}); err != nil {
		t.Fatalf("seed target: %v", err)
	}
	if _, err := source.Save(key, map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>较旧</p>"`),
		"savedAt":       json.RawMessage(`4000`),
	}); err != nil {
		t.Fatalf("seed source: %v", err)
	}

	if err := source.MigrateTo(targetRoot); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	loaded, err := source.Load(key)
	if err != nil || loaded == nil {
		t.Fatalf("load after migrate: %v %v", loaded, err)
	}
	raw, err := loaded.DraftJSON()
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if got := string(decodeDraft(t, raw)["tiptapContent"]); got != `"<p>较新</p>"` {
		t.Fatalf("target should keep the newer article: %s", got)
	}
	entries, err := os.ReadDir(filepath.Join(targetRoot, conflictDirName))
	if err != nil || len(entries) != 1 {
		t.Fatalf("older source article was not archived: %v (err %v)", entries, err)
	}
}

// 目标目录不可写时，迁移必须在搬动任何一篇文章之前失败。
func TestMigrateToRejectsUnwritableTarget(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows 上目录只读语义不同（ACL 而非权限位）")
	}
	store := newTestStore(t)
	key := "story_editor_ro"
	if _, err := store.Save(key, map[string]json.RawMessage{"title": json.RawMessage(`"只读"`)}); err != nil {
		t.Fatalf("save: %v", err)
	}
	oldRoot := store.Root()
	readonlyRoot := filepath.Join(t.TempDir(), "readonly")
	if err := os.MkdirAll(readonlyRoot, 0o500); err != nil {
		t.Fatalf("mkdir readonly: %v", err)
	}
	if err := store.MigrateTo(readonlyRoot); err == nil {
		t.Fatal("migration into a read-only directory must fail")
	}
	if store.Root() != oldRoot {
		t.Fatalf("root changed despite the failure: %q", store.Root())
	}
	if _, err := os.Stat(filepath.Join(oldRoot, DirNameFor(key), MetaFileName)); err != nil {
		t.Fatalf("article must stay in the old root: %v", err)
	}
}

// 自动保存每次都带上 files[]：云关联不能因为这次没带就被抹掉，本地字节也不能丢。
func TestSaveKeepsCloudLinkAcrossSaves(t *testing.T) {
	store := newTestStore(t)
	const key = "story_editor_cloud"
	first := map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>云</p>"`),
		"files": json.RawMessage(`[{"id":"f1","name":"a.png","type":"image/png",` +
			`"data":"` + base64.StdEncoding.EncodeToString([]byte("bytes")) + `","cloudPhotoId":"photo-9"}]`),
	}
	article, err := store.Save(key, first)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if len(article.Links) != 1 || article.Links[0].CloudPhotoID != "photo-9" {
		t.Fatalf("cloud link was not stored: %+v", article.Links)
	}
	name := article.Links[0].LocalName

	dir := store.DirOf(key)
	linksPath := filepath.Join(dir, LinksFileName)
	metaPath := filepath.Join(dir, MetaFileName)
	beforeLinks, err := os.Stat(linksPath)
	if err != nil {
		t.Fatalf("stat %s: %v", LinksFileName, err)
	}
	beforeMeta, err := os.Stat(metaPath)
	if err != nil {
		t.Fatalf("stat %s: %v", MetaFileName, err)
	}

	// 前端第二次保存只带 entryId（或 pointer），没带 cloudPhotoId / storedName。
	second := map[string]json.RawMessage{
		"tiptapContent": json.RawMessage(`"<p>云</p>"`),
		"files":         json.RawMessage(`[{"id":"f1","name":"a.png"}]`),
	}
	article, err = store.Save(key, second)
	if err != nil {
		t.Fatalf("resave: %v", err)
	}
	if len(article.Links) != 1 {
		t.Fatalf("links after resave = %+v", article.Links)
	}
	link := article.Links[0]
	if link.CloudPhotoID != "photo-9" {
		t.Fatalf("cloud link lost across save: %+v", link)
	}
	if link.LocalName != name || link.Status != StatusOK {
		t.Fatalf("local pointer lost across save: %+v", link)
	}
	if _, err := os.Stat(filepath.Join(article.Dir, AssetsDirName, name)); err != nil {
		t.Fatalf("asset bytes disappeared: %v", err)
	}
	// 这次重存没带来任何字节变化：links.json（UpdatedAt 沿用旧值）与 article.json
	// 都不该被重写，否则每 2 秒一次的自动保存会让同步盘一直在动。
	afterLinks, err := os.Stat(linksPath)
	if err != nil {
		t.Fatalf("stat %s after resave: %v", LinksFileName, err)
	}
	if !afterLinks.ModTime().Equal(beforeLinks.ModTime()) {
		t.Errorf("unchanged resave rewrote %s", LinksFileName)
	}
	afterMeta, err := os.Stat(metaPath)
	if err != nil {
		t.Fatalf("stat %s after resave: %v", MetaFileName, err)
	}
	if !afterMeta.ModTime().Equal(beforeMeta.ModTime()) {
		t.Errorf("unchanged resave rewrote %s", MetaFileName)
	}
}

// 自动保存每 2 秒跑一次：什么都没改的那一次不该碰磁盘，也不该推进 updatedAt。
func TestSaveSkipsUnchangedWrites(t *testing.T) {
	store := newTestStore(t)
	const key = "story_editor_quiet"

	payload := func() map[string]json.RawMessage {
		return map[string]json.RawMessage{
			"title":         json.RawMessage(`"没改过"`),
			"editorType":    json.RawMessage(`"tiptap"`),
			"tiptapContent": json.RawMessage(`"<p>一样的正文</p>"`),
			"files":         json.RawMessage(`[]`),
		}
	}

	first, err := store.Save(key, payload())
	if err != nil {
		t.Fatalf("first save: %v", err)
	}
	dir := store.DirOf(key)
	if dir == "" {
		t.Fatal("expected article directory to exist")
	}
	metaPath := filepath.Join(dir, MetaFileName)
	bodyPath := filepath.Join(dir, ContentDirName, tiptapHTMLName)
	beforeMeta, err := os.Stat(metaPath)
	if err != nil {
		t.Fatalf("stat %s: %v", MetaFileName, err)
	}
	beforeBody, err := os.Stat(bodyPath)
	if err != nil {
		t.Fatalf("stat body: %v", err)
	}

	second, err := store.Save(key, payload())
	if err != nil {
		t.Fatalf("second save: %v", err)
	}
	afterMeta, err := os.Stat(metaPath)
	if err != nil {
		t.Fatalf("stat %s after resave: %v", MetaFileName, err)
	}
	afterBody, err := os.Stat(bodyPath)
	if err != nil {
		t.Fatalf("stat body after resave: %v", err)
	}
	if !afterMeta.ModTime().Equal(beforeMeta.ModTime()) {
		t.Errorf("unchanged save rewrote %s", MetaFileName)
	}
	if !afterBody.ModTime().Equal(beforeBody.ModTime()) {
		t.Errorf("unchanged save rewrote %s", filepath.Join(ContentDirName, tiptapHTMLName))
	}
	if second.Meta.UpdatedAt != first.Meta.UpdatedAt {
		t.Errorf("unchanged save advanced updatedAt: %d -> %d", first.Meta.UpdatedAt, second.Meta.UpdatedAt)
	}

	// 前端的自动保存每次都带一个新的 savedAt：内容一个字都没改时，磁盘上的时间戳
	// 也不该被推着走 —— savedAt/updatedAt 是「最后一次真正的变更」，不是「最后一
	// 次保存尝试」。
	time.Sleep(2 * time.Millisecond)
	touched := payload()
	touched["savedAt"] = json.RawMessage(`4102444800000`)
	fourth, err := store.Save(key, touched)
	if err != nil {
		t.Fatalf("timestamp-only save: %v", err)
	}
	afterTouch, err := os.Stat(metaPath)
	if err != nil {
		t.Fatalf("stat %s after timestamp-only save: %v", MetaFileName, err)
	}
	if !afterTouch.ModTime().Equal(afterMeta.ModTime()) {
		t.Errorf("timestamp-only save rewrote %s", MetaFileName)
	}
	if fourth.Meta.SavedAt != first.Meta.SavedAt || fourth.Meta.UpdatedAt != first.Meta.UpdatedAt {
		t.Errorf("timestamp-only save moved timestamps: savedAt %d -> %d, updatedAt %d -> %d",
			first.Meta.SavedAt, fourth.Meta.SavedAt, first.Meta.UpdatedAt, fourth.Meta.UpdatedAt)
	}

	// 真的改了内容时照旧写盘并推进 updatedAt。
	time.Sleep(2 * time.Millisecond)
	changed := payload()
	changed["title"] = json.RawMessage(`"改过了"`)
	third, err := store.Save(key, changed)
	if err != nil {
		t.Fatalf("third save: %v", err)
	}
	afterChange, err := os.Stat(metaPath)
	if err != nil {
		t.Fatalf("stat %s after title change: %v", MetaFileName, err)
	}
	if afterChange.ModTime().Equal(beforeMeta.ModTime()) {
		t.Errorf("title change should rewrite %s", MetaFileName)
	}
	if third.Meta.UpdatedAt <= first.Meta.UpdatedAt {
		t.Errorf("title change should advance updatedAt: %d -> %d", first.Meta.UpdatedAt, third.Meta.UpdatedAt)
	}
	if third.Meta.Title != "改过了" {
		t.Errorf("title not updated: %q", third.Meta.Title)
	}

	// 只改正文（元数据一字未动）也必须写盘、推进 updatedAt：草稿在列表里的位置
	// 靠 updatedAt，正文改动不能被「跳过重复写入」吃掉。
	time.Sleep(2 * time.Millisecond)
	bodyOnly := payload()
	bodyOnly["title"] = json.RawMessage(`"改过了"`)
	bodyOnly["tiptapContent"] = json.RawMessage(`"<p>正文换了一段</p>"`)
	fifth, err := store.Save(key, bodyOnly)
	if err != nil {
		t.Fatalf("body-only save: %v", err)
	}
	if fifth.Meta.UpdatedAt <= third.Meta.UpdatedAt {
		t.Errorf("body-only change should advance updatedAt: %d -> %d", third.Meta.UpdatedAt, fifth.Meta.UpdatedAt)
	}
	afterBodyChange, err := os.Stat(bodyPath)
	if err != nil {
		t.Fatalf("stat body after body-only change: %v", err)
	}
	if !afterBodyChange.ModTime().After(beforeBody.ModTime()) {
		t.Errorf("body-only change should rewrite %s", filepath.Join(ContentDirName, tiptapHTMLName))
	}
	if body, err := os.ReadFile(bodyPath); err != nil || string(body) != "<p>正文换了一段</p>" {
		t.Errorf("body not updated: %q (%v)", string(body), err)
	}
}
