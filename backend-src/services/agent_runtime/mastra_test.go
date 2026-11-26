package agent_runtime

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// mastraTestEndpoint 起一个假的本地服务，返回连接信息与关闭函数。
func mastraTestEndpoint(t *testing.T, handler http.HandlerFunc) MastraEndpoint {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return MastraEndpoint{BaseURL: server.URL, Token: mastraTestToken}
}

const mastraTestToken = "test-token-0123456789abcdef"

// mastraFixtureOptions 给出与 streamMastra 同形状的一份选项，字段值都特意带点
// 「协议必须原样搬运」的特征（尾部斜杠、大小写思考强度、MCP 白名单）。
func mastraFixtureOptions(workspace string) MastraOptions {
	return MastraOptions{
		BaseURL:         "http://127.0.0.1:52009/v1/",
		Model:           "mo-gallery:gpt-test",
		Instructions:    "你是测试 Agent",
		MaxSteps:        3,
		Temperature:     0.4,
		ReasoningEffort: "HIGH",
		RequiredTools:   []string{"page_read_context"},
		MCPServers: []ExternalMCPServer{{
			Name:    "emulsion-desktop",
			Command: `C:\apps\emulsion.exe`,
			Args:    []string{"--desktop-mcp"},
			Env:     map[string]string{"EMULSION_MCP_PORT": "52010"},
			Tools:   []string{"page_read_context"},
		}},
		Workspace: workspace,
	}
}

func startMastraTurn(t *testing.T, backend Runtime, taskText string) <-chan Event {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	if err := backend.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	session, err := backend.NewSession(ctx, SessionOptions{})
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	events, err := backend.Prompt(ctx, session, taskText)
	if err != nil {
		t.Fatalf("Prompt: %v", err)
	}
	return events
}

// drainMastraEvents 收完一轮事件；事件流迟迟不关说明读取协程没有收尾。
func drainMastraEvents(t *testing.T, events <-chan Event) []Event {
	t.Helper()
	deadline := time.After(20 * time.Second)
	collected := make([]Event, 0, 8)
	for {
		select {
		case event, ok := <-events:
			if !ok {
				return collected
			}
			collected = append(collected, event)
		case <-deadline:
			t.Fatalf("事件流没有结束，已收到 %d 条", len(collected))
			return collected
		}
	}
}

// sseHandler 写一串事件（data 行），并按需在末尾结束流。
func sseHandler(events []Event, body *[]byte, headers *http.Header) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+mastraTestToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if body != nil {
			payload, _ := io.ReadAll(r.Body)
			*body = payload
		}
		if headers != nil {
			*headers = r.Header.Clone()
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("X-Run-Id", "run-1")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		for _, event := range events {
			raw, _ := json.Marshal(event)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", raw)
			if flusher != nil {
				flusher.Flush()
			}
		}
	}
}

// TestMastraRuntimeForwardsEventsAndRunRequest 验证两个方向：发出去的 RunRequest 必须
// 是协议形状，收回来的事件必须逐字段保留。
func TestMastraRuntimeForwardsEventsAndRunRequest(t *testing.T) {
	var body []byte
	var headers http.Header
	events := []Event{
		{Kind: EventThoughtChunk, Text: "先读一遍请求"},
		{Kind: EventMessageChunk, Text: "第一段"},
		{Kind: EventToolCall, ToolCallID: "call-1", ToolTitle: "page_read_context", ToolKind: "mcp", ToolStatus: "in_progress", ToolInput: map[string]any{"page": "ai"}},
		{Kind: EventToolCallUpdate, ToolCallID: "call-1", ToolTitle: "page_read_context", ToolKind: "mcp", ToolStatus: "completed", ToolOutput: map[string]any{"ok": true}},
		{Kind: EventUsage, Usage: &Usage{InputTokens: 11, OutputTokens: 5, ReasoningTokens: 2, CacheReadTokens: 3, Used: 16}},
		{Kind: EventMessageFinal, Text: "完整回答"},
		{Kind: EventStop, StopReason: "completed"},
	}
	backend := NewMastraRuntime(mastraTestEndpoint(t, sseHandler(events, &body, &headers)), mastraFixtureOptions(t.TempDir()))
	defer backend.Close()

	collected := drainMastraEvents(t, startMastraTurn(t, backend, "把当前页面改写得更紧凑"))

	kinds := make([]EventKind, 0, len(collected))
	for _, event := range collected {
		kinds = append(kinds, event.Kind)
	}
	want := []EventKind{EventThoughtChunk, EventMessageChunk, EventToolCall, EventToolCallUpdate, EventUsage, EventMessageFinal, EventStop}
	if strings.Join(kindNames(kinds), ",") != strings.Join(kindNames(want), ",") {
		t.Fatalf("事件序列 = %v，want %v", kinds, want)
	}
	if collected[0].Text != "先读一遍请求" || collected[1].Text != "第一段" {
		t.Fatalf("文本事件 = %#v", collected[:2])
	}
	call := collected[2]
	if call.ToolCallID != "call-1" || call.ToolTitle != "page_read_context" || call.ToolKind != "mcp" || call.ToolStatus != "in_progress" || call.ToolInput == nil {
		t.Fatalf("tool_call = %#v", call)
	}
	update := collected[3]
	if update.ToolCallID != "call-1" || update.ToolStatus != "completed" || update.ToolOutput == nil {
		t.Fatalf("tool_call_update = %#v", update)
	}
	usage := collected[4].Usage
	if usage == nil || usage.InputTokens != 11 || usage.OutputTokens != 5 || usage.ReasoningTokens != 2 || usage.CacheReadTokens != 3 || usage.Used != 16 {
		t.Fatalf("usage = %#v", usage)
	}
	if collected[5].Text != "完整回答" {
		t.Fatalf("message_final = %#v", collected[5])
	}
	if collected[6].StopReason != "completed" {
		t.Fatalf("stop = %#v", collected[6])
	}
	if headers.Get("Accept") != "text/event-stream" {
		t.Fatalf("Accept 头 = %q", headers.Get("Accept"))
	}

	var request map[string]any
	if err := json.Unmarshal(body, &request); err != nil {
		t.Fatalf("RunRequest 不是合法 JSON: %v（body=%q）", err, body)
	}
	if request["version"] != float64(MastraRunRequestVersion) {
		t.Fatalf("version = %v", request["version"])
	}
	if request["baseURL"] != "http://127.0.0.1:52009/v1" {
		t.Fatalf("baseURL = %v（尾部斜杠应被去掉）", request["baseURL"])
	}
	if request["model"] != "mo-gallery:gpt-test" || request["instructions"] != "你是测试 Agent" || request["task"] != "把当前页面改写得更紧凑" {
		t.Fatalf("model/instructions/task = %v / %v / %v", request["model"], request["instructions"], request["task"])
	}
	if request["maxSteps"] != float64(3) || request["temperature"] != 0.4 || request["reasoningEffort"] != "high" {
		t.Fatalf("maxSteps/temperature/reasoningEffort = %v / %v / %v", request["maxSteps"], request["temperature"], request["reasoningEffort"])
	}
	if required, ok := request["requiredTools"].([]any); !ok || len(required) != 1 || required[0] != "page_read_context" {
		t.Fatalf("requiredTools = %#v", request["requiredTools"])
	}
	servers, ok := request["mcpServers"].([]any)
	if !ok || len(servers) != 1 {
		t.Fatalf("mcpServers = %#v", request["mcpServers"])
	}
	server, _ := servers[0].(map[string]any)
	if server["name"] != "emulsion-desktop" || server["command"] != `C:\apps\emulsion.exe` {
		t.Fatalf("mcpServers[0] = %#v", server)
	}
	if args, _ := server["args"].([]any); len(args) != 1 || args[0] != "--desktop-mcp" {
		t.Fatalf("mcpServers[0].args = %#v", server["args"])
	}
	if env, _ := server["env"].(map[string]any); env["EMULSION_MCP_PORT"] != "52010" {
		t.Fatalf("mcpServers[0].env = %#v", server["env"])
	}
	if tools, _ := server["tools"].([]any); len(tools) != 1 || tools[0] != "page_read_context" {
		t.Fatalf("mcpServers[0].tools = %#v", server["tools"])
	}
}

// TestMastraRunRequestEmptyMCPServersStayArrays 防止把空集合序列化成 null：服务端校验
// 按数组/对象取值，null 会让它整轮失败。
func TestMastraRunRequestEmptyMCPServersStayArrays(t *testing.T) {
	backend := NewMastraRuntime(MastraEndpoint{BaseURL: "http://127.0.0.1:1", Token: mastraTestToken}, MastraOptions{
		BaseURL: "http://127.0.0.1:1/v1",
		Model:   "mo-gallery:gpt-test",
		MCPServers: []ExternalMCPServer{
			{Name: "  ", Command: "ignored"},
			{Name: "incomplete"},
		},
	}).(*mastraRuntime)
	payload, err := json.Marshal(backend.runRequest("task"))
	if err != nil {
		t.Fatalf("序列化 RunRequest: %v", err)
	}
	var request map[string]any
	if err := json.Unmarshal(payload, &request); err != nil {
		t.Fatalf("RunRequest 不是合法 JSON: %v", err)
	}
	servers, ok := request["mcpServers"].([]any)
	if !ok || len(servers) != 0 {
		t.Fatalf("不完整 / 空白的 MCP 条目应被丢弃且序列化成 []，实际 %s", payload)
	}
	if request["maxSteps"] != float64(DefaultMastraMaxSteps) {
		t.Fatalf("maxSteps 缺省值 = %v，want %d", request["maxSteps"], DefaultMastraMaxSteps)
	}
	if _, exists := request["temperature"]; exists {
		t.Fatalf("未指定温度时不应出现 temperature 字段: %s", payload)
	}
	if _, exists := request["images"]; exists {
		t.Fatalf("纯文本轮次不应出现 images 字段: %s", payload)
	}
}

// TestMastraRunRequestCarriesImages 验证附图按协议进入 RunRequest：mediaType 小写、
// data 是 StdEncoding 的 base64 且**不带** data: 前缀。
func TestMastraRunRequestCarriesImages(t *testing.T) {
	jpeg := []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46}
	png := []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}
	options := mastraFixtureOptions(t.TempDir())
	options.Images = []MastraImage{NewMastraImage("IMAGE/JPEG ", jpeg), NewMastraImage("image/png", png)}
	backend := NewMastraRuntime(MastraEndpoint{BaseURL: "http://127.0.0.1:1", Token: mastraTestToken}, options).(*mastraRuntime)
	payload, err := json.Marshal(backend.runRequest("看看这两张图"))
	if err != nil {
		t.Fatalf("序列化 RunRequest: %v", err)
	}
	var request map[string]any
	if err := json.Unmarshal(payload, &request); err != nil {
		t.Fatalf("RunRequest 不是合法 JSON: %v", err)
	}
	images, ok := request["images"].([]any)
	if !ok || len(images) != 2 {
		t.Fatalf("images = %#v，want 2 项", request["images"])
	}
	cases := []struct {
		mediaType string
		data      []byte
	}{{"image/jpeg", jpeg}, {"image/png", png}}
	for index, want := range cases {
		image, _ := images[index].(map[string]any)
		if image["mediaType"] != want.mediaType {
			t.Fatalf("images[%d].mediaType = %v，want %q", index, image["mediaType"], want.mediaType)
		}
		encoded := base64.StdEncoding.EncodeToString(want.data)
		if image["data"] != encoded {
			t.Fatalf("images[%d].data = %v，want base64 %q", index, image["data"], encoded)
		}
		if strings.HasPrefix(encoded, "data:") {
			t.Fatalf("images[%d].data 不应带 data: 前缀", index)
		}
	}
}

// TestNewMastraImageUsesStdEncoding 收紧编码契约。
func TestNewMastraImageUsesStdEncoding(t *testing.T) {
	data := []byte{0xFB, 0xFF, 0xFE, 0x00, 0x01}
	image := NewMastraImage(" Image/PNG ", data)
	if image.MediaType != "image/png" {
		t.Fatalf("mediaType = %q，want image/png", image.MediaType)
	}
	if image.Data != base64.StdEncoding.EncodeToString(data) {
		t.Fatalf("data = %q，want StdEncoding %q", image.Data, base64.StdEncoding.EncodeToString(data))
	}
}

// TestMastraRuntimeMissingTerminalEventEmitsError 验证「连接结束了却没有收尾事件」不算
// 成功：否则半截回答会被界面当成完整回答。
func TestMastraRuntimeMissingTerminalEventEmitsError(t *testing.T) {
	backend := NewMastraRuntime(
		mastraTestEndpoint(t, sseHandler([]Event{{Kind: EventMessageChunk, Text: "半截"}}, nil, nil)),
		mastraFixtureOptions(t.TempDir()),
	)
	defer backend.Close()

	events := drainMastraEvents(t, startMastraTurn(t, backend, "跑一轮没有收尾的请求"))
	if len(events) != 2 || events[0].Kind != EventMessageChunk || events[1].Kind != EventError {
		t.Fatalf("事件 = %#v，want chunk + error", events)
	}
	if !strings.Contains(events[1].Error, "未给出结束事件") {
		t.Fatalf("error 文本 = %q", events[1].Error)
	}
}

// TestMastraRuntimeHTTPErrorSurfacesBody 验证非 2xx 回包变成一条可读错误，而不是空事件流。
func TestMastraRuntimeHTTPErrorSurfacesBody(t *testing.T) {
	backend := NewMastraRuntime(
		mastraTestEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"ok":false,"error":"too many concurrent runs"}`)
		}),
		mastraFixtureOptions(t.TempDir()),
	)
	defer backend.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := backend.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	session, err := backend.NewSession(ctx, SessionOptions{})
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	_, err = backend.Prompt(ctx, session, "跑一轮被拒绝的请求")
	if err == nil || !strings.Contains(err.Error(), "429") || !strings.Contains(err.Error(), "too many concurrent runs") {
		t.Fatalf("Prompt 错误 = %v", err)
	}
}

// TestMastraRuntimeCancelNotifiesServerAndClosesStream 验证取消先通知服务端（否则 Node
// 侧会继续烧 token），再断开本地读取，且事件流在秒级内关闭。
func TestMastraRuntimeCancelNotifiesServerAndClosesStream(t *testing.T) {
	cancelHit := make(chan string, 1)
	runStarted := make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("/run", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("X-Run-Id", "run-cancel")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", `{"kind":"message_chunk","text":"等待取消"}`)
		if flusher != nil {
			flusher.Flush()
		}
		close(runStarted)
		<-r.Context().Done()
	})
	mux.HandleFunc("/cancel", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			RunID string `json:"runId"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		select {
		case cancelHit <- payload.RunID:
		default:
		}
		w.WriteHeader(http.StatusOK)
	})
	backend := NewMastraRuntime(mastraTestEndpoint(t, mux.ServeHTTP), mastraFixtureOptions(t.TempDir()))
	defer backend.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := backend.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	session, err := backend.NewSession(ctx, SessionOptions{})
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	events, err := backend.Prompt(ctx, session, "跑一轮然后被取消")
	if err != nil {
		t.Fatalf("Prompt: %v", err)
	}
	select {
	case event, ok := <-events:
		if !ok || event.Kind != EventMessageChunk || event.Text != "等待取消" {
			t.Fatalf("首条事件 = %#v, %v", event, ok)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("假服务没有开始这一轮")
	}
	<-runStarted
	if err := backend.Cancel(context.Background(), session); err != nil {
		t.Fatalf("Cancel: %v", err)
	}
	select {
	case runID := <-cancelHit:
		if runID != "run-cancel" {
			t.Fatalf("服务端收到的 runId = %q，want run-cancel", runID)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("取消没有通知服务端 /cancel")
	}
	finished := make(chan struct{})
	go func() {
		for range events {
		}
		close(finished)
	}()
	select {
	case <-finished:
	case <-time.After(10 * time.Second):
		t.Fatal("取消后事件流没有结束")
	}
}

// TestMastraRuntimeContextCancelEmitsNoExtraEvent 验证父 ctx 取消后不再补任何事件：
// 调用方自己知道这一轮被中断了，凭空多出来的 error 会让界面把「用户取消」报成故障。
func TestMastraRuntimeContextCancelEmitsNoExtraEvent(t *testing.T) {
	runStarted := make(chan struct{}, 1)
	backend := NewMastraRuntime(
		mastraTestEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			flusher, _ := w.(http.Flusher)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", `{"kind":"message_chunk","text":"等待取消"}`)
			if flusher != nil {
				flusher.Flush()
			}
			runStarted <- struct{}{}
			<-r.Context().Done()
		}),
		mastraFixtureOptions(t.TempDir()),
	)
	defer backend.Close()
	ctx, cancel := context.WithCancel(context.Background())
	if err := backend.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	session, err := backend.NewSession(ctx, SessionOptions{})
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	events, err := backend.Prompt(ctx, session, "跑一轮然后取消父上下文")
	if err != nil {
		t.Fatalf("Prompt: %v", err)
	}
	select {
	case event, ok := <-events:
		if !ok || event.Kind != EventMessageChunk {
			t.Fatalf("首条事件 = %#v, %v", event, ok)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("假服务没有开始这一轮")
	}
	<-runStarted
	cancel()
	remaining := drainMastraEvents(t, events)
	if len(remaining) != 0 {
		t.Fatalf("取消后不应再有事件，实际 %#v", remaining)
	}
}

// TestMastraRuntimeStartRequiresEndpoint 验证缺令牌 / 非回环地址 / 缺模型时的中文错误，
// 而不是等到请求阶段才在一个 401 里猜。
func TestMastraRuntimeStartRequiresEndpoint(t *testing.T) {
	base := MastraOptions{BaseURL: "http://127.0.0.1:1/v1", Model: "mo-gallery:gpt-test"}

	noToken := base
	if err := NewMastraRuntime(MastraEndpoint{BaseURL: "http://127.0.0.1:5000"}, noToken).Start(context.Background()); err == nil || !strings.Contains(err.Error(), "令牌") {
		t.Fatalf("缺 token 时 Start 错误 = %v", err)
	}

	notLoopback := base
	if err := NewMastraRuntime(MastraEndpoint{BaseURL: "https://example.com", Token: mastraTestToken}, notLoopback).Start(context.Background()); err == nil || !strings.Contains(err.Error(), "127.0.0.1") {
		t.Fatalf("非回环地址时 Start 错误 = %v", err)
	}

	noModel := base
	noModel.Model = ""
	if err := NewMastraRuntime(MastraEndpoint{BaseURL: "http://127.0.0.1:5000", Token: mastraTestToken}, noModel).Start(context.Background()); err == nil || !strings.Contains(err.Error(), "主模型") {
		t.Fatalf("缺模型时 Start 错误 = %v", err)
	}
}

// TestResolveMastraRuntimeRootRequiresEntryAndModules 验证根目录解析的两处标记：只有入口
// 文件（没跑过 pnpm install）不能算装好。
func TestResolveMastraRuntimeRootRequiresEntryAndModules(t *testing.T) {
	root := t.TempDir()
	entry := filepath.Join(root, MastraRuntimeEntryFile)
	if err := os.MkdirAll(filepath.Dir(entry), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entry, []byte("// fake\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := ResolveMastraRuntimeRoot(root, false); got != "" {
		t.Fatalf("缺 %s 时解析 = %q，want 空串", MastraRuntimeModulesDir, got)
	}
	if err := os.MkdirAll(filepath.Join(root, MastraRuntimeModulesDir), 0o700); err != nil {
		t.Fatal(err)
	}
	if got := ResolveMastraRuntimeRoot(root, false); got != root {
		t.Fatalf("完整目录解析 = %q，want %q", got, root)
	}
}

// TestResolveMastraRuntimeRootFindsDevRepoLayout 验证 Electron 开发态的仓库布局：
// 可执行文件在 `<repo>/backend`，运行时在 `<repo>/backend-src/runtime/mastra`，
// 开发态能沿目录链向上找到它；同一个目录在非开发态不应该被认出来（发行态只认
// 安装包里的固定落点，不靠爬目录）。
func TestResolveMastraRuntimeRootFindsDevRepoLayout(t *testing.T) {
	repo := t.TempDir()
	runtimeRoot := filepath.Join(repo, "backend-src", "runtime", mastraRuntimeDirName)
	entry := filepath.Join(runtimeRoot, MastraRuntimeEntryFile)
	if err := os.MkdirAll(filepath.Dir(entry), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entry, []byte("// fake\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(runtimeRoot, MastraRuntimeModulesDir), 0o700); err != nil {
		t.Fatal(err)
	}
	// 模拟「可执行文件所在的 backend 目录」，t.Chdir 需要一个真实存在的目录。
	if err := os.MkdirAll(filepath.Join(repo, "backend"), 0o700); err != nil {
		t.Fatal(err)
	}

	candidates := devRepoMastraCandidates(filepath.Join(repo, "backend"))
	if len(candidates) == 0 {
		t.Fatal("开发态应该给出仓库布局的候选")
	}
	var hit bool
	for _, candidate := range candidates {
		if candidate == runtimeRoot {
			hit = true
			break
		}
	}
	if !hit {
		t.Fatalf("候选里没有 %q：%v", runtimeRoot, candidates)
	}

	// 用同一个起点走「解析」这一步：开发态命中，非开发态不命中。
	// 环境变量会把结果短路成本机指定的 root，这里先清掉。
	t.Setenv("MO_GALLERY_MASTRA_ROOT", "")
	t.Chdir(filepath.Join(repo, "backend"))
	if got := ResolveMastraRuntimeRoot(runtimeRoot, false); got != runtimeRoot {
		t.Fatalf("显式 root 解析 = %q，want %q", got, runtimeRoot)
	}
	if got := ResolveMastraRuntimeRoot("", false); got != "" {
		t.Fatalf("非开发态不应沿仓库目录链找到 %q，实际 = %q", runtimeRoot, got)
	}
	if got := ResolveMastraRuntimeRoot("", true); got != runtimeRoot {
		t.Fatalf("开发态解析 = %q，want %q", got, runtimeRoot)
	}
}

// TestReadMastraEventsRejectsMalformedLine 验证非法 JSON 是错误（服务是我们自己的，混进
// 非 JSON 说明协议坏了），且非 data 行与未知 kind 直接忽略。
func TestReadMastraEventsRejectsMalformedLine(t *testing.T) {
	var seen []Event
	_, err := readMastraEvents(strings.NewReader("data: {\"kind\":\"message_chunk\",\"text\":\"ok\"}\n\ndata: 不是 JSON\n"), func(event Event) bool {
		seen = append(seen, event)
		return true
	})
	if err == nil || !strings.Contains(err.Error(), "不是有效 JSON") || len(seen) != 1 {
		t.Fatalf("读取结果 = seen %d, err %v", len(seen), err)
	}

	seen = nil
	settled, err := readMastraEvents(
		strings.NewReader("event: ping\ndata: {\"kind\":\"future_kind\"}\n\ndata: {\"kind\":\"stop\",\"stopReason\":\"completed\"}\n\n"),
		func(event Event) bool {
			seen = append(seen, event)
			return true
		},
	)
	if err != nil || !settled || len(seen) != 1 || seen[0].Kind != EventStop {
		t.Fatalf("读取结果 = seen %#v, settled %v, err %v", seen, settled, err)
	}
}

func kindNames(kinds []EventKind) []string {
	names := make([]string, 0, len(kinds))
	for _, kind := range kinds {
		names = append(names, string(kind))
	}
	return names
}
