package config

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestAISceneBindingsRoundTripAndCopy(t *testing.T) {
	original := AIConfig{
		SceneModels: map[string]string{"asset_tags": "studio:vision", "asset_description": "removed:old"},
		Prompts:     map[string]string{"asset_tags": "只输出标签"},
	}
	data, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	var decoded AIConfig
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	clone := decoded.NormalizedCopy()
	if clone.SceneModels["asset_tags"] != "studio:vision" || clone.SceneModels["asset_description"] != "removed:old" {
		t.Fatalf("scene references were changed: %v", clone.SceneModels)
	}
	clone.SceneModels["asset_tags"] = "other:vision"
	if decoded.SceneModels["asset_tags"] != "studio:vision" {
		t.Fatal("copy shares scene map with saved config")
	}
	if clone.Prompts["asset_tags"] != "只输出标签" {
		t.Fatal("scene prompts were lost")
	}
}

func TestAISceneBindingsSaveAndReload(t *testing.T) {
	root := t.TempDir()
	t.Setenv("EMULSION_DATA_DIR", root)
	filename := filepath.Join(root, "config.json")
	cfg, err := Load(filename)
	if err != nil {
		t.Fatal(err)
	}
	cfg.AI.SceneModels = map[string]string{"asset_tags": "studio:vision", "editor_polish": "writer:text"}
	cfg.AI.Prompts = map[string]string{"asset_tags": "只输出标签"}
	if err := cfg.Save(""); err != nil {
		t.Fatal(err)
	}
	loaded, err := Load(filename)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.AI.SceneModels["asset_tags"] != "studio:vision" || loaded.AI.SceneModels["editor_polish"] != "writer:text" || loaded.AI.Prompts["asset_tags"] != "只输出标签" {
		t.Fatal("scene configuration did not survive save and reload")
	}
	loaded.UI.Language = "en"
	if err := loaded.Save(""); err != nil {
		t.Fatal(err)
	}
	loaded, err = Load(filename)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.AI.SceneModels["asset_tags"] != "studio:vision" {
		t.Fatal("unrelated settings save lost scene model")
	}
}
