package local_library

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// embeddingIndexAsset 是一张「可以被编码」的照片。图像路径要相对路径 / 大小 /
// mtime / 方向，文本路径要人可读字段；两者从同一行读出，免得同一轮批处理对同一
// 张照片查两次库。display_title 与 notes 在 assets 里都是非空且默认空串的列，
// 所以这里不需要 COALESCE。
type embeddingIndexAsset struct {
	ID           AssetID
	RelativePath string
	FileName     string
	DisplayTitle string
	Notes        string
	ByteSize     int64
	ModifiedAtNS int64
	Orientation  int
	Format       string
}

// assetEmbeddingRecord 是 asset_embeddings 的一行。Embedding 已经是
// encodeEmbedding 出来的 float32 小端字节串——向量从不以文本形式落库。
type assetEmbeddingRecord struct {
	AssetID      AssetID
	ModelID      string
	ModelVersion string
	Dim          int
	Embedding    []byte
	CreatedAt    int64
}

// assetEmbeddingStatusRecord 是 asset_embedding_status 的一行。content_hash 记录
// 这一轮编的是哪份输入（图像是文件内容哈希，文本是 prompt+title+content 的哈希），
// 它是跳过门的第二级：只有哈希一致且上一次成功，才敢说"这个向量还有效"。
type assetEmbeddingStatusRecord struct {
	AssetID      AssetID
	ModelID      string
	ModelVersion string
	ContentHash  string
	Status       string
	Dim          int
	Grid         int
	ErrorText    string
	FileSize     int64
	FileMTime    int64
	IndexedAt    int64
	UpdatedAt    int64
}

// assetEmbeddingRow 是 KNN 需要的最小一行：照片 id 与解码后的向量。dim 列在这里
// 既校验向量长度，也用于按维度分组——同一 (model_id, model_version) 空间里的
// 维度必须一致，不一致说明写坏了一行。
type assetEmbeddingRow struct {
	AssetID AssetID
	Dim     int
	Vector  []float32
}

// listEmbeddingIndexAssets 列出可以参与批处理的照片。只取 availability='active'
// 且宿主能自行解码的图片后缀：embedding 走 face_image.go 直接解码原文件，插件
// 专属格式（如 .3fr）宿主解码不了，因此与人脸索引同一口径地排除。ORDER BY
// relative_path 固定顺序，取消后续跑才知道"从哪继续"是确定行为。
func (s *store) listEmbeddingIndexAssets(ctx context.Context) ([]embeddingIndexAsset, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, relative_path, file_name, display_title, notes,
		       byte_size, modified_at_ns, orientation, format
		FROM assets
		WHERE availability = 'active' AND `+builtinImagePredicate("extension")+`
		ORDER BY relative_path`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var assets []embeddingIndexAsset
	for rows.Next() {
		var asset embeddingIndexAsset
		var id string
		if err := rows.Scan(
			&id, &asset.RelativePath, &asset.FileName, &asset.DisplayTitle, &asset.Notes,
			&asset.ByteSize, &asset.ModifiedAtNS, &asset.Orientation, &asset.Format,
		); err != nil {
			return nil, err
		}
		asset.ID = AssetID(id)
		assets = append(assets, asset)
	}
	return assets, rows.Err()
}

// embeddingIndexAssetByID 读一张照片的编码输入（相对路径 / 方向 / 人可读字段），供
// 「以图搜图」取查询图用。它不能用 listEmbeddingIndexAssets 那份全量列表顶替：查询图
// 是用户当场右键的那一张，而不是"这一轮索引跑到哪了"。第二返回值区分"库内没有这条
// id"与"读失败"——前者是调用方给错了 id，后者必须往上抛。
func (s *store) embeddingIndexAssetByID(ctx context.Context, assetID AssetID) (embeddingIndexAsset, bool, error) {
	var asset embeddingIndexAsset
	var id string
	err := s.db.QueryRowContext(ctx, `
		SELECT id, relative_path, file_name, display_title, notes,
		       byte_size, modified_at_ns, orientation, format
		FROM assets
		WHERE id = ?`, string(assetID)).Scan(
		&id, &asset.RelativePath, &asset.FileName, &asset.DisplayTitle, &asset.Notes,
		&asset.ByteSize, &asset.ModifiedAtNS, &asset.Orientation, &asset.Format,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return embeddingIndexAsset{}, false, nil
	}
	if err != nil {
		return embeddingIndexAsset{}, false, err
	}
	asset.ID = AssetID(id)
	return asset, true, nil
}

// assetEmbeddingStatus 读一行状态。第二返回值区分"没有这一行"与"读失败"——
// 前者是正常的首次索引，后者必须往上抛。
func (s *store) assetEmbeddingStatus(ctx context.Context, assetID AssetID, modelID, modelVersion string) (assetEmbeddingStatusRecord, bool, error) {
	record := assetEmbeddingStatusRecord{AssetID: assetID, ModelID: modelID, ModelVersion: modelVersion}
	err := s.db.QueryRowContext(ctx, `
		SELECT content_hash, status, dim, grid, error_text,
		       file_size, file_mtime, indexed_at, updated_at
		FROM asset_embedding_status
		WHERE asset_id = ? AND model_id = ? AND model_version = ?`,
		string(assetID), modelID, modelVersion,
	).Scan(
		&record.ContentHash, &record.Status, &record.Dim, &record.Grid, &record.ErrorText,
		&record.FileSize, &record.FileMTime, &record.IndexedAt, &record.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return assetEmbeddingStatusRecord{}, false, nil
	}
	if err != nil {
		return assetEmbeddingStatusRecord{}, false, err
	}
	return record, true, nil
}

// upsertAssetEmbeddingStatus 写状态行。主键是 (asset_id, model_id, model_version)，
// 因此同一张照片在同一向量空间里永远只有一行，重跑不会堆历史。
func (s *store) upsertAssetEmbeddingStatus(ctx context.Context, record assetEmbeddingStatusRecord) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO asset_embedding_status (
			asset_id, model_id, model_version, content_hash, status, dim, grid,
			error_text, file_size, file_mtime, indexed_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(asset_id, model_id, model_version) DO UPDATE SET
			content_hash = excluded.content_hash,
			status = excluded.status,
			dim = excluded.dim,
			grid = excluded.grid,
			error_text = excluded.error_text,
			file_size = excluded.file_size,
			file_mtime = excluded.file_mtime,
			indexed_at = excluded.indexed_at,
			updated_at = excluded.updated_at`,
		string(record.AssetID), record.ModelID, record.ModelVersion, record.ContentHash,
		record.Status, record.Dim, record.Grid, record.ErrorText,
		record.FileSize, record.FileMTime, record.IndexedAt, record.UpdatedAt,
	)
	return err
}

// upsertAssetEmbedding 写向量行。一张照片在一个向量空间里只有一个向量，所以
// 直接 ON CONFLICT 覆盖，不需要人脸那种"先删后插 + 收拾孤儿"的整套事务。
func (s *store) upsertAssetEmbedding(ctx context.Context, record assetEmbeddingRecord) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO asset_embeddings (asset_id, model_id, model_version, dim, embedding, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(asset_id, model_id, model_version) DO UPDATE SET
			dim = excluded.dim,
			embedding = excluded.embedding,
			created_at = excluded.created_at`,
		string(record.AssetID), record.ModelID, record.ModelVersion,
		record.Dim, record.Embedding, record.CreatedAt,
	)
	return err
}

// assetEmbeddingRows 读出一个向量空间里的全部向量，供 KNN 暴力比较（设计文档
// §4.2 把 KNN 放在宿主侧，向量只在同一 (model_id, model_version) 内可比）。
// 解码失败或维度不一致都当错误抛出：那说明库里有一行损坏，静默跳过会让检索
// 悄悄少几张照片。
func (s *store) assetEmbeddingRows(ctx context.Context, modelID, modelVersion string) ([]assetEmbeddingRow, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT asset_id, dim, embedding
		FROM asset_embeddings
		WHERE model_id = ? AND model_version = ?
		ORDER BY asset_id`, modelID, modelVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []assetEmbeddingRow
	for rows.Next() {
		var assetID string
		var dim int
		var encoded []byte
		if err := rows.Scan(&assetID, &dim, &encoded); err != nil {
			return nil, err
		}
		vector, err := decodeEmbedding(encoded)
		if err != nil {
			return nil, fmt.Errorf("解码资源 %s 的向量失败：%w", assetID, err)
		}
		if dim > 0 && len(vector) != dim {
			return nil, fmt.Errorf("资源 %s 的向量维度与声明不一致：声明 %d，实际 %d", assetID, dim, len(vector))
		}
		result = append(result, assetEmbeddingRow{AssetID: AssetID(assetID), Dim: dim, Vector: vector})
	}
	return result, rows.Err()
}

// deleteAssetEmbeddings 删掉一张照片在某一个向量空间里的向量（换档后清理旧空间、
// 或照片被永久删除时的显式收尾）。状态行不在这里删：它记录的是"编过没有"，
// 与向量是否存在是两件事。
func (s *store) deleteAssetEmbeddings(ctx context.Context, assetID AssetID, modelID, modelVersion string) error {
	_, err := s.db.ExecContext(ctx, `
		DELETE FROM asset_embeddings
		WHERE asset_id = ? AND model_id = ? AND model_version = ?`,
		string(assetID), modelID, modelVersion)
	return err
}

// countAssetEmbeddings 数一个向量空间里已有多少向量，供测试与状态页断言。
func (s *store) countAssetEmbeddings(ctx context.Context, modelID, modelVersion string) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM asset_embeddings
		WHERE model_id = ? AND model_version = ?`, modelID, modelVersion).Scan(&count)
	return count, err
}

// listEmbeddingSpaces 列出库里真实存在的向量空间与各自的向量条数。读向量表本身而不是
// 状态表：一行向量都没有的空间对检索没有意义，而状态表里可能只留着失败过的记账行。
//
// 它是两个出口的共同实现——检索侧要在这些空间里挑一个来比（embeddingSearchSpaces），
// 界面侧要在重开 app 之后仍然知道「这个库到底编过没有」（EmbeddingIndexWithSpaces）。
// 两处各写一条 SQL 迟早会漂移，所以 SQL 与派生串解析都只在这里。
func (s *store) listEmbeddingSpaces(ctx context.Context) ([]EmbeddingIndexSpace, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT model_id, model_version, dim, COUNT(*)
		FROM asset_embeddings
		GROUP BY model_id, model_version, dim
		ORDER BY model_id, model_version, dim`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var spaces []EmbeddingIndexSpace
	for rows.Next() {
		var space EmbeddingIndexSpace
		var count int64
		if err := rows.Scan(&space.ModelID, &space.ModelVersion, &space.Dim, &count); err != nil {
			return nil, err
		}
		space.Count = int(count)
		space.Grid, space.TextOnly = embeddingSearchSpaceShape(space.ModelVersion)
		spaces = append(spaces, space)
	}
	return spaces, rows.Err()
}

// embeddingIndexNow 与 faceIndexNow 同源：库里所有时间戳都是 unix 毫秒。
func embeddingIndexNow() int64 {
	return unixMillis(time.Now())
}
