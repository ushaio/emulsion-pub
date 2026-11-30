package local_library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
)

// 人脸索引（Step5）：决定「哪些照片需要分析、分析出了什么、哪些分析失败」，
// 并让这件事可后台运行、可取消、可从断点续跑。
//
// 设计见 .trellis/tasks/10-03-desktop-people-recognition/design.md §4.3（两级跳过门）
// 与 §4.5（触发与调度）。

// faceIndexEventKind 是人脸索引进度的事件类型；与其它本地库事件共用
// local-library:event 通道，靠 kind 区分。
const faceIndexEventKind = "face_index_status"

// FaceIndexState* 是整任务的状态；与单张照片的状态（faceIndexStatus*）不是一回事。
const (
	FaceIndexStateIdle      = "idle"
	FaceIndexStateRunning   = "running"
	FaceIndexStateCompleted = "completed"
	FaceIndexStateFailed    = "failed"
	FaceIndexStateCanceled  = "canceled"
)

// faceIndexStatus* 是 face_index_status.status 的取值。
const (
	faceIndexStatusPending = "pending"
	faceIndexStatusReady   = "ready"
	faceIndexStatusFailed  = "failed"
	faceIndexStatusSkipped = "skipped"
)

// faceIndexPipelineVersion 参与内容哈希。几何过滤、预处理或对齐实现有实质改动时
// 递增它，已入库的照片会在下一次索引时重算——不需要伪造一个新的模型版本号，
// 也不至于让旧向量悄悄留在库里（它们是不可比的）。
const faceIndexPipelineVersion = "1"

const (
	// faceIndexClusterInterval 是渐进聚类的触发间隔（design §4.5：每 N 张重建一次）。
	faceIndexClusterInterval = 300
	// faceIndexConsecutiveFailureLimit 是连续失败到这个数就中止任务：单张解码失败
	// 要记账继续，但推理服务整体起不来时继续跑只是在刷错误日志。
	faceIndexConsecutiveFailureLimit = 3
)

// faceIndexProgressInterval 限制进度事件的频率：几千张照片不应该变成几千条事件，
// 但界面又要看起来是连续的。它是变量而不是常量，只为了让单测能把节流关掉、
// 从事件里确定性地观察每一步。
var faceIndexProgressInterval = 200 * time.Millisecond

// FaceIndexStatus 是整任务的快照，也是进度事件的载荷。
type FaceIndexStatus struct {
	Kind            string     `json:"kind"`
	State           string     `json:"state"`
	ModelID         string     `json:"modelId,omitempty"`
	ModelVersion    string     `json:"modelVersion,omitempty"`
	DetectorID      string     `json:"detectorId,omitempty"`
	DetectorVersion string     `json:"detectorVersion,omitempty"`
	Total           int        `json:"total"`
	Processed       int        `json:"processed"`
	Indexed         int        `json:"indexed"`
	Skipped         int        `json:"skipped"`
	Failed          int        `json:"failed"`
	Faces           int        `json:"faces"`
	CurrentPath     string     `json:"currentPath,omitempty"`
	ErrorText       string     `json:"errorText,omitempty"`
	StartedAt       *time.Time `json:"startedAt,omitempty"`
	FinishedAt      *time.Time `json:"finishedAt,omitempty"`
	UpdatedAt       int64      `json:"updatedAt"`
}

// faceIndexTarget 是一次索引的模型身份。向量只在同一个
// (model_id, model_version) 里可比，所以它同时也是 asset_faces 的隔离键；
// 检测器只影响"哪些脸被收录"，不改变向量语义，因此单独记账而不进键。
type faceIndexTarget struct {
	ModelID         string
	ModelVersion    string
	DetectorID      string
	DetectorVersion string
}

// faceIndexRun 承载一次遍历的游标与计数。
type faceIndexRun struct {
	manager *Manager
	session *librarySession
	target  faceIndexTarget
	status  FaceIndexStatus

	consecutiveFailures int
	lastPublishedAt     time.Time
	sinceCluster        int
}

// FaceIndex 返回最近一次人脸索引的状态快照。
func (m *Manager) FaceIndex() FaceIndexStatus {
	m.faceIndexMu.Lock()
	defer m.faceIndexMu.Unlock()
	return cloneFaceIndexStatus(m.faceIndex)
}

// StartFaceIndex 在后台开始（或续跑）人脸索引。已经在跑时是幂等的：
// 重复点击不会开出第二条遍历，返回当前快照即可。
func (m *Manager) StartFaceIndex() (FaceIndexStatus, error) {
	return m.startFaceIndex(nil)
}

// startFaceIndex 是 StartFaceIndex 与 StartPeopleIndex 共用的实现：filter 为 nil
// 时遍历全部候选照片，否则只处理范围内的照片。
func (m *Manager) startFaceIndex(filter *faceIndexFilter) (FaceIndexStatus, error) {
	return m.startRecognitionIndex(filter, "people")
}

func (m *Manager) startRecognitionIndex(filter *faceIndexFilter, kind string) (FaceIndexStatus, error) {
	session, err := m.currentSession()
	if err != nil {
		return m.FaceIndex(), err
	}
	m.faceIndexMu.Lock()
	if m.faceIndexRun {
		status := cloneFaceIndexStatus(m.faceIndex)
		m.faceIndexMu.Unlock()
		return status, nil
	}
	m.faceIndexRun = true
	m.faceIndex = FaceIndexStatus{State: FaceIndexStateRunning, Kind: kind, UpdatedAt: unixMillis(time.Now())}
	// 任务自己的上下文：库关闭不应该在写一半时把库从下面抽走，
	// 但 CancelFaceIndex 必须能立刻叫停。
	ctx, cancel := context.WithCancel(context.WithoutCancel(session.ctx))
	m.faceIndexCancel = cancel
	m.faceIndexWait.Add(1)
	m.faceIndexMu.Unlock()
	go func() {
		defer m.faceIndexWait.Done()
		defer cancel()
		defer m.endFaceIndexRun()
		m.runRecognitionIndex(ctx, session, filter, kind)
	}()
	return m.FaceIndex(), nil
}

// CancelFaceIndex 在当前照片处理完后停下；已经入库的结果全部保留，
// 下次 StartFaceIndex 会从断点继续。
func (m *Manager) CancelFaceIndex() error {
	m.faceIndexMu.Lock()
	cancel := m.faceIndexCancel
	m.faceIndexMu.Unlock()
	if cancel == nil {
		return nil
	}
	cancel()
	return nil
}

func (m *Manager) endFaceIndexRun() {
	m.faceIndexMu.Lock()
	m.faceIndexRun = false
	m.faceIndexCancel = nil
	m.faceIndexMu.Unlock()
}

// cancelFaceIndexRun 供 Close 使用：叫停并等它退出，避免库关了任务还在写。
func (m *Manager) cancelFaceIndexRun() {
	m.faceIndexMu.Lock()
	cancel := m.faceIndexCancel
	m.faceIndexMu.Unlock()
	if cancel != nil {
		cancel()
	}
	m.faceIndexWait.Wait()
}

// publishFaceIndexStatus 记录快照并发进度事件（无打开的库时只记录）。
func (m *Manager) publishFaceIndexStatus(status FaceIndexStatus) FaceIndexStatus {
	status.UpdatedAt = unixMillis(time.Now())
	m.faceIndexMu.Lock()
	m.faceIndex = cloneFaceIndexStatus(status)
	stored := cloneFaceIndexStatus(m.faceIndex)
	m.faceIndexMu.Unlock()
	m.emitFaceIndexStatus(stored)
	return stored
}

func (m *Manager) emitFaceIndexStatus(status FaceIndexStatus) {
	if m.emit == nil {
		return
	}
	session, err := m.currentSession()
	if err != nil {
		return
	}
	payload := cloneFaceIndexStatus(status)
	m.emitSessionEventWith(session, faceIndexEventKind, localLibraryEventPayload{FaceIndex: &payload})
}

// cloneFaceIndexStatus 返回给调用方的永远是一个填好的状态：零值（从未跑过）
// 归一化成 idle，免得界面拿到空字符串。
func cloneFaceIndexStatus(status FaceIndexStatus) FaceIndexStatus {
	if status.State == "" {
		status.State = FaceIndexStateIdle
	}
	return status
}

// runFaceIndex 是任务的入口：确定模型身份、列出候选照片、交给 faceIndexRun。
func (m *Manager) runFaceIndex(ctx context.Context, session *librarySession, filter *faceIndexFilter) {
	m.runRecognitionIndex(ctx, session, filter, "people")
}

func (m *Manager) runRecognitionIndex(ctx context.Context, session *librarySession, filter *faceIndexFilter, kind string) {
	dbCtx := context.WithoutCancel(session.ctx)
	startedAt := time.Now().UTC()
	var target faceIndexTarget
	var err error
	if kind == "animals" {
		target, err = m.prepareAnimalIndex(ctx, session)
		dbCtx = ctx
	} else {
		target, err = session.store.faceIndexTarget(dbCtx)
	}
	if err != nil {
		m.finishRecognitionIndexStartup(ctx, kind, err, startedAt, target)
		log.Printf("[local-library] face index unavailable: %v", err)
		return
	}
	assets, err := session.store.listFaceIndexAssets(dbCtx)
	if err != nil {
		m.finishRecognitionIndexStartup(ctx, kind, err, startedAt, target)
		log.Printf("[local-library] face index listing failed: %v", err)
		return
	}
	assets = filter.apply(assets)
	run := &faceIndexRun{
		manager: m,
		session: session,
		target:  target,
		status: FaceIndexStatus{
			Kind:            kind,
			State:           FaceIndexStateRunning,
			ModelID:         target.ModelID,
			ModelVersion:    target.ModelVersion,
			DetectorID:      target.DetectorID,
			DetectorVersion: target.DetectorVersion,
			Total:           len(assets),
			StartedAt:       &startedAt,
		},
	}
	m.publishFaceIndexStatus(run.status)
	run.process(ctx, dbCtx, assets)
}

// process 遍历候选照片。取消只在照片边界检查：一张照片要么整张入库、
// 要么完全不算，不会留下半张。
func (r *faceIndexRun) process(ctx context.Context, dbCtx context.Context, assets []faceIndexAsset) {
	startedAt := time.Now()
	for _, asset := range assets {
		if ctx.Err() != nil {
			r.finish(FaceIndexStateCanceled, "", time.Since(startedAt))
			return
		}
		var result faceIndexAssetResult
		var err error
		if r.status.Kind == "animals" {
			result, err = r.indexAnimalAsset(ctx, asset)
		} else {
			result, err = r.indexAsset(ctx, dbCtx, asset)
		}
		if err != nil {
			if ctx.Err() != nil || indexErrorIsCancellation(err) {
				r.finish(FaceIndexStateCanceled, "", time.Since(startedAt))
				return
			}
			r.status.Failed++
			if result.Fatal {
				r.consecutiveFailures++
			} else {
				r.consecutiveFailures = 0
			}
			if r.consecutiveFailures >= faceIndexConsecutiveFailureLimit {
				r.publish(true)
				r.finish(FaceIndexStateFailed, fmt.Sprintf("推理服务连续 %d 次失败：%v", r.consecutiveFailures, err), time.Since(startedAt))
				return
			}
			r.status.Processed++
			r.status.CurrentPath = asset.RelativePath
			r.publish(false)
			continue
		}
		r.consecutiveFailures = 0
		r.status.Processed++
		r.status.CurrentPath = asset.RelativePath
		if result.Skipped {
			r.status.Skipped++
		} else {
			r.status.Indexed++
			r.status.Faces += result.Faces
			r.sinceCluster++
			if r.sinceCluster >= faceIndexClusterInterval {
				r.sinceCluster = 0
				if err := r.rebuildClusters(ctx); err != nil {
					state := FaceIndexStateFailed
					if indexErrorIsCancellation(err) {
						state = FaceIndexStateCanceled
					}
					r.finish(state, err.Error(), time.Since(startedAt))
					return
				}
			}
		}
		r.publish(false)
	}
	if err := ctx.Err(); err != nil {
		r.finish(FaceIndexStateCanceled, "", time.Since(startedAt))
		return
	}
	if r.status.Kind == "animals" {
		if err := r.rebuildClusters(ctx); err != nil {
			state := FaceIndexStateFailed
			if indexErrorIsCancellation(err) {
				state = FaceIndexStateCanceled
			}
			r.finish(state, err.Error(), time.Since(startedAt))
			return
		}
	}
	r.finish(FaceIndexStateCompleted, "", time.Since(startedAt))
}

// indexAsset 处理一张照片，返回它是否被跳过、分析出几张脸。
//
// 两级跳过门（design §4.3）：先比 (file_size, mtime)，一样就完全不解码；不一样
// 再算文件内容哈希，哈希一样说明只是被重写过（重新导出、复制、改 EXIF 之外的
// 元数据），已有的人脸继续有效，只刷新记账。
func (r *faceIndexRun) indexAsset(ctx context.Context, dbCtx context.Context, asset faceIndexAsset) (faceIndexAssetResult, error) {
	record, exists, err := r.session.store.faceIndexStatus(dbCtx, asset.ID, r.target.ModelID, r.target.ModelVersion)
	if err != nil {
		return faceIndexAssetResult{}, err
	}
	// 失败过的行要重试：上次可能是推理服务没起来，文件本身没问题。
	if exists && record.Status != faceIndexStatusFailed &&
		record.FileSize == asset.ByteSize && record.FileMTime == asset.ModifiedAtNS {
		return faceIndexAssetResult{Skipped: true}, nil
	}
	path, err := resolveWithinRoot(r.session.root, asset.RelativePath)
	if err != nil {
		return faceIndexAssetResult{}, r.recordFailure(dbCtx, asset, "", err)
	}
	fileHash, err := hashFileHex(path)
	if err != nil {
		return faceIndexAssetResult{}, r.recordFailure(dbCtx, asset, "", err)
	}
	contentHash := faceIndexContentHash(fileHash)
	if exists && record.Status != faceIndexStatusFailed && record.ContentHash == contentHash {
		err := r.session.store.upsertFaceIndexStatus(dbCtx, faceIndexStatusRecord{
			AssetID:      asset.ID,
			ModelID:      r.target.ModelID,
			ModelVersion: r.target.ModelVersion,
			ContentHash:  contentHash,
			Status:       faceIndexStatusSkipped,
			FaceCount:    record.FaceCount,
			FileSize:     asset.ByteSize,
			FileMTime:    asset.ModifiedAtNS,
			IndexedAt:    record.IndexedAt,
			UpdatedAt:    faceIndexNow(),
		})
		if err != nil {
			return faceIndexAssetResult{}, err
		}
		return faceIndexAssetResult{Skipped: true}, nil
	}
	result, err := r.manager.analyzeFaceImage(ctx, path, asset.Orientation)
	if err != nil {
		if ctx.Err() != nil {
			// 取消不是这张照片的错，不该给它记一笔失败。
			return faceIndexAssetResult{}, ctx.Err()
		}
		fatal := faceIndexInferenceFatal(err)
		return faceIndexAssetResult{Fatal: fatal}, r.recordFailure(dbCtx, asset, contentHash, err)
	}
	faces, err := buildFaceRecords(asset.ID, r.target, result.Faces)
	if err != nil {
		return faceIndexAssetResult{}, r.recordFailure(dbCtx, asset, contentHash, err)
	}
	if err := r.session.store.replaceAssetFaces(dbCtx, asset.ID, r.target.ModelID, r.target.ModelVersion, faces); err != nil {
		return faceIndexAssetResult{}, err
	}
	now := faceIndexNow()
	if err := r.session.store.upsertFaceIndexStatus(dbCtx, faceIndexStatusRecord{
		AssetID:      asset.ID,
		ModelID:      r.target.ModelID,
		ModelVersion: r.target.ModelVersion,
		ContentHash:  contentHash,
		Status:       faceIndexStatusReady,
		FaceCount:    len(faces),
		FileSize:     asset.ByteSize,
		FileMTime:    asset.ModifiedAtNS,
		IndexedAt:    now,
		UpdatedAt:    now,
	}); err != nil {
		return faceIndexAssetResult{}, err
	}
	return faceIndexAssetResult{Faces: len(faces)}, nil
}

// recordFailure 给这一张记账并把它写进 status 行，然后返回原始错误，让调用方决定
// 是继续还是中止。零人脸不是失败：status=ready、face_count=0。
func (r *faceIndexRun) recordFailure(dbCtx context.Context, asset faceIndexAsset, contentHash string, cause error) error {
	record := faceIndexStatusRecord{
		AssetID:      asset.ID,
		ModelID:      r.target.ModelID,
		ModelVersion: r.target.ModelVersion,
		ContentHash:  contentHash,
		Status:       faceIndexStatusFailed,
		ErrorText:    truncateIndexError(cause),
		FileSize:     asset.ByteSize,
		FileMTime:    asset.ModifiedAtNS,
		UpdatedAt:    faceIndexNow(),
	}
	if err := r.session.store.upsertFaceIndexStatus(dbCtx, record); err != nil {
		log.Printf("[local-library] face index failure record %s: %v", asset.RelativePath, err)
	}
	log.Printf("[local-library] face index asset failed path=%s err=%v", asset.RelativePath, cause)
	return cause
}

// rebuildClusters 是渐进聚类的挂点（Step6 接入）。没有接入时什么也不做——
// 索引的推进不该因为聚类还没实现而停下来。
func (r *faceIndexRun) rebuildClusters(ctx context.Context) error {
	if r.manager.rebuildPersonGroups == nil {
		return nil
	}
	targets := []faceIndexTarget{r.target}
	if r.status.Kind == "animals" {
		targets = []faceIndexTarget{animalSpeciesTarget(r.target, "cat"), animalSpeciesTarget(r.target, "dog")}
	}
	for _, target := range targets {
		if err := r.checkSession(ctx); err != nil {
			return err
		}
		if err := r.manager.rebuildPersonGroups(ctx, r.session, target.ModelID, target.ModelVersion); err != nil {
			return err
		}
	}
	return nil
}

// publish 节流地发进度；force 用于阶段结束。
func (r *faceIndexRun) publish(force bool) {
	if !force && time.Since(r.lastPublishedAt) < faceIndexProgressInterval {
		return
	}
	r.lastPublishedAt = time.Now()
	r.status = r.manager.publishFaceIndexStatus(r.status)
}

func (r *faceIndexRun) finish(state, errorText string, elapsed time.Duration) {
	finishedAt := time.Now().UTC()
	r.status.State = state
	r.status.ErrorText = errorText
	r.status.CurrentPath = ""
	r.status.FinishedAt = &finishedAt
	r.status = r.manager.publishFaceIndexStatus(r.status)
	log.Printf("[local-library] face index %s root=%s processed=%d indexed=%d skipped=%d failed=%d faces=%d elapsed=%s",
		state, r.session.root, r.status.Processed, r.status.Indexed, r.status.Skipped, r.status.Failed, r.status.Faces, elapsed.Round(time.Millisecond))
}

// finishFaceIndex 处理"任务还没开始就失败"的路径（模型没装、列不出资产）。
func (m *Manager) finishFaceIndex(status FaceIndexStatus) {
	finishedAt := time.Now().UTC()
	if status.State != FaceIndexStateCanceled {
		status.State = FaceIndexStateFailed
	}
	status.FinishedAt = &finishedAt
	if status.StartedAt == nil {
		started := finishedAt
		status.StartedAt = &started
	}
	m.publishFaceIndexStatus(status)
}

func (m *Manager) finishRecognitionIndexStartup(ctx context.Context, kind string, cause error, startedAt time.Time, target faceIndexTarget) {
	state, errorText := FaceIndexStateFailed, cause.Error()
	if ctx.Err() != nil || indexErrorIsCancellation(cause) {
		state, errorText = FaceIndexStateCanceled, ""
	}
	m.finishFaceIndex(FaceIndexStatus{Kind: kind, State: state, ModelID: target.ModelID, ModelVersion: target.ModelVersion, ErrorText: errorText, StartedAt: &startedAt})
}

// faceIndexAssetResult 是单张照片的处理结果。Fatal 表示"推理服务本身坏了"，
// 连续出现就要中止整任务；其余错误只记这一张的账。
type faceIndexAssetResult struct {
	Faces   int
	Skipped bool
	Fatal   bool
}

// faceIndexInferenceFatal 区分「这台机器的人脸推理彻底不可用」与「这张照片
// 有问题」。只有两种错误是照片自己的问题：插件拒绝这张缓冲区（DECODE_FAILED）
// 与参数不合法（BAD_REQUEST）。其余（模型缺失、运行时崩溃、协议断裂、甚至连
// 错误码都没有的进程死亡）都属于服务层面，连续出现就该停下来。
func faceIndexInferenceFatal(err error) bool {
	switch FaceInferenceErrorCode(err) {
	case FaceInferenceCodeDecodeFailed, FaceInferenceCodeBadRequest:
		return false
	default:
		return true
	}
}

// faceIndexContentHash 把文件哈希与管线版本绑在一起：换了过滤/对齐实现却没有
// 换模型时，库里的旧向量必须重算，否则新旧向量混在一起做相似度。
func faceIndexContentHash(fileHash string) string {
	digest := sha256.New()
	digest.Write([]byte("face-index"))
	digest.Write([]byte{0})
	digest.Write([]byte(faceIndexPipelineVersion))
	digest.Write([]byte{0})
	digest.Write([]byte(fileHash))
	return hex.EncodeToString(digest.Sum(nil))
}

// faceIDFor 生成一张脸的稳定 id。人脸向量会在每次重算时整张照片地替换，而
// 检测顺序对同一文件+同一模型是确定的，所以下标是稳定的；用哈希而不是拼接
// 是为了让 id 里不带路径（路径会变，用户纠正不该跟着失效）。
func faceIDFor(assetID AssetID, modelID, modelVersion string, position int) string {
	digest := sha256.New()
	digest.Write([]byte(string(assetID)))
	digest.Write([]byte{0})
	digest.Write([]byte(modelID))
	digest.Write([]byte{0})
	digest.Write([]byte(modelVersion))
	digest.Write([]byte{0})
	digest.Write([]byte(fmt.Sprintf("%d", position)))
	return "face_" + hex.EncodeToString(digest.Sum(nil))[:24]
}

// buildFaceRecords 把人脸分析结果转成待落库的行。五点用 JSON 存：它是给人看的
// （框选预览、调试），向量才是被计算的。
func buildFaceRecords(assetID AssetID, target faceIndexTarget, faces []faceAnalysisFace) ([]faceRecord, error) {
	records := make([]faceRecord, 0, len(faces))
	now := faceIndexNow()
	for position, face := range faces {
		landmarks, err := json.Marshal(face.Landmarks)
		if err != nil {
			return nil, fmt.Errorf("人脸五点无法序列化（位置 %d）: %w", position, err)
		}
		records = append(records, faceRecord{
			FaceID:        faceIDFor(assetID, target.ModelID, target.ModelVersion, position),
			AssetID:       assetID,
			ModelID:       target.ModelID,
			ModelVersion:  target.ModelVersion,
			BBoxX:         face.BoxX,
			BBoxY:         face.BoxY,
			BBoxW:         face.BoxWidth,
			BBoxH:         face.BoxHeight,
			LandmarksJSON: string(landmarks),
			Confidence:    face.Confidence,
			Quality:       face.Quality,
			Embedding:     encodeEmbedding(face.Embedding),
			CreatedAt:     now,
		})
	}
	return records, nil
}

// truncateIndexError 限制错误文本长度：它要落库，也可能是别人写的
// （人脸/向量插件、解码器），不该让一行撑爆表。人脸与向量两条索引共用它。
func truncateIndexError(err error) string {
	if err == nil {
		return ""
	}
	text := err.Error()
	const limit = 500
	if len(text) <= limit {
		return text
	}
	return text[:limit]
}

// indexErrorIsCancellation 供测试与调用方判断"这是取消不是失败"。
func indexErrorIsCancellation(err error) bool {
	return err != nil && (errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded))
}

// ReanalyzeAssetFaces 强制重跑单张照片的人脸分析，跳过两级跳过门，返回这次算出的
// 人脸数（0 也是有效结果：这张确实没有脸，而不是「没算过」）。
//
// 与整库索引共用同一套模型身份、几何过滤与落库路径，唯一的区别就是「不看增量」：
// 手动触发要的正是「这张已经算过也再算一遍」。它服务两类场景——补偿历史遗漏的照片
// （当时推理服务没起来，或同一条内容被旧算法算成零人脸），以及调参 / 换模型后的单张验证。
//
// 收尾必须重建一次人物分组：新算出的脸只写进 asset_faces，归属关系在
// person_group_faces 里，而信息栏的「人物」区块读的正是后者，不重建就仍然是空的。
func (m *Manager) ReanalyzeAssetFaces(id AssetID) (int, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return 0, err
	}
	dbCtx := context.WithoutCancel(session.ctx)
	target, err := session.store.faceIndexTarget(dbCtx)
	if err != nil {
		return 0, err
	}
	source, found, err := session.store.faceReanalyzeSourceByID(dbCtx, id)
	if err != nil {
		return 0, err
	}
	if !found {
		return 0, newError(ErrAssetNotFound, "资源不存在", map[string]any{"assetId": id})
	}
	if source.Availability != "active" {
		return 0, newError(ErrAssetNotFound, "仅可分析当前可用的资产", map[string]any{"assetId": id})
	}
	// 只有图片有脸；可播放媒体和非媒体文件交给解码器只会得到噪声。人脸分析
	// 直接解码文件本身的像素，插件专属格式（如 .3fr，靠预览插件出 JPEG 缩略图）
	// 宿主解码不了，因此同样拒绝，而不是让它变成一条解码失败记录。
	if source.Category != CategoryImage || !IsBuiltinImageExtension(source.Extension) {
		return 0, newError(ErrInvalidPath, "该资产不支持人脸分析", map[string]any{"assetId": id, "category": source.Category})
	}
	asset := source.Asset
	path, err := resolveWithinRoot(session.root, asset.RelativePath)
	if err != nil {
		return 0, err
	}
	result, err := m.analyzeFaceImage(session.ctx, path, asset.Orientation)
	if err != nil {
		return 0, err
	}
	faces, err := buildFaceRecords(asset.ID, target, result.Faces)
	if err != nil {
		return 0, err
	}
	if err := session.store.replaceAssetFaces(dbCtx, asset.ID, target.ModelID, target.ModelVersion, faces); err != nil {
		return 0, err
	}
	// 记账必须与索引流水线一致：漏写这一行，下一次整库分析会以为这张从没算过而重算；
	// 内容哈希写错则会让人脸与文件版本对不上。
	fileHash, err := hashFileHex(path)
	if err != nil {
		return 0, err
	}
	now := faceIndexNow()
	if err := session.store.upsertFaceIndexStatus(dbCtx, faceIndexStatusRecord{
		AssetID:      asset.ID,
		ModelID:      target.ModelID,
		ModelVersion: target.ModelVersion,
		ContentHash:  faceIndexContentHash(fileHash),
		Status:       faceIndexStatusReady,
		FaceCount:    len(faces),
		FileSize:     asset.ByteSize,
		FileMTime:    asset.ModifiedAtNS,
		IndexedAt:    now,
		UpdatedAt:    now,
	}); err != nil {
		return 0, err
	}
	if m.rebuildPersonGroups != nil {
		if err := m.rebuildPersonGroups(session.ctx, session, target.ModelID, target.ModelVersion); err != nil {
			// 聚类失败不回滚已经入库的人脸：下次重建会重来。
			log.Printf("[local-library] face re-analyze cluster rebuild failed: %v", err)
		}
	}
	return len(faces), nil
}

// faceIndexFilter 把一次遍历限制在部分照片上（人物视图的「分析这几张 / 这个
// 文件夹」）。nil 表示整库。过滤发生在候选列表之上，两级跳过门与增量记账
// 都不受影响：范围小只是这次少走几张，已经入库的结果照样复用。
type faceIndexFilter struct {
	kind   string
	ids    map[AssetID]struct{}
	folder string
}

// apply 返回范围内的照片。nil 过滤器原样返回。
func (f *faceIndexFilter) apply(assets []faceIndexAsset) []faceIndexAsset {
	if f == nil {
		return assets
	}
	filtered := make([]faceIndexAsset, 0, len(assets))
	for _, asset := range assets {
		switch f.kind {
		case "assetIds":
			if _, ok := f.ids[asset.ID]; !ok {
				continue
			}
		case "folder":
			relative := strings.ReplaceAll(asset.RelativePath, "\\", "/")
			if relative != f.folder && !strings.HasPrefix(relative, f.folder+"/") {
				continue
			}
		}
		filtered = append(filtered, asset)
	}
	return filtered
}

// normalizePeopleIndexScope 校验并归一化索引范围。空 kind 与 "all" 都表示整库
// （前端「开始分析」不带参数时就该分析全部）。
func normalizePeopleIndexScope(scope PeopleIndexScope) (*faceIndexFilter, error) {
	switch kind := strings.TrimSpace(scope.Kind); kind {
	case "", "all":
		return nil, nil
	case "assetIds", "assets":
		ids := make(map[AssetID]struct{}, len(scope.AssetIDs))
		for _, id := range scope.AssetIDs {
			if trimmed := strings.TrimSpace(string(id)); trimmed != "" {
				ids[AssetID(trimmed)] = struct{}{}
			}
		}
		if len(ids) == 0 {
			return nil, newError(ErrInvalidScope, "按照片分析时必须指定至少一张照片", nil)
		}
		return &faceIndexFilter{kind: "assetIds", ids: ids}, nil
	case "folder":
		// 分隔符先统一再修剪斜杠：Windows 上来的范围是 `\trips\2024\`，先 Trim
		// 前斜杠等于没修，匹配会全部落空。
		folder := strings.Trim(strings.ReplaceAll(strings.TrimSpace(scope.Folder), "\\", "/"), "/")
		if folder == "" {
			return nil, newError(ErrInvalidScope, "按文件夹分析时必须指定文件夹", nil)
		}
		return &faceIndexFilter{kind: "folder", folder: folder}, nil
	default:
		return nil, newError(ErrInvalidScope, "分析范围无效", map[string]any{"kind": kind})
	}
}
