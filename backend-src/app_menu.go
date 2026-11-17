package main

import (
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// macOS 的菜单栏（window menu bar）。
//
// 只有 macOS 会装这一层：Windows 的窗口里没有系统菜单栏，Wails 也没有对应的
// 跨平台 API。installApplicationMenu 在它上面直接返回，所以本文件在那里只是
// 一段不会被执行的说明。
//
// 为什么用 application.Role 而不是自己写 OnClick：菜单项带角色之后，Wails 在 darwin 上
// 会按角色给它绑原生 selector（menuitem_selectors_darwin.go 的 roleToSelector），动作沿
// 响应链交给 AppKit / WKWebView。撤销、拷贝、粘贴这些编辑动作本来就是 webview 实现的，
// 走响应链才真的作用在正文里；快捷键（⌘C、⌘V…）也因此不会被菜单吞掉。自己写回调等于把
// 编辑器的行为重做一遍，而且大部分根本做不出来。
//
// 三个刻意的例外：
//   - 关于：用系统的标准关于面板（About → orderFrontStandardAboutPanel:），版本号读的是
//     build/darwin/Info.plist 里的 CFBundleShortVersionString；
//   - 退出：**不用** Quit 角色 —— 它绑的是 AppKit 的 terminate:，会直接结束进程、绕开关窗
//     守卫（app_close.go：未落盘的正文要先写进文件）。这里复用托盘那条路（App.quitFromTray），
//     与托盘菜单的「退出程序」保持同一语义：⌘Q 与「退出程序」都是明确的退出意图，不弹确认框，
//     但退出前仍会把编辑器里没落盘的正文写盘；
//   - window 子菜单：SetRole(application.WindowMenu) 让 AppKit 把它认成窗口菜单
//     （menu_darwin.go 会对这个角色调 [NSApp setWindowsMenu:]），「前置全部窗口」才落在
//     它该在的位置。
//
// Go 侧没有 i18n：菜单文案与托盘一样由前端在语言变化时通过 App.SetUiLanguage 推过来，
// 缺省中文（见 appMenuLabelsFor）。
type appMenuLabels struct {
	appTitle   string
	about      string
	services   string
	hide       string
	hideOthers string
	showAll    string
	quit       string

	fileTitle   string
	closeWindow string

	editTitle  string
	undo       string
	redo       string
	cut        string
	copy       string
	paste      string
	deleteItem string
	selectAll  string

	viewTitle  string
	fullscreen string

	windowTitle     string
	minimise        string
	zoom            string
	bringAllToFront string
}

// appMenuLabelsFor 与 app_tray.go 的 trayLabelsFor 同一约定：language 为 "en" 时英文，
// 其余（含前端还没推语言的空串）中文。
func appMenuLabelsFor(language string) appMenuLabels {
	if language == "en" {
		return appMenuLabels{
			appTitle:        "Emulsion",
			about:           "About Emulsion",
			services:        "Services",
			hide:            "Hide Emulsion",
			hideOthers:      "Hide Others",
			showAll:         "Show All",
			quit:            "Quit Emulsion",
			fileTitle:       "File",
			closeWindow:     "Close Window",
			editTitle:       "Edit",
			undo:            "Undo",
			redo:            "Redo",
			cut:             "Cut",
			copy:            "Copy",
			paste:           "Paste",
			deleteItem:      "Delete",
			selectAll:       "Select All",
			viewTitle:       "View",
			fullscreen:      "Enter Full Screen",
			windowTitle:     "Window",
			minimise:        "Minimize",
			zoom:            "Zoom",
			bringAllToFront: "Bring All to Front",
		}
	}
	return appMenuLabels{
		appTitle:        "Emulsion",
		about:           "关于 Emulsion",
		services:        "服务",
		hide:            "隐藏 Emulsion",
		hideOthers:      "隐藏其他",
		showAll:         "全部显示",
		quit:            "退出 Emulsion",
		fileTitle:       "文件",
		closeWindow:     "关闭窗口",
		editTitle:       "编辑",
		undo:            "撤销",
		redo:            "重做",
		cut:             "剪切",
		copy:            "拷贝",
		paste:           "粘贴",
		deleteItem:      "删除",
		selectAll:       "全选",
		viewTitle:       "显示",
		fullscreen:      "进入全屏",
		windowTitle:     "窗口",
		minimise:        "最小化",
		zoom:            "缩放",
		bringAllToFront: "前置全部窗口",
	}
}

// appMenuHandles 留住菜单项句柄：语言切换时要改文案（MenuItem.SetLabel 会同步到已经建好的
// 原生菜单项，所以不必重建菜单）。子菜单句柄存的是 NewSubmenu 返回的那个 MenuItem —— 它才是
// 菜单栏上显示标题的那一项。
type appMenuHandles struct {
	app    *application.MenuItem
	file   *application.MenuItem
	edit   *application.MenuItem
	view   *application.MenuItem
	window *application.MenuItem

	about      *application.MenuItem
	services   *application.MenuItem
	hide       *application.MenuItem
	hideOthers *application.MenuItem
	showAll    *application.MenuItem
	quit       *application.MenuItem

	closeWindow *application.MenuItem

	undo       *application.MenuItem
	redo       *application.MenuItem
	cut        *application.MenuItem
	copy       *application.MenuItem
	paste      *application.MenuItem
	deleteItem *application.MenuItem
	selectAll  *application.MenuItem

	fullscreen *application.MenuItem

	minimise        *application.MenuItem
	zoom            *application.MenuItem
	bringAllToFront *application.MenuItem

	language string
}

var desktopAppMenu *appMenuHandles

// installApplicationMenu 装 macOS 的菜单栏，必须在 wailsApp.Run() 之前调用 —— 菜单是在
// Run 里才真正交给 AppKit 的（application.go 的 setApplicationMenu）。其它平台是空操作。
func (a *App) installApplicationMenu(wailsApp *application.App) {
	if wailsApp == nil || runtime.GOOS != "darwin" {
		return
	}

	labels := appMenuLabelsFor("")
	h := &appMenuHandles{language: ""}

	// 应用菜单。菜单栏上那一项的标题由 AppKit 换成 CFBundleName（build/darwin/Info.plist
	// 的 Emulsion），这里写同样的名字只是让菜单树自解释。
	appMenu := application.NewMenu()
	h.about = application.NewMenuItem(labels.about).SetRole(application.About)
	h.services = application.NewServicesMenu() // 内容是系统填的（最近使用的服务），只留位置
	h.hide = application.NewMenuItem(labels.hide).
		SetRole(application.Hide).
		SetAccelerator("CmdOrCtrl+h")
	h.hideOthers = application.NewMenuItem(labels.hideOthers).
		SetRole(application.HideOthers).
		SetAccelerator("CmdOrCtrl+OptionOrAlt+h")
	h.showAll = application.NewMenuItem(labels.showAll).SetRole(application.ShowAll)
	h.quit = application.NewMenuItem(labels.quit).SetAccelerator("CmdOrCtrl+q")
	h.quit.OnClick(func(_ *application.Context) { a.quitFromTray() })
	appMenu.Append(application.NewMenuFromItems(
		h.about,
		application.NewMenuItemSeparator(),
		h.services,
		application.NewMenuItemSeparator(),
		h.hide, h.hideOthers, h.showAll,
		application.NewMenuItemSeparator(),
		h.quit,
	))
	h.app = application.NewSubmenu(labels.appTitle, appMenu)

	// 文件：只有一项「关闭窗口」。它走原生 performClose:，照样触发 WindowClosing，
	// 于是 app_close.go 的关窗守卫（未保存的正文先落盘再确认）不受影响。
	fileMenu := application.NewMenu()
	h.closeWindow = application.NewMenuItem(labels.closeWindow).
		SetRole(application.CloseWindow).
		SetAccelerator("CmdOrCtrl+w")
	fileMenu.Append(application.NewMenuFromItems(h.closeWindow))
	h.file = application.NewSubmenu(labels.fileTitle, fileMenu)

	// 编辑：全部交给响应链，作用在 webview 的正文里。
	editMenu := application.NewMenu()
	h.undo = application.NewMenuItem(labels.undo).
		SetRole(application.Undo).
		SetAccelerator("CmdOrCtrl+z")
	h.redo = application.NewMenuItem(labels.redo).
		SetRole(application.Redo).
		SetAccelerator("CmdOrCtrl+Shift+z")
	h.cut = application.NewMenuItem(labels.cut).
		SetRole(application.Cut).
		SetAccelerator("CmdOrCtrl+x")
	h.copy = application.NewMenuItem(labels.copy).
		SetRole(application.Copy).
		SetAccelerator("CmdOrCtrl+c")
	h.paste = application.NewMenuItem(labels.paste).
		SetRole(application.Paste).
		SetAccelerator("CmdOrCtrl+v")
	h.deleteItem = application.NewMenuItem(labels.deleteItem).SetRole(application.Delete)
	h.selectAll = application.NewMenuItem(labels.selectAll).
		SetRole(application.SelectAll).
		SetAccelerator("CmdOrCtrl+a")
	editMenu.Append(application.NewMenuFromItems(
		h.undo, h.redo,
		application.NewMenuItemSeparator(),
		h.cut, h.copy, h.paste, h.deleteItem, h.selectAll,
	))
	h.edit = application.NewSubmenu(labels.editTitle, editMenu)

	// 显示：只留全屏。刻意不挂 Wails 预设显示菜单里的 Reload / Force Reload / DevTools /
	// Zoom（In/Out/Reset）—— 与窗口选项的 ZoomControlEnabled: false 一致，也不给发布版留
	// 开发者入口。
	viewMenu := application.NewMenu()
	h.fullscreen = application.NewMenuItem(labels.fullscreen).
		SetRole(application.ToggleFullscreen).
		SetAccelerator("Ctrl+Command+F")
	viewMenu.Append(application.NewMenuFromItems(h.fullscreen))
	h.view = application.NewSubmenu(labels.viewTitle, viewMenu)

	// 窗口：最小化 / 缩放 / 前置全部窗口。子菜单带 WindowMenu 角色，AppKit 才会把它当
	// 窗口菜单。
	windowMenu := application.NewMenu()
	h.minimise = application.NewMenuItem(labels.minimise).
		SetRole(application.Minimise).
		SetAccelerator("CmdOrCtrl+m")
	h.zoom = application.NewMenuItem(labels.zoom).SetRole(application.Zoom)
	h.bringAllToFront = application.NewMenuItem(labels.bringAllToFront).
		SetRole(application.BringAllToFront)
	windowMenu.Append(application.NewMenuFromItems(
		h.minimise, h.zoom,
		application.NewMenuItemSeparator(),
		h.bringAllToFront,
	))
	h.window = application.NewSubmenu(labels.windowTitle, windowMenu)
	h.window.SetRole(application.WindowMenu)

	bar := application.NewMenu()
	bar.Append(application.NewMenuFromItems(h.app, h.file, h.edit, h.view, h.window))

	desktopAppMenu = h
	wailsApp.Menu.SetApplicationMenu(bar)
}

// relabelApplicationMenu 按前端推过来的语言改写菜单栏文案；没装菜单（非 macOS）或语言没变
// 就是空操作。App.SetUiLanguage 在托盘之前调用它，所以即使托盘不存在（理论上不会），菜单栏
// 也会跟随语言。
func (a *App) relabelApplicationMenu(language string) {
	h := desktopAppMenu
	if h == nil || h.language == language {
		return
	}
	labels := appMenuLabelsFor(language)
	h.language = language

	set := func(item *application.MenuItem, label string) {
		if item != nil {
			item.SetLabel(label)
		}
	}
	set(h.app, labels.appTitle)
	set(h.about, labels.about)
	set(h.services, labels.services)
	set(h.hide, labels.hide)
	set(h.hideOthers, labels.hideOthers)
	set(h.showAll, labels.showAll)
	set(h.quit, labels.quit)
	set(h.file, labels.fileTitle)
	set(h.closeWindow, labels.closeWindow)
	set(h.edit, labels.editTitle)
	set(h.undo, labels.undo)
	set(h.redo, labels.redo)
	set(h.cut, labels.cut)
	set(h.copy, labels.copy)
	set(h.paste, labels.paste)
	set(h.deleteItem, labels.deleteItem)
	set(h.selectAll, labels.selectAll)
	set(h.view, labels.viewTitle)
	set(h.fullscreen, labels.fullscreen)
	set(h.window, labels.windowTitle)
	set(h.minimise, labels.minimise)
	set(h.zoom, labels.zoom)
	set(h.bringAllToFront, labels.bringAllToFront)
}
