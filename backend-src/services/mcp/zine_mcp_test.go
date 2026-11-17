package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

type fakeZineMCPClient struct {
	calls   []string
	payload json.RawMessage
	err     error
}

func (f *fakeZineMCPClient) CallZineMCPTool(_ context.Context, tool string, arguments json.RawMessage) (json.RawMessage, error) {
	f.calls = append(f.calls, tool+" "+string(arguments))
	if f.err != nil {
		return nil, f.err
	}
	return f.payload, nil
}

// decode 读一行 NDJSON 响应。
func decodeLine(t *testing.T, line []byte) map[string]any {
	t.Helper()
	var payload map[string]any
	if err := json.Unmarshal(line, &payload); err != nil {
		t.Fatalf("response is not JSON: %v (%s)", err, line)
	}
	return payload
}

func TestZineMCPStdioServeHandshakeAndToolDispatch(t *testing.T) {
	client := &fakeZineMCPClient{payload: json.RawMessage(`{"ok":true,"result":{"revision":"r1"}}`)}
	server := NewZineMCPStdioServer(client)
	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`,
		// 通知没有 id：不该产生响应。
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"zine_read_spread"}}`,
	}, "\n")
	var out bytes.Buffer
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 responses (the notification is silent), got %d: %s", len(lines), out.String())
	}

	init := decodeLine(t, []byte(lines[0]))
	result, _ := init["result"].(map[string]any)
	if result["protocolVersion"] != ZineMCPProtocolVersion {
		t.Fatalf("unexpected protocol version: %v", result)
	}
	if instructions, _ := result["instructions"].(string); !strings.Contains(instructions, ZineMCPReadSpread) {
		t.Fatalf("initialize must describe the scene's tools: %v", result["instructions"])
	}

	list := decodeLine(t, []byte(lines[1]))
	listResult, _ := list["result"].(map[string]any)
	tools, _ := listResult["tools"].([]any)
	if len(tools) != 3 {
		t.Fatalf("expected the three zine tools, got %v", listResult["tools"])
	}
	names := make([]string, 0, len(tools))
	for _, item := range tools {
		entry, _ := item.(map[string]any)
		names = append(names, entry["name"].(string))
		if entry["inputSchema"] == nil {
			t.Fatalf("tool %v has no inputSchema", entry["name"])
		}
	}
	if strings.Join(names, ",") != strings.Join(ZineMCPToolNames(), ",") {
		t.Fatalf("tools/list does not match the catalog: %v", names)
	}

	call := decodeLine(t, []byte(lines[2]))
	callResult, _ := call["result"].(map[string]any)
	if callResult["isError"] != false {
		t.Fatalf("successful call must not be an error: %v", callResult)
	}
	content, _ := callResult["content"].([]any)
	if len(content) != 1 {
		t.Fatalf("unexpected content: %v", callResult["content"])
	}
	text := content[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, `"revision":"r1"`) {
		t.Fatalf("tool output not forwarded: %s", text)
	}
	if len(client.calls) != 1 || !strings.HasPrefix(client.calls[0], ZineMCPReadSpread+" {}") {
		t.Fatalf("unexpected forwarded calls: %v", client.calls)
	}
}

// 工具失败要以 isError 呈现（Agent 能读到并改策略），而不是变成传输层错误。
func TestZineMCPStdioToolFailureBecomesToolError(t *testing.T) {
	server := NewZineMCPStdioServer(&fakeZineMCPClient{err: errors.New("宿主未打开项目")})
	var out bytes.Buffer
	if err := server.Serve(context.Background(), strings.NewReader(
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"zine_submit_operations","arguments":{"x":1}}}`+"\n",
	), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	payload := decodeLine(t, out.Bytes())
	result, _ := payload["result"].(map[string]any)
	if result["isError"] != true {
		t.Fatalf("failed tool must report isError: %v", result)
	}
	text := result["content"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, "宿主未打开项目") {
		t.Fatalf("failure reason lost: %s", text)
	}
}

// 应用返回 ok:false 时同样按工具错误呈现。
func TestZineMCPStdioEnvelopeFailureBecomesToolError(t *testing.T) {
	server := NewZineMCPStdioServer(&fakeZineMCPClient{payload: json.RawMessage(`{"ok":false,"error":"revision 已过期"}`)})
	var out bytes.Buffer
	if err := server.Serve(context.Background(), strings.NewReader(
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"zine_read_spread"}}`+"\n",
	), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	result := decodeLine(t, out.Bytes())["result"].(map[string]any)
	if result["isError"] != true {
		t.Fatalf("expected isError: %v", result)
	}
	if text := result["content"].([]any)[0].(map[string]any)["text"].(string); text != "revision 已过期" {
		t.Fatalf("expected the app's message, got %s", text)
	}
}

// 应用没运行（没有 client）时工具不可用，但会话本身仍要能建起来。
func TestZineMCPStdioWithoutClientReportsUnavailable(t *testing.T) {
	server := NewZineMCPStdioServer(nil)
	var out bytes.Buffer
	input := `{"jsonrpc":"2.0","id":1,"method":"initialize"}` + "\n" +
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"zine_read_spread"}}` + "\n"
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected initialize + tool error, got %s", out.String())
	}
	if _, hasError := decodeLine(t, []byte(lines[0]))["error"]; hasError {
		t.Fatalf("initialize must work without the app: %s", lines[0])
	}
	result := decodeLine(t, []byte(lines[1]))["result"].(map[string]any)
	if result["isError"] != true {
		t.Fatalf("expected isError: %v", result)
	}
}

func TestZineMCPStdioRejectsUnknownMethodAndBadToolCall(t *testing.T) {
	server := NewZineMCPStdioServer(&fakeZineMCPClient{payload: json.RawMessage(`{"ok":true}`)})
	var out bytes.Buffer
	input := `{"jsonrpc":"2.0","id":1,"method":"resources/read"}` + "\n" +
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{}}` + "\n" +
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nope"}}` + "\n"
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 responses, got %s", out.String())
	}
	if code := decodeLine(t, []byte(lines[0]))["error"].(map[string]any)["code"]; code != float64(zineMCPMethodNotFound) {
		t.Fatalf("expected method-not-found, got %v", code)
	}
	if _, hasError := decodeLine(t, []byte(lines[1]))["error"]; !hasError {
		t.Fatalf("tools/call without a name must be rejected")
	}
	// 未知工具名转到应用侧由 IsZineMCPTool 拒绝；这里只要求它到达客户端而不是崩掉。
	if _, ok := decodeLine(t, []byte(lines[2]))["result"]; !ok {
		t.Fatalf("unexpected response: %s", lines[2])
	}
}

// 一条坏消息不该带走整个会话：回一个解析错误后继续读。
func TestZineMCPStdioSurvivesMalformedLine(t *testing.T) {
	server := NewZineMCPStdioServer(&fakeZineMCPClient{payload: json.RawMessage(`{"ok":true}`)})
	var out bytes.Buffer
	input := "this is not json\n" + `{"jsonrpc":"2.0","id":7,"method":"ping"}` + "\n"
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected a parse error plus the ping reply, got %s", out.String())
	}
	if _, hasError := decodeLine(t, []byte(lines[0]))["error"]; !hasError {
		t.Fatalf("expected a parse error for the malformed line")
	}
	if decodeLine(t, []byte(lines[1]))["id"] != float64(7) {
		t.Fatalf("session did not continue after a malformed line: %s", lines[1])
	}
}

func TestZineMCPToolCatalogNamesAreStable(t *testing.T) {
	names := ZineMCPToolNames()
	want := []string{ZineMCPReadSpread, ZineMCPOperationsGuide, ZineMCPSubmitOperations}
	if len(names) != len(want) {
		t.Fatalf("unexpected catalog: %v", names)
	}
	for index, name := range want {
		if names[index] != name {
			t.Fatalf("tool order changed: %v", names)
		}
		if !IsZineMCPTool(name) {
			t.Fatalf("%s not recognized by IsZineMCPTool", name)
		}
	}
	if IsZineMCPTool("zine_delete_everything") {
		t.Fatal("unknown tool must be rejected")
	}
}

// 超限消息要被丢弃且不吞掉后续消息：否则一条超大请求会永久破坏会话。
func TestZineMCPStdioRejectsOversizedMessage(t *testing.T) {
	server := NewZineMCPStdioServer(&fakeZineMCPClient{payload: json.RawMessage(`{"ok":true}`)})
	var out bytes.Buffer
	oversized := `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"` +
		strings.Repeat("x", ZineMCPMaxMessageBytes+16) + `"}}` + "\n"
	input := oversized + `{"jsonrpc":"2.0","id":2,"method":"ping"}` + "\n"
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected an oversize error plus the next reply, got %d lines", len(lines))
	}
	if _, hasError := decodeLine(t, []byte(lines[0]))["error"]; !hasError {
		t.Fatalf("oversized message must be rejected: %s", lines[0])
	}
	if decodeLine(t, []byte(lines[1]))["id"] != float64(2) {
		t.Fatalf("session did not recover after an oversized message: %s", lines[1])
	}
}

// 没有结尾换行的最后一行（有些客户端这样收尾）也要被处理。
func TestZineMCPStdioHandlesFinalLineWithoutNewline(t *testing.T) {
	server := NewZineMCPStdioServer(&fakeZineMCPClient{payload: json.RawMessage(`{"ok":true}`)})
	var out bytes.Buffer
	if err := server.Serve(context.Background(), strings.NewReader(`{"jsonrpc":"2.0","id":9,"method":"ping"}`), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	if id := decodeLine(t, out.Bytes())["id"]; id != float64(9) {
		t.Fatalf("final line without newline was dropped: %v", id)
	}
}
