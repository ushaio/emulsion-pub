package main

import (
	"strings"
	"testing"
	"time"
)

// 登录会话的核心是状态机与注册表，两者都不依赖窗口 / CDP，可以在单测里直接验证。
// 真正的「扫码 → 判定登录」链路需要真机窗口，仍以 loginwatch.log + 手测为准。

func TestPlatformLoginTarget_BlockedPlatform(t *testing.T) {
	if _, _, err := platformLoginTarget("instagram"); err == nil {
		t.Fatal("instagram 应被「暂不支持新增账号」拦住")
	}
}

func TestPlatformLoginTarget_RejectsUnknownOrEmpty(t *testing.T) {
	if _, _, err := platformLoginTarget("no_such_platform"); err == nil {
		t.Fatal("未知平台应返回「没有网页版入口」")
	}
	if _, _, err := platformLoginTarget("   "); err == nil {
		t.Fatal("空平台应返回参数错误")
	}
}

// 登录入口必须优先用登录专用 URL，否则会在后台首页等一个永远不会出现的扫码。
func TestPlatformLoginTarget_PrefersLoginURL(t *testing.T) {
	url, title, err := platformLoginTarget("wechat_mp")
	if err != nil {
		t.Fatalf("wechat_mp should be addable: %v", err)
	}
	if title == "" {
		t.Fatal("窗口标题不能为空")
	}
	if loginURL := platformWebLoginURLs["wechat_mp"]; loginURL != "" && url != loginURL {
		t.Fatalf("应使用登录专用 URL %q，实际 %q", loginURL, url)
	}
	if url != platformWebURLs["wechat_mp"] && url != platformWebLoginURLs["wechat_mp"] {
		t.Fatalf("URL 必须来自平台表，实际 %q", url)
	}
}

func TestXhsLoginUsesHomepageAndOwnWindow(t *testing.T) {
	entry, _, err := platformLoginTarget("xiaohongshu")
	if err != nil || entry != "https://www.xiaohongshu.com/" || platformWebURLs["xiaohongshu"] != "https://www.xiaohongshu.com/" {
		t.Fatalf("unexpected login and workspace URLs: %q, %q, %v", entry, platformWebURLs["xiaohongshu"], err)
	}
	const key = "xiaohongshu#new"
	for _, tc := range []struct {
		key, address string
		want         bool
	}{
		{key, entry + "explore", true},
		{key, entry + "login?redirectPath=%2Fexplore", true},
		{key, "https://creator.xiaohongshu.com/new/home", true},
		{"xiaohongshu#other", entry, false},
		{"xiaohongshu#other", platformWebURLs["xiaohongshu"], false},
		{key, "https://example.invalid/?next=" + entry, false},
	} {
		if got := matchesLoginPage(wechatCDPTarget{Type: "page", ID: tc.key, URL: tc.address}, "xiaohongshu", key, true); got != tc.want {
			t.Errorf("match(%q, %q) = %t, want %t", tc.key, tc.address, got, tc.want)
		}
	}
}

func TestPlatformPageURLMatches_LimitedToPlatformHosts(t *testing.T) {
	for _, url := range []string{
		"https://www.xiaohongshu.com/",
		"https://www.xiaohongshu.com/explore?channel_id=homefeed.fashion_v3",
		"https://creator.xiaohongshu.com/new/home",
		"https://creator.xiaohongshu.com/publish/publish?target=image",
	} {
		if !platformPageURLMatches("xiaohongshu", url) {
			t.Errorf("应接受小红书账号页面: %s", url)
		}
	}
	for _, url := range []string{
		"https://edith.xiaohongshu.com/api/sns/web/v1/user/selfinfo",
		"https://xiaohongshu.com.evil.example/",
		"https://example.com/?next=https://www.xiaohongshu.com/",
		"about:blank",
		"",
	} {
		if platformPageURLMatches("xiaohongshu", url) {
			t.Errorf("不应接受非小红书页面: %s", url)
		}
	}
}

// 终态只写一次：成功之后任何过程态或第二次收尾都不能覆盖它。
// 这是「成功后仍在报错」「取消后又被标成功」这类竞态的闸门。
func TestPlatformLoginSession_TerminalStateIsFinal(t *testing.T) {
	s := newPlatformLoginSession("wechat_mp#acc", "wechat_mp", "acc", "登录 · 公众号 · Emulsion")
	if got := s.snapshot().State; got != platformLoginPending {
		t.Fatalf("初始状态应为 %q，实际 %q", platformLoginPending, got)
	}
	if !s.setState(platformLoginScanning, "等待扫码登录") {
		t.Fatal("首次过程态应写入成功")
	}
	if s.setState(platformLoginScanning, "等待扫码登录") {
		t.Fatal("相同状态重复写入应为 no-op（避免每 2s 推一条事件）")
	}
	s.setProfile("昵称", "user_name", "https://example.com/a.png")
	if !s.finish(platformLoginSuccess, "") {
		t.Fatal("首次收尾应写入成功")
	}
	if s.setState(platformLoginScanning, "等待扫码登录") {
		t.Fatal("终态之后的过程态必须被忽略")
	}
	if s.finish(platformLoginFailed, "boom") {
		t.Fatal("第二次收尾必须被忽略")
	}

	snap := s.snapshot()
	if snap.State != platformLoginSuccess {
		t.Fatalf("状态应保持 %q，实际 %q", platformLoginSuccess, snap.State)
	}
	if snap.Name != "昵称" || snap.Handle != "user_name" || snap.Avatar != "https://example.com/a.png" {
		t.Fatalf("资料未按预期保留: %+v", snap)
	}
	if snap.AccountID != "acc" || snap.Platform != "wechat_mp" || snap.SessionID == "" {
		t.Fatalf("快照缺少关键字段: %+v", snap)
	}
}

// 资料只补空位：先拿到的空值不能覆盖后到的真值，反之亦然。
func TestPlatformLoginSession_ProfileFillsEmptyOnly(t *testing.T) {
	s := newPlatformLoginSession("p#a", "p", "a", "t")
	s.setProfile("", "handle", "")
	s.setProfile("名字", "", "")
	snap := s.snapshot()
	if snap.Name != "名字" || snap.Handle != "handle" {
		t.Fatalf("资料合并结果不对: %+v", snap)
	}
}

// 注册表满时按 UpdatedAt 淘汰最旧的一条，不能无限增长。
func TestPlatformLoginRegistry_TrimsOldest(t *testing.T) {
	platformLogins.mu.Lock()
	saved := platformLogins.list
	platformLogins.list = map[string]*platformLoginSession{}
	platformLogins.mu.Unlock()
	t.Cleanup(func() {
		platformLogins.mu.Lock()
		platformLogins.list = saved
		platformLogins.mu.Unlock()
	})

	first := ""
	for i := 0; i < platformLoginMaxSessions; i++ {
		s := newPlatformLoginSession("p#a", "p", "a", "t")
		s.updatedAt = time.Unix(int64(1000+i), 0)
		if i == 0 {
			first = s.id
		}
		registerPlatformLogin(s)
	}
	if platformLoginByID(first) == nil {
		t.Fatal("未溢出时最旧会话应仍在注册表里")
	}

	extra := newPlatformLoginSession("p#b", "p", "b", "t")
	extra.updatedAt = time.Unix(99999, 0)
	registerPlatformLogin(extra)

	if platformLoginByID(first) != nil {
		t.Fatal("注册表满时应淘汰最旧会话")
	}
	if platformLoginByID(extra.id) == nil {
		t.Fatal("新会话必须注册成功")
	}
}

// 未知 / 过期会话必须给出明确错误，让前端能退回「重新发起登录」而不是卡在等待。
func TestPlatformLoginBindings_UnknownSession(t *testing.T) {
	app := &App{}
	if _, err := app.GetPlatformLoginState("missing"); err == nil {
		t.Fatal("未知 sessionId 应返回错误")
	}
	if err := app.CancelPlatformLogin("missing"); err == nil {
		t.Fatal("未知 sessionId 取消应返回错误")
	}
}

// 登录识别只是到 confirming，未经用户确认不能调用创建。
func TestConfirmPlatformLoginRequiresConfirmingState(t *testing.T) {
	s := newPlatformLoginSession("p#a", "p", "a", "t")
	registerPlatformLogin(s)
	app := &App{}
	if _, err := app.ConfirmPlatformLogin(s.id, "账号名称", "账号ID"); err == nil {
		t.Fatal("pending 状态不能确认创建账号")
	}
	if s.snapshot().State != platformLoginPending {
		t.Fatalf("失败的确认不应改变状态: %+v", s.snapshot())
	}

	s.setProfile("识别到的名称", "识别到的ID", "")
	s.setState(platformLoginConfirming, "已识别账号，请确认后创建")
	if _, err := app.ConfirmPlatformLogin(s.id, "  ", "账号ID"); err == nil {
		t.Fatal("空账号名称应被拒绝")
	}
	if s.snapshot().State != platformLoginConfirming {
		t.Fatalf("校验失败应留在确认态: %+v", s.snapshot())
	}
}

// 登录提示必须按平台给：微信系是扫码，小红书/抖音是短信验证码，Instagram/X 是账号密码。
// 全都写「等待扫码登录」会让没有二维码的平台看起来像坏了。
func TestPlatformLoginHint_PerPlatform(t *testing.T) {
	want := map[string]string{
		"wechat_mp":   "请用微信扫一扫登录公众号后台",
		"shipinhao":   "请用微信扫一扫登录视频号助手",
		"xiaohongshu": "请用手机号验证码或扫码登录",
		"douyin":      "请用手机号验证码或扫码登录",
		"weibo":       "请用账号密码或扫码登录",
		"bilibili":    "请用账号密码、短信验证码或扫码登录",
		"zhihu":       "请用密码、短信验证码或扫码登录",
		"instagram":   "请用账号密码登录，并按提示完成安全验证",
		"threads":     "请用账号密码登录，并按提示完成安全验证",
		"x":           "请用账号密码登录，并按提示完成安全验证",
	}
	for slug, expected := range want {
		if got := adapterFor(slug).hint(); got != expected {
			t.Fatalf("%s 登录提示应为 %q，实际 %q", slug, expected, got)
		}
	}
}

// 未知平台不能假设登录方式（尤其是不能硬写「扫码」）。
func TestPlatformLoginHint_UnknownPlatformFallsBack(t *testing.T) {
	got := adapterFor("no_such_platform").hint()
	if got != defaultLoginHint {
		t.Fatalf("未知平台应回落到通用提示 %q，实际 %q", defaultLoginHint, got)
	}
	if strings.Contains(got, "扫码") {
		t.Fatalf("通用提示不得预设登录方式，实际 %q", got)
	}
}
