package main

import (
	"context"
	"encoding/json"
)

// platformLoginAdapter 是各平台登录适配器的统一形状。
// 每个平台在各自的 app_platform_adapter_<slug>.go 里实现并 init() 注册；
// 本文件只放“形状 + 注册表 + 通用工具”，不放任何平台业务逻辑。
type platformLoginAdapter struct {
	Slug string
	// AuthCookie 判断某个 cookie 名是否代表“登录态”。nil 用默认通用规则。
	AuthCookie func(name string) bool
	// ProfileExpr 是一段返回 JSON{name,avatar,id} 的 JS 表达式；空则用通用默认表达式。
	ProfileExpr      string
	LoginProfileExpr string
	// FetchProfile 可选：用该平台接口 + cookie 直接请求账号信息（比页面 JS 抓取可靠）。
	// 返回 ok=false 表示取数失败，调用方回退到页面表达式。
	FetchProfile func(ctx context.Context, cookies map[string]string) (platformProfile, bool)
	// FetchProfileWithConn 可选：和 FetchProfile 一样走接口取数，但有些平台（小红书创作平台）
	// 的接口要求页面内签名函数算 X-s/X-t，必须带上该账号页面的 CDP 连接才能完成。
	// 有它时优先用它；返回 ok=false 表示取数失败，调用方回退到页面表达式。
	FetchProfileWithConn func(ctx context.Context, c PlatformConn, cookies map[string]string) (platformProfile, bool)
	// NoPageFallback 为 true 时，即便 ProfileExpr 为空也不再退回通用页面表达式。
	// 用于「只有权威接口可信、页面猜测只会得到错值」的平台（如小红书）；取数失败就如实返回空。
	NoPageFallback bool
	// RequireProfile 为 true 时，登录判定**不看 cookie 变化**，只以「能否从页面读到账号昵称」为准：
	// 读不到就一直等待，绝不把「登录页本身下发的 cookie」误当成登录成功，也不建占位账号。
	// 微博这种登录页会自带下发 XSRF-TOKEN / login_sid_t 等含 token/sid 的 cookie，通用判定会误报。
	RequireProfile bool
	// VerifyLoggedIn 可选：不打开页面时，用已保存的 cookie + 账号 handle 确认登录是否仍有效
	// （登录态检测用）。返回 (ok, verified)：verified=false 表示当前无法下结论，检测回落到
	// cookie 名启发式；RequireProfile 平台在没有 verified 结论时按「未知」处理，绝不凭残留 cookie 报已登录。
	// accountID 用于定位该账号的持久化分区（微博按域名精确取 cookie 时必须）。
	VerifyLoggedIn func(ctx context.Context, accountID string, cookies map[string]string, handle string) (ok bool, verified bool)
	// LoginHint 是这个平台「等用户登录时」显示的一句提示。各平台登录方式不同
	// （微信系扫码、小红书/抖音短信验证码、Instagram/X 账号密码 + 风控验证），
	// 所以文案必须按平台给，不能对所有平台都写「等待扫码登录」。空则用通用文案。
	LoginHint string
}

// defaultLoginHint 是没有专属文案时的兜底：不假设登录方式，避免误导用户去找二维码。
const defaultLoginHint = "请在网页里完成登录"

func (a *platformLoginAdapter) hint() string {
	if a.LoginHint != "" {
		return a.LoginHint
	}
	return defaultLoginHint
}

func (a *platformLoginAdapter) isAuth(name string) bool {
	if a.AuthCookie != nil {
		return a.AuthCookie(name)
	}
	return authCookieRe.MatchString(name)
}

func (a *platformLoginAdapter) expr() string {
	if a.ProfileExpr != "" {
		return a.ProfileExpr
	}
	if a.NoPageFallback {
		return ""
	}
	return defaultProfileExpr
}

// platformAdapters 由各平台文件的 init() 填充（见 app_platform_adapter_*.go）。
var platformAdapters = map[string]*platformLoginAdapter{}

func adapterFor(platform string) *platformLoginAdapter {
	if a, ok := platformAdapters[platform]; ok {
		return a
	}
	return &platformLoginAdapter{Slug: platform}
}

// evalExpr 在页面上执行 JS 表达式并把返回的 JSON 解析成 platformProfile（通用工具）。
// awaitPromise=true：表达式可以是 async IIFE（页面内 fetch 需要），非 Promise 的返回值不受影响。
func (c *wechatCDPConn) evalExpr(ctx context.Context, expr string) platformProfile {
	return platformEvalExpr(ctx, c, expr)
}

func platformEvalExpr(ctx context.Context, c PlatformConn, expr string) platformProfile {
	raw, err := c.call(ctx, "Runtime.evaluate", map[string]any{
		"expression":    expr,
		"returnByValue": true,
		"awaitPromise":  true,
	})
	if err != nil {
		return platformProfile{}
	}
	var res struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
	}
	if json.Unmarshal(raw, &res) != nil {
		return platformProfile{}
	}
	var s string
	if json.Unmarshal(res.Result.Value, &s) != nil {
		return platformProfile{}
	}
	var p platformProfile
	_ = json.Unmarshal([]byte(s), &p)
	return p
}
