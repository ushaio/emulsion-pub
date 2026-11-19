package main

import "testing"

// 已登录时 /ajax/profile/info 返回 ok:1 + data.user，ID 取 idstr 且不带前缀。
func TestParseWeiboProfile_LoggedIn(t *testing.T) {
	raw := []byte(`{"ok":1,"data":{"user":{"screen_name":"云里有只猫m","idstr":"7392214265","avatar_large":"https://tvax1.sinaimg.cn/a.jpg"}}}`)
	got, ok := parseWeiboProfile(raw)
	if !ok {
		t.Fatal("应解析成功")
	}
	if got.Name != "云里有只猫m" {
		t.Fatalf("昵称不对: %q", got.Name)
	}
	if got.ID != "7392214265" {
		t.Fatalf("ID 应为纯数字 idstr，实际 %q", got.ID)
	}
	if got.Avatar != "https://tvax1.sinaimg.cn/a.jpg" {
		t.Fatalf("头像不对: %q", got.Avatar)
	}
}

// 登录失效时微博返回 {ok:-100,url:login.php}，必须判为失败，不能当成「已更新成功」。
func TestParseWeiboProfile_SessionInvalid(t *testing.T) {
	raw := []byte(`{"ok":-100,"url":"https://weibo.com/login.php?url=https%3A%2F%2Fweibo.com%2F"}`)
	if _, ok := parseWeiboProfile(raw); ok {
		t.Fatal("登录失效（ok:-100）不应解析成功")
	}
	if _, ok := parseWeiboProfile([]byte(`{"ok":1,"data":{}}`)); ok {
		t.Fatal("没有 user 数据不应解析成功")
	}
}

// 微博应配置权威接口取数：信息更新时才不会退回读失效前缓存的旧页面而误报成功。
func TestWeiboAdapter_HasAuthoritativeFetch(t *testing.T) {
	ad := adapterFor("weibo")
	if ad.FetchProfileWithConn == nil {
		t.Fatal("微博应配置 FetchProfileWithConn（读 $CONFIG.uid 后请求 /ajax/profile/info?uid=）用于判定登录态")
	}
}
