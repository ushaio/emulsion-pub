package agent_runtime

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func newProfileFixture(t *testing.T, options DSHOptions) *dshRuntime {
	t.Helper()
	options.Home = t.TempDir()
	return NewDSHRuntime(options).(*dshRuntime)
}

func readGeneratedProfileBundles(t *testing.T, backend *dshRuntime, profile string) []string {
	t.Helper()
	path := filepath.Join(backend.options.Home, "profiles", profile, "package.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read generated profile: %v", err)
	}
	var manifest struct {
		Name    string `json:"name"`
		Private bool   `json:"private"`
		DSH     struct {
			Profile struct {
				Bundles []string `json:"bundles"`
			} `json:"profile"`
		} `json:"dsh"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatalf("generated profile is not valid JSON: %v", err)
	}
	if manifest.Name != "dsh-profile-"+profile || !manifest.Private {
		t.Fatalf("generated profile identity = %#v", manifest)
	}
	return manifest.DSH.Profile.Bundles
}

func TestDSHRuntimeWriteProfileUsesShippedBundles(t *testing.T) {
	backend := newProfileFixture(t, DSHOptions{})
	if err := backend.writeProfile(); err != nil {
		t.Fatal(err)
	}
	bundles := readGeneratedProfileBundles(t, backend, DefaultDSHProfile)
	if !reflect.DeepEqual(bundles, dshBaseBundles) {
		t.Fatalf("bundles = %#v, want %#v", bundles, dshBaseBundles)
	}
	for _, file := range dshProfilePatchFiles {
		path := filepath.Join(backend.options.Home, "profiles", DefaultDSHProfile, file)
		data, err := os.ReadFile(path)
		if err != nil || strings.TrimSpace(string(data)) != "[]" {
			t.Fatalf("%s = %q, %v", file, data, err)
		}
	}
}

func TestDSHRuntimeWriteProfileAppendsConfiguredBundlesOnce(t *testing.T) {
	backend := newProfileFixture(t, DSHOptions{
		Bundles: []string{"dsh-free-search", "@deepseek-ai/dsh-base", "  dsh-free-search  ", "", "@deepseek-ai/dsh-headless"},
	})
	if err := backend.writeProfile(); err != nil {
		t.Fatal(err)
	}
	bundles := readGeneratedProfileBundles(t, backend, DefaultDSHProfile)
	want := []string{"@deepseek-ai/dsh-base", "@deepseek-ai/dsh-headless", "dsh-free-search"}
	if !reflect.DeepEqual(bundles, want) {
		t.Fatalf("bundles = %#v, want %#v", bundles, want)
	}
}

func TestDSHRuntimeWriteProfileRejectsUnsafeName(t *testing.T) {
	for _, name := range []string{"..", ".", "nested/name", `bad\name`, "with space"} {
		backend := newProfileFixture(t, DSHOptions{Profile: name})
		if err := backend.writeProfile(); err == nil {
			t.Fatalf("profile name %q was accepted", name)
		}
		if _, err := os.Stat(filepath.Join(backend.options.Home, "profiles")); !os.IsNotExist(err) {
			t.Fatalf("profile name %q wrote outside the turn home: %v", name, err)
		}
	}
}

func TestDSHRuntimeCommandSpecBootsGeneratedProfile(t *testing.T) {
	backend := newDSHProcessFixture(t, dshProcessFixture{})
	profile, err := backend.dshProfileName()
	if err != nil || profile != DefaultDSHProfile {
		t.Fatalf("profile = %q, %v", profile, err)
	}
	_, args, _, err := backend.commandSpec()
	if err != nil {
		t.Fatal(err)
	}
	if len(args) < 4 || args[1] != "--profile" || args[2] != DefaultDSHProfile || args[len(args)-1] != "--json" {
		t.Fatalf("command args = %#v", args)
	}
}

func readGeneratedPatch(t *testing.T, backend *dshRuntime, file string) string {
	t.Helper()
	path := filepath.Join(backend.options.Home, "profiles", DefaultDSHProfile, file)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", file, err)
	}
	return string(data)
}

// 登记了桥以后，每份能力都以 dsh-mcp-client 的 stdio 条目挂进 profile；路径与
// 参数保持原样（Windows 反斜杠不能被当成转义），env 按 key 排序输出。
func TestDSHRuntimeWriteProfileMountsEveryMCPServer(t *testing.T) {
	backend := newProfileFixture(t, DSHOptions{MCPServers: []ExternalMCPServer{
		{
			Name:    "desktop",
			Command: `C:\Program Files\Emulsion\emulsion.exe`,
			Args:    []string{"--desktop-mcp"},
			Env:     map[string]string{"EMULSION_MCP_TOKEN": "a'b", "EMULSION_MCP_URL": "http://127.0.0.1:1/mcp"},
		},
		{Name: "zine", Command: "/usr/bin/emulsion", Args: []string{"--zine-mcp"}},
		{Name: "editor", Command: "/usr/bin/emulsion", Args: []string{"--editor-mcp"}},
	}})
	if err := backend.writeProfile(); err != nil {
		t.Fatal(err)
	}
	patch := readGeneratedPatch(t, backend, "cordis.patch.yml")
	for _, want := range []string{
		"- insert:",
		"    - id: mcp-desktop\n      name: '@deepseek-ai/dsh-mcp-client'",
		"        serverName: desktop\n        transport: stdio",
		"        command: 'C:\\Program Files\\Emulsion\\emulsion.exe'",
		"          - '--desktop-mcp'",
		"          EMULSION_MCP_TOKEN: 'a''b'",
		"          EMULSION_MCP_URL: 'http://127.0.0.1:1/mcp'",
		"        serverName: zine",
		"        serverName: editor",
	} {
		if !strings.Contains(patch, want) {
			t.Fatalf("patch missing %q:\n%s", want, patch)
		}
	}
	if got := strings.Count(patch, "name: '@deepseek-ai/dsh-mcp-client'"); got != 3 {
		t.Fatalf("mounted %d servers, want 3:\n%s", got, patch)
	}
	// cordis.yml 仍是空层，不重复挂载。
	if got := readGeneratedPatch(t, backend, "cordis.yml"); strings.TrimSpace(got) != "[]" {
		t.Fatalf("cordis.yml = %q, want an empty list", got)
	}
}

// 桥没登记（Name/Command 为空）或名称不合规时整条跳过：宁可这一轮没有该能力，
// 也不写一条会让插件拒载的配置。
func TestDSHRuntimeWriteProfileSkipsUnusableMCPServers(t *testing.T) {
	backend := newProfileFixture(t, DSHOptions{MCPServers: []ExternalMCPServer{
		{Name: "desktop"},
		{Command: "/usr/bin/emulsion"},
		{Name: "bad name", Command: "/usr/bin/emulsion"},
		{Name: strings.Repeat("x", 33), Command: "/usr/bin/emulsion"},
	}})
	if err := backend.writeProfile(); err != nil {
		t.Fatal(err)
	}
	if got := readGeneratedPatch(t, backend, "cordis.patch.yml"); strings.TrimSpace(got) != "[]" {
		t.Fatalf("patch = %q, want an empty list", got)
	}
}
