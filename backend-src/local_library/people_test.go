package local_library

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 用户纠正（Step7）的单测：命名、换封面、移出、并入、合并、隐藏、删除、清空。
// 库、事务、SQL 全是生产实现，只有向量是构造的——「重建不复活」这类承诺只有
// 真库才能证明。

// seedPeopleLibrary 在聚类夹具之上补一行识别器记录：分组接口要按识别器的
// 模型空间读写，没有这行 ListPeopleGroups 会当成「还没分析过」。
func seedPeopleLibrary(t *testing.T, seeds []faceClusterSeed) (*Manager, *librarySession, []faceClusterSeed) {
	t.Helper()
	manager, session, seeded := seedFaceClusterLibrary(t, seeds)
	if err := session.store.upsertFaceModel(session.ctx, faceModelRecord{
		ID: faceClusterTestModelID, Version: faceClusterTestModelVersion, Kind: faceModelKindRecognizer,
		File: "face_recognition_sface_2021dec.onnx", License: "Apache-2.0",
		SHA256: strings.Repeat("b", 64), SizeBytes: 38696353, InstalledAt: 1,
	}); err != nil {
		t.Fatalf("写入 face_models 失败: %v", err)
	}
	return manager, session, seeded
}

// peoplePairSeeds 是「两张同向的脸（不同照片，成一组）+ 一张正交的脸（单独）」
// 这一最常用布局。
func peoplePairSeeds() []faceClusterSeed {
	return []faceClusterSeed{
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitY()},
	}
}

func peopleCount(t *testing.T, session *librarySession, table string) int {
	t.Helper()
	var count int
	if err := session.store.db.QueryRowContext(session.ctx, `SELECT COUNT(*) FROM `+table).Scan(&count); err != nil {
		t.Fatalf("统计 %s: %v", table, err)
	}
	return count
}

func requirePeopleErrorCode(t *testing.T, err error, code ErrorCode) {
	t.Helper()
	if err == nil {
		t.Fatalf("期望错误码 %s，实际没有错误", code)
	}
	var appErr *AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("期望 AppError，实际 %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("期望错误码 %s，实际 %s（%s）", code, appErr.Code, appErr.Message)
	}
}

// personGroupFaceIDsOrFail 列出某个分组里「可见」的人脸（不含被移出的占位行）。
func personGroupFaceIDsOrFail(t *testing.T, session *librarySession, personID string) []string {
	t.Helper()
	ids, err := session.store.personGroupFaceIDs(session.ctx, personID)
	if err != nil {
		t.Fatalf("列出分组成员: %v", err)
	}
	return ids
}

func peopleOnlyGroup(t *testing.T, manager *Manager) PersonGroupDTO {
	t.Helper()
	groups, err := manager.ListPeopleGroups(PeopleGroupQuery{})
	if err != nil {
		t.Fatalf("列出人物分组: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("期望恰好一个分组，实际 %d 个", len(groups))
	}
	return groups[0]
}

// 列表与详情：计数、封面资产、人脸字段、分页。
func TestListPeopleGroupsAndDetail(t *testing.T) {
	manager, session, faces := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)

	group := peopleOnlyGroup(t, manager)
	if group.FaceCount != 2 {
		t.Fatalf("分组应有 2 张脸，实际 %d", group.FaceCount)
	}
	if group.State != personGroupStateCandidate {
		t.Fatalf("新分组应是 candidate，实际 %q", group.State)
	}
	if group.CoverFaceID == "" || group.CoverAssetID == "" {
		t.Fatalf("分组要带可用的封面（face=%q asset=%q）", group.CoverFaceID, group.CoverAssetID)
	}
	if len(group.CoverAssetID) < 8 {
		t.Fatalf("封面资产标识形状不对：%q", group.CoverAssetID)
	}

	detail, err := manager.GetPersonGroup(group.PersonID, 0, 0)
	if err != nil {
		t.Fatalf("读分组详情: %v", err)
	}
	if detail.FaceTotal != 2 || len(detail.Faces) != 2 || detail.ExcludedCount != 0 {
		t.Fatalf("详情计数不对：total=%d faces=%d excluded=%d", detail.FaceTotal, len(detail.Faces), detail.ExcludedCount)
	}
	for _, face := range detail.Faces {
		if face.AssetID == "" || face.Quality != faceQualityStandard || face.Confidence <= 0 {
			t.Fatalf("人脸字段不完整：%+v", face)
		}
		if face.Membership != personGroupMembershipAutomatic {
			t.Fatalf("自动聚类的成员应是 automatic，实际 %q", face.Membership)
		}
	}

	// 分页：每页一张，两页拿到的是不同的脸，总数仍然是 2。
	first, err := manager.GetPersonGroup(group.PersonID, 1, 0)
	if err != nil {
		t.Fatalf("第一页: %v", err)
	}
	second, err := manager.GetPersonGroup(group.PersonID, 1, 1)
	if err != nil {
		t.Fatalf("第二页: %v", err)
	}
	if len(first.Faces) != 1 || len(second.Faces) != 1 {
		t.Fatalf("每页应各一张脸：%d / %d", len(first.Faces), len(second.Faces))
	}
	if first.Faces[0].FaceID == second.Faces[0].FaceID {
		t.Fatalf("两页拿到了同一张脸：%q", first.Faces[0].FaceID)
	}
	if first.FaceTotal != 2 || second.FaceOffset != 1 {
		t.Fatalf("分页元数据不对：total=%d offset=%d", first.FaceTotal, second.FaceOffset)
	}
	_ = faces
}

// 识别器没装时列表是空的、不是错误：界面上这是「还没分析过」的空态。
func TestListPeopleGroupsWithoutRecognizerIsEmpty(t *testing.T) {
	manager, session, _ := seedFaceClusterLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	if peopleCount(t, session, "person_groups") == 0 {
		t.Fatal("夹具应该已经聚出分组")
	}
	groups, err := manager.ListPeopleGroups(PeopleGroupQuery{})
	if err != nil {
		t.Fatalf("缺识别器不该报错: %v", err)
	}
	if len(groups) != 0 {
		t.Fatalf("缺识别器应返回空列表，实际 %d 个", len(groups))
	}
}

// 命名：空名字合法（清除），过长拒绝，不存在的分组报 PERSON_NOT_FOUND。
func TestRenamePersonGroupValidatesAndPersists(t *testing.T) {
	manager, session, _ := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	group := peopleOnlyGroup(t, manager)

	renamed, err := manager.RenamePersonGroup(group.PersonID, "  妈妈  ")
	if err != nil {
		t.Fatalf("命名: %v", err)
	}
	if renamed.Name != "妈妈" {
		t.Fatalf("名字应去掉首尾空白，实际 %q", renamed.Name)
	}
	stored, ok, err := session.store.personGroupByID(session.ctx, group.PersonID)
	if err != nil || !ok {
		t.Fatalf("读回分组: ok=%v err=%v", ok, err)
	}
	if stored.Name != "妈妈" {
		t.Fatalf("名字应落库，实际 %q", stored.Name)
	}

	cleared, err := manager.RenamePersonGroup(group.PersonID, "")
	if err != nil {
		t.Fatalf("清除命名: %v", err)
	}
	if cleared.Name != "" {
		t.Fatalf("空名字应清除命名，实际 %q", cleared.Name)
	}

	if _, err := manager.RenamePersonGroup(group.PersonID, strings.Repeat("名", maxPersonNameLength+1)); err == nil {
		t.Fatal("过长的名字应被拒绝")
	} else {
		requirePeopleErrorCode(t, err, ErrPersonInvalid)
	}
	_, err = manager.RenamePersonGroup("person_不存在", "x")
	requirePeopleErrorCode(t, err, ErrPersonNotFound)
}

// 换封面：只能选本组未被移出的脸。
func TestSetPersonGroupCoverRejectsForeignFace(t *testing.T) {
	manager, session, faces := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	group := peopleOnlyGroup(t, manager)

	// faces[2] 是对照用的正交脸：它自己不成组，也就不在这个分组里。
	if _, err := manager.SetPersonGroupCover(group.PersonID, faces[2].FaceID); err == nil {
		t.Fatal("把别人的脸设成封面应被拒绝")
	} else {
		requirePeopleErrorCode(t, err, ErrPersonInvalid)
	}

	member := faces[0].FaceID
	if group.CoverFaceID == member {
		member = faces[1].FaceID
	}
	updated, err := manager.SetPersonGroupCover(group.PersonID, member)
	if err != nil {
		t.Fatalf("换封面: %v", err)
	}
	if updated.CoverFaceID != member {
		t.Fatalf("封面应换成 %q，实际 %q", member, updated.CoverFaceID)
	}
}

// 移出一张脸之后重建：它不能复活（占位行钉住），分组行保留（还有人工成员），
// 而列表里这个人不再出现——因为他已经没有可见的脸了。
func TestRemoveFaceFromPersonKeepsTombstoneAcrossRebuild(t *testing.T) {
	manager, session, faces := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	group := peopleOnlyGroup(t, manager)

	removed := faces[0].FaceID
	if _, err := manager.RemoveFaceFromPerson(group.PersonID, removed); err != nil {
		t.Fatalf("移出人脸: %v", err)
	}
	member, ok := faceClusterMemberByFace(t, session, removed)
	if !ok {
		t.Fatalf("移出后应留下占位行")
	}
	if member.Membership != personGroupMembershipManual || member.Source != personGroupSourceExcluded {
		t.Fatalf("占位行应是 manual/excluded，实际 %q/%q", member.Membership, member.Source)
	}

	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	if _, ok := faceClusterMemberByFace(t, session, removed); !ok {
		t.Fatal("重建后占位行应仍在（否则这张脸会被重新聚回来）")
	}
	// 占位行不是「自动成员」：它不能靠重建重新变成这个人的一张脸。
	member, _ = faceClusterMemberByFace(t, session, removed)
	if member.Membership != personGroupMembershipManual || member.Source != personGroupSourceExcluded {
		t.Fatalf("重建后应仍是 manual/excluded，实际 %q/%q", member.Membership, member.Source)
	}
	for _, id := range personGroupFaceIDsOrFail(t, session, group.PersonID) {
		if id == removed {
			t.Fatalf("被移出的脸不该再算成可见成员：%v", id)
		}
	}
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{}); err != nil {
		t.Fatalf("列出人物分组: %v", err)
	} else if len(groups) != 0 {
		t.Fatalf("没有可见人脸后不该出现在列表里，实际 %+v", groups)
	}
	detail, err := manager.GetPersonGroup(group.PersonID, 0, 0)
	if err != nil {
		t.Fatalf("读分组详情: %v", err)
	}
	if detail.FaceTotal != 0 || detail.ExcludedCount != 1 {
		t.Fatalf("移出后应剩 0 张可见 / 1 张排除，实际 %d / %d", detail.FaceTotal, detail.ExcludedCount)
	}

	// 已经移出过的脸再移一次是幂等的（界面可能连点两下）；但从来没进过这个
	// 分组的脸必须被拒绝。
	if _, err := manager.RemoveFaceFromPerson(group.PersonID, removed); err != nil {
		t.Fatalf("重复移出已排除的脸应幂等，实际 %v", err)
	}
	if _, err := manager.RemoveFaceFromPerson(group.PersonID, faces[2].FaceID); err == nil {
		t.Fatal("不在组里的脸应被拒绝")
	} else {
		requirePeopleErrorCode(t, err, ErrPersonInvalid)
	}
}

// 并入：把一张脸指给另一个人，它要从原分组消失（face_id 全局唯一），原分组的
// 封面如果正指着它也要换掉。
func TestAssignFaceMovesItOutOfItsOldGroup(t *testing.T) {
	manager, session, _ := seedPeopleLibrary(t, []faceClusterSeed{
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitY()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitY()},
	})
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	groups, err := manager.ListPeopleGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 2 {
		t.Fatalf("夹具应聚出两组：len=%d err=%v", len(groups), err)
	}
	target, source := groups[0], groups[1]
	movedFaceID := source.CoverFaceID
	if movedFaceID == "" {
		t.Fatalf("源分组应有封面：%+v", source)
	}

	updated, err := manager.AssignFaceToPerson(target.PersonID, movedFaceID)
	if err != nil {
		t.Fatalf("并入人脸: %v", err)
	}
	if updated.FaceCount != target.FaceCount+1 {
		t.Fatalf("目标分组应多一张脸：%d → %d", target.FaceCount, updated.FaceCount)
	}
	member, ok := faceClusterMemberByFace(t, session, movedFaceID)
	if !ok || member.PersonID != target.PersonID {
		t.Fatalf("人脸应落到目标分组，实际 %+v", member)
	}
	if member.Membership != personGroupMembershipManual {
		t.Fatalf("人工并入的是 manual，实际 %q", member.Membership)
	}
	if got := faceClusterMembersOf(t, session, faceClusterTestModelVersion, source.PersonID); len(got) != 1 {
		t.Fatalf("源分组应只剩一张脸，实际 %v", got)
	}
	stored, ok, err := session.store.personGroupByID(session.ctx, source.PersonID)
	if err != nil || !ok {
		t.Fatalf("读源分组: ok=%v err=%v", ok, err)
	}
	if stored.CoverFaceID == movedFaceID {
		t.Fatalf("源分组的封面不该再指着被搬走的脸")
	}
}

// 合并：源分组的成员变成 manual 并进目标，源分组的行消失，目标转为 confirmed。
func TestMergePersonGroupsMovesMembersAndDeletesSource(t *testing.T) {
	manager, session, _ := seedPeopleLibrary(t, []faceClusterSeed{
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitX()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitY()},
		{Quality: faceQualityStandard, Vector: faceClusterUnitY()},
	})
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	groups, err := manager.ListPeopleGroups(PeopleGroupQuery{})
	if err != nil || len(groups) != 2 {
		t.Fatalf("夹具应聚出两组：len=%d err=%v", len(groups), err)
	}
	target, source := groups[0], groups[1]
	sourceMembers := faceClusterMembersOf(t, session, faceClusterTestModelVersion, source.PersonID)

	merged, err := manager.MergePersonGroups(source.PersonID, target.PersonID)
	if err != nil {
		t.Fatalf("合并分组: %v", err)
	}
	if merged.State != personGroupStateConfirmed {
		t.Fatalf("合并后的目标分组应是 confirmed，实际 %q", merged.State)
	}
	if merged.FaceCount != target.FaceCount+source.FaceCount {
		t.Fatalf("合并后应有 %d 张脸，实际 %d", target.FaceCount+source.FaceCount, merged.FaceCount)
	}
	for _, faceID := range sourceMembers {
		member, ok := faceClusterMemberByFace(t, session, faceID)
		if !ok || member.PersonID != target.PersonID {
			t.Fatalf("合并后 %s 应属于目标分组，实际 %+v", faceID, member)
		}
		if member.Membership != personGroupMembershipManual {
			t.Fatalf("合并进来的是 manual，实际 %q", member.Membership)
		}
	}
	if _, ok, err := session.store.personGroupByID(session.ctx, source.PersonID); err != nil || ok {
		t.Fatalf("源分组的行应被删除：ok=%v err=%v", ok, err)
	}

	// 合并是人工决定，重建不该把两组又拆开。
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{}); err != nil {
		t.Fatalf("重建后列出分组: %v", err)
	} else if len(groups) != 1 || groups[0].FaceCount != merged.FaceCount {
		t.Fatalf("重建后应仍是一组 %d 张脸，实际 %+v", merged.FaceCount, groups)
	}
}

// 隐藏与删除：默认列表里看不到，显式查询才看得到；状态取值要校验。
func TestHiddenAndRejectedGroupsLeaveTheDefaultList(t *testing.T) {
	manager, session, _ := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	group := peopleOnlyGroup(t, manager)

	if _, err := manager.SetPersonGroupState(group.PersonID, "不存在的状态"); err == nil {
		t.Fatal("非法状态应被拒绝")
	} else {
		requirePeopleErrorCode(t, err, ErrPersonInvalid)
	}

	hidden, err := manager.SetPersonGroupState(group.PersonID, personGroupStateHidden)
	if err != nil {
		t.Fatalf("隐藏分组: %v", err)
	}
	if hidden.State != personGroupStateHidden {
		t.Fatalf("状态应是 hidden，实际 %q", hidden.State)
	}
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{}); err != nil || len(groups) != 0 {
		t.Fatalf("隐藏后默认列表应为空：len=%d err=%v", len(groups), err)
	}
	explicit, err := manager.ListPeopleGroups(PeopleGroupQuery{State: personGroupStateHidden})
	if err != nil {
		t.Fatalf("显式查询隐藏分组: %v", err)
	}
	if len(explicit) != 1 {
		t.Fatalf("显式查询应看到 1 个隐藏分组，实际 %d", len(explicit))
	}

	// 用户确认过的分组默认仍然可见。
	if _, err := manager.SetPersonGroupState(group.PersonID, personGroupStateConfirmed); err != nil {
		t.Fatalf("确认分组: %v", err)
	}
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{}); err != nil || len(groups) != 1 {
		t.Fatalf("确认后默认列表应有 1 个：len=%d err=%v", len(groups), err)
	}

	// 按名字搜索。
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{NameContains: "不存在"}); err != nil || len(groups) != 0 {
		t.Fatalf("按不存在的名字搜索应为空：len=%d err=%v", len(groups), err)
	}
}

// 删除分组：行留着当墓碑（状态 rejected），重建不会复活它。
func TestDeletePersonGroupsKeepsTombstone(t *testing.T) {
	manager, session, _ := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	group := peopleOnlyGroup(t, manager)

	result, err := manager.DeletePersonGroups([]string{group.PersonID})
	if err != nil {
		t.Fatalf("删除分组: %v", err)
	}
	if result.Groups != 1 || result.Faces != 2 {
		t.Fatalf("删除结果不对：%+v", result)
	}
	stored, ok, err := session.store.personGroupByID(session.ctx, group.PersonID)
	if err != nil || !ok {
		t.Fatalf("删除后行应保留：ok=%v err=%v", ok, err)
	}
	if stored.State != personGroupStateRejected {
		t.Fatalf("删除后的状态应是 rejected，实际 %q", stored.State)
	}
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{}); err != nil || len(groups) != 0 {
		t.Fatalf("删除后默认列表应为空：len=%d err=%v", len(groups), err)
	}

	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	if _, ok := faceClusterGroupByID(t, session, group.PersonID); !ok {
		t.Fatal("重建后墓碑行应仍在")
	}
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{}); err != nil || len(groups) != 0 {
		t.Fatalf("重建不该复活被删除的分组：len=%d err=%v", len(groups), err)
	}

	// 空列表与超量都拒绝。
	if _, err := manager.DeletePersonGroups(nil); err == nil {
		t.Fatal("空列表应被拒绝")
	}
	tooMany := make([]string, maxPersonDeleteBatch+1)
	for index := range tooMany {
		tooMany[index] = "person_x"
	}
	if _, err := manager.DeletePersonGroups(tooMany); err == nil {
		t.Fatal("超量删除应被拒绝")
	}
}

// 清空全部人脸数据：四张表清空、可选连模型行与文件一起删、重复调用幂等。
func TestDeleteAllFaceDataClearsEverything(t *testing.T) {
	manager, session, _ := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	if peopleCount(t, session, "person_groups") == 0 {
		t.Fatal("夹具应该已经聚出分组")
	}

	manager.faceModelsDir = t.TempDir()
	modelFile := filepath.Join(manager.faceModelsDir, "face_recognition_sface_2021dec.onnx")
	if err := os.WriteFile(modelFile, []byte("model"), 0o644); err != nil {
		t.Fatalf("写模型文件: %v", err)
	}

	result, err := manager.DeleteAllFaceData(true)
	if err != nil {
		t.Fatalf("清空人脸数据: %v", err)
	}
	if result.Groups == 0 || result.Faces == 0 || result.Models != 1 {
		t.Fatalf("清空结果不对：%+v", result)
	}
	for _, table := range []string{"person_groups", "person_group_faces", "asset_faces", "face_index_status", "face_models"} {
		if got := peopleCount(t, session, table); got != 0 {
			t.Fatalf("%s 应被清空，实际 %d 行", table, got)
		}
	}
	if _, err := os.Stat(modelFile); !os.IsNotExist(err) {
		t.Fatalf("模型文件应被删除：%v", err)
	}
	if groups, err := manager.ListPeopleGroups(PeopleGroupQuery{}); err != nil || len(groups) != 0 {
		t.Fatalf("清空后不该还有分组：len=%d err=%v", len(groups), err)
	}
	if _, err := manager.DeleteAllFaceData(false); err != nil {
		t.Fatalf("重复清空应成功: %v", err)
	}
}

// 照片重新分析后消失的人脸：分组行会变成孤儿（没有外键），重建要把它清掉。
func TestRebuildPrunesRowsForVanishedFaces(t *testing.T) {
	manager, session, faces := seedPeopleLibrary(t, peoplePairSeeds())
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)
	group := peopleOnlyGroup(t, manager)

	if _, err := session.store.db.ExecContext(session.ctx, `DELETE FROM asset_faces WHERE face_id = ?`, faces[0].FaceID); err != nil {
		t.Fatalf("删掉一张脸（模拟重新分析）: %v", err)
	}
	rebuildFaceClusterTest(t, manager, session, faceClusterTestModelVersion)

	if _, ok := faceClusterMemberByFace(t, session, faces[0].FaceID); ok {
		t.Fatalf("孤儿分组行应被清掉")
	}
	if got := faceClusterMembersOf(t, session, faceClusterTestModelVersion, group.PersonID); len(got) != 0 {
		t.Fatalf("分组里不该还有行，实际 %v", got)
	}
}
