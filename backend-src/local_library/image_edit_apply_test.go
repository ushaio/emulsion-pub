package local_library

import (
	"bytes"
	"image"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
)

// newIndexedTestLibrary opens a real library whose initial scan is suppressed.
// The tests seed the index themselves, so they never race the scanner for the
// rows they are about to assert on; the store, session and manifest are all the
// production ones.
func newIndexedTestLibrary(t *testing.T, emit func(LocalLibraryEvent)) (*Manager, *librarySession) {
	t.Helper()
	manager := NewManager(t.TempDir(), emit)
	manager.skipInitialScan = true
	manager.startWatch = func(*librarySession) error { return nil }
	if _, err := manager.Create(t.TempDir(), "pipeline", true); err != nil {
		t.Fatalf("create library: %v", err)
	}
	t.Cleanup(func() { _ = manager.Close() })
	session, err := manager.requireAvailableSession()
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	return manager, session
}

// seedLibraryImage writes a real JPEG into the library root and indexes it the
// way the scan would, so derived-source lookups and the editor both see a
// normal, active asset.
func seedLibraryImage(t *testing.T, session *librarySession, name string, width, height int) (AssetID, string) {
	t.Helper()
	absolute := filepath.Join(session.root, name)
	if err := os.MkdirAll(filepath.Dir(absolute), 0o700); err != nil {
		t.Fatalf("create folder for %s: %v", name, err)
	}
	writeJPEGFixture(t, absolute, width, height)
	info, err := os.Stat(absolute)
	if err != nil {
		t.Fatalf("stat %s: %v", name, err)
	}
	folder := filepath.ToSlash(filepath.Dir(filepath.FromSlash(name)))
	if folder == "." {
		folder = ""
	}
	id, _, err := session.store.upsertAsset(session.ctx, indexedFile{
		RelativePath: name, PathKey: name, FileName: path.Base(name), FolderPath: folder,
		Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg", ByteSize: info.Size(), ModifiedAtNS: info.ModTime().UnixNano(),
		Width: width, Height: height, Orientation: 1, FrameCount: 1,
		PreviewStatus: "ready", MetadataStatus: "ready",
	}, "seed")
	if err != nil {
		t.Fatalf("seed %s: %v", name, err)
	}
	return id, absolute
}

// ApplyImageEdit's copy mode is the reference implementation of "write a sibling
// image and register it as a real asset". This pins it down before the shared
// registerWrittenImage helper is introduced, so the refactor can be shown to
// leave the observable behaviour — bytes on disk, path numbering, URLs and
// cache-busting keys — exactly as it was.
func TestApplyImageEditCopyLeavesTheOriginalAndRegistersASibling(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	sourceID, sourcePath := seedLibraryImage(t, session, "photo.jpg", 48, 32)
	beforeBytes, err := os.ReadFile(sourcePath)
	if err != nil {
		t.Fatalf("read original: %v", err)
	}
	beforeInfo, err := os.Stat(sourcePath)
	if err != nil {
		t.Fatalf("stat original: %v", err)
	}

	result, err := manager.ApplyImageEdit(ApplyImageEditInput{AssetID: sourceID, Mode: ImageEditModeCopy, Rotation: 90})
	if err != nil {
		t.Fatalf("ApplyImageEdit: %v", err)
	}

	if !result.Created {
		t.Error("copy mode reported Created=false")
	}
	// The copy keeps the original's name, so the existing collision rule numbers
	// it rather than reusing the path.
	if result.RelativePath != "photo (1).jpg" || result.FileName != "photo (1).jpg" {
		t.Errorf("copy landed at %q / %q, want photo (1).jpg", result.RelativePath, result.FileName)
	}
	if result.PreviewStatus != "pending" {
		t.Errorf("preview status = %q, want pending so the renderer shows a generating state", result.PreviewStatus)
	}

	// The original is byte-for-byte and timestamp-for-timestamp untouched.
	afterBytes, err := os.ReadFile(sourcePath)
	if err != nil {
		t.Fatalf("re-read original: %v", err)
	}
	if !bytes.Equal(beforeBytes, afterBytes) {
		t.Error("copy mode modified the original file's bytes")
	}
	afterInfo, err := os.Stat(sourcePath)
	if err != nil {
		t.Fatalf("re-stat original: %v", err)
	}
	if !afterInfo.ModTime().Equal(beforeInfo.ModTime()) {
		t.Errorf("original mtime moved from %v to %v", beforeInfo.ModTime(), afterInfo.ModTime())
	}

	// The sibling is a decodable JPEG whose dimensions follow the quarter turn.
	copyPath := filepath.Join(session.root, filepath.FromSlash(result.RelativePath))
	copyFile, err := os.Open(copyPath)
	if err != nil {
		t.Fatalf("open copy: %v", err)
	}
	decoded, format, decodeErr := image.Decode(copyFile)
	_ = copyFile.Close()
	if decodeErr != nil {
		t.Fatalf("the copy does not decode: %v", decodeErr)
	}
	if format != "jpeg" {
		t.Errorf("copy format = %q, want jpeg", format)
	}
	if decoded.Bounds().Dx() != 32 || decoded.Bounds().Dy() != 48 {
		t.Errorf("copy size = %dx%d, want the rotated 32x48", decoded.Bounds().Dx(), decoded.Bounds().Dy())
	}
	if result.Width != 32 || result.Height != 48 {
		t.Errorf("result size = %dx%d, want 32x48", result.Width, result.Height)
	}

	// The copy is a normal library asset, indexed under the returned identity.
	var indexedPath, availability string
	if err := session.store.db.QueryRowContext(session.ctx,
		`SELECT relative_path,availability FROM assets WHERE id=?`, result.AssetID).
		Scan(&indexedPath, &availability); err != nil {
		t.Fatalf("read back the copy's row: %v", err)
	}
	if indexedPath != "photo (1).jpg" || availability != "active" {
		t.Errorf("indexed as %q/%q, want photo (1).jpg/active", indexedPath, availability)
	}

	// URL shape and cache-busting keys, character for character. The keys embed
	// the freshly indexed size and mtime, which is what makes the grid and the
	// WebView drop the old decoded bitmap.
	library := string(session.manifest.LibraryID)
	wantThumbnail := "/__local-library/thumbnail/" + string(result.AssetID) + "?library=" + library +
		"&v=" + derivativeCacheKey(result.AssetID, result.ModifiedAtNS, result.ByteSize, derivativeThumbnail)
	wantPreview := "/__local-library/preview/" + string(result.AssetID) + "?library=" + library +
		"&v=" + derivativeCacheKey(result.AssetID, result.ModifiedAtNS, result.ByteSize, derivativePreview)
	wantOriginal := "/__local-library/original/" + string(result.AssetID) + "?library=" + library +
		"&v=" + strconv.FormatInt(result.ModifiedAtNS, 10)
	if result.ThumbnailURL != wantThumbnail {
		t.Errorf("thumbnail url = %q, want %q", result.ThumbnailURL, wantThumbnail)
	}
	if result.PreviewURL != wantPreview {
		t.Errorf("preview url = %q, want %q", result.PreviewURL, wantPreview)
	}
	if result.OriginalURL != wantOriginal {
		t.Errorf("original url = %q, want %q", result.OriginalURL, wantOriginal)
	}
}

// The in-place branch goes through the same helper, so it must still reuse the
// source path, report Created=false and emit the update event: a refactor that
// routed it through the copy collision rule would silently rename every saved
// edit.
func TestApplyImageEditOverwriteKeepsItsPathAndEvent(t *testing.T) {
	var mu sync.Mutex
	var kinds []string
	manager, session := newIndexedTestLibrary(t, func(event LocalLibraryEvent) {
		// The daily backup scheduler rides along on these kinds; only the edit
		// event itself is under test here.
		if event.Kind != "assets_imported" && event.Kind != "asset_updated" {
			return
		}
		mu.Lock()
		kinds = append(kinds, event.Kind)
		mu.Unlock()
	})
	sourceID, sourcePath := seedLibraryImage(t, session, "photo.jpg", 48, 32)

	result, err := manager.ApplyImageEdit(ApplyImageEditInput{AssetID: sourceID, Mode: ImageEditModeOverwrite, Rotation: 90})
	if err != nil {
		t.Fatalf("ApplyImageEdit: %v", err)
	}
	if result.Created {
		t.Error("overwrite mode reported Created=true")
	}
	if result.RelativePath != "photo.jpg" || result.AssetID != sourceID {
		t.Errorf("overwrite wrote %q as %q, want photo.jpg as %q", result.RelativePath, result.AssetID, sourceID)
	}
	if _, err := os.Stat(filepath.Join(session.root, "photo (1).jpg")); !os.IsNotExist(err) {
		t.Error("overwrite mode left a numbered sibling behind")
	}
	info, err := os.Stat(sourcePath)
	if err != nil {
		t.Fatalf("stat overwritten original: %v", err)
	}
	if result.ByteSize != info.Size() || result.ModifiedAtNS != info.ModTime().UnixNano() {
		t.Errorf("result reports %d/%d, want the file's %d/%d",
			result.ByteSize, result.ModifiedAtNS, info.Size(), info.ModTime().UnixNano())
	}

	mu.Lock()
	defer mu.Unlock()
	if len(kinds) != 1 || kinds[0] != "asset_updated" {
		t.Errorf("events = %v, want exactly one asset_updated", kinds)
	}
}
