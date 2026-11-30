package local_library

import (
	"context"
	"path/filepath"
	"testing"
)

// 升级到新色卡算法后，一张「缩略图已就绪、但色卡是旧算法写的」资产必须被排队重算
// 一次；写回后 dominant_colors_version 跟上，同一张图不会再被排队。这条「按资产
// 版本推进」的规则正是新建资源库不会重复触发的原因：新库的资产天生就是当前版本，
// 库里没有任何一行的版本号落后。
func TestNeedsThumbnailRefreshesStalePaletteOnce(t *testing.T) {
	stale := assetIndexRow{ID: "stale", PreviewStatus: "ready", HasColors: true, HasColorsStale: true}
	if !needsThumbnail(stale) {
		t.Fatal("旧版色卡没有排队重算：升级后色卡会一直是旧算法的结果")
	}
	stale.HasColorsStale = false // 写回后 dominant_colors_version == dominantColorVersion
	if needsThumbnail(stale) {
		t.Fatal("色卡已按当前算法写回，却被再次排队：每次开库都会重算一遍")
	}
	// 从未产出色卡的资产走既有路径（空卡 = 未完成），与本次升级无关。
	if !needsThumbnail(assetIndexRow{ID: "empty", PreviewStatus: "ready"}) {
		t.Fatal("空色卡没有被排队，缩略图阶段会漏掉它")
	}
	// 解码已永久失败的资产不参与重算，否则每次开库都会重试一个坏文件。
	if needsThumbnail(assetIndexRow{ID: "dead", PreviewStatus: "unavailable", HasColors: true, HasColorsStale: true}) {
		t.Fatal("永久失败的资产被重新排队")
	}
}

// classifyScanEntries 要在同一次扫描里标出 RefreshColors，让缩略图阶段绕过缓存
// 重算色卡；版本跟上的下一次扫描必须彻底安静。
func TestClassifyScanEntriesRefreshesStalePaletteOnce(t *testing.T) {
	entries := []scanFileEntry{
		{Relative: "a.jpg", PathKey: "a.jpg", Absolute: filepath.Join("library", "a.jpg"), Size: 10, ModNS: 1},
		{Relative: "b.jpg", PathKey: "b.jpg", Absolute: filepath.Join("library", "b.jpg"), Size: 20, ModNS: 2},
	}
	snapshot := map[string]assetIndexRow{
		"a.jpg": {ID: "a", Availability: "active", ByteSize: 10, ModifiedAtNS: 1, Extension: ".jpg", PreviewStatus: "ready", Width: 800, HasColors: true, HasColorsStale: true},
		"b.jpg": {ID: "b", Availability: "active", ByteSize: 20, ModifiedAtNS: 2, Extension: ".jpg", PreviewStatus: "ready", Width: 800, HasColors: true},
	}

	classification := classifyScanEntries(entries, snapshot)
	if len(classification.Thumbnails) != 1 || classification.Thumbnails[0].ID != "a" {
		t.Fatalf("thumbnails = %+v, want only the stale palette", classification.Thumbnails)
	}
	if !classification.Thumbnails[0].RefreshColors {
		t.Error("旧色卡没有标记 RefreshColors：缩略图阶段会命中缓存，色卡永远不会更新")
	}

	// 重算写回后的样子：版本已经跟上，这一轮必须没有任何排队。
	snapshot["a.jpg"] = assetIndexRow{ID: "a", Availability: "active", ByteSize: 10, ModifiedAtNS: 1, Extension: ".jpg", PreviewStatus: "ready", Width: 800, HasColors: true}
	if again := classifyScanEntries(entries, snapshot); len(again.Thumbnails) != 0 {
		t.Fatalf("重算后又排队了 %d 个：每次开库都会重算一遍", len(again.Thumbnails))
	}
}

// indexSnapshot 是版本号的唯一入口：SELECT 的列序错一位就会永远认为「不需要重算」，
// 而编译器和 go vet 都看不出这种错。
func TestIndexSnapshotReportsStalePaletteVersion(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	file := indexedFile{
		RelativePath: "a.jpg", PathKey: "a.jpg", FolderPath: "",
		FileName: "a.jpg", Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg",
		ByteSize: 10, ModifiedAtNS: 1, Orientation: 1, FrameCount: 1,
		PreviewStatus: "ready", MetadataStatus: "ready",
	}
	assetID, _, err := store.upsertAsset(ctx, file, "token-1")
	if err != nil {
		t.Fatalf("upsertAsset: %v", err)
	}
	if _, err := store.db.ExecContext(ctx,
		`UPDATE assets SET preview_status='ready', dominant_colors=?, dominant_colors_version=? WHERE id=?`,
		`["#f7ca4a","#e8813a"]`, dominantColorVersion-1, assetID); err != nil {
		t.Fatalf("seed stale card: %v", err)
	}

	snapshot, err := store.indexSnapshot(ctx)
	if err != nil {
		t.Fatalf("indexSnapshot: %v", err)
	}
	row, ok := snapshot["a.jpg"]
	if !ok {
		t.Fatal("snapshot 里没有这张图")
	}
	if !row.HasColors || !row.HasColorsStale {
		t.Fatalf("HasColors=%v HasColorsStale=%v, want true/true", row.HasColors, row.HasColorsStale)
	}

	if _, err := store.db.ExecContext(ctx, `UPDATE assets SET dominant_colors_version=? WHERE id=?`, dominantColorVersion, assetID); err != nil {
		t.Fatalf("stamp current version: %v", err)
	}
	snapshot, err = store.indexSnapshot(ctx)
	if err != nil {
		t.Fatalf("indexSnapshot: %v", err)
	}
	if row = snapshot["a.jpg"]; row.HasColorsStale {
		t.Error("版本号已是当前版本，却仍然报需要重算")
	}
}
