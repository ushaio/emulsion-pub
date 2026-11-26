package local_library

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Clip export runs ffmpeg with stream copy so a segment is cut losslessly in
// roughly the time it takes to read the source range. The application ships
// without ffmpeg: the managed copy installed on demand by the UI (see
// ffmpeg_install.go), a system ffmpeg on the PATH, and the MO_GALLERY_FFMPEG
// override are all accepted. When none is usable, export stays disabled and the
// library keeps working (playback and logical clips never need it).

// missingFFmpegMessage is shown when an export cannot start because the binary
// is gone. It deliberately names no location: the download entry lives wherever
// the user first saw it (player clip rail, details panel), and the renderer re-
// reads the ffmpeg status when this error lands so both entries come back.
const missingFFmpegMessage = "ffmpeg 不可用，请重新下载"

// ffmpegCandidates lists the ffmpeg binaries probed by ResolveFFmpeg, in
// priority order: the explicit MO_GALLERY_FFMPEG override (development and
// exotic setups), the copy the app installs on demand into the user config
// directory, then a binary that sits next to the sidecar executable (legacy
// bundled layout, still honoured so old installs keep working), and finally a
// system ffmpeg looked up on the PATH.
func ffmpegCandidates() []string {
	candidates := make([]string, 0, 2)
	if override := strings.TrimSpace(os.Getenv("MO_GALLERY_FFMPEG")); override != "" {
		candidates = append(candidates, override)
	}
	candidates = append(candidates, managedFFmpegPath())
	if exe, err := os.Executable(); err == nil {
		name := "emulsion-ffmpeg"
		if runtime.GOOS == "windows" {
			name = "emulsion-ffmpeg.exe"
		}
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), name))
	}
	return candidates
}

// probeFFmpeg runs `-version` and returns the version token (for example
// "N-129267-g9ec5cf1aac-20261124") when the binary actually works. A broken or
// blocked binary reports false so the caller can fall through to the next
// candidate.
func probeFFmpeg(binary string) (string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "-hide_banner", "-version")
	configureHiddenProcess(cmd)
	output, err := cmd.Output()
	if err != nil {
		return "", false
	}
	line, _, _ := strings.Cut(string(output), "\n")
	line = strings.TrimSpace(line)
	if line == "" {
		return "", true
	}
	if rest, ok := strings.CutPrefix(line, "ffmpeg version "); ok {
		if token, _, found := strings.Cut(rest, " "); found {
			return token, true
		}
		return rest, true
	}
	return line, true
}

var (
	ffmpegResolveMu       sync.Mutex
	ffmpegResolveGeneration uint64
	ffmpegResolveDone     bool
	ffmpegResolvedPath    string
	ffmpegResolvedVersion string
)

// ResolveFFmpegInfo returns the absolute path of a usable ffmpeg binary and its
// version token, or empty strings when there is none. The probe runs once and
// is cached; invalidateFFmpegResolution drops the cache after an on-demand
// install lands, so a running app picks the new binary up without a restart.
//
// A cached hit is re-checked against the filesystem: the managed binary lives in
// the user's app data and can be deleted between two calls (manual cleanup, a
// changed drive, another instance installing and removing it). Without the
// check the app would keep reporting "available" for a file that is gone, and
// the on-demand install would short circuit on that stale answer.
func ResolveFFmpegInfo() (string, string) {
	ffmpegResolveMu.Lock()
	cachedPath, cachedVersion := ffmpegResolvedPath, ffmpegResolvedVersion
	done, generation := ffmpegResolveDone, ffmpegResolveGeneration
	ffmpegResolveMu.Unlock()

	if done && (cachedPath == "" || ffmpegBinaryExists(cachedPath)) {
		return cachedPath, cachedVersion
	}
	if done {
		ffmpegResolveMu.Lock()
		if ffmpegResolveDone && ffmpegResolvedPath == cachedPath {
			ffmpegResolveDone = false
			ffmpegResolveGeneration++
			ffmpegResolvedPath, ffmpegResolvedVersion = "", ""
			generation = ffmpegResolveGeneration
		}
		ffmpegResolveMu.Unlock()
	}

	probedPath, probedVersion := probeFFmpegCandidates()

	ffmpegResolveMu.Lock()
	defer ffmpegResolveMu.Unlock()
	if !ffmpegResolveDone && generation == ffmpegResolveGeneration {
		ffmpegResolvedPath, ffmpegResolvedVersion, ffmpegResolveDone = probedPath, probedVersion, true
	}
	return ffmpegResolvedPath, ffmpegResolvedVersion
}

// ffmpegBinaryExists reports whether a previously resolved path still points at
// a file. Used to distrust a cached hit whose binary was removed underneath us.
func ffmpegBinaryExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func probeFFmpegCandidates() (string, string) {	candidates := ffmpegCandidates()
	if path, err := exec.LookPath("ffmpeg"); err == nil && path != "" {
		candidates = append(candidates, path)
	}
	for _, candidate := range candidates {
		version, ok := probeFFmpeg(candidate)
		if !ok {
			continue
		}
		if resolved, absErr := filepath.Abs(candidate); absErr == nil {
			return resolved, version
		}
		return candidate, version
	}
	return "", ""
}

// invalidateFFmpegResolution forces the next ResolveFFmpeg call to walk the
// candidate chain again. Called after a managed install completes.
func invalidateFFmpegResolution() {
	ffmpegResolveMu.Lock()
	ffmpegResolveGeneration++
	ffmpegResolveDone = false
	ffmpegResolvedPath, ffmpegResolvedVersion = "", ""
	ffmpegResolveMu.Unlock()
}

// ResolveFFmpeg returns the absolute path of a usable ffmpeg binary, or an
// empty string when none is.
func ResolveFFmpeg() string {
	path, _ := ResolveFFmpegInfo()
	return path
}

// DetectFFmpeg returns the absolute path of a usable ffmpeg binary, or an
// empty string when none is available.
func DetectFFmpeg() string {
	return ResolveFFmpeg()
}

var unsafeFileNamePattern = regexp.MustCompile("[<>:\"/\\\\|?*\\x00-\\x1f]")

func sanitizeFileSegment(value string) string {
	cleaned := unsafeFileNamePattern.ReplaceAllString(strings.TrimSpace(value), "_")
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	cleaned = strings.TrimLeft(cleaned, ".")
	if len(cleaned) > 120 {
		cleaned = cleaned[:120]
	}
	return strings.TrimSpace(cleaned)
}

func formatSeconds(ms int64) string {
	return strconv.FormatFloat(float64(ms)/1000, 'f', 3, 64)
}

// PrepareClipExport resolves a clip for export: it validates the source asset
// and returns a suggested destination file name. The app layer uses this
// before showing the save dialog.
func (m *Manager) PrepareClipExport(clipID AssetID) (ClipExportPlan, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return ClipExportPlan{}, err
	}
	clip, err := session.store.assetClipByID(session.ctx, clipID)
	if err != nil {
		return ClipExportPlan{}, err
	}
	asset, err := session.store.clipAssetRow(session.ctx, clip.AssetID)
	if err != nil {
		return ClipExportPlan{}, err
	}
	if !isTimedMediaKind(asset.Category) {
		return ClipExportPlan{}, newError(ErrClipInvalid, "仅视频/音频片段支持导出", map[string]any{"assetId": clip.AssetID, "category": asset.Category})
	}
	if asset.Availability != "active" {
		return ClipExportPlan{}, newError(ErrAssetNotFound, "源资产当前不可用", map[string]any{"assetId": clip.AssetID})
	}
	if _, resolveErr := resolveWithinRoot(session.root, asset.Relative); resolveErr != nil {
		return ClipExportPlan{}, resolveErr
	}
	name := sanitizeFileSegment(clip.Title)
	if name == "" {
		base := strings.TrimSuffix(asset.Relative, filepath.Ext(asset.Relative))
		name = sanitizeFileSegment(filepath.Base(base))
		if name == "" {
			name = "clip"
		}
		name = fmt.Sprintf("%s_%s-%s", name, formatSeconds(clip.StartMS), formatSeconds(clip.EndMS))
	}
	return ClipExportPlan{
		ClipID:          clipID,
		AssetID:         clip.AssetID,
		SuggestedName:   name + asset.Extension,
		SourceExtension: asset.Extension,
		DurationMS:      clip.EndMS - clip.StartMS,
	}, nil
}

// ExportClipToPath cuts the clip into a real file next to nothing more than a
// save-dialog choice. progress is called from the export goroutine with
// started/progress/completed/failed states; it must be safe to call from any
// goroutine.
func (m *Manager) ExportClipToPath(clipID AssetID, destination string, progress func(ClipExportProgress)) error {
	ffmpeg := DetectFFmpeg()
	if ffmpeg == "" {
		if progress != nil {
			progress(ClipExportProgress{ClipID: clipID, State: "failed", Error: missingFFmpegMessage})
		}
		return newError(ErrFFmpegUnavailable, missingFFmpegMessage, nil)
	}
	session, err := m.requireAvailableSession()
	if err != nil {
		return err
	}
	clip, err := session.store.assetClipByID(session.ctx, clipID)
	if err != nil {
		return err
	}
	asset, err := session.store.clipAssetRow(session.ctx, clip.AssetID)
	if err != nil {
		return err
	}
	if !isTimedMediaKind(asset.Category) || asset.Availability != "active" {
		return newError(ErrAssetNotFound, "源资产当前不可用", map[string]any{"assetId": clip.AssetID})
	}
	source, err := resolveWithinRoot(session.root, asset.Relative)
	if err != nil {
		return err
	}
	if filepath.Ext(destination) == "" {
		destination += asset.Extension
	}
	if progress != nil {
		progress(ClipExportProgress{ClipID: clipID, State: "started"})
	}
	if err := runFFmpegClipExport(session.ctx, ffmpeg, source, destination, clip, progress); err != nil {
		_ = os.Remove(destination)
		if progress != nil {
			progress(ClipExportProgress{ClipID: clipID, State: "failed", Error: boundedError(err.Error())})
		}
		return err
	}
	if progress != nil {
		progress(ClipExportProgress{ClipID: clipID, State: "completed", OutputPath: destination})
	}
	m.emitEvent("asset_clips_updated")
	return nil
}

// runFFmpegClipExport streams the [start, end) range with stream copy. -ss
// before -input seeks by keyframe, which keeps the cut lossless and fast at
// the cost of snapping to the previous keyframe (typically under half a
// second). -progress pipe:1 emits machine-readable progress on stdout.
func runFFmpegClipExport(ctx context.Context, ffmpeg, source, destination string, clip AssetClipDTO, progress func(ClipExportProgress)) error {
	durationMS := clip.EndMS - clip.StartMS
	args := []string{
		"-y", "-hide_banner", "-loglevel", "error", "-nostats",
		"-progress", "pipe:1",
		"-ss", formatSeconds(clip.StartMS),
		"-i", source,
		"-t", formatSeconds(durationMS),
		"-c", "copy",
		destination,
	}
	cmd := exec.CommandContext(ctx, ffmpeg, args...)
	configureHiddenProcess(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		// 解析成功到真正 fork 之间文件可能已经被删掉（手动清理、杀软、另一个实例）。
		// 这种失败必须归成「ffmpeg 不可用」而不是裸的 fork/exec 报错，前端才会把
		// 重新下载的入口亮出来。
		if !ffmpegBinaryExists(ffmpeg) {
			invalidateFFmpegResolution()
			return newError(ErrFFmpegUnavailable, missingFFmpegMessage, nil)
		}
		return err
	}
	// out_time_ms is microseconds despite its name (a long-standing ffmpeg
	// quirk); dividing by 1000 yields milliseconds.
	lastPercent := -1
	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		value, ok := strings.CutPrefix(line, "out_time_ms=")
		if !ok || progress == nil || durationMS <= 0 {
			continue
		}
		microseconds, parseErr := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
		if parseErr != nil || microseconds < 0 {
			continue
		}
		percent := int(microseconds / 1000 * 100 / durationMS)
		if percent > 100 {
			percent = 100
		}
		if percent > lastPercent {
			lastPercent = percent
			progress(ClipExportProgress{ClipID: clip.ID, State: "progress", Percent: percent})
		}
	}
	return cmd.Wait()
}

// ErrExportCancelled reports a user-cancelled save dialog upstream.
var ErrExportCancelled = errors.New("clip export cancelled")
