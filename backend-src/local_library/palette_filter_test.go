package local_library

import (
	"context"
	"math"
	"testing"
)

func TestPaletteFilterPaginationAndCombinedFilters(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	for _, fixture := range []struct {
		name, colors string
		rating       int
	}{
		{"a.jpg", `["#d94b4b"]`, 5},
		{"b.jpg", `["#527fc6","#d94b4b"]`, 5},
		{"c.jpg", `["#527fc6"]`, 5},
		{"d.jpg", `[]`, 5},
		{"e.jpg", `["#d94b4b"]`, 1},
	} {
		id, _, err := store.upsertAsset(ctx, indexedFile{
			RelativePath: fixture.name, PathKey: fixture.name, FileName: fixture.name,
			Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg",
			ByteSize: 10, ModifiedAtNS: 1, Orientation: 1, FrameCount: 1,
			PreviewStatus: "ready", MetadataStatus: "ready",
		}, "scan")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.db.ExecContext(ctx, `UPDATE assets SET dominant_colors=?, rating=? WHERE id=?`, fixture.colors, fixture.rating, id); err != nil {
			t.Fatal(err)
		}
	}
	rating := 5
	tolerance := 30.0
	query := AssetQuery{Palette: &PaletteFilter{Color: "#d94b4b", Tolerance: &tolerance}, RatingMin: &rating, Limit: 1, Sort: "name", SortDirection: "asc"}
	first, err := store.listAssets(ctx, query, LibraryID("test"), ScanStatus{})
	if err != nil {
		t.Fatal(err)
	}
	if first.Total != 2 || len(first.Items) != 1 || first.Items[0].FileName != "a.jpg" || first.NextCursor == "" {
		t.Fatalf("unexpected first page: %+v", first)
	}
	query.Cursor = first.NextCursor
	second, err := store.listAssets(ctx, query, LibraryID("test"), ScanStatus{})
	if err != nil {
		t.Fatal(err)
	}
	if second.Total != 2 || len(second.Items) != 1 || second.Items[0].FileName != "b.jpg" || second.NextCursor != "" {
		t.Fatalf("unexpected second page: %+v", second)
	}
	query.Cursor = ""
	query.Palette.Color = "#nothex"
	if _, err := store.listAssets(ctx, query, LibraryID("test"), ScanStatus{}); err == nil {
		t.Fatal("invalid color accepted")
	}
}

func TestPaletteFilterContinuousThreshold(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	id, _, err := store.upsertAsset(ctx, indexedFile{RelativePath: "gray.jpg", PathKey: "gray.jpg", FileName: "gray.jpg", Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg", ByteSize: 10, ModifiedAtNS: 1}, "scan")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`UPDATE assets SET dominant_colors='["#666666"]' WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		tolerance float64
		count     int64
	}{{0, 0}, {42, 0}, {44, 1}, {100, 1}} {
		filter := PaletteFilter{Color: "#000000", Tolerance: &fixture.tolerance}
		page, err := store.listAssets(ctx, AssetQuery{Palette: &filter, Limit: 10}, LibraryID("test"), ScanStatus{})
		if err != nil || page.Total != fixture.count {
			t.Errorf("range %v: total=%d err=%v", fixture.tolerance, page.Total, err)
		}
	}
	for _, value := range []float64{-1, 101, 30.5, math.NaN(), math.Inf(1)} {
		if _, err := (PaletteFilter{Color: "#000000", Tolerance: &value}).threshold(); err == nil {
			t.Errorf("accepted range %v", value)
		}
	}
	if _, err := (PaletteFilter{Color: "#000000"}).threshold(); err == nil {
		t.Fatal("accepted missing range")
	}
}

func TestPaletteFilterTolerance(t *testing.T) {
	store := openTestStore(t)
	target, _ := paletteColor("#d94b4b")
	for _, fixture := range []struct {
		colors    string
		threshold float64
		want      int
	}{
		{`["#d94b4b"]`, 15, 1},
		{`["#e59044"]`, 15, 0},
		{`["#e59044"]`, 45, 1},
		{`["#527fc6"]`, 45, 0},
		{`[]`, 45, 0},
		{`["#zzzzzz"]`, 45, 0},
	} {
		var got int
		if err := store.db.QueryRow(`SELECT palette_matches(?,?,?,?,?)`, fixture.colors, target.l, target.a, target.b, fixture.threshold).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != fixture.want {
			t.Errorf("palette %s threshold %v: got %d want %d", fixture.colors, fixture.threshold, got, fixture.want)
		}
	}
}
