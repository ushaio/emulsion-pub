package agent_runtime

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// mastraFakeRuntime 返回本机 node 与假 sidecar 目录。没有 node 就跳过：Mastra
// 后端的启动目标是一个 .mjs，装不了 node 的机器本来就跑不了这个后端。
func mastraFakeRuntime(t *testing.T) (string, string) {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("未安装 node，跳过 Mastra sidecar 协议测试")
	}
	root, err := filepath.Abs(filepath.Join("testdata", "mastra-fake"))
	if err != nil {
		t.Fatalf("解析假 sidecar 目录: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, MastraRuntimeEntryFile)); err != nil {
		t.Fatalf("假 sidecar 入口缺失: %v", err)
	}
	return node, root
}

// mastraFixtureOptions 给出与 streamMastra 同形状的一份选项，字段值都特意带点
// 「协议必须原样搬运」的特征（尾部斜杠、大小写思考强度、MCP 白名单）。
func mastraFixtureOptions(t *testing.T, node, root, workspace string) MastraOptions {
	t.Helper()
	return MastraOptions{
		Root:            root,
		NodePath:        node,
		BaseURL:         "http://127.0.0.1:52009/v1/",
		Model:           "mo-gallery:gpt-test",
		Instructions:    "你是测试 Agent",
		MaxSteps:        3,
		Temperature:     0.4,
		ReasoningEffort: "HIGH",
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

// drainMastraEvents 收完一轮事件；事件流迟迟不关说明子进程没被回收。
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

// TestMastraRuntimeForwardsEventsAndRunRequest 验证 go→sidecar 与 sidecar→go 两个方向：
// 写进去的 RunRequest 必须是 design.md §2 的形状，读出来的 Event 必须逐字段保留。
func TestMastraRuntimeForwardsEventsAndRunRequest(t *testing.T) {
	node, root := mastraFakeRuntime(t)
	workspace := t.TempDir()
	dump := filepath.Join(t.TempDir(), "request.json")
	t.Setenv("MASTRA_FAKE_MODE", "events")
	t.Setenv("MASTRA_FAKE_DUMP", dump)

	backend := NewMastraRuntime(mastraFixtureOptions(t, node, root, workspace))
	defer backend.Close()

	events := drainMastraEvents(t, startMastraTurn(t, backend, "把当前页面改写得更紧凑"))

	kinds := make([]EventKind, 0, len(events))
	for _, event := range events {
		kinds = append(kinds, event.Kind)
	}
	want := []EventKind{EventThoughtChunk, EventMessageChunk, EventToolCall, EventToolCallUpdate, EventUsage, EventMessageFinal, EventStop}
	if strings.Join(kindNames(kinds), ",") != strings.Join(kindNames(want), ",") {
		t.Fatalf("事件序列 = %v，want %v", kinds, want)
	}
	if events[0].Text != "先读一遍请求" || events[1].Text != "第一段" {
		t.Fatalf("文本事件 = %#v", events[:2])
	}
	call := events[2]
	if call.ToolCallID != "call-1" || call.ToolTitle != "page_read_context" || call.ToolKind != "mcp" || call.ToolStatus != "in_progress" || call.ToolInput == nil {
		t.Fatalf("tool_call = %#v", call)
	}
	update := events[3]
	if update.ToolCallID != "call-1" || update.ToolStatus != "completed" || update.ToolOutput == nil {
		t.Fatalf("tool_call_update = %#v", update)
	}
	usage := events[4].Usage
	if usage == nil || usage.InputTokens != 11 || usage.OutputTokens != 5 || usage.ReasoningTokens != 2 || usage.CacheReadTokens != 3 || usage.Used != 16 {
		t.Fatalf("usage = %#v", usage)
	}
	if events[5].Text != "完整回答" {
		t.Fatalf("message_final = %#v", events[5])
	}
	if events[6].StopReason != "completed" {
		t.Fatalf("stop = %#v", events[6])
	}

	raw, err := os.ReadFile(dump)
	if err != nil {
		t.Fatalf("读取 sidecar 收到的 RunRequest: %v", err)
	}
	if strings.Count(strings.TrimRight(string(raw), "\n"), "\n") != 0 {
		t.Fatalf("RunRequest 必须是单行 JSON，实际 %q", raw)
	}
	var request map[string]any
	if err := json.Unmarshal(raw, &request); err != nil {
		t.Fatalf("RunRequest 不是合法 JSON: %v", err)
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

// TestMastraRuntimeEmptyMCPServersStayArrays 防止把空集合序列化成 null：sidecar 的
// RunRequest 校验按数组/对象取值，null 会让它整轮失败。
func TestMastraRuntimeEmptyMCPServersStayArrays(t *testing.T) {
	backend := NewMastraRuntime(MastraOptions{
		Root:     t.TempDir(),
		NodePath: "node",
		BaseURL:  "http://127.0.0.1:1/v1",
		Model:    "mo-gallery:gpt-test",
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

// TestMastraRuntimeRunRequestCarriesImages 验证附图按协议进入 RunRequest：mediaType 小写、
// data 是 StdEncoding 的 base64 且**不带** data: 前缀（sidecar 自己拼 data URL）。
func TestMastraRuntimeRunRequestCarriesImages(t *testing.T) {
	node, root := mastraFakeRuntime(t)
	dump := filepath.Join(t.TempDir(), "request.json")
	t.Setenv("MASTRA_FAKE_MODE", "events")
	t.Setenv("MASTRA_FAKE_DUMP", dump)
	jpeg := []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46}
	png := []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}
	options := mastraFixtureOptions(t, node, root, t.TempDir())
	options.Images = []MastraImage{NewMastraImage("IMAGE/JPEG ", jpeg), NewMastraImage("image/png", png)}
	backend := NewMastraRuntime(options)
	defer backend.Close()

	drainMastraEvents(t, startMastraTurn(t, backend, "看看这两张图"))

	raw, err := os.ReadFile(dump)
	if err != nil {
		t.Fatalf("读取 sidecar 收到的 RunRequest: %v", err)
	}
	var request map[string]any
	if err := json.Unmarshal(raw, &request); err != nil {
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

// TestNewMastraImageUsesStdEncoding 收紧编码契约：StdEncoding（含 +/ 与 = 填充）、无
// data: 前缀、mediaType 归一成小写。
func TestNewMastraImageUsesStdEncoding(t *testing.T) {
	data := []byte{0xFB, 0xFF, 0xFE, 0x00, 0x01}
	image := NewMastraImage(" Image/PNG ", data)
	if image.MediaType != "image/png" {
		t.Fatalf("mediaType = %q，want image/png", image.MediaType)
	}
	if image.Data != base64.StdEncoding.EncodeToString(data) {
		t.Fatalf("data = %q，want StdEncoding %q", image.Data, base64.StdEncoding.EncodeToString(data))
	}
	if decoded, err := base64.StdEncoding.DecodeString(image.Data); err != nil || string(decoded) != string(data) {
		t.Fatalf("data 不是合法 base64: %v", err)
	}
	if strings.Contains(image.Data, "data:") {
		t.Fatalf("data 不应带 data: 前缀: %q", image.Data)
	}
}

// TestMastraRuntimeNonZeroExitEmitsError 验证「非 0 退出且没发过任何事件」被补成一条
// error 事件，且 stderr 进入用户可见的诊断文本。
func TestMastraRuntimeNonZeroExitEmitsError(t *testing.T) {
	node, root := mastraFakeRuntime(t)
	t.Setenv("MASTRA_FAKE_MODE", "exit1")
	backend := NewMastraRuntime(mastraFixtureOptions(t, node, root, t.TempDir()))
	defer backend.Close()

	events := drainMastraEvents(t, startMastraTurn(t, backend, "跑一轮注定失败的请求"))
	if len(events) != 1 || events[0].Kind != EventError {
		t.Fatalf("事件 = %#v，want 单条 error", events)
	}
	if !strings.Contains(events[0].Error, "退出失败") || !strings.Contains(events[0].Error, "假模型不可达") {
		t.Fatalf("error 文本 = %q", events[0].Error)
	}
}

// TestMastraRuntimeZeroExitWithoutStopEmitsError 验证「0 退出但什么收尾事件都没发」也
// 不算成功：否则半截回答会被界面当成完整回答。
func TestMastraRuntimeZeroExitWithoutStopEmitsError(t *testing.T) {
	node, root := mastraFakeRuntime(t)
	t.Setenv("MASTRA_FAKE_MODE", "exit0-empty")
	backend := NewMastraRuntime(mastraFixtureOptions(t, node, root, t.TempDir()))
	defer backend.Close()

	events := drainMastraEvents(t, startMastraTurn(t, backend, "跑一轮没有收尾的请求"))
	if len(events) != 1 || events[0].Kind != EventError {
		t.Fatalf("事件 = %#v，want 单条 error", events)
	}
	if !strings.Contains(events[0].Error, "未给出结束事件") {
		t.Fatalf("error 文本 = %q", events[0].Error)
	}
}

// TestMastraRuntimeCancelTerminatesSidecar 验证取消立刻收尾：子进程被杀死（不是等它
// 自己醒），事件流在秒级内关闭。
func TestMastraRuntimeCancelTerminatesSidecar(t *testing.T) {
	node, root := mastraFakeRuntime(t)
	t.Setenv("MASTRA_FAKE_MODE", "sleep")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	backend := NewMastraRuntime(mastraFixtureOptions(t, node, root, t.TempDir()))
	defer backend.Close()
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
		t.Fatal("假 sidecar 没有启动")
	}
	if err := backend.Cancel(ctx, session); err != nil {
		t.Fatalf("Cancel: %v", err)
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
	node, root := mastraFakeRuntime(t)
	t.Setenv("MASTRA_FAKE_MODE", "sleep")
	ctx, cancel := context.WithCancel(context.Background())
	backend := NewMastraRuntime(mastraFixtureOptions(t, node, root, t.TempDir()))
	defer backend.Close()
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
		t.Fatal("假 sidecar 没有启动")
	}
	cancel()
	remaining := drainMastraEvents(t, events)
	if len(remaining) != 0 {
		t.Fatalf("取消后不应再有事件，实际 %#v", remaining)
	}
}

// TestMastraRuntimeStartRequiresRuntime 验证缺运行时 / 缺入口时的中文错误，而不是让
// 用户在子进程的 MODULE_NOT_FOUND 里猜。
func TestMastraRuntimeStartRequiresRuntime(t *testing.T) {
	workspace := t.TempDir()
	base := MastraOptions{NodePath: os.Args[0], Workspace: workspace, BaseURL: "http://127.0.0.1:1/v1", Model: "mo-gallery:gpt-test"}

	missing := base
	if err := NewMastraRuntime(missing).Start(context.Background()); err == nil || !strings.Contains(err.Error(), "Mastra 运行时未安装") {
		t.Fatalf("Root 为空时 Start 错误 = %v，want 含「Mastra 运行时未安装」", err)
	}

	noEntry := base
	noEntry.Root = t.TempDir()
	if err := NewMastraRuntime(noEntry).Start(context.Background()); err == nil || !strings.Contains(err.Error(), "Mastra 运行时未安装") {
		t.Fatalf("入口缺失时 Start 错误 = %v，want 含「Mastra 运行时未安装」", err)
	}

	noNode := base
	noNode.Root = t.TempDir()
	noNode.NodePath = ""
	if err := NewMastraRuntime(noNode).Start(context.Background()); err == nil || !strings.Contains(err.Error(), "Node") {
		t.Fatalf("Node 缺失时 Start 错误 = %v，want 提到 Node", err)
	}
}

// TestResolveMastraRuntimeRootRequiresEntryAndModules 验证根目录解析的两处标记：只
// main.mjs 存在（没跑过 pnpm install）不能算装好。
func TestResolveMastraRuntimeRootRequiresEntryAndModules(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, MastraRuntimeEntryFile), []byte("// fake\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := ResolveMastraRuntimeRoot(root, false); got != "" {
		t.Fatalf("缺 %s 时解析 = %q，want 空串", MastraRuntimeModulesDir, got)
	}
	if err := os.MkdirAll(filepath.Join(root, MastraRuntimeModulesDir), 0700); err != nil {
		t.Fatal(err)
	}
	if got := ResolveMastraRuntimeRoot(root, false); got != root {
		t.Fatalf("完整目录解析 = %q，want %q", got, root)
	}
}

// TestReadMastraEventsRejectsMalformedLine 验证非法 JSON 是错误（sidecar 是我们自己
// 的，混进非 JSON 说明协议坏了），且未知 kind 直接忽略。
func TestReadMastraEventsRejectsMalformedLine(t *testing.T) {
	var seen []Event
	_, err := readMastraEvents(strings.NewReader("{\"kind\":\"message_chunk\",\"text\":\"ok\"}\n不是 JSON\n"), func(event Event) bool {
		seen = append(seen, event)
		return true
	})
	if err == nil || !strings.Contains(err.Error(), "不是有效 JSON") || len(seen) != 1 {
		t.Fatalf("读取结果 = seen %d, err %v", len(seen), err)
	}

	seen = nil
	settled, err := readMastraEvents(strings.NewReader("{\"kind\":\"future_kind\"}\n\n{\"kind\":\"stop\",\"stopReason\":\"completed\"}\n"), func(event Event) bool {
		seen = append(seen, event)
		return true
	})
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
