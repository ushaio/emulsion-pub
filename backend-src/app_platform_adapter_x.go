package main

func init() {
	platformAdapters["x"] = &platformLoginAdapter{Slug: "x", LoginHint: "请用账号密码登录，并按提示完成安全验证"}
}
