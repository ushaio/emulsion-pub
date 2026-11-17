package agent_runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const codexCatalogFixture = `{"models":[
{"slug":"gpt-6-astra","display_name":"GPT-6-Astra"},
{"slug":"gpt-6.1-sol","display_name":"GPT-6.1 Sol"},
{"slug":"","display_name":"无 slug"},
{"slug":"gpt-6-astra","display_name":"重复项"},
{"slug":"codex-auto-review"}
]}`

const openCodeModelFixture = "\x1b[32mopencode/big-pickle\x1b[0m\n" +
	"\n" +
	"opencode/big-pickle\n" +
	"some warning without slash\n" +
	"anthropic/claude-sonnet-4-5\n"

const claudeGatewayFixture = `{"data":[
{"id":"gpt-6.1-sol","display_name":"GPT-6.1 Sol"},
{"id":"deepseek/deepseek-v4.1-flash","display_name":"DeepSeek V4.1 Flash"}
]}`

// TestExternalModelHelperProcess 是「假 CLI」：列表命令通过 -test.run 只跑这一个
// 测试，它按环境变量把 fixture 打到 stdout 后立刻退出，不经过 testing 框架的收尾
// 输出，因此 stdout 与真实 CLI 一样干净。
func TestExternalModelHelperProcess(t *testing.T) {
	fixture := os.Getenv("EXTERNAL_MODEL_FIXTURE")
	if fixture == "" {
		return
	}
	switch fixture {
	case "codex":
		fmt.Print(codexCatalogFixture)
	case "opencode":
		fmt.Print(openCodeModelFixture)
	case "empty":
	case "fail":
		fmt.Fprintln(os.Stderr, "boom")
		os.Exit(3)
	}
	os.Exit(0)
}

// helperExecutable 返回一个「绝对路径的可执行文件」加它的参数前缀，用来把列表
// 命令换成上面那个假 CLI。
func helperExecutable(t *testing.T) (string, []string) {
	t.Helper()
	executable, err := os.Executable()
	if err != nil {
		t.Fatalf("取测试二进制路径失败: %v", err)
	}
	return executable, []string{"-test.run=TestExternalModelHelperProcess"}
}

func helperEnvironment(fixture string) []string {
	return append(agentEnvironment(""), "EXTERNAL_MODEL_FIXTURE="+fixture)
}

func TestListExternalModelsCodexUsesDebugModels(t *testing.T) {
	executable, args := helperExecutable(t)
	list, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:           ExternalKindCodex,
		Executable:     executable,
		ExecutableArgs: args,
		Environment:    helperEnvironment("codex"),
	})
	if err != nil {
		t.Fatalf("ListExternalModels(codex) 失败: %v", err)
	}
	if list.Kind != ExternalKindCodex || list.Source != externalModelSourceCLI {
		t.Fatalf("kind/source 不符: %+v", list)
	}
	want := []string{"gpt-6-astra", "gpt-6.1-sol", "codex-auto-review"}
	if len(list.Models) != len(want) {
		t.Fatalf("模型数量 = %d，期望 %d（%+v）", len(list.Models), len(want), list.Models)
	}
	for index, id := range want {
		if list.Models[index].ID != id {
			t.Fatalf("第 %d 个模型 = %q，期望 %q", index, list.Models[index].ID, id)
		}
	}
	if list.Models[0].Label != "GPT-6-Astra" {
		t.Fatalf("display_name 未用作 label: %+v", list.Models[0])
	}
	if list.Models[2].Label != "codex-auto-review" {
		t.Fatalf("缺失 display_name 时应回退到 slug: %+v", list.Models[2])
	}
}

func TestListExternalModelsOpenCodeUsesModelsCommand(t *testing.T) {
	executable, args := helperExecutable(t)
	list, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:           ExternalKindOpenCode,
		Executable:     executable,
		ExecutableArgs: args,
		Environment:    helperEnvironment("opencode"),
	})
	if err != nil {
		t.Fatalf("ListExternalModels(opencode) 失败: %v", err)
	}
	want := []string{"opencode/big-pickle", "anthropic/claude-sonnet-4-5"}
	if len(list.Models) != len(want) {
		t.Fatalf("模型数量 = %d，期望 %d（%+v）", len(list.Models), len(want), list.Models)
	}
	for index, id := range want {
		if list.Models[index].ID != id {
			t.Fatalf("第 %d 个模型 = %q，期望 %q", index, list.Models[index].ID, id)
		}
	}
}

func TestListExternalModelsEmptyOutputIsAnError(t *testing.T) {
	executable, args := helperExecutable(t)
	_, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:           ExternalKindOpenCode,
		Executable:     executable,
		ExecutableArgs: args,
		Environment:    helperEnvironment("empty"),
	})
	if err == nil {
		t.Fatal("空清单应当报错，而不是返回空候选")
	}
	if !strings.Contains(err.Error(), "opencode models") {
		t.Fatalf("错误应指明是哪条命令: %v", err)
	}
}

func TestListExternalModelsFailingCommandCarriesDiagnostics(t *testing.T) {
	executable, args := helperExecutable(t)
	_, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:           ExternalKindCodex,
		Executable:     executable,
		ExecutableArgs: args,
		Environment:    helperEnvironment("fail"),
	})
	if err == nil {
		t.Fatal("退出码非零应当报错")
	}
	if !strings.Contains(err.Error(), "boom") {
		t.Fatalf("错误应带上 stderr 诊断: %v", err)
	}
}

func TestListExternalModelsRejectsUnlaunchableTargets(t *testing.T) {
	cases := []struct {
		name       string
		executable string
		kind       string
	}{
		{name: "空路径", executable: "", kind: ExternalKindCodex},
		{name: "相对路径", executable: "codex", kind: ExternalKindCodex},
		{name: "cmd 包装脚本", executable: `C:\tools\codex.cmd`, kind: ExternalKindCodex},
		{name: "ps1 包装脚本", executable: `C:\tools\claude.ps1`, kind: ExternalKindClaudeCode},
		{name: "未知预设", executable: `C:\tools\whatever.exe`, kind: "not-a-preset"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if _, err := ListExternalModels(context.Background(), ExternalModelOptions{
				Kind:       testCase.kind,
				Executable: testCase.executable,
			}); err == nil {
				t.Fatal("应当拒绝这个可执行文件")
			}
		})
	}
}

func TestParseOpenCodeModelTextSkipsNoiseAndDuplicates(t *testing.T) {
	models := parseOpenCodeModelText(openCodeModelFixture)
	if len(models) != 2 {
		t.Fatalf("模型数量 = %d，期望 2（%+v）", len(models), models)
	}
	if models[0].ID != "opencode/big-pickle" {
		t.Fatalf("ANSI 转义未剥掉: %q", models[0].ID)
	}
	if models[1].ID != "anthropic/claude-sonnet-4-5" {
		t.Fatalf("第二个模型 = %q", models[1].ID)
	}
}

func TestDecodeCodexModelCatalogSkipsBlanksAndDuplicates(t *testing.T) {
	models, err := decodeCodexModelCatalog(strings.NewReader(codexCatalogFixture))
	if err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	if len(models) != 3 {
		t.Fatalf("模型数量 = %d，期望 3（%+v）", len(models), models)
	}
	if models[2].ID != "codex-auto-review" || models[2].Label != "codex-auto-review" {
		t.Fatalf("缺失 display_name 时应回退到 slug: %+v", models[2])
	}
}

func TestGatewayModelsEndpoint(t *testing.T) {
	cases := map[string]string{
		"http://127.0.0.1:8788":        "http://127.0.0.1:8788/v1/models",
		"http://127.0.0.1:8788/":       "http://127.0.0.1:8788/v1/models",
		"http://127.0.0.1:8788/v1":     "http://127.0.0.1:8788/v1/models",
		"http://127.0.0.1:8788/v1/":    "http://127.0.0.1:8788/v1/models",
		"https://axonhub.shaio.top/v1": "https://axonhub.shaio.top/v1/models",
	}
	for baseURL, want := range cases {
		if got := gatewayModelsEndpoint(baseURL); got != want {
			t.Fatalf("gatewayModelsEndpoint(%q) = %q，期望 %q", baseURL, got, want)
		}
	}
}

// writeClaudeSettings 写一份临时 settings.json，返回它的路径。
func writeClaudeSettings(t *testing.T, baseURL, token string) string {
	t.Helper()
	payload := map[string]any{
		"model": "opus[1m]",
		"env": map[string]string{
			"ANTHROPIC_BASE_URL":                         baseURL,
			"ANTHROPIC_AUTH_TOKEN":                       token,
			"ANTHROPIC_DEFAULT_OPUS_MODEL":               "claude-opus-5",
			"ANTHROPIC_DEFAULT_SONNET_MODEL":             "claude-sonnet-5",
			"CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY": "1",
		},
	}
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("序列化 settings 失败: %v", err)
	}
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatalf("写 settings 失败: %v", err)
	}
	return path
}

func modelIDs(list ExternalAgentModelList) []string {
	ids := make([]string, 0, len(list.Models))
	for _, model := range list.Models {
		ids = append(ids, model.ID)
	}
	return ids
}

func findModel(list ExternalAgentModelList, id string) (ExternalAgentModel, bool) {
	for _, model := range list.Models {
		if model.ID == id {
			return model, true
		}
	}
	return ExternalAgentModel{}, false
}

func TestListClaudeModelsMergesGatewaySettingsAndAliases(t *testing.T) {
	const token = "secret-token-value"
	authHeader := ""
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/v1/models" {
			t.Errorf("请求路径 = %q，期望 /v1/models", request.URL.Path)
		}
		authHeader = request.Header.Get("x-api-key")
		writer.Header().Set("Content-Type", "application/json")
		_, _ = writer.Write([]byte(claudeGatewayFixture))
	}))
	defer server.Close()

	list, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:           ExternalKindClaudeCode,
		Executable:     `C:\tools\claude.exe`,
		ExecutableArgs: nil,
		SettingsPath:   writeClaudeSettings(t, server.URL, token),
		Environment:    []string{},
	})
	if err != nil {
		t.Fatalf("ListExternalModels(claude-code) 失败: %v", err)
	}
	if list.Source != externalModelSourceGateway || list.Detail != "" {
		t.Fatalf("应当以网关为主来源且无降级说明: %+v", list)
	}
	if authHeader != token {
		t.Fatalf("网关请求应带 x-api-key，实际 = %q", authHeader)
	}
	if model, ok := findModel(list, "gpt-6.1-sol"); !ok || model.Source != externalModelSourceGateway {
		t.Fatalf("网关模型缺失或来源不对: %+v", model)
	}
	if model, ok := findModel(list, "opus[1m]"); !ok || model.Source != externalModelSourceSettings {
		t.Fatalf("settings 里的当前模型必须在候选里: %+v", model)
	}
	if model, ok := findModel(list, "claude-opus-5"); !ok || model.Source != externalModelSourceSettings {
		t.Fatalf("ANTHROPIC_DEFAULT_OPUS_MODEL 必须在候选里: %+v", model)
	}
	for _, alias := range claudeModelAliases {
		if _, ok := findModel(list, alias); !ok {
			t.Fatalf("内置别名 %q 必须在候选里: %v", alias, modelIDs(list))
		}
	}
	// 凭据绝不能出现在返回结构里。
	serialized, err := json.Marshal(list)
	if err != nil {
		t.Fatalf("序列化结果失败: %v", err)
	}
	if strings.Contains(string(serialized), token) {
		t.Fatalf("返回结构里出现了 token: %s", serialized)
	}
}

func TestListClaudeModelsFallsBackWhenGatewayFails(t *testing.T) {
	const token = "secret-token-value"
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		http.Error(writer, "nope", http.StatusInternalServerError)
	}))
	defer server.Close()

	list, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:         ExternalKindClaudeCode,
		Executable:   `C:\tools\claude.exe`,
		SettingsPath: writeClaudeSettings(t, server.URL, token),
		Environment:  []string{},
	})
	if err != nil {
		t.Fatalf("网关失败不应让整次查询失败: %v", err)
	}
	if list.Source != externalModelSourceBuiltin {
		t.Fatalf("降级后主来源应为 builtin: %+v", list)
	}
	if list.Detail == "" || !strings.Contains(list.Detail, "HTTP 500") {
		t.Fatalf("降级说明应带上网关状态: %q", list.Detail)
	}
	if strings.Contains(list.Detail, token) {
		t.Fatalf("降级说明里出现了 token: %q", list.Detail)
	}
	if _, ok := findModel(list, "opus[1m]"); !ok {
		t.Fatalf("降级后仍要给出 settings 里的当前模型: %v", modelIDs(list))
	}
	if _, ok := findModel(list, "sonnet"); !ok {
		t.Fatalf("降级后仍要给出内置别名: %v", modelIDs(list))
	}
}

func TestListClaudeModelsRetriesWithBearerToken(t *testing.T) {
	const token = "secret-token-value"
	bearerSeen := false
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Header.Get("x-api-key") != "" {
			http.Error(writer, "unauthorized", http.StatusUnauthorized)
			return
		}
		if request.Header.Get("Authorization") == "Bearer "+token {
			bearerSeen = true
		}
		writer.Header().Set("Content-Type", "application/json")
		_, _ = writer.Write([]byte(claudeGatewayFixture))
	}))
	defer server.Close()

	list, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:         ExternalKindClaudeCode,
		Executable:   `C:\tools\claude.exe`,
		SettingsPath: writeClaudeSettings(t, server.URL, token),
		Environment:  []string{},
	})
	if err != nil {
		t.Fatalf("Bearer 回退后应当成功: %v", err)
	}
	if !bearerSeen {
		t.Fatal("401 之后应当用 Authorization: Bearer 重试")
	}
	if list.Source != externalModelSourceGateway {
		t.Fatalf("回退成功时主来源应为 gateway: %+v", list)
	}
}

func TestListClaudeModelsWithoutBaseURL(t *testing.T) {
	list, err := ListExternalModels(context.Background(), ExternalModelOptions{
		Kind:         ExternalKindClaudeCode,
		Executable:   `C:\tools\claude.exe`,
		SettingsPath: filepath.Join(t.TempDir(), "missing.json"),
		Environment:  []string{},
	})
	if err != nil {
		t.Fatalf("没有 base_url 不应报错: %v", err)
	}
	if !strings.Contains(list.Detail, "ANTHROPIC_BASE_URL") {
		t.Fatalf("降级说明应指出缺少 base_url: %q", list.Detail)
	}
	if len(list.Models) != len(claudeModelAliases) {
		t.Fatalf("没有 base_url 时应只列内置别名: %v", modelIDs(list))
	}
}

func TestBoundedBufferTruncatesAndKeepsCounting(t *testing.T) {
	buffer := &boundedBuffer{limit: 4}
	written, err := buffer.Write([]byte("abcdef"))
	if err != nil || written != 6 {
		t.Fatalf("Write 应报告完整长度以便调用方不报错: %d %v", written, err)
	}
	if buffer.String() != "abcd" || !buffer.truncated {
		t.Fatalf("截断结果不符: %q truncated=%v", buffer.String(), buffer.truncated)
	}
	if _, err := buffer.Write([]byte("more")); err != nil {
		t.Fatalf("超限后写入不应报错: %v", err)
	}
	if buffer.String() != "abcd" {
		t.Fatalf("超限后不应再追加: %q", buffer.String())
	}
}
