package agent_runtime

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// ExternalAgentModel 是一个可以填进 external_model 的模型项。
//
// Source 说明这一项是谁给的：`cli` 来自 CLI 自己的列表子命令，`gateway` 来自
// Claude Code 配置的网关，`settings` 来自它 settings.json 里的当前值，`builtin`
// 是内置别名。界面用它给选项加来源提示。
type ExternalAgentModel struct {
	ID     string `json:"id"`
	Label  string `json:"label,omitempty"`
	Source string `json:"source,omitempty"`
}

// ExternalAgentModelList 是一次模型清单查询的结果。
//
// Detail 承载「降级但不致命」的说明（网关 401、CLI 没配 base_url 等）：清单本身
// 是辅助信息，拉不全不该挡住手动输入，所以这类情况不返回 error。
type ExternalAgentModelList struct {
	Kind   string               `json:"kind"`
	Models []ExternalAgentModel `json:"models"`
	Source string               `json:"source,omitempty"`
	Detail string               `json:"detail,omitempty"`
}

const (
	// externalModelSourceCLI 来自 CLI 自己的列表子命令。
	externalModelSourceCLI = "cli"
	// externalModelSourceGateway 来自 CLI 配置的网关 /v1/models。
	externalModelSourceGateway = "gateway"
	// externalModelSourceSettings 来自 CLI 配置文件里的当前值。
	externalModelSourceSettings = "settings"
	// externalModelSourceBuiltin 是内置别名。
	externalModelSourceBuiltin = "builtin"
)

// externalModelTimeout 同时约束一次列表子进程与一次网关请求。
const externalModelTimeout = 15 * time.Second

// externalModelOutputLimit 限制列表命令与网关响应的读取量。opencode 与 claude 的
// 输出都只有几 KB，8 MiB 只是防止一个跑飞的 CLI 把内存吃满。
const externalModelOutputLimit = 8 * 1024 * 1024

// ExternalModelOptions 描述一次模型清单查询。
type ExternalModelOptions struct {
	Kind           string
	Executable     string
	ExecutableArgs []string
	// SettingsPath 覆盖 Claude Code 的 settings.json 位置，留空取用户目录下的
	// 默认路径。仅供测试注入。
	SettingsPath string
	// Environment 覆盖子进程与网关凭据的来源环境，留空取 agentEnvironment("")。
	// 仅供测试注入。
	Environment []string
}

// claudeModelAliases 是 Claude Code 自身认的模型别名。它们不在网关清单里，但
// 有效且比完整模型名稳定，因此始终并入候选。
var claudeModelAliases = []string{"sonnet", "opus", "haiku", "fable"}

// ansiPattern 匹配终端转义序列。CLI 在 TTY 之外仍可能带颜色码，不剥掉会得到
// 带控制字符的模型 id。
var ansiPattern = regexp.MustCompile(`\x1b\[[0-9;]*[A-Za-z]`)

// ListExternalModels 返回某个内置预设当前可选的模型清单。
//
// 只有配置本身有问题（可执行文件非法、未知预设、CLI 一条都没输出）才返回 error；
// 来源拿不到时降级进 Detail，Models 仍给出手上确定的项。
func ListExternalModels(ctx context.Context, options ExternalModelOptions) (ExternalAgentModelList, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(ctx, externalModelTimeout)
	defer cancel()
	command, err := externalCommand(options.Executable, options.ExecutableArgs)
	if err != nil {
		return ExternalAgentModelList{}, err
	}
	environment := options.Environment
	if environment == nil {
		environment = agentEnvironment("")
	}
	switch strings.TrimSpace(options.Kind) {
	case ExternalKindClaudeCode:
		return listClaudeModels(ctx, options, environment)
	case ExternalKindCodex:
		// `codex debug models` 的清单实测 600 KB 以上，用流式解码只取需要的字段。
		models, err := streamExternalModelCommand(ctx, append(command, "debug", "models"), environment, decodeCodexModelCatalog)
		return externalCLIModelList(ExternalKindCodex, "codex debug models", models, err)
	case ExternalKindOpenCode:
		models, err := textExternalModelCommand(ctx, append(command, "models"), environment, parseOpenCodeModelText)
		return externalCLIModelList(ExternalKindOpenCode, "opencode models", models, err)
	default:
		return ExternalAgentModelList{}, fmt.Errorf("未知的外部 Agent 预设: %q", options.Kind)
	}
}

// externalCLIModelList 把「CLI 列表命令」的结果归一成清单，并对空结果补一句可读原因。
func externalCLIModelList(kind, label string, models []ExternalAgentModel, err error) (ExternalAgentModelList, error) {
	if err != nil {
		return ExternalAgentModelList{}, fmt.Errorf("%s 失败: %w", label, err)
	}
	if len(models) == 0 {
		return ExternalAgentModelList{}, fmt.Errorf("%s 没有列出任何模型", label)
	}
	return ExternalAgentModelList{Kind: kind, Models: models, Source: externalModelSourceCLI}, nil
}

// externalListCommandError 把子进程失败转成带诊断的文案。诊断走 externalDiagnostic
// 抹掉疑似凭据后再落库。
func externalListCommandError(argv []string, err error, stderr string) error {
	label := externalArgvLabel(argv)
	if detail := externalDiagnostic(stderr); detail != "" {
		return fmt.Errorf("运行 %s 失败: %w（%s）", label, err, detail)
	}
	return fmt.Errorf("运行 %s 失败: %w", label, err)
}

func externalArgvLabel(argv []string) string {
	if len(argv) == 0 {
		return "外部 Agent"
	}
	return filepath.Base(argv[0]) + " " + strings.Join(argv[1:], " ")
}

// textExternalModelCommand 跑列表命令并把它的小体积文本输出交给解析器。
func textExternalModelCommand(ctx context.Context, argv []string, environment []string, parse func(string) []ExternalAgentModel) ([]ExternalAgentModel, error) {
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = environment
	cmd.WaitDelay = 2 * time.Second
	stdout := &boundedBuffer{limit: externalModelOutputLimit}
	stderr := &boundedBuffer{limit: externalDiagnosticLimit}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	configureChildProcess(cmd)
	if err := cmd.Run(); err != nil {
		return nil, externalListCommandError(argv, err, stderr.String())
	}
	return parse(stdout.String()), nil
}

// streamExternalModelCommand 跑列表命令并把 stdout 直接交给流式解析器，不把整份
// 输出留在内存里。
func streamExternalModelCommand(ctx context.Context, argv []string, environment []string, parse func(io.Reader) ([]ExternalAgentModel, error)) ([]ExternalAgentModel, error) {
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = environment
	cmd.WaitDelay = 2 * time.Second
	stderr := &boundedBuffer{limit: externalDiagnosticLimit}
	cmd.Stderr = stderr
	configureChildProcess(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("读取 %s 输出失败: %w", externalArgvLabel(argv), err)
	}
	if err := cmd.Start(); err != nil {
		_ = stdout.Close()
		return nil, externalListCommandError(argv, err, stderr.String())
	}
	models, parseErr := parse(stdout)
	// 解析器可能只读走 JSON 的第一个值，剩下的必须抽干，否则子进程会堵在写管道上。
	_, _ = io.Copy(io.Discard, stdout)
	waitErr := cmd.Wait()
	// 退出码非零时先报它：CLI 自己的 stderr 比「解析空输出失败」有用得多。
	if waitErr != nil {
		return nil, externalListCommandError(argv, waitErr, stderr.String())
	}
	if parseErr != nil {
		return nil, fmt.Errorf("解析 %s 输出失败: %w", externalArgvLabel(argv), parseErr)
	}
	return models, nil
}

// parseOpenCodeModelText 解析 `opencode models` 的逐行 "provider/model" 输出。
func parseOpenCodeModelText(output string) []ExternalAgentModel {
	models := make([]ExternalAgentModel, 0, 32)
	seen := make(map[string]struct{}, 32)
	for _, line := range strings.Split(output, "\n") {
		id := strings.TrimSpace(ansiPattern.ReplaceAllString(line, ""))
		// 只有带 provider 前缀的行才是模型；警告与空行直接跳过。
		if id == "" || !strings.Contains(id, "/") {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		models = append(models, ExternalAgentModel{ID: id, Label: id, Source: externalModelSourceCLI})
	}
	return models
}

// decodeCodexModelCatalog 流式解析 `codex debug models` 的 JSON catalog。
func decodeCodexModelCatalog(reader io.Reader) ([]ExternalAgentModel, error) {
	var catalog struct {
		Models []struct {
			Slug        string `json:"slug"`
			DisplayName string `json:"display_name"`
		} `json:"models"`
	}
	if err := json.NewDecoder(reader).Decode(&catalog); err != nil {
		return nil, err
	}
	models := make([]ExternalAgentModel, 0, len(catalog.Models))
	seen := make(map[string]struct{}, len(catalog.Models))
	for _, entry := range catalog.Models {
		id := strings.TrimSpace(entry.Slug)
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		label := strings.TrimSpace(entry.DisplayName)
		if label == "" {
			label = id
		}
		models = append(models, ExternalAgentModel{ID: id, Label: label, Source: externalModelSourceCLI})
	}
	return models, nil
}

// claudeSettings 只保留模型清单用得上的字段。
type claudeSettings struct {
	Model string            `json:"model"`
	Env   map[string]string `json:"env"`
}

func (s claudeSettings) baseURL() string {
	return strings.TrimSpace(s.Env["ANTHROPIC_BASE_URL"])
}

func (s claudeSettings) token() string {
	if token := strings.TrimSpace(s.Env["ANTHROPIC_AUTH_TOKEN"]); token != "" {
		return token
	}
	return strings.TrimSpace(s.Env["ANTHROPIC_API_KEY"])
}

// modelValues 返回 settings 里出现过的模型值：当前 model，以及各档位的默认模型。
// 这些值（例如 `opus[1m]`）通常是别名，网关清单里不会有。
func (s claudeSettings) modelValues() []string {
	values := []string{strings.TrimSpace(s.Model)}
	for _, name := range []string{
		"ANTHROPIC_MODEL",
		"ANTHROPIC_DEFAULT_OPUS_MODEL",
		"ANTHROPIC_DEFAULT_SONNET_MODEL",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL",
		"ANTHROPIC_DEFAULT_FABLE_MODEL",
	} {
		values = append(values, strings.TrimSpace(s.Env[name]))
	}
	return values
}

// claudeSettingsPath 是 Claude Code 自己的配置文件位置。
func claudeSettingsPath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude", "settings.json")
}

// readClaudeSettings 读取用户的 Claude Code 配置。读不到时返回 false——设置页
// 会退化成只列内置别名，而不是报错。
func readClaudeSettings(path string) (claudeSettings, bool) {
	path = strings.TrimSpace(path)
	if path == "" {
		path = claudeSettingsPath()
	}
	if path == "" {
		return claudeSettings{}, false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return claudeSettings{}, false
	}
	var settings claudeSettings
	if err := json.Unmarshal(data, &settings); err != nil {
		return claudeSettings{}, false
	}
	return settings, true
}

// listClaudeModels 组装 Claude Code 的候选模型：网关清单优先，其次是它自己配置
// 的当前值，最后是内置别名。
//
// Claude Code 没有列表子命令，但它自己就是用 CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY
// 从 ANTHROPIC_BASE_URL 的 /v1/models 发现模型的，这里走的是同一条路。
func listClaudeModels(ctx context.Context, options ExternalModelOptions, environment []string) (ExternalAgentModelList, error) {
	settings, hasSettings := readClaudeSettings(options.SettingsPath)
	result := ExternalAgentModelList{Kind: ExternalKindClaudeCode}
	baseURL, token := "", ""
	if hasSettings {
		baseURL, token = settings.baseURL(), settings.token()
	}
	// 配置文件是首选来源；环境变量兜底（CLI 也可能完全靠环境变量配置）。
	if baseURL == "" {
		baseURL = environmentValue(environment, "ANTHROPIC_BASE_URL")
	}
	if token == "" {
		if fromEnv := environmentValue(environment, "ANTHROPIC_AUTH_TOKEN"); fromEnv != "" {
			token = fromEnv
		} else {
			token = environmentValue(environment, "ANTHROPIC_API_KEY")
		}
	}
	models := make([]ExternalAgentModel, 0, 16)
	seen := make(map[string]struct{}, 16)
	appendModel := func(id, label, source string) {
		id = strings.TrimSpace(ansiPattern.ReplaceAllString(id, ""))
		if id == "" {
			return
		}
		if _, exists := seen[id]; exists {
			return
		}
		seen[id] = struct{}{}
		if strings.TrimSpace(label) == "" {
			label = id
		}
		models = append(models, ExternalAgentModel{ID: id, Label: label, Source: source})
	}
	if strings.TrimSpace(baseURL) == "" {
		result.Detail = "该 CLI 没有配置 ANTHROPIC_BASE_URL，无法读取网关模型清单；只列出当前配置与内置别名。"
	} else {
		gatewayModels, err := fetchGatewayModels(ctx, baseURL, token)
		if err != nil {
			result.Detail = "未能从网关读取模型清单，只列出当前配置与内置别名：" + err.Error()
		} else {
			result.Source = externalModelSourceGateway
			for _, model := range gatewayModels {
				appendModel(model.ID, model.Label, externalModelSourceGateway)
			}
		}
	}
	if hasSettings {
		for _, value := range settings.modelValues() {
			appendModel(value, "", externalModelSourceSettings)
		}
	}
	for _, alias := range claudeModelAliases {
		appendModel(alias, "", externalModelSourceBuiltin)
	}
	if result.Source == "" {
		result.Source = externalModelSourceBuiltin
	}
	result.Models = models
	if len(models) == 0 {
		return ExternalAgentModelList{}, errors.New("没有可用的模型候选")
	}
	return result, nil
}

// gatewayModelsEndpoint 把 ANTHROPIC_BASE_URL 拼成模型清单地址。base 已经以 /v1
// 结尾时不再重复拼一层，本机实测两种写法都有人用。
func gatewayModelsEndpoint(baseURL string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(trimmed, "/v1") {
		return trimmed + "/models"
	}
	return trimmed + "/v1/models"
}

// fetchGatewayModels 读取网关的模型清单。先按 Anthropic 的习惯发 x-api-key，遇到
// 401/403 再按 OpenAI 的习惯回退到 Bearer。token 只进请求头，绝不进返回结构与错误。
func fetchGatewayModels(ctx context.Context, baseURL, token string) ([]ExternalAgentModel, error) {
	endpoint := gatewayModelsEndpoint(baseURL)
	client := &http.Client{Timeout: externalModelTimeout}
	request := func(authorization bool) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Accept", "application/json")
		if authorization {
			req.Header.Set("Authorization", "Bearer "+token)
		} else {
			req.Header.Set("anthropic-version", "2023-06-01")
			if token != "" {
				req.Header.Set("x-api-key", token)
			}
		}
		return client.Do(req)
	}
	response, err := request(false)
	if err != nil {
		return nil, fmt.Errorf("请求 %s 失败: %w", endpoint, err)
	}
	if (response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden) && token != "" {
		_ = response.Body.Close()
		if response, err = request(true); err != nil {
			return nil, fmt.Errorf("请求 %s 失败: %w", endpoint, err)
		}
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("网关 %s 返回 HTTP %d", endpoint, response.StatusCode)
	}
	var payload struct {
		Data []struct {
			ID          string `json:"id"`
			DisplayName string `json:"display_name"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, externalModelOutputLimit)).Decode(&payload); err != nil {
		return nil, fmt.Errorf("解析网关 %s 的模型清单失败: %w", endpoint, err)
	}
	models := make([]ExternalAgentModel, 0, len(payload.Data))
	for _, entry := range payload.Data {
		id := strings.TrimSpace(entry.ID)
		if id == "" {
			continue
		}
		label := strings.TrimSpace(entry.DisplayName)
		if label == "" {
			label = id
		}
		models = append(models, ExternalAgentModel{ID: id, Label: label, Source: externalModelSourceGateway})
	}
	if len(models) == 0 {
		return nil, fmt.Errorf("网关 %s 没有返回任何模型", endpoint)
	}
	return models, nil
}

// environmentValue 读一份 "KEY=VALUE" 环境列表里的值。
func environmentValue(environment []string, name string) string {
	for _, entry := range environment {
		key, value, found := strings.Cut(entry, "=")
		if found && strings.EqualFold(key, name) {
			return value
		}
	}
	return ""
}

// boundedBuffer 收集命令输出，超过上限后只丢弃多余部分。一个跑飞的 CLI 不能把
// 内存吃满，而列表命令的有用输出永远在前几 KB。
type boundedBuffer struct {
	buffer    bytes.Buffer
	limit     int
	truncated bool
}

func (b *boundedBuffer) Write(chunk []byte) (int, error) {
	if b.limit <= 0 {
		b.buffer.Write(chunk)
		return len(chunk), nil
	}
	remaining := b.limit - b.buffer.Len()
	if remaining <= 0 {
		if len(chunk) > 0 {
			b.truncated = true
		}
		return len(chunk), nil
	}
	if len(chunk) > remaining {
		b.truncated = true
		b.buffer.Write(chunk[:remaining])
		return len(chunk), nil
	}
	b.buffer.Write(chunk)
	return len(chunk), nil
}

func (b *boundedBuffer) String() string {
	return b.buffer.String()
}
