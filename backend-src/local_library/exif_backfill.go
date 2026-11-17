package local_library

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"time"
)

// EXIFBackfillState* 是一次「补充缺失 EXIF」运行的状态。取值与 embedding index 对齐，
// 前端只按 running 判是否该轮询、按 canceled/completed 判是否该收尾。
const (
	EXIFBackfillStateIdle      = "idle"
	EXIFBackfillStateRunning   = "running"
	EXIFBackfillStateCompleted = "completed"
	EXIFBackfillStateCanceled  = "canceled"
	EXIFBackfillStateFailed    = "failed"
)

// exifBackfillProgressInterval 是进度快照的最小刷新间隔。任务本身是同步跑的（Wails
// 调用即协程），设置页靠轮询这个槽位拿进度；逐张写太频繁，400ms 一次已经比人眼快。
const exifBackfillProgressInterval = 400 * time.Millisecond

// EXIFBackfillStatus 是一轮「补充缺失 EXIF」的进度快照，跑完就是这次运行的结果。
//
// 为什么不像缩略图修复那样只返回一个计数：这件事要读的是**原图**，一个几万张的库
// 可能要跑好几分钟，只有最后一句 toast 的话，界面在整个过程中和卡死没有区别。
//
// Total 是候选数（没有 exif 行的活跃照片），Processed 把 updated / skipped / failed
// 都算进去，所以进度条不会因为「跳过大半库」而停在中间不动。
type EXIFBackfillStatus struct {
	State       string     `json:"state"`
	Total       int64      `json:"total"`
	Processed   int64      `json:"processed"`
	Updated     int64      `json:"updated"`
	Skipped     int64      `json:"skipped"`
	Failed      int64      `json:"failed"`
	CurrentPath string     `json:"currentPath,omitempty"`
	ErrorText   string     `json:"errorText,omitempty"`
	StartedAt   *time.Time `json:"startedAt,omitempty"`
	FinishedAt  *time.Time `json:"finishedAt,omitempty"`
	UpdatedAt   int64      `json:"updatedAt"`
}

// EXIFBackfill 返回上一轮（或正在跑的）快照；不触发任何工作，界面轮询得起。
func (m *Manager) EXIFBackfill() EXIFBackfillStatus {
	m.exifBackfillMu.Lock()
	defer m.exifBackfillMu.Unlock()
	return cloneEXIFBackfillStatus(m.exifBackfill)
}

// BackfillMissingEXIF re-reads the files behind assets that have no exif row and
// stores whatever metadata is still there. A missing row is the index's only
// signal for "this file has no EXIF", which also covers files whose parse failed
// (a corrupt IFD chain used to abort the whole decode) and files indexed before
// the parser learned to handle them — neither case is fixed by a re-scan, because
// the incremental scan skips a file whose size and mtime still match.
//
// Files that genuinely carry no EXIF stay rowless and are reported as skipped, so
// the action converges: a second run re-reads the same unparsable files once and
// still writes nothing.
//
// 调用是同步的（返回时这一轮已经跑完），但过程中把进度写进 m.exifBackfill，
// 设置页在 await 期间轮询 EXIFBackfill() 就能画出进度条。已经在跑时再点一次直接
// 返回当前快照，不会开出第二轮。
func (m *Manager) BackfillMissingEXIF() (EXIFBackfillStatus, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return m.EXIFBackfill(), err
	}
	m.exifBackfillMu.Lock()
	if m.exifBackfillRun {
		status := cloneEXIFBackfillStatus(m.exifBackfill)
		m.exifBackfillMu.Unlock()
		return status, nil
	}
	m.exifBackfillRun = true
	// 任务用 session 的上下文派生，但先摘掉它的取消：关库时由 Close →
	// cancelEXIFBackfillRun 显式停，而不是让库的取消顺手杀掉一个正在写库的任务。
	ctx, cancel := context.WithCancel(context.WithoutCancel(session.ctx))
	m.exifBackfillCancel = cancel
	m.exifBackfillMu.Unlock()
	defer func() {
		cancel()
		m.endEXIFBackfillRun()
	}()
	return m.runEXIFBackfill(ctx, session), nil
}

// CancelEXIFBackfill 请求停止当前运行。没有在跑也返回 nil：取消是幂等的。
func (m *Manager) CancelEXIFBackfill() error {
	m.exifBackfillMu.Lock()
	cancel := m.exifBackfillCancel
	m.exifBackfillMu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

func (m *Manager) endEXIFBackfillRun() {
	m.exifBackfillMu.Lock()
	m.exifBackfillRun = false
	m.exifBackfillCancel = nil
	m.exifBackfillMu.Unlock()
}

// cancelEXIFBackfillRun 让关库时先停下这一轮：它的写事务用的是 session.ctx，
// 库一关就会失败，与其让它把一批资产记成 failed，不如在这里干净地退出。
func (m *Manager) cancelEXIFBackfillRun() {
	m.exifBackfillMu.Lock()
	cancel := m.exifBackfillCancel
	m.exifBackfillMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (m *Manager) publishEXIFBackfillStatus(status EXIFBackfillStatus) EXIFBackfillStatus {
	status.UpdatedAt = unixMillis(time.Now())
	m.exifBackfillMu.Lock()
	m.exifBackfill = status
	stored := cloneEXIFBackfillStatus(status)
	m.exifBackfillMu.Unlock()
	return stored
}

// cloneEXIFBackfillStatus 把空 State 归一到 idle，调用方不必自己判断「从没跑过」。
func cloneEXIFBackfillStatus(status EXIFBackfillStatus) EXIFBackfillStatus {
	if status.State == "" {
		status.State = EXIFBackfillStateIdle
	}
	return status
}

func (m *Manager) runEXIFBackfill(ctx context.Context, session *librarySession) EXIFBackfillStatus {
	startedAt := time.Now().UTC()
	status := EXIFBackfillStatus{State: EXIFBackfillStateRunning, StartedAt: &startedAt}
	candidates, err := session.store.assetsMissingEXIF(session.ctx)
	if err != nil {
		status.State = EXIFBackfillStateFailed
		status.ErrorText = err.Error()
		status.FinishedAt = timePtr(time.Now().UTC())
		return m.publishEXIFBackfillStatus(status)
	}
	status.Total = int64(len(candidates))
	status = m.publishEXIFBackfillStatus(status)
	lastPublish := time.Now()
	for _, candidate := range candidates {
		// 取消只在文件边界检查：一个文件要么整份读完，要么整份不算。
		if ctx.Err() != nil || sessionClosed(session.done) {
			status.State = EXIFBackfillStateCanceled
			break
		}
		status.Processed++
		status.CurrentPath = candidate.RelativePath
		switch {
		case !supportsEXIFInspection(candidate.Format, candidate.Extension):
			status.Skipped++
		default:
			metadata, orientation, capturedAt, readErr := readIndexedEXIF(session.root, candidate.RelativePath)
			if readErr != nil || metadata.empty() {
				// 文件本身没有 EXIF（或者读不出来）：保持无行，下次扫描还会再看一眼。
				status.Skipped++
			} else if writeErr := session.store.backfillAssetEXIF(session.ctx, candidate.ID, metadata, orientation, capturedAt); writeErr != nil {
				status.Failed++
			} else {
				status.Updated++
			}
		}
		if status.Processed == status.Total || time.Since(lastPublish) >= exifBackfillProgressInterval {
			status = m.publishEXIFBackfillStatus(status)
			lastPublish = time.Now()
		}
	}
	status.FinishedAt = timePtr(time.Now().UTC())
	status.CurrentPath = ""
	if status.State == EXIFBackfillStateRunning {
		status.State = EXIFBackfillStateCompleted
	}
	status = m.publishEXIFBackfillStatus(status)
	if status.Updated > 0 {
		m.emitSessionEvent(session, "exif_backfilled")
	}
	return status
}

// readIndexedEXIF runs the scanner's own extraction over one indexed file, so a
// backfilled row can never disagree with what a full re-scan would have written.
func readIndexedEXIF(root, relativePath string) (exifMetadata, int, *time.Time, error) {
	file, err := os.Open(filepath.Join(root, filepath.FromSlash(relativePath)))
	if err != nil {
		return exifMetadata{}, 0, nil, err
	}
	defer file.Close()
	return extractTypedEXIF(io.LimitReader(file, maxDecodeBytes))
}

func timePtr(value time.Time) *time.Time {
	return &value
}
