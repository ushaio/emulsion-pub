//go:build windows

package platformweb

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	pngimage "image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/combridge"
	"github.com/wailsapp/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
)

type captureMenuObservation struct {
	count   int
	handled bool
	labels  []string
	target  MediaTarget
}
type captureMenuObserver struct{ onMenu func(unsafe.Pointer) }

func (o *captureMenuObserver) ContextMenuRequested(_ *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
	o.onMenu(args)
	return 0
}

func TestCaptureNativeMenuAndAuthenticatedRead(t *testing.T) {
	if os.Getenv("PLATFORM_WEBVIEW_TEST") != "1" {
		t.Skip("enable isolated native WebView2 integration test")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ole := windows.NewLazySystemDLL("ole32.dll")
	hr, _, _ := ole.NewProc("CoInitializeEx").Call(0, 2)
	if failedHR(hr) {
		t.Fatal("COM init")
	}
	defer ole.NewProc("CoUninitialize").Call()
	profile := t.TempDir()
	t.Setenv("APPDATA", profile)
	png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==")
	var alternate bytes.Buffer
	secondImage := image.NewRGBA(image.Rect(0, 0, 2, 2))
	secondImage.SetRGBA(0, 0, color.RGBA{G: 255, A: 255})
	if err := pngimage.Encode(&alternate, secondImage); err != nil {
		t.Fatal(err)
	}
	slowClosed := make(chan struct{}, 1)
	var mediaReads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow.png" {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png[:8])
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			select {
			case slowClosed <- struct{}{}:
			default:
			}
			return
		}
		if r.URL.Path == "/account.png" {
			cookie, err := r.Cookie("capture-fixture")
			if err != nil || r.Referer() == "" {
				http.Error(w, "not authorized", http.StatusForbidden)
				return
			}
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("Cache-Control", "no-store")
			if cookie.Value == "account-two" {
				_, _ = w.Write(alternate.Bytes())
			} else {
				_, _ = w.Write(png)
			}
			return
		}
		if r.URL.Path == "/image.png" {
			cookie, e := r.Cookie("capture-fixture")
			if e != nil || cookie.Value != "account-one" || r.Referer() == "" {
				http.Error(w, "not authorized", 403)
				return
			}
			mediaReads.Add(1)
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("Cache-Control", "no-store")
			w.Write(png)
			return
		}
		if r.URL.Path == "/" {
			http.SetCookie(w, &http.Cookie{Name: "capture-fixture", Value: "account-one", Path: "/"})
		}
		fmt.Fprint(w, `<title>Capture fixture</title><body style="margin:0"><img id="media" src="/image.png" style="width:240px;height:240px"><input style="position:absolute;left:300px;top:40px"><script>window.fixtureReady=true</script>`)
	}))
	defer server.Close()
	class, _ := windows.UTF16PtrFromString("STATIC")
	title, _ := windows.UTF16PtrFromString("Emulsion isolated capture fixture")
	parent, _, err := procCreateWindowEx.Call(0, uintptr(unsafe.Pointer(class)), uintptr(unsafe.Pointer(title)), wsOverlappedWindow|wsVisible, 40, 40, 800, 600, 0, 0, 0, 0)
	if parent == 0 {
		t.Fatal(err)
	}
	SetMainWindow(parent)
	queue := make(chan func(), 128)
	SetPageEvents(func(e PageEvent) {
		if e.Kind == "error" {
			t.Errorf("page error: %s", e.Message)
		}
	}, func(fn func()) { queue <- fn })
	var selected []MediaTarget
	SetCaptureEvents(func(target MediaTarget, kind string) {
		if kind != "inbox" {
			t.Errorf("wrong command: %s", kind)
		}
		selected = append(selected, target)
	}, func() bool { return true })
	peek := user32.NewProc("PeekMessageW")
	translate := user32.NewProc("TranslateMessage")
	dispatch := user32.NewProc("DispatchMessageW")
	pump := func() {
		for {
			select {
			case fn := <-queue:
				fn()
			default:
				goto messages
			}
		}
	messages:
		var msg testMessage
		for {
			ok, _, _ := peek.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1)
			if ok == 0 {
				break
			}
			translate.Call(uintptr(unsafe.Pointer(&msg)))
			dispatch.Call(uintptr(unsafe.Pointer(&msg)))
		}
	}
	wait := func(label string, predicate func() bool) {
		t.Helper()
		deadline := time.Now().Add(45 * time.Second)
		if os.Getenv("PLATFORM_CAPTURE_MANUAL_TEST") == "1" {
			deadline = time.Now().Add(15 * time.Minute)
		}
		for time.Now().Before(deadline) {
			pump()
			if predicate() {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("timeout: %s", label)
	}
	defer func() {
		_ = SetCaptureEnabled(false)
		CloseAll()
		procDestroyWindow.Call(parent)
		SetCaptureEvents(nil, nil)
		SetPageEvents(nil, nil)
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			pump()
			if os.RemoveAll(profile) == nil {
				break
			}
			time.Sleep(30 * time.Millisecond)
		}
	}()
	const key = "capture#fixture"
	if err = Attach(key, server.URL, 0, 0, 760, 540, 1, nil); err != nil {
		t.Fatal(err)
	}
	wait("fixture ready", func() bool {
		return len(Pages()) == 1 && Pages()[0].Title == "Capture fixture" && mediaReads.Load() > 0
	})
	p := panes[key]
	if p.capture == nil {
		t.Fatal("capture interface missing")
	}
	// Verify the reader independently of desktop focus/key injection. Its target
	// uses this fixture pane, never a debugger port or first URL-matched tab.
	_ = SetCaptureEnabled(true)
	probeTarget := MediaTarget{ID: "reader-probe", PageKey: key, AccountKey: key, Title: "Capture fixture", Kind: "image", SourceURL: server.URL + "/image.png", PageURL: server.URL + "/", FrameURL: server.URL + "/", MainFrame: true, Generation: p.capture.generation, Expires: time.Now().Add(time.Minute)}
	probeDone := make(chan error, 1)
	go func() {
		var buffer bytes.Buffer
		result, err := ReadMedia(context.Background(), probeTarget, CaptureProtocol(probeTarget, func(fn func()) { queue <- fn }), &buffer, nil)
		if err == nil && (!bytes.Equal(buffer.Bytes(), png) || result.Extension != ".png") {
			err = fmt.Errorf("wrong fixture bytes/type %+v", result)
		}
		probeDone <- err
	}()
	var probeErr error
	wait("reader probe", func() bool {
		select {
		case probeErr = <-probeDone:
			return true
		default:
			return false
		}
	})
	if probeErr != nil {
		t.Fatalf("authenticated read probe: %v", probeErr)
	}
	t.Log("exact-pane browser reader verified authenticated cookie and Referer PNG")
	if os.Getenv("PLATFORM_CAPTURE_MANUAL_TEST") != "1" {
		runCaptureReaderVariants(t, p, server.URL, png, alternate.Bytes(), slowClosed, queue, wait)
	}
	_ = SetCaptureEnabled(false)
	if os.Getenv("PLATFORM_CAPTURE_READ_ONLY_TEST") == "1" {
		return
	}
	if os.Getenv("PLATFORM_CAPTURE_MANUAL_TEST") == "1" {
		_ = SetCaptureEnabled(true)
		wait("manual custom item", func() bool { return len(selected) == 1 })
		t.Log("actual native custom item selected once")
		return
	}
	observed := make(chan captureMenuObservation, 8)
	observer := combridge.New[menuRequestedSink](&captureMenuObserver{onMenu: func(args unsafe.Pointer) {
		items, e := comObject(args, 3)
		if e != nil {
			t.Error(e)
			return
		}
		defer comCall(items, 2)
		observation := captureMenuObservation{count: int(comInt(items, 3)), handled: comInt(args, 9) != 0}
		for i := 0; i < observation.count; i++ {
			var item unsafe.Pointer
			comCall(items, 4, uintptr(i), uintptr(unsafe.Pointer(&item)))
			if item != nil {
				label, _ := comString(item, 4)
				observation.labels = append(observation.labels, label)
				comCall(item, 2)
			}
		}
		if p.capture.target != nil {
			observation.target = *p.capture.target
		}
		observed <- observation
		// Test-only observer suppresses display AFTER recording the production
		// handler's unhandled menu. This makes collection assertions independent
		// of desktop focus. PLATFORM_CAPTURE_MANUAL_TEST exercises real display
		// and real CustomItemSelected without this observer.
		comCall(args, 8, 1)
	}})
	var token int64
	if hr = comCall(p.capture.web11, 100, observer.Ref(), uintptr(unsafe.Pointer(&token))); failedHR(hr) {
		t.Fatal("observe menu")
	}
	defer func() {
		if p.capture != nil {
			comCall(p.capture.web11, 101, uintptr(token))
		}
		_ = observer.Close()
	}()
	rightClick := func() captureMenuObservation {
		// Input.dispatchMouseEvent is a real Chromium input event, not a DOM
		// contextmenu event and not a fake Go invocation of our menu callback.
		go func() {
			for _, kind := range []string{"mousePressed", "mouseReleased"} {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				err := fixtureProtocol(p, ctx, "Input.dispatchMouseEvent", map[string]any{"type": kind, "x": 100, "y": 100, "button": "right", "clickCount": 1}, func(fn func()) { queue <- fn })
				cancel()
				if err != nil {
					t.Errorf("fixture input: %v", err)
					return
				}
			}
		}()
		var result captureMenuObservation
		wait("native context menu", func() bool {
			select {
			case result = <-observed:
				return true
			default:
				return false
			}
		})
		return result
	}
	baseline := rightClick()
	if baseline.handled || baseline.count == 0 {
		t.Fatal("native menu unavailable")
	}
	_ = SetCaptureEnabled(true)
	reads := mediaReads.Load()
	enabled := rightClick()
	if enabled.handled || enabled.count != baseline.count+2 {
		t.Fatalf("native menu not preserved: off=%+v on=%+v", baseline, enabled)
	}
	if len(selected) != 0 || mediaReads.Load() != reads {
		t.Fatal("menu opening/dismissal read media")
	}
	for i, label := range baseline.labels {
		if enabled.labels[i] != label {
			t.Fatal("native item changed")
		}
	}
	chosen := rightClick()
	if chosen.count != enabled.count || comInt(p.capture.commands[0].item, 10) != 1 {
		t.Fatalf("repeated menu duplicated or disabled commands: enabled=%d target=%+v", comInt(p.capture.commands[0].item, 10), chosen.target)
	}
	selectedTarget := chosen.target
	call := CaptureProtocol(selectedTarget, func(fn func()) { queue <- fn })
	type readResult struct {
		result MediaReadResult
		data   []byte
		err    error
	}
	readDone := make(chan readResult, 1)
	go func() {
		var buffer bytes.Buffer
		result, err := ReadMedia(context.Background(), selectedTarget, call, &buffer, nil)
		readDone <- readResult{result, buffer.Bytes(), err}
	}()
	var read readResult
	wait("authenticated browser read", func() bool {
		select {
		case read = <-readDone:
			return true
		default:
			return false
		}
	})
	if read.err != nil || !bytes.Equal(read.data, png) || read.result.Extension != ".png" {
		t.Fatalf("browser read: %+v %v bytes=%d", read.result, read.err, len(read.data))
	}
	if mediaReads.Load() <= reads {
		t.Fatal("fixture did not receive authenticated read")
	}
	_ = SetCaptureEnabled(false)
	disabled := rightClick()
	if disabled.count != baseline.count {
		t.Fatal("capture menu survived disabling")
	}
	if ValidateCaptureTarget(selectedTarget) == nil {
		t.Fatal("disabled target remained valid")
	}
	t.Logf("native original %d items preserved; appended exactly two; production Handled=false; opening caused zero reads; authenticated cookie+Referer bytes=%d; off removes menu. Actual selection requires PLATFORM_CAPTURE_MANUAL_TEST", baseline.count, read.result.Bytes)
	runCaptureHoverFixture(t, p, queue, wait, &selected, mediaReads.Load)
}

func fixtureProtocol(p *pane, ctx context.Context, method string, params any, dispatch func(func())) error {
	// Reuse production transport while allowing fixture Input commands with the
	// feature disabled. The call is scheduled entirely on the native UI thread.
	reply := make(chan protocolReply, 1)
	dispatch(func() {
		payload, _ := json.Marshal(params)
		sink := combridge.New[protocolCompletedSink](&protocolCompletion{reply: reply})
		name, _ := windows.UTF16PtrFromString(method)
		body, _ := windows.UTF16PtrFromString(string(payload))
		hr := comCall(unsafe.Pointer(p.web), 36, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(body)), sink.Ref())
		_ = sink.Close()
		if failedHR(hr) {
			reply <- protocolReply{err: fmt.Errorf("input HRESULT %x", hr)}
		}
	})
	select {
	case <-ctx.Done():
		return ctx.Err()
	case result := <-reply:
		return result.err
	}
}

func runCaptureReaderVariants(t *testing.T, root *pane, base string, first, second []byte, slowClosed <-chan struct{}, queue chan func(), wait func(string, func() bool)) {
	t.Helper()
	targetFor := func(p *pane, source string) MediaTarget {
		return MediaTarget{ID: fmt.Sprintf("fixture-%d-%d", p.sequence, time.Now().UnixNano()), PageKey: p.platform, AccountKey: p.accountKey(), Kind: "image", SourceURL: source, PageURL: base + "/", FrameURL: base + "/", MainFrame: true, Generation: p.capture.generation, Expires: time.Now().Add(2 * time.Minute)}
	}
	evaluate := func(p *pane, expression string) string {
		t.Helper()
		target := targetFor(p, base+"/image.png")
		done := make(chan error, 1)
		var response struct {
			Result           struct{ Value string }
			ExceptionDetails json.RawMessage
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			done <- CaptureProtocol(target, func(fn func()) { queue <- fn })(ctx, "Runtime.evaluate", map[string]any{"expression": expression, "returnByValue": true, "awaitPromise": true}, &response)
		}()
		var err error
		wait("fixture expression", func() bool {
			select {
			case err = <-done:
				return true
			default:
				return false
			}
		})
		if err != nil || len(response.ExceptionDetails) != 0 {
			t.Fatalf("fixture expression: %v %s", err, response.ExceptionDetails)
		}
		return response.Result.Value
	}
	read := func(target MediaTarget, expected []byte) {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			var output bytes.Buffer
			_, err := ReadMedia(context.Background(), target, CaptureProtocol(target, func(fn func()) { queue <- fn }), &output, nil)
			if err == nil && !bytes.Equal(output.Bytes(), expected) {
				err = fmt.Errorf("wrong pane/account bytes page=%s source=%s got=%d want=%d", target.PageKey, target.SourceURL, output.Len(), len(expected))
			}
			done <- err
		}()
		var err error
		wait("fixture exact media read", func() bool {
			select {
			case err = <-done:
				return true
			default:
				return false
			}
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(first)
	read(targetFor(root, dataURL), first)
	makeBlob := func(p *pane, content []byte) string {
		encoded, _ := json.Marshal(base64.StdEncoding.EncodeToString(content))
		return evaluate(p, fmt.Sprintf(`URL.createObjectURL(new Blob([Uint8Array.from(atob(%s),c=>c.charCodeAt(0))],{type:'image/png'}))`, encoded))
	}
	rootBlob := makeBlob(root, first)
	read(targetFor(root, rootBlob), first)
	urlJSON, _ := json.Marshal(base + "/")
	evaluate(root, fmt.Sprintf(`void window.open(%s,'_blank')`, urlJSON))
	var child *pane
	wait("same-account child", func() bool {
		for _, p := range panes {
			if p.parentKey == root.platform && p.ready && p.capture != nil {
				title, _ := comString(unsafe.Pointer(p.web), webGetTitle)
				if title == "Capture fixture" {
					child = p
					return true
				}
			}
		}
		return false
	})
	childBlob := makeBlob(child, second)
	read(targetFor(root, rootBlob), first)
	read(targetFor(child, childBlob), second)
	read(targetFor(child, base+"/account.png"), first)
	otherKey := "capture#fixture-other"
	if err := Attach(otherKey, base, 0, 0, 760, 540, 1, nil); err != nil {
		t.Fatal(err)
	}
	Hide(otherKey)
	var other *pane
	wait("different-account pane", func() bool {
		other = panes[otherKey]
		if other == nil || !other.ready || other.capture == nil {
			return false
		}
		title, _ := comString(unsafe.Pointer(other.web), webGetTitle)
		return title == "Capture fixture"
	})
	evaluate(other, `document.cookie='capture-fixture=account-two; path=/'; 'ok'`)
	read(targetFor(other, base+"/account.png"), second)
	read(targetFor(root, base+"/account.png"), first)
	old := targetFor(other, base+"/account.png")
	Close(otherKey)
	if ValidateCaptureTarget(old) == nil {
		t.Fatal("closed pane target survived")
	}
	// The old Chromium process may retain its profile lock briefly. Use a fresh
	// isolated fixture profile to test same-key/new-instance identity, without
	// conflating that capture contract with WebView2 process shutdown timing.
	previousProfile := os.Getenv("APPDATA")
	t.Setenv("APPDATA", t.TempDir())
	if err := Attach(otherKey, base, 0, 0, 760, 540, 1, nil); err != nil {
		t.Fatal(err)
	}
	t.Setenv("APPDATA", previousProfile)
	Hide(otherKey)
	wait("reopened pane", func() bool { return panes[otherKey] != nil && panes[otherKey].ready })
	if ValidateCaptureTarget(old) == nil {
		t.Fatal("old target accepted after same-key reopen")
	}
	Close(otherKey)
	Close(child.platform)

	for _, navigate := range []bool{false, true} {
		target := targetFor(root, base+"/slow.png")
		ctx, cancel := context.WithCancel(context.Background())
		progress := make(chan struct{}, 1)
		done := make(chan error, 1)
		go func() {
			var output bytes.Buffer
			_, err := ReadMedia(ctx, target, CaptureProtocol(target, func(fn func()) { queue <- fn }), &output, func(int64) {
				select {
				case progress <- struct{}{}:
				default:
				}
			})
			done <- err
		}()
		wait("slow reader started", func() bool {
			select {
			case <-progress:
				return true
			default:
				return false
			}
		})
		if navigate {
			if err := root.web.Navigate(base + "/"); err != nil {
				t.Fatal(err)
			}
		} else {
			cancel()
		}
		var err error
		wait("interrupted reader", func() bool {
			select {
			case err = <-done:
				return true
			default:
				return false
			}
		})
		cancel()
		if err == nil || (!navigate && !errors.Is(err, context.Canceled)) {
			t.Fatalf("reader ignored interruption navigation=%v: %v", navigate, err)
		}
		wait("browser transport closed", func() bool {
			select {
			case <-slowClosed:
				return true
			default:
				return false
			}
		})
		if navigate {
			wait("navigation invalidated old hit", func() bool { return ValidateCaptureTarget(target) != nil })
		}
	}
	t.Log("native data/blob, same-URL sibling page, isolated account cookies, close/reopen, cancellation and navigation transport cleanup passed")
}
