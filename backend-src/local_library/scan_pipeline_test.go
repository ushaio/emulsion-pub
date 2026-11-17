package local_library

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestScanReportsPhasesBeforeThumbnails(t *testing.T) {
	root := t.TempDir()
	writeJPEGFixture(t, filepath.Join(root, "photo.jpg"), 32, 24)
	events := make(chan LocalLibraryEvent, 64)
	m := NewManager(t.TempDir(), func(event LocalLibraryEvent) {
		if event.Kind == "scan_progress" || event.Kind == "scan_completed" || event.Kind == "scan_failed" {
			events <- event
		}
	})
	m.startWatch = func(*librarySession) error { return nil }
	if _, err := m.Create(root, "phase regression", true); err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	seen := make(map[string]bool)
	deadline := time.After(10 * time.Second)
	for {
		select {
		case event := <-events:
			if event.State == nil {
				continue
			}
			scan := event.State.Scan
			if scan.State == "failed" {
				t.Fatal(scan.Error)
			}
			if scan.Phase == "thumbnails" && !seen["reconciling"] {
				t.Fatal("thumbnail phase published before reconciliation")
			}
			seen[scan.Phase] = true
			if event.Kind == "scan_completed" {
				for _, phase := range []string{"discovering", "indexing", "reconciling", "thumbnails"} {
					if !seen[phase] {
						t.Errorf("missing phase %s", phase)
					}
				}
				if scan.Total == nil || scan.Current != 1 || *scan.Total != 1 {
					t.Fatalf("final scan counters: %+v", scan)
				}
				return
			}
		case <-deadline:
			t.Fatal("initialization did not complete")
		}
	}
}

func TestScanCompletesLivePhotoProbeDuringFirstIndex(t *testing.T) {
	database := openTestStore(t)
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "ordinary.jpg")
	writeJPEGFixture(t, path, 32, 24)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	entry := scanFileEntry{Relative: "ordinary.jpg", PathKey: "ordinary.jpg", Absolute: path, Size: info.Size(), ModNS: info.ModTime().UnixNano()}
	file := inspectScanEntryContext(ctx, entry)
	if !file.LivePhoto.Probed || CategoryOfExtension(file.Extension) != CategoryImage {
		t.Fatalf("probe=%+v category=%s", file.LivePhoto, CategoryOfExtension(file.Extension))
	}
	if _, err := database.writeIndexedFiles(ctx, []indexedFile{file}, map[string]*string{"": nil}, "first"); err != nil {
		t.Fatal(err)
	}
	snapshot, err := database.indexSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	classification := classifyScanEntries([]scanFileEntry{entry}, snapshot)
	if len(classification.Changed) != 0 || len(classification.LiveProbes) != 0 {
		t.Fatalf("unchanged file would be read again: changed=%d probes=%d", len(classification.Changed), len(classification.LiveProbes))
	}
}

func TestScanLivePhotoBackfillProgressAndCancellation(t *testing.T) {
	database := openTestStore(t)
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "legacy.jpg")
	writeJPEGFixture(t, path, 32, 24)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	entry := scanFileEntry{Relative: "legacy.jpg", PathKey: "legacy.jpg", Absolute: path, Size: info.Size(), ModNS: info.ModTime().UnixNano()}
	file := inspectScanEntryContext(ctx, entry)
	file.LivePhoto = livePhotoDescriptor{} // Simulate an index created by the old quick probe.
	if _, err := database.writeIndexedFiles(ctx, []indexedFile{file}, map[string]*string{"": nil}, "legacy"); err != nil {
		t.Fatal(err)
	}
	snapshot, err := database.indexSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	session := &librarySession{ctx: ctx, store: database}
	m := NewManager(t.TempDir(), nil)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if err := m.probeLivePhotoBackfill(cancelled, ctx, session, []scanFileEntry{entry}, snapshot, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	var processed int64
	var last string
	if err := m.probeLivePhotoBackfill(ctx, ctx, session, []scanFileEntry{entry}, snapshot, func(n int64, path string) { processed, last = n, path }); err != nil {
		t.Fatal(err)
	}
	if processed != 1 || last != entry.Relative {
		t.Fatalf("progress=%d path=%s", processed, last)
	}
	after, err := database.indexSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !after[entry.PathKey].LivePhotoProbed {
		t.Fatal("completed probe was not persisted")
	}
}

func TestScanPublishesCommittedAssetsBeforeIndexingFinishes(t *testing.T) {
	database := openTestStore(t)
	ctx := context.Background()
	session := &librarySession{ctx: ctx, store: database, sessionID: "progress-test"}
	var counts []int64
	m := NewManager(t.TempDir(), func(event LocalLibraryEvent) {
		if event.Kind != "scan_batch_indexed" {
			return
		}
		active, _, _, err := database.counts(ctx)
		if err != nil {
			t.Error(err)
			return
		}
		if active != event.State.AssetCount {
			t.Errorf("published %d before commit of %d", event.State.AssetCount, active)
		}
		counts = append(counts, active)
	})
	entries := make([]scanFileEntry, 300)
	root := t.TempDir()
	for index := range entries {
		name := fmt.Sprintf("file-%04d.txt", index)
		entries[index] = scanFileEntry{Relative: name, PathKey: name, Absolute: filepath.Join(root, name), Size: 1, ModNS: 1}
	}
	var progress int64
	written, created, err := m.inspectScanEntries(ctx, ctx, session, entries, map[string]*string{"": nil}, "test", func(n int64, _ string) { progress = n })
	if err != nil {
		t.Fatal(err)
	}
	if !created || len(written) != 300 || progress != 300 {
		t.Fatalf("created=%v written=%d progress=%d", created, len(written), progress)
	}
	if len(counts) < 2 || counts[0] <= 0 || counts[0] >= 300 || counts[len(counts)-1] != 300 {
		t.Fatalf("batch counts: %v", counts)
	}
}

// A row can be stale about the file it describes — indexed by a revision that
// did not read this format, or reclassified by a data migration that could not
// measure the file. Size and mtime agree either way, so the diff would otherwise
// park it on the fast path forever. It has to be re-inspected once — and only
// those rows: re-inspecting everything the library cannot read would defeat the
// whole point of the diff.
func TestClassifyScanEntriesReinspectsStaleRows(t *testing.T) {
	entries := []scanFileEntry{
		{Relative: "legacy.bmp", PathKey: "legacy.bmp", Absolute: filepath.Join("library", "legacy.bmp"), Size: 10, ModNS: 1},
		{Relative: "migrated.bmp", PathKey: "migrated.bmp", Absolute: filepath.Join("library", "migrated.bmp"), Size: 20, ModNS: 2},
		{Relative: "unreadable.bmp", PathKey: "unreadable.bmp", Absolute: filepath.Join("library", "unreadable.bmp"), Size: 30, ModNS: 3},
		{Relative: "current.bmp", PathKey: "current.bmp", Absolute: filepath.Join("library", "current.bmp"), Size: 40, ModNS: 4},
		{Relative: "notes.txt", PathKey: "notes.txt", Absolute: filepath.Join("library", "notes.txt"), Size: 50, ModNS: 5},
	}
	snapshot := map[string]assetIndexRow{
		// Indexed before BMP had a decoder: the schema-25 migration flips such
		// rows to pending so the scan re-measures them.
		"legacy.bmp": {ID: "legacy", Availability: "active", ByteSize: 10, ModifiedAtNS: 1, Extension: ".bmp", PreviewStatus: "pending"},
		// What the re-queue leaves behind: a readable image with no dimensions.
		"migrated.bmp": {ID: "migrated", Availability: "active", ByteSize: 20, ModifiedAtNS: 2, Extension: ".bmp", PreviewStatus: "pending"},
		// A decode that already failed records width 0 too, and must not be
		// re-decoded on every single scan.
		"unreadable.bmp": {ID: "unreadable", Availability: "active", ByteSize: 30, ModifiedAtNS: 3, Extension: ".bmp", PreviewStatus: "unavailable"},
		// Measured and ready: nothing to do.
		"current.bmp": {ID: "current", Availability: "active", ByteSize: 40, ModifiedAtNS: 4, Extension: ".bmp", PreviewStatus: "ready", Width: 800, HasColors: true},
		// Not a format the library reads at all.
		"notes.txt": {ID: "notes", Availability: "active", ByteSize: 50, ModifiedAtNS: 5, Extension: ".txt", PreviewStatus: "unavailable"},
	}

	classification := classifyScanEntries(entries, snapshot)
	changed := make(map[string]bool, len(classification.Changed))
	for _, entry := range classification.Changed {
		changed[entry.PathKey] = true
	}
	if !changed["legacy.bmp"] {
		t.Error("a readable image left at zero dimensions was left on the fast path")
	}
	if !changed["migrated.bmp"] {
		t.Error("a reclassified row with no dimensions was left on the fast path, so it would never be measured")
	}
	if changed["unreadable.bmp"] {
		t.Error("an image whose decode already failed was re-inspected again; a corrupt file must not be decoded on every scan")
	}
	if changed["current.bmp"] {
		t.Error("an already measured image was re-inspected for no reason")
	}
	if changed["notes.txt"] {
		t.Error("an unsupported extension was re-inspected; the backfill must stay limited to extensions the library reads")
	}
	if classification.UnchangedHit != 3 {
		t.Errorf("UnchangedHit = %d, want 3", classification.UnchangedHit)
	}
	if len(classification.Thumbnails) != 0 {
		t.Errorf("Thumbnails = %v, want none: a re-inspected file queues its thumbnail from the write result", classification.Thumbnails)
	}
}

// The whole backfill against a real store and a real BMP on disk: a row written
// before BMP had a decoder is classified as changed, re-inspected, rewritten as
// an image with a pending preview, and the next scan leaves it alone. This is
// the path a library indexed before the format existed takes — there is no
// manual step, activating the library runs this scan.
func TestScanBackfillsABMPIndexedBeforeItsFormatWasSupported(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	const width, height = 37, 19
	path := writeBMPFixture(t, "legacy.bmp", width, height, nil)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat %s: %v", path, err)
	}
	entry := scanFileEntry{
		Relative: "legacy.bmp", PathKey: "legacy.bmp", Absolute: path,
		Size: info.Size(), ModNS: info.ModTime().UnixNano(),
	}

	// What the index holds today: the schema-25 migration has flipped the row to
	// 'pending' but nothing has measured it yet, because BMP was an opaque "file"
	// when the row was written.
	stale := indexedFile{
		ID: "stale-bmp", RelativePath: "legacy.bmp", PathKey: "legacy.bmp", FolderPath: "",
		FileName: "legacy.bmp", Extension: ".bmp", Format: "bmp", MimeType: "image/bmp",
		ByteSize: info.Size(), ModifiedAtNS: info.ModTime().UnixNano(),
		Orientation: 1, FrameCount: 1, PreviewStatus: "pending", MetadataStatus: "partial",
	}
	if _, _, err := store.upsertAsset(ctx, stale, "token-0"); err != nil {
		t.Fatalf("seeding the stale row: %v", err)
	}
	snapshot, err := store.indexSnapshot(ctx)
	if err != nil {
		t.Fatalf("indexSnapshot: %v", err)
	}
	seeded, ok := snapshot[entry.PathKey]
	if !ok {
		t.Fatal("the seeded row is missing from the index snapshot")
	}
	if seeded.Availability != "active" || seeded.Extension != ".bmp" || seeded.PreviewStatus != "pending" {
		t.Fatalf("seeded row = (availability %q, extension %q, preview %q), want (active, .bmp, pending)", seeded.Availability, seeded.Extension, seeded.PreviewStatus)
	}

	classification := classifyScanEntries([]scanFileEntry{entry}, snapshot)
	if len(classification.Changed) != 1 {
		t.Fatalf("Changed = %d entries, want 1: the stale row was left on the fast path", len(classification.Changed))
	}

	written, err := store.writeIndexedFiles(ctx, []indexedFile{inspectScanEntry(entry)}, map[string]*string{"": nil}, "token-1")
	if err != nil {
		t.Fatalf("writeIndexedFiles: %v", err)
	}
	if len(written) != 1 || !written[0].NeedsPreview {
		t.Fatalf("write results = %+v, want one result with NeedsPreview set so the thumbnail is queued", written)
	}

	var previewStatus, mimeType, extension string
	var storedWidth, storedHeight int
	if err := store.db.QueryRowContext(ctx, `SELECT preview_status,mime_type,width,height,extension FROM assets WHERE path_key=?`, entry.PathKey).
		Scan(&previewStatus, &mimeType, &storedWidth, &storedHeight, &extension); err != nil {
		t.Fatalf("read back the rewritten row: %v", err)
	}
	if CategoryOfExtension(extension) != CategoryImage {
		t.Errorf("category = %q, want image: the grid keys its photo/file decision off the extension", CategoryOfExtension(extension))
	}
	if previewStatus != "pending" {
		t.Errorf("preview_status = %q, want pending", previewStatus)
	}
	if mimeType != "image/bmp" || storedWidth != width || storedHeight != height {
		t.Errorf("row = (%s, %dx%d), want (image/bmp, %dx%d)", mimeType, storedWidth, storedHeight, width, height)
	}

	// The backfill must terminate: a row it already rewrote is unchanged again.
	next, err := store.indexSnapshot(ctx)
	if err != nil {
		t.Fatalf("indexSnapshot after the rewrite: %v", err)
	}
	if again := classifyScanEntries([]scanFileEntry{entry}, next); len(again.Changed) != 0 {
		t.Errorf("the second scan re-inspected the row again (%d entries); the backfill does not terminate", len(again.Changed))
	}
}
