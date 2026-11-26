package agent

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// resolveExternalWorkspace 的四条契约：场景决定首选目录；两端互为兜底（资源库
// 没打开时资源库场景也能跑）；默认按文章创作；两个目录都拿不到时必须失败关闭，
// 绝不悄悄回退到某个「顺便可用」的目录。
func TestResolveExternalWorkspaceByScope(t *testing.T) {
	library, articles := resolvedTempDir(t), resolvedTempDir(t)
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return library, nil
	}, func() string { return articles })

	cases := []struct{ name, scope, want string }{
		{"library scope uses the library", AgentWorkspaceLibrary, library},
		{"article scope uses the article workspace", AgentWorkspaceArticle, articles},
		{"unified scope prefers the article workspace", AgentWorkspaceAll, articles},
		{"undeclared scope defaults to article", "", articles},
		{"blank scope defaults to article", "  ", articles},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := service.resolveExternalWorkspace(testCase.scope)
			if err != nil {
				t.Fatalf("resolveExternalWorkspace(%q) failed: %v", testCase.scope, err)
			}
			if got != testCase.want {
				t.Fatalf("resolveExternalWorkspace(%q) = %q, want %q", testCase.scope, got, testCase.want)
			}
		})
	}
}

func TestResolveExternalWorkspaceFallsBackToTheOtherRoot(t *testing.T) {
	articles := resolvedTempDir(t)
	closedLibrary := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return articles })
	if got, err := closedLibrary.resolveExternalWorkspace(AgentWorkspaceLibrary); err != nil || got != articles {
		t.Fatalf("library scope without an open library = %q, %v; want the article workspace", got, err)
	}

	library := resolvedTempDir(t)
	missingArticles := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return library, nil
	}, func() string { return "" })
	if got, err := missingArticles.resolveExternalWorkspace(AgentWorkspaceArticle); err != nil || got != library {
		t.Fatalf("article scope without an article workspace = %q, %v; want the library", got, err)
	}
}

func TestResolveExternalWorkspaceFailsClosed(t *testing.T) {
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return t.TempDir(), nil
	}, func() string { return t.TempDir() })
	// 未知场景是调用方的错，不能当成默认值咽下去。
	if _, err := service.resolveExternalWorkspace("photos"); err == nil {
		t.Fatal("unknown scope was accepted")
	}

	// 两端都拿不到：必须报错，而不是给出一个不存在的目录让 CLI 启动失败。
	empty := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return "" })
	if _, err := empty.resolveExternalWorkspace(AgentWorkspaceLibrary); err == nil {
		t.Fatal("both roots unavailable was accepted")
	}
	if _, err := empty.resolveExternalWorkspace(""); err == nil {
		t.Fatal("both roots unavailable was accepted for the default scope")
	}
}

// 文章工作区是外部 Agent 的默认工作目录：目录不存在时要先建出来，否则
// resolveAgentWorkspace 会因为「目录不可用」把整轮任务挡掉。
func TestResolveExternalWorkspaceCreatesTheArticleWorkspace(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "articles")
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return missing })
	got, err := service.resolveExternalWorkspace("")
	if err != nil {
		t.Fatalf("resolveExternalWorkspace failed: %v", err)
	}
	if info, err := os.Stat(got); err != nil || !info.IsDir() {
		t.Fatalf("工作目录没有被创建: %q, %v", got, err)
	}
}

// 统一场景（all）在资源库没打开时仍然跑得起来：cwd 退到文章工作区，资源库只是从
// 「可用区域」里消失，而不是让整轮失败。
func TestAgentWorkspaceAllSurvivesAClosedLibrary(t *testing.T) {
	articles := resolvedTempDir(t)
	service := NewAgentRuntimeService(t.TempDir(), "", false, nil, func() (string, error) {
		return "", errors.New("本地资源库未打开")
	}, func() string { return articles })
	got, err := service.resolveExternalWorkspace(AgentWorkspaceAll)
	if err != nil {
		t.Fatalf("resolveExternalWorkspace(all) failed: %v", err)
	}
	if got != articles {
		t.Fatalf("all scope without an open library = %q, want the article workspace %q", got, articles)
	}
}

// resolvedTempDir 返回一个与 resolveAgentWorkspace 同口径（EvalSymlinks 之后）的
// 临时目录：Windows 上 TMP 环境变量可能带 8.3 短名（ADMINI~1），直接拿原始
// t.TempDir() 比较会误报。
func resolvedTempDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("EvalSymlinks(%s): %v", dir, err)
	}
	return resolved
}
