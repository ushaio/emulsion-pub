package main

func init() {
	platformAdapters["shipinhao"] = &platformLoginAdapter{Slug: "shipinhao", LoginHint: "请用微信扫一扫登录视频号助手"}
}
