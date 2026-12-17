package main

import (
	"errors"
	"net/url"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// 平台网页版窗口：在应用内用**独立 WebView** 打开各平台后台。
//
// 为什么不用 iframe：主窗口是 wails.localhost，iframe 里的 mp.weixin.qq.com 属第三方上下文，
// 浏览器（WebView2/Chrome）不会带它的会话 cookie，页面就落到登录页。独立窗口是顶层导航，
// 第一方上下文 + 与登录窗口共用同一个 WebView2 profile，登录态可直接复用。

var platformWebURLs = map[string]string{
	"wechat_mp":   "https://mp.weixin.qq.com/",
	"xiaohongshu": "https://www.xiaohongshu.com/",
	"weibo":       "https://weibo.com/",
	"bilibili":    "https://member.bilibili.com/",
	"douyin":      "https://creator.douyin.com/",
	"zhihu":       "https://www.zhihu.com/creator",
	"shipinhao":   "https://channels.weixin.qq.com/",
	"instagram":   "https://www.instagram.com/",
	"threads":     "https://www.threads.net/",
	"x":           "https://x.com/",
}

// platformWebLoginURLs 是「登录窗口」专用的登录页地址（覆盖内嵌后台首页 URL）。
// 有些平台主页是公开的、不强制登录，直接开主页会“看不到登录框”，故单独指定登录页。
var platformWebLoginURLs = map[string]string{
	// 直接指到 passport 的登录 SPA（标题「登录 - 微博」，进来就是账号密码/扫码登录表单）。
	// 不要再走 https://weibo.com/login.php：它现在 302 到 passport 的 visitor 页，再被
	// 跳回 https://weibo.com/newlogin?…&openLoginLayer=0 —— 那是「微博首页 + 登录/注册按钮」，
	// 并没有打开登录框，用户还得再点一次「登录」，点了又会 window.open 出新窗口。
	"weibo": "https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&url=https%3A%2F%2Fweibo.com%2F",
}

// platformWebExtraURLs 是一个平台除首页与登录页之外，仍属于该账号网页的域名。
// 小红书首页改为 www.xiaohongshu.com 后，图文发布 / 创作中心仍在 creator.xiaohongshu.com。
var platformWebExtraURLs = map[string][]string{
	"xiaohongshu": {"https://creator.xiaohongshu.com/"},
}

// platformPageURLMatches 判断网页 URL 的 host 是否属于该平台的账号页面（首页 / 登录入口 / 额外域名）。
func platformPageURLMatches(platform, rawURL string) bool {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Hostname() == "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	candidates := []string{platformWebURLs[platform], platformWebLoginURLs[platform]}
	candidates = append(candidates, platformWebExtraURLs[platform]...)
	for _, raw := range candidates {
		entry, err := url.Parse(raw)
		if err == nil && entry.Hostname() != "" && strings.EqualFold(host, entry.Hostname()) {
			return true
		}
	}
	return false
}

var platformWebTitles = map[string]string{"wechat_mp": "微信公众号",
	"xiaohongshu": "小红书",
	"weibo":       "微博",
	"bilibili":    "哔哩哔哩创作中心",
	"douyin":      "抖音创作服务平台",
	"zhihu":       "知乎创作中心",
	"shipinhao":   "微信视频号",
	"instagram":   "Instagram",
	"threads":     "Threads",
	"x":           "X",
}

// platformAddDisabled 是「暂时不开放新增账号」的平台 → 给用户看的原因。
//
// 为什么单独一张表、而不直接从 platformWebURLs 里删掉：删掉会连带毁掉**已添加账号**的
// 内嵌网页入口（`AttachPlatformWebView` 也查这张表）。这里的语义只是「不能再加新号」，
// 已有账号的打开网页 / 信息更新 / 退出全部照常。
//
// Meta 系（Instagram / Threads）与 X 的自动化风控过严：接口动不动返回
// `checkpoint_required`（Instagram 会直接指向 /accounts/suspended/），
// 拿不到账号信息还容易把账号本身搞进验证流程，所以先关掉新增入口。
// 将来风控放宽或改成官方 OAuth 后，把这里的条目删掉即可恢复。
var platformAddDisabled = map[string]string{
	"instagram": "Instagram（Meta）风控过严，暂不支持新增账号",
	"threads":   "Threads（Meta）风控过严，暂不支持新增账号",
	"x":         "X 风控过严，暂不支持新增账号",
}

// platformAddBlockedReason 返回该平台不能新增账号的原因；空串表示允许新增。
func platformAddBlockedReason(platform string) string {
	return platformAddDisabled[platform]
}

var (
	platformWebMu      sync.Mutex
	platformWebWindows = map[string]*application.WebviewWindow{}
)

// OpenPlatformWeb 打开（或复用）某个平台的网页版后台窗口。
func (a *App) OpenPlatformWeb(platform string) error {
	slug := strings.TrimSpace(platform)
	url := platformWebURLs[slug]
	if url == "" {
		return errors.New("这个平台没有网页版入口")
	}
	if a == nil || a.wails == nil {
		return errors.New("应用尚未就绪，稍后再试")
	}
	title := platformWebTitles[slug]
	if title == "" {
		title = slug
	}

	platformWebMu.Lock()
	defer platformWebMu.Unlock()
	if win := platformWebWindows[slug]; win != nil {
		win.Show()
		win.Focus()
		return nil
	}
	win := a.wails.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:      "platform-web-" + slug,
		Title:     title + " · 网页版",
		Width:     1200,
		Height:    820,
		MinWidth:  820,
		MinHeight: 600,
		URL:       url,
	})
	platformWebWindows[slug] = win
	win.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		platformWebMu.Lock()
		if platformWebWindows[slug] == win {
			delete(platformWebWindows, slug)
		}
		platformWebMu.Unlock()
	})
	win.Show()
	win.Focus()
	return nil
}
