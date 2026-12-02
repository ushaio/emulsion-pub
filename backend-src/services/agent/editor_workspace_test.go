package agent

import (
	"context"
	"slices"
	"testing"

	"mo-gallery-desktop/services/agent_runtime"
	"mo-gallery-desktop/services/mcp"
)

// editorServerFixture 是一份最小可用的 MCP 服务定义，只用于断言注入选择。
func editorServerFixture(name string) agent_runtime.ExternalMCPServer {
	return agent_runtime.ExternalMCPServer{Name: name, Command: "/usr/bin/emulsion", Args: []string{"--" + name + "-mcp"}}
}

func TestExtensionsRuntimeIdentityDoesNotMutateSharedBridge(t *testing.T) {
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, nil, func() string { return "" })
	server := editorServerFixture(mcp.ExtensionsMCPServerName)
	server.Env = map[string]string{"OTHER": "retained"}
	service.SetExtensionsMCPServer(server)
	mastra := service.externalMCPServers(context.Background(), "mastra")
	external := service.externalMCPServers(context.Background(), "external")
	if mastra[0].Env[mcp.ExtensionsMCPRuntimeEnv] != "mastra" || external[0].Env[mcp.ExtensionsMCPRuntimeEnv] != "external" {
		t.Fatalf("runtime identities leaked between clients: mastra=%v external=%v", mastra[0].Env, external[0].Env)
	}
	if _, exists := server.Env[mcp.ExtensionsMCPRuntimeEnv]; exists || mastra[0].Env["OTHER"] != "retained" {
		t.Fatalf("runtime injection changed shared bridge environment: %v", server.Env)
	}
}

// 能力面不再随场景收窄：无论对话从哪个入口发起，外部 Agent 都拿到全部三份目录。
// workspace 只决定子进程的工作目录（见 resolveExternalWorkspace），不决定能做什么；
// 目标没打开时由对应工具回一句可读的原因。
func TestExternalMCPServersInjectEveryCapabilityForEveryScope(t *testing.T) {
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, nil, func() string { return "" })
	service.SetZineMCPBridge(editorServerFixture("zine"))
	service.SetDesktopMCPServer(editorServerFixture("desktop"))
	service.SetEditorMCPServer(editorServerFixture("editor"))

	for _, scope := range []string{
		AgentWorkspaceLibrary,
		AgentWorkspaceArticle,
		AgentWorkspaceZine,
		AgentWorkspaceEditor,
		AgentWorkspaceAll,
		"",
		"unknown",
	} {
		servers := service.externalMCPServers(context.Background(), "external")
		want := []string{"desktop", "zine", "editor"}
		if got := names(servers); !slices.Equal(got, want) {
			t.Fatalf("scope %q = %v, want %v", scope, got, want)
		}
	}
}

// 桥没起来时（Name/Command 为空）该份直接跳过，不能把半份定义交给 CLI —— 那会让
// 子进程带着一个必然失败的 MCP server 启动。
func TestExternalMCPServersSkipUnregisteredBridges(t *testing.T) {
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, nil, func() string { return "" })
	service.SetDesktopMCPServer(editorServerFixture("desktop"))
	// zine / editor 桥未登记：仍能拿到 desktop，而不是整体为空。
	servers := service.externalMCPServers(context.Background(), "external")
	if len(servers) != 1 || servers[0].Name != "desktop" {
		t.Fatalf("only the desktop bridge registered = %v, want just desktop", names(servers))
	}
	// 全都没登记时返回 nil，而不是一个空 server。
	service.SetDesktopMCPServer(agent_runtime.ExternalMCPServer{})
	if servers := service.externalMCPServers(context.Background(), "external"); servers != nil {
		t.Fatalf("all bridges missing = %v, want nil", names(servers))
	}
}

// editor 场景的工作目录与 article 一致（文章工作区），拿不到才退到资源库。
func TestResolveExternalWorkspaceEditorUsesTheArticleWorkspace(t *testing.T) {
	articles := resolvedTempDir(t)
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return t.TempDir(), nil
	}, func() string { return articles })
	got, err := service.resolveExternalWorkspace(AgentWorkspaceEditor)
	if err != nil {
		t.Fatalf("resolveExternalWorkspace(editor) failed: %v", err)
	}
	if got != articles {
		t.Fatalf("editor scope workspace = %q, want the article workspace %q", got, articles)
	}
}

// editor 场景没有磁盘落点概念（编辑器实例在内存里），传了 target 也不该报错。
func TestResolveWorkspaceTargetIgnoresEditorTargets(t *testing.T) {
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, nil, func() string { return "" })
	got, err := service.resolveWorkspaceTarget(AgentWorkspaceEditor, "story_editor_1")
	if err != nil {
		t.Fatalf("resolveWorkspaceTarget(editor) failed: %v", err)
	}
	if got != "" {
		t.Fatalf("editor target resolved to %q, want empty", got)
	}
}

func names(servers []agent_runtime.ExternalMCPServer) []string {
	out := make([]string, 0, len(servers))
	for _, server := range servers {
		out = append(out, server.Name)
	}
	return out
}
