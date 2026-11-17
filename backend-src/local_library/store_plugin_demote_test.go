package local_library

import (
	"context"
	"testing"
)

// Disabling a preview plugin must take effect immediately: assets whose
// extension no longer resolves to an image are demoted back to plain files and
// their cached derivatives are dropped. This covers the store half of that
// (state flip + affected ID list); the cache removal is done by the session.
func TestDemotePreviewsForExtensions(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	raw := indexedFile{
		ID: "raw-1", RelativePath: "shot.3fr", PathKey: "shot.3fr", FileName: "shot.3fr",
		Extension: ".3fr", Format: "3fr", MimeType: "image/x-hasselblad-3fr",
		ByteSize: 10, ModifiedAtNS: 1, Orientation: 1, FrameCount: 1,
		PreviewStatus: "ready", MetadataStatus: "ready",
	}
	photo := indexedFile{
		ID: "jpg-1", RelativePath: "photo.jpg", PathKey: "photo.jpg", FileName: "photo.jpg",
		Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg",
		ByteSize: 20, ModifiedAtNS: 2, Orientation: 1, FrameCount: 1,
		PreviewStatus: "ready", MetadataStatus: "ready",
	}
	if _, err := store.writeIndexedFiles(ctx, []indexedFile{raw, photo}, map[string]*string{"": nil}, "token-1"); err != nil {
		t.Fatalf("writeIndexedFiles: %v", err)
	}

	ids, err := store.demotePreviewsForExtensions(ctx, []string{".3fr"})
	if err != nil {
		t.Fatalf("demotePreviewsForExtensions: %v", err)
	}
	if len(ids) != 1 {
		t.Fatalf("demoted ids = %v, want exactly one", ids)
	}

	statusOf := func(pathKey string) (string, string) {
		t.Helper()
		var status, previewErr string
		if err := store.db.QueryRowContext(ctx, `SELECT preview_status,preview_error FROM assets WHERE path_key=?`, pathKey).
			Scan(&status, &previewErr); err != nil {
			t.Fatalf("read %s: %v", pathKey, err)
		}
		return status, previewErr
	}

	if status, previewErr := statusOf("shot.3fr"); status != "unavailable" || previewErr != "" {
		t.Errorf("raw after demote = %q/%q, want unavailable/empty", status, previewErr)
	}
	if status, _ := statusOf("photo.jpg"); status != "ready" {
		t.Errorf("builtin jpg must stay ready, got %q", status)
	}
}
