package main

import "strings"

// 抖音：登录态看会话 cookie。
//
// 登录页在用户操作前就会下发并轮换 passport_csrf_token / passport_csrf_token_default /
// csrf_session_id 等风控 cookie（名字含 token / session，会命中通用 authCookieRe），
// 若沿用通用「认证 cookie 变化 = 已登录」，刚打开登录页两秒就会建出
// 「抖音创作服务平台账号」占位账号。这里只认登录成功后才出现的会话 cookie。
func init() {
	platformAdapters["douyin"] = &platformLoginAdapter{
		Slug: "douyin",
		AuthCookie: func(name string) bool {
			switch strings.ToLower(name) {
			case "sessionid", "sessionid_ss", "sid_tt", "uid_tt", "uid_tt_ss", "sid_guard", "passport_auth_status", "passport_auth_status_ss":
				return true
			}
			return false
		},
		LoginHint: "请用手机号验证码或扫码登录",
	}
}
