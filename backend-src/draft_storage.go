package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/db"
)

// 文章草稿的六个老接口保持不变：前端已经按这套契约在跑。
// 但存储已经换成「一篇文章一个文件夹」，drafts.db 退化成索引与素材关联表，
// 详见 db/drafts_workspace.go 的说明。

func (a *App) ListLocalDrafts() ([]string, error) { return db.ListLocalDrafts() }

func (a *App) GetLocalDraft(key string) (string, error) { return db.GetLocalDraft(key) }

func (a *App) SaveLocalDraft(key, data string) error { return db.SaveLocalDraft(key, data) }

func (a *App) MarkLocalDraftSynced(key string, expectedSavedAt int64) error {
	return db.MarkLocalDraftSynced(key, expectedSavedAt)
}

func (a *App) RekeyLocalDraft(oldKey, newKey, documentID string) error {
	return db.RekeyLocalDraft(oldKey, newKey, documentID)
}

func (a *App) DeleteLocalDraft(key string) error { return db.DeleteLocalDraft(key) }

// ─── 文章素材（本地文件）──────────────────────────────

// PutDraftAsset 把一条本地素材的字节写进文章文件夹，返回落盘后的文件名。
//
// 只在素材进入文章时调用一次：之后草稿里只保留这个文件名的指针，
// 预览与上传都通过 /__articles/<key>/<name> 读真实文件，不再来回搬 base64。
func (a *App) PutDraftAsset(key, entryID, fileName, dataURL string) (string, error) {
	mimeType, data, err := decodeDraftAssetDataURL(dataURL)
	if err != nil {
		return "", err
	}
	return db.PutDraftAsset(key, entryID, fileName, mimeType, data)
}

// DeleteDraftAsset 删掉文章文件夹里的一条素材（用户从正文里移除时调用）。
func (a *App) DeleteDraftAsset(key, localName string) error {
	return db.DeleteDraftAsset(key, localName)
}

// ListDraftLinks 返回一篇文章的素材关联（资源库 / 本地文件 / 云端 / 站外）。
func (a *App) ListDraftLinks(key string) ([]db.DraftLink, error) {
	return db.ListDraftLinks(key)
}

// SetDraftAssetCloudLink 记下某个素材条目对应的云端照片 ID。
func (a *App) SetDraftAssetCloudLink(key, entryID, cloudPhotoID string) error {
	return db.SetDraftAssetCloudLink(key, entryID, cloudPhotoID)
}

// ─── 文章工作区 ───────────────────────────────────────

// GetArticleWorkspaceDir 返回当前文章工作区（一篇文章一个文件夹的地方）。
func (a *App) GetArticleWorkspaceDir() string { return db.DraftsWorkspaceDir() }

// GetDefaultArticleWorkspaceDir 返回未配置时的默认工作区，供设置页展示。
func (a *App) GetDefaultArticleWorkspaceDir() string { return config.DefaultArticleWorkspaceDir() }

// SetArticleWorkspaceDir 切换文章工作区：先把已有文章搬到新目录，再落配置。
//
// 配置写不进去就把文章搬回原处：否则下次启动会按旧路径找工作区，而文件已经
// 在新目录里 —— 配置与文件必须同进同退。指向默认位置时把配置清空，让目录
// 继续跟着配置目录走。
func (a *App) SetArticleWorkspaceDir(dir string) error {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		dir = config.DefaultArticleWorkspaceDir()
	}
	// 必须是绝对路径：相对路径按进程当前目录解析，换一次启动目录就找不到文章了。
	if !filepath.IsAbs(dir) {
		return fmt.Errorf("文章存放位置必须是绝对路径: %s", dir)
	}
	previous := db.DraftsWorkspaceDir()
	if err := db.SetDraftsWorkspaceDir(dir); err != nil {
		return err
	}
	value := filepath.Clean(dir)
	if strings.EqualFold(value, filepath.Clean(config.DefaultArticleWorkspaceDir())) {
		value = ""
	}
	previousPath := a.cfg.Articles.WorkspacePath
	a.cfg.Articles.WorkspacePath = value
	if err := a.cfg.Save(""); err != nil {
		a.cfg.Articles.WorkspacePath = previousPath
		if strings.TrimSpace(previous) == "" {
			return fmt.Errorf("保存配置失败: %w", err)
		}
		if rollbackErr := db.SetDraftsWorkspaceDir(previous); rollbackErr != nil {
			return fmt.Errorf("保存配置失败: %w（文章搬回 %s 也失败: %v）", err, previous, rollbackErr)
		}
		return fmt.Errorf("保存配置失败: %w", err)
	}
	return nil
}

// OpenArticleWorkspace 在系统文件管理器里打开文章工作区。
func (a *App) OpenArticleWorkspace() error {
	return openInFileManager(db.DraftsWorkspaceDir(), "")
}

// OpenArticleFolder 在文件管理器里定位一篇文章的文件夹。
func (a *App) OpenArticleFolder(key string) error {
	dir := db.ArticleDir(key)
	if dir == "" {
		return errors.New("文章文件夹不存在")
	}
	return openInFileManager(dir, db.ArticleMetaPath(key))
}

// GetArticleFolderPath 返回一篇文章在磁盘上的文件夹绝对路径（不存在时返回空串）。
//
// 悬浮球要「带上当前文章」交给 AI：正文本来就是文件夹里的 content/milkdown.md，
// 配图在 assets/ 里，AI 只要拿到文件夹路径就能自己读，不必把正文再抄一遍。
func (a *App) GetArticleFolderPath(key string) string { return db.ArticleDir(key) }

// SelectArticleWorkspaceDir 打开系统目录选择器，返回用户选中的文章工作区目录。
func (a *App) SelectArticleWorkspaceDir() (string, error) {
	return a.openFileDialog(&application.OpenFileDialogOptions{
		Title:                "选择文章工作区",
		CanChooseDirectories: true,
		CanChooseFiles:       false,
	}).PromptForSingleSelection()
}

func openInFileManager(dir, selectPath string) error {
	switch runtime.GOOS {
	case "windows":
		if selectPath != "" {
			return exec.Command("explorer.exe", "/select,"+selectPath).Start()
		}
		return exec.Command("explorer", dir).Start()
	case "darwin":
		if selectPath != "" {
			return exec.Command("open", "-R", selectPath).Start()
		}
		return exec.Command("open", dir).Start()
	default:
		return exec.Command("xdg-open", dir).Start()
	}
}

// decodeDraftAssetDataURL 解析 data:<mime>;base64,<payload> 形式的素材字节。
func decodeDraftAssetDataURL(dataURL string) (string, []byte, error) {
	const dataPrefix = "data:"
	if !strings.HasPrefix(dataURL, dataPrefix) {
		return "", nil, errors.New("文章素材必须是 data URL")
	}
	separator := strings.IndexByte(dataURL, ',')
	if separator < 0 {
		return "", nil, errors.New("文章素材 data URL 格式无效")
	}
	header := dataURL[len(dataPrefix):separator]
	if !strings.HasSuffix(header, ";base64") {
		return "", nil, errors.New("文章素材 data URL 必须使用 base64 编码")
	}
	mimeType := strings.TrimSpace(strings.TrimSuffix(header, ";base64"))
	if mimeType == "" {
		return "", nil, errors.New("文章素材缺少 MIME 类型")
	}
	data, err := base64.StdEncoding.DecodeString(dataURL[separator+1:])
	if err != nil {
		return "", nil, fmt.Errorf("解码文章素材失败: %w", err)
	}
	if len(data) == 0 {
		return "", nil, errors.New("文章素材内容为空")
	}
	return mimeType, data, nil
}
