package main

func init() {
	platformAdapters["zhihu"] = &platformLoginAdapter{Slug: "zhihu", LoginHint: "请用密码、短信验证码或扫码登录"}
}
