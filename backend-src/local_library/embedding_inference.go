package local_library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

// 向量编码算法住在官方 embedding@1 插件里；宿主这边只剩编排。缩放、网格切分与
// 「什么时候该算」在 Go，文本/图像编码走插件，向量入库、维度截断后的再归一化与界面
// 全留在宿主（design.md §4.2）。
//
// 本文件与 face_inference.go 是同一套路：它是 embedding 流水线唯一的插件接缝，负责
// 四件事，别的文件都不用操心：
//
//   - 懒启动：真的要算的时候才向宿主 storage_plugins.Manager 要引擎。管理器负责
//     找插件、拼启动参数、按插件声明授权目录与原生模块（docs/plugin-capabilities.md）。
//   - 空闲退出：最后一次请求算完 embeddingInferenceIdleTimeout 之后停掉插件进程。
//     批量索引期间不会反复重启，随手看两眼之后也不会留一个常驻进程。
//   - 错误码翻译：把插件错误码翻成 EmbeddingInferenceError，让调用方分得清「这一次
//     请求坏了」和「插件整体没了」。
//   - 进程失效即丢弃：插件崩了就换一个新的，不把死管道交给下一次请求。
//
// 为什么宿主不自己跑 ONNX：模型是约 316 MiB 的权重，算法实现是可替换的，而「这些
// 向量属于哪个库、能不能比较」是我们的数据。把编码器放进插件让第三方能够替换它，
// 同时宿主仍然独占向量语义（维度、归一化、入库键）。分词器由宿主随 ONNX 运行时一起
// 供给（设计文档 §4.4），所以插件包保持零依赖。

// 插件错误码，与插件 lib/protocol.js 的 ERROR_CODES 一一对应。
const (
	EmbeddingInferenceCodeModelMissing      = "MODEL_MISSING"
	EmbeddingInferenceCodeModelHashMismatch = "MODEL_HASH_MISMATCH"
	EmbeddingInferenceCodeDecodeFailed      = "DECODE_FAILED"
	EmbeddingInferenceCodeInferFailed       = "INFER_FAILED"
	EmbeddingInferenceCodeUnsupported       = "UNSUPPORTED"
	EmbeddingInferenceCodeBadRequest        = "BAD_REQUEST"
	EmbeddingInferenceCodeInternal          = "INTERNAL"
	EmbeddingInferenceCodeUnavailable       = "INFERENCE_UNAVAILABLE"
	EmbeddingInferenceCodeDownloadFailed    = "MODEL_DOWNLOAD_FAILED"
	// EmbeddingInferenceCodeModelsPaused 是宿主自己产生的「不是失败」：用户中途换了
	// 精度档位或换了编码后端，旧档的下载已经没意义，宿主主动停掉。已下载的字节全部
	// 保留在 .part 里，切回该档位会接着续传。它不在 embeddingInferencePluginCodes
	// 里——插件没有资格报这个码。
	EmbeddingInferenceCodeModelsPaused = "INFERENCE_MODELS_PAUSED"
	// 下面两个只有远程后端会产生。它们与插件码的区别是「不是内容的错，是两端之间
	// 的通道的错」：宿主据此决定是重试、还是停掉整轮。
	EmbeddingInferenceCodeRateLimited = "RATE_LIMITED"
	EmbeddingInferenceCodeUpstream    = "UPSTREAM_ERROR"
)

// EmbeddingInferenceRuntimeEnv 让冒烟测试与开发构建指定随包的 ONNX 原生运行时目录
// （与分词器共用同一棵树）。正式安装包由宿主配置目录决定。
const EmbeddingInferenceRuntimeEnv = "MO_GALLERY_EMBEDDING_INFERENCE_RUNTIME"

// embeddingInferenceIdleTimeout 是插件进程的空闲寿命。与 faces 一样是 5 分钟：一次
// 批量索引中途不会被重启，索引结束 5 分钟后进程退出。
const embeddingInferenceIdleTimeout = 5 * time.Minute

// embeddingInferencePluginCodes 是插件有权使用的错误码。插件报别的码，或者宿主在帧、
// 进程、超时层面失败，一律算「插件不可用」：调用方该停下来，而不是把账记到这一次
// 请求的内容上。
var embeddingInferencePluginCodes = map[string]bool{
	EmbeddingInferenceCodeModelMissing:      true,
	EmbeddingInferenceCodeModelHashMismatch: true,
	EmbeddingInferenceCodeDecodeFailed:      true,
	EmbeddingInferenceCodeInferFailed:       true,
	EmbeddingInferenceCodeUnsupported:       true,
	EmbeddingInferenceCodeBadRequest:        true,
	EmbeddingInferenceCodeInternal:          true,
}

// EmbeddingInferenceError 带一个可判定的错误码。
type EmbeddingInferenceError struct {
	Code    string
	Message string
	// Cause 保留原始错误。翻译会改写错误码，但调用方仍要能问出底下的
	// context.DeadlineExceeded / transport 错误，所以这里必须留一条链。
	Cause error
}

func (e *EmbeddingInferenceError) Error() string { return e.Code + ": " + e.Message }

func (e *EmbeddingInferenceError) Unwrap() error { return e.Cause }

// EmbeddingInferenceErrorCode 返回错误链上第一个错误码；没有码时返回空串。
func EmbeddingInferenceErrorCode(err error) string {
	var target *EmbeddingInferenceError
	if errors.As(err, &target) {
		return target.Code
	}
	return ""
}

func embeddingInferenceErrorf(code, format string, args ...any) *EmbeddingInferenceError {
	return &EmbeddingInferenceError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// embeddingInferenceErrorFromPlugin 把插件（或传输层）的错误翻成 embedding 错误。
//
// 插件自己回的错带 string code，直接透传；其余（进程没了、帧乱序、超时、请求根本
// 没送到）只能算「插件不可用」。这条分界线决定了调用方是丢掉这一次请求还是停掉整轮。
func embeddingInferenceErrorFromPlugin(err error) *EmbeddingInferenceError {
	if err == nil {
		return nil
	}
	// 已经是本包的错就不再翻一次：远程后端直接给出带码的错误（RATE_LIMITED 一类），
	// 再走一遍插件码白名单只会把它压成「不可用」，还会顺手丢掉引擎。
	var typed *EmbeddingInferenceError
	if errors.As(err, &typed) {
		return typed
	}
	if code := strings.ToUpper(storage_plugins.PluginFailureCode(err)); embeddingInferencePluginCodes[code] {
		return &EmbeddingInferenceError{Code: code, Message: err.Error(), Cause: err}
	}
	return &EmbeddingInferenceError{Code: EmbeddingInferenceCodeUnavailable, Message: err.Error(), Cause: err}
}

// EmbeddingInferenceModelStatus 是某个模型文件在磁盘上的状态。插件只报「在不在、
// 体积对不对」：316 MiB 的哈希比它防的漂移贵，而安装时下载器已经按 sha256 校验过一次。
//
// 与 FaceInferenceModelStatus 不同的是这里没有 Version（embedding@1 不在单文件上声明
// 版本）也没有实际体积（插件不上报，体积不符已经由 SizeMatches 概括）。
type EmbeddingInferenceModelStatus struct {
	ID                string `json:"id"`
	Kind              string `json:"kind"`
	File              string `json:"file"`
	Present           bool   `json:"present"`
	SizeMatches       bool   `json:"sizeMatches"`
	ExpectedSizeBytes int64  `json:"expectedSizeBytes"`
}

// EmbeddingInferenceHealth 是设置页的探活结果。Node/Platform/Arch 由插件上报，用来
// 在排查「原生模块加载失败」时区分平台与 Node 版本。
type EmbeddingInferenceHealth struct {
	PluginID  string                          `json:"pluginId"`
	Version   string                          `json:"version"`
	Engine    string                          `json:"engine"`
	EngineVer string                          `json:"engineVersion"`
	Protocol  int                             `json:"protocol"`
	Node      string                          `json:"node"`
	Platform  string                          `json:"platform"`
	Arch      string                          `json:"arch"`
	ModelsDir string                          `json:"modelsDir"`
	Models    []EmbeddingInferenceModelStatus `json:"models"`
	Ready     bool                            `json:"ready"`
}

// EmbeddingInferenceModel 是「一个该在磁盘上的模型文件」的完整描述：下载地址、体积、
// 哈希、许可。它是宿主导出的安装规格；插件只负责声明，下载与校验由宿主做，因为
// embedding@1 插件对模型目录只有读权限。
type EmbeddingInferenceModel struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Version    string `json:"version"`
	File       string `json:"file"`
	Path       string `json:"path"`
	SizeBytes  int64  `json:"sizeBytes"`
	SHA256     string `json:"sha256"`
	License    string `json:"license"`
	LicenseURL string `json:"licenseUrl"`
	Source     string `json:"source"`
}

// EmbeddingInferenceModels 是一次权威校验的结果。Manifest 只作历史审计字段保留：
// 插件取代 sidecar 之后不再有 models.manifest.json，因此恒为 nil。
type EmbeddingInferenceModels struct {
	Models        []EmbeddingInferenceModel `json:"models"`
	ManifestFound bool                      `json:"manifestFound"`
	Manifest      json.RawMessage           `json:"manifest,omitempty"`
}

// EmbeddingInferenceEngine 是宿主 embedding@1 运行时暴露给编码流水线的最小接口。
// *storage_plugins.EmbeddingRuntime 天然满足它，测试里也有进程内的替身。
type EmbeddingInferenceEngine interface {
	Text(ctx context.Context, request storage_plugins.EmbeddingTextRequest) (storage_plugins.EmbeddingVector, error)
	Image(ctx context.Context, request storage_plugins.EmbeddingImageRequest) (storage_plugins.EmbeddingVector, error)
	Health(ctx context.Context) (storage_plugins.EmbeddingHealth, error)
	ModelSpecs() storage_plugins.EmbeddingModelSpecs
	Close() error
}

// EmbeddingInferenceProvider 由宿主注入：要一个活着的引擎，外加「空闲时关掉它」的回调。
type EmbeddingInferenceProvider func(ctx context.Context) (EmbeddingInferenceEngine, func(), error)

// EmbeddingInferenceFromManager 把插件管理器的引擎句柄接成 provider。放在这里，是为了
// 让根包只做一次显式转换，而不必知道引擎的具体类型。
func EmbeddingInferenceFromManager(handle func(context.Context) (*storage_plugins.EmbeddingRuntime, func(), error)) EmbeddingInferenceProvider {
	return func(ctx context.Context) (EmbeddingInferenceEngine, func(), error) {
		engine, stop, err := handle(ctx)
		if err != nil {
			return nil, nil, err
		}
		if engine == nil {
			return nil, stop, nil
		}
		return engine, stop, nil
	}
}

// embeddingInferenceGate 是「最多 N 个调用同时在飞」的闸门。用自写的而不是固定容量
// channel，是因为容量必须能在运行时改：本地插件恒为 1（ONNX 会话不可重入），远程后端
// 要 4–8 才能把 HTTP 往返摊薄。换后端时可能有调用正卡在等在飞名额上，所以不能简单地
// 换一个新 channel——那会让老的等待者永远醒不过来。
type embeddingInferenceGate struct {
	mu      sync.Mutex
	limit   int
	active  int
	waiters []chan struct{}
}

func newEmbeddingInferenceGate(limit int) *embeddingInferenceGate {
	if limit < 1 {
		limit = 1
	}
	return &embeddingInferenceGate{limit: limit}
}

// setLimit 调整并发上限。调大就立刻放行排队者，调小只影响后续放行。
func (g *embeddingInferenceGate) setLimit(limit int) {
	if limit < 1 {
		limit = 1
	}
	g.mu.Lock()
	g.limit = limit
	g.wakeLocked()
	g.mu.Unlock()
}

func (g *embeddingInferenceGate) acquire(ctx context.Context) error {
	g.mu.Lock()
	if g.active < g.limit {
		g.active++
		g.mu.Unlock()
		return nil
	}
	wait := make(chan struct{})
	g.waiters = append(g.waiters, wait)
	g.mu.Unlock()

	select {
	case <-wait:
		return nil
	case <-ctx.Done():
		g.mu.Lock()
		queued := false
		for i, w := range g.waiters {
			if w == wait {
				g.waiters = append(g.waiters[:i], g.waiters[i+1:]...)
				queued = true
				break
			}
		}
		g.mu.Unlock()
		if queued {
			return ctx.Err()
		}
		// 已经在退出前被唤醒了：名额已经算给我们，必须还回去，否则并发上限会越用
		// 越少。
		<-wait
		g.release()
		return ctx.Err()
	}
}

func (g *embeddingInferenceGate) release() {
	g.mu.Lock()
	if g.active > 0 {
		g.active--
	}
	g.wakeLocked()
	g.mu.Unlock()
}

// wakeLocked 把空出来的名额直接转给排队者：active 不减，由被唤醒的那个负责 release。
func (g *embeddingInferenceGate) wakeLocked() {
	for len(g.waiters) > 0 && g.active < g.limit {
		wait := g.waiters[0]
		g.waiters = g.waiters[1:]
		g.active++
		close(wait)
	}
}

// embeddingInferenceClient 是流水线看到的引擎句柄：懒启动、限流、空闲退出、错误码翻译
// 都在这里。它是进程内的，没有子进程管理——那是插件宿主的事。
type embeddingInferenceClient struct {
	mu       sync.Mutex
	provider EmbeddingInferenceProvider
	engine   EmbeddingInferenceEngine
	stop     func()
	idle     *time.Timer
	timeout  time.Duration
	closed   bool
	inflight int
	gate     *embeddingInferenceGate
}

func newEmbeddingInferenceClient(provider EmbeddingInferenceProvider) *embeddingInferenceClient {
	return &embeddingInferenceClient{
		provider: provider,
		timeout:  embeddingInferenceIdleTimeout,
		gate:     newEmbeddingInferenceGate(1),
	}
}

// setMaxInflight 调整同时在飞的调用数。本地插件恒为 1；远程后端用后端配置里的并发。
func (c *embeddingInferenceClient) setMaxInflight(limit int) {
	c.gate.setLimit(limit)
}

// setProvider 换掉引擎来源。已经在跑的引擎保持不动：它属于插件宿主，换 provider
// 不等于要重启插件。
func (c *embeddingInferenceClient) setProvider(provider EmbeddingInferenceProvider) {
	c.mu.Lock()
	c.provider = provider
	c.mu.Unlock()
}

// run 在闸门内把引擎交给 fn，并负责错误码翻译与空闲计时。
func (c *embeddingInferenceClient) run(ctx context.Context, fn func(EmbeddingInferenceEngine) error) error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 插件运行时已关闭")
	}
	provider := c.provider
	c.mu.Unlock()
	if provider == nil {
		return embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 插件运行时尚未配置")
	}
	if err := c.gate.acquire(ctx); err != nil {
		return err
	}
	defer c.gate.release()

	engine, err := c.acquire(ctx, provider)
	if err != nil {
		return err
	}
	c.beginCall()
	defer c.endCall()
	if err := fn(engine); err != nil {
		translated := embeddingInferenceErrorFromPlugin(err)
		if translated.Code == EmbeddingInferenceCodeUnavailable {
			// 引擎不可信了：丢掉它，下一次调用会重新问 provider 要一个。
			c.stopLocked()
		}
		return translated
	}
	return nil
}

// acquire 返回可用引擎，必要时向 provider 懒启动。
func (c *embeddingInferenceClient) acquire(ctx context.Context, provider EmbeddingInferenceProvider) (EmbeddingInferenceEngine, error) {
	c.mu.Lock()
	if c.engine != nil {
		engine := c.engine
		c.mu.Unlock()
		return engine, nil
	}
	c.mu.Unlock()
	engine, stop, err := provider(ctx)
	if err != nil {
		return nil, embeddingInferenceErrorFromPlugin(err)
	}
	if engine == nil {
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 插件运行时尚未就绪")
	}
	c.mu.Lock()
	c.engine = engine
	c.stop = stop
	c.mu.Unlock()
	return engine, nil
}

func (c *embeddingInferenceClient) beginCall() {
	c.mu.Lock()
	c.inflight++
	if c.idle != nil {
		c.idle.Stop()
		c.idle = nil
	}
	c.mu.Unlock()
}

func (c *embeddingInferenceClient) endCall() {
	c.mu.Lock()
	c.inflight--
	c.rearmLocked()
	c.mu.Unlock()
}

// rearmLocked 重新开始空闲计时。只在没有调用在飞的时候才会真的停掉进程。
func (c *embeddingInferenceClient) rearmLocked() {
	if c.idle != nil {
		c.idle.Stop()
		c.idle = nil
	}
	if c.engine == nil || c.closed {
		return
	}
	c.idle = time.AfterFunc(c.timeout, c.onIdle)
}

func (c *embeddingInferenceClient) onIdle() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.inflight > 0 {
		return
	}
	c.stopLocked()
}

// stopLocked 停掉插件进程并忘掉引擎。stop 回调由宿主给出（它会连管理器缓存的句柄
// 一起清掉）；没有回调时退回引擎自己的 Close。
func (c *embeddingInferenceClient) stopLocked() {
	if c.idle != nil {
		c.idle.Stop()
		c.idle = nil
	}
	engine := c.engine
	stop := c.stop
	c.engine = nil
	c.stop = nil
	if engine == nil {
		return
	}
	if stop != nil {
		stop()
		return
	}
	_ = engine.Close()
}

// close 是终态：关掉之后所有调用都报「已关闭」，直到宿主重新 SetEmbeddingInference。
func (c *embeddingInferenceClient) close() {
	c.mu.Lock()
	c.closed = true
	c.stopLocked()
	c.mu.Unlock()
}

func (c *embeddingInferenceClient) isRunning() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.engine != nil
}

// 别名让调用方只认 local_library 的名字，而不必到处 import storage_plugins。
type (
	EmbeddingInferenceImage         = storage_plugins.EmbeddingImage
	EmbeddingInferenceVector        = storage_plugins.EmbeddingVector
	EmbeddingInferenceTextRequest   = storage_plugins.EmbeddingTextRequest
	EmbeddingInferenceImageRequest  = storage_plugins.EmbeddingImageRequest
	EmbeddingInferenceModelSpecList = storage_plugins.EmbeddingModelSpecs
)

// text 编码一段文本。prompt 的任务前缀、dim 的截断档位都由插件声明，宿主只做转发。
func (c *embeddingInferenceClient) text(ctx context.Context, request EmbeddingInferenceTextRequest) (EmbeddingInferenceVector, error) {
	var result EmbeddingInferenceVector
	err := c.run(ctx, func(engine EmbeddingInferenceEngine) error {
		response, err := engine.Text(ctx, request)
		if err != nil {
			return err
		}
		result = response
		return nil
	})
	if err != nil {
		return EmbeddingInferenceVector{}, err
	}
	return result, nil
}

// image 编码一张 RGB8 缓冲。像素直接送进去：gamma、缩放与网格切分由宿主在更上游做完。
func (c *embeddingInferenceClient) image(ctx context.Context, request EmbeddingInferenceImageRequest) (EmbeddingInferenceVector, error) {
	var result EmbeddingInferenceVector
	err := c.run(ctx, func(engine EmbeddingInferenceEngine) error {
		response, err := engine.Image(ctx, request)
		if err != nil {
			return err
		}
		result = response
		return nil
	})
	if err != nil {
		return EmbeddingInferenceVector{}, err
	}
	return result, nil
}

// modelSpecs 返回插件声明并已校验过的模型清单。声明在握手阶段就拿到了，这里不需要
// 额外往返，只是必须拿到一个活着的引擎。
func (c *embeddingInferenceClient) modelSpecs(ctx context.Context) ([]storage_plugins.EmbeddingModelSpec, error) {
	var specs []storage_plugins.EmbeddingModelSpec
	err := c.run(ctx, func(engine EmbeddingInferenceEngine) error {
		declared := engine.ModelSpecs()
		specs = append([]storage_plugins.EmbeddingModelSpec(nil), declared.Models...)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if len(specs) == 0 {
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 插件没有声明任何模型")
	}
	return specs, nil
}

// declaration 返回插件声明的完整请求菜单（dims / grid / prompts / revision /
// variant）。modelSpecs 只回文件清单，而批量索引必须按插件自己声明的网格与维度
// 切档——换档就是换 model_version，所以这里要的正是那一段。
func (c *embeddingInferenceClient) declaration(ctx context.Context) (storage_plugins.EmbeddingModelSpecs, error) {
	var declared storage_plugins.EmbeddingModelSpecs
	err := c.run(ctx, func(engine EmbeddingInferenceEngine) error {
		declared = engine.ModelSpecs()
		return nil
	})
	if err != nil {
		return storage_plugins.EmbeddingModelSpecs{}, err
	}
	if len(declared.Models) == 0 {
		return storage_plugins.EmbeddingModelSpecs{}, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 插件没有声明任何模型")
	}
	return declared, nil
}

// health 探活，并把插件的模型状态与它的声明合并成设置页要的形状。插件按 file 报状态
// （一个模型档位可以拆成图与权重两个文件，没有单一 id），所以这里用文件名做键。
func (c *embeddingInferenceClient) health(ctx context.Context) (EmbeddingInferenceHealth, error) {
	var reported storage_plugins.EmbeddingHealth
	var declared storage_plugins.EmbeddingModelSpecs
	err := c.run(ctx, func(engine EmbeddingInferenceEngine) error {
		response, err := engine.Health(ctx)
		if err != nil {
			return err
		}
		reported = response
		declared = engine.ModelSpecs()
		return nil
	})
	if err != nil {
		return EmbeddingInferenceHealth{}, err
	}
	health := EmbeddingInferenceHealth{
		Engine:    reported.Engine.Name,
		EngineVer: reported.Engine.Version,
		Protocol:  declared.Protocol,
		Node:      reported.Node,
		Platform:  reported.Platform,
		Arch:      reported.Arch,
		ModelsDir: reported.ModelsDir,
		Ready:     reported.Ready,
		Models:    make([]EmbeddingInferenceModelStatus, 0, len(reported.Models)),
	}
	byFile := make(map[string]storage_plugins.EmbeddingModelSpec, len(declared.Models))
	for _, spec := range declared.Models {
		byFile[spec.File] = spec
	}
	for _, entry := range reported.Models {
		spec := byFile[entry.File]
		health.Models = append(health.Models, EmbeddingInferenceModelStatus{
			ID:                spec.ID,
			Kind:              entry.Kind,
			File:              entry.File,
			Present:           entry.Present,
			SizeMatches:       entry.SizeMatches,
			ExpectedSizeBytes: spec.SizeBytes,
		})
	}
	return health, nil
}

// SetEmbeddingInference 把宿主的 embedding 插件引擎接到编码流水线上。可以在启动阶段
// 反复调用：它只换「去哪里要引擎」的方式，不会打断已经在跑的插件进程。真的重启由
// 空闲退出与插件开关负责。
func (m *Manager) SetEmbeddingInference(provider EmbeddingInferenceProvider, modelsDir string) {
	m.embeddingMu.Lock()
	m.embeddingModelsDir = modelsDir
	client := m.embeddingInference
	if client == nil {
		m.embeddingInference = newEmbeddingInferenceClient(provider)
	}
	m.embeddingMu.Unlock()
	if client != nil {
		client.setProvider(provider)
	}
}

// ResetEmbeddingInference 停掉当前引擎（本地后端就是那个插件进程）并忘掉句柄。
//
// 切编码后端时必须先调它：SetEmbeddingInference 只换「去哪儿要引擎」，已经拿到手的那个
// 不会被替换，于是会出现「界面切到模型站、实际还在用本地 ONNX」这种最难查的错位。
func (m *Manager) ResetEmbeddingInference() {
	m.closeEmbeddingInference()
}

// SetEmbeddingConcurrency 调整同时在飞的编码调用数。本地插件必须恒为 1（ONNX 会话不
// 可重入），远程后端用后端配置里的并发上限。句柄还没建时不报错：下次建的时候会用
// 默认的 1，调用方在 SetEmbeddingInference 之后再设一次即可。
func (m *Manager) SetEmbeddingConcurrency(limit int) {
	if client := m.embeddingInferenceClient(); client != nil {
		client.setMaxInflight(limit)
	}
}

// embeddingInferenceClient 返回当前句柄（测试用）。
func (m *Manager) embeddingInferenceClient() *embeddingInferenceClient {
	m.embeddingMu.Lock()
	defer m.embeddingMu.Unlock()
	return m.embeddingInference
}

// closeEmbeddingInference 停掉插件进程并忘掉句柄。下次真正要算的时候会重新向 provider
// 要引擎：库关掉了不代表插件被卸载了。
func (m *Manager) closeEmbeddingInference() {
	m.embeddingMu.Lock()
	client := m.embeddingInference
	m.embeddingInference = nil
	m.embeddingMu.Unlock()
	if client != nil {
		client.close()
	}
}

// requireEmbeddingInference 取当前句柄。宿主还没接上（插件没装/没启用/管理器没初始化）
// 时报 INFERENCE_UNAVAILABLE，界面据此引导用户去装插件。
func (m *Manager) requireEmbeddingInference() (*embeddingInferenceClient, error) {
	m.embeddingMu.Lock()
	client := m.embeddingInference
	m.embeddingMu.Unlock()
	if client == nil {
		return nil, embeddingInferenceErrorf(EmbeddingInferenceCodeUnavailable, "embedding 插件运行时尚未配置")
	}
	return client, nil
}

// EmbeddingInferenceHealth 探活一次 embedding 插件，供设置页显示推理服务状态。
func (m *Manager) EmbeddingInferenceHealth(ctx context.Context) (EmbeddingInferenceHealth, error) {
	client, err := m.requireEmbeddingInference()
	if err != nil {
		return EmbeddingInferenceHealth{}, err
	}
	return client.health(ctx)
}

// EmbeddingModelSpecs 问插件「你需要哪些模型」。声明是权威：宿主不硬编码模型清单，
// 这正是插件换编码器或换档位不需要跟着发宿主版本的原因。
func (m *Manager) EmbeddingModelSpecs(ctx context.Context) ([]EmbeddingInferenceModel, error) {
	client, err := m.requireEmbeddingInference()
	if err != nil {
		return nil, err
	}
	specs, err := client.modelSpecs(ctx)
	if err != nil {
		return nil, err
	}
	dir := m.embeddingModelsDirectory()
	models := make([]EmbeddingInferenceModel, 0, len(specs))
	for _, spec := range specs {
		models = append(models, embeddingInferenceModelFrom(spec, dir))
	}
	return models, nil
}

// VerifyEmbeddingModels 按插件声明核对磁盘上的模型（体积 + sha256），并把结果发布成
// 设置页读的快照。宿主自己做这件事：插件对模型目录只有读权限，也没必要为了一次哈希
// 再把推理进程拉起来。
func (m *Manager) VerifyEmbeddingModels(ctx context.Context) (EmbeddingInferenceModels, error) {
	specs, err := m.embeddingModelSpecList(ctx)
	if err != nil {
		return EmbeddingInferenceModels{}, err
	}
	dir := m.embeddingModelsDirectory()
	verified := EmbeddingInferenceModels{Models: make([]EmbeddingInferenceModel, 0, len(specs))}
	for _, spec := range specs {
		if err := validateEmbeddingModelSpec(spec); err != nil {
			return EmbeddingInferenceModels{}, err
		}
		target := spec.Path
		if target == "" {
			target = filepath.Join(dir, spec.File)
		}
		present, size, err := embeddingModelFileState(target, spec)
		if err != nil {
			return EmbeddingInferenceModels{}, err
		}
		if !present {
			return EmbeddingInferenceModels{}, embeddingInferenceErrorf(
				EmbeddingInferenceCodeModelMissing,
				"模型 %s 尚未安装或校验失败（磁盘 %d 字节，期望 %d）", spec.ID, size, spec.SizeBytes)
		}
		defined := spec
		defined.Path = target
		verified.Models = append(verified.Models, defined)
	}
	m.publishEmbeddingModelsStatus(embeddingModelsStatusFromVerified(verified.Models))
	return verified, nil
}

// embeddingInferenceModelFrom 把插件声明翻成宿主的安装规格（补上磁盘路径）。
func embeddingInferenceModelFrom(spec storage_plugins.EmbeddingModelSpec, dir string) EmbeddingInferenceModel {
	target := ""
	if dir != "" && spec.File != "" {
		target = filepath.Join(dir, filepath.FromSlash(spec.File))
	}
	return EmbeddingInferenceModel{
		ID:         spec.ID,
		Kind:       spec.Kind,
		Version:    spec.Version,
		File:       spec.File,
		Path:       target,
		SizeBytes:  spec.SizeBytes,
		SHA256:     spec.SHA256,
		License:    spec.License,
		LicenseURL: spec.LicenseURL,
		Source:     spec.Source,
	}
}
