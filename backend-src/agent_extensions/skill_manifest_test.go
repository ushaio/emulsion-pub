package agent_extensions

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSkillManifestRejectsInvalidContracts(t *testing.T) {
	for _, input := range []string{
		`null`, `{}`, `{"schemaVersion":2,"requiredTools":[]}`,
		`{"schemaVersion":1}`, `{"schemaVersion":1,"requiredTools":null}`,
		`{"schemaVersion":1,"requiredTools":[42]}`,
		`{"schemaVersion":1,"requiredTools":["photos_context","photos_context"]}`,
		`{"schemaVersion":1,"requiredTools":[" photos_context"]}`,
		`{"schemaVersion":1,"requiredTools":[],"grantsPermission":true}`,
		`{"schemaVersion":1,"requiredTools":[],"requiredRuntime":"unknown"}`,
		`{"schemaVersion":1,"requiredTools":[]} {}`,
	} {
		t.Run(input, func(t *testing.T) {
			if _, err := parseSkillManifest([]byte(input)); err == nil {
				t.Fatal("invalid contract was accepted")
			}
		})
	}
}

func TestSkillManifestImportAndRead(t *testing.T) {
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "SKILL.md"), []byte("---\nname: contract-fixture\ndescription: Fixture\n---\nInspect the actual image."), 0o644); err != nil {
		t.Fatal(err)
	}
	manifestPath := filepath.Join(root, skillManifestFilename)
	if err := os.WriteFile(manifestPath, []byte(`{"schemaVersion":2,"requiredTools":[]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.ImportSkill(root); err == nil || len(manager.ListSkills()) != 0 {
		t.Fatalf("bad manifest imported: err=%v skills=%v", err, manager.ListSkills())
	}
	if err := os.WriteFile(manifestPath, []byte(`{"schemaVersion":1,"requiredTools":["photos_context"]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	skill, err := manager.ImportSkill(root)
	if err != nil {
		t.Fatal(err)
	}
	resource, err := manager.ReadSkillResource(skill.ID, "SKILL.md")
	if err != nil || resource.Manifest == nil || len(resource.Manifest.RequiredTools) != 1 {
		t.Fatalf("read lost contract: resource=%+v err=%v", resource, err)
	}
	if err := ValidateSkillTools(resource, map[string]bool{}); err == nil || !strings.Contains(err.Error(), "photos_context") {
		t.Fatalf("missing dependency was not explained: %v", err)
	}
	if err := ValidateSkillTools(resource, map[string]bool{"photos_context": true}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skill.InstallPath, skillManifestFilename), []byte(`{`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.ReadSkillResource(skill.ID, "SKILL.md"); err == nil {
		t.Fatal("changed invalid manifest was ignored")
	}
}

func TestSkillWithoutManifestAndBuiltinRequirement(t *testing.T) {
	root := t.TempDir()
	manifest, err := readInstalledSkillManifest(Skill{InstallPath: root, SourceType: SourceTypeSkill})
	if err != nil || manifest != nil {
		t.Fatalf("standard instruction package rejected: %v", err)
	}
	if _, err := readInstalledSkillManifest(Skill{Name: "photo-critique", InstallPath: root, SourceType: SourceTypeBuiltin}); err == nil || !strings.Contains(err.Error(), "更新专家与技能") {
		t.Fatalf("missing builtin contract did not require explicit update: %v", err)
	}
}

func TestSkillUpdatePreservesUserSettings(t *testing.T) {
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	filename := filepath.Join(root, "SKILL.md")
	content := "---\nname: update-fixture\ndescription: Fixture\n---\nVersion one."
	if err := os.WriteFile(filename, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	skill, err := manager.ImportSkill(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := manager.SetSkillEnabled(skill.ID, false); err != nil {
		t.Fatal(err)
	}
	if err := manager.SetSkillScriptExecution(skill.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := manager.SetSkillType(skill.ID, SkillTypeAIImage); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filename, []byte(content+"\nVersion two."), 0o644); err != nil {
		t.Fatal(err)
	}
	updated, err := manager.ImportSkill(root)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Enabled || !updated.ScriptExecutionEnabled || updated.SkillType != SkillTypeAIImage || updated.ContentHash == skill.ContentHash {
		t.Fatalf("update lost user settings or retained old content: %+v", updated)
	}
}
