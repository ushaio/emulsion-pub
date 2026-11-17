//go:build live_github

package agent_extensions

// 手动跑的真实网络测试（默认不参与 go test）：验证「下载 → 解压 → 识别 → 落盘」整条链路。
//   go test -tags live_github ./agent_extensions -run TestLiveGitHub -v
// 依赖 GitHub 可达；跑完即删，不进常规测试集。

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLiveGitHubSkillImportSubPath(t *testing.T) {
	configDir := t.TempDir()
	manager, err := NewManager(configDir)
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}

	source := "https://github.com/anthropics/skills/tree/main/skills/frontend-design"
	imported, err := manager.ImportSkillsFromURL(source)
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if len(imported) != 1 {
		t.Fatalf("imported = %d, want 1", len(imported))
	}

	skill := imported[0]
	if skill.Name == "" || skill.Description == "" {
		t.Fatalf("skill metadata empty: %+v", skill)
	}
	if skill.SourcePath != source {
		t.Fatalf("sourcePath = %q, want %q", skill.SourcePath, source)
	}
	if _, err := os.Stat(filepath.Join(skill.InstallPath, "SKILL.md")); err != nil {
		t.Fatalf("SKILL.md not installed: %v", err)
	}
	// 第三方 Skill 的脚本必须默认关闭：导入即等于「允许运行」是最危险的一种默认值。
	if skill.ScriptExecutionEnabled {
		t.Fatal("script execution should be disabled by default")
	}
	if strings.TrimSpace(skill.ContentHash) == "" {
		t.Fatal("content hash is empty")
	}

	// 再导入一次：同一内容应当复用同一条记录，而不是堆出第二个。
	again, err := manager.ImportSkillsFromURL(source)
	if err != nil {
		t.Fatalf("re-import: %v", err)
	}
	if len(again) != 1 || again[0].ID != skill.ID {
		t.Fatalf("re-import created a different skill: %+v", again)
	}
	if total := len(manager.ListSkills()); total != 1 {
		t.Fatalf("skills after re-import = %d, want 1", total)
	}
}

func TestLiveGitHubSkillImportMissingPath(t *testing.T) {
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	_, err = manager.ImportSkillsFromURL("https://github.com/anthropics/skills/tree/main/skills/definitely-not-here")
	if err == nil || !strings.Contains(err.Error(), "没有 SKILL.md") {
		t.Fatalf("err = %v", err)
	}
}
