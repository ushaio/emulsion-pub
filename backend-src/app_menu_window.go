package main

import (
	"strings"
	"sync"
)

// menuWindows 是「菜单页独立窗口」的槽位表：侧栏上的每个菜单入口（按其完整路由、
// 含查询串）一个窗口实例。同一个路由再次打开只聚焦已有窗口，不同路由各自独立——
// 例如可以同时开着资源库的本地库与云服务两个窗口。
var menuWindows = struct {
	mu      sync.Mutex
	windows map[string]*singletonWindow
}{windows: map[string]*singletonWindow{}}

// OpenMenuWindow 把一个站内菜单页放到独立窗口里打开：只想用这一个功能时可以独占
// 一个窗口，也可以开两个窗口并排操作。两个窗口之间不需要额外的同步通道——数据变更
// 走 store/data-revision 的 localStorage 广播（见前端 src/lib/data-revision.ts），
// 任一窗口改了数据，另一个窗口会收到失效通知并重新拉取。
//
// 同一个菜单只在一个窗口里可操作：窗口开出来后，主窗口的对应位置换成「去那个窗口
// 操作」的提示（见 GetMenuWindows 与前端 AdminLayout）。
//
// route 是站内路由（如 "/library?source=local"），title 是窗口标题文案（已由前端
// 本地化）。路由会被拼进窗口 URL 的 hash，所以这里只放行站内路径：拒绝空值、超长、
// 控制字符、非 ASCII 以及引号 / 反斜杠 / 反引号，避免前端把任意 URL 塞进窗口。
func (a *App) OpenMenuWindow(route string, title string) {
	// 侧栏记下的「上次位置」是 pathname + search + hash；而窗口 URL 只能用一层
	// fragment（我们自己也用 #/window 前缀），所以从第一个 # 处截断，避免两者互吃。
	clean := strings.TrimSpace(route)
	if i := strings.IndexByte(clean, '#'); i >= 0 {
		clean = clean[:i]
	}
	if !isInternalRoute(clean) {
		return
	}

	label := strings.TrimSpace(title)
	if label == "" {
		label = clean
	}
	// 标题只进窗口标题栏，按字符截断（不是字节，避免把汉字切一半）。
	label = truncateMenuTitle(label, 48)

	// 第二窗口走主应用的完整路由，只多一层 /window 前缀：前端 main.tsx 认出它之后
	// 把前缀还原成真实路由再交给 HashRouter，所以这里 #/window 后面直接接站内路径。
	url := "/#/window" + clean

	menuWindows.mu.Lock()
	slot := menuWindows.windows[clean]
	if slot == nil {
		slot = &singletonWindow{key: "menu:" + clean}
		// 窗口关闭后把槽位摘掉并广播：主窗口据此把「让位提示」换回页面。
		slot.onClosed = func() { a.forgetMenuWindow(clean) }
		menuWindows.windows[clean] = slot
	}
	menuWindows.mu.Unlock()

	slot.openURL(a.wails, toolWindowOptions(
		"Emulsion · "+label, url, 1280, 880, 960, 620,
	), url)

	// 让主窗口知道这个菜单已经搬进独立窗口了（前端 components/layout/AdminLayout.tsx
	// 据此把内容区换成「去那个窗口操作」的提示）。
	a.emitMenuWindowsChanged()
}

// GetMenuWindows 返回当前已被独立窗口占用的菜单路由（形如 "/library?source=local"）。
//
// 主窗口用它判断某个菜单页是否该让位：同一个菜单在两个窗口里同时可操作会互相打断
// （例如本地资源库两边都在扫描/写同一份状态），所以一处界面只在一个窗口里出现。
func (a *App) GetMenuWindows() []string {
	menuWindows.mu.Lock()
	defer menuWindows.mu.Unlock()
	routes := make([]string, 0, len(menuWindows.windows))
	for route := range menuWindows.windows {
		routes = append(routes, route)
	}
	return routes
}

// forgetMenuWindow 在菜单窗口关闭后清掉槽位，并通知主窗口「这个菜单回来了」。
func (a *App) forgetMenuWindow(route string) {
	menuWindows.mu.Lock()
	delete(menuWindows.windows, route)
	menuWindows.mu.Unlock()
	a.emitMenuWindowsChanged()
}

// emitMenuWindowsChanged 广播菜单窗口列表。前端只把这个事件当「变了」的信号，收到后
// 重新调 GetMenuWindows 取值，因此这里不去迁就事件的载荷形状。
func (a *App) emitMenuWindowsChanged() {
	a.emitEvent("menu-windows:changed", a.GetMenuWindows())
}

// isInternalRoute 判定是否为可安全拼进窗口 URL 的站内路由。
func isInternalRoute(route string) bool {
	if route == "" || len(route) > 512 || !strings.HasPrefix(route, "/") {
		return false
	}
	// 协议相对地址（//host/path）不是站内路由。
	if strings.HasPrefix(route, "//") {
		return false
	}
	for _, r := range route {
		// 只放行可见 ASCII：挡掉控制字符、空格与非 ASCII（路由里不存在这些）。
		if r < 0x21 || r > 0x7e {
			return false
		}
		switch r {
		case '"', '<', '>', '\\', '`':
			return false
		}
	}
	return true
}

// truncateMenuTitle 按字符截断窗口标题，超出部分收成省略号。
func truncateMenuTitle(value string, limit int) string {
	runes := []rune(value)
	if limit <= 0 || len(runes) <= limit {
		return value
	}
	return string(runes[:limit]) + "…"
}
