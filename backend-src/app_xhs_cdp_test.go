package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"mo-gallery-desktop/platformweb"
)

func TestXhsComposeConnWaitsForStartupAndNavigatesOnce(t *testing.T) {
	var lists, handshakes, navigations atomic.Int32
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/json" {
			switch lists.Add(1) {
			case 1:
				_, _ = w.Write([]byte(`[]`))
			case 2:
				_, _ = w.Write([]byte(`[{"type":"page","url":"https://creator.xiaohongshu.com/"}]`))
			default:
				_ = json.NewEncoder(w).Encode([]wechatCDPTarget{{
					Type: "page", URL: "https://creator.xiaohongshu.com/", WebSocketDebuggerURL: "ws://" + r.Host + "/page",
				}})
			}
			return
		}
		if handshakes.Add(1) == 1 {
			http.Error(w, "page still starting", http.StatusServiceUnavailable)
			return
		}
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.CloseNow()
		for {
			_, data, err := ws.Read(r.Context())
			if err != nil {
				return
			}
			var call struct {
				ID     int    `json:"id"`
				Method string `json:"method"`
				Params struct {
					URL string `json:"url"`
				} `json:"params"`
			}
			if err := json.Unmarshal(data, &call); err != nil {
				t.Error(err)
				return
			}
			if call.Method == "Page.navigate" {
				navigations.Add(1)
				if call.Params.URL != xhsComposeURL {
					t.Errorf("unexpected destination: %s", call.Params.URL)
				}
			}
			response, _ := json.Marshal(map[string]any{"id": call.ID, "result": map[string]any{}})
			if err := ws.Write(r.Context(), websocket.MessageText, response); err != nil {
				return
			}
		}
	}))
	// 分配端口后先关闭监听，复现窗口已经有端口号但 CDP 连接被拒绝的阶段。
	addr := server.Listener.Addr().String()
	port := server.Listener.Addr().(*net.TCPAddr).Port
	_ = server.Listener.Close()
	started := make(chan error, 1)
	go func() {
		timer := time.NewTimer(150 * time.Millisecond)
		defer timer.Stop()
		<-timer.C
		listener, err := net.Listen("tcp", addr)
		if err == nil {
			server.Listener = listener
			server.Start()
		}
		started <- err
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, err := xhsComposeConn(ctx, port, "")
	startErr := <-started
	if startErr == nil {
		defer server.Close()
	}
	if conn != nil {
		defer conn.Close()
	}
	if startErr != nil {
		t.Fatal(startErr)
	}
	if err != nil {
		t.Fatalf("startup should recover: %v", err)
	}
	// 继续使用连接，确认取消就绪阶段的 context 没有关闭已建立的 WebSocket。
	if _, err := conn.call(ctx, "Runtime.enable", map[string]any{}); err != nil {
		t.Fatalf("connection unusable after startup: %v", err)
	}
	if lists.Load() != 4 || handshakes.Load() != 2 || navigations.Load() != 1 {
		t.Fatalf("lists=%d handshakes=%d navigations=%d", lists.Load(), handshakes.Load(), navigations.Load())
	}
}

func TestXhsWaitPageConnTimesOutWithoutTarget(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`[]`))
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	conn, _, err := xhsWaitPageConn(ctx, server.URL, "")
	if conn != nil || !errors.Is(err, context.DeadlineExceeded) || !strings.Contains(err.Error(), "尚无可连接") {
		t.Fatalf("expected bounded wait with target diagnostic, conn=%v err=%v", conn, err)
	}
}

func TestXhsWaitPageConnCancellationInterruptsRequest(t *testing.T) {
	requested := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(requested)
		<-r.Context().Done()
	}))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, _, err := xhsWaitPageConn(ctx, server.URL, "")
		done <- err
	}()
	select {
	case <-requested:
	case <-time.After(2 * time.Second):
		t.Fatal("request did not start")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected cancellation, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("cancellation did not interrupt request")
	}
}

func TestXhsPickPageTargetSkipsIncompleteTargets(t *testing.T) {
	targets := []wechatCDPTarget{
		{ID: "devtools", Type: "page", URL: "devtools://devtools", WebSocketDebuggerURL: "ws://devtools"},
		{ID: "worker", Type: "service_worker", URL: xhsComposeURL, WebSocketDebuggerURL: "ws://worker"},
		{ID: "pending", Type: "page", URL: xhsComposeURL},
		{ID: "fallback", Type: "page", URL: "about:blank", WebSocketDebuggerURL: "ws://fallback"},
		{ID: "creator", Type: "page", URL: "https://creator.xiaohongshu.com", WebSocketDebuggerURL: "ws://creator"},
		{ID: "compose", Type: "page", URL: xhsComposeURL, WebSocketDebuggerURL: "ws://compose"},
	}
	// 第 4 个用例（只有 about:blank 的 page）必须返回 nil：旧实现会把它当兜底返回，
	// 但 Electron 下这个“第一个 page”就是主窗口，导航过去会把整个应用变成小红书登录页。
	for _, tc := range []struct {
		count int
		want  string
	}{{3, ""}, {4, ""}, {5, "creator"}, {6, "compose"}} {
		got := xhsPickPageTarget(targets[:tc.count], "")
		if tc.want == "" {
			if got != nil {
				t.Fatalf("expected no usable target, got %+v", got)
			}
		} else if got == nil || got.ID != tc.want {
			t.Fatalf("expected %s, got %+v", tc.want, got)
		}
	}
}

func TestXhsPickPageTargetAcceptsHomepage(t *testing.T) {
	targets := []wechatCDPTarget{
		{ID: "evil", Type: "page", URL: "https://www.xiaohongshu.com.evil.example/", WebSocketDebuggerURL: "ws://evil"},
		{ID: "homepage", Type: "page", URL: "https://www.xiaohongshu.com/explore", WebSocketDebuggerURL: "ws://home"},
	}
	got := xhsPickPageTarget(targets, "")
	if got == nil || got.ID != "homepage" {
		t.Fatalf("应接受 www.xiaohongshu.com 首页 target，实际 %+v", got)
	}
}

func TestXhsPickPageTargetFiltersByAccountKeyInElectron(t *testing.T) {
	old := platformweb.ElectronDebugPort
	platformweb.ElectronDebugPort = func(string) (int, error) { return 1, nil }
	t.Cleanup(func() { platformweb.ElectronDebugPort = old })

	targets := []wechatCDPTarget{
		{ID: "xiaohongshu#account-1", Type: "page", URL: "https://www.xiaohongshu.com/explore", WebSocketDebuggerURL: "electron:xiaohongshu#account-1"},
		{ID: "xiaohongshu#account-2", Type: "page", URL: "https://www.xiaohongshu.com/explore", WebSocketDebuggerURL: "electron:xiaohongshu#account-2"},
	}
	got := xhsPickPageTarget(targets, "xiaohongshu#account-2")
	if got == nil || got.ID != "xiaohongshu#account-2" {
		t.Fatalf("应选当前账号的 target，实际 %+v", got)
	}
	if got := xhsPickPageTarget(targets, "xiaohongshu#missing"); got != nil {
		t.Fatalf("没有当前账号的 target 时不能拿别的账号顶替，实际 %+v", got)
	}
}
