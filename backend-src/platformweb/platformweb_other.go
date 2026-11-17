//go:build !windows && !darwin

// Package platformweb 的非 Windows / 非 macOS 桩：内嵌原生网页仅 Windows（WebView2）与 macOS（WKWebView）支持。
package platformweb

import "fmt"

func SetMainWindow(uintptr) {}

func MainWindow() uintptr { return 0 }

func Attach(platform, url string, x, y, w, h int, dpr float64, cookies map[string]string) error {
	return fmt.Errorf("内嵌网页版仅支持 Windows / macOS")
}

func SetBounds(platform string, x, y, w, h int, dpr float64) error {
	return fmt.Errorf("内嵌网页版仅支持 Windows / macOS")
}

func Show(platform string) {}

func Hide(platform string) {}

func Navigate(platform, action string) error {
	return fmt.Errorf("内嵌网页版仅支持 Windows / macOS")
}

func State(platform string) (string, bool, bool, error) {
	return "", false, false, fmt.Errorf("内嵌网页版仅支持 Windows / macOS")
}

func ReadCookies(platform, uri string) (map[string]string, error) {
	return nil, fmt.Errorf("内嵌网页版仅支持 Windows / macOS")
}

func ClearSession(key string) error {
	return fmt.Errorf("内嵌网页版仅支持 Windows / macOS")
}

func Close(platform string) {}

func CloseAll() {}
