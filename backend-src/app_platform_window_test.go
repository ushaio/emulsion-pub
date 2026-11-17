package main

import "testing"

// 「暂时禁用」的语义只针对**新增账号**：OpenPlatformWindow（登录窗口入口）要拦，
// 但已有账号的内嵌网页（AttachPlatformWebView → platformweb.Attach）、信息更新、退出都不能受影响。
func TestPlatformAddDisabled_BlocksOnlyNewAccounts(t *testing.T) {
	for _, slug := range []string{"instagram", "threads", "x"} {
		if reason := platformAddBlockedReason(slug); reason == "" {
			t.Fatalf("%s should be temporarily blocked from adding accounts", slug)
		}
		// 关键：URL 表里必须仍然保留，否则已有账号打不开内嵌网页。
		if platformWebURLs[slug] == "" {
			t.Fatalf("%s must keep its web URL so existing accounts still open", slug)
		}
		if platformWebTitles[slug] == "" {
			t.Fatalf("%s must keep its title", slug)
		}
	}
}

// 其它平台不受影响。
func TestPlatformAddDisabled_OtherPlatformsAllowed(t *testing.T) {
	for _, slug := range []string{"wechat_mp", "xiaohongshu", "weibo", "bilibili", "douyin", "zhihu", "shipinhao"} {
		if reason := platformAddBlockedReason(slug); reason != "" {
			t.Fatalf("%s should still allow adding accounts, got %q", slug, reason)
		}
	}
}
