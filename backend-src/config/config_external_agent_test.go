package config

import (
	"encoding/json"
	"testing"
)

func TestNormalizeAgentBackendWhitelist(t *testing.T) {
	cases := map[string]string{
		"":        AIAgentBackendBuiltin,
		"  ":      AIAgentBackendBuiltin,
		"bogus":   AIAgentBackendBuiltin,
		"BUILTIN": AIAgentBackendBuiltin,
		"builtin": AIAgentBackendBuiltin,
		// dsh 自 0.8.13 起随包恢复，历史配置重新可用。
		"dsh":         AIAgentBackendDSH,
		" dsh ":       AIAgentBackendDSH,
		"DSH":         AIAgentBackendBuiltin,
		"external":    AIAgentBackendExternal,
		" external  ": AIAgentBackendExternal,
		// mastra 与 dsh 同一条规则：只认小写精确匹配，大小写写错回到 builtin。
		"mastra":   AIAgentBackendMastra,
		" mastra ": AIAgentBackendMastra,
		"MASTRA":   AIAgentBackendBuiltin,
		"Mastra":   AIAgentBackendBuiltin,
	}
	for input, want := range cases {
		if got := NormalizeAgentBackend(input); got != want {
			t.Errorf("NormalizeAgentBackend(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestExternalAgentPermissionModesAreGradedExceptOpenCode(t *testing.T) {
	graded := []string{AIAgentPermissionReadOnly, AIAgentPermissionWorkspaceWrite, AIAgentPermissionDangerFullAccess}
	for _, kind := range []string{AIAgentExternalKindClaudeCode, AIAgentExternalKindCodex, "", "unknown"} {
		modes := ExternalAgentPermissionModes(kind)
		if len(modes) != len(graded) {
			t.Fatalf("kind %q modes = %#v, want three graded modes", kind, modes)
		}
		for index, mode := range graded {
			if modes[index] != mode {
				t.Fatalf("kind %q modes = %#v, want %#v", kind, modes, graded)
			}
		}
	}
	modes := ExternalAgentPermissionModes(AIAgentExternalKindOpenCode)
	if len(modes) != 2 {
		t.Fatalf("opencode modes = %#v, want two modes", modes)
	}
	for _, mode := range modes {
		if mode == AIAgentPermissionReadOnly {
			t.Fatalf("opencode modes = %#v, must not offer read-only", modes)
		}
	}
}

func TestNormalizeExternalPermissionModeNeverEscalates(t *testing.T) {
	cases := []struct {
		kind string
		mode string
		want string
	}{
		{AIAgentExternalKindClaudeCode, "", AIAgentPermissionWorkspaceWrite},
		{AIAgentExternalKindClaudeCode, "bogus", AIAgentPermissionWorkspaceWrite},
		{AIAgentExternalKindClaudeCode, "read-only", AIAgentPermissionReadOnly},
		{AIAgentExternalKindClaudeCode, AIAgentPermissionDangerFullAccess, AIAgentPermissionDangerFullAccess},
		{AIAgentExternalKindCodex, "  workspace-write ", AIAgentPermissionWorkspaceWrite},
		// opencode 没有 read-only：必须夹回 workspace-write，而不是升级成全权。
		{AIAgentExternalKindOpenCode, "read-only", AIAgentPermissionWorkspaceWrite},
		{AIAgentExternalKindOpenCode, AIAgentPermissionWorkspaceWrite, AIAgentPermissionWorkspaceWrite},
		{AIAgentExternalKindOpenCode, AIAgentPermissionDangerFullAccess, AIAgentPermissionDangerFullAccess},
	}
	for _, testCase := range cases {
		if got := NormalizeExternalPermissionMode(testCase.kind, testCase.mode); got != testCase.want {
			t.Errorf("NormalizeExternalPermissionMode(%q, %q) = %q, want %q", testCase.kind, testCase.mode, got, testCase.want)
		}
	}
}

func TestAIConfigNormalizeExternalAgent(t *testing.T) {
	cfg := AIConfig{Agents: []AIAgentProfile{{
		ID:                     " claude ",
		Name:                   "  ",
		Enabled:                true,
		Backend:                " external ",
		ExternalKind:           " claude-code ",
		ExternalExecutable:     " C:\\bin\\claude.exe ",
		ExternalExecutableArgs: []string{"  ", " --verbose  ", ""},
		ExternalModel:          " opus ",
		ExternalPermissionMode: " ",
	}}}
	cfg.Normalize()
	if len(cfg.Agents) != 1 {
		t.Fatalf("agents = %#v, want one", cfg.Agents)
	}
	agent := cfg.Agents[0]
	if agent.Backend != AIAgentBackendExternal {
		t.Fatalf("backend = %q, want %q", agent.Backend, AIAgentBackendExternal)
	}
	if agent.ID != "claude" || agent.Name != "claude" {
		t.Fatalf("id/name = %q/%q, want trimmed id and id fallback", agent.ID, agent.Name)
	}
	if agent.ExternalKind != AIAgentExternalKindClaudeCode {
		t.Fatalf("kind = %q", agent.ExternalKind)
	}
	if agent.ExternalExecutable != "C:\\bin\\claude.exe" {
		t.Fatalf("executable = %q", agent.ExternalExecutable)
	}
	if len(agent.ExternalExecutableArgs) != 1 || agent.ExternalExecutableArgs[0] != "--verbose" {
		t.Fatalf("args = %#v, want only the trimmed non-blank entry", agent.ExternalExecutableArgs)
	}
	if agent.ExternalModel != "opus" {
		t.Fatalf("model = %q", agent.ExternalModel)
	}
	if agent.ExternalPermissionMode != AIAgentPermissionWorkspaceWrite {
		t.Fatalf("permission = %q, want %q", agent.ExternalPermissionMode, AIAgentPermissionWorkspaceWrite)
	}
	if cfg.DefaultAgentID != "claude" {
		t.Fatalf("default agent = %q", cfg.DefaultAgentID)
	}
}

func TestAIConfigNormalizeExternalAgentDropsBlankArgs(t *testing.T) {
	cfg := AIConfig{Agents: []AIAgentProfile{{
		ID:                     "codex",
		Backend:                AIAgentBackendExternal,
		ExternalKind:           AIAgentExternalKindCodex,
		ExternalExecutable:     "C:\\node\\node.exe",
		ExternalExecutableArgs: []string{"", "   ", "\t"},
		ExternalPermissionMode: AIAgentPermissionDangerFullAccess,
	}}}
	cfg.Normalize()
	if cfg.Agents[0].ExternalExecutableArgs != nil {
		t.Fatalf("args = %#v, want nil when every entry is blank", cfg.Agents[0].ExternalExecutableArgs)
	}
	if cfg.Agents[0].ExternalPermissionMode != AIAgentPermissionDangerFullAccess {
		t.Fatalf("permission = %q", cfg.Agents[0].ExternalPermissionMode)
	}
}

func TestAIConfigNormalizeLegacyProfileWithoutExternalFields(t *testing.T) {
	var cfg AIConfig
	payload := `{"agents":[{"id":"legacy","name":"Legacy","enabled":true,"backend":"external","primary_model":"openai:model"}]}`
	if err := json.Unmarshal([]byte(payload), &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Normalize()
	agent := cfg.Agents[0]
	if agent.Backend != AIAgentBackendExternal {
		t.Fatalf("backend = %q", agent.Backend)
	}
	if agent.ExternalKind != "" || agent.ExternalExecutable != "" || agent.ExternalExecutableArgs != nil {
		t.Fatalf("external fields = %#v", agent)
	}
	if agent.ExternalPermissionMode != AIAgentPermissionWorkspaceWrite {
		t.Fatalf("permission = %q, want the safe default", agent.ExternalPermissionMode)
	}
}

func TestAIConfigNormalizeClampsPersistedOpenCodeReadOnly(t *testing.T) {
	var cfg AIConfig
	payload := `{"agents":[{"id":"oc","enabled":true,"backend":"external","external_kind":"opencode","external_executable":"C:\\bin\\opencode.exe","external_permission_mode":"read-only"}]}`
	if err := json.Unmarshal([]byte(payload), &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Normalize()
	if cfg.Agents[0].ExternalPermissionMode != AIAgentPermissionWorkspaceWrite {
		t.Fatalf("permission = %q, want %q", cfg.Agents[0].ExternalPermissionMode, AIAgentPermissionWorkspaceWrite)
	}
}
