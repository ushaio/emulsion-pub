package agent_extensions

import (
	"strings"
	"testing"
)

// 地址解析是这条链路里唯一「怎么解释用户输入」的地方，也是最容易把
// `skills-old` 当成 `skills` 的地方，所以单测全压在解析与子路径过滤上；
// 下载与解压复用既有导入器，不在单测里伪造网络。

func TestParseGitHubSkillURL(t *testing.T) {
	cases := []struct {
		name       string
		input      string
		owner      string
		repo       string
		branch     string
		subPath    string
		archiveURL string
	}{
		{
			name:  "repo root",
			input: "https://github.com/ushaio/mo-gallery-plugin",
			owner: "ushaio", repo: "mo-gallery-plugin",
		},
		{
			name:  "no scheme",
			input: "github.com/ushaio/mo-gallery-plugin",
			owner: "ushaio", repo: "mo-gallery-plugin",
		},
		{
			name:  "git suffix is stripped",
			input: "https://github.com/ushaio/skills.git",
			owner: "ushaio", repo: "skills",
		},
		{
			name:  "tree with branch",
			input: "https://github.com/ushaio/skills/tree/main",
			owner: "ushaio", repo: "skills", branch: "main",
		},
		{
			name:  "tree with branch and sub path",
			input: "https://github.com/ushaio/skills/tree/dev/skills/image-editing",
			owner: "ushaio", repo: "skills", branch: "dev", subPath: "skills/image-editing",
		},
	}

	for _, item := range cases {
		t.Run(item.name, func(t *testing.T) {
			source, err := ParseGitHubSkillURL(item.input)
			if err != nil {
				t.Fatalf("parse: %v", err)
			}
			if source.Owner != item.owner || source.Repo != item.repo {
				t.Fatalf("owner/repo = %s/%s", source.Owner, source.Repo)
			}
			if source.Branch != item.branch {
				t.Fatalf("branch = %q, want %q", source.Branch, item.branch)
			}
			if source.SubPath != item.subPath {
				t.Fatalf("subPath = %q, want %q", source.SubPath, item.subPath)
			}
			if source.DisplayURL == "" {
				t.Fatal("display url is empty")
			}
			if !strings.Contains(source.DisplayURL, item.owner+"/"+item.repo) {
				t.Fatalf("display url = %q", source.DisplayURL)
			}
		})
	}
}

func TestParseGitHubSkillURLArchiveLinks(t *testing.T) {
	// 用户直接粘归档链接时要原样下载：仓库归档的地址形式太多，重构 URL 只会引入偏差。
	cases := []string{
		"https://github.com/ushaio/skills/archive/refs/heads/main.zip",
		"https://codeload.github.com/ushaio/skills/zip/refs/heads/main",
	}
	for _, input := range cases {
		t.Run(input, func(t *testing.T) {
			source, err := ParseGitHubSkillURL(input)
			if err != nil {
				t.Fatalf("parse: %v", err)
			}
			if source.ArchiveURL == "" {
				t.Fatal("archive url is empty")
			}
			if source.DisplayURL == "" {
				t.Fatal("display url is empty")
			}
		})
	}
}

func TestParseGitHubSkillURLRejects(t *testing.T) {
	cases := []struct {
		name  string
		input string
		want  string
	}{
		{name: "empty", input: "   ", want: "填写"},
		// 不是 GitHub 的「镜像站」不能放行：这条入口会下载并安装第三方指令。
		{name: "foreign host", input: "https://gitlab.com/owner/repo", want: "github.com"},
		{name: "lookalike host", input: "https://github.com.evil.example/owner/repo", want: "github.com"},
		{name: "missing repo", input: "https://github.com/owner", want: "仓库名"},
		{name: "invalid owner", input: "https://github.com/own$er/repo", want: "不支持的字符"},
		{name: "blob link", input: "https://github.com/owner/repo/blob/main/SKILL.md", want: "/tree/"},
		{name: "tree without branch", input: "https://github.com/owner/repo/tree", want: "分支名"},
		{name: "archive without zip", input: "https://github.com/owner/repo/archive/refs/heads/main", want: ".zip"},
		{name: "unknown form", input: "https://github.com/owner/repo/pulls", want: "无法识别"},
	}

	for _, item := range cases {
		t.Run(item.name, func(t *testing.T) {
			if _, err := ParseGitHubSkillURL(item.input); err == nil || !strings.Contains(err.Error(), item.want) {
				t.Fatalf("err = %v, want contains %q", err, item.want)
			}
		})
	}
}

func TestFilterSkillRootsBySubPath(t *testing.T) {
	roots := []string{
		"/tmp/skill-import-1/skills-main/alpha",
		"/tmp/skill-import-1/skills-main/skills/beta",
		"/tmp/skill-import-1/skills-main/skills-old/gamma",
		"/tmp/skill-import-1/skills-main/nested/skills/delta",
	}

	// 目录本身匹配
	if got := filterSkillRootsBySubPath(roots, "skills/beta"); len(got) != 1 || !strings.HasSuffix(got[0], "beta") {
		t.Fatalf("sub path beta = %v", got)
	}

	// 子路径匹配它下面的全部 Skill；`skills-old` 不能被当成 `skills`（边界要带 /）。
	got := filterSkillRootsBySubPath(roots, "skills")
	if len(got) != 2 {
		t.Fatalf("sub path skills = %v", got)
	}
	for _, root := range got {
		if strings.Contains(root, "skills-old") {
			t.Fatalf("skills-old should not match: %s", root)
		}
	}

	// 空子路径等价于不过滤。
	if got := filterSkillRootsBySubPath(roots, " / "); len(got) != len(roots) {
		t.Fatalf("empty sub path = %d roots", len(got))
	}

	if got := filterSkillRootsBySubPath(roots, "nowhere"); len(got) != 0 {
		t.Fatalf("unknown sub path = %v", got)
	}
}
