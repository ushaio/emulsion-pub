package local_library

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestCurrentDerivativeReferenceTracksVersions(t *testing.T) {
	manager, manifest, root := newRegisteredTestLibrary(t)
	database, err := manager.scopedStore(root)
	if err != nil {
		t.Fatal(err)
	}
	id, oldKey := seedScopedThumbnail(t, database, root)
	handler := manager.AssetHandler()
	reference := "/__local-library/thumbnail-current/" + string(id) + "?library=" + string(manifest.LibraryID)
	request := func(target string) *httptest.ResponseRecorder {
		t.Helper()
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, target, nil))
		return response
	}
	first := request(reference)
	if first.Code != http.StatusTemporaryRedirect || first.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("current reference: %d %v", first.Code, first.Header())
	}
	location, err := url.Parse(first.Header().Get("Location"))
	if err != nil || location.Query().Get("v") != oldKey {
		t.Fatalf("initial location = %q, err = %v", first.Header().Get("Location"), err)
	}
	image := request(location.String())
	if image.Code != http.StatusOK || image.Body.String() != "thumbnail-bytes" {
		t.Fatalf("image response = %d %q", image.Code, image.Body.String())
	}
	if _, err := database.db.ExecContext(context.Background(), `UPDATE assets SET modified_at_ns=modified_at_ns+1 WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	second := request(reference)
	if second.Code != http.StatusTemporaryRedirect || second.Header().Get("Location") == location.String() || second.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("changed source still uses old version: %d %v", second.Code, second.Header())
	}
	if stale := request(location.String()); stale.Code != http.StatusNotFound {
		t.Fatalf("stale immutable URL served: %d", stale.Code)
	}
	preview := request("/__local-library/preview-current/" + string(id) + "?library=" + string(manifest.LibraryID))
	previewURL, err := url.Parse(preview.Header().Get("Location"))
	if err != nil || preview.Code != http.StatusTemporaryRedirect || previewURL.Path != "/__local-library/preview/"+string(id) {
		t.Fatalf("preview reference: %d %v", preview.Code, preview.Header())
	}
}

func TestCurrentDerivativeReferenceRejectsUnavailableAssets(t *testing.T) {
	manager, manifest, root := newRegisteredTestLibrary(t)
	database, err := manager.scopedStore(root)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := seedScopedThumbnail(t, database, root)
	if _, err := database.db.ExecContext(context.Background(), `UPDATE assets SET availability='missing' WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{
		"/__local-library/thumbnail-current/" + string(id) + "?library=" + string(manifest.LibraryID),
		"/__local-library/thumbnail-current/unknown?library=" + string(manifest.LibraryID),
		"/__local-library/thumbnail-current/" + string(id) + "?library=unknown",
		"/__local-library/thumbnail-current/" + string(id),
	} {
		response := httptest.NewRecorder()
		manager.AssetHandler().ServeHTTP(response, httptest.NewRequest(http.MethodHead, target, nil))
		if response.Code != http.StatusNotFound || response.Header().Get("Cache-Control") != "no-store" || response.Header().Get("Location") != "" {
			t.Errorf("%s: %d %v", target, response.Code, response.Header())
		}
	}
}
