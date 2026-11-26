package storage_plugins

import (
	"os"
	"path/filepath"
	"testing"
)

// writeAddonMarker lays down the addon manifest — the only marker
// ResolveInferenceRuntimeDir checks — inside dir.
func writeAddonMarker(t *testing.T, dir string) {
	t.Helper()
	manifest := filepath.Join(dir, filepath.FromSlash(faceRuntimeAddonRelPath))
	if err := os.MkdirAll(filepath.Dir(manifest), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(manifest, []byte("{}"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}
}

// stageInferenceRuntime lays out a fake staged runtime under base/<platform>,
// which is how the packaged and pnpm-installed trees are arranged.
func stageInferenceRuntime(t *testing.T, base string) string {
	t.Helper()
	dir := filepath.Join(base, FaceRuntimePlatformKey())
	writeAddonMarker(t, dir)
	return dir
}

func TestInferenceRuntimeCandidatesExeParent(t *testing.T) {
	platform := FaceRuntimePlatformKey()
	// Electron 安装包：resources/backend/emulsion-backend.exe，运行时在
	// resources/inference/<平台>（sidecar 的上一级）。
	exeDir := filepath.Join("Emulsion", "resources", "backend")
	parent := filepath.Join("Emulsion", "resources")
	want := filepath.Join(parent, faceRuntimeDirName, platform)
	candidates := inferenceRuntimeCandidates(exeDir, "")
	if !containsPath(candidates, want) {
		t.Fatalf("候选里缺 %s：%v", want, candidates)
	}
}

func TestInferenceRuntimeCandidatesDevLayouts(t *testing.T) {
	working := filepath.Join("repo")
	candidates := inferenceRuntimeCandidates("", working)
	for _, want := range []string{
		filepath.Join(working, "backend-src", "runtime", faceRuntimeDirName),
		filepath.Join(working, "backend-src", "resources", faceRuntimeDirName, FaceRuntimePlatformKey()),
	} {
		if !containsPath(candidates, want) {
			t.Fatalf("候选里缺 %s：%v", want, candidates)
		}
	}
}

func TestFindInferenceRuntimeElectronLayout(t *testing.T) {
	root := t.TempDir()
	t.Setenv(inferenceRuntimeEnvOverride, "")
	staged := stageInferenceRuntime(t, filepath.Join(root, "backend", faceRuntimeDirName))
	if got := findInferenceRuntime(filepath.Join(root, "backend"), ""); got != staged {
		t.Fatalf("期望 %s，得到 %q", staged, got)
	}
}

func TestFindInferenceRuntimeDevLayout(t *testing.T) {
	root := t.TempDir()
	t.Setenv(inferenceRuntimeEnvOverride, "")
	// 开发态 sidecar 在 <repo>/backend 下启动，cwd 是仓库根；没 stage 过时退到
	// backend-src/runtime/inference 里 pnpm 装好的树（node_modules 直接在根上）。
	staged := filepath.Join(root, "backend-src", "runtime", faceRuntimeDirName)
	writeAddonMarker(t, staged)
	if got := findInferenceRuntime(filepath.Join(root, "backend"), root); got != staged {
		t.Fatalf("期望 %s，得到 %q", staged, got)
	}
}

func TestFindInferenceRuntimeEnvOverride(t *testing.T) {
	root := t.TempDir()
	staged := stageInferenceRuntime(t, root)
	t.Setenv(inferenceRuntimeEnvOverride, staged)
	if got := findInferenceRuntime("", ""); got != staged {
		t.Fatalf("期望环境变量指向的 %s，得到 %q", staged, got)
	}
	// 指到没有 marker 的目录时应当忽略，回落到布局查找，而不是把坏路径交出去。
	t.Setenv(inferenceRuntimeEnvOverride, filepath.Join(root, "nope"))
	if got := findInferenceRuntime("", ""); got != "" {
		t.Fatalf("坏的环境变量不该被采纳，得到 %q", got)
	}
}

func containsPath(paths []string, want string) bool {
	for _, candidate := range paths {
		if candidate == want {
			return true
		}
	}
	return false
}
