package local_library

import (
	"context"
	"database/sql"
	"testing"
	"time"
)

// The EXIF backfill exists because "no exif row" is ambiguous: it covers both a
// file that carries no EXIF at all and one whose parse failed (a corrupt IFD
// chain used to abort the whole decode). The store has to be able to find those
// assets, write recovered metadata back, and leave every column it has no value
// for untouched.
func TestBackfillAssetEXIF(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	file := indexedFile{
		ID: "photo", RelativePath: "a.jpg", PathKey: "a.jpg", FolderPath: "",
		FileName: "a.jpg", Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg",
		ByteSize: 10, ModifiedAtNS: 1, Orientation: 1, FrameCount: 1,
		PreviewStatus: "ready", MetadataStatus: "ready",
	}
	assetID, _, err := store.upsertAsset(ctx, file, "token")
	if err != nil {
		t.Fatalf("upsertAsset: %v", err)
	}

	candidates, err := store.assetsMissingEXIF(ctx)
	if err != nil {
		t.Fatalf("assetsMissingEXIF: %v", err)
	}
	if len(candidates) != 1 || candidates[0].ID != assetID {
		t.Fatalf("candidates = %+v, want the seeded asset", candidates)
	}

	iso := 80
	aperture, shutter, focal := 1.8, 0.007472354, 5.59
	captured := time.Date(2026, 9, 13, 10, 0, 0, 0, time.UTC)
	metadata := exifMetadata{
		CameraMake: "OPPO", ISO: &iso, Aperture: &aperture,
		ShutterSeconds: &shutter, FocalLengthMM: &focal,
		RawJSON: `{"FNumber":"\"1800/1000\""}`,
	}
	if err := store.backfillAssetEXIF(ctx, assetID, metadata, 6, &captured); err != nil {
		t.Fatalf("backfillAssetEXIF: %v", err)
	}

	// The row is written, so the asset stops being a candidate.
	candidates, err = store.assetsMissingEXIF(ctx)
	if err != nil {
		t.Fatalf("assetsMissingEXIF after backfill: %v", err)
	}
	if len(candidates) != 0 {
		t.Fatalf("candidates after backfill = %+v, want none", candidates)
	}
	var orientation int
	var capturedAt sql.NullInt64
	if err := store.db.QueryRowContext(ctx, `SELECT orientation,captured_at FROM assets WHERE id=?`, assetID).Scan(&orientation, &capturedAt); err != nil {
		t.Fatalf("read asset: %v", err)
	}
	if orientation != 6 {
		t.Errorf("orientation = %d, want 6", orientation)
	}
	if !capturedAt.Valid || capturedAt.Int64 != captured.UnixMilli() {
		t.Errorf("captured_at = %+v, want %d", capturedAt, captured.UnixMilli())
	}

	// A file that reports no orientation and no capture time must not blank what
	// an earlier pass stored: 0 means "the EXIF carries no usable value here".
	if err := store.backfillAssetEXIF(ctx, assetID, metadata, 0, nil); err != nil {
		t.Fatalf("second backfill: %v", err)
	}
	if err := store.db.QueryRowContext(ctx, `SELECT orientation,captured_at FROM assets WHERE id=?`, assetID).Scan(&orientation, &capturedAt); err != nil {
		t.Fatalf("read asset after second backfill: %v", err)
	}
	if orientation != 6 || !capturedAt.Valid || capturedAt.Int64 != captured.UnixMilli() {
		t.Fatalf("second backfill overwrote stored values: orientation=%d captured=%+v", orientation, capturedAt)
	}
}

// 进度快照是设置页画进度条的来源：没跑过时必须是 idle，开不起来时也不能留下一个
// 假装在跑的 running。
func TestEXIFBackfillStatusStartsIdle(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	defer manager.Close()
	if state := manager.EXIFBackfill().State; state != EXIFBackfillStateIdle {
		t.Fatalf("initial state = %q, want idle", state)
	}
	if _, err := manager.BackfillMissingEXIF(); err == nil {
		t.Fatal("BackfillMissingEXIF without an open library: want an error")
	}
	if state := manager.EXIFBackfill().State; state != EXIFBackfillStateIdle {
		t.Fatalf("state after a failed start = %q, want idle", state)
	}
	// 取消是幂等的：没有在跑也要返回 nil，界面上的取消按钮因此不需要额外判断。
	if err := manager.CancelEXIFBackfill(); err != nil {
		t.Fatalf("CancelEXIFBackfill: %v", err)
	}
}
