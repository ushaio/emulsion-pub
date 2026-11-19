package platformweb

// Electron sidecar 模式下由宿主（electron_rpc.go）注入：让登录检测/窗口关闭改走
// Electron 的 CDP 端口与窗口管理，复用上游基于 CDP 的登录判定逻辑（见
// app_platform_login_watch.go）。未注入时（正常 Wails 模式）保持原有 WebView2 实现。
var ElectronDebugPort func(key string) (int, error)
var ElectronCloseWindow func(key string)

// ElectronWindowVisible 让「显示 / 隐藏平台网页窗口」在 Electron sidecar 下改走宿主：
// Wails 下是原生 WebView2 表面需要 SW_HIDE；Electron 下对应 hide()/show() 那个 BrowserWindow。
// 发布二维码弹窗要盖在原生网页窗口之上时依赖它（隐藏窗口、弹出 HTML 二维码、扫完再显示）。
var ElectronWindowVisible func(key string, visible bool)
