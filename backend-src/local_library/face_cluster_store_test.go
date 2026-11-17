package local_library

import (
	"context"
	"fmt"
	"reflect"
	"testing"
)

// 聚类落库层的单测：直接用真库（store、session、manifest 都是生产实现），
// 把人脸行按指定向量塞进 asset_faces，再跑重建看 person_groups 的结果。
// 算法本身在 face_cluster_test.go 里用纯构造向量覆盖，这里只关心
// 「谁能被重建、谁必须原样保留」。

const (
	faceClusterTestModelID      = "sface"
	faceClusterTestModelVersion = "2021dec"
)

// faceClusterSeed 描述一张准备落库的脸。AssetID / FaceID 由夹具生成。
type faceClusterSeed struct {
	Name         string
	Quality      string
	Vector       []float32
	ModelID      string
	ModelVersion string
	AssetID      AssetID
	FaceID       string
}

// seedFaceClusterLibrary 给每个 seed 建一张独立照片（独立 asset，所以不同 seed
// 的脸天然满足 cannot-link 的「不同图」条件），再落下一条人脸行。
func seedFaceClusterLibrary(t *testing.T, seeds []faceClusterSeed) (*Manager, *librarySession, []faceClusterSeed) {
	t.Helper()
	manager, session := newIndexedTestLibrary(t, nil)
	seeded := make([]faceClusterSeed, len(seeds))
	for index, seed := range seeds {
		if seed.Name == "" {
			seed.Name = fmt.Sprintf("face-cluster-%02d.jpg", index)
		}
		if seed.ModelID == "" {
			seed.ModelID = faceClusterTestModelID
		}
		if seed.ModelVersion == "" {
			seed.ModelVersion = faceClusterTestModelVersion
		}
		assetID, _ := seedLibraryImage(t, session, seed.Name, 64, 64)
		seed.AssetID = assetID
		seed.FaceID = fmt.Sprintf("face-%02d", index)
		seeded[index] = seed
		if err := session.store.replaceAssetFaces(session.ctx, assetID, seed.ModelID, seed.ModelVersion,
			[]faceRecord{faceClusterTestRecord(seed)}); err != nil {
			t.Fatalf("seed face %s: %v", seed.FaceID, err)
		}
	}
	return manager, session, seeded
}

func faceClusterTestRecord(seed faceClusterSeed) faceRecord {
	return faceRecord{
		FaceID:       seed.FaceID,
		AssetID:      seed.AssetID,
		ModelID:      seed.ModelID,
		ModelVersion: seed.ModelVersion,
		BBoxX:        0.1,
		BBoxY:        0.1,
		BBoxW:        0.3,
		BBoxH:        0.3,
		Confidence:   0.9,
		Quality:      seed.Quality,
		Embedding:    encodeEmbedding(seed.Vector),
		CreatedAt:    faceIndexNow(),
	}
}

// 标准单位向量：同向 = 1.0，正交 = 0.0。
func faceClusterUnitX() []float32 { return []float32{1, 0, 0, 0} }
func faceClusterUnitY() []float32 { return []float32{0, 1, 0, 0} }

func faceClusterGroupByID(t *testing.T, session *librarySession, personID string) (personGroupRecord, bool) {
	t.Helper()
	groups, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, faceClusterTestModelVersion)
	if err != nil {
		t.Fatalf("list person groups: %v", err)
	}
	for _, group := range groups {
		if group.PersonID == personID {
			return group, true
		}
	}
	return personGroupRecord{}, false
}

func faceClusterMemberByFace(t *testing.T, session *librarySession, faceID string) (personGroupMember, bool) {
	t.Helper()
	members, err := session.store.listPersonGroupMembers(session.ctx, faceClusterTestModelID, faceClusterTestModelVersion)
	if err != nil {
		t.Fatalf("list person group members: %v", err)
	}
	for _, member := range members {
		if member.FaceID == faceID {
			return member, true
		}
	}
	return personGroupMember{}, false
}

func faceClusterMembersOf(t *testing.T, session *librarySession, modelVersion, personID string) []string {
	t.Helper()
	members, err := session.store.listPersonGroupMembers(session.ctx, faceClusterTestModelID, modelVersion)
	if err != nil {
		t.Fatalf("list person group members: %v", err)
	}
	ids := []string{}
	for _, member := range members {
		if member.PersonID == personID {
			ids = append(ids, member.FaceID)
		}
	}
	return ids
}

func rebuildFaceClusterTest(t *testing.T, manager *Manager, session *librarySession, modelVersion string) {
	t.Helper()
	if err := manager.rebuildPersonGroupsRun(context.Background(), session, faceClusterTestModelID, modelVersion); err != nil {
		t.Fatalf("rebuild person groups: %v", err)
	}
}

// 两张同向的脸（不同照片）成一组；另一张正交的脸自己一张，不成组。
// 重建两次必须得到同一组：person_id、成员、封面全一致。
func TestRebuildPersonGroupsCreatesGroupsAndIsRepeatable(t *testing.T) {
	manager, session, faces := seedFaceClusterLibrary(t, []faceClusterSeed{
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitY()},
	})
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)

	groups, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, faceClusterTestModelVersion)
	if err != nil {
		t.Fatalf("list person groups: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("同向的两张脸应成一组，实际 %d 组", len(groups))
	}
	if groups[0].State != personGroupStateCandidate {
		t.Fatalf("新建分组应是 candidate，实际 %q", groups[0].State)
	}
	members := faceClusterMembersOf(t, session, faceClusterTestModelVersion, groups[0].PersonID)
	expected := []string{faces[0].FaceID, faces[1].FaceID}
	if !reflect.DeepEqual(members, expected) {
		t.Fatalf("分组应含 %v，实际 %v", expected, members)
	}
	if groups[0].CoverFaceID != faces[0].FaceID && groups[0].CoverFaceID != faces[1].FaceID {
		t.Fatalf("封面应取自组内成员，实际 %q", groups[0].CoverFaceID)
	}

	// 候选分组是整体重算的，重建会刷新时间戳（甚至整行重写），所以「一致」
	// 指的是身份：person_id、状态、封面、成员——它们必须逐字相同。
	first := append([]personGroupRecord(nil), groups...)
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	second, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, faceClusterTestModelVersion)
	if err != nil {
		t.Fatalf("list person groups: %v", err)
	}
	if len(second) != len(first) {
		t.Fatalf("重建两次分组数量应一致：\n第一次 %+v\n第二次 %+v", first, second)
	}
	for index := range first {
		if first[index].PersonID != second[index].PersonID ||
			first[index].State != second[index].State ||
			first[index].CoverFaceID != second[index].CoverFaceID {
			t.Fatalf("重建两次分组的身份应完全一致：\n第一次 %+v\n第二次 %+v", first[index], second[index])
		}
	}
	if got := faceClusterMembersOf(t, session, faceClusterTestModelVersion, second[0].PersonID); !reflect.DeepEqual(got, expected) {
		t.Fatalf("重建后的成员应稳定为 %v，实际 %v", expected, got)
	}
}

// 用户确认过的分组、以及被 manual 行钉住的脸，重建时必须原样保留：
// 它们不参与自动聚类，也不会被新分组抢走。
func TestRebuildPersonGroupsKeepsManualPinsAndConfirmedGroups(t *testing.T) {
	manager, session, faces := seedFaceClusterLibrary(t, []faceClusterSeed{
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()}, // 人工确认分组
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()}, // 自动聚类
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()}, // 自动聚类
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()}, // 被 manual 行钉住
	})
	now := faceIndexNow()
	confirmed := "person_confirmed"
	anchor := "person_anchor"
	for _, statement := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO person_groups(person_id, model_id, model_version, name, cover_face_id, state, created_at, updated_at)
		  VALUES(?, ?, ?, '小明', ?, 'confirmed', ?, ?)`,
			[]any{confirmed, faceClusterTestModelID, faceClusterTestModelVersion, faces[0].FaceID, now, now}},
		{`INSERT INTO person_group_faces(person_id, face_id, membership, source, created_at)
		  VALUES(?, ?, 'automatic', 'automatic', ?)`, []any{confirmed, faces[0].FaceID, now}},
		{`INSERT INTO person_groups(person_id, model_id, model_version, name, cover_face_id, state, created_at, updated_at)
		  VALUES(?, ?, ?, '', '', 'candidate', ?, ?)`,
			[]any{anchor, faceClusterTestModelID, faceClusterTestModelVersion, now, now}},
		{`INSERT INTO person_group_faces(person_id, face_id, membership, source, created_at)
		  VALUES(?, ?, 'manual', 'excluded', ?)`, []any{anchor, faces[3].FaceID, now}},
	} {
		if _, err := session.store.db.ExecContext(session.ctx, statement.sql, statement.args...); err != nil {
			t.Fatalf("准备人工分组失败：%v", err)
		}
	}

	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)

	group, ok := faceClusterGroupByID(t, session, confirmed)
	if !ok {
		t.Fatal("用户确认的分组被重建删掉了")
	}
	if group.State != personGroupStateConfirmed || group.Name != "小明" || group.CoverFaceID != faces[0].FaceID {
		t.Fatalf("confirmed 分组被改动：%+v", group)
	}
	if _, ok := faceClusterGroupByID(t, session, anchor); !ok {
		t.Fatal("带着 manual 行的分组被重建删掉了")
	}

	confirmedMember, ok := faceClusterMemberByFace(t, session, faces[0].FaceID)
	if !ok || confirmedMember.PersonID != confirmed {
		t.Fatalf("已确认的脸应留在原分组，实际 %+v", confirmedMember)
	}
	pinned, ok := faceClusterMemberByFace(t, session, faces[3].FaceID)
	if !ok || pinned.PersonID != anchor || pinned.Membership != personGroupMembershipManual || pinned.Source != personGroupSourceExcluded {
		t.Fatalf("被钉住的脸应保留 manual/excluded 占位行，实际 %+v", pinned)
	}

	member, ok := faceClusterMemberByFace(t, session, faces[1].FaceID)
	if !ok {
		t.Fatal("未被冻结的脸应进入自动聚类")
	}
	if member.PersonID == confirmed || member.PersonID == anchor || member.Membership != personGroupMembershipAutomatic {
		t.Fatalf("自动分组应新建在别处，实际 %+v", member)
	}
	autoMembers := faceClusterMembersOf(t, session, faceClusterTestModelVersion, member.PersonID)
	if !reflect.DeepEqual(autoMembers, []string{faces[1].FaceID, faces[2].FaceID}) {
		t.Fatalf("自动分组应只含未被冻结的两张脸，实际 %v", autoMembers)
	}
}

// 向量空间是 (model_id, model_version)：重建一个空间不能碰另一个空间的分组，
// 也不能拿另一个空间的向量来凑数。
func TestRebuildPersonGroupsIgnoresOtherModelVersions(t *testing.T) {
	manager, session, _ := seedFaceClusterLibrary(t, []faceClusterSeed{
		{Quality: faceQualityStandard, Vector: faceClusterUnitX(), ModelVersion: "2021dec"},
		{Quality: faceQualityStandard, Vector: faceClusterUnitX(), ModelVersion: "2021dec"},
		{Quality: faceQualityStandard, Vector: faceClusterUnitX(), ModelVersion: "2099jan"},
		{Quality: faceQualityStandard, Vector: faceClusterUnitX(), ModelVersion: "2099jan"},
	})
	rebuildFaceClusterTest(t, manager, session, "2021dec")

	if groups, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, "2021dec"); err != nil {
		t.Fatalf("list person groups: %v", err)
	} else if len(groups) != 1 || len(faceClusterMembersOf(t, session, faceClusterTestModelVersion, groups[0].PersonID)) != 2 {
		t.Fatalf("2021dec 应有一组两张脸，实际 %d 组", len(groups))
	}
	if groups, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, "2099jan"); err != nil {
		t.Fatalf("list person groups: %v", err)
	} else if len(groups) != 0 {
		t.Fatalf("重建 2021dec 不该动 2099jan，实际 %d 组", len(groups))
	}

	rebuildFaceClusterTest(t, manager, session, "2099jan")
	if groups, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, "2099jan"); err != nil {
		t.Fatalf("list person groups: %v", err)
	} else if len(groups) != 1 || len(faceClusterMembersOf(t, session, "2099jan", groups[0].PersonID)) != 2 {
		t.Fatalf("2099jan 应有一组两张脸，实际 %d 组", len(groups))
	}
	if groups, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, "2021dec"); err != nil {
		t.Fatalf("list person groups: %v", err)
	} else if len(groups) != 1 || len(faceClusterMembersOf(t, session, faceClusterTestModelVersion, groups[0].PersonID)) != 2 {
		t.Fatalf("2021dec 的分组不该被 2099jan 的重建影响，实际 %d 组", len(groups))
	}
}

// quality='skipped' 是「这张照片下次要重算」的记账，不是结果：只剩一张可用脸
// 时不该成组。
func TestRebuildPersonGroupsExcludesSkippedQuality(t *testing.T) {
	manager, session, _ := seedFaceClusterLibrary(t, []faceClusterSeed{
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualitySkipped, Vector: faceClusterUnitX()},
	})
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	groups, err := session.store.listPersonGroups(session.ctx, faceClusterTestModelID, faceClusterTestModelVersion)
	if err != nil {
		t.Fatalf("list person groups: %v", err)
	}
	if len(groups) != 0 {
		t.Fatalf("skipped 的脸不该参与聚类，实际 %d 组", len(groups))
	}
	vectors, err := session.store.listFaceVectors(session.ctx, faceClusterTestModelID, faceClusterTestModelVersion)
	if err != nil {
		t.Fatalf("list face vectors: %v", err)
	}
	if len(vectors) != 1 {
		t.Fatalf("listFaceVectors 应排除 skipped，实际 %d 张", len(vectors))
	}
}
