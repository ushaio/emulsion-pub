package articles

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"strings"
	"time"
)

// marshalNoEscape 编码 JSON 且不转义 HTML 字符（紧凑形式）。
func marshalNoEscape(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buffer.Bytes(), "\n"), nil
}

// marshalIndentNoEscape 缩进编码 JSON，且**不转义 HTML 字符**。
//
// 默认的 json.Marshal 会把 <、>、& 写成 \u003c 之类：对机器合法，但对
// 「用户直接打开 article.json / links.json 看一眼」很不友好，标题里的
// & 和一个 HTML 正文片段都会变成转义序列。落盘文件按可读优先。
func marshalIndentNoEscape(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetIndent("", "  ")
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

// nowMS 返回毫秒时间戳，与前端 savedAt / File.lastModified 同一口径。
func nowMS() int64 {
	return time.Now().UnixMilli()
}

// hexLower 返回小写十六进制字符串。
func hexLower(data []byte) string {
	return hex.EncodeToString(data)
}

// mimeTypeForName 由文件名推 MIME，只覆盖文章素材会遇到的类型。
//
// 没命中时返回空串：调用方（HTTP 处理器）宁可让浏览器按扩展名嗅探，
// 也不要把二进制一律说成 application/octet-stream。
func mimeTypeForName(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".avif":
		return "image/avif"
	case ".bmp":
		return "image/bmp"
	case ".svg":
		return "image/svg+xml"
	case ".heic":
		return "image/heic"
	case ".tif", ".tiff":
		return "image/tiff"
	case ".mp4":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	case ".webm":
		return "video/webm"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".pdf":
		return "application/pdf"
	default:
		return ""
	}
}

// extensionForMime 由 MIME 推扩展名，用于补齐没有后缀的文件名。
// 剪贴板/拖拽进来的条目有时只有类型没有名字：落盘时补上扩展名，
// 之后预览与「用系统程序打开」才能被正确识别。
func extensionForMime(mimeType string) string {
	switch strings.ToLower(strings.TrimSpace(strings.SplitN(mimeType, ";", 2)[0])) {
	case "image/png":
		return ".png"
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	case "image/avif":
		return ".avif"
	case "image/bmp":
		return ".bmp"
	case "image/svg+xml":
		return ".svg"
	case "image/heic":
		return ".heic"
	case "image/tiff":
		return ".tiff"
	case "video/mp4":
		return ".mp4"
	case "video/quicktime":
		return ".mov"
	case "video/webm":
		return ".webm"
	case "audio/mpeg":
		return ".mp3"
	case "audio/wav":
		return ".wav"
	case "application/pdf":
		return ".pdf"
	default:
		return ""
	}
}

// ExtensionForMime 是 extensionForMime 的导出版本，给 db 层补齐文件名用。
func ExtensionForMime(mimeType string) string { return extensionForMime(mimeType) }
