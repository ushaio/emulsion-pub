package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/agent_runtime"
)

func TestDSHStagedRuntimeWithLocalProvider(t *testing.T) {
	if os.Getenv("MO_GALLERY_DSH_SMOKE") != "1" {
		t.Skip("set MO_GALLERY_DSH_SMOKE=1 to verify the staged CLI with a loopback-only provider")
	}
	nodePath, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	root, err := filepath.Abs(filepath.Join("..", "build", "bin", "resources", "dsh"))
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MO_GALLERY_DSH_ROOT", root)
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		requests.Add(1)
		if request.URL.Path != "/v1/chat/completions" || request.Header.Get("Authorization") != "Bearer local-test-key" {
			t.Errorf("unexpected local provider request: %s, authorization=%q", request.URL.Path, request.Header.Get("Authorization"))
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var body struct {
			Model  string `json:"model"`
			Stream bool   `json:"stream"`
		}
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil || body.Model != "local-model" || !body.Stream {
			t.Errorf("invalid local provider body: %#v, %v", body, err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range []string{
			`{"id":"local","object":"chat.completion.chunk","model":"local-model","choices":[{"index":0,"delta":{"role":"assistant","content":"PONG local-test-key"},"finish_reason":null}]}`,
			`{"id":"local","object":"chat.completion.chunk","model":"local-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3,"total_tokens":10}}`,
			`[DONE]`,
		} {
			fmt.Fprintf(w, "data: %s\n\n", chunk)
		}
	}))
	defer server.Close()
	configuration := config.AIConfig{
		DefaultModel: "local:local-model", DSHWorkspaceRoot: t.TempDir(),
		Providers: map[string]config.AIProviderConfig{"local": {BaseURL: server.URL + "/v1", APIKey: "local-test-key", Models: []string{"local-model"}}},
		Agents:    []config.AIAgentProfile{{ID: "dsh", Backend: config.AIAgentBackendDSH, Enabled: true, PrimaryModel: "local:local-model"}},
	}
	home := t.TempDir()
	service := NewAgentRuntimeService(home, nodePath, true, func() config.AIConfig { return configuration }, nil, func() string { return "" })
	defer service.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var events []agent_runtime.Event
	err = service.StreamDSH(ctx, "Reply PONG without using tools.", "dsh", "", func(event agent_runtime.Event) error {
		events = append(events, event)
		return nil
	})
	if err != nil {
		t.Fatalf("staged runtime failed: %v; events=%#v", err, events)
	}
	if requests.Load() == 0 {
		t.Fatal("staged runtime did not contact the local provider")
	}
	var final string
	var usage *agent_runtime.Usage
	for _, event := range events {
		if event.Kind == agent_runtime.EventMessageFinal {
			final = event.Text
		}
		if event.Kind == agent_runtime.EventUsage {
			usage = event.Usage
		}
	}
	if final != "PONG [redacted]" || strings.Contains(final, "local-test-key") || usage == nil || usage.InputTokens != 7 || usage.OutputTokens != 3 || usage.Used != 10 {
		t.Fatalf("final=%q usage=%#v events=%#v", final, usage, events)
	}
	if len(events) == 0 || events[len(events)-1].Kind != agent_runtime.EventStop {
		t.Fatalf("missing successful process-exit event: %#v", events)
	}
	leftovers, err := os.ReadDir(filepath.Join(home, "dsh"))
	if err != nil || len(leftovers) != 0 {
		t.Fatalf("per-turn profile was not removed: %v, %v", leftovers, err)
	}
}

func TestRedactDSHEventRemovesProviderSecretFromTextAndError(t *testing.T) {
	event := redactDSHEvent(agent_runtime.Event{Text: "thinking local-key final", Error: "failed local-key"}, "local-key")
	if strings.Contains(event.Text, "local-key") || strings.Contains(event.Error, "local-key") {
		t.Fatalf("secret leaked in event: %#v", event)
	}
}

func TestDSHProviderPatchDoesNotPersistCredentials(t *testing.T) {
	patch, err := buildDSHProviderPatch(config.AIProviderConfig{
		BaseURL: "http://127.0.0.1/v1", APIKey: "private-test-key", ContextWindows: map[string]int{"model": 12345},
	}, "model")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(patch), "private-test-key") || !strings.Contains(string(patch), `"apiKeyEnv":"MO_GALLERY_DSH_KEY"`) || !strings.Contains(string(patch), `"contextWindow":12345`) {
		t.Fatalf("unexpected provider patch: %s", patch)
	}
}

// resolveExternalWorkspace 的四条契约：场景决定首选目录；两端互为兜底（资源库
// 没打开时资源库场景也能跑）；默认按文章创作；两个目录都拿不到时必须失败关闭，
// 绝不悄悄回退到某个「顺便可用」的目录。
func TestResolveExternalWorkspaceByScope(t *testing.T) {
	library, articles := resolvedTempDir(t), resolvedTempDir(t)
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return library, nil
	}, func() string { return articles })

	cases := []struct{ name, scope, want string }{
		{"library scope uses the library", AgentWorkspaceLibrary, library},
		{"article scope uses the article workspace", AgentWorkspaceArticle, articles},
		{"unified scope prefers the article workspace", AgentWorkspaceAll, articles},
		{"undeclared scope defaults to article", "", articles},
		{"blank scope defaults to article", "  ", articles},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := service.resolveExternalWorkspace(testCase.scope)
			if err != nil {
				t.Fatalf("resolveExternalWorkspace(%q) failed: %v", testCase.scope, err)
			}
			if got != testCase.want {
				t.Fatalf("resolveExternalWorkspace(%q) = %q, want %q", testCase.scope, got, testCase.want)
			}
		})
	}
}

func TestResolveExternalWorkspaceFallsBackToTheOtherRoot(t *testing.T) {
	articles := resolvedTempDir(t)
	closedLibrary := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return articles })
	if got, err := closedLibrary.resolveExternalWorkspace(AgentWorkspaceLibrary); err != nil || got != articles {
		t.Fatalf("library scope without an open library = %q, %v; want the article workspace", got, err)
	}

	library := resolvedTempDir(t)
	missingArticles := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return library, nil
	}, func() string { return "" })
	if got, err := missingArticles.resolveExternalWorkspace(AgentWorkspaceArticle); err != nil || got != library {
		t.Fatalf("article scope without an article workspace = %q, %v; want the library", got, err)
	}
}

func TestResolveExternalWorkspaceFailsClosed(t *testing.T) {
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return t.TempDir(), nil
	}, func() string { return t.TempDir() })
	// 未知场景是调用方的错，不能当成默认值咽下去。
	if _, err := service.resolveExternalWorkspace("photos"); err == nil {
		t.Fatal("unknown scope was accepted")
	}

	// 两端都拿不到：必须报错，而不是给出一个不存在的目录让 CLI 启动失败。
	empty := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return "" })
	if _, err := empty.resolveExternalWorkspace(AgentWorkspaceLibrary); err == nil {
		t.Fatal("both roots unavailable was accepted")
	}
	if _, err := empty.resolveExternalWorkspace(""); err == nil {
		t.Fatal("both roots unavailable was accepted for the default scope")
	}
}

// 文章工作区是外部 Agent 的默认工作目录：目录不存在时要先建出来，否则
// resolveAgentWorkspace 会因为「目录不可用」把整轮任务挡掉。
func TestResolveExternalWorkspaceCreatesTheArticleWorkspace(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "articles")
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return missing })
	got, err := service.resolveExternalWorkspace("")
	if err != nil {
		t.Fatalf("resolveExternalWorkspace failed: %v", err)
	}
	if info, err := os.Stat(got); err != nil || !info.IsDir() {
		t.Fatalf("工作目录没有被创建: %q, %v", got, err)
	}
}

// 统一场景（all）在资源库没打开时仍然跑得起来：cwd 退到文章工作区，资源库只是从
// 「可用区域」里消失，而不是让整轮失败。
func TestAgentWorkspaceAllSurvivesAClosedLibrary(t *testing.T) {
	articles := resolvedTempDir(t)
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return articles })
	got, err := service.resolveExternalWorkspace(AgentWorkspaceAll)
	if err != nil {
		t.Fatalf("resolveExternalWorkspace(all) failed: %v", err)
	}
	if got != articles {
		t.Fatalf("all scope without an open library = %q, want the article workspace %q", got, articles)
	}
}

// resolvedTempDir 返回一个与 resolveAgentWorkspace 同口径（EvalSymlinks 之后）的
// 临时目录：Windows 上 TMP 环境变量可能带 8.3 短名（ADMINI~1），直接拿原始
// t.TempDir() 比较会误报。
func resolvedTempDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("EvalSymlinks(%s): %v", dir, err)
	}
	return resolved
}
