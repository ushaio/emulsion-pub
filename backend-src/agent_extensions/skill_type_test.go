package agent_extensions

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// writeSkillSource 造一个最小的 Skill 源目录：SKILL.md 只带 name / description 两个元数据。
func writeSkillSource(t *testing.T, name string) string {
	t.Helper()
	dir := t.TempDir()
	content := "---\nname: " + name + "\ndescription: 用于验证 Skill 用途类型的测试模板\n---\n\nPLACE: [optional]\n"
	if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(content), 0644); err != nil {
		t.Fatalf("写入 SKILL.md 失败: %v", err)
	}
	return dir
}

func newTestManager(t *testing.T) (*Manager, string) {
	t.Helper()
	configDir := t.TempDir()
	manager, err := NewManager(configDir)
	if err != nil {
		t.Fatalf("NewManager 失败: %v", err)
	}
	return manager, configDir
}

func assertSingleSkillType(t *testing.T, snapshot AgentExtensionSnapshot, want string) {
	t.Helper()
	if len(snapshot.Skills) != 1 {
		t.Fatalf("Skills 数量 = %d，期望 1", len(snapshot.Skills))
	}
	if got := snapshot.Skills[0].SkillType; got != want {
		t.Fatalf("Skill 用途类型 = %q，期望 %q", got, want)
	}
}

func TestSkillTypeDefaultsAndPersists(t *testing.T) {
	manager, configDir := newTestManager(t)
	skill, err := manager.ImportSkill(writeSkillSource(t, "skill-type-template"))
	if err != nil {
		t.Fatalf("ImportSkill 失败: %v", err)
	}
	if skill.SkillType != SkillTypeDefault {
		t.Fatalf("新导入的 Skill 用途类型 = %q，期望 %q", skill.SkillType, SkillTypeDefault)
	}

	if err := manager.SetSkillType(skill.ID, SkillTypeAIImage); err != nil {
		t.Fatalf("SetSkillType 失败: %v", err)
	}
	assertSingleSkillType(t, manager.Snapshot(), SkillTypeAIImage)

	reopened, err := NewManager(configDir)
	if err != nil {
		t.Fatalf("重新打开 Manager 失败: %v", err)
	}
	assertSingleSkillType(t, reopened.Snapshot(), SkillTypeAIImage)

	if err := reopened.SetSkillType(skill.ID, "bogus"); err == nil {
		t.Fatal("未知的 Skill 类型应当被拒绝")
	}
	assertSingleSkillType(t, reopened.Snapshot(), SkillTypeAIImage)

	if err := reopened.SetSkillType("missing-skill", SkillTypeAIImage); err == nil {
		t.Fatal("不存在的 Skill 应当报错")
	}
}

// 0.8.9 之前写下的扩展清单没有 skillType 字段，重新载入时必须回落成默认，
// 而不是留下空串让前端把「默认」当成未知类型。
func TestSkillTypeNormalizesLegacySnapshot(t *testing.T) {
	manager, configDir := newTestManager(t)
	if _, err := manager.ImportSkill(writeSkillSource(t, "legacy-snapshot-template")); err != nil {
		t.Fatalf("ImportSkill 失败: %v", err)
	}

	path := filepath.Join(configDir, "config", "agent-extensions.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读取扩展清单失败: %v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("解析扩展清单失败: %v", err)
	}
	skills, ok := payload["skills"].([]any)
	if !ok || len(skills) != 1 {
		t.Fatalf("扩展清单里的 skills 结构不符合预期: %#v", payload["skills"])
	}
	entry, ok := skills[0].(map[string]any)
	if !ok {
		t.Fatalf("Skill 条目不是对象: %#v", skills[0])
	}
	if _, exists := entry["skillType"]; !exists {
		t.Fatal("扩展清单里应当写入 skillType 字段")
	}
	delete(entry, "skillType")
	legacy, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("序列化旧版清单失败: %v", err)
	}
	if err := os.WriteFile(path, legacy, 0644); err != nil {
		t.Fatalf("写回旧版清单失败: %v", err)
	}

	reopened, err := NewManager(configDir)
	if err != nil {
		t.Fatalf("重新打开 Manager 失败: %v", err)
	}
	assertSingleSkillType(t, reopened.Snapshot(), SkillTypeDefault)
}

// 同名重导入只刷新内容，不该把用户手工设的用途类型冲回默认。
func TestSkillTypeSurvivesReimport(t *testing.T) {
	manager, _ := newTestManager(t)
	source := writeSkillSource(t, "reimport-template")
	skill, err := manager.ImportSkill(source)
	if err != nil {
		t.Fatalf("ImportSkill 失败: %v", err)
	}
	if err := manager.SetSkillType(skill.ID, SkillTypeAIImage); err != nil {
		t.Fatalf("SetSkillType 失败: %v", err)
	}

	if _, err := manager.ImportSkill(source); err != nil {
		t.Fatalf("再次导入失败: %v", err)
	}
	assertSingleSkillType(t, manager.Snapshot(), SkillTypeAIImage)
}
