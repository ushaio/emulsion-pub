package local_library

import (
	"context"
	"os"
	"strconv"
	"testing"
)

// Schema 25 drops the stored media kind: the grid, the filters and the repair
// actions now decide photo-vs-file from the file extension against a live
// whitelist, so the column and its stale values are gone. Before dropping it the
// migration requeues the rows the old column mislabeled: a readable image that
// was parked as a plain 'file' is flipped back to 'pending' so the next scan
// measures it, and a plugin-only format whose old row carried a
// "plugin required" error has that error cleared so the log stays quiet.
func TestM019RequeuesAndDropsMediaKindColumn(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(internalPath(root), 0o700); err != nil {
		t.Fatalf("create internal dir: %v", err)
	}
	ctx := context.Background()

	store, err := openStoreWithMigration(root, nil, false)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	seeded := []indexedFile{
		{
			ID: "bmp", RelativePath: "photo.bmp", PathKey: "photo.bmp", FileName: "photo.bmp",
			Extension: ".bmp", Format: "bmp", MimeType: "image/bmp",
			ByteSize: 10, ModifiedAtNS: 1, Orientation: 1, FrameCount: 1,
			PreviewStatus: "unavailable", PreviewError: "no decoder is available for this file type",
			MetadataStatus: "unavailable",
		},
		{
			ID: "txt", RelativePath: "notes.txt", PathKey: "notes.txt", FileName: "notes.txt",
			Extension: ".txt", Format: "txt", MimeType: "text/plain",
			ByteSize: 20, ModifiedAtNS: 2, Orientation: 1, FrameCount: 1,
			PreviewStatus: "unavailable", MetadataStatus: "unavailable",
		},
		{
			ID: "3fr", RelativePath: "shot.3fr", PathKey: "shot.3fr", FileName: "shot.3fr",
			Extension: ".3fr", Format: "3fr", MimeType: "image/x-hasselblad-3fr",
			ByteSize: 30, ModifiedAtNS: 3, Orientation: 1, FrameCount: 1,
			PreviewStatus: "unavailable", PreviewError: "decode metadata: image_preview_plugin_required",
			MetadataStatus: "partial",
		},
	}
	for _, file := range seeded {
		if _, _, err := store.upsertAsset(ctx, file, "token-0"); err != nil {
			t.Fatalf("seed %s: %v", file.PathKey, err)
		}
	}
	// Reproduce the old shape: the current schema has no media_kind column, so
	// add one back and stamp the values an older build would have written.
	if _, err := store.db.ExecContext(ctx, `ALTER TABLE assets ADD COLUMN media_kind TEXT NOT NULL DEFAULT 'image'`); err != nil {
		t.Fatalf("add legacy column: %v", err)
	}
	if _, err := store.db.ExecContext(ctx, `UPDATE assets SET media_kind='file' WHERE path_key IN ('photo.bmp','notes.txt')`); err != nil {
		t.Fatalf("stamp legacy kind: %v", err)
	}
	if _, err := store.db.ExecContext(ctx, `UPDATE library_meta SET value='18' WHERE key='schema_version'`); err != nil {
		t.Fatalf("rewind schema version: %v", err)
	}
	store.Close()

	reopened, err := openStoreWithMigration(root, nil, false)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer reopened.Close()

	// A readable image that was parked as a plain file is requeued so it is
	// measured on the next scan.
	var previewStatus, previewError, metadataStatus string
	if err := reopened.db.QueryRowContext(ctx,
		`SELECT preview_status,preview_error,metadata_status FROM assets WHERE path_key='photo.bmp'`).
		Scan(&previewStatus, &previewError, &metadataStatus); err != nil {
		t.Fatalf("read back the requeued row: %v", err)
	}
	if previewStatus != "pending" {
		t.Errorf("photo.bmp preview_status = %q, want pending so the thumbnail is queued", previewStatus)
	}
	if previewError != "" {
		t.Errorf("photo.bmp preview_error = %q, want empty: the row still claims no decoder exists", previewError)
	}
	if metadataStatus != "partial" {
		t.Errorf("photo.bmp metadata_status = %q, want partial until an inspect measures the file", metadataStatus)
	}

	// A non-image format keeps its placeholder.
	var txtStatus string
	if err := reopened.db.QueryRowContext(ctx, `SELECT preview_status FROM assets WHERE path_key='notes.txt'`).Scan(&txtStatus); err != nil {
		t.Fatalf("read back notes.txt: %v", err)
	}
	if txtStatus != "unavailable" {
		t.Errorf("notes.txt preview_status = %q, want unavailable", txtStatus)
	}

	// The plugin-only format keeps its terminal preview (no built-in decoder) but
	// its stale "plugin required" reason is cleared so it stops being logged.
	var rawStatus, rawError string
	if err := reopened.db.QueryRowContext(ctx,
		`SELECT preview_status,preview_error FROM assets WHERE path_key='shot.3fr'`).
		Scan(&rawStatus, &rawError); err != nil {
		t.Fatalf("read back shot.3fr: %v", err)
	}
	if rawStatus != "unavailable" || rawError != "" {
		t.Errorf("shot.3fr = %q/%q, want unavailable/empty: the plugin reason is stale, not an error", rawStatus, rawError)
	}

	// The column itself is gone.
	rows, err := reopened.db.QueryContext(ctx, `PRAGMA table_info(assets)`)
	if err != nil {
		t.Fatalf("pragma table_info: %v", err)
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, columnType string
		var notNull, pk int
		var defaultValue any
		if err := rows.Scan(&cid, &name, &columnType, &notNull, &defaultValue, &pk); err != nil {
			t.Fatalf("scan table_info: %v", err)
		}
		if name == "media_kind" {
			t.Fatal("assets.media_kind still exists after the schema-25 migration")
		}
	}

	var version string
	if err := reopened.db.QueryRowContext(ctx, `SELECT value FROM library_meta WHERE key='schema_version'`).Scan(&version); err != nil {
		t.Fatalf("read schema version: %v", err)
	}
	if version != strconv.Itoa(currentSchemaVersion) {
		t.Errorf("schema_version = %q, want %d", version, currentSchemaVersion)
	}
}

// M018 requeues the RAW previews the old blind-scan extractor gave up on. Such a
// row is worse than a plain failure: it already has a terminal preview_status and
// the scan treats a sized, terminally-failed row as up to date, so fixing the
// extractor alone would never revisit it. The migration is what lets the fix
// reach the files that are already in the index.
func TestM018RequeuesPreviewsThatExceededTheScanLimit(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(internalPath(root), 0o700); err != nil {
		t.Fatalf("create internal dir: %v", err)
	}
	ctx := context.Background()

	store, err := openStoreWithMigration(root, nil, false)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	// The shape the old extractor left behind: indexed as an image, failed, and
	// with no dimensions.
	seeded := []indexedFile{
		{
			ID: "scan-limited", RelativePath: "shot.3fr", PathKey: "shot.3fr", FileName: "shot.3fr",
			Extension: ".3fr", Format: "3fr", MimeType: "image/x-hasselblad-3fr",
			ByteSize: 212373504, ModifiedAtNS: 1, Orientation: 1, FrameCount: 1,
			PreviewStatus: "unavailable", PreviewError: "decode metadata: RAW exceeds preview scan limit",
			MetadataStatus: "partial",
		},
		{
			ID: "genuinely-broken", RelativePath: "broken.nef", PathKey: "broken.nef", FileName: "broken.nef",
			Extension: ".nef", Format: "nef", MimeType: "image/x-nikon-nef",
			ByteSize: 40, ModifiedAtNS: 2, Orientation: 1, FrameCount: 1,
			PreviewStatus: "unavailable", PreviewError: "decode metadata: RAW contains no decodable embedded JPEG preview",
			MetadataStatus: "partial",
		},
		{
			ID: "already-fine", RelativePath: "good.jpg", PathKey: "good.jpg", FileName: "good.jpg",
			Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg",
			ByteSize: 50, ModifiedAtNS: 3, Orientation: 1, FrameCount: 1,
			PreviewStatus: "ready", MetadataStatus: "ready",
		},
	}
	for _, file := range seeded {
		if _, _, err := store.upsertAsset(ctx, file, "token-0"); err != nil {
			t.Fatalf("seed %s: %v", file.PathKey, err)
		}
	}
	if _, err := store.db.ExecContext(ctx, `UPDATE library_meta SET value='17' WHERE key='schema_version'`); err != nil {
		t.Fatalf("rewind schema version: %v", err)
	}
	store.Close()

	reopened, err := openStoreWithMigration(root, nil, false)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer reopened.Close()

	// The requeued row: pending, so both the scan's unmeasured-image rule and
	// needsThumbnail pick it up, and the stale error is gone so the UI stops
	// showing a reason that no longer applies.
	var previewStatus, previewError, metadataStatus string
	if err := reopened.db.QueryRowContext(ctx,
		`SELECT preview_status,preview_error,metadata_status FROM assets WHERE path_key='shot.3fr'`).
		Scan(&previewStatus, &previewError, &metadataStatus); err != nil {
		t.Fatalf("read back the requeued row: %v", err)
	}
	if previewStatus != "pending" {
		t.Errorf("preview_status = %q, want pending so the file is inspected again", previewStatus)
	}
	if previewError != "" {
		t.Errorf("preview_error = %q, want empty: the old scan-limit reason no longer applies", previewError)
	}
	if metadataStatus != "partial" {
		t.Errorf("metadata_status = %q, want partial until an inspect measures the file", metadataStatus)
	}

	// A RAW that failed for a reason the extractor never had is left alone: this
	// migration is scoped to one failure message, not to every unavailable RAW.
	var brokenStatus, brokenError string
	if err := reopened.db.QueryRowContext(ctx,
		`SELECT preview_status,preview_error FROM assets WHERE path_key='broken.nef'`).
		Scan(&brokenStatus, &brokenError); err != nil {
		t.Fatalf("read back broken.nef: %v", err)
	}
	if brokenStatus != "unavailable" || brokenError == "" {
		t.Errorf("broken.nef = %q/%q, want its original unavailable state", brokenStatus, brokenError)
	}

	// A healthy asset is untouched.
	var goodStatus string
	if err := reopened.db.QueryRowContext(ctx, `SELECT preview_status FROM assets WHERE path_key='good.jpg'`).Scan(&goodStatus); err != nil {
		t.Fatalf("read back good.jpg: %v", err)
	}
	if goodStatus != "ready" {
		t.Errorf("good.jpg preview_status = %q, want ready", goodStatus)
	}

	var version string
	if err := reopened.db.QueryRowContext(ctx, `SELECT value FROM library_meta WHERE key='schema_version'`).Scan(&version); err != nil {
		t.Fatalf("read schema version: %v", err)
	}
	if version != strconv.Itoa(currentSchemaVersion) {
		t.Errorf("schema_version = %q, want %d", version, currentSchemaVersion)
	}
}
