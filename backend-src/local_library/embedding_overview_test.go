package local_library

import (
	"context"
	"testing"
)

// 宫格视图的取数逻辑有两条容易写错的边界，这里一次性钉住：
//   - 空间清单必须把「只有记账、没有向量」的空间也列出来（一轮跑到全失败就是这个样子）；
//   - 没有记账行的照片要算成「未编码」，而不是悄悄少算几个格子。
func TestEmbeddingVectorOverviewCountsSpacesAndCells(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	assets := []struct {
		id           string
		discoveredAt int64
		availability string
	}{
		{"a1", 1, "active"},
		{"a2", 2, "active"},
		{"a3", 3, "active"},
		{"trashed", 4, "trashed"},
	}
	for _, asset := range assets {
		if _, err := store.db.ExecContext(ctx, `
			INSERT INTO assets (id, relative_path, path_key, file_name, extension, format, mime_type,
				byte_size, modified_at_ns, discovered_at, technical_updated_at, availability)
			VALUES (?, ?, ?, ?, '.jpg', 'jpeg', 'image/jpeg', 10, 1, ?, 1, ?)`,
			asset.id, asset.id+".jpg", asset.id+".jpg", asset.id+".jpg", asset.discoveredAt, asset.availability); err != nil {
			t.Fatalf("insert asset %s: %v", asset.id, err)
		}
	}

	const imageSpace = "2025aug+q4+d256+g50+img"
	const textSpace = "2025aug+q4+d256+txt"
	for _, assetID := range []string{"a1", "a2"} {
		if _, err := store.db.ExecContext(ctx, `
			INSERT INTO asset_embeddings (asset_id, model_id, model_version, dim, embedding, created_at)
			VALUES (?, 'm1', ?, 256, ?, 1)`, assetID, imageSpace, []byte{1, 2, 3, 4}); err != nil {
			t.Fatalf("insert embedding %s: %v", assetID, err)
		}
	}
	statuses := []struct{ assetID, version, status string }{
		{"a1", imageSpace, "ready"},
		{"a2", imageSpace, "failed"},
		// 文本空间只留了记账、一条向量都没有：跑过但没成功。
		{"a1", textSpace, "pending"},
	}
	for _, row := range statuses {
		if _, err := store.db.ExecContext(ctx, `
			INSERT INTO asset_embedding_status (asset_id, model_id, model_version, content_hash, status, dim, grid)
			VALUES (?, 'm1', ?, 'h', ?, 256, 50)`, row.assetID, row.version, row.status); err != nil {
			t.Fatalf("insert status %s/%s: %v", row.assetID, row.version, err)
		}
	}

	spaces, err := readEmbeddingVectorSpaces(ctx, store.db, 3)
	if err != nil {
		t.Fatalf("read spaces: %v", err)
	}
	if len(spaces) != 2 {
		t.Fatalf("expected 2 spaces, got %d: %+v", len(spaces), spaces)
	}
	// 向量多的排前面：图像空间有 2 条向量，文本空间 0 条。
	image := spaces[0]
	if image.ModelVersion != imageSpace {
		t.Fatalf("expected image space first, got %q", image.ModelVersion)
	}
	if image.Count != 2 || image.Ready != 1 || image.Failed != 1 {
		t.Fatalf("unexpected image space counts: %+v", image)
	}
	if image.Missing != 1 {
		t.Fatalf("expected 1 unindexed asset, got %d", image.Missing)
	}
	if image.Grid != 50 || image.TextOnly || image.Dim != 256 {
		t.Fatalf("unexpected image space shape: %+v", image)
	}

	text := spaces[1]
	if text.ModelVersion != textSpace {
		t.Fatalf("expected text space second, got %q", text.ModelVersion)
	}
	if text.Count != 0 || text.Pending != 1 {
		t.Fatalf("unexpected text space counts: %+v", text)
	}
	if !text.TextOnly || text.Grid != 0 {
		t.Fatalf("text space should be text-only without grid: %+v", text)
	}
	// 一条向量都没有时 dim 只能从派生串还原。
	if text.Dim != 256 {
		t.Fatalf("expected dim 256 parsed from model version, got %d", text.Dim)
	}
	if text.Missing != 2 {
		t.Fatalf("expected 2 unindexed assets in text space, got %d", text.Missing)
	}

	cells, total, shown, err := readEmbeddingVectorCells(ctx, store.db, image, 3)
	if err != nil {
		t.Fatalf("read cells: %v", err)
	}
	// 按 discovered_at 倒序：a3 没有记账（.），a2 失败（f），a1 就绪（r）。
	codes := ""
	for _, cell := range cells {
		codes += cell.Status
		// 宫格要能悬停报文件名、点开查详情，所以每格必须带身份，不能只有状态。
		if cell.AssetID == "" || cell.FileName == "" {
			t.Fatalf("cell should carry asset identity, got %+v", cell)
		}
	}
	if codes != ".fr" {
		t.Fatalf("unexpected cell statuses %q", codes)
	}
	if total != 3 || shown != 3 {
		t.Fatalf("expected 3/3 cells, got %d/%d", shown, total)
	}

}

func TestEmbeddingVectorCellCodeMapsStatuses(t *testing.T) {
	cases := map[string]string{
		"ready":   "r",
		"skipped": "s",
		"failed":  "f",
		"pending": "p",
		"":        ".",
		"weird":   ".",
	}
	for status, want := range cases {
		if got := embeddingVectorCellCode(status); got != want {
			t.Fatalf("status %q -> %q, want %q", status, got, want)
		}
	}
}

func TestPickEmbeddingVectorSpaceFallsBackToFirst(t *testing.T) {
	spaces := []EmbeddingVectorSpace{
		{ModelID: "m1", ModelVersion: "v1", Count: 9},
		{ModelID: "m2", ModelVersion: "v2", Count: 1},
	}
	if got := pickEmbeddingVectorSpace(spaces, "", ""); got.ModelVersion != "v1" {
		t.Fatalf("empty scope should pick the richest space, got %q", got.ModelVersion)
	}
	if got := pickEmbeddingVectorSpace(spaces, "m2", "v2"); got.ModelVersion != "v2" {
		t.Fatalf("explicit scope should win, got %q", got.ModelVersion)
	}
	if got := pickEmbeddingVectorSpace(spaces, "m2", ""); got.ModelVersion != "v2" {
		t.Fatalf("model-only scope should match the first space of that model, got %q", got.ModelVersion)
	}
	if got := pickEmbeddingVectorSpace(spaces, "nope", "nope"); got.ModelVersion != "v1" {
		t.Fatalf("unknown scope should fall back to the first space, got %q", got.ModelVersion)
	}
}
