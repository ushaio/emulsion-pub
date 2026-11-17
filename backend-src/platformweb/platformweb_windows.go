//go:build windows

// Package platformweb 在主窗口里嵌入原生子 WebView2（Windows，同窗口内真正的子控件）。
//
// 2026-11 闪退/卡死修复后的实现要点（对应 P0/P1/P2）：
//
//   - 主窗口 HWND 不再在 app.Run() 之前读取（那时 Wails 还没创建原生窗口，会拿到零句柄）。
//     改由 App 绑定在 InvokeSync 的 UI 线程里用运行中的 mainWindowRef 现取，见
//     app_platform_webview.go 的 AttachPlatformWebView 与下面的 SetMainHWND。
//
//   - 不再调用 edge.Chromium.Embed。它在「创建环境」出错时会先调日志回调再 os.Exit(1)
//     （recover 拦不住）；而环境回调拿到 nil 时 Embed 的等待循环永远等不到 inited，
//     会卡死 UI 线程。这里改为：
//     ① webviewloader.CreateCoreWebView2EnvironmentWithOptions 异步创建环境（自带 user-data
//     folder，互不共享 Wails 的 profile）；
//     ② 环境回调里再异步 CreateCoreWebView2Controller；
//     ③ controller 回调里设置 Bounds / Visible 并 Navigate。
//     失败全部进状态机（fail），UI 线程不阻塞等待 channel / 消息循环。
//
//   - 尺寸/可见/层级：SetWindowPos 调整子 HWND 后再 controller.PutBounds（STATIC 不会替你
//     调 put_Bounds）；显示用 controller.PutIsVisible(true)；父窗口内排序用 HWND_TOP 且
//     **不带 SWP_NOZORDER**。
//
//   - Cookie 读取：go-webview2 v1.0.22 的 CookieManager.GetCookies 把「结果列表指针」当作
//     异步回调 handler 传入，是明确的 COM 签名错误（会崩溃），暂停使用；待接入
//     CallDevToolsProtocolMethod("Network.getAllCookies") 的正确异步封装后再启用。
package platformweb

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/combridge"
	"github.com/wailsapp/go-webview2/pkg/edge"
	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

var (
	user32             = windows.NewLazySystemDLL("user32.dll")
	procCreateWindowEx = user32.NewProc("CreateWindowExW")
	procSetWindowPos   = user32.NewProc("SetWindowPos")
	procShowWindow     = user32.NewProc("ShowWindow")
	procDestroyWindow  = user32.NewProc("DestroyWindow")
	procGetClientRect  = user32.NewProc("GetClientRect")
)

const (
	wsChild        = 0x40000000
	wsVisible      = 0x10000000
	wsClipSiblings = 0x04000000
	wsClipChildren = 0x02000000

	swHide = 0
	swShow = 5

	swpNoActivate = 0x0010
	hwndTop       = 0 // HWND_TOP

	// ICoreWebView2Environment vtable：IUnknown(3) 之后第 4 项
	envSlotCreateController = 3
	// ICoreWebView2Controller vtable：PutBounds 与 Close 的槽位（见 go-webview2 v1.0.22 的
	// _ICoreWebView2ControllerVtbl 定义）
	ctlSlotPutBounds = 6
	ctlSlotClose     = 24
)

// rect 与 w32.Rect 同布局；PutBounds 需要按值传 RECT，Win64 下按指针传。
type rect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

var (
	mu       sync.Mutex
	mainHWND uintptr
	panes    = map[string]*pane{}
)

// pane 表示一个平台的内嵌网页实例。所有字段只在 UI 线程读写（App 绑定都走 InvokeSync，
// 异步回调也回到 UI 线程的消息泵上）。
type pane struct {
	platform            string
	rootKey             string
	parentKey           string
	sequence            uint64
	hwnd                uintptr
	url                 string
	dpr                 float64
	x, y, width, height int
	visible             bool
	failed              bool
	// cookies 是登录窗口抓到的会话 cookie（如公众号），在 WebView2 就绪后、导航前注入，
	// 让这个独立 profile 的内嵌网页也带上登录态。
	cookies map[string]string

	ctl                                 *edge.ICoreWebView2Controller
	web                                 *edge.ICoreWebView2
	handler                             *combridge.ComObject[controllerCompletedSink]
	env                                 *edge.ICoreWebView2Environment
	newWindowHandler                    *combridge.ComObject[newWindowSink]
	closeRequestedHandler               *combridge.ComObject[closeRequestedSink]
	newWindowToken, closeRequestedToken int64
	newWindowBound, closeRequestedBound bool
	newWindowArgs, newWindowDeferral    unsafe.Pointer
	capture                             *capturePane

	ready  bool
	closed bool

	// 仅顶层登录窗口用：是否顶层窗口、CDP 调试端口（供 App 读 cookie/判断登录）。
	top       bool
	popup     bool
	debugPort int
}

var logMu sync.Mutex

func logf(format string, args ...any) {
	dir := filepath.Join(os.Getenv("AppData"), "Emulsion")
	_ = os.MkdirAll(dir, 0o755)
	f, err := os.OpenFile(filepath.Join(dir, "platformweb.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	logMu.Lock()
	defer logMu.Unlock()
	fmt.Fprintf(f, "%s %s\n", time.Now().Format("2006-01-02 15:04:05.000"), fmt.Sprintf(format, args...))
	_ = f.Close()
}

// SetMainWindow 记录主窗口原生句柄（Windows 为 HWND，macOS 为 NSWindow 指针）。由 App 绑定在 UI 线程里、
// App 运行之后调用（见 app_platform_webview.go），不再由 main.go 在 Run 之前调用。
func SetMainWindow(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	mu.Lock()
	mainHWND = hwnd
	mu.Unlock()
	logf("main HWND = 0x%x", hwnd)
}

func MainWindow() uintptr {
	mu.Lock()
	defer mu.Unlock()
	return mainHWND
}

func pixels(v int, dpr float64) int {
	if dpr <= 0 {
		dpr = 1
	}
	return int(float64(v) * dpr)
}

// instanceKey 是内嵌网页实例的隔离单位，同时充当 user-data folder 名。
//
// 平台级实例用平台 slug（如 wechat_mp）；账号级实例用 "平台#账号ID"（如 wechat_mp#acc_1），
// 这样一个平台下的多个账号各自持有独立的 WebView2 profile，登录态互不串。
// 这里把它收敛成文件名安全的形式（非法字符统一换成 '-'）。
func instanceKey(key string) string {
	var b strings.Builder
	for _, r := range key {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '_', r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('-')
		}
	}
	if b.Len() == 0 {
		return "default"
	}
	return b.String()
}

// controllerCompletedSink 是 ICoreWebView2CreateCoreWebView2ControllerCompletedHandler 的 Go 侧
// 实现接口。通过 combridge 注册到官方 IID，再 combridge.New 出 COM 对象交给 ViewView2 回调。
type controllerCompletedSink interface {
	CreateCoreWebView2ControllerCompleted(errorCode uintptr, createdController *edge.ICoreWebView2Controller) uintptr
}

func init() {
	combridge.RegisterVTable[combridge.IUnknown, controllerCompletedSink](
		"{6c4819f3-c9b7-4260-8127-c9f5bde7f68c}",
		func(this uintptr, errorCode uintptr, createdController *edge.ICoreWebView2Controller) uintptr {
			return combridge.Resolve[controllerCompletedSink](this).CreateCoreWebView2ControllerCompleted(errorCode, createdController)
		},
	)
}

// comCall 直接按 COM vtable 槽位调用。仅用于 edge 未导出包装的两个点：环境
// CreateCoreWebView2Controller（需要未导出的 handler 类型）与 controller.Bounds/Close。
// uintptr arguments can hold Go out-pointers; keep their allocations stable
// across this wrapper's growing stack before syscall.SyscallN is reached.
//
//go:uintptrescapes
func comCall(obj unsafe.Pointer, slot int, args ...uintptr) uintptr {
	vtbl := *(*unsafe.Pointer)(obj)
	fn := *(*uintptr)(unsafe.Add(vtbl, uintptr(slot)*unsafe.Sizeof(uintptr(0))))
	argv := make([]uintptr, 0, len(args)+1)
	argv = append(argv, uintptr(obj))
	argv = append(argv, args...)
	r, _, _ := syscall.SyscallN(fn, argv...)
	return r
}

func failedHR(hr uintptr) bool { return int32(hr) < 0 }

// Attach 必须在主 UI 线程调用（App 绑定里用 InvokeSync 包起来）。它只负责创建子 HWND 并
// 发起异步初始化，随即返回；初始化结果通过回调与 platformweb.log 反映。
func Attach(platform, url string, x, y, w, h int, dpr float64, cookies map[string]string) error {
	logf("Attach %s url=%s rect=%d,%d %dx%d dpr=%.2f cookies=%d", platform, url, x, y, w, h, dpr, len(cookies))
	if w <= 1 || h <= 1 {
		return fmt.Errorf("网页区域尺寸无效")
	}
	mu.Lock()
	existing := panes[platform]
	parent := mainHWND
	mu.Unlock()
	if existing != nil {
		if existing.failed {
			Close(platform)
			if strings.Contains(platform, "/page-") {
				return fmt.Errorf("网页页签初始化失败，请从原页面重新打开")
			}
			return Attach(platform, url, x, y, w, h, dpr, cookies)
		}
		existing.resize(x, y, w, h, dpr)
		existing.show()
		existing.focus()
		// 登录窗口刚抓到会话时，重复打开这个账号要把 cookie 注入并刷新，才能从「未登录」变「已登录」。
		existing.cookies = cookies
		if len(cookies) > 0 && existing.web != nil {
			existing.applyCookies()
			_ = comCall(unsafe.Pointer(existing.web), webSlotReload)
		}
		return nil
	}
	if parent == 0 {
		return fmt.Errorf("主窗口句柄未就绪")
	}
	if strings.Contains(platform, "/page-") {
		return fmt.Errorf("网页页签已关闭")
	}
	pageSequence++
	p := &pane{platform: platform, url: url, dpr: dpr, cookies: cookies, debugPort: freePort(),
		x: x, y: y, width: w, height: h, sequence: pageSequence}
	if err := p.createChildWindow(true); err != nil {
		return err
	}
	mu.Lock()
	panes[platform] = p
	mu.Unlock()
	p.start()
	emitPageEvent(PageEvent{Kind: "changed", Key: platform})
	return nil
}

func (p *pane) createChildWindow(visible bool) error {
	parent := MainWindow()
	if parent == 0 {
		return fmt.Errorf("主窗口句柄未就绪")
	}
	class, _ := windows.UTF16PtrFromString("STATIC")
	title, _ := windows.UTF16PtrFromString("")
	style := uintptr(wsChild | wsClipSiblings | wsClipChildren)
	if visible {
		style |= wsVisible
	}
	hInst, _, _ := procGetModuleHandleW.Call(0)
	hwnd, _, callErr := procCreateWindowEx.Call(
		0,
		uintptr(unsafe.Pointer(class)),
		uintptr(unsafe.Pointer(title)),
		style,
		uintptr(pixels(p.x, p.dpr)), uintptr(pixels(p.y, p.dpr)),
		uintptr(pixels(p.width, p.dpr)), uintptr(pixels(p.height, p.dpr)),
		parent, 0, hInst, 0,
	)
	if hwnd == 0 {
		logf("CreateWindowEx failed: %v", callErr)
		return fmt.Errorf("创建子窗口失败: %v", callErr)
	}
	logf("child HWND = 0x%x", hwnd)

	p.hwnd = hwnd
	p.visible = visible
	return nil
}

func (p *pane) start() {
	dataPath := filepath.Join(os.Getenv("AppData"), "Emulsion", "platform-web", instanceKey(p.platform))
	logf("creating environment %s dataPath=%s top=%v port=%d", p.platform, dataPath, p.top, p.debugPort)
	if p.debugPort > 0 {
		if err := webviewloader.CreateCoreWebView2EnvironmentWithOptions(
			p,
			webviewloader.WithUserDataFolder(dataPath),
			webviewloader.WithAdditionalBrowserArguments(fmt.Sprintf("--remote-debugging-port=%d", p.debugPort)),
		); err != nil {
			p.fail(fmt.Errorf("create environment: %w", err))
		}
		return
	}
	if err := webviewloader.CreateCoreWebView2EnvironmentWithOptions(
		p,
		webviewloader.WithUserDataFolder(dataPath),
	); err != nil {
		p.fail(fmt.Errorf("create environment: %w", err))
	}
}

// EnvironmentCompleted 实现 webviewloader.ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler。
func (p *pane) EnvironmentCompleted(errorCode webviewloader.HRESULT, createdEnvironment *webviewloader.ICoreWebView2Environment) webviewloader.HRESULT {
	if p.closed {
		return 0
	}
	if errorCode < 0 || createdEnvironment == nil {
		p.fail(fmt.Errorf("environment creation failed: 0x%08X", uint32(errorCode)))
		return 0
	}
	p.env = (*edge.ICoreWebView2Environment)(unsafe.Pointer(createdEnvironment))
	comCall(unsafe.Pointer(p.env), 1)
	p.createController()
	return 0
}

func (p *pane) createController() {
	// 持有 handler 到 controller 回调结束；异步操作自己也会 AddRef，故可安全等待。
	sink := combridge.New[controllerCompletedSink](p)
	p.handler = sink
	if hr := comCall(unsafe.Pointer(p.env), envSlotCreateController, p.hwnd, sink.Ref()); failedHR(hr) {
		p.fail(fmt.Errorf("CreateCoreWebView2Controller failed: 0x%08X", uint32(hr)))
	}
}

func (p *pane) CreateCoreWebView2ControllerCompleted(errorCode uintptr, createdController *edge.ICoreWebView2Controller) uintptr {
	if p.closed {
		// 迟到的回调：允许它走完清理（P2）。
		if createdController != nil {
			comCall(unsafe.Pointer(createdController), ctlSlotClose)
		}
		return 0
	}
	if failedHR(errorCode) || createdController == nil {
		p.fail(fmt.Errorf("controller creation failed: 0x%08X", uint32(errorCode)))
		return 0
	}
	createdController.AddRef()
	web, err := createdController.GetCoreWebView2()
	if err != nil {
		createdController.Release()
		p.fail(fmt.Errorf("GetCoreWebView2: %w", err))
		return 0
	}
	p.ctl = createdController
	p.web = web
	p.applyBounds()
	_ = createdController.PutIsVisible(p.top || p.visible)
	if err := p.bindPageEvents(); err != nil {
		p.fail(err)
		return 0
	}
	// Capture is optional: old runtimes keep their normal browser menus.
	if !p.top {
		if err := p.bindCapture(); err != nil {
			logf("capture unavailable: %v", err)
		}
	}
	p.applyCookies()
	if p.newWindowArgs != nil {
		if err := p.finishNewWindow(web); err != nil {
			p.fail(err)
			return 0
		}
	} else {
		if err := web.Navigate(p.url); err != nil {
			p.fail(fmt.Errorf("Navigate: %w", err))
			return 0
		}
	}
	p.ready = true
	logf("ready %s", p.platform)
	if !p.top {
		emitPageEvent(PageEvent{Kind: "changed", Key: p.platform})
	}
	return 0
}

// applyCookies 把登录窗口抓到的会话 cookie 注入本 pane 的 WebView2（导航前调用）。
// 用 ICoreWebView2_2.GetCookieManager（读 CookieManager.GetCookies 有 bug，但写 AddOrUpdateCookie 正常）。
func (p *pane) applyCookies() {
	if len(p.cookies) == 0 || p.web == nil {
		return
	}
	host := ""
	if u, err := url.Parse(p.url); err == nil {
		host = u.Hostname()
	}
	if host == "" {
		return
	}
	w2, err := p.web.QueryInterface2()
	if err != nil {
		logf("cookies: QueryInterface2 %s: %v", p.platform, err)
		return
	}
	defer w2.Release()
	cm, err := w2.GetCookieManager()
	if err != nil {
		logf("cookies: GetCookieManager %s: %v", p.platform, err)
		return
	}
	injected := 0
	for name, value := range p.cookies {
		ck, e := cm.CreateCookie(name, value, host, "/")
		if e != nil {
			continue
		}
		if e := cm.AddOrUpdateCookie(ck); e == nil {
			injected++
		}
	}
	logf("cookies: injected %d/%d for %s host=%s", injected, len(p.cookies), p.platform, host)
}

// applyBounds 把 controller 的 Bounds 同步到子 HWND 当前客户区（物理像素）。
func (p *pane) applyBounds() {
	if p.ctl == nil {
		return
	}
	var rc rect
	if ok, _, err := procGetClientRect.Call(p.hwnd, uintptr(unsafe.Pointer(&rc))); ok == 0 {
		logf("GetClientRect failed: %v", err)
		return
	}
	if hr := comCall(unsafe.Pointer(p.ctl), ctlSlotPutBounds, uintptr(unsafe.Pointer(&rc))); failedHR(hr) {
		logf("PutBounds failed: 0x%08X", uint32(hr))
	}
}

func (p *pane) resize(x, y, w, h int, dpr float64) {
	p.x, p.y, p.width, p.height = x, y, w, h
	p.dpr = dpr
	procSetWindowPos.Call(p.hwnd, hwndTop,
		uintptr(pixels(x, dpr)), uintptr(pixels(y, dpr)),
		uintptr(pixels(w, dpr)), uintptr(pixels(h, dpr)),
		swpNoActivate, // 只动尺寸/位置，不动 Z-order
	)
	p.applyBounds()
	if p.ctl != nil {
		_ = p.ctl.NotifyParentWindowPositionChanged()
	}
}

func (p *pane) show() {
	p.visible = true
	if p.ctl != nil {
		_ = p.ctl.PutIsVisible(true)
	}
	procShowWindow.Call(p.hwnd, swShow)
}

// focus 把键盘焦点交给网页（只用于首次从侧栏打开；弹窗隐藏后恢复不应抢焦点）。
func (p *pane) focus() {
	if p.ctl != nil {
		_ = p.ctl.MoveFocus(edge.COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
	}
}

func (p *pane) hide() {
	p.visible = false
	if p.ctl != nil {
		_ = p.ctl.PutIsVisible(false)
	}
	procShowWindow.Call(p.hwnd, swHide)
}

func (p *pane) fail(err error) {
	logf("FAILED %s: %v", p.platform, err)
	p.ready = false
	p.failed = true
	_ = p.finishNewWindow(nil)
	p.releasePageEvents()
	p.releaseCapture()
	procShowWindow.Call(p.hwnd, swHide)
	if p.web != nil {
		p.web.Release()
		p.web = nil
	}
	if p.ctl != nil {
		comCall(unsafe.Pointer(p.ctl), ctlSlotClose)
		p.ctl.Release()
		p.ctl = nil
	}
	if p.handler != nil {
		_ = p.handler.Close()
		p.handler = nil
	}
	if p.env != nil {
		comCall(unsafe.Pointer(p.env), 2)
		p.env = nil
	}
	if !p.top {
		emitPageEvent(PageEvent{Kind: "error", Key: p.platform, Message: err.Error()})
	}
}

// close 在 UI 线程销毁 COM 对象；调用者随后 DestroyWindow。迟到回调由 closed 分支兜底。
func (p *pane) close() {
	if p.closed {
		return
	}
	p.closed = true
	_ = p.finishNewWindow(nil)
	p.releasePageEvents()
	p.releaseCapture()
	if p.web != nil {
		p.web.Release()
		p.web = nil
	}
	if p.ctl != nil {
		comCall(unsafe.Pointer(p.ctl), ctlSlotClose)
		p.ctl.Release()
		p.ctl = nil
	}
	if p.handler != nil {
		_ = p.handler.Close()
		p.handler = nil
	}
	if p.env != nil {
		comCall(unsafe.Pointer(p.env), 2)
		p.env = nil
	}
}

// SetBounds 必须在 UI 线程调用。
func SetBounds(platform string, x, y, w, h int, dpr float64) error {
	mu.Lock()
	p := panes[platform]
	mu.Unlock()
	if p == nil {
		return nil
	}
	if w <= 1 || h <= 1 {
		return fmt.Errorf("网页区域尺寸无效")
	}
	p.resize(x, y, w, h, dpr)
	return nil
}

// ReadCookies 暂停使用：go-webview2 v1.0.22 的 CookieManager.GetCookies 把结果指针当异步
// handler 传入（COM 签名错误，会崩溃）。改用 CDP Network.getAllCookies 的正确异步封装后再启用。
func ReadCookies(platform, uri string) (map[string]string, error) {
	_ = platform
	_ = uri
	return nil, fmt.Errorf("Cookie 读取已停用（go-webview2 v1.0.22 封装缺陷），待接入 CDP getAllCookies")
}

// ICoreWebView2 vtable 槽位（见 go-webview2 v1.0.22 的 iCoreWebView2Vtbl 字段顺序，
// IUnknown 占 0/1/2）：Reload=31、GetCanGoBack=38、GetCanGoForward=39、GoBack=40、GoForward=41。
const (
	webSlotReload        = 31
	webSlotGetCanGoBack  = 38
	webSlotGetCanForward = 39
	webSlotGoBack        = 40
	webSlotGoForward     = 41
)

// Navigate 在 UI 线程对当前平台网页执行 back / forward / reload。
func Navigate(platform, action string) error {
	mu.Lock()
	p := panes[platform]
	mu.Unlock()
	if p == nil || p.web == nil {
		return fmt.Errorf("网页尚未就绪")
	}
	var slot int
	switch action {
	case "back":
		slot = webSlotGoBack
	case "forward":
		slot = webSlotGoForward
	case "reload":
		slot = webSlotReload
	default:
		return fmt.Errorf("未知的导航动作: %s", action)
	}
	if hr := comCall(unsafe.Pointer(p.web), slot); failedHR(hr) {
		return fmt.Errorf("导航失败(%s): 0x%08X", action, uint32(hr))
	}
	return nil
}

// State 返回当前网页地址与前进/后退可用性，供前端地址栏与按钮状态使用。
func State(platform string) (url string, canBack, canForward bool, err error) {
	mu.Lock()
	p := panes[platform]
	mu.Unlock()
	if p == nil || p.web == nil {
		return "", false, false, fmt.Errorf("网页尚未就绪")
	}
	if u, e := p.web.GetSource(); e == nil {
		url = u
	}
	canBack = webBool(p.web, webSlotGetCanGoBack)
	canForward = webBool(p.web, webSlotGetCanForward)
	return url, canBack, canForward, nil
}

func webBool(web *edge.ICoreWebView2, slot int) bool {
	var b int32
	if hr := comCall(unsafe.Pointer(web), slot, uintptr(unsafe.Pointer(&b))); failedHR(hr) {
		return false
	}
	return b != 0
}

// Show 显示（或重新显示）某平台的内嵌网页。
func Show(platform string) {
	mu.Lock()
	p := panes[platform]
	mu.Unlock()
	if p == nil {
		return
	}
	p.show()
}

// Hide 仅隐藏实例，保留以便重新打开；真正销毁见 Close/CloseAll。
func Hide(platform string) {
	mu.Lock()
	p := panes[platform]
	mu.Unlock()
	if p == nil {
		return
	}
	p.hide()
}

// Close 销毁某平台的内嵌网页（同一 UI 线程）：先 close 再 DestroyWindow。
func Close(platform string) {
	mu.Lock()
	p := panes[platform]
	delete(panes, platform)
	// 关闭账号根页同时关闭其子页签；关闭单个子页签不影响兄弟页。
	var children []*pane
	if p != nil && p.rootKey == "" {
		for key, child := range panes {
			if child.rootKey == platform {
				children = append(children, child)
				delete(panes, key)
			}
		}
	}
	mu.Unlock()
	for _, child := range children {
		child.close()
		procDestroyWindow.Call(child.hwnd)
	}
	if p == nil {
		return
	}
	p.close()
	procDestroyWindow.Call(p.hwnd)
	emitPageEvent(PageEvent{Kind: "closed", Key: platform})
}

// ClearSession 退出某账号/平台：销毁其内嵌网页实例并删除该 profile 目录（真正清掉登录态）。
// 必须在 UI 线程调用（Close 要销毁窗口）；Windows 上目录可能被占用，删除做几次重试。
func ClearSession(key string) error {
	Close(key)
	dir := filepath.Join(os.Getenv("AppData"), "Emulsion", "platform-web", instanceKey(key))
	var err error
	for i := 0; i < 8; i++ {
		err = os.RemoveAll(dir)
		if err == nil {
			return nil
		}
		time.Sleep(150 * time.Millisecond)
	}
	return err
}

// CloseAll 必须在 UI 线程调用（App 退出时）。先 close 再 DestroyWindow。
func CloseAll() {
	mu.Lock()
	list := make([]*pane, 0, len(panes))
	for _, p := range panes {
		list = append(list, p)
	}
	panes = map[string]*pane{}
	mu.Unlock()
	for _, p := range list {
		p.close()
		procDestroyWindow.Call(p.hwnd)
	}
}
