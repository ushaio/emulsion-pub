package agent

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"mo-gallery-desktop/services/agent_runtime"
	"mo-gallery-desktop/services/mcp"
)

func TestAgentHTTPHandlerBindsZineBridgeToRequest(t *testing.T) {
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, nil, func() string { return "" })
	server := editorServerFixture("zine")
	server.Env = map[string]string{mcp.ZineMCPRequestIDEnv: "stale"}
	service.SetZineMCPBridge(server)
	for _, backend := range []string{"external", "mastra"} {
		var identities []string
		handler := NewAgentHTTPHandler("capability", func(ctx context.Context, _, _, _, _, _, _ string, _, _ []string, _ func(agent_runtime.Event) error) error {
			identities = append(identities, service.externalMCPServers(ctx, backend)[0].Env[mcp.ZineMCPRequestIDEnv])
			return nil
		})
		for _, body := range []string{`{"task":"edit","zineRequestId":"request-a"}`, `{"task":"edit","zineRequestId":"request-b"}`, `{"task":"edit"}`} {
			request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(body))
			request.Header.Set("Authorization", "Bearer capability")
			handler.ServeHTTP(httptest.NewRecorder(), request)
		}
		if !reflect.DeepEqual(identities, []string{"request-a", "request-b", ""}) || server.Env[mcp.ZineMCPRequestIDEnv] != "stale" {
			t.Fatalf("%s request identities leaked: %v, shared=%v", backend, identities, server.Env)
		}
	}
}

func TestAgentHTTPHandlerRejectsUnauthorizedWithoutLaunching(t *testing.T) {
	var launched atomic.Int32
	handler := NewAgentHTTPHandler("capability", func(context.Context, string, string, string, string, string, string, []string, []string, func(agent_runtime.Event) error) error {
		launched.Add(1)
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(`{"task":"hello"}`))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d", response.Code)
	}
	if launched.Load() != 0 {
		t.Fatal("unauthorized request launched the runtime")
	}
}

func TestAgentHTTPHandlerForwardsRequiredTools(t *testing.T) {
	var got []string
	handler := NewAgentHTTPHandler("capability", func(_ context.Context, _, _, _, _, _, _ string, _ []string, requiredTools []string, _ func(agent_runtime.Event) error) error {
		got = requiredTools
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(`{"task":"review","requiredTools":["photos_context"]}`))
	request.Header.Set("Authorization", "Bearer capability")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK || !reflect.DeepEqual(got, []string{"photos_context"}) {
		t.Fatalf("required tools not forwarded: status=%d tools=%v", response.Code, got)
	}
}

func TestAgentHTTPHandlerAcceptsCapability(t *testing.T) {
	var launched atomic.Int32
	handler := NewAgentHTTPHandler("capability", func(context.Context, string, string, string, string, string, string, []string, []string, func(agent_runtime.Event) error) error {
		launched.Add(1)
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(`{"task":"hello"}`))
	request.Header.Set("Authorization", "Bearer capability")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if launched.Load() != 1 {
		t.Fatalf("authorized request launch count = %d", launched.Load())
	}
}

func TestAgentHTTPHandlerRejectsInvalidRequestsWithoutLaunching(t *testing.T) {
	tests := []struct {
		name   string
		token  string
		body   string
		status int
	}{
		{"wrong capability", "Bearer wrong", `{"task":"hello"}`, http.StatusUnauthorized},
		{"malformed authorization", "capability", `{"task":"hello"}`, http.StatusUnauthorized},
		{"empty task", "Bearer capability", `{"task":" "}`, http.StatusBadRequest},
		{"malformed JSON", "Bearer capability", `{"task":`, http.StatusBadRequest},
		{"invalid required tool name", "Bearer capability", `{"task":"hello","requiredTools":[" photos_context"]}`, http.StatusBadRequest},
		{"invalid required tools type", "Bearer capability", `{"task":"hello","requiredTools":[42]}`, http.StatusBadRequest},
		{"wrong task type", "Bearer capability", `{"task":42}`, http.StatusBadRequest},
		{"trailing JSON", "Bearer capability", `{"task":"hello"} {}`, http.StatusBadRequest},
		{"trailing garbage", "Bearer capability", `{"task":"hello"} garbage`, http.StatusBadRequest},
		{"oversized task", "Bearer capability", `{"task":"` + strings.Repeat("a", MaxAgentTaskBytes+1) + `"}`, http.StatusBadRequest},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var launched atomic.Int32
			handler := NewAgentHTTPHandler("capability", func(context.Context, string, string, string, string, string, string, []string, []string, func(agent_runtime.Event) error) error {
				launched.Add(1)
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(test.body))
			request.Header.Set("Authorization", test.token)
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != test.status {
				t.Fatalf("status = %d, want %d", response.Code, test.status)
			}
			if launched.Load() != 0 {
				t.Fatal("invalid request launched the runtime")
			}
		})
	}
}

// 图片引用是请求体的增量字段，必须原样送到执行侧；不出现时必须是 nil，这样
// 不带图的一轮走的是与改动前逐字符相同的路径。
//
// 契约的另一半：前端送的是「已持久化的本机回环引用」，不是内联 data: URL。
// 后者对任何一张正常照片都会撑爆请求体上限（MaxAgentTaskBytes+64KiB ≈ 576KB），
// 因此这里显式断言它不是入参形态——见下面的 oversized 用例。
func TestAgentHTTPHandlerForwardsImageReferences(t *testing.T) {
	tests := []struct {
		name string
		body string
		want []string
	}{
		{"undeclared images stay nil", `{"task":"hello"}`, nil},
		{"explicitly empty images stay empty", `{"task":"hello","images":[]}`, []string{}},
		{"loopback references are forwarded", `{"task":"hello","images":["http://127.0.0.1:5210/ai/input-image/abc","http://127.0.0.1:5210/ai/input-image/def"]}`,
			[]string{"http://127.0.0.1:5210/ai/input-image/abc", "http://127.0.0.1:5210/ai/input-image/def"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var got []string
			handler := NewAgentHTTPHandler("capability", func(_ context.Context, _, _, _, _, _, _ string, images []string, _ []string, _ func(agent_runtime.Event) error) error {
				got = images
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(test.body))
			request.Header.Set("Authorization", "Bearer capability")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
			}
			if !reflect.DeepEqual(got, test.want) {
				t.Fatalf("images = %#v, want %#v", got, test.want)
			}
			for _, image := range got {
				if strings.HasPrefix(image, "data:") {
					t.Fatalf("a data: URL reached the runtime: %q", image)
				}
			}
		})
	}
}

// 内联的 data: URL 必然超过请求体上限，HTTP 层直接 400——这正是图片必须以
// 「本机回环引用」传递的原因，也是本契约被锁死的地方。
func TestAgentHTTPHandlerRejectsInlinedImageData(t *testing.T) {
	var launched atomic.Int32
	handler := NewAgentHTTPHandler("capability", func(context.Context, string, string, string, string, string, string, []string, []string, func(agent_runtime.Event) error) error {
		launched.Add(1)
		return nil
	})
	// 一张普通照片的 base64 就远大于请求体上限（MaxAgentTaskBytes + 64 KiB）；
	// 这里用两倍任务上限明确越界。
	body := `{"task":"hello","images":["data:image/png;base64,` + strings.Repeat("A", 2*MaxAgentTaskBytes) + `"]}`
	request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer capability")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusBadRequest)
	}
	if launched.Load() != 0 {
		t.Fatal("an oversized inlined image launched the runtime")
	}
}

// 非字符串的 images 元素必须被拒绝，而不是当成空引用咽下去。
func TestAgentHTTPHandlerRejectsMalformedImageReferences(t *testing.T) {
	var launched atomic.Int32
	handler := NewAgentHTTPHandler("capability", func(context.Context, string, string, string, string, string, string, []string, []string, func(agent_runtime.Event) error) error {
		launched.Add(1)
		return nil
	})
	request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(`{"task":"hello","images":[42]}`))
	request.Header.Set("Authorization", "Bearer capability")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusBadRequest)
	}
	if launched.Load() != 0 {
		t.Fatal("a malformed images field launched the runtime")
	}
}

// 工作目录场景是请求体的一部分：它决定外部 CLI 的工作目录，必须原样送到执行侧
// （留空时执行侧按文章创作处理）。
func TestAgentHTTPHandlerForwardsWorkspaceScope(t *testing.T) {
	tests := []struct {
		name string
		body string
		want string
	}{
		{"declared scope", `{"task":"hello","workspace":"library"}`, "library"},
		{"undeclared scope", `{"task":"hello"}`, ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var got string
			handler := NewAgentHTTPHandler("capability", func(_ context.Context, _, _, _, workspace, _, _ string, _ []string, _ []string, _ func(agent_runtime.Event) error) error {
				got = workspace
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(test.body))
			request.Header.Set("Authorization", "Bearer capability")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d", response.Code)
			}
			if got != test.want {
				t.Fatalf("workspace = %q, want %q", got, test.want)
			}
		})
	}
}

// 思考强度是请求体的一部分：它决定外部 CLI 用哪个 effort 旋钮跑这一轮，必须原样
// 送到执行侧；不出现时是空串（执行侧按「不指定」处理，argv 一个字符都不变）。
func TestAgentHTTPHandlerForwardsReasoningEffort(t *testing.T) {
	tests := []struct {
		name string
		body string
		want string
	}{
		{"declared effort", `{"task":"hello","reasoningEffort":"high"}`, "high"},
		{"undeclared effort", `{"task":"hello"}`, ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var got string
			handler := NewAgentHTTPHandler("capability", func(_ context.Context, _, _, _, _, _, reasoningEffort string, _ []string, _ []string, _ func(agent_runtime.Event) error) error {
				got = reasoningEffort
				return nil
			})
			request := httptest.NewRequest(http.MethodPost, "/ai/agent/run", strings.NewReader(test.body))
			request.Header.Set("Authorization", "Bearer capability")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d", response.Code)
			}
			if got != test.want {
				t.Fatalf("reasoningEffort = %q, want %q", got, test.want)
			}
		})
	}
}
