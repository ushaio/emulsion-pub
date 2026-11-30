package local_library

// 应用不随包携带 ffmpeg：安装包里没有它，仓库里也没有。渲染层在缺 ffmpeg 时把
// 提示文字做成可点击的入口，点一下走这里的按需下载——下载一次装进用户配置目录
// （<config>/runtimes/ffmpeg/emulsion-ffmpeg），之后 ResolveFFmpeg 直接命中，重启与否都能用。
//
// 只有 Windows/amd64 有可直接下载的静态构建（BtbN 的 LGPL 版本，约 170MB 压缩包）。
// 其它平台返回 Installable=false 并给出手动安装指引——macOS 的包直接 brew 装出来的
// ffmpeg 从 Finder 启动的进程看不到（PATH 不含 /opt/homebrew/bin），必须靠
// MO_GALLERY_FFMPEG 指过去或者放到托管目录里。

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
)

// ffmpegDownloadSource 返回当前平台可自动下载的静态构建地址；空字符串表示没有。
func ffmpegDownloadSource() string {
	if runtime.GOOS == "windows" && runtime.GOARCH == "amd64" {
		return "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-lgpl.zip"
	}
	return ""
}

// ffmpegManagedDir 是应用自己管理 ffmpeg 的目录，与配置、日志同属一个应用数据根。
func ffmpegManagedDir() string {
	return filepath.Join(config.Paths().Runtimes, "ffmpeg")
}

// managedFFmpegPath 是托管 ffmpeg 的最终落点，命名与随 app 可执行文件探针保持
// 一致，避免和历史布局产生第二套名字。
func managedFFmpegPath() string {
	name := "emulsion-ffmpeg"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return filepath.Join(ffmpegManagedDir(), name)
}

// FFmpegUnavailableError builds the standard "no usable ffmpeg" error. Exported
// so the app layer can reject an export before it opens a save dialog and still
// hand the renderer the FFMPEG_UNAVAILABLE code it keys the download entry on.
func FFmpegUnavailableError(message string) error {
	if message == "" {
		message = "ffmpeg 不可用，请重新下载"
	}
	return newError(ErrFFmpegUnavailable, message, nil)
}

// FFmpegStatus 是前端展示「有没有 ffmpeg / 下载到哪一步」的唯一快照。
type FFmpegStatus struct {
	Available     bool   `json:"available"`
	Path          string `json:"path,omitempty"`
	Version       string `json:"version,omitempty"`
	Installable   bool   `json:"installable"`
	State         string `json:"state"` // idle | downloading | extracting | verifying | installed | failed
	ReceivedBytes int64  `json:"receivedBytes,omitempty"`
	TotalBytes    int64  `json:"totalBytes,omitempty"`
	Error         string `json:"error,omitempty"`
	Hint          string `json:"hint,omitempty"`
}

// ffmpegInstall 记录唯一一次进行中的安装。active 兼作并发闸门：重复点击只返回
// 当前进度，不会并行下载第二个包。
var ffmpegInstall struct {
	mu       sync.Mutex
	active   bool
	state    string
	received int64
	total    int64
	err      string
}

func ffmpegInstallSnapshot() (active bool, state string, received, total int64, errText string) {
	ffmpegInstall.mu.Lock()
	defer ffmpegInstall.mu.Unlock()
	state = ffmpegInstall.state
	if state == "" {
		state = "idle"
	}
	return ffmpegInstall.active, state, ffmpegInstall.received, ffmpegInstall.total, ffmpegInstall.err
}

func ffmpegInstallSetState(state string, received, total int64) {
	ffmpegInstall.mu.Lock()
	defer ffmpegInstall.mu.Unlock()
	ffmpegInstall.state = state
	if received >= 0 {
		ffmpegInstall.received = received
	}
	if total > 0 {
		ffmpegInstall.total = total
	}
}

// FFmpegStatusSnapshot 汇总探测结果与安装进度。前端在缺 ffmpeg 时轮询它。
func FFmpegStatusSnapshot() FFmpegStatus {
	resolvedPath, version := ResolveFFmpegInfo()
	active, state, received, total, errText := ffmpegInstallSnapshot()
	source := ffmpegDownloadSource()
	status := FFmpegStatus{
		Available:     resolvedPath != "",
		Path:          resolvedPath,
		Version:       version,
		Installable:   source != "",
		State:         state,
		ReceivedBytes: received,
		TotalBytes:    total,
		Error:         errText,
	}
	if !status.Installable && !status.Available && !active {
		status.Hint = manualFFmpegHint()
	}
	return status
}

func manualFFmpegHint() string {
	return fmt.Sprintf("当前平台没有可自动下载的 ffmpeg。请自行安装后放到 %s，或设置 MO_GALLERY_FFMPEG 指向它。", managedFFmpegPath())
}

// StartFFmpegInstall 启动一次后台下载并立即返回当前快照。已经有可用 ffmpeg、
// 或已有下载在跑时都直接返回现状，重复点击是安全的。
func StartFFmpegInstall() (FFmpegStatus, error) {
	source := ffmpegDownloadSource()
	if source == "" {
		return FFmpegStatusSnapshot(), newError(ErrFFmpegUnavailable, "当前平台没有可自动下载的 ffmpeg 构建", nil)
	}
	if ResolveFFmpeg() != "" {
		return FFmpegStatusSnapshot(), nil
	}

	ffmpegInstall.mu.Lock()
	if ffmpegInstall.active {
		ffmpegInstall.mu.Unlock()
		return FFmpegStatusSnapshot(), nil
	}
	ffmpegInstall.active = true
	ffmpegInstall.state = "downloading"
	ffmpegInstall.received = 0
	ffmpegInstall.total = 0
	ffmpegInstall.err = ""
	ffmpegInstall.mu.Unlock()

	go func() {
		err := downloadAndInstallManagedFFmpeg(source)
		ffmpegInstall.mu.Lock()
		ffmpegInstall.active = false
		if err != nil {
			ffmpegInstall.state = "failed"
			ffmpegInstall.err = boundedError(err.Error())
		} else {
			ffmpegInstall.state = "installed"
			ffmpegInstall.err = ""
		}
		ffmpegInstall.mu.Unlock()
	}()
	return FFmpegStatusSnapshot(), nil
}

func downloadAndInstallManagedFFmpeg(source string) error {
	target := managedFFmpegPath()
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return fmt.Errorf("创建 ffmpeg 目录失败：%w", err)
	}
	// 上一次被强行关掉时留下的工作目录：只清够旧的，避免误删另一个进程正在下的包。
	sweepStaleFFmpegWorkDirs()

	workDir, err := os.MkdirTemp("", "emulsion-ffmpeg-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(workDir)

	archivePath := filepath.Join(workDir, "ffmpeg.zip")
	if err := downloadFFmpegArchive(source, archivePath); err != nil {
		return err
	}

	// 直接解到托管目录的 .staging，省掉「临时目录再复制一遍 132MB」；rename 同卷
	// 是瞬时的，所以要么看到完整的新二进制，要么仍是被删掉的旧文件。
	staging := target + ".staging"
	_ = os.Remove(staging)
	ffmpegInstallSetState("extracting", -1, 0)
	if err := extractFFmpegBinary(archivePath, staging); err != nil {
		_ = os.Remove(staging)
		return err
	}

	ffmpegInstallSetState("verifying", -1, 0)
	if _, ok := probeFFmpeg(staging); !ok {
		_ = os.Remove(staging)
		return errors.New("下载的 ffmpeg 无法运行（-version 没有正常返回）")
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(staging, 0o755)
	}

	_ = os.Remove(target)
	if err := os.Rename(staging, target); err != nil {
		_ = os.Remove(staging)
		return fmt.Errorf("安装 ffmpeg 失败：%w", err)
	}
	invalidateFFmpegResolution()
	return nil
}

// downloadFFmpegArchive 把压缩包拉到本地，并把进度回写到共享状态。整包约 170MB，
// 用 30 分钟的总超时兜住挂住的连接；进度最多每 200ms 刷新一次，避免前端轮询
// 拿到高频抖动。
func downloadFFmpegArchive(source, destination string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		return err
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return fmt.Errorf("下载 ffmpeg 失败：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("下载 ffmpeg 失败：HTTP %d", response.StatusCode)
	}

	total := response.ContentLength
	ffmpegInstallSetState("downloading", 0, total)

	file, err := os.Create(destination)
	if err != nil {
		return err
	}
	writer := &ffmpegProgressWriter{file: file}
	if _, err := io.Copy(writer, response.Body); err != nil {
		file.Close()
		return fmt.Errorf("下载 ffmpeg 失败：%w", err)
	}
	if err := file.Close(); err != nil {
		return err
	}
	ffmpegInstallSetState("downloading", writer.received, total)
	return nil
}

type ffmpegProgressWriter struct {
	file     *os.File
	received int64
	lastAt   time.Time
}

func (w *ffmpegProgressWriter) Write(chunk []byte) (int, error) {
	written, err := w.file.Write(chunk)
	w.received += int64(written)
	if now := time.Now(); now.Sub(w.lastAt) >= 200*time.Millisecond {
		w.lastAt = now
		ffmpegInstallSetState("downloading", w.received, 0)
	}
	return written, err
}

// extractFFmpegBinary 只取压缩包里 bin/ 下那一个 ffmpeg：BtbN 的包里还有 ffplay
// 与 ffprobe，解全量等于白占一两百 MB 磁盘与时间。直接写到 destination，调用方
// 传的是托管目录下的 .staging，校验通过后才 rename 成正式文件名。
func extractFFmpegBinary(archivePath, destination string) error {
	reader, err := zip.OpenReader(archivePath)
	if err != nil {
		return fmt.Errorf("打开 ffmpeg 压缩包失败：%w", err)
	}
	defer reader.Close()

	name := "ffmpeg"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	for _, entry := range reader.File {
		if entry.FileInfo().IsDir() || !strings.EqualFold(path.Base(entry.Name), name) {
			continue
		}
		if !strings.EqualFold(path.Base(path.Dir(entry.Name)), "bin") {
			continue
		}
		if entry.UncompressedSize64 > 512<<20 {
			return errors.New("压缩包里的 ffmpeg 体积异常")
		}
		source, err := entry.Open()
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
			source.Close()
			return err
		}
		output, err := os.Create(destination)
		if err != nil {
			source.Close()
			return err
		}
		if _, err := io.Copy(output, source); err != nil {
			output.Close()
			source.Close()
			return err
		}
		output.Close()
		source.Close()
		return nil
	}
	return errors.New("压缩包里没有 bin/ffmpeg 可执行文件")
}

// sweepStaleFFmpegWorkDirs 清掉被中断的下载留下的工作目录。只有够旧的才动：
// 另一个应用实例可能正在往同一个前缀的目录里写包，而运行中的目录 mtime 会
// 随着下载推进不断刷新。
func sweepStaleFFmpegWorkDirs() {
	entries, err := os.ReadDir(os.TempDir())
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "emulsion-ffmpeg-") {
			continue
		}
		info, err := entry.Info()
		if err != nil || time.Since(info.ModTime()) < 6*time.Hour {
			continue
		}
		_ = os.RemoveAll(filepath.Join(os.TempDir(), entry.Name()))
	}
}
