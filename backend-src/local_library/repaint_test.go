package local_library

import (
	"bytes"
	"image"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func repaintPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	data, err := encodeEditedImage("png", newTestImage(width, height))
	if err != nil {
		t.Fatalf("encode the repaint fixture: %v", err)
	}
	return data
}

// The core contract: the source photo is not touched, the result lands beside it
// under the proposed name, and the edge back to the source is recorded.
func TestRegisterRepaintResultKeepsTheOriginalAndRecordsTheEdge(t *testing.T) {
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

	result, err := manager.RegisterRepaintResult(RegisterRepaintResultInput{
		SourceAssetID: sourceID,
		FileName:      "photo_repaint_1a2b3c4d.png",
		Data:          repaintPNG(t, 40, 30),
		Provider:      "openai",
		Model:         "gpt-image-1",
		Prompt:        "把天空换成日落",
		ImageSize:     "1024x1024",
	})
	if err != nil {
		t.Fatalf("RegisterRepaintResult: %v", err)
	}

	if result.SourceAssetID != sourceID || result.AssetID == sourceID || result.AssetID == "" {
		t.Errorf("result identity = %q from %q, want a new asset derived from %q", result.AssetID, result.SourceAssetID, sourceID)
	}
	if result.RelativePath != "photo_repaint_1a2b3c4d.png" || result.FileName != "photo_repaint_1a2b3c4d.png" {
		t.Errorf("result path = %q/%q, want the proposed name in the source folder", result.RelativePath, result.FileName)
	}
	if result.Kind != assetDerivationKindRepaint || result.DerivationID == "" {
		t.Errorf("result is missing its derivation identity: %+v", result)
	}
	if result.Width != 40 || result.Height != 30 {
		t.Errorf("result size = %dx%d, want the generated 40x30", result.Width, result.Height)
	}
	if result.PreviewStatus != "pending" {
		t.Errorf("preview status = %q, want pending", result.PreviewStatus)
	}
	if result.ThumbnailURL == "" || result.PreviewURL == "" || result.OriginalURL == "" {
		t.Errorf("result is missing urls: %+v", result)
	}

	// The original is byte-for-byte and timestamp-for-timestamp untouched.
	afterBytes, err := os.ReadFile(sourcePath)
	if err != nil {
		t.Fatalf("re-read original: %v", err)
	}
	if !bytes.Equal(beforeBytes, afterBytes) {
		t.Error("repaint modified the source photo's bytes")
	}
	afterInfo, err := os.Stat(sourcePath)
	if err != nil {
		t.Fatalf("re-stat original: %v", err)
	}
	if !afterInfo.ModTime().Equal(beforeInfo.ModTime()) {
		t.Errorf("source mtime moved from %v to %v", beforeInfo.ModTime(), afterInfo.ModTime())
	}

	// The written file really is the generated PNG, in the source's folder.
	resultPath := filepath.Join(session.root, filepath.FromSlash(result.RelativePath))
	file, err := os.Open(resultPath)
	if err != nil {
		t.Fatalf("open result: %v", err)
	}
	decoded, format, decodeErr := image.Decode(file)
	_ = file.Close()
	if decodeErr != nil {
		t.Fatalf("the result does not decode: %v", decodeErr)
	}
	if format != "png" || decoded.Bounds().Dx() != 40 || decoded.Bounds().Dy() != 30 {
		t.Errorf("result file = %s %dx%d, want png 40x30", format, decoded.Bounds().Dx(), decoded.Bounds().Dy())
	}

	// The edge is queryable in both directions, with the provider metadata.
	history, err := manager.ListAssetDerivations(sourceID)
	if err != nil {
		t.Fatalf("ListAssetDerivations(source): %v", err)
	}
	if len(history.Items) != 1 {
		t.Fatalf("source history has %d entries, want 1", len(history.Items))
	}
	entry := history.Items[0]
	if entry.AssetID != result.AssetID || entry.ID != result.DerivationID ||
		entry.Provider != "openai" || entry.Model != "gpt-image-1" ||
		entry.Prompt != "把天空换成日落" || entry.ImageSize != "1024x1024" {
		t.Errorf("history entry = %+v, want the recorded repaint metadata", entry)
	}

	origin, err := manager.ListAssetDerivations(result.AssetID)
	if err != nil {
		t.Fatalf("ListAssetDerivations(result): %v", err)
	}
	if origin.Source == nil || origin.Source.AssetID != sourceID {
		t.Errorf("result origin = %+v, want the source photo", origin.Source)
	}
	if origin.Source != nil && origin.Source.Prompt != "把天空换成日落" {
		t.Errorf("origin dropped the prompt: %+v", origin.Source)
	}
}

// A name collision is numbered around, never overwritten: the file already on
// disk keeps its bytes.
func TestRegisterRepaintResultNumbersAroundAnExistingFile(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	sourceID, _ := seedLibraryImage(t, session, "photo.jpg", 48, 32)
	taken := filepath.Join(session.root, "photo_repaint_1a2b3c4d.png")
	if err := os.WriteFile(taken, []byte("not a repaint"), 0o600); err != nil {
		t.Fatalf("occupy the proposed name: %v", err)
	}

	result, err := manager.RegisterRepaintResult(RegisterRepaintResultInput{
		SourceAssetID: sourceID,
		FileName:      "photo_repaint_1a2b3c4d.png",
		Data:          repaintPNG(t, 24, 24),
		Prompt:        "风格化",
	})
	if err != nil {
		t.Fatalf("RegisterRepaintResult: %v", err)
	}
	if result.RelativePath != "photo_repaint_1a2b3c4d (1).png" {
		t.Errorf("result path = %q, want the numbered sibling", result.RelativePath)
	}
	kept, err := os.ReadFile(taken)
	if err != nil {
		t.Fatalf("re-read the occupied name: %v", err)
	}
	if string(kept) != "not a repaint" {
		t.Errorf("the existing file was overwritten: %q", kept)
	}
}

// The result follows the source into its subfolder rather than landing at the
// library root.
func TestRegisterRepaintResultStaysInTheSourceFolder(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	sourceID, _ := seedLibraryImage(t, session, "trip/photo.jpg", 48, 32)

	result, err := manager.RegisterRepaintResult(RegisterRepaintResultInput{
		SourceAssetID: sourceID,
		FileName:      "photo_repaint_1a2b3c4d.png",
		Data:          repaintPNG(t, 16, 16),
		Prompt:        "旅行海报",
	})
	if err != nil {
		t.Fatalf("RegisterRepaintResult: %v", err)
	}
	if result.RelativePath != "trip/photo_repaint_1a2b3c4d.png" {
		t.Errorf("result path = %q, want trip/photo_repaint_1a2b3c4d.png", result.RelativePath)
	}
	if _, err := os.Stat(filepath.Join(session.root, "trip", "photo_repaint_1a2b3c4d.png")); err != nil {
		t.Errorf("result is not in the source folder: %v", err)
	}
}

// Every guard that must fire before anything is written.
func TestRegisterRepaintResultRejectsInvalidRequests(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	sourceID, sourcePath := seedLibraryImage(t, session, "photo.jpg", 48, 32)
	videoID, _ := seedLibraryImage(t, session, "clip.mp4", 32, 32)
	if _, err := session.store.db.ExecContext(session.ctx,
		`UPDATE assets SET format='mp4',extension='.mp4' WHERE id=?`, videoID); err != nil {
		t.Fatalf("reclassify the video fixture: %v", err)
	}
	missingID, _ := seedLibraryImage(t, session, "gone.jpg", 32, 32)
	if _, err := session.store.db.ExecContext(session.ctx,
		`UPDATE assets SET availability='missing' WHERE id=?`, missingID); err != nil {
		t.Fatalf("mark the asset missing: %v", err)
	}

	cases := []struct {
		name  string
		input RegisterRepaintResultInput
	}{
		{"unknown source", RegisterRepaintResultInput{SourceAssetID: "no-such-asset", FileName: "a.png", Data: repaintPNG(t, 8, 8)}},
		{"malformed source", RegisterRepaintResultInput{SourceAssetID: "../etc", FileName: "a.png", Data: repaintPNG(t, 8, 8)}},
		{"video source", RegisterRepaintResultInput{SourceAssetID: videoID, FileName: "a.png", Data: repaintPNG(t, 8, 8)}},
		{"unavailable source", RegisterRepaintResultInput{SourceAssetID: missingID, FileName: "a.png", Data: repaintPNG(t, 8, 8)}},
		{"escaping file name", RegisterRepaintResultInput{SourceAssetID: sourceID, FileName: "../escape.png", Data: repaintPNG(t, 8, 8)}},
		{"absolute file name", RegisterRepaintResultInput{SourceAssetID: sourceID, FileName: "C:\\escape.png", Data: repaintPNG(t, 8, 8)}},
		{"empty payload", RegisterRepaintResultInput{SourceAssetID: sourceID, FileName: "a.png"}},
		{"oversized prompt", RegisterRepaintResultInput{SourceAssetID: sourceID, FileName: "a.png", Data: repaintPNG(t, 8, 8), Prompt: strings.Repeat("x", maxRepaintPromptLength+1)}},
	}
	for _, testCase := range cases {
		if _, err := manager.RegisterRepaintResult(testCase.input); err == nil {
			t.Errorf("%s: RegisterRepaintResult accepted the request", testCase.name)
		}
	}
	// None of the refusals wrote anything, and the source is untouched.
	entries, err := os.ReadDir(session.root)
	if err != nil {
		t.Fatalf("read library root: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), "a") || strings.HasPrefix(entry.Name(), "escape") {
			t.Errorf("a rejected request left %q behind", entry.Name())
		}
	}
	if _, err := os.Stat(sourcePath); err != nil {
		t.Fatalf("a rejected request disturbed the source: %v", err)
	}
}

// Two results proposed with the same name are serialized by the shared file
// mutation lock: both land, at distinct paths, and neither overwrites the other.
func TestRegisterRepaintResultNeverOverwritesUnderConcurrency(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	sourceID, _ := seedLibraryImage(t, session, "photo.jpg", 48, 32)
	first := repaintPNG(t, 20, 20)
	second := repaintPNG(t, 21, 21)

	var wg sync.WaitGroup
	results := make([]RepaintResultDTO, 2)
	errors := make([]error, 2)
	for index, payload := range [][]byte{first, second} {
		wg.Add(1)
		go func(slot int, data []byte) {
			defer wg.Done()
			results[slot], errors[slot] = manager.RegisterRepaintResult(RegisterRepaintResultInput{
				SourceAssetID: sourceID,
				FileName:      "photo_repaint_deadbeef.png",
				Data:          data,
				Prompt:        "并发",
			})
		}(index, payload)
	}
	wg.Wait()

	paths := map[string]bool{}
	for index, err := range errors {
		if err != nil {
			t.Fatalf("concurrent repaint %d failed: %v", index, err)
		}
		if paths[results[index].RelativePath] {
			t.Fatalf("both results landed at %q, so one overwrote the other", results[index].RelativePath)
		}
		paths[results[index].RelativePath] = true
	}
	if len(paths) != 2 {
		t.Fatalf("paths = %v, want two distinct files", paths)
	}
	// Both payloads survived: the sizes of the two written files are exactly the
	// sizes the two requests produced.
	written := map[int64]bool{}
	for relative := range paths {
		info, err := os.Stat(filepath.Join(session.root, filepath.FromSlash(relative)))
		if err != nil {
			t.Fatalf("stat %s: %v", relative, err)
		}
		written[info.Size()] = true
	}
	if !written[int64(len(first))] || !written[int64(len(second))] {
		t.Errorf("file sizes = %v, want both payload sizes %d and %d", written, len(first), len(second))
	}

	history, err := manager.ListAssetDerivations(sourceID)
	if err != nil {
		t.Fatalf("ListAssetDerivations: %v", err)
	}
	if len(history.Items) != 2 {
		t.Errorf("source history has %d entries, want both results recorded", len(history.Items))
	}
}

// Every repaint result carries the「AI改图」tag so the generated images are
// findable as a group, and a second result reuses that one tag row instead of
// piling up same-named tags.
func TestRegisterRepaintResultTagsTheResultWithOneSharedTag(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	sourceID, _ := seedLibraryImage(t, session, "photo.jpg", 48, 32)

	first, err := manager.RegisterRepaintResult(RegisterRepaintResultInput{
		SourceAssetID: sourceID, FileName: "photo_repaint_aaaa1111.png", Data: repaintPNG(t, 20, 20),
	})
	if err != nil {
		t.Fatalf("RegisterRepaintResult(first): %v", err)
	}
	second, err := manager.RegisterRepaintResult(RegisterRepaintResultInput{
		SourceAssetID: sourceID, FileName: "photo_repaint_bbbb2222.png", Data: repaintPNG(t, 21, 21),
	})
	if err != nil {
		t.Fatalf("RegisterRepaintResult(second): %v", err)
	}

	var tagRows int
	if err := session.store.db.QueryRowContext(session.ctx, `SELECT COUNT(*) FROM tags WHERE name_key=?`, "ai改图").Scan(&tagRows); err != nil {
		t.Fatalf("count the auto tag: %v", err)
	}
	if tagRows != 1 {
		t.Errorf("auto tag rows = %d, want exactly one shared tag", tagRows)
	}
	for _, result := range []RepaintResultDTO{first, second} {
		var attached int
		if err := session.store.db.QueryRowContext(session.ctx,
			`SELECT COUNT(*) FROM asset_tags at JOIN tags t ON t.id=at.tag_id WHERE at.asset_id=? AND t.name_key=?`,
			result.AssetID, "ai改图").Scan(&attached); err != nil {
			t.Fatalf("count tags on %s: %v", result.AssetID, err)
		}
		if attached != 1 {
			t.Errorf("result %s has %d auto tags, want 1", result.AssetID, attached)
		}
	}
	// The tag is a normal library tag: the source photo was not tagged, and the
	// list exposes the two generated assets under one entry.
	var sourceTagged int
	if err := session.store.db.QueryRowContext(session.ctx, `SELECT COUNT(*) FROM asset_tags WHERE asset_id=?`, sourceID).Scan(&sourceTagged); err != nil {
		t.Fatalf("count tags on the source: %v", err)
	}
	if sourceTagged != 0 {
		t.Errorf("the source photo picked up %d tags, want none", sourceTagged)
	}
	tags, err := manager.ListTags()
	if err != nil {
		t.Fatalf("ListTags: %v", err)
	}
	for _, tag := range tags {
		if tag.Name == assetDerivationRepaintTagName {
			if tag.AssetCount != 2 {
				t.Errorf("auto tag count = %d, want 2", tag.AssetCount)
			}
			return
		}
	}
	t.Errorf("ListTags does not contain the %q tag: %+v", assetDerivationRepaintTagName, tags)
}

// The auto tag attaches to a tag the user already created under the same name
// instead of failing on the UNIQUE constraint or creating a near-duplicate.
func TestRegisterRepaintResultReusesAUserTagOfTheSameName(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	sourceID, _ := seedLibraryImage(t, session, "photo.jpg", 48, 32)
	existing, err := manager.CreateTag("AI改图", "#22C55E")
	if err != nil {
		t.Fatalf("CreateTag: %v", err)
	}

	result, err := manager.RegisterRepaintResult(RegisterRepaintResultInput{
		SourceAssetID: sourceID, FileName: "photo_repaint_cccc3333.png", Data: repaintPNG(t, 22, 22),
	})
	if err != nil {
		t.Fatalf("RegisterRepaintResult: %v", err)
	}
	var tagID, color string
	if err := session.store.db.QueryRowContext(session.ctx,
		`SELECT t.id,t.color FROM asset_tags at JOIN tags t ON t.id=at.tag_id WHERE at.asset_id=?`, result.AssetID).Scan(&tagID, &color); err != nil {
		t.Fatalf("read the result's tag: %v", err)
	}
	if tagID != existing.ID || color != "#22C55E" {
		t.Errorf("result tagged with %s/%s, want the user's own %s/#22C55E", tagID, color, existing.ID)
	}
}
