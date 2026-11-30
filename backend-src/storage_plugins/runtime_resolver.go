package storage_plugins

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type RuntimeResolver interface {
	Resolve(ctx context.Context, manifest Manifest, pluginDir string) (command string, args []string, env []string, err error)
}

// NodeRuntime 是解析到的 Node 可执行文件，加上「让这份可执行文件按 Node 运行」所需的
// 环境变量。官方 node 的 Env 为空；Electron 自带的那份 Node 需要 ELECTRON_RUN_AS_NODE=1。
type NodeRuntime struct {
	Path     string
	Env      []string
	Electron bool
}

type ExecutableRuntimeResolver struct{}

func (ExecutableRuntimeResolver) Resolve(ctx context.Context, manifest Manifest, pluginDir string) (string, []string, []string, error) {
	if err := contextError(ctx); err != nil {
		return "", nil, nil, err
	}
	if err := normalizeManifest(&manifest); err != nil {
		return "", nil, nil, err
	}
	key, err := platformKey()
	if err != nil {
		return "", nil, nil, err
	}
	if !manifestSupportsPlatform(manifest, key) {
		return "", nil, nil, &PluginError{Code: ErrorUnsupportedPlatform, Message: fmt.Sprintf("plugin %s does not support %s", manifest.ID, key)}
	}

	entry := manifest.Entry
	if len(manifest.Binaries) > 0 {
		entry = manifest.Binaries[key]
		if strings.TrimSpace(entry) == "" {
			return "", nil, nil, &PluginError{Code: ErrorUnsupportedPlatform, Message: fmt.Sprintf("plugin %s has no binary for %s", manifest.ID, key)}
		}
	}
	path, err := resolvePackagePath(pluginDir, entry)
	if err != nil {
		return "", nil, nil, &PluginError{Code: ErrorInvalidManifest, Message: "plugin executable path is invalid", Cause: err}
	}
	if err := validateExecutable(path); err != nil {
		return "", nil, nil, err
	}
	return path, append([]string(nil), manifest.Args...), nil, nil
}

type NodeRuntimeResolver struct {
	// RuntimeRoot is selected by the host/application bundle. It is never
	// accepted from a manifest or renderer request.
	RuntimeRoot string
	// ElectronBinary is the application's own Electron executable, injected by
	// the Electron main process (EMULSION_ELECTRON_BINARY). Electron embeds
	// Node in the same binary: with ELECTRON_RUN_AS_NODE=1 it is a complete Node,
	// so this tier needs no download and cannot drift from the app.
	ElectronBinary string
	// DownloadedRoot holds the runtime downloaded from nodejs.org into the
	// configuration directory (verified against the pinned official SHA-256).
	DownloadedRoot string
	// VerifyBundle is enabled for the application resolver. The public
	// constructor remains lightweight for resolver unit tests that use a fake
	// runtime file without a pinned version.
	VerifyBundle bool
	// AllowSystemNode permits a Node found on PATH. The settings UI keeps this
	// off by default because a plugin then runs on an unvetted binary.
	AllowSystemNode bool
	// AllowDevelopmentFallback permits a host-selected Node executable. Wails
	// only enables this in dev builds.
	AllowDevelopmentFallback bool
}

func NewNodeRuntimeResolver(runtimeRoot string) NodeRuntimeResolver {
	return NodeRuntimeResolver{RuntimeRoot: runtimeRoot}
}

func NewVerifiedNodeRuntimeResolver(runtimeRoot string) NodeRuntimeResolver {
	return NodeRuntimeResolver{RuntimeRoot: runtimeRoot, VerifyBundle: true}
}

func NewDevelopmentNodeRuntimeResolver(runtimeRoot string) NodeRuntimeResolver {
	return NodeRuntimeResolver{
		RuntimeRoot: runtimeRoot, VerifyBundle: true, AllowDevelopmentFallback: true, AllowSystemNode: true,
	}
}

func (r NodeRuntimeResolver) Resolve(ctx context.Context, manifest Manifest, pluginDir string) (string, []string, []string, error) {
	if err := contextError(ctx); err != nil {
		return "", nil, nil, err
	}
	if err := normalizeManifest(&manifest); err != nil {
		return "", nil, nil, err
	}
	if err := validateNodeRuntime(manifest); err != nil {
		return "", nil, nil, err
	}
	key, err := platformKey()
	if err != nil {
		return "", nil, nil, err
	}
	if !manifestSupportsPlatform(manifest, key) {
		return "", nil, nil, &PluginError{Code: ErrorUnsupportedPlatform, Message: fmt.Sprintf("plugin %s does not support %s", manifest.ID, key)}
	}
	entry, err := resolvePackagePath(pluginDir, manifest.Entry)
	if err != nil {
		return "", nil, nil, &PluginError{Code: ErrorInvalidManifest, Message: "node plugin entry is invalid", Cause: err}
	}
	if err := validateRegularFile(entry, "node plugin entry"); err != nil {
		return "", nil, nil, err
	}
	// The verified Node executable is shared with the agent runtime; this
	// method only adds the plugin entry and its environment on top of it.
	runtime, err := r.ResolveNodeRuntime(ctx)
	if err != nil {
		return "", nil, nil, err
	}
	args := make([]string, 0, len(manifest.Args)+1)
	args = append(args, entry)
	args = append(args, manifest.Args...)
	env := append([]string(nil), runtime.Env...)
	env = append(env, "MO_GALLERY_PLUGIN_RUNTIME="+RuntimeNode22)
	return runtime.Path, args, env, nil
}

// ResolveNodeExecutable returns the Node executable without a plugin manifest.
// The storage plugin host, the faces plugin and the agent runtime all run on the
// same runtime, so they go through this method instead of trusting PATH:
//
//  1. a runtime that ships inside the application package (RuntimeRoot);
//  2. the application's own Electron executable, entered through
//     ELECTRON_RUN_AS_NODE (ElectronBinary) — same file the app is already running
//     from, so it costs no download and cannot be out of sync;
//  3. a runtime downloaded from nodejs.org and verified against its official
//     SHA-256 (DownloadedRoot);
//  4. a Node found on PATH — only for development builds or when the user
//     explicitly allowed the system Node (AllowSystemNode).
//
// A missing or too old runtime is reported as an error; the settings UI offers
// the official download instead of silently running an unvetted binary.
func (r NodeRuntimeResolver) ResolveNodeExecutable(ctx context.Context) (string, error) {
	runtime, err := r.ResolveNodeRuntime(ctx)
	if err != nil {
		return "", err
	}
	return runtime.Path, nil
}

// ResolveNodeRuntime is ResolveNodeExecutable with the environment the caller must
// add when spawning the process (Electron's Node mode needs ELECTRON_RUN_AS_NODE=1).
func (r NodeRuntimeResolver) ResolveNodeRuntime(ctx context.Context) (NodeRuntime, error) {
	if err := contextError(ctx); err != nil {
		return NodeRuntime{}, err
	}
	key, err := platformKey()
	if err != nil {
		return NodeRuntime{}, err
	}
	var lastErr error
	if strings.TrimSpace(r.RuntimeRoot) != "" {
		nodePath, _, resolveErr := resolveNodeRuntimeTree(r.RuntimeRoot, key, "随包 Node 运行时", "", r.VerifyBundle)
		if resolveErr == nil {
			return NodeRuntime{Path: nodePath}, nil
		}
		lastErr = resolveErr
	} else if !r.AllowDevelopmentFallback && !r.AllowSystemNode && strings.TrimSpace(r.ElectronBinary) == "" {
		lastErr = &PluginError{Code: ErrorRuntimeMissing, Message: "bundled Node runtime directory is not configured"}
	}
	if strings.TrimSpace(r.ElectronBinary) != "" {
		if nodePath, _, err := resolveElectronRuntime(r.ElectronBinary); err == nil {
			return NodeRuntime{Path: nodePath, Env: []string{electronRunAsNodeEnv}, Electron: true}, nil
		} else if lastErr == nil {
			lastErr = err
		}
	}
	if strings.TrimSpace(r.DownloadedRoot) != "" {
		if nodePath, _, err := verifiedDownloadedNodeRuntime(r.DownloadedRoot, key); err == nil {
			return NodeRuntime{Path: nodePath}, nil
		}
	}
	if r.AllowDevelopmentFallback || r.AllowSystemNode {
		nodePath, _, systemErr := systemNodeRuntimePath()
		if systemErr == nil {
			return NodeRuntime{Path: nodePath}, nil
		}
		if lastErr == nil {
			lastErr = systemErr
		}
	}
	if lastErr == nil {
		lastErr = &PluginError{Code: ErrorRuntimeMissing, Message: "Node runtime is unavailable"}
	}
	return NodeRuntime{}, &PluginError{
		Code: ErrorRuntimeMissing,
		Message: fmt.Sprintf(
			"未找到可用的 Node 运行时（需要 Node %s 及以上）：可在设置中下载官方 Node %s，或允许使用系统已安装的 Node",
			MinimumNodeRuntimeVersion, BundledNodeRuntimeVersion,
		),
		Cause: lastErr,
	}
}

type defaultRuntimeResolver struct {
	executable ExecutableRuntimeResolver
	node       NodeRuntimeResolver
}

func (r defaultRuntimeResolver) Resolve(ctx context.Context, manifest Manifest, pluginDir string) (string, []string, []string, error) {
	if err := normalizeManifest(&manifest); err != nil {
		return "", nil, nil, err
	}
	if manifest.Type == PluginTypeNode {
		return r.node.Resolve(ctx, manifest, pluginDir)
	}
	return r.executable.Resolve(ctx, manifest, pluginDir)
}

// buildRuntimeResolvers pairs the plugin runtime resolver with the Node runtime
// resolver it uses, so the caller can keep both in sync while the Node settings
// change at runtime.
func buildRuntimeResolvers(runtimeRoot, electronBinary, downloadedRoot string, allowSystemNode, development bool) (RuntimeResolver, NodeRuntimeResolver) {
	node := NodeRuntimeResolver{
		RuntimeRoot:              runtimeRoot,
		ElectronBinary:           electronBinary,
		DownloadedRoot:           downloadedRoot,
		VerifyBundle:             true,
		AllowSystemNode:          allowSystemNode || development,
		AllowDevelopmentFallback: development,
	}
	return defaultRuntimeResolver{executable: ExecutableRuntimeResolver{}, node: node}, node
}

func defaultNodeRuntimeRoot() string {
	executable, err := os.Executable()
	if err != nil {
		return ""
	}
	base := filepath.Dir(executable)
	candidates := []string{
		filepath.Join(base, "resources", "runtimes", "node"),
		filepath.Join(base, "runtimes", "node"),
	}
	for _, candidate := range candidates {
		if info, statErr := os.Stat(candidate); statErr == nil && info.IsDir() {
			return candidate
		}
	}
	return candidates[0]
}

func contextError(ctx context.Context) error {
	if ctx == nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return &PluginError{Code: ErrorRequestTimeout, Message: "plugin runtime resolution was canceled", Cause: ctx.Err()}
	default:
		return nil
	}
}

func validateExecutable(path string) error {
	if err := validateRegularFile(path, "plugin executable"); err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil {
			return &PluginError{Code: ErrorRuntimeMissing, Message: "plugin executable is unavailable", Cause: err}
		}
		if info.Mode().Perm()&0o111 == 0 {
			return &PluginError{Code: ErrorRuntimeMissing, Message: "plugin executable is not executable"}
		}
	}
	return nil
}

func validateRegularFile(path, label string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return &PluginError{Code: ErrorRuntimeMissing, Message: label + " is missing", Cause: err}
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return &PluginError{Code: ErrorInvalidManifest, Message: label + " cannot be a symbolic link"}
	}
	if !info.Mode().IsRegular() {
		return &PluginError{Code: ErrorInvalidManifest, Message: label + " must be a regular file"}
	}
	return nil
}

func resolvePackagePath(root, relative string) (string, error) {
	relative = strings.TrimSpace(strings.ReplaceAll(relative, "\\", "/"))
	if relative == "" || strings.ContainsRune(relative, '\x00') || strings.HasPrefix(relative, "/") {
		return "", errors.New("path must be a non-empty relative path")
	}
	for _, segment := range strings.Split(relative, "/") {
		if segment == ".." {
			return "", errors.New("path must not contain parent segments")
		}
	}
	clean := filepath.Clean(filepath.FromSlash(relative))
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) || filepath.IsAbs(clean) || filepath.VolumeName(clean) != "" {
		return "", errors.New("path must remain inside the plugin directory")
	}
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	resolved := filepath.Join(rootAbs, clean)
	relativeToRoot, err := filepath.Rel(rootAbs, resolved)
	if err != nil || relativeToRoot == ".." || strings.HasPrefix(relativeToRoot, ".."+string(filepath.Separator)) || filepath.IsAbs(relativeToRoot) {
		return "", errors.New("path escapes the plugin directory")
	}
	return resolved, nil
}
