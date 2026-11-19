package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// TestPickWeChatPublishTargetNeverFallsBackToMainWindow 锁死一条底线：
// CDP 端口上只有「非公众号页面」（典型是主窗口本身）时，必须返回 nil，
// 绝不能像旧实现那样「挑第一个 page」——那会把整个应用导航到公众号登录页。
func TestPickWeChatPublishTargetNeverFallsBackToMainWindow(t *testing.T) {
	targets := []wechatCDPTarget{
		{ID: "main", Type: "page", URL: "http://127.0.0.1:5173/", WebSocketDebuggerURL: "ws://main"},
		{ID: "devtools", Type: "page", URL: "devtools://devtools/bundled/inspector.html", WebSocketDebuggerURL: "ws://devtools"},
		{ID: "worker", Type: "service_worker", URL: "https://mp.weixin.qq.com/sw.js", WebSocketDebuggerURL: "ws://worker"},
		{ID: "pending", Type: "page", URL: "https://mp.weixin.qq.com/"},
	}
	if got := pickWeChatPublishTarget(targets, ""); got != nil {
		t.Fatalf("must not fall back to a non-公众号 page, got %+v", got)
	}
}

// TestPickWeChatPublishTargetPrefersAppMsgID 校验：优先命中带本次草稿 appmsgid 的编辑页，
// 否则退回任意 mp.weixin 页面；page / webview 两种类型都接受（Electron 内嵌网页是 webview）。
func TestPickWeChatPublishTargetPrefersAppMsgID(t *testing.T) {
	targets := []wechatCDPTarget{
		{ID: "main", Type: "page", URL: "http://127.0.0.1:5173/", WebSocketDebuggerURL: "ws://main"},
		{ID: "home", Type: "webview", URL: "https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=abc", WebSocketDebuggerURL: "ws://home"},
		{ID: "edit", Type: "page", URL: "https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&appmsgid=123456&token=abc", WebSocketDebuggerURL: "ws://edit"},
	}
	if got := pickWeChatPublishTarget(targets, ""); got == nil || got.ID != "home" {
		t.Fatalf("expected first 公众号 page, got %+v", got)
	}
	if got := pickWeChatPublishTarget(targets, "123456"); got == nil || got.ID != "edit" {
		t.Fatalf("expected edit page matching appmsgid, got %+v", got)
	}
}

// TestWechatPublishConnRejectsMainWindowOnly 直接覆盖 bug 现场：CDP 端口上只有主窗口页面时，
// wechatPublishConn 必须报错而不是连过去（连过去后 runWeChatPublish 就会 Page.navigate 主窗口）。
func TestWechatPublishConnRejectsMainWindowOnly(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`[{"type":"page","url":"http://127.0.0.1:5173/","webSocketDebuggerUrl":"ws://127.0.0.1:1/page"}]`))
	}))
	defer server.Close()

	_, portStr, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := wechatPublishConn(context.Background(), port, "")
	if conn != nil {
		conn.Close()
	}
	if err == nil {
		t.Fatal("expected an error for main-window-only targets, got a connection")
	}
}
