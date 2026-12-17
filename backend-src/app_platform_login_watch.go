package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/official"
	"mo-gallery-desktop/services/ops"
)

var authCookieRe = regexp.MustCompile(`(?i)(session|sess|token|sid|ticket|auth|login|passport|sso|userid|web_session|sessdata)`)

//go:embed wechat_login_page.js
var wechatLoginPage string

func observeWechatLoginPage(ctx context.Context, conn PlatformConn) {
	var probe struct {
		Official  bool
		PagePath  string
		Notice    string
		QRPresent bool
		Scanned   bool
		Expired   bool
	}
	value, err := xhsEvalString(ctx, conn, "("+wechatLoginPage+")()")
	if err == nil {
		err = json.Unmarshal([]byte(value), &probe)
	}
	fields := map[string]any{"official": probe.Official, "pagePath": probe.PagePath, "notice": probe.Notice, "qrPresent": probe.QRPresent, "scanned": probe.Scanned, "expired": probe.Expired}
	if err != nil {
		fields["error"] = err
	}
	core.ObserveWeChat(ctx, "login.page", fields)
}

func isLoginURL(u string) bool {
	l := strings.ToLower(u)
	return strings.Contains(l, "login") || strings.Contains(l, "passport") || strings.Contains(l, "signin") || strings.Contains(l, "sso")
}

func matchesLoginPage(target wechatCDPTarget, platform, key string, electron bool) bool {
	if target.Type != "page" || (electron && target.ID != key) {
		return false
	}
	page, err := url.Parse(target.URL)
	if err != nil || page.Hostname() == "" {
		return false
	}
	for _, address := range []string{platformWebLoginURLs[platform], platformWebURLs[platform]} {
		entry, err := url.Parse(address)
		if err == nil && strings.EqualFold(page.Hostname(), entry.Hostname()) {
			return true
		}
	}
	return false
}

func logLW(format string, args ...any) {
	dir := config.LogDir()
	_ = os.MkdirAll(dir, 0o755)
	f, err := os.OpenFile(filepath.Join(dir, "loginwatch.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s\n", time.Now().Format("2006-01-02 15:04:05.000"), fmt.Sprintf(format, args...))
}

// listCDPTargetsAt 列出某个 CDP 端口上的 page target。
// Electron 模式下统一走主进程「平台调试桥」（只列平台视图），不再连全局 remote-debugging-port。
func listCDPTargetsAt(ctx context.Context, origin string) ([]wechatCDPTarget, error) {
	if platformweb.ElectronDebugPort != nil {
		return electronPlatformTargets(ctx)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/json", nil)
	if err != nil {
		return nil, err
	}
	resp, err := core.HTTPClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("CDP /json 返回 %d", resp.StatusCode)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var ts []wechatCDPTarget
	if err := json.Unmarshal(body, &ts); err != nil {
		return nil, err
	}
	return ts, nil
}

type platformProfile struct {
	Name   string `json:"name"`
	Avatar string `json:"avatar"`
	ID     string `json:"id"`
}

// readPlatformProfile 尽力从当前页面/接口读取昵称/头像/ID（先接口、再页面表达式）。
func readPlatformProfile(ctx context.Context, adapter *platformLoginAdapter, conn PlatformConn, cookies map[string]string) platformProfile {
	info := platformProfile{}
	switch {
	case adapter.FetchProfileWithConn != nil:
		if p, ok := adapter.FetchProfileWithConn(ctx, conn, cookies); ok {
			info = p
		}
	case adapter.FetchProfile != nil:
		if p, ok := adapter.FetchProfile(ctx, cookies); ok {
			info = p
		}
	}
	if info.Name == "" {
		if e := adapter.expr(); e != "" {
			info = conn.evalExpr(ctx, e)
		}
	}
	return info
}

// evalProfile 尽力从当前登录页读取昵称/头像/ID（通用启发式，失败返回空）。

// runPlatformLogin 轮询该实例的 CDP，判定登录是否完成，并把每一步写回会话状态。
//
// 判定逻辑与改造前逐条一致：公众号走 official.CheckAuth（昵称 / user_name / 头像更准）；
// 其它平台用「认证类 cookie 值变化」，取不到名字再缓冲两轮。变化的只是「谁在看」——
// 过去没人能观测，现在过程态进会话状态机、终态经 `ops:platform-login` 广播，
// 调用方（任一入口的弹窗）据此关窗、提示并选中新账号。
func (a *App) runPlatformLogin(ctx context.Context, s *platformLoginSession) {
	core.LogWeChat(ctx, "login.start", nil)
	logLW("login session start sid=%s key=%s platform=%s account=%s", s.id, s.key, s.platform, s.accountID)
	adapter := adapterFor(s.platform)
	// 各平台登录方式不同（微信系扫码 / 小红书抖音短信验证码 / Instagram X 账号密码），
	// 提示文案随平台走，不再对所有平台都写「等待扫码登录」。
	hint := adapter.hint()
	var baseline map[string]string
	gotBaseline := false
	emptyNameRounds := 0
	portMisses := 0

	// 过程态只在真正变化时广播，避免每个轮询周期都推一条事件给前端。
	scan := func(message string) {
		if s.setState(platformLoginScanning, message) {
			a.emitPlatformLogin(s)
		}
	}

	// 立刻把「怎么登录」告诉用户，不用等第一次轮询（2s 后）：弹窗一打开状态行就是
	// 该平台的真实登录方式，而不是一段占位文案。
	scan(hint)

	for i := 0; i < platformLoginMaxRounds; i++ {
		select {
		case <-ctx.Done():
			return
		case <-time.After(platformLoginPollInterval):
		}
		port, err := platformweb.DebugPort(s.key)
		if err != nil {
			// 连续几次取不到端口 = 窗口被用户关掉了。我们在成功 / 取消 / 超时后
			// 都已先写终态再关窗，所以这里不会误伤正常收尾。
			portMisses++
			core.ObserveWeChat(ctx, "login.connection", map[string]any{"step": "debugport", "error": err})
			if portMisses >= platformLoginPortMissLimit {
				if s.finish(platformLoginCanceled, "登录窗口已关闭") {
					a.emitPlatformLogin(s)
				}
				return
			}
			logLW("debugport err key=%s: %v", s.key, err)
			continue
		}
		portMisses = 0
		origin := fmt.Sprintf("http://127.0.0.1:%d", port)
		targets, err := loginListTargets(ctx, s.key, origin)
		if err != nil {
			logLW("targets err port=%d: %v", port, err)
			core.ObserveWeChat(ctx, "login.connection", map[string]any{"step": "targets", "error": err})
			continue
		}
		var dt *wechatCDPTarget
		for j := range targets {
			if targets[j].Type != "page" {
				continue
			}
			// Electron 的 CDP 端口会同时暴露主窗口等 target；优先挑 URL 命中该平台域名的页面。
			if matchesLoginPage(targets[j], s.platform, s.key, platformweb.ElectronDebugPort != nil) {
				dt = &targets[j]
				break
			}
			// 「第一个 page」兜底只对 Wails 成立（一实例一端口，第一个 page 就是该账号窗口）。
			// Electron sidecar 下所有页面共用一个端口，第一个 page 往往是主窗口，拿它读 cookie
			// 会读到应用自身的登录态、误判平台已登录并建出假账号，所以 Electron 下不做这个兜底。
			if dt == nil && platformweb.ElectronDebugPort == nil {
				dt = &targets[j]
			}
		}
		if dt == nil || dt.WebSocketDebuggerURL == "" {
			core.ObserveWeChat(ctx, "login.connection", map[string]any{"step": "no_target", "targetCount": len(targets)})
			logLW("no target port=%d targets=%d", port, len(targets))
			scan(hint)
			continue
		}
		conn, err := dialWeChatCDP(ctx, dt.WebSocketDebuggerURL)
		if err != nil {
			logLW("dial err: %v", err)
			core.ObserveWeChat(ctx, "login.connection", map[string]any{"step": "connect", "error": err})
			continue
		}
		var cookies map[string]string
		var cerr error
		if s.platform == "wechat_mp" {
			observeWechatLoginPage(ctx, conn)
			cookies, cerr = conn.getAllCookies(ctx)
		} else {
			cookies, cerr = conn.getAllCookiesAll(ctx)
		}
		if cerr != nil || len(cookies) == 0 {
			core.ObserveWeChat(ctx, "login.cookies", map[string]any{"count": len(cookies), "error": cerr})
			logLW("cookies=%d err=%v", len(cookies), cerr)
			conn.Close()
			scan(hint)
			continue
		}
		if s.platform == "wechat_mp" {
			controller := getWeChatWeb(a)
			client := controller.client
			if electronCallbackBase != "" {
				client = controller.pythonAccountClient(s.accountID, controller.expectedWechatUser(s.accountID))
			}
			final, e := client.CheckAuth(ctx, official.WeChatWebSession{Cookies: cookies})
			conn.Close()
			if e != nil || final.UserName == "" {
				core.ObserveWeChat(ctx, "login.auth", map[string]any{"verified": false, "error": e, "hasIdentity": final.UserName != ""})
				if e != nil && electronCallbackBase != "" {
					scan(e.Error())
				} else {
					scan(hint)
				}
				continue
			}
			// 会话按账号落盘：发布矩阵 / 内嵌网页都从这份会话取，与账号记录一一对应。
			if final.Valid() {
				err := getWeChatWeb(a).vault.SaveFor(s.accountID, final)
				core.LogWeChat(ctx, "login.session_saved", map[string]any{"success": err == nil, "error": err})
			}
			core.LogWeChat(ctx, "login.auth", map[string]any{"verified": true})
			s.setProfile(final.NickName, final.UserName, final.AvatarURL)
			a.applyWechatLoginResult(ctx, s.accountID, final.NickName, final.UserName, final.AvatarURL)
			s.finish(platformLoginSuccess, "")
			a.emitPlatformLogin(s)
			a.closePlatformWindow(s.key)
			logLW("login success sid=%s account=%s user=%s", s.id, s.accountID, final.UserName)
			return
		}
		// 通用平台：第一次拿到 cookie 作为基线；之后「认证类 cookie 值变化」即认为登录成功。
		curURL := dt.URL
		if adapter.RequireProfile || adapter.LoginProfileExpr != "" {
			var info platformProfile
			if adapter.LoginProfileExpr != "" {
				info = conn.evalExpr(ctx, adapter.LoginProfileExpr)
			} else {
				info = readPlatformProfile(ctx, adapter, conn, cookies)
			}
			if ctx.Err() != nil {
				conn.Close()
				return
			}
			if info.Name != "" {
				logLW("profile login platform=%s url=%s name=%q id=%q", s.platform, curURL, info.Name, info.ID)
				conn.Close()
				s.setProfile(info.Name, info.ID, info.Avatar)
				a.createPlatformAccount(s.accountID, s.platform, info.Name, info.ID, info.Avatar)
				s.finish(platformLoginSuccess, "")
				a.emitPlatformLogin(s)
				a.closePlatformWindow(s.key)
				return
			}
			logLW("profile pending platform=%s url=%s cookies=%d", s.platform, curURL, len(cookies))
			conn.Close()
			scan(hint)
			continue
		}
		if !gotBaseline {
			baseline = cookies
			gotBaseline = true
			logLW("baseline platform=%s url=%s cookies=%d", s.platform, curURL, len(cookies))
			conn.Close()
			scan(hint)
			continue
		}
		loggedIn := false
		for k, v := range cookies {
			if v == "" {
				continue
			}
			if adapter.isAuth(k) {
				if bv, ok := baseline[k]; !ok || bv != v {
					loggedIn = true
					logLW("signal cookie platform=%s name=%s changed", s.platform, k)
					break
				}
			}
		}
		if !loggedIn {
			logLW("wait platform=%s url=%s cookies=%d", s.platform, curURL, len(cookies))
			conn.Close()
			scan(hint)
			continue
		}
		info := readPlatformProfile(ctx, adapter, conn, cookies)
		// 登录判定用的是「认证 cookie 变化」，那一刻会话可能还没在服务端生效
		// （Instagram / X 这类 SPA 尤其明显），立刻取数会拿到空值，账号就被建成占位名。
		// 这里给两轮缓冲（约 4s）再落定，取不到才退回占位名。
		if info.Name == "" && emptyNameRounds < 2 {
			emptyNameRounds++
			logLW("logged-in but empty name, retry platform=%s round=%d", s.platform, emptyNameRounds)
			conn.Close()
			scan("已登录，正在读取账号资料")
			continue
		}
		logLW("logged-in platform=%s name=%q id=%q avatar=%q", s.platform, info.Name, info.ID, info.Avatar)
		conn.Close()
		name := info.Name
		if name == "" {
			name = platformWebTitles[s.platform]
			if name == "" {
				name = s.platform
			}
			name += "账号"
		}
		s.setProfile(name, info.ID, info.Avatar)
		a.createPlatformAccount(s.accountID, s.platform, name, info.ID, info.Avatar)
		s.finish(platformLoginSuccess, "")
		a.emitPlatformLogin(s)
		a.closePlatformWindow(s.key)
		return
	}
	// 轮询用尽仍未登录：写超时终态并关窗，避免留下一个没人看、用户却以为还有效的窗口。
	if s.finish(platformLoginTimeout, "登录超时，请重试") {
		a.emitPlatformLogin(s)
		a.closePlatformWindow(s.key)
	}
}

// applyWechatLoginResult 把登录拿到的公众号信息回写到该账号记录（不存在则创建）。
func (a *App) applyWechatLoginResult(ctx context.Context, accountId, nick, user, avatar string) {
	if a.OpsAccounts == nil || accountId == "" {
		core.LogWeChat(ctx, "login.account_saved", map[string]any{"success": false, "error": "account service or account ID unavailable"})
		return
	}
	name := nick
	if name == "" {
		name = "公众号账号"
	}
	for _, acc := range a.OpsAccounts.List() {
		if acc.ID != accountId {
			continue
		}
		if nick != "" {
			acc.DisplayName = nick
		}
		if user != "" {
			acc.Handle = user
		}
		if avatar != "" {
			acc.AvatarURL = avatar
		}
		acc.Connected = true
		_, err := a.OpsAccounts.Save(acc)
		core.LogWeChat(ctx, "login.account_saved", map[string]any{"success": err == nil, "error": err})
		if err == nil {
			a.emitEvent("ops:accounts-changed", nil)
		}
		return
	}
	_, err := a.OpsAccounts.Create(ops.OpsPlatformAccount{
		ID: accountId, Platform: "wechat_mp", DisplayName: name, Handle: user,
		AvatarURL: avatar, BindMethod: "login", Connected: true,
	})
	core.LogWeChat(ctx, "login.account_saved", map[string]any{"success": err == nil, "error": err})
	if err == nil {
		a.emitEvent("ops:accounts-changed", nil)
	}
}

// createPlatformAccount 登录成功后为通用平台创建账号记录（ID 与 profile 目录一致）。
func (a *App) createPlatformAccount(accountId, platform, name, handle, avatar string) {
	if a.OpsAccounts == nil || accountId == "" {
		return
	}
	if _, err := a.OpsAccounts.Create(ops.OpsPlatformAccount{
		ID: accountId, Platform: platform, DisplayName: name, Handle: handle,
		AvatarURL: avatar, BindMethod: "login", Connected: true,
	}); err == nil {
		a.emitEvent("ops:accounts-changed", nil)
	}
}
