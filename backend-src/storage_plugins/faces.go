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
	// FacesMaxEdge is the longest image edge a faces@1 plugin accepts, in
	// pixels. The host downscales before it hands pixels over; the plugin
	// rejects anything larger with DECODE_FAILED. Kept here as the single
	// authoritative value so the host and the plugin cannot drift apart.
	FacesMaxEdge = 1024
	// FacesProtocol is the faces@1 model-declaration revision.
	FacesProtocol = 1

	facesSpecsTimeout = 10 * time.Second
	facesCallTimeout  = 60 * time.Second
	facesOpenTimeout  = 10 * time.Second

	// facesBlobID is the single blob a faces@1 call carries: the RGB8 frame.
	facesBlobID = "image"

	// facesMaxModelBytes caps one declared model file. YuNet is 224 KiB and
	// SFace 36.9 MiB, so the cap only exists to stop a declaration from turning
	// the host downloader into a disk-filling tool.
	facesMaxModelBytes = 512 << 20
)

// FacesImage is one RGB8 frame, row-major, top-left origin.
type FacesImage struct {
	Width  int
	Height int
	RGB    []byte
}

func (image FacesImage) validate() error {
	if image.Width <= 0 || image.Height <= 0 || image.Width > FacesMaxEdge || image.Height > FacesMaxEdge {
		return fmt.Errorf("face image size %dx%d is outside 1..%d", image.Width, image.Height, FacesMaxEdge)
	}
	if len(image.RGB) != image.Width*image.Height*3 {
		return fmt.Errorf("face image buffer is %d bytes, expected %d", len(image.RGB), image.Width*image.Height*3)
	}
	return nil
}

// FacesDetection mirrors one detection record from the plugin. Coordinates and
// sizes are in pixels of the image that was handed over, which is why the host
// keeps the scale factor of its own downscale step.
type FacesDetection struct {
	Score     float64      `json:"score"`
	X         float64      `json:"x"`
	Y         float64      `json:"y"`
	Width     float64      `json:"width"`
	Height    float64      `json:"height"`
	Landmarks [][2]float64 `json:"landmarks"`
}

// FacesDetectResult is the face.detect response.
type FacesDetectResult struct {
	Width        int              `json:"width"`
	Height       int              `json:"height"`
	PaddedWidth  int              `json:"paddedWidth"`
	PaddedHeight int              `json:"paddedHeight"`
	Faces        []FacesDetection `json:"faces"`
}

// FacesEmbedResult is the face.embed response. Embedding is the raw,
// un-normalized 128-dimensional vector; the host normalizes it so the stored
// form and the clustering code stay unchanged.
type FacesEmbedResult struct {
	Embedding []float32 `json:"embedding"`
	Norm      float64   `json:"norm"`
}

// FacesEngine identifies the algorithm implementation behind the plugin.
type FacesEngine struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// FacesModelSpec is one model the plugin declares. The field names match the old
// inference sidecar's model.specs exactly: the host downloader, the face_models
// table and the settings UI all already speak this shape.
type FacesModelSpec struct {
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

// FacesModelSpecs is the faces.getModelSpecs response.
type FacesModelSpecs struct {
	Protocol int              `json:"protocol"`
	Engine   FacesEngine      `json:"engine"`
	Models   []FacesModelSpec `json:"models"`
}

// FacesHealth is the faces.health response.
type FacesHealth struct {
	Engine    FacesEngine `json:"engine"`
	ModelsDir string      `json:"modelsDir"`
	Models    []struct {
		ID                string `json:"id"`
		Present           bool   `json:"present"`
		SizeBytes         int64  `json:"sizeBytes"`
		ExpectedSizeBytes int64  `json:"expectedSizeBytes"`
	} `json:"models"`
	Cache struct {
		Entries int   `json:"entries"`
		Bytes   int64 `json:"bytes"`
	} `json:"cache"`
}

// FacesPluginStatus is what the library sidebar asks before it shows the faces
// entry: an entry may only appear for a plugin that is actually installed,
// enabled and usable.
type FacesPluginStatus struct {
	Available bool   `json:"available"`
	Installed bool   `json:"installed"`
	Enabled   bool   `json:"enabled"`
	PluginID  string `json:"pluginId,omitempty"`
	Version   string `json:"version,omitempty"`
	Name      string `json:"name,omitempty"`
	Engine    string `json:"engine,omitempty"`
	EngineVer string `json:"engineVersion,omitempty"`
	// ModelsDeployed reports whether every declared model is present and hashed
	// on disk. The pipeline can start without it; the settings page cannot.
	ModelsDeployed bool   `json:"modelsDeployed"`
	Reason         string `json:"reason,omitempty"`
}

// FacesRuntime is one running faces@1 plugin process.
type FacesRuntime struct {
	runtime   *pluginRuntime
	PluginID  string
	Version   string
	Engine    FacesEngine
	Models    []FacesModelSpec
	modelsDir string
	closeOnce sync.Once
}

// SetFaceRuntimeDir points the host at the directory that carries the ONNX
// native addon. It is a host-wide setting because the addon is platform code,
// not plugin data.
func (m *Manager) SetFaceRuntimeDir(dir string) {
	m.mu.Lock()
	m.faceRuntimeDir = strings.TrimSpace(dir)
	m.mu.Unlock()
}

// SetLibraryDatabase records the library database the plugin may open
// read-only, or clears it when no library is open. A plugin is expected to treat
// the path as optional.
func (m *Manager) SetLibraryDatabase(path string) {
	m.mu.Lock()
	m.libraryDatabasePath = strings.TrimSpace(path)
	m.mu.Unlock()
}

// FaceModelsDir returns the host-owned face model directory. The host still owns
// the download: models are global (one copy for every library) while the plugin
// declaration only says which files and hashes it needs.
func (m *Manager) FaceModelsDir() string {
	return filepath.Join(appdata.New(m.configDir).Models, "face")
}

// FacesStatus reports the faces@1 plugin state without starting anything, so the
// sidebar can decide whether the faces entry exists.
func (m *Manager) FacesStatus() FacesPluginStatus {
	if m == nil {
		return FacesPluginStatus{Reason: "plugin manager unavailable"}
	}
	descriptor, err := m.enabledFacesPlugin()
	if err != nil {
		status := FacesPluginStatus{Reason: err.Error()}
		if candidate, ok := m.installedFacesPlugin(); ok {
			status.Installed = true
			status.PluginID = candidate.ID
			status.Version = candidate.Version
			status.Name = candidate.Name
		}
		return status
	}
	status := FacesPluginStatus{
		Available: true,
		Installed: true,
		Enabled:   true,
		PluginID:  descriptor.ID,
		Version:   descriptor.Version,
		Name:      descriptor.Name,
	}
	m.mu.Lock()
	running := m.facesRuntime
	m.mu.Unlock()
	// Reporting the engine version is best-effort: the sidebar only needs the
	// availability bit, and reading it must not race with FacesEngine starting
	// or stopping the process.
	if running != nil && running.PluginID == descriptor.ID {
		status.Engine = running.Engine.Name
		status.EngineVer = running.Engine.Version
		status.ModelsDeployed = faceModelsDeployed(m.FaceModelsDir(), running.Models)
	}
	return status
}

// faceModelsDeployed reports whether every declared model is present at its
// declared size. It deliberately does not hash: hashing 37 MiB on every status
// poll would cost more than the drift it guards against, and the downloader
// verifies the hash when it fetches.
func faceModelsDeployed(dir string, models []FacesModelSpec) bool {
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

// FaceModelSpecs returns the models the enabled faces plugin declares, starting
// the engine when it is not running. The declaration is authoritative: the host
// never hardcodes a model list, which is what lets the plugin swap algorithms
// without a host release.
func (m *Manager) FaceModelSpecs(ctx context.Context) ([]FacesModelSpec, error) {
	engine, err := m.FacesEngine(ctx)
	if err != nil {
		return nil, err
	}
	return engine.ModelSpecs().Models, nil
}

// installedFacesPlugin returns the first installed faces@1 plugin regardless of
// its switch state.
func (m *Manager) installedFacesPlugin() (PluginDescriptor, bool) {
	for _, plugin := range m.ListPlugins() {
		if descriptorSupportsContribution(plugin, facesDomain, facesAPIVersion) && plugin.Installed {
			return plugin, true
		}
	}
	return PluginDescriptor{}, false
}

// enabledFacesPlugin returns the faces@1 plugin that may run right now. The
// plugin-level switch is the only switch faces has: enabling the plugin is what
// makes the faces entry appear in the library sidebar.
func (m *Manager) enabledFacesPlugin() (PluginDescriptor, error) {
	if m == nil {
		return PluginDescriptor{}, errors.New("plugin manager unavailable")
	}
	m.mu.Lock()
	if err := m.loadPluginSettingsLocked(); err != nil {
		m.mu.Unlock()
		return PluginDescriptor{}, err
	}
	disabled := make(map[string]bool, len(m.pluginDisabled))
	for id, off := range m.pluginDisabled {
		disabled[id] = off
	}
	m.mu.Unlock()
	var installed, turnedOff bool
	for _, plugin := range m.ListPlugins() {
		if !descriptorSupportsContribution(plugin, facesDomain, facesAPIVersion) {
			continue
		}
		if !plugin.Installed {
			continue
		}
		installed = true
		if disabled[plugin.ID] {
			turnedOff = true
			continue
		}
		if !plugin.RuntimeAvailable || plugin.CompatibilityStatus != "compatible" {
			continue
		}
		// 未签名（unsigned/development）允许使用，只有签名校验失败的包才跳过。
		if !signatureUsable(plugin.SignatureStatus) {
			continue
		}
		return plugin, nil
	}
	if !installed {
		return PluginDescriptor{}, errors.New("人脸插件尚未安装")
	}
	if turnedOff {
		return PluginDescriptor{}, errors.New("人脸插件已停用")
	}
	return PluginDescriptor{}, errors.New("人脸插件当前不可用")
}

// FacesEngine returns the running faces@1 process, starting it when needed.
// Callers share one process; CloseFacesEngine stops it.
func (m *Manager) FacesEngine(ctx context.Context) (*FacesRuntime, error) {
	if m == nil {
		return nil, errors.New("plugin manager unavailable")
	}
	m.mu.Lock()
	if runtime := m.facesRuntime; runtime != nil {
		if runtime.Alive() {
			m.mu.Unlock()
			return runtime, nil
		}
		// The plugin process died (crash, kill, OOM). Drop the corpse so the
		// next call restarts it instead of handing back a dead pipe.
		m.facesRuntime = nil
	}
	if m.facesSlots == nil {
		m.facesSlots = make(chan struct{}, 1)
	}
	slots := m.facesSlots
	m.mu.Unlock()
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-slots }()
	// Another caller may have started the engine while this one waited.
	m.mu.Lock()
	if runtime := m.facesRuntime; runtime != nil {
		if runtime.Alive() {
			m.mu.Unlock()
			return runtime, nil
		}
		m.facesRuntime = nil
	}
	m.mu.Unlock()
	runtime, err := m.openFacesRuntime(ctx)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if existing := m.facesRuntime; existing != nil {
		m.mu.Unlock()
		_ = runtime.Close()
		return existing, nil
	}
	m.facesRuntime = runtime
	m.mu.Unlock()
	return runtime, nil
}

// CloseFacesEngine stops the shared faces@1 process. The caller uses it when the
// engine has been idle, and when the library closes.
func (m *Manager) CloseFacesEngine() {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.facesEpoch++
	runtime := m.facesRuntime
	m.facesRuntime = nil
	m.mu.Unlock()
	if runtime != nil {
		_ = runtime.Close()
	}
}

// FacesEngineHandle returns the shared faces@1 engine together with a release
// callback. The face pipeline (local_library) is handed this instead of the
// Manager, so it never has to know how plugins are discovered or launched; the
// callback stops the engine when the pipeline goes idle, which is what keeps
// the plugin process from outliving the last photo it looked at.
func (m *Manager) FacesEngineHandle(ctx context.Context) (*FacesRuntime, func(), error) {
	runtime, err := m.FacesEngine(ctx)
	if err != nil {
		return nil, nil, err
	}
	return runtime, m.CloseFacesEngine, nil
}

func (m *Manager) openFacesRuntime(ctx context.Context) (*FacesRuntime, error) {
	descriptor, err := m.enabledFacesPlugin()
	if err != nil {
		return nil, err
	}
	if err := m.validateStartIntegrity(descriptor.ManifestPath); err != nil {
		return nil, err
	}
	manifest, err := readManifest(descriptor.ManifestPath)
	if err != nil {
		return nil, err
	}
	for _, capability := range []string{facesCapabilityModels, facesCapabilityDetect, facesCapabilityEmbed} {
		if !slices.Contains(contributionCapabilities(manifest, facesDomain, facesAPIVersion), capability) {
			return nil, fmt.Errorf("人脸插件 %s 缺少 %s 能力", descriptor.ID, capability)
		}
	}
	if manifest.Type != PluginTypeNode {
		return nil, errors.New("人脸插件必须是 Node 插件")
	}
	if !manifestPermission(manifest.Permissions, permissionAddonsONNX) {
		return nil, fmt.Errorf("人脸插件 %s 的原生模块权限未启用", descriptor.ID)
	}
	packageDir := filepath.Dir(descriptor.ManifestPath)
	dataDir, err := m.pluginDataDir(descriptor.ID)
	if err != nil {
		return nil, err
	}
	if used, sizeErr := pluginDataDirSize(dataDir); sizeErr == nil {
		if quota := sqliteQuotaBytes(manifest); used > quota {
			return nil, fmt.Errorf("插件 %s 的数据已超出配额（已用 %s，上限 %s），请在插件设置里清理数据或调高配额", descriptor.ID, byteSizeLabel(used), byteSizeLabel(quota))
		}
	}
	modelsDir := m.FaceModelsDir()
	if err := os.MkdirAll(modelsDir, 0o700); err != nil {
		return nil, fmt.Errorf("create face model directory: %w", err)
	}
	m.mu.Lock()
	runtimeDir := m.faceRuntimeDir
	libraryDB := m.libraryDatabasePath
	m.mu.Unlock()
	if runtimeDir == "" {
		// 没被显式指定（正式启动路径）时按随包布局找一次，开发构建也能落到仓库里
		// 已经 pnpm 装好的 runtime/inference。
		runtimeDir = ResolveFaceRuntimeDir()
	}
	if runtimeDir == "" {
		return nil, errors.New("人脸推理缺少原生 ONNX 运行时，请重新安装应用")
	}
	scope := capabilityScope{DataDir: dataDir}
	if libraryDB != "" && manifestPermission(manifest.Permissions, permissionSQLiteLibraryRead) {
		scope.LibraryDB = libraryDB
		scope.LibraryDir = filepath.Dir(libraryDB)
	}
	command, scriptArgs, _, err := m.resolver.Resolve(ctx, manifest, packageDir)
	if err != nil {
		return nil, err
	}
	cleanEnv := cleanPluginEnvironment()
	cleanEnv = append(cleanEnv, capabilityEnvironment(manifest.Permissions, scope)...)
	cleanEnv = append(cleanEnv,
		"MO_GALLERY_FACE_MODELS="+modelsDir,
		"MO_GALLERY_FACE_RUNTIME="+runtimeDir,
	)
	// Node constants first, then the directories the faces domain grants, then
	// the capability flags, then the user script — the order documented in
	// docs/plugin-capabilities.md.
	nodeArgs := []string{
		"--max-old-space-size=512",
		"--experimental-permission",
		"--allow-fs-read=" + packageDir,
		"--allow-fs-read=" + modelsDir,
		"--allow-fs-read=" + runtimeDir,
	}
	nodeArgs = append(nodeArgs, capabilityLaunchArgs(manifest.Permissions, scope)...)
	args := append(nodeArgs, scriptArgs...)
	process, err := startPluginRuntimeFramed(command, args, cleanEnv)
	if err != nil {
		return nil, err
	}
	engine := &FacesRuntime{
		runtime:   process,
		PluginID:  descriptor.ID,
		Version:   descriptor.Version,
		modelsDir: modelsDir,
	}
	deadline, cancel := context.WithTimeout(ctx, facesOpenTimeout)
	defer cancel()
	stop := context.AfterFunc(deadline, func() { _ = engine.Close() })
	defer stop()
	var handshake Manifest
	if err := process.request(deadline, "plugin.getManifest", nil, &handshake); err != nil {
		_ = engine.Close()
		return nil, err
	}
	if handshake.ID != descriptor.ID || handshake.Version != descriptor.Version || !handshake.SupportsContribution(facesDomain, facesAPIVersion) {
		_ = engine.Close()
		return nil, errors.New("人脸插件握手信息不匹配")
	}
	specs, err := engine.modelSpecs(deadline)
	if err != nil {
		_ = engine.Close()
		return nil, err
	}
	if err := validateFacesModelSpecs(descriptor.ID, specs); err != nil {
		_ = engine.Close()
		return nil, err
	}
	engine.Engine = specs.Engine
	engine.Models = specs.Models
	return engine, nil
}

// validateFacesModelSpecs checks the declaration the plugin makes about its own
// models. The host never hardcodes a model list: it downloads and verifies what
// the engine says it needs, which is what lets one plugin ship YuNet + SFace
// today and something else tomorrow.
func validateFacesModelSpecs(pluginID string, specs FacesModelSpecs) error {
	if specs.Protocol != FacesProtocol {
		return fmt.Errorf("人脸插件 %s 的声明协议版本是 %d，宿主只支持 %d", pluginID, specs.Protocol, FacesProtocol)
	}
	if strings.TrimSpace(specs.Engine.Name) == "" || strings.TrimSpace(specs.Engine.Version) == "" {
		return fmt.Errorf("人脸插件 %s 未声明算法名称或版本", pluginID)
	}
	if len(specs.Models) == 0 || len(specs.Models) > 8 {
		return fmt.Errorf("人脸插件 %s 声明的模型数量必须在 1..8 之间", pluginID)
	}
	kinds := make(map[string]bool, 2)
	for _, spec := range specs.Models {
		if err := validateFacesModelSpec(pluginID, spec); err != nil {
			return err
		}
		kinds[spec.Kind] = true
	}
	for _, kind := range []string{"detector", "recognizer"} {
		if !kinds[kind] {
			return fmt.Errorf("人脸插件 %s 必须声明 %s 模型", pluginID, kind)
		}
	}
	return nil
}

func validateFacesModelSpec(pluginID string, spec FacesModelSpec) error {
	if spec.ID == "" || len(spec.ID) > 64 {
		return fmt.Errorf("人脸插件 %s 的模型 id 无效", pluginID)
	}
	switch spec.Kind {
	case "detector", "recognizer":
	default:
		return fmt.Errorf("人脸插件 %s 的模型 %s 类型无效：%s", pluginID, spec.ID, spec.Kind)
	}
	if strings.TrimSpace(spec.Version) == "" || len(spec.Version) > 64 {
		return fmt.Errorf("人脸插件 %s 的模型 %s 缺少版本", pluginID, spec.ID)
	}
	if strings.ContainsAny(spec.File, `/\`) {
		return fmt.Errorf("人脸插件 %s 的模型 %s 文件名必须是简单文件名", pluginID, spec.ID)
	}
	if _, err := safePathSegment(spec.File); err != nil {
		return fmt.Errorf("人脸插件 %s 的模型 %s 文件名无效：%s", pluginID, spec.ID, spec.File)
	}
	if spec.SizeBytes <= 0 {
		return fmt.Errorf("人脸插件 %s 的模型 %s 未声明体积", pluginID, spec.ID)
	}
	if spec.SizeBytes > facesMaxModelBytes {
		return fmt.Errorf("人脸插件 %s 的模型 %s 的体积 %d 字节超出单文件上限 %d", pluginID, spec.ID, spec.SizeBytes, facesMaxModelBytes)
	}
	hash := strings.ToLower(strings.TrimSpace(spec.SHA256))
	if len(hash) != 64 {
		return fmt.Errorf("人脸插件 %s 的模型 %s 的 sha256 无效", pluginID, spec.ID)
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return fmt.Errorf("人脸插件 %s 的模型 %s 的 sha256 无效", pluginID, spec.ID)
	}
	if strings.TrimSpace(spec.License) == "" {
		return fmt.Errorf("人脸插件 %s 的模型 %s 未声明许可", pluginID, spec.ID)
	}
	// The host, not the plugin, performs the download: a faces@1 plugin only
	// gets read access to the model directory, so it cannot fetch its own
	// weights. That is why the address has to be part of the declaration.
	if !strings.HasPrefix(strings.TrimSpace(spec.Source), "https://") {
		return fmt.Errorf("人脸插件 %s 的模型 %s 的下载地址必须是 https", pluginID, spec.ID)
	}
	if licenseURL := strings.TrimSpace(spec.LicenseURL); licenseURL != "" && !strings.HasPrefix(licenseURL, "https://") {
		return fmt.Errorf("人脸插件 %s 的模型 %s 的许可地址必须是 https", pluginID, spec.ID)
	}
	return nil
}

// modelSpecs asks the running plugin for its declaration.
func (engine *FacesRuntime) modelSpecs(ctx context.Context) (FacesModelSpecs, error) {
	deadline, cancel := context.WithTimeout(ctx, facesSpecsTimeout)
	defer cancel()
	var specs FacesModelSpecs
	if err := engine.runtime.request(deadline, "faces.getModelSpecs", nil, &specs); err != nil {
		return FacesModelSpecs{}, err
	}
	return specs, nil
}

// ModelSpecs returns the declaration the plugin made when it started.
func (engine *FacesRuntime) ModelSpecs() FacesModelSpecs {
	return FacesModelSpecs{Protocol: FacesProtocol, Engine: engine.Engine, Models: append([]FacesModelSpec(nil), engine.Models...)}
}

// Health reports whether every declared model is on disk.
func (engine *FacesRuntime) Health(ctx context.Context) (FacesHealth, error) {
	deadline, cancel := context.WithTimeout(ctx, facesSpecsTimeout)
	defer cancel()
	var health FacesHealth
	if err := engine.runtime.request(deadline, "faces.health", nil, &health); err != nil {
		return FacesHealth{}, err
	}
	return health, nil
}

// Detect runs face detection on one RGB8 frame.
func (engine *FacesRuntime) Detect(ctx context.Context, image FacesImage, scoreThreshold float64) (FacesDetectResult, error) {
	if err := image.validate(); err != nil {
		return FacesDetectResult{}, err
	}
	deadline, cancel := context.WithTimeout(ctx, facesCallTimeout)
	defer cancel()
	params := map[string]any{
		"image": map[string]any{
			"width":  image.Width,
			"height": image.Height,
			"blob":   blobRef{ID: facesBlobID, Length: len(image.RGB)},
		},
	}
	if scoreThreshold > 0 {
		params["scoreThreshold"] = scoreThreshold
	}
	var result FacesDetectResult
	if _, err := engine.runtime.requestWithBlobs(deadline, "face.detect", params, []outboundBlob{{ID: facesBlobID, Data: image.RGB}}, &result); err != nil {
		return FacesDetectResult{}, err
	}
	return result, nil
}

// Embed computes the raw embedding of one aligned face.
func (engine *FacesRuntime) Embed(ctx context.Context, image FacesImage, landmarks [][2]float64) (FacesEmbedResult, error) {
	if err := image.validate(); err != nil {
		return FacesEmbedResult{}, err
	}
	if len(landmarks) != 5 {
		return FacesEmbedResult{}, fmt.Errorf("face embedding needs 5 landmarks, got %d", len(landmarks))
	}
	deadline, cancel := context.WithTimeout(ctx, facesCallTimeout)
	defer cancel()
	params := map[string]any{
		"image": map[string]any{
			"width":  image.Width,
			"height": image.Height,
			"blob":   blobRef{ID: facesBlobID, Length: len(image.RGB)},
		},
		"landmarks": landmarks,
	}
	var result FacesEmbedResult
	if _, err := engine.runtime.requestWithBlobs(deadline, "face.embed", params, []outboundBlob{{ID: facesBlobID, Data: image.RGB}}, &result); err != nil {
		return FacesEmbedResult{}, err
	}
	return result, nil
}

// Alive reports whether the plugin process is still running. A caller that
// finds it dead must ask Manager for the engine again rather than reuse this
// one, because the runtime is not restartable in place.
func (engine *FacesRuntime) Alive() bool {
	if engine == nil || engine.runtime == nil {
		return false
	}
	return engine.runtime.alive()
}

// Close stops the plugin process exactly once.
func (engine *FacesRuntime) Close() error {
	if engine == nil {
		return nil
	}
	var err error
	engine.closeOnce.Do(func() { err = engine.runtime.stop() })
	return err
}
