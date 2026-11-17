package main

func init() {
	platformAdapters["threads"] = &platformLoginAdapter{Slug: "threads", LoginHint: "请用账号密码登录，并按提示完成安全验证"}
}
