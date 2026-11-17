package agent_extensions

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 造一棵贴近真实 Skill 的目录：SKILL.md / SKILL_CN.md 在根，说明文档在 prompts/，
// 参考资料在 references/ —— create-myself 这类 Skill 就是这么摊的。
func newSkillFixture(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	write := func(relative, content string) {
		path := filepath.Join(root, filepath.FromSlash(relative))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", relative, err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatalf("write %s: %v", relative, err)
		}
	}
	write("SKILL.md", "# skill")
	write("SKILL_CN.md", "# 技能")
	write("prompts/intake.md", "intake")
	write("references/style.md", "style")
	write(".gitignore", "*.log")
	return root
}

func TestResolveSkillFileReadsRootFiles(t *testing.T) {
	root := newSkillFixture(t)

	target, relative, err := resolveSkillFile(root, "SKILL_CN.md")
	if err != nil {
		t.Fatalf("根目录文件应可读，却报错：%v", err)
	}
	if relative != "SKILL_CN.md" {
		t.Fatalf("relative = %q，期望 SKILL_CN.md", relative)
	}
	if target != filepath.Join(root, "SKILL_CN.md") {
		t.Fatalf("target = %q", target)
	}

	if _, _, err := resolveSkillFile(root, "prompts/intake.md"); err != nil {
		t.Fatalf("子目录文件应可读，却报错：%v", err)
	}
}

func TestResolveSkillFileFallsBackToReferences(t *testing.T) {
	root := newSkillFixture(t)

	// 老写法：只给文件名，实际落在 references/ 下。
	_, relative, err := resolveSkillFile(root, "style.md")
	if err != nil {
		t.Fatalf("references 回退失败：%v", err)
	}
	if relative != "references/style.md" {
		t.Fatalf("relative = %q，期望 references/style.md", relative)
	}

	// 显式写 references/ 前缀同样成立。
	if _, relative, err := resolveSkillFile(root, "references/style.md"); err != nil || relative != "references/style.md" {
		t.Fatalf("显式 references 路径失败：relative=%q err=%v", relative, err)
	}
}

func TestResolveSkillFileMissingListsReadableFiles(t *testing.T) {
	root := newSkillFixture(t)

	_, _, err := resolveSkillFile(root, "SKILL_JP.md")
	if err == nil {
		t.Fatal("不存在的文件应报错")
	}
	message := err.Error()
	if !strings.Contains(message, "SKILL_JP.md") {
		t.Fatalf("错误信息应点出请求的路径：%s", message)
	}
	// 关键：错误里要有可读清单，模型才能一次改对，而不是再猜一轮。
	for _, expected := range []string{"SKILL_CN.md", "prompts/intake.md", "references/style.md"} {
		if !strings.Contains(message, expected) {
			t.Fatalf("错误信息缺少可读文件 %s：%s", expected, message)
		}
	}
	if strings.Contains(message, ".gitignore") {
		t.Fatalf("隐藏文件不该出现在清单里：%s", message)
	}
}

func TestResolveSkillFileRejectsDirectoryAndTraversal(t *testing.T) {
	root := newSkillFixture(t)

	if _, _, err := resolveSkillFile(root, "prompts"); err == nil || !strings.Contains(err.Error(), "是目录") {
		t.Fatalf("目录应报「是目录」，实际 err=%v", err)
	}

	for _, escape := range []string{"../outside.md", "../../etc/passwd"} {
		if _, _, err := resolveSkillFile(root, escape); err == nil {
			t.Fatalf("%q 应被拒绝", escape)
		}
	}
}
