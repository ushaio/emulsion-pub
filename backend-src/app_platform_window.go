package main

import (
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/platformweb"
)

// OpenPlatformWindow 在应用内打开一个平台的登录窗口。key 用「平台#账号ID」，
// 每个账号独立 profile，天然隔离、关闭后持久。
//
// 统一登录会话之后它只是 startPlatformLogin 的一层壳：登录过程由会话驱动
// （状态见 GetPlatformLoginState 与 `ops:platform-login` 事件），本函数不再自己盯窗口。
// 保留这个绑定是为了不强制前端同步升级——两条入口最终落到同一个会话实现。
func (a *App) OpenPlatformWindow(platform, accountId string) error {
	base := platform
	if i := strings.IndexByte(platform, '#'); i >= 0 {
		base = platform[:i]
	}
	if strings.TrimSpace(accountId) != "" {
		_, err := a.startPlatformLogin(base, strings.TrimSpace(accountId))
		return err
	}
	// 没有账号 ID：平台级实例，只开窗口、不建会话（旧行为，目前没有调用方）。
	url, title, err := platformLoginTarget(base)
	if err != nil {
		return err
	}
	if a.wails == nil {
		// Electron sidecar：用 Electron 的独立持久分区打开平台网页窗口。
		electronOpenPlatform(base, url, title, "platform:"+base, false)
		return nil
	}
	application.InvokeSync(func() {
		err = platformweb.OpenWindow(base, url, 1000, 820, title)
	})
	return err
}
