package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"mo-gallery-desktop/services/core"
)

// 哔哩哔哩：登录态 cookie 只有 SESSDATA 一个（未登录不出现）。
//
// 不能回退到通用 authCookieRe：B站未登录的登录页/创作中心本身就会下发并轮换
// bili_ticket（含 "ticket"）、b_lsid（含 "sid"）、buvid 等风控 cookie。若把它们
// 也当作「认证 cookie 变化」，会在用户扫码前就误判登录 → 自动关窗并建出一条
// 占位昵称（「哔哩哔哩创作中心账号」）的错误账号（见 spec §9 v42）。
//
// 取账号信息走 nav 接口（`/x/web-interface/nav`）：创作中心是 SPA，页面里既没有
// `$CONFIG.user` 也没有稳定的昵称节点，通用表达式抓不到，只能拿到占位名；而 nav
// 接口在已登录时稳定返回 uname / mid / face（见 spec §9 v43）。
func init() {
	platformAdapters["bilibili"] = &platformLoginAdapter{
		Slug: "bilibili",
		AuthCookie: func(name string) bool {
			return strings.EqualFold(name, "SESSDATA")
		},
		FetchProfile: fetchBilibiliProfile,
		LoginHint:    "请用账号密码、短信验证码或扫码登录",
	}
}

// bilibiliCookieHeader 组装 nav 接口所需的 cookie。SESSDATA 是登录凭据；
// 其余 buvid/bili_ticket 等用于通过风控，缺失时通常也能返回 isLogin。
func bilibiliCookieHeader(cookies map[string]string) string {
	keys := []string{
		"SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5",
		"buvid3", "buvid4", "b_nut", "b_lsid", "bili_ticket", "_uuid",
	}
	var b strings.Builder
	for _, k := range keys {
		if v, ok := cookies[k]; ok && v != "" {
			if b.Len() > 0 {
				b.WriteString("; ")
			}
			b.WriteString(k)
			b.WriteString("=")
			b.WriteString(v)
		}
	}
	return b.String()
}

// fetchBilibiliProfile 用 cookie 请求 nav 接口取昵称/头像/UID；未登录或失败返回 ok=false。
func fetchBilibiliProfile(ctx context.Context, cookies map[string]string) (platformProfile, bool) {
	if strings.TrimSpace(cookies["SESSDATA"]) == "" {
		return platformProfile{}, false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.bilibili.com/x/web-interface/nav", nil)
	if err != nil {
		return platformProfile{}, false
	}
	req.Header.Set("Cookie", bilibiliCookieHeader(cookies))
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36")
	req.Header.Set("Referer", "https://www.bilibili.com/")
	req.Header.Set("Accept", "application/json, text/plain, */*")
	resp, err := core.HTTPClient().Do(req)
	if err != nil {
		return platformProfile{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return platformProfile{}, false
	}
	var out struct {
		Code int `json:"code"`
		Data struct {
			IsLogin bool   `json:"isLogin"`
			Uname   string `json:"uname"`
			Mid     int64  `json:"mid"`
			Face    string `json:"face"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return platformProfile{}, false
	}
	if out.Code != 0 || !out.Data.IsLogin || strings.TrimSpace(out.Data.Uname) == "" {
		return platformProfile{}, false
	}
	id := ""
	if out.Data.Mid != 0 {
		// 只存 UID 本体，不再加 "uid:" 前缀（与微博统一，界面直接显示数字）。
		id = strconv.FormatInt(out.Data.Mid, 10)
	}
	return platformProfile{Name: out.Data.Uname, Avatar: out.Data.Face, ID: id}, true
}
