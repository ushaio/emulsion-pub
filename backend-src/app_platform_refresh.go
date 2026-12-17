package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/official"
	"mo-gallery-desktop/services/ops"
)

// RefreshAccountInfo 读取「当前已打开网页」里的账号信息并回写运营账号（用于自动抓取不准时手动刷新）。
// 需要该账号的窗口/pane 已打开（内嵌 pane 或登录窗口都带 CDP 调试端口）。
func (a *App) RefreshAccountInfo(platform, accountId string) (result *ops.OpsPlatformAccount, resultErr error) {
	base := platform
	if i := strings.IndexByte(platform, '#'); i >= 0 {
		base = platform[:i]
	}
	ctx := context.Background()
	if base == "wechat_mp" {
		ctx = core.WithWeChatTrace(ctx, newPlatformAccountID(), accountId, "refresh_account")
		core.LogWeChat(ctx, "account.refresh_start", nil)
		defer func() {
			core.LogWeChat(ctx, "account.refresh_end", map[string]any{"success": resultErr == nil, "error": resultErr})
		}()
	}
	key := base
	if accountId != "" {
		key = base + "#" + accountId
	}
	port, err := platformweb.DebugPort(key)
	if err != nil {
		return nil, errors.New("请先打开该账号的网页，再点“信息更新”")
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	origin := fmt.Sprintf("http://127.0.0.1:%d", port)
	targets, err := listCDPTargetsAt(ctx, origin)
	if err != nil {
		return nil, err
	}
	// 只选该平台自己的页面：Electron 下所有页面共用一个 CDP 端口，若像以前那样「取第一个 page」，
	// 会选中主窗口本身（标题 Emulsion），把应用页面的信息当成账号信息（曾出现“信息更新成 emulsion 账号”）。
	//
	// 类型要同时接受 page 和 webview：Wails 版内嵌网页是 WebView2 的 page，而 Electron 版内嵌账号
	// 网页是 DOM 里的 <webview>，在 CDP 里 type 是 "webview"。只认 "page" 会找不到已打开的账号网页，
	// 报「没有找到该平台的网页页面」。域名过滤保留，主窗口（127.0.0.1）仍被排除。
	dt := pickRefreshTarget(targets, base, key, platformweb.ElectronDebugPort != nil)
	if dt == nil || dt.WebSocketDebuggerURL == "" {
		return nil, errors.New("没有找到该平台的网页页面，请先打开该账号的网页再点「信息更新」")
	}
	conn, err := dialWeChatCDP(ctx, dt.WebSocketDebuggerURL)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	name, handle, avatar := "", "", ""
	if base == "wechat_mp" {
		controller := getWeChatWeb(a)
		client := controller.client
		if electronCallbackBase != "" {
			client = controller.pythonAccountClient(accountId, controller.expectedWechatUser(accountId))
		}
		cookies, err := conn.getAllCookies(ctx)
		if err != nil {
			return nil, err
		}
		f, err := client.CheckAuth(ctx, official.WeChatWebSession{Cookies: cookies})
		if err != nil {
			return nil, err
		}
		name, handle, avatar = f.NickName, f.UserName, f.AvatarURL
		if f.Valid() {
			if err := controller.vault.SaveFor(accountId, f); err != nil {
				return nil, err
			}
		}
	} else {
		ad := adapterFor(base)
		info := platformProfile{}
		fetchOK := false
		var cookies map[string]string
		if cookies, err = conn.getAllCookiesAll(ctx); err != nil {
			logLW("refresh cookies err platform=%s: %v", base, err)
		}
		fetchAttempted := ad.FetchProfileWithConn != nil || ad.FetchProfile != nil
		if len(cookies) > 0 {
			switch {
			case ad.FetchProfileWithConn != nil:
				if p, ok := ad.FetchProfileWithConn(ctx, conn, cookies); ok {
					info = p
					fetchOK = true
				}
			case ad.FetchProfile != nil:
				if p, ok := ad.FetchProfile(ctx, cookies); ok {
					info = p
					fetchOK = true
				}
			}
		}
		// 有权威接口的平台（公众号 / 小红书 / 微博 / B站 / Instagram）：接口失败就是登录态失效或
		// 取数不可用，**不能**再退回读页面表达式——页面可能是失效前就加载好的旧内容，仍能读到
		// 过期的昵称，从而把「登录已失效」误报成「已更新成功」。只有完全没有权威接口的平台才用页面兜底。
		if info.Name == "" && !fetchAttempted {
			if e := ad.expr(); e != "" {
				info = conn.evalExpr(ctx, e)
			}
		}
		name, handle, avatar = info.Name, info.ID, info.Avatar
		// 取数全空时把现场记进 loginwatch.log：页面地址 + 关键 cookie 是否存在 + 两条路径的结果。
		// 这类失败只在真机出现（风控/接口变更），没有现场就只能靠猜。
		if name == "" && handle == "" && avatar == "" {
			logLW("refresh empty platform=%s url=%s fetchOK=%v cookies=%d sessionid=%v ds_user_id=%v",
				base, dt.URL, fetchOK, len(cookies), cookies["sessionid"] != "", cookies["ds_user_id"] != "")
		}
	}
	if name == "" && handle == "" && avatar == "" {
		// 取不到就给可操作的建议：这类失败多半是平台侧要求验证（Instagram 的 checkpoint_required
		// 会指向 /accounts/suspended/），或页面还没加载到已登录状态，而不是本机读错了。
		return nil, fmt.Errorf("未能读取到账号信息。请确认右侧网页已登录；若平台要求验证（如 Instagram 的风控检查点），请先在网页里完成验证后再点「信息更新」")
	}
	if a.OpsAccounts == nil {
		return nil, errors.New("运营账号服务未初始化")
	}
	for _, acc := range a.OpsAccounts.List() {
		if acc.ID != accountId {
			continue
		}
		if name != "" {
			acc.DisplayName = name
		}
		if handle != "" {
			acc.Handle = handle
		}
		if avatar != "" {
			acc.AvatarURL = avatar
		}
		acc.Connected = true
		saved, e := a.OpsAccounts.Save(acc)
		if e != nil {
			return nil, e
		}
		a.emitEvent("ops:accounts-changed", nil)
		return saved, nil
	}
	return nil, fmt.Errorf("账号不存在: %s", accountId)
}

// pickRefreshTarget 选出该账号实例自己的平台网页 target。
// Electron 的调试桥共用一份全平台列表，必须再按 target.ID（实例 key）限定到当前账号；
// 否则同平台两个账号都同域时会把第一个账号的页面当成第二个账号的。
func pickRefreshTarget(targets []wechatCDPTarget, base, key string, electron bool) *wechatCDPTarget {
	for j := range targets {
		if !platformTargetMatchesAccount(targets[j], key, electron) {
			continue
		}
		if (targets[j].Type != "page" && targets[j].Type != "webview") || strings.HasPrefix(targets[j].URL, "devtools://") {
			continue
		}
		if platformPageURLMatches(base, targets[j].URL) {
			return &targets[j]
		}
	}
	return nil
}
