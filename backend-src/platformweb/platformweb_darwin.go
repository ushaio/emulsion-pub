//go:build darwin

// Package platformweb 的 macOS 实现骨架。
//
// 目标结构（详见 docs/specs/19-social-accounts/spec.md 与相关复盘）：在 Wails 主窗口的
// contentView 里再加一个 NSView 容器 + 第二个 WKWebView，把平台网页作为同一窗口内的原生
// 子视图；会话读取用 WKHTTPCookieStore，多账号持久化用 WKWebsiteDataStore(forIdentifier:)
// （macOS 14+）。
//
// 目前这里只是占位：所有功能性接口返回「暂未实现」，不影响 Windows（platformweb_windows.go
// 是独立实现，构建标签互斥）。后续接入 WKWebView 时替换本文件即可，上层 App 绑定与前端不变。
package platformweb

import "errors"

const notImplemented = "macOS 内嵌网页暂未实现"

// SetMainWindow 记录主窗口原生句柄（macOS 上是 NSWindow 指针）。骨架阶段不保存。
func SetMainWindow(uintptr) {}

func MainWindow() uintptr { return 0 }

// Attach 待接入：创建 NSView 容器 + WKWebView 并挂到主窗口 contentView。
func Attach(platform, url string, x, y, w, h int, dpr float64, cookies map[string]string) error {
	return errors.New(notImplemented)
}

// SetBounds 待接入：按 points 设置容器 frame（macOS 不乘 dpr）。
func SetBounds(platform string, x, y, w, h int, dpr float64) error {
	return errors.New(notImplemented)
}

// Show / Hide / Close / CloseAll 在骨架阶段为无操作，避免调用方误判。
func Show(platform string) {}

func Hide(platform string) {}

func Close(platform string) {}

func CloseAll() {}

// Navigate 待接入：WKWebView 的 goBack / goForward / reload。
func Navigate(platform, action string) error {
	return errors.New(notImplemented)
}

// State 待接入：读 WKWebView 的 URL 与 canGoBack / canGoForward。
func State(platform string) (string, bool, bool, error) {
	return "", false, false, errors.New(notImplemented)
}

// ReadCookies 待接入：WKHTTPCookieStore getAllCookies 的异步封装。
func ReadCookies(platform, uri string) (map[string]string, error) {
	return nil, errors.New(notImplemented)
}

// ClearSession 待接入：销毁 WKWebView 并清空其 WKWebsiteDataStore。
func ClearSession(key string) error {
	return errors.New(notImplemented)
}
