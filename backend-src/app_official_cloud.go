package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"mo-gallery-desktop/config"
	local_library "mo-gallery-desktop/local_library"
	"mo-gallery-desktop/services/official"
)

// Read base URL and credentials atomically. Login, logout and settings changes
// use the same lock, so an old token cannot be paired with a new server.
func (a *App) officialCloudSession() official.OfficialCloudSession {
	a.officialMu.Lock()
	defer a.officialMu.Unlock()
	token := strings.TrimSpace(a.officialTokenMem)
	if token == "" && a.cfg.Official.Token != "" {
		if decrypted, err := config.DecryptPassword(a.cfg.Official.Token); err == nil {
			token = strings.TrimSpace(decrypted)
			a.officialTokenMem = token
		}
	}
	return official.OfficialCloudSession{BaseURL: a.cfg.Official.BaseURL, Token: token}
}

func (a *App) downloadMOCloudFile(taskID, imageID, scope, tempDir string) (string, *official.OfficialCloudImage, *official.OfficialCloudClient, error) {
	client, err := official.NewOfficialCloudClient(a.officialCloudSession, scope)
	if err != nil {
		return "", nil, nil, err
	}
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	a.emitDownloadProgress(taskID, "fetching", 0, "", imageID, "", 0)
	image, err := client.Image(ctx, imageID)
	if err != nil {
		return "", nil, nil, err
	}
	// Treat server filenames as names, never paths, including Windows separators.
	image.FileName = filepath.Base(strings.ReplaceAll(image.FileName, string(rune(92)), "/"))
	image.FileName = strings.Trim(strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(":*?<>|"+string(rune(34)), r) {
			return '_'
		}
		return r
	}, image.FileName), " .")
	if image.FileName == "." || image.FileName == "" || image.FileName == "/" {
		image.FileName = image.ID
	}
	temp, err := os.CreateTemp(tempDir, ".mo-cloud-*"+filepath.Ext(image.FileName))
	if err != nil {
		return "", nil, nil, err
	}
	err = client.CopyContent(ctx, imageID, temp, func(done, total int64) {
		percent := 0
		if total > 0 {
			percent = int(done * 80 / total)
		}
		a.emitDownloadProgressBytes(taskID, "downloading", percent, "", imageID, image.FileName, image.Size, done, total)
	})
	closeErr := temp.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(temp.Name())
		return "", nil, nil, err
	}
	return temp.Name(), image, client, nil
}

// MO downloads use the official session independently of the self-hosted site.
func (a *App) DownloadMOCloudPhotoToFolder(taskID, imageID, scope, targetDir string) (string, error) {
	targetDir = filepath.Clean(strings.TrimSpace(targetDir))
	if targetDir == "." || targetDir == "" {
		return "", errors.New("目标目录无效")
	}
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return "", err
	}
	temp, image, client, err := a.downloadMOCloudFile(taskID, imageID, scope, targetDir)
	if err != nil {
		return "", err
	}
	defer os.Remove(temp)
	if !client.StillCurrent() {
		return "", errors.New("MO云 会话已变更")
	}
	// Reserve the final name exclusively; never overwrite an existing file.
	target := filepath.Join(targetDir, image.FileName)
	for {
		out, openErr := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if os.IsExist(openErr) {
			target = nextAvailableDownloadPath(targetDir, image.FileName)
			continue
		}
		if openErr != nil {
			return "", openErr
		}
		_ = out.Close()
		if err = os.Rename(temp, target); err != nil {
			os.Remove(target)
			return "", err
		}
		break
	}
	a.emitDownloadProgress(taskID, "completed", 100, "", imageID, image.FileName, image.Size)
	return target, nil
}

func (a *App) DownloadMOCloudPhotoToLocalLibrary(taskID, imageID, scope, destination, libraryPath, conflictPolicy string) ([]local_library.ImportResult, error) {
	if a.LocalLibrary == nil {
		return nil, errors.New("本地资源库未初始化")
	}
	temp, image, client, err := a.downloadMOCloudFile(taskID, imageID, scope, "")
	if err != nil {
		return nil, err
	}
	defer os.Remove(temp)
	a.localDownloadMu.Lock()
	defer a.localDownloadMu.Unlock()
	if !client.StillCurrent() {
		return nil, errors.New("MO云 会话已变更")
	}
	if libraryPath != "" {
		if snapshot, err := a.LocalLibrary.Snapshot(); err != nil || !strings.EqualFold(snapshot.RootPath, libraryPath) {
			if _, err := a.LocalLibrary.Open(libraryPath); err != nil {
				return nil, err
			}
		}
	}
	a.emitDownloadProgress(taskID, "importing", 85, "", imageID, image.FileName, image.Size)
	result, err := a.LocalLibrary.ImportDownloadedFile(temp, destination, image.FileName, conflictPolicy)
	if err != nil {
		return []local_library.ImportResult{result}, err
	}
	// MO records must not enter the self-hosted site's cloud-link projection.
	a.emitDownloadProgress(taskID, "completed", 100, "", imageID, image.FileName, image.Size)
	return []local_library.ImportResult{result}, nil
}
