package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/coder/websocket"
)

type wechatCDPTarget struct {
	ID                   string `json:"id"`
	Type                 string `json:"type"`
	Title                string `json:"title"`
	URL                  string `json:"url"`
	WebSocketDebuggerURL string `json:"webSocketDebuggerUrl"`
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
