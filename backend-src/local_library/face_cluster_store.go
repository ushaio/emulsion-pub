package local_library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
)

// 人物分组的落库层（Step6）。表结构见 store.go 的 M022 注释；这里负责
// 「读向量 → 聚类 → 在一个事务里换掉候选分组」这条链路。
//
// 重建只碰 state='candidate' 的分组：
//   - confirmed/hidden/rejected 的分组及其成员完全不参与（design §4.4 第 7 条），
//     用户确认过的人不会被下一次扫描抹掉；
//   - membership='manual' 的行是用户纠正的占位符（比如「这张脸不属于这个人」），
//     它们留在原分组下、把那张脸挡在自动聚类之外，所以重建不会复活被移出的脸
//     （face_id UNIQUE 也保证同一张脸不会同时挂到两个分组上）。
//
// 算法本身在 face_cluster.go（纯函数），这里只做 IO 与事务边界。

// person_groups.state 的取值。
const (
	personGroupStateCandidate = "candidate"
	personGroupStateConfirmed = "confirmed"
	personGroupStateHidden    = "hidden"
	personGroupStateRejected  = "rejected"
)

// person_group_faces.membership / source 的取值。
const (
	personGroupMembershipAutomatic = "automatic"
	personGroupMembershipManual    = "manual"
	personGroupSourceAutomatic     = "automatic"
	personGroupSourceExcluded      = "excluded"
)

// personGroupRecord 对应 person_groups 的一行。
type personGroupRecord struct {
	PersonID     string
	ModelID      string
	ModelVersion string
	Name         string
	CoverFaceID  string
	State        string
	CreatedAt    int64
	UpdatedAt    int64
}

// personGroupMember 对应 person_group_faces 的一行（连同所属分组的状态）。
type personGroupMember struct {
	PersonID   string
	FaceID     string
	Membership string
	Source     string
	CreatedAt  int64
}

// listFaceVectors 读出一个向量空间里所有参与聚类的脸。quality='skipped' 的行
// 是「这张照片在这一版模型下次要重算」的记账，不是结果，必须排除。
func (s *store) listFaceVectors(ctx context.Context, modelID, modelVersion string) ([]faceClusterInput, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT face_id, asset_id, quality, embedding
		FROM asset_faces
		WHERE model_id = ? AND model_version = ? AND quality <> ?
		ORDER BY face_id`, modelID, modelVersion, faceQualitySkipped)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	faces := []faceClusterInput{}
	for rows.Next() {
		var faceID, assetID, quality string
		var embedding []byte
		if err := rows.Scan(&faceID, &assetID, &quality, &embedding); err != nil {
			return nil, err
		}
		vector, err := decodeEmbedding(embedding)
		if err != nil {
			return nil, err
		}
		faces = append(faces, faceClusterInput{
			FaceID:  faceID,
			AssetID: AssetID(assetID),
			Quality: quality,
			Vector:  vector,
		})
	}
	return faces, rows.Err()
}

// frozenFaceIDs 返回自动聚类不得触碰的脸：被 manual 行钉住的脸，以及已经属于
// confirmed/hidden/rejected 分组的成员。它们的位置由用户（或上一次的人工决定）
// 定下，重建必须原样保留。
func (s *store) frozenFaceIDs(ctx context.Context, modelID, modelVersion string) (map[string]struct{}, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT person_group_faces.face_id
		FROM person_group_faces
		JOIN person_groups ON person_groups.person_id = person_group_faces.person_id
		WHERE person_groups.model_id = ? AND person_groups.model_version = ?
		  AND (person_group_faces.membership = ? OR person_groups.state <> ?)`,
		modelID, modelVersion, personGroupMembershipManual, personGroupStateCandidate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	frozen := map[string]struct{}{}
	for rows.Next() {
		var faceID string
		if err := rows.Scan(&faceID); err != nil {
			return nil, err
		}
		frozen[faceID] = struct{}{}
	}
	return frozen, rows.Err()
}

// listPersonGroups 读出一个向量空间的全部分组（人物视图与测试都用它）。
func (s *store) listPersonGroups(ctx context.Context, modelID, modelVersion string) ([]personGroupRecord, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT person_id, name, cover_face_id, state, created_at, updated_at
		FROM person_groups
		WHERE model_id = ? AND model_version = ?
		ORDER BY person_id`, modelID, modelVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := []personGroupRecord{}
	for rows.Next() {
		group := personGroupRecord{ModelID: modelID, ModelVersion: modelVersion}
		if err := rows.Scan(&group.PersonID, &group.Name, &group.CoverFaceID, &group.State, &group.CreatedAt, &group.UpdatedAt); err != nil {
			return nil, err
		}
		groups = append(groups, group)
	}
	return groups, rows.Err()
}

// listPersonGroupMembers 读出一个向量空间里所有分组的成员行。
func (s *store) listPersonGroupMembers(ctx context.Context, modelID, modelVersion string) ([]personGroupMember, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT person_group_faces.person_id, person_group_faces.face_id, person_group_faces.membership, person_group_faces.source
		FROM person_group_faces
		JOIN person_groups ON person_groups.person_id = person_group_faces.person_id
		WHERE person_groups.model_id = ? AND person_groups.model_version = ?
		ORDER BY person_group_faces.face_id`, modelID, modelVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	members := []personGroupMember{}
	for rows.Next() {
		var member personGroupMember
		if err := rows.Scan(&member.PersonID, &member.FaceID, &member.Membership, &member.Source); err != nil {
			return nil, err
		}
		members = append(members, member)
	}
	return members, rows.Err()
}

// replaceCandidatePersonGroups 在一个事务里把候选分组换成这次聚类的结果。
// 顺序不能变：先删候选分组的自动成员，再删「已经没有任何 manual 成员」的候选
// 分组（带着 manual 行的分组要留下，它们是用户纠正的落脚点），最后写入新分组
// 与新成员。整个动作是一次提交，中途失败就整体回滚，不会留下半套分组。
func (s *store) replaceCandidatePersonGroups(ctx context.Context, modelID, modelVersion string, groups []faceClusterGroup, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM person_group_faces
		WHERE membership = ?
		  AND person_id IN (
		      SELECT person_id FROM person_groups
		      WHERE model_id = ? AND model_version = ? AND state = ?)`,
		personGroupMembershipAutomatic, modelID, modelVersion, personGroupStateCandidate); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM person_groups
		WHERE model_id = ? AND model_version = ? AND state = ?
		  AND person_id NOT IN (
		      SELECT person_id FROM person_group_faces WHERE membership = ?)`,
		modelID, modelVersion, personGroupStateCandidate, personGroupMembershipManual); err != nil {
		return err
	}
	groupStatement, err := tx.PrepareContext(ctx, `
		INSERT INTO person_groups(person_id, model_id, model_version, name, cover_face_id, state, created_at, updated_at)
		VALUES(?, ?, ?, '', ?, ?, ?, ?)
		ON CONFLICT(person_id) DO UPDATE SET
			cover_face_id = excluded.cover_face_id,
			updated_at = excluded.updated_at`)
	if err != nil {
		return err
	}
	defer groupStatement.Close()
	memberStatement, err := tx.PrepareContext(ctx, `
		INSERT INTO person_group_faces(person_id, face_id, membership, source, created_at)
		VALUES(?, ?, ?, ?, ?)
		ON CONFLICT(face_id) DO NOTHING`)
	if err != nil {
		return err
	}
	defer memberStatement.Close()
	for _, group := range groups {
		personID := personIDFor(modelID, modelVersion, group.FaceIDs)
		if _, err := groupStatement.ExecContext(ctx, personID, modelID, modelVersion, group.CoverFaceID,
			personGroupStateCandidate, now, now); err != nil {
			return err
		}
		for _, faceID := range group.FaceIDs {
			if _, err := memberStatement.ExecContext(ctx, personID, faceID,
				personGroupMembershipAutomatic, personGroupSourceAutomatic, now); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

// personIDFor 由成员集合推导分组 id：同样的一组脸在同一个向量空间里必然得到
// 同一个 person_id，所以「重建两次结果一致」是可断言的；成员变了就换 id，
// 候选分组本来就是整体重算的。用户手动改名/确认后分组状态变为非 candidate，
// 不再参与重建，id 也就稳定下来了。
func personIDFor(modelID, modelVersion string, faceIDs []string) string {
	digest := sha256.New()
	digest.Write([]byte("person-group"))
	for _, part := range append([]string{modelID, modelVersion}, faceIDs...) {
		digest.Write([]byte{0})
		digest.Write([]byte(part))
	}
	return "person_" + hex.EncodeToString(digest.Sum(nil))[:24]
}

// rebuildPersonGroupsRun 是 Step6 挂进人脸索引任务的实现：每分析若干张照片
// 就把该向量空间重算一次，让人物分组渐进出现（design §4.5）。
//
// 它是幂等的：同样的向量必然得到同样的分组，候选分组的 person_id 也由成员
// 集合推导，所以重复调用不会制造重复分组，只会刷新封面与时间戳。
func (m *Manager) rebuildPersonGroupsRun(ctx context.Context, session *librarySession, modelID, modelVersion string) error {
	if session == nil || session.store == nil {
		return nil
	}
	// 照片被删除或重新分析后旧 face_id 就没了，但 person_group_faces 没有到
	// asset_faces 的外键：先把这些孤儿清掉，冻结集合才只包含真实存在过的脸。
	if err := session.store.pruneOrphanPersonGroupFaces(ctx, modelID, modelVersion); err != nil {
		return err
	}
	faces, err := session.store.listFaceVectors(ctx, modelID, modelVersion)
	if err != nil {
		return err
	}
	frozen, err := session.store.frozenFaceIDs(ctx, modelID, modelVersion)
	if err != nil {
		return err
	}
	inputs := make([]faceClusterInput, 0, len(faces))
	for _, face := range faces {
		if _, keep := frozen[face.FaceID]; keep {
			continue
		}
		inputs = append(inputs, face)
	}
	params := faceClusterDefaultParams()
	if recognitionGroupKind(modelID) != "person" {
		params.Threshold = 0.8
		params.ChainSlack = 0.05
		params.MinMembers = 2
	}
	groups := faceClusterFaces(inputs, params)
	return session.store.replaceCandidatePersonGroups(ctx, modelID, modelVersion, groups, faceIndexNow())
}
