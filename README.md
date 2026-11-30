# Emulsion —— Electron 重写版 Desktop 客户端

本目录是用 **Electron 外壳**重写 MO Gallery Desktop 客户端的新工程。目标：**严格对齐
现有 Desktop（`../emulsion-desktop-v3`，Go + Wails v3）的业务逻辑与 UI**，前端基本原样复用。
后端 Go 源码已整份 vendored 到 `backend-src/`（fork），因此本工程**自包含**，不改动 `emulsion-desktop-v3`。

## 一句话架构

```
┌──────────────────────────── Electron 外壳（本仓库） ────────────────────────────┐
│  renderer/  —— 原样复制的 React 前端（684 文件 / ~147k LOC，Wails 绑定原封不动）    │
│      │  @wailsio/runtime.setTransport()  →  window.__EMULSION__（preload 桥）      │
│      ▼                                                                              │
│  electron/main.cjs  —— 窗口 + IPC 分流：Call(0)→Go sidecar；其余对象→Electron 原生  │
│      │  HTTP JSON-RPC（127.0.0.1 随机端口）                                         │
│      ▼                                                                              │
│  backend/emulsion-backend.exe  —— Go sidecar（由 backend-src/ 构建；逻辑与 desktop-v3 一致）    │
│      466 个 App 方法，按 ID=FNV-1a-32("main.App."+Method) 精确匹配前端 bindings     │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

关键点：**业务逻辑一行未重写**。Electron 只替换「外壳 + 渲染容器」（Chromium 取代
WebView2），后端是整份 vendored 到 `backend-src/` 的 Go 代码，以 `-electron-rpc` sidecar
模式运行；`emulsion-desktop-v3` **未被改动**（差异仅 15 个文件，见 `backend-src/SIDECAR_MODIFICATIONS.md`）。

## 为什么前端能几乎原样复制

现有前端通过 Wails 官方 `@wailsio/runtime` 调用后端，运行时暴露了 `setTransport()`：
所有 `Call.ByID / Events / Window / Browser / System / Clipboard / Dialog` 调用最终都经过
`runtimeCallWithID(object, method, windowName, args)`。我们在 `renderer/src/lib/desktop/
electron-transport.ts` 里装上自定义 transport，把它接到 Electron IPC 即可——生成的
`bindings/*` 与业务组件**不改一行**。

## 目录

```
emulsion/
├─ electron/main.cjs        Electron 主进程：窗口、IPC 分流、spawn sidecar、事件/对话框回调
├─ electron/preload.cjs     只暴露 window.__EMULSION__（call / onEvent）
├─ renderer/                原样复制的 frontend/（src、bindings、public、vite 配置）
│  └─ src/lib/desktop/electron-transport.ts   Wails 运行时 → Electron IPC 适配器
├─ packages/                @mo-gallery/* 共享包镜像（源自 mo-gallery-shared，经 desktop-v3 同步）
├─ backend-src/             Go 后端源码 fork（emulsion-desktop-v3 整份 vendored，仅 5 处差异）
│  └─ SIDECAR_MODIFICATIONS.md   与上游的差异清单
├─ backend/emulsion-backend.exe   Go sidecar（构建产物，git 忽略）
├─ scripts/build-backend.mjs     从 backend-src/ 构建 sidecar（并同步 renderer/dist 到 embed 位）
└─ docs/                    迁移说明
```

## 应用数据目录

Electron 与 Go 后端共用一个数据根目录：Windows 为 `%APPDATA%\Emulsion`，macOS 为 `~/Library/Application Support/Emulsion`。源码和安装目录不决定用户数据位置。

- Electron 的浏览器会话、`Partitions/` 与 `platform-browser.json` 保留在根目录。
- Go 的业务数据位于 `data/`，由 `backend-src/appdata/layout.go` 统一定义子目录：

```text
data/
  config/                应用、账号、插件和资源库设置
  db/                    当前业务数据库
  state/                 安装标识、灵感内容、待办和本地连接信息
  assets/ai-images/      持久化 AI 图片
  assets/models/         下载的模型
  extensions/plugin/    存储和资源库插件
  extensions/agent/     Agent 扩展、Skills
  runtimes/              托管 Node、FFmpeg
  cache/                 模型目录、插件市场、更新下载等可重建缓存
  logs/                  各模块日志，纸刊诊断在 zine/ 子目录
  workspaces/            默认文章工作区和纸刊 Agent 工作区
  .tmp/                  一次性临时文件
```
- 原生 Wails 主窗口显式使用 `webview2/`，平台 WebView2 使用 `platform-web/`，不再按可执行文件名创建顶层目录。
- 可在启动前设置 `EMULSION_DATA_DIR` 为绝对路径。Electron 将解析后的路径传给 Go 与子进程；空值、相对路径、文件系统根或无法创建的目录会阻止启动。没有旧路径回退。
- 用户显式选择的媒体库、文章工作区、外部工具路径及 `EMULSION_CONFIG` / `-config` 文件继续使用所选位置。

已有数据不会自动迁移或删除。旧布局升级须完全退出应用及后端，备份后按上述分类一次性搬移文件，并同步更新配置中的内部绝对路径与 AI 消息 metadata.localPath；AI 图片属于资产，不能按临时缓存丢弃。不得覆盖同名历史文件、合并旧数据库或在 SQLite/WAL 被占用时搬移。旧布局归档留在应用目录外，新代码只读取上述布局；用户指定的媒体库和文章工作区不搬动。

验证：`node --test scripts/app-data.test.cjs`；在 `backend-src` 执行 `go test ./config`。测试使用隔离目录，不访问真实账号。

## 构建与运行（开发）

```bash
pnpm install                 # 首次
pnpm build:backend           # 从 backend-src/ 编译 sidecar（自包含，不依赖 ../emulsion-desktop-v3）
pnpm dev                     # vite(5173) + electron（自动连 sidecar）
```

> 排障：dev 的 sidecar 用固定端口 `47901`（供 vite 同源转发 `/__*`）。启动时会自动清理上一次
> 遗留的 `emulsion-backend.exe`（Electron 崩溃/关终端时可能残留，占端口并持有本地库锁）。
> 若仍出现 `connect ECONNREFUSED 127.0.0.1:47901`，通常是旧的 dev 进程没退干净或改了
> `vite.config.ts` 后没重启 vite —— 关掉终端重跑 `pnpm dev` 即可。

生产打包（已可用）：
```bash
pnpm dist:dir   # 生成 release/win-unpacked（免安装目录，便于快速验证）
pnpm dist       # 生成 release/Emulsion-<version>-x64.exe（NSIS 安装包）

# macOS（只在 macOS 上执行；默认产出未签名 DMG，arm64）
pnpm dist:mac   # 等同 bash scripts/package-macos.sh --arch arm64
```
Windows 上主进程打进 `app.asar`，`renderer/dist` 与 `backend/emulsion-backend.exe` 作为
`extraResources` 放在 `resources/` 下（Go 的静态服务要直接读盘）；macOS 上 sidecar 是
`backend/emulsion-backend`（无扩展名）。配置见 `electron-builder.yml`。

`build:backend` 同时通过 `scripts/stage-mastra-runtime.mjs` 安装锁定的 Mastra 构建依赖、检查类型，
由 `backend-src/runtime/mastra/build-bundle.mjs` 使用 esbuild 合并运行时代码，在 `.tmp/` 内生成发布副本。
发布副本仅保留合并后的入口、动态使用的 undici、Mastra 模型注册表及能力 JSON、第三方许可证，
不分发完整依赖树、类型声明或 source map；校验成功后输出到 `backend/mastra-runtime/`。
Windows/macOS 共用 `extraResources` 将它放入 `resources/backend/mastra/`。
`afterPack` 再从实际打包目录启动 Mastra，校验健康检查、请求鉴权、本地模拟模型流式响应、
图片请求与真实 MCP stdio 工具调用、必需工具缺失时拒绝执行；失败会中止出包，校验不调用真实模型或账号。
构建机需要 Node 22.13+ 与 pnpm；应用仍使用设置中管理的共享 Node 运行时。

Windows 安装器通过 `packaging/installer.nsh` 显示原生详情列表与当前阶段。
覆盖安装显示更新程序文件的等待说明，新安装显示解压写入说明，随后显示保存安装信息与完成。
进度页的 SHOW 回调立即初始化文字，确保提权后的安装分支也有等待说明；完成后保留详情，点击“下一步”才进入完成页。
沿用 electron-builder 的进程检查和升级流程，不计算旧版卸载的估算百分比。

macOS 打包脚本 `scripts/package-macos.sh`：构建前端 → 用 `-tags purego` 构建 darwin sidecar →
electron-builder 出 DMG + ZIP。CI 入口见 `.github/workflows/release-macos.yml`（手动触发，
默认未签名；要签名/公证就配置 Apple secrets 并勾选 `require_signing`）。
另有 Codemagic 备用通道 [codemagic.yaml](codemagic.yaml)：`macos-pkg` 只出包、`macos-pkg-release`
发版到 R2（手动启动）。发布版本读 [RELEASE.md](RELEASE.md)，脚本在
[build/release-metadata.mjs](build/release-metadata.mjs)、[build/publish-r2.mjs](build/publish-r2.mjs)、
[build/latest-manifest.mjs](build/latest-manifest.mjs)。

本地发版到 Cloudflare R2（等价于 CI 的发布步骤，只依赖 Node 内置模块）：
```bash
pnpm release:metadata      # 校验 RELEASE.md 与 package.json 版本一致
pnpm publish:r2:check      # 离线预览：算 sha256、生成 latest.json，不联网
pnpm publish:r2 -- --asset release-assets/Emulsion-<version>-macos-arm64.dmg --platform macos-arm64 --merge
```
R2 凭据不进仓库：默认读工作区根的 `../.secrets/r2-download.env`，需包含 `R2_ACCOUNT_ID` /
`R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_DOWNLOAD_BUCKET` / `R2_PUBLIC_BASE_URL`
（后两个已无默认兜底，必须提供）。`--merge` 按平台合并清单，**允许各平台版本不一致**
（每个平台槽位保留最高版本，客户端按本平台资产名里的版本判断更新）。

## 运行截图（Electron 实际运行）

![Emulsion 在 Electron 中运行](docs/assets/window.png)

上图是 Electron 外壳加载原样复制的 React 前端、后端接 Go sidecar 的真实运行结果：左侧导航、
AI 对话列表（真实历史会话）、AI 资源库、自绘标题栏与窗口按钮全部与现有 Desktop 一致，且
sidecar 正在真实访问服务器（`/auth/me`、`/admin/settings` 等均 200）。

**多窗口 + 真实缩略图**（`OpenMenuWindow("/library?source=local")` 打开的第二个窗口）：

![资源库独立窗口](docs/assets/library-window.png)

更多页面（文章创作 / 设计台 / 图片上传 / 系统设置）的验证截图与功能矩阵见
[docs/VERIFICATION.md](docs/VERIFICATION.md)（最近一次 4 页均 0 renderer 错误）。
完整交付状态与已知限制见 [docs/STATUS.md](docs/STATUS.md)。

## 已知迁移缺口（当前剩余）

- 社媒平台**内嵌 WebView2（登录/采集 + CDP 自动化）**：原 `platformweb` 约 3.5k 行 WebView2/COM 代码。
  ①②③a 已完成:**平台窗口 + 每账号持久分区**、**复用上游 CDP 的登录检测**(Electron `--remote-debugging-port`,
  Go 读到真实 cookie 驱动登录状态机,实测 weibo)、**内嵌 `WebContentsView` pane 显示**(实测 weibo pane 加载)。
  **③b 发布/采集 CDP 链路已具备**:Electron CDP 暴露 `mp.weixin.qq.com` pane target,发布代码按域名/草稿 id 命中
  (与已验证的 CDP 连接同一套);真实发布需登录账号端到端实测,多账号隔离靠 URL/草稿 id 区分。
- 窗口材质 / 开屏动画等细节按 Electron 方式再对齐（基础自绘标题栏、托盘、关闭到托盘、单实例已具备）。

已完成（前六批）：Electron 外壳 + preload 桥 + Wails 运行时 transport + Go sidecar（466 方法、
事件回调）；**原生文件对话框桥接**；**sidecar 同源提供 SPA + 动态资产路由**（已实测缩略图
200/image-jpeg）；**多窗口**（菜单独立窗口、存储源表单窗口，按键单例 + 关闭清理）；
**生产打包**（electron-builder：`release/win-unpacked` 与 NSIS 安装包，已实测打包版启动）；
**外壳收敛**（应用图标、系统托盘、关闭到托盘、关闭守卫 `ConfirmAppQuit → /quit` 退出、单实例）；
**稳定 origin**（生产固定端口 47811，被占用才回退随机；localStorage/偏好/引导状态跨启动保留，
已实测重启直接进入主界面）。dev（Vite + proxy）与 prod（sidecar 同源）均已验证。
