package agent_extensions

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestListBuiltinSkillsValid(t *testing.T) {
	descriptors, err := ListBuiltinSkills()
	if err != nil {
		t.Fatalf("ListBuiltinSkills 失败: %v", err)
	}
	if len(descriptors) == 0 {
		t.Fatal("内置 Skill 清单为空")
	}
	for _, descriptor := range descriptors {
		if descriptor.ID == "" || descriptor.ID != slugID(descriptor.ID) {
			t.Errorf("内置 Skill 目录名不是合法 slug: %q", descriptor.ID)
		}
		if descriptor.Name == "" {
			t.Errorf("%s 缺少 name", descriptor.ID)
		}
		if strings.ContainsAny(descriptor.Name, " :") {
			t.Errorf("%s 的 name 含冒号或空格，会导致 slug/解析异常: %q", descriptor.ID, descriptor.Name)
		}
		if descriptor.Description == "" {
			t.Errorf("%s 缺少 description", descriptor.ID)
		}
		if strings.Contains(descriptor.Description, "\n") {
			t.Errorf("%s 的 description 不是单行", descriptor.ID)
		}
		// 「介绍」栏靠 README.md，内置套件必须每套都带一份，否则详情页会退化成空态。
		if strings.TrimSpace(readBuiltinSkillReadme(descriptor.ID)) == "" {
			t.Errorf("%s 缺少 embed 内的 README.md", descriptor.ID)
		}
	}
}

func TestInstallBuiltinSkills(t *testing.T) {
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("NewManager 失败: %v", err)
	}
	installed, err := manager.InstallBuiltinSkills()
	if err != nil {
		t.Fatalf("InstallBuiltinSkills 失败: %v", err)
	}
	expected, _ := ListBuiltinSkills()
	if len(installed) != len(expected) {
		t.Fatalf("安装数量 %d != 内置数量 %d", len(installed), len(expected))
	}
	for _, skill := range installed {
		if skill.SourceType != SourceTypeBuiltin {
			t.Errorf("%s 的 SourceType = %q，期望 %q", skill.ID, skill.SourceType, SourceTypeBuiltin)
		}
		if skill.ValidationStatus != "valid" {
			t.Errorf("%s 校验状态异常: %q", skill.ID, skill.ValidationStatus)
		}
		content, readErr := manager.ReadSkill(skill.ID)
		if readErr != nil {
			t.Fatalf("读取 %s 失败: %v", skill.ID, readErr)
		}
		if strings.TrimSpace(content.Instructions) == "" {
			t.Errorf("%s 的正文为空", skill.ID)
		}
		if strings.TrimSpace(content.Readme) == "" {
			t.Errorf("%s 安装后读不到 README.md", skill.ID)
		}
	}

	// 幂等：再装一次不应产生重复条目。
	if _, err := manager.InstallBuiltinSkills(); err != nil {
		t.Fatalf("二次安装失败: %v", err)
	}
	if got := len(manager.ListSkills()); got != len(expected) {
		t.Fatalf("二次安装后技能数 %d，期望 %d（重复）", got, len(expected))
	}

	catalog, err := manager.BuiltinSkillCatalog()
	if err != nil {
		t.Fatalf("BuiltinSkillCatalog 失败: %v", err)
	}
	for _, descriptor := range catalog {
		if !descriptor.Installed {
			t.Errorf("%s 安装后仍标记为未安装", descriptor.ID)
		}
	}
}

// TestReadSkillReadmeFallsBackToEmbedded 覆盖升级场景：早先安装的内置 Skill 目录里
// 没有 README.md（README 是随版本补的），ReadSkill 应回落到嵌入二进制里的同名文件，
// 而不是让详情页的「介绍」栏空着、逼用户重装整套内置 Skill。
func TestReadSkillReadmeFallsBackToEmbedded(t *testing.T) {
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("NewManager 失败: %v", err)
	}
	installed, err := manager.InstallBuiltinSkills()
	if err != nil {
		t.Fatalf("InstallBuiltinSkills 失败: %v", err)
	}
	if len(installed) == 0 {
		t.Fatal("内置 Skill 清单为空")
	}
	target := installed[0]
	if err := os.Remove(filepath.Join(target.InstallPath, "README.md")); err != nil {
		t.Fatalf("删除安装目录中的 README.md 失败: %v", err)
	}

	content, err := manager.ReadSkill(target.ID)
	if err != nil {
		t.Fatalf("ReadSkill 失败: %v", err)
	}
	expected := readBuiltinSkillReadme(target.ID)
	if strings.TrimSpace(expected) == "" {
		t.Fatalf("%s 在 embed 中缺少 README.md，测试前提不成立", target.ID)
	}
	if content.Readme != expected {
		t.Fatalf("磁盘缺 README 时未回落到嵌入内容（读完 %d 字节，期望 %d 字节）", len(content.Readme), len(expected))
	}
}
