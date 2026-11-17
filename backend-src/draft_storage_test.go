package main

import "testing"

// 文章存放位置必须是绝对路径：相对路径按进程当前目录解析，换一次启动目录
// 就会去别处找文章。校验在触碰配置与文件之前就返回，因此零值 App 也能测。
func TestSetArticleWorkspaceDirRejectsRelativePath(t *testing.T) {
	for _, dir := range []string{"articles", "relative/articles", "./articles", "../articles", `.\articles`} {
		if err := (&App{}).SetArticleWorkspaceDir(dir); err == nil {
			t.Fatalf("SetArticleWorkspaceDir(%q) = nil, want error", dir)
		}
	}
}
