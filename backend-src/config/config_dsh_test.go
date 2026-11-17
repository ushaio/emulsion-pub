package config

import (
	"encoding/json"
	"testing"
)

func TestAIConfigNormalizeLegacyAgentDefaultsBuiltin(t *testing.T) {
	var cfg AIConfig
	if err := json.Unmarshal([]byte(`{"agents":[{"id":"legacy","name":"Legacy","enabled":true,"primary_model":"openai:model"}]}`), &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Normalize()
	if cfg.Agents[0].Backend != AIAgentBackendBuiltin {
		t.Fatalf("legacy backend = %q, want %q", cfg.Agents[0].Backend, AIAgentBackendBuiltin)
	}
	if cfg.DSHWorkspaceRoot != "" {
		t.Fatalf("unexpected legacy workspace root: %q", cfg.DSHWorkspaceRoot)
	}
}

func TestAIConfigNormalizeDSHWorkspaceRoot(t *testing.T) {
	cfg := AIConfig{DSHWorkspaceRoot: "  C:/photos  ", Agents: []AIAgentProfile{{ID: "dsh", Backend: AIAgentBackendDSH}}}
	cfg.Normalize()
	if cfg.DSHWorkspaceRoot != "C:/photos" {
		t.Fatalf("workspace root = %q", cfg.DSHWorkspaceRoot)
	}
}

func TestAIConfigNormalizeDSHProfileBundles(t *testing.T) {
	cfg := AIConfig{DSHProfileBundles: []string{
		"  dsh-free-search  ", "dsh-free-search", "", "@scope/pkg", "@Scope/Bad Name", "not a package", "../escape",
	}}
	cfg.Normalize()
	want := []string{"dsh-free-search", "@scope/pkg"}
	if len(cfg.DSHProfileBundles) != len(want) {
		t.Fatalf("bundles = %#v, want %#v", cfg.DSHProfileBundles, want)
	}
	for index, bundle := range want {
		if cfg.DSHProfileBundles[index] != bundle {
			t.Fatalf("bundles = %#v, want %#v", cfg.DSHProfileBundles, want)
		}
	}
}

func TestAIConfigNormalizeDSHProfileBundlesFromJSON(t *testing.T) {
	var cfg AIConfig
	if err := json.Unmarshal([]byte(`{"dsh_profile_bundles":["dsh-free-search"]}`), &cfg); err != nil {
		t.Fatal(err)
	}
	cfg.Normalize()
	if len(cfg.DSHProfileBundles) != 1 || cfg.DSHProfileBundles[0] != "dsh-free-search" {
		t.Fatalf("bundles = %#v", cfg.DSHProfileBundles)
	}
}
