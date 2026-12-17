package config

import "testing"

func TestNormalizeAgentOperationPermissionNeverEscalates(t *testing.T) {
	cases := map[string]string{
		"":                   AIAgentOperationPermissionConfirm,
		"read-only":          AIAgentOperationPermissionReadOnly,
		"confirm":            AIAgentOperationPermissionConfirm,
		"full-access":        AIAgentOperationPermissionFullAccess,
		" full-access ":      AIAgentOperationPermissionFullAccess,
		"workspace-write":    AIAgentOperationPermissionConfirm,
		"danger-full-access": AIAgentOperationPermissionConfirm,
		"FULL-ACCESS":        AIAgentOperationPermissionConfirm,
	}
	for input, want := range cases {
		if got := NormalizeAgentOperationPermission(input); got != want {
			t.Errorf("NormalizeAgentOperationPermission(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestAIConfigNormalizeDefaultsAgentPermissionToConfirm(t *testing.T) {
	var cfg AIConfig
	cfg.Normalize()
	if cfg.AgentPermissionMode != AIAgentOperationPermissionConfirm {
		t.Fatalf("permission = %q, want %q", cfg.AgentPermissionMode, AIAgentOperationPermissionConfirm)
	}
}
