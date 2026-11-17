package agent_runtime

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const dshVersion = "0.2.0-rc.2"
const dshEntry = "node_modules/@deepseek-ai/dsh/lib/bin.js"

// DefaultDSHProfile 是每轮写入临时 home 的 Desktop 自有 profile 名。随包的
// headless profile 是安装方持有的固定两层组合，无法携带用户在设置里选的
// bundle，因此每一轮都改用这里生成的同名 profile，而不是 --profile headless。
const DefaultDSHProfile = "mo-gallery"

// dshBaseBundles 是每轮都挂载的两层：共享核心与 one-shot 无 host 界面。
var dshBaseBundles = []string{"@deepseek-ai/dsh-base", "@deepseek-ai/dsh-headless"}

// dshProfilePatchFiles 是 profile 目录自带的空 patch 层。profile 组合由
// package.json 的 bundle 列表决定，provider 覆盖仍走 --patch。
var dshProfilePatchFiles = []string{"cordis.yml", "cordis.patch.yml"}

// dshMCPClientPlugin 是 DSH 挂载外部 MCP server 的插件包名。随包 runtime 已经
// 带上它（dsh 应用包声明了这条依赖），profile 用一条 insert 挂载即可。
const dshMCPClientPlugin = "@deepseek-ai/dsh-mcp-client"

type DSHOptions struct {
	Root           string
	WorkspaceRoot  string
	NodePath       string
	Home           string
	PatchPath      string
	APIKey         string
	PermissionMode string
	// Profile 是每轮写入 Home 的 profile 名，为空时用 DefaultDSHProfile。
	Profile string
	// Bundles 是追加在随包 base + headless 之后的可选 bundle（插件包名）。
	Bundles []string
	// MCPServers 是本轮挂给 DSH 的桌面能力（文章 / 影集 / 编辑器）。headless
	// 子进程看不到渲染层里的项目与撤销栈，这些能力只能经 MCP 交出去；某份桥
	// 没登记时直接跳过，目标没打开则由对应工具回报可读原因。
	MCPServers []ExternalMCPServer
}

type dshRuntime struct {
	options  DSHOptions
	mu       sync.Mutex
	started  bool
	closed   bool
	sessions map[string]context.CancelFunc
}

func NewDSHRuntime(options DSHOptions) Runtime {
	return &dshRuntime{options: options, sessions: make(map[string]context.CancelFunc)}
}

func (r *dshRuntime) Start(ctx context.Context) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return errors.New("DSH runtime 已关闭")
	}
	if err := r.ensureRoot(ctx); err != nil {
		return err
	}
	if _, err := r.bundledCommand(); err != nil {
		return err
	}
	if err := r.writeProfile(); err != nil {
		return err
	}
	r.started = true
	return nil
}

// ensureRoot 处理"安装包只带单文件载荷、还没解开"的情况：Root 里没有清单就
// 走一次载荷解压（进程内单飞，启动钩子的后台预热通常已经跑完）。已经解开的
// 安装目录树与开发流程的 Root 都直接命中清单，不做任何拷贝。
func (r *dshRuntime) ensureRoot(ctx context.Context) error {
	if r.options.Root != "" {
		if _, err := os.Stat(filepath.Join(r.options.Root, "runtime-manifest.json")); err == nil {
			return nil
		}
	}
	root, err := EnsureDSHPayloadOnce(ctx, "", false)
	if err != nil {
		return err
	}
	if root != "" {
		r.options.Root = root
	}
	return nil
}

// dshProfileName resolves the profile the runtime boots, failing closed on an
// empty or path-shaped name instead of writing outside the turn home.
func (r *dshRuntime) dshProfileName() (string, error) {
	name := strings.TrimSpace(r.options.Profile)
	if name == "" {
		name = DefaultDSHProfile
	}
	if !validDSHProfileName(name) {
		return "", fmt.Errorf("DSH profile 名称无效: %q", name)
	}
	return name, nil
}

func validDSHProfileName(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	for _, character := range name {
		allowed := character == '-' || character == '_' || character == '.'
		alphanumeric := (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9')
		if !allowed && !alphanumeric {
			return false
		}
	}
	return true
}

// dshProfileBundles returns the mounted layers: the shipped base+headless pair
// followed by configured extras, in order, with duplicates dropped.
func (r *dshRuntime) dshProfileBundles() []string {
	sources := make([]string, 0, len(dshBaseBundles)+len(r.options.Bundles))
	sources = append(sources, dshBaseBundles...)
	sources = append(sources, r.options.Bundles...)
	bundles := make([]string, 0, len(sources))
	seen := make(map[string]struct{}, len(sources))
	for _, bundle := range sources {
		bundle = strings.TrimSpace(bundle)
		if bundle == "" {
			continue
		}
		if _, exists := seen[bundle]; exists {
			continue
		}
		seen[bundle] = struct{}{}
		bundles = append(bundles, bundle)
	}
	return bundles
}

// writeProfile materializes the Desktop-owned profile inside the turn home.
// DSH resolves the declared bundles from the bundled installation, so the
// profile only needs the bundle declaration; the patch layer carries the
// per-turn MCP mounts (empty when no bridge is registered).
func (r *dshRuntime) writeProfile() error {
	name, err := r.dshProfileName()
	if err != nil {
		return err
	}
	if strings.TrimSpace(r.options.Home) == "" {
		return errors.New("DSH home 未设置")
	}
	manifest, err := json.MarshalIndent(map[string]any{
		"name":    "dsh-profile-" + name,
		"private": true,
		"dsh": map[string]any{
			"profile": map[string]any{"bundles": r.dshProfileBundles()},
		},
	}, "", "  ")
	if err != nil {
		return fmt.Errorf("生成 DSH profile 失败: %w", err)
	}
	directory := filepath.Join(r.options.Home, "profiles", name)
	if err := os.MkdirAll(directory, 0700); err != nil {
		return fmt.Errorf("创建 DSH profile 目录失败: %w", err)
	}
	if err := os.WriteFile(filepath.Join(directory, "package.json"), append(manifest, '\n'), 0600); err != nil {
		return fmt.Errorf("写入 DSH profile 失败: %w", err)
	}
	for _, file := range dshProfilePatchFiles {
		content := []byte("[]\n")
		// 只有 profile 级 patch 携带能力挂载；cordis.yml 保持空层。
		if file == "cordis.patch.yml" {
			content = dshProfilePatch(r.options.MCPServers)
		}
		if err := os.WriteFile(filepath.Join(directory, file), content, 0600); err != nil {
			return fmt.Errorf("写入 DSH profile 失败: %w", err)
		}
	}
	return nil
}

// dshProfilePatch 生成 profile 的 patch 层：每个可用的桌面 MCP server 一条。
// 没有可用项时返回合法的空列表，profile 仍能正常启动。
//
// 必须写成一条 `insert`：profile 的所有 patch 层是叠加在**空根**上的，只有
// insert 会把行加进这棵树；形如 `- id: mcp-desktop` 的非 insert 补丁找不到目标
// 行，会被 loader 警告后跳过。取值一律单引号包裹，避免 Windows 路径里的反斜杠
// 被当成转义；控制字符改用 JSON 双引号形式。
func dshProfilePatch(servers []ExternalMCPServer) []byte {
	usable := usableExternalMCPServers(servers)
	var rows strings.Builder
	for _, server := range usable {
		name := strings.TrimSpace(server.Name)
		if !validDSHServerName(name) {
			continue
		}
		fmt.Fprintf(&rows, "- id: mcp-%s\n  name: '%s'\n  config:\n    serverName: %s\n    transport: stdio\n    command: %s\n",
			name, dshMCPClientPlugin, name, yamlScalar(server.Command))
		if len(server.Args) > 0 {
			rows.WriteString("    args:\n")
			for _, arg := range server.Args {
				fmt.Fprintf(&rows, "      - %s\n", yamlScalar(arg))
			}
		}
		if len(server.Env) > 0 {
			keys := make([]string, 0, len(server.Env))
			for key := range server.Env {
				keys = append(keys, key)
			}
			sortStrings(keys)
			rows.WriteString("    env:\n")
			for _, key := range keys {
				fmt.Fprintf(&rows, "      %s: %s\n", yamlKey(key), yamlScalar(server.Env[key]))
			}
		}
	}
	if rows.Len() == 0 {
		return []byte("[]\n")
	}
	var patch strings.Builder
	patch.WriteString("- insert:\n")
	for _, line := range strings.Split(strings.TrimSuffix(rows.String(), "\n"), "\n") {
		patch.WriteString("    ")
		patch.WriteString(line)
		patch.WriteString("\n")
	}
	return []byte(patch.String())
}

// validDSHServerName 对齐 dsh-mcp-client 对 serverName 的限制：1–32 位字母、
// 数字、下划线或连字符。不合规的项宁可跳过，也不写进会让插件拒载的配置。
func validDSHServerName(name string) bool {
	if len(name) < 1 || len(name) > 32 {
		return false
	}
	for _, character := range name {
		allowed := character == '-' || character == '_'
		alphanumeric := (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9')
		if !allowed && !alphanumeric {
			return false
		}
	}
	return true
}

// yamlKey 让普通环境变量名保持裸键（读起来更接近手写配置），其余仍走转义。
func yamlKey(value string) string {
	if value == "" {
		return "''"
	}
	for _, character := range value {
		plain := character == '_' || character == '-' || character == '.'
		alphanumeric := (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9')
		if !plain && !alphanumeric {
			return yamlScalar(value)
		}
	}
	return value
}

func yamlScalar(value string) string {
	if strings.IndexFunc(value, func(character rune) bool {
		return character < 0x20 || character == 0x7f
	}) >= 0 {
		if quoted, err := json.Marshal(value); err == nil {
			return string(quoted)
		}
	}
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}

func (r *dshRuntime) NewSession(_ context.Context, _ SessionOptions) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.started || r.closed {
		return "", errors.New("DSH runtime 未启动")
	}
	return randomID("session")
}

func (r *dshRuntime) Prompt(ctx context.Context, sessionID, text string) (<-chan Event, error) {
	if sessionID == "" || strings.TrimSpace(text) == "" {
		return nil, errors.New("DSH session/task 不能为空")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.started || r.closed {
		return nil, errors.New("DSH runtime 未启动")
	}
	if _, exists := r.sessions[sessionID]; exists {
		return nil, errors.New("DSH session 正在运行")
	}
	command, args, dir, err := r.commandSpec()
	if err != nil {
		return nil, err
	}
	processCtx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(processCtx, command, args...)
	cmd.Dir, cmd.Env = dir, r.environment(dir)
	cmd.Stdin = strings.NewReader(text)
	cmd.WaitDelay = 2 * time.Second
	configureDSHProcess(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		_ = stdout.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		_ = stdout.Close()
		_ = stderr.Close()
		return nil, fmt.Errorf("启动 DSH runtime 失败: %w", err)
	}
	r.sessions[sessionID] = cancel
	events := make(chan Event, 16)
	go func() {
		defer close(events)
		defer cancel()
		defer func() { r.mu.Lock(); delete(r.sessions, sessionID); r.mu.Unlock() }()
		diagnostics := make(chan string, 1)
		go func() {
			data, _ := io.ReadAll(io.LimitReader(stderr, 16*1024))
			_, _ = io.Copy(io.Discard, stderr)
			diagnostics <- strings.TrimSpace(string(data))
		}()
		emit := func(event Event) bool {
			select {
			case events <- event:
				return true
			case <-processCtx.Done():
				return false
			}
		}
		finalSeen, streamErr := readDSHEvents(stdout, emit)
		if streamErr != nil {
			cancel()
		}
		waitErr := cmd.Wait()
		detail := <-diagnostics
		emitFinal := func(event Event) {
			select {
			case events <- event:
			case <-processCtx.Done():
			}
		}
		if ctx.Err() != nil {
			return
		}
		if streamErr != nil {
			emitFinal(Event{Kind: EventError, Error: streamErr.Error()})
			return
		}
		if waitErr != nil {
			message := fmt.Sprintf("DSH runtime 退出失败: %v", waitErr)
			if detail != "" && r.options.APIKey != "" {
				detail = strings.ReplaceAll(detail, r.options.APIKey, "[redacted]")
			}
			if detail != "" {
				message += ": " + detail
			}
			emitFinal(Event{Kind: EventError, Error: message})
			return
		}
		if !finalSeen {
			emit(Event{Kind: EventError, Error: "DSH stream 缺少最终回答"})
			return
		}
		emit(Event{Kind: EventStop, StopReason: "completed"})
	}()
	return events, nil
}

func (r *dshRuntime) RespondPermission(_ context.Context, _ string, _ string) error {
	return errors.New("DSH headless backend 不支持权限升级")
}

func (r *dshRuntime) Cancel(_ context.Context, sessionID string) error {
	r.mu.Lock()
	cancel := r.sessions[sessionID]
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

func (r *dshRuntime) Close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	for _, cancel := range r.sessions {
		cancel()
	}
	return nil
}

func (r *dshRuntime) commandSpec() (string, []string, string, error) {
	node, err := r.bundledCommand()
	if err != nil {
		return "", nil, "", err
	}
	entry, err := filepath.Abs(filepath.Join(r.options.Root, filepath.FromSlash(dshEntry)))
	if err != nil {
		return "", nil, "", err
	}
	profile, err := r.dshProfileName()
	if err != nil {
		return "", nil, "", err
	}
	args := []string{entry, "--profile", profile}
	if r.options.PatchPath != "" {
		args = append(args, "--patch", r.options.PatchPath)
	}
	args = append(args, "--json")
	return node, args, r.options.WorkspaceRoot, nil
}

func (r *dshRuntime) bundledCommand() (string, error) {
	if r.options.Root == "" {
		return "", errors.New("未找到随包 DSH runtime；请重新安装桌面端")
	}
	if r.options.NodePath == "" {
		return "", errors.New("DSH 共用的受校验 Node runtime 不可用")
	}
	if err := validateRegularFile(r.options.NodePath, "DSH Node runtime"); err != nil {
		return "", err
	}
	manifestBytes, err := os.ReadFile(filepath.Join(r.options.Root, "runtime-manifest.json"))
	if err != nil {
		return "", fmt.Errorf("DSH runtime 清单不可用: %w", err)
	}
	var manifest struct {
		Version  string `json:"version"`
		Platform string `json:"platform"`
		Entry    string `json:"entry"`
		SHA256   string `json:"sha256"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return "", errors.New("DSH runtime 清单无效")
	}
	if manifest.Version != dshVersion || manifest.Platform != dshPlatformKey() || manifest.Entry != dshEntry {
		return "", errors.New("DSH runtime 版本或平台不匹配")
	}
	entry := filepath.Join(r.options.Root, filepath.FromSlash(dshEntry))
	if err := validateRegularFile(entry, "DSH CLI entry"); err != nil {
		return "", err
	}
	content, err := os.ReadFile(entry)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(content)
	if hex.EncodeToString(digest[:]) != manifest.SHA256 {
		return "", errors.New("DSH CLI entry 校验失败")
	}
	return r.options.NodePath, nil
}

func (r *dshRuntime) environment(workspaceRoot string) []string {
	env := agentEnvironment(workspaceRoot)
	return append(env, "DSH_HOME="+r.options.Home, "DSH_PERMISSION_MODE="+PermissionWorkspaceWrite, "MO_GALLERY_DSH_KEY="+r.options.APIKey, "NODE_OPTIONS=", "NODE_PATH=")
}

type dshWireEvent struct {
	Type    string          `json:"type"`
	Text    string          `json:"text"`
	Phase   string          `json:"phase"`
	Reason  json.RawMessage `json:"reason"`
	Message string          `json:"message"`
	Usage   *dshWireUsage   `json:"usage"`
}

type dshWireUsage struct {
	InputTokens     int64 `json:"inputTokens"`
	OutputTokens    int64 `json:"outputTokens"`
	ReasoningTokens int64 `json:"reasoningTokens"`
	CacheReadTokens int64 `json:"cacheReadTokens"`
	TotalTokens     int64 `json:"totalTokens"`
}

func readDSHEvents(reader io.Reader, emit func(Event) bool) (bool, error) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), 16*1024*1024)
	finalSeen := false
	total := Usage{}
	for scanner.Scan() {
		if strings.TrimSpace(scanner.Text()) == "" {
			continue
		}
		event, ok, err := decodeDSHEvent(scanner.Bytes())
		if err != nil {
			return finalSeen, err
		}
		if !ok {
			continue
		}
		if event.Kind == EventMessageFinal {
			finalSeen = true
		}
		if event.Kind == EventUsage {
			total.InputTokens += event.Usage.InputTokens
			total.OutputTokens += event.Usage.OutputTokens
			total.ReasoningTokens += event.Usage.ReasoningTokens
			total.CacheReadTokens += event.Usage.CacheReadTokens
			total.Used += event.Usage.Used
			used := total
			event.Usage = &used
		}
		if event.Kind == EventError {
			return finalSeen, errors.New(event.Error)
		}
		if !emit(event) {
			return finalSeen, context.Canceled
		}
	}
	if err := scanner.Err(); err != nil {
		return finalSeen, fmt.Errorf("读取 DSH 输出失败: %w", err)
	}
	return finalSeen, nil
}

func decodeDSHEvent(raw []byte) (Event, bool, error) {
	var wire dshWireEvent
	if err := json.Unmarshal(raw, &wire); err != nil {
		return Event{}, false, fmt.Errorf("DSH 输出不是有效 JSON: %w", err)
	}
	switch wire.Type {
	case "text":
		return Event{Kind: EventMessageChunk, Text: wire.Text}, wire.Text != "", nil
	case "thinking":
		return Event{Kind: EventThoughtChunk, Text: wire.Text}, wire.Text != "", nil
	case "final":
		return Event{Kind: EventMessageFinal, Text: wire.Text}, true, nil
	case "error":
		message := wire.Message
		if message == "" {
			message = "DSH runtime 返回未知错误"
		}
		return Event{Kind: EventError, Error: message}, true, nil
	case "status":
		if wire.Phase == "turn_end" {
			var reason struct {
				Kind  string `json:"kind"`
				Error struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal(wire.Reason, &reason); err != nil {
				if err := json.Unmarshal(wire.Reason, &reason.Kind); err != nil {
					return Event{}, false, errors.New("DSH turn 结束原因无效")
				}
			}
			if reason.Kind != "completed" {
				message := "DSH turn 未完成: " + reason.Kind
				if reason.Error.Message != "" {
					message += ": " + reason.Error.Message
				}
				return Event{Kind: EventError, Error: message}, true, nil
			}
		}
		if wire.Phase != "step_end" {
			return Event{}, false, nil
		}
		fallthrough
	case "usage":
		if wire.Usage == nil {
			return Event{}, false, nil
		}
		used := wire.Usage.TotalTokens
		if used == 0 {
			used = wire.Usage.InputTokens + wire.Usage.OutputTokens
		}
		return Event{Kind: EventUsage, Usage: &Usage{Used: used, InputTokens: wire.Usage.InputTokens, OutputTokens: wire.Usage.OutputTokens, ReasoningTokens: wire.Usage.ReasoningTokens, CacheReadTokens: wire.Usage.CacheReadTokens}}, true, nil
	}
	return Event{}, false, nil
}

func randomID(prefix string) (string, error) {
	bytes := make([]byte, 16)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return prefix + "-" + hex.EncodeToString(bytes), nil
}

func validateRegularFile(path, label string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("%s 不可用: %w", label, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s 不是普通文件", label)
	}
	return nil
}
