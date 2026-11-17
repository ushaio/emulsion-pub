//go:build windows

package platformweb

import (
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/combridge"
	"github.com/wailsapp/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
)

//go:embed capture_hover.js
var captureHoverScript string

type hoverBindingSink interface {
	HoverBindingCalled(*edge.ICoreWebView2, unsafe.Pointer) uintptr
}
type hoverNavigationSink interface {
	HoverNavigationCompleted(*edge.ICoreWebView2, unsafe.Pointer) uintptr
}

func init() {
	combridge.RegisterVTable[combridge.IUnknown, hoverBindingSink]("{e2fda4be-5456-406c-a261-3d452138362c}", func(this uintptr, sender *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
		return combridge.Resolve[hoverBindingSink](this).HoverBindingCalled(sender, args)
	})
	combridge.RegisterVTable[combridge.IUnknown, hoverNavigationSink]("{d33a35bf-1c49-4f98-93ab-006e0533fe1c}", func(this uintptr, sender *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
		return combridge.Resolve[hoverNavigationSink](this).HoverNavigationCompleted(sender, args)
	})
}

type hoverFrame struct {
	contextID                                  int
	frameID, frameURL, pageURL, binding, nonce string
	generation                                 uint64
	lastSelection                              int
}
type hoverState struct {
	receiver                                  unsafe.Pointer
	binding                                   *combridge.ComObject[hoverBindingSink]
	navigation                                *combridge.ComObject[hoverNavigationSink]
	bindingToken, navigationToken, frameToken int64
	bindingBound, navigationBound, frameBound bool
	epoch                                     uint64
	availabilityKnown, libraryAvailable       bool
	frames                                    map[int]*hoverFrame
}
type hoverProtocolCallback struct{ done func(string, error) }

func (p *hoverProtocolCallback) ProtocolCompleted(hr uintptr, value *uint16) uintptr {
	if failedHR(hr) {
		p.done("", fmt.Errorf("WebView2 hover protocol: 0x%x", uint32(hr)))
	} else {
		p.done(windows.UTF16PtrToString(value), nil)
	}
	return 0
}

// Asynchronous only: never wait inside a WebView2 UI-thread callback.
func (c *capturePane) hoverProtocol(method string, params any, done func(string, error)) {
	if c.p.closed || c.p.web == nil {
		return
	}
	payload, err := json.Marshal(params)
	if err != nil {
		if done != nil {
			done("", err)
		}
		return
	}
	if done == nil {
		done = func(string, error) {}
	}
	callback := combridge.New[protocolCompletedSink](&hoverProtocolCallback{done: done})
	name, _ := windows.UTF16PtrFromString(method)
	body, _ := windows.UTF16PtrFromString(string(payload))
	hr := comCall(unsafe.Pointer(c.p.web), 36, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(body)), callback.Ref())
	_ = callback.Close()
	if failedHR(hr) {
		done("", fmt.Errorf("WebView2 hover protocol: 0x%x", uint32(hr)))
	}
}
func (c *capturePane) bindHover() error {
	h := &hoverState{frames: map[int]*hoverFrame{}}
	c.hover = h
	name, _ := windows.UTF16PtrFromString("Runtime.bindingCalled")
	if hr := comCall(unsafe.Pointer(c.p.web), 42, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&h.receiver))); failedHR(hr) {
		return fmt.Errorf("hover receiver: 0x%x", uint32(hr))
	}
	h.binding = combridge.New[hoverBindingSink](c)
	if hr := comCall(h.receiver, 3, h.binding.Ref(), uintptr(unsafe.Pointer(&h.bindingToken))); failedHR(hr) {
		return fmt.Errorf("hover binding: 0x%x", uint32(hr))
	}
	h.bindingBound = true
	h.navigation = combridge.New[hoverNavigationSink](c)
	if hr := comCall(unsafe.Pointer(c.p.web), 15, h.navigation.Ref(), uintptr(unsafe.Pointer(&h.navigationToken))); failedHR(hr) {
		return fmt.Errorf("hover navigation: 0x%x", uint32(hr))
	}
	h.navigationBound = true
	if hr := comCall(unsafe.Pointer(c.p.web), 19, h.navigation.Ref(), uintptr(unsafe.Pointer(&h.frameToken))); failedHR(hr) {
		return fmt.Errorf("hover frame: 0x%x", uint32(hr))
	}
	h.frameBound = true
	c.hoverProtocol("Runtime.enable", map[string]any{}, nil)
	return nil
}
func (c *capturePane) releaseHover() {
	h := c.hover
	if h == nil {
		return
	}
	c.stopHover()
	if h.bindingBound {
		comCall(h.receiver, 4, uintptr(h.bindingToken))
	}
	if h.navigationBound {
		comCall(unsafe.Pointer(c.p.web), 16, uintptr(h.navigationToken))
	}
	if h.frameBound {
		comCall(unsafe.Pointer(c.p.web), 20, uintptr(h.frameToken))
	}
	if h.binding != nil {
		_ = h.binding.Close()
	}
	if h.navigation != nil {
		_ = h.navigation.Close()
	}
	if h.receiver != nil {
		comCall(h.receiver, 2)
	}
	c.hover = nil
}
func (c *capturePane) stopHover() {
	if c.hover == nil {
		return
	}
	c.hover.epoch++
	for _, frame := range c.hover.frames {
		c.hoverProtocol("Runtime.evaluate", map[string]any{"contextId": frame.contextID, "expression": "globalThis.__emulsionMediaHover?.stop()"}, nil)
		c.hoverProtocol("Runtime.removeBinding", map[string]any{"name": frame.binding}, nil)
	}
	c.hover.frames = map[int]*hoverFrame{}
	c.hover.availabilityKnown = false
}
func (c *capturePane) HoverNavigationCompleted(_ *edge.ICoreWebView2, _ unsafe.Pointer) uintptr {
	c.installHover()
	return 0
}
func sameCaptureOrigin(page, frame string) bool {
	a, e1 := url.Parse(page)
	b, e2 := url.Parse(frame)
	return e1 == nil && e2 == nil && (a.Scheme == "https" || a.Scheme == "http") && a.Scheme == b.Scheme && a.Host == b.Host
}
func (c *capturePane) installHover() {
	if c.hover == nil {
		return
	}
	c.stopHover()
	if !captureEnabled || c.p.closed {
		return
	}
	epoch, generation := c.hover.epoch, c.generation
	alive := func() bool {
		return c.hover != nil && !c.p.closed && captureEnabled && c.hover.epoch == epoch && c.generation == generation
	}
	c.hoverProtocol("Page.getFrameTree", map[string]any{}, func(raw string, err error) {
		if err != nil || !alive() {
			return
		}
		var response struct{ FrameTree mediaFrameTree }
		if json.Unmarshal([]byte(raw), &response) != nil {
			return
		}
		root := response.FrameTree.Frame
		var visit func(mediaFrameTree)
		visit = func(tree mediaFrameTree) {
			if tree.Frame.ID == root.ID || sameCaptureOrigin(root.URL, tree.Frame.URL) {
				frameID, frameURL := tree.Frame.ID, tree.Frame.URL
				c.hoverProtocol("Page.createIsolatedWorld", map[string]any{"frameId": frameID, "worldName": "emulsion-hover-capture"}, func(raw string, err error) {
					if err != nil || !alive() {
						return
					}
					var world struct {
						ExecutionContextID int `json:"executionContextId"`
					}
					if json.Unmarshal([]byte(raw), &world) != nil || world.ExecutionContextID == 0 {
						return
					}
					var random [16]byte
					if _, err = rand.Read(random[:]); err != nil {
						return
					}
					nonce := hex.EncodeToString(random[:])
					frame := &hoverFrame{contextID: world.ExecutionContextID, frameID: frameID, frameURL: frameURL, pageURL: root.URL, binding: "__emulsionCapture_" + nonce, nonce: nonce, generation: generation}
					c.hover.frames[frame.contextID] = frame
					c.hoverProtocol("Runtime.addBinding", map[string]any{"name": frame.binding, "executionContextId": frame.contextID}, func(_ string, err error) {
						if err != nil || !alive() {
							return
						}
						configuration, _ := json.Marshal(map[string]any{"binding": frame.binding, "nonce": frame.nonce, "language": captureLanguage, "libraryAvailable": captureLibraryAvailable != nil && captureLibraryAvailable()})
						c.hoverProtocol("Runtime.evaluate", map[string]any{"contextId": frame.contextID, "expression": fmt.Sprintf(captureHoverScript, configuration)}, nil)
					})
				})
			}
			for _, child := range tree.ChildFrames {
				visit(child)
			}
		}
		visit(response.FrameTree)
	})
}
func (c *capturePane) HoverBindingCalled(_ *edge.ICoreWebView2, args unsafe.Pointer) uintptr {
	if c.hover == nil || !captureEnabled || c.p.closed {
		return 0
	}
	raw, err := comString(args, 3)
	if err != nil || len(raw) > 4096 {
		return 0
	}
	var event struct {
		Name, Payload      string
		ExecutionContextID int `json:"executionContextId"`
	}
	if json.Unmarshal([]byte(raw), &event) != nil {
		return 0
	}
	frame := c.hover.frames[event.ExecutionContextID]
	if frame == nil || event.Name != frame.binding || frame.generation != c.generation {
		return 0
	}
	var selection struct{ Nonce, ID, Destination string }
	if json.Unmarshal([]byte(event.Payload), &selection) != nil || selection.Nonce != frame.nonce {
		return 0
	}
	if selection.Destination != "inbox" && selection.Destination != "library-folder" && selection.Destination != "folder" {
		return 0
	}
	if selection.Destination != "folder" && (captureLibraryAvailable == nil || !captureLibraryAvailable()) {
		return 0
	}
	var id int
	if _, err = fmt.Sscan(selection.ID, &id); err != nil || id <= frame.lastSelection {
		return 0
	}
	frame.lastSelection = id
	epoch := c.hover.epoch
	selectedID, _ := json.Marshal(selection.ID)
	c.hoverProtocol("Runtime.evaluate", map[string]any{"contextId": frame.contextID, "expression": fmt.Sprintf("globalThis.__emulsionMediaHover?.take(%s)", selectedID), "returnByValue": true}, func(raw string, err error) {
		if err != nil || c.hover == nil || c.hover.epoch != epoch || !captureEnabled || c.p.closed || c.generation != frame.generation {
			return
		}
		var response struct {
			Result struct {
				Value struct{ Source, Kind, FrameURL, Destination string }
			}
		}
		if json.Unmarshal([]byte(raw), &response) != nil {
			return
		}
		hit := response.Result.Value
		if hit.Destination != selection.Destination || ValidateMediaURL(hit.Source, hit.Kind) != nil {
			return
		}
		if hit.Kind != "image" && hit.Kind != "video" && hit.Kind != "audio" {
			return
		}
		// Same-document pushState/hash changes do not invalidate generation.
		// Resolve the live native frame instead of accepting a message's page URL.
		c.hoverProtocol("Page.getFrameTree", map[string]any{}, func(raw string, err error) {
			if err != nil || c.hover == nil || c.hover.epoch != epoch || !captureEnabled || c.p.closed || c.generation != frame.generation {
				return
			}
			var tree struct{ FrameTree mediaFrameTree }
			if json.Unmarshal([]byte(raw), &tree) != nil {
				return
			}
			matched := false
			var visit func(mediaFrameTree)
			visit = func(node mediaFrameTree) {
				if node.Frame.ID == frame.frameID && sameCaptureDocumentURL(node.Frame.URL, hit.FrameURL) {
					matched = true
				}
				for _, child := range node.ChildFrames {
					visit(child)
				}
			}
			visit(tree.FrameTree)
			if !matched {
				return
			}
			var random [16]byte
			if _, err = rand.Read(random[:]); err != nil {
				return
			}
			title, _ := comString(unsafe.Pointer(c.p.web), webGetTitle)
			pageURL, _ := comString(unsafe.Pointer(c.p.web), 4)
			target := MediaTarget{ID: hex.EncodeToString(random[:]), PageKey: c.p.platform, AccountKey: c.p.accountKey(), Title: title, Kind: hit.Kind, SourceURL: hit.Source, PageURL: pageURL, FrameURL: hit.FrameURL, FrameID: frame.frameID, Generation: frame.generation, Expires: time.Now().Add(5 * time.Minute)}
			if pageDispatch != nil {
				pageDispatch(func() {
					if ValidateCaptureTarget(target) == nil && captureSelected != nil {
						captureSelected(target, hit.Destination)
					}
				})
			}
		})
	})
	return 0
}

// Called by the existing state refresh; no extra UI-thread timer or file IO.
func RefreshCaptureHoverAvailability() {
	available := captureLibraryAvailable != nil && captureLibraryAvailable()
	for _, p := range panes {
		if p.capture == nil || p.capture.hover == nil {
			continue
		}
		c := p.capture
		h := c.hover
		if h.availabilityKnown && h.libraryAvailable == available {
			continue
		}
		h.availabilityKnown = true
		h.libraryAvailable = available
		for _, frame := range h.frames {
			c.hoverProtocol("Runtime.evaluate", map[string]any{"contextId": frame.contextID, "expression": fmt.Sprintf("globalThis.__emulsionMediaHover?.availability(%t)", available)}, nil)
		}
	}
}
