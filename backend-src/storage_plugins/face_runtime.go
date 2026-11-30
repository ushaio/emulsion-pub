package storage_plugins

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// The host ships the ONNX native addon; the face algorithm ships as a plugin.
// That split is deliberate: onnxruntime-node carries per-platform native
// binaries (287 MB unpacked before pruning) and a host ABI, so one copy per
// installation is right, while the algorithm is replaceable and lives in
// <config>/extensions/plugin/<plugin>/.
//
// A faces@1 plugin loads the addon through MO_GALLERY_FACE_RUNTIME, and an
// embedding@1 plugin receives the same directory through
// MO_GALLERY_EMBEDDING_RUNTIME: onnxruntime-node and the tokenizer assets live
// in one resources/inference/<platform> tree, so shipping them twice would only
// double the size of the installer. The host grants read access to exactly this
// directory (docs/plugin-capabilities.md).

// faceRuntimeDirName is the resource directory the build stages the addon into.
const faceRuntimeDirName = "inference"

// faceRuntimeAddonRelPath is the marker a directory must carry to count as the
// ONNX runtime. Checking the addon package rather than a manifest keeps the
// check honest across the staging script and a developer's own pnpm install.
const faceRuntimeAddonRelPath = "node_modules/onnxruntime-node/package.json"

// FaceRuntimePlatformKey returns the platform directory name. It must agree with
// build/fetch-inference-runtime.mjs, build/check-inference-runtime.mjs and
// local_library's face image helpers.
func FaceRuntimePlatformKey() string {
	if runtime.GOOS == "windows" && runtime.GOARCH == "amd64" {
		return "windows-amd64"
	}
	return runtime.GOOS + "-" + runtime.GOARCH
}

// ResolveInferenceRuntimeDir locates the ONNX native runtime for this platform,
// or returns "" when the build did not stage one (the plugin then reports that
// inference is unavailable instead of failing at an unrelated place). It is not
// named after faces alone because the same tree carries the tokenizer assets
// embedding@1 needs.
//
// It is exported so the host can hand the result to SetFaceRuntimeDir or
// SetEmbeddingRuntimeDir; callers that only read FacesStatus or
// EmbeddingStatus do not need it.
func ResolveInferenceRuntimeDir() string {
	var exeDir string
	if executable, err := os.Executable(); err == nil {
		exeDir = filepath.Dir(executable)
	}
	var working string
	if wd, err := os.Getwd(); err == nil {
		working = wd
	}
	return findInferenceRuntime(exeDir, working)
}

// inferenceRuntimeEnvOverride lets a launcher name the runtime directory outright
// (e.g. an Electron main process that knows process.resourcesPath). A directory
// is only accepted when it actually carries the addon, so a wrong value falls
// through to the layout search instead of producing a bogus path downstream.
const inferenceRuntimeEnvOverride = "EMULSION_INFERENCE_DIR"

// findInferenceRuntime is ResolveInferenceRuntimeDir with the two inputs that
// depend on how the process was started passed in, so a test can assert each
// packaging layout without moving the real executable.
func findInferenceRuntime(exeDir, working string) string {
	if override := strings.TrimSpace(os.Getenv(inferenceRuntimeEnvOverride)); override != "" && faceRuntimePresent(override) {
		return override
	}
	for _, candidate := range inferenceRuntimeCandidates(exeDir, working) {
		if faceRuntimePresent(candidate) {
			return candidate
		}
	}
	return ""
}

// inferenceRuntimeCandidates lists every directory the runtime may live in,
// most specific first. exeDir is the directory of the running binary and
// working the current working directory; either may be empty.
func inferenceRuntimeCandidates(exeDir, working string) []string {
	platform := FaceRuntimePlatformKey()
	candidates := make([]string, 0, 16)
	appendLayout := func(base string) {
		if base == "" {
			return
		}
		candidates = append(candidates,
			filepath.Join(base, faceRuntimeDirName, platform),
			filepath.Join(base, faceRuntimeDirName),
		)
	}
	if exeDir != "" {
		appendLayout(exeDir)
		// Electron 安装包：sidecar 在 resources/backend/emulsion-backend.exe，推理
		// 运行时在 resources/inference/<平台>——比 Wails 的「exe 就在 resources 里」
		// 多一层 backend，所以父目录也要当候选（父目录是 resources 时正好命中）。
		appendLayout(filepath.Dir(exeDir))
		// macOS 应用包：Contents/MacOS/<exe> → Contents/Resources/inference。
		candidates = append(candidates,
			filepath.Join(exeDir, "..", "Resources", faceRuntimeDirName, platform),
			filepath.Join(exeDir, "..", "resources", faceRuntimeDirName, platform),
			filepath.Join(exeDir, "..", "lib", "emulsion", faceRuntimeDirName, platform),
		)
	}
	if working != "" {
		// 开发构建：wails3 dev 的二进制在 build/bin 下，资源也在那里；Electron 开发
		// 态直接在仓库根启动 sidecar，staging 落在 backend-src/resources/inference，
		// 没有 staging 时退到 pnpm 装好的 backend-src/runtime/inference。
		candidates = append(candidates,
			filepath.Join(working, "build", "bin", "resources", faceRuntimeDirName, platform),
			filepath.Join(working, "backend-src", "resources", faceRuntimeDirName, platform),
			filepath.Join(working, "backend-src", "runtime", faceRuntimeDirName),
			filepath.Join(working, "runtime", faceRuntimeDirName),
		)
	}
	return candidates
}

// ResolveFaceRuntimeDir is the faces-era name for ResolveInferenceRuntimeDir.
// It stays as an alias because the faces domain and its tests already call it,
// and the directory it returns is still the one faces must be handed.
func ResolveFaceRuntimeDir() string {
	return ResolveInferenceRuntimeDir()
}

// faceRuntimePresent reports whether a directory carries the pruned addon.
func faceRuntimePresent(dir string) bool {
	if dir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(dir, filepath.FromSlash(faceRuntimeAddonRelPath)))
	return err == nil && info.Mode().IsRegular()
}
