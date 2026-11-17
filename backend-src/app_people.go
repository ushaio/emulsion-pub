package main

import (
	"context"

	local_library "mo-gallery-desktop/local_library"
	"mo-gallery-desktop/storage_plugins"
)

// ─── Local Library · People（Step8）──────────────────
//
// 人物视图、图片详情与设置页需要的接口都在这里转发给 LocalLibrary。刻意单独
// 成文件：Wails 生成的 bindings 按方法名导出，方法写在哪个文件里不影响结果，
// 但把新增接口集中在一处，能避免与正在改 app.go / app_local_library.go 的其他
// 改动互相污染 hunk。

// ── 分组读取 ─────────────────────────────────────────

func (a *App) ListLocalPeopleGroups(query local_library.PeopleGroupQuery) ([]local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.ListPeopleGroups(query)
}

func (a *App) GetLocalPersonGroup(personID string, faceLimit, faceOffset int) (local_library.PersonGroupDetailDTO, error) {
	return a.LocalLibrary.GetPersonGroup(personID, faceLimit, faceOffset)
}

func (a *App) ListLocalAssetPeople(assetID string) ([]local_library.AssetPersonDTO, error) {
	return a.LocalLibrary.ListAssetPeople(local_library.AssetID(assetID))
}

// ── 用户纠正 ─────────────────────────────────────────

func (a *App) RenameLocalPersonGroup(personID, name string) (local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.RenamePersonGroup(personID, name)
}

func (a *App) SetLocalPersonGroupCover(personID, faceID string) (local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.SetPersonGroupCover(personID, faceID)
}

func (a *App) SetLocalPersonGroupState(personID, state string) (local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.SetPersonGroupState(personID, state)
}

func (a *App) MergeLocalPersonGroups(sourceID, targetID string) (local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.MergePersonGroups(sourceID, targetID)
}

func (a *App) RemoveLocalPersonFace(personID, faceID string) (local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.RemoveFaceFromPerson(personID, faceID)
}

func (a *App) AssignLocalPersonFace(personID, faceID string) (local_library.PersonGroupDTO, error) {
	return a.LocalLibrary.AssignFaceToPerson(personID, faceID)
}

func (a *App) DeleteLocalPersonGroups(personIDs []string) (local_library.PersonDeleteResult, error) {
	return a.LocalLibrary.DeletePersonGroups(personIDs)
}

// DeleteAllLocalFaceData 清空全部分析结果；deleteModels 为真时连模型文件一起删。
func (a *App) DeleteAllLocalFaceData(deleteModels bool) (local_library.PersonDeleteResult, error) {
	return a.LocalLibrary.DeleteAllFaceData(deleteModels)
}

// ── 分析任务 ─────────────────────────────────────────

// StartLocalPeopleIndex 启动一次人物分析；scope 为空表示整个库。
func (a *App) StartLocalPeopleIndex(scope local_library.PeopleIndexScope) (local_library.FaceIndexStatus, error) {
	return a.LocalLibrary.StartPeopleIndex(scope)
}

func (a *App) GetLocalPeopleIndexStatus() local_library.FaceIndexStatus {
	return a.LocalLibrary.PeopleIndexStatus()
}

func (a *App) CancelLocalPeopleIndex() error {
	return a.LocalLibrary.CancelFaceIndex()
}

// ReanalyzeLocalAssetFaces 强制重跑单张照片的人脸分析（跳过增量跳过门），返回这次
// 算出的人脸数。用于补偿历史遗漏的照片，或调整算法后的单张验证。
func (a *App) ReanalyzeLocalAssetFaces(id string) (int, error) {
	return a.LocalLibrary.ReanalyzeAssetFaces(local_library.AssetID(id))
}

// ── 设置 ─────────────────────────────────────────────

// SetLocalLibraryAutoAnalyzePeople 切换「导入后自动分析人物」；只影响之后完成的
// 扫描，不会立刻启动分析。
func (a *App) SetLocalLibraryAutoAnalyzePeople(enabled bool) (local_library.LocalLibraryPreferences, error) {
	return a.LocalLibrary.SetAutoAnalyzePeople(enabled)
}

// ── 模型 ─────────────────────────────────────────────

func (a *App) GetLocalFaceModels() local_library.FaceModelsStatus {
	return a.LocalLibrary.FaceModels()
}

// EnsureLocalFaceModels 触发下载/校验，进度通过 face_models_status 事件回报。
func (a *App) EnsureLocalFaceModels() (local_library.FaceModelsStatus, error) {
	return a.LocalLibrary.EnsureFaceModels(context.Background())
}

func (a *App) GetLocalFaceModelSpecs() ([]local_library.FaceInferenceModel, error) {
	return a.LocalLibrary.FaceModelSpecs(context.Background())
}

func (a *App) VerifyLocalFaceModels() (local_library.FaceInferenceModels, error) {
	return a.LocalLibrary.VerifyFaceModels(context.Background())
}

// GetLocalFaceInferenceHealth 探活人脸插件，用于设置页显示推理服务状态。
func (a *App) GetLocalFaceInferenceHealth() (local_library.FaceInferenceHealth, error) {
	return a.LocalLibrary.FaceInferenceHealth(context.Background())
}

// GetFacePluginStatus 返回 faces@1 插件的安装/启用状态，左栏「人脸」入口据此显隐。
// 它不启动插件进程：只是读一次插件目录与开关，侧栏轮询得起。
func (a *App) GetFacePluginStatus() storage_plugins.FacesPluginStatus {
	if a.StoragePlugins == nil {
		return storage_plugins.FacesPluginStatus{Reason: "存储插件管理器未初始化"}
	}
	return a.StoragePlugins.FacesStatus()
}
