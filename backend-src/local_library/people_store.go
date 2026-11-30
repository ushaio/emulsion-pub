package local_library

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// 人物分组的读写（Step7）。写操作都在一个事务里完成：用户纠正要么整条生效、
// 要么完全不生效，不会留下「脸已经移出、封面还指着它」这种半套状态。
//
// 语义要点（design §3 第 3 条、§4.4 第 7 条）：
//   - 「这张脸不属于这个人」不删行，而是把该行改成 membership='manual' +
//     source='excluded'。行还在，face_id UNIQUE 仍然挡着它，重建（只重算
//     state='candidate' 的分组、只碰 membership='automatic' 的成员）无法把它
//     复活成自动分组的一员；
//   - 「删除分组」同理，把 state 改成 'rejected' 保留行：它的成员继续冻结，
//     重建不会把同一个人重新聚出来。

// personGroupByID 按 person_id 读一行。person_id 由 (模型空间 + 成员集合) 推导，
// 所以它自己就带着模型空间，不需要额外参数——这正是「一次点击改一个人」所需的
// 全部上下文。
func (s *store) personGroupByID(ctx context.Context, personID string) (personGroupRecord, bool, error) {
	var group personGroupRecord
	err := s.db.QueryRowContext(ctx, `
		SELECT person_id, model_id, model_version, name, cover_face_id, state, created_at, updated_at
		FROM person_groups WHERE person_id = ?`, personID).Scan(
		&group.PersonID, &group.ModelID, &group.ModelVersion, &group.Name,
		&group.CoverFaceID, &group.State, &group.CreatedAt, &group.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return personGroupRecord{}, false, nil
	}
	if err != nil {
		return personGroupRecord{}, false, err
	}
	return group, true, nil
}

// personGroupStats 给出一个人物分组的有效人脸数与封面资产。人脸要 JOIN
// asset_faces 才算数：分析结果被重算替换后，指向旧 face_id 的行成了孤儿。
func (s *store) personGroupStats(ctx context.Context, personID, coverFaceID string) (int, AssetID, error) {
	var count int
	var coverAssetID string
	err := s.db.QueryRowContext(ctx, `
		SELECT
			(SELECT COUNT(DISTINCT asset_faces.asset_id) FROM person_group_faces
			  JOIN asset_faces ON asset_faces.face_id = person_group_faces.face_id
			  WHERE person_group_faces.person_id = ? AND person_group_faces.source <> ?),
			COALESCE((SELECT asset_id FROM asset_faces WHERE face_id = ?), '')`,
		personID, personGroupSourceExcluded, coverFaceID).Scan(&count, &coverAssetID)
	if err != nil {
		return 0, "", err
	}
	return count, AssetID(coverAssetID), nil
}

// peopleGroupFilter 是已经归一化过的列表查询条件。
type peopleGroupFilter struct {
	state        string
	nameContains string
	limit        int
	offset       int
}

// listPeopleGroups 读出人物网格的一页。
//
// 计数走 asset_faces 的 JOIN：某张脸的分析结果被重算替换掉之后，指向旧 face_id
// 的分组行就成了孤儿，它们不该再被算成成员（也不能把整个分组撑在界面上）。
func (s *store) listPeopleGroups(ctx context.Context, modelID, modelVersion string, filter peopleGroupFilter) ([]PersonGroupDTO, error) {
	return s.listRecognitionGroups(ctx, []faceIndexTarget{{ModelID: modelID, ModelVersion: modelVersion}}, filter)
}

func (s *store) listRecognitionGroups(ctx context.Context, targets []faceIndexTarget, filter peopleGroupFilter) ([]PersonGroupDTO, error) {

	// 计数是「这个人物出现在多少张**照片**里」，不是「有多少张脸」：同一张照片里检出两张同人的脸
	// （镜子、合影里的分身、重复框）只算一次，否则卡片上的「N 张照片」会比实际张数大。
	// 详情页的人脸网格仍按脸分页（FaceTotal），那里「共 N 张脸」是对的。
	statement := `
		SELECT person_groups.person_id, person_groups.name, person_groups.state, person_groups.model_id,
		       person_groups.created_at, person_groups.updated_at, person_groups.cover_face_id,
		       COUNT(DISTINCT asset_faces.asset_id) AS face_count,
		       COALESCE((SELECT a.asset_id FROM asset_faces a WHERE a.face_id = person_groups.cover_face_id), '') AS cover_asset_id,
		       COALESCE((SELECT assets.modified_at_ns FROM asset_faces a JOIN assets ON assets.id = a.asset_id WHERE a.face_id = person_groups.cover_face_id), 0) AS cover_modified,
		       COALESCE((SELECT assets.byte_size FROM asset_faces a JOIN assets ON assets.id = a.asset_id WHERE a.face_id = person_groups.cover_face_id), 0) AS cover_size
		FROM person_groups
		LEFT JOIN person_group_faces
		       ON person_group_faces.person_id = person_groups.person_id AND person_group_faces.source <> ?
		LEFT JOIN asset_faces ON asset_faces.face_id = person_group_faces.face_id
		WHERE (`
	args := []any{personGroupSourceExcluded}
	for i, target := range targets {
		if i > 0 {
			statement += ` OR `
		}
		statement += `(person_groups.model_id = ? AND person_groups.model_version = ?)`
		args = append(args, target.ModelID, target.ModelVersion)
	}
	statement += `)`
	if filter.state == "" {
		// 默认只看用户能操作的分组；rejected 是删除后的墓碑，hidden 要显式查询。
		statement += ` AND person_groups.state IN (?, ?)`
		args = append(args, personGroupStateCandidate, personGroupStateConfirmed)
	} else {
		statement += ` AND person_groups.state = ?`
		args = append(args, filter.state)
	}
	if filter.nameContains != "" {
		statement += ` AND person_groups.name LIKE ?`
		args = append(args, "%"+filter.nameContains+"%")
	}
	statement += `
		GROUP BY person_groups.person_id
		HAVING face_count > 0
		ORDER BY face_count DESC, person_groups.updated_at DESC, person_groups.person_id
		LIMIT ? OFFSET ?`
	args = append(args, filter.limit, filter.offset)

	rows, err := s.db.QueryContext(ctx, statement, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := []PersonGroupDTO{}
	for rows.Next() {
		var group PersonGroupDTO
		var coverAssetID, modelID string
		if err := rows.Scan(&group.PersonID, &group.Name, &group.State, &modelID, &group.CreatedAt, &group.UpdatedAt,
			&group.CoverFaceID, &group.FaceCount, &coverAssetID, &group.coverModifiedAtNS, &group.coverByteSize); err != nil {
			return nil, err
		}
		group.Kind = recognitionGroupKind(modelID)
		group.CoverAssetID = AssetID(coverAssetID)
		groups = append(groups, group)
	}
	return groups, rows.Err()
}

// personGroupFaces 读出一个分组的一页人脸（不含被人工排除的占位行，它们不是
// 这个人的脸），并给出可用总数与排除数，供界面显示「已移出 N 张」。
func (s *store) personGroupFaces(ctx context.Context, personID string, limit, offset int) ([]PersonFaceDTO, int, int, error) {
	var visible, excluded int
	err := s.db.QueryRowContext(ctx, `
		SELECT
			(SELECT COUNT(*) FROM person_group_faces
			  JOIN asset_faces ON asset_faces.face_id = person_group_faces.face_id
			  WHERE person_group_faces.person_id = ? AND person_group_faces.source <> ?),
			(SELECT COUNT(*) FROM person_group_faces
			  WHERE person_id = ? AND source = ?)`,
		personID, personGroupSourceExcluded, personID, personGroupSourceExcluded).Scan(&visible, &excluded)
	if err != nil {
		return nil, 0, 0, err
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT asset_faces.face_id, asset_faces.asset_id, asset_faces.bbox_x, asset_faces.bbox_y,
		       asset_faces.bbox_w, asset_faces.bbox_h, asset_faces.confidence, asset_faces.quality,
		       person_group_faces.created_at, person_group_faces.membership, person_group_faces.source,
		       assets.modified_at_ns, assets.byte_size
		FROM person_group_faces
		JOIN asset_faces ON asset_faces.face_id = person_group_faces.face_id
		JOIN assets ON assets.id = asset_faces.asset_id
		WHERE person_group_faces.person_id = ? AND person_group_faces.source <> ?
		ORDER BY asset_faces.quality, person_group_faces.created_at, asset_faces.face_id
		LIMIT ? OFFSET ?`, personID, personGroupSourceExcluded, limit, offset)
	if err != nil {
		return nil, 0, 0, err
	}
	defer rows.Close()
	faces := []PersonFaceDTO{}
	for rows.Next() {
		var face PersonFaceDTO
		var assetID string
		if err := rows.Scan(&face.FaceID, &assetID, &face.BBoxX, &face.BBoxY, &face.BBoxW, &face.BBoxH,
			&face.Confidence, &face.Quality, &face.CreatedAt, &face.Membership, &face.Source,
			&face.modifiedAtNS, &face.byteSize); err != nil {
			return nil, 0, 0, err
		}
		face.AssetID = AssetID(assetID)
		faces = append(faces, face)
	}
	return faces, visible, excluded, rows.Err()
}

// renamePersonGroup 改名字。空名字是合法的「清除」，会被存成空串。
func (s *store) renamePersonGroup(ctx context.Context, personID, name string, now int64) error {
	result, err := s.db.ExecContext(ctx,
		`UPDATE person_groups SET name = ?, updated_at = ? WHERE person_id = ?`, name, now, personID)
	if err != nil {
		return err
	}
	return requirePersonGroupUpdated(result, personID)
}

// setPersonGroupCover 换封面。封面必须是这个分组里、没有被排除的一张脸：封面
// 指向一张不属于该组的脸（或指向被移出的脸）在界面上就是空缩略图。
func (s *store) setPersonGroupCover(ctx context.Context, personID, faceID string, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var count int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM person_group_faces
		WHERE person_id = ? AND face_id = ? AND source <> ?`,
		personID, faceID, personGroupSourceExcluded).Scan(&count); err != nil {
		return err
	}
	if count == 0 {
		return newError(ErrPersonInvalid, "这张脸不在该分组里", map[string]any{"personId": personID, "faceId": faceID})
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE person_groups SET cover_face_id = ?, updated_at = ? WHERE person_id = ?`,
		faceID, now, personID); err != nil {
		return err
	}
	return tx.Commit()
}

// setPersonGroupState 改分组状态。'candidate' 会让它重新参与自动聚类。
func (s *store) setPersonGroupState(ctx context.Context, personID, state string, now int64) error {
	result, err := s.db.ExecContext(ctx,
		`UPDATE person_groups SET state = ?, updated_at = ? WHERE person_id = ?`, state, now, personID)
	if err != nil {
		return err
	}
	return requirePersonGroupUpdated(result, personID)
}

// mergePersonGroups 把 source 的成员并入 target，然后删掉 source 这一行。
//
// 并入的成员一律记成 manual：合并是用户的显式决定，下一次重建不该把它拆开。
// 被排除的占位行原样搬运（『这张脸不属于这个人』在合并后依然成立）。
func (s *store) mergePersonGroups(ctx context.Context, sourceID, targetID string, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	source, err := personGroupInTx(ctx, tx, sourceID)
	if err != nil {
		return err
	}
	target, err := personGroupInTx(ctx, tx, targetID)
	if err != nil {
		return err
	}
	if source.ModelID != target.ModelID || source.ModelVersion != target.ModelVersion {
		return newError(ErrPersonInvalid, "只能合并同一个模型空间里的分组", map[string]any{
			"sourceId": sourceID, "targetId": targetID,
		})
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE person_group_faces
		SET person_id = ?,
		    membership = ?,
		    source = CASE WHEN source = ? THEN ? ELSE ? END
		WHERE person_id = ?`,
		targetID, personGroupMembershipManual,
		personGroupSourceExcluded, personGroupSourceExcluded, personGroupMembershipManual,
		sourceID); err != nil {
		return err
	}
	coverID := target.CoverFaceID
	if coverID == "" {
		coverID = source.CoverFaceID
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE person_groups
		SET cover_face_id = ?, state = ?, updated_at = ?
		WHERE person_id = ?`,
		coverID, personGroupStateConfirmed, now, targetID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM person_groups WHERE person_id = ?`, sourceID); err != nil {
		return err
	}
	return tx.Commit()
}

// removeFaceFromPerson 是「这张脸不是这个人」：保留行、把它标成人工排除。
// 如果移出的正好是封面，顺手改到还在组里的另一张脸上。
func (s *store) removeFaceFromPerson(ctx context.Context, personID, faceID string, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	group, err := personGroupInTx(ctx, tx, personID)
	if err != nil {
		return err
	}
	var current string
	err = tx.QueryRowContext(ctx, `
		SELECT source FROM person_group_faces WHERE person_id = ? AND face_id = ?`,
		personID, faceID).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return newError(ErrPersonInvalid, "这张脸不在该分组里", map[string]any{"personId": personID, "faceId": faceID})
	}
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE person_group_faces SET membership = ?, source = ?
		WHERE person_id = ? AND face_id = ?`,
		personGroupMembershipManual, personGroupSourceExcluded, personID, faceID); err != nil {
		return err
	}
	coverID := group.CoverFaceID
	if coverID == faceID {
		if err := tx.QueryRowContext(ctx, `
			SELECT face_id FROM person_group_faces
			WHERE person_id = ? AND source <> ?
			ORDER BY created_at, face_id LIMIT 1`,
			personID, personGroupSourceExcluded).Scan(&coverID); errors.Is(err, sql.ErrNoRows) {
			coverID = ""
		} else if err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE person_groups SET cover_face_id = ?, updated_at = ? WHERE person_id = ?`,
		coverID, now, personID); err != nil {
		return err
	}
	return tx.Commit()
}

// assignFaceToPerson 是「把这张脸归到这个人」：脸可能原本属于别的分组（自动
// 聚错的），所以先把它的旧归属删掉再插入——face_id UNIQUE 不允许两处同时持有。
// 被隐藏或已删除的分组会因为这次显式指派而回到 confirmed。
func (s *store) assignFaceToPerson(ctx context.Context, personID, faceID string, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	group, err := personGroupInTx(ctx, tx, personID)
	if err != nil {
		return err
	}
	var exists int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM asset_faces WHERE face_id = ? AND model_id = ? AND model_version = ?`,
		faceID, group.ModelID, group.ModelVersion).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		return newError(ErrPersonInvalid, "这张脸不在当前模型空间里", map[string]any{"faceId": faceID})
	}
	// 记下它原本挂在哪个分组：搬走之后，那个分组的封面可能正指着它。
	var previousPersonID string
	err = tx.QueryRowContext(ctx, `SELECT person_id FROM person_group_faces WHERE face_id = ?`, faceID).Scan(&previousPersonID)
	if errors.Is(err, sql.ErrNoRows) {
		previousPersonID = ""
	} else if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM person_group_faces WHERE face_id = ?`, faceID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO person_group_faces(person_id, face_id, membership, source, created_at)
		VALUES(?, ?, ?, ?, ?)`,
		personID, faceID, personGroupMembershipManual, personGroupMembershipManual, now); err != nil {
		return err
	}
	state := group.State
	if state == personGroupStateRejected || state == personGroupStateHidden {
		state = personGroupStateConfirmed
	}
	coverID := group.CoverFaceID
	if coverID == "" {
		coverID = faceID
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE person_groups SET cover_face_id = ?, state = ?, updated_at = ? WHERE person_id = ?`,
		coverID, state, now, personID); err != nil {
		return err
	}
	// 这张脸是从别的分组搬过来的：如果那个分组的封面正指着它，改到还在组里的
	// 第一张脸上（没有就留空），不然它的封面会变成一张不属于它的脸。
	if previousPersonID != "" && previousPersonID != personID {
		if _, err := tx.ExecContext(ctx, `
			UPDATE person_groups
			SET cover_face_id = COALESCE((
					SELECT f.face_id FROM person_group_faces f
					WHERE f.person_id = person_groups.person_id AND f.source <> ?
					ORDER BY f.created_at, f.face_id LIMIT 1), ''),
			    updated_at = ?
			WHERE person_id = ? AND cover_face_id = ?`,
			personGroupSourceExcluded, now, previousPersonID, faceID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// deletePersonGroups 把分组标成 rejected（墓碑）：行留着，成员继续冻结，重建
// 不会把同一个分组重新聚出来；列表默认不再显示它们。
func (s *store) deletePersonGroups(ctx context.Context, personIDs []string, now int64) (PersonDeleteResult, error) {
	result := PersonDeleteResult{}
	if len(personIDs) == 0 {
		return result, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(personIDs)), ",")
	args := make([]any, 0, len(personIDs))
	for _, personID := range personIDs {
		args = append(args, personID)
	}
	update, err := tx.ExecContext(ctx,
		`UPDATE person_groups SET state = ?, updated_at = ? WHERE person_id IN (`+placeholders+`)`,
		append([]any{personGroupStateRejected, now}, args...)...)
	if err != nil {
		return result, err
	}
	affected, err := update.RowsAffected()
	if err != nil {
		return result, err
	}
	result.Groups = int(affected)
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*), COUNT(DISTINCT asset_faces.asset_id)
		FROM person_group_faces
		JOIN asset_faces ON asset_faces.face_id = person_group_faces.face_id
		WHERE person_group_faces.person_id IN (`+placeholders+`)`, args...).Scan(&result.Faces, &result.Assets); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}

// deleteAllFaceData 清空人脸相关的四张表，可选择连模型行一起删（文件由 Manager
// 层在事务提交后删，先删文件再提交会让「校验失败」的模型留下脏行）。
func (s *store) deleteAllFaceData(ctx context.Context, deleteModels bool) (PersonDeleteResult, error) {
	result := PersonDeleteResult{}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	for _, table := range []string{"person_group_faces", "person_groups", "asset_faces", "face_index_status"} {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+table).Scan(&count); err != nil {
			return result, err
		}
		switch table {
		case "person_groups":
			result.Groups = count
		case "person_group_faces":
			result.Faces = count
		case "asset_faces":
			result.Assets = count
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM `+table); err != nil {
			return result, err
		}
	}
	if deleteModels {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM face_models`).Scan(&result.Models); err != nil {
			return result, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM face_models`); err != nil {
			return result, err
		}
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}

// pruneOrphanPersonGroupFaces 清掉指向已消失人脸的分组行：照片被删除或重新
// 分析后旧 face_id 就没了，但 person_group_faces 没有到 asset_faces 的外键。
// 重建前跑一次，让冻结集合始终只包含真实存在过的脸。
func (s *store) pruneOrphanPersonGroupFaces(ctx context.Context, modelID, modelVersion string) error {
	_, err := s.db.ExecContext(ctx, `
		DELETE FROM person_group_faces
		WHERE person_id IN (
			SELECT person_id FROM person_groups WHERE model_id = ? AND model_version = ?)
		  AND face_id NOT IN (
			SELECT face_id FROM asset_faces WHERE model_id = ? AND model_version = ?)`,
		modelID, modelVersion, modelID, modelVersion)
	return err
}

// personGroupInTx 在事务里读一行分组，读不到就是 PERSON_NOT_FOUND。
func personGroupInTx(ctx context.Context, tx *sql.Tx, personID string) (personGroupRecord, error) {
	var group personGroupRecord
	err := tx.QueryRowContext(ctx, `
		SELECT person_id, model_id, model_version, name, cover_face_id, state, created_at, updated_at
		FROM person_groups WHERE person_id = ?`, personID).Scan(
		&group.PersonID, &group.ModelID, &group.ModelVersion, &group.Name,
		&group.CoverFaceID, &group.State, &group.CreatedAt, &group.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return personGroupRecord{}, newError(ErrPersonNotFound, "人物分组不存在", map[string]any{"personId": personID})
	}
	if err != nil {
		return personGroupRecord{}, err
	}
	return group, nil
}

func requirePersonGroupUpdated(result sql.Result, personID string) error {
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return newError(ErrPersonNotFound, "人物分组不存在", map[string]any{"personId": personID})
	}
	return nil
}

// personGroupFaceIDs 用于测试与日志：列出某分组当前的有效成员。
func (s *store) personGroupFaceIDs(ctx context.Context, personID string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT face_id FROM person_group_faces
		WHERE person_id = ? AND source <> ?
		ORDER BY face_id`, personID, personGroupSourceExcluded)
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

// assetPersonRow 是「这张照片上有谁」的一行：一个人 + 归属它的那张脸。
type assetPersonRow struct {
	PersonID     string
	Name         string
	State        string
	FaceID       string
	Confidence   float64
	Quality      string
	Membership   string
	ModifiedAtNS int64
	ByteSize     int64
}

// peopleForAsset 读出一张照片上认出来的人（按分组去重前就是「脸 → 分组」的映射）。
// 被用户移出的脸（excluded 占位行）和已隐藏/已删除的分组都不算。
func (s *store) peopleForAsset(ctx context.Context, assetID AssetID, modelID, modelVersion string) ([]assetPersonRow, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT person_groups.person_id, person_groups.name, person_groups.state,
		       asset_faces.face_id, asset_faces.confidence, asset_faces.quality,
		       person_group_faces.membership, assets.modified_at_ns, assets.byte_size
		FROM asset_faces
		JOIN person_group_faces ON person_group_faces.face_id = asset_faces.face_id
		JOIN person_groups ON person_groups.person_id = person_group_faces.person_id
		JOIN assets ON assets.id = asset_faces.asset_id
		WHERE asset_faces.asset_id = ? AND asset_faces.model_id = ? AND asset_faces.model_version = ?
		  AND person_group_faces.source <> ? AND person_groups.state NOT IN (?, ?)
		ORDER BY asset_faces.created_at, asset_faces.face_id`,
		assetID, modelID, modelVersion, personGroupSourceExcluded, personGroupStateHidden, personGroupStateRejected)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	people := []assetPersonRow{}
	for rows.Next() {
		var row assetPersonRow
		if err := rows.Scan(&row.PersonID, &row.Name, &row.State, &row.FaceID, &row.Confidence,
			&row.Quality, &row.Membership, &row.ModifiedAtNS, &row.ByteSize); err != nil {
			return nil, err
		}
		people = append(people, row)
	}
	return people, rows.Err()
}

// faceCropSource 是把一张脸裁成缩略图所需的全部信息：它属于哪张照片、框在哪，
// 以及那张照片的内容版本（裁剪缓存的键）。
type faceCropSource struct {
	FaceID       string
	AssetID      AssetID
	BBoxX        float64
	BBoxY        float64
	BBoxW        float64
	BBoxH        float64
	ModifiedAtNS int64
	ByteSize     int64
}

// faceCropSourceFor 按 face_id 读裁剪参数。face_id 由 (资产, 模型, 位置) 推导，
// 本身就是全局唯一的，因此裁剪路由不需要在 URL 里带模型身份。找不到（脸已被
// 重新索引掉、照片已删除）时返回 false，让路由回 404 而不是报错。
func (s *store) faceCropSourceFor(ctx context.Context, faceID string) (faceCropSource, bool, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT asset_faces.face_id, asset_faces.asset_id, asset_faces.bbox_x, asset_faces.bbox_y,
		       asset_faces.bbox_w, asset_faces.bbox_h, assets.modified_at_ns, assets.byte_size
		FROM asset_faces
		JOIN assets ON assets.id = asset_faces.asset_id
		WHERE asset_faces.face_id = ?`, faceID)
	var source faceCropSource
	var assetID string
	err := row.Scan(&source.FaceID, &assetID, &source.BBoxX, &source.BBoxY, &source.BBoxW, &source.BBoxH,
		&source.ModifiedAtNS, &source.ByteSize)
	if errors.Is(err, sql.ErrNoRows) {
		return faceCropSource{}, false, nil
	}
	if err != nil {
		return faceCropSource{}, false, err
	}
	source.AssetID = AssetID(assetID)
	return source, true, nil
}
