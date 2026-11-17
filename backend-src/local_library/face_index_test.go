package local_library

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 人脸索引（Step5）的单测。库、store、会话、解码都是生产代码，只有推理结果由
// 进程内替身注入（不是 sidecar 进程）；「调用序列」从替身记下的请求文件里断言。
const faceIndexTestImageSize = 256

// faceIndexTestLibrary 起一个真实小库，接上进程内替身，写好模型行，再种几张照片。
func faceIndexTestLibrary(t *testing.T, images int, emit func(LocalLibraryEvent)) (*Manager, *librarySession, string, []AssetID) {
	t.Helper()
	manager, session := newIndexedTestLibrary(t, emit)
	manager.faceInference = faceInferenceTestOptions(t, "faces", nil)
	manager.faceModelsDir = t.TempDir()
	logPath := filepath.Join(t.TempDir(), "face-index-requests.ndjson")
	t.Setenv(faceInferenceFakeLog, logPath)
	for _, record := range []faceModelRecord{
		{ID: "sface", Version: "2021dec", Kind: faceModelKindRecognizer, File: "face_recognition_sface_2021dec.onnx",
			License: "Apache-2.0", SHA256: strings.Repeat("b", 64), SizeBytes: 38696353, InstalledAt: 1},
		{ID: "yunet", Version: "2026may", Kind: faceModelKindDetector, File: "face_detection_yunet_2026may.onnx",
			License: "MIT", SHA256: strings.Repeat("a", 64), SizeBytes: 229738, InstalledAt: 1},
	} {
		if err := session.store.upsertFaceModel(session.ctx, record); err != nil {
			t.Fatalf("写入 face_models 失败: %v", err)
		}
	}
	t.Setenv(faceInferenceFakeDetected, faceIndexTestDetections())
	ids := make([]AssetID, 0, images)
	for index := 0; index < images; index++ {
		id, _ := seedLibraryImage(t, session, fmt.Sprintf("photo-%02d.jpg", index), faceIndexTestImageSize, faceIndexTestImageSize)
		ids = append(ids, id)
	}
	return manager, session, logPath, ids
}

// faceIndexTestDetections 每张照片都返回同一张通过几何过滤的脸：框 200×200 落在
// 256×256 的缓冲区里，五点是 face_filter_test.go 的 canonicalFace 位置。
func faceIndexTestDetections() string {
	return faceDetectionsJSON(faceIndexTestImageSize, faceIndexTestImageSize, plausibleFaceJSON(40, 40, "0.9"))
}

// decodeCount 数替身进程收到过几次 face.detect：它就是「这张照片有没有被解码分析」。
func decodeCount(t *testing.T, logPath string) int {
	t.Helper()
	total := 0
	for _, request := range readFaceRequests(t, logPath) {
		if request.Method == "face.detect" {
			total++
		}
	}
	return total
}

func faceIndexStatusRows(t *testing.T, session *librarySession, status string) int {
	t.Helper()
	var total int
	if err := session.store.db.QueryRow(
		`SELECT COUNT(*) FROM face_index_status WHERE model_id = ? AND model_version = ? AND status = ?`,
		"sface", "2021dec", status).Scan(&total); err != nil {
		t.Fatalf("统计 face_index_status 失败: %v", err)
	}
	return total
}

func faceIndexStatusRow(t *testing.T, session *librarySession, id AssetID) (faceIndexStatusRecord, bool) {
	t.Helper()
	record, found, err := session.store.faceIndexStatus(session.ctx, id, "sface", "2021dec")
	if err != nil {
		t.Fatalf("读取 face_index_status 失败: %v", err)
	}
	return record, found
}

func faceIndexFaceRows(t *testing.T, session *librarySession) int {
	t.Helper()
	var total int
	if err := session.store.db.QueryRow(`SELECT COUNT(*) FROM asset_faces`).Scan(&total); err != nil {
		t.Fatalf("统计 asset_faces 失败: %v", err)
	}
	return total
}

func faceIndexDuplicateFaceIDs(t *testing.T, session *librarySession) int {
	t.Helper()
	var total int
	if err := session.store.db.QueryRow(
		`SELECT COUNT(*) FROM (SELECT face_id FROM asset_faces GROUP BY face_id HAVING COUNT(*) > 1)`).Scan(&total); err != nil {
		t.Fatalf("统计重复 face_id 失败: %v", err)
	}
	return total
}

// faceIndexSettled 表示任务已经有终态（成功/失败/被取消）。刚启动时快照还是
// idle——那正是"还没开始跑"，不是"跑完了"。
func faceIndexSettled(status FaceIndexStatus) bool {
	switch status.State {
	case FaceIndexStateCompleted, FaceIndexStateFailed, FaceIndexStateCanceled:
		return true
	default:
		return false
	}
}

// waitFaceIndexFinished 等这一次运行真正结束。它只认"先看到 running、再看到终态"：
// 只看终态的话，上一轮留下的终态会被当成本轮的结果。
func waitFaceIndexFinished(t *testing.T, manager *Manager) FaceIndexStatus {
	t.Helper()
	seenRunning := false
	return waitFaceIndexState(t, manager, func(status FaceIndexStatus) bool {
		if status.State == FaceIndexStateRunning {
			seenRunning = true
			return false
		}
		return seenRunning && faceIndexSettled(status)
	})
}

// waitFaceIndexState 等后台任务走到某个状态：StartFaceIndex 是异步的，单测必须等。
func waitFaceIndexState(t *testing.T, manager *Manager, done func(FaceIndexStatus) bool) FaceIndexStatus {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		status := manager.FaceIndex()
		if done(status) {
			return status
		}
		time.Sleep(5 * time.Millisecond)
	}
	status := manager.FaceIndex()
	t.Fatalf("等待人脸索引状态超时，当前 %+v", status)
	return status
}

// waitFaceIndexRunStopped 等任务连收尾都做完，否则紧接着的 StartFaceIndex 会被
// 幂等判断挡掉（它看的是"有没有在跑"，不是"状态是什么"）。
func waitFaceIndexRunStopped(t *testing.T, manager *Manager) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		manager.faceIndexMu.Lock()
		running := manager.faceIndexRun
		manager.faceIndexMu.Unlock()
		if !running {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("人脸索引任务没有在预期时间内收尾")
}

// 没有打开的库时不能开始：定位不到该往哪个库写。
func TestFaceIndexRequiresOpenLibrary(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	if _, err := manager.StartFaceIndex(); err == nil {
		t.Fatal("没有打开的库时应拒绝开始人脸索引")
	}
	if status := manager.FaceIndex(); status.State != FaceIndexStateIdle {
		t.Fatalf("从未跑过时应是 idle，得到 %s", status.State)
	}
}

// 没有识别器就不该分析：宁可整任务失败关闭，也不能把「零人脸」写进库——
// 那会让照片看起来像"分析过、没有人脸"。
func TestFaceIndexWithoutRecognizerFailsClosed(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	manager.faceInference = faceInferenceTestOptions(t, "faces", nil)
	logPath := filepath.Join(t.TempDir(), "requests.ndjson")
	t.Setenv(faceInferenceFakeLog, logPath)
	seedLibraryImage(t, session, "lonely.jpg", 128, 128)
	manager.runFaceIndex(context.Background(), session, nil)

	status := manager.FaceIndex()
	if status.State != FaceIndexStateFailed {
		t.Fatalf("缺少识别器时应失败，得到 %s", status.State)
	}
	if !strings.Contains(status.ErrorText, "尚未安装") {
		t.Fatalf("错误文本应说明模型没装，得到 %q", status.ErrorText)
	}
	if count := decodeCount(t, logPath); count != 0 {
		t.Fatalf("缺少识别器时不该发起任何检测，实际 %d 次", count)
	}
}

// 第一次跑：每张照片各分析一次、各落一张脸。第二次跑：一张都不该重新解码。
func TestFaceIndexSecondRunDecodesNothing(t *testing.T) {
	manager, session, logPath, _ := faceIndexTestLibrary(t, 3, nil)

	manager.runFaceIndex(context.Background(), session, nil)
	first := manager.FaceIndex()
	if first.State != FaceIndexStateCompleted || first.Indexed != 3 || first.Faces != 3 {
		t.Fatalf("首轮应分析 3 张、得 3 张脸，得到 %+v", first)
	}
	if count := decodeCount(t, logPath); count != 3 {
		t.Fatalf("首轮应解码 3 次，实际 %d 次", count)
	}
	if rows := faceIndexFaceRows(t, session); rows != 3 {
		t.Fatalf("首轮应落 3 行人脸，得到 %d", rows)
	}
	if err := os.Remove(logPath); err != nil {
		t.Fatalf("清空替身日志失败: %v", err)
	}

	manager.runFaceIndex(context.Background(), session, nil)
	second := manager.FaceIndex()
	if second.State != FaceIndexStateCompleted {
		t.Fatalf("第二轮应正常结束，得到 %s（%s）", second.State, second.ErrorText)
	}
	if second.Skipped != 3 || second.Indexed != 0 {
		t.Fatalf("第二轮应全部走便宜门跳过，得到 %+v", second)
	}
	if count := decodeCount(t, logPath); count != 0 {
		t.Fatalf("第二轮不该解码任何照片，实际 %d 次", count)
	}
	if rows := faceIndexFaceRows(t, session); rows != 3 {
		t.Fatalf("第二轮不该重复落库（应仍是 3 行），得到 %d", rows)
	}
	if duplicates := faceIndexDuplicateFaceIDs(t, session); duplicates != 0 {
		t.Fatalf("第二轮产生了 %d 个重复 face_id", duplicates)
	}
}

// 内容没变但 mtime 变了（重新导出、复制）：第二级门（内容哈希）应该拦住重算，
// 已有的人脸继续有效，状态改成 skipped。
func TestFaceIndexContentHashGateKeepsFaces(t *testing.T) {
	manager, session, logPath, ids := faceIndexTestLibrary(t, 2, nil)
	manager.runFaceIndex(context.Background(), session, nil)
	if rows := faceIndexFaceRows(t, session); rows != 2 {
		t.Fatalf("首轮应落 2 行脸，得到 %d", rows)
	}
	before, found := faceIndexStatusRow(t, session, ids[0])
	if !found || before.Status != faceIndexStatusReady {
		t.Fatalf("photo-00 首轮应为 ready，得到 %+v（存在 %v）", before, found)
	}
	// 原样写回同样的字节：体积不变、mtime 变新。
	target := filepath.Join(session.root, "photo-00.jpg")
	payload, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("读取照片失败: %v", err)
	}
	if err := os.WriteFile(target, payload, 0o644); err != nil {
		t.Fatalf("重写照片失败: %v", err)
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatalf("stat 失败: %v", err)
	}
	if _, err := session.store.db.ExecContext(session.ctx,
		`UPDATE assets SET modified_at_ns = ? WHERE id = ?`, info.ModTime().UnixNano(), string(ids[0])); err != nil {
		t.Fatalf("更新 mtime 失败: %v", err)
	}
	if err := os.Remove(logPath); err != nil {
		t.Fatalf("清空替身日志失败: %v", err)
	}

	manager.runFaceIndex(context.Background(), session, nil)

	status := manager.FaceIndex()
	// 两级门都不解码：便宜门拦住没人动过的，内容哈希门拦住"动过但内容一样"的。
	if count := decodeCount(t, logPath); count != 0 {
		t.Fatalf("跳过门不该解码任何照片，实际 %d 次（状态 %+v）", count, status)
	}
	if status.Skipped != 2 || status.Indexed != 0 {
		t.Fatalf("两张都应记为跳过，得到 %+v", status)
	}
	record, found := faceIndexStatusRow(t, session, ids[0])
	if !found || record.Status != faceIndexStatusSkipped {
		t.Fatalf("photo-00 的状态应为 skipped，得到 %+v（存在 %v）", record, found)
	}
	// 光看 skipped 分不清走了哪一级门；记录里的 mtime 被刷成新值，才说明确实算过
	// 哈希、走的是第二级门，而不是便宜门直接放行。
	if record.FileMTime == before.FileMTime {
		t.Fatalf("哈希门的记录应刷成新的 mtime：%d", record.FileMTime)
	}
	if record.FileMTime != info.ModTime().UnixNano() {
		t.Fatalf("记录的 mtime 应是文件当前值 %d，得到 %d", info.ModTime().UnixNano(), record.FileMTime)
	}
	if record.FaceCount != 1 {
		t.Fatalf("哈希门跳过后应保留原来的人脸数（1），得到 %d", record.FaceCount)
	}
	if rows := faceIndexFaceRows(t, session); rows != 2 {
		t.Fatalf("人脸行数应保持 2，得到 %d", rows)
	}
}

// 中途取消：已入库的保留、不产生重复行，重跑从断点续上。
//
// 用 StartFaceIndex 而不是直接调 runFaceIndex：取消通路（CancelFaceIndex）只有
// 在任务自己拉起的那次运行里才存在，这里要连它一起验。
func TestFaceIndexResumesAfterCancel(t *testing.T) {
	previous := faceIndexProgressInterval
	faceIndexProgressInterval = 0
	t.Cleanup(func() { faceIndexProgressInterval = previous })

	var manager *Manager
	var cancelAt int
	var session *librarySession
	manager, session, logPath, ids := faceIndexTestLibrary(t, 5, func(event LocalLibraryEvent) {
		if event.Kind != faceIndexEventKind || event.FaceIndex == nil {
			return
		}
		if event.FaceIndex.Processed >= cancelAt && event.FaceIndex.State == FaceIndexStateRunning {
			_ = manager.CancelFaceIndex()
		}
	})
	cancelAt = 2

	if _, err := manager.StartFaceIndex(); err != nil {
		t.Fatalf("启动人脸索引失败: %v", err)
	}
	canceled := waitFaceIndexFinished(t, manager)

	if canceled.State != FaceIndexStateCanceled {
		t.Fatalf("取消后状态应为 canceled，得到 %s（%s）", canceled.State, canceled.ErrorText)
	}
	if canceled.Processed >= 5 {
		t.Fatalf("取消应发生在遍历结束之前，实际处理了 %d 张", canceled.Processed)
	}
	ready := faceIndexStatusRows(t, session, faceIndexStatusReady)
	if ready != canceled.Indexed {
		t.Fatalf("ready 行数应与本次分析数一致：%d vs %d", ready, canceled.Indexed)
	}
	if rows := faceIndexFaceRows(t, session); rows != ready {
		t.Fatalf("人脸行数应与已分析的张数一致：%d vs %d", rows, ready)
	}
	if err := os.Remove(logPath); err != nil {
		t.Fatalf("清空替身日志失败: %v", err)
	}

	// 续跑：被取消时没轮到的照片仍然要被分析，已完成的走跳过门。
	cancelAt = 1 << 30
	waitFaceIndexRunStopped(t, manager)
	if _, err := manager.StartFaceIndex(); err != nil {
		t.Fatalf("续跑失败: %v", err)
	}
	finished := waitFaceIndexFinished(t, manager)

	if finished.State != FaceIndexStateCompleted {
		t.Fatalf("续跑应完成，得到 %s（%s）", finished.State, finished.ErrorText)
	}
	if finished.Total != 5 {
		t.Fatalf("总数应为 5，得到 %d", finished.Total)
	}
	if count := decodeCount(t, logPath); count != 5-ready {
		t.Fatalf("续跑只该解码剩下的 %d 张，实际 %d 次", 5-ready, count)
	}
	if rows := faceIndexStatusRows(t, session, faceIndexStatusReady); rows != 5 {
		t.Fatalf("续跑后应有 5 行 ready，得到 %d", rows)
	}
	if rows := faceIndexFaceRows(t, session); rows != 5 {
		t.Fatalf("续跑后应有 5 行人脸，得到 %d", rows)
	}
	if duplicates := faceIndexDuplicateFaceIDs(t, session); duplicates != 0 {
		t.Fatalf("续跑产生了 %d 个重复 face_id", duplicates)
	}
	for _, id := range ids {
		record, found := faceIndexStatusRow(t, session, id)
		if !found || record.Status != faceIndexStatusReady || record.FaceCount != 1 {
			t.Fatalf("资产 %s 的最终状态不对：%+v（存在 %v）", id, record, found)
		}
	}
}

// 单张失败（文件被删）只记这一张的账，后面的照片照常分析。
func TestFaceIndexContinuesAfterOneFailure(t *testing.T) {
	manager, session, _, ids := faceIndexTestLibrary(t, 5, nil)
	if err := os.Remove(filepath.Join(session.root, "photo-02.jpg")); err != nil {
		t.Fatalf("删除照片失败: %v", err)
	}

	manager.runFaceIndex(context.Background(), session, nil)

	status := manager.FaceIndex()
	if status.State != FaceIndexStateCompleted {
		t.Fatalf("单张失败不该中止整任务，得到 %s（%s）", status.State, status.ErrorText)
	}
	if status.Failed != 1 || status.Indexed != 4 || status.Faces != 4 {
		t.Fatalf("应 1 失败 4 成功，得到 %+v", status)
	}
	failed, found := faceIndexStatusRow(t, session, ids[2])
	if !found || failed.Status != faceIndexStatusFailed || failed.ErrorText == "" {
		t.Fatalf("photo-02 应记为 failed 且带错误文本，得到 %+v（存在 %v）", failed, found)
	}
	if ready := faceIndexStatusRows(t, session, faceIndexStatusReady); ready != 4 {
		t.Fatalf("应有 4 行 ready，得到 %d", ready)
	}
	if rows := faceIndexFaceRows(t, session); rows != 4 {
		t.Fatalf("应有 4 行人脸，得到 %d", rows)
	}
}

// 推理服务整体崩溃：连续失败到上限就中止（不再刷错误日志），换回可用服务后
// 重跑要能接着把剩下的照片补齐（失败过的行必须重试）。
func TestFaceIndexAbortsWhenInferenceKeepsFailing(t *testing.T) {
	manager, session, logPath, _ := faceIndexTestLibrary(t, 5, nil)
	manager.closeFaceInference()
	manager.faceInference = faceInferenceTestOptions(t, "die", nil)

	manager.runFaceIndex(context.Background(), session, nil)

	aborted := manager.FaceIndex()
	if aborted.State != FaceIndexStateFailed {
		t.Fatalf("推理服务持续失败时应中止，得到 %s（%s）", aborted.State, aborted.ErrorText)
	}
	if !strings.Contains(aborted.ErrorText, "连续") {
		t.Fatalf("错误文本应说明是连续失败，得到 %q", aborted.ErrorText)
	}
	if aborted.Failed != faceIndexConsecutiveFailureLimit {
		t.Fatalf("应在第 %d 次连续失败时中止，实际失败 %d 次", faceIndexConsecutiveFailureLimit, aborted.Failed)
	}
	if aborted.Indexed != 0 {
		t.Fatalf("中止前不该有成功的照片，得到 %d", aborted.Indexed)
	}
	if rows := faceIndexStatusRows(t, session, faceIndexStatusFailed); rows != faceIndexConsecutiveFailureLimit {
		t.Fatalf("应有 %d 行 failed，得到 %d", faceIndexConsecutiveFailureLimit, rows)
	}

	// 换回可用的推理服务：失败的行不该被永久跳过。
	// 一直失败时替身一次都没应答，日志文件因此可能根本不存在。
	if err := os.Remove(logPath); err != nil && !os.IsNotExist(err) {
		t.Fatalf("清空替身日志失败: %v", err)
	}
	manager.closeFaceInference()
	manager.faceInference = faceInferenceTestOptions(t, "faces", nil)

	manager.runFaceIndex(context.Background(), session, nil)

	resumed := manager.FaceIndex()
	if resumed.State != FaceIndexStateCompleted {
		t.Fatalf("续跑应完成，得到 %s（%s）", resumed.State, resumed.ErrorText)
	}
	if resumed.Indexed != 5 || resumed.Faces != 5 {
		t.Fatalf("续跑应补齐 5 张 5 张脸，得到 %+v", resumed)
	}
	if count := decodeCount(t, logPath); count != 5 {
		t.Fatalf("续跑应重新分析全部 5 张（之前都失败了），实际 %d 次", count)
	}
	if rows := faceIndexStatusRows(t, session, faceIndexStatusFailed); rows != 0 {
		t.Fatalf("续跑后不该还有 failed 行，得到 %d", rows)
	}
}

// 事件与快照必须一致：界面拿到的进度就是任务真实的状态。
func TestFaceIndexPublishesProgressEvents(t *testing.T) {
	events := make(chan FaceIndexStatus, 16)
	manager, session, _, _ := faceIndexTestLibrary(t, 2, func(event LocalLibraryEvent) {
		if event.Kind == faceIndexEventKind && event.FaceIndex != nil {
			select {
			case events <- *event.FaceIndex:
			default:
			}
		}
	})

	manager.runFaceIndex(context.Background(), session, nil)

	close(events)
	var sawRunning, sawCompleted bool
	last := FaceIndexStatus{}
	for status := range events {
		last = status
		switch status.State {
		case FaceIndexStateRunning:
			sawRunning = true
		case FaceIndexStateCompleted:
			sawCompleted = true
		}
	}
	if !sawRunning || !sawCompleted {
		t.Fatalf("应至少发出 running 与 completed 两种进度，得到 running=%v completed=%v", sawRunning, sawCompleted)
	}
	if last.ModelID != "sface" || last.ModelVersion != "2021dec" {
		t.Fatalf("进度应带上识别器身份，得到 %s/%s", last.ModelID, last.ModelVersion)
	}
	if last.DetectorID != "yunet" || last.Total != 2 || last.Faces != 2 {
		t.Fatalf("进度内容不对：%+v", last)
	}
	if last.FinishedAt == nil || last.UpdatedAt == 0 {
		t.Fatalf("完成事件应带时间戳：%+v", last)
	}
	if time.Since(*last.FinishedAt) > time.Minute {
		t.Fatalf("完成时间不该是过去很久的时刻：%v", last.FinishedAt)
	}
}
