package main

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
)

// 抖音：登录态看会话 cookie。
//
// 登录页在用户操作前就会下发并轮换 passport_csrf_token / passport_csrf_token_default /
// csrf_session_id 等风控 cookie（名字含 token / session，会命中通用 authCookieRe），
// 若沿用通用「认证 cookie 变化 = 已登录」，刚打开登录页两秒就会建出
// 「抖音创作服务平台账号」占位账号。这里只认登录成功后才出现的会话 cookie。
//
// 账号资料走创作平台的本人信息接口（见 fetchDouyinProfile）：创作平台是 SPA，页面里
// 没有稳定的昵称节点，通用页面表达式读不到昵称，还会把 location.pathname（/creator-micro/home）
// 当成账号 ID，最后只能回落成「抖音创作服务平台账号」占位名（用户反馈）。
// 配置与微博一致：RequireProfile + FetchProfileWithConn + NoPageFallback，读不到真实
// 资料就一直等 / 如实报失败，不再凭 cookie 变化落定。
func init() {
	platformAdapters["douyin"] = &platformLoginAdapter{
		Slug:                 "douyin",
		RequireProfile:       true,
		FetchProfileWithConn: fetchDouyinProfile,
		NoPageFallback:       true,
		AuthCookie: func(name string) bool {
			switch strings.ToLower(name) {
			case "sessionid", "sessionid_ss", "sid_tt", "uid_tt", "uid_tt_ss", "sid_guard", "passport_auth_status", "passport_auth_status_ss":
				return true
			}
			return false
		},
		LoginHint: "请用手机号验证码或扫码登录",
	}
}

// douyinProfileFetchExpr 在当前登录页（creator.douyin.com）内同源请求「本人信息」接口，
// 把响应原文交回 Go 侧解析。页内 fetch 自带正确的会话 cookie 与来源头，与平台页面
// 自己的取数方式一致；Go 侧直连同一接口会因缺页内上下文被拒（status_code=8 用户未登录）。
const douyinProfileFetchExpr = `(async () => {
  try {
    const resp = await fetch('https://creator.douyin.com/web/api/media/user/info/?aid=1128', {
      credentials: 'include',
      headers: { Accept: 'application/json, text/plain, */*' }
    });
    if (!resp.ok) return '';
    return await resp.text();
  } catch (e) {
    return '';
  }
})()`

// fetchDouyinProfile 在登录页 / 账号页里取一次本人信息。未登录时接口返回
// status_code=8（用户未登录）且没有 user，解析失败，交由调用方继续等待。
func fetchDouyinProfile(ctx context.Context, conn PlatformConn, cookies map[string]string) (platformProfile, bool) {
	if conn == nil {
		return platformProfile{}, false
	}
	body, err := xhsEvalString(ctx, conn, douyinProfileFetchExpr)
	if err != nil {
		logLW("douyin profile: eval failed: %v", err)
		return platformProfile{}, false
	}
	body = strings.TrimSpace(body)
	if body == "" {
		return platformProfile{}, false
	}
	p, ok := parseDouyinProfile([]byte(body))
	if !ok {
		logLW("douyin profile: parse failed: %s", brief([]byte(body), 200))
	}
	return p, ok
}

type douyinAvatar struct {
	URLList []string `json:"url_list"`
}

func (a *douyinAvatar) first() string {
	if a == nil {
		return ""
	}
	for _, raw := range a.URLList {
		if s := strings.TrimSpace(raw); s != "" {
			return s
		}
	}
	return ""
}

// parseDouyinProfile 解析 /web/api/media/user/info/?aid=1128 的返回：
// 已登录时 {status_code:0, user:{nickname, unique_id, short_id, uid, avatar_larger/medium/thumb}}；
// 未登录时 {status_code:8, status_msg:"用户未登录"}（没有 user），视为取数失败。
//
// 账号 ID 优先抖音号（unique_id），没设置过再退短 ID（short_id）与数字 uid —— 这些都是
// 用户认得的账号标识，不能用 location.pathname 充当。
func parseDouyinProfile(data []byte) (platformProfile, bool) {
	var out struct {
		StatusCode int `json:"status_code"`
		User       *struct {
			Nickname     string        `json:"nickname"`
			UniqueID     string        `json:"unique_id"`
			ShortID      any           `json:"short_id"`
			UID          any           `json:"uid"`
			AvatarLarger *douyinAvatar `json:"avatar_larger"`
			AvatarMedium *douyinAvatar `json:"avatar_medium"`
			AvatarThumb  *douyinAvatar `json:"avatar_thumb"`
		} `json:"user"`
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	// uid / short_id 是长整数，走 json.Number 避免经 float64 掉精度或带小数尾巴。
	dec.UseNumber()
	if err := dec.Decode(&out); err != nil {
		return platformProfile{}, false
	}
	if out.StatusCode != 0 || out.User == nil {
		return platformProfile{}, false
	}
	u := out.User
	name := strings.TrimSpace(u.Nickname)
	if name == "" {
		return platformProfile{}, false
	}
	id := strings.TrimSpace(u.UniqueID)
	if id == "" {
		id = douyinIDText(u.ShortID)
	}
	if id == "" {
		id = douyinIDText(u.UID)
	}
	avatar := u.AvatarLarger.first()
	if avatar == "" {
		avatar = u.AvatarMedium.first()
	}
	if avatar == "" {
		avatar = u.AvatarThumb.first()
	}
	return platformProfile{Name: name, ID: id, Avatar: avatar}, true
}

// douyinIDText 把接口里可能是字符串 / 数字 / 浮点写法的标识统一成纯文本。
func douyinIDText(v any) string {
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case json.Number:
		s := strings.TrimSpace(t.String())
		if i := strings.IndexByte(s, '.'); i >= 0 {
			s = s[:i]
		}
		return s
	}
	return ""
}