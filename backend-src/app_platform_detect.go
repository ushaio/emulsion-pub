package main

import (
	"context"
	"errors"
	"strings"
	"time"

	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/official"
	"mo-gallery-desktop/services/ops"
)

// CheckOpsAccountLogins 逐个运营账号读取它自己持久化分区里的登录 cookie，判定当前登录态。
//
// 不打开任何窗口：桌面端每个账号的登录态本就落在独立浏览器分区
// `persist:platform-<平台#账号ID>` 里，Electron 主进程用 session.fromPartition 直接读该
// 分区已持久化的 cookie；凭证规则复用各平台登录适配器的 isAuth（与登录成功判定同一套）。
func (a *App) CheckOpsAccountLogins() []ops.OpsAccountLoginStatus {
	if a.OpsAccounts == nil {
		return []ops.OpsAccountLoginStatus{}
	}
	accounts := a.OpsAccounts.List()
	out := make([]ops.OpsAccountLoginStatus, 0, len(accounts))
	for _, account := range accounts {
		out = append(out, a.checkAccountLogin(account))
	}
	return out
}

// CheckOpsAccountLogin 检测单个运营账号的登录态（发布前用，复用同一套判定）。
func (a *App) CheckOpsAccountLogin(accountID string) (ops.OpsAccountLoginStatus, error) {
	if a.OpsAccounts == nil {
		return ops.OpsAccountLoginStatus{}, errors.New("运营账号服务未初始化")
	}
	for _, account := range a.OpsAccounts.List() {
		if account.ID == accountID {
			return a.checkAccountLogin(account), nil
		}
	}
	return ops.OpsAccountLoginStatus{}, errors.New("账号不存在")
}

func (a *App) checkAccountLogin(account ops.OpsPlatformAccount) ops.OpsAccountLoginStatus {
	base := account.Platform
	if i := strings.IndexByte(base, '#'); i >= 0 {
		base = base[:i]
	}
	status := ops.OpsAccountLoginStatus{AccountID: account.ID, Platform: base, CheckedAt: time.Now()}
	switch {
	case account.BindMethod == ops.OpsBindMethodOAuth:
		if account.Connected {
			status.Status, status.Message = "logged_in", "OAuth 已授权"
		} else {
			status.Status, status.Message = "logged_out", "OAuth 未授权"
		}
	case platformWebURLs[base] == "" || (account.BindMethod != ops.OpsBindMethodLogin && strings.TrimSpace(account.Handle) == ""):
		status.Status, status.Message = "no_login", "仅登记，无登录态"
	case base == "wechat_mp" && electronCallbackBase != "":
		ctx, cancel := context.WithTimeout(core.WithWeChatTrace(context.Background(), newPlatformAccountID(), account.ID, "check_login"), 8*time.Second)
		defer cancel()
		_, err := getWeChatWeb(a).pythonAccountClient(account.ID, account.Handle).CheckAuth(ctx, official.WeChatWebSession{})
		switch {
		case err == nil:
			status.Status, status.Message = "logged_in", "已登录"
		case errors.Is(err, official.ErrWeChatNotLoggedIn):
			status.Status, status.Message = "logged_out", err.Error()
		default:
			status.Status, status.Message = "unknown", err.Error()
		}
		core.LogWeChat(ctx, "login.check", map[string]any{"state": status.Status, "message": status.Message})
	default:
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		cookies, err := electronPlatformCookies(ctx, base+"#"+account.ID)
		if err != nil {
			cancel()
			status.Status, status.Message = "unknown", err.Error()
			break
		}
		status.Status, status.Message = platformLoginVerdict(ctx, adapterFor(base), account.ID, cookies, account.Handle)
		cancel()
	}
	return status
}

// platformLoginVerdict 只用 cookie（不打开页面）给出一条登录态结论。
//
// 有 VerifyLoggedIn 的平台（如微博）必须真的拿到账号资料才算已登录——用户手动退出后
// XSRF-TOKEN / login_sid_t 等残留 cookie 仍会命中 isAuth，只看 cookie 名必然误报；
// RequireProfile 平台又没法验证时按「未知」处理，不凭残留 cookie 报已登录。
func platformLoginVerdict(ctx context.Context, adapter *platformLoginAdapter, accountID string, cookies map[string]string, handle string) (string, string) {
	if adapter.VerifyLoggedIn != nil {
		if ok, verified := adapter.VerifyLoggedIn(ctx, accountID, cookies, handle); verified {
			if ok {
				return "logged_in", "已登录"
			}
			return "logged_out", "未登录"
		}
	}
	if adapter.RequireProfile {
		return "unknown", "无法确认登录状态"
	}
	for name, value := range cookies {
		// 空值的认证 cookie 不算登录：小红书写出/退出后 web_session 行可能还在但值为空。
		if value != "" && adapter.isAuth(name) {
			return "logged_in", "已登录"
		}
	}
	return "logged_out", "未登录"
}

// electronPlatformFetch 用某账号持久化分区的 session 发一次 GET，cookie 由 Electron 按域名/路径
// 精确附带（不自己拼 Cookie 头）。返回 HTTP 状态码与响应体。
func electronPlatformFetch(ctx context.Context, key, url string, headers map[string]string) (int, []byte, error) {
	if platformweb.ElectronDebugPort == nil {
		return 0, nil, errors.New("当前运行模式不支持无窗口检测")
	}
	out, err := electronPostCallback("/platform-fetch", map[string]any{"key": key, "url": url, "headers": headers})
	if err != nil {
		return 0, nil, err
	}
	if ok, _ := out["ok"].(bool); !ok {
		message, _ := out["error"].(string)
		if message == "" {
			message = "请求失败"
		}
		return 0, nil, errors.New(message)
	}
	status := 0
	if v, ok := out["status"].(float64); ok {
		status = int(v)
	}
	body, _ := out["body"].(string)
	return status, []byte(body), nil
}

// electronPlatformCookies 读取某个平台账号持久化分区里的全部 cookie。
// 全程不开窗口：Electron 主进程用 session.fromPartition 直接读该分区的 cookie 库。
func electronPlatformCookies(ctx context.Context, key string) (map[string]string, error) {
	if platformweb.ElectronDebugPort == nil {
		return nil, errors.New("当前运行模式不支持无窗口检测")
	}
	out, err := electronPostCallback("/platform-cookies", map[string]any{"key": key})
	if err != nil {
		return nil, err
	}
	if ok, _ := out["ok"].(bool); !ok {
		message, _ := out["error"].(string)
		if message == "" {
			message = "读取登录态失败"
		}
		return nil, errors.New(message)
	}
	rows, _ := out["cookies"].([]any)
	cookies := make(map[string]string, len(rows))
	for _, raw := range rows {
		item, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		name, _ := item["name"].(string)
		value, _ := item["value"].(string)
		if name != "" {
			cookies[name] = value
		}
	}
	return cookies, nil
}
