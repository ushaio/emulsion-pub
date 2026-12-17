package core

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"mo-gallery-desktop/config"
)

func TestWeChatLogPersistsRedactedConcurrentSessions(t *testing.T) {
	t.Setenv("EMULSION_DATA_DIR", t.TempDir())
	ctx := WithWeChatTrace(context.Background(), "session-a", "account-a", "publish")
	SetWeChatTraceDraft(ctx, "draft-1")
	LogWeChat(ctx, "probe", map[string]any{
		"message": `微信验证 token=TOKEN_SECRET ticket=TICKET_SECRET https://mp.weixin.qq.com/cgi-bin/appmsg?token=URL_SECRET#FRAGMENT_SECRET`,
		"cookie":  "COOKIE_SECRET", "confirmationPng": "data:image/png;base64,QR_SECRET",
		"error":   `{"access_token":"JSON_SECRET","err_msg":"已过期"} t:"SHORT_TOKEN_SECRET"`,
		"scanned": true,
	})
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			LogWeChat(WithWeChatTrace(context.Background(), "session-b", "account-b", "login"), "state", map[string]any{"state": "success"})
		}()
	}
	wg.Wait()
	raw, err := os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"TOKEN_SECRET", "TICKET_SECRET", "URL_SECRET", "FRAGMENT_SECRET", "COOKIE_SECRET", "QR_SECRET", "JSON_SECRET", "SHORT_TOKEN_SECRET"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("leaked %s", secret)
		}
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 13 {
		t.Fatalf("got %d log entries", len(lines))
	}
	for i, line := range lines {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			if entry["sessionId"] != "session-a" || entry["appMsgId"] != "draft-1" || entry["scanned"] != true {
				t.Fatalf("lost context: %v", entry)
			}
		} else if entry["sessionId"] != "session-b" || entry["accountId"] != "account-b" {
			t.Fatalf("mixed sessions: %v", entry)
		}
	}
}

func TestWeChatObservationRecordsChangesWithoutRepeatingQRCode(t *testing.T) {
	t.Setenv("EMULSION_DATA_DIR", t.TempDir())
	ctx := WithWeChatTrace(context.Background(), "scan", "account", "publish")
	for i := 0; i < 30; i++ {
		ObserveWeChat(ctx, "probe", map[string]any{"qrPresent": true, "scanned": false})
	}
	ObserveWeChat(ctx, "probe", map[string]any{"qrPresent": true, "scanned": true})
	raw, err := os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 || !strings.Contains(lines[1], `"scanned":true`) {
		t.Fatalf("lost transition or repeated polls: %s", raw)
	}
	trace := ctx.Value(wechatTraceKey{}).(*wechatTrace)
	trace.mu.Lock()
	previous := trace.observations["probe"]
	previous.at = time.Now().Add(-31 * time.Second)
	trace.observations["probe"] = previous
	trace.mu.Unlock()
	ObserveWeChat(ctx, "probe", map[string]any{"qrPresent": true, "scanned": true})
	raw, err = os.ReadFile(filepath.Join(config.LogDir(), "wechat.log"))
	if err != nil || len(strings.Split(strings.TrimSpace(string(raw)), "\n")) != 3 {
		t.Fatal("missing periodic observation")
	}
}
