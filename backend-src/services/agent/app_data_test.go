package agent

import (
	"context"
	"path/filepath"
	"testing"

	"mo-gallery-desktop/services/agent_runtime"
	"mo-gallery-desktop/services/mcp"
)

func TestMCPServersExplicitlyCarryApplicationDataRoot(t *testing.T) {
	root := filepath.Join(t.TempDir(), "自定义 资料")
	t.Setenv("EMULSION_DATA_DIR", root)
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, nil, func() string { return "" })
	env := map[string]string{"BRIDGE_TOKEN": "keep"}
	for _, fixture := range []struct {
		name string
		set  func(agent_runtime.ExternalMCPServer)
	}{{"desktop", service.SetDesktopMCPServer}, {"zine", service.SetZineMCPBridge}, {"editor", service.SetEditorMCPServer}, {mcp.ExtensionsMCPServerName, service.SetExtensionsMCPServer}} {
		server := editorServerFixture(fixture.name)
		server.Env = env
		fixture.set(server)
	}
	for _, backend := range []string{"external", "mastra"} {
		servers := service.externalMCPServers(context.Background(), backend)
		if len(servers) != 4 {
			t.Fatalf("got %d bridges", len(servers))
		}
		for _, server := range servers {
			if server.Env["EMULSION_DATA_DIR"] != root || server.Env["BRIDGE_TOKEN"] != "keep" {
				t.Errorf("%s/%s explicit environment = %v", backend, server.Name, server.Env)
			}
		}
	}
	if len(env) != 1 {
		t.Fatalf("shared bridge environment mutated: %v", env)
	}
}
