package local_library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"strings"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

// 语义向量索引（设计文档 §4.2 / §4.6 / §4.7 的宿主侧那一半）。
//
// 结构与 face_index.go 一一对应：单飞槽位、可取消的 goroutine、节流的进度事件、
// 两级跳过门、逐张记成功/失败、取消后能接着跑。刻意不做的有两件：
//
//   - 没有聚类。人脸要聚成「人物」，语义向量只服务检索，向量本身就是结果。
//   - 没有「扫描完自动全量跑图」。单张 50×50 实测 4.4 s，一万张约 12.3 h（设计
//     文档 §5.5），挂在扫描之后等于给每次导入加一段看不见的天级任务。图像路径
//     只在用户显式发起时跑，TextOnly 是那条便宜且安全的降级路径（设计文档 §7.7）。
//
// 两条路径（图像 / 文本）是分开的，不混跑：TextOnly 为真时连文件都不读。它们也
// 存在不同的向量空间里（见 embeddingModelVersionFrom），所以先跑文本再跑图像不会
// 互相覆盖。

const embeddingIndexEventKind = "embedding_index_status"

const (
	EmbeddingIndexStateIdle      = "idle"
	EmbeddingIndexStateRunning   = "running"
	EmbeddingIndexStateCompleted = "completed"
	EmbeddingIndexStateFailed    = "failed"
	EmbeddingIndexStateCanceled  = "canceled"
)

const (
	embeddingIndexStatusPending = "pending"
	embeddingIndexStatusReady   = "ready"
	embeddingIndexStatusFailed  = "failed"
	embeddingIndexStatusSkipped = "skipped"
)

// embeddingIndexPipelineVersion 参与两条路径的输入哈希。预处理方式一变（换长边、
// 换文本拼接格式、换归一化方式）就涨它，让旧向量作废，而不必假装换了个模型。
const embeddingIndexPipelineVersion = "1"

// embeddingIndexDefaultGrid / embeddingIndexMinGrid 只是宿主侧兜底：真正的值来自
// 插件声明（EmbeddingModelSpecs.Grid）。26 是设计文档 §5.5 实测的下限——16×16 会让
// 视觉图的 ScatterElements 越界，插件自己也会在 Image 里拒收，所以宿主提前拦住，
// 免得每一张都白跑一个来回再记一次 failed。
const (
	embeddingIndexDefaultGrid = 50
	embeddingIndexMinGrid     = 26
)

// embeddingIndexConsecutiveFailureLimit 与 faces 同值：连续多次「不是这张图的错」
// 的推理失败，说明是服务本身的问题，继续跑只是把整库记成 failed 并浪费几小时。
const embeddingIndexConsecutiveFailureLimit = 3

// embeddingIndexProgressInterval 是进度事件的最小间隔。批量索引动辄几万次调用，
// 每次都发事件会把前端淹掉；与 faces 一样留成 var，测试可以清零以获得逐步事件。
var embeddingIndexProgressInterval = 200 * time.Millisecond

// embeddingIndexDocumentPrompt 是文本路径使用的任务前缀名（设计文档 §2.4）。
// 前缀长什么样由插件决定，宿主只传名字——这正是「插件换变体不用发宿主」的一半。
const embeddingIndexDocumentPrompt = "document"

// face_image.go 的长边与插件契约里的长边必须一致：宿主把这条管线的产物直接递给
// 插件，一旦两边漂移，插件会以 BAD_REQUEST 拒收每一张图。两者当前都是 1024，这里
// 用编译期断言把巧合固定下来（差非零就索引越界编译失败）。
var _ = [1]struct{}{}[faceAnalysisMaxEdge-storage_plugins.EmbeddingMaxEdge]

// EmbeddingIndexStatus 是一轮向量批处理的进度快照。字段与 FaceIndexStatus 对齐，
// 去掉了 detector / faces（语义向量没有检测器，也没有「一张图几个向量」），加上
// Dim / Grid / TextOnly：它们连同 ModelID / ModelVersion 才是这批向量的空间定义。
type EmbeddingIndexStatus struct {
	State        string     `json:"state"`
	ModelID      string     `json:"modelId,omitempty"`
	ModelVersion string     `json:"modelVersion,omitempty"`
	Dim          int        `json:"dim,omitempty"`
	Grid         int        `json:"grid,omitempty"`
	TextOnly     bool       `json:"textOnly,omitempty"`
	Total        int        `json:"total"`
	Processed    int        `json:"processed"`
	Indexed      int        `json:"indexed"`
	Skipped      int        `json:"skipped"`
	Failed       int        `json:"failed"`
	CurrentPath  string     `json:"currentPath,omitempty"`
	ErrorText    string     `json:"errorText,omitempty"`
	StartedAt    *time.Time `json:"startedAt,omitempty"`
	FinishedAt   *time.Time `json:"finishedAt,omitempty"`
	UpdatedAt    int64      `json:"updatedAt"`

	// Spaces 是库里**真实存在**的向量空间（读 asset_embeddings，不读状态表：一行向量
	// 都没有的空间对检索没有意义，而状态表里可能只留着失败过的记账行），Stored 是它们的
	// 向量总数。两者由 EmbeddingIndexWithSpaces 在读取时现算，**不随进度事件发布**。
	//
	// 之所以要单独有这一对：上面那些字段是进程内一次运行的快照，重开 app 之后全归零，
	// 于是「这个库已经编了几万条向量」会被显示成「未开始」。库文件里的这张表才是真相。
	// 空表示「这个库还没有向量」，不是「读不出来」——读不出来只会发生在库没打开时，
	// 而那时界面根本不会显示某个库的索引状态。
	Spaces []EmbeddingIndexSpace `json:"spaces,omitempty"`
	Stored int                   `json:"stored"`
}

// EmbeddingIndexSpace 是库里一个向量空间的摘要：空间定义 + 已入库条数。Grid 与 TextOnly
// 从 model_version 的派生串里解析（embeddingSearchSpaceShape），解析不出来时 Grid 为 0。
type EmbeddingIndexSpace struct {
	ModelID      string `json:"modelId"`
	ModelVersion string `json:"modelVersion"`
	Dim          int    `json:"dim"`
	Grid         int    `json:"grid,omitempty"`
	TextOnly     bool   `json:"textOnly,omitempty"`
	Count        int    `json:"count"`
}

// EmbeddingIndexScope 选择这一轮要编码什么。零值就是「全库、图像路径、插件默认档」。
//
//   - AssetIDs 非空时只跑这些照片（界面上「对选中项建索引」）；留空表示全库。
//   - TextOnly 为真时只走文本路径，**完全不碰图像**。这是设计文档 §7.7 的降级路径：
//     只编标题 / 文件名 / 备注，几毫秒一张。
//   - Grid 留 0 用插件声明的默认网格，否则必须不小于插件声明的下限；文本路径不使用。
//   - Dim 留 0 用插件声明的默认维度（设计文档 §4.6 定为 256）。
//   - ModelID / ModelVersion 留空时由插件声明派生（revision + variant + 网格 + 维度 +
//     模态）；显式指定只用于把结果钉到某个已知空间（迁移或测试）。
type EmbeddingIndexScope struct {
	AssetIDs     []AssetID `json:"assetIds,omitempty"`
	TextOnly     bool      `json:"textOnly,omitempty"`
	Grid         int       `json:"grid,omitempty"`
	Dim          int       `json:"dim,omitempty"`
	ModelID      string    `json:"modelId,omitempty"`
	ModelVersion string    `json:"modelVersion,omitempty"`
}

// embeddingIndexTarget 是一轮批处理的向量空间定义。ModelID + ModelVersion 是落库的
// 隔离键，Dim / Grid / TextOnly 决定算法与输入形状，Prompt 是文本路径的任务前缀名。
type embeddingIndexTarget struct {
	ModelID      string
	ModelVersion string
	Dim          int
	Grid         int
	TextOnly     bool
	Prompt       string
}

// embeddingIndexRun 是一轮运行的本地状态。它只被自己的 goroutine 摸，所以不需要锁；
// 对外可见的快照始终经 publishEmbeddingIndexStatus 走 Manager 的互斥量。
type embeddingIndexRun struct {
	manager             *Manager
	session             *librarySession
	client              *embeddingInferenceClient
	target              embeddingIndexTarget
	status              EmbeddingIndexStatus
	consecutiveFailures int
	lastPublishedAt     time.Time
}

// embeddingIndexAssetResult 是一张照片的处理结论。Skipped 与 Fatal 分开，是因为
// 「跳过」要算成功，「推理服务挂了」要计入连续失败。
type embeddingIndexAssetResult struct {
	Skipped bool
	Fatal   bool
}

// embeddingIndexInput 是一条待编码输入：要么是文本，要么是 ≤1024 长边的 RGB8 图像。
// hash 是这条输入的指纹，用于第二级跳过门。
type embeddingIndexInput struct {
	title string
	text  string
	image *faceAnalysisImage
	hash  string
}

// EmbeddingIndex 返回当前快照；不触发任何工作，界面轮询得起。
func (m *Manager) EmbeddingIndex() EmbeddingIndexStatus {
	m.embeddingIndexMu.Lock()
	defer m.embeddingIndexMu.Unlock()
	return cloneEmbeddingIndexStatus(m.embeddingIndex)
}

// EmbeddingIndexWithSpaces 返回进度快照，并附上库里**真实存在**的向量空间（Spaces / Stored）。
// 界面靠它回答「这个库到底编过没有」：EmbeddingIndex 那些字段是进程内一次运行的快照，
// 重开 app 之后全部归零，而 asset_embeddings 这张表在库文件里。
//
// 读不到库（没打开）或查询失败时只返回快照，不强报 0 条：那是「还不知道」。库没打开时
// 界面根本不会显示某个库的索引状态（状态栏只在库打开时存在），所以不需要额外的
// 「已知 / 未知」标志。
func (m *Manager) EmbeddingIndexWithSpaces(ctx context.Context) EmbeddingIndexStatus {
	status := m.EmbeddingIndex()
	session, err := m.currentSession()
	if err != nil {
		return status
	}
	spaces, err := session.store.listEmbeddingSpaces(ctx)
	if err != nil {
		return status
	}
	status.Spaces = spaces
	for _, space := range spaces {
		status.Stored += space.Count
	}
	return status
}

// StartEmbeddingIndex 启动一轮向量批处理。已经在跑时直接返回当前快照（重复点击
// 幂等）。scope 的静态错误在这里同步返回，需要插件声明的错误（网格/维度是否在
// 声明内）只能在 goroutine 里判——与人脸索引同一个取舍，失败会写进 status。
func (m *Manager) StartEmbeddingIndex(scope EmbeddingIndexScope) (EmbeddingIndexStatus, error) {
	filter, err := normalizeEmbeddingIndexScope(scope)
	if err != nil {
		return m.EmbeddingIndex(), err
	}
	session, err := m.currentSession()
	if err != nil {
		return m.EmbeddingIndex(), err
	}
	m.embeddingIndexMu.Lock()
	if m.embeddingIndexRun {
		status := cloneEmbeddingIndexStatus(m.embeddingIndex)
		m.embeddingIndexMu.Unlock()
		return status, nil
	}
	m.embeddingIndexRun = true
	// 任务用 session 的上下文派生，但先摘掉它的取消：关库时由 Close →
	// cancelEmbeddingIndexRun 显式停，而不是让库的取消顺手杀掉一个正在写库的任务。
	ctx, cancel := context.WithCancel(context.WithoutCancel(session.ctx))
	m.embeddingIndexCancel = cancel
	m.embeddingIndexWait.Add(1)
	m.embeddingIndexMu.Unlock()
	go func() {
		defer m.embeddingIndexWait.Done()
		defer cancel()
		defer m.endEmbeddingIndexRun()
		m.runEmbeddingIndex(ctx, session, filter, scope)
	}()
	return m.EmbeddingIndex(), nil
}

// CancelEmbeddingIndex 请求停止当前运行。没有在跑也返回 nil：取消是幂等的。
func (m *Manager) CancelEmbeddingIndex() error {
	m.embeddingIndexMu.Lock()
	cancel := m.embeddingIndexCancel
	m.embeddingIndexMu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

func (m *Manager) endEmbeddingIndexRun() {
	m.embeddingIndexMu.Lock()
	m.embeddingIndexRun = false
	m.embeddingIndexCancel = nil
	m.embeddingIndexMu.Unlock()
}

// cancelEmbeddingIndexRun 停掉并等它退出。关库必须走这里，否则任务会往已经关掉的
// 库连接写向量。
func (m *Manager) cancelEmbeddingIndexRun() {
	m.embeddingIndexMu.Lock()
	cancel := m.embeddingIndexCancel
	m.embeddingIndexMu.Unlock()
	if cancel != nil {
		cancel()
	}
	m.embeddingIndexWait.Wait()
}

func (m *Manager) publishEmbeddingIndexStatus(status EmbeddingIndexStatus) EmbeddingIndexStatus {
	status.UpdatedAt = unixMillis(time.Now())
	m.embeddingIndexMu.Lock()
	m.embeddingIndex = cloneEmbeddingIndexStatus(status)
	stored := cloneEmbeddingIndexStatus(m.embeddingIndex)
	m.embeddingIndexMu.Unlock()
	m.emitEmbeddingIndexStatus(stored)
	return stored
}

func (m *Manager) emitEmbeddingIndexStatus(status EmbeddingIndexStatus) {
	if m.emit == nil {
		return
	}
	session, err := m.currentSession()
	if err != nil {
		return
	}
	payload := cloneEmbeddingIndexStatus(status)
	m.emitSessionEventWith(session, embeddingIndexEventKind, localLibraryEventPayload{EmbeddingIndex: &payload})
}

// cloneEmbeddingIndexStatus 让快照与内部状态互不共享指针。空 State 归一到 idle，
// 这样调用方不必自己判断"从没跑过"与"跑过但状态丢了"。
func cloneEmbeddingIndexStatus(status EmbeddingIndexStatus) EmbeddingIndexStatus {
	if status.State == "" {
		status.State = EmbeddingIndexStateIdle
	}
	return status
}

func (m *Manager) runEmbeddingIndex(ctx context.Context, session *librarySession, filter *embeddingIndexFilter, scope EmbeddingIndexScope) {
	// 库可能在这一轮里被关掉，写向量必须用不随库取消的上下文；真正的停止信号是
	// 任务自己的 ctx。
	dbCtx := context.WithoutCancel(session.ctx)
	startedAt := time.Now().UTC()
	client, err := m.requireEmbeddingInference()
	if err != nil {
		m.finishEmbeddingIndex(EmbeddingIndexStatus{State: EmbeddingIndexStateFailed, ErrorText: err.Error(), StartedAt: &startedAt})
		return
	}
	declaration, err := client.declaration(ctx)
	if err != nil {
		m.finishEmbeddingIndex(EmbeddingIndexStatus{State: EmbeddingIndexStateFailed, ErrorText: err.Error(), StartedAt: &startedAt})
		return
	}
	target, err := embeddingIndexTargetFrom(declaration, scope)
	if err != nil {
		m.finishEmbeddingIndex(EmbeddingIndexStatus{State: EmbeddingIndexStateFailed, ErrorText: err.Error(), StartedAt: &startedAt})
		log.Printf("[local-library] embedding index target: %v", err)
		return
	}
	assets, err := session.store.listEmbeddingIndexAssets(dbCtx)
	if err != nil {
		m.finishEmbeddingIndex(EmbeddingIndexStatus{
			State:        EmbeddingIndexStateFailed,
			ModelID:      target.ModelID,
			ModelVersion: target.ModelVersion,
			Dim:          target.Dim,
			Grid:         target.Grid,
			TextOnly:     target.TextOnly,
			ErrorText:    err.Error(),
			StartedAt:    &startedAt,
		})
		return
	}
	assets = filter.apply(assets)
	run := &embeddingIndexRun{
		manager: m,
		session: session,
		client:  client,
		target:  target,
		status: EmbeddingIndexStatus{
			State:        EmbeddingIndexStateRunning,
			ModelID:      target.ModelID,
			ModelVersion: target.ModelVersion,
			Dim:          target.Dim,
			Grid:         target.Grid,
			TextOnly:     target.TextOnly,
			Total:        len(assets),
			StartedAt:    &startedAt,
		},
	}
	m.publishEmbeddingIndexStatus(run.status)
	run.process(ctx, dbCtx, assets)
}

func (r *embeddingIndexRun) process(ctx context.Context, dbCtx context.Context, assets []embeddingIndexAsset) {
	started := time.Now()
	for _, asset := range assets {
		// 取消只在照片边界检查：一张照片要么整张编完，要么整张不算。
		if ctx.Err() != nil {
			r.finish(EmbeddingIndexStateCanceled, "", time.Since(started))
			return
		}
		result, err := r.indexAsset(ctx, dbCtx, asset)
		if err != nil {
			if ctx.Err() != nil || indexErrorIsCancellation(err) {
				r.finish(EmbeddingIndexStateCanceled, "", time.Since(started))
				return
			}
			r.status.Failed++
			if result.Fatal {
				r.consecutiveFailures++
			} else {
				r.consecutiveFailures = 0
			}
			if r.consecutiveFailures >= embeddingIndexConsecutiveFailureLimit {
				r.publish(true)
				r.finish(EmbeddingIndexStateFailed, fmt.Sprintf("向量推理服务连续 %d 次失败：%v", r.consecutiveFailures, err), time.Since(started))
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
		}
		r.publish(false)
	}
	r.finish(EmbeddingIndexStateCompleted, "", time.Since(started))
}

// indexAsset 处理一张照片，内含两级跳过门。
//
// 第一级（大小 + mtime）只对图像路径成立：图像的输入就是文件本身，两者都没变且
// 上次成功就不必读文件。文本路径没有这一级——它的输入来自 display_title / notes，
// 改这些列不会动文件 mtime，只有第二级的输入哈希才诚实。
//
// 第二级是输入哈希：哈希一致**且上次不是 failed** 才算数。failed 的行永远重试，
// 否则一次偶发失败会被自己的失败记录永久「跳过」。
func (r *embeddingIndexRun) indexAsset(ctx context.Context, dbCtx context.Context, asset embeddingIndexAsset) (embeddingIndexAssetResult, error) {
	record, exists, err := r.session.store.assetEmbeddingStatus(dbCtx, asset.ID, r.target.ModelID, r.target.ModelVersion)
	if err != nil {
		return embeddingIndexAssetResult{}, err
	}
	if exists && !r.target.TextOnly && record.Status != embeddingIndexStatusFailed &&
		record.FileSize == asset.ByteSize && record.FileMTime == asset.ModifiedAtNS {
		return embeddingIndexAssetResult{Skipped: true}, nil
	}
	input, err := r.inputFor(ctx, asset)
	if err != nil {
		if ctx.Err() != nil {
			return embeddingIndexAssetResult{}, ctx.Err()
		}
		return embeddingIndexAssetResult{}, r.recordFailure(dbCtx, asset, "", err)
	}
	if exists && record.Status != embeddingIndexStatusFailed &&
		record.ContentHash != "" && record.ContentHash == input.hash {
		if err := r.session.store.upsertAssetEmbeddingStatus(dbCtx, assetEmbeddingStatusRecord{
			AssetID:      asset.ID,
			ModelID:      r.target.ModelID,
			ModelVersion: r.target.ModelVersion,
			ContentHash:  input.hash,
			Status:       embeddingIndexStatusSkipped,
			Dim:          r.target.Dim,
			Grid:         r.target.Grid,
			FileSize:     asset.ByteSize,
			FileMTime:    asset.ModifiedAtNS,
			// 保留上一次真正编码的时间戳：跳过不是重新编码。
			IndexedAt: record.IndexedAt,
			UpdatedAt: embeddingIndexNow(),
		}); err != nil {
			return embeddingIndexAssetResult{}, err
		}
		return embeddingIndexAssetResult{Skipped: true}, nil
	}
	vector, err := r.encode(ctx, input)
	if err != nil {
		if ctx.Err() != nil {
			return embeddingIndexAssetResult{}, ctx.Err()
		}
		return embeddingIndexAssetResult{Fatal: embeddingIndexInferenceFatal(err)}, r.recordFailure(dbCtx, asset, input.hash, err)
	}
	now := embeddingIndexNow()
	if err := r.session.store.upsertAssetEmbedding(dbCtx, assetEmbeddingRecord{
		AssetID:      asset.ID,
		ModelID:      r.target.ModelID,
		ModelVersion: r.target.ModelVersion,
		Dim:          r.target.Dim,
		Embedding:    encodeEmbedding(vector),
		CreatedAt:    now,
	}); err != nil {
		return embeddingIndexAssetResult{}, err
	}
	if err := r.session.store.upsertAssetEmbeddingStatus(dbCtx, assetEmbeddingStatusRecord{
		AssetID:      asset.ID,
		ModelID:      r.target.ModelID,
		ModelVersion: r.target.ModelVersion,
		ContentHash:  input.hash,
		Status:       embeddingIndexStatusReady,
		Dim:          r.target.Dim,
		Grid:         r.target.Grid,
		FileSize:     asset.ByteSize,
		FileMTime:    asset.ModifiedAtNS,
		IndexedAt:    now,
		UpdatedAt:    now,
	}); err != nil {
		return embeddingIndexAssetResult{}, err
	}
	return embeddingIndexAssetResult{}, nil
}

// inputFor 准备这一张照片的输入。文本路径完全不读文件；图像路径复用 face_image.go
// 那条「读文件 → 解码 → 缩到长边 ≤1024 → RGB8」的现成管线，不另造解码器。
func (r *embeddingIndexRun) inputFor(ctx context.Context, asset embeddingIndexAsset) (embeddingIndexInput, error) {
	if r.target.TextOnly {
		return embeddingTextInput(asset), nil
	}
	path, err := resolveWithinRoot(r.session.root, asset.RelativePath)
	if err != nil {
		return embeddingIndexInput{}, err
	}
	image, err := faceImageForAnalysis(ctx, path, asset.Orientation)
	if err != nil {
		return embeddingIndexInput{}, err
	}
	fileHash, err := hashFileHex(path)
	if err != nil {
		return embeddingIndexInput{}, err
	}
	return embeddingIndexInput{
		image: &image,
		hash:  embeddingContentHash("image", fileHash),
	}, nil
}

// encode 把一条输入交给插件，并把返回值收敛成「正好 dim 维、范数为 1」的向量。
func (r *embeddingIndexRun) encode(ctx context.Context, input embeddingIndexInput) ([]float32, error) {
	if input.image != nil {
		response, err := r.client.image(ctx, EmbeddingInferenceImageRequest{
			Image: EmbeddingInferenceImage{Width: input.image.Width, Height: input.image.Height, RGB: input.image.RGB},
			Grid:  r.target.Grid,
			Dim:   r.target.Dim,
		})
		if err != nil {
			return nil, err
		}
		return embeddingVectorForSpace(response, r.target.Dim)
	}
	response, err := r.client.text(ctx, EmbeddingInferenceTextRequest{
		Prompt: r.target.Prompt,
		Title:  input.title,
		Text:   input.text,
		Dim:    r.target.Dim,
	})
	if err != nil {
		return nil, err
	}
	return embeddingVectorForSpace(response, r.target.Dim)
}

func (r *embeddingIndexRun) recordFailure(dbCtx context.Context, asset embeddingIndexAsset, contentHash string, cause error) error {
	if err := r.session.store.upsertAssetEmbeddingStatus(dbCtx, assetEmbeddingStatusRecord{
		AssetID:      asset.ID,
		ModelID:      r.target.ModelID,
		ModelVersion: r.target.ModelVersion,
		ContentHash:  contentHash,
		Status:       embeddingIndexStatusFailed,
		Dim:          r.target.Dim,
		Grid:         r.target.Grid,
		ErrorText:    truncateIndexError(cause),
		FileSize:     asset.ByteSize,
		FileMTime:    asset.ModifiedAtNS,
		UpdatedAt:    embeddingIndexNow(),
	}); err != nil {
		log.Printf("[local-library] embedding index failure record %s: %v", asset.ID, err)
	}
	log.Printf("[local-library] embedding index asset failed path=%s err=%v", asset.RelativePath, cause)
	return cause
}

// publish 节流发进度。force 用于终态与失败路径：那几条必须立刻可见。
func (r *embeddingIndexRun) publish(force bool) {
	if !force && time.Since(r.lastPublishedAt) < embeddingIndexProgressInterval {
		return
	}
	r.lastPublishedAt = time.Now()
	r.status = r.manager.publishEmbeddingIndexStatus(r.status)
}

func (r *embeddingIndexRun) finish(state string, errorText string, elapsed time.Duration) {
	finishedAt := time.Now().UTC()
	r.status.State = state
	r.status.ErrorText = errorText
	r.status.CurrentPath = ""
	r.status.FinishedAt = &finishedAt
	r.publish(true)
	log.Printf("[local-library] embedding index %s root=%s dim=%d grid=%d textOnly=%t processed=%d indexed=%d skipped=%d failed=%d elapsed=%s",
		state, r.session.root, r.target.Dim, r.target.Grid, r.target.TextOnly,
		r.status.Processed, r.status.Indexed, r.status.Skipped, r.status.Failed,
		elapsed.Round(time.Millisecond))
}

// finishEmbeddingIndex 是「还没开跑就失败」的收尾（没开库、插件没接上、声明无效）。
// 它没有运行实例，所以直接构造一个终态快照。
func (m *Manager) finishEmbeddingIndex(status EmbeddingIndexStatus) {
	finishedAt := time.Now().UTC()
	status.State = EmbeddingIndexStateFailed
	status.FinishedAt = &finishedAt
	if status.StartedAt == nil {
		status.StartedAt = &finishedAt
	}
	m.publishEmbeddingIndexStatus(status)
	log.Printf("[local-library] embedding index failed: %s", status.ErrorText)
}

// embeddingIndexTargetFrom 把插件声明 + 用户选择合成这一轮的向量空间。换档（变体 /
// revision / 网格 / 维度 / 模态）全部体现在 model_version 上（见 embeddingModelVersionFrom），
// 所以「换模型 ⇒ 全量重算」不需要任何额外的失效逻辑。
func embeddingIndexTargetFrom(declaration storage_plugins.EmbeddingModelSpecs, scope EmbeddingIndexScope) (embeddingIndexTarget, error) {
	// 后端自己声明只吃文本时，用户的「全库（含图像）」不能把它掰回来：远程端点没有视觉
	// 塔，硬塞像素只会拿到一条与图像无关的向量，而且看起来还挺像那么回事。
	if declaration.TextOnly {
		scope.TextOnly = true
	}
	dim := scope.Dim
	if dim <= 0 {
		dim = declaration.Dims.Default
	}
	if dim <= 0 {
		dim = declaration.Dims.Native
	}
	if dim <= 0 {
		return embeddingIndexTarget{}, newError(ErrInvalidScope, "embedding 插件没有声明向量维度", nil)
	}
	if choices := declaration.Dims.Choices; len(choices) > 0 && !containsInt(choices, dim) {
		return embeddingIndexTarget{}, newError(ErrInvalidScope, fmt.Sprintf("向量维度 %d 不在插件声明的可选维度 %v 内", dim, choices), nil)
	}
	grid := scope.Grid
	if grid <= 0 {
		grid = declaration.Grid.Default
	}
	if grid <= 0 {
		grid = embeddingIndexDefaultGrid
	}
	floor := declaration.Grid.Min
	if floor < embeddingIndexMinGrid {
		// 插件声明的下限比宿主已知的崩溃阈值还低时，取两者较大值：16×16 会让插件
		// 自己的视觉图越界，那是插件的 bug，但没必要让整库在它上面浪费几小时。
		floor = embeddingIndexMinGrid
	}
	if grid < floor {
		return embeddingIndexTarget{}, newError(ErrInvalidScope, fmt.Sprintf("图像网格 %d 小于允许的下限 %d", grid, floor), nil)
	}
	prompt := ""
	if scope.TextOnly {
		prompt = embeddingIndexDocumentPrompt
		if len(declaration.Prompts) > 0 && !containsString(declaration.Prompts, prompt) {
			return embeddingIndexTarget{}, newError(ErrInvalidScope, fmt.Sprintf("embedding 插件没有声明 %q 任务前缀（声明为 %v）", prompt, declaration.Prompts), nil)
		}
	}
	modelID := strings.TrimSpace(scope.ModelID)
	if modelID == "" {
		modelID = embeddingModelIDFrom(declaration)
	}
	modelVersion := strings.TrimSpace(scope.ModelVersion)
	if modelVersion == "" {
		modelVersion = embeddingModelVersionFrom(declaration, grid, dim, scope.TextOnly)
	}
	return embeddingIndexTarget{
		ModelID:      modelID,
		ModelVersion: modelVersion,
		Dim:          dim,
		Grid:         grid,
		TextOnly:     scope.TextOnly,
		Prompt:       prompt,
	}, nil
}

// embeddingModelIDFrom 用插件的引擎名做空间 id。引擎名缺失时退到 variant，再退到
// 一个固定串——宁可有一个难看的键，也不要在随机 id 上建库。
func embeddingModelIDFrom(declaration storage_plugins.EmbeddingModelSpecs) string {
	if name := strings.TrimSpace(declaration.Engine.Name); name != "" {
		return name
	}
	if variant := strings.TrimSpace(declaration.Variant); variant != "" {
		return variant
	}
	return "embedding"
}

// embeddingModelVersionFrom 把决定向量空间的一切拼成派生串：插件 revision（缺失时用
// 引擎版本）、variant、维度，图像路径再加上网格，最后是模态。
//
// 为什么这些都要进字符串：表的主键是 (asset_id, model_id, model_version)，跳过门按
// 主键查行——只要派生串变了，旧行就查不到，于是整库重编，而旧空间的向量仍按旧键
// 留在库里可读。模态必须进串，否则「先跑文本再跑图像」会覆盖同一行；网格只对图像
// 有意义，所以文本空间不包含它（改网格不该让文本向量作废）。
func embeddingModelVersionFrom(declaration storage_plugins.EmbeddingModelSpecs, grid, dim int, textOnly bool) string {
	parts := make([]string, 0, 5)
	if revision := strings.TrimSpace(declaration.Revision); revision != "" {
		parts = append(parts, revision)
	} else if version := strings.TrimSpace(declaration.Engine.Version); version != "" {
		parts = append(parts, version)
	}
	if variant := strings.TrimSpace(declaration.Variant); variant != "" {
		parts = append(parts, variant)
	}
	parts = append(parts, fmt.Sprintf("d%d", dim))
	if textOnly {
		parts = append(parts, "txt")
	} else {
		parts = append(parts, fmt.Sprintf("g%d", grid), "img")
	}
	return strings.Join(parts, "+")
}

// embeddingTextInput 把界面里人可读的字段拼成一条文本输入。设计文档 §2.4 的前缀由
// 插件按 prompt 名加，宿主只提供 title 与 content 两段；文件名与备注都合进 content，
// 因为「改过标题/备注却搜不出来」是最容易踩到的坑。标签（tags）刻意没进来：它来自
// 另一张表，改标签不会触发这里能看到的任何信号，混进同一个哈希只会让跳过门失真。
func embeddingTextInput(asset embeddingIndexAsset) embeddingIndexInput {
	title := strings.TrimSpace(asset.DisplayTitle)
	fields := make([]string, 0, 2)
	for _, value := range []string{asset.FileName, asset.Notes} {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			fields = append(fields, trimmed)
		}
	}
	content := strings.Join(fields, " ")
	return embeddingIndexInput{
		title: title,
		text:  content,
		hash:  embeddingContentHash("text", embeddingIndexDocumentPrompt, title, content),
	}
}

// embeddingContentHash 把「这条输入到底是什么」折成一个十六进制串。模态与流水线版本
// 都参与，所以换预处理方式会让旧向量作废，而不是被跳过门当成「没变」放过。
func embeddingContentHash(modality string, parts ...string) string {
	hash := sha256.New()
	for _, part := range append([]string{"embedding-index", embeddingIndexPipelineVersion, modality}, parts...) {
		hash.Write([]byte(part))
		hash.Write([]byte{0})
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// embeddingVectorForSpace 把插件返回值收敛成「正好 dim 维、L2 范数为 1」。插件回的是
// 未归一化的原向量（设计文档 §4.2 把归一化留给宿主），所以不能信它的 Norm：截断会
// 改变范数，归一化必须在截断之后。原生 768 维被要求 256 维时按 MRL 的定义取前 256
// 维（Matryoshka 的前缀就是它的低维子空间）。
func embeddingVectorForSpace(response EmbeddingInferenceVector, dim int) ([]float32, error) {
	vector := response.Embedding
	if len(vector) == 0 {
		return nil, fmt.Errorf("embedding 插件返回了空向量")
	}
	if dim > 0 && len(vector) > dim {
		vector = vector[:dim]
	}
	if dim > 0 && len(vector) != dim {
		return nil, fmt.Errorf("embedding 插件返回的向量维度 %d 与请求的 %d 不一致", len(vector), dim)
	}
	normalized := l2NormalizedVector(vector)
	if embeddingVectorIsZero(normalized) {
		// 零向量没有方向，存进去会让余弦比较产出 NaN，整条检索结果都会坏掉。
		return nil, fmt.Errorf("embedding 插件返回了零向量，无法用于比较")
	}
	return normalized, nil
}

func embeddingVectorIsZero(vector []float32) bool {
	for _, value := range vector {
		if value != 0 {
			return false
		}
	}
	return true
}

// embeddingIndexInferenceFatal 判断一次失败是不是「服务本身的问题」。BAD_REQUEST、
// DECODE_FAILED 是这一张图自己的错，RATE_LIMITED 是「现在别问了」——三者都只跳过这一
// 条（限流的那条下次重跑会补上），不发散成整轮中止。其余（插件挂了、模型缺失、上游
// 5xx、内部错误）算致命，连续几次就停下——不然一张坏图后面还跟着几千张白跑的图。
func embeddingIndexInferenceFatal(err error) bool {
	switch EmbeddingInferenceErrorCode(err) {
	case EmbeddingInferenceCodeBadRequest,
		EmbeddingInferenceCodeDecodeFailed,
		EmbeddingInferenceCodeRateLimited:
		return false
	default:
		return true
	}
}

// embeddingIndexFilter 把一次遍历限制在选中的照片上（nil 表示整库）。过滤发生在候选
// 列表之上，两级跳过门与增量记账都不受影响：范围小只是这次少走几张。
type embeddingIndexFilter struct {
	ids map[AssetID]struct{}
}

func (f *embeddingIndexFilter) apply(assets []embeddingIndexAsset) []embeddingIndexAsset {
	if f == nil || len(f.ids) == 0 {
		return assets
	}
	filtered := make([]embeddingIndexAsset, 0, len(f.ids))
	for _, asset := range assets {
		if _, ok := f.ids[asset.ID]; ok {
			filtered = append(filtered, asset)
		}
	}
	return filtered
}

// normalizeEmbeddingIndexScope 校验 scope 并把 AssetIDs 折成过滤器。负数网格/维度
// 是笔误而不是「用默认值」（默认值的写法是留 0），所以在这里同步报错，而不是等到
// goroutine 里变成一个只有日志能看到的失败。
func normalizeEmbeddingIndexScope(scope EmbeddingIndexScope) (*embeddingIndexFilter, error) {
	if scope.Grid < 0 {
		return nil, newError(ErrInvalidScope, "图像网格不能为负数", map[string]any{"grid": scope.Grid})
	}
	if scope.Dim < 0 {
		return nil, newError(ErrInvalidScope, "向量维度不能为负数", map[string]any{"dim": scope.Dim})
	}
	if len(scope.AssetIDs) == 0 {
		return nil, nil
	}
	ids := make(map[AssetID]struct{}, len(scope.AssetIDs))
	for _, id := range scope.AssetIDs {
		if id == "" {
			continue
		}
		ids[id] = struct{}{}
	}
	if len(ids) == 0 {
		return nil, newError(ErrInvalidScope, "按选中照片建向量时必须指定至少一张照片", nil)
	}
	return &embeddingIndexFilter{ids: ids}, nil
}

func containsInt(values []int, target int) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}
