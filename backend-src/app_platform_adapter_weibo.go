package main

// 微博：新版昵称在 $CONFIG.user.screen_name，头像 avatar_large/avatar_hd，ID idstr。
const weiboProfileExpr = `(function(){try{var c=(typeof $CONFIG!=='undefined')?$CONFIG:null;if(c&&c.user&&c.user.screen_name)return JSON.stringify({name:String(c.user.screen_name).slice(0,48),avatar:(c.user.avatar_large||c.user.avatar_hd||''),id:c.user.idstr?('uid:'+c.user.idstr):''});}catch(e){}return '{}'})()`

func init() {
	platformAdapters["weibo"] = &platformLoginAdapter{Slug: "weibo", ProfileExpr: weiboProfileExpr, LoginHint: "请用账号密码或扫码登录"}
}
