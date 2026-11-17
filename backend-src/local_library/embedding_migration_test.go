package local_library

import (
	"context"
	"testing"
)

// embedding 从插件改成随包 worker 之后，引擎名（也就是 model_id）从 `emulsion-embedding`
// 变成了模型名。这条测试守的是升级路径：老库里的向量与状态必须跟着改名，否则用户升级后
// 看到的是「当前编码后端还没有向量空间」，白重建一遍索引。
func TestEmbeddingModelIDMigratesFromTheLegacyPluginEngineName(t *testing.T) {
	_, session := newIndexedTestLibrary(t, nil)
	assetID, _ := seedLibraryImage(t, session, "a.jpg", 8, 8)
	store := session.store
	ctx := context.Background()

	insertVector := func(modelID, modelVersion string, fill float32) {
		t.Helper()
		if _, err := store.db.Exec(
			`INSERT INTO asset_embeddings (asset_id, model_id, model_version, dim, embedding, created_at)
			 VALUES (?, ?, ?, 4, ?, 0)`,
			assetID, modelID, modelVersion, encodeEmbedding([]float32{fill, 0, 0, 0})); err != nil {
			t.Fatalf("seed vector %s/%s: %v", modelID, modelVersion, err)
		}
	}
	insertStatus := func(modelID, modelVersion string) {
		t.Helper()
		if _, err := store.db.Exec(
			`INSERT INTO asset_embedding_status (asset_id, model_id, model_version, status)
			 VALUES (?, ?, ?, 'ready')`,
			assetID, modelID, modelVersion); err != nil {
			t.Fatalf("seed status %s/%s: %v", modelID, modelVersion, err)
		}
	}

	// 旧引擎名下的两个空间，以及一个「新名字已经存在」的同空间（用户已经用新编码器跑过一轮）。
	insertVector(embeddingLegacyModelID, "space-a", 0.25)
	insertStatus(embeddingLegacyModelID, "space-a")
	insertVector(embeddingLegacyModelID, "space-b", 0.5)
	insertVector(embeddingCurrentModelID, "space-a", 0.75)

	migrate := func() {
		t.Helper()
		tx, err := store.db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatalf("begin migration tx: %v", err)
		}
		if err := migrateEmbeddingModelID(tx); err != nil {
			tx.Rollback()
			t.Fatalf("migrateEmbeddingModelID: %v", err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatalf("commit migration tx: %v", err)
		}
	}

	count := func(modelID, modelVersion string) int {
		t.Helper()
		total, err := store.countAssetEmbeddings(ctx, modelID, modelVersion)
		if err != nil {
			t.Fatalf("countAssetEmbeddings %s/%s: %v", modelID, modelVersion, err)
		}
		return total
	}

	migrate()

	if legacy := count(embeddingLegacyModelID, "space-a") + count(embeddingLegacyModelID, "space-b"); legacy != 0 {
		t.Fatalf("旧引擎名下的行应当全部搬走，还剩 %d 行", legacy)
	}
	if got := count(embeddingCurrentModelID, "space-a"); got != 1 {
		t.Fatalf("space-a 应当只剩新名字那一行，得到 %d 行", got)
	}
	if got := count(embeddingCurrentModelID, "space-b"); got != 1 {
		t.Fatalf("space-b 应当被搬到新名字下，得到 %d 行", got)
	}
	// 同空间撞主键时留新行：它的向量是新的编码器编出来的，旧行只是历史残留。
	rows, err := store.assetEmbeddingRows(ctx, embeddingCurrentModelID, "space-a")
	if err != nil {
		t.Fatalf("assetEmbeddingRows: %v", err)
	}
	if len(rows) != 1 || rows[0].Vector[0] != 0.75 {
		t.Fatalf("space-a 应当保留新编码器那一行，得到 %+v", rows)
	}

	var statusModelID string
	if err := store.db.QueryRow(
		`SELECT model_id FROM asset_embedding_status WHERE asset_id=? AND model_version='space-a'`,
		assetID).Scan(&statusModelID); err != nil {
		t.Fatalf("读回状态行: %v", err)
	}
	if statusModelID != embeddingCurrentModelID {
		t.Fatalf("状态行也应跟着改名，得到 %q", statusModelID)
	}

	// 幂等：再跑一次不该动任何东西。
	migrate()
	if got := count(embeddingCurrentModelID, "space-a") + count(embeddingCurrentModelID, "space-b"); got != 2 {
		t.Fatalf("重复迁移不该改变行数，得到 %d", got)
	}
}
