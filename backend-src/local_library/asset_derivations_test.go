package local_library

import (
	"context"
	"os"
	"strconv"
	"testing"
)

func seedDerivation(t *testing.T, database *store, id string, assetID, sourceID string, createdAt int64) {
	t.Helper()
	if err := database.insertAssetDerivation(context.Background(), assetDerivationEdge{
		ID: id, AssetID: AssetID(assetID), SourceAssetID: AssetID(sourceID),
		Kind: assetDerivationKindRepaint, Provider: "openai", Model: "gpt-image-1",
		Prompt: "turn the sky into a sunset", ImageSize: "1024x1024", CreatedAt: createdAt,
	}); err != nil {
		t.Fatalf("insert derivation %s: %v", id, err)
	}
}

func TestAssetDerivationsQueryBothDirectionsNewestFirst(t *testing.T) {
	database, ctx := openQueryTestStore(t)
	source := seedQueryAsset(t, ctx, database, "photo", 1, nil)
	first := seedQueryAsset(t, ctx, database, "output-one", 2, nil)
	second := seedQueryAsset(t, ctx, database, "output-two", 3, nil)
	seedDerivation(t, database, "deriv-one", first, source, 1000)
	seedDerivation(t, database, "deriv-two", second, source, 2000)

	// Source view: every generation from that photo, newest first, each carrying
	// the produced asset's summary so a history row renders without more queries.
	edges, err := database.derivationsBySource(ctx, []AssetID{AssetID(source)})
	if err != nil {
		t.Fatalf("derivationsBySource: %v", err)
	}
	rows := edges[AssetID(source)]
	if len(rows) != 2 {
		t.Fatalf("source history has %d entries, want 2", len(rows))
	}
	if rows[0].ID != "deriv-two" || rows[1].ID != "deriv-one" {
		t.Errorf("history order = %s,%s, want the newest first", rows[0].ID, rows[1].ID)
	}
	if rows[0].AssetID != AssetID(second) || rows[0].SourceAssetID != AssetID(source) {
		t.Errorf("edge = %s -> %s, want %s -> %s", rows[0].SourceAssetID, rows[0].AssetID, source, second)
	}
	if rows[0].DerivedFileName != "output-two.jpg" || rows[0].DerivedPath != "output-two.jpg" {
		t.Errorf("summary = %q/%q, want output-two.jpg", rows[0].DerivedFileName, rows[0].DerivedPath)
	}
	if rows[0].Prompt != "turn the sky into a sunset" || rows[0].Provider != "openai" ||
		rows[0].Model != "gpt-image-1" || rows[0].ImageSize != "1024x1024" {
		t.Errorf("edge metadata was not round-tripped: %+v", rows[0].assetDerivationEdge)
	}

	// Derived view: where the generated image came from, with the source summary.
	origins, err := database.derivationsByAsset(ctx, []AssetID{AssetID(second)})
	if err != nil {
		t.Fatalf("derivationsByAsset: %v", err)
	}
	origin, ok := origins[AssetID(second)]
	if !ok {
		t.Fatal("the derived asset has no origin edge")
	}
	if origin.SourceAssetID != AssetID(source) || origin.SourceFileName != "photo.jpg" {
		t.Errorf("origin = %s (%q), want %s (photo.jpg)", origin.SourceAssetID, origin.SourceFileName, source)
	}

	// A batching source that has never generated anything reports nothing, and
	// the other direction stays empty for an original.
	empty, err := database.derivationsBySource(ctx, []AssetID{AssetID(first)})
	if err != nil {
		t.Fatalf("derivationsBySource(first): %v", err)
	}
	if len(empty[AssetID(first)]) != 0 {
		t.Errorf("the generated asset was reported as a source: %+v", empty[AssetID(first)])
	}
	if len(origins) != 1 {
		t.Errorf("origin map has %d entries, want only the generated asset", len(origins))
	}
}

// Deleting the generated asset drops its edge; the photo it came from is
// untouched.
func TestDeletingDerivedAssetRemovesItsEdge(t *testing.T) {
	database, ctx := openQueryTestStore(t)
	source := seedQueryAsset(t, ctx, database, "photo", 1, nil)
	derived := seedQueryAsset(t, ctx, database, "output", 2, nil)
	seedDerivation(t, database, "deriv", derived, source, 1000)

	if err := database.finishPermanentDelete(ctx, AssetID(derived)); err != nil {
		t.Fatalf("permanently delete derived asset: %v", err)
	}
	if _, _, _, err := database.assetPath(ctx, AssetID(source)); err != nil {
		t.Fatalf("the source photo was affected: %v", err)
	}
	edges, err := database.derivationsBySource(ctx, []AssetID{AssetID(source)})
	if err != nil {
		t.Fatalf("derivationsBySource: %v", err)
	}
	if len(edges[AssetID(source)]) != 0 {
		t.Errorf("the deleted asset is still listed in the source's history: %+v", edges[AssetID(source)])
	}
	var count int
	if err := database.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM asset_derivations`).Scan(&count); err != nil {
		t.Fatalf("count derivations: %v", err)
	}
	if count != 0 {
		t.Errorf("asset_derivations still holds %d rows, want the edge gone", count)
	}
}

// Deleting the source drops the edge but keeps the generated file as an
// ordinary asset: the user may already treat it as a photo of its own.
func TestDeletingSourceAssetKeepsTheDerivedAsset(t *testing.T) {
	database, ctx := openQueryTestStore(t)
	source := seedQueryAsset(t, ctx, database, "photo", 1, nil)
	derived := seedQueryAsset(t, ctx, database, "output", 2, nil)
	seedDerivation(t, database, "deriv", derived, source, 1000)

	if err := database.finishPermanentDelete(ctx, AssetID(source)); err != nil {
		t.Fatalf("permanently delete source asset: %v", err)
	}
	if _, _, status, err := database.assetPath(ctx, AssetID(derived)); err != nil || status != "active" {
		t.Fatalf("the derived asset did not survive: status=%q err=%v", status, err)
	}
	origins, err := database.derivationsByAsset(ctx, []AssetID{AssetID(derived)})
	if err != nil {
		t.Fatalf("derivationsByAsset: %v", err)
	}
	if len(origins) != 0 {
		t.Errorf("the edge outlived its source: %+v", origins)
	}
	var count int
	if err := database.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM asset_derivations`).Scan(&count); err != nil {
		t.Fatalf("count derivations: %v", err)
	}
	if count != 0 {
		t.Errorf("asset_derivations still holds %d rows, want the dangling edge gone", count)
	}
}

// M019 only adds a table. A library written before it must gain the table on
// open, keep every row it already had, and come back at the current version.
func TestM019AddsTheDerivationTableWithoutTouchingAnythingElse(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(internalPath(root), 0o700); err != nil {
		t.Fatalf("create internal dir: %v", err)
	}
	ctx := context.Background()
	database, err := openStoreWithMigration(root, nil, false)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	kept := seedQueryAsset(t, ctx, database, "photo", 1, nil)
	if _, err := database.db.ExecContext(ctx, `DROP TABLE asset_derivations`); err != nil {
		t.Fatalf("drop the derivation table: %v", err)
	}
	if _, err := database.db.ExecContext(ctx, `UPDATE library_meta SET value='18' WHERE key='schema_version'`); err != nil {
		t.Fatalf("rewind schema version: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	// Reopening runs the migration against a store that has no such table.
	reopened, err := openStoreWithMigration(root, nil, false)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer reopened.Close()

	var name string
	if err := reopened.db.QueryRowContext(ctx,
		`SELECT name FROM sqlite_master WHERE type='table' AND name='asset_derivations'`).Scan(&name); err != nil {
		t.Fatalf("the derivation table was not created: %v", err)
	}
	for _, table := range []string{"assets", "asset_clips", "asset_tags", "trash_entries", "folders"} {
		var found string
		if err := reopened.db.QueryRowContext(ctx,
			`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&found); err != nil {
			t.Errorf("table %s disappeared: %v", table, err)
		}
	}
	if _, _, _, err := reopened.assetPath(ctx, AssetID(kept)); err != nil {
		t.Fatalf("the migration lost an existing asset: %v", err)
	}
	var version string
	if err := reopened.db.QueryRowContext(ctx, `SELECT value FROM library_meta WHERE key='schema_version'`).Scan(&version); err != nil {
		t.Fatalf("read schema version: %v", err)
	}
	if version != strconv.Itoa(currentSchemaVersion) {
		t.Errorf("schema_version = %q, want %d", version, currentSchemaVersion)
	}
}

// The list DTO carries the graph too, so the grid/details panel can show the
// "generated from" badge and a history count without a per-row follow-up call.
func TestListAssetsPopulatesDerivationFields(t *testing.T) {
	store, ctx := openQueryTestStore(t)
	source := seedQueryAsset(t, ctx, store, "photo", 1, nil)
	derived := seedQueryAsset(t, ctx, store, "output", 2, nil)
	seedDerivation(t, store, "deriv", derived, source, 1000)

	page, err := store.listAssets(ctx, AssetQuery{}, LibraryID("lib-1"), ScanStatus{})
	if err != nil {
		t.Fatalf("listAssets: %v", err)
	}
	items := make(map[string]AssetDTO, len(page.Items))
	for _, item := range page.Items {
		items[string(item.ID)] = item
	}
	if got := items[source]; len(got.Derivations) != 1 || string(got.Derivations[0].AssetID) != derived {
		t.Errorf("source derivations = %+v, want the generated asset", got.Derivations)
	}
	// The history entry's thumbnail URL has to bust its cache the same way the
	// asset's own thumbnail does.
	wantThumbnail := "/__local-library/thumbnail/" + derived + "?library=lib-1&v=" +
		derivativeCacheKey(AssetID(derived), items[derived].ModifiedAtNS, items[derived].ByteSize, derivativeThumbnail)
	if got := items[source].Derivations[0].ThumbnailURL; got != wantThumbnail {
		t.Errorf("history thumbnail url = %q, want %q", got, wantThumbnail)
	}
	got := items[derived]
	if got.DerivedFrom == nil || string(got.DerivedFrom.AssetID) != source {
		t.Errorf("derived asset origin = %+v, want the source asset", got.DerivedFrom)
	}
	if items[source].DerivedFrom != nil {
		t.Errorf("an original reported an origin: %+v", items[source].DerivedFrom)
	}
	if len(items[derived].Derivations) != 0 {
		t.Errorf("the generated asset reported its own children: %+v", items[derived].Derivations)
	}
}

// ListAssetDerivations answers both directions in one call and still refuses an
// unknown asset instead of pretending it has an empty graph.
func TestListAssetDerivationsAnswersBothDirections(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	source, _ := seedLibraryImage(t, session, "photo.jpg", 48, 32)
	derived, _ := seedLibraryImage(t, session, "photo_repaint_ab12.jpg", 48, 32)
	seedDerivation(t, session.store, "deriv", string(derived), string(source), 1000)

	result, err := manager.ListAssetDerivations(source)
	if err != nil {
		t.Fatalf("ListAssetDerivations(source): %v", err)
	}
	if result.Source != nil {
		t.Errorf("an original reported an origin: %+v", result.Source)
	}
	if len(result.Items) != 1 || result.Items[0].AssetID != derived {
		t.Fatalf("source history = %+v, want the generated asset", result.Items)
	}
	if result.Items[0].FileName != "photo_repaint_ab12.jpg" || result.Items[0].ThumbnailURL == "" {
		t.Errorf("history entry has no usable summary: %+v", result.Items[0])
	}

	reverse, err := manager.ListAssetDerivations(derived)
	if err != nil {
		t.Fatalf("ListAssetDerivations(derived): %v", err)
	}
	if reverse.Source == nil || reverse.Source.AssetID != source {
		t.Fatalf("derived origin = %+v, want the source asset", reverse.Source)
	}
	if reverse.Source.FileName != "photo.jpg" || reverse.Source.ThumbnailURL == "" {
		t.Errorf("origin summary is unusable: %+v", reverse.Source)
	}
	if len(reverse.Items) != 0 {
		t.Errorf("the derived asset reported children: %+v", reverse.Items)
	}

	if _, err := manager.ListAssetDerivations(AssetID("not-a-real-asset")); err == nil {
		t.Error("ListAssetDerivations accepted an unknown asset")
	}
	if _, err := manager.ListAssetDerivations(AssetID("../etc/passwd")); err == nil {
		t.Error("ListAssetDerivations accepted a malformed asset id")
	}
}
