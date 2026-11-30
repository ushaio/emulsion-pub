package storage_plugins

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"mo-gallery-desktop/appdata"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	// EmbeddingMaxEdge is the longest image edge the embedding worker accepts, in
	// pixels. The host downscales before it hands pixels over; the worker rejects
	// anything larger with DECODE_FAILED. Kept here as the single authoritative
	// value so the host and the worker cannot drift apart.
	EmbeddingMaxEdge = 1024
	// EmbeddingProtocol is the embedding model-declaration revision.
	EmbeddingProtocol = 1

	// embeddingBuiltinID is the identity the settings UI shows for the built-in
	// encoder. There is exactly one and it ships with the app, so this is a
	// constant rather than something discovered from a manifest.
	embeddingBuiltinID = "embedding"
	// embeddingBuiltinName is the human label. The actual model name comes from
	// the declaration (`Engine.Name`), which is what the pipeline stores as
	// model_id.
	embeddingBuiltinName = "内置向量编码器"
	// embeddingWorkerRelPath is the worker entry inside the inference runtime
	// directory (the same tree that carries onnxruntime-node).
	embeddingWorkerRelPath = "lib/embedding-worker.mjs"

	embeddingSpecsTimeout = 10 * time.Second
	embeddingCallTimeout  = 60 * time.Second
	embeddingOpenTimeout  = 10 * time.Second

	// embeddingBlobID is the single blob an embedding@1 image call carries: the
	// RGB8 frame.
	embeddingBlobID = "image"

	// embeddingMaxModelBytes caps one declared model file. The default q4 variant
	// is ~316 MiB across five files (174 MiB text tower, 109 MiB vision tower,
	// 32 MiB tokenizer), but the variant menu the worker publishes also carries
	// fp32, whose external weights are ~1.08 GB (text), 671 MB (vision) and
	// ~1.17 GB (audio) per file. The cap has to sit above the largest of those or
	// downloading a tier the UI itself offers fails before it starts; 1.5 GiB
	// leaves that file about 37% of headroom.
	embeddingMaxModelBytes = 1536 << 20

	// embeddingMaxDeclarationBytes caps one whole declaration. The per-file cap
	// alone no longer bounds a download: sixteen files at the 1.5 GiB ceiling is
	// 24 GiB, and this limit exists precisely so a broken or hostile declaration
	// cannot turn the host downloader into a disk-filling tool. fp32 for all four
	// towers (text, vision, audio, tokenizer) is ~2.76 GiB, so 4 GiB keeps every
	// declared tier working while still bounding the total.
	embeddingMaxDeclarationBytes = 4 << 30
)

// EmbeddingImage is one RGB8 frame, row-major, top-left origin.
type EmbeddingImage struct {
	Width  int
	Height int
	RGB    []byte
}

func (image EmbeddingImage) validate() error {
	if image.Width <= 0 || image.Height <= 0 || image.Width > EmbeddingMaxEdge || image.Height > EmbeddingMaxEdge {
		return fmt.Errorf("embedding image size %dx%d is outside 1..%d", image.Width, image.Height, EmbeddingMaxEdge)
	}
	if len(image.RGB) != image.Width*image.Height*3 {
		return fmt.Errorf("embedding image buffer is %d bytes, expected %d", len(image.RGB), image.Width*image.Height*3)
	}
	return nil
}

// EmbeddingEngine identifies the algorithm implementation behind the plugin.
type EmbeddingEngine struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// EmbeddingLicense is the license the plugin attaches to its whole
// declaration. It is separate from the per-file license so a multi-license
// variant (Apache-2.0 text tower, Gemma terms for the vision tower) stays
// auditable without the host parsing license text.
type EmbeddingLicense struct {
	License    string `json:"license"`
	LicenseURL string `json:"licenseUrl"`
}

// EmbeddingDims is the vector-width menu the plugin offers. Native is the width
// the encoder actually produces; Default and Choices are the Matryoshka
// truncations the plugin is willing to serve. The host never hardcodes a width:
// a truncated vector must be L2-normalized again after truncation, and only the
// plugin knows which widths it trained for.
type EmbeddingDims struct {
	Native  int   `json:"native"`
	Default int   `json:"default"`
	Choices []int `json:"choices"`
}

// EmbeddingGrid is the visual-token grid the plugin accepts. Min is not
// cosmetic: the vision encoder runs ScatterElements over the patch raster, and a
// 16x16 grid makes it index out of bounds, so the host must refuse anything
// below the declared floor before it spends bandwidth on pixels.
type EmbeddingGrid struct {
	Default int `json:"default"`
	Min     int `json:"min"`
}

// EmbeddingModelSpec is one model file the plugin declares. The field names
// match the old inference sidecar's model.specs exactly: the host downloader,
// the embedding_models table and the settings UI all already speak this shape.
//
// Version is carried for parity with FacesModelSpec but embedding@1 does not
// require it: the encoder's identity is its upstream revision plus variant, and
// a file that belongs to a data sidecar has no version of its own.
type EmbeddingModelSpec struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Version    string `json:"version"`
	File       string `json:"file"`
	SizeBytes  int64  `json:"sizeBytes"`
	SHA256     string `json:"sha256"`
	License    string `json:"license"`
	LicenseURL string `json:"licenseUrl"`
	Source     string `json:"source"`
}

// EmbeddingModelSpecs is the embedding.getModelSpecs response. It carries the
// request menu (prompts, dims, grid) next to the file list because the host
// validates every request against the plugin's own declaration instead of a
// compiled-in table — that is what lets the plugin ship a new variant without a
// host release.
type EmbeddingModelSpecs struct {
	Protocol int                  `json:"protocol"`
	Engine   EmbeddingEngine      `json:"engine"`
	Revision string               `json:"revision"`
	Variant  string               `json:"variant"`
	Dims     EmbeddingDims        `json:"dims"`
	Grid     EmbeddingGrid        `json:"grid"`
	Prompts  []string             `json:"prompts"`
	License  EmbeddingLicense     `json:"license"`
	Models   []EmbeddingModelSpec `json:"models"`
	// TextOnly 表示这套声明只吃文本输入。插件永远不设它（本地 ONNX 图文都能编），
	// 它存在的理由是远程后端：一个 /v1/embeddings 端点没有视觉塔，宿主必须知道
	// 「别给它塞像素」，否则会拿一条文本向量当成图像的语义。
	TextOnly bool `json:"textOnly,omitempty"`
}

// EmbeddingModelHealth is one model file as the plugin sees it. The plugin
// reports presence and size only — hashing 174 MiB on every health poll would
// cost more than the drift it guards against, and the downloader verifies the
// hash when it fetches.
type EmbeddingModelHealth struct {
	File        string `json:"file"`
	Kind        string `json:"kind"`
	Present     bool   `json:"present"`
	SizeMatches bool   `json:"sizeMatches"`
}

// EmbeddingHealth is the embedding.health response. The plugin spells the
// directory field modelsDirectory, which is why the tag differs from the Go
// name; ready is the plugin's own "every declared file is on disk" verdict.
type EmbeddingHealth struct {
	Engine    EmbeddingEngine        `json:"engine"`
	Protocol  int                    `json:"protocol"`
	Node      string                 `json:"node"`
	Platform  string                 `json:"platform"`
	Arch      string                 `json:"arch"`
	ModelsDir string                 `json:"modelsDirectory"`
	Models    []EmbeddingModelHealth `json:"models"`
	Ready     bool                   `json:"ready"`
}

// EmbeddingVector is the embedding.text / embedding.image response shape agreed
// with the plugin's embedding@1 contract: {embedding, norm, dim}. Embedding is
// the raw, un-normalized vector; Norm is the magnitude of that vector, so the
// host can L2-normalize it itself (and must do so again after any dimension
// truncation). This mirrors FacesEmbedResult's meaning exactly, which is why the
// stored form and the clustering code need no second convention.
type EmbeddingVector struct {
	Embedding []float32 `json:"embedding"`
	Norm      float64   `json:"norm"`
	Dim       int       `json:"dim"`
}

// EmbeddingRuntimeStatus is what the library sidebar and the settings page ask
// before they show an embedding entry. The encoder ships with the desktop app,
// so there is no install or enable state: Available only says the bundled worker
// script and its native runtime are both on disk.
type EmbeddingRuntimeStatus struct {
	Available bool   `json:"available"`
	EntryID   string `json:"entryId,omitempty"`
	Name      string `json:"name,omitempty"`
	Engine    string `json:"engine,omitempty"`
	EngineVer string `json:"engineVersion,omitempty"`
	Variant   string `json:"variant,omitempty"`
	// ModelsDeployed reports whether every declared model is present at its
	// declared size. The pipeline can start without it; the settings page
	// cannot.
	ModelsDeployed bool   `json:"modelsDeployed"`
	Reason         string `json:"reason,omitempty"`
}

// EmbeddingTextRequest is one embedding.text call. Prompt selects the task
// prefix the encoder was trained with and must be one of the prompts the plugin
// declares; Dim is 0 for the plugin's default width, otherwise one of its
// declared truncations. Title is only meaningful for the "document" prompt.
type EmbeddingTextRequest struct {
	Prompt string
	Text   string
	Title  string
	Dim    int
}

// EmbeddingImageRequest is one embedding.image call. Grid is 0 for the plugin's
// default patch grid, otherwise at least Grid.Min.
type EmbeddingImageRequest struct {
	Image EmbeddingImage
	Grid  int
	Dim   int
}

// EmbeddingRuntime is one running embedding@1 plugin process.
type EmbeddingRuntime struct {
	runtime   *pluginRuntime
	PluginID  string
	Version   string
	Engine    EmbeddingEngine
	specs     EmbeddingModelSpecs
	modelsDir string
	// variant is the precision this process was started for. It is copied into
	// every inference request so the plugin can never silently serve a different
	// set of weights than the one the host declared to the index.
	variant   string
	closeOnce sync.Once
}

// SetEmbeddingVariant records the weight precision the pipeline asks for. A
// changed value restarts the engine, because an ONNX session is bound to the
// files it loaded: there is no way to re-point a live one, and pretending
// otherwise would silently keep encoding with the old weights while the UI
// says otherwise.
func (m *Manager) SetEmbeddingVariant(variant string) {
	if m == nil {
		return
	}
	next := strings.TrimSpace(variant)
	m.mu.Lock()
	current := m.embeddingVariant
	m.embeddingVariant = next
	m.mu.Unlock()
	if current == next {
		return
	}
	m.CloseEmbeddingEngine()
}

// EmbeddingVariant reports the precision the next engine start will use. Empty
// means "the plugin's own default".
func (m *Manager) EmbeddingVariant() string {
	if m == nil {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.embeddingVariant
}

// SetEmbeddingRuntimeDir points the host at the directory that carries the ONNX
// native addon and the tokenizer files. It is a host-wide setting because both
// are platform code/assets, not plugin data.
func (m *Manager) SetEmbeddingRuntimeDir(dir string) {
	m.mu.Lock()
	m.embeddingRuntimeDir = strings.TrimSpace(dir)
	m.mu.Unlock()
}

// EmbeddingModelsDir returns the host-owned embedding model directory. The host
// still owns the download: models are global (one copy for every library) while
// the plugin declaration only says which files and hashes it needs.
func (m *Manager) EmbeddingModelsDir() string {
	return filepath.Join(appdata.New(m.configDir).Models, "embedding")
}

// EmbeddingStatus reports the built-in encoder's state without starting
// anything, so the sidebar can decide whether the embedding entry exists.
func (m *Manager) EmbeddingStatus() EmbeddingRuntimeStatus {
	if m == nil {
		return EmbeddingRuntimeStatus{Reason: "plugin manager unavailable"}
	}
	// 内置编码器随包发布：没有「没装」也没有「被停用」两种状态，只剩「这份安装里
	// 找不找得到运行时文件」。
	status := EmbeddingRuntimeStatus{
		EntryID: embeddingBuiltinID,
		Name:    embeddingBuiltinName,
	}
	if _, _, err := m.embeddingWorkerEntry(); err != nil {
		status.Reason = err.Error()
	} else {
		status.Available = true
	}
	m.mu.Lock()
	running := m.embeddingRuntime
	m.mu.Unlock()
	// Reporting the engine version is best-effort: the sidebar only needs the
	// availability bit, and reading it must not race with EmbeddingEngine
	// starting or stopping the process.
	if running != nil {
		status.Engine = running.Engine.Name
		status.EngineVer = running.Engine.Version
		status.Variant = running.specs.Variant
		status.ModelsDeployed = embeddingModelsDeployed(m.EmbeddingModelsDir(), running.specs.Models)
	}
	return status
}

// embeddingWorkerEntryOverride is a test seam: it lets a unit test point the
// manager at a stub worker script without shipping the real ONNX runtime.
// Production leaves it empty, so the path always comes from the packaged layout.
var embeddingWorkerEntryOverride string

// embeddingWorkerEntry resolves the worker script the host should start. The
// runtime directory is host-wide (it carries platform binaries, not plugin
// data), so this only ever has to look at one setting plus the packaged layout.
func (m *Manager) embeddingWorkerEntry() (string, string, error) {
	if override := strings.TrimSpace(embeddingWorkerEntryOverride); override != "" {
		return filepath.Dir(filepath.Dir(override)), override, nil
	}
	m.mu.Lock()
	runtimeDir := m.embeddingRuntimeDir
	m.mu.Unlock()
	if runtimeDir == "" {
		// 没被显式指定（正式启动路径）时按随包布局找一次，开发构建也能落到仓库里
		// 已经 pnpm 装好的 runtime/inference。
		runtimeDir = ResolveInferenceRuntimeDir()
	}
	if runtimeDir == "" {
		return "", "", errors.New("embedding 推理缺少原生 ONNX 运行时，请重新安装应用")
	}
	entry := filepath.Join(runtimeDir, filepath.FromSlash(embeddingWorkerRelPath))
	info, err := os.Stat(entry)
	if err != nil {
		return "", "", fmt.Errorf("embedding 编码器文件缺失（%s），请重新安装应用", entry)
	}
	if info.IsDir() {
		return "", "", fmt.Errorf("embedding 编码器路径指向目录（%s），请重新安装应用", entry)
	}
	return runtimeDir, entry, nil
}

// embeddingModelsDeployed reports whether every declared model is present at its
// declared size. It deliberately does not hash: hashing 316 MiB on every status
// poll would cost more than the drift it guards against, and the downloader
// verifies the hash when it fetches.
func embeddingModelsDeployed(dir string, models []EmbeddingModelSpec) bool {
	if len(models) == 0 {
		return false
	}
	for _, spec := range models {
		info, err := os.Stat(filepath.Join(dir, filepath.FromSlash(spec.File)))
		if err != nil || info.Size() != spec.SizeBytes {
			return false
		}
	}
	return true
}

// EmbeddingModelSpecs returns the models the enabled embedding plugin declares,
// starting the engine when it is not running. The declaration is authoritative:
// the host never hardcodes a model list, which is what lets the plugin swap
// encoders or variants without a host release.
func (m *Manager) EmbeddingModelSpecs(ctx context.Context) ([]EmbeddingModelSpec, error) {
	engine, err := m.EmbeddingEngine(ctx)
	if err != nil {
		return nil, err
	}
	return engine.ModelSpecs().Models, nil
}

// EmbeddingEngine returns the running embedding@1 process, starting it when
// needed. Callers share one process; CloseEmbeddingEngine stops it.
func (m *Manager) EmbeddingEngine(ctx context.Context) (*EmbeddingRuntime, error) {
	if m == nil {
		return nil, errors.New("plugin manager unavailable")
	}
	m.mu.Lock()
	if runtime := m.embeddingRuntime; runtime != nil {
		if runtime.Alive() {
			m.mu.Unlock()
			return runtime, nil
		}
		// The plugin process died (crash, kill, OOM). Drop the corpse so the
		// next call restarts it instead of handing back a dead pipe.
		m.embeddingRuntime = nil
	}
	if m.embeddingSlots == nil {
		m.embeddingSlots = make(chan struct{}, 1)
	}
	slots := m.embeddingSlots
	m.mu.Unlock()
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-slots }()
	// Another caller may have started the engine while this one waited.
	m.mu.Lock()
	if runtime := m.embeddingRuntime; runtime != nil {
		if runtime.Alive() {
			m.mu.Unlock()
			return runtime, nil
		}
		m.embeddingRuntime = nil
	}
	m.mu.Unlock()
	runtime, err := m.openEmbeddingRuntime(ctx)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if existing := m.embeddingRuntime; existing != nil {
		m.mu.Unlock()
		_ = runtime.Close()
		return existing, nil
	}
	m.embeddingRuntime = runtime
	m.mu.Unlock()
	return runtime, nil
}

// CloseEmbeddingEngine stops the shared embedding@1 process. The caller uses it
// when the engine has been idle, and when the library closes.
func (m *Manager) CloseEmbeddingEngine() {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.embeddingEpoch++
	runtime := m.embeddingRuntime
	m.embeddingRuntime = nil
	m.mu.Unlock()
	if runtime != nil {
		_ = runtime.Close()
	}
}

// EmbeddingEngineHandle returns the shared embedding@1 engine together with a
// release callback. The embedding pipeline (local_library) is handed this
// instead of the Manager, so it never has to know how plugins are discovered or
// launched; the callback stops the engine when the pipeline goes idle, which is
// what keeps the plugin process from outliving the last request it served.
func (m *Manager) EmbeddingEngineHandle(ctx context.Context) (*EmbeddingRuntime, func(), error) {
	runtime, err := m.EmbeddingEngine(ctx)
	if err != nil {
		return nil, nil, err
	}
	return runtime, m.CloseEmbeddingEngine, nil
}

// openEmbeddingRuntime starts the built-in encoder. Unlike a plugin process
// there is no discovery, no manifest handshake and no permission grant: the
// script and the native addon both ship inside resources/inference/<platform>,
// and the only two inputs are the model directory and the precision variant.
func (m *Manager) openEmbeddingRuntime(ctx context.Context) (*EmbeddingRuntime, error) {
	runtimeDir, entry, err := m.embeddingWorkerEntry()
	if err != nil {
		return nil, err
	}
	modelsDir := m.EmbeddingModelsDir()
	if err := os.MkdirAll(modelsDir, 0o700); err != nil {
		return nil, fmt.Errorf("create embedding model directory: %w", err)
	}
	m.mu.Lock()
	variant := m.embeddingVariant
	m.mu.Unlock()
	command, err := m.NodeExecutable(ctx)
	if err != nil {
		return nil, err
	}
	cleanEnv := cleanPluginEnvironment()
	cleanEnv = append(cleanEnv,
		"MO_GALLERY_EMBEDDING_MODELS="+modelsDir,
		"MO_GALLERY_EMBEDDING_RUNTIME="+runtimeDir,
	)
	// The permission flags are kept from the plugin era as defence in depth: the
	// worker only ever reads the runtime tree (which holds its own script and
	// onnxruntime-node) and the model directory, and `--allow-addons` is what
	// lets onnxruntime-node load its native binary under them.
	nodeArgs := []string{
		"--max-old-space-size=512",
		"--experimental-permission",
		"--allow-fs-read=" + runtimeDir,
		"--allow-fs-read=" + modelsDir,
		"--allow-addons",
		entry,
	}
	process, err := startPluginRuntimeFramed(command, nodeArgs, cleanEnv)
	if err != nil {
		return nil, err
	}
	engine := &EmbeddingRuntime{
		runtime:   process,
		PluginID:  embeddingBuiltinID,
		modelsDir: modelsDir,
		variant:   variant,
	}
	deadline, cancel := context.WithTimeout(ctx, embeddingOpenTimeout)
	defer cancel()
	stop := context.AfterFunc(deadline, func() { _ = engine.Close() })
	defer stop()
	specs, err := engine.modelSpecs(deadline, variant)
	if err != nil {
		_ = engine.Close()
		return nil, err
	}
	if err := validateEmbeddingModelSpecs(embeddingBuiltinName, specs); err != nil {
		_ = engine.Close()
		return nil, err
	}
	// A worker that ignores the variant parameter would declare the default
	// weights while the host believes it switched. Catch that here: from then on
	// every request would carry a variant the engine does not honour, and the
	// index would be built with weights nobody chose.
	if variant != "" && specs.Variant != variant {
		_ = engine.Close()
		return nil, fmt.Errorf("embedding 编码器忽略了请求的模型档位 %q（实际声明 %q）", variant, specs.Variant)
	}
	engine.Engine = specs.Engine
	engine.specs = specs
	return engine, nil
}

// validateEmbeddingModelSpecs checks the declaration the plugin makes about
// itself. The host never hardcodes a model list or a request menu: it
// downloads/validates what the engine says it needs and rejects a request the
// engine did not declare it can serve, which is what lets one plugin ship a
// 316 MiB default variant today and a smaller one tomorrow.
func validateEmbeddingModelSpecs(pluginID string, specs EmbeddingModelSpecs) error {
	if specs.Protocol != EmbeddingProtocol {
		return fmt.Errorf("embedding 插件 %s 的声明协议版本是 %d，宿主只支持 %d", pluginID, specs.Protocol, EmbeddingProtocol)
	}
	if strings.TrimSpace(specs.Engine.Name) == "" || strings.TrimSpace(specs.Engine.Version) == "" {
		return fmt.Errorf("embedding 插件 %s 未声明算法名称或版本", pluginID)
	}
	// The request menu is validated here, not at call time: a declaration that
	// cannot answer a text or image call at all is a broken plugin, and the
	// failure belongs at startup rather than in the middle of an import.
	if len(specs.Prompts) == 0 {
		return fmt.Errorf("embedding 插件 %s 未声明任何提示词", pluginID)
	}
	if specs.Dims.Default <= 0 || len(specs.Dims.Choices) == 0 {
		return fmt.Errorf("embedding 插件 %s 未声明向量维度", pluginID)
	}
	if !slices.Contains(specs.Dims.Choices, specs.Dims.Default) {
		return fmt.Errorf("embedding 插件 %s 的默认维度 %d 不在其声明的维度列表里", pluginID, specs.Dims.Default)
	}
	if specs.Grid.Min <= 0 || specs.Grid.Default < specs.Grid.Min {
		return fmt.Errorf("embedding 插件 %s 的图像网格声明无效（默认 %d，下限 %d）", pluginID, specs.Grid.Default, specs.Grid.Min)
	}
	// 16 files is well above the default variant's five (both .onnx and
	// .onnx_data count), so a declaration with more is malformed rather than
	// merely large; the byte bounds below are what actually stop a disk-filling
	// declaration.
	if len(specs.Models) == 0 || len(specs.Models) > 16 {
		return fmt.Errorf("embedding 插件 %s 声明的模型数量必须在 1..16 之间", pluginID)
	}
	kinds := make(map[string]bool, 4)
	var total int64
	for _, spec := range specs.Models {
		if err := validateEmbeddingModelSpec(pluginID, spec); err != nil {
			return err
		}
		kinds[spec.Kind] = true
		total += spec.SizeBytes
	}
	// Per-file bounds alone stop bounding the whole download once the menu
	// carries a fp32 tier, so the sum is checked too: 16 files inside the
	// per-file cap would otherwise be a 24 GiB install.
	if total > embeddingMaxDeclarationBytes {
		return fmt.Errorf("embedding 插件 %s 声明的模型总体积 %d 字节超出上限 %d", pluginID, total, embeddingMaxDeclarationBytes)
	}
	// The two roles the host pipeline cannot do without: a text tower to encode
	// queries and the vision encoder to turn an image into a comparable vector.
	// Audio files, tokenizer files and whichever quantization files a variant
	// chooses are the plugin's business — the host does not enumerate tiers.
	for _, kind := range []string{"text", "vision"} {
		if !kinds[kind] {
			return fmt.Errorf("embedding 插件 %s 必须声明 %s 模型", pluginID, kind)
		}
	}
	return nil
}

func validateEmbeddingModelSpec(pluginID string, spec EmbeddingModelSpec) error {
	if spec.ID == "" || len(spec.ID) > 64 {
		return fmt.Errorf("embedding 插件 %s 的模型 id 无效", pluginID)
	}
	switch spec.Kind {
	case "text", "vision", "audio", "tokenizer":
	default:
		return fmt.Errorf("embedding 插件 %s 的模型 %s 类型无效：%s", pluginID, spec.ID, spec.Kind)
	}
	// Unlike faces, embedding@1 does not declare a per-file version: the
	// encoder's identity is the revision+variant pair on the whole declaration.
	if len(spec.Version) > 64 {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 版本过长", pluginID, spec.ID)
	}
	if strings.ContainsAny(spec.File, `/\`) {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 文件名必须是简单文件名", pluginID, spec.ID)
	}
	if _, err := safePathSegment(spec.File); err != nil {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 文件名无效：%s", pluginID, spec.ID, spec.File)
	}
	if spec.SizeBytes <= 0 {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 未声明体积", pluginID, spec.ID)
	}
	if spec.SizeBytes > embeddingMaxModelBytes {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 的体积 %d 字节超出单文件上限 %d", pluginID, spec.ID, spec.SizeBytes, embeddingMaxModelBytes)
	}
	hash := strings.ToLower(strings.TrimSpace(spec.SHA256))
	if len(hash) != 64 {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 的 sha256 无效", pluginID, spec.ID)
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 的 sha256 无效", pluginID, spec.ID)
	}
	if strings.TrimSpace(spec.License) == "" {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 未声明许可", pluginID, spec.ID)
	}
	// The host, not the plugin, performs the download: an embedding@1 plugin
	// only gets read access to the model directory, so it cannot fetch its own
	// weights. That is why the address has to be part of the declaration.
	if !strings.HasPrefix(strings.TrimSpace(spec.Source), "https://") {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 的下载地址必须是 https", pluginID, spec.ID)
	}
	if licenseURL := strings.TrimSpace(spec.LicenseURL); licenseURL != "" && !strings.HasPrefix(licenseURL, "https://") {
		return fmt.Errorf("embedding 插件 %s 的模型 %s 的许可地址必须是 https", pluginID, spec.ID)
	}
	return nil
}

// modelSpecs asks the running plugin for its declaration. An empty variant asks
// for the plugin's default.
func (engine *EmbeddingRuntime) modelSpecs(ctx context.Context, variant string) (EmbeddingModelSpecs, error) {
	deadline, cancel := context.WithTimeout(ctx, embeddingSpecsTimeout)
	defer cancel()
	var params map[string]any
	if trimmed := strings.TrimSpace(variant); trimmed != "" {
		params = map[string]any{"variant": trimmed}
	}
	var specs EmbeddingModelSpecs
	if err := engine.runtime.request(deadline, "embedding.getModelSpecs", params, &specs); err != nil {
		return EmbeddingModelSpecs{}, err
	}
	return specs, nil
}

// EmbeddingModelVariant is one selectable weight precision, as advertised by the
// plugin. The host does not hardcode this list: it is what the installed plugin
// version can actually serve, so an older plugin simply offers fewer choices.
type EmbeddingModelVariant struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Note        string `json:"note"`
	Activations string `json:"activations"`
	Recommended bool   `json:"recommended"`
	Tokenizer   int64  `json:"tokenizerBytes"`
	TotalBytes  int64  `json:"totalBytes"`
	FileCount   int    `json:"fileCount"`
	TextBytes   int64  `json:"textBytes"`
	VisionBytes int64  `json:"visionBytes"`
	AudioBytes  int64  `json:"audioBytes"`
}

// EmbeddingModelVariants is the plugin's variant menu plus the id it defaults to.
type EmbeddingModelVariants struct {
	Default  string                  `json:"default"`
	Variants []EmbeddingModelVariant `json:"variants"`
}

// Variants asks the plugin which precisions it can serve. A plugin that predates
// the method answers with an unknown-method error; that is reported as a nil
// list so callers can fall back to "no choice to offer" instead of failing.
func (engine *EmbeddingRuntime) Variants(ctx context.Context) (*EmbeddingModelVariants, error) {
	deadline, cancel := context.WithTimeout(ctx, embeddingSpecsTimeout)
	defer cancel()
	var payload struct {
		Default  string `json:"default"`
		Variants []struct {
			ID          string `json:"id"`
			Label       string `json:"label"`
			Note        string `json:"note"`
			Activations string `json:"activations"`
			Recommended bool   `json:"recommended"`
			Tokenizer   int64  `json:"tokenizerBytes"`
			TotalBytes  int64  `json:"totalBytes"`
			FileCount   int    `json:"fileCount"`
			Bytes       struct {
				Text   int64 `json:"text"`
				Vision int64 `json:"vision"`
				Audio  int64 `json:"audio"`
			} `json:"bytes"`
		} `json:"variants"`
	}
	if err := engine.runtime.request(deadline, "embedding.getModelVariants", nil, &payload); err != nil {
		if isUnknownMethodError(err) {
			return nil, nil
		}
		return nil, err
	}
	result := &EmbeddingModelVariants{Default: payload.Default}
	for _, item := range payload.Variants {
		result.Variants = append(result.Variants, EmbeddingModelVariant{
			ID:          item.ID,
			Label:       item.Label,
			Note:        item.Note,
			Activations: item.Activations,
			Recommended: item.Recommended,
			Tokenizer:   item.Tokenizer,
			TotalBytes:  item.TotalBytes,
			FileCount:   item.FileCount,
			TextBytes:   item.Bytes.Text,
			VisionBytes: item.Bytes.Vision,
			AudioBytes:  item.Bytes.Audio,
		})
	}
	return result, nil
}

// EmbeddingModelVariants returns the variant menu of the enabled plugin,
// starting the engine when needed.
func (m *Manager) EmbeddingModelVariants(ctx context.Context) (*EmbeddingModelVariants, error) {
	engine, err := m.EmbeddingEngine(ctx)
	if err != nil {
		return nil, err
	}
	return engine.Variants(ctx)
}

// isUnknownMethodError reports whether the plugin answered "method not found".
// Embedding plugins installed before the variant menu existed do that, and the
// host degrades to "nothing to choose from" rather than failing the settings
// page over a request the plugin never heard of.
func isUnknownMethodError(err error) bool {
	var failure *rpcFailure
	if !errors.As(err, &failure) {
		return false
	}
	switch code := failure.Code.(type) {
	case float64:
		return code == -32601
	case int:
		return code == -32601
	case string:
		return code == "-32601" || code == "METHOD_NOT_FOUND"
	}
	return false
}

// ModelSpecs returns the declaration the plugin made when it started. The
// request menu travels with it, because the host validates prompts, widths and
// grids against this exact copy.
func (engine *EmbeddingRuntime) ModelSpecs() EmbeddingModelSpecs {
	declared := engine.specs
	declared.Prompts = append([]string(nil), engine.specs.Prompts...)
	declared.Dims.Choices = append([]int(nil), engine.specs.Dims.Choices...)
	declared.Models = append([]EmbeddingModelSpec(nil), engine.specs.Models...)
	return declared
}

// Health reports whether every declared model is on disk, as the plugin sees it.
func (engine *EmbeddingRuntime) Health(ctx context.Context) (EmbeddingHealth, error) {
	deadline, cancel := context.WithTimeout(ctx, embeddingSpecsTimeout)
	defer cancel()
	// The variant goes along so the answer describes the weights this process
	// actually serves, not the plugin's default set.
	var params map[string]any
	if engine.variant != "" {
		params = map[string]any{"variant": engine.variant}
	}
	var health EmbeddingHealth
	if err := engine.runtime.request(deadline, "embedding.health", params, &health); err != nil {
		return EmbeddingHealth{}, err
	}
	return health, nil
}

// Text encodes one text input. The prompt is checked against the declared
// prompts and the text against emptiness before anything is sent, so a caller
// mistake comes back as a plain request error instead of waiting for the plugin
// to reject it.
func (engine *EmbeddingRuntime) Text(ctx context.Context, request EmbeddingTextRequest) (EmbeddingVector, error) {
	prompt := strings.TrimSpace(request.Prompt)
	if prompt == "" || !slices.Contains(engine.specs.Prompts, prompt) {
		return EmbeddingVector{}, fmt.Errorf("embedding text prompt %q is not one of the prompts declared by the plugin", request.Prompt)
	}
	if request.Text == "" {
		return EmbeddingVector{}, errors.New("embedding text request needs a non-empty text")
	}
	if err := engine.validateDim(request.Dim); err != nil {
		return EmbeddingVector{}, err
	}
	deadline, cancel := context.WithTimeout(ctx, embeddingCallTimeout)
	defer cancel()
	params := map[string]any{
		"prompt": prompt,
		"text":   request.Text,
	}
	if engine.variant != "" {
		params["variant"] = engine.variant
	}
	if title := strings.TrimSpace(request.Title); title != "" {
		params["title"] = title
	}
	if request.Dim > 0 {
		params["dim"] = request.Dim
	}
	var result EmbeddingVector
	if _, err := engine.runtime.requestWithBlobs(deadline, "embedding.text", params, nil, &result); err != nil {
		return EmbeddingVector{}, err
	}
	return result, nil
}

// Image encodes one RGB8 frame. The grid goes inside the image object because
// that is where the plugin reads it, and the pixel buffer follows the control
// frame as a single data frame — the same transport face.detect uses, which is
// why both domains opt into the framed runtime.
func (engine *EmbeddingRuntime) Image(ctx context.Context, request EmbeddingImageRequest) (EmbeddingVector, error) {
	if err := request.Image.validate(); err != nil {
		return EmbeddingVector{}, err
	}
	grid := request.Grid
	if grid == 0 {
		grid = engine.specs.Grid.Default
	}
	if grid < engine.specs.Grid.Min {
		return EmbeddingVector{}, fmt.Errorf("embedding image grid %d is below the declared minimum %d", grid, engine.specs.Grid.Min)
	}
	if err := engine.validateDim(request.Dim); err != nil {
		return EmbeddingVector{}, err
	}
	deadline, cancel := context.WithTimeout(ctx, embeddingCallTimeout)
	defer cancel()
	params := map[string]any{
		"image": map[string]any{
			"width":  request.Image.Width,
			"height": request.Image.Height,
			"blob":   blobRef{ID: embeddingBlobID, Length: len(request.Image.RGB)},
			"grid":   grid,
		},
	}
	if engine.variant != "" {
		params["variant"] = engine.variant
	}
	if request.Dim > 0 {
		params["dim"] = request.Dim
	}
	var result EmbeddingVector
	if _, err := engine.runtime.requestWithBlobs(deadline, "embedding.image", params, []outboundBlob{{ID: embeddingBlobID, Data: request.Image.RGB}}, &result); err != nil {
		return EmbeddingVector{}, err
	}
	return result, nil
}

// validateDim rejects a width the plugin never declared. 0 means "use the
// plugin's default", which is also what the plugin does when dim is absent.
func (engine *EmbeddingRuntime) validateDim(dim int) error {
	if dim == 0 {
		return nil
	}
	if !slices.Contains(engine.specs.Dims.Choices, dim) {
		return fmt.Errorf("embedding dim %d is not one of the widths declared by the plugin (%v)", dim, engine.specs.Dims.Choices)
	}
	return nil
}

// Alive reports whether the plugin process is still running. A caller that
// finds it dead must ask Manager for the engine again rather than reuse this
// one, because the runtime is not restartable in place.
func (engine *EmbeddingRuntime) Alive() bool {
	if engine == nil || engine.runtime == nil {
		return false
	}
	return engine.runtime.alive()
}

// Close stops the plugin process exactly once.
func (engine *EmbeddingRuntime) Close() error {
	if engine == nil {
		return nil
	}
	var err error
	engine.closeOnce.Do(func() { err = engine.runtime.stop() })
	return err
}
