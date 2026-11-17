package storage_plugins

import (
	"os"
	"path/filepath"
	"runtime"
)

// The host ships the ONNX native addon; the face algorithm ships as a plugin.
// That split is deliberate: onnxruntime-node carries per-platform native
// binaries (287 MB unpacked before pruning) and a host ABI, so one copy per
// installation is right, while the algorithm is replaceable and lives in
// <config>/storage-plugins/<plugin>/.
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
	platform := FaceRuntimePlatformKey()
	candidates := make([]string, 0, 10)
	if executable, err := os.Executable(); err == nil {
		dir := filepath.Dir(executable)
		candidates = append(candidates,
			// 安装包：resources/inference/<平台>（另有平铺布局的历史包袱）。
			filepath.Join(dir, "resources", faceRuntimeDirName, platform),
			filepath.Join(dir, "resources", faceRuntimeDirName),
			filepath.Join(dir, faceRuntimeDirName, platform),
			filepath.Join(dir, faceRuntimeDirName),
			// macOS 应用包：Contents/MacOS/<exe> → Contents/Resources/inference。
			filepath.Join(dir, "..", "Resources", faceRuntimeDirName, platform),
			filepath.Join(dir, "..", "resources", faceRuntimeDirName, platform),
			filepath.Join(dir, "..", "lib", "emulsion", faceRuntimeDirName, platform),
		)
	}
	// 开发构建：wails3 dev 的二进制在 build/bin 下，资源也在那里；同时容忍直接在
	// 仓库根启动（runtime/inference 里已经有 pnpm 装好的 addon）。
	if working, err := os.Getwd(); err == nil {
		candidates = append(candidates,
			filepath.Join(working, "build", "bin", "resources", faceRuntimeDirName, platform),
			filepath.Join(working, "runtime", faceRuntimeDirName),
		)
	}
	for _, candidate := range candidates {
		if faceRuntimePresent(candidate) {
			return candidate
		}
	}
	return ""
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
