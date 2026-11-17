//go:build windows

package platformweb

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type hoverDOMNode struct {
	NodeID                int `json:"nodeId"`
	NodeName, NodeValue   string
	Attributes            []string
	Children, ShadowRoots []hoverDOMNode
}

func runCaptureHoverFixture(t *testing.T, p *pane, queue chan func(), wait func(string, func() bool), selected *[]MediaTarget, readCount func() int32) {
	t.Helper()
	call := func(method string, params any, out any) {
		done := false
		var callErr error
		p.capture.hoverProtocol(method, params, func(raw string, err error) {
			callErr = err
			if err == nil && out != nil {
				callErr = json.Unmarshal([]byte(raw), out)
			}
			done = true
		})
		wait(method, func() bool { return done })
		if callErr != nil {
			t.Fatal(method, callErr)
		}
	}
	eval := func(expression string) json.RawMessage {
		var result struct {
			Result           struct{ Value json.RawMessage }
			ExceptionDetails json.RawMessage
		}
		call("Runtime.evaluate", map[string]any{"expression": expression, "returnByValue": true}, &result)
		if len(result.ExceptionDetails) > 0 {
			t.Fatalf("fixture script: %s", result.ExceptionDetails)
		}
		return result.Result.Value
	}
	if string(eval("document.querySelector('[data-emulsion-capture]')===null")) != "true" {
		t.Fatal("disabled mode left overlay")
	}
	// The site intentionally suppresses native right-click. Hover must still work,
	// and image-link navigation must not run when our button is selected.
	eval(`window.captureContexts=0;document.oncontextmenu=e=>{window.captureContexts++;e.preventDefault()};const image=document.querySelector('#media');const link=document.createElement('a');link.href='/unwanted-navigation';image.replaceWith(link);link.append(image);`)
	_ = SetCaptureEnabled(true)
	wait("hover registered", func() bool { return len(p.capture.hover.frames) > 0 })
	call("DOM.enable", map[string]any{}, nil)
	findNode := func(id string) int {
		var result struct{ Root hoverDOMNode }
		call("DOM.getDocument", map[string]any{"depth": -1, "pierce": true}, &result)
		found := 0
		var walk func(hoverDOMNode)
		walk = func(node hoverDOMNode) {
			for i := 0; i+1 < len(node.Attributes); i += 2 {
				if node.Attributes[i] == "id" && node.Attributes[i+1] == id {
					found = node.NodeID
				}
			}
			for _, child := range node.Children {
				walk(child)
			}
			for _, child := range node.ShadowRoots {
				walk(child)
			}
		}
		walk(result.Root)
		return found
	}
	move := func(x, y float64) {
		call("Input.dispatchMouseEvent", map[string]any{"type": "mouseMoved", "x": x, "y": y}, nil)
	}
	clickNode := func(node int) {
		if node == 0 {
			t.Fatal("missing hover control")
		}
		var box struct{ Model struct{ Border []float64 } }
		call("DOM.getBoxModel", map[string]any{"nodeId": node}, &box)
		if len(box.Model.Border) < 6 {
			t.Fatal("hover control has no visible box")
		}
		x, y := (box.Model.Border[0]+box.Model.Border[4])/2, (box.Model.Border[1]+box.Model.Border[5])/2
		move(x, y)
		for _, kind := range []string{"mousePressed", "mouseReleased"} {
			call("Input.dispatchMouseEvent", map[string]any{"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1}, nil)
		}
	}
	// Allow the async script install to finish without guessing a sleep.
	var rootFrame *hoverFrame
	wait("hover script", func() bool {
		for _, frame := range p.capture.hover.frames {
			rootFrame = frame
			break
		}
		if rootFrame == nil {
			return false
		}
		return findNode("trigger") != 0
	})
	reads := readCount()
	move(100, 100)
	// rAF host rendering is observable via its native top-layer state.
	wait("hover button visible", func() bool {
		return string(eval("document.querySelector('[data-emulsion-capture]')?.matches(':popover-open')")) == "true"
	})
	if len(*selected) != 0 || readCount() != reads {
		t.Fatal("hover itself started capture")
	}
	if string(eval(`Object.keys(globalThis).some(k=>k.startsWith('__emulsionCapture_'))`)) != "false" {
		t.Fatal("binding exposed in page main world")
	}
	// Synthetic page dispatch cannot authorize a selection, even with DOM access.
	eval(`document.querySelector('#media').dispatchEvent(new PointerEvent('pointermove',{bubbles:true}));window.chrome?.webview?.postMessage({destination:'inbox',source:'https://unrelated.test/'})`)
	clickNode(findNode("trigger"))
	var screenshot struct{ Data string }
	call("Page.captureScreenshot", map[string]any{"format": "png"}, &screenshot)
	if data, err := base64.StdEncoding.DecodeString(screenshot.Data); err == nil {
		if err = os.WriteFile(filepath.Join("..", ".tmp", "capture-hover-native.png"), data, 0o600); err != nil {
			t.Logf("optional screenshot: %v", err)
		}
	}
	var panel struct{ Root hoverDOMNode }
	call("DOM.getDocument", map[string]any{"depth": -1, "pierce": true}, &panel)
	first := 0
	var findFirst func(hoverDOMNode)
	findFirst = func(node hoverDOMNode) {
		for i := 0; i+1 < len(node.Attributes); i += 2 {
			if node.Attributes[i] == "id" && node.Attributes[i+1] == "destinations" {
				for _, child := range node.Children {
					if child.NodeName == "BUTTON" {
						first = child.NodeID
						return
					}
				}
			}
		}
		for _, child := range node.Children {
			findFirst(child)
		}
		for _, child := range node.ShadowRoots {
			findFirst(child)
		}
	}
	findFirst(panel.Root)
	var resolved struct {
		Object struct {
			ObjectID string `json:"objectId"`
		}
	}
	call("DOM.resolveNode", map[string]any{"nodeId": first}, &resolved)
	call("Runtime.callFunctionOn", map[string]any{"objectId": resolved.Object.ObjectID, "functionDeclaration": "function(){this.click()}"}, nil)
	call("Runtime.releaseObject", map[string]any{"objectId": resolved.Object.ObjectID}, nil)
	if len(*selected) != 0 {
		t.Fatal("synthetic page click authorized capture")
	}
	clickNode(first)
	wait("trusted hover selected", func() bool { return len(*selected) == 1 })
	if (*selected)[0].FrameID == "" || (*selected)[0].SourceURL == "" || (*selected)[0].PageKey != p.platform {
		t.Fatal("hover did not bind exact native frame")
	}
	if string(eval("location.pathname")) != "\"/\"" {
		t.Fatal("capture button followed image link")
	}
	if readCount() != reads {
		t.Fatal("selection callback fixture unexpectedly read media")
	}
	// The same document may change URL without a navigation-completed event.
	eval(`history.pushState({},'', '/spa-route#section')`)
	move(100, 100)
	wait("SPA hover visible", func() bool {
		return string(eval("document.querySelector('[data-emulsion-capture]')?.matches(':popover-open')")) == "true"
	})
	clickNode(findNode("trigger"))
	call("DOM.getDocument", map[string]any{"depth": -1, "pierce": true}, &panel)
	first = 0
	findFirst(panel.Root)
	clickNode(first)
	wait("SPA trusted selection", func() bool { return len(*selected) == 2 })
	if !strings.Contains((*selected)[1].PageURL, "/spa-route#section") {
		t.Fatal("SPA selection retained stale page URL")
	}
	_ = SetCaptureEnabled(false)
	wait("hover cleanup", func() bool { return string(eval("document.querySelector('[data-emulsion-capture]')===null")) == "true" })
	if string(eval("typeof document.oncontextmenu")) != "\"function\"" {
		t.Fatal("site contextmenu was changed")
	}
	_ = SetCaptureEnabled(true)
	oldGeneration := p.capture.generation
	if err := p.web.Navigate((*selected)[0].PageURL); err != nil {
		t.Fatal(err)
	}
	wait("hover reinjected after navigation", func() bool {
		return p.capture.generation > oldGeneration && string(eval("!!document.querySelector('[data-emulsion-capture]')")) == "true"
	})
	_ = SetCaptureEnabled(false)
	t.Log("trusted hover selection succeeded despite custom contextmenu; exact frame/currentSrc, zero hover reads, link isolation, synthetic click rejection, SPA URL, navigation reinjection and off cleanup verified")
}
