package local_library

import (
	"database/sql"
	"fmt"
)

// embedding 从 `embedding@1` 插件改成随包 worker 时，引擎名从 `emulsion-embedding` 变成了
// 模型名。宿主拿 Engine.Name 当 model_id，而向量表与状态表都以
// (asset_id, model_id, model_version) 做主键，于是改名会让既有向量落进「另一个空间」：
// 检索侧会认为当前后端还没建过索引，用户白等一遍全库重编。
//
// model_version 不受影响（它只由 revision/variant/dim/grid 拼成），所以这里只搬主键的一半，
// 向量本身不需要重算。embeddingCurrentModelID 必须与
// runtime/inference/lib/embedding-worker.mjs 的 ENGINE.name 保持一致。
const (
	embeddingLegacyModelID  = "emulsion-embedding"
	embeddingCurrentModelID = "embeddinggemma-2"
)

// migrateEmbeddingModelID 把旧引擎名下的向量与状态搬到新名字下。
//
// 幂等：搬完之后再跑没有行匹配。先删掉「新名字已经有同一行」的旧行再搬，否则 UPDATE 会撞
// 主键——这只发生在用户已经用新编码器跑过一轮、库里同时存在两个名字的时候，两行描述的是
// 同一张图同一个向量空间，留新行即可。
func migrateEmbeddingModelID(tx *sql.Tx) error {
	for _, table := range []string{"asset_embeddings", "asset_embedding_status"} {
		if _, err := tx.Exec(fmt.Sprintf(`DELETE FROM %[1]s WHERE model_id=? AND EXISTS (
			SELECT 1 FROM %[1]s AS fresh
			WHERE fresh.asset_id=%[1]s.asset_id
			  AND fresh.model_id=? AND fresh.model_version=%[1]s.model_version)`,
			table), embeddingLegacyModelID, embeddingCurrentModelID); err != nil {
			return fmt.Errorf("dedupe legacy embedding rows in %s: %w", table, err)
		}
		if _, err := tx.Exec(fmt.Sprintf(`UPDATE %s SET model_id=? WHERE model_id=?`, table),
			embeddingCurrentModelID, embeddingLegacyModelID); err != nil {
			return fmt.Errorf("rename legacy embedding rows in %s: %w", table, err)
		}
	}
	return nil
}
