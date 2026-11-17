package main

import (
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// 单例工具窗口（存储源表单）：重复打开只聚焦已有实例；窗口关闭时通过
// WindowClosing 事件清空槽位，下次调用重新创建。
type singletonWindow struct {
	mu  sync.Mutex
	win *application.WebviewWindow
	// key 是 Electron sidecar 模式下的窗口单例键（Wails 模式不使用）。
	key string
	// onClosed 可选：窗口关闭后回调（见 app_menu_window.go）；存储源表单窗口不设置它。
	onClosed func()
}

// openURL 在窗口已存在时改用 SetURL 切换到新地址（如同一个表单窗口从
// 「新增」切到「编辑另一条来源」），而不是只聚焦旧内容。
func (s *singletonWindow) openURL(wailsApp *application.App, opts application.WebviewWindowOptions, url string) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if wailsApp == nil {
		// Electron sidecar：交给 Electron 开/聚焦（按键单例，同一 key 只一个窗口），
		// 并登记关闭回调，窗口关闭时 Electron 回 POST /window-closed 触发它。
		electronRegisterWindowClose(s.key, s.onClosed)
		electronOpenWindow(s.key, opts.Title, url, opts.Width, opts.Height, opts.MinWidth, opts.MinHeight)
		return
	}
	if s.win != nil {
		s.win.SetURL(url)
		s.win.Show()
		s.win.Focus()
		return
	}
	opts.URL = url

	win := wailsApp.Window.NewWithOptions(opts)
	s.win = win

	win.OnWindowEvent(events.Common.WindowClosing, func(_ *application.WindowEvent) {
		s.mu.Lock()
		cleared := false
		if s.win == win {
			s.win = nil
			cleared = true
		}
		onClosed := s.onClosed
		s.mu.Unlock()
		// 回调在锁外调用：它会去锁菜单窗口表并广播事件。
		if cleared && onClosed != nil {
			onClosed()
		}
	})
}

// toolWindowOptions 生成与主窗口一致的视觉参数（实色窗口底，不做透明 / 亚克力；
// 理由见 main.go 主窗口处关于「删掉毛玻璃后为什么退回 Solid」的说明）。
func toolWindowOptions(title string, url string, width, height, minWidth, minHeight int) application.WebviewWindowOptions {
	return application.WebviewWindowOptions{
		Title:     title,
		Width:     width,
		Height:    height,
		MinWidth:  minWidth,
		MinHeight: minHeight,

		// 与主窗口同一取值：macOS 上 false（保留原生交通灯），见 usesCustomWindowFrame。
		Frameless: usesCustomWindowFrame(),
		URL:       url,

		BackgroundType:   application.BackgroundTypeSolid,
		BackgroundColour: application.NewRGB(27, 38, 54),

		DefaultContextMenuDisabled: true,
		ZoomControlEnabled:         false,

		Windows: application.WindowsWindow{
			BackdropType: application.None,
			Theme:        application.SystemDefault,
		},

		// macOS：与主窗口一样的「原生交通灯 + 全尺寸内容」，理由见 main.go 里的
		// Mac 字段说明。这几个工具窗口（存储源表单）用的是同一个前端标题栏
		// （DesktopTitleBar variant='plugins'），高度同为 36px，所以留白与拖动区一致；
		// 少写这一段会出现「主窗口有交通灯、工具窗口没有」的不一致。
		Mac: application.MacWindow{
			TitleBar:                application.MacTitleBarHidden,
			InvisibleTitleBarHeight: 36,
		},
	}
}

// pluginWindows 是各插件维护窗口的槽位表：每个插件 id 一个窗口实例，
// 同一插件的维护窗口全局唯一，不同插件各自独立。
var pluginWindows = struct {
	mu      sync.Mutex
	windows map[string]*singletonWindow
}{windows: map[string]*singletonWindow{}}

// OpenSourceFormWindow 打开指定插件的存储源表单窗口（hash 路由
// /#/source-form/<pluginId>?source=<id>）。sourceId 为空表示「新增」。
// 表单本身在独立窗口中填写；插件列表与来源列表仍留在系统设置里。
// 每个插件一个窗口实例（互相独立），窗口已开时 SetURL 切换到新参数。
func (a *App) OpenSourceFormWindow(pluginId string, sourceId string) {
	// id 会被拼进 URL 与窗口标题：只放行小写字母 / 数字 / 连字符的安全片段。
	id := strings.ToLower(strings.TrimSpace(pluginId))
	if id == "" || len(id) > 64 {
		return
	}
	for _, r := range id {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' && r != '_' {
			return
		}
	}
	source := strings.TrimSpace(sourceId)

	url := "/#/source-form/" + id
	if source != "" {
		url += "?source=" + urlQueryEscape(source)
	}

	pluginWindows.mu.Lock()
	slot := pluginWindows.windows[id]
	if slot == nil {
		slot = &singletonWindow{key: "source-form:" + id}
		pluginWindows.windows[id] = slot
	}
	pluginWindows.mu.Unlock()

	slot.openURL(a.wails, toolWindowOptions(
		"Emulsion 存储源表单 · "+id, url, 720, 760, 620, 560,
	), url)
}

// urlQueryEscape 转义查询参数值（仅用于 hash 内的 source id）。
func urlQueryEscape(v string) string {
	return strings.ReplaceAll(strings.ReplaceAll(v, "%", "%25"), " ", "%20")
}
