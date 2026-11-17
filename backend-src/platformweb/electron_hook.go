package platformweb

// Electron sidecar 模式下由宿主（electron_rpc.go）注入：让登录检测/窗口关闭改走
// Electron 的 CDP 端口与窗口管理，复用上游基于 CDP 的登录判定逻辑（见
// app_platform_login_watch.go）。未注入时（正常 Wails 模式）保持原有 WebView2 实现。
var ElectronDebugPort func(key string) (int, error)
var ElectronCloseWindow func(key string)
