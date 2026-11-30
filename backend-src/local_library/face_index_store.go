package local_library

import (
	"context"
	"database/sql"
	"encoding/binary"
	"fmt"
	"math"
	"time"
)

// 人脸索引的落库层。状态（face_index_status）与结果（asset_faces）分开存，
// 理由见 store.go 的 M021 注释：只有分开，「分析成功但零人脸」与「分析失败」
// 才能各占一行、互不冒充。

// faceIndexAsset 是索引任务要遍历的最小资产投影。
type faceIndexAsset struct {
	ID           AssetID
	RelativePath string
	ByteSize     int64
	ModifiedAtNS int64
	Orientation  int
	Format       string
}

// faceIndexStatusRecord 对应 face_index_status 的一行。
type faceIndexStatusRecord struct {
	AssetID      AssetID
	ModelID      string
	ModelVersion string
	ContentHash  string
	Status       string
	FaceCount    int
	ErrorText    string
	FileSize     int64
	FileMTime    int64
	IndexedAt    int64
	UpdatedAt    int64
}

// faceRecord 对应 asset_faces 的一行。Embedding 是 128 × float32 小端。
type faceRecord struct {
	FaceID        string
	AssetID       AssetID
	ModelID       string
	ModelVersion  string
	BBoxX         float64
	BBoxY         float64
	BBoxW         float64
	BBoxH         float64
	LandmarksJSON string
	Confidence    float64
	Quality       string
	Embedding     []byte
	CreatedAt     int64
}

// listFaceIndexAssets 返回可以被分析的资产（在用、图片）。顺序固定为
// relative_path，让「取消后重跑」有确定性的遍历次序；真正的续跑靠
// face_index_status 里已有的行跳过，不需要额外的游标表。
func (s *store) listFaceIndexAssets(ctx context.Context) ([]faceIndexAsset, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, relative_path, byte_size, modified_at_ns, orientation, format
		FROM assets
		WHERE availability = 'active' AND `+builtinImagePredicate("extension")+`
		ORDER BY relative_path`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	assets := []faceIndexAsset{}
	for rows.Next() {
		var asset faceIndexAsset
		var id string
		if err := rows.Scan(&id, &asset.RelativePath, &asset.ByteSize, &asset.ModifiedAtNS, &asset.Orientation, &asset.Format); err != nil {
			return nil, err
		}
		asset.ID = AssetID(id)
		assets = append(assets, asset)
	}
	return assets, rows.Err()
}

// faceReanalyzeSource 是手动重分析单张照片要用的投影：索引流水线需要的几何字段，
// 再加上判定「这张能不能分析」用的 availability 与 category（由 extension 派生）。
// listFaceIndexAssets 已经把不适用的资产过滤掉了，拿不到后面两个字段。
type faceReanalyzeSource struct {
	Asset        faceIndexAsset
	Availability string
	Extension    string
	Category     string
}

// faceReanalyzeSourceByID 读单张照片；第二返回值为 false 表示库里没有这个 id。
func (s *store) faceReanalyzeSourceByID(ctx context.Context, assetID AssetID) (faceReanalyzeSource, bool, error) {
	var source faceReanalyzeSource
	var id, extension string
	err := s.db.QueryRowContext(ctx, `
		SELECT id, relative_path, byte_size, modified_at_ns, orientation, format, availability, extension
		FROM assets WHERE id = ?`, string(assetID)).Scan(
		&id, &source.Asset.RelativePath, &source.Asset.ByteSize, &source.Asset.ModifiedAtNS,
		&source.Asset.Orientation, &source.Asset.Format, &source.Availability, &extension)
	if err == sql.ErrNoRows {
		return faceReanalyzeSource{}, false, nil
	}
	if err != nil {
		return faceReanalyzeSource{}, false, err
	}
	source.Asset.ID = AssetID(id)
	source.Extension = extension
	source.Category = CategoryOfExtension(extension)
	return source, true, nil
}

// faceIndexStatus 读一行的状态；第二返回值表示这一行是否存在。
func (s *store) faceIndexStatus(ctx context.Context, assetID AssetID, modelID, modelVersion string) (faceIndexStatusRecord, bool, error) {
	var record faceIndexStatusRecord
	err := s.db.QueryRowContext(ctx, `
		SELECT content_hash, status, face_count, error_text, file_size, file_mtime, indexed_at, updated_at
		FROM face_index_status WHERE asset_id = ? AND model_id = ? AND model_version = ?`,
		string(assetID), modelID, modelVersion).Scan(
		&record.ContentHash, &record.Status, &record.FaceCount, &record.ErrorText,
		&record.FileSize, &record.FileMTime, &record.IndexedAt, &record.UpdatedAt)
	if err == sql.ErrNoRows {
		return faceIndexStatusRecord{}, false, nil
	}
	if err != nil {
		return faceIndexStatusRecord{}, false, err
	}
	record.AssetID, record.ModelID, record.ModelVersion = assetID, modelID, modelVersion
	return record, true, nil
}

func (s *store) upsertFaceIndexStatus(ctx context.Context, record faceIndexStatusRecord) error {
	return upsertFaceIndexStatusWith(ctx, s.db, record)
}

func upsertFaceIndexStatusWith(ctx context.Context, executor assetDerivationExecer, record faceIndexStatusRecord) error {
	_, err := executor.ExecContext(ctx, `
		INSERT INTO face_index_status(asset_id, model_id, model_version, content_hash, status, face_count, error_text, file_size, file_mtime, indexed_at, updated_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(asset_id, model_id, model_version) DO UPDATE SET
			content_hash = excluded.content_hash,
			status = excluded.status,
			face_count = excluded.face_count,
			error_text = excluded.error_text,
			file_size = excluded.file_size,
			file_mtime = excluded.file_mtime,
			indexed_at = excluded.indexed_at,
			updated_at = excluded.updated_at`,
		string(record.AssetID), record.ModelID, record.ModelVersion, record.ContentHash,
		record.Status, record.FaceCount, record.ErrorText, record.FileSize, record.FileMTime,
		record.IndexedAt, record.UpdatedAt)
	return err
}

// replaceAssetFaces 在一个事务里换掉这张照片在这个模型下的全部人脸。
// 「先删后插」保证同一 asset 的行永远只反映最近一次分析的结果，
// 中途失败则整体回滚、不会留下半张照片的孤儿脸。
func (s *store) replaceAssetFaces(ctx context.Context, assetID AssetID, modelID, modelVersion string, faces []faceRecord) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := replaceAssetFacesInTx(ctx, tx, assetID, modelID, modelVersion, faces); err != nil {
		return err
	}
	return tx.Commit()
}

func replaceAssetFacesInTx(ctx context.Context, tx *sql.Tx, assetID AssetID, modelID, modelVersion string, faces []faceRecord) error {
	// 先记下旧的 face_id：重新分析后如果某张脸没了，挂在人物分组上的那一行就
	// 成了孤儿（person_group_faces 没有到 asset_faces 的外键）。face_id 由
	// (asset, 模型, 位置) 推导，没变的脸会拿到同一个 id，所以人工标注只要还
	// 对得上就保留。
	oldIDs, err := assetFaceIDsInTx(ctx, tx, assetID, modelID, modelVersion)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM asset_faces WHERE asset_id = ? AND model_id = ? AND model_version = ?`,
		string(assetID), modelID, modelVersion); err != nil {
		return err
	}
	statement, err := tx.PrepareContext(ctx, `
		INSERT INTO asset_faces(face_id, asset_id, model_id, model_version, bbox_x, bbox_y, bbox_w, bbox_h, landmarks_json, confidence, quality, embedding, created_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer statement.Close()
	for _, face := range faces {
		if _, err := statement.ExecContext(ctx, face.FaceID, string(face.AssetID), face.ModelID, face.ModelVersion,
			face.BBoxX, face.BBoxY, face.BBoxW, face.BBoxH, face.LandmarksJSON, face.Confidence, face.Quality,
			face.Embedding, face.CreatedAt); err != nil {
			return err
		}
	}
	kept := make(map[string]struct{}, len(faces))
	for _, face := range faces {
		kept[face.FaceID] = struct{}{}
	}
	for _, faceID := range oldIDs {
		if _, ok := kept[faceID]; ok {
			continue
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM person_group_faces WHERE face_id = ?`, faceID); err != nil {
			return err
		}
	}
	return nil
}

// assetFaceIDsInTx 读出一张照片在某个模型空间里当前的 face_id（事务内）。
func assetFaceIDsInTx(ctx context.Context, tx *sql.Tx, assetID AssetID, modelID, modelVersion string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT face_id FROM asset_faces
		WHERE asset_id = ? AND model_id = ? AND model_version = ?`,
		string(assetID), modelID, modelVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var faceID string
		if err := rows.Scan(&faceID); err != nil {
			return nil, err
		}
		ids = append(ids, faceID)
	}
	return ids, rows.Err()
}

// assetFaces 读回一张照片的人脸（测试与人物视图都用它）。
func (s *store) assetFaces(ctx context.Context, assetID AssetID, modelID, modelVersion string) ([]faceRecord, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT face_id, bbox_x, bbox_y, bbox_w, bbox_h, landmarks_json, confidence, quality, embedding, created_at
		FROM asset_faces WHERE asset_id = ? AND model_id = ? AND model_version = ?
		ORDER BY face_id`, string(assetID), modelID, modelVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	faces := []faceRecord{}
	for rows.Next() {
		face := faceRecord{AssetID: assetID, ModelID: modelID, ModelVersion: modelVersion}
		var id string
		if err := rows.Scan(&id, &face.BBoxX, &face.BBoxY, &face.BBoxW, &face.BBoxH,
			&face.LandmarksJSON, &face.Confidence, &face.Quality, &face.Embedding, &face.CreatedAt); err != nil {
			return nil, err
		}
		face.FaceID = id
		faces = append(faces, face)
	}
	return faces, rows.Err()
}

// countAssetFaces 数出这个模型下已入库的人脸总数（进度与聚类分块都要用）。
func (s *store) countAssetFaces(ctx context.Context, modelID, modelVersion string) (int, error) {
	var total int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM asset_faces WHERE model_id = ? AND model_version = ?`,
		modelID, modelVersion).Scan(&total)
	return total, err
}

// faceIndexTarget 决定这次索引的身份：识别器（SFace）说了算，因为 128 维空间的
// 语义由它定义，而向量只有在同一个 (model_id, model_version) 里才可比。
// 检测器单独记账：换了检测器只会改变"哪些脸被收录"，不会让旧向量失去意义
// （要重算的情形由 faceIndexPipelineVersion 参与内容哈希来覆盖）。
func (s *store) faceIndexTarget(ctx context.Context) (faceIndexTarget, error) {
	records, err := s.listFaceModels(ctx)
	if err != nil {
		return faceIndexTarget{}, err
	}
	var target faceIndexTarget
	for _, record := range records {
		switch record.Kind {
		case faceModelKindRecognizer:
			target.ModelID, target.ModelVersion = record.ID, record.Version
		case faceModelKindDetector:
			target.DetectorID, target.DetectorVersion = record.ID, record.Version
		}
	}
	if target.ModelID == "" || target.ModelVersion == "" {
		return faceIndexTarget{}, errFaceModelNotInstalled
	}
	return target, nil
}

// encodeEmbedding 把 128 维 float32 写成小端字节串。列宽固定 4×len，
// 与 BLOB 一起往返，绝不做文本化（向量精度不允许）。
func encodeEmbedding(vector []float32) []byte {
	encoded := make([]byte, 4*len(vector))
	for index, value := range vector {
		binary.LittleEndian.PutUint32(encoded[index*4:], math.Float32bits(value))
	}
	return encoded
}

// decodeEmbedding 是 encodeEmbedding 的逆运算。长度不是 4 的倍数就是坏行，
// 宁可报错也不静默截断——截断过的向量会让相似度悄悄失真。
func decodeEmbedding(encoded []byte) ([]float32, error) {
	if len(encoded)%4 != 0 {
		return nil, fmt.Errorf("人脸向量字节数 %d 不是 4 的倍数", len(encoded))
	}
	vector := make([]float32, len(encoded)/4)
	for index := range vector {
		vector[index] = math.Float32frombits(binary.LittleEndian.Uint32(encoded[index*4:]))
	}
	return vector, nil
}

// faceIndexNow 是仓库其它表的统一时间单位（毫秒）。
func faceIndexNow() int64 { return unixMillis(time.Now()) }
