//go:build darwin

package platformweb

import "fmt"

// OpenWindow 在 macOS 暂未实现。
func OpenWindow(key, url string, width, height int, title string) error {
	return fmt.Errorf("应用内登录窗口暂未实现（macOS）")
}

// OpenPopup 在 macOS 暂未实现（后续接 WKWebView + NSView 容器）。
func OpenPopup(key, url string) error {
	return fmt.Errorf("应用内登录弹窗暂未实现（macOS）")
}

// PlacePopupInMainWindow 在 macOS 暂未实现。
func PlacePopupInMainWindow(key string, x, y, w, h int, dpr float64) error {
	return fmt.Errorf("应用内登录弹窗暂未实现（macOS）")
}

// HideAllVisible 在 macOS 暂未实现（尚无内嵌实例）。
func HideAllVisible() {}

// SetWindowVisible 在 macOS 暂未实现。
func SetWindowVisible(key string, visible bool) error {
	return fmt.Errorf("应用内网页窗口暂未实现（macOS）")
}

// DebugPort / CloseWindow 在 Electron sidecar 模式下经宿主注入的钩子转发（见 electron_hook.go）：
// macOS 上内嵌网页由 Electron 的 WebContentsView 承载，Go 侧只需要拿到宿主暴露的 CDP 端口、
// 并在需要时交给 Electron 关窗。正常 Wails 模式下钩子为 nil，返回「尚未就绪」/ 不做操作。
// 这两个符号原先只在 platformweb_window_windows.go 里定义，导致本仓库的 macOS 构建无法编译。
func DebugPort(key string) (int, error) {
	if ElectronDebugPort != nil {
		return ElectronDebugPort(key)
	}
	return 0, fmt.Errorf("窗口尚未就绪")
}

func CloseWindow(key string) {
	if ElectronCloseWindow != nil {
		ElectronCloseWindow(key)
	}
}
