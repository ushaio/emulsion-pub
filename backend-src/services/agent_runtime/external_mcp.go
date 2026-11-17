package agent_runtime

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// ExternalMCPServer 是桌面交给某个外部 CLI 的 MCP 服务定义。协议本身在外面
// （见 services/mcp/zine_mcp.go）；这里只负责把它翻译成各家 CLI 认的配置形式。
//
// 为什么需要它：外部 CLI 只能读它自己的 cwd 与它自己的工具。编辑器里的东西
// （zine 项目、授权、撤销栈）不在磁盘上，所以场景能力必须通过 MCP 交出去，
// 而不是靠改文件或写死流程。
type ExternalMCPServer struct {
	// Name 是暴露给该 CLI 的 server 名。
	Name string
	// Command 是可执行文件绝对路径（通常是应用自身）。
	Command string
	// Args 是启动该 server 的参数（例如 --zine-mcp）。
	Args []string
	// Env 是传给该 server 进程的环境变量（用于把它指回运行中的应用）。
	Env map[string]string
	// Tools 是允许该 CLI 直接调用的工具名。Claude Code 需要逐条授权，
	// 否则非交互模式下 MCP 工具会因缺少授权而失败。
	Tools []string
}

// prepareExternalMCP 按预设生成额外的启动参数，并返回一个在子进程结束后调用的
// 清理函数。返回错误时调用方必须放弃这一轮：拿不到 MCP 的场景不该静默降级成
// 「Agent 只能用嘴说」。
func prepareExternalMCP(options ExternalOptions) ([]string, func(), error) {
	servers := usableExternalMCPServers(options.MCPServers)
	if len(servers) == 0 {
		return nil, func() {}, nil
	}
	switch strings.TrimSpace(options.Kind) {
	case ExternalKindClaudeCode:
		return prepareClaudeMCPConfig(servers)
	case ExternalKindCodex:
		return prepareCodexMCPArgs(servers)
	case ExternalKindOpenCode:
		return prepareOpenCodeMCPConfig(options, servers)
	default:
		return nil, func() {}, fmt.Errorf("未知的外部 Agent 预设: %q", options.Kind)
	}
}

func usableExternalMCPServers(servers []ExternalMCPServer) []ExternalMCPServer {
	usable := make([]ExternalMCPServer, 0, len(servers))
	for _, server := range servers {
		if strings.TrimSpace(server.Name) == "" || strings.TrimSpace(server.Command) == "" {
			continue
		}
		usable = append(usable, server)
	}
	return usable
}

// prepareClaudeMCPConfig 用 --mcp-config 指向一个临时 JSON 文件，并把该 server 的
// 工具逐条加进 --allowedTools：非交互（-p）模式下没有交互授权，未授权的 MCP 工具
// 会直接失败。
//
// 注意 --allowedTools 是可变参数 flag：每一段都必须写成 `--flag=value` 的形式，
// 否则后面的 prompt 会被当成它的取值吃掉。
func prepareClaudeMCPConfig(servers []ExternalMCPServer) ([]string, func(), error) {
	serversJSON := make(map[string]any, len(servers))
	for _, server := range servers {
		entry := map[string]any{"command": server.Command}
		if len(server.Args) > 0 {
			entry["args"] = server.Args
		}
		if len(server.Env) > 0 {
			entry["env"] = server.Env
		}
		serversJSON[server.Name] = entry
	}
	payload, err := json.Marshal(map[string]any{"mcpServers": serversJSON})
	if err != nil {
		return nil, func() {}, err
	}
	file, err := os.CreateTemp("", "emulsion-mcp-*.json")
	if err != nil {
		return nil, func() {}, fmt.Errorf("写入 MCP 配置失败: %w", err)
	}
	path := file.Name()
	cleanup := func() { _ = os.Remove(path) }
	if _, err := file.Write(payload); err != nil {
		_ = file.Close()
		cleanup()
		return nil, func() {}, fmt.Errorf("写入 MCP 配置失败: %w", err)
	}
	if err := file.Close(); err != nil {
		cleanup()
		return nil, func() {}, fmt.Errorf("写入 MCP 配置失败: %w", err)
	}

	args := []string{"--mcp-config=" + path, "--strict-mcp-config"}
	for _, server := range servers {
		allowed := server.Tools
		if len(allowed) == 0 {
			// 没给名单就按 server 前缀授权（Claude Code 支持 mcp__<server>）。
			args = append(args, "--allowedTools=mcp__"+server.Name)
			continue
		}
		for _, name := range allowed {
			args = append(args, "--allowedTools=mcp__"+server.Name+"__"+name)
		}
	}
	return args, cleanup, nil
}

// prepareCodexMCPArgs 用 -c 覆盖配置项，不落任何文件。取值按 TOML 解析，
// 因此数组与表都要写成 TOML 字面量。
func prepareCodexMCPArgs(servers []ExternalMCPServer) ([]string, func(), error) {
	args := []string{}
	for _, server := range servers {
		prefix := "mcp_servers." + server.Name + "."
		args = append(args, "-c", prefix+"command="+tomlString(server.Command))
		if len(server.Args) > 0 {
			quoted := make([]string, 0, len(server.Args))
			for _, arg := range server.Args {
				quoted = append(quoted, tomlString(arg))
			}
			args = append(args, "-c", prefix+"args=["+strings.Join(quoted, ",")+"]")
		}
		if len(server.Env) > 0 {
			keys := make([]string, 0, len(server.Env))
			for key := range server.Env {
				keys = append(keys, key)
			}
			sortStrings(keys)
			entries := make([]string, 0, len(keys))
			for _, key := range keys {
				entries = append(entries, tomlString(key)+"="+tomlString(server.Env[key]))
			}
			args = append(args, "-c", prefix+"env={"+strings.Join(entries, ",")+"}")
		}
	}
	return args, func() {}, nil
}

// prepareOpenCodeMCPConfig 把 opencode 的工程配置写进这一轮的沙箱目录（也就是它的
// cwd）。opencode 没有命令行级的 MCP 覆盖项，工程配置是唯一不动用户全局配置的办法。
func prepareOpenCodeMCPConfig(options ExternalOptions, servers []ExternalMCPServer) ([]string, func(), error) {
	if strings.TrimSpace(options.WorkspaceRoot) == "" {
		return nil, func() {}, errors.New("opencode 需要工作目录才能写入 MCP 配置")
	}
	mcp := make(map[string]any, len(servers))
	for _, server := range servers {
		command := append([]string{server.Command}, server.Args...)
		entry := map[string]any{"type": "local", "command": command, "enabled": true}
		if len(server.Env) > 0 {
			entry["environment"] = server.Env
		}
		mcp[server.Name] = entry
	}
	payload, err := json.MarshalIndent(map[string]any{
		"$schema": "https://opencode.ai/config.json",
		"mcp":     mcp,
	}, "", "  ")
	if err != nil {
		return nil, func() {}, err
	}
	path := filepath.Join(options.WorkspaceRoot, "opencode.json")
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		return nil, func() {}, fmt.Errorf("写入 opencode MCP 配置失败: %w", err)
	}
	// 配置留在沙箱目录里（下一轮覆盖），不删：opencode 可能在子进程启动后
	// 才重新读取它。
	return nil, func() {}, nil
}

// tomlString 把字符串写成 TOML 基本字符串。Go 的 strconv.Quote 与 TOML 基本字符串
// 的转义规则一致（\" \\ \n \r \t \uXXXX），因此直接复用；只有 \x 形式（TOML 不支持）
// 需要绕开——它只可能出现在控制字符与无效 UTF-8 里，路径与 token 都不会有。
func tomlString(value string) string {
	quoted := strconv.Quote(value)
	if !strings.Contains(quoted, `\x`) {
		return quoted
	}
	fallback, err := json.Marshal(value)
	if err != nil {
		return quoted
	}
	return string(fallback)
}

func sortStrings(values []string) {
	for index := 1; index < len(values); index += 1 {
		for cursor := index; cursor > 0 && values[cursor] < values[cursor-1]; cursor -= 1 {
			values[cursor], values[cursor-1] = values[cursor-1], values[cursor]
		}
	}
}
