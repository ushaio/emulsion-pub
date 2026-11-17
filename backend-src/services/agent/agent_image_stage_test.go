package agent

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// pngBytes 是一张最小的合法 PNG（1x1，透明）。它同时让 http.DetectContentType
// 稳定判成 image/png，因此回环下载路径不会被 MIME 白名单挡掉。
func pngBytes() []byte {
	data, err := base64.StdEncoding.DecodeString(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
	if err != nil {
		panic(err)
	}
	return data
}

// dataURLImage 构造一张内联图片，用于覆盖 ReadImageInput 的解码分支（服务端不
// 假设调用方一定是前端）。
func dataURLImage(mimeType string, data []byte) string {
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data)
}

func inputImageFiles(t *testing.T, workspace string) []string {
	t.Helper()
	entries, err := os.ReadDir(agentImageInputDir(workspace))
	if err != nil {
		t.Fatalf("读取图片目录失败: %v", err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

// StageAgentImages 的核心契约：图片落在 workspace 内、返回的路径可直接用、
// 顺序与入参一致、本轮结束（cleanup）后目录被清掉。
func TestStageAgentImagesWritesInsideTheWorkspace(t *testing.T) {
	workspace := resolvedTempDir(t)
	paths, cleanup, err := StageAgentImages([]string{
		dataURLImage("image/png", pngBytes()),
		dataURLImage("image/jpeg", pngBytes()),
	}, workspace)
	if err != nil {
		t.Fatalf("StageAgentImages failed: %v", err)
	}
	defer cleanup()
	if len(paths) != 2 {
		t.Fatalf("paths = %#v", paths)
	}
	for index, path := range paths {
		if !filepath.IsAbs(path) {
			t.Fatalf("path %d is not absolute: %q", index, path)
		}
		rel, err := filepath.Rel(workspace, path)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
			t.Fatalf("path %d escapes the workspace: %q (%v)", index, path, err)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("path %d unreadable: %v", index, err)
		}
		if !bytes.Equal(data, pngBytes()) {
			t.Fatalf("path %d content mismatch", index)
		}
	}
	// 扩展名由 MIME 决定：两张图的 MIME 不同，扩展名必须不同。
	if filepath.Ext(paths[0]) != ".png" || filepath.Ext(paths[1]) != ".jpg" {
		t.Fatalf("unexpected extensions: %q, %q", paths[0], paths[1])
	}
	// 落点必须整体位于一个点开头的隐藏目录之下：资源库的扫描 / 文件监视 /
	// 媒体判定都跳过点开头目录，因此这些图既不会进库也不会被同步。
	hidden := filepath.Join(workspace, ".emulsion-agent")
	if rel, err := filepath.Rel(hidden, paths[0]); err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		t.Fatalf("staging directory is not under the hidden .emulsion-agent directory: %q (%v)", paths[0], err)
	}
	cleanup()
	if _, err := os.Stat(agentImageInputDir(workspace)); !os.IsNotExist(err) {
		t.Fatalf("cleanup left the image directory behind: %v", err)
	}
}

// 每次落盘都先清掉上一轮：用户只看到本轮附带的图片，点目录也不会越攒越多。
func TestStageAgentImagesResetsThePreviousTurn(t *testing.T) {
	workspace := resolvedTempDir(t)
	firstPaths, firstCleanup, err := StageAgentImages([]string{
		dataURLImage("image/png", pngBytes()),
		dataURLImage("image/png", pngBytes()),
	}, workspace)
	if err != nil {
		t.Fatalf("first staging failed: %v", err)
	}
	defer firstCleanup()
	if len(inputImageFiles(t, workspace)) != 2 {
		t.Fatalf("first turn staged %#v", inputImageFiles(t, workspace))
	}

	_, secondCleanup, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, workspace)
	if err != nil {
		t.Fatalf("second staging failed: %v", err)
	}
	defer secondCleanup()
	files := inputImageFiles(t, workspace)
	if len(files) != 1 || files[0] != "ip-1.png" {
		t.Fatalf("second turn left %#v", files)
	}
	// 第一轮的 ip-2 必须消失，否则 CLI 会把上一轮的图也当成这一轮输入。
	for _, stale := range firstPaths[1:] {
		if _, err := os.Stat(stale); !os.IsNotExist(err) {
			t.Fatalf("previous turn image survived: %q (%v)", stale, err)
		}
	}
}

// 只在 input/ 里清理，绝不 RemoveAll 整个 .emulsion-agent/：那里可能还有别的场景
// 的东西（例如 zine 的草稿）。
func TestStageAgentImagesOnlyClearsItsOwnDirectory(t *testing.T) {
	workspace := resolvedTempDir(t)
	sibling := filepath.Join(workspace, ".emulsion-agent", "keep")
	if err := os.MkdirAll(sibling, 0o700); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(sibling, "draft.txt")
	if err := os.WriteFile(keep, []byte("keep me"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, cleanup, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, workspace)
	if err != nil {
		t.Fatalf("StageAgentImages failed: %v", err)
	}
	defer cleanup()
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("a sibling of input/ was removed: %v", err)
	}
}

// 失败关闭：拿不到可用工作目录、或者引用取不出来时，整轮报错，绝不静默丢图。
func TestStageAgentImagesFailsClosed(t *testing.T) {
	t.Run("no workspace", func(t *testing.T) {
		if _, _, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, ""); err == nil {
			t.Fatal("empty workspace was accepted")
		}
	})
	t.Run("relative workspace", func(t *testing.T) {
		if _, _, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, "workspace"); err == nil {
			t.Fatal("relative workspace was accepted")
		}
	})
	t.Run("missing workspace directory", func(t *testing.T) {
		// 工作目录不存在时不能靠 MkdirAll 把它建出来：那会凭空造出一个 CLI 沙箱，
		// 图片写进去、进程在那里跑，谁都没察觉工作目录本来是错的。
		missing := filepath.Join(t.TempDir(), "does-not-exist")
		if _, _, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, missing); err == nil {
			t.Fatal("a missing workspace directory was accepted")
		}
		if _, err := os.Stat(missing); !os.IsNotExist(err) {
			t.Fatalf("the missing workspace was created anyway: %v", err)
		}
	})
	t.Run("undecodable reference", func(t *testing.T) {
		workspace := resolvedTempDir(t)
		if _, _, err := StageAgentImages([]string{"http://127.0.0.1:1/ai/input-image/nope"}, workspace); err == nil {
			t.Fatal("an unreachable reference was accepted")
		}
	})
	t.Run("malformed data URL", func(t *testing.T) {
		workspace := resolvedTempDir(t)
		if _, _, err := StageAgentImages([]string{"data:image/png;base64,!!!"}, workspace); err == nil {
			t.Fatal("malformed base64 was accepted")
		}
	})
	t.Run("null byte reference", func(t *testing.T) {
		workspace := resolvedTempDir(t)
		if _, _, err := StageAgentImages([]string{"data:image/png;base64,AAAA\x00AAAA"}, workspace); err == nil {
			t.Fatal("a null byte reference was accepted")
		}
	})
}

// 沙箱包含性的关键一条：`.emulsion-agent` 被重解析点（符号链接 / NTFS junction）
// 引到工作目录外时，词法 filepath.Rel 仍报「在 workspace 内」，而 RemoveAll 会删掉
// 链接目标、WriteFile 会把图片写到沙箱外。这里必须失败关闭，且目标目录不受损。
func TestStageAgentImagesRejectsReparsePointEscape(t *testing.T) {
	workspace := resolvedTempDir(t)
	outside := filepath.Join(filepath.Dir(workspace), "outside-"+filepath.Base(workspace))
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	victim := filepath.Join(outside, "victim.txt")
	if err := os.WriteFile(victim, []byte("keep me"), 0o600); err != nil {
		t.Fatal(err)
	}

	link := filepath.Join(workspace, ".emulsion-agent")
	// Windows 上 os.Symlink 需要开发者模式/特权；失败就退到 mklink /J（junction），
	// 两者对本用例是同一个「重解析点」语义。都不可用则跳过（例如受限的 CI）。
	if err := os.Symlink(outside, link); err != nil {
		if out, junctionErr := exec.Command("cmd", "/c", "mklink", "/J", link, outside).CombinedOutput(); junctionErr != nil {
			t.Skipf("cannot create a reparse point (symlink: %v; junction: %v / %s)", err, junctionErr, out)
		}
	}

	if _, _, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, workspace); err == nil {
		t.Fatal("a reparse point escaping the workspace was accepted")
	}
	if data, err := os.ReadFile(victim); err != nil || string(data) != "keep me" {
		t.Fatalf("the reparse point target was damaged: %q, %v", data, err)
	}
}

// 部分失败时不能留下半轮文件：第二张失败要把第一张一起清掉。
func TestStageAgentImagesCleansUpPartiallyWrittenFiles(t *testing.T) {
	workspace := resolvedTempDir(t)
	if _, _, err := StageAgentImages([]string{
		dataURLImage("image/png", pngBytes()),
		"data:image/png;base64,!!!",
	}, workspace); err == nil {
		t.Fatal("the failing turn was accepted")
	}
	if _, err := os.Stat(agentImageInputDir(workspace)); !os.IsNotExist(err) {
		t.Fatalf("a failed turn left files behind: %v", err)
	}
}

// 空入参是纯文本轮次：不建目录、不返回路径、cleanup 是安全的 no-op。
func TestStageAgentImagesNoOpWithoutImages(t *testing.T) {
	workspace := resolvedTempDir(t)
	paths, cleanup, err := StageAgentImages(nil, workspace)
	if err != nil || len(paths) != 0 {
		t.Fatalf("paths = %#v, err = %v", paths, err)
	}
	cleanup()
	if _, err := os.Stat(agentImageInputDir(workspace)); !os.IsNotExist(err) {
		t.Fatalf("a text turn created the image directory: %v", err)
	}
}

// 本契约的关键形态：前端送的是「已持久化的本机回环引用」
// （http://127.0.0.1:<port>/ai/input-image/<id>），不是内联 data: URL。
// 这里用真实的 loopback HTTP 服务覆盖 DownloadImage 那条分支，把形态锁死，
// 避免有人把前端改回 data: 直传（那会撞上 HTTP 的请求体上限）。
func TestStageAgentImagesFetchesLoopbackReferences(t *testing.T) {
	workspace := resolvedTempDir(t)
	image := pngBytes()
	var requested []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requested = append(requested, r.URL.Path)
		if !strings.HasPrefix(r.URL.Path, "/ai/input-image/") {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(image)
	}))
	defer server.Close()

	references := []string{server.URL + "/ai/input-image/abc", server.URL + "/ai/input-image/def"}
	paths, cleanup, err := StageAgentImages(references, workspace)
	if err != nil {
		t.Fatalf("StageAgentImages failed: %v", err)
	}
	defer cleanup()
	if len(requested) != len(references) {
		t.Fatalf("requested %#v, want %d loopback fetches", requested, len(references))
	}
	for _, reference := range references {
		if strings.HasPrefix(reference, "data:") {
			t.Fatalf("test fixture must use a loopback reference: %q", reference)
		}
	}
	if len(paths) != 2 {
		t.Fatalf("paths = %#v", paths)
	}
	for index, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(data, image) {
			t.Fatalf("path %d not fetched from the loopback reference: %v", index, err)
		}
		if filepath.Ext(path) != ".png" {
			t.Fatalf("path %d extension = %q, want .png", index, filepath.Ext(path))
		}
	}
}

// 任务文本必须带上图片路径：claude-code 没有原生图片 flag，只能靠这段文本找到图。
func TestAppendAgentImagePromptListsEveryPath(t *testing.T) {
	paths := []string{`C:\work\articles\.emulsion-agent\input\ip-1.jpg`, `C:\work\articles\.emulsion-agent\input\ip-2.webp`}
	got := appendAgentImagePrompt("## user\n看图", paths)
	if !strings.HasPrefix(got, "## user\n看图") {
		t.Fatalf("原任务文本被改写: %q", got)
	}
	for _, path := range paths {
		if !strings.Contains(got, path) {
			t.Fatalf("任务文本缺少图片路径 %q: %q", path, got)
		}
	}
	if strings.Count(got, "ip-") != 2 {
		t.Fatalf("任务文本没有逐行列出图片: %q", got)
	}
	// 纯文本轮次必须逐字符不变。
	if appendAgentImagePrompt("hello", nil) != "hello" {
		t.Fatal("a text turn changed the task")
	}
}

// 轮次结束后（defer cleanup）目录必须消失，且不影响 workspace 里的真实内容。
func TestStreamExternalCleanupContract(t *testing.T) {
	// 直接覆盖 StageAgentImages 的 cleanup 语义——streamExternal 只是 defer 它。
	workspace := resolvedTempDir(t)
	keep := filepath.Join(workspace, "photo.jpg")
	if err := os.WriteFile(keep, []byte("not really a photo"), 0o600); err != nil {
		t.Fatal(err)
	}
	paths, cleanup, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, workspace)
	if err != nil || len(paths) != 1 {
		t.Fatalf("paths = %#v, err = %v", paths, err)
	}
	cleanup()
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("cleanup removed a workspace file: %v", err)
	}
	if _, err := os.Stat(paths[0]); !os.IsNotExist(err) {
		t.Fatalf("cleanup kept the staged image: %v", err)
	}
}

// 防御性断言：落盘用的 JSON 摘要里不应该出现 data: 前缀的图片引用。
func TestStagedImageNamesNeverCarryDataPrefixes(t *testing.T) {
	workspace := resolvedTempDir(t)
	paths, cleanup, err := StageAgentImages([]string{dataURLImage("image/png", pngBytes())}, workspace)
	if err != nil {
		t.Fatalf("StageAgentImages failed: %v", err)
	}
	defer cleanup()
	encoded, err := json.Marshal(paths)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "data:") {
		t.Fatalf("staged paths carry a data: prefix: %s", encoded)
	}
}
