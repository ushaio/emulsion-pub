package main

import "testing"

func TestPickRefreshTarget_MultiAccountUsesCurrentAccount(t *testing.T) {
	targets := []wechatCDPTarget{
		{ID: "xiaohongshu#first", Type: "page", URL: "https://www.xiaohongshu.com/explore", WebSocketDebuggerURL: "electron:xiaohongshu#first"},
		{ID: "xiaohongshu#second", Type: "page", URL: "https://www.xiaohongshu.com/explore", WebSocketDebuggerURL: "electron:xiaohongshu#second"},
	}

	got := pickRefreshTarget(targets, "xiaohongshu", "xiaohongshu#second", true)
	if got == nil || got.ID != "xiaohongshu#second" {
		t.Fatalf("Electron 多账号应选中当前账号（第二个）的 target，实际 %+v", got)
	}
	if got := pickRefreshTarget(targets, "xiaohongshu", "xiaohongshu#missing", true); got != nil {
		t.Fatalf("找不到当前账号的 target 时不能退回第一个账号，实际 %+v", got)
	}

	// Wails 每个实例独立端口，列表里只有本账号页面，不需要按 key 过滤。
	wails := []wechatCDPTarget{{ID: "cdp-target-1", Type: "page", URL: "https://www.xiaohongshu.com/explore", WebSocketDebuggerURL: "ws://local"}}
	if got := pickRefreshTarget(wails, "xiaohongshu", "xiaohongshu#second", false); got == nil || got.ID != "cdp-target-1" {
		t.Fatalf("Wails 单实例端口应能选中该 target，实际 %+v", got)
	}
}
