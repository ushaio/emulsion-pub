//go:build windows

package platformweb

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

type testMessage struct {
	Window         uintptr
	Message        uint32
	WParam, LParam uintptr
	Time           uint32
	Point          point
	Private        uint32
}

// Real WebView2, isolated profile and loopback-only fixture. No user account or
// social platform is touched. Set PLATFORM_WEBVIEW_TEST=1 to run on Windows.
func TestNewWindowStaysEmbedded(t *testing.T) {
	if os.Getenv("PLATFORM_WEBVIEW_TEST") != "1" {
		t.Skip("enable isolated native WebView2 integration test")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ole := windows.NewLazySystemDLL("ole32.dll")
	hr, _, _ := ole.NewProc("CoInitializeEx").Call(0, 2)
	if failedHR(hr) {
		t.Fatalf("COM init: 0x%x", hr)
	}
	defer ole.NewProc("CoUninitialize").Call()
	profile := t.TempDir()
	t.Setenv("APPDATA", profile)
	var evidence, postEvidence atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			http.SetCookie(w, &http.Cookie{Name: "fixture", Value: "same-account", Path: "/"})
			fmt.Fprint(w, `<title>Root fixture</title><form id="form" method="post" action="/post" target="post-child"><input name="payload" value="preserved"></form>`)
		case "/child":
			fmt.Fprint(w, `<title>Child fixture</title><script>fetch('/evidence?opener='+!!window.opener+'&cookie='+document.cookie.includes('fixture=same-account'))</script>`)
		case "/evidence":
			evidence.Store(r.URL.Query().Get("opener") == "true" && r.URL.Query().Get("cookie") == "true")
		case "/post":
			_ = r.ParseForm()
			postEvidence.Store(r.Method == "POST" && r.Form.Get("payload") == "preserved")
			fmt.Fprint(w, `<title>POST fixture</title>`)
		}
	}))
	defer server.Close()
	class, _ := windows.UTF16PtrFromString("STATIC")
	parent, _, err := procCreateWindowEx.Call(0, uintptr(unsafe.Pointer(class)), 0, wsOverlappedWindow, 0, 0, 800, 600, 0, 0, 0, 0)
	if parent == 0 {
		t.Fatal(err)
	}
	SetMainWindow(parent)
	var queue []func()
	var created int
	SetPageEvents(func(e PageEvent) {
		if e.Kind == "created" {
			created++
		}
		if e.Kind == "error" {
			t.Errorf("page error: %s", e.Message)
		}
	}, func(f func()) { queue = append(queue, f) })
	peek := user32.NewProc("PeekMessageW")
	translate := user32.NewProc("TranslateMessage")
	dispatch := user32.NewProc("DispatchMessageW")
	pump := func() {
		var msg testMessage
		for {
			ok, _, _ := peek.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1)
			if ok == 0 {
				break
			}
			translate.Call(uintptr(unsafe.Pointer(&msg)))
			dispatch.Call(uintptr(unsafe.Pointer(&msg)))
		}
		pending := queue
		queue = nil
		for _, f := range pending {
			f()
		}
	}
	defer func() {
		CloseAll()
		procDestroyWindow.Call(parent)
		SetPageEvents(nil, nil)
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			pump()
			if err := os.RemoveAll(profile); err == nil {
				break
			}
			time.Sleep(30 * time.Millisecond)
		}
	}()
	wait := func(label string, predicate func() bool) {
		t.Helper()
		deadline := time.Now().Add(20 * time.Second)
		for time.Now().Before(deadline) {
			pump()
			if predicate() {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("timeout %s; pages=%+v", label, Pages())
	}
	const key = "wechat_mp#fixture"
	if err := Attach(key, server.URL, 0, 0, 800, 600, 1, nil); err != nil {
		t.Fatal(err)
	}
	wait("root", func() bool { pages := Pages(); return len(pages) == 1 && pages[0].Title == "Root fixture" })
	root := panes[key]
	if err := root.web.ExecuteScript(`window.child=window.open('/child','_blank')`, nil); err != nil {
		t.Fatal(err)
	}
	wait("child with opener and shared cookie", func() bool { return len(Pages()) == 2 && evidence.Load() })
	var child *pane
	for _, p := range panes {
		if p.rootKey == key {
			child = p
		}
	}
	if child == nil || child.env != root.env || child.top || child.parentKey != key {
		t.Fatal("child did not reuse embedded account environment")
	}
	if len(winKeys) != 0 {
		t.Fatal("new window escaped into top-level window registry")
	}
	if err := child.web.ExecuteScript(`window.close()`, nil); err != nil {
		t.Fatal(err)
	}
	wait("script close", func() bool { return len(Pages()) == 1 })
	if err := root.web.ExecuteScript(`document.querySelector('#form').submit()`, nil); err != nil {
		t.Fatal(err)
	}
	wait("POST popup", func() bool { return len(Pages()) == 2 && postEvidence.Load() })
	if created != 2 {
		t.Fatalf("unexpected created events: %d", created)
	}
	for _, p := range Pages() {
		if p.Key != key && !strings.HasPrefix(p.Key, key+"/page-") {
			t.Fatal("invalid child grouping")
		}
	}
	Close(key)
	if len(Pages()) != 0 {
		t.Fatal("root close leaked child pages")
	}
	t.Log("window.open and target POST stayed embedded; cookie/opener, title, script-close and root cascade verified")
}
