package storage_plugins

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"mo-gallery-desktop/appdata"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type Manager struct {
	registry              *sourceRegistry
	pluginDir             string
	resolver              RuntimeResolver
	runtimeRoot           string
	configDir             string
	developerMode         bool
	allowSystemNode       bool
	nodeMu                sync.RWMutex
	nodeResolver          NodeRuntimeResolver
	trustedKeys           map[string]ed25519.PublicKey
	mu                    sync.Mutex
	runtimes              map[string]*pluginRuntime
	libraryDisabled       map[string]bool
	pluginDisabled        map[string]bool
	librarySlots          chan struct{}
	libraryDiscoverySlots chan struct{}
	libraryRuntimes       map[*LibraryRuntime]struct{}
	libraryEpoch          uint64
	// facesRuntime is the single faces@1 engine process. Unlike library
	// extensions it is long-lived: the face pipeline calls it per image, and
	// restarting an ONNX session for every thumbnail would dominate the cost.
	facesRuntime  *FacesRuntime
	facesSlots    chan struct{}
	facesEpoch    uint64
	facesSettings map[string]bool
	// embeddingRuntime is the single embedding@1 engine process. Same reasoning
	// as facesRuntime: it is long-lived, the pipeline calls it per text or
	// image, and restarting an ONNX session for every request would dominate
	// the cost.
	embeddingRuntime *EmbeddingRuntime
	embeddingSlots   chan struct{}
	embeddingEpoch   uint64
	// embeddingVariant is the weight precision the pipeline currently asks for
	// ("q4" / "quantized" / "fp32"). Empty means "whatever the plugin defaults
	// to", which is what the host did before the choice existed. Switching it
	// must restart the process: the ONNX sessions are bound to one set of files
	// at construction time, so a live engine cannot be re-pointed.
	embeddingVariant string
	// faceRuntimeDir is the host-owned directory that carries the ONNX native
	// addon. The plugin package stays dependency-free: 287 MiB of prebuilt
	// binaries do not belong in a downloadable plugin.
	faceRuntimeDir string
	// embeddingRuntimeDir is the host-owned directory that carries the same
	// ONNX native addon plus the tokenizer assets (one tree serves both
	// domains). Empty means "resolve from the packaged layout".
	embeddingRuntimeDir string
	// libraryDatabasePath is the host library database the plugin may open
	// read-only. Empty while no library is open.
	libraryDatabasePath string
}

func NewManager(configDir string) (*Manager, error) {
	registry, err := newSourceRegistry(configDir, NewCredentialStore())
	if err != nil {
		return nil, err
	}
	manager := newManagerState(configDir, registry)
	if err := manager.loadBundledPluginSigningKey(); err != nil {
		return nil, err
	}
	return manager, nil
}

func NewManagerWithCredentialStore(configDir string, credentials CredentialStore) (*Manager, error) {
	registry, err := newSourceRegistry(configDir, credentials)
	if err != nil {
		return nil, err
	}
	manager := newManagerState(configDir, registry)
	if err := manager.loadBundledPluginSigningKey(); err != nil {
		return nil, err
	}
	return manager, nil
}

// newManagerState 组装一个 Manager，并按当前开关构造 Node 运行时解析器。
// 运行时不再随包嵌入：只认应用包里的运行时、官方下载到配置目录的运行时，
// 以及（用户显式允许时）系统 PATH 上的 Node。
func newManagerState(configDir string, registry *sourceRegistry) *Manager {
	manager := &Manager{
		registry:    registry,
		configDir:   configDir,
		pluginDir:   appdata.New(configDir).Plugins,
		runtimeRoot: defaultNodeRuntimeRoot(),
		trustedKeys: make(map[string]ed25519.PublicKey),
		runtimes:    make(map[string]*pluginRuntime),
	}
	manager.rebuildRuntimeResolver()
	return manager
}

// rebuildRuntimeResolver 在开关变化后重建解析器（插件解析与 NodeExecutable 共用）。
func (m *Manager) rebuildRuntimeResolver() {
	m.nodeMu.RLock()
	allowSystemNode := m.allowSystemNode
	development := m.developerMode
	m.nodeMu.RUnlock()
	m.resolver, m.nodeResolver = buildRuntimeResolvers(m.runtimeRoot, electronRuntimePathFromEnv(), nodeRuntimeBundleRoot(m.configDir), allowSystemNode, development)
}

func (m *Manager) SetDeveloperMode(enabled bool) {
	m.nodeMu.Lock()
	m.developerMode = enabled
	m.nodeMu.Unlock()
	m.rebuildRuntimeResolver()
}

// signatureUsable 报告某个签名状态是否允许安装与运行该插件。
//
// 产品决定（2026-10）：未签名只做标志、不禁止使用——本机以开发目录装进来的插件、
// 以及没有签名文件的第三方包都应该能跑起来，界面用「未签名」徽章提示用户自行确认来源。
// 唯一被拒绝的状态是 invalid：签名文件在、但用的不是可信密钥或 checksums 被改过，
// 说明包的内容与签名不符，不能当作可信代码启动。
func signatureUsable(signatureStatus string) bool {
	// 状态都是本包自己写的小写字面量，这里仍归一化一次：前端 signatureTone 也是这么比的，
	// 两边对「大小写/空白差异」的判断保持一致，避免将来多一个来源就悄悄放行。
	return strings.ToLower(strings.TrimSpace(signatureStatus)) != "invalid"
}

// SetAllowSystemNode 允许把系统 PATH 上的 Node 当作兜底运行时。默认关闭：
// 打开后插件与人脸推理会跑在一个未经校验的二进制上。
func (m *Manager) SetAllowSystemNode(enabled bool) {
	m.nodeMu.Lock()
	m.allowSystemNode = enabled
	m.nodeMu.Unlock()
	m.rebuildRuntimeResolver()
}

// systemNodeAllowed 报告系统 Node 是否可用于兜底（开发构建始终允许）。
func (m *Manager) systemNodeAllowed() bool {
	m.nodeMu.RLock()
	defer m.nodeMu.RUnlock()
	return m.allowSystemNode || m.developerMode
}

// NodeExecutable returns the Node runtime shared by storage plugins, the faces
// plugin and the agent runtime.
func (m *Manager) NodeExecutable(ctx context.Context) (string, error) {
	runtime, err := m.NodeRuntime(ctx)
	if err != nil {
		return "", err
	}
	return runtime.Path, nil
}

// NodeRuntime 与 NodeExecutable 相同，但带上把这份可执行文件当 Node 跑所需的
// 环境（应用自带的 Electron 需要 ELECTRON_RUN_AS_NODE=1）。
func (m *Manager) NodeRuntime(ctx context.Context) (NodeRuntime, error) {
	m.nodeMu.RLock()
	resolver := m.nodeResolver
	m.nodeMu.RUnlock()
	return resolver.ResolveNodeRuntime(ctx)
}

func (m *Manager) SetTrustedSigningKey(keyID string, key ed25519.PublicKey) error {
	if strings.TrimSpace(keyID) == "" || len(key) != ed25519.PublicKeySize {
		return errors.New("plugin signing key id and Ed25519 public key are required")
	}
	if m.trustedKeys == nil {
		m.trustedKeys = make(map[string]ed25519.PublicKey)
	}
	m.trustedKeys[strings.TrimSpace(keyID)] = append(ed25519.PublicKey(nil), key...)
	return nil
}

func (m *Manager) loadBundledPluginSigningKey() error {
	current := signingKeyValue(BundledPluginSigningPublicKey, builtinPluginSigningPublicKey)
	legacy := signingKeyValue(BundledLegacyPluginSigningPublicKey, builtinLegacyPluginSigningPublicKey)
	if strings.TrimSpace(current) != "" && strings.TrimSpace(legacy) != "" && strings.TrimSpace(BundledPluginSigningKeyID) == "mo-gallery-plugins-v1" {
		return errors.New("current and legacy plugin signing keys must have distinct ids")
	}
	for _, bundled := range []struct{ id, value string }{
		{BundledPluginSigningKeyID, current},
		{"mo-gallery-plugins-v1", legacy},
	} {
		if strings.TrimSpace(bundled.value) == "" {
			continue
		}
		key, err := decodeEd25519PublicKey(bundled.value)
		if err != nil {
			return fmt.Errorf("load bundled plugin signing key %s: %w", bundled.id, err)
		}
		if err := m.SetTrustedSigningKey(bundled.id, key); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) ListPlugins() []PluginDescriptor {
	result := make([]PluginDescriptor, 0)
	known := make(map[string]bool)
	// Official plugins are normally installed from a repository source, not
	// shipped inside the Desktop release. A bundled directory remains useful
	// for local development and offline installations.
	if bundled, err := discoverManifests(m.bundledPluginDir(), m.resolver, m.trustedKeys); err == nil {
		for _, plugin := range bundled {
			plugin.BuiltIn = false
			result = append(result, plugin)
			known[plugin.ID] = true
		}
	}
	if external, err := discoverManifests(m.pluginDir, m.resolver, m.trustedKeys); err == nil {
		for _, plugin := range external {
			if known[plugin.ID] {
				continue
			}
			result = append(result, plugin)
			known[plugin.ID] = true
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	// One settings read for the whole list: the plugin-level enable switch is
	// surfaced on every descriptor so the settings page can render it, and the
	// read is cheap compared with the manifest discovery above.
	disabled := m.disabledPluginIDs()
	for i := range result {
		result[i].Enabled = !disabled[result[i].ID]
	}
	return result
}

// System-plugin names are the forward-compatible API. The storage-prefixed
// methods remain below as compatibility entrypoints for existing Wails clients.
func (m *Manager) ListSystemPlugins() []PluginDescriptor { return m.ListPlugins() }
func (m *Manager) ListSystemPluginVersions(pluginID string) ([]PluginVersionDescriptor, error) {
	return m.ListPluginVersions(pluginID)
}
func (m *Manager) InstallSystemPlugin(pluginDirectory string) (PluginDescriptor, error) {
	return m.InstallPlugin(pluginDirectory)
}
func (m *Manager) InstallSystemPluginPackage(packagePath string) (PluginDescriptor, error) {
	return m.InstallPluginPackage(packagePath)
}
func (m *Manager) RollbackSystemPlugin(pluginID, version string) error {
	return m.RollbackPlugin(pluginID, version)
}
func (m *Manager) UninstallSystemPlugin(pluginID string) error { return m.UninstallPlugin(pluginID) }
func (m *Manager) SystemPluginLocation(pluginID string) (string, error) {
	return m.PluginLocation(pluginID)
}

// ListPluginVersions returns the validated versions stored for one plugin.
// Paths and executable commands stay host-side; the renderer only receives
// enough state to explain compatibility and choose a rollback target.
func (m *Manager) ListPluginVersions(pluginID string) ([]PluginVersionDescriptor, error) {
	pluginID = strings.TrimSpace(pluginID)
	if !validPluginID(pluginID) {
		return nil, errors.New("storage plugin id is invalid")
	}
	root := filepath.Join(m.pluginDir, pluginID)
	entries, err := os.ReadDir(root)
	if err != nil {
		if os.IsNotExist(err) {
			return []PluginVersionDescriptor{}, nil
		}
		return nil, fmt.Errorf("list storage plugin versions: %w", err)
	}
	activeDir := activePackageDir(root)
	activeVersion := ""
	if activeDir != "" && filepath.Dir(activeDir) == filepath.Clean(root) {
		activeVersion = filepath.Base(activeDir)
	}
	result := make([]PluginVersionDescriptor, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		version := entry.Name()
		if validateVersionDirectory(version) != nil {
			continue
		}
		versionDir := filepath.Join(root, version)
		manifest, readErr := readManifest(filepath.Join(versionDir, pluginManifestFileName))
		if readErr != nil || manifest.ID != pluginID {
			continue
		}
		if payloadErr := validateInstalledPayload(versionDir, manifest); payloadErr != nil {
			continue
		}
		_, _, _, resolveErr := m.resolver.Resolve(context.Background(), manifest, versionDir)
		runtimeStatus := ""
		if resolveErr != nil {
			runtimeStatus = resolveErr.Error()
		}
		signatureStatus := manifestSignatureStatus(filepath.Join(versionDir, pluginManifestFileName), m.trustedKeys)
		result = append(result, PluginVersionDescriptor{
			PluginID: pluginID, Version: manifest.Version, Type: manifest.Type,
			Runtime: manifest.Runtime, Platforms: append([]string(nil), manifest.Platforms...),
			Active: manifest.Version == activeVersion, RuntimeAvailable: resolveErr == nil,
			RuntimeStatus: runtimeStatus, SignatureStatus: signatureStatus,
		})
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Active != result[j].Active {
			return result[i].Active
		}
		return result[i].Version > result[j].Version
	})
	return result, nil
}

func (m *Manager) bundledPluginDir() string {
	executable, err := os.Executable()
	if err != nil {
		return ""
	}
	return filepath.Join(filepath.Dir(executable), "storage-plugins")
}

func (m *Manager) InstallPlugin(pluginDirectory string) (PluginDescriptor, error) {
	if strings.TrimSpace(pluginDirectory) == "" {
		return PluginDescriptor{}, errors.New("plugin directory is required")
	}
	manifestPath, err := filepath.Abs(pluginDirectory)
	if err != nil {
		return PluginDescriptor{}, fmt.Errorf("resolve plugin directory: %w", err)
	}
	if info, statErr := os.Stat(manifestPath); statErr == nil && info.IsDir() {
		manifestPath = filepath.Join(manifestPath, pluginManifestFileName)
	} else if statErr != nil {
		return PluginDescriptor{}, fmt.Errorf("stat plugin directory: %w", statErr)
	}
	if err := os.MkdirAll(m.pluginDir, 0o700); err != nil {
		return PluginDescriptor{}, fmt.Errorf("create plugin directory: %w", err)
	}
	descriptor, err := installManifest(manifestPath, m.pluginDir, m.resolver)
	if err == nil {
		m.stopRuntimesForPlugin(descriptor.ID)
	}
	return descriptor, err
}

func (m *Manager) InstallPluginPackage(packagePath string) (PluginDescriptor, error) {
	packageData, err := inspectPluginPackage(packagePath, m.trustedKeys)
	if err != nil {
		return PluginDescriptor{}, err
	}
	defer os.RemoveAll(packageData.Directory)
	descriptor, err := installDirectory(packageData.Directory, packageData.Manifest, m.pluginDir, m.resolver, packageData.SignatureStatus, false)
	if err == nil {
		m.stopRuntimesForPlugin(descriptor.ID)
	}
	return descriptor, err
}

func (m *Manager) RollbackPlugin(pluginID, version string) error {
	pluginID = strings.TrimSpace(pluginID)
	version = strings.TrimSpace(version)
	if !validPluginID(pluginID) {
		return errors.New("storage plugin id is invalid")
	}
	if err := validateVersionDirectory(version); err != nil {
		return err
	}
	root := filepath.Join(m.pluginDir, pluginID)
	versionDir := filepath.Join(root, version)
	manifest, err := readManifest(filepath.Join(versionDir, pluginManifestFileName))
	if err != nil {
		return fmt.Errorf("plugin version is unavailable: %w", err)
	}
	if manifest.ID != pluginID {
		return errors.New("plugin version manifest id mismatch")
	}
	if err := validateInstalledPayload(versionDir, manifest); err != nil {
		return err
	}
	if err := m.validateStartIntegrity(filepath.Join(versionDir, pluginManifestFileName)); err != nil {
		return err
	}
	if err := writeCurrentVersion(root, version); err != nil {
		return fmt.Errorf("rollback plugin version: %w", err)
	}
	m.stopRuntimesForPlugin(pluginID)
	return nil
}

// UninstallPlugin removes an externally installed plugin package while keeping
// its storage source records and credentials. Sources become temporarily
// unavailable until the same plugin ID is installed again, at which point
// their configuration can be used without re-entering it.
func (m *Manager) UninstallPlugin(pluginID string) error {
	pluginID = strings.TrimSpace(pluginID)
	if pluginID == "" {
		return errors.New("storage plugin id is required")
	}
	var descriptor *PluginDescriptor
	for _, item := range m.ListPlugins() {
		if item.ID == pluginID {
			copy := item
			descriptor = &copy
			break
		}
	}
	if descriptor == nil {
		return fmt.Errorf("storage plugin not found: %s", pluginID)
	}
	pluginPath := filepath.Dir(descriptor.ManifestPath)
	pluginRoot := pluginPath
	if filepath.Base(pluginRoot) == descriptor.Version {
		pluginRoot = filepath.Dir(pluginRoot)
	}
	if filepath.Clean(filepath.Dir(pluginRoot)) != filepath.Clean(m.pluginDir) {
		return errors.New("bundled storage plugins cannot be uninstalled")
	}
	// Stop all source runtimes before removing the package. The registry and
	// credential store intentionally remain untouched so reinstalling this
	// plugin restores the existing sources automatically.
	m.stopRuntimesForPlugin(pluginID)
	if err := os.RemoveAll(pluginRoot); err != nil {
		return fmt.Errorf("remove storage plugin: %w", err)
	}
	return nil
}

func (m *Manager) PluginLocation(pluginID string) (string, error) {
	pluginID = strings.TrimSpace(pluginID)
	if pluginID == "" {
		return "", errors.New("storage plugin id is required")
	}
	for _, plugin := range m.ListPlugins() {
		if plugin.ID != pluginID {
			continue
		}
		if plugin.ManifestPath != "" {
			return filepath.Dir(plugin.ManifestPath), nil
		}
		if plugin.Command != "" {
			return filepath.Dir(plugin.Command), nil
		}
		executable, err := os.Executable()
		if err != nil {
			return "", fmt.Errorf("resolve desktop executable: %w", err)
		}
		return filepath.Dir(executable), nil
	}
	return "", fmt.Errorf("storage plugin not found: %s", pluginID)
}

// PluginUIRoot resolves the directory that holds a plugin's declared ui@1
// entry — `ui/` for an entry of `ui/index.html`. The asset handler serves only
// files below this directory, so a plugin cannot expose its runtime bundle,
// signature files or anything else outside the tree it explicitly published as
// UI. An error means the plugin ships no web UI, and callers must fall back to
// the host-rendered JSON-Schema form.
func (m *Manager) PluginUIRoot(pluginID string) (string, error) {
	pluginID = strings.TrimSpace(pluginID)
	if pluginID == "" {
		return "", errors.New("storage plugin id is required")
	}
	for _, plugin := range m.ListPlugins() {
		if plugin.ID != pluginID {
			continue
		}
		if plugin.UI == nil || strings.TrimSpace(plugin.UI.Entry) == "" {
			return "", fmt.Errorf("plugin %s does not declare a ui@1 surface", pluginID)
		}
		if !plugin.Installed || plugin.ManifestPath == "" {
			return "", fmt.Errorf("plugin %s is not installed", pluginID)
		}
		if plugin.CompatibilityStatus != "" && plugin.CompatibilityStatus != "compatible" {
			return "", fmt.Errorf("plugin %s is not compatible: %s", pluginID, plugin.CompatibilityStatus)
		}
		if descriptorSupportsContribution(plugin, "file-preview", "1") {
			if _, err := m.extensionPluginVersion(pluginID, "file-preview"); err != nil {
				return "", err
			}
		}
		entry, err := resolvePackagePath(filepath.Dir(plugin.ManifestPath), plugin.UI.Entry)
		if err != nil {
			return "", fmt.Errorf("resolve plugin %s ui entry: %w", pluginID, err)
		}
		return filepath.Dir(entry), nil
	}
	return "", fmt.Errorf("storage plugin not found: %s", pluginID)
}

// PluginIconPath resolves a plugin's declared logo inside its own installed
// package directory. The manifest declares a package-relative path (for example
// `assets/logo-white.png`); the host never reads a renderer-supplied path and
// never keeps a copy of the image in the application tree.
//
// Older packages that predate the `icon` field fall back to the conventional
// `assets/logo-white.png` / `assets/icon.png`, so repackaging a plugin is not a
// prerequisite for the fallback to work.
func (m *Manager) PluginIconPath(pluginID string) (string, error) {
	pluginID = strings.TrimSpace(pluginID)
	if pluginID == "" {
		return "", errors.New("storage plugin id is required")
	}
	for _, plugin := range m.ListPlugins() {
		if plugin.ID != pluginID {
			continue
		}
		if !plugin.Installed || plugin.ManifestPath == "" {
			return "", fmt.Errorf("plugin %s is not installed", pluginID)
		}
		manifest, err := readManifest(plugin.ManifestPath)
		if err != nil {
			return "", fmt.Errorf("read plugin %s manifest: %w", pluginID, err)
		}
		root := filepath.Dir(plugin.ManifestPath)
		candidates := []string{}
		if declared := strings.TrimSpace(manifest.Icon); declared != "" {
			candidates = append(candidates, declared)
		}
		candidates = append(candidates, "assets/logo-white.png", "assets/icon.png", "icon.png")
		for _, candidate := range candidates {
			resolved, err := resolvePackagePath(root, candidate)
			if err != nil {
				continue
			}
			info, err := os.Lstat(resolved)
			if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
				continue
			}
			return resolved, nil
		}
		return "", fmt.Errorf("plugin %s does not ship a logo", pluginID)
	}
	return "", fmt.Errorf("storage plugin not found: %s", pluginID)
}

// installedPluginIDs collects the ids of plugin packages that are present and
// usable. The predicate mirrors commandFor exactly (Installed && ManifestPath),
// so "available" reported to the renderer means a runtime can really start —
// reporting a source as available that commandFor would then reject is the bug
// this guards against.
func (m *Manager) installedPluginIDs() map[string]bool {
	result := make(map[string]bool)
	for _, plugin := range m.ListPlugins() {
		if plugin.Installed && plugin.ManifestPath != "" {
			result[plugin.ID] = true
		}
	}
	return result
}

// PluginInstalled reports whether one plugin package is currently installed.
func (m *Manager) PluginInstalled(pluginID string) bool {
	pluginID = strings.TrimSpace(pluginID)
	if pluginID == "" {
		return false
	}
	return m.installedPluginIDs()[pluginID]
}

func (m *Manager) ListSources() []SourceDTO {
	sources := m.registry.list()
	// One discovery pass for the whole list: ListPlugins walks the plugin
	// directories, so probing per source would multiply that cost.
	installed := m.installedPluginIDs()
	disabled := m.disabledPluginIDs()
	result := make([]SourceDTO, 0, len(sources))
	for _, source := range sources {
		result = append(result, SourceDTO{
			ID: source.ID, Name: source.Name, PluginID: source.PluginID,
			PluginVersion:   source.PluginVersion,
			Vendor:          InferVendor(source.PluginID, source.Config),
			PluginInstalled: installed[source.PluginID],
			PluginEnabled:   !disabled[source.PluginID],
			Config:          cloneStringMap(source.Config),
			Enabled:         source.Enabled, Status: source.Status, LastError: source.LastError,
			CreatedAt: source.CreatedAt, UpdatedAt: source.UpdatedAt,
		})
	}
	return result
}

func (m *Manager) GetSource(id string) (Source, bool) {
	return m.registry.get(strings.TrimSpace(id))
}

// GetSourceCredentials reads the persisted credentials for one source on
// demand. Credentials are intentionally excluded from SourceDTO/list calls.
func (m *Manager) GetSourceCredentials(id string) (map[string]string, error) {
	source, ok := m.GetSource(id)
	if !ok {
		return nil, fmt.Errorf("storage source not found: %s", strings.TrimSpace(id))
	}
	result := make(map[string]string, len(source.CredentialRefs))
	for name, reference := range source.CredentialRefs {
		value, err := m.registry.credentials.Get(reference)
		if err != nil {
			return nil, fmt.Errorf("read credential %s: %w", name, err)
		}
		result[name] = value
	}
	return result, nil
}

func (m *Manager) PluginID(sourceID string) string {
	source, ok := m.GetSource(sourceID)
	if !ok {
		return ""
	}
	return source.PluginID
}

func (m *Manager) CreateSource(input SourceInput) (SourceDTO, error) {
	input, err := m.normalizeSourceInput(input)
	if err != nil {
		return SourceDTO{}, err
	}
	source, err := m.registry.upsert(input)
	if err != nil {
		return SourceDTO{}, err
	}
	return m.sourceDTO(source), nil
}

func (m *Manager) UpdateSource(input SourceInput) (SourceDTO, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return SourceDTO{}, errors.New("storage source id is required")
	}
	if _, ok := m.GetSource(id); !ok {
		return SourceDTO{}, fmt.Errorf("storage source not found: %s", id)
	}
	input, err := m.normalizeSourceInput(input)
	if err != nil {
		return SourceDTO{}, err
	}
	m.stopRuntime(id)
	source, err := m.registry.upsert(input)
	if err != nil {
		return SourceDTO{}, err
	}
	return m.sourceDTO(source), nil
}

// normalizeSourceInput makes the installed catalog authoritative. Command and
// args are never accepted from the renderer because they would allow a source
// configuration to launch an arbitrary local process.
func (m *Manager) normalizeSourceInput(input SourceInput) (SourceInput, error) {
	pluginID := strings.TrimSpace(input.PluginID)
	if pluginID == "" {
		return SourceInput{}, errors.New("storage plugin id is required")
	}
	for _, plugin := range m.ListPlugins() {
		if plugin.ID != pluginID || !plugin.Installed {
			continue
		}
		if !descriptorSupportsContribution(plugin, "storage", pluginAPIVersion) {
			return SourceInput{}, fmt.Errorf("system plugin does not contribute storage@%s: %s", pluginAPIVersion, pluginID)
		}
		// 未签名插件允许使用（界面已用徽章标记）；只有签名校验失败——签名在、
		// 但用的不是可信密钥或 checksums 与签名不符——才认为包被改过、拒绝启动。
		if !signatureUsable(plugin.SignatureStatus) {
			return SourceInput{}, &PluginError{Code: ErrorInvalidManifest, Message: "system plugin integrity verification failed"}
		}
		if plugin.Type == PluginTypeExecutable && strings.TrimSpace(plugin.Command) == "" {
			continue
		}
		input.PluginID = pluginID
		input.Command = plugin.Command
		input.Args = append([]string(nil), plugin.Args...)
		return input, nil
	}
	return SourceInput{}, fmt.Errorf("storage plugin is not installed: %s", pluginID)
}

func (m *Manager) SetSourceEnabled(id string, enabled bool) (SourceDTO, error) {
	source, ok := m.GetSource(id)
	if !ok {
		return SourceDTO{}, fmt.Errorf("storage source not found: %s", id)
	}
	if !enabled {
		m.stopRuntime(id)
	}
	updated, err := m.registry.upsert(SourceInput{
		ID: id, Name: source.Name, PluginID: source.PluginID, Config: source.Config,
		Command: source.Command, Args: source.Args, Enabled: enabled,
	})
	if err != nil {
		return SourceDTO{}, err
	}
	if enabled {
		updated.Status = "idle"
		m.registry.updateStatus(id, "idle", "")
	} else {
		updated.Status = "disabled"
		m.registry.updateStatus(id, "disabled", "")
	}
	return m.sourceDTO(updated), nil
}

func (m *Manager) DeleteSource(id string) error {
	m.stopRuntime(id)
	return m.registry.remove(strings.TrimSpace(id))
}

func (m *Manager) TestSource(ctx context.Context, sourceID string) (HealthResult, error) {
	runtime, source, err := m.runtimeForSource(ctx, sourceID)
	if err != nil {
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	if !runtime.supports(capabilityHealth) {
		return HealthResult{Status: "error", Message: "storage plugin does not support health checks"}, errors.New("storage plugin does not support health checks")
	}
	healthCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var result HealthResult
	if err := runtime.request(healthCtx, "plugin.health", map[string]any{"sourceId": source.ID}, &result); err != nil {
		m.stopRuntime(source.ID)
		m.registry.updateStatus(source.ID, "error", err.Error())
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	m.registry.updateStatus(source.ID, result.Status, result.Message)
	return result, nil
}

func (m *Manager) Put(ctx context.Context, req PutRequest) (ObjectInfo, error) {
	if strings.TrimSpace(req.SourceID) == "" {
		return ObjectInfo{}, errors.New("storage source id is required")
	}
	if strings.TrimSpace(req.FilePath) == "" {
		return ObjectInfo{}, errors.New("upload file path is required")
	}
	runtime, source, err := m.runtimeForSource(ctx, req.SourceID)
	if err != nil {
		return ObjectInfo{}, err
	}
	if !runtime.supports(capabilityPut) {
		return ObjectInfo{}, errors.New("storage plugin does not support object.put")
	}
	key, err := resolveObjectKey(source.Config, req.Key, req.Path, req.UseFullPath)
	if err != nil {
		return ObjectInfo{}, err
	}
	handle, err := runtime.registerTransfer(req.FilePath, req.Progress)
	if err != nil {
		return ObjectInfo{}, fmt.Errorf("open upload transfer: %w", err)
	}
	defer runtime.unregisterTransfer(handle.ID)
	params := map[string]any{
		"sourceId": source.ID, "transferId": handle.ID, "key": key,
		"size": handle.Size, "contentType": req.ContentType,
		"checksum": req.Checksum, "idempotencyKey": req.IdempotencyKey,
	}
	var result ObjectInfo
	if err := runtime.request(ctx, "object.put", params, &result); err != nil {
		m.registry.updateStatus(source.ID, "error", err.Error())
		return ObjectInfo{}, err
	}
	if result.Key == "" {
		result.Key = key
	}
	if result.URLType == "" {
		result.URLType = urlTypePublic
	}
	if result.Size == 0 {
		result.Size = handle.Size
	}
	m.registry.updateStatus(source.ID, "ready", "")
	return result, nil
}

func (m *Manager) Delete(ctx context.Context, req DeleteRequest) error {
	runtime, source, err := m.runtimeForSource(ctx, req.SourceID)
	if err != nil {
		return err
	}
	if !runtime.supports(capabilityDelete) {
		return errors.New("storage plugin does not support object.delete")
	}
	key, err := resolveObjectKey(source.Config, req.Key, "", true)
	if err != nil {
		return err
	}
	if err := runtime.request(ctx, "object.delete", map[string]any{"sourceId": source.ID, "key": key}, nil); err != nil {
		m.registry.updateStatus(source.ID, "error", err.Error())
		return err
	}
	return nil
}

func (m *Manager) Get(ctx context.Context, req GetRequest) (ObjectInfo, error) {
	runtime, source, err := m.runtimeForSource(ctx, req.SourceID)
	if err != nil {
		return ObjectInfo{}, err
	}
	if !runtime.supports(capabilityGet) {
		return ObjectInfo{}, &PluginError{Code: ErrorCapabilityMissing, Message: "storage plugin does not support object.get"}
	}
	key, err := resolveObjectKey(source.Config, req.Key, "", true)
	if err != nil {
		return ObjectInfo{}, err
	}
	if strings.TrimSpace(req.DestinationPath) == "" {
		return ObjectInfo{}, errors.New("download destination path is required")
	}
	handle, err := runtime.registerDownloadTransfer(req.DestinationPath)
	if err != nil {
		return ObjectInfo{}, fmt.Errorf("open download transfer: %w", err)
	}
	defer runtime.unregisterTransfer(handle.ID)
	var result ObjectInfo
	if err := runtime.request(ctx, "object.get", map[string]any{"sourceId": source.ID, "key": key, "transferId": handle.ID}, &result); err != nil {
		return ObjectInfo{}, err
	}
	written, err := runtime.commitDownloadTransfer(handle.ID)
	if err != nil {
		return ObjectInfo{}, err
	}
	if result.Key == "" {
		result.Key = key
	}
	if result.Size == 0 {
		result.Size = written
	}
	return result, nil
}

func (m *Manager) Stat(ctx context.Context, req StatRequest) (ObjectInfo, error) {
	runtime, source, err := m.runtimeForSource(ctx, req.SourceID)
	if err != nil {
		return ObjectInfo{}, err
	}
	if !runtime.supports(capabilityStat) {
		return ObjectInfo{}, &PluginError{Code: ErrorCapabilityMissing, Message: "storage plugin does not support object.stat"}
	}
	key, err := resolveObjectKey(source.Config, req.Key, "", true)
	if err != nil {
		return ObjectInfo{}, err
	}
	var result ObjectInfo
	if err := runtime.request(ctx, "object.stat", map[string]any{"sourceId": source.ID, "key": key}, &result); err != nil {
		return ObjectInfo{}, err
	}
	return result, nil
}

func (m *Manager) List(ctx context.Context, req ListRequest) (ListResult, error) {
	runtime, source, err := m.runtimeForSource(ctx, req.SourceID)
	if err != nil {
		return ListResult{}, err
	}
	if !runtime.supports(capabilityList) {
		return ListResult{}, &PluginError{Code: ErrorCapabilityMissing, Message: "storage plugin does not support object.list"}
	}
	prefix := strings.TrimSpace(strings.ReplaceAll(req.Prefix, "\\", "/"))
	if strings.HasPrefix(prefix, "/") || strings.Split(prefix, "/")[0] == ".." || strings.Contains(prefix, "/../") || strings.Contains(prefix, "/./") {
		return ListResult{}, errors.New("invalid storage object prefix")
	}
	if req.Limit < 0 || req.Limit > 1000 {
		return ListResult{}, errors.New("storage object list limit must be between 0 and 1000")
	}
	// The prefix is a full bucket prefix: the source basePath is already part of
	// the stored keys, and the plugin env carries basePath="" (see
	// pluginEnvironment), so the worker never prepends it. Forwarding an empty
	// cursor string would make S3-compatible backends reject the request with
	// InvalidContinuation, so omit the key when there is no continuation token.
	params := map[string]any{"sourceId": source.ID, "prefix": prefix, "limit": req.Limit}
	if cursor := strings.TrimSpace(req.Cursor); cursor != "" {
		params["cursor"] = cursor
	}
	var result ListResult
	if err := runtime.request(ctx, "object.list", params, &result); err != nil {
		return ListResult{}, err
	}
	return result, nil
}

func (m *Manager) Move(ctx context.Context, req MoveRequest) (ObjectInfo, error) {
	runtime, source, err := m.runtimeForSource(ctx, req.SourceID)
	if err != nil {
		return ObjectInfo{}, err
	}
	if !runtime.supports(capabilityMove) {
		return ObjectInfo{}, &PluginError{Code: ErrorCapabilityMissing, Message: "storage plugin does not support object.move"}
	}
	fromKey, err := resolveObjectKey(source.Config, req.FromKey, "", true)
	if err != nil {
		return ObjectInfo{}, err
	}
	toKey, err := resolveObjectKey(source.Config, req.ToKey, "", true)
	if err != nil {
		return ObjectInfo{}, err
	}
	var result ObjectInfo
	if err := runtime.request(ctx, "object.move", map[string]any{"sourceId": source.ID, "fromKey": fromKey, "toKey": toKey}, &result); err != nil {
		return ObjectInfo{}, err
	}
	return result, nil
}

func (m *Manager) GetURL(ctx context.Context, req URLRequest) (ObjectInfo, error) {
	runtime, source, err := m.runtimeForSource(ctx, req.SourceID)
	if err != nil {
		return ObjectInfo{}, err
	}
	if !runtime.supports(capabilityGetURL) {
		return ObjectInfo{}, errors.New("storage plugin does not support object.getUrl")
	}
	key, err := resolveObjectKey(source.Config, req.Key, "", true)
	if err != nil {
		return ObjectInfo{}, err
	}
	var result ObjectInfo
	if err := runtime.request(ctx, "object.getUrl", map[string]any{"sourceId": source.ID, "key": key}, &result); err != nil {
		return ObjectInfo{}, err
	}
	return result, nil
}

func (m *Manager) runtimeForSource(ctx context.Context, sourceID string) (*pluginRuntime, Source, error) {
	source, ok := m.registry.get(strings.TrimSpace(sourceID))
	if !ok {
		return nil, Source{}, fmt.Errorf("storage source not found: %s", sourceID)
	}
	if !source.Enabled {
		return nil, source, errors.New("storage source is disabled")
	}
	// The plugin switch outranks the source switch, and it is checked before the
	// runtime cache so a disabled plugin can never reuse a live runtime.
	if !m.PluginEnabled(source.PluginID) {
		return nil, source, fmt.Errorf("storage plugin is disabled: %s", source.PluginID)
	}
	m.mu.Lock()
	if runtime := m.runtimes[source.ID]; runtime != nil {
		select {
		case <-runtime.closed:
			delete(m.runtimes, source.ID)
		default:
			m.mu.Unlock()
			return runtime, source, nil
		}
	}
	m.mu.Unlock()
	coldStart := time.Now()
	command, args, resolverEnv, err := m.commandFor(ctx, source)
	if err != nil {
		return nil, source, err
	}
	environment, err := m.pluginEnvironment(source)
	if err != nil {
		return nil, source, err
	}
	environment = append(environment, resolverEnv...)
	runtime, err := startPluginRuntime(command, args, environment)
	if err != nil {
		m.registry.updateStatus(source.ID, "error", err.Error())
		return nil, source, err
	}
	manifestCtx, cancel := withTimeout(ctx)
	defer cancel()
	manifest, capabilities, err := m.handshakeStorageRuntime(manifestCtx, runtime, source)
	if err != nil {
		_ = runtime.stop()
		m.registry.updateStatus(source.ID, "error", err.Error())
		return nil, source, err
	}
	runtime.mu.Lock()
	runtime.capabilities = capabilities
	runtime.mu.Unlock()
	m.registry.updatePluginVersion(source.ID, manifest.Version)
	var validation struct {
		Valid bool   `json:"valid"`
		Error string `json:"error,omitempty"`
	}
	if err := runtime.request(manifestCtx, "source.validate", map[string]any{"sourceId": source.ID, "config": source.Config}, &validation); err != nil {
		_ = runtime.stop()
		m.registry.updateStatus(source.ID, "error", err.Error())
		return nil, source, err
	}
	if !validation.Valid {
		_ = runtime.stop()
		message := validation.Error
		if message == "" {
			message = "storage source validation failed"
		}
		m.registry.updateStatus(source.ID, "error", message)
		return nil, source, errors.New(message)
	}
	m.mu.Lock()
	if existing := m.runtimes[source.ID]; existing != nil {
		m.mu.Unlock()
		_ = runtime.stop()
		return existing, source, nil
	}
	m.runtimes[source.ID] = runtime
	m.mu.Unlock()
	log.Printf("[storage-plugin] source %s plugin %s cold start (spawn+manifest+validate) took %s", source.ID, source.PluginID, time.Since(coldStart))
	m.registry.updateStatus(source.ID, "ready", "")
	return runtime, source, nil
}

// handshakeStorageRuntime performs the storage@1 handshake that every started
// worker must pass: fetch and normalize its runtime manifest, refuse a manifest
// whose id disagrees with the configured source, require the storage@1
// contribution and require source.validate. It is shared by the persistent
// source path and the unsaved test-connection path so the two can never drift.
func (m *Manager) handshakeStorageRuntime(ctx context.Context, runtime *pluginRuntime, source Source) (Manifest, map[string]struct{}, error) {
	var manifest Manifest
	if err := runtime.request(ctx, "plugin.getManifest", nil, &manifest); err != nil {
		return Manifest{}, nil, err
	}
	if manifest.ID != source.PluginID {
		return Manifest{}, nil, fmt.Errorf("storage plugin manifest id %q does not match source plugin %q", manifest.ID, source.PluginID)
	}
	if err := normalizeManifest(&manifest); err != nil {
		return Manifest{}, nil, &PluginError{Code: ErrorInvalidManifest, Message: "system plugin returned an invalid manifest", Cause: err}
	}
	if !manifest.SupportsContribution("storage", pluginAPIVersion) {
		return Manifest{}, nil, fmt.Errorf("system plugin does not contribute storage@%s", pluginAPIVersion)
	}
	capabilities := make(map[string]struct{}, len(manifest.Capabilities))
	for _, capability := range manifest.Capabilities {
		if strings.TrimSpace(capability) != "" {
			capabilities[strings.TrimSpace(capability)] = struct{}{}
		}
	}
	if _, ok := capabilities[capabilityValidate]; !ok {
		return Manifest{}, nil, errors.New("storage plugin must declare source.validate")
	}
	return manifest, capabilities, nil
}

// TestSourceConfig validates and health-checks an unsaved source definition.
// Nothing reaches the source registry: the host synthesizes a throwaway source,
// runs the same manifest handshake, validation and health call the persistent
// path uses, then stops the runtime. The synthetic source id never appears in
// the UI, so a plugin cannot use it to collide with — or observe — a configured
// source.
//
// sourceID is optional and only used to fill credentials the caller left blank
// from the store, which is what "leave empty to keep the saved credential"
// means when editing an existing source. Values are only read for a source that
// belongs to the same plugin, so one plugin can never test with another
// plugin's secrets.
func (m *Manager) TestSourceConfig(ctx context.Context, pluginID, sourceID string, config, credentials map[string]string) (HealthResult, error) {
	pluginID = strings.TrimSpace(pluginID)
	if pluginID == "" {
		err := errors.New("storage plugin id is required")
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	if !m.PluginInstalled(pluginID) {
		err := fmt.Errorf("storage plugin is not installed: %s", pluginID)
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	// cloneStringMap preserves nil, and both maps are written to below, so they
	// are normalized here rather than left to panic on an unsaved form that
	// submits no config or no credentials at all.
	effectiveConfig := cloneStringMap(config)
	if effectiveConfig == nil {
		effectiveConfig = make(map[string]string)
	}
	effectiveCredentials := cloneStringMap(credentials)
	if effectiveCredentials == nil {
		effectiveCredentials = make(map[string]string)
	}
	if sourceID = strings.TrimSpace(sourceID); sourceID != "" {
		if existing, ok := m.registry.get(sourceID); ok && existing.PluginID == pluginID {
			stored, err := m.GetSourceCredentials(sourceID)
			if err != nil {
				return HealthResult{Status: "error", Message: err.Error()}, err
			}
			for name, value := range stored {
				if strings.TrimSpace(effectiveCredentials[name]) == "" {
					effectiveCredentials[name] = value
				}
			}
		}
	}
	source := Source{
		ID:       fmt.Sprintf("preview-%d", time.Now().UnixNano()),
		PluginID: pluginID,
		Config:   effectiveConfig,
		Enabled:  true,
	}
	command, args, resolverEnv, err := m.commandFor(ctx, source)
	if err != nil {
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	environment, err := m.pluginEnvironmentWith(source, effectiveCredentials)
	if err != nil {
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	environment = append(environment, resolverEnv...)
	runtime, err := startPluginRuntime(command, args, environment)
	if err != nil {
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	defer func() { _ = runtime.stop() }()

	handshakeCtx, cancelHandshake := withTimeout(ctx)
	defer cancelHandshake()
	_, capabilities, err := m.handshakeStorageRuntime(handshakeCtx, runtime, source)
	if err != nil {
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	runtime.mu.Lock()
	runtime.capabilities = capabilities
	runtime.mu.Unlock()

	var validation struct {
		Valid bool   `json:"valid"`
		Error string `json:"error,omitempty"`
	}
	if err := runtime.request(handshakeCtx, "source.validate", map[string]any{"sourceId": source.ID, "config": source.Config}, &validation); err != nil {
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	if !validation.Valid {
		message := validation.Error
		if message == "" {
			message = "storage source validation failed"
		}
		return HealthResult{Status: "error", Message: message}, errors.New(message)
	}
	if !runtime.supports(capabilityHealth) {
		err := errors.New("storage plugin does not support health checks")
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	healthCtx, cancelHealth := context.WithTimeout(ctx, 30*time.Second)
	defer cancelHealth()
	var result HealthResult
	if err := runtime.request(healthCtx, "plugin.health", map[string]any{"sourceId": source.ID}, &result); err != nil {
		return HealthResult{Status: "error", Message: err.Error()}, err
	}
	return result, nil
}

func descriptorSupportsContribution(plugin PluginDescriptor, domain, apiVersion string) bool {
	for _, contribution := range plugin.Contributions {
		if contribution.Domain == domain && contribution.APIVersion == apiVersion {
			return true
		}
	}
	return len(plugin.Contributions) == 0 && domain == "storage" && plugin.APIVersion == apiVersion
}

func (m *Manager) validateStartIntegrity(manifestPath string) error {
	stage := filepath.Dir(manifestPath)
	manifest, err := readManifest(manifestPath)
	if err != nil {
		return &PluginError{Code: ErrorInvalidManifest, Message: "storage plugin manifest is invalid", Cause: err}
	}
	// 没有 signature.sig 的安装（开发目录安装、未签名包）没有可校验的签名：直接放行，
	// 由界面上的「未签名」标志提示用户。签名在时下面仍旧严格校验，被改过的包会被拦下。
	if _, statErr := os.Stat(filepath.Join(stage, pluginSignatureFileName)); os.IsNotExist(statErr) {
		return nil
	}
	names, err := packageFileNames(stage)
	if err != nil {
		return &PluginError{Code: ErrorInvalidManifest, Message: "storage plugin package is invalid", Cause: err}
	}
	if err := verifyPackageChecksums(stage, names); err != nil {
		return &PluginError{Code: ErrorInvalidManifest, Message: "storage plugin integrity verification failed", Cause: err}
	}
	status, err := verifyPackageSignature(stage, manifest, m.trustedKeys)
	if err != nil || !signatureUsable(status) {
		if err == nil {
			err = errors.New("storage plugin signature is not verified")
		}
		return &PluginError{Code: ErrorInvalidManifest, Message: "storage plugin trust verification failed", Cause: err}
	}
	return nil
}

func (m *Manager) commandFor(ctx context.Context, source Source) (string, []string, []string, error) {
	// Deep backstop for every "use this plugin" path, including TestSourceConfig.
	if !m.PluginEnabled(source.PluginID) {
		return "", nil, nil, fmt.Errorf("storage plugin is disabled: %s", source.PluginID)
	}
	for _, plugin := range m.ListPlugins() {
		if plugin.ID != source.PluginID || !plugin.Installed || plugin.ManifestPath == "" {
			continue
		}
		manifest, err := readManifest(plugin.ManifestPath)
		if err != nil {
			return "", nil, nil, &PluginError{Code: ErrorInvalidManifest, Message: "storage plugin manifest is invalid", Cause: err}
		}
		if err := m.validateStartIntegrity(plugin.ManifestPath); err != nil {
			return "", nil, nil, err
		}
		if hasUnsupportedContribution(manifest) {
			return "", nil, nil, &PluginError{Code: ErrorInvalidManifest, Message: "system plugin declares an unsupported contribution domain"}
		}
		command, args, env, err := m.resolver.Resolve(ctx, manifest, filepath.Dir(plugin.ManifestPath))
		if err != nil {
			return "", nil, nil, err
		}
		return command, args, env, nil
	}
	return "", nil, nil, fmt.Errorf("storage plugin is not installed: %s", source.PluginID)
}

func hasUnsupportedContribution(manifest Manifest) bool {
	for _, contribution := range manifest.Contributions {
		if contribution.APIVersion != "1" || (contribution.Domain != "storage" && contribution.Domain != "library" && contribution.Domain != "image-preview" && contribution.Domain != "file-preview" && contribution.Domain != facesDomain && contribution.Domain != "ui") {
			return true
		}
	}
	return false
}

func (m *Manager) pluginEnvironment(source Source) ([]string, error) {
	return m.pluginEnvironmentWith(source, nil)
}

// pluginEnvironmentWith builds the worker environment for one source. When
// credentials is non-nil its values are used directly, which is what the
// unsaved "test connection" path needs; otherwise the values are resolved from
// the OS credential store through the source's references. Credential names are
// emitted in sorted order so a test run and a saved run produce the same
// environment shape.
func (m *Manager) pluginEnvironmentWith(source Source, credentials map[string]string) ([]string, error) {
	config := cloneStringMap(source.Config)
	if config == nil {
		// A source configured without any options round-trips as a nil map, and
		// the line below writes to it.
		config = make(map[string]string)
	}
	// The host resolves the source base path into object keys. The worker must
	// not prepend it a second time.
	config["basePath"] = ""
	configJSON, err := json.Marshal(config)
	if err != nil {
		return nil, fmt.Errorf("encode plugin config: %w", err)
	}
	environment := []string{
		"MO_STORAGE_PLUGIN_SOURCE_ID=" + source.ID,
		"MO_STORAGE_PLUGIN_ID=" + source.PluginID,
		"MO_STORAGE_PLUGIN_CONFIG=" + string(configJSON),
	}
	if credentials != nil {
		names := make([]string, 0, len(credentials))
		for name := range credentials {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			value := credentials[name]
			// The form sends empty strings for "keep the stored credential";
			// forwarding an empty value would make the provider reject a
			// credential that is in fact still valid.
			if strings.TrimSpace(value) == "" {
				continue
			}
			environment = append(environment, "MO_STORAGE_PLUGIN_CREDENTIAL_"+envKey(name)+"="+value)
		}
		return environment, nil
	}
	for name, ref := range source.CredentialRefs {
		value, err := m.registry.credentials.Get(ref)
		if err != nil {
			return nil, fmt.Errorf("read credential %s: %w", name, err)
		}
		environment = append(environment, "MO_STORAGE_PLUGIN_CREDENTIAL_"+envKey(name)+"="+value)
	}
	return environment, nil
}

func (m *Manager) stopRuntime(sourceID string) {
	m.mu.Lock()
	runtime := m.runtimes[sourceID]
	delete(m.runtimes, sourceID)
	m.mu.Unlock()
	if runtime != nil {
		_ = runtime.stop()
	}
}

func (m *Manager) stopRuntimesForPlugin(pluginID string) {
	m.mu.Lock()
	m.libraryEpoch++
	var stopping []*LibraryRuntime
	for runtime := range m.libraryRuntimes {
		if runtime.PluginID == pluginID {
			stopping = append(stopping, runtime)
		}
	}
	var faces *FacesRuntime
	if m.facesRuntime != nil && m.facesRuntime.PluginID == pluginID {
		m.facesEpoch++
		faces = m.facesRuntime
		m.facesRuntime = nil
	}
	var embedding *EmbeddingRuntime
	if m.embeddingRuntime != nil && m.embeddingRuntime.PluginID == pluginID {
		m.embeddingEpoch++
		embedding = m.embeddingRuntime
		m.embeddingRuntime = nil
	}
	m.mu.Unlock()
	for _, runtime := range stopping {
		_ = runtime.Close()
	}
	if faces != nil {
		_ = faces.Close()
	}
	if embedding != nil {
		_ = embedding.Close()
	}
	for _, source := range m.registry.list() {
		if source.PluginID == pluginID {
			m.stopRuntime(source.ID)
		}
	}
}

func (m *Manager) StopAll() {
	m.mu.Lock()
	runtimes := make([]*pluginRuntime, 0, len(m.runtimes))
	for id, runtime := range m.runtimes {
		runtimes = append(runtimes, runtime)
		delete(m.runtimes, id)
	}
	m.libraryEpoch++
	m.facesEpoch++
	faces := m.facesRuntime
	m.facesRuntime = nil
	m.embeddingEpoch++
	embedding := m.embeddingRuntime
	m.embeddingRuntime = nil
	libraries := make([]*LibraryRuntime, 0, len(m.libraryRuntimes))
	for runtime := range m.libraryRuntimes {
		libraries = append(libraries, runtime)
	}
	m.mu.Unlock()
	for _, runtime := range runtimes {
		_ = runtime.stop()
	}
	for _, runtime := range libraries {
		_ = runtime.Close()
	}
	if faces != nil {
		_ = faces.Close()
	}
	if embedding != nil {
		_ = embedding.Close()
	}
}

func (m *Manager) sourceDTO(source Source) SourceDTO {
	return SourceDTO{
		ID: source.ID, Name: source.Name, PluginID: source.PluginID,
		PluginVersion:   source.PluginVersion,
		Vendor:          InferVendor(source.PluginID, source.Config),
		PluginInstalled: m.PluginInstalled(source.PluginID),
		PluginEnabled:   m.PluginEnabled(source.PluginID),
		Config:          cloneStringMap(source.Config),
		Enabled:         source.Enabled, Status: source.Status, LastError: source.LastError,
		CreatedAt: source.CreatedAt, UpdatedAt: source.UpdatedAt,
	}
}

func resolveObjectKey(config map[string]string, key, subpath string, fullPath bool) (string, error) {
	key = strings.TrimSpace(strings.ReplaceAll(key, "\\", "/"))
	subpath = strings.TrimSpace(strings.ReplaceAll(subpath, "\\", "/"))
	if key == "" || strings.HasPrefix(key, "/") || strings.Contains(key, "..") {
		return "", errors.New("invalid storage object key")
	}
	if subpath != "" {
		if strings.HasPrefix(subpath, "/") || strings.Contains(subpath, "..") {
			return "", errors.New("invalid storage object path")
		}
		key = path.Join(subpath, key)
	}
	if !fullPath {
		if basePath := strings.Trim(strings.ReplaceAll(config["basePath"], "\\", "/"), "/"); basePath != "" {
			key = path.Join(basePath, key)
		}
	}
	key = strings.TrimPrefix(filepath.ToSlash(key), "/")
	if key == "" || key == "." {
		return "", errors.New("storage object key is empty")
	}
	return key, nil
}

func envKey(value string) string {
	var builder strings.Builder
	for _, r := range strings.ToUpper(value) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			builder.WriteRune(r)
		} else {
			builder.WriteByte('_')
		}
	}
	return builder.String()
}
