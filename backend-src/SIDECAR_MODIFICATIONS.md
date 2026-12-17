# backend-src 与上游的差异（仅此 15 个文件）

`emulsion/backend-src/` 是 `emulsion-desktop-v3` Go 后端的**整份源码 fork**，用于让 Electron
外壳以自包含方式复用「原有逻辑」。除下面列出的文件外，其余文件与上游逐字节一致。

- 上游基线：`emulsion-desktop-v3` @ `aece008ad054`（分支 `feat/platform-login-dialog`，可随时重新同步）
- 同步方式：把上游 Go 源码整份覆盖过来（排除 `.git`/`node_modules`/`.tmp`/`build`/`frontend`，
  再补 `build/appicon-rounded.png`、`build/darwin/appicon-macos.png` 与 `frontend/dist`），
  然后重新应用下面各处改动即可。

## 改动清单

- Agent 文本事件携带逐段发言标识，最终答复只确认对应发言；Mastra 按模型步骤保留进度并以正常终止原因为完成条件，内置指令补充关键进展沟通与结果核验。

- 微信公众号请求、登录、草稿与扫码发表诊断写入 `data/logs/wechat.log`，按会话关联并过滤凭据。页面探针增加弹窗/扫码诊断，Python 标准错误与退出状态有界记录；Electron 转发请求提供脱敏错误分类和跳转路径。

- 微信公众号网页草稿支持按原编号更新，使用网页素材 ID 与 CDN 地址绑定封面。发表入口可复用已保存的草稿，发表记录支持接口 JSON 和网页内嵌的 HTML 实体编码记录。

- 公众号账号资料解析和发表流程使用内嵌的 `runtime/wechat/worker.py`，由 `wechat_python.go` 按操作启动随包的 CPython。Go 继续处理素材、账号存储及 Electron 通信，原发表实现保留。

- 公众号发布会话在快照与事件中以 `stage` 标记账号校验、准备草稿、提交请求、微信确认四个阶段，`message` 给出当前操作或错误。失败和超时保留实际阶段，收到微信成功回执后结束会话。
- 公众号草稿在同次请求内复用封面与正文图片的微信素材，任一图片失败即返回。有手填摘要时关闭微信自动摘要。微信后台请求由 Electron 使用所选账号分区发起，外部图片继续通过普通 HTTP 客户端下载。发表使用该账号及会话专属的隐藏网页。`wechat_publish_page.js` 核对目标草稿，发起发表并观察确认弹层与回执。扫码时，发起窗口按会话读取微信提供的发表确认码。状态广播省略图片，二维码消失或会话结束即清除快照中的图片。

- **局域网后台接收**：手机接收页先选择相册、系统文件或相机；桌面面板收起后，接收服务保持运行，到链接有效期自动释放监听。

- **0.9.12 回归修复**：文件移动/重命名 RPC 和计划携带资源库会话，完整修改过程与关闭/恢复共用锁；色卡刷新覆盖缓存 RAW 与普通派生请求并发。手机传输按会话串行启动/停止，登记批次后上传，未完成时关闭要求确认并固定原库身份。影集工具逐轮请求 ID 经 Agent HTTP、stdio 环境、回环头与事件传到 renderer；Mastra 影集连接逐轮释放，迟到旧请求拒绝执行。

- **AI 场景配置**：`config/config.go` 持久化 `scene_models`，按内置场景保存模型引用并在读取时深拷贝；提示词继续使用 `prompts`。绑定自动生成，无迁移或启动清理。

- **画面颜色筛选**：`local_library/palette_filter.go` 注册只读 SQLite 色卡匹配函数，AssetQuery 新增 palette，列表／计数复用查询条件；`services/media/photo.go` 转发云端颜色与范围参数。无 schema 变更；绑定自动生成。

- **文件查看插件与识别状态**：非媒体查看器由插件 HTML 页面完整实现，宿主提供通用 JSON 调用、当前文件 transfer 和沙箱能力；FaceModelsStatus 增加 errorCode，让人物/动物识别准备页区分插件能力与模型安装问题。

- **`app_animals.go`、`storage_plugins/animals.go` 与 `local_library/animal*.go`**：本地特征识别加入猫狗个体索引，复用 Faces 插件、模型安装器、特征/分组表和任务取消；物种独立特征空间、严格校验 512 维向量、重跑按特征和位置唯一匹配保留人工标记。无 schema 迁移；绑定由 Wails 生成。

- **业务数据分类**：新增 `appdata/layout.go`，配置、状态、数据库、持久资产、扩展、运行时、缓存、日志、工作区和临时目录由统一布局派生。所有 MCP/浏览器桥读写 state，插件安装在 `extensions/plugin`、设置在 config；AI 图片进入 `assets/ai-images`。现有数据仅通过本机离线操作整理，不加入启动迁移或兼容路径。

- **统一应用数据根目录**：`config/app_data.go` 接收 Electron 导出的 `EMULSION_DATA_DIR`，独立启动时默认使用系统应用配置目录下的 `Emulsion`。`main.go` 在日志、数据库和 MCP 分支前验证并导出根目录；`ConfigDir()` 指向其 `data/`。Wails 主窗口、平台 WebView2 和平台日志也从同一根派生。旧 `mo-gallery-desktop` 数据不自动搬移或回退读取；启用前按根 README 完成离线数据搬移。

- **`local_library/asset_reference.go`、`local_library/operations.go`**：文章本地素材按资源库与资产身份请求当前预览，通过不可缓存的重定向进入既有版本化资产通道。

- **`articles/writing_history.go`、`articles/store.go`、`articles/article.go`**：文章落盘时维护写作历程；现有草稿 RPC 接受一次性 `writingAction`，读取返回 `writingHistory`，客户端回传的历史不会覆盖磁盘记录，无新增 RPC 或数据库迁移。

- **`app_platform_restore.go`、`electron_rpc.go`**：Electron 收藏与网页恢复按账号批量登记页签；校验账号与 HTTP(S) 地址，已有页签不覆盖，根页关闭级联删除子页元数据。收藏与关闭会话由 Electron 主进程保存。

- **`services/editorai/editor_ai_library.go`、`app.go`**：新增暂存区标题重命名入口，校验后只更新既有素材的 `title`，供 Electron 渲染器双击原位编辑；绑定由 Wails 生成。未指定标题的文本在创建事务内按同 scope 现有最大「文本N」编号递增命名。

- **`app_storage_plugins.go`**：插件 ZIP / 目录选择使用 `openFileDialog`，不以 `a.wails` 判定应用是否启动；Electron sidecar 的 Wails 实例按设计为空。

1. **新增 `electron_rpc.go`**（Electron sidecar 入口，唯一新增文件）
   - 反射索引 `App` 全部导出方法，`id = FNV-1a-32("main.App."+Method)`（与 Wails 生成 bindings 一致）。
   - HTTP `POST /rpc` 分发；`/health`；同端口用 `NewDesktopAssetMiddleware` 提供
     `/__local-library/*`、`/__zine/*`、`/__articles/*`、`/__plugin-ui/*`、`/__plugin-icon/*` 等资产路由；
     `-electron-web-root` 提供 SPA 静态资源；`-electron-callback` 回推事件、原生对话框与开窗请求；
     `POST /window-closed` 接收次级窗口关闭通知并触发 Go 侧槽位清理。

2. **`main.go`**：新增 `-electron-rpc` / `-electron-callback` / `-electron-web-root` 三个 flag；
   `NewApp` 之后若带 `-electron-rpc` 则 `runElectronRPCServer(...)` 并 `return`（不创建 Wails 窗口）。
   正常 Wails 启动路径不变。

3. **`app.go`**：`emitEvent` 开头增加可选 `electronEventSink` 转发（sidecar 模式注入；Wails 模式为 nil）。

4. **`app_dialogs.go`**：`openFileDialog/saveFileDialog` 收敛为统一的 `desktopFileDialog`
   （Wails 模式走原生对话框，sidecar 模式经 `/dialog` 回调走 Electron 原生对话框）；
   13 处调用点无需改动。

5. **`app_platform_capture.go`**：`GetPlatformCaptureState` 在 `a.wails == nil`（sidecar 模式）
   时直接返回空状态，避免 `application.InvokeSync` 解引用 nil 全局应用导致 panic 刷屏。

6. **`app_settings_window.go`**：`singletonWindow` 增加 `key string` 字段；`openURL` 在
   `wailsApp == nil`（sidecar 模式）时改为调用 `electronOpenWindow`（按键单例）并登记关闭回调；
   `OpenSourceFormWindow` 给槽位设置 `key = "source-form:<id>"`。

7. **`app_menu_window.go`**：菜单窗口槽位创建时设置 `key = "menu:<route>"`，配合
   `electronOpenWindow` 与 `/window-closed` 完成「打开/聚焦/关闭清理」闭环。

8. **`app_close.go`**：`RequestClose` / `ConfirmAppQuit` 在 sidecar 模式走
   `a.emitEvent(AppCloseEvent)` / `electronQuit()`，不依赖 Wails 窗口钩子与 `beginAppQuit`。

9. **`app_tray.go`**：`HideToTray` 在 sidecar 模式调 `electronHideToTray()`；
   `SetUiLanguage` 在 sidecar 模式直接早退（托盘文案由 Electron 固定）。

10. **`app_platform_window.go`**：`OpenPlatformWindow`（无账号 ID 分支）在 sidecar 模式调
    `electronOpenPlatform(...)`，由 Electron 用「每账号独立持久分区」打开平台网页窗口。

11. **新增 `platformweb/electron_hook.go`**：注入点 `ElectronDebugPort` / `ElectronCloseWindow`。

12. **`platformweb/platformweb_window_windows.go`**：`DebugPort` / `CloseWindow` 优先走注入钩子
    （Electron 模式返回 Electron CDP 端口 / 交给 Electron 关窗）。

13. **`app_platform_login.go`**：`startPlatformLogin` 在 sidecar 模式打开 Electron 平台窗口并沿用
    `runPlatformLogin`（`electronOpenPlatform(..., true)` 标记为登录窗口）。`PlacePlatformLoginWindow`
    在 sidecar 模式不再直接返回：经 `electron_rpc.go` 新增的 `electronPlacePlatformLogin` 回调
    （`/platform-login-place`）把矩形转发给 Electron；`electron/main.cjs` 用挂在主窗口 `contentView`
    上的 **WebContentsView**（不是独立顶层窗口）承载登录网页，按「洞」矩形 `setBounds`，视觉上嵌在
    登录弹窗卡片内部。选 WebContentsView 而非 `<webview>` 是因为它的 webContents 仍是普通 `page`
    CDP target，`runPlatformLogin` 的域名匹配与 cookie 读取逻辑无需改动。另新增 `a.closePlatformWindow`，
    并给 `CancelPlatformLogin` / `HideAllPlatformWebViews` / `app_platform_login_watch.go` 的收尾关窗
    在 `a.wails == nil` 时直连 `platformweb`（`application.InvokeSync` 在 sidecar 无 Wails 应用，
    会 nil 解引用 panic，曾导致「关掉弹窗后登录网页还在」）——正常关闭 / 成功 / 超时都真正关窗。

14. **`app_platform_login_watch.go`**：CDP target 改为按平台域名挑选（Electron CDP 端口会同时暴露
    主窗口等 target），新增 `hostFromURL`。

16. **`app_platform_refresh.go`**：`RefreshAccountInfo` 选 CDP target 同时接受 `page` 与 `webview`
    （Electron 的内嵌账号网页是 DOM `<webview>`，target 类型为 `webview`；只认 `page` 会报
    「没有找到该平台的网页页面」），仍按平台域名过滤、排除主窗口。

15. **`app_platform_webview.go`**：内嵌 pane 相关方法（`AttachPlatformWebView`/`UpdatePlatformWebViewBounds`/
    `DetachPlatformWebView`/`ClosePlatformWebView`/`SetPlatformWebViewVisible`/`SetPlatformWindowVisible`/
    `PlatformWebState`/`PlatformWebNav`/`ListPlatformWebPages`）在 sidecar 模式委托给 Electron
    `WebContentsView`，并由 Go 侧维护一份最小页面注册（`electronPanePages`）。

> `frontend/dist/` 是构建时由 `scripts/build-backend.mjs` 从 `renderer/dist` 同步进来的
> embed 资源，已 gitignore；`build/*.png` 是 `//go:embed` 引用的图标，需要随源码保留。
