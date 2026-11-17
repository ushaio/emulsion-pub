//go:build windows

package platformweb

import (
	"fmt"
	"sort"
	"strings"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/combridge"
	"github.com/wailsapp/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
)

// ICoreWebView2 / NewWindowRequestedEventArgs ABI slots, checked against the
// Microsoft WebView2 SDK header. The bundled generated wrappers pass incorrect
// pointers for GetUri / PutHandled, so these small calls use the established bridge.
const (
	webAddNewWindow         = 44
	webRemoveNewWindow      = 45
	webGetTitle             = 48
	webAddCloseRequested    = 59
	webRemoveCloseRequested = 60
	argsGetURI              = 3
	argsPutNewWindow        = 4
	argsPutHandled          = 6
	argsGetDeferral         = 9
	deferralComplete        = 3
)

var pageSequence uint64
var taskMemFree = windows.NewLazySystemDLL("ole32.dll").NewProc("CoTaskMemFree")

type newWindowSink interface {
	NewWindowRequested(*edge.ICoreWebView2, unsafe.Pointer) uintptr
}
type closeRequestedSink interface {
	WindowCloseRequested(*edge.ICoreWebView2, unsafe.Pointer) uintptr
}

func init() {
	combridge.RegisterVTable[combridge.IUnknown, newWindowSink](
		"{d4c185fe-c81c-4989-97af-2d3fa7ab5651}",
		func(this uintptr, sender *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
			return combridge.Resolve[newWindowSink](this).NewWindowRequested(sender, args)
		})
	combridge.RegisterVTable[combridge.IUnknown, closeRequestedSink](
		"{5c19e9e0-092f-486b-affa-ca8231913039}",
		func(this uintptr, sender *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
			return combridge.Resolve[closeRequestedSink](this).WindowCloseRequested(sender, args)
		})
}

func comString(obj unsafe.Pointer, slot int) (string, error) {
	var ptr *uint16
	hr := comCall(obj, slot, uintptr(unsafe.Pointer(&ptr)))
	if ptr != nil {
		defer taskMemFree.Call(uintptr(unsafe.Pointer(ptr)))
	}
	if failedHR(hr) {
		return "", fmt.Errorf("read string: 0x%08X", uint32(hr))
	}
	return windows.UTF16PtrToString(ptr), nil
}

func (p *pane) accountKey() string {
	if p.rootKey != "" {
		return p.rootKey
	}
	return p.platform
}

func (p *pane) bindPageEvents() error {
	if p.top {
		return nil
	}
	p.newWindowHandler = combridge.New[newWindowSink](p)
	if hr := comCall(unsafe.Pointer(p.web), webAddNewWindow, p.newWindowHandler.Ref(), uintptr(unsafe.Pointer(&p.newWindowToken))); failedHR(hr) {
		return fmt.Errorf("register new window: 0x%08X", uint32(hr))
	}
	p.newWindowBound = true
	p.closeRequestedHandler = combridge.New[closeRequestedSink](p)
	if hr := comCall(unsafe.Pointer(p.web), webAddCloseRequested, p.closeRequestedHandler.Ref(), uintptr(unsafe.Pointer(&p.closeRequestedToken))); failedHR(hr) {
		return fmt.Errorf("register window close: 0x%08X", uint32(hr))
	}
	p.closeRequestedBound = true
	return nil
}

func (p *pane) releasePageEvents() {
	if p.web != nil {
		if p.newWindowBound {
			comCall(unsafe.Pointer(p.web), webRemoveNewWindow, uintptr(p.newWindowToken))
		}
		if p.closeRequestedBound {
			comCall(unsafe.Pointer(p.web), webRemoveCloseRequested, uintptr(p.closeRequestedToken))
		}
	}
	p.newWindowBound, p.closeRequestedBound = false, false
	if p.newWindowHandler != nil {
		_ = p.newWindowHandler.Close()
		p.newWindowHandler = nil
	}
	if p.closeRequestedHandler != nil {
		_ = p.closeRequestedHandler.Close()
		p.closeRequestedHandler = nil
	}
}

// finishNewWindow must run on the UI thread, including failure / close paths.
func (p *pane) finishNewWindow(web *edge.ICoreWebView2) error {
	if p.newWindowArgs == nil {
		return nil
	}
	var err error
	if web != nil {
		if hr := comCall(p.newWindowArgs, argsPutNewWindow, uintptr(unsafe.Pointer(web))); failedHR(hr) {
			err = fmt.Errorf("assign new page: 0x%08X", uint32(hr))
		}
	}
	comCall(p.newWindowDeferral, deferralComplete)
	comCall(p.newWindowDeferral, 2) // Release, not the broken edge.Deferral.Release wrapper.
	comCall(p.newWindowArgs, 2)
	p.newWindowArgs, p.newWindowDeferral = nil, nil
	return err
}

func (p *pane) NewWindowRequested(_ *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
	// Always handle before any fallible work; a failure must not spawn Edge's default popup.
	if hr := comCall(args, argsPutHandled, 1); failedHR(hr) {
		return hr
	}
	if p.closed || p.env == nil {
		return 0
	}
	uri, err := comString(args, argsGetURI)
	if err != nil {
		emitPageEvent(PageEvent{Kind: "error", Key: p.platform, Message: "读取新页签地址失败"})
		return 0
	}
	var deferral unsafe.Pointer
	if hr := comCall(args, argsGetDeferral, uintptr(unsafe.Pointer(&deferral))); failedHR(hr) || deferral == nil {
		emitPageEvent(PageEvent{Kind: "error", Key: p.platform, Message: "无法创建应用内页签"})
		return 0
	}
	comCall(args, 1)
	pageSequence++
	key := fmt.Sprintf("%s/page-%d", p.accountKey(), pageSequence)
	child := &pane{platform: key, rootKey: p.accountKey(), parentKey: p.platform, url: uri,
		dpr: p.dpr, debugPort: p.debugPort, sequence: pageSequence,
		x: p.x, y: p.y, width: p.width, height: p.height,
		newWindowArgs: args, newWindowDeferral: deferral}
	child.env = p.env
	comCall(unsafe.Pointer(child.env), 1)
	if err := child.createChildWindow(false); err != nil {
		child.fail(err)
		return 0
	}
	mu.Lock()
	panes[key] = child
	mu.Unlock()
	// Same environment preserves cookies/profile and opener/POST/about:blank semantics.
	// Do not Navigate(uri): WebView2 performs the original request after PutNewWindow.
	child.createController()
	emitPageEvent(PageEvent{Kind: "created", Key: key})
	return 0
}

func (p *pane) WindowCloseRequested(_ *edge.ICoreWebView2, _ unsafe.Pointer) uintptr {
	if pageDispatch != nil {
		key := p.platform
		pageDispatch(func() { Close(key) })
	}
	return 0
}

// Pages is called on the UI thread; only same-account panes are grouped together.
func Pages() []Page {
	mu.Lock()
	list := make([]*pane, 0, len(panes))
	for _, p := range panes {
		if !p.closed && !p.failed {
			list = append(list, p)
		}
	}
	mu.Unlock()
	sort.Slice(list, func(i, j int) bool { return list[i].sequence < list[j].sequence })
	result := make([]Page, 0, len(list))
	for _, p := range list {
		item := Page{Key: p.platform, AccountKey: p.accountKey(), ParentKey: p.parentKey, URL: p.url, Ready: p.ready}
		if p.web != nil {
			if value, err := p.web.GetSource(); err == nil {
				item.URL = value
			}
			item.Title, _ = comString(unsafe.Pointer(p.web), webGetTitle)
		}
		if strings.TrimSpace(item.Title) == "" {
			item.Title = "新页签"
		}
		result = append(result, item)
	}
	return result
}
