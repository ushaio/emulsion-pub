package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/ops"
)

func TestXhsLoginWatcherWaitsForIdentity(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("isolated APPDATA account storage is Windows-specific")
	}
	scratchRoot, err := filepath.Abs("../.tmp")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(scratchRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	testDir, err := os.MkdirTemp(scratchRoot, "xhs-login-watch-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if filepath.Dir(testDir) == scratchRoot {
			_ = os.RemoveAll(testDir)
		}
	})
	t.Setenv("APPDATA", testDir)
	if err := os.MkdirAll(config.ConfigDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	previousCallback, previousDebug, previousClose := electronCallbackBase, platformweb.ElectronDebugPort, platformweb.ElectronCloseWindow
	t.Cleanup(func() {
		electronCallbackBase, platformweb.ElectronDebugPort, platformweb.ElectronCloseWindow = previousCallback, previousDebug, previousClose
	})
	var polls atomic.Int32
	var evaluations atomic.Int32
	var closed atomic.Bool
	app := &App{OpsAccounts: ops.NewOpsAccountService()}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	const accountID = "new-test-account"
	const instanceKey = "xiaohongshu#" + accountID
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Key    string `json:"key"`
			Method string `json:"method"`
			Params struct {
				Expression string `json:"expression"`
			} `json:"params"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		var result any
		switch r.URL.Path {
		case "/platform-debug-targets":
			result = map[string]any{"data": []any{map[string]any{"key": instanceKey, "type": "page", "url": "https://www.xiaohongshu.com/explore"}}}
		case "/platform-debug-send":
			if request.Key != instanceKey {
				t.Errorf("wrong account window: %q", request.Key)
			}
			switch request.Method {
			case "Network.getAllCookies":
				round := polls.Add(1)
				result = map[string]any{"ok": true, "result": map[string]any{"cookies": []any{map[string]any{"name": "web_session", "value": fmt.Sprint(round)}}}}
			case "Runtime.evaluate":
				evaluations.Add(1)
				if request.Params.Expression != xhsLoginProfileExpr {
					t.Error("login must use homepage identity, not creator profile signing")
				}
				if len(app.OpsAccounts.List()) != 0 {
					t.Error("created an account before verified identity")
				}
				profile := "{}"
				if polls.Load() >= 6 {
					profile = `{"name":"模拟账号","id":"123456789","avatar":""}`
				}
				result = map[string]any{"ok": true, "result": map[string]any{"result": map[string]any{"type": "string", "value": profile}}}
			default:
				t.Errorf("unexpected CDP method: %s", request.Method)
			}
		default:
			t.Errorf("unexpected callback: %s", r.URL.Path)
		}
		_ = json.NewEncoder(w).Encode(result)
	}))
	defer server.Close()
	electronCallbackBase = server.URL
	platformweb.ElectronDebugPort = func(string) (int, error) { return 1, nil }
	platformweb.ElectronCloseWindow = func(string) { closed.Store(true) }
	session := newPlatformLoginSession(instanceKey, "xiaohongshu", accountID, "test")
	registerPlatformLogin(session)
	app.runPlatformLogin(ctx, session)
	snapshot := session.snapshot()
	if evaluations.Load() != 6 || snapshot.State != platformLoginConfirming || len(app.OpsAccounts.List()) != 0 {
		t.Fatalf("登录识别后应等待确认，不能先建账号: evaluations=%d snapshot=%+v accounts=%+v", evaluations.Load(), snapshot, app.OpsAccounts.List())
	}
	if snapshot.Name != "模拟账号" || snapshot.Handle != "123456789" || !closed.Load() {
		t.Fatalf("确认前应带出识别到的资料并关闭登录窗口: %+v closed=%v", snapshot, closed.Load())
	}

	confirmed, err := app.ConfirmPlatformLogin(session.id, "小号A", "核心号", "矩阵备注")
	if err != nil {
		t.Fatalf("confirm: %v", err)
	}
	if confirmed.State != platformLoginSuccess || confirmed.Name != "模拟账号" || confirmed.Handle != "123456789" {
		t.Fatalf("确认后应成功并保留识别到的资料: %+v", confirmed)
	}
	accounts := app.OpsAccounts.List()
	if len(accounts) != 1 || accounts[0].ID != accountID || accounts[0].DisplayName != "模拟账号" || accounts[0].Handle != "123456789" ||
		accounts[0].CustomName != "小号A" || accounts[0].Group != "核心号" || accounts[0].Note != "矩阵备注" {
		t.Fatalf("账号应在确认后才创建，并带上自定义名称、分组与备注: %+v", accounts)
	}
	if persisted := ops.NewOpsAccountService().List(); len(persisted) != 1 || persisted[0].Handle != "123456789" ||
		persisted[0].CustomName != "小号A" || persisted[0].Group != "核心号" || persisted[0].Note != "矩阵备注" {
		t.Fatalf("account not persisted: %+v", persisted)
	}
	if _, err := app.ConfirmPlatformLogin(session.id, "", "", ""); err == nil {
		t.Fatal("已确认的会话不能再次创建账号")
	}
	if len(app.OpsAccounts.List()) != 1 {
		t.Fatalf("重复确认不能多建账号: %+v", app.OpsAccounts.List())
	}
}
