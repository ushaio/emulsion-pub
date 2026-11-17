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
