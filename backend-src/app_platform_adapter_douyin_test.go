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
