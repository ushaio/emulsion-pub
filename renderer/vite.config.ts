import { defineConfig, normalizePath, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import { readFileSync } from 'fs'

// 发行版本以仓库根 `package.json` 为准：electron-builder、更新清单与 `app.getVersion()`
// 读的都是它。渲染器只消费注入的常量 `__EMULSION_VERSION__`，**不再** import 自己的
// `renderer/package.json` —— 那份是 frontend workspace 包的版本，0.9.12 时漏同步，
// 导致「关于」页显示 0.9.11、更新检查把已是最新的客户端当成旧版反复提示。
const appVersion = JSON.parse(
  readFileSync(resolve(__dirname, '../package.json'), 'utf8'),
).version as string

// /__zine/*、/__local-library/*、/__articles/* 由 Go 侧资产中间件提供（见 services/asset_mux.go）。
// wails3 dev 下 Wails 的中间件包在 Vite 代理外层，这些请求到不了 Vite；这里的 404
// 兜的是「直接用浏览器打开 Vite」的情形：Vite 的 SPA 兜底会对未知路径返回
// 200 + index.html，PDF 导出会把 HTML 当图片解码而失败，显式 404 能让它走降级分支
function zineGoRoutes(): Plugin {
  return {
    name: 'zine-go-routes-404',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (
          req.url?.startsWith('/__zine/') ||
          req.url?.startsWith('/__local-library/') ||
          req.url?.startsWith('/__articles/')
        ) {
          res.statusCode = 404
          res.end('handled by wails asset handler')
          return
        }
        next()
      })
    },
  }
}

// /__plugin-ui/{pluginId}/{asset} 只由宿主（Go 资产中间件）提供，而 dev 下**子资源**
// 的请求（<script src> / <link rel=stylesheet>）不会经过 Wails 的资产服务器 —— 它们
// 直接打到本开发服务器。若不转发，Vite 的 SPA 兜底会回 200 + text/html，浏览器拒绝
// 把 HTML 当脚本或样式执行，插件自带界面就永远停在初始的「Loading…」（服务端连请求
// 日志都不会有）。这里把它们原样转回宿主在回环上开的那个端口，dev 与打包后行为一致；
// changeOrigin 保持默认 false，Host 头原样带过去，宿主下发的 CSP 来源才与文档一致。
// 目标端口见 emulsion-desktop-v3/services/dev_asset_server.go 的 devAssetPortDefault。
const HOST_ASSET_DEV_PORT = 9246

export default defineConfig({
  // Electron 生产构建走 sidecar 同源 HTTP，资源用相对路径即可
  base: './',
  // 「关于」页与更新检查用的版本号；值来自根 package.json（见文件开头的 appVersion）
  define: {
    __EMULSION_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
    // 共享编辑器包（workspace 源码直出）导入 react —— 强制解析到
    // 应用自身的 react，避免打进两份实例导致 hooks 失效
    dedupe: ['react', 'react-dom'],
  },
  // avif-worker.ts 导入 @jsquash/avif（WASM 模块含动态导入），
  // Vite 默认 worker.format=iife 不支持代码分割，必须用 es 格式
  worker: {
    format: 'es',
  },
  // @jsquash/avif 的 Emscripten 胶水靠 import.meta.url 相对定位 .wasm；
  // dev 预打包会把模块挪进 .vite/deps 导致该路径 404、被 SPA 兜底顶成
  // index.html，WebAssembly.instantiate 报 "expected magic word" 错误。
  // 排除后以原始 ESM 从 node_modules 直出（生产构建不受影响）
  optimizeDeps: {
    exclude: ['@jsquash/avif'],
    // Vite 只把 .ts/.js 入口的依赖视为可预打包（OPTIMIZABLE_ENTRY_RE 不匹配
    // .tsx/.jsx），而 @mo-gallery/* 是源码直出的 git 依赖，部分子路径入口就是
    // .tsx（如 @mo-gallery/milkdown/content → src/MilkdownContent.tsx）。未被
    // 预打包的 node_modules 模块会连整条依赖链一起 raw 直出，链上的 CJS 包
    // （remark-directive → unified → extend）被浏览器当原生 ESM 加载时报
    // "does not provide an export named 'default'"。补齐扩展名后这些入口才会
    // 走预打包，其 CJS 传递依赖由 esbuild 内联完成 interop。
    extensions: ['.tsx', '.jsx'],
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      onwarn(warning, defaultHandler) {
        // 仅过滤已确认的上游无效 PURE 注释：daybrush 标在函数声明上，
        // Zod 则在说明文字里提到了该标记。保留其它依赖和业务代码的诊断。
        const id = warning.id ? normalizePath(warning.id) : ''
        if (
          warning.code === 'INVALID_ANNOTATION'
          && /node_modules\/(?:@daybrush\/utils\/dist\/utils\.esm|zod\/v4\/core\/(?:regexes|util))\.js$/.test(id)
        ) return
        defaultHandler(warning)
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // dev：/__* 桌面资产请求同源转发给 Electron 侧的 Go sidecar（固定 47901，见 electron/main.cjs）。
    // changeOrigin 保持默认 false，Host 原样带过去。
    proxy: {
      '/__zine': { target: 'http://127.0.0.1:47901', changeOrigin: false },
      '/__local-library': { target: 'http://127.0.0.1:47901', changeOrigin: false },
      '/__articles': { target: 'http://127.0.0.1:47901', changeOrigin: false },
      '/__plugin-ui': { target: 'http://127.0.0.1:47901', changeOrigin: false },
      '/__plugin-icon': { target: 'http://127.0.0.1:47901', changeOrigin: false },
      '/__plugin-media': { target: 'http://127.0.0.1:47901', changeOrigin: false },
    },
  },
})
