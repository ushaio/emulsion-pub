// Package assets 是桌面端的资源路由层：把插件媒体、插件 UI、zine 资源与字体、
// 本地库、官方云图片、文章附件挂到同一个 http.Handler 上（asset_mux.go），
// 开发模式下还提供独立的资源服务端口。
//
// 依赖方向：assets → core / official。
package assets
