package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// desktop 目录宣传二十四个工具：读当前页面、按原文定位替换当前正文、联网检索、决策、
// 读热点雷达、按链接往雷达里加素材、按 id 读照片拍摄元数据、把成文落为本地草稿，
// 五条与应用本体同一层、跨页面的只读能力（文章列表 / 文章正文 / 资源库检索 /
// 资源库清单 / 本机时钟），按 Session ID 读历史会话（read_conversation），两条交互式
// 工具（用户审批的跑命令、给用户出题），只在该模式下才真正生效的生图，以及社媒平台
// 账号管理五条（平台清单 / 账号清单 / 保存账号 / 删除账号 / 对话内登录卡片）。
// 多一个工具就是多一份「Agent 能做什么」的承诺，这里钉死它。
func TestDesktopMCPToolCatalogAdvertisesPageReadAndApplyEdit(t *testing.T) {
	tools := DesktopMCPTools()
	if len(tools) != 24 {
		t.Fatalf("expected exactly 24 desktop tools, got %v", DesktopMCPToolNames())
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
	if tools[8].Name != DesktopMCPListArticles {
		t.Fatalf("unexpected tool: %s", tools[8].Name)
	}
	// query 可选（不带就列全量），limit 只是上限；两个都不该是必填。
	listSchema := string(tools[8].InputSchema)
	for _, field := range []string{`"query"`, `"limit"`} {
		if !strings.Contains(listSchema, field) {
			t.Fatalf("list-articles schema is missing %s: %s", field, listSchema)
		}
	}
	if tools[9].Name != DesktopMCPReadArticle {
		t.Fatalf("unexpected tool: %s", tools[9].Name)
	}
	// key 必填：没有 key 就没有「读哪一篇」，offset/limit 是续读与截断用的。
	readSchema := string(tools[9].InputSchema)
	for _, field := range []string{`"key"`, `"offset"`, `"limit"`, `"required":["key"]`} {
		if !strings.Contains(readSchema, field) {
			t.Fatalf("read-article schema is missing %s: %s", field, readSchema)
		}
	}
	if tools[10].Name != DesktopMCPLibrarySearchAssets {
		t.Fatalf("unexpected tool: %s", tools[10].Name)
	}
	// 时间与排序是这条工具的主要入参：两者都给错了，卡片画出来的就是另一段时间。
	librarySchema := string(tools[10].InputSchema)
	for _, field := range []string{`"addedOn"`, `"addedWithinDays"`, `"sort"`, `"enum":["added","captured"]`, `"camera"`, `"formats"`} {
		if !strings.Contains(librarySchema, field) {
			t.Fatalf("library-search schema is missing %s: %s", field, librarySchema)
		}
	}
	if tools[11].Name != DesktopMCPLibraryList || tools[12].Name != DesktopMCPCurrentDateTime {
		t.Fatalf("unexpected tools: %s / %s", tools[11].Name, tools[12].Name)
	}
	// 后两条没有入参：空 object 就够了，写成「可选参数」只会让模型去猜。
	for _, index := range []int{11, 12} {
		if schema := string(tools[index].InputSchema); !strings.Contains(schema, `"properties":{}`) {
			t.Fatalf("tool %s should take no arguments: %s", tools[index].Name, schema)
		}
	}
	if tools[13].Name != DesktopMCPRunCommand {
		t.Fatalf("unexpected tool: %s", tools[13].Name)
	}
	// command 必填；timeoutSeconds 只是放宽上限，缺省按 30 秒。
	runSchema := string(tools[13].InputSchema)
	for _, field := range []string{`"command"`, `"cwd"`, `"timeoutSeconds"`, `"required":["command"]`} {
		if !strings.Contains(runSchema, field) {
			t.Fatalf("run-command schema is missing %s: %s", field, runSchema)
		}
	}
	if tools[14].Name != DesktopMCPAskUserQuestion {
		t.Fatalf("unexpected tool: %s", tools[14].Name)
	}
	// questions 必填：一次调用至少一个问题，每项至少要 question。
	askSchema := string(tools[14].InputSchema)
	for _, field := range []string{`"questions"`, `"multiSelect"`, `"allowFreeText"`, `"required":["questions"]`, `"required":["question"]`} {
		if !strings.Contains(askSchema, field) {
			t.Fatalf("ask-user-question schema is missing %s: %s", field, askSchema)
		}
	}
	if tools[15].Name != DesktopMCPGenerateImage {
		t.Fatalf("unexpected tool: %s", tools[15].Name)
	}
	// prompt 必填；aspect 只认三档比例；recompose 是「改构图」的唯一开关。
	imageSchema := string(tools[15].InputSchema)
	for _, field := range []string{`"prompt"`, `"required":["prompt"]`, `"enum":["square","portrait","landscape"]`, `"recompose"`, `"userConfirmedSlots"`} {
		if !strings.Contains(imageSchema, field) {
			t.Fatalf("generate-image schema is missing %s: %s", field, imageSchema)
		}
	}
	if tools[18].Name != DesktopMCPReadConversation {
		t.Fatalf("unexpected tool: %s", tools[18].Name)
	}
	// sessionId 必填：没有它找不到要读的那条会话；offset/limit 用于分段续读。
	conversationSchema := string(tools[18].InputSchema)
	for _, field := range []string{`"sessionId"`, `"offset"`, `"limit"`, `"required":["sessionId"]`} {
		if !strings.Contains(conversationSchema, field) {
			t.Fatalf("read-conversation schema is missing %s: %s", field, conversationSchema)
		}
	}
	if tools[19].Name != DesktopMCPSocialListPlatforms || tools[20].Name != DesktopMCPSocialListAccounts {
		t.Fatalf("unexpected tools: %s / %s", tools[19].Name, tools[20].Name)
	}
	// 平台清单没有入参：空 object 就够了；账号清单的三个入参都可选。
	if schema := string(tools[19].InputSchema); !strings.Contains(schema, `"properties":{}`) {
		t.Fatalf("social_list_platforms should take no arguments: %s", schema)
	}
	accountsSchema := string(tools[20].InputSchema)
	for _, field := range []string{`"platform"`, `"query"`, `"includeLoginStatus"`} {
		if !strings.Contains(accountsSchema, field) {
			t.Fatalf("social-list-accounts schema is missing %s: %s", field, accountsSchema)
		}
	}
	if tools[21].Name != DesktopMCPSocialSaveAccount {
		t.Fatalf("unexpected tool: %s", tools[21].Name)
	}
	// 保存账号：id 可选（不传=新建），platform / displayName / bindMethod 都在 schema 里。
	saveSchema := string(tools[21].InputSchema)
	for _, field := range []string{`"id"`, `"platform"`, `"displayName"`, `"customName"`, `"group"`, `"handle"`, `"profileUrl"`, `"note"`, `"enum":["manual","login","oauth"]`} {
		if !strings.Contains(saveSchema, field) {
			t.Fatalf("social-save-account schema is missing %s: %s", field, saveSchema)
		}
	}
	if tools[22].Name != DesktopMCPSocialDeleteAccount {
		t.Fatalf("unexpected tool: %s", tools[22].Name)
	}
	// 删除账号：id 必填 —— 没有 id 就不知道删哪一个。
	deleteSchema := string(tools[22].InputSchema)
	for _, field := range []string{`"id"`, `"required":["id"]`} {
		if !strings.Contains(deleteSchema, field) {
			t.Fatalf("social-delete-account schema is missing %s: %s", field, deleteSchema)
		}
	}
	if tools[23].Name != DesktopMCPSocialLoginAccount {
		t.Fatalf("unexpected tool: %s", tools[23].Name)
	}
	// 添加社媒账号卡片：platform 可选 —— 不给就由用户在卡片里选平台，给了就从该平台的录入方式开始。
	loginSchema := string(tools[23].InputSchema)
	for _, field := range []string{`"platform"`, `"additionalProperties":false`} {
		if !strings.Contains(loginSchema, field) {
			t.Fatalf("social-login-account schema is missing %s: %s", field, loginSchema)
		}
	}
	if strings.Contains(loginSchema, `"required"`) {
		t.Fatalf("social-login-account platform should be optional: %s", loginSchema)
	}
	if names := DesktopMCPToolNames(); len(names) != 24 ||
		names[0] != DesktopMCPPageReadContext ||
		names[1] != DesktopMCPPageApplyEdit ||
		names[2] != DesktopMCPWebSearch ||
		names[3] != DesktopMCPDecide ||
		names[4] != DesktopMCPOpsReadRadar ||
		names[5] != DesktopMCPOpsAddLink ||
		names[6] != DesktopMCPPhotosContext ||
		names[7] != DesktopMCPArticleProposeDraft ||
		names[8] != DesktopMCPListArticles ||
		names[9] != DesktopMCPReadArticle ||
		names[10] != DesktopMCPLibrarySearchAssets ||
		names[11] != DesktopMCPLibraryList ||
		names[12] != DesktopMCPCurrentDateTime ||
		names[13] != DesktopMCPRunCommand ||
		names[14] != DesktopMCPAskUserQuestion ||
		names[15] != DesktopMCPGenerateImage ||
		names[16] != DesktopMCPLibraryReadView ||
		names[17] != DesktopMCPLibraryUpdateView ||
		names[18] != DesktopMCPReadConversation ||
		names[19] != DesktopMCPSocialListPlatforms ||
		names[20] != DesktopMCPSocialListAccounts ||
		names[21] != DesktopMCPSocialSaveAccount ||
		names[22] != DesktopMCPSocialDeleteAccount ||
		names[23] != DesktopMCPSocialLoginAccount {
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
	if len(tools) != 24 {
		t.Fatalf("expected twenty-four desktop tools, got %v", tools)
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
