package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"mo-gallery-desktop/platformweb"
)

// electronPlatformTargets 列出 Electron 侧当前可驱动的平台网页（登录视图 / 平台窗口 / 内嵌 pane），
// 由主进程经 -electron-callback 的 /platform-debug-targets 返回。
func electronPlatformTargets(ctx context.Context) ([]wechatCDPTarget, error) {
	out, err := electronPostCallback("/platform-debug-targets", map[string]any{})
	if err != nil {
		return nil, err
	}
	rows, _ := out["data"].([]any)
	targets := make([]wechatCDPTarget, 0, len(rows))
	for _, raw := range rows {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		key, _ := m["key"].(string)
		if key == "" {
			continue
		}
		t := "page"
		if v, ok := m["type"].(string); ok && v != "" {
			t = v
		}
		title, _ := m["title"].(string)
		url, _ := m["url"].(string)
		targets = append(targets, wechatCDPTarget{
			ID:                   key,
			Type:                 t,
			Title:                title,
			URL:                  url,
			WebSocketDebuggerURL: "electron:" + key,
		})
	}
	return targets, nil
}

// electronPlatformConn 是 PlatformConn 的 Electron 实现：把 CDP 方法名透传给主进程，
// 由主进程对该 key 对应的 webContents.debugger 执行。这样上层业务逻辑（仍按 CDP 方法名）
// 不用改，但不再需要全局 remote-debugging-port。
type electronPlatformConn struct {
	key string
}

func newElectronPlatformConn(key string) *electronPlatformConn {
	return &electronPlatformConn{key: key}
}

func (c *electronPlatformConn) Close() {}

func (c *electronPlatformConn) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	out, err := electronPostCallbackContext(ctx, "/platform-debug-send", map[string]any{
		"key":    c.key,
		"method": method,
		"params": params,
	})
	if err != nil {
		return nil, err
	}
	if ok, _ := out["ok"].(bool); !ok {
		msg := "平台调试桥调用失败"
		if s, _ := out["error"].(string); s != "" {
			msg = s
		}
		return nil, fmt.Errorf("CDP %s 失败: %s", method, msg)
	}
	return json.Marshal(out["result"])
}

func (c *electronPlatformConn) cookies(ctx context.Context, onlyWeixin bool) (map[string]string, error) {
	raw, err := c.call(ctx, "Network.getAllCookies", nil)
	if err != nil {
		raw, err = c.call(ctx, "Storage.getCookies", map[string]any{})
		if err != nil {
			return nil, err
		}
	}
	return parseCDPCookies(raw, onlyWeixin)
}

func (c *electronPlatformConn) getAllCookies(ctx context.Context) (map[string]string, error) {
	return c.cookies(ctx, true)
}

func (c *electronPlatformConn) getAllCookiesAll(ctx context.Context) (map[string]string, error) {
	return c.cookies(ctx, false)
}

func (c *electronPlatformConn) evalExpr(ctx context.Context, expr string) platformProfile {
	return platformEvalExpr(ctx, c, expr)
}

// loginListTargets 在 Electron 模式下走原生桥列目标，Wails/WebView2 下仍走 CDP。
func loginListTargets(ctx context.Context, key, origin string) ([]wechatCDPTarget, error) {
	if platformweb.ElectronDebugPort != nil {
		return electronPlatformTargets(ctx)
	}
	return listCDPTargetsAt(ctx, origin)
}

// platformTargetMatchesAccount 判断一个平台调试目标是否属于当前账号实例。
// Electron 的 /platform-debug-targets 是全进程共用的一份列表，target.ID 就是实例 key；
// Wails 模式每个实例独立端口，不需要按 key 过滤。
func platformTargetMatchesAccount(target wechatCDPTarget, key string, electron bool) bool {
	return !electron || target.ID == key
}

// parseCDPCookies 解析 Network.getAllCookies / Storage.getCookies 的返回。
func parseCDPCookies(raw json.RawMessage, onlyWeixin bool) (map[string]string, error) {
	type cookieList struct {
		Cookies []struct {
			Name   string `json:"name"`
			Value  string `json:"value"`
			Domain string `json:"domain"`
		} `json:"cookies"`
	}
	var res cookieList
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(res.Cookies))
	for _, ck := range res.Cookies {
		if onlyWeixin && !strings.Contains(ck.Domain, "weixin.qq.com") {
			continue
		}
		out[ck.Name] = ck.Value
	}
	return out, nil
}

var _ PlatformConn = (*electronPlatformConn)(nil)
