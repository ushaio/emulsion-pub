//go:build windows

package platformweb

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/combridge"
	"github.com/wailsapp/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
)

// SDK WebView2.h ABI: ICoreWebView2_11 ContextMenuRequested 100/101;
// Environment9 CreateContextMenuItem 19. BOOL is an int32 VALUE, strings are
// LPWSTR OUT pointers. Do not use the defective generated wrappers here.
type menuRequestedSink interface {
	ContextMenuRequested(*edge.ICoreWebView2, unsafe.Pointer) uintptr
}
type menuSelectedSink interface {
	CustomItemSelected(unsafe.Pointer, unsafe.Pointer) uintptr
}
type captureNavigationSink interface {
	CaptureNavigationStarting(*edge.ICoreWebView2, unsafe.Pointer) uintptr
}
type protocolCompletedSink interface {
	ProtocolCompleted(uintptr, *uint16) uintptr
}

func init() {
	combridge.RegisterVTable[combridge.IUnknown, menuRequestedSink]("{04d3fe1d-ab87-42fb-a898-da241d35b63c}", func(this uintptr, sender *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
		return combridge.Resolve[menuRequestedSink](this).ContextMenuRequested(sender, args)
	})
	combridge.RegisterVTable[combridge.IUnknown, menuSelectedSink]("{49e1d0bc-fe9e-4481-b7c2-32324aa21998}", func(this uintptr, sender, args unsafe.Pointer) uintptr {
		return combridge.Resolve[menuSelectedSink](this).CustomItemSelected(sender, args)
	})
	combridge.RegisterVTable[combridge.IUnknown, captureNavigationSink]("{9adbe429-f36d-432b-9ddc-f8881fbd76e3}", func(this uintptr, sender *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
		return combridge.Resolve[captureNavigationSink](this).CaptureNavigationStarting(sender, args)
	})
	combridge.RegisterVTable[combridge.IUnknown, protocolCompletedSink]("{5c4889f0-5ef6-4c5a-952c-d8f1b92d0574}", func(this uintptr, hr uintptr, value *uint16) uintptr {
		return combridge.Resolve[protocolCompletedSink](this).ProtocolCompleted(hr, value)
	})
}

type captureMenuCommand struct {
	owner   *capturePane
	kind    string
	item    unsafe.Pointer
	token   int64
	handler *combridge.ComObject[menuSelectedSink]
}
type capturePane struct {
	p                                      *pane
	web11, env9, separator, submenu        unsafe.Pointer
	menuToken, navigationToken, frameToken int64
	menuBound, navigationBound, frameBound bool
	handler                                *combridge.ComObject[menuRequestedSink]
	navigation                             *combridge.ComObject[captureNavigationSink]
	commands                               []*captureMenuCommand
	generation                             uint64
	language                               string
	target                                 *MediaTarget
	hover                                  *hoverState
}

func queryCOM(obj unsafe.Pointer, iid string) (unsafe.Pointer, error) {
	guid, err := windows.GUIDFromString(iid)
	if err != nil {
		return nil, err
	}
	var result unsafe.Pointer
	if hr := comCall(obj, 0, uintptr(unsafe.Pointer(&guid)), uintptr(unsafe.Pointer(&result))); failedHR(hr) {
		return nil, fmt.Errorf("WebView2 interface unavailable: 0x%08x", uint32(hr))
	}
	return result, nil
}
func comObject(obj unsafe.Pointer, slot int) (unsafe.Pointer, error) {
	var result unsafe.Pointer
	if hr := comCall(obj, slot, uintptr(unsafe.Pointer(&result))); failedHR(hr) || result == nil {
		return nil, fmt.Errorf("WebView2 object %d: 0x%08x", slot, uint32(hr))
	}
	return result, nil
}
func comInt(obj unsafe.Pointer, slot int) int32 {
	var result int32
	vtbl := *(*unsafe.Pointer)(obj)
	fn := *(*uintptr)(unsafe.Add(vtbl, uintptr(slot)*unsafe.Sizeof(uintptr(0))))
	syscall.SyscallN(fn, uintptr(obj), uintptr(unsafe.Pointer(&result)))
	return result
}

func (p *pane) bindCapture() (err error) {
	c := &capturePane{p: p, generation: p.sequence << 32}
	p.capture = c
	defer func() {
		if err != nil {
			p.releaseCapture()
		}
	}()
	if c.web11, err = queryCOM(unsafe.Pointer(p.web), "{0be78e56-c193-4051-b943-23b460c08bdb}"); err != nil {
		return err
	}
	if c.env9, err = queryCOM(unsafe.Pointer(p.env), "{f06f41bf-4b5a-49d8-b9f6-fa16cd29f274}"); err != nil {
		return err
	}
	c.handler = combridge.New[menuRequestedSink](c)
	if hr := comCall(c.web11, 100, c.handler.Ref(), uintptr(unsafe.Pointer(&c.menuToken))); failedHR(hr) {
		return fmt.Errorf("capture menu: 0x%08x", uint32(hr))
	}
	c.menuBound = true
	c.navigation = combridge.New[captureNavigationSink](c)
	if hr := comCall(unsafe.Pointer(p.web), 7, c.navigation.Ref(), uintptr(unsafe.Pointer(&c.navigationToken))); failedHR(hr) {
		return fmt.Errorf("capture navigation: 0x%08x", uint32(hr))
	}
	c.navigationBound = true
	if hr := comCall(unsafe.Pointer(p.web), 17, c.navigation.Ref(), uintptr(unsafe.Pointer(&c.frameToken))); failedHR(hr) {
		return fmt.Errorf("capture frame: 0x%08x", uint32(hr))
	}
	c.frameBound = true
	return c.bindHover()
}
func (c *capturePane) CaptureNavigationStarting(_ *edge.ICoreWebView2, _ unsafe.Pointer) uintptr {
	// Conservative invalidation includes every frame, including identical-URL reloads.
	c.generation++
	c.target = nil
	c.stopHover()
	return 0
}
func (p *pane) releaseCapture() {
	c := p.capture
	if c == nil {
		return
	}
	c.generation++
	c.target = nil
	c.releaseHover()
	if c.menuBound {
		comCall(c.web11, 101, uintptr(c.menuToken))
	}
	if c.navigationBound {
		comCall(unsafe.Pointer(p.web), 8, uintptr(c.navigationToken))
	}
	if c.frameBound {
		comCall(unsafe.Pointer(p.web), 18, uintptr(c.frameToken))
	}
	c.releaseMenu()
	if c.handler != nil {
		_ = c.handler.Close()
	}
	if c.navigation != nil {
		_ = c.navigation.Close()
	}
	for _, obj := range []unsafe.Pointer{c.env9, c.web11} {
		if obj != nil {
			comCall(obj, 2)
		}
	}
	p.capture = nil
}
func (c *capturePane) releaseMenu() {
	for _, cmd := range c.commands {
		comCall(cmd.item, 15, uintptr(cmd.token))
		_ = cmd.handler.Close()
		comCall(cmd.item, 2)
	}
	for _, obj := range []unsafe.Pointer{c.separator, c.submenu} {
		if obj != nil {
			comCall(obj, 2)
		}
	}
	c.commands = nil
	c.separator = nil
	c.submenu = nil
}
func (c *capturePane) createItem(label string, kind int) (unsafe.Pointer, error) {
	text, _ := windows.UTF16PtrFromString(label)
	var item unsafe.Pointer
	if hr := comCall(c.env9, 19, uintptr(unsafe.Pointer(text)), 0, uintptr(kind), uintptr(unsafe.Pointer(&item))); failedHR(hr) {
		return nil, fmt.Errorf("create menu item: 0x%08x", uint32(hr))
	}
	return item, nil
}
func (c *capturePane) prepareMenu() (err error) {
	if c.language != captureLanguage {
		c.releaseMenu()
		c.language = captureLanguage
	}
	if c.submenu != nil {
		return nil
	}
	defer func() {
		if err != nil {
			c.releaseMenu()
		}
	}()
	c.separator, err = c.createItem("", 3) // Separator
	if err != nil {
		return err
	}
	label := "采集到 Emulsion"
	entries := []struct{ label, kind string }{{"保存到采集箱", "inbox"}, {"保存到资源库目录…", "library-folder"}, {"另存到文件夹…", "folder"}}
	if captureLanguage == "en" {
		label = "Capture to Emulsion"
		entries = []struct{ label, kind string }{{"Save to inbox", "inbox"}, {"Save to library folder…", "library-folder"}, {"Save to folder…", "folder"}}
	}
	c.submenu, err = c.createItem(label, 4) // Submenu
	if err != nil {
		return err
	}
	children, err := comObject(c.submenu, 13)
	if err != nil {
		return err
	}
	defer comCall(children, 2)
	for i, entry := range entries {
		item, e := c.createItem(entry.label, 0)
		if e != nil {
			return e
		}
		cmd := &captureMenuCommand{owner: c, kind: entry.kind, item: item}
		cmd.handler = combridge.New[menuSelectedSink](cmd)
		if hr := comCall(item, 14, cmd.handler.Ref(), uintptr(unsafe.Pointer(&cmd.token))); failedHR(hr) {
			_ = cmd.handler.Close()
			comCall(item, 2)
			return fmt.Errorf("menu selection handler: 0x%08x", uint32(hr))
		}
		c.commands = append(c.commands, cmd)
		if hr := comCall(children, 6, uintptr(i), uintptr(item)); failedHR(hr) {
			return fmt.Errorf("append capture command: 0x%08x", uint32(hr))
		}
	}
	return nil
}
func (c *capturePane) ContextMenuRequested(_ *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
	c.target = nil
	if !captureEnabled || c.p.closed {
		return 0
	}
	target, err := comObject(args, 4)
	if err != nil {
		return 0
	}
	defer comCall(target, 2)
	kind := map[int32]string{1: "image", 3: "audio", 4: "video"}[comInt(target, 3)]
	if kind == "" {
		return 0
	}
	if err = c.prepareMenu(); err != nil {
		logf("capture menu unavailable: %v", err)
		return 0
	}
	// Some WebView2 runtimes report HasSourceUri=false for media while returning
	// a valid SourceUri. A successful nonempty URI remains the native hit itself.
	source, _ := comString(target, 13)
	pageURL, _ := comString(target, 6)
	frameURL, _ := comString(target, 7)
	title, _ := comString(unsafe.Pointer(c.p.web), webGetTitle)
	var nonce [16]byte
	if _, err = rand.Read(nonce[:]); err != nil {
		return 0
	}
	c.target = &MediaTarget{ID: hex.EncodeToString(nonce[:]), PageKey: c.p.platform, AccountKey: c.p.accountKey(), Title: title, Kind: kind, SourceURL: source, PageURL: pageURL, FrameURL: frameURL, MainFrame: comInt(target, 5) != 0, Generation: c.generation, Expires: time.Now().Add(5 * time.Minute)}
	valid := source != "" && ValidateMediaURL(source, kind) == nil
	library := captureLibraryAvailable != nil && captureLibraryAvailable()
	for _, cmd := range c.commands {
		enabled := uintptr(0)
		if valid && (cmd.kind == "folder" || library) {
			enabled = 1
		}
		comCall(cmd.item, 9, enabled)
	}
	items, err := comObject(args, 3)
	if err != nil {
		return 0
	}
	defer comCall(items, 2)
	count := comInt(items, 3)
	// A runtime may reuse the collection: never append our cached item twice.
	for i := int32(0); i < count; i++ {
		var item unsafe.Pointer
		comCall(items, 4, uintptr(i), uintptr(unsafe.Pointer(&item)))
		if item != nil {
			same := item == c.submenu
			comCall(item, 2)
			if same {
				return 0
			}
		}
	}
	if hr := comCall(items, 6, uintptr(count), uintptr(c.separator)); !failedHR(hr) {
		comCall(items, 6, uintptr(count+1), uintptr(c.submenu))
	}
	// Never set Handled: WebView2 displays the original menu and all native items.
	return 0
}
func (cmd *captureMenuCommand) CustomItemSelected(_, _ unsafe.Pointer) uintptr {
	c := cmd.owner
	if c.target == nil || !captureEnabled {
		return 0
	}
	target := *c.target
	c.target = nil // one selection consumes this menu hit
	if ValidateCaptureTarget(target) != nil {
		return 0
	}
	if pageDispatch != nil {
		pageDispatch(func() {
			if ValidateCaptureTarget(target) == nil && captureSelected != nil {
				captureSelected(target, cmd.kind)
			}
		})
	}
	return 0
}
func SetCaptureEnabled(enabled bool) error {
	if enabled {
		for _, p := range panes {
			if p.ready && !p.top && p.capture == nil {
				return fmt.Errorf("当前 WebView2 不支持素材采集，请更新运行时后重试")
			}
		}
	}
	captureEnabled = enabled
	for _, p := range panes {
		if p.capture != nil {
			p.capture.installHover()
		}
	}
	if !enabled {
		for _, p := range panes {
			if p.capture != nil {
				p.capture.target = nil
			}
		}
	}
	return nil
}
func ValidateCaptureTarget(target MediaTarget) error {
	if !captureEnabled {
		return ErrCaptureTargetExpired
	}
	return validateCaptureDocument(target)
}
func validateCaptureDocument(target MediaTarget) error {
	p := panes[target.PageKey]
	if time.Now().After(target.Expires) || p == nil || p.closed || p.failed || p.capture == nil || p.capture.generation != target.Generation || p.accountKey() != target.AccountKey {
		return ErrCaptureTargetExpired
	}
	return nil
}

type protocolReply struct {
	value string
	err   error
}
type protocolCompletion struct {
	reply     chan protocolReply
	mu        sync.Mutex
	abandoned bool
	late      func(protocolReply)
}

func (p *protocolCompletion) ProtocolCompleted(hr uintptr, value *uint16) uintptr {
	result := protocolReply{}
	if failedHR(hr) {
		result.err = fmt.Errorf("浏览器读取失败 (0x%08x)", uint32(hr))
	} else {
		result.value = windows.UTF16PtrToString(value)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.abandoned {
		if p.late != nil {
			p.late(result)
		}
		return 0
	}
	select {
	case p.reply <- result:
	default:
	}
	return 0
}
func (p *protocolCompletion) abandon() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.abandoned = true
	select {
	case result := <-p.reply:
		if p.late != nil {
			p.late(result)
		}
	default:
	}
}

func closeLateNetworkResource(target MediaTarget, result protocolReply, dispatch func(func())) {
	if result.err != nil {
		return
	}
	var response struct{ Resource struct{ Stream string } }
	if json.Unmarshal([]byte(result.value), &response) != nil || response.Resource.Stream == "" {
		return
	}
	dispatch(func() {
		p := panes[target.PageKey]
		if p == nil || p.web == nil || p.sequence != target.Generation>>32 {
			return
		}
		payload, _ := json.Marshal(map[string]string{"handle": response.Resource.Stream})
		name, _ := windows.UTF16PtrFromString("IO.close")
		body, _ := windows.UTF16PtrFromString(string(payload))
		sink := combridge.New[protocolCompletedSink](&protocolCompletion{reply: make(chan protocolReply, 1)})
		comCall(unsafe.Pointer(p.web), 36, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(body)), sink.Ref())
		_ = sink.Close()
	})
}
func CaptureProtocol(target MediaTarget, dispatch func(func())) ProtocolCall {
	return func(ctx context.Context, method string, params any, out any) error {
		payload, err := json.Marshal(params)
		if err != nil {
			return err
		}
		reply := make(chan protocolReply, 1)
		completion := &protocolCompletion{reply: reply}
		if method == "Network.loadNetworkResource" {
			completion.late = func(result protocolReply) { closeLateNetworkResource(target, result, dispatch) }
		}
		dispatch(func() {
			if ctx.Err() != nil {
				return
			}
			cleanup := method == "Emulsion.cleanup" || method == "IO.close" || method == "Runtime.releaseObjectGroup"
			if !cleanup {
				if err := validateCaptureDocument(target); err != nil {
					reply <- protocolReply{err: err}
					return
				}
			}
			p := panes[target.PageKey]
			if p == nil || p.web == nil || p.sequence != target.Generation>>32 {
				reply <- protocolReply{err: ErrCaptureTargetExpired}
				return
			}
			if method == "Emulsion.cleanup" {
				method = "Runtime.evaluate"
			}
			sink := combridge.New[protocolCompletedSink](completion)
			name, _ := windows.UTF16PtrFromString(method)
			body, _ := windows.UTF16PtrFromString(string(payload))
			hr := comCall(unsafe.Pointer(p.web), 36, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(body)), sink.Ref())
			// WebView2 retains the callback until completion, including late replies.
			_ = sink.Close()
			if failedHR(hr) {
				select {
				case reply <- protocolReply{err: fmt.Errorf("浏览器不支持此读取 (0x%08x)", uint32(hr))}:
				default:
				}
			}
		})
		select {
		case <-ctx.Done():
			completion.abandon()
			return ctx.Err()
		case result := <-reply:
			if result.err != nil {
				return result.err
			}
			if out == nil {
				return nil
			}
			return json.Unmarshal([]byte(result.value), out)
		}
	}
}
