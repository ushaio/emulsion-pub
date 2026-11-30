package local_library

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Conflict policies used when a downloaded file name already exists in the
// target library folder.
const (
	DownloadConflictRename    = "rename"    // keep both: auto-rename to "name (1).ext"
	DownloadConflictOverwrite = "overwrite" // replace the existing file
	DownloadConflictSkip      = "skip"      // keep the existing file, do not import
)

func (m *Manager) SetAssetCloudLink(id AssetID, photoID string) error {
	session, err := m.requireAvailableSession()
	if err != nil {
		return err
	}
	if err := session.store.setAssetCloudLink(session.ctx, id, photoID); err != nil {
		return err
	}
	m.emitEvent("asset_cloud_link_updated")
	return nil
}

func (m *Manager) ClearAssetCloudLink(id AssetID) error {
	session, err := m.requireAvailableSession()
	if err != nil {
		return err
	}
	if err := session.store.clearAssetCloudLink(session.ctx, id); err != nil {
		return err
	}
	m.emitEvent("asset_cloud_link_cleared")
	return nil
}

func (m *Manager) AssetCloudLink(id AssetID) (photoID string, err error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return "", err
	}
	return session.store.assetCloudLink(session.ctx, id)
}

func (m *Manager) ApplyCloudPhotoChanges(changes []CloudPhotoChange, cursor string, completed bool) error {
	session, err := m.requireAvailableSession()
	if err != nil {
		return err
	}
	if err := session.store.applyCloudPhotoChanges(session.ctx, changes, cursor, completed); err != nil {
		return err
	}
	m.emitEvent("cloud_projection_updated")
	return nil
}

func (m *Manager) CloudSyncStatus() (CloudSyncStatus, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return CloudSyncStatus{}, err
	}
	return session.store.cloudSyncStatus(session.ctx)
}

func (m *Manager) UpdateAsset(id AssetID, title, notes string, rating int, color string, favorite bool) error {
	session, err := m.requireAvailableSession()
	if err != nil {
		return err
	}
	err = session.store.updateAssetMetadata(session.ctx, id, title, notes, rating, color, favorite)
	if err == nil {
		m.emitEvent("asset_updated")
	}
	return err
}

func (m *Manager) ImportFiles(paths []string, destination string) ([]ImportResult, error) {
	preferences, err := m.ImportPreferences()
	if err != nil {
		return nil, err
	}
	// The "每次询问" dialog is a renderer concern: the frontend asks first and
	// then calls this, so by now the mode is settled. Fall back to the stored
	// default rather than refusing the import (which also covers the
	// backend-initiated imports that never show a dialog).
	importMode := preferences.EffectiveImportMode()
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	target, err := resolveWithinRoot(session.root, destination)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(target)
	if err != nil || !info.IsDir() {
		return nil, newError(ErrInvalidPath, "导入目标必须是资源库内文件夹", nil)
	}
	results := make([]ImportResult, 0, len(paths))
	operationID := newID()
	for _, source := range paths {
		result := ImportResult{Source: source, Status: "failed"}
		sourceAbs, absErr := filepath.Abs(source)
		if absErr != nil {
			result.Error = absErr.Error()
			results = append(results, result)
			continue
		}
		sourceInfo, statErr := os.Stat(sourceAbs)
		if statErr != nil || sourceInfo.IsDir() {
			result.Error = "当前仅支持导入文件"
			results = append(results, result)
			continue
		}
		if !isIndexableFile(sourceAbs) {
			result.Error = "不支持导入该文件类型"
			results = append(results, result)
			continue
		}
		if relativeCheck, relErr := filepath.Rel(session.root, sourceAbs); relErr == nil && relativeCheck != ".." && !strings.HasPrefix(relativeCheck, ".."+string(os.PathSeparator)) {
			result.Error = "文件已经位于当前资源库内"
			results = append(results, result)
			continue
		}
		destinationPath := filepath.Join(target, filepath.Base(sourceAbs))
		if _, conflict := os.Stat(destinationPath); conflict == nil {
			result.Error = "目标已存在同名文件，资源库不会覆盖"
			results = append(results, result)
			continue
		}
		// ImportFiles indexes the managed library file directly. Ignore matching
		// watcher events so the application-managed operation is not indexed twice.
		session.ignoreWatcherPath(destinationPath, 5*time.Second)
		var transferErr error
		if importMode == ImportModeCopy {
			transferErr = copyFileSafely(sourceAbs, destinationPath)
		} else {
			transferErr = moveFileSafely(sourceAbs, destinationPath)
		}
		if transferErr != nil {
			result.Error = transferErr.Error()
			results = append(results, result)
			continue
		}
		relative, relErr := filepath.Rel(session.root, destinationPath)
		if relErr != nil {
			result.Error = relErr.Error()
			results = append(results, result)
			continue
		}
		reconciled, reconcileErr := m.reconcilePath(
			session.ctx,
			session,
			filepath.ToSlash(relative),
			reconcileSourceImport,
			operationID,
			"",
		)
		if reconcileErr != nil {
			result.Error = reconcileErr.Error()
			results = append(results, result)
			continue
		}
		result.Status = "imported"
		result.Destination = reconciled.RelativePath
		result.AssetID = reconciled.AssetID
		results = append(results, result)
		m.queueThumbnail(session, reconciled.AssetID)
	}
	m.emitEvent("assets_imported")
	return results, nil
}

// ImportDownloadedFile copies a downloaded temp file into the library using the
// provided originalFileName. When a file with the same name already exists at
// the destination, conflictPolicy decides what happens:
//   - "" or "rename": auto-rename to "photo (1).jpg" so duplicates are allowed.
//   - "overwrite": replace the existing file on disk.
//   - "skip": keep the existing file and return status "skipped".
//
// The copied file is then reconciled into the index. It does not require import
// mode to be configured since the source temp file is always copied, never moved.
func (m *Manager) ImportDownloadedFile(sourcePath, destination, originalFileName, conflictPolicy string) (ImportResult, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return ImportResult{Source: sourcePath, Status: "failed"}, err
	}
	return m.importDownloadedFile(session, sourcePath, destination, originalFileName, conflictPolicy)
}

// The caller owns session lifetime; this helper never looks up a different library.
func (m *Manager) importDownloadedFile(session *librarySession, sourcePath, destination, originalFileName, conflictPolicy string, copyOverride ...func(string, string) error) (ImportResult, error) {
	result := ImportResult{Source: sourcePath, Status: "failed"}
	if conflictPolicy == "" {
		conflictPolicy = DownloadConflictRename
	}
	target, err := resolveWithinRoot(session.root, destination)
	if err != nil {
		return result, err
	}
	info, statErr := os.Stat(target)
	if statErr != nil || !info.IsDir() {
		return result, newError(ErrInvalidPath, "导入目标必须是资源库内文件夹", nil)
	}
	sourceAbs, absErr := filepath.Abs(sourcePath)
	if absErr != nil {
		result.Error = absErr.Error()
		return result, absErr
	}
	sourceInfo, statErr := os.Stat(sourceAbs)
	if statErr != nil || sourceInfo.IsDir() {
		result.Error = "当前仅支持导入文件"
		return result, nil
	}
	if !isIndexableFile(sourceAbs) {
		result.Error = "不支持导入该文件类型"
		return result, nil
	}
	fileName := strings.TrimSpace(originalFileName)
	if fileName == "" {
		fileName = filepath.Base(sourceAbs)
	}
	destinationPath := filepath.Join(target, fileName)
	// If the destination already has a file with the same name, apply the
	// conflict policy chosen by the user in the download dialog.
	if _, conflict := os.Stat(destinationPath); conflict == nil {
		switch conflictPolicy {
		case DownloadConflictSkip:
			result.Status = "skipped"
			return result, nil
		case DownloadConflictOverwrite:
			if err := os.Remove(destinationPath); err != nil {
				result.Error = fmt.Errorf("覆盖已有文件失败: %w", err).Error()
				return result, nil
			}
		default: // DownloadConflictRename
			relativeDest := filepath.ToSlash(filepath.Join(destination, fileName))
			relativeDest = nextAvailableAssetName(session.root, relativeDest, map[string]struct{}{})
			destinationPath = filepath.Join(session.root, filepath.FromSlash(relativeDest))
			fileName = filepath.Base(destinationPath)
		}
	}
	session.ignoreWatcherPath(destinationPath, 5*time.Second)
	copyFile := copyFileSafely
	if len(copyOverride) > 0 {
		copyFile = copyOverride[0]
	}
	if copyErr := copyFile(sourceAbs, destinationPath); copyErr != nil {
		result.Error = copyErr.Error()
		if len(copyOverride) > 0 {
			return result, copyErr
		}
		return result, nil
	}
	relative, relErr := filepath.Rel(session.root, destinationPath)
	if relErr != nil {
		result.Error = relErr.Error()
		return result, nil
	}
	operationID := newID()
	result.Destination = filepath.ToSlash(relative)
	reconciled, reconcileErr := m.reconcilePath(
		session.ctx,
		session,
		filepath.ToSlash(relative),
		reconcileSourceImport,
		operationID,
		"",
	)
	if reconcileErr != nil {
		result.Error = reconcileErr.Error()
		return result, nil
	}
	result.Status = "imported"
	result.Destination = reconciled.RelativePath
	result.AssetID = reconciled.AssetID
	m.queueThumbnail(session, reconciled.AssetID)
	m.emitSessionEvent(session, "assets_imported")
	return result, nil
}

// CheckDownloadConflict reports whether importing a file named fileName into
// the destination folder would collide with an existing library file, so the
// renderer can ask the user how to resolve it before downloading.
func (m *Manager) CheckDownloadConflict(destination, fileName string) (bool, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return false, err
	}
	target, err := resolveWithinRoot(session.root, destination)
	if err != nil {
		return false, err
	}
	name := strings.TrimSpace(fileName)
	if name == "" {
		return false, newError(ErrInvalidPath, "文件名不能为空", nil)
	}
	name = filepath.Base(filepath.FromSlash(filepath.ToSlash(name)))
	if name == "." || name == string(os.PathSeparator) || strings.ContainsAny(name, `/\`) {
		return false, newError(ErrInvalidPath, "文件名不合法", map[string]any{"fileName": fileName})
	}
	destinationPath := filepath.Join(target, name)
	_, statErr := os.Stat(destinationPath)
	if statErr == nil {
		return true, nil
	}
	if errors.Is(statErr, os.ErrNotExist) {
		return false, nil
	}
	return false, statErr
}

func moveFileSafely(source, destination string) error {
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return err
	}
	if err := os.Rename(source, destination); err == nil {
		return nil
	}
	// A move across Windows volumes cannot be completed by rename. Preserve
	// move semantics by copying completely, then deleting the source.
	return copyThenRemove(source, destination)
}

func copyFileSafely(source, destination string) error {
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return err
	}
	if _, err := os.Stat(destination); err == nil {
		return newError(ErrPathConflict, "目标已存在同名文件，资源库不会覆盖", nil)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}

	input, err := os.Open(source)
	if err != nil {
		return err
	}

	temp := destination + ".tmp-" + newID()
	output, err := os.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		_ = input.Close()
		return err
	}

	copyErr := func() error {
		if _, err := io.Copy(output, input); err != nil {
			return err
		}
		return output.Sync()
	}()
	inputCloseErr := input.Close()
	outputCloseErr := output.Close()
	if copyErr != nil {
		_ = os.Remove(temp)
		return copyErr
	}
	if inputCloseErr != nil {
		_ = os.Remove(temp)
		return inputCloseErr
	}
	if outputCloseErr != nil {
		_ = os.Remove(temp)
		return outputCloseErr
	}
	if _, err := os.Stat(destination); err == nil {
		_ = os.Remove(temp)
		return newError(ErrPathConflict, "目标已存在同名文件，资源库不会覆盖", nil)
	} else if !errors.Is(err, os.ErrNotExist) {
		_ = os.Remove(temp)
		return err
	}
	if err := os.Rename(temp, destination); err != nil {
		_ = os.Remove(temp)
		return err
	}
	return nil
}

func copyThenRemove(source, destination string) error {
	if err := copyFileSafely(source, destination); err != nil {
		return err
	}
	if err := os.Remove(source); err != nil {
		if rollbackErr := os.Remove(destination); rollbackErr != nil {
			return fmt.Errorf("删除源文件失败: %v；撤销资源库副本也失败: %w", err, rollbackErr)
		}
		return fmt.Errorf("无法删除源文件，已撤销移入操作: %w", err)
	}
	return nil
}

func (m *Manager) TrashAssets(ids []AssetID) ([]TrashResult, error) {
	m.folderMutationMu.Lock()
	defer m.folderMutationMu.Unlock()
	m.assetFileMutationMu.Lock()
	defer m.assetFileMutationMu.Unlock()

	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	return m.trashAssetsInSession(session, ids)
}

// The caller owns the file-mutation locks and pins the captured session.
func (m *Manager) trashAssetsInSession(session *librarySession, ids []AssetID) ([]TrashResult, error) {
	results := make([]TrashResult, 0, len(ids))
	for _, id := range ids {
		if sessionClosed(session.done) {
			return results, errors.New("library session closed")
		}
		result := TrashResult{AssetID: id, Status: "failed"}
		relative, _, status, pathErr := session.store.assetPath(session.ctx, id)
		if pathErr != nil || status != "active" {
			if pathErr != nil {
				result.Error = pathErr.Error()
			} else {
				result.Error = "资产当前不可删除"
			}
			results = append(results, result)
			continue
		}
		source, resolveErr := resolveWithinRoot(session.root, relative)
		if resolveErr != nil {
			result.Error = resolveErr.Error()
			results = append(results, result)
			continue
		}
		info, statErr := os.Stat(source)
		if statErr != nil {
			result.Error = statErr.Error()
			results = append(results, result)
			continue
		}
		trashID := newID()
		payloadRelative := filepath.ToSlash(filepath.Join("trash", trashID, "payload", filepath.Base(source)))
		destination := internalPath(session.root, filepath.FromSlash(payloadRelative))
		if err := os.MkdirAll(filepath.Dir(destination), 0o700); err != nil {
			result.Error = err.Error()
			results = append(results, result)
			continue
		}
		if err := moveFileSafely(source, destination); err != nil {
			result.Error = err.Error()
			results = append(results, result)
			continue
		}
		_, dbErr := session.store.trashAsset(session.ctx, id, trashID, payloadRelative, info.Size())
		if dbErr != nil {
			_ = moveFileSafely(destination, source)
			result.Error = dbErr.Error()
			results = append(results, result)
			continue
		}
		result.Status = "trashed"
		results = append(results, result)
	}
	m.emitSessionEvent(session, "assets_trashed")
	return results, nil
}

func (m *Manager) PermanentDeleteAssets(ids []AssetID) ([]TrashResult, error) {
	m.folderMutationMu.Lock()
	defer m.folderMutationMu.Unlock()
	m.assetFileMutationMu.Lock()
	defer m.assetFileMutationMu.Unlock()

	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	results := make([]TrashResult, 0, len(ids))
	processedFolderEntries := make(map[string]error)
	for _, id := range ids {
		result := TrashResult{AssetID: id, Status: "failed"}
		availability, relative, trashID, payload, infoErr := session.store.permanentDeleteInfo(session.ctx, id)
		if infoErr != nil {
			result.Error = infoErr.Error()
			results = append(results, result)
			continue
		}
		if availability == "trashed" && trashID != "" {
			entryKind, kindErr := session.store.trashEntryKind(session.ctx, trashID)
			if kindErr != nil {
				result.Error = kindErr.Error()
				results = append(results, result)
				continue
			}
			if entryKind == "folder" {
				deleteErr, processed := processedFolderEntries[trashID]
				if !processed {
					deleteErr = m.permanentDeleteFolderUnlocked(trashID)
					processedFolderEntries[trashID] = deleteErr
				}
				if deleteErr != nil {
					result.Error = deleteErr.Error()
				} else {
					result.Status = "deleted"
				}
				results = append(results, result)
				continue
			}
		}
		var target, trashEntryDir string
		if availability == "trashed" && payload != "" {
			target, trashEntryDir, err = resolveTrashPayload(session.root, trashID, payload)
			if err != nil {
				result.Error = err.Error()
				results = append(results, result)
				continue
			}
		} else {
			target, err = resolveWithinRoot(session.root, relative)
			if err != nil {
				result.Error = err.Error()
				results = append(results, result)
				continue
			}
		}
		stagingDir := ""
		stagedTarget := ""
		if _, statErr := os.Stat(target); statErr == nil {
			stagingDir = internalPath(session.root, "permanent-delete", newID())
			stagedTarget = filepath.Join(stagingDir, filepath.Base(target))
			session.ignoreWatcherPath(target, 10*time.Second)
			if moveErr := moveFileSafely(target, stagedTarget); moveErr != nil {
				result.Error = moveErr.Error()
				results = append(results, result)
				continue
			}
		} else if !errors.Is(statErr, os.ErrNotExist) {
			result.Error = statErr.Error()
			results = append(results, result)
			continue
		}
		if deleteErr := session.store.finishPermanentDelete(session.ctx, id); deleteErr != nil {
			if stagedTarget != "" {
				if rollbackErr := moveFileSafely(stagedTarget, target); rollbackErr != nil {
					m.markRepairRequired(session, "permanent delete database failure and disk rollback failure")
					result.Error = newError(ErrInvalidLibrary, "数据库删除失败，磁盘回滚也失败", map[string]any{"cause": deleteErr.Error(), "rollback": rollbackErr.Error(), "assetId": id}).Error()
					results = append(results, result)
					continue
				}
				_ = os.RemoveAll(stagingDir)
				_ = os.Remove(internalPath(session.root, "permanent-delete"))
			}
			result.Error = deleteErr.Error()
			results = append(results, result)
			continue
		}
		if stagedTarget != "" {
			if removeErr := os.RemoveAll(stagingDir); removeErr != nil {
				result.Error = fmt.Errorf("资产已删除，但暂存文件清理失败: %w", removeErr).Error()
			}
			_ = os.Remove(internalPath(session.root, "permanent-delete"))
		}
		session.forgetAssetDerivatives(id)
		if trashEntryDir != "" {
			_ = os.RemoveAll(trashEntryDir)
		}
		result.Status = "deleted"
		results = append(results, result)
	}
	m.emitEvent("assets_permanently_deleted")
	return results, nil
}

func (m *Manager) RestoreAsset(id AssetID) error {
	m.folderMutationMu.Lock()
	defer m.folderMutationMu.Unlock()
	m.assetFileMutationMu.Lock()
	defer m.assetFileMutationMu.Unlock()

	session, err := m.requireAvailableSession()
	if err != nil {
		return err
	}
	trashEntryID, entryKind, err := session.store.trashEntryKindForAsset(session.ctx, id)
	if err != nil {
		return err
	}
	if entryKind == "folder" {
		return m.restoreFolderUnlocked(trashEntryID, "", "")
	}
	trashID, original, payload, err := session.store.restoreAsset(session.ctx, id)
	if err != nil {
		return err
	}
	source, trashEntryDir, err := resolveTrashPayload(session.root, trashID, payload)
	if err != nil {
		return err
	}
	destination, err := resolveWithinRoot(session.root, original)
	if err != nil {
		return err
	}
	if _, conflict := os.Stat(destination); conflict == nil {
		return newError(ErrPathConflict, "原位置已存在同名文件，不能覆盖", map[string]any{"path": original})
	}
	if err := moveFileSafely(source, destination); err != nil {
		return err
	}
	if err := session.store.finishRestore(session.ctx, id, trashID); err != nil {
		_ = moveFileSafely(destination, source)
		return err
	}
	_ = os.RemoveAll(trashEntryDir)
	m.emitEvent("asset_restored")
	return nil
}

// resolveAssetRequest maps a served asset request to its on-disk path. The scope
// says where the bytes are and whether a missing derivative may be generated
// (see assetScope). For original requests of playable media the media kind is
// returned so the HTTP handler can stream the file instead of decoding it.
func (m *Manager) resolveAssetRequest(ctx context.Context, scope assetScope, id AssetID, kind, requestedCacheKey string) (string, string, string, error) {
	if !isOpaqueID(string(id)) {
		return "", "", "", newError(ErrAssetNotFound, "\u8d44\u4ea7\u6807\u8bc6\u65e0\u6548", nil)
	}
	relative, mimeType, status, err := scope.store.assetPath(ctx, id)
	if err != nil {
		return "", "", "", err
	}
	if status != "active" {
		return "", "", "", newError(ErrAssetNotFound, "资产当前不可用", nil)
	}
	if kind == "thumbnail" || kind == "preview" {
		variant, priority := derivativeThumbnail, derivativePriorityVisible
		if kind == "preview" {
			variant, priority = derivativePreview, derivativePrioritySelected
		}
		source, sourceErr := scope.store.derivativeSource(ctx, id)
		if sourceErr != nil {
			return "", "", "", sourceErr
		}
		expectedCacheKey := derivativeCacheKey(id, source.ModifiedAtNS, source.ByteSize, variant)
		if requestedCacheKey == "" || requestedCacheKey != expectedCacheKey {
			return "", "", "", newError(ErrAssetNotFound, "asset cache key is missing or stale", nil)
		}
		if kind == "preview" && mimeType == "image/gif" {
			original, resolveErr := resolveWithinRoot(scope.root, relative)
			return original, mimeType, "", resolveErr
		}
		if scope.session == nil {
			// A library-backed scope has no derivative scheduler to ask, so it
			// serves the cached file of this exact content version. A file that
			// is not there stays a 404 until the library is opened and
			// generates it.
			return derivativePath(scope.root, id, variant, expectedCacheKey), "image/jpeg", "", nil
		}
		result, requestErr := m.requestDerivative(ctx, scope.session, id, variant, priority, true, false)
		if requestErr != nil {
			return "", "", "", requestErr
		}
		return result.path, result.mime, "", nil
	}
	original, err := resolveWithinRoot(scope.root, relative)
	if err != nil {
		return "", "", "", err
	}
	category, kindErr := scope.store.assetCategory(ctx, id)
	if kindErr != nil {
		return "", "", "", kindErr
	}
	return original, mimeType, category, nil
}

// serveLivePhotoVideo returns the filesystem path to the embedded motion-video
// segment of a Live Photo. The video bytes are extracted lazily on first
// request and cached under .mo-library/livephoto so repeated requests do not
// re-read the source file. requestedCacheKey mirrors the thumbnail cache-key
// scheme: a stale key (after the source file changes) yields no video.
func (m *Manager) serveLivePhotoVideo(ctx context.Context, session *librarySession, id AssetID, requestedCacheKey string) (string, string, error) {
	source, err := session.store.derivativeSource(ctx, id)
	if err != nil {
		return "", "", err
	}
	if source.Availability != "active" {
		return "", "", newError(ErrAssetNotFound, "asset is not active", map[string]any{"assetId": id})
	}
	expectedCacheKey := derivativeCacheKey(id, source.ModifiedAtNS, source.ByteSize, derivativeThumbnail)
	if requestedCacheKey == "" || requestedCacheKey != expectedCacheKey {
		return "", "", newError(ErrAssetNotFound, "live photo cache key is missing or stale", nil)
	}
	destination := internalPath(session.root, "livephoto", livePhotoVideoFileName(id, source.ModifiedAtNS, source.ByteSize))
	if info, statErr := os.Stat(destination); statErr == nil && info.Mode().IsRegular() && info.Size() > 0 {
		mime := "video/mp4"
		if stored, mimeErr := session.store.livePhotoMime(ctx, id); mimeErr == nil && stored != "" {
			mime = stored
		}
		return destination, mime, nil
	}
	relative, _, status, err := session.store.assetPath(ctx, id)
	if err != nil {
		return "", "", err
	}
	if status != "active" {
		return "", "", newError(ErrAssetNotFound, "资产当前不可用", nil)
	}
	sourcePath, err := resolveWithinRoot(session.root, relative)
	if err != nil {
		return "", "", err
	}
	desc, ok := detectLivePhoto(sourcePath, source.Format, source.Extension, source.ByteSize)
	if !ok {
		return "", "", newError(ErrAssetNotFound, "asset does not contain a live photo video", map[string]any{"assetId": id})
	}
	if extractErr := extractLivePhotoVideo(sourcePath, desc, destination); extractErr != nil {
		return "", "", extractErr
	}
	return destination, desc.VideoMIME, nil
}

func (m *Manager) AssetHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		previewCall := r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/__local-library/file-preview/")
		if r.Method == http.MethodPost && !previewCall {
			// The only write request is the frontend-captured video poster
			// frame; everything else is a read.
			if strings.TrimPrefix(r.URL.Path, "/__local-library/") == "" {
				http.NotFound(w, r)
				return
			}
			path := strings.TrimPrefix(r.URL.Path, "/__local-library/")
			parts := strings.Split(path, "/")
			if len(parts) == 2 && parts[0] == "poster" {
				m.handleAssetPosterUpload(w, r, AssetID(parts[1]))
				return
			}
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && !previewCall {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		path := strings.TrimPrefix(r.URL.Path, "/__local-library/")
		parts := strings.Split(path, "/")
		if len(parts) != 2 {
			http.NotFound(w, r)
			return
		}
		kind, id := parts[0], AssetID(parts[1])
		currentDerivative := kind == "thumbnail-current" || kind == "preview-current"
		if currentDerivative {
			w.Header().Set("Cache-Control", "no-store")
		}
		if !currentDerivative && kind != "thumbnail" && kind != "preview" && kind != "original" && kind != "livephoto" && kind != "face" && kind != "file-preview" && kind != "file-preview-formats" {
			http.NotFound(w, r)
			return
		}
		scope, scopeErr := m.libraryAssetScope(LibraryID(r.URL.Query().Get("library")))
		if scopeErr != nil {
			http.Error(w, "asset unavailable", http.StatusNotFound)
			return
		}
		if currentDerivative {
			variant := derivativeThumbnail
			if kind == "preview-current" {
				variant = derivativePreview
			}
			m.redirectCurrentDerivative(w, r, scope, id, variant)
			return
		}
		if kind == "file-preview" || kind == "file-preview-formats" {
			m.handleFilePreview(w, r, scope, id, kind == "file-preview-formats")
			return
		}
		if kind == "face" {
			// id 是 face_id 而不是 asset_id（这是唯一一个不按资产寻址的 kind），
			// 所以它不能走 resolveAssetRequest。裁剪要解码该资产的缩略图，因此
			// 必须有一个打开的库会话：没有会话的库级 URL 一律 404。
			if scope.session == nil {
				http.Error(w, "face unavailable", http.StatusNotFound)
				return
			}
			cropPath, cropMIME, cropErr := m.serveFaceCrop(r.Context(), scope.session, string(id), r.URL.Query().Get("v"))
			if cropErr != nil {
				http.Error(w, "face unavailable", http.StatusNotFound)
				return
			}
			file, openErr := os.Open(cropPath)
			if openErr != nil {
				http.Error(w, "face unavailable", http.StatusNotFound)
				return
			}
			defer file.Close()
			info, statErr := file.Stat()
			if statErr != nil || !info.Mode().IsRegular() {
				http.Error(w, "face unavailable", http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", cropMIME)
			w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
			http.ServeContent(w, r, filepath.Base(cropPath), info.ModTime(), contextReadSeeker{ctx: r.Context(), ReadSeeker: file})
			return
		}
		resolved, mimeType, category, err := m.resolveAssetRequest(r.Context(), scope, id, kind, r.URL.Query().Get("v"))
		if err != nil {
			http.Error(w, "asset unavailable", http.StatusNotFound)
			return
		}
		if kind == "original" {
			// Playable media is streamed as-is: http.ServeContent answers
			// Range requests, so the frontend <video> element can seek without
			// loading the whole file.
			if isTimedMediaKind(category) {
				file, openErr := openVerifiedWithinRoot(scope.root, resolved)
				if openErr != nil {
					http.Error(w, "asset unavailable", http.StatusNotFound)
					return
				}
				defer file.Close()
				info, statErr := file.Stat()
				if statErr != nil || !info.Mode().IsRegular() {
					http.Error(w, "asset unavailable", http.StatusNotFound)
					return
				}
				if mimeType == "" {
					mimeType = mime.TypeByExtension(filepath.Ext(resolved))
				}
				if mimeType != "" {
					w.Header().Set("Content-Type", mimeType)
				}
				w.Header().Set("Cache-Control", "no-store")
				capOpenEndedMediaRange(r, info.Size())
				http.ServeContent(w, r, filepath.Base(resolved), info.ModTime(), contextReadSeeker{ctx: r.Context(), ReadSeeker: file})
				return
			}
			file, openErr := openVerifiedWithinRoot(scope.root, resolved)
			if openErr != nil {
				http.Error(w, "asset unavailable", http.StatusNotFound)
				return
			}
			defer file.Close()
			info, statErr := file.Stat()
			if statErr != nil || !info.Mode().IsRegular() {
				http.Error(w, "asset unavailable", http.StatusNotFound)
				return
			}
			if isRAWExtension(filepath.Ext(resolved)) {
				preview, previewErr := rawPreviewForFile(m.imagePreviewContext(r.Context()), file, validateOriginalViewDimensions)
				if previewErr != nil {
					http.Error(w, previewErr.Error(), http.StatusUnprocessableEntity)
					return
				}
				config, configErr := jpeg.DecodeConfig(contextBoundReader{ctx: r.Context(), reader: bytes.NewReader(preview)})
				if configErr != nil || validateOriginalViewDimensions(config.Width, config.Height) != nil {
					http.Error(w, "RAW embedded preview exceeds original-view limits", http.StatusUnprocessableEntity)
					return
				}
				w.Header().Set("Content-Type", "image/jpeg")
				w.Header().Set("Cache-Control", "no-store")
				http.ServeContent(w, r, filepath.Base(resolved)+".jpg", time.Time{}, contextReadSeeker{ctx: r.Context(), ReadSeeker: bytes.NewReader(preview)})
				return
			}
			format, _ := formatForExtension(filepath.Ext(resolved))
			config, _, configErr := decodeMediaConfigReaderContext(r.Context(), file, format)
			if configErr != nil || validateOriginalViewDimensions(config.Width, config.Height) != nil {
				http.Error(w, "original image exceeds decode limits or is unsupported", http.StatusUnprocessableEntity)
				return
			}
			if _, seekErr := file.Seek(0, io.SeekStart); seekErr != nil {
				http.Error(w, "asset unavailable", http.StatusNotFound)
				return
			}
			if mimeType == "" {
				mimeType = mime.TypeByExtension(filepath.Ext(resolved))
			}
			if mimeType != "" {
				w.Header().Set("Content-Type", mimeType)
			}
			w.Header().Set("Cache-Control", "no-store")
			http.ServeContent(w, r, filepath.Base(resolved), info.ModTime(), contextReadSeeker{ctx: r.Context(), ReadSeeker: file})
			return
		}
		if kind == "livephoto" {
			// Extracting the motion segment writes into the library, so it stays
			// tied to a live session.
			if scope.session == nil {
				http.Error(w, "asset unavailable", http.StatusNotFound)
				return
			}
			videoPath, videoMIME, serveErr := m.serveLivePhotoVideo(r.Context(), scope.session, id, r.URL.Query().Get("v"))
			if serveErr != nil {
				http.Error(w, "live photo video unavailable", http.StatusNotFound)
				return
			}
			file, openErr := os.Open(videoPath)
			if openErr != nil {
				http.Error(w, "live photo video unavailable", http.StatusNotFound)
				return
			}
			defer file.Close()
			info, statErr := file.Stat()
			if statErr != nil || !info.Mode().IsRegular() {
				http.Error(w, "live photo video unavailable", http.StatusNotFound)
				return
			}
			if videoMIME == "" {
				videoMIME = "video/mp4"
			}
			w.Header().Set("Content-Type", videoMIME)
			w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
			http.ServeContent(w, r, filepath.Base(videoPath), info.ModTime(), contextReadSeeker{ctx: r.Context(), ReadSeeker: file})
			return
		}
		// The scope already established that this asset may be read, so no
		// session is required here: a library-scoped URL keeps serving the
		// derivative that resolveAssetRequest resolved.
		var file *os.File
		if kind == "preview" && mimeType == "image/gif" {
			file, err = openVerifiedWithinRoot(scope.root, resolved)
		} else {
			variant := derivativeThumbnail
			if kind == "preview" {
				variant = derivativePreview
			}
			file, err = openVerifiedWithinInternalDirectory(internalPath(scope.root, derivativeDirectory(variant)), resolved)
		}
		if err != nil {
			http.Error(w, "asset unavailable", http.StatusNotFound)
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			http.Error(w, "asset unavailable", http.StatusNotFound)
			return
		}
		if mimeType == "" {
			mimeType = mime.TypeByExtension(filepath.Ext(resolved))
		}
		if mimeType != "" {
			w.Header().Set("Content-Type", mimeType)
		}
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		http.ServeContent(w, r, filepath.Base(resolved), info.ModTime(), contextReadSeeker{ctx: r.Context(), ReadSeeker: file})
	})
}

type contextReadSeeker struct {
	ctx context.Context
	io.ReadSeeker
}

func (reader contextReadSeeker) Read(buffer []byte) (int, error) {
	select {
	case <-reader.ctx.Done():
		return 0, reader.ctx.Err()
	default:
		return reader.ReadSeeker.Read(buffer)
	}
}

// mediaOpenRangeCapBytes bounds the body served for an open-ended media Range
// request ("bytes=N-"). Chromium's media element opens playback with an
// open-ended range; older stacks abort the response once the demuxer seeks
// elsewhere, but the WebView2 152 media cache keeps reading it to EOF. For a
// moov-at-end recording (every camera/drone file) that meant the whole
// multi-GB file was pulled into the renderer before playback could start —
// seconds of latency, and a renderer crash on very large files. Returning a
// legal short 206 forces every client onto bounded, seekable range reads.
const mediaOpenRangeCapBytes = int64(4 << 20)

var openEndedMediaRange = regexp.MustCompile(`^bytes=([0-9]+)-$`)

// capOpenEndedMediaRange rewrites "bytes=N-" into "bytes=N-(N+cap-1)" so
// ServeContent answers with a capped 206. Closed ranges, suffix ranges
// ("bytes=-500") and absent headers are left untouched.
func capOpenEndedMediaRange(r *http.Request, totalSize int64) {
	header := r.Header.Get("Range")
	match := openEndedMediaRange.FindStringSubmatch(strings.TrimSpace(header))
	if match == nil {
		return
	}
	start, err := strconv.ParseInt(match[1], 10, 64)
	if err != nil || start >= totalSize {
		return
	}
	end := start + mediaOpenRangeCapBytes - 1
	if end >= totalSize {
		end = totalSize - 1
	}
	r.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", start, end))
}

// ReanalyzeAssetColors re-extracts the dominant-colour palette of a single
// asset from its original file and stores the result. It mirrors the cloud
// panel's "re-analyse" action, which exists because a palette extracted by an
// older algorithm (or from a file edited outside the library) can be wrong
// while still looking plausible.
//
// The original file is decoded rather than the cached thumbnail: the thumbnail
// is already a downscaled crop, and re-using it would bake the previous
// reduction into every subsequent palette. Returns the refreshed colours.
func (m *Manager) ReanalyzeAssetColors(id AssetID) ([]string, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	relative, category, availability, lookupErr := session.store.assetColorAnalysisSource(session.ctx, id)
	if lookupErr != nil {
		return nil, lookupErr
	}
	if availability != "active" {
		return nil, newError(ErrAssetNotFound, "仅可分析当前可用的资产", map[string]any{"assetId": id})
	}
	// Only image-backed assets carry a palette; playable media and unsupported
	// files would decode into noise.
	if category != CategoryImage {
		return nil, newError(ErrInvalidPath, "该资产不支持色彩分析", map[string]any{"assetId": id, "category": category})
	}
	source, resolveErr := resolveWithinRoot(session.root, relative)
	if resolveErr != nil {
		return nil, resolveErr
	}
	image, decodeErr := decodeImageContext(m.imagePreviewContext(session.ctx), source)
	if decodeErr != nil {
		return nil, newError(ErrInvalidLibrary, "图片解码失败，无法分析色彩", map[string]any{"assetId": id, "cause": decodeErr.Error()})
	}
	colors := extractDominantColors(image, DominantColorCountAuto)
	if len(colors) == 0 {
		return nil, newError(ErrInvalidLibrary, "未能从该图片提取到主色", map[string]any{"assetId": id})
	}
	if storeErr := session.store.setDominantColors(session.ctx, id, colors); storeErr != nil {
		return nil, storeErr
	}
	m.emitEvent("asset_colors_reanalyzed")
	return colors, nil
}

// RecheckMissingAssets verifies the original paths and restores the same asset records when files return.
func (m *Manager) RecheckMissingAssets(ids []AssetID) ([]AssetMaintenanceResult, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	results := make([]AssetMaintenanceResult, 0, len(ids))
	operationID := newID()
	for _, id := range ids {
		result := AssetMaintenanceResult{AssetID: id, Status: "failed"}
		relative, _, status, pathErr := session.store.assetPath(session.ctx, id)
		if pathErr != nil {
			result.Error = pathErr.Error()
			results = append(results, result)
			continue
		}
		if status != "missing" {
			result.Error = newError(ErrPathConflict, "仅失联资产可以执行此操作", map[string]any{"assetId": id}).Error()
			results = append(results, result)
			continue
		}
		reconciled, reconcileErr := m.reconcilePath(
			session.ctx,
			session,
			relative,
			reconcileSourceRecheck,
			operationID,
			"",
		)
		if reconcileErr != nil {
			result.Error = reconcileErr.Error()
			results = append(results, result)
			continue
		}
		if reconciled.Missing {
			result.Status = "still_missing"
			results = append(results, result)
			continue
		}
		if reconciled.AssetID != id {
			result.Error = newError(ErrPathConflict, "恢复后的资产记录不一致", map[string]any{"assetId": id, "restoredAssetId": reconciled.AssetID}).Error()
			results = append(results, result)
			continue
		}
		result.Status = "restored"
		results = append(results, result)
		m.queueThumbnail(session, id)
	}
	m.emitEvent("missing_assets_rechecked")
	return results, nil
}

// RetryAssetPreviews re-inspects media and retries thumbnail generation on the same asset records.
func (m *Manager) RetryAssetPreviews(ids []AssetID) ([]AssetMaintenanceResult, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	results := make([]AssetMaintenanceResult, 0, len(ids))
	operationID := newID()
	for _, id := range ids {
		result := AssetMaintenanceResult{AssetID: id, Status: "failed"}
		relative, _, availability, pathErr := session.store.assetPath(session.ctx, id)
		if pathErr != nil {
			result.Error = pathErr.Error()
			results = append(results, result)
			continue
		}
		if availability != "active" {
			result.Error = newError(ErrPathConflict, "only active assets can retry previews", map[string]any{"assetId": id}).Error()
			results = append(results, result)
			continue
		}
		reconciled, reconcileErr := m.reconcilePath(session.ctx, session, relative, reconcileSourceRetry, operationID, "")
		if reconcileErr != nil {
			result.Error = reconcileErr.Error()
			results = append(results, result)
			continue
		}
		if reconciled.Missing {
			result.Status = "missing"
			results = append(results, result)
			continue
		}
		if reconciled.AssetID != id {
			result.Error = newError(ErrPathConflict, "preview retry resolved to a different asset", map[string]any{"assetId": id, "resolvedAssetId": reconciled.AssetID}).Error()
			results = append(results, result)
			continue
		}
		if strings.EqualFold(filepath.Ext(relative), ".3fr") {
			// Explicit repair invalidates both derivatives, including pre-plugin caches.
			session.forgetAssetDerivatives(id)
		}
		status, previewErr := m.ensureThumbnail(session, id)
		if previewErr != nil {
			result.Error = previewErr.Error()
			results = append(results, result)
			continue
		}
		result.Status = status
		results = append(results, result)
	}
	m.emitEvent("asset_previews_retried")
	return results, nil
}

// RebuildThumbnails regenerates grid thumbnails. mode "missing" only requeues
// photo assets whose preview is not ready (leaving existing thumbnails intact);
// mode "all" deletes every thumbnail derivative and rebuilds the whole set from
// scratch. Regeneration runs in the background through the derivative scheduler,
// where visible assets are promoted ahead of the background warm-up via its
// priority queue. It returns the number of assets queued for regeneration.
func (m *Manager) RebuildThumbnails(mode string) (int64, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return 0, err
	}
	switch mode {
	case "all":
		_ = os.RemoveAll(internalPath(session.root, derivativeDirectory(derivativeThumbnail)))
		if _, err := session.store.resetThumbnails(session.ctx); err != nil {
			return 0, err
		}
	case "missing":
		// Keep existing thumbnails; only queue assets that still lack one.
	default:
		return 0, newError(ErrInvalidPath, "unknown thumbnail rebuild mode", nil)
	}
	candidates, err := session.store.pendingThumbnailAssets(session.ctx, mode == "missing")
	if err != nil {
		return 0, err
	}
	pending := candidates
	session.startWorker(func() {
		for _, candidate := range pending {
			if sessionClosed(session.done) || session.ctx.Err() != nil {
				return
			}
			if strings.EqualFold(candidate.Extension, ".3fr") {
				if source, err := session.store.derivativeSource(session.ctx, candidate.ID); err == nil {
					if _, err := m.reconcilePath(session.ctx, session, source.RelativePath, reconcileSourceRetry, newID(), ""); err == nil {
						session.forgetAssetDerivatives(candidate.ID)
						_, _ = m.ensureThumbnail(session, candidate.ID)
					}
				}
				continue
			}
			m.queueThumbnailCandidate(session, candidate)
		}
	})
	m.emitSessionEvent(session, "thumbnails_rebuilt")
	return int64(len(pending)), nil
}

// RemoveMissingAssets removes only stale index records. It never deletes a file from disk.
func (m *Manager) RemoveMissingAssets(ids []AssetID) ([]AssetMaintenanceResult, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	results := make([]AssetMaintenanceResult, 0, len(ids))
	for _, id := range ids {
		result := AssetMaintenanceResult{AssetID: id, Status: "failed"}
		relative, _, status, pathErr := session.store.assetPath(session.ctx, id)
		if pathErr != nil {
			result.Error = pathErr.Error()
			results = append(results, result)
			continue
		}
		if status != "missing" {
			result.Error = newError(ErrPathConflict, "仅失联资产可以执行此操作", map[string]any{"assetId": id}).Error()
			results = append(results, result)
			continue
		}
		target, resolveErr := resolveWithinRoot(session.root, relative)
		if resolveErr != nil {
			result.Error = resolveErr.Error()
			results = append(results, result)
			continue
		}
		if _, statErr := os.Stat(target); statErr == nil {
			result.Error = newError(ErrPathConflict, "原文件已经出现，请先重新检查", map[string]any{"path": relative}).Error()
			results = append(results, result)
			continue
		} else if !errors.Is(statErr, os.ErrNotExist) {
			result.Error = statErr.Error()
			results = append(results, result)
			continue
		}
		if removeErr := session.store.removeMissingAsset(session.ctx, id); removeErr != nil {
			result.Error = removeErr.Error()
			results = append(results, result)
			continue
		}
		session.forgetAssetDerivatives(id)
		result.Status = "removed"
		results = append(results, result)
	}
	m.emitEvent("missing_assets_removed")
	return results, nil
}
