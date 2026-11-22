package main

import (
	"context"
	"encoding/json"
)

// PlatformConn 抽象「驱动单个平台网页」的连接。
//
// Wails / WebView2 模式下由 CDP 实现（wechatCDPConn）；
// Electron 模式下由宿主注入的桥实现（后续阶段接入，见 docs/SECURITY-HARDENING-T1.md S1 方案 B）。
// 上层调用点只依赖这组方法，从而可以在不改业务逻辑的前提下替换底层传输。
type PlatformConn interface {
	Close()
	call(ctx context.Context, method string, params any) (json.RawMessage, error)
	getAllCookies(ctx context.Context) (map[string]string, error)
	getAllCookiesAll(ctx context.Context) (map[string]string, error)
	evalExpr(ctx context.Context, expr string) platformProfile
}

var _ PlatformConn = (*wechatCDPConn)(nil)
