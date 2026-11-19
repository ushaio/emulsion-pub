//go:build windows

package platformweb

import (
	"fmt"
	"net"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// 应用内原生顶层登录窗口：每个 key（平台#账号ID）一个独立 WebView2 环境/顶层窗口，
// 与主窗口内嵌 pane 共用同一套 per-account user-data folder（instanceKey(key)），
// 因此天然隔离、关闭后持久。它不是系统浏览器，属于本应用自己的窗口。
//
// 窗口在自己线程的消息泵（Wails UI 线程）上创建；WebView2 环境/控制器异步创建，
// 与子 pane 走同一套 start()/EnvironmentCompleted/CreateCoreWebView2ControllerCompleted。

var (
	procRegisterClassExW = user32.NewProc("RegisterClassExW")
	procDefWindowProcW   = user32.NewProc("DefWindowProcW")
	procLoadCursorW      = user32.NewProc("LoadCursorW")
	procLoadIconW        = user32.NewProc("LoadIconW")
	procGetSystemMetrics = user32.NewProc("GetSystemMetrics")
	procGetModuleHandleW = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetModuleHandleW")
)

const (
	wsOverlappedWindow = 0x00CF0000
	cwUseDefault       = 0x80000000
	wmSize             = 0x0005
	wmClose            = 0x0010
	wmDestroy          = 0x0002
	csHRedraw          = 0x0002
	csVRedraw          = 0x0001
	colorWindow        = 5
	idcArrow           = 32512
)

type wndClassExW struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

var (
	winClassOnce sync.Once
	winProcCb    uintptr
	hwndPanes    = map[uintptr]*pane{}
	winKeys      = map[string]*pane{}
)

func winWndProc(hwnd, msg, wParam, lParam uintptr) uintptr {
	switch msg {
	case wmSize:
		mu.Lock()
		p := hwndPanes[hwnd]
		mu.Unlock()
		if p != nil {
			p.applyBounds()
		}
		return 0
	case wmClose:
		// 默认行为：销毁窗口（真正清理在 WM_DESTROY）。
		logf("WM_CLOSE hwnd=0x%x", hwnd)
		procDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		logf("WM_DESTROY hwnd=0x%x", hwnd)
		mu.Lock()
		p := hwndPanes[hwnd]
		if p != nil {
			delete(hwndPanes, hwnd)
			for k, v := range winKeys {
				if v == p {
					delete(winKeys, k)
				}
			}
		}
		mu.Unlock()
		if p != nil {
			p.close()
		}
		return 0
	}
	r, _, _ := procDefWindowProcW.Call(hwnd, msg, wParam, lParam)
	return r
}

func ensureWinClass() {
	winClassOnce.Do(func() {
		winProcCb = syscall.NewCallback(winWndProc)
		hInst, _, _ := procGetModuleHandleW.Call(0)
		cursor, _, _ := procLoadCursorW.Call(0, idcArrow)
		cls, _ := windows.UTF16PtrFromString("EmulsionPlatformWindow")
		icon := loadAppIcon()
		wc := wndClassExW{
			cbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
			style:         csHRedraw | csVRedraw,
			lpfnWndProc:   winProcCb,
			hInstance:     hInst,
			hIcon:         icon,
			hIconSm:       icon,
			hCursor:       cursor,
			hbrBackground: colorWindow + 1,
			lpszClassName: cls,
		}
		procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
	})
}

// loadAppIcon 取本进程可执行文件里嵌入的应用图标（标题栏/任务栏用）；取不到回退系统默认图标。
func loadAppIcon() uintptr {
	hInst, _, _ := procGetModuleHandleW.Call(0)
	for _, id := range []uintptr{1, 2, 100, 101, 32512} {
		if ic, _, _ := procLoadIconW.Call(hInst, id); ic != 0 {
			return ic
		}
	}
	if ic, _, _ := procLoadIconW.Call(0, 32512); ic != 0 { // IDI_APPLICATION
		return ic
	}
	return 0
}

// OpenWindow 在本应用内打开一个原生顶层 WebView2 窗口（每 key 独立 profile）。
// 必须在 UI 线程调用。若该 key 的窗口已存在，则显示并聚焦。title 为窗口标题（按场景传入）。
func OpenWindow(key, url string, width, height int, title string) error {
	ensureWinClass()
	mu.Lock()
	if p := winKeys[key]; p != nil {
		mu.Unlock()
		p.show()
		p.focus()
		return nil
	}
	mu.Unlock()

	if width <= 0 {
		width = 1000
	}
	if height <= 0 {
		height = 820
	}
	if title == "" {
		title = "登录"
	}
	cls, _ := windows.UTF16PtrFromString("EmulsionPlatformWindow")
	wtitle, _ := windows.UTF16PtrFromString(title)
	hInst, _, _ := procGetModuleHandleW.Call(0)
	hwnd, _, callErr := procCreateWindowEx.Call(
		0,
		uintptr(unsafe.Pointer(cls)),
		uintptr(unsafe.Pointer(wtitle)),
		uintptr(wsOverlappedWindow|wsVisible),
		uintptr(cwUseDefault), uintptr(cwUseDefault),
		uintptr(width), uintptr(height),
		0, 0, hInst, 0,
	)
	if hwnd == 0 {
		logf("CreateWindowEx(top) failed: %v", callErr)
		return fmt.Errorf("创建登录窗口失败: %v", callErr)
	}
	// 居中到主屏（视觉优化）。
	if sw, _, _ := procGetSystemMetrics.Call(0); sw > 0 {
		if sh, _, _ := procGetSystemMetrics.Call(1); sh > 0 {
			x := (int(sw) - width) / 2
			y := (int(sh) - height) / 2
			if x < 0 {
				x = 0
			}
			if y < 0 {
				y = 0
			}
			procSetWindowPos.Call(hwnd, 0, uintptr(x), uintptr(y), uintptr(width), uintptr(height), 0x0004) // SWP_NOZORDER
		}
	}
	p := &pane{platform: key, hwnd: hwnd, url: url, dpr: 1, top: true, debugPort: freePort()}
	mu.Lock()
	hwndPanes[hwnd] = p
	winKeys[key] = p
	mu.Unlock()
	procShowWindow.Call(hwnd, swShow)
	p.start()
	logf("top window %s hwnd=0x%x title=%s", key, hwnd, title)
	return nil
}

func freePort() int {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0
	}
	defer l.Close()
	if a, ok := l.Addr().(*net.TCPAddr); ok {
		return a.Port
	}
	return 0
}

// DebugPort 返回某个实例（顶层登录窗口或内嵌 pane）的 CDP 调试端口。
func DebugPort(key string) (int, error) {
	if ElectronDebugPort != nil {
		return ElectronDebugPort(key)
	}
	mu.Lock()
	p := winKeys[key]
	if p == nil {
		p = panes[key]
	}
	mu.Unlock()
	if p == nil || p.debugPort == 0 {
		return 0, fmt.Errorf("窗口尚未就绪")
	}
	return p.debugPort, nil
}

// CloseWindow 关闭某个顶层登录窗口（UI 线程调用）。
func CloseWindow(key string) {
	if ElectronCloseWindow != nil {
		ElectronCloseWindow(key)
		return
	}
	mu.Lock()
	p := winKeys[key]
	if p != nil {
		delete(winKeys, key)
		delete(hwndPanes, p.hwnd)
	}
	mu.Unlock()
	if p == nil {
		return
	}
	p.close()
	procDestroyWindow.Call(p.hwnd)
}

// SetWindowVisible 显示 / 隐藏某个平台网页实例（顶层窗口或内嵌 pane）。
//
// 为什么需要它：平台网页是原生 WebView2 表面，永远压在 HTML 之上。发布二维码弹窗之类的
// 纯 DOM 弹窗要盖在它上面时，必须先把这块原生表面藏起来（`SW_HIDE` 只是不显示，不销毁
// WebView2，页面脚本、正在进行的请求都继续跑），弹窗结束再 `Show` 回来。
// 必须在 UI 线程调用。
func SetWindowVisible(key string, visible bool) error {
	if ElectronWindowVisible != nil {
		ElectronWindowVisible(key, visible)
		return nil
	}
	mu.Lock()
	p := winKeys[key]
	if p == nil {
		p = panes[key]
	}
	mu.Unlock()
	if p == nil {
		return fmt.Errorf("平台网页窗口尚未创建")
	}
	if visible {
		p.show()
	} else {
		p.hide()
	}
	return nil
}

// ─── 弹窗式平台网页（应用内「登录弹窗」的载体）──────────────────────────────
//
// 平台网页由 WebView2 承载在独立原生表面上，永远压在 HTML 之上，所以「弹窗」不可能
// 是纯 DOM：前端画遮罩并在卡片里留一个洞，这里把这个无边框、不进任务栏、拥有者是
// 主窗口的窗口精确摆进那个洞。它看起来、用起来就是应用内的一个弹窗（仍是本进程，
// 不是系统浏览器，也不新增任务栏条目）。

const (
	wsPopup        = 0x80000000 // WS_POPUP：无标题栏 / 无边框
	wsExToolWindow = 0x00000080 // WS_EX_TOOLWINDOW：不进任务栏与 Alt-Tab
	swpShowWindow  = 0x0040
)

var procClientToScreen = user32.NewProc("ClientToScreen")

type point struct {
	X int32
	Y int32
}

// OpenPopup 打开一个弹窗式平台网页：先建一个不带 WS_VISIBLE 的 10×10 壳，
// 等前端把占位矩形交过来（PlacePopupInMainWindow）再显示并定位，
// 这样不会先闪一下屏幕左上角、也不会有布局抖动。
func OpenPopup(key, url string) error {
	ensureWinClass()
	mu.Lock()
	if p := winKeys[key]; p != nil {
		mu.Unlock()
		p.show()
		return nil
	}
	parent := mainHWND
	mu.Unlock()
	if parent == 0 {
		return fmt.Errorf("主窗口句柄未就绪")
	}

	cls, _ := windows.UTF16PtrFromString("EmulsionPlatformWindow")
	title, _ := windows.UTF16PtrFromString("")
	hInst, _, _ := procGetModuleHandleW.Call(0)
	hwnd, _, callErr := procCreateWindowEx.Call(
		wsExToolWindow,
		uintptr(unsafe.Pointer(cls)),
		uintptr(unsafe.Pointer(title)),
		wsPopup,
		0, 0, 10, 10,
		parent, 0, hInst, 0, // 非子窗口时 hWndParent 即拥有者：弹窗始终浮在主窗口之上
	)
	if hwnd == 0 {
		logf("CreateWindowEx(popup) failed: %v", callErr)
		return fmt.Errorf("创建登录弹窗失败: %v", callErr)
	}
	p := &pane{platform: key, hwnd: hwnd, url: url, dpr: 1, top: true, popup: true, debugPort: freePort()}
	mu.Lock()
	hwndPanes[hwnd] = p
	winKeys[key] = p
	mu.Unlock()
	p.start()
	logf("popup %s hwnd=0x%x", key, hwnd)
	return nil
}

// PlacePopupInMainWindow 把弹窗摆到主窗口客户区里的 (x, y, w, h)（CSS px + dpr）。
// 前端量的是占位 div 的 viewport 矩形，这里补上主窗口客户区原点换算成屏幕坐标。
func PlacePopupInMainWindow(key string, x, y, w, h int, dpr float64) error {
	mu.Lock()
	p := winKeys[key]
	if p == nil {
		p = panes[key]
	}
	parent := mainHWND
	mu.Unlock()
	if p == nil {
		return fmt.Errorf("登录弹窗尚未就绪")
	}
	if w <= 1 || h <= 1 {
		return fmt.Errorf("弹窗区域尺寸无效")
	}
	if parent == 0 {
		return fmt.Errorf("主窗口句柄未就绪")
	}
	if dpr <= 0 {
		dpr = 1
	}
	// ClientToScreen 工作在物理像素下（本进程是 per-monitor DPI aware），而前端给的是 CSS px：
	// 先把客户区原点换算成屏幕坐标，再叠加**按 dpr 放大后**的偏移。只放大宽高、不放大偏移，
	// 高缩放下整个窗口就会往左上偏——表现正是「网页显示到弹窗区域外围」。
	var origin point
	if ok, _, callErr := procClientToScreen.Call(parent, uintptr(unsafe.Pointer(&origin))); ok == 0 {
		return fmt.Errorf("弹窗坐标换算失败: %v", callErr)
	}
	screenX := origin.X + int32(pixels(x, dpr))
	screenY := origin.Y + int32(pixels(y, dpr))
	screenW := pixels(w, dpr)
	screenH := pixels(h, dpr)

	p.dpr = dpr
	procSetWindowPos.Call(p.hwnd, hwndTop,
		uintptr(screenX), uintptr(screenY),
		uintptr(screenW), uintptr(screenH),
		swpShowWindow|swpNoActivate,
	)
	p.applyBounds()
	if p.ctl != nil {
		_ = p.ctl.NotifyParentWindowPositionChanged()
	}
	// 诊断：位置对不齐时先看这一行（%AppData%\Emulsion\platformweb.log），
	// 前端的 CSS 矩形与换算后的屏幕矩形都在里面。2s 节流，避免每 400ms 刷一行。
	placeLogMu.Lock()
	if time.Since(placeLoggedAt) > 2*time.Second {
		placeLoggedAt = time.Now()
		logf("place popup %s css=%d,%d %dx%d dpr=%.2f -> screen=%d,%d %dx%d",
			key, x, y, w, h, dpr, screenX, screenY, screenW, screenH)
	}
	placeLogMu.Unlock()
	return nil
}

var (
	placeLogMu    sync.Mutex
	placeLoggedAt time.Time
)

// HideAllVisible 隐藏所有内嵌 pane（不动弹窗）。
// 弹窗打开时必须调用：内嵌网页是原生子窗口，会盖住 HTML 遮罩，模态期间要先让位。
func HideAllVisible() {
	mu.Lock()
	list := make([]*pane, 0, len(panes))
	for _, p := range panes {
		list = append(list, p)
	}
	mu.Unlock()
	for _, p := range list {
		p.hide()
	}
}
