package main

func init() {
	platformAdapters["douyin"] = &platformLoginAdapter{Slug: "douyin", LoginHint: "请用手机号验证码或扫码登录"}
}
