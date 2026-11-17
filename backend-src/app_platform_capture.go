package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"mo-gallery-desktop/config"
	"mo-gallery-desktop/local_library"
	"mo-gallery-desktop/media_capture"
	"mo-gallery-desktop/platformweb"
)

type PlatformCaptureSelection struct {
	TargetID    string `json:"targetId"`
	Destination string `json:"destination"`
	Title       string `json:"title"`
	Kind        string `json:"kind"`
	LibraryName string `json:"libraryName"`
}
type PlatformCaptureInput struct {
	TargetID       string `json:"targetId"`
	RelativeFolder string `json:"relativeFolder"`
}
type PlatformCaptureTask struct {
	ID          string `json:"id"`
	Revision    uint64 `json:"revision"`
	State       string `json:"state"`
	Title       string `json:"title"`
	Kind        string `json:"kind"`
	Destination string `json:"destination"`
	Bytes       int64  `json:"bytes"`
	Path        string `json:"path"`
	Error       string `json:"error"`
}
type PlatformCaptureState struct {
	Enabled bool                       `json:"enabled"`
	Pending []PlatformCaptureSelection `json:"pending"`
	Tasks   []PlatformCaptureTask      `json:"tasks"`
}
type platformCapturePending struct {
	public  PlatformCaptureSelection
	target  platformweb.MediaTarget
	library local_library.LibrarySnapshot
}
type platformCaptureJob struct {
	public PlatformCaptureTask
	cancel context.CancelFunc
}
type platformCaptureRuntime struct {
	mu        sync.Mutex
	pending   map[string]platformCapturePending
	jobs      map[string]*platformCaptureJob
	semaphore chan struct{}
	workers   sync.WaitGroup
	closing   bool
}

var platformCaptureInit sync.Mutex

func (a *App) captureRuntime() *platformCaptureRuntime {
	platformCaptureInit.Lock()
	defer platformCaptureInit.Unlock()
	if a.platformCapture == nil {
		a.platformCapture = &platformCaptureRuntime{pending: map[string]platformCapturePending{}, jobs: map[string]*platformCaptureJob{}, semaphore: make(chan struct{}, 2)}
	}
	return a.platformCapture
}

func (a *App) configurePlatformCapture() {
	platformweb.SetCaptureEvents(func(target platformweb.MediaTarget, destination string) {
		runtime := a.captureRuntime()
		pending := platformCapturePending{target: target, public: PlatformCaptureSelection{TargetID: target.ID, Destination: destination, Title: target.Title, Kind: target.Kind}}
		if destination != "folder" {
			if a.LocalLibrary == nil {
				return
			}
			identity, err := a.LocalLibrary.CaptureIdentity()
			if err != nil {
				return
			}
			pending.library = identity
			pending.public.LibraryName = identity.Name
		}
		runtime.mu.Lock()
		for id, p := range runtime.pending {
			if time.Now().After(p.target.Expires) {
				delete(runtime.pending, id)
			}
		}
		runtime.pending[target.ID] = pending
		runtime.mu.Unlock()
		a.emitEvent("platform-web:capture-selected", pending.public)
	}, func() bool {
		if a.LocalLibrary == nil {
			return false
		}
		_, err := a.LocalLibrary.CaptureIdentity()
		return err == nil
	})
}

func (a *App) SetPlatformCaptureEnabled(enabled bool, language string) error {
	// Electron sidecar 模式：没有 Wails 运行时（a.wails == nil，application.InvokeSync 会解引用
	// nil 全局应用直接 panic），且网页跑在 Chromium 的 <webview> 里、没有 WebView2 的原生悬停/
	// 协议通道 —— 采集目前无法实现。关闭时照常清空并返回 nil；开启时给明确提示而不是崩溃。
	if a.wails == nil {
		// Electron 模式：采集由主进程右键菜单 + 账号会话下载 + SavePlatformCapturedFile 入库完成，
		// 不走 WebView2。这里只记录开关状态（GetPlatformCaptureState 读它），不再触碰 Wails 运行时。
		electronCaptureEnabled = enabled
		if !enabled {
			r := a.captureRuntime()
			r.mu.Lock()
			r.pending = map[string]platformCapturePending{}
			r.mu.Unlock()
		}
		return nil
	}
	var err error
	application.InvokeSync(func() {
		a.configurePlatformCapture()
		platformweb.SetCaptureLanguage(language)
		err = platformweb.SetCaptureEnabled(enabled)
	})
	if !enabled {
		r := a.captureRuntime()
		r.mu.Lock()
		r.pending = map[string]platformCapturePending{}
		r.mu.Unlock()
	}
	return err
}
func (a *App) GetPlatformCaptureState() PlatformCaptureState {
	// Electron sidecar 模式下没有 Wails 运行时（a.wails == nil）。采集状态改由 electronCaptureEnabled
	// 记录、任务来自内存 jobs（SavePlatformCapturedFile 写入），供前端轮询弹 toast。
	if a.wails == nil {
		r := a.captureRuntime()
		state := PlatformCaptureState{Enabled: electronCaptureEnabled, Pending: []PlatformCaptureSelection{}, Tasks: []PlatformCaptureTask{}}
		r.mu.Lock()
		for _, job := range r.jobs {
			state.Tasks = append(state.Tasks, job.public)
		}
		r.mu.Unlock()
		sort.Slice(state.Tasks, func(i, j int) bool { return state.Tasks[i].ID < state.Tasks[j].ID })
		return state
	}
	r := a.captureRuntime()
	state := PlatformCaptureState{Pending: []PlatformCaptureSelection{}, Tasks: []PlatformCaptureTask{}}
	application.InvokeSync(func() {
		platformweb.RefreshCaptureHoverAvailability()
		state.Enabled = platformweb.CaptureEnabled()
		r.mu.Lock()
		defer r.mu.Unlock()
		for id, p := range r.pending {
			if platformweb.ValidateCaptureTarget(p.target) != nil {
				delete(r.pending, id)
			} else {
				state.Pending = append(state.Pending, p.public)
			}
		}
		// Keep a folder chooser on the oldest outstanding selection across
		// polling; Go map iteration must not switch the dialog's target.
		sort.Slice(state.Pending, func(i, j int) bool {
			a, b := r.pending[state.Pending[i].TargetID].target, r.pending[state.Pending[j].TargetID].target
			if a.Expires.Equal(b.Expires) {
				return a.ID < b.ID
			}
			return a.Expires.Before(b.Expires)
		})
	})
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, job := range r.jobs {
		state.Tasks = append(state.Tasks, job.public)
	}
	sort.Slice(state.Tasks, func(i, j int) bool { return state.Tasks[i].ID < state.Tasks[j].ID })
	return state
}
func (a *App) DismissPlatformMediaCaptureTarget(targetID string) {
	r := a.captureRuntime()
	r.mu.Lock()
	delete(r.pending, targetID)
	r.mu.Unlock()
}

func (a *App) StartPlatformMediaCapture(input PlatformCaptureInput) (PlatformCaptureTask, error) {
	r := a.captureRuntime()
	r.mu.Lock()
	pending, ok := r.pending[input.TargetID]
	if ok {
		delete(r.pending, input.TargetID)
	}
	r.mu.Unlock()
	if !ok {
		return PlatformCaptureTask{}, platformweb.ErrCaptureTargetExpired
	}
	var err error
	application.InvokeSync(func() { err = platformweb.ValidateCaptureTarget(pending.target) })
	if err != nil {
		return PlatformCaptureTask{}, err
	}
	folder := strings.TrimSpace(input.RelativeFolder)
	switch pending.public.Destination {
	case "inbox":
		folder = "采集箱"
	case "library-folder":
		if folder == "" {
			folder = "."
		}
	case "folder":
		folder, err = a.SelectFolder()
		if err != nil {
			return PlatformCaptureTask{}, err
		}
		if folder == "" {
			return PlatformCaptureTask{State: "canceled"}, nil
		}
	default:
		return PlatformCaptureTask{}, errors.New("采集目标无效")
	}
	application.InvokeSync(func() { err = platformweb.ValidateCaptureTarget(pending.target) })
	if err != nil {
		return PlatformCaptureTask{}, err
	}
	if pending.public.Destination != "folder" {
		identity, e := a.LocalLibrary.CaptureIdentity()
		if e != nil || identity.SessionID != pending.library.SessionID {
			return PlatformCaptureTask{}, errors.New("目标资源库已切换或关闭，请重新采集")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	job := &platformCaptureJob{cancel: cancel, public: PlatformCaptureTask{ID: pending.target.ID, Revision: 1, State: "queued", Title: pending.target.Title, Kind: pending.target.Kind, Destination: pending.public.Destination}}
	r.mu.Lock()
	if r.closing {
		r.mu.Unlock()
		cancel()
		return PlatformCaptureTask{}, errors.New("应用正在退出")
	}
	// Bound terminal history. Running jobs remain queryable until completion.
	if len(r.jobs) >= 100 {
		for id, old := range r.jobs {
			if captureTerminal(old.public.State) {
				delete(r.jobs, id)
				break
			}
		}
	}
	r.jobs[job.public.ID] = job
	r.workers.Add(1)
	snapshot := job.public
	r.mu.Unlock()
	go a.runPlatformCapture(ctx, r, job, pending, folder)
	return snapshot, nil
}
func captureTerminal(state string) bool {
	return state == "completed" || state == "duplicate" || state == "failed" || state == "canceled" || state == "partial"
}
func (a *App) GetPlatformMediaCapture(taskID string) (PlatformCaptureTask, error) {
	r := a.captureRuntime()
	r.mu.Lock()
	defer r.mu.Unlock()
	job := r.jobs[taskID]
	if job == nil {
		return PlatformCaptureTask{}, errors.New("采集任务不存在")
	}
	return job.public, nil
}
func (a *App) CancelPlatformMediaCapture(taskID string) {
	r := a.captureRuntime()
	r.mu.Lock()
	defer r.mu.Unlock()
	if job := r.jobs[taskID]; job != nil && !captureTerminal(job.public.State) {
		job.cancel()
	}
}
func (a *App) stopPlatformCapture() {
	r := a.captureRuntime()
	r.mu.Lock()
	r.closing = true
	for _, job := range r.jobs {
		job.cancel()
	}
	r.mu.Unlock()
}

func (a *App) waitPlatformCapture() {
	r := a.captureRuntime()
	done := make(chan struct{})
	go func() { r.workers.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
	}
}
func (a *App) updatePlatformCapture(r *platformCaptureRuntime, job *platformCaptureJob, update func(*PlatformCaptureTask)) {
	r.mu.Lock()
	if captureTerminal(job.public.State) {
		r.mu.Unlock()
		return
	}
	update(&job.public)
	job.public.Revision++
	snapshot := job.public
	r.mu.Unlock()
	a.emitEvent("platform-web:capture-progress", snapshot)
}
func (a *App) runPlatformCapture(ctx context.Context, r *platformCaptureRuntime, job *platformCaptureJob, pending platformCapturePending, folder string) {
	defer r.workers.Done()
	defer job.cancel()
	var savedPath string
	finishError := func(err error) {
		a.updatePlatformCapture(r, job, func(task *PlatformCaptureTask) {
			task.State = "failed"
			task.Error = err.Error()
			task.Path = savedPath
			if savedPath != "" {
				task.State = "partial"
			} else if errors.Is(err, context.Canceled) {
				task.State = "canceled"
				task.Error = ""
			}
		})
	}
	select {
	case r.semaphore <- struct{}{}:
		defer func() { <-r.semaphore }()
	case <-ctx.Done():
		finishError(ctx.Err())
		return
	}
	root := filepath.Join(config.ConfigDir(), ".tmp", "platform-capture")
	if err := os.MkdirAll(root, 0o700); err != nil {
		finishError(err)
		return
	}
	tempDir, err := os.MkdirTemp(root, "capture-")
	if err != nil {
		finishError(err)
		return
	}
	defer func() {
		// Only delete this invocation's absolute child directory.
		rootAbs, e1 := filepath.Abs(root)
		dirAbs, e2 := filepath.Abs(tempDir)
		rel, e3 := filepath.Rel(rootAbs, dirAbs)
		if e1 == nil && e2 == nil && e3 == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			_ = os.RemoveAll(dirAbs)
		}
	}()
	file, err := os.OpenFile(filepath.Join(tempDir, "media.part"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		finishError(err)
		return
	}
	a.updatePlatformCapture(r, job, func(task *PlatformCaptureTask) { task.State = "reading" })
	lastUpdate := time.Time{}
	result, err := platformweb.ReadMedia(ctx, pending.target, platformweb.CaptureProtocol(pending.target, func(fn func()) { go application.InvokeSync(fn) }), file, func(bytes int64) {
		if time.Since(lastUpdate) > 200*time.Millisecond {
			lastUpdate = time.Now()
			a.updatePlatformCapture(r, job, func(task *PlatformCaptureTask) { task.Bytes = bytes })
		}
	})
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		finishError(err)
		return
	}
	if err = ctx.Err(); err != nil {
		finishError(err)
		return
	}
	name := media_capture.Filename(result.Name, result.SHA256, result.Extension)
	source := filepath.Join(tempDir, name)
	if err = os.Rename(file.Name(), source); err != nil {
		finishError(err)
		return
	}
	metadata := media_capture.Source{Title: pending.target.Title, PageURL: media_capture.CleanPageURL(pending.target.PageURL), CapturedAt: time.Now().UTC(), Kind: pending.target.Kind, SHA256: result.SHA256}
	a.updatePlatformCapture(r, job, func(task *PlatformCaptureTask) { task.State = "saving"; task.Bytes = result.Bytes })
	duplicate := false
	if pending.public.Destination == "folder" {
		savedPath, duplicate, err = media_capture.SaveToFolder(ctx, source, folder, name, metadata)
	} else {
		var imported local_library.ImportResult
		imported, err = a.LocalLibrary.ImportCapturedFile(ctx, pending.library, source, folder, name, metadata)
		if imported.Destination != "" {
			savedPath = filepath.Join(pending.library.RootPath, filepath.FromSlash(imported.Destination))
		}
		duplicate = imported.Status == "duplicate"
		if err == nil && imported.Status != "imported" && !duplicate {
			err = fmt.Errorf("素材导入失败: %s", imported.Error)
		}
	}
	if err != nil {
		finishError(err)
		return
	}
	a.updatePlatformCapture(r, job, func(task *PlatformCaptureTask) {
		task.Path = savedPath
		task.State = "completed"
		if duplicate {
			task.State = "duplicate"
		}
	})
}

// electronCaptureEnabled：Electron sidecar 模式下的采集开关状态（网页在 <webview> 里，
// 采集走主进程右键菜单 + 账号会话下载 + SavePlatformCapturedFile 入库，不用 WebView2）。
var electronCaptureEnabled bool

// PlatformCapturedFileInput 是主进程下载好一个媒体文件后、交给 Go 入库的入参。
type PlatformCapturedFileInput struct {
	SourcePath    string `json:"sourcePath"`
	Title         string `json:"title"`
	Kind          string `json:"kind"`
	PageURL       string `json:"pageUrl"`
	SuggestedName string `json:"suggestedName"`
}

// SavePlatformCapturedFile 把一个已下载到本机的文件导入本地资源库的「采集箱」，复用
// media_capture 的命名/哈希/去重与 LocalLibrary 入库。Electron 的网页采集走这条链路
// （主进程用该账号 session 带 cookie 下载 → 这里入库），因此不依赖 WebView2。
func (a *App) SavePlatformCapturedFile(input PlatformCapturedFileInput) (PlatformCaptureTask, error) {
	if a == nil || a.LocalLibrary == nil {
		return PlatformCaptureTask{}, errors.New("请先在「资源库」打开一个本地资源库再采集")
	}
	src := strings.TrimSpace(input.SourcePath)
	if src == "" {
		return PlatformCaptureTask{}, errors.New("采集文件缺失")
	}
	defer func() { _ = os.Remove(src) }()
	identity, err := a.LocalLibrary.CaptureIdentity()
	if err != nil {
		return PlatformCaptureTask{}, err
	}
	hash, err := media_capture.HashFile(src)
	if err != nil {
		return PlatformCaptureTask{}, err
	}
	suggested := filepath.Base(strings.TrimSpace(input.SuggestedName))
	if suggested == "" || suggested == "." || suggested == string(filepath.Separator) {
		suggested = "素材"
	}
	ext := strings.ToLower(filepath.Ext(suggested))
	baseName := strings.TrimSuffix(suggested, filepath.Ext(suggested))
	if baseName == "" {
		baseName = "素材"
	}
	name := media_capture.Filename(baseName, hash, ext)
	var size int64
	if info, statErr := os.Stat(src); statErr == nil {
		size = info.Size()
	}
	meta := media_capture.Source{
		Title:      strings.TrimSpace(input.Title),
		PageURL:    media_capture.CleanPageURL(input.PageURL),
		CapturedAt: time.Now().UTC(),
		Kind:       input.Kind,
		SHA256:     hash,
	}
	task := PlatformCaptureTask{ID: hash, Revision: 1, Title: meta.Title, Kind: input.Kind, Destination: "inbox", Bytes: size}
	imported, err := a.LocalLibrary.ImportCapturedFile(context.Background(), identity, src, "采集箱", name, meta)
	if err != nil {
		return PlatformCaptureTask{}, err
	}
	switch imported.Status {
	case "duplicate":
		task.State = "duplicate"
	case "imported":
		task.State = "completed"
		if imported.Destination != "" {
			task.Path = filepath.Join(identity.RootPath, filepath.FromSlash(imported.Destination))
		}
	default:
		task.State = "failed"
		task.Error = imported.Error
		if task.Error == "" {
			task.Error = "素材导入失败"
		}
	}
	// 存进 jobs 供前端 GetPlatformCaptureState 轮询到并弹 toast；同时推一条进度事件。
	r := a.captureRuntime()
	r.mu.Lock()
	r.jobs[task.ID] = &platformCaptureJob{public: task}
	r.mu.Unlock()
	a.emitEvent("platform-web:capture-progress", task)
	return task, nil
}
