package core

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path"
	"strings"
	"time"
)

// 本文件收拢各业务包共用的底层小工具：HTTP 客户端、字符串裁剪、文件读写与哈希。
// 它们此前散落在 inspiration.go / upload.go / web_search.go 里，被多个包反向引用，
// 拆分时统一下沉到这里，避免业务包之间形成循环依赖。

// HTTPClient 返回带超时与重定向上限的共享客户端。
func HTTPClient() *http.Client {
	return &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("too many redirects")
		}
		return nil
	}}
}

// Small indirections keep this file easy to embed in the desktop binary while
// allowing the config directory to remain the single persistence location.
var ReadFile = func(name string) ([]byte, error) { return os.ReadFile(name) }

var WriteFile = func(name string, data []byte) error {
	if err := os.MkdirAll(path.Dir(name), 0755); err != nil {
		return err
	}
	return os.WriteFile(name, data, 0644)
}

// ErrFileNotFound 是本地存档「还没有这份文件」的哨兵错误。
var ErrFileNotFound = os.ErrNotExist

// StableFeedID 把任意内容稳定的映射成短 ID（同一内容永远得到同一 ID）。
func StableFeedID(value string) string {
	sum := sha256.Sum256([]byte(value))
	return fmt.Sprintf("%x", sum[:8])
}

// FirstNonEmpty 返回第一个非空白值。
func FirstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// ClipText 按字符（不是字节）截断，避免把中文切在多字节中间。
func ClipText(text string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}
