package main

import "testing"

// 抖音登录页在用户操作前下发的 CSRF / 风控 cookie 不能当作登录判据。
func TestDouyinAuthCookieRejectsLoginPageCookies(t *testing.T) {
	ad := adapterFor("douyin")
	for _, name := range []string{
		"passport_csrf_token", "passport_csrf_token_default", "csrf_session_id",
		"ttwid", "s_v_web_id", "gd_random", "bd_ticket_guard_did",
	} {
		if ad.isAuth(name) {
			t.Fatalf("%q 是登录页就会下发的 cookie，不能当作登录判据", name)
		}
	}
	for _, name := range []string{
		"sessionid", "sessionid_ss", "sid_tt", "uid_tt", "uid_tt_ss",
		"sid_guard", "passport_auth_status", "passport_auth_status_ss",
	} {
		if !ad.isAuth(name) {
			t.Fatalf("%q 是登录成功后才出现的会话 cookie，应作为登录判据", name)
		}
	}
}

// 抖音必须靠本人信息接口的真实资料落定：不能退回通用页面表达式
// （它读不到昵称，还会把 /creator-micro/home 这类位置路径当成账号 ID）。
func TestDouyinAdapter_RequiresProfileFromConn(t *testing.T) {
	ad := adapterFor("douyin")
	if !ad.RequireProfile {
		t.Fatal("抖音应以能否读到本人资料作为登录判据")
	}
	if ad.FetchProfileWithConn == nil {
		t.Fatal("抖音应配置 FetchProfileWithConn")
	}
	if !ad.NoPageFallback {
		t.Fatal("抖音应禁用通用页面兜底")
	}
	if ad.expr() != "" {
		t.Fatalf("抖音不应有页面表达式，实际 %q", ad.expr())
	}
}

// 真实接口返回：ID 取抖音号（unique_id），头像取 avatar_larger 第一条，昵称取 nickname。
func TestParseDouyinProfile_RealShape(t *testing.T) {
	raw := []byte(`{
		"status_code": 0,
		"login_app": "aweme",
		"user": {
			"uid": 4265756176168542,
			"sec_uid": "MS4wLjABAAAA",
			"unique_id": "yunliyouzhim",
			"short_id": 3723253680,
			"nickname": "云里有只猫",
			"avatar_larger": {"url_list": ["https://p11.douyinpic.com/aweme/1080x1080/a.jpeg?from=1", "https://p26.douyinpic.com/aweme/1080x1080/a.jpeg?from=1"]},
			"avatar_medium": {"url_list": ["https://p11.douyinpic.com/aweme/720x720/a.jpeg?from=1"]},
			"avatar_thumb": {"url_list": ["https://p11.douyinpic.com/aweme/100x100/a.jpeg?from=1"]}
		}
	}`)
	got, ok := parseDouyinProfile(raw)
	if !ok {
		t.Fatal("应解析成功")
	}
	if got.Name != "云里有只猫" {
		t.Fatalf("昵称不对: %q", got.Name)
	}
	if got.ID != "yunliyouzhim" {
		t.Fatalf("ID 应取抖音号(unique_id)，实际 %q", got.ID)
	}
	if got.Avatar != "https://p11.douyinpic.com/aweme/1080x1080/a.jpeg?from=1" {
		t.Fatalf("头像不对: %q", got.Avatar)
	}
}

// 没设置抖音号时退回短 ID（长整数不能经 float64 掉精度 / 带小数），头像逐级回退。
func TestParseDouyinProfile_Fallbacks(t *testing.T) {
	raw := []byte(`{
		"status_code": 0,
		"user": {
			"uid": 4265756176168542,
			"unique_id": "",
			"short_id": 3723253680,
			"nickname": "昵称",
			"avatar_medium": {"url_list": [""]},
			"avatar_thumb": {"url_list": ["https://p11.douyinpic.com/aweme/100x100/a.jpeg"]}
		}
	}`)
	got, ok := parseDouyinProfile(raw)
	if !ok {
		t.Fatal("应解析成功")
	}
	if got.ID != "3723253680" {
		t.Fatalf("应退回 short_id，实际 %q", got.ID)
	}
	if got.Avatar != "https://p11.douyinpic.com/aweme/100x100/a.jpeg" {
		t.Fatalf("头像应回退到 avatar_thumb，实际 %q", got.Avatar)
	}

	raw = []byte(`{"status_code":0,"user":{"uid":4265756176168542,"short_id":"","nickname":"昵称"}}`)
	got, ok = parseDouyinProfile(raw)
	if !ok || got.ID != "4265756176168542" {
		t.Fatalf("应退回数字 uid，实际 ok=%v id=%q", ok, got.ID)
	}
}

// 未登录（status_code=8 没有 user） / 没有昵称 / 非 JSON 都不能当作已识别账号。
func TestParseDouyinProfile_RejectsNotLoggedInOrNoName(t *testing.T) {
	for _, raw := range []string{
		`{"status_code":8,"status_msg":"用户未登录"}`,
		`{"status_code":0,"user":{"nickname":""}}`,
		`{"status_code":0,"user":{}}`,
		`not json`,
		`{}`,
	} {
		if _, ok := parseDouyinProfile([]byte(raw)); ok {
			t.Fatalf("不应解析成功: %s", raw)
		}
	}
}