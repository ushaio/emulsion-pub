package main

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"mo-gallery-desktop/services/editorai"
)

// xhsPrepareImages 在开窗口前准备全部图片：文章素材直接取原文件，HTTP(S) 图片
// 复用已有下载器暂存到文章工作区 .tmp。前 18 张内任一图片失败都中止，不静默发残缺笔记。
func xhsPrepareImages(ctx context.Context, sources []string, workspace string) (files []string, skipped int, cleanup func(), err error) {
	var tempDir string
	cleanup = func() {
		if tempDir != "" {
			_ = os.RemoveAll(tempDir)
		}
	}
	defer func() {
		if err != nil {
			cleanup()
		}
	}()
	seen := make(map[string]bool)
	for index, raw := range sources {
		source := strings.TrimSpace(raw)
		if source == "" || seen[source] {
			continue
		}
		seen[source] = true
		if len(files) >= xhsImageLimit {
			skipped++
			continue
		}
		if err = ctx.Err(); err != nil {
			return
		}
		if _, _, local := xhsArticleAssetRef(source); local {
			path, ok := xhsLocalImagePath(source)
			if !ok {
				err = fmt.Errorf("第 %d 张图片的本地素材不存在，请重新添加后再试", index+1)
				return
			}
			files = append(files, path)
			continue
		}
		parsed, parseErr := url.Parse(source)
		if parseErr != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
			err = fmt.Errorf("第 %d 张图片不是可读取的文章素材或 HTTP(S) 图片，请重新添加后再试", index+1)
			return
		}
		imageCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		data, mimeType, downloadErr := editorai.DownloadImageContext(imageCtx, source)
		cancel()
		if downloadErr != nil {
			err = fmt.Errorf("准备第 %d 张图片失败：%w", index+1, downloadErr)
			return
		}
		if tempDir == "" {
			if !filepath.IsAbs(workspace) {
				err = errors.New("文章工作区尚未就绪，无法准备发布图片")
				return
			}
			root, rootErr := filepath.EvalSymlinks(workspace)
			if rootErr != nil {
				err = fmt.Errorf("读取文章工作区失败：%w", rootErr)
				return
			}
			tempRoot := filepath.Join(root, ".tmp")
			if err = os.MkdirAll(tempRoot, 0700); err != nil {
				return
			}
			resolved, resolveErr := filepath.EvalSymlinks(tempRoot)
			if resolveErr != nil || !strings.EqualFold(filepath.Clean(resolved), filepath.Clean(tempRoot)) {
				err = errors.New("文章工作区 .tmp 不能指向工作区外的目录")
				return
			}
			// MkdirTemp 返回上述已核对目录内的新绝对路径；cleanup 只清理本次创建的目录。
			if tempDir, err = os.MkdirTemp(tempRoot, "xhs-images-"); err != nil {
				return
			}
		}
		path := filepath.Join(tempDir, fmt.Sprintf("%02d%s", len(files)+1, editorai.ExtensionForMime(mimeType)))
		if err = os.WriteFile(path, data, 0600); err != nil {
			return
		}
		files = append(files, path)
	}
	if len(files) == 0 {
		err = errors.New("这篇草稿没有图片：小红书图文笔记至少要一张图，请添加图片后再试")
	}
	return
}
