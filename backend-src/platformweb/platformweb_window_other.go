//go:build !windows && !darwin

package platformweb

import "fmt"

// OpenWindow 在非 Windows 平台暂未实现。
func OpenWindow(key, url string, width, height int, title string) error {
	return fmt.Errorf("应用内登录窗口暂未实现（当前平台）")
}

// OpenPopup 在非 Windows 平台暂未实现。
func OpenPopup(key, url string) error {
	return fmt.Errorf("应用内登录弹窗暂未实现（当前平台）")
}

// PlacePopupInMainWindow 在非 Windows 平台暂未实现。
func PlacePopupInMainWindow(key string, x, y, w, h int, dpr float64) error {
	return fmt.Errorf("应用内登录弹窗暂未实现（当前平台）")
}

// HideAllVisible 在非 Windows 平台暂未实现（尚无内嵌实例）。
func HideAllVisible() {}

// SetWindowVisible 在非 Windows 平台暂未实现。
func SetWindowVisible(key string, visible bool) error {
	return fmt.Errorf("应用内网页窗口暂未实现（当前平台）")
}
