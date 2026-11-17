package main

import (
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// 托盘（system tray）：关窗时用户可以选「最小化到托盘」，应用退到这里继续跑 —— 上传、
// 下载、AI 与本地库索引都不中断；左键单击托盘图标（或菜单里的「显示主窗口」）把窗口叫
// 回来。菜单里的「退出程序」是明确的退出意图，不再弹确认框：只先把编辑器里没落盘的正文
// 写进文件（见 quitFromTray），随即便退出。
//
// 为什么这层必须在 Go：窗口被 Hide 之后渲染层就没有任何入口了，能把窗口叫回来的只有
// 托盘图标（以及再启动一次应用时的单实例回调，见 main.go）。
//
// Go 侧没有 i18n：托盘菜单与 tooltip 的文案由前端在语言变化时通过 App.SetUiLanguage 推
// 过来，缺省中文。

// trayLabels 是一份语言的托盘文案。
type trayLabels struct {
	show    string
	quit    string
	tooltip string
}

// trayLabelsFor 把前端传来的语言映射成托盘文案：只有英文单独给一套，其余一律中文
// （应用的主语言，见 frontend 的 detectSystemLocale）。
func trayLabelsFor(language string) trayLabels {
	if language == "en" {
		return trayLabels{
			show:    "Show Emulsion",
			quit:    "Quit Emulsion",
			tooltip: "Emulsion — click to show the window",
		}
	}
	return trayLabels{
		show:    "显示主窗口",
		quit:    "退出程序",
		tooltip: "Emulsion — 点击显示主窗口",
	}
}

// mainTray 是应用唯一的托盘。窗口与菜单项句柄都得留着：语言变化时要改文案，托盘菜单
// 的「退出程序」要复用关窗守卫。
type mainTray struct {
	window   *application.WebviewWindow
	tray     *application.SystemTray
	menu     *application.Menu
	showItem *application.MenuItem
	quitItem *application.MenuItem

	mu       sync.Mutex
	language string
}

var appTray *mainTray

// installTray 建出托盘图标与菜单，必须在 wailsApp.Run 之前调用（窗口同理）。
//
// 不用 SystemTray.AttachWindow：那一套会在点击时把窗口挪到托盘图标旁边 —— 这里是主窗
// 口，它该回到用户自己放的位置，所以显示/隐藏都自己来。
func (a *App) installTray(wailsApp *application.App, window *application.WebviewWindow) {
	if wailsApp == nil || window == nil {
		return
	}

	labels := trayLabelsFor("")
	menu := application.NewMenu()
	showItem := menu.Add(labels.show)
	showItem.OnClick(func(_ *application.Context) { a.showMainWindow() })
	menu.AddSeparator()
	quitItem := menu.Add(labels.quit)
	quitItem.OnClick(func(_ *application.Context) { a.quitFromTray() })

	tray := wailsApp.SystemTray.New()
	tray.SetMenu(menu)
	// 复用窗口图标（各平台嵌入的圆角图标：Windows 为 build/appicon-rounded.png，
	// macOS 为 build/darwin/appicon-macos.png，均由 build/make-app-icons.py 生成；Wails
	// 会缩到系统的小图标尺寸）。
	tray.SetIcon(icon)
	tray.SetTooltip(labels.tooltip)
	tray.OnClick(func() { a.showMainWindow() })
	tray.OnDoubleClick(func() { a.showMainWindow() })
	tray.OnRightClick(func() { tray.OpenMenu() })

	appTray = &mainTray{
		window:   window,
		tray:     tray,
		menu:     menu,
		showItem: showItem,
		quitItem: quitItem,
		language: "zh",
	}
}

// showMainWindow 把主窗口叫回前台：隐藏过的先 Show，最小化过的先 Restore。
func (a *App) showMainWindow() {
	if appTray == nil || appTray.window == nil {
		return
	}
	appTray.window.Restore()
	appTray.window.Show()
	appTray.window.Focus()
}

// quitFromTray 是托盘菜单的「退出程序」（macOS 的 ⌘Q 也走这里，见 app_menu.go）：用户点
// 的就是「退出」，意图已经明确，所以不再弹「确定要退出吗」的确认框。唯一保留的是先让前端
// 把编辑器里还没落盘的正文写进文件 —— 静默进行，落完由前端调 ConfirmAppQuit 真正退出。
//
// 窗口不用叫回来：这里不再有需要用户看的确认框（落盘由渲染层在后台跑完即可）。渲染层没挂
// 守卫、或守卫已经批准过时直接放行；前端迟迟不响应（挂在一次没回来的 IPC 上）则由
// appQuitFallback 兜底退出 —— 托盘是窗口藏起来之后唯一的退出入口，不能因为渲染层卡住就
// 永远退不掉。
func (a *App) quitFromTray() {
	if !shouldDeferClose() || appCloseWindow == nil {
		a.ConfirmAppQuit()
		return
	}
	window := appCloseWindow
	appQuitFallback.Store(time.AfterFunc(appQuitFallbackTimeout, func() { a.ConfirmAppQuit() }))
	application.InvokeAsync(func() {
		window.EmitEvent(AppQuitEvent)
	})
}

// HideToTray 由前端在用户选择「最小化到托盘」时调用：只把窗口藏起来，不退出应用。上传、
// 下载与本地库任务仍在后台跑，托盘图标是把窗口叫回来的入口。
func (a *App) HideToTray() {
	if a.wails == nil {
		// Electron sidecar：隐藏交给 Electron 主窗口。
		electronHideToTray()
		return
	}
	if appTray == nil || appTray.window == nil {
		return
	}
	appTray.window.Hide()
}

// SetUiLanguage 由前端在语言变化时调用，用来统一托盘菜单、macOS 菜单栏与 tooltip 的语言。
func (a *App) SetUiLanguage(language string) {
	if a.wails == nil {
		// Electron sidecar：托盘文案由 Electron 侧固定，无需重排 Wails 菜单。
		return
	}
	// 菜单栏先改：它只在 macOS 上存在，其它平台是空操作（app_menu.go）。
	// 放在托盘判空之前，这样即使托盘没建起来，菜单栏也能跟随语言。
	a.relabelApplicationMenu(language)

	if appTray == nil {
		return
	}
	appTray.mu.Lock()
	appTray.language = language
	appTray.mu.Unlock()
	a.relabelTray()
}

// relabelTray 按当前语言改写托盘菜单项与 tooltip。
func (a *App) relabelTray() {
	if appTray == nil || appTray.showItem == nil || appTray.quitItem == nil {
		return
	}
	appTray.mu.Lock()
	labels := trayLabelsFor(appTray.language)
	appTray.mu.Unlock()

	appTray.showItem.SetLabel(labels.show)
	appTray.quitItem.SetLabel(labels.quit)
	appTray.tray.SetTooltip(labels.tooltip)
	// Windows 的弹窗菜单是建菜单时生成的位图，改了 label 要让它重建。
	appTray.menu.Update()
}
