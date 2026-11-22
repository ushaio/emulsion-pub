package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"mo-gallery-desktop/services/core"
)

// 微博：新版昵称在 $CONFIG.user.screen_name，头像 avatar_large/avatar_hd，ID idstr。
// ID 直接存 idstr 本体（纯数字），不再加 "uid:" 前缀——那只是早期拿来标类型的，界面显示会变成
// 「uid:7392214265」这种多余前缀，且没有任何下游逻辑依赖它。
const weiboProfileExpr = `(function(){try{var c=(typeof $CONFIG!=='undefined')?$CONFIG:null;if(c&&c.user&&c.user.screen_name)return JSON.stringify({name:String(c.user.screen_name).slice(0,48),avatar:(c.user.avatar_large||c.user.avatar_hd||''),id:c.user.idstr?String(c.user.idstr):''});}catch(e){}return '{}'})()`

func init() {
	platformAdapters["weibo"] = &platformLoginAdapter{
		Slug:        "weibo",
		ProfileExpr: weiboProfileExpr,
		// 微博登录页会立刻下发 XSRF-TOKEN / login_sid_t 等（名字含 token/sid）cookie，
		// 通用「认证 cookie 变化」判定会把「刚打开登录页」误判成「已登录」，进而读不到昵称
		// 就建一条「微博账号」占位账号（用户反馈）。改为只认「页面里真的读到 $CONFIG.user」。
		RequireProfile: true,
		// 信息更新走 /ajax/profile/info?uid=<当前页面的 $CONFIG.uid>：不带 uid 会 400「缺少必要参数」，
		// 未登录/失效则返回 {ok:-100,url:login.php}。因此需要页面上下文读 uid，用 FetchProfileWithConn。
		// 这样既不会 400，也不会像读页面那样读到失效前缓存的旧昵称而误报成功。
		FetchProfileWithConn: fetchWeiboProfileWithConn,
		// 登录态检测（不打开窗口）：账号记录里的 handle 就是微博 UID。不能用
		// /ajax/profile/info —— 它是**公开资料**接口，未登录（只剩游客 SUB）也返回 ok:1，
		// 会把已退出的账号误判成已登录。改用 /ajax/statuses/mymblog（"我的微博"）：
		// 登录有效返回 200 + data，已退出返回 403 {"ok":0,"当前账号已退出…"}。
		// 必须用该账号分区自己的 session 发请求（electronPlatformFetch）：微博的 SUB 会按
		// .weibo.com / .weibo.cn / .sina.com.cn 存多份，自拼 Cookie 头会把别的子域副本也带上。
		VerifyLoggedIn: func(ctx context.Context, accountID string, cookies map[string]string, handle string) (bool, bool) {
			uid := strings.TrimSpace(handle)
			if uid == "" {
				return false, false
			}
			status, body, err := electronPlatformFetch(ctx, "weibo#"+accountID, "https://weibo.com/ajax/statuses/mymblog?uid="+uid+"&page=1&feature=0", map[string]string{
				"User-Agent":       "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36",
				"Referer":          "https://weibo.com/",
				"Accept":           "application/json, text/plain, */*",
				"X-Requested-With": "XMLHttpRequest",
			})
			if err != nil {
				logLW("weibo detect account=%s uid=%s err=%v", accountID, uid, err)
				return false, false
			}
			logLW("weibo detect account=%s uid=%s status=%d body=%.60s", accountID, uid, status, string(body))
			switch status {
			case http.StatusOK:
				return true, true
			case http.StatusUnauthorized, http.StatusForbidden:
				return false, true
			}
			var out struct {
				OK int `json:"ok"`
			}
			if json.Unmarshal(body, &out) == nil && out.OK == -100 {
				return false, true
			}
			return false, false
		},
		LoginHint: "请用账号密码或扫码登录",
	}
}

// fetchWeiboProfileWithConn 先从页面拿当前登录 UID（$CONFIG.uid），再带 cookie 请求
// /ajax/profile/info?uid=… —— 接口只在登录有效时返回 ok:1，失效时 ok:-100，作为权威判据。
func fetchWeiboProfileWithConn(ctx context.Context, conn PlatformConn, cookies map[string]string) (platformProfile, bool) {
	if conn == nil || len(cookies) == 0 {
		return platformProfile{}, false
	}
	uidExpr := `(function(){try{var c=(typeof $CONFIG!=='undefined')?$CONFIG:null;var u=c&&c.user;var uid=(c&&c.uid)||(u&&(u.idstr||u.id));return uid?String(uid):'';}catch(e){return ''}})()`
	uid, err := xhsEvalString(ctx, conn, uidExpr)
	if err != nil {
		return platformProfile{}, false
	}
	uid = strings.TrimSpace(uid)
	if uid == "" {
		return platformProfile{}, false
	}
	return fetchWeiboProfileByUID(ctx, uid, cookies, true)
}

// fetchWeiboProfileByUID 用给定 uid + cookie 请求 /ajax/profile/info 判定登录是否有效。
// 已登录返回 ok:1；失效/未登录返回 ok:-100 或跳 login.php，均视为取数失败。
// embedAvatar=true 时把头像下载成 data URL（登录建档用）；检测登录态传 false，省一次图片请求。
func fetchWeiboProfileByUID(ctx context.Context, uid string, cookies map[string]string, embedAvatar bool) (platformProfile, bool) {
	if strings.TrimSpace(uid) == "" || len(cookies) == 0 {
		return platformProfile{}, false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://weibo.com/ajax/profile/info?uid="+uid, nil)
	if err != nil {
		return platformProfile{}, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36")
	req.Header.Set("Referer", "https://weibo.com/")
	req.Header.Set("Accept", "application/json, text/plain, */*")
	if c := weiboCookieHeader(cookies); c != "" {
		req.Header.Set("Cookie", c)
	}
	resp, err := core.HTTPClient().Do(req)
	if err != nil {
		return platformProfile{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return platformProfile{}, false
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return platformProfile{}, false
	}
	p, ok := parseWeiboProfile(data)
	if !ok {
		return platformProfile{}, false
	}
	if embedAvatar && p.Avatar != "" {
		// 微博头像在 sinaimg 图床有防盗链：必须带 Referer: https://weibo.com 才返回 200，否则 403；
		// 而浏览器里 <img referrerPolicy="no-referrer"> 发不出这个 Referer。这里由后端带 Referer 下载后
		// 转成 data URL 存下来——既绕过防盗链，也不怕那条带 Expires/ssig 的签名地址过期。
		if embedded := fetchImageAsDataURL(ctx, p.Avatar, "https://weibo.com/"); embedded != "" {
			p.Avatar = embedded
		}
	}
	return p, true
}

// fetchImageAsDataURL 带指定 Referer 下载图片并编码成 data URL；失败返回空串（调用方保留原地址）。
func fetchImageAsDataURL(ctx context.Context, rawURL, referer string) string {
	if !strings.HasPrefix(rawURL, "http://") && !strings.HasPrefix(rawURL, "https://") {
		return ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36")
	req.Header.Set("Referer", referer)
	req.Header.Set("Accept", "image/avif,image/webp,image/*,*/*;q=0.8")
	resp, err := core.HTTPClient().Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	ct := resp.Header.Get("Content-Type")
	if !strings.HasPrefix(ct, "image/") {
		return ""
	}
	const maxAvatar = 2 << 20 // 2 MB 上限，避免把异常大文件塞进账号记录
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAvatar+1))
	if err != nil || len(body) == 0 || len(body) > maxAvatar {
		return ""
	}
	return "data:" + ct + ";base64," + base64.StdEncoding.EncodeToString(body)
}

// parseWeiboProfile 解析 /ajax/profile/info 的返回：
// 已登录时 {ok:1, data:{user:{screen_name, idstr, avatar_large/avatar_hd}}}；
// 未登录/失效时 {ok:-100, url:".../login.php..."}，视为取数失败。
func parseWeiboProfile(data []byte) (platformProfile, bool) {
	var out struct {
		OK   int `json:"ok"`
		Data struct {
			User struct {
				ScreenName  string `json:"screen_name"`
				IDStr       string `json:"idstr"`
				AvatarLarge string `json:"avatar_large"`
				AvatarHD    string `json:"avatar_hd"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(data, &out); err != nil || out.OK != 1 {
		return platformProfile{}, false
	}
	u := out.Data.User
	name := strings.TrimSpace(u.ScreenName)
	if name == "" {
		return platformProfile{}, false
	}
	avatar := u.AvatarLarge
	if avatar == "" {
		avatar = u.AvatarHD
	}
	return platformProfile{Name: name, ID: strings.TrimSpace(u.IDStr), Avatar: avatar}, true
}

// weiboCookieHeader 把所有 cookie 拼成 Cookie 头（微博接口需要 SUB/SUBP 等登录凭据）。
func weiboCookieHeader(cookies map[string]string) string {
	var b strings.Builder
	for k, v := range cookies {
		if v == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteString("; ")
		}
		b.WriteString(k)
		b.WriteString("=")
		b.WriteString(v)
	}
	return b.String()
}
