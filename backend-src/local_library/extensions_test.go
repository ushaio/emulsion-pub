package local_library

import (
	"context"
	"image"
	"image/color"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

func TestExtensionResultValidationAndLowPass(t *testing.T) {
	approved := map[string]extensionImageSource{"a": {ID: "a"}, "b": {ID: "b"}}
	group := storage_plugins.LibraryResultGroup{ID: "g", AssetIDs: []string{"a", "b"}}
	if err := validateExtensionGroup(group, approved); err != nil {
		t.Fatal(err)
	}
	group.AssetIDs = []string{"a", "unapproved"}
	if validateExtensionGroup(group, approved) == nil {
		t.Fatal("unapproved ID accepted")
	}
	group.AssetIDs = []string{"a", "a"}
	if validateExtensionGroup(group, approved) == nil {
		t.Fatal("duplicate ID accepted")
	}
	source := image.NewGray(image.Rect(0, 0, 64, 64))
	for y := 0; y < 64; y++ {
		for x := 0; x < 64; x++ {
			if (x+y)%2 == 0 {
				source.SetGray(x, y, color.Gray{Y: 255})
			}
		}
	}
	for _, pixel := range normalizedGrayPixels(source) {
		if pixel < 127 || pixel > 128 {
			t.Fatal("resize aliased checkerboard")
		}
	}
}
func TestExtensionSessionCancellationAndStaleIDs(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	taskCtx, taskCancel := context.WithCancel(ctx)
	session := &librarySession{ctx: ctx, cancel: cancel, done: make(chan struct{}), sessionID: "old", state: "open", extensionTasks: map[string]*libraryExtensionTask{"task": {dto: LibraryExtensionTask{ID: "task", SessionID: "old", State: "running"}, cancel: taskCancel}}}
	session.workers.Add(1)
	go func() { defer session.workers.Done(); <-taskCtx.Done() }()
	discoveryCtx, discoveryCancel := context.WithCancel(ctx)
	session.extensionDiscoveryCancel = discoveryCancel
	session.workers.Add(1)
	go func() { defer session.workers.Done(); <-discoveryCtx.Done() }()
	stopLibrarySessionWorkers(session, "closing")
	if taskCtx.Err() == nil {
		t.Fatal("task not cancelled before worker wait")
	}
	manager := NewManager(t.TempDir(), nil)
	manager.current = &librarySession{ctx: ctx, done: make(chan struct{}), sessionID: "new", state: "open"}
	if _, err := manager.GetLibraryExtensionTask("task"); err == nil {
		t.Fatal("stale task accepted")
	}
	if _, err := manager.ListLibraryExtensionResults("task", -1, 20); err == nil {
		t.Fatal("negative page accepted")
	}
	if _, err := manager.ListLibraryExtensionResults("task", 0, 33); err == nil {
		t.Fatal("unbounded page accepted")
	}
}
func TestExtensionEmptyLibraryEndToEnd(t *testing.T) {
	plugins, err := storage_plugins.NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	plugins.SetDeveloperMode(true)
	pluginPath, err := filepath.Abs("../../mo-gallery-plugin/plugins/image-similarity")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = plugins.InstallPlugin(pluginPath); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err = prepareLibraryStructure(root); err != nil {
		t.Fatal(err)
	}
	manifest, err := createManifest(root, "Extensions")
	if err != nil {
		t.Fatal(err)
	}
	database, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	session := &librarySession{ctx: ctx, cancel: cancel, done: make(chan struct{}), root: root, manifest: manifest, store: database, sessionID: newID(), state: "open"}
	manager := NewManager(t.TempDir(), nil)
	manager.current = session
	manager.SetLibraryExtensions(plugins)
	defer stopLibrarySessionWorkers(session, "closing")
	task, err := manager.StartLibraryExtensionTask("image-similarity", "find-similar-images", map[string]any{"threshold": 8})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		task, err = manager.GetLibraryExtensionTask(task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if task.State == "completed" || task.State == "failed" || task.State == "cancelled" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if task.State != "completed" {
		t.Fatalf("task: %+v", task)
	}
	page, err := manager.ListLibraryExtensionResults(task.ID, 0, 20)
	if err != nil || page.Total != 0 || page.Groups == nil {
		t.Fatalf("page: %+v %v", page, err)
	}
	if _, err = manager.TrashLibraryExtensionAssets(task.ID, []string{"foreign"}); err == nil {
		t.Fatal("foreign asset accepted")
	}
	// Synthetic complete output exercises overlapping groups independently of
	// the plugin's grouping algorithm and of the frontend's loaded page.
	approved := map[string]extensionImageSource{}
	ids := map[string]string{}
	for _, id := range []string{"a", "b", "c"} {
		name := id + ".jpg"
		path := filepath.Join(root, name)
		writeJPEGFixture(t, path, 32, 32)
		info, e := os.Stat(path)
		if e != nil {
			t.Fatal(e)
		}
		assetID, _, e := database.upsertAsset(ctx, indexedFile{RelativePath: name, PathKey: name, FileName: name, Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg", ByteSize: info.Size(), ModifiedAtNS: info.ModTime().UnixNano(), Width: 32, Height: 32}, "test")
		if e != nil {
			t.Fatal(e)
		}
		ids[id] = string(assetID)
		approved[string(assetID)] = extensionImageSource{ID: string(assetID), RelativePath: name, FileName: name, ByteSize: info.Size(), ModifiedAtNS: info.ModTime().UnixNano()}
	}
	session.mu.Lock()
	session.extensionTasks[task.ID].approved = approved
	session.extensionTasks[task.ID].groups = []storage_plugins.LibraryResultGroup{{ID: "ab", AssetIDs: []string{ids["a"], ids["b"]}}, {ID: "bc", AssetIDs: []string{ids["b"], ids["c"]}}}
	session.mu.Unlock()
	if _, e := manager.TrashLibraryExtensionAssets(task.ID, []string{ids["b"], ids["c"]}); e == nil {
		t.Fatal("complete overlapping group was removable")
	}
	trashed, e := manager.TrashLibraryExtensionAssets(task.ID, []string{ids["a"]})
	if e != nil || len(trashed) != 1 || trashed[0].Status != "trashed" {
		t.Fatalf("trash: %v %v", trashed, e)
	}
	page, e = manager.ListLibraryExtensionResults(task.ID, 0, 1)
	if e != nil || page.Total != 1 || len(page.Groups) != 1 || page.Groups[0].ID != "bc" || page.HasMore {
		t.Fatalf("filtered page: %+v %v", page, e)
	}
	if _, e = manager.TrashLibraryExtensionAssets(task.ID, []string{ids["b"]}); e == nil {
		t.Fatal("last active member of earlier group removed")
	}
	if e = os.WriteFile(filepath.Join(root, "c.jpg"), []byte("changed"), 0600); e != nil {
		t.Fatal(e)
	}
	if _, e = manager.ListLibraryExtensionResults(task.ID, 0, 1); e == nil {
		t.Fatal("changed active source accepted")
	}
	// Missing derivatives must be counted and skipped, not fail the first batch RPC.
	session.mu.Lock()
	session.extensionAutoScheduled = map[string]bool{"image-similarity\x00find-similar-images": true}
	session.mu.Unlock()
	second, e := manager.StartLibraryExtensionTask("image-similarity", "find-similar-images", nil)
	if e != nil {
		t.Fatal(e)
	}
	session.workers.Wait()
	second, e = manager.GetLibraryExtensionTask(second.ID)
	if e != nil || second.State != "failed" || !strings.Contains(second.Error, "all images skipped") || !strings.Contains(second.Message, "skipped 2") {
		t.Fatalf("skips: %+v %v", second, e)
	}
	session.mu.RLock()
	stillScheduled := session.extensionAutoScheduled["image-similarity\x00find-similar-images"]
	session.mu.RUnlock()
	if stillScheduled {
		t.Fatal("failed automatic task retained its scheduled flag")
	}
	tasks, e := manager.ListLibraryExtensionTasks()
	if e != nil || len(tasks) != 2 || tasks[0].ID != second.ID {
		t.Fatalf("newest first: %+v %v", tasks, e)
	}
	if err = manager.SetLibraryExtensionEnabled("image-similarity", false); err != nil {
		t.Fatal(err)
	}
	if _, err = manager.GetLibraryExtensionTask(task.ID); err == nil {
		t.Fatal("disabled result accepted")
	}
	if !strings.HasPrefix(err.Error(), "LIBRARY_EXTENSION_TASK_UNAVAILABLE") {
		t.Fatal(err)
	}
	if tasks, e := manager.ListLibraryExtensionTasks(); e != nil || len(tasks) != 0 {
		t.Fatalf("disabled tasks: %v %v", tasks, e)
	}
}

func TestExtensionThumbnailVersionValidation(t *testing.T) {
	root := t.TempDir()
	if err := prepareLibraryStructure(root); err != nil {
		t.Fatal(err)
	}
	database, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	id, key := seedScopedThumbnail(t, database, root)
	ctx := context.Background()
	if err = database.setDerivativeResult(ctx, id, derivativeThumbnail, "outdated", 32, 32, 32, 10, "ready", ""); err != nil {
		t.Fatal(err)
	}
	sources, err := database.extensionImages(ctx)
	if err != nil || len(sources) != 1 || sources[0].ThumbnailKey != "" {
		t.Fatalf("stale key accepted: %+v %v", sources, err)
	}
	if err = database.setDerivativeResult(ctx, id, derivativeThumbnail, key, 32, 32, 32, 10, "ready", ""); err != nil {
		t.Fatal(err)
	}
	sources, err = database.extensionImages(ctx)
	if err != nil || sources[0].ThumbnailKey != key {
		t.Fatalf("current key rejected: %+v %v", sources, err)
	}
	writeJPEGFixture(t, derivativePath(root, id, derivativeThumbnail, key), 32, 32)
	session := &librarySession{ctx: ctx, root: root, store: database}
	if pixels, e := extensionPixels(session, sources[0]); e != nil || len(pixels) != 1024 {
		t.Fatalf("pixels: %d %v", len(pixels), e)
	}
	if err = os.WriteFile(filepath.Join(root, "photo.jpg"), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = extensionPixels(session, sources[0]); err == nil {
		t.Fatal("old pixels accepted for changed source")
	}
}
