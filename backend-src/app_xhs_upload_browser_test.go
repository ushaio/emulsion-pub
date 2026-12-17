//go:build windows

package main

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// 可选的真实 Chromium 协议回归，只打开本地 fixture，不访问平台或上传外部内容。
// XHS_CDP_BROWSER 指向本机 Edge/Chrome；TMP/TEMP 可设到项目 .tmp 让 profile 就地清理。
func TestXhsUploadImagesBrowser(t *testing.T) {
	browser := os.Getenv("XHS_CDP_BROWSER")
	if browser == "" {
		t.Skip("set XHS_CDP_BROWSER for the real Chromium upload regression")
	}
	root := t.TempDir()
	profile := filepath.Join(root, "profile")
	html := `<input id="video" type="file" accept="video/*">
<fieldset disabled><input id="disabled" type="file" accept="image/*"></fieldset>
<div><input id="images" type="file" accept="image/*" multiple style="display:none"></div>
<script>window.changes=0;document.querySelector('#images').addEventListener('change',()=>window.changes++);</script>`
	fixture := filepath.Join(root, "upload.html")
	if err := os.WriteFile(fixture, []byte(html), 0600); err != nil {
		t.Fatal(err)
	}
	fixtureURL := (&url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(fixture)}).String()
	cmd := exec.Command(browser, "--headless=new", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--user-data-dir="+profile, fixtureURL)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		done := make(chan struct{})
		go func() { _ = cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			_ = cmd.Process.Kill()
			<-done
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	var port string
	for port == "" {
		if data, err := os.ReadFile(filepath.Join(profile, "DevToolsActivePort")); err == nil {
			port = strings.TrimSpace(strings.SplitN(string(data), "\n", 2)[0])
		}
		if port != "" {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("browser did not expose a debug endpoint")
		case <-time.After(100 * time.Millisecond):
		}
	}
	conn, _, err := xhsWaitPageConn(ctx, "http://127.0.0.1:"+port, "")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	defer func() {
		closeCtx, stop := context.WithTimeout(context.Background(), 3*time.Second)
		defer stop()
		_, _ = conn.call(closeCtx, "Browser.close", map[string]any{})
	}()
	if _, err := xhsWaitProbe(ctx, conn, func(p xhsProbe) bool { return p.Upload }, 5*time.Second); err != nil {
		t.Fatal(err)
	}
	objectID, err := xhsFindUploadObject(ctx, conn)
	if err != nil || objectID == "" {
		t.Fatalf("hidden image input not found: %v", err)
	}
	if _, err := conn.call(ctx, "DOM.enable", map[string]any{}); err != nil {
		t.Fatal(err)
	}
	old, err := conn.call(ctx, "DOM.requestNode", map[string]any{"objectId": objectID})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("legacy requestNode without DOM.getDocument: %s", old)
	xhsReleaseObject(ctx, conn, objectID)
	files := []string{filepath.Join(root, "first.png"), filepath.Join(root, "second.png")}
	for _, name := range files {
		if err := os.WriteFile(name, xhsTestPNG(t), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := xhsUploadImages(ctx, conn, files); err != nil {
		t.Fatal(err)
	}
	value, err := xhsEvalString(ctx, conn, `JSON.stringify({files:Array.from(document.querySelector('#images').files).map(f=>f.name),video:document.querySelector('#video').files.length,disabled:document.querySelector('#disabled').files.length,changes:window.changes})`)
	if err != nil {
		t.Fatal(err)
	}
	var actual struct {
		Files    []string `json:"files"`
		Video    int      `json:"video"`
		Disabled int      `json:"disabled"`
		Changes  int      `json:"changes"`
	}
	if err := json.Unmarshal([]byte(value), &actual); err != nil {
		t.Fatal(err)
	}
	if strings.Join(actual.Files, ",") != "first.png,second.png" || actual.Video != 0 || actual.Disabled != 0 || actual.Changes != 1 {
		t.Fatalf("unexpected upload result: %s", value)
	}
	t.Logf("direct objectId upload: %s", value)
}
