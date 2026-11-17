package assets

import (
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
)

// devAssetPortDefault 是 dev 下把宿主专用资产路由转发给前端开发服务器用的本机端口。
// 必须与 frontend/vite.config.ts 的 server.proxy 目标保持一致。
const devAssetPortDefault = 9246

// StartDevAssetServer 在回环地址上起一个小服务器，暴露**同一套**资产中间件，供 Vite
// 的 server.proxy 把 /__plugin-ui/* 这类宿主专用路由转发回来。
//
// 为什么需要它：wails3 dev 下只有导航请求会被 Wails 的资产服务器接住；页面与 iframe
// 里的子资源请求（<script src>、<link rel=stylesheet> …）直接打到窗口 URL 的端口，
// 也就是前端开发服务器。对 /src/* 这类本来就由 Vite 提供的路径没有影响，但
// /__plugin-ui/{pluginId}/{asset} 只由宿主提供，会被 Vite 的 SPA 兜底顶成
// 200 + text/html —— 浏览器拒绝把 text/html 当脚本或样式执行，插件界面就停在入口
// 文档里的初始「Loading…」，而且服务端日志里连一条请求都不会出现（请求根本没到宿主）。
//
// 端口可经 MO_GALLERY_DEV_ASSET_PORT 覆盖；只监听 127.0.0.1，且只在 dev 构建里启动，
// 打包版本没有前端开发服务器，也就不需要它。
func StartDevAssetServer(middleware func(http.Handler) http.Handler) (*http.Server, error) {
	if middleware == nil {
		return nil, errors.New("dev asset server requires the asset middleware")
	}
	port := devAssetPortDefault
	if raw := strings.TrimSpace(os.Getenv("MO_GALLERY_DEV_ASSET_PORT")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 || parsed > 65535 {
			return nil, fmt.Errorf("invalid MO_GALLERY_DEV_ASSET_PORT %q", raw)
		}
		port = parsed
	}

	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return nil, fmt.Errorf("listen on 127.0.0.1:%d: %w", port, err)
	}

	// 回退用 NotFoundHandler：这里只服务宿主自己的前缀，其余路径应当由 Vite 处理。
	server := &http.Server{Handler: middleware(http.NotFoundHandler())}
	go func() {
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("[dev-assets] 已停止：%v", err)
		}
	}()
	log.Printf("[dev-assets] 宿主资产路由已在 %s 暴露，供 Vite 转发（frontend/vite.config.ts 的 server.proxy）", listener.Addr())
	return server, nil
}
