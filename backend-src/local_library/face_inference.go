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

// 人脸算法住在官方 faces@1 插件里；宿主这边只剩编排。解码、缩放与几何过滤在 Go
// （face_image.go / face_analyze.go），检测与特征提取走插件，聚类、身份语义、墓碑
// 与界面全留在宿主（design.md §4）。
//
// 本文件是流水线唯一的插件接缝，它负责四件事，别的文件都不用操心：
//
//   - 懒启动：真的要算的时候才向宿主 storage_plugins.Manager 要引擎。管理器负责
//     找插件、拼启动参数、按插件声明授权目录与原生模块（docs/plugin-capabilities.md）。
//   - 空闲退出：最后一张照片算完 faceInferenceIdleTimeout 之后停掉插件进程。批量
//     索引期间不会反复重启，随手看两眼之后也不会留一个常驻进程。
//   - 错误码翻译：把插件错误码翻成 FaceInferenceError，让 faceIndexInferenceFatal
//     分得清「这一张照片坏了」和「插件整体没了」。
//   - 进程失效即丢弃：插件崩了就换一个新的，不把死管道交给下一张照片。
//
// 为什么宿主不自己跑 ONNX：模型是 38.9 MB 的权重，算法实现是可替换的，而「谁是
// 谁」是我们的数据。把算法放进插件让第三方能够替换它，同时宿主仍然独占身份语义。

// 插件错误码，与插件 lib/protocol.js 的 ERROR_CODES 一一对应。
const (
	FaceInferenceCodeModelMissing      = "MODEL_MISSING"
	FaceInferenceCodeModelHashMismatch = "MODEL_HASH_MISMATCH"
	FaceInferenceCodeDecodeFailed      = "DECODE_FAILED"
	FaceInferenceCodeInferFailed       = "INFER_FAILED"
	FaceInferenceCodeUnsupported       = "UNSUPPORTED"
	FaceInferenceCodeBadRequest        = "BAD_REQUEST"
	FaceInferenceCodeInternal          = "INTERNAL"
	FaceInferenceCodeUnavailable       = "INFERENCE_UNAVAILABLE"
	FaceInferenceCodeDownloadFailed    = "MODEL_DOWNLOAD_FAILED"
)

// FaceInferenceRuntimeEnv 让冒烟测试与开发构建指定随包的 ONNX 原生运行时目录。
// 正式安装包由宿主配置目录决定（见 App.applyFaceInferenceSettings）。
const FaceInferenceRuntimeEnv = "MO_GALLERY_FACE_INFERENCE_RUNTIME"

// faceInferenceIdleTimeout 是插件进程的空闲寿命。与旧的 sidecar 一样是 5 分钟：
// 一次批量索引中途不会被重启，索引结束 5 分钟后进程退出。
const faceInferenceIdleTimeout = 5 * time.Minute

// faceInferencePluginCodes 是插件有权使用的错误码。插件报别的码，或者宿主在帧、
// 进程、超时层面失败，一律算「插件不可用」：流水线会停下来，而不是把账记到某张
// 照片上（见 faceIndexInferenceFatal 与 faceIndexConsecutiveFailureLimit）。
var faceInferencePluginCodes = map[string]bool{
	FaceInferenceCodeModelMissing:      true,
	FaceInferenceCodeModelHashMismatch: true,
	FaceInferenceCodeDecodeFailed:      true,
	FaceInferenceCodeInferFailed:       true,
	FaceInferenceCodeUnsupported:       true,
	FaceInferenceCodeBadRequest:        true,
	FaceInferenceCodeInternal:          true,
}

// FaceInferenceError 带一个可判定的错误码。
type FaceInferenceError struct {
	Code    string
	Message string
	// Cause 保留原始错误。翻译会改写错误码，但调用方仍要能问出底下的
	// context.DeadlineExceeded / transport 错误，所以这里必须留一条链。
	Cause error
}

func (e *FaceInferenceError) Error() string { return e.Code + ": " + e.Message }

func (e *FaceInferenceError) Unwrap() error { return e.Cause }

// FaceInferenceErrorCode 返回错误链上第一个错误码；没有码时返回空串。
func FaceInferenceErrorCode(err error) string {
	var target *FaceInferenceError
	if errors.As(err, &target) {
		return target.Code
	}
	return ""
}

func faceInferenceErrorf(code, format string, args ...any) *FaceInferenceError {
	return &FaceInferenceError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// faceInferenceErrorFromPlugin 把插件（或传输层）的错误翻成人脸错误。
//
// 插件自己回的错带 string code，直接透传；其余（进程没了、帧乱序、超时、请求根本
// 没送到）只能算「插件不可用」。这条分界线决定了流水线是跳过一张照片还是中止整轮。
func faceInferenceErrorFromPlugin(err error) *FaceInferenceError {
	if err == nil {
		return nil
	}
	if code := strings.ToUpper(storage_plugins.PluginFailureCode(err)); faceInferencePluginCodes[code] {
		return &FaceInferenceError{Code: code, Message: err.Error(), Cause: err}
	}
	return &FaceInferenceError{Code: FaceInferenceCodeUnavailable, Message: err.Error(), Cause: err}
}

// FaceInferenceModelStatus 是某个模型文件在磁盘上的状态。只报体积不算哈希：37 MiB
// 的哈希比它防的漂移贵，而安装时下载器已经按 sha256 校验过一次。
type FaceInferenceModelStatus struct {
	ID                string `json:"id"`
	Kind              string `json:"kind"`
	Version           string `json:"version"`
	File              string `json:"file"`
	Present           bool   `json:"present"`
	SizeBytes         int64  `json:"sizeBytes"`
	ExpectedSizeBytes int64  `json:"expectedSizeBytes"`
}

// FaceInferenceCacheStatus 是插件私有缓存的用量。它是「随时可由资源库重建」的数据，
// 所以只报数，不参与任何一致性或正确性判断。
type FaceInferenceCacheStatus struct {
	Entries int   `json:"entries"`
	Bytes   int64 `json:"bytes"`
}

// FaceInferenceHealth 是设置页的探活结果。
type FaceInferenceHealth struct {
	PluginID  string                     `json:"pluginId"`
	Version   string                     `json:"version"`
	Engine    string                     `json:"engine"`
	EngineVer string                     `json:"engineVersion"`
	Protocol  int                        `json:"protocol"`
	ModelsDir string                     `json:"modelsDir"`
	Models    []FaceInferenceModelStatus `json:"models"`
	Cache     FaceInferenceCacheStatus   `json:"cache"`
}

// FaceInferenceModel 是「一个该在磁盘上的模型文件」的完整描述：下载地址、体积、
// 哈希、许可。它是宿主导出的安装规格；插件只负责声明，下载与校验由宿主做，因为
// faces@1 插件对模型目录只有读权限。
type FaceInferenceModel struct {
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

// FaceInferenceModels 是一次权威校验的结果。Manifest 只作历史审计字段保留：插件
// 取代 sidecar 之后不再有 models.manifest.json，因此恒为 nil。
type FaceInferenceModels struct {
	Models        []FaceInferenceModel `json:"models"`
	ManifestFound bool                 `json:"manifestFound"`
	Manifest      json.RawMessage      `json:"manifest,omitempty"`
}

// FaceInferenceEngine 是宿主 faces@1 运行时暴露给人脸流水线的最小接口。
// *storage_plugins.FacesRuntime 天然满足它，测试里也有进程内的替身。
type FaceInferenceEngine interface {
	Detect(ctx context.Context, image storage_plugins.FacesImage, scoreThreshold float64) (storage_plugins.FacesDetectResult, error)
	Embed(ctx context.Context, image storage_plugins.FacesImage, landmarks [][2]float64) (storage_plugins.FacesEmbedResult, error)
	Health(ctx context.Context) (storage_plugins.FacesHealth, error)
	ModelSpecs() storage_plugins.FacesModelSpecs
	Close() error
}

// FaceInferenceProvider 由宿主注入：要一个活着的引擎，外加「空闲时关掉它」的回调。
type FaceInferenceProvider func(ctx context.Context) (FaceInferenceEngine, func(), error)

// FaceInferenceFromManager 把插件管理器的引擎句柄接成 provider。放在这里，是为了
// 让根包只做一次显式转换，而不必知道引擎的具体类型。
func FaceInferenceFromManager(handle func(context.Context) (*storage_plugins.FacesRuntime, func(), error)) FaceInferenceProvider {
	return func(ctx context.Context) (FaceInferenceEngine, func(), error) {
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

// faceInferenceClient 是流水线看到的引擎句柄：懒启动、串行、空闲退出、错误码翻译
// 都在这里。它是进程内的，没有子进程管理——那是插件宿主的事。
type faceInferenceClient struct {
	mu       sync.Mutex
	provider FaceInferenceProvider
	engine   FaceInferenceEngine
	stop     func()
	idle     *time.Timer
	timeout  time.Duration
	closed   bool
	inflight int
	// slot 容量 1：插件里的 ONNX 会话不是可重入的，而且一批照片本来也只该串行走
	// 一张（旧 sidecar 客户端同样是串行的）。
	slot chan struct{}
}

func newFaceInferenceClient(provider FaceInferenceProvider) *faceInferenceClient {
	return &faceInferenceClient{
		provider: provider,
		timeout:  faceInferenceIdleTimeout,
		slot:     make(chan struct{}, 1),
	}
}

// setProvider 换掉引擎来源。已经在跑的引擎保持不动：它属于插件宿主，换 provider
// 不等于要重启插件。
func (c *faceInferenceClient) setProvider(provider FaceInferenceProvider) {
	c.mu.Lock()
	c.provider = provider
	c.mu.Unlock()
}

// run 串行地把引擎交给 fn，并负责错误码翻译与空闲计时。
func (c *faceInferenceClient) run(ctx context.Context, fn func(FaceInferenceEngine) error) error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return faceInferenceErrorf(FaceInferenceCodeUnavailable, "人脸插件运行时已关闭")
	}
	provider := c.provider
	c.mu.Unlock()
	if provider == nil {
		return faceInferenceErrorf(FaceInferenceCodeUnavailable, "人脸插件运行时尚未配置")
	}
	select {
	case c.slot <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-c.slot }()
	c.beginCall()
	defer c.endCall()
	engine, err := c.acquire(ctx, provider)
	if err != nil {
		return err
	}
	if err := fn(engine); err != nil {
		translated := faceInferenceErrorFromPlugin(err)
		if translated.Code == FaceInferenceCodeUnavailable {
			// 引擎不可信了：丢掉它，下一次调用会重新问 provider 要一个。
			c.mu.Lock()
			c.stopLocked()
			c.mu.Unlock()
		}
		return translated
	}
	return nil
}

// acquire 返回可用引擎，必要时向 provider 懒启动。
func (c *faceInferenceClient) acquire(ctx context.Context, provider FaceInferenceProvider) (FaceInferenceEngine, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, faceInferenceErrorf(FaceInferenceCodeUnavailable, "识别插件运行时已关闭")
	}
	if c.engine != nil {
		engine := c.engine
		c.mu.Unlock()
		return engine, nil
	}
	c.mu.Unlock()
	engine, stop, err := provider(ctx)
	if err != nil {
		return nil, faceInferenceErrorFromPlugin(err)
	}
	if engine == nil {
		return nil, faceInferenceErrorf(FaceInferenceCodeUnavailable, "人脸插件运行时尚未就绪")
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		if stop != nil {
			stop()
		} else {
			_ = engine.Close()
		}
		return nil, faceInferenceErrorf(FaceInferenceCodeUnavailable, "识别插件运行时已关闭")
	}
	c.engine = engine
	c.stop = stop
	c.mu.Unlock()
	return engine, nil
}

func (c *faceInferenceClient) beginCall() {
	c.mu.Lock()
	c.inflight++
	if c.idle != nil {
		c.idle.Stop()
		c.idle = nil
	}
	c.mu.Unlock()
}

func (c *faceInferenceClient) endCall() {
	c.mu.Lock()
	c.inflight--
	c.rearmLocked()
	c.mu.Unlock()
}

// rearmLocked 重新开始空闲计时。只在没有调用在飞的时候才会真的停掉进程。
func (c *faceInferenceClient) rearmLocked() {
	if c.idle != nil {
		c.idle.Stop()
		c.idle = nil
	}
	if c.engine == nil || c.closed {
		return
	}
	c.idle = time.AfterFunc(c.timeout, c.onIdle)
}

func (c *faceInferenceClient) onIdle() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.inflight > 0 {
		return
	}
	c.stopLocked()
}

// stopLocked 停掉插件进程并忘掉引擎。stop 回调由宿主给出（它会连管理器缓存的句柄
// 一起清掉）；没有回调时退回引擎自己的 Close。
func (c *faceInferenceClient) stopLocked() {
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

// close 是终态：关掉之后所有调用都报「已关闭」，直到宿主重新 SetFaceInference。
func (c *faceInferenceClient) close() {
	c.mu.Lock()
	c.closed = true
	c.stopLocked()
	c.mu.Unlock()
}

func (c *faceInferenceClient) isRunning() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.engine != nil
}

// FaceInferenceDetections 与 FaceInferenceEmbedding 保留旧名字：流水线其余部分
// （face_analyze.go / face_filter.go）只认这两个类型。
type (
	FaceInferenceDetection     = storage_plugins.FacesDetection
	FaceInferenceDetections    = storage_plugins.FacesDetectResult
	FaceInferenceEmbedding     = storage_plugins.FacesEmbedResult
	FaceInferenceImage         = storage_plugins.FacesImage
	FaceInferenceModelSpecList = storage_plugins.FacesModelSpecs
)

// detectFaces 检测一张缓冲里的所有人脸。坐标是送进去那个缓冲的像素坐标。
func (c *faceInferenceClient) detectFaces(ctx context.Context, image faceAnalysisImage, scoreThreshold float64) (FaceInferenceDetections, error) {
	var result FaceInferenceDetections
	err := c.run(ctx, func(engine FaceInferenceEngine) error {
		response, err := engine.Detect(ctx, FaceInferenceImage{Width: image.Width, Height: image.Height, RGB: image.RGB}, scoreThreshold)
		if err != nil {
			return err
		}
		result = response
		return nil
	})
	if err != nil {
		return FaceInferenceDetections{}, err
	}
	return result, nil
}

// embedFace 算一张对齐人脸的原始特征向量（未归一化，归一化在 Go 里做）。
func (c *faceInferenceClient) embedFace(ctx context.Context, image faceAnalysisImage, landmarks [][2]float64) (FaceInferenceEmbedding, error) {
	var result FaceInferenceEmbedding
	err := c.run(ctx, func(engine FaceInferenceEngine) error {
		response, err := engine.Embed(ctx, FaceInferenceImage{Width: image.Width, Height: image.Height, RGB: image.RGB}, landmarks)
		if err != nil {
			return err
		}
		result = response
		return nil
	})
	if err != nil {
		return FaceInferenceEmbedding{}, err
	}
	return result, nil
}

// modelSpecs 返回插件声明并已校验过的模型清单。声明在握手阶段就拿到了，这里不需要
// 额外往返，只是必须拿到一个活着的引擎。
func (c *faceInferenceClient) modelSpecs(ctx context.Context) ([]storage_plugins.FacesModelSpec, error) {
	var specs []storage_plugins.FacesModelSpec
	err := c.run(ctx, func(engine FaceInferenceEngine) error {
		declared := engine.ModelSpecs()
		specs = append([]storage_plugins.FacesModelSpec(nil), declared.Models...)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if len(specs) == 0 {
		return nil, faceInferenceErrorf(FaceInferenceCodeUnavailable, "人脸插件没有声明任何模型")
	}
	return specs, nil
}

// health 探活，并把插件的模型状态与它的声明合并成设置页要的形状。
func (c *faceInferenceClient) health(ctx context.Context) (FaceInferenceHealth, error) {
	var reported storage_plugins.FacesHealth
	var declared storage_plugins.FacesModelSpecs
	err := c.run(ctx, func(engine FaceInferenceEngine) error {
		response, err := engine.Health(ctx)
		if err != nil {
			return err
		}
		reported = response
		declared = engine.ModelSpecs()
		return nil
	})
	if err != nil {
		return FaceInferenceHealth{}, err
	}
	health := FaceInferenceHealth{
		Engine:    reported.Engine.Name,
		EngineVer: reported.Engine.Version,
		Protocol:  declared.Protocol,
		ModelsDir: reported.ModelsDir,
		Cache:     FaceInferenceCacheStatus{Entries: reported.Cache.Entries, Bytes: reported.Cache.Bytes},
		Models:    make([]FaceInferenceModelStatus, 0, len(reported.Models)),
	}
	byID := make(map[string]storage_plugins.FacesModelSpec, len(declared.Models))
	for _, spec := range declared.Models {
		byID[spec.ID] = spec
	}
	for _, entry := range reported.Models {
		spec := byID[entry.ID]
		health.Models = append(health.Models, FaceInferenceModelStatus{
			ID:                entry.ID,
			Kind:              spec.Kind,
			Version:           spec.Version,
			File:              spec.File,
			Present:           entry.Present,
			SizeBytes:         entry.SizeBytes,
			ExpectedSizeBytes: entry.ExpectedSizeBytes,
		})
	}
	return health, nil
}

// LibraryDatabasePath 返回当前打开资源库的库文件路径（<库根>/.mo-gallery/library.db）。
// 宿主把它交给 faces@1 插件只读打开：插件因此能核对「这张照片是否已经算过」，而不必
// 通过宿主来回问。没有打开的库时返回空串，插件必须容忍这一点。
func (m *Manager) LibraryDatabasePath() string {
	m.mu.RLock()
	session := m.current
	m.mu.RUnlock()
	if session == nil || session.root == "" {
		return ""
	}
	return internalPath(session.root, "library.db")
}

// SetFaceInference 把宿主的人脸插件引擎接到流水线上。可以在启动阶段反复调用：它只
// 换「去哪里要引擎」的方式，不会打断已经在跑的插件进程，因此不需要在开库/关库之后
// 重放。真的重启由空闲退出与插件开关负责。
func (m *Manager) SetFaceInference(provider FaceInferenceProvider, modelsDir string) {
	m.faceMu.Lock()
	m.faceModelsDir = modelsDir
	client := m.faceInference
	if client == nil {
		m.faceInference = newFaceInferenceClient(provider)
	}
	m.faceMu.Unlock()
	if client != nil {
		client.setProvider(provider)
	}
}

// faceInferenceClient 返回当前句柄（测试用）。
func (m *Manager) faceInferenceClient() *faceInferenceClient {
	m.faceMu.Lock()
	defer m.faceMu.Unlock()
	return m.faceInference
}

// closeFaceInference 停掉插件进程并忘掉句柄。下次真正要算的时候会重新向 provider
// 要引擎：库关掉了不代表插件被卸载了。
func (m *Manager) closeFaceInference() {
	m.faceMu.Lock()
	client := m.faceInference
	m.faceInference = nil
	m.faceMu.Unlock()
	if client != nil {
		client.close()
	}
}

// requireFaceInference 取当前句柄。宿主还没接上（插件没装/没启用/管理器没初始化）
// 时报 INFERENCE_UNAVAILABLE，界面据此引导用户去装插件。
func (m *Manager) requireFaceInference() (*faceInferenceClient, error) {
	m.faceMu.Lock()
	client := m.faceInference
	m.faceMu.Unlock()
	if client == nil {
		return nil, faceInferenceErrorf(FaceInferenceCodeUnavailable, "人脸插件运行时尚未配置")
	}
	return client, nil
}

// FaceInferenceHealth 探活一次人脸插件，供设置页显示推理服务状态。
func (m *Manager) FaceInferenceHealth(ctx context.Context) (FaceInferenceHealth, error) {
	client, err := m.requireFaceInference()
	if err != nil {
		return FaceInferenceHealth{}, err
	}
	return client.health(ctx)
}

// FaceModelSpecs 问插件「你需要哪些模型」。声明是权威：宿主不硬编码模型清单，这
// 正是插件换算法不需要跟着发宿主版本的原因。
func (m *Manager) FaceModelSpecs(ctx context.Context) ([]FaceInferenceModel, error) {
	client, err := m.requireFaceInference()
	if err != nil {
		return nil, err
	}
	specs, err := client.modelSpecs(ctx)
	if err != nil {
		return nil, err
	}
	dir := m.faceModelsDirectory()
	models := make([]FaceInferenceModel, 0, len(specs))
	for _, spec := range specs {
		models = append(models, faceInferenceModelFrom(spec, dir))
	}
	return models, nil
}

// VerifyFaceModels 按插件声明核对磁盘上的模型（体积 + sha256），并把结果发布成设置
// 页读的快照。宿主自己做这件事：插件对模型目录只有读权限，也没必要为了一次哈希再
// 把推理进程拉起来。
func (m *Manager) VerifyFaceModels(ctx context.Context) (FaceInferenceModels, error) {
	verified, err := m.verifyRecognitionModels(ctx, "people")
	if err != nil && !indexErrorIsCancellation(err) {
		m.publishFaceModelsStatus(FaceModelsStatus{State: FaceModelsStateFailed, Files: m.FaceModels().Files, ErrorCode: FaceInferenceErrorCode(err), ErrorText: err.Error()})
	}
	return verified, err
}

func (m *Manager) verifyRecognitionModels(ctx context.Context, kind string) (FaceInferenceModels, error) {
	specs, err := m.recognitionModelSpecList(ctx, kind)
	if err != nil {
		return FaceInferenceModels{}, err
	}
	dir := m.faceModelsDirectory()
	verified := FaceInferenceModels{Models: make([]FaceInferenceModel, 0, len(specs))}
	for _, spec := range specs {
		if err := validateFaceModelSpec(spec); err != nil {
			return FaceInferenceModels{}, err
		}
		target := spec.Path
		if target == "" {
			target = filepath.Join(dir, spec.File)
		}
		present, size, err := faceModelFileState(target, spec)
		if err != nil {
			return FaceInferenceModels{}, err
		}
		if !present {
			return FaceInferenceModels{}, faceInferenceErrorf(
				FaceInferenceCodeModelMissing,
				"模型 %s 尚未安装或校验失败（磁盘 %d 字节，期望 %d）", spec.ID, size, spec.SizeBytes)
		}
		defined := spec
		defined.Path = target
		verified.Models = append(verified.Models, defined)
	}
	m.publishRecognitionModelsStatus(kind, faceModelsStatusFromVerified(verified.Models))
	return verified, nil
}

// faceInferenceModelFrom 把插件声明翻成宿主的安装规格（补上磁盘路径）。
func faceInferenceModelFrom(spec storage_plugins.FacesModelSpec, dir string) FaceInferenceModel {
	target := ""
	if dir != "" && spec.File != "" {
		target = filepath.Join(dir, filepath.FromSlash(spec.File))
	}
	return FaceInferenceModel{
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
