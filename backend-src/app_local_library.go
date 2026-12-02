package main

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	local_library "mo-gallery-desktop/local_library"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/media"
)

// ─── Local Library ───────────────────────────────────

func (a *App) GetLocalLibraryEntryState() (map[string]interface{}, error) {
	if a.LocalLibrary == nil {
		return map[string]interface{}{"active": false, "recent": []local_library.RecentLibrary{}}, nil
	}
	recent, err := a.LocalLibrary.RecentLibraries()
	if err != nil {
		return nil, err
	}
	state := map[string]interface{}{"active": false, "recent": recent}
	if snapshot, snapshotErr := a.LocalLibrary.Snapshot(); snapshotErr == nil {
		state["active"] = true
		state["snapshot"] = snapshot
	} else if snapshot, restored, restoreErr := a.LocalLibrary.RestoreLastLibrary(); restoreErr != nil {
		var appErr *local_library.AppError
		if errors.As(restoreErr, &appErr) && appErr.Code == local_library.ErrLibraryUpgradeRequired {
			rootPath, _ := appErr.Details["path"].(string)
			currentVersion, _ := appErr.Details["currentVersion"].(int)
			targetVersion, _ := appErr.Details["targetVersion"].(int)
			state["upgrade"] = local_library.LibraryUpgradeInfo{
				RootPath:       rootPath,
				CurrentVersion: currentVersion,
				TargetVersion:  targetVersion,
				Required:       true,
			}
			return state, nil
		}
		return nil, restoreErr
	} else if restored {
		state["active"] = true
		state["snapshot"] = snapshot
		go a.syncLocalLibraryCloudInBackground()
	}
	return state, nil
}

// autoOpenRecentLibrary 在启动时把上次打开的资源库在后台打开，不阻塞窗口显示。
//
// 原来的恢复是懒的：要等前端进资源库页调 GetLocalLibraryEntryState 才开始 Open，用户先看到
// 一段欢迎页 / 加载态。提前到启动时开，走的仍是用户手点「打开」那条 Open 路径，会话事件、
// 云同步都一样发，所以前端不需要新增分支。
//
// 三种情况不动手，交回入口页让用户自己决定：
//   - 已经有活动会话（热重启复用了同一个 manager）；
//   - 最近库需要结构升级（ErrLibraryUpgradeRequired）——升级是不可回退的库结构变更，
//     必须由用户在欢迎页点确认；
//   - 用户上次是显式关闭的资源库（registry.ShouldRestoreLast 为 false），或最近库目录
//     已不可用（RestoreLastLibrary 内部已按 Available 跳过）。
func (a *App) autoOpenRecentLibrary() {
	if a.LocalLibrary == nil {
		return
	}
	if _, err := a.LocalLibrary.Snapshot(); err == nil {
		return
	}
	_, restored, err := a.LocalLibrary.RestoreLastLibrary()
	if err != nil {
		var appErr *local_library.AppError
		if errors.As(err, &appErr) && appErr.Code == local_library.ErrLibraryUpgradeRequired {
			// 需要用户在欢迎页手动升级，这里保持未打开。
			return
		}
		a.Logger.Warn(core.LogCategoryStorage, "local_library_auto_open_failed", "启动时自动打开资源库失败", err.Error())
		return
	}
	if !restored {
		return
	}
	a.Logger.Info(core.LogCategoryStorage, "local_library_auto_opened", "已在后台打开上次的资源库", "")
	go a.syncLocalLibraryCloudInBackground()
}

func (a *App) SelectLocalLibraryFolder(title string) (string, error) {
	if strings.TrimSpace(title) == "" {
		title = "选择资源库文件夹"
	}
	return a.openFileDialog(&application.OpenFileDialogOptions{
		Title:                title,
		CanChooseDirectories: true,
		CanChooseFiles:       false,
	}).PromptForSingleSelection()
}

// SelectLocalLibraryImportFiles 打开「导入文件」的原生选择器。
//
// 刻意**不设**任何类型过滤器：资源库索引的不只是照片/视频，任何普通文件都会以
// `file` 类别入库（文本、代码、表格、PDF 都能被预览插件接住），而以前默认的
// 「照片资源」过滤器会把其余类型全挡在选择器外面，用户必须手动切到「所有文件」
// 才能导入——看上去就像资源库不支持这些类型。这里既不筛类型，也不筛「已入库的
// 类型」，真正的准入判断只在 ImportFiles 里（拒绝隐藏/系统垃圾文件），且失败会
// 逐条回给界面，不在选择器里静默过滤。
func (a *App) SelectLocalLibraryImportFiles() ([]string, error) {
	files, err := a.openFileDialog(&application.OpenFileDialogOptions{
		Title:                   "选择要移入资源库的文件",
		CanChooseFiles:          true,
		AllowsMultipleSelection: true,
	}).PromptForMultipleSelection()
	if files == nil {
		return []string{}, err
	}
	return files, err
}

func (a *App) CreateLocalLibrary(root, name string) (local_library.LibrarySnapshot, error) {
	snapshot, err := a.LocalLibrary.Create(root, name, false)
	if err == nil {
		// 新库需要用当前解析到的 Node 重建人脸与语义向量推理客户端。
		a.applyFaceInferenceSettings()
		a.applyEmbeddingInferenceSettings()
	}
	return snapshot, err
}

func (a *App) InitializeLocalLibrary(root, name string) (local_library.LibrarySnapshot, error) {
	snapshot, err := a.LocalLibrary.Create(root, name, true)
	if err == nil {
		a.applyFaceInferenceSettings()
		a.applyEmbeddingInferenceSettings()
	}
	return snapshot, err
}

func (a *App) OpenLocalLibrary(root string) (local_library.LibrarySnapshot, error) {
	snapshot, err := a.LocalLibrary.Open(root)
	if err == nil {
		// 打开资源库会重建会话;重新交一次 Node 运行时,否则人脸推理会停在「尚未配置」。
		a.applyFaceInferenceSettings()
		a.applyEmbeddingInferenceSettings()
		go a.syncLocalLibraryCloudInBackground()
	}
	return snapshot, err
}

func (a *App) syncLocalLibraryCloudInBackground() {
	if a.Photo == nil || a.LocalLibrary == nil || !a.Proxy.IsReady() {
		return
	}
	_, _ = a.SyncLocalLibraryCloud()
}

func (a *App) runLocalLibraryCloudSyncLoop(ctx context.Context) {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.syncLocalLibraryCloudInBackground()
		}
	}
}

// SyncLocalLibraryCloud pulls the protected Photo change feed and applies only
// the cloud projection. Local files and relative_path are deliberately never
// changed by this operation.
func (a *App) SyncLocalLibraryCloud() (local_library.CloudSyncStatus, error) {
	a.cloudSyncMu.Lock()
	defer a.cloudSyncMu.Unlock()
	if a.Photo == nil || !a.Proxy.IsReady() {
		return local_library.CloudSyncStatus{}, errors.New("云端服务尚未就绪")
	}
	status, err := a.LocalLibrary.CloudSyncStatus()
	if err != nil {
		return status, err
	}
	cursor := status.Cursor
	for {
		page, fetchErr := a.Photo.Changes(cursor, 200)
		if fetchErr != nil {
			return status, fetchErr
		}
		changes := make([]local_library.CloudPhotoChange, 0, len(page.Items))
		for _, item := range page.Items {
			changes = append(changes, local_library.CloudPhotoChange{
				ID: item.ID, Path: item.Path, ThumbPath: item.ThumbPath,
				StorageSourceID: item.StorageSourceID, StoragePluginID: item.StoragePluginID,
				StorageURLType: item.StorageURLType, UpdatedAt: item.UpdatedAt, DeletedAt: item.DeletedAt,
			})
		}
		nextCursor := page.NextCursor
		if nextCursor == "" {
			nextCursor = cursor
		}
		if err := a.LocalLibrary.ApplyCloudPhotoChanges(changes, nextCursor, !page.HasMore); err != nil {
			return status, err
		}
		cursor = nextCursor
		if !page.HasMore {
			status.Cursor = cursor
			now := time.Now().UTC()
			status.LastSuccessAt = &now
			return status, nil
		}
	}
}

func (a *App) CheckLocalLibraryUpgrade(root string) (map[string]interface{}, error) {
	info, err := a.LocalLibrary.CheckUpgrade(root)
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{
		"rootPath":       info.RootPath,
		"currentVersion": info.CurrentVersion,
		"targetVersion":  info.TargetVersion,
		"required":       info.Required,
	}, nil
}

func (a *App) UpgradeLocalLibrary(root string) (map[string]interface{}, error) {
	info, err := a.LocalLibrary.Upgrade(root)
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{
		"rootPath":       info.RootPath,
		"currentVersion": info.CurrentVersion,
		"targetVersion":  info.TargetVersion,
		"required":       info.Required,
	}, nil
}

func (a *App) CloseLocalLibrary() error {
	err := a.LocalLibrary.CloseManually()
	// 关库会停掉人脸推理客户端；重放一次设置，下次开库时不需要重新解析 Node。
	a.applyFaceInferenceSettings()
	a.applyEmbeddingInferenceSettings()
	return err
}

// GetLocalLibraryRecents 只读最近打开的资源库清单。
//
// 与 GetLocalLibraryEntryState 的区别是它不碰活动状态：后者在库里什么都没打开时会顺手
// RestoreLastLibrary，而只是想在别处显示一行目录（例如 AI 对话页左栏的工作区信息卡）
// 的地方，不该因为看了一眼就把库打开。
func (a *App) GetLocalLibraryRecents() ([]local_library.RecentLibrary, error) {
	if a.LocalLibrary == nil {
		return []local_library.RecentLibrary{}, nil
	}
	return a.LocalLibrary.RecentLibraries()
}

// SearchLocalLibraryAssets 只读地在**所有已登记的资源库**上跑同一条素材查询，或者只查
// request.Library 指定的那一个（库 id / 名称 / 根路径）。与 ListLocalAssets 的区别是它
// 不要求某个库是「当前打开的」，也**不会**切换用户当前的库：关闭的库通过 scoped store
// 取句柄；未升级的老库退到只读句柄（不迁移、不写盘），所以「AI 只是看一眼」不需要先升级。
// AI 对话页的 library_search_assets 工具走这条路，所以「最近添加了哪些照片」在多个库
// 并存时能一次看到全部，并在结果里标明每条来自哪个库。
func (a *App) SearchLocalLibraryAssets(request local_library.LibraryAssetSearchRequest) (local_library.LibraryAssetSearchResult, error) {
	if a.LocalLibrary == nil {
		return local_library.LibraryAssetSearchResult{}, nil
	}
	return a.LocalLibrary.SearchAssetsAcrossLibraries(request)
}

// ListLocalLibraryScopes 列出每个已登记资源库的概况（名称 / 根路径 / 素材数 / 是否当前
// 打开 / 不可用原因）。同样不切换当前库，也不触发「打开上一次的库」。
func (a *App) ListLocalLibraryScopes() ([]local_library.LibrarySearchScope, error) {
	if a.LocalLibrary == nil {
		return []local_library.LibrarySearchScope{}, nil
	}
	return a.LocalLibrary.LibraryScopes()
}

// FindLocalLibraryAssetsByIDs 按素材 id 在**所有已登记的资源库**里找（不要求库是打开的）。
// photos_context 用它在「没有打开的资源库」时兜底：对话里拿到的 id 可能属于另一个库。
func (a *App) FindLocalLibraryAssetsByIDs(ids []string) (local_library.LibraryAssetSearchResult, error) {
	if a.LocalLibrary == nil {
		return local_library.LibraryAssetSearchResult{}, nil
	}
	return a.LocalLibrary.FindAssetsByIDs(ids)
}

// FindLocalLibraryNearDuplicates 在当前打开的资源库里按感知哈希（pHash）找近重复照片。
// 它是 embedding 相似检索的轻量补充：不依赖模型/向量索引，直接用已生成缩略图算的 64 位指纹。
func (a *App) FindLocalLibraryNearDuplicates(threshold int) (local_library.NearDuplicateReport, error) {
	if a.LocalLibrary == nil {
		return local_library.NearDuplicateReport{}, nil
	}
	return a.LocalLibrary.FindNearDuplicates(threshold)
}

func (a *App) RemoveRecentLocalLibrary(root string) error { return a.LocalLibrary.RemoveRecent(root) }
func (a *App) GetLocalLibrarySnapshot() (local_library.LibrarySnapshot, error) {
	return a.LocalLibrary.Snapshot()
}
func (a *App) ListLocalAssets(query local_library.AssetQuery) (local_library.AssetPage, error) {
	return a.LocalLibrary.ListAssets(query)
}
func (a *App) CreateLocalAssetQueryToken(query local_library.AssetQuery) (local_library.AssetQueryToken, error) {
	return a.LocalLibrary.CreateAssetQueryToken(query)
}
func (a *App) BatchUpdateLocalAssetOrganizationByQuery(token string, update local_library.BatchAssetOrganizationUpdate) error {
	return a.LocalLibrary.BatchUpdateAssetOrganizationByQuery(token, update)
}
func (a *App) ListLocalFolders() ([]local_library.FolderDTO, error) {
	return a.LocalLibrary.ListFolders()
}
func (a *App) ListLocalLibraryTags() ([]local_library.TagDTO, error) {
	return a.LocalLibrary.ListTags()
}
func (a *App) CreateLocalLibraryTag(name, color string) (local_library.TagDTO, error) {
	return a.LocalLibrary.CreateTag(name, color)
}
func (a *App) UpdateLocalLibraryTag(id, name, color string) (local_library.TagDTO, error) {
	return a.LocalLibrary.UpdateTag(id, name, color)
}
func (a *App) DeleteLocalLibraryTag(id string) error {
	return a.LocalLibrary.DeleteTag(id)
}
func (a *App) SetLocalAssetTags(id string, tagIDs []string) error {
	return a.LocalLibrary.SetAssetTags(local_library.AssetID(id), tagIDs)
}
func (a *App) BatchUpdateLocalAssetOrganization(update local_library.BatchAssetOrganizationUpdate) error {
	return a.LocalLibrary.BatchUpdateAssetOrganization(update)
}

func (a *App) ListLocalLibraryCollectionGroups() ([]local_library.CollectionGroupDTO, error) {
	return a.LocalLibrary.ListCollectionGroups()
}
func (a *App) UpdateLocalLibraryCollectionGroup(id string, parentID *string, name string, position int) (local_library.CollectionGroupDTO, error) {
	return a.LocalLibrary.UpdateCollectionGroup(id, parentID, name, position)
}
func (a *App) DeleteLocalLibraryCollectionGroup(id string, deleteContents bool) error {
	return a.LocalLibrary.DeleteCollectionGroup(id, deleteContents)
}
func (a *App) ListLocalLibraryCollections() ([]local_library.CollectionDTO, error) {
	return a.LocalLibrary.ListCollections()
}
func (a *App) CreateLocalLibraryCollection(groupID *string, name, notes string) (local_library.CollectionDTO, error) {
	return a.LocalLibrary.CreateCollection(groupID, name, notes)
}
func (a *App) UpdateLocalLibraryCollection(id string, groupID *string, name, notes string, position int) (local_library.CollectionDTO, error) {
	return a.LocalLibrary.UpdateCollection(id, groupID, name, notes, position)
}
func (a *App) DeleteLocalLibraryCollection(id string) error {
	return a.LocalLibrary.DeleteCollection(id)
}
func (a *App) SetLocalAssetCollections(id string, collectionIDs []string) error {
	return a.LocalLibrary.SetAssetCollections(local_library.AssetID(id), collectionIDs)
}
func (a *App) CreateLocalLibraryFolder(parentRelative, name string) (local_library.FolderDTO, error) {
	return a.LocalLibrary.CreateFolder(parentRelative, name)
}
func (a *App) SetLocalLibraryFolderExcluded(relative string, excluded bool) (local_library.FolderDTO, error) {
	return a.LocalLibrary.SetFolderExcluded(relative, excluded)
}
func (a *App) MoveLocalLibraryFolder(sessionID, relative, destinationParent, topLevelName string) (local_library.FolderDTO, error) {
	return a.LocalLibrary.MoveFolder(sessionID, relative, destinationParent, topLevelName)
}
func (a *App) PlanLocalLibraryFolderMove(sessionID, relative, destinationParent, topLevelName, conflictPolicy string) (local_library.FolderFileOperationPlan, error) {
	return a.LocalLibrary.PlanFolderMove(sessionID, relative, destinationParent, topLevelName, conflictPolicy)
}
func (a *App) ExecuteLocalLibraryFolderMovePlan(sessionID, planID string) (local_library.FolderFileOperationExecution, error) {
	return a.LocalLibrary.ExecuteFolderMovePlan(sessionID, planID)
}
func (a *App) GetLocalLibraryFolderProperties(relative string) (local_library.FolderProperties, error) {
	return a.LocalLibrary.GetFolderProperties(relative)
}
func (a *App) PreviewLocalLibraryFolderDeletion(relative string) (local_library.FolderDeletionPreview, error) {
	return a.LocalLibrary.PreviewFolderDeletion(relative)
}
func (a *App) DeleteLocalLibraryFolder(relative string) error {
	return a.LocalLibrary.DeleteFolder(relative)
}
func (a *App) PermanentDeleteActiveLocalLibraryFolder(relative string) error {
	return a.LocalLibrary.PermanentDeleteActiveFolder(relative)
}
func (a *App) ListLocalLibraryTrashedFolders() ([]local_library.FolderTrashEntry, error) {
	return a.LocalLibrary.ListTrashedFolders()
}
func (a *App) RestoreLocalLibraryFolder(trashID, destinationParent, topLevelName string) error {
	return a.LocalLibrary.RestoreFolder(trashID, destinationParent, topLevelName)
}
func (a *App) PermanentDeleteLocalLibraryFolder(trashID string) error {
	return a.LocalLibrary.PermanentDeleteFolder(trashID)
}
func (a *App) StartLocalLibraryScan() error  { return a.LocalLibrary.StartScan() }
func (a *App) PauseLocalLibraryScan() error  { return a.LocalLibrary.PauseScan() }
func (a *App) ResumeLocalLibraryScan() error { return a.LocalLibrary.ResumeScan() }
func (a *App) CancelLocalLibraryScan() error { return a.LocalLibrary.CancelScan() }
func (a *App) ClearLocalLibraryPreviewCache() error {
	return a.LocalLibrary.ClearPreviewCache()
}
func (a *App) RebuildLocalLibraryThumbnails(mode string) (int64, error) {
	return a.LocalLibrary.RebuildThumbnails(mode)
}

// BackfillLocalLibraryEXIF re-parses the photos that have no EXIF record and
// stores whatever their files still carry. Files that really have no EXIF are
// skipped, so the action is safe to repeat. The call returns when the pass is
// over; GetLocalLibraryEXIFBackfillStatus is what the settings page polls for a
// progress bar while it runs.
func (a *App) BackfillLocalLibraryEXIF() (local_library.EXIFBackfillStatus, error) {
	return a.LocalLibrary.BackfillMissingEXIF()
}

// GetLocalLibraryEXIFBackfillStatus returns the progress of the current or last
// EXIF backfill pass without starting any work.
func (a *App) GetLocalLibraryEXIFBackfillStatus() local_library.EXIFBackfillStatus {
	return a.LocalLibrary.EXIFBackfill()
}

// CancelLocalLibraryEXIFBackfill stops a running EXIF backfill pass; it is a
// no-op when nothing is running.
func (a *App) CancelLocalLibraryEXIFBackfill() error {
	return a.LocalLibrary.CancelEXIFBackfill()
}
func (a *App) GetLocalLibraryCacheStats() (local_library.LocalLibraryCacheStats, error) {
	return a.LocalLibrary.CacheStats()
}
func (a *App) GetLocalLibraryBackups() (local_library.BackupOverview, error) {
	return a.LocalLibrary.BackupOverview()
}
func (a *App) CreateLocalLibraryBackup() (local_library.BackupInfo, error) {
	return a.LocalLibrary.CreateManualBackup()
}
func (a *App) RestoreLocalLibraryBackup(id string) (local_library.LibrarySnapshot, error) {
	return a.LocalLibrary.RestoreBackup(id)
}
func (a *App) DeleteLocalLibraryBackup(id string) error {
	return a.LocalLibrary.DeleteBackup(id)
}
func (a *App) GetLocalLibraryPreferences() (local_library.LocalLibraryPreferences, error) {
	return a.LocalLibrary.ImportPreferences()
}

// SetLocalLibraryImportChoice is called when the import dialog is confirmed.
// askEveryTime is the "每次询问" switch, i.e. the inverse of the "不再询问"
// checkbox: checking the checkbox passes false and turns the switch off.
func (a *App) SetLocalLibraryImportChoice(mode string, askEveryTime bool) (local_library.LocalLibraryPreferences, error) {
	return a.LocalLibrary.SetImportChoice(local_library.ImportMode(mode), askEveryTime)
}

// SetLocalLibraryAskEveryTime toggles the "每次询问" switch from the settings page.
func (a *App) SetLocalLibraryAskEveryTime(askEveryTime bool) (local_library.LocalLibraryPreferences, error) {
	return a.LocalLibrary.SetAskEveryTime(askEveryTime)
}

func (a *App) ImportLocalLibraryFiles(paths []string, destination string) ([]local_library.ImportResult, error) {
	return a.LocalLibrary.ImportFiles(paths, destination)
}
func (a *App) UpdateLocalAsset(id, title, notes string, rating int, color string, favorite bool) error {
	return a.LocalLibrary.UpdateAsset(local_library.AssetID(id), title, notes, rating, color, favorite)
}
func (a *App) SetLocalAssetCloudLink(id, photoID, cloudURL string) error {
	_ = cloudURL // Cloud URLs are derived from storage metadata and are never persisted.
	if a.Photo == nil {
		return errors.New("云端服务尚未就绪")
	}
	photo, err := a.Photo.GetByID(photoID)
	if err != nil {
		// Keep the local upload state correct even when the detail endpoint is
		// temporarily unavailable; cloud projection sync will fill metadata.
		return a.LocalLibrary.SetAssetCloudLink(local_library.AssetID(id), photoID)
	}
	return a.setLocalAssetCloudLink(id, photo)
}
func (a *App) ClearLocalAssetCloudLink(id string) error {
	return a.LocalLibrary.ClearAssetCloudLink(local_library.AssetID(id))
}
func (a *App) DeleteLocalAssetCloud(id string, force bool) error {
	photoID, err := a.LocalLibrary.AssetCloudLink(local_library.AssetID(id))
	if err != nil {
		return err
	}
	if photoID == "" {
		return a.LocalLibrary.ClearAssetCloudLink(local_library.AssetID(id))
	}
	if a.Photo == nil {
		return errors.New("云端服务尚未就绪")
	}
	if err := a.Photo.Delete(photoID, media.DeletePhotoParams{DeleteOriginal: true, DeleteThumbnail: true, Force: force}); err != nil {
		return err
	}
	return a.LocalLibrary.ClearAssetCloudLink(local_library.AssetID(id))
}
func (a *App) DeleteLocalAssetCloudAndLocal(id string, force bool) error {
	if err := a.DeleteLocalAssetCloud(id, force); err != nil {
		return err
	}
	results, err := a.LocalLibrary.PermanentDeleteAssets([]local_library.AssetID{local_library.AssetID(id)})
	if err != nil {
		return err
	}
	if len(results) == 0 {
		return errors.New("本地照片删除未返回结果")
	}
	if results[0].Status != "deleted" {
		if results[0].Error != "" {
			return errors.New(results[0].Error)
		}
		return errors.New("本地照片删除失败")
	}
	return nil
}
func (a *App) RenameLocalAsset(sessionID, id, fileName string) (local_library.AssetMoveResult, error) {
	return a.LocalLibrary.RenameAsset(sessionID, local_library.AssetID(id), fileName)
}

// ApplyLocalAssetImageEdit writes a crop/rotate/flip edit back to the library,
// either replacing the original file or creating a numbered sibling copy.
func (a *App) ApplyLocalAssetImageEdit(input local_library.ApplyImageEditInput) (local_library.ImageEditResult, error) {
	return a.LocalLibrary.ApplyImageEdit(input)
}
func (a *App) MoveLocalAssets(sessionID string, ids []string, destinationFolder string) ([]local_library.AssetMoveResult, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.MoveAssets(sessionID, assetIDs, destinationFolder)
}
func (a *App) PlanLocalAssetMove(sessionID string, ids []string, destinationFolder, conflictPolicy string) (local_library.AssetFileOperationPlan, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.PlanAssetMove(sessionID, assetIDs, destinationFolder, conflictPolicy)
}
func (a *App) ExecuteLocalAssetMovePlan(sessionID, planID string) (local_library.AssetFileOperationExecution, error) {
	return a.LocalLibrary.ExecuteAssetMovePlan(sessionID, planID)
}
func (a *App) TrashLocalAssets(ids []string) ([]local_library.TrashResult, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.TrashAssets(assetIDs)
}
func (a *App) PermanentDeleteLocalAssets(ids []string) ([]local_library.TrashResult, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.PermanentDeleteAssets(assetIDs)
}
func (a *App) RestoreLocalAsset(id string) error {
	return a.LocalLibrary.RestoreAsset(local_library.AssetID(id))
}

func (a *App) GetLocalAssetOriginalPaths(ids []string) ([]string, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.OriginalPaths(assetIDs)
}

func (a *App) CopyLocalAssetsToClipboard(ids []string, cut bool) error {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.CopyAssetsToClipboard(assetIDs, cut)
}

func (a *App) RecheckMissingLocalAssets(ids []string) ([]local_library.AssetMaintenanceResult, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.RecheckMissingAssets(assetIDs)
}

func (a *App) RetryLocalAssetPreviews(ids []string) ([]local_library.AssetMaintenanceResult, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.RetryAssetPreviews(assetIDs)
}

// ReanalyzeLocalAssetColors re-extracts an asset's dominant colours from its
// original file, mirroring the cloud panel's "re-analyse" action. It returns
// the refreshed palette so the caller can update in place without a refetch.
func (a *App) ReanalyzeLocalAssetColors(id string) ([]string, error) {
	return a.LocalLibrary.ReanalyzeAssetColors(local_library.AssetID(id))
}

func (a *App) RemoveMissingLocalAssets(ids []string) ([]local_library.AssetMaintenanceResult, error) {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return a.LocalLibrary.RemoveMissingAssets(assetIDs)
}

func (a *App) OpenLocalAssetInDefaultApp(id string) error {
	path, err := a.LocalLibrary.OriginalPath(local_library.AssetID(id))
	if err != nil {
		return err
	}
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", path).Start()
}

func (a *App) OpenLocalAssetInFileManager(id string) error {
	path, err := a.LocalLibrary.OriginalPath(local_library.AssetID(id))
	if err != nil {
		return err
	}
	return exec.Command("explorer.exe", "/select,"+path).Start()
}

func (a *App) OpenLocalLibraryFolderInFileManager(relative string) error {
	path, err := a.LocalLibrary.FolderPath(relative)
	if err != nil {
		return err
	}
	return exec.Command("explorer.exe", path).Start()
}

// ─── Local Library Clips (logical media segments) ───────────

func (a *App) ListLocalAssetClips(assetID string) ([]local_library.AssetClipDTO, error) {
	return a.LocalLibrary.ListAssetClips(local_library.AssetID(assetID))
}

func (a *App) CreateLocalAssetClip(input local_library.CreateAssetClipInput) (local_library.AssetClipDTO, error) {
	return a.LocalLibrary.CreateAssetClip(input)
}

func (a *App) UpdateLocalAssetClip(id string, patch local_library.UpdateAssetClipPatch) (local_library.AssetClipDTO, error) {
	return a.LocalLibrary.UpdateAssetClip(local_library.AssetID(id), patch)
}

func (a *App) DeleteLocalAssetClip(id string) error {
	return a.LocalLibrary.DeleteAssetClip(local_library.AssetID(id))
}

func (a *App) ListLocalLibraryClips(query local_library.ClipListQuery) (local_library.ClipPage, error) {
	return a.LocalLibrary.ListLibraryClips(query)
}

// ReportLocalAssetMediaMetadata backfills duration/dimensions observed by the
// frontend player (loadedmetadata) for media whose duration Go cannot parse.
func (a *App) ReportLocalAssetMediaMetadata(id string, durationMS int64, width, height int) error {
	return a.LocalLibrary.ReportAssetMediaMetadata(local_library.AssetID(id), durationMS, width, height)
}

func (a *App) DetectLocalLibraryFFmpeg() (string, error) {
	return local_library.DetectFFmpeg(), nil
}

// GetLocalLibraryFFmpegStatus reports whether a usable ffmpeg is available and,
// on platforms with a downloadable build, how far an install has progressed.
// The renderer polls this while the user is waiting on a download.
func (a *App) GetLocalLibraryFFmpegStatus() (local_library.FFmpegStatus, error) {
	return local_library.FFmpegStatusSnapshot(), nil
}

// InstallLocalLibraryFFmpeg downloads a static ffmpeg into the app data
// directory in the background and returns the current snapshot immediately.
// Progress is polled from GetLocalLibraryFFmpegStatus; repeating the call while
// a download is running is a no-op.
func (a *App) InstallLocalLibraryFFmpeg() (local_library.FFmpegStatus, error) {
	return local_library.StartFFmpegInstall()
}

// ExportLocalAssetClip asks for a destination, then cuts the clip with the
// system ffmpeg in the background. Progress and the final result arrive on
// the "local-library:clip-export" Wails event; the return value only reports
// whether the export started (or the save dialog was cancelled).
func (a *App) ExportLocalAssetClip(clipID string) (local_library.ClipExportProgress, error) {
	// 先确认 ffmpeg 还在：文件可能在上一次解析之后被删掉，这种情况下不该再弹
	// 一次保存对话框，直接回 FFMPEG_UNAVAILABLE 让前端把下载入口亮出来。
	if local_library.DetectFFmpeg() == "" {
		return local_library.ClipExportProgress{}, local_library.FFmpegUnavailableError("ffmpeg 不可用，请重新下载")
	}
	plan, err := a.LocalLibrary.PrepareClipExport(local_library.AssetID(clipID))
	if err != nil {
		return local_library.ClipExportProgress{}, err
	}
	destination, err := a.saveFileDialog(&application.SaveFileDialogOptions{
		Title:    "导出片段",
		Filename: plan.SuggestedName,
	}).PromptForSingleSelection()
	if err != nil {
		return local_library.ClipExportProgress{}, err
	}
	if destination == "" {
		return local_library.ClipExportProgress{ClipID: local_library.AssetID(clipID), State: "cancelled"}, nil
	}
	go func() {
		_ = a.LocalLibrary.ExportClipToPath(local_library.AssetID(clipID), destination, func(progress local_library.ClipExportProgress) {
			a.emitEvent("local-library:clip-export", progress)
		})
	}()
	return local_library.ClipExportProgress{ClipID: local_library.AssetID(clipID), State: "started"}, nil
}
