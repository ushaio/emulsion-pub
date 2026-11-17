package main

import (
	"strings"
	"testing"
)

// 这一组只覆盖可离线验证的那一半：平台上限裁剪、`/__articles/...` 地址解析、去重与张数上限、
// 结果文案。CDP 启动与取消在 app_xhs_cdp_test.go 用本机模拟服务回归；
// 创作页传图 / 填表 / 点暂存仍需真机验收。

func TestXhsClipDraftTrimsAndClipsByRune(t *testing.T) {
	title := "  " + strings.Repeat("标", xhsTitleLimit+5) + "  "
	body := strings.Repeat("正", xhsBodyLimit+3)
	gotTitle, gotBody, clipped := xhsClipDraft(title, body)
	if !clipped {
		t.Fatal("超出上限时应报告已裁剪")
	}
	if want := strings.Repeat("标", xhsTitleLimit); gotTitle != want {
		t.Fatalf("标题应按字符截到 %d，实际 %q", xhsTitleLimit, gotTitle)
	}
	if want := strings.Repeat("正", xhsBodyLimit); gotBody != want {
		t.Fatalf("正文应按字符截到 %d，实际长度 %d", xhsBodyLimit, len([]rune(gotBody)))
	}
}

func TestXhsClipDraftKeepsShortContentUntouched(t *testing.T) {
	// 首尾空白仍要收掉（粘贴带来的换行不该进标题框），但内容本身不算「被截断」。
	gotTitle, gotBody, clipped := xhsClipDraft("  标题  ", "\n正文第一段\n\n正文第二段\n")
	if clipped {
		t.Fatal("没有超出上限时不该报告裁剪")
	}
	if gotTitle != "标题" {
		t.Fatalf("标题应去掉首尾空白，实际 %q", gotTitle)
	}
	if gotBody != "正文第一段\n\n正文第二段" {
		t.Fatalf("正文应保留段内换行、去掉首尾空白，实际 %q", gotBody)
	}
}

func TestXhsClipDraftExactlyAtLimit(t *testing.T) {
	title := strings.Repeat("a", xhsTitleLimit)
	body := strings.Repeat("b", xhsBodyLimit)
	gotTitle, gotBody, clipped := xhsClipDraft(title, body)
	if clipped {
		t.Fatal("正好等于上限时不该算裁剪")
	}
	if gotTitle != title || gotBody != body {
		t.Fatal("正好等于上限时应原样返回")
	}
}

func TestXhsArticleAssetRef(t *testing.T) {
	cases := []struct {
		name   string
		raw    string
		key    string
		asset  string
		wantOK bool
	}{
		{
			name:   "相对地址",
			raw:    "/__articles/story_editor_1/entry__a.png",
			key:    "story_editor_1",
			asset:  "entry__a.png",
			wantOK: true,
		},
		{
			name:   "带应用 origin 的绝对地址",
			raw:    "http://wails.localhost/__articles/blog_draft_2/%E7%B4%A0%E6%9D%90__%E7%85%A7%E7%89%87.png",
			key:    "blog_draft_2",
			asset:  "素材__照片.png",
			wantOK: true,
		},
		{
			name:   "素材名里的字面百分号",
			raw:    "/__articles/story_editor_1/entry__50%25off.png",
			key:    "story_editor_1",
			asset:  "entry__50%off.png",
			wantOK: true,
		},
		{name: "站点图不是本地素材", raw: "https://cdn.example.com/a.png"},
		{name: "缺少素材名", raw: "/__articles/only-key"},
		{name: "空地址", raw: "   "},
		{name: "跳出文章目录（点段）", raw: "/__articles/key/.."},
		{name: "跳出文章目录（斜杠）", raw: "/__articles/key/sub/dir.png"},
		{name: "非法转义", raw: "/__articles/key/%zz.png"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			key, asset, ok := xhsArticleAssetRef(testCase.raw)
			if ok != testCase.wantOK {
				t.Fatalf("ok=%v，期望 %v", ok, testCase.wantOK)
			}
			if !testCase.wantOK {
				return
			}
			if key != testCase.key || asset != testCase.asset {
				t.Fatalf("解析成 key=%q asset=%q，期望 %q / %q", key, asset, testCase.key, testCase.asset)
			}
		})
	}
}

func TestXhsResultMessageStatesWhatHappened(t *testing.T) {
	saved := xhsResultMessage(&xhsDraftResult{Images: 3, Saved: true}, "暂存离开")
	for _, want := range []string{"3 张图", "暂存离开", "已发表"} {
		if !strings.Contains(saved, want) {
			t.Fatalf("已保存的提示应包含 %q，实际 %q", want, saved)
		}
	}
	if strings.Contains(saved, "截断") {
		t.Fatal("没有裁剪时不该提截断")
	}

	// 没点到存草稿时必须说「你自己点保存」，不能谎报保存成功。
	notSaved := xhsResultMessage(&xhsDraftResult{Images: 1, Clipped: true, Skipped: 2}, "")
	if !strings.Contains(notSaved, "没找到") {
		t.Fatalf("未保存的提示应说明没找到保存按钮，实际 %q", notSaved)
	}
	for _, want := range []string{"截断", "2 张图超过", "20", "1000"} {
		if !strings.Contains(notSaved, want) {
			t.Fatalf("提示应包含 %q，实际 %q", want, notSaved)
		}
	}
}
