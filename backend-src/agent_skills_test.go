package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mo-gallery-desktop/agent_extensions"
	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/mcp"
)

func installPreparationFixture(t *testing.T, manager *agent_extensions.Manager, name string, required []string) agent_extensions.Skill {
	t.Helper()
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "SKILL.md"), []byte("---\nname: "+name+"\ndescription: Preparation fixture\n---\nRead then verify the result."), 0o644); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(agent_extensions.SkillManifest{SchemaVersion: 1, RequiredTools: required})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "skill.manifest.json"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	skill, err := manager.ImportSkill(root)
	if err != nil {
		t.Fatal(err)
	}
	return skill
}

func TestSkillRuntimeIdentityIsScopedToHostClient(t *testing.T) {
	manager, err := agent_extensions.NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	skill := installPreparationFixture(t, manager, "external-only", []string{})
	manifest := []byte(`{"schemaVersion":1,"requiredTools":[],"requiredRuntime":"external"}`)
	if err := os.WriteFile(filepath.Join(skill.InstallPath, "skill.manifest.json"), manifest, 0o644); err != nil {
		t.Fatal(err)
	}
	a := &App{AgentExtensions: manager}
	bridge := &extensionsMCPBridge{token: "test-runtime-scope"}
	server := httptest.NewServer(a.handleExtensionsMCPToolCall(bridge))
	defer server.Close()
	arguments, _ := json.Marshal(map[string]string{"skillId": skill.ID, "runtimeBackend": "external", "runtime": "external"})
	for _, backend := range []string{"mastra", "external", "mastra"} {
		client := mcp.NewExtensionsMCPHTTPClient(server.URL, bridge.token, backend)
		data, err := client.CallZineMCPTool(context.Background(), mcp.ExtensionsMCPReadAgentSkill, arguments)
		if err != nil {
			t.Fatal(err)
		}
		if backend == "external" {
			if !strings.Contains(string(data), "Read then verify the result.") {
				t.Fatalf("external client could not read required runtime Skill: %s", data)
			}
		} else if !strings.Contains(string(data), "需要 external 运行时") || strings.Contains(string(data), "Read then verify the result.") {
			t.Fatalf("mastra client escaped runtime constraint through tool arguments: %s", data)
		}
	}
	client := mcp.NewExtensionsMCPHTTPClient(server.URL, bridge.token, "")
	if _, err := client.CallZineMCPTool(context.Background(), mcp.ExtensionsMCPReadAgentSkill, arguments); err == nil || !strings.Contains(err.Error(), "400") {
		t.Fatalf("missing host runtime identity accepted: %v", err)
	}
}

func TestPrepareAgentSkillsChecksSearchConfiguration(t *testing.T) {
	manager, err := agent_extensions.NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	skill := installPreparationFixture(t, manager, "requires-search", []string{"web_search"})
	a := &App{AgentExtensions: manager, cfg: &config.Config{}, desktopMCP: &desktopMCPBridge{baseURL: "http://127.0.0.1:1", token: "fixture"}}
	for _, search := range []config.AISearchConfig{{}, {Provider: "tavily"}, {Provider: "searxng", BaseURL: "relative"}} {
		a.cfg.AI.Search = search
		if _, err := a.PrepareAgentSkills([]string{skill.ID}); err == nil || !strings.Contains(err.Error(), "web_search") {
			t.Fatalf("unconfigured search accepted: %v", err)
		}
	}
	a.cfg.AI.Search = config.AISearchConfig{Provider: "jina"}
	if _, err := a.PrepareAgentSkills([]string{skill.ID}); err != nil {
		t.Fatalf("configured keyless provider rejected: %v", err)
	}
}

func TestPrepareAgentSkillsRequiresAvailableTools(t *testing.T) {
	manager, err := agent_extensions.NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := &App{AgentExtensions: manager}
	plain := installPreparationFixture(t, manager, "plain-fixture", []string{})
	photo := installPreparationFixture(t, manager, "photo-fixture", []string{"photos_context"})
	if resources, err := a.PrepareAgentSkills([]string{plain.ID, photo.ID}); err == nil || resources != nil || !strings.Contains(err.Error(), "photos_context") {
		t.Fatalf("unavailable bridge yielded partial instructions: resources=%v err=%v", resources, err)
	}
	a.desktopMCP = &desktopMCPBridge{baseURL: "http://127.0.0.1:1", token: "fixture"}
	resources, err := a.PrepareAgentSkills([]string{photo.ID, plain.ID, photo.ID})
	if err != nil || len(resources) != 2 || resources[0].Skill.ID != photo.ID || resources[0].Manifest == nil {
		t.Fatalf("valid prepared instructions: resources=%v err=%v", resources, err)
	}
	if err := manager.SetSkillEnabled(photo.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.PrepareAgentSkills([]string{photo.ID}); err == nil || !strings.Contains(err.Error(), "停用") {
		t.Fatalf("disabled Skill accepted: %v", err)
	}
	if _, err := a.PrepareAgentSkills([]string{"missing"}); err == nil {
		t.Fatal("missing Skill accepted")
	}
	if _, err := a.PrepareAgentSkills([]string{" "}); err == nil {
		t.Fatal("blank Skill ID accepted")
	}
}

func TestReadAgentSkillMCPEnforcesManifest(t *testing.T) {
	manager, err := agent_extensions.NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	skill := installPreparationFixture(t, manager, "requires-unknown", []string{"not_an_existing_tool"})
	a := &App{AgentExtensions: manager}
	input, _ := json.Marshal(map[string]string{"skillId": skill.ID, "path": "SKILL.md"})
	if _, err := a.readAgentSkillPayload(input, "mastra"); err == nil || !strings.Contains(err.Error(), "not_an_existing_tool") {
		t.Fatalf("MCP read ignored tool contract: %v", err)
	}
}
