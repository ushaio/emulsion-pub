package main

func init() {
	platformAdapters["wechat_mp"] = &platformLoginAdapter{
		Slug:      "wechat_mp", // 走 CheckAuth
		LoginHint: "请用微信扫一扫登录公众号后台",
	}
}
