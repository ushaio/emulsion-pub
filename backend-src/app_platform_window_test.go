package main

import (
	"strings"
	"testing"
)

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

// 微博登录窗口必须直接打开 passport 的登录 SPA，而不是 weibo.com/login.php：
// 后者现在 302 到 visitor 再跳回 weibo.com/newlogin?openLoginLayer=0（首页 + 登录按钮），
// 用户还得再点「登录」，点了会 window.open 出新窗口。
func TestWeiboLoginURL_GoesToPassportSignin(t *testing.T) {
	url, _, err := platformLoginTarget("weibo")
	if err != nil {
		t.Fatalf("weibo should be addable: %v", err)
	}
	if url != platformWebLoginURLs["weibo"] {
		t.Fatalf("登录窗口应使用登录专用 URL，实际 %q", url)
	}
	if !strings.Contains(url, "passport.weibo.com/sso/signin") {
		t.Fatalf("微博登录页应指到 passport sso/signin，实际 %q", url)
	}
	if strings.Contains(url, "/login.php") {
		t.Fatalf("微博登录页不应再走 /login.php（会落到首页），实际 %q", url)
	}
}

// 微博登录判定必须「以读到账号资料为准」：登录页会立刻下发 XSRF-TOKEN / login_sid_t 等
// 含 token/sid 的 cookie，通用 cookie 变化判定会误报「已登录」并建出「微博账号」占位账号。
func TestWeiboLoginRequiresProfile(t *testing.T) {
	ad := adapterFor("weibo")
	if !ad.RequireProfile {
		t.Fatal("微博应设置 RequireProfile，避免把登录页 cookie 误判成已登录")
	}
	if ad.ProfileExpr == "" {
		t.Fatal("微博应保留 $CONFIG.user 取数表达式作为登录判据")
	}
	// 反向佐证：通用正则确实会命中登录页会下发的 cookie 名，所以必须绕开 cookie 判定。
	for _, name := range []string{"XSRF-TOKEN", "login_sid_t", "SSOLoginState"} {
		if !authCookieRe.MatchString(name) {
			t.Fatalf("预期通用正则命中 %q（说明确实需要 RequireProfile）", name)
		}
	}
}
