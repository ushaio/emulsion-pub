package local_library

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"mo-gallery-desktop/media_capture"
)

// CaptureIdentity is cheap enough for a native menu callback: no DB/network IO.
func (m *Manager) CaptureIdentity() (LibrarySnapshot, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return LibrarySnapshot{}, err
	}
	session.mu.RLock()
	defer session.mu.RUnlock()
	if session.state == "closing" || sessionClosed(session.done) {
		return LibrarySnapshot{}, errors.New("资源库已关闭")
	}
	return LibrarySnapshot{SessionID: session.sessionID, LibraryID: session.manifest.LibraryID, RootPath: session.root, Name: session.manifest.Name, State: session.state}, nil
}

// ImportCapturedFile pins the exact live session for copy/reconcile/notes. Close
// signals done and waits for this worker before closing its DB. No network read
// holds this pin, and the current library is never reacquired after validation.
func (m *Manager) ImportCapturedFile(ctx context.Context, expected LibrarySnapshot, source, destination, name string, metadata media_capture.Source) (ImportResult, error) {
	result := ImportResult{Source: source, Status: "failed"}
	m.mu.RLock()
	session := m.current
	if session == nil || session.sessionID != expected.SessionID || session.manifest.LibraryID != expected.LibraryID || session.root != expected.RootPath {
		m.mu.RUnlock()
		return result, errors.New("目标资源库已切换或关闭，请重新采集")
	}
	session.mu.Lock()
	if sessionClosed(session.done) || session.state == "closing" || session.state == "suspended" || session.state == "repair_required" || session.state == "backing_up" || session.state == "restoring" {
		session.mu.Unlock()
		m.mu.RUnlock()
		return result, errors.New("目标资源库当前不可写")
	}
	session.workers.Add(1)
	session.mu.Unlock()
	m.mu.RUnlock()
	defer session.workers.Done()
	m.assetFileMutationMu.Lock()
	defer m.assetFileMutationMu.Unlock()
	if err := ctx.Err(); err != nil {
		return result, err
	}
	if sessionClosed(session.done) {
		return result, errors.New("目标资源库已关闭")
	}
	// resolveWithinRoot rejects traversal/symlinks; only the default inbox is created.
	target, err := resolveWithinRoot(session.root, destination)
	if err != nil {
		return result, err
	}
	if destination == "采集箱" {
		if err = os.MkdirAll(target, 0o755); err != nil {
			return result, err
		}
	}
	info, err := os.Stat(target)
	if err != nil || !info.IsDir() {
		return result, errors.New("目标资源库目录不存在")
	}
	path, duplicate, err := media_capture.Destination(target, name, metadata.SHA256)
	if err != nil {
		return result, err
	}
	if duplicate {
		result.Status = "duplicate"
		result.Destination = filepath.ToSlash(filepath.Join(destination, filepath.Base(path)))
		return result, nil
	}
	saveContext, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-session.done:
			cancel()
		case <-saveContext.Done():
		}
	}()
	result, err = m.importDownloadedFile(session, source, destination, filepath.Base(path), DownloadConflictRename, func(source, destination string) error {
		return media_capture.CopyExclusive(saveContext, source, destination)
	})
	if err != nil || result.Status != "imported" {
		return result, err
	}
	// Preserve the file on a late cancel: this item has already been committed.
	notes := strings.Join([]string{"来源：" + metadata.Title, metadata.PageURL, "采集时间：" + metadata.CapturedAt.Format(time.RFC3339), "SHA-256：" + metadata.SHA256}, "\n")
	if err = session.store.updateAssetMetadata(session.ctx, result.AssetID, strings.TrimSuffix(filepath.Base(path), filepath.Ext(path)), notes, 0, "", false); err != nil {
		return result, fmt.Errorf("素材已保存，但来源备注失败: %w", err)
	}
	m.emitSessionEvent(session, "asset_updated")
	return result, nil
}
