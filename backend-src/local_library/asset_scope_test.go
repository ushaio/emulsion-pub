package local_library

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// scopedStoreCount reports the cached handle count so the tests can assert that
// handles are reused and released instead of accumulating.
func scopedStoreCount(manager *Manager) int {
	manager.scopedMu.Lock()
	defer manager.scopedMu.Unlock()
	return len(manager.scopedStores)
}

// newRegisteredTestLibrary builds a library on disk that the registry knows
// about but that was never opened, which is the state an asset request now has
// to work from.
func newRegisteredTestLibrary(t *testing.T) (*Manager, Manifest, string) {
	t.Helper()
	root := t.TempDir()
	if err := prepareLibraryStructure(root); err != nil {
		t.Fatalf("prepare library structure: %v", err)
	}
	manifest, err := createManifest(root, "Scoped")
	if err != nil {
		t.Fatalf("create manifest: %v", err)
	}
	// Initialise the schema the way Open does so the asset handler's
	// openStoreForUse has nothing to migrate.
	database, err := openStore(root)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	manager := NewManager(t.TempDir(), func(LocalLibraryEvent) {})
	if err := manager.registry.Touch(recentFrom(manifest, root)); err != nil {
		t.Fatalf("register library: %v", err)
	}
	clean, err := cleanRoot(root)
	if err != nil {
		t.Fatalf("clean root: %v", err)
	}
	t.Cleanup(func() { manager.releaseScopedStore(clean) })
	return manager, manifest, clean
}

// seedScopedThumbnail writes an asset row plus the cached thumbnail file for it
// and returns the asset id and the cache key that identifies the file.
func seedScopedThumbnail(t *testing.T, database *store, root string) (AssetID, string) {
	t.Helper()
	ctx := context.Background()
	sourcePath := filepath.Join(root, "photo.jpg")
	writeJPEGFixture(t, sourcePath, 320, 200)
	info, err := os.Stat(sourcePath)
	if err != nil {
		t.Fatalf("stat fixture: %v", err)
	}
	assetID, _, err := database.upsertAsset(ctx, indexedFile{
		ID: AssetID("scoped-photo"), RelativePath: "photo.jpg", PathKey: "photo.jpg", FileName: "photo.jpg",
		Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg", ByteSize: info.Size(), ModifiedAtNS: info.ModTime().UnixNano(), Width: 320, Height: 200,
		Orientation: 1, FrameCount: 1, PreviewStatus: "ready", MetadataStatus: "ready",
	}, "token-0")
	if err != nil {
		t.Fatalf("seed asset: %v", err)
	}
	cacheKey := derivativeCacheKey(assetID, info.ModTime().UnixNano(), info.Size(), derivativeThumbnail)
	thumbnailPath := derivativePath(root, assetID, derivativeThumbnail, cacheKey)
	if err := os.MkdirAll(filepath.Dir(thumbnailPath), 0o700); err != nil {
		t.Fatalf("create derivative dir: %v", err)
	}
	if err := os.WriteFile(thumbnailPath, []byte("thumbnail-bytes"), 0o600); err != nil {
		t.Fatalf("write derivative: %v", err)
	}
	return assetID, cacheKey
}

// A library-scoped URL is what the editor stores with a draft, so it has to
// serve the cached thumbnail while the library is closed.
func TestAssetHandlerServesThumbnailFromLibraryScope(t *testing.T) {
	manager, manifest, root := newRegisteredTestLibrary(t)
	database, err := manager.scopedStore(root)
	if err != nil {
		t.Fatalf("open scoped store: %v", err)
	}
	assetID, cacheKey := seedScopedThumbnail(t, database, root)

	handler := manager.AssetHandler()
	request := httptest.NewRequest(http.MethodGet,
		"/__local-library/thumbnail/"+string(assetID)+"?library="+string(manifest.LibraryID)+"&v="+cacheKey, nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %q)", recorder.Code, recorder.Body.String())
	}
	if got := recorder.Body.String(); got != "thumbnail-bytes" {
		t.Fatalf("body = %q, want the cached thumbnail", got)
	}
	if got := recorder.Header().Get("Content-Type"); got != "image/jpeg" {
		t.Fatalf("content type = %q, want image/jpeg", got)
	}
}

// The library has to be registered, and the session-scoped form stays as strict
// as it was: an unknown library and a session id that is not the open one are
// both refused.
func TestAssetHandlerRejectsUnknownScopes(t *testing.T) {
	manager, manifest, root := newRegisteredTestLibrary(t)
	database, err := manager.scopedStore(root)
	if err != nil {
		t.Fatalf("open scoped store: %v", err)
	}
	assetID, cacheKey := seedScopedThumbnail(t, database, root)

	targets := map[string]string{
		"unregistered library": "/__local-library/thumbnail/" + string(assetID) + "?library=not-a-library&v=" + cacheKey,
		"no scope at all":      "/__local-library/thumbnail/" + string(assetID) + "&v=" + cacheKey,
		"session-only url":     "/__local-library/thumbnail/" + string(assetID) + "?session=stale&v=" + cacheKey,
	}
	handler := manager.AssetHandler()
	for name, target := range targets {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		if recorder.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404", name, recorder.Code)
		}
	}

	// A stale cache key must not serve a derivative whose source changed.
	recorder := httptest.NewRecorder()
	stale := "/__local-library/thumbnail/" + string(assetID) + "?library=" + string(manifest.LibraryID) + "&v=stale-key"
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, stale, nil))
	if recorder.Code != http.StatusNotFound {
		t.Errorf("stale cache key: status = %d, want 404", recorder.Code)
	}
}

// A registered library that was never opened resolves through a cached handle
// instead of a session.
func TestLibraryAssetScopeResolvesWithoutASession(t *testing.T) {
	manager, manifest, _ := newRegisteredTestLibrary(t)
	scope, err := manager.libraryAssetScope(manifest.LibraryID)
	if err != nil {
		t.Fatalf("libraryAssetScope: %v", err)
	}
	if scope.session != nil {
		t.Fatal("a closed library must resolve to a library-backed scope")
	}
	if scope.store == nil {
		t.Fatal("scope has no store to resolve assets with")
	}
	if scopedStoreCount(manager) != 1 {
		t.Fatalf("scoped stores = %d, want 1 (the handle must be reused)", scopedStoreCount(manager))
	}
	if _, err := manager.libraryAssetScope("not-a-library"); err == nil {
		t.Fatal("an unregistered library must not resolve")
	}
}

// Reopening the library takes the handle back: one library is not served
// through two connections at once.
func TestOpeningLibraryReleasesTheScopedHandle(t *testing.T) {
	manager, _, root := newRegisteredTestLibrary(t)
	if _, err := manager.scopedStore(root); err != nil {
		t.Fatalf("open scoped store: %v", err)
	}
	if scopedStoreCount(manager) != 1 {
		t.Fatalf("scoped stores = %d, want 1", scopedStoreCount(manager))
	}
	if _, err := manager.Open(root); err != nil {
		t.Fatalf("open library: %v", err)
	}
	t.Cleanup(func() { _ = manager.Close() })
	if got := scopedStoreCount(manager); got != 0 {
		t.Fatalf("scoped stores = %d, want 0 after the library was opened", got)
	}
}

// The DTO URLs are what the frontend stores, so they must be library-scoped and
// free of any session.
func TestListAssetsEmitsLibraryScopedURLs(t *testing.T) {
	store, ctx := openQueryTestStore(t)
	assetID := seedQueryAsset(t, ctx, store, "library-scope", time.Now().UnixNano(), nil)

	page, err := store.listAssets(ctx, AssetQuery{}, LibraryID("lib-1"), ScanStatus{})
	if err != nil {
		t.Fatalf("listAssets: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %d, want 1", len(page.Items))
	}
	item := page.Items[0]
	urls := map[string]string{"thumbnail": item.ThumbnailURL, "preview": item.PreviewURL, "original": item.OriginalURL}
	for kind, url := range urls {
		if !strings.HasPrefix(url, "/__local-library/"+kind+"/"+assetID+"?library=lib-1&v=") {
			t.Errorf("%s url = %q, want a library-scoped url", kind, url)
		}
		if strings.Contains(url, "session=") {
			t.Errorf("%s url = %q, must not carry a session", kind, url)
		}
	}
}

// The session is never taken from the URL, so a library-scoped request keeps
// working even when a client still appends one.
func TestLibraryScopedURLAcceptsStaleSessionParameter(t *testing.T) {
	manager, manifest, root := newRegisteredTestLibrary(t)
	database, err := manager.scopedStore(root)
	if err != nil {
		t.Fatalf("open scoped store: %v", err)
	}
	assetID, cacheKey := seedScopedThumbnail(t, database, root)

	target := "/__local-library/thumbnail/" + string(assetID) +
		"?library=" + string(manifest.LibraryID) + "&session=stale&v=" + cacheKey
	recorder := httptest.NewRecorder()
	manager.AssetHandler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %q)", recorder.Code, recorder.Body.String())
	}
}
