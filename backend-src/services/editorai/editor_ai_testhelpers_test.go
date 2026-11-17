package editorai

import "encoding/base64"

// pngBytes 是一张最小的合法 PNG（1x1，透明）。它让 http.DetectContentType 稳定判成
// image/png，因此回环下载与内联 data URL 两条路径都不会被 MIME 白名单挡掉。
//
// 与 services/agent 里的同名测试辅助函数互不影响（两个包各自的测试作用域）。
func pngBytes() []byte {
	data, err := base64.StdEncoding.DecodeString(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
	if err != nil {
		panic(err)
	}
	return data
}
