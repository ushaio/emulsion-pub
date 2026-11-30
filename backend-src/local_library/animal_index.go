package local_library

import (
	"context"
	"errors"
	"fmt"
	"math"
)

func (r *faceIndexRun) checkSession(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := r.session.ctx.Err(); err != nil {
		return err
	}
	r.manager.mu.RLock()
	current := r.manager.current
	r.manager.mu.RUnlock()
	if current != r.session {
		return context.Canceled
	}
	return nil
}

func (r *faceIndexRun) indexAnimalAsset(ctx context.Context, asset faceIndexAsset) (faceIndexAssetResult, error) {
	if err := r.checkSession(ctx); err != nil {
		return faceIndexAssetResult{}, err
	}
	record, exists, err := r.session.store.faceIndexStatus(ctx, asset.ID, "animal:"+r.target.ModelID, r.target.ModelVersion)
	if err != nil {
		return faceIndexAssetResult{}, err
	}
	if exists && record.Status != faceIndexStatusFailed && record.FileSize == asset.ByteSize && record.FileMTime == asset.ModifiedAtNS {
		return faceIndexAssetResult{Skipped: true}, nil
	}
	path, err := resolveWithinRoot(r.session.root, asset.RelativePath)
	if err != nil {
		return faceIndexAssetResult{}, r.recordAnimalFailure(ctx, asset, "", err)
	}
	fileHash, err := hashFileHex(path)
	if err != nil {
		return faceIndexAssetResult{}, r.recordAnimalFailure(ctx, asset, "", err)
	}
	if err := r.checkSession(ctx); err != nil {
		return faceIndexAssetResult{}, err
	}
	if exists && record.Status != faceIndexStatusFailed && record.ContentHash == fileHash {
		record.FileSize = asset.ByteSize
		record.FileMTime = asset.ModifiedAtNS
		record.Status = faceIndexStatusSkipped
		record.UpdatedAt = faceIndexNow()
		if err := r.session.store.upsertFaceIndexStatus(ctx, record); err != nil {
			return faceIndexAssetResult{}, err
		}
		return faceIndexAssetResult{Skipped: true}, nil
	}
	result, err := r.manager.analyzeAnimalImage(ctx, path, asset.Orientation)
	if err != nil {
		if canceled := r.checkSession(ctx); canceled != nil {
			return faceIndexAssetResult{}, canceled
		}
		return faceIndexAssetResult{Fatal: faceIndexInferenceFatal(err)}, r.recordAnimalFailure(ctx, asset, fileHash, err)
	}
	if err := r.checkSession(ctx); err != nil {
		return faceIndexAssetResult{}, err
	}
	targets := []faceIndexTarget{animalSpeciesTarget(r.target, "cat"), animalSpeciesTarget(r.target, "dog")}
	all := make([][]faceRecord, len(targets))
	count := 0
	for i, species := range []string{"cat", "dog"} {
		previous, readErr := r.session.store.assetFaces(ctx, asset.ID, targets[i].ModelID, targets[i].ModelVersion)
		if readErr != nil {
			return faceIndexAssetResult{}, readErr
		}
		all[i], err = buildAnimalRecords(asset.ID, targets[i], result[species], previous)
		if err != nil {
			return faceIndexAssetResult{}, r.recordAnimalFailure(ctx, asset, fileHash, err)
		}
		count += len(all[i])
	}
	tx, err := r.session.store.db.BeginTx(ctx, nil)
	if err != nil {
		return faceIndexAssetResult{}, err
	}
	defer func() { _ = tx.Rollback() }()
	for i, target := range targets {
		if err := r.checkSession(ctx); err != nil {
			return faceIndexAssetResult{}, err
		}
		if err := replaceAssetFacesInTx(ctx, tx, asset.ID, target.ModelID, target.ModelVersion, all[i]); err != nil {
			return faceIndexAssetResult{}, err
		}
	}
	now := faceIndexNow()
	record = faceIndexStatusRecord{AssetID: asset.ID, ModelID: "animal:" + r.target.ModelID, ModelVersion: r.target.ModelVersion, ContentHash: fileHash, Status: faceIndexStatusReady, FaceCount: count, FileSize: asset.ByteSize, FileMTime: asset.ModifiedAtNS, IndexedAt: now, UpdatedAt: now}
	if err := upsertFaceIndexStatusWith(ctx, tx, record); err != nil {
		return faceIndexAssetResult{}, err
	}
	if err := r.checkSession(ctx); err != nil {
		return faceIndexAssetResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return faceIndexAssetResult{}, err
	}
	return faceIndexAssetResult{Faces: count}, nil
}

func (r *faceIndexRun) recordAnimalFailure(ctx context.Context, asset faceIndexAsset, hash string, cause error) error {
	if err := r.checkSession(ctx); err != nil {
		return err
	}
	err := r.session.store.upsertFaceIndexStatus(ctx, faceIndexStatusRecord{AssetID: asset.ID, ModelID: "animal:" + r.target.ModelID, ModelVersion: r.target.ModelVersion, ContentHash: hash, Status: faceIndexStatusFailed, ErrorText: truncateIndexError(cause), FileSize: asset.ByteSize, FileMTime: asset.ModifiedAtNS, UpdatedAt: faceIndexNow()})
	if err != nil {
		return errors.Join(cause, fmt.Errorf("记录动物分析失败: %w", err))
	}
	return cause
}

func buildAnimalRecords(assetID AssetID, target faceIndexTarget, faces []faceAnalysisFace, previous []faceRecord) ([]faceRecord, error) {
	records, err := buildFaceRecords(assetID, target, faces)
	if err != nil {
		return nil, err
	}
	priorVectors := make([][]float32, len(previous))
	for index, record := range previous {
		vector, err := decodeEmbedding(record.Embedding)
		if err != nil {
			return nil, err
		}
		if len(vector) != 512 {
			return nil, fmt.Errorf("动物 %s 的已有特征向量维度无效", record.FaceID)
		}
		var norm float64
		for _, value := range vector {
			if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) {
				return nil, fmt.Errorf("动物 %s 的已有特征向量无效", record.FaceID)
			}
			norm += float64(value) * float64(value)
		}
		if norm == 0 {
			return nil, fmt.Errorf("动物 %s 的已有特征向量为零", record.FaceID)
		}
		priorVectors[index] = l2NormalizedVector(vector)
	}
	newMatches := make([][]int, len(records))
	priorMatches := make([]int, len(previous))
	for index := range records {
		records[index].FaceID = "face_" + newID()
		for priorIndex, prior := range previous {
			if animalBoxOverlap(records[index], prior) >= 0.5 && faceVectorDot(faces[index].Embedding, priorVectors[priorIndex]) >= 0.9 {
				newMatches[index] = append(newMatches[index], priorIndex)
				priorMatches[priorIndex]++
			}
		}
	}
	for index, matches := range newMatches {
		if len(matches) == 1 && priorMatches[matches[0]] == 1 {
			records[index].FaceID = previous[matches[0]].FaceID
		}
	}
	return records, nil
}

func animalBoxOverlap(a, b faceRecord) float64 {
	width := math.Max(0, math.Min(a.BBoxX+a.BBoxW, b.BBoxX+b.BBoxW)-math.Max(a.BBoxX, b.BBoxX))
	height := math.Max(0, math.Min(a.BBoxY+a.BBoxH, b.BBoxY+b.BBoxH)-math.Max(a.BBoxY, b.BBoxY))
	intersection := width * height
	return intersection / (a.BBoxW*a.BBoxH + b.BBoxW*b.BBoxH - intersection)
}
