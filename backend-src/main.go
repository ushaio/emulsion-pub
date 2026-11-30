package main

import (
	"embed"
	"flag"
	"fmt"
	"log"
	"log/slog"
	"os"
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/db"
	assetsvc "mo-gallery-desktop/services/assets"
	"mo-gallery-desktop/services/official"
)

//go:embed all:frontend/dist
var assets embed.FS

// mainWindowRef 指向主窗口，供「社媒平台」内嵌网页版计算覆盖窗口的屏幕位置。
var mainWindowRef *application.WebviewWindow

func main() {
	// 命令行参数：指定配置文件路径
	configPath := flag.String("config", "", "配置文件路径 (默认: Emulsion/data/config/config.json)")
	automationEnabled := flag.Bool("automation", false, "启用仅限本机的编辑器自动化接口")
	// Electron sidecar 模式：由 emulsion/ 的 Electron 外壳启动，只对外提供本地 JSON-RPC，
	// 不创建任何 Wails 原生窗口。业务逻辑与正常启动完全一致（见 electron_rpc.go）。
	electronRPCAddr := flag.String("electron-rpc", "", "以 Electron sidecar 模式运行（本地 JSON-RPC 监听地址 host:port）")
	electronCallback := flag.String("electron-callback", "", "Electron 主进程回调地址（事件推送 / 原生对话框）")
	electronWebRoot := flag.String("electron-web-root", "", "Electron sidecar 模式下提供的前端静态资源目录（renderer/dist）")
	// MCP stdio 模式：由外部 CLI Agent（Claude Code / Codex / opencode）作为 MCP
	// 服务进程 spawn 本程序时使用。它只说 MCP 协议，绝不写任何别的东西到 stdout。
	zineMCPStdio := flag.Bool("zine-mcp", false, "以 zine MCP stdio 服务模式运行（由外部 Agent 启动）")
	// 同一个机制的第二条场景通道：外部 Agent 读「当前打开的页面」。
	desktopMCPStdio := flag.Bool("desktop-mcp", false, "以 desktop MCP stdio 服务模式运行（由外部 Agent 启动）")
	// 第三条场景通道：外部 Agent 直接驱动 TipTap 编辑器（状态、选区、工具栏、按键）。
	// 原先由 Node 包 packages/emulsion-mcp 承担，现在与另两条同构。
	editorMCPStdio := flag.Bool("editor-mcp", false, "以 editor MCP stdio 服务模式运行（由外部 Agent 启动）")
	// 第四条场景通道：外部 Agent 读 Skill 与用户自装 MCP server 的只读工具。
	// 工具目录是动态的（取决于用户装了什么），所以它每次 tools/list 都问一次应用。
	extensionsMCPStdio := flag.Bool("extensions-mcp", false, "以 extensions MCP stdio 服务模式运行（由外部 Agent 启动）")
	flag.Parse()
	if err := config.InitializeAppData(); err != nil {
		log.Fatalf("初始化应用数据目录失败: %v", err)
	}

	if *zineMCPStdio {
		startZineMCPStdioBridge()
		return
	}
	if *desktopMCPStdio {
		startDesktopMCPStdioBridge()
		return
	}
	if *editorMCPStdio {
		startEditorMCPStdioBridge()
		return
	}
	if *extensionsMCPStdio {
		startExtensionsMCPStdioBridge()
		return
	}

	setupFileLogging()

	// 加载配置
	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}

	// Editor AI conversations are local and remain available when PostgreSQL
	// is offline. Failure here would make conversation persistence unsafe.
	if err := db.ConnectLocalAI(config.ConfigDir()); err != nil {
		log.Fatalf("初始化本地 AI 会话数据库失败: %v", err)
	}
	if err := db.ConnectLocalDrafts(config.ConfigDir()); err != nil {
		log.Fatalf("初始化本地草稿数据库失败: %v", err)
	}
	// 文章创作的内容放在工作区的文件里（一篇文章一个文件夹），drafts.db 只做
	// 索引与素材关联。这里同时把历史草稿导出成文件夹，并让索引与文件对齐。
	//
	// 工作区暂时不可用（配置指向移动硬盘/网络盘而盘没挂载）不能让整个应用起不
	// 来：那样用户连进设置页把路径改回去的机会都没有。只报到日志，草稿的真正
	// 读写会在用到时报错，工作区仍然钉在配置的那个路径上。
	if err := db.SetDraftsWorkspaceDir(cfg.ArticleWorkspaceDir()); err != nil {
		log.Printf("初始化文章工作区失败（工作区暂时不可用）: %v", err)
	}
	if err := db.ConnectLocalZine(config.ConfigDir()); err != nil {
		log.Fatalf("初始化本地 Zine 数据库失败: %v", err)
	}
	if err := db.ConnectLocalDesignCanvas(config.ConfigDir()); err != nil {
		log.Fatalf("初始化本地设计画布数据库失败: %v", err)
	}

	// 创建 App 实例。v3 里 App 就是一个普通 service，不再需要 startup 回调注入
	// 运行时上下文：运行时能力改为挂在 attachApplication 拿到的 *application.App 上。
	app := NewApp(cfg, *automationEnabled)

	// Electron sidecar：只跑业务逻辑 + 本地 JSON-RPC，不起 Wails 窗口。
	if *electronRPCAddr != "" {
		runElectronRPCServer(app, *electronRPCAddr, *electronCallback, *electronWebRoot)
		return
	}

	pluginMediaHandler := assetsvc.NewPluginMediaHandler(app.StoragePlugins, config.CacheDir())
	pluginUIHandler := assetsvc.NewPluginUIHandler(app.StoragePlugins)
	pluginIconHandler := assetsvc.NewPluginIconHandler(app.StoragePlugins)

	// 单实例回调需要引用窗口，而窗口必须在 application.New 之后才能创建。
	// v3 官方示例的做法就是先声明变量、在回调里沿用，创建后赋值。
	var window *application.WebviewWindow

	// 重启流程中，新进程需要绕过旧进程尚未释放的单实例锁。
	var singleInstance *application.SingleInstanceOptions
	if os.Getenv("MO_GALLERY_RESTART") != "1" {
		singleInstance = &application.SingleInstanceOptions{
			// v2 的字段名是 UniqueId，v3 改成 UniqueID。
			UniqueID: "mo-gallery-desktop-single-instance-v1",
			OnSecondInstanceLaunch: func(_ application.SecondInstanceData) {
				if window == nil {
					return
				}
				// v2 的 WindowShow + WindowUnminimise 在 v3 里对应
				// Restore（还原最小化）与 Focus（提到前台）。
				window.Restore()
				window.Show()
				window.Focus()
			},
		}
	}

	// 静态前端由 Wails 的资产服务器提供；/__zine/*、/__local-library/*、
	// 插件媒体前缀这类动态路由放在 Middleware 里 —— 为什么不能沿用 v2 的
	// 回退 Handler，见 services/asset_mux.go 的说明。
	assetMiddleware := assetsvc.NewDesktopAssetMiddleware(
		pluginMediaHandler,
		pluginUIHandler,
		pluginIconHandler,
		assetsvc.NewZineAssetHandler(app.Proxy),
		app.LocalLibrary.AssetHandler(),
		official.NewOfficialCloudAssetHandler(app.officialCloudSession),
		assetsvc.NewArticleAssetHandler(db.ArticleAssets{}),
	)

	// dev 下子资源的请求不经过 Wails 的资产服务器（会直接打到前端开发服务器），所以
	// 同一套中间件还要在回环地址上另开一个端口，由 Vite 的 server.proxy 转发回来，
	// 否则 /__plugin-ui/* 会被 Vite 的 SPA 兜底顶成 text/html，插件界面永远停在
	// Loading…。详见 services/dev_asset_server.go。
	if isDevBuild {
		if devAssets, err := assetsvc.StartDevAssetServer(assetMiddleware); err != nil {
			log.Printf("dev 资产转发服务器启动失败（插件界面等宿主路由在 dev 下会不可用）：%v", err)
		} else {
			defer func() { _ = devAssets.Close() }()
		}
	}

	wailsApp := application.New(application.Options{
		Name:        "Emulsion",
		Description: "Emulsion desktop application",
		Icon:        icon,
		Services: []application.Service{
			application.NewService(app),
		},
		Assets: application.AssetOptions{
			Handler:    application.AssetFileServerFS(assets),
			Middleware: assetMiddleware,
		},
		SingleInstance: singleInstance,
		// 对应 v2 wails.json 里的 dev.loglevel = WARNING。
		LogLevel: slog.LevelWarn,
		Windows: application.WindowsOptions{
			WebviewUserDataPath: config.WebviewDataDir(),
			// Synchronize the primary-plane buffer with the DComp commit. Disabling
			// all DirectComposition avoids the first-hover flash after resize, but
			// its redirected presentation lags behind during interactive resizing.
			// 窗口底已经改成 Solid（不再用亚克力），但 WebView2 自己仍然通过
			// DirectComposition 呈现内容，这条帧节奏开关还是要留着。
			EnabledFeatures: []string{"BufferQueue"},
			// CDP 调试端口：主窗口 WebView2 的 DevTools 端点，排查「点图片卡/对齐方式卡死」用。
			// 只绑 127.0.0.1。注意公众号会话**不再**走这里：登录窗口与内嵌 pane 都由
			// platformweb 创建，各自带独立调试端口（见 platformweb.DebugPort），
			// 否则多账号会共用一个 profile。
			AdditionalBrowserArgs: []string{"--remote-debugging-port=9333"},
		},
	})

	// 运行时要用的 *application.App 在这里回填，ServiceStartup 之前一定已就位。
	app.attachApplication(wailsApp)

	window = wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "Emulsion",
		Width:     1440,
		Height:    900,
		MinWidth:  1024,
		MinHeight: 700,

		// Windows：自绘标题栏（frameless）。macOS 反过来 —— 必须保留 AppKit 的
		// Titled 窗口，否则拿不到红黄绿，也没有原生标题栏可用，理由见下面 Mac 字段。
		Frameless: usesCustomWindowFrame(),
		URL:       "/",

		// ── 窗口底：实色，不做任何透明/毛玻璃 ────────────────────────────────
		// 这套壳以前是「整窗透明 + DWM 亚克力」，让经典外观的侧栏透上去假装毛玻璃。
		// 毛玻璃与液态玻璃两套材质已经整个删掉（样式、组件、偏好项都不在了），
		// 现在所有面（侧栏、标题栏、页头、工具条、弹窗）都由样式自己铺不透明底色，
		// 窗口底下再透一层亚克力不会有任何可见收益 —— 只剩两笔代价：
		//   1. 非 Solid 时 Windows 实现给窗口加 WS_EX_NOREDIRECTIONBITMAP、走
		//      DirectComposition 合成（见 wails 的 webview_window_windows.go），
		//      这是 WebView2 整窗闪帧的已知诱因；
		//   2. 亚克力本身要 GPU 参与合成。
		// 所以退回 Solid：窗口交给普通的 redirection bitmap + DWM 呈现。
		BackgroundType:   application.BackgroundTypeSolid,
		BackgroundColour: application.NewRGB(27, 38, 54),

		// Keep production WebView free from browser chrome such as its native right-click menu.
		// Feature-specific application context menus continue to work in the frontend.
		// v2 的 EnableDefaultContextMenu=false 在 v3 里语义反转为 DefaultContextMenuDisabled。
		DefaultContextMenuDisabled: true,

		// v2 的 DragAndDrop.EnableFileDrop 在 v3 变成窗口自身的一个字段。
		EnableFileDrop: true,

		// Prevent Ctrl+wheel/keyboard zoom from making the app feel like a browser.
		ZoomControlEnabled: false,

		// Windows 的系统背衬（Mica/Acrylic/Tabbed）只在 BackgroundType 为 Translucent
		// 时才被应用（wails 里是 `if options.BackgroundType == BackgroundTypeTranslucent
		// { w.setBackdropType(...) }`）。窗口现在是 Solid，这里显式写成 None，免得以后
		// 有人把 BackgroundType 改回去时又把亚克力悄悄带回来。
		Windows: application.WindowsWindow{
			BackdropType: application.None,
			Theme:        application.SystemDefault,
		},

		// ── macOS：原生交通灯 + 全尺寸内容 ─────────────────────────────────
		// 这一段与上面的 Frameless **成对**，别拆开改：
		//  1. Mac.TitleBar 里这些选项只在窗口不是 frameless 时才会被应用
		//     （webview_window_darwin.go 的 `if !options.Frameless { … }`），frameless 时
		//     Wails 只把窗口设成「透明标题栏 + 隐藏标题」，FullSizeContent 等全部忽略；
		//  2. frameless 且保留 AppKit 原生圆角（CornerType 取零值 Rounded、CornerRadius 0
		//     —— 即这里的默认值）时，三个交通灯还会被显式隐藏
		//     （effectiveMacWindowButtonStates：Frameless && Rounded && Radius==0 →
		//     minimise/close/zoom = ButtonHidden）。
		// 两条叠加的结果就是「无框窗口在 macOS 上既没有红黄绿，也没有原生标题栏」。
		// 所以 macOS 上 Frameless 必须是 false（usesCustomWindowFrame 的由来）。
		//
		// MacTitleBarHidden = AppearsTransparent + HideTitle + FullSizeContent，且 Hide 为
		// false —— 标题栏透明、不显示标题文字、webview 铺满整窗，但**保留**红黄绿三个
		// 按钮（Wails 对它的说明就是「still has the standard window controls in the top
		// left」）。刻意不用 MacTitleBarHiddenInset：它多带一个 UseToolbar，而 Wails 的实现
		// 是真的 `[[NSToolbar alloc] init…]` + setToolbar，会凭空多出一条空工具栏带，与本
		// 应用 36px 的自绘标题栏互相打架。
		//
		// InvisibleTitleBarHeight = 前端标题栏的高度（h-9 = 36px）：顶部这 36px 内按下即
		// 拖动窗口，所以标题栏上的空白区域能拖（它生效的条件是 Frameless 或
		// AppearsTransparent，这里靠后者）。双击仍由前端 onDoubleClick 处理 —— Wails 的
		// delegate 只在 clickCount == 1 时才发起原生拖动，正是为了不和第 2 次点击的 JS
		// 处理器抢（见 webview_window_darwin.m 的注释）。
		//
		// 前端配合项：交通灯浮在 webview 之上且不吃点击事件，所以左侧必须留白、并隐藏自绘
		// 的三个按钮（index.css 的 :root[data-platform='darwin'] 与 DesktopWindowFrame）。
		Mac: application.MacWindow{
			TitleBar:                application.MacTitleBarHidden,
			InvisibleTitleBarHeight: 36,
		},

		// 迁移缺口：v2 的 DisablePinchZoom 在 v3 中没有对应项（v3 只设置
		// PutIsZoomControlEnabled，未暴露 IsPinchZoomEnabled）。改由前端兜底：
		// index.css 的 touch-action 禁掉触摸屏捏合，main.tsx 取消 Ctrl+wheel 的默认
		// 行为（触控板捏合）与 gesturestart（macOS）。
		//
		// 不要用 WindowsOptions.AdditionalBrowserArgs 加 "--disable-pinch"：WebView2
		// 只接受它支持的那部分 Chromium flag，传入不支持的 flag 有让初始化失败的风险。
	})

	// 供「社媒平台」内嵌网页版定位用：记住主窗口引用（取它的屏幕位置和尺寸）。
	mainWindowRef = window
	// 注意：内嵌子 WebView2 的主窗口原生 HWND 不在这里取。app.Run() 之前 Wails 尚未创建
	// 原生窗口，此时 window.<handle>() 返回零句柄，会让子窗口用零句柄做父窗口。
	// 改由 App 绑定在 UI 线程里现取，见 app_platform_webview.go 的 AttachPlatformWebView。

	// 关窗守卫：标题栏关闭按钮、Alt+F4、任务栏关闭都先问一次前端（未保存的正文先
	// 落盘再让用户确认），前端确认后由 App.ConfirmAppQuit 真正退出 —— 见 app_close.go。
	app.installCloseGuard(window)

	// 原生文件投放 → 前端事件：Wails beta.34 只把 WindowFilesDropped 回调给 Go 侧
	// 监听者，不广播给 JS，需要我们自己桥接一次 —— 见 app_file_drop.go。
	app.installFileDropBridge(window)

	// 托盘图标：关窗提示里可以选「最小化到托盘」，这条路走 App.HideToTray ——
	// 窗口藏起来之后，托盘图标（以及再启动一次应用）是把窗口叫回来的唯一入口，
	// 见 app_tray.go。必须在 wailsApp.Run 之前建好。
	app.installTray(wailsApp, window)

	// macOS 菜单栏（应用 / 文件 / 编辑 / 显示 / 窗口）。Windows 没有系统菜单栏，
	// 这个调用在那边直接返回 —— 见 app_menu.go。同样必须在 Run 之前。
	app.installApplicationMenu(wailsApp)

	if err := wailsApp.Run(); err != nil {
		fmt.Println("启动失败:", err.Error())
		os.Exit(1)
	}
}

// usesCustomWindowFrame 报告当前平台是否由前端自绘窗口边框，也就是
// WebviewWindowOptions.Frameless 的取值。
//
// Windows：true —— 一直如此，标题栏、三个窗口按钮都由前端画（DesktopWindowFrame），
// 那边拿到的原生窗口本来就没有标题栏可言。
//
// macOS：false —— 必须保留 AppKit 的 Titled 窗口，否则两头落空：
//   - Wails 只在窗口**不是** frameless 时才应用 Mac.TitleBar 里的选项（AppearsTransparent /
//     HideTitle / FullSizeContent …），frameless 时窗口只剩「透明标题栏 + 隐藏标题」；
//   - frameless 且保留原生圆角（CornerType=Rounded、CornerRadius=0，都是默认值）时，
//     effectiveMacWindowButtonStates 会把 minimise/close/zoom 一起设成 ButtonHidden。
//
// 于是 macOS 上「无框」实际换来的是既没有红黄绿、也没有原生标题栏的空窗口。这里改成 false
// 之后，标题栏由 Mac.TitleBar 设为「透明 + 隐藏标题 + 内容铺满」，观感与自绘标题栏一致，
// 但红黄绿是原生的、⌘W / ⌘M / 全屏都走 AppKit。代价是前端要为交通灯留出左侧空间。
func usesCustomWindowFrame() bool {
	return runtime.GOOS != "darwin"
}
