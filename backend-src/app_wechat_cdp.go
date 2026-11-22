package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"sync"

	"github.com/coder/websocket"

	"mo-gallery-desktop/platformweb"
)

// 公众号会话捕获：走该账号 WebView2 实例自带的 CDP（DevTools）端点。
//
// 统一之后，公众号的登录窗口与内嵌 pane 都由 platformweb 创建：每个实例（`wechat_mp#<账号ID>`）
// 有独立的 user-data folder 和独立的 `--remote-debugging-port`（见 platformweb.DebugPort），
// 所以这里一律**按端口**取会话，不再依赖应用级的 9333（那是单账号时代、登录窗口寄生在主窗口
// 默认 profile 里的做法）。好处是同一平台多账号时，各自抓各自 profile 的 cookie，互不串。
//
// 为什么不注入页面脚本：Wails 的 ExecJS 在外部站点窗口里永远不执行。CDP 是 WebView2 自带的
// 调试端点，能列 target、能 `Network.getAllCookies` 直接读 httpOnly cookie（不受页面 CSP 限制）。
// 拿到会话后交给 Go 侧 `official.WeChatWebClient` 重放发布，不再依赖页面内 JS。

const wechatCDPMatchHost = "mp.weixin.qq.com"

type wechatCDPTarget struct {
	ID                   string `json:"id"`
	Type                 string `json:"type"`
	Title                string `json:"title"`
	URL                  string `json:"url"`
	WebSocketDebuggerURL string `json:"webSocketDebuggerUrl"`
}

// captureWeChatCookiesAt 从指定实例的 CDP 端口读一份公众号 cookie。
//
// 优先挑 URL 里带 token 的 mp.weixin.qq.com target（顺手把 token 也取出来，省一次首页请求）；
// 没有就挑任意 page target —— cookie 属于该实例的 profile，从哪个 target 读都一样。
// 返回 ok=false 表示"这个 profile 里还没有公众号 cookie"（未登录），不是错误。
func captureWeChatCookiesAt(ctx context.Context, port int) (map[string]string, string, bool, error) {
	if port <= 0 {
		return nil, "", false, fmt.Errorf("网页实例尚未就绪")
	}
	origin := fmt.Sprintf("http://127.0.0.1:%d", port)
	targets, err := listCDPTargetsAt(ctx, origin)
	if err != nil {
		return nil, "", false, err
	}
	var dialTarget *wechatCDPTarget
	urlToken := ""
	for i := range targets {
		t := &targets[i]
		if t.Type != "page" || !strings.Contains(t.URL, wechatCDPMatchHost) {
			continue
		}
		if u, e := url.Parse(t.URL); e == nil {
			if tk := u.Query().Get("token"); tk != "" {
				dialTarget = t
				urlToken = tk
				break
			}
		}
		if dialTarget == nil {
			dialTarget = t
		}
	}
	// 「随便挑第一个 page」的兜底只对 Wails 成立（一个实例一个端口，读哪个 target 都是该实例
	// 的 cookie）。Electron sidecar 下所有页面共用一个 CDP 端口，第一个 page 往往是主窗口，
	// 从这里读会拿到应用自身的 cookie —— 所以 Electron 下没找到公众号页面就直接判定“还没读到”。
	if dialTarget == nil && platformweb.ElectronDebugPort == nil {
		for i := range targets {
			if targets[i].Type == "page" {
				dialTarget = &targets[i]
				break
			}
		}
	}
	if dialTarget == nil || dialTarget.WebSocketDebuggerURL == "" {
		return nil, "", false, nil
	}

	conn, err := dialWeChatCDP(ctx, dialTarget.WebSocketDebuggerURL)
	if err != nil {
		return nil, "", false, err
	}
	defer conn.Close()

	cookies, err := conn.getAllCookies(ctx)
	if err != nil {
		return nil, "", false, err
	}
	if len(cookies) == 0 {
		return nil, "", false, nil
	}
	return cookies, urlToken, true, nil
}

// ─── 极简 CDP 客户端（JSON-RPC over WebSocket）─────────────────────────

type wechatCDPConn struct {
	c      *websocket.Conn
	mu     sync.Mutex
	nextID int
}

func dialWeChatCDP(ctx context.Context, wsURL string) (PlatformConn, error) {
	// Electron 模式：目标以 "electron:<key>" 表示，连接走主进程平台调试桥，不再开全局 CDP 端口。
	if strings.HasPrefix(wsURL, "electron:") {
		return newElectronPlatformConn(strings.TrimPrefix(wsURL, "electron:")), nil
	}
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		return nil, fmt.Errorf("连接公众号 devtools 失败: %w", err)
	}
	// getAllCookies 的结果可能很大，放宽读上限。
	conn.SetReadLimit(8 << 20)
	return &wechatCDPConn{c: conn}, nil
}

func (c *wechatCDPConn) Close() {
	_ = c.c.Close(websocket.StatusNormalClosure, "")
}

func (c *wechatCDPConn) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.nextID++
	id := c.nextID
	req := map[string]any{"id": id, "method": method}
	if params != nil {
		req["params"] = params
	}
	payload, _ := json.Marshal(req)
	if err := c.c.Write(ctx, websocket.MessageText, payload); err != nil {
		return nil, err
	}
	for {
		_, data, err := c.c.Read(ctx)
		if err != nil {
			return nil, err
		}
		var msg struct {
			ID     int             `json:"id"`
			Method string          `json:"method"`
			Result json.RawMessage `json:"result"`
			Error  *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(data, &msg) != nil {
			continue
		}
		if msg.Method != "" && msg.ID == 0 {
			continue // 事件推送，跳过
		}
		if msg.ID != id {
			continue // 不是本次请求的回执
		}
		if msg.Error != nil {
			return nil, fmt.Errorf("CDP %s 失败: %s", method, msg.Error.Message)
		}
		return msg.Result, nil
	}
}

func (c *wechatCDPConn) getAllCookies(ctx context.Context) (map[string]string, error) {
	type cookieList struct {
		Cookies []struct {
			Name   string `json:"name"`
			Value  string `json:"value"`
			Domain string `json:"domain"`
		} `json:"cookies"`
	}
	raw, err := c.call(ctx, "Network.getAllCookies", nil)
	if err != nil {
		raw, err = c.call(ctx, "Storage.getCookies", map[string]any{})
		if err != nil {
			return nil, err
		}
	}
	var res cookieList
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(res.Cookies))
	for _, ck := range res.Cookies {
		if strings.Contains(ck.Domain, "weixin.qq.com") {
			out[ck.Name] = ck.Value
		}
	}
	return out, nil
}

// getAllCookiesAll 返回该 WebView2 profile 的全部 cookie（不按域名过滤，通用平台登录检测用）。
func (c *wechatCDPConn) getAllCookiesAll(ctx context.Context) (map[string]string, error) {
	type cookieList struct {
		Cookies []struct {
			Name   string `json:"name"`
			Value  string `json:"value"`
			Domain string `json:"domain"`
		} `json:"cookies"`
	}
	raw, err := c.call(ctx, "Network.getAllCookies", nil)
	if err != nil {
		raw, err = c.call(ctx, "Storage.getCookies", map[string]any{})
		if err != nil {
			return nil, err
		}
	}
	var res cookieList
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(res.Cookies))
	for _, ck := range res.Cookies {
		out[ck.Name] = ck.Value
	}
	return out, nil
}
