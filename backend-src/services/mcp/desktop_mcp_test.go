package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// desktop 目录宣传八个工具：读当前页面、按原文定位替换当前正文、联网检索、决策、
// 读热点雷达、按链接往雷达里加素材、按 id 读照片拍摄元数据、把成文落为本地草稿。
// 多一个工具就是多一份「Agent 能做什么」的承诺，这里钉死它。
func TestDesktopMCPToolCatalogAdvertisesPageReadAndApplyEdit(t *testing.T) {
	tools := DesktopMCPTools()
	if len(tools) != 8 {
		t.Fatalf("expected exactly eight desktop tools, got %v", DesktopMCPToolNames())
	}
	if tools[0].Name != DesktopMCPPageReadContext {
		t.Fatalf("unexpected tool: %s", tools[0].Name)
	}
	if len(tools[0].InputSchema) == 0 {
		t.Fatal("page_read_context must carry an input schema")
	}
	// offset/limit 是前端用来截断长正文的入参，声明里必须带上，否则模型无法续读。
	schema := string(tools[0].InputSchema)
	for _, field := range []string{`"offset"`, `"limit"`} {
		if !strings.Contains(schema, field) {
			t.Fatalf("input schema is missing %s: %s", field, schema)
		}
	}
	if tools[1].Name != DesktopMCPPageApplyEdit {
		t.Fatalf("unexpected tool: %s", tools[1].Name)
	}
	// replace 必须标成 required，find 与 scope 至少给一个才定得了位；scope 的取值只有 document。
	applySchema := string(tools[1].InputSchema)
	for _, field := range []string{`"find"`, `"replace"`, `"scope"`, `"enum":["document"]`, `"required":["replace"]`} {
		if !strings.Contains(applySchema, field) {
			t.Fatalf("apply-edit schema is missing %s: %s", field, applySchema)
		}
	}
	if tools[2].Name != DesktopMCPWebSearch {
		t.Fatalf("unexpected tool: %s", tools[2].Name)
	}
	// query 是唯一入参，且必须 required —— 模型没有别的办法表达「搜什么」。
	searchSchema := string(tools[2].InputSchema)
	for _, field := range []string{`"query"`, `"required":["query"]`} {
		if !strings.Contains(searchSchema, field) {
			t.Fatalf("web-search schema is missing %s: %s", field, searchSchema)
		}
	}
	if tools[3].Name != DesktopMCPDecide {
		t.Fatalf("unexpected tool: %s", tools[3].Name)
	}
	// state 与 questions 都是必填：没有材料或没有问题时这个工具无从下手。
	decideSchema := string(tools[3].InputSchema)
	for _, field := range []string{`"state"`, `"questions"`, `"required":["state","questions"]`, `"enum":["noul","choice","score"]`} {
		if !strings.Contains(decideSchema, field) {
			t.Fatalf("decide schema is missing %s: %s", field, decideSchema)
		}
	}
	if tools[4].Name != DesktopMCPOpsReadRadar {
		t.Fatalf("unexpected tool: %s", tools[4].Name)
	}
	// includeSummary 与 limit 都要能省：默认读全量、带摘要才是「看这批素材」的正常姿势。
	radarSchema := string(tools[4].InputSchema)
	for _, field := range []string{`"includeSummary"`, `"limit"`} {
		if !strings.Contains(radarSchema, field) {
			t.Fatalf("ops-read-radar schema is missing %s: %s", field, radarSchema)
		}
	}
	if tools[5].Name != DesktopMCPOpsAddLink {
		t.Fatalf("unexpected tool: %s", tools[5].Name)
	}
	// url 是唯一入参且必须 required —— 没有链接这个工具无从下手。
	addSchema := string(tools[5].InputSchema)
	for _, field := range []string{`"url"`, `"required":["url"]`} {
		if !strings.Contains(addSchema, field) {
			t.Fatalf("ops-add-link schema is missing %s: %s", field, addSchema)
		}
	}
	if tools[6].Name != DesktopMCPPhotosContext {
		t.Fatalf("unexpected tool: %s", tools[6].Name)
	}
	// ids 必填且封顶：按 id 查元数据，一次不让 Agent 拖一整本相册进来。
	photosSchema := string(tools[6].InputSchema)
	for _, field := range []string{`"ids"`, `"maxItems":50`, `"required":["ids"]`} {
		if !strings.Contains(photosSchema, field) {
			t.Fatalf("photos-context schema is missing %s: %s", field, photosSchema)
		}
	}
	if tools[7].Name != DesktopMCPArticleProposeDraft {
		t.Fatalf("unexpected tool: %s", tools[7].Name)
	}
	// title 与 markdown 都必填：没有标题或正文的「草稿」不值得弹确认卡。
	proposeSchema := string(tools[7].InputSchema)
	for _, field := range []string{`"title"`, `"markdown"`, `"required":["title","markdown"]`} {
		if !strings.Contains(proposeSchema, field) {
			t.Fatalf("article-propose-draft schema is missing %s: %s", field, proposeSchema)
		}
	}
	if names := DesktopMCPToolNames(); len(names) != 8 ||
		names[0] != DesktopMCPPageReadContext ||
		names[1] != DesktopMCPPageApplyEdit ||
		names[2] != DesktopMCPWebSearch ||
		names[3] != DesktopMCPDecide ||
		names[4] != DesktopMCPOpsReadRadar ||
		names[5] != DesktopMCPOpsAddLink ||
		names[6] != DesktopMCPPhotosContext ||
		names[7] != DesktopMCPArticleProposeDraft {
		t.Fatalf("unexpected tool names: %v", names)
	}
}

// 两个场景的工具集不能互相接受：桌面桥只放行 desktop 工具。
func TestIsDesktopMCPToolSeparatesTheTwoScenes(t *testing.T) {
	if !IsDesktopMCPTool(DesktopMCPPageReadContext) {
		t.Fatal("page_read_context must be accepted")
	}
	if IsDesktopMCPTool(ZineMCPReadSpread) {
		t.Fatal("a zine tool must not be accepted by the desktop server")
	}
	if IsZineMCPTool(DesktopMCPPageReadContext) {
		t.Fatal("a desktop tool must not be accepted by the zine server")
	}
}

// desktop 场景的 initialize/tools/list 必须报自己的名字、说明与目录，而不是 zine 的。
func TestDesktopMCPStdioServesItsOwnScene(t *testing.T) {
	client := &fakeZineMCPClient{payload: json.RawMessage(`{"ok":true,"title":"草稿"}`)}
	server := NewDesktopMCPStdioServer(client)
	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"page_read_context","arguments":{"limit":120}}}`,
	}, "\n")
	var out bytes.Buffer
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 responses, got %d: %s", len(lines), out.String())
	}

	init := decodeLine(t, []byte(lines[0]))["result"].(map[string]any)
	info, _ := init["serverInfo"].(map[string]any)
	if info["name"] != "emulsion-desktop" {
		t.Fatalf("desktop scene must report its own server name: %v", info)
	}
	instructions, _ := init["instructions"].(string)
	if !strings.Contains(instructions, DesktopMCPPageReadContext) {
		t.Fatalf("initialize must describe the scene's tools: %s", instructions)
	}
	if strings.Contains(instructions, ZineMCPReadSpread) {
		t.Fatal("desktop instructions must not advertise zine tools")
	}

	list := decodeLine(t, []byte(lines[1]))["result"].(map[string]any)
	tools := list["tools"].([]any)
	if len(tools) != 8 {
		t.Fatalf("expected eight desktop tools, got %v", tools)
	}
	if name := tools[0].(map[string]any)["name"]; name != DesktopMCPPageReadContext {
		t.Fatalf("unexpected tool: %v", name)
	}

	call := decodeLine(t, []byte(lines[2]))["result"].(map[string]any)
	if call["isError"] != false {
		t.Fatalf("successful call must not be an error: %v", call)
	}
	text := call["content"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, "草稿") {
		t.Fatalf("tool output not forwarded: %s", text)
	}
	if len(client.calls) != 1 || !strings.HasPrefix(client.calls[0], DesktopMCPPageReadContext+" {") {
		t.Fatalf("unexpected forwarded calls: %v", client.calls)
	}
}

// 未知工具名在协议层照常转发，由应用桥的 IsDesktopMCPTool 拒绝；没有 client 时
// 会话仍要能建起来，工具则以 desktop 自己的文案报不可用。
func TestDesktopMCPStdioUnknownToolAndMissingApp(t *testing.T) {
	server := NewDesktopMCPStdioServer(nil)
	input := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nope"}}` + "\n" +
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"page_read_context"}}` + "\n"
	var out bytes.Buffer
	if err := server.Serve(context.Background(), strings.NewReader(input), &out); err != nil {
		t.Fatalf("serve: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 responses, got %s", out.String())
	}
	unknown := decodeLine(t, []byte(lines[0]))["result"].(map[string]any)
	if _, ok := unknown["content"]; !ok {
		t.Fatalf("unknown tool must still return a text result: %s", lines[0])
	}
	missing := decodeLine(t, []byte(lines[1]))["result"].(map[string]any)
	if missing["isError"] != true {
		t.Fatalf("expected isError without a client: %v", missing)
	}
	text := missing["content"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, "desktop tools are unavailable") {
		t.Fatalf("desktop scene must use its own wording: %s", text)
	}
}
