package main

import (
	"errors"
	"fmt"
	neturl "net/url"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/platformweb"
)

// 内嵌平台网页版（真正的同窗口子 WebView2）。
//
// platformweb 必须在主 UI 线程创建子窗口/WebView2，所以这里一律用 application.InvokeSync
// 派发到 UI 线程；同时兜一层 recover，避免原生异常把整个应用带崩。

func (a *App) AttachPlatformWebView(platform string, x int, y int, w int, h int, dpr float64) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("内嵌网页异常: %v", r)
		}
	}()
	// platform 可能是账号级实例键 `平台#账号ID`：URL 与平台判断要用基础平台名。
	base := platform
	if i := strings.IndexByte(platform, '#'); i >= 0 {
		base = platform[:i]
	}
	url := platformWebURLs[base]
	if url == "" {
		return errors.New("这个平台没有网页版入口")
	}
	// 登录态一律来自该实例自己的 WebView2 profile（登录窗口与内嵌 pane 共用同一个 folder），
	// 所以不再像单账号时代那样给公众号 pane 注入全局会话 cookie。
	if a.wails == nil {
		electronPaneAttach(platform, url, x, y, w, h)
		return nil
	}
	application.InvokeSync(func() {
		if err = ensurePlatformMainWindow(); err != nil {
			return
		}
		a.configurePlatformPages()
		err = platformweb.Attach(platform, url, x, y, w, h, dpr, nil)
	})
	return err
}

// RegisterPlatformChildPage 在某个账号下新建一个「子页签」（网页里 window.open / target=_blank
// 打开的新标签）。Electron 模式下网页在 <webview> 里，原生窗口不存在，所以这里只登记页签元数据，
// 真正的渲染由前端按 Key 再挂一个 <webview>；AccountKey/ParentKey 都指向账号根，前端据此把子页签
// 挂在账号下面。返回新 Page（含 key/url）供主进程转给渲染层立即选中。
func (a *App) RegisterPlatformChildPage(accountKey string, url string) (platformweb.Page, error) {
	accountKey = strings.TrimSpace(accountKey)
	url = strings.TrimSpace(url)
	if accountKey == "" {
		return platformweb.Page{}, errors.New("缺少账号")
	}
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		return platformweb.Page{}, errors.New("仅支持 http(s) 新标签页")
	}
	key := accountKey + "/page-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	// 初始标题用域名（网页真正标题由前端在 page-title-updated 时兜底显示 URL）。
	title := url
	if u, e := neturl.Parse(url); e == nil && u.Host != "" {
		title = u.Host
	}
	page := platformweb.Page{Key: key, AccountKey: accountKey, ParentKey: accountKey, Title: title, URL: url, Ready: true}
	electronPaneSet(key, page)
	return page, nil
}

// SetPlatformPageTitle 更新页签标题：Electron 下由前端读取 <webview> 的 page-title-updated 回写，
// 让「已打开网页」列表显示网页真实标题而不是 URL。
func (a *App) SetPlatformPageTitle(key string, title string) {
	key = strings.TrimSpace(key)
	if key == "" {
		return
	}
	electronPaneSetTitle(key, strings.TrimSpace(title))
}

func (a *App) configurePlatformPages() {	if a.wails == nil {
		return
	}
	a.configurePlatformCapture()
	platformweb.SetPageEvents(func(event platformweb.PageEvent) {
		a.emitEvent("platform-web:pages-changed", event)
	}, func(fn func()) { go application.InvokeSync(fn) })
}

// ListPlatformWebPages 返回当前应用内网页页签，不包含独立登录弹窗。
func (a *App) ListPlatformWebPages() []platformweb.Page {
	if a.wails == nil {
		return electronPaneList()
	}
	var pages []platformweb.Page
	application.InvokeSync(func() {
		a.configurePlatformPages()
		pages = platformweb.Pages()
	})
	return pages
}

func (a *App) UpdatePlatformWebViewBounds(platform string, x int, y int, w int, h int, dpr float64) (err error) {
	if a.wails == nil {
		electronPaneBounds(platform, x, y, w, h)
		return nil
	}
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("内嵌网页异常: %v", r)
		}
	}()
	application.InvokeSync(func() {
		err = platformweb.SetBounds(platform, x, y, w, h, dpr)
	})
	return err
}

func (a *App) DetachPlatformWebView(platform string) {
	if a.wails == nil {
		electronPaneVisible(platform, false)
		return
	}
	defer func() { _ = recover() }()
	application.InvokeSync(func() {
		platformweb.Hide(platform)
	})
}

// ClosePlatformWebView 真正关闭某个内嵌网页：销毁它的子窗口与 WebView2 控制器，但**保留**该实例的
// user-data folder，所以账号仍是登录态，下次打开重新建实例即可（不必重新登录）。
//
// 和另外两个的区别必须分清，否则「关闭」会变成只是藏起来：
//   - DetachPlatformWebView 只 platformweb.Hide，隐藏的原生窗口和浏览器进程会一直留着；
//   - ClosePlatformWebView（本函数）销毁实例、保留 profile —— 页面上的 × 就该走这条；
//   - LogoutPlatformAccount / ClearSession 销毁实例 **并删除** profile（真正退出登录）。
func (a *App) ClosePlatformWebView(platform string) {
	if a.wails == nil {
		electronPaneClose(platform)
		return
	}
	defer func() { _ = recover() }()
	application.InvokeSync(func() {
		platformweb.Close(platform)
	})
}

// SetPlatformWebViewVisible 显示/隐藏内嵌网页。弹窗打开时临时隐藏，避免原生子窗口盖住 HTML 弹窗。
func (a *App) SetPlatformWebViewVisible(platform string, visible bool) {
	if a.wails == nil {
		electronPaneVisible(platform, visible)
		return
	}
	defer func() { _ = recover() }()
	application.InvokeSync(func() {
		if visible {
			platformweb.Show(platform)
		} else {
			platformweb.Hide(platform)
		}
	})
}

// SetPlatformWindowVisible 按**实例键**（`平台#账号ID`）显示/隐藏该账号的平台网页 ——
// 无论它是内嵌 pane 还是应用内顶层窗口（发表流程用的是后者）。
//
// 和上面 SetPlatformWebViewVisible 的区别：那个只认 pane，顶层窗口（OpenWindow 开的发表窗口）
// 它管不到。发布二维码弹窗要把原生网页表面藏起来时不区分这两种承载形式，所以单独开这个。
func (a *App) SetPlatformWindowVisible(key string, visible bool) (err error) {
	if a.wails == nil {
		electronPaneVisible(key, visible)
		return nil
	}
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("切换网页显示异常: %v", r)
		}
	}()
	application.InvokeSync(func() {
		err = platformweb.SetWindowVisible(key, visible)
	})
	return err
}

// LogoutPlatformAccount 退出某账号：销毁它自己的内嵌网页实例并删除该账号的 profile 目录（清空登录态）。
func (a *App) LogoutPlatformAccount(platform string, accountId string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("退出账号异常: %v", r)
		}
	}()
	key := platform
	if accountId != "" {
		key = platform + "#" + accountId
	}
	base := platform
	if i := strings.IndexByte(base, '#'); i >= 0 {
		base = base[:i]
	}
	// 公众号的会话在保险箱里另存一份，退出时必须一并清掉，否则「退出后又免登录」。
	if base == "wechat_mp" && accountId != "" {
		getWeChatWeb(a).forget(accountId)
	}
	// Electron sidecar 模式没有 Wails 运行时（application.InvokeSync 会 nil 解引用崩溃），
	// 也没有 WebView2 profile；改为让 Electron 主进程清掉该账号的 persist 分区（cookie/storage）。
	if a.wails == nil {
		electronPaneLogout(key)
		return nil
	}
	application.InvokeSync(func() {
		err = platformweb.ClearSession(key)
	})
	return err
}

// PlatformWebState 描述内嵌网页当前地址与前进/后退可用性，供右上角浏览器式工具条。
type PlatformWebState struct {
	URL        string `json:"url"`
	CanBack    bool   `json:"canBack"`
	CanForward bool   `json:"canForward"`
}

// PlatformWebNav 对当前平台网页执行 back / forward / reload。
func (a *App) PlatformWebNav(platform string, action string) (err error) {
	if a.wails == nil {
		electronPaneNav(platform, action)
		return nil
	}
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("内嵌网页导航异常: %v", r)
		}
	}()
	application.InvokeSync(func() {
		err = platformweb.Navigate(platform, action)
	})
	return err
}

// PlatformWebState 读取当前平台网页的地址与前进/后退可用性。
func (a *App) PlatformWebState(platform string) (st *PlatformWebState, err error) {
	if a.wails == nil {
		if p, ok := electronPaneGet(platform); ok {
			return &PlatformWebState{URL: p.URL}, nil
		}
		return nil, errors.New("内嵌网页未打开")
	}
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("读取内嵌网页状态异常: %v", r)
			st = nil
		}
	}()
	application.InvokeSync(func() {
		url, canBack, canForward, e := platformweb.State(platform)
		if e != nil {
			err = e
			return
		}
		st = &PlatformWebState{URL: url, CanBack: canBack, CanForward: canForward}
	})
	if err != nil {
		return nil, err
	}
	return st, nil
}

// ensurePlatformMainWindow 在 UI 线程里取主窗口原生句柄并交给 platformweb。
// 必须在 App 运行之后调用（main.go 里 Run 之前取会拿到零句柄）；
// 内嵌 pane 与登录弹窗都依赖它，所以两边共用同一处解析。
func ensurePlatformMainWindow() error {
	if mainWindowRef == nil {
		return errors.New("主窗口尚未就绪")
	}
	hwnd := uintptr(mainWindowRef.NativeWindow())
	if hwnd == 0 {
		return errors.New("主窗口原生句柄尚未就绪")
	}
	platformweb.SetMainWindow(hwnd)
	return nil
}
