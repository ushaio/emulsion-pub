//go:build !windows

package local_library

import "fmt"

func setImageClipboard(_ []byte) error {
	return fmt.Errorf("当前平台暂不支持图片剪贴板")
}
