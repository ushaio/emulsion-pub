package mcp

// extensions 场景的动态工具目录测试。
//
// 这条场景与前三条的唯一结构差异是「目录不在本地」：应用给什么就是什么，给不出来就退化
// 成 catalog.json 里的两条 Skill 工具。两个分支都要守住，否则用户装了 MCP server 时
// 模型看不到工具（目录没取到），或者应用没起来时整条能力面消失（没有退路）。

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestExtensionsSceneFallsBackToStaticTools(t *testing.T) {
	scene := extensionsMCPScene(nil)
	tools := scene.tools()
	if len(tools) != 2 {
		t.Fatalf("静态目录应有 2 条 Skill 工具，实际 %d 条", len(tools))
	}
	if tools[0].Name != ExtensionsMCPListAgentSkills || tools[1].Name != ExtensionsMCPReadAgentSkill {
		t.Fatalf("静态目录的工具名不对: %v, %v", tools[0].Name, tools[1].Name)
	}
	if scene.toolListPath != ExtensionsMCPToolListPath {
		t.Fatalf("toolListPath = %q，want %q", scene.toolListPath, ExtensionsMCPToolListPath)
	}
}

func TestExtensionsSceneUsesApplicationToolList(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != ExtensionsMCPToolListPath {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer secret-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"tools": []map[string]any{
				{"name": "list_agent_skills", "description": "list", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{}}},
				{"name": "mcp_srv1_search_notes", "description": "srv1: search", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"query": map[string]any{"type": "string"}}}},
			},
		})
	}))
	defer server.Close()

	client := NewExtensionsMCPHTTPClient(server.URL, "secret-token", "mastra")
	scene := extensionsMCPScene(client)
	tools := scene.tools()
	if len(tools) != 2 {
		t.Fatalf("应拿到应用给的 2 条工具，实际 %d 条", len(tools))
	}
	if tools[1].Name != "mcp_srv1_search_notes" {
		t.Fatalf("第二条工具名 = %q", tools[1].Name)
	}
	var schema map[string]any
	if err := json.Unmarshal(tools[1].InputSchema, &schema); err != nil {
		t.Fatalf("schema 不是合法 JSON: %v", err)
	}
	if schema["type"] != "object" {
		t.Fatalf("schema 顶层 type = %v", schema["type"])
	}
}

func TestExtensionsToolListFallsBackWhenApplicationUnreachable(t *testing.T) {
	// 监听起来再立刻关掉：端口有了，但请求必然失败。
	server := httptest.NewServer(http.NotFoundHandler())
	url := server.URL
	server.Close()

	client := NewExtensionsMCPHTTPClient(url, "t", "mastra")
	if tools := extensionsMCPScene(client).tools(); len(tools) != 2 {
		t.Fatalf("应用不可达时应退化到静态 2 条，实际 %d 条", len(tools))
	}
}

func TestExtensionsToolListIsCached(t *testing.T) {
	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_ = json.NewEncoder(w).Encode(map[string]any{
			"tools": []map[string]any{{"name": "list_agent_skills", "description": "list"}},
		})
	}))
	defer server.Close()

	client := NewExtensionsMCPHTTPClient(server.URL, "t", "mastra")
	for i := 0; i < 3; i++ {
		if tools := client.dynamicToolList(); len(tools) != 1 {
			t.Fatalf("第 %d 次取目录拿到 %d 条", i+1, len(tools))
		}
	}
	if hits != 1 {
		t.Fatalf("30s 缓存内应只请求一次，实际 %d 次", hits)
	}
	// 缓存过期后要重新取：直接把时间戳推到 TTL 之外，避免测试真的等 30 秒。
	client.cacheMu.Lock()
	client.cachedAt = time.Now().Add(-2 * extensionsMCPListCacheTTL)
	client.cacheMu.Unlock()
	_ = client.dynamicToolList()
	if hits != 2 {
		t.Fatalf("缓存过期后应重新请求，实际 %d 次", hits)
	}
}
