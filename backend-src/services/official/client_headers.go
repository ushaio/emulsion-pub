package official

import "net/http"

// ClientHeader 是官网 API 用于识别调用来源的请求头，取值 desktop | web | app。
const ClientHeader = "X-Emulsion-Client"

// ClientSourceDesktop 是桌面端在官网审计日志里的来源标记。
const ClientSourceDesktop = "desktop"

// SetClientHeader 给发往官网的请求打上来源标记。
//
// 桌面端的 WebView 与 Go 客户端都用 Chrome / Go 的默认 UA，官网无法只靠 UA 区分，
// 因此每个发往官网的请求都要显式声明来源，审计日志才能按端统计。
func SetClientHeader(req *http.Request) {
	req.Header.Set(ClientHeader, ClientSourceDesktop)
}
