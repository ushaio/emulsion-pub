package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/ops"
)

func TestWechatSessionsLogScanAndTerminalStates(t *testing.T) {
	t.Setenv("EMULSION_DATA_DIR", t.TempDir())
	app := &App{}
	login := newPlatformLoginSession("wechat_mp#account", "wechat_mp", "account", "")
	app.emitPlatformLogin(login)
	login.setState(platformLoginScanning, "等待扫码")
	app.emitPlatformLogin(login)
	login.finish(platformLoginCanceled, "已取消登录")
	app.emitPlatformLogin(login)
	publish := newWechatPublishSession("wechat_mp#account", "account")
	publish.setAppMsgID("draft-123")
	publish.setState(wechatStageConfirm, wechatPublishScanning, "请扫码 token=SECRET", "data:image/png;base64,QR_SECRET")
	app.emitWeChatPublish(publish)
	publish.finish(wechatPublishTimeout, "等待回执超时")
	app.emitWeChatPublish(publish)
	raw, err := os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{login.id, publish.id, `"state":"canceled"`, `"state":"timeout"`, `"qrPresent":true`, `"appMsgId":"draft-123"`} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("missing %s", want)
		}
	}
	if strings.Contains(string(raw), "SECRET") {
		t.Fatalf("sensitive scan data saved: %s", raw)
	}
}

func TestWechatAccountCheckLogsRequestAndVerdict(t *testing.T) {
	t.Setenv("EMULSION_DATA_DIR", t.TempDir())
	t.Setenv("EMULSION_RPC_TOKEN", "fixture")
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUnauthorized) }))
	defer bridge.Close()
	previousCallback, previousController := electronCallbackBase, wechatWebSingleton
	electronCallbackBase, wechatWebSingleton = bridge.URL, nil
	t.Cleanup(func() { electronCallbackBase, wechatWebSingleton = previousCallback, previousController })
	status := (&App{}).checkAccountLogin(ops.OpsPlatformAccount{ID: "account-check", Platform: "wechat_mp", BindMethod: ops.OpsBindMethodLogin})
	if status.Status != "logged_out" {
		t.Fatalf("unexpected status: %s", status.Status)
	}
	raw, err := os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"operation":"check_login"`, `"status":401`, `"state":"logged_out"`, `"accountId":"account-check"`} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("missing diagnostic %s", want)
		}
	}
}

func TestWechatPythonExitDiagnostics(t *testing.T) {
	if os.Getenv("WECHAT_LOG_TEST_CHILD") == "crash" {
		fmt.Fprintln(os.Stderr, "Traceback: token=PYTHON_SECRET")
		os.Exit(7)
	}
	if os.Getenv("WECHAT_LOG_TEST_CHILD") == "success" {
		fmt.Println(`{"action":"done","result":"draft-1"}`)
		os.Exit(0)
	}
	if os.Getenv("WECHAT_LOG_TEST_CHILD") == "large" {
		fmt.Fprint(os.Stderr, strings.Repeat("x", 20000))
		os.Exit(7)
	}
	if os.Getenv("WECHAT_LOG_TEST_CHILD") == "wait" {
		time.Sleep(time.Minute)
		os.Exit(0)
	}
	for _, scenario := range []string{"crash", "success", "wait", "large"} {
		t.Run(scenario, func(t *testing.T) {
			t.Setenv("EMULSION_DATA_DIR", t.TempDir())
			ctx := core.WithWeChatTrace(context.Background(), "python-session", "account", "publish")
			if scenario == "wait" {
				var cancel context.CancelFunc
				ctx, cancel = context.WithTimeout(ctx, 150*time.Millisecond)
				defer cancel()
			}
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestWechatPythonExitDiagnostics$")
			cmd.Env = append(os.Environ(), "WECHAT_LOG_TEST_CHILD="+scenario)
			var result string
			err := runWechatPython(ctx, cmd, map[string]string{"mode": "publish"}, &result, nil)
			if scenario == "success" {
				if err != nil || result != "draft-1" {
					t.Fatalf("changed successful worker result: %q %v", result, err)
				}
			} else if err == nil {
				t.Fatal("worker failure was not returned")
			}
			raw, readErr := os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
			if readErr != nil {
				t.Fatal(readErr)
			}
			if scenario == "crash" && (!strings.Contains(string(raw), `"exitCode":7`) || !strings.Contains(string(raw), "Traceback")) {
				t.Fatalf("lost Python cause: %s", raw)
			}
			if scenario == "success" && !strings.Contains(string(raw), `"exitCode":0`) {
				t.Fatalf("worker killed after success: %s", raw)
			}
			if scenario == "wait" && !strings.Contains(string(raw), `"cancellation":"context deadline exceeded"`) {
				t.Fatalf("lost cancellation: %s", raw)
			}
			if strings.Contains(string(raw), "PYTHON_SECRET") {
				t.Fatal("stderr leaked credential")
			}
			if scenario == "large" && !strings.Contains(string(raw), `"stderrTruncated":true`) {
				t.Fatal("stderr capture exceeded its bound")
			}
		})
	}
}
