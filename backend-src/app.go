package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	_ "net/http/pprof"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"github.com/wailsapp/wails/v3/pkg/application"

	agent_extensions "mo-gallery-desktop/agent_extensions"
	"mo-gallery-desktop/config"
	"mo-gallery-desktop/db"
	"mo-gallery-desktop/image"
	local_library "mo-gallery-desktop/local_library"
	"mo-gallery-desktop/services/agent"
	"mo-gallery-desktop/services/agent_runtime"
	"mo-gallery-desktop/services/aitools"
	assetsvc "mo-gallery-desktop/services/assets"
	"mo-gallery-desktop/services/content"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/editorai"
	"mo-gallery-desktop/services/mcp"
	"mo-gallery-desktop/services/media"
	"mo-gallery-desktop/services/official"
	"mo-gallery-desktop/services/ops"
	"mo-gallery-desktop/storage_plugins"
)

type App struct {
	// ctx 只作普通 Go context 用（后台任务、代理请求，以及「应用是否已启动」的判据）。
	// 它不再是 Wails 运行时的入口：v3 移除了基于 ctx 的 runtime 包，窗口、事件、
	// 对话框都挂在下面的 wails 字段上。
	ctx context.Context
	// wails 在 application.New 之后由 attachApplication 回填，用于事件、对话框与退出
	// 等运行时调用。在此之前（NewApp 构造阶段）一律按「应用未就绪」处理。
	wails *application.App
	cfg   *config.Config
	// 各插件的存储源维护窗口按插件 id 动态创建（见 app_settings_window.go 的 pluginWindows）。
	authMu              sync.RWMutex
	authenticatedUserID string
	cloudSyncMu         sync.Mutex
	cloudSyncCancel     context.CancelFunc
	localDownloadMu     sync.Mutex
	// fileDialogMu 串行化「选择照片」原生对话框：Wails 绑定调用是并发的，
	// 连点会真的叠出多个系统对话框（见 SelectFiles）。
	fileDialogMu sync.Mutex
	// wechatRefreshMu / wechatRefreshAt 给公众号抓取加静默期：那条通道每个号要翻页打
	// 后台接口，短时间重复刷新会把会话打进 ret=200013 的限频窗口。
	wechatRefreshMu    sync.Mutex
	wechatRefreshAt    time.Time
	wechatLimitedUntil time.Time
	Proxy              *core.ProxyClient
	Auth               *official.AuthService
	OfficialAuth       *official.OfficialAuthService
	Photo              *media.PhotoService
	Album              *media.AlbumService
	Story              *content.StoryService
	WeChat             *official.WeChatService
	WeChatOfficial     *official.OfficialWeChatService
	WeChatMaterials    *official.WeChatMaterialService
	WeChatMaterialsMO  *official.OfficialWeChatMaterialService
	OfficialDecision   *aitools.OfficialDecisionService
	OfficialSignal     *ops.OfficialSignalService
	FilmRoll           *content.FilmRollService
	Friend             *content.FriendService
	Comment            *content.CommentService
	Upload             *media.UploadService
	Settings           *core.SettingsService
	EditorAi           *editorai.EditorAiService
	AgentRuntime       *agent.AgentRuntimeService
	// agentToken 是 `/ai/agent/run` 的 capability：渲染层从 Wails 绑定取它，
	// 再带在请求头上。只在回环监听上有效，随每次启动重新生成。
	agentToken          string
	ModelCatalog        *editorai.ModelCatalogService
	Logger              *core.Logger
	ZineOperationLogger *assetsvc.ZineOperationLogger
	Overview            *core.OverviewService
	Inspiration         *content.InspirationService
	OpsAccounts         *ops.OpsAccountService
	Updater             *core.UpdateService
	Usage               *official.UsageService
	LocalLibrary        *local_library.Manager
	localGeocoder       *local_library.Geocoder
	platformCapture     *platformCaptureRuntime
	AgentExtensions     *agent_extensions.Manager
	StoragePlugins      *storage_plugins.Manager
	PluginMarketplace   *storage_plugins.Marketplace
	// embeddingBackend 记录当前已经生效的编码后端签名（见 embeddingBackendSignature）。
	// 只有签名变了才停掉旧引擎：开库 / 切库也会走到 applyEmbeddingInferenceSettings，
	// 那时不该顺手把插件进程重启一遍。
	embeddingBackend string
	// nodeExecutablePath 是最近一次解析到的共享 Node 运行时（空 = 尚未准备，
	// 插件与人脸推理会失败关闭）；nodeRuntimeEnv 是把它当 Node 跑所需的额外环境
	// （应用自带的 Electron 需要 ELECTRON_RUN_AS_NODE=1，官方 node 为空）。
	// nodeRuntimeInstalling 防止并发下载。
	nodeExecutablePath    string
	nodeRuntimeEnv        []string
	nodeRuntimeInstalling atomic.Bool
	// StorageMaintenance serves Desktop plugin sources locally;
	// StorageWebService serves the server's own sources over the proxy. The
	// storage maintenance page shows both and picks one per selected tab.
	StorageMaintenance *media.StorageMaintenanceService
	StorageWebService  *media.StorageWebService
	automationEnabled  bool
	automation         *automationBridge
	// browserBridge 是浏览器扩展的本地投递入口（固定端口段 + 配对码）。
	// 见 browser_bridge.go。
	browserBridge *browserBridgeServer
	// zineMCP 是外部 CLI Agent 的 zine 场景 MCP 入口（stdio 桥 ↔ 回环 HTTP ↔
	// 编辑器宿主）。见 zine_mcp.go。
	zineMCP *zineMCPBridge
	// desktopMCP 是外部 CLI Agent 的 desktop 场景 MCP 入口（stdio 桥 ↔ 回环 HTTP ↔
	// 前端），只回答「用户此刻打开的那一页」。见 desktop_mcp.go。
	desktopMCP *desktopMCPBridge
	// editorMCP 是外部 CLI Agent 的 editor 场景 MCP 入口（stdio 桥 ↔ 回环 HTTP ↔
	// 渲染层的 TipTap 编辑器）。见 editor_mcp.go。
	editorMCP *editorMCPBridge
	// extensionsMCP 是外部 Agent 的 extensions 场景入口：Skill 只读与用户 MCP server
	// 的只读工具（stdio 桥 ↔ 回环 HTTP ↔ 这里的 agent_extensions 管理器，不经前端）。
	// 见 extensions_mcp.go。
	extensionsMCP *extensionsMCPBridge

	// MO云（官网）会话 token 的内存副本：remember_login=false 时 token 不落盘，
	// 只保留到本次运行结束，让 MO云 接口在当前会话内仍然可用。
	officialMu       sync.RWMutex
	officialTokenMem string
}

func NewApp(cfg *config.Config, automationEnabled bool) *App {
	app := &App{
		cfg:                 cfg,
		automationEnabled:   automationEnabled,
		Proxy:               core.NewProxyClient(),
		Logger:              core.NewLogger(cfg.Log.Enabled, cfg.Log.MaxEntries),
		ZineOperationLogger: assetsvc.NewZineOperationLogger(config.ConfigDir()),
		Updater:             core.NewUpdateService(config.ConfigDir()),
		Usage:               official.NewUsageService(config.ConfigDir(), desktopAppVersion()),
		ModelCatalog:        editorai.NewModelCatalogService(config.CacheDir()),
		Inspiration:         content.NewInspirationService(),
		OpsAccounts:         ops.NewOpsAccountService(),
		localGeocoder:       local_library.NewGeocoder(config.SettingsDir()),
	}
	if storageManager, err := storage_plugins.NewManager(config.ConfigDir()); err != nil {
		log.Printf("storage plugin manager init failed: %v", err)
	} else {
		app.StoragePlugins = storageManager
		app.PluginMarketplace = storage_plugins.NewMarketplace(config.ConfigDir(), storageManager)
		// 市场按索引里的 minDesktopVersion 判「这条插件在当前 Desktop 上能不能装」——版本号只有
		// main 包知道（读 package.json），所以在这里注入。
		app.PluginMarketplace.SetDesktopVersion(desktopAppVersion())
	}
	// Backups embed the app version in their metadata so the backup list can
	// tell "which app created this backup" apart.
	local_library.SetBackupAppVersion(desktopAppVersion())
	// MCP 的 initialize 会上报宿主版本，同样只有 main 包知道它。
	agent_extensions.SetClientVersion(desktopAppVersion())
	app.LocalLibrary = local_library.NewManager(config.SettingsDir(), func(event local_library.LocalLibraryEvent) {
		app.emitEvent("local-library:event", event)
	})
	app.LocalLibrary.SetLibraryExtensions(app.StoragePlugins)
	// Storage maintenance reconciles a desktop storage plugin source against the
	// local library's cloud projection, so it needs both managers.
	app.StorageMaintenance = media.NewStorageMaintenanceService(app.StoragePlugins, app.LocalLibrary)
	// Server-side sources take the proxy path instead; the two coexist because
	// the page lists both kinds of source.
	app.StorageWebService = media.NewStorageWebService(app.Proxy)
	return app
}

// attachApplication 回填运行时句柄。必须在 application.New 之后、app.Run() 之前调用，
//
// 刻意保持**未导出**：绑定器会把导出方法的参数类型整棵展开，`*application.App` 一旦
// 成为绑定的一部分，就会把 v3 自己的 application/updater/slog 模型全带进前端
// （frontend/bindings 下那些外部包目录即由此而来），而且前端能直接调用它。
// 该方法只在同包的 main.go 里使用，无需导出。
// 因为 application.New 需要先拿到 service 实例，而 service 又需要它来发事件、弹对话框。
func (a *App) attachApplication(wailsApp *application.App) {
	a.wails = wailsApp
}

// IsDevBuild 让前端拿到与后端**同一判据**的开发模式标志。
// v2 时代前端读 Environment().buildType === "dev"，而 v3 的 EnvironmentInfo 里没有
// buildType；这里不做前端侧的启发式猜测（读环境变量之类的判据可以被伪造），而是直接
// 暴露编译期常量。
func (a *App) IsDevBuild() bool {
	return isDevBuild
}

// emitEvent 是 v2 runtime.EventsEmit(ctx, ...) 的替代。v3 的事件总线挂在应用对象上，
// 未就绪时不可调用，所以统一在这里收口判空。
func (a *App) emitEvent(name string, data any) {
	// Electron sidecar 模式下走回调把事件转给 Electron 主进程；正常 Wails 模式为 nil。
	if electronEventSink != nil {
		electronEventSink(name, data)
	}
	if a.wails == nil {
		return
	}
	a.wails.Event.Emit(name, data)
}

// ServiceStartup 取代 v2 的 OnStartup 回调。v3 的 service 生命周期签名固定为
// (ctx, options) error；返回 non-nil 会中止启动。
func (a *App) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	a.ctx = ctx
	// The wasm-backed AVIF encoder costs seconds to compile on first use; move
	// that out of the first photo upload.
	go image.WarmupAVIFEncoder()
	if isDevBuild {
		// Dev-only pprof listener so a wedged local library manager can be
		// inspected via http://127.0.0.1:6060/debug/pprof/goroutine?debug=2
		go func() {
			if err := http.ListenAndServe("127.0.0.1:6060", nil); err != nil {
				log.Printf("pprof listener stopped: %v", err)
			}
		}()
	}
	if a.StoragePlugins != nil {
		// An unpacked plugin directory is only an explicit Wails development
		// workflow. Production and debug builds must use signed packages.
		a.StoragePlugins.SetDeveloperMode(isDevBuild)
	}
	a.Proxy.SetLogger(a.Logger)
	a.Auth = official.NewAuthService(a.cfg)
	a.Auth.SetProxy(a.Proxy)
	// 站点会话以密文持久化在配置里；启动时先恢复到代理，使重启后无需重新登录，
	// 且前端完成 SetAuth 校验前到达的请求也不会缺少认证头。
	a.restoreSiteSession()
	a.OfficialAuth = official.NewOfficialAuthService(a.cfg)
	a.Photo = media.NewPhotoService(a.Proxy)
	a.Album = media.NewAlbumService(a.Proxy)
	a.Story = content.NewStoryService(a.Proxy)
	a.WeChat = official.NewWeChatService(a.Proxy)
	a.WeChatOfficial = official.NewOfficialWeChatService(a.cfg)
	a.WeChatMaterials = official.NewWeChatMaterialService(a.Proxy)
	a.WeChatMaterialsMO = official.NewOfficialWeChatMaterialService(a.cfg)
	a.OfficialDecision = aitools.NewOfficialDecisionService(a.cfg)
	a.OfficialSignal = ops.NewOfficialSignalService(a.cfg)
	a.FilmRoll = content.NewFilmRollService(a.Proxy)
	a.Friend = content.NewFriendService(a.Proxy)
	a.Comment = content.NewCommentService(a.Proxy)
	a.Upload = media.NewUploadService(a.Proxy)
	a.Upload.SetStoragePlugins(a.StoragePlugins)
	a.Upload.SetProgressCallback(func(event media.UploadProgress) {
		a.emitEvent("upload:progress", event)
	})
	a.Settings = core.NewSettingsService(a.Proxy)
	a.EditorAi = editorai.NewEditorAiService(a.cfg, a.Upload)
	a.EditorAi.SetLogger(a.Logger)
	// Node 运行时（插件宿主 / 人脸插件 / Agent runtime 共用）不再随包内置：
	// 由这里解析并交给依赖它的组件，设置页可用 GetNodeRuntimeStatus/InstallNodeRuntime 处理。
	a.applyNodeRuntimeSettings()
	// 外部 CLI Agent 的工作目录按场景解析（见 services/agent_runtime_service.go）：
	// 资源库操作 → 资源库根目录；文章创作 → 文章工作区。两个目录都用回调注入，
	// services 不能直接 import db（db 的素材入口已经按结构匹配接 services 的接口）。
	a.AgentRuntime = agent.NewAgentRuntimeService(config.ConfigDir(), a.nodeExecutablePath, isDevBuild, a.GetAiConfig, func() (string, error) {
		if a.LocalLibrary == nil {
			return "", errors.New("本地资源库未打开")
		}
		snapshot, err := a.LocalLibrary.Snapshot()
		return snapshot.RootPath, err
	}, db.DraftsWorkspaceDir)
	// 运行时可能是应用自带的 Electron（Node 模式），Mastra 起子进程时也要带上同一份环境。
	a.AgentRuntime.SetNodeRuntimeEnv(a.nodeRuntimeEnv)
	// Mastra sidecar 的模型走本地 /v1 代理（密钥由代理注入），端口归 EditorAi 所有；
	// 这里注入取值函数而不是端口快照，因为端口要等本地 HTTP 服务起来才确定。
	a.AgentRuntime.SetHTTPPortGetter(a.EditorAi.GetHTTPPort)
	a.ModelCatalog.SetLogger(a.Logger)
	a.Overview = core.NewOverviewService(a.Proxy)
	cloudSyncCtx, cloudSyncCancel := context.WithCancel(context.Background())
	a.cloudSyncCancel = cloudSyncCancel
	go a.runLocalLibraryCloudSyncLoop(cloudSyncCtx)
	// 启动即在后台打开上次的资源库，用户切到资源库页时网格已经就位，不必先看欢迎页再等一次
	// 打开；需要用户手动处理（库结构升级、目录不可用、上次是显式关闭）时不自动打开。
	go a.autoOpenRecentLibrary()
	var extensionErr error
	a.AgentExtensions, extensionErr = agent_extensions.NewManager(config.ConfigDir())
	if extensionErr != nil {
		a.Logger.Error(core.LogCategorySystem, "agent_extensions_init_failed", "Agent 扩展初始化失败", extensionErr.Error())
	}

	// 加载日志
	a.Logger.Load()

	// 启动本地 AI 流式 HTTP 服务
	a.startAiHTTPServer()
	a.startAutomationServer()
	a.startBrowserBridge()
	// zine 场景的 MCP 入口：外部 CLI Agent 改稿只能走它（见 zine_mcp.go）。
	a.startZineMCPServer()
	// 文章场景的 MCP 入口：外部 CLI Agent 读「当前打开的页面」走它（见 desktop_mcp.go）。
	a.startDesktopMCPServer()
	// 编辑器场景的 MCP 入口：外部 CLI Agent 驱动真实 TipTap 编辑器走它（见 editor_mcp.go）。
	a.startEditorMCPServer()
	// 扩展场景的 MCP 入口：Skill 与用户自装 MCP server 的只读工具（见 extensions_mcp.go）。
	a.startExtensionsMCPServer()
	if a.AgentRuntime != nil {
		server := agent_runtime.ExternalMCPServer{}
		if a.zineMCP != nil {
			command, args := a.zineMCP.bridgeCommand()
			if command != "" {
				server = agent_runtime.ExternalMCPServer{
					Name:    mcp.ZineMCPServerName,
					Command: command,
					Args:    args,
					Env:     a.zineMCP.bridgeEnv(),
					Tools:   mcp.ZineMCPToolNames(),
				}
			} else {
				a.Logger.Error(core.LogCategorySystem, "zine_mcp_bridge_unavailable", "无法解析应用可执行文件，zine 场景的 MCP 工具不可用", "")
			}
		}
		a.AgentRuntime.SetZineMCPBridge(server)

		// 文章场景与 zine 场景互不替代：两者各自按 workspace 注入（见
		// AgentRuntimeService.externalMCPServers），因此这里两份都要登记。
		desktopServer := agent_runtime.ExternalMCPServer{}
		if a.desktopMCP != nil {
			command, args := a.desktopMCP.bridgeCommand()
			if command != "" {
				desktopServer = agent_runtime.ExternalMCPServer{
					Name:    mcp.DesktopMCPServerName,
					Command: command,
					Args:    args,
					Env:     a.desktopMCP.bridgeEnv(),
					Tools:   mcp.DesktopMCPToolNames(),
				}
			} else {
				a.Logger.Error(core.LogCategorySystem, "desktop_mcp_bridge_unavailable", "无法解析应用可执行文件，文章场景的 MCP 工具不可用", "")
			}
		}
		a.AgentRuntime.SetDesktopMCPServer(desktopServer)

		// editor 场景与上面两份互不替代：它回答的是实时编辑器状态与工具栏直控，
		// 与 desktop 的「读当前文章 + 带确认的改写」是两条授权语义不同的通道。
		editorServer := agent_runtime.ExternalMCPServer{}
		if a.editorMCP != nil {
			command, args := a.editorMCP.bridgeCommand()
			if command != "" {
				editorServer = agent_runtime.ExternalMCPServer{
					Name:    mcp.EditorMCPServerName,
					Command: command,
					Args:    args,
					Env:     a.editorMCP.bridgeEnv(),
					Tools:   mcp.EditorMCPToolNames(),
				}
			} else {
				a.Logger.Error(core.LogCategorySystem, "editor_mcp_bridge_unavailable", "无法解析应用可执行文件，editor 场景的 MCP 工具不可用", "")
			}
		}
		a.AgentRuntime.SetEditorMCPServer(editorServer)

		// 扩展场景：目录是动态的（取决于用户此刻装了哪些 Skill、哪些 MCP server），
		// 所以 Tools 故意留空 —— 静态白名单会把 mcp_* 代理工具一并过滤掉。
		extensionsServer := agent_runtime.ExternalMCPServer{}
		if a.extensionsMCP != nil {
			command, args := a.extensionsMCP.bridgeCommand()
			if command != "" {
				extensionsServer = agent_runtime.ExternalMCPServer{
					Name:    mcp.ExtensionsMCPServerName,
					Command: command,
					Args:    args,
					Env:     a.extensionsMCP.bridgeEnv(),
				}
			} else {
				a.Logger.Error(core.LogCategorySystem, "extensions_mcp_bridge_unavailable", "无法解析应用可执行文件，Skill 与用户 MCP 工具不可用", "")
			}
		}
		a.AgentRuntime.SetExtensionsMCPServer(extensionsServer)
	}

	a.Logger.Info(core.LogCategorySystem, "app_start", "应用启动", "")

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		_ = a.Usage.Report(ctx)
	}()

	return nil
}

// setAiCORSHeaders allows the Wails WebView to call the local AI HTTP server.
// Pi AI uses the OpenAI JS SDK, which adds X-Stainless-* headers. The CORS
// preflight must allow those requested headers or WebView reports Connection error.
func setAiCORSHeaders(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

	requestedHeaders := strings.TrimSpace(r.Header.Get("Access-Control-Request-Headers"))
	if requestedHeaders != "" {
		w.Header().Set("Access-Control-Allow-Headers", requestedHeaders)
		w.Header().Add("Vary", "Access-Control-Request-Headers")
	} else {
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
	}
}

// startAiHTTPServer 启动本地 HTTP 服务用于 AI 流式生成
func (a *App) startAiHTTPServer() {
	// 回收上次运行遗留的 streaming 脏消息
	a.EditorAi.RecoverInterruptedMessages()

	mux := http.NewServeMux()
	token, tokenErr := randomAutomationToken(32)
	if tokenErr != nil {
		log.Printf("Agent capability 初始化失败: %v", tokenErr)
	} else {
		a.agentToken = token
	}
	// 本地 Agent 入口：按 Agent profile 的后端分派（内建 Agent 由前端执行，本地
	// runtime 跑外部 CLI 与 Mastra）。事件以 NDJSON 直接透传，避免把各自后端的线协议
	// 暴露给前端。
	agentHandler := agent.NewAgentHTTPHandler(a.agentToken, a.AgentRuntime.StreamAgent)

	mux.HandleFunc("/ai/agent/run", func(w http.ResponseWriter, r *http.Request) {
		setAiCORSHeaders(w, r)
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		agentHandler.ServeHTTP(w, r)
	})

	mux.HandleFunc("/v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		setAiCORSHeaders(w, r)
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method != "POST" {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		a.EditorAi.ProxyChatCompletions(w, r)
	})

	mux.HandleFunc("/ai/generate", func(w http.ResponseWriter, r *http.Request) {
		setAiCORSHeaders(w, r)
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method != "POST" {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}

		var input editorai.EditorAiGenerateInput
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			http.Error(w, "Invalid request body", http.StatusBadRequest)
			return
		}

		if _, err := a.requireAuthenticatedUserID(); err != nil {
			http.Error(w, err.Error(), http.StatusUnauthorized)
			return
		}
		if err := a.EditorAi.GenerateImageStream(input, w); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	})

	// 编辑器内单图改图：**不落会话**。
	//
	// 与 /ai/generate 的区别只有一条 —— 那条路强制要有 conversationId 并往里写两条消息，
	// 于是编辑器里每改一张图，AI 对话列表就多出一段用户从没开过的对话。改图是「对这张
	// 素材做一次操作」，不该留下对话痕迹，所以这里单独开一条只返回 Photo 的路。
	//
	// 同步返回（不是 SSE）：前端要的是「一张弄好的图」，中间那两句「正在生成」交给
	// 本地状态提示就够了，没必要为此上一个流。
	mux.HandleFunc("/ai/edit-image", func(w http.ResponseWriter, r *http.Request) {
		setAiCORSHeaders(w, r)
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method != "POST" {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}

		var input editorai.EditorImageEditInput
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			http.Error(w, "Invalid request body", http.StatusBadRequest)
			return
		}
		if _, err := a.requireAuthenticatedUserID(); err != nil {
			http.Error(w, err.Error(), http.StatusUnauthorized)
			return
		}

		result, err := a.EditorAi.EditImage(input, nil)
		if err != nil {
			// 未配置图像模型这类「配置问题」与真正的失败分开：前端据此决定是
			// 引导用户去设置，还是提示重试。
			status := http.StatusInternalServerError
			msg := err.Error()
			if strings.Contains(msg, "未配置默认图像模型") || strings.Contains(msg, "模型源") {
				status = http.StatusServiceUnavailable
			}
			http.Error(w, msg, status)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(result); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	})

	mux.HandleFunc("/ai/persist-input-images", func(w http.ResponseWriter, r *http.Request) {
		setAiCORSHeaders(w, r)
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method != "POST" {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if _, err := a.requireAuthenticatedUserID(); err != nil {
			http.Error(w, err.Error(), http.StatusUnauthorized)
			return
		}

		var input struct {
			ConversationID string   `json:"conversationId"`
			Images         []string `json:"images"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<20)).Decode(&input); err != nil {
			http.Error(w, "Invalid request body", http.StatusBadRequest)
			return
		}
		images, err := a.EditorAi.PersistInputImages(input.Images, input.ConversationID)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(struct {
			Images []string `json:"images"`
		}{Images: images}); err != nil {
			log.Printf("写入 AI 图片持久化响应失败: %v", err)
		}
	})

	mux.HandleFunc("/ai/input-image/", func(w http.ResponseWriter, r *http.Request) {
		setAiCORSHeaders(w, r)
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method != "GET" {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if _, err := a.requireAuthenticatedUserID(); err != nil {
			http.Error(w, err.Error(), http.StatusUnauthorized)
			return
		}

		filename := strings.TrimPrefix(r.URL.Path, "/ai/input-image/")
		data, mimeType, err := a.EditorAi.ReadPersistedInputImage(filename)
		if err != nil {
			http.Error(w, err.Error(), http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", mimeType)
		w.Header().Set("Cache-Control", "private, max-age=86400")
		_, _ = w.Write(data)
	})

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Printf("启动 AI HTTP 服务失败: %v", err)
		return
	}
	port := listener.Addr().(*net.TCPAddr).Port
	a.EditorAi.SetHTTPPort(port)
	log.Printf("AI HTTP 服务已启动: http://127.0.0.1:%d", port)

	go func() {
		if err := http.Serve(listener, mux); err != nil && err != http.ErrServerClosed {
			log.Printf("AI HTTP 服务异常退出: %v", err)
		}
	}()
}

// ServiceShutdown 取代 v2 的 OnShutdown 回调。v3 的生命周期方法不带 ctx。
//
// Wails 会在退出链路的**主线程**上同步调用这里（application.cleanup → shutdownServices），
// 并且要等它返回才销毁窗口。本项目清理项很重，所以正常退出改由 beginAppQuit 先在后台跑
// 一遍 shutdownHeavy，再让 Wails 真正 Quit；等 Wails 调到这里时重活已完成，直接返回。
// 若后台那遍还在跑（某项卡住或超时兜底），TryLock 失败也立即返回 —— 绝不把主线程堵在这里。
func (a *App) ServiceShutdown() error {
	a.stopPlatformCapture()
	if !appShutdownMu.TryLock() {
		return nil
	}
	defer appShutdownMu.Unlock()
	if appShutdownDone {
		return nil
	}
	a.shutdownHeavy()
	appShutdownDone = true
	return nil
}

// shutdownHeavy 是真正要花时间的退出清理，运行在后台 goroutine（见 app_close.go 的
// beginAppQuit）。调用方必须持有 appShutdownMu，保证它只跑一遍。
func (a *App) shutdownHeavy() {
	a.stopPlatformCapture()
	a.stopBrowserBridge()
	if a.automation != nil {
		a.automation.close()
	}
	// 四条 MCP 桥各自独立于 automation 开关：只要起来了就要在退出时关掉监听并删掉
	// 自己那份描述符，否则残留的描述符会把下一条手工配置的 stdio 会话引到死端口上。
	if a.zineMCP != nil {
		a.zineMCP.close()
	}
	if a.desktopMCP != nil {
		a.desktopMCP.close()
	}
	if a.editorMCP != nil {
		a.editorMCP.close()
	}
	if a.extensionsMCP != nil {
		a.extensionsMCP.close()
	}
	if a.cloudSyncCancel != nil {
		a.cloudSyncCancel()
	}
	if a.Upload != nil {
		a.Upload.CleanupClipboardUploads()
	}
	if a.AgentRuntime != nil {
		a.AgentRuntime.Close()
	}
	if a.AgentExtensions != nil {
		a.AgentExtensions.StopAll()
	}
	if a.StoragePlugins != nil {
		a.StoragePlugins.StopAll()
	}
	if a.LocalLibrary != nil {
		_ = a.LocalLibrary.Close()
	}
	db.CloseLocalAI()
	db.CloseLocalDrafts()
	db.CloseLocalZine()
	db.CloseLocalDesignCanvas()
}

func (a *App) CheckForUpdates(currentVersion string, force bool) (*core.UpdateInfo, error) {
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	return a.Updater.Check(ctx, currentVersion, force)
}

// StartUpdateDownload 启动后台下载并立即返回。下载在 Go 侧独立 goroutine 跑，
// 「关于」页切走、整页重载（Electron 主进程那条 RPC 请求即便超时断开）都不会中断它；
// 进度由 app-update:progress 事件推送，终态用 GetUpdateDownloadState 读取。
func (a *App) StartUpdateDownload() error {
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	return a.Updater.StartDownload(ctx, func(progress core.UpdateDownloadProgress) {
		a.emitEvent("app-update:progress", progress)
	})
}

// GetUpdateDownloadState 返回后台下载任务快照：界面重新进入「关于」时恢复进度与
// 「已下载」，不会因为上一次调用早已结束而误以为没有任务。
func (a *App) GetUpdateDownloadState() core.UpdateDownloadState {
	return a.Updater.DownloadState()
}

func (a *App) OpenDownloadedUpdate() error {
	shouldQuit, err := a.Updater.OpenDownloaded()
	if err != nil {
		return err
	}
	if shouldQuit {
		// 与「退出程序」走同一条退出链路：藏窗口、后台重清理、再真正 Quit。
		// 不要在这条 RPC 里同步 a.wails.Quit()，否则会和确认退出一样把主线程堵住。
		a.ConfirmAppQuit()
	}
	return nil
}

// ─── Auth ────────────────────────────────────────────

func (a *App) Login(serverURL, username, password string, rememberLogin bool) (*official.LoginResult, error) {
	result, err := a.Auth.Login(serverURL, username, password, rememberLogin)
	if err != nil {
		a.Logger.Error(core.LogCategoryAuth, "login_failed", "登录失败", err.Error())
		return nil, err
	}
	a.Proxy.SetServer(result.Server)
	a.Proxy.SetToken(result.Token)
	// 登录成功后即加密持久化站点会话，使重启后无需重新登录。
	a.persistSiteToken(result.Token)
	a.setAuthenticatedUser(result.User.ID)
	a.syncAllStorageSourcesToCloud()
	go a.syncLocalLibraryCloudInBackground()
	if a.Upload != nil {
		go a.Upload.RetryPendingRegistrations(context.Background())
	}
	a.Logger.Info(core.LogCategoryAuth, "login_success", "登录成功", "用户: "+username+", 服务器: "+serverURL)
	return result, nil
}

func (a *App) SetAuth(serverURL, token string) (*official.UserInfo, error) {
	endpoint, err := official.ParseLoginEndpoint(serverURL)
	if err != nil {
		return nil, err
	}
	// 前端刷新后会乐观渲染页面并与本调用并行发起业务请求。先挂起代理
	// 请求，token 写入后自动放行，避免首屏请求因缺少认证头而失败。
	a.Proxy.BeginAuthRestore()
	defer a.Proxy.EndAuthRestore()
	a.Proxy.SetServer(endpoint.BaseURL)
	a.Proxy.SetToken(token)
	a.Auth.SetProxy(a.Proxy)
	user, err := a.Auth.GetCurrentUser()
	if err != nil {
		a.Proxy.SetToken("")
		a.setAuthenticatedUser("")
		// 校验失败说明持久化的会话凭据已失效，一并清除，避免下次启动再次用它恢复。
		a.clearSiteToken()
		a.Logger.Warn(core.LogCategoryAuth, "restore_auth_failed", "恢复登录态失败", err.Error())
		return nil, err
	}

	a.setAuthenticatedUser(user.ID)
	// 站点会话已通过 /auth/me 校验，加密持久化后可在重启时恢复（无需勾选"记住登录"，
	// 与迁移前 localStorage 里 token 的存活语义保持一致）。
	a.persistSiteToken(token)
	// 存储源镜像是 best-effort 同步，不能阻塞登录恢复——否则刷新时每个
	// 源的网络往返都会叠加进启动 Loading 时长。
	go a.syncAllStorageSourcesToCloud()
	go a.syncLocalLibraryCloudInBackground()
	if a.Upload != nil {
		go a.Upload.RetryPendingRegistrations(context.Background())
	}
	return user, nil
}

func (a *App) ClearAuth() {
	a.Proxy.SetToken("")
	a.setAuthenticatedUser("")
	// 登出路径必须同时清掉加密持久化的站点会话，否则下次启动会把它恢复回来。
	a.clearSiteToken()
}

// DisconnectSite 清除 web 站点的本地会话，恢复"未连接站点"状态。
//
// 清除范围：代理里的内存 token、前端登录态，以及加密持久化的站点会话 token。
// 连接地址与"记住登录"保存的凭据一律保留：断开连接是回退到本地模式，不是登出
// 账号，重新连接时仍需沿用上次的服务器地址与账号密码。要彻底清除凭据请在设置页
// 关闭"记住登录"，或修改设置页的站点连接地址。
func (a *App) DisconnectSite() error {
	a.Proxy.SetToken("")
	a.setAuthenticatedUser("")
	a.clearSiteToken()
	a.Logger.Info(core.LogCategoryAuth, "site_disconnected", "已断开站点连接", "")
	return nil
}

// ─── Official Account（官方账号） ─────────────────────

// OfficialLogin 登录官方账号。rememberLogin=true 时加密持久化 token，
// 否则仅本次会话有效（前端持有，重启后需重新登录）。
func (a *App) OfficialLogin(baseURL, username, password string, rememberLogin bool) (*official.OfficialAuthResult, error) {
	result, err := a.OfficialAuth.Login(baseURL, username, password)
	if err != nil {
		a.Logger.Warn(core.LogCategoryAuth, "official_login_failed", "官方账号登录失败", err.Error())
		return nil, err
	}
	if err := a.saveOfficialSession(baseURL, result, password, rememberLogin); err != nil {
		return nil, err
	}
	a.Logger.Info(core.LogCategoryAuth, "official_login_success", "官方账号登录成功", "用户: "+result.User.Username)
	return result, nil
}

// OfficialRegister 注册官方账号，官方站注册成功即返回 token（视为已登录）。
func (a *App) OfficialRegister(baseURL, username, password string) (*official.OfficialAuthResult, error) {
	result, err := a.OfficialAuth.Register(baseURL, username, password)
	if err != nil {
		a.Logger.Warn(core.LogCategoryAuth, "official_register_failed", "官方账号注册失败", err.Error())
		return nil, err
	}
	if err := a.saveOfficialSession(baseURL, result, password, true); err != nil {
		return nil, err
	}
	a.Logger.Info(core.LogCategoryAuth, "official_register_success", "官方账号注册成功", "用户: "+result.User.Username)
	return result, nil
}

// saveOfficialSession 落库一次成功的官方登录：服务器地址、会话 token，以及
// 「记住登录」时的账号密码。
//
// 账号密码与 token 同一口径：勾了「记住登录」才写盘（一律 AES-256-GCM 加密），
// 没勾则把上次留下的凭据一并清掉 —— 退出登录不走这里，所以它不会顺手清凭据
// （见 clearOfficialSession）。
func (a *App) saveOfficialSession(baseURL string, result *official.OfficialAuthResult, password string, rememberLogin bool) error {
	a.officialMu.Lock()
	defer a.officialMu.Unlock()
	if strings.TrimSpace(baseURL) == "" {
		baseURL = a.cfg.Official.BaseURL
	}
	server, err := official.NormalizeOfficialBaseURL(baseURL)
	if err != nil {
		return err
	}
	a.cfg.Official.BaseURL = server
	if rememberLogin {
		encrypted, err := config.EncryptPassword(result.Token)
		if err != nil {
			return fmt.Errorf("加密官方登录凭证失败: %w", err)
		}
		a.cfg.Official.RememberLogin = true
		a.cfg.Official.Token = encrypted
		a.cfg.Official.SavedUsername = result.User.Username
		if password != "" {
			encryptedPassword, err := config.EncryptPassword(password)
			if err != nil {
				return fmt.Errorf("加密官方账号密码失败: %w", err)
			}
			a.cfg.Official.SavedPassword = encryptedPassword
		}
	} else {
		a.cfg.Official.RememberLogin = false
		a.cfg.Official.Token = ""
		a.cfg.Official.SavedUsername = ""
		a.cfg.Official.SavedPassword = ""
	}
	// 无论是否记住登录，本次会话都留一份内存副本：remember_login=false 时
	// token 不落盘，没有它前端就取不到 MO云 的会话。
	a.officialTokenMem = strings.TrimSpace(result.Token)
	a.cfg.Save("")
	return nil
}

// GetOfficialAuthState 返回官方账号登录状态。有存储 token 时调 /auth/me 校验：
// 有效→logged_in；401→清除并要求重登；网络等服务异常→凭本地缓存放行，不因断网卡死启动。
//
// 同时回传「记住登录」保存的账号密码，供登录表单回填 —— 退出登录只清 token、
// 不动凭据，凭据正是从这里回到表单的（与站点侧的 GetApiConfig 同一口径）。
func (a *App) GetOfficialAuthState() map[string]interface{} {
	a.officialMu.RLock()
	officialCfg := a.cfg.Official
	a.officialMu.RUnlock()
	baseURL := officialCfg.BaseURL
	state := map[string]interface{}{
		"logged_in":      false,
		"base_url":       baseURL,
		"username":       "",
		"remember_login": officialCfg.RememberLogin,
		"saved_username": officialCfg.SavedUsername,
		"saved_password": decryptOfficialPassword(officialCfg.SavedPassword),
	}
	if officialCfg.Token == "" {
		return state
	}
	token, err := config.DecryptPassword(officialCfg.Token)
	if err != nil {
		a.clearOfficialSession()
		return state
	}
	user, err := a.OfficialAuth.ValidateToken(baseURL, token)
	if err != nil {
		if errors.Is(err, official.ErrOfficialTokenInvalid) {
			a.clearOfficialSession()
			a.Logger.Warn(core.LogCategoryAuth, "official_session_expired", "官方登录已过期", err.Error())
			return state
		}
		state["logged_in"] = true
		state["username"] = officialCfg.SavedUsername
		return state
	}
	state["logged_in"] = true
	state["username"] = user.Username
	return state
}

// OfficialLogout 结束官方账号会话（退出登录）。
//
// 只清 token，不动「记住登录」保存的账号密码：退出登录是结束当前会话，不是
// 「忘掉这个账号」，重新登录时登录表单要能回填，否则每次退出都得重敲一遍
// （与站点侧的 DisconnectSite 同一口径）。要真正清除凭据，在登录时不勾「记住登录」。
func (a *App) OfficialLogout() error {
	a.clearOfficialSession()
	return nil
}

func (a *App) clearOfficialSession() {
	a.officialMu.Lock()
	defer a.officialMu.Unlock()
	a.cfg.Official.Token = ""
	a.officialTokenMem = ""
	a.cfg.Save("")
}

// savedOfficialPassword 解密「记住登录」保存的账号密码；没保存或解密失败时返回空串。
func decryptOfficialPassword(stored string) string {
	if stored == "" {
		return ""
	}
	password, err := config.DecryptPassword(stored)
	if err != nil {
		return ""
	}
	return password
}

// ─── Cloud Service（自部署站点 / MO云 切换） ──────────────

// GetOfficialSession 返回 MO云 调用所需的官方会话（服务器地址与解密后的 token）。
// 与 GetSiteSession 同构：官方 token 平时只以密文存在配置里（cfg.Official.Token），
// 前端按需取回内存使用，不再写入 WebView 的 localStorage / sessionStorage。
func (a *App) GetOfficialSession() map[string]interface{} {
	snapshot := a.officialCloudSession()
	a.officialMu.RLock()
	username := a.cfg.Official.SavedUsername
	a.officialMu.RUnlock()
	return map[string]interface{}{
		"base_url": snapshot.BaseURL, "token": snapshot.Token,
		"username": username, "logged_in": snapshot.Token != "",
		"cloud_scope": official.OfficialCloudScope(snapshot.BaseURL, snapshot.Token),
	}
}

func (a *App) currentOfficialToken() string { return a.officialCloudSession().Token }

// siteCloudConnected 自部署站点云端是否已连接（与前端 AuthContext.isAuthenticated 同口径）：
// 代理内存里有站点 token，或持久化 token 能解开且非空。
//
// 双连接并存后，需要二选一后端的少数 Go 绑定（微信公众号 / 素材）按「站点在线就优先站点，
// 否则回落 MO云」分流，不再读 config.Cloud.Service（该字段只为兼容旧配置保留）。
func (a *App) siteCloudConnected() bool {
	if strings.TrimSpace(a.Proxy.Token()) != "" {
		return true
	}
	if strings.TrimSpace(a.cfg.API.Token) == "" {
		return false
	}
	decrypted, err := config.DecryptPassword(a.cfg.API.Token)
	return err == nil && strings.TrimSpace(decrypted) != ""
}

// GetCloudService 返回云端入口当前使用的云服务（self = 自部署站点，mo = MO云）。
//
// Deprecated: 两朵云现在可同时连接，前端不再通过它做互斥切换；保留仅为兼容旧绑定。
func (a *App) GetCloudService() string {
	return config.NormalizeCloudService(a.cfg.Cloud.Service)
}

// SetCloudService 切换云端入口使用的云服务，返回生效后的取值。
//
// 使用 MO云 的前提是先登录官方账号：没有官方会话时拒绝切换并返回
// ErrCloudServiceLoginRequired（前端据此弹出官方登录表单），
// 这样「停在 MO云 却取不到官方 token」的状态在数据层就不存在。
func (a *App) SetCloudService(service string) (string, error) {
	next := config.NormalizeCloudService(service)
	if next == config.CloudServiceMO && a.currentOfficialToken() == "" {
		return config.NormalizeCloudService(a.cfg.Cloud.Service), official.ErrCloudServiceLoginRequired
	}
	if next == config.NormalizeCloudService(a.cfg.Cloud.Service) {
		return next, nil
	}
	a.cfg.Cloud.Service = next
	if err := a.cfg.Save(""); err != nil {
		a.Logger.Warn(core.LogCategoryAuth, "cloud_service_save_failed", "云服务切换保存失败", err.Error())
		return config.NormalizeCloudService(a.cfg.Cloud.Service), err
	}
	a.Logger.Info(core.LogCategoryAuth, "cloud_service_changed", "云服务已切换", "当前: "+next)
	return next, nil
}

// ─── Site Session（站点会话来持久化） ─────────────────
// ─── Site Session（站点会话持久化） ─────────────────
// persistSiteToken 把站点会话 JWT 加密后写进配置的 API 段（与 Official.Token 同构），
// 使已登录的站点会话在应用重启后仍可恢复。token 只以密文落盘，不再明文进入 WebView。
func (a *App) persistSiteToken(token string) {
	token = strings.TrimSpace(token)
	if token == "" {
		a.clearSiteToken()
		return
	}
	if existing, err := config.DecryptPassword(a.cfg.API.Token); err == nil && existing == token {
		// 同一个会话（例如每次启动 SetAuth 恢复）无需重写配置文件。
		return
	}
	encrypted, err := config.EncryptPassword(token)
	if err != nil {
		a.Logger.Warn(core.LogCategoryAuth, "site_session_persist_failed", "站点会话持久化失败", err.Error())
		return
	}
	a.cfg.API.Token = encrypted
	if err := a.cfg.Save(""); err != nil {
		a.Logger.Warn(core.LogCategoryAuth, "site_session_persist_failed", "站点会话持久化失败", err.Error())
	}
}

// clearSiteToken 清除持久化的站点会话 token（断开站点、登出、恢复校验失败）。
func (a *App) clearSiteToken() {
	if a.cfg.API.Token == "" {
		return
	}
	a.cfg.API.Token = ""
	if err := a.cfg.Save(""); err != nil {
		a.Logger.Warn(core.LogCategoryAuth, "site_session_clear_failed", "清除站点会话失败", err.Error())
	}
}

// restoreSiteSession 启动时把加密持久化的站点会话恢复到代理，使重启后
// （含前端 SetAuth 校验完成之前）需要认证的请求也能带上 token。
func (a *App) restoreSiteSession() {
	if strings.TrimSpace(a.cfg.API.BaseURL) == "" {
		// 未配置站点（本地模式）时没有可恢复的 web 会话。
		return
	}
	token, err := config.DecryptPassword(a.cfg.API.Token)
	if err != nil {
		// 机器指纹变化等导致无法解密时丢弃旧会话，避免每次启动都失败。
		a.clearSiteToken()
		return
	}
	if strings.TrimSpace(token) == "" {
		return
	}
	a.Proxy.SetServer(a.cfg.API.BaseURL)
	a.Proxy.SetToken(token)
}

// GetSiteSession 返回可恢复的站点会话（服务器地址与解密后的 token）。
// 站点 token 只在 Go 侧以密文持久化（cfg.API.Token），前端按需通过本方法把
// 它取回内存使用，不再写入 WebView 的 localStorage。
func (a *App) GetSiteSession() map[string]interface{} {
	session := map[string]interface{}{
		"login_url":      a.cfg.API.LoginURL,
		"base_url":       a.cfg.API.BaseURL,
		"remember_login": a.cfg.API.RememberLogin,
		"token":          "",
	}
	token := ""
	if strings.TrimSpace(a.cfg.API.Token) != "" {
		if decrypted, err := config.DecryptPassword(a.cfg.API.Token); err != nil {
			a.clearSiteToken()
		} else {
			token = strings.TrimSpace(decrypted)
		}
	}
	// 会话刚建立（或持久化失败）时代理里已有内存 token，作为兜底来源。
	if token == "" {
		token = strings.TrimSpace(a.Proxy.Token())
	}
	session["token"] = token
	return session
}

func (a *App) setAuthenticatedUser(userID string) {
	a.authMu.Lock()
	a.authenticatedUserID = strings.TrimSpace(userID)
	a.authMu.Unlock()
}

func (a *App) requireAuthenticatedUserID() (string, error) {
	a.authMu.RLock()
	userID := a.authenticatedUserID
	a.authMu.RUnlock()
	if userID == "" {
		return "", errors.New("未登录或登录状态已失效")
	}
	return userID, nil
}

func (a *App) GetApiConfig() map[string]interface{} {
	// 解密密码
	decryptedPassword := ""
	if a.cfg.API.RememberLogin && a.cfg.API.SavedPassword != "" {
		if pwd, err := config.DecryptPassword(a.cfg.API.SavedPassword); err == nil {
			decryptedPassword = pwd
		}
	}

	return map[string]interface{}{
		"base_url":       a.cfg.API.BaseURL,
		"login_url":      a.cfg.API.LoginURL,
		"remember_login": a.cfg.API.RememberLogin,
		"saved_username": a.cfg.API.SavedUsername,
		"saved_password": decryptedPassword,
	}
}

// GetSetupState returns the persisted first-run API setup state. Secrets are
// intentionally omitted from this response.
func (a *App) GetSetupState() map[string]interface{} {
	return map[string]interface{}{
		"completed": a.cfg.UI.SetupCompleted,
		"api": map[string]interface{}{
			"base_url":            a.cfg.API.BaseURL,
			"login_url":           a.cfg.API.LoginURL,
			"password_configured": a.cfg.API.SavedPassword != "",
			"remember_login":      a.cfg.API.RememberLogin,
			"saved_username":      a.cfg.API.SavedUsername,
		},
	}
}

// CompleteSetup persists the first-run API and optional cloud login settings.
// The payload remains a map so older clients may submit their legacy database
// field without affecting the API-only cloud data path.
func (a *App) CompleteSetup(data map[string]interface{}) error {
	api, _ := data["api"].(map[string]interface{})

	if value, ok := api["login_url"].(string); ok {
		loginURL := strings.TrimRight(strings.TrimSpace(value), "/")
		endpoint, err := official.ParseLoginEndpoint(loginURL)
		if err != nil {
			return err
		}
		a.cfg.API.LoginURL = endpoint.LoginURL
		a.cfg.API.BaseURL = endpoint.BaseURL
	}
	if value, ok := api["remember_login"].(bool); ok {
		a.cfg.API.RememberLogin = value
	}
	if value, ok := api["saved_username"].(string); ok {
		a.cfg.API.SavedUsername = strings.TrimSpace(value)
	}
	if value, ok := api["password"].(string); ok {
		if !a.cfg.API.RememberLogin {
			a.cfg.API.SavedPassword = ""
		} else if value != "" {
			encrypted, err := config.EncryptPassword(value)
			if err != nil {
				return err
			}
			a.cfg.API.SavedPassword = encrypted
		}
	}

	a.cfg.UI.SetupCompleted = true
	if err := a.cfg.Save(""); err != nil {
		return err
	}
	return nil
}

// FetchURLMetadata fetches a URL, parses the HTML, and extracts
// title, description, and avatar (favicon / og:image).
func (a *App) FetchURLMetadata(rawURL string) (*FetchURLMetadataResult, error) {
	client := &http.Client{Timeout: 10 * time.Second}
	req, err := http.NewRequest("GET", rawURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MoGallery/1.0)")
	req.Header.Set("Accept", "text/html,application/xhtml+xml")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch url: %w", err)
	}
	defer resp.Body.Close()

	// Limit body to 512KB to avoid abuse
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return nil, fmt.Errorf("read body: %w", err)
	}

	result := &FetchURLMetadataResult{}
	doc, err := html.Parse(strings.NewReader(string(body)))
	if err != nil {
		return nil, fmt.Errorf("parse html: %w", err)
	}

	// Walk the DOM to extract title, meta tags, and favicon
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.DataAtom {
			case atom.Title:
				if n.FirstChild != nil && result.Title == "" {
					result.Title = strings.TrimSpace(n.FirstChild.Data)
				}
			case atom.Link:
				var rel, href string
				for _, attr := range n.Attr {
					if attr.Key == "rel" {
						rel = attr.Val
					}
					if attr.Key == "href" {
						href = attr.Val
					}
				}
				if (rel == "icon" || rel == "shortcut icon") && href != "" {
					// 站点图标：链接卡单独要一份（Icon 是真图标，Image 才是封面大图），
					// 同时保持 Avatar「先到先得」的老语义。
					if result.Icon == "" {
						result.Icon = resolveURL(rawURL, href)
					}
					if result.Avatar == "" {
						result.Avatar = resolveURL(rawURL, href)
					}
				}
			case atom.Meta:
				var name, property, content string
				for _, attr := range n.Attr {
					switch attr.Key {
					case "name":
						name = attr.Val
					case "property":
						property = attr.Val
					case "content":
						content = attr.Val
					}
				}
				content = strings.TrimSpace(content)
				switch {
				case strings.EqualFold(name, "description") && content != "" && result.Description == "":
					result.Description = content
				case strings.EqualFold(name, "application-name") && content != "" && result.SiteName == "":
					result.SiteName = content
				case strings.EqualFold(property, "og:title") && content != "" && result.Title == "":
					result.Title = content
				case strings.EqualFold(property, "og:description") && content != "" && result.Description == "":
					result.Description = content
				case strings.EqualFold(property, "og:site_name") && content != "" && result.SiteName == "":
					result.SiteName = content
				case strings.EqualFold(property, "og:image") && content != "":
					// Image 是链接卡的封面，Avatar 是历史字段，两者各自记录但不互相覆盖。
					if result.Image == "" {
						result.Image = resolveURL(rawURL, content)
					}
					if result.Avatar == "" {
						result.Avatar = resolveURL(rawURL, content)
					}
				case (strings.EqualFold(property, "twitter:image") || strings.EqualFold(name, "twitter:image")) && content != "" && result.Image == "":
					result.Image = resolveURL(rawURL, content)
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)

	// Trim long strings
	if len(result.Title) > 200 {
		result.Title = result.Title[:200]
	}
	if len(result.Description) > 500 {
		result.Description = result.Description[:500]
	}
	if len(result.SiteName) > 100 {
		result.SiteName = result.SiteName[:100]
	}

	return result, nil
}

// FetchURLContentResult 是一个网页的正文，以及顺带抽到的元信息。
//
// 与 FetchURLMetadataResult 分开：那个只服务链接卡的排版（需要图标和封面图），
// 这个服务「读文章」——正文才是主体，元信息只是给模型补上下文、给界面填默认值。
type FetchURLContentResult struct {
	URL         string `json:"url"`
	Title       string `json:"title"`
	SiteName    string `json:"siteName"`
	Description string `json:"description"`
	PublishedAt string `json:"publishedAt"`
	Content     string `json:"content"`
	Truncated   bool   `json:"truncated"`
	// Images 是正文配图候选（og:image 封面排在最前），交给模型挑封面与配图。
	Images []aitools.URLImage `json:"images,omitempty"`
}

// FetchURLContent 抓一个链接并抽出可读正文。
//
// 运营工作台「热点雷达」的手动添加入口用它：用户粘一条已经看到的文章链接，
// 先把正文取回来，再交给本机模型压成一条素材（标题/摘要/平台/时间）。抓取
// 放在 Go 侧而不是前端 fetch，是因为跨域、GBK 编码、超时与体积上限这些事
// 在浏览器里都不能干净地解决。
func (a *App) FetchURLContent(rawURL string) (*FetchURLContentResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	content, err := aitools.FetchURLContent(ctx, rawURL)
	if err != nil {
		return nil, err
	}
	return &FetchURLContentResult{
		URL:         content.URL,
		Title:       content.Title,
		SiteName:    content.SiteName,
		Description: content.Description,
		PublishedAt: content.PublishedAt,
		Content:     content.Content,
		Truncated:   content.Truncated,
		Images:      content.Images,
	}, nil
}

// resolveURL resolves a relative URL against a base URL.
func resolveURL(base, href string) string {
	if strings.HasPrefix(href, "http://") || strings.HasPrefix(href, "https://") {
		return href
	}
	if strings.HasPrefix(href, "//") {
		// Protocol-relative URL
		parsed, err := url.Parse(base)
		if err != nil {
			return href
		}
		return parsed.Scheme + ":" + href
	}
	baseURL, err := url.Parse(base)
	if err != nil {
		return href
	}
	resolved, err := baseURL.Parse(href)
	if err != nil {
		return href
	}
	return resolved.String()
}

// ─── Comments ────────────────────────────────────────

func (a *App) GetComments(params content.ListCommentsParams) (*core.PaginatedResponse[content.CommentDTO], error) {
	return a.Comment.List(params)
}
func (a *App) UpdateCommentStatus(id string, status string) error {
	return a.Comment.UpdateStatus(id, status)
}
func (a *App) DeleteComment(id string) error { return a.Comment.Delete(id) }

// ─── Upload ──────────────────────────────────────────

func (a *App) PrepareUpload(filePaths []string) ([]media.PreparedFile, error) {
	return a.Upload.PrepareUpload(filePaths)
}

func (a *App) PrepareClipboardUpload(fileNames, dataURLs []string) ([]media.PreparedFile, error) {
	return a.Upload.PrepareClipboardUpload(fileNames, dataURLs)
}

func localAssetIDs(ids []string) []local_library.AssetID {
	assetIDs := make([]local_library.AssetID, len(ids))
	for index, id := range ids {
		assetIDs[index] = local_library.AssetID(id)
	}
	return assetIDs
}

func (a *App) PrepareLocalAssetUpload(ids []string) ([]media.PreparedFile, error) {
	var prepared []media.PreparedFile
	err := a.LocalLibrary.WithOriginalPaths(localAssetIDs(ids), func(paths []string) error {
		var prepareErr error
		prepared, prepareErr = a.Upload.PrepareUpload(paths)
		return prepareErr
	})
	if err != nil {
		return nil, err
	}
	for index := range prepared {
		prepared[index].AssetID = ids[index]
	}
	return prepared, nil
}

func (a *App) setLocalAssetCloudLink(id string, photo *media.PhotoDTO) error {
	if photo == nil || photo.ID == "" {
		return errors.New("云端照片详情不完整")
	}
	change := local_library.CloudPhotoChange{
		ID: photo.ID, Path: photo.Path, ThumbPath: photo.ThumbPath,
		StorageSourceID: photo.StorageSourceID, StoragePluginID: photo.StoragePluginID,
		StorageURLType: photo.StorageURLType, UpdatedAt: photo.UpdatedAt,
	}
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		err = a.LocalLibrary.SetAssetCloudLink(local_library.AssetID(id), photo.ID)
		if err == nil {
			projectionErr := a.LocalLibrary.ApplyCloudPhotoChanges([]local_library.CloudPhotoChange{change}, "", false)
			if projectionErr != nil {
				// The identity link is already durable; leave it marked uploaded and
				// let the periodic cloud sync repair projection metadata.
				err = nil
			}
		}
		if err == nil {
			return nil
		}
		time.Sleep(time.Duration(attempt+1) * 50 * time.Millisecond)
	}
	return err
}

// UploadLocalAsset 上传一张本地资源库资产。originalPath 是这张图的原始文件路径（上传队列一直带着它）：
// assetId 只在「某个已打开的库」里才有意义，而队列项可能在库被关闭、或换成别的库之后才真正执行。
// 所以这里先用文件路径反查这张图所属的资源库并打开，而不是直接以 NO_ACTIVE_LIBRARY 失败——
// 也就是「只要这张图确实在某个 emulsion 资源库里，就该能上传」。路径为空或不属于任何资源库时，
// 仍回落到原来的会话要求（错误文案由前端格式化成可读提示）。
func (a *App) UploadLocalAsset(id string, originalPath string, settings media.UploadSettings, hash string, exifData *image.ExifData) (*media.UploadResult, error) {
	if root, ok := local_library.LibraryRootForFile(originalPath); ok && !strings.EqualFold(a.LocalLibrary.CurrentRoot(), root) {
		if _, openErr := a.LocalLibrary.Open(root); openErr != nil {
			return nil, openErr
		}
	}
	var result *media.UploadResult
	err := a.LocalLibrary.WithOriginalPaths([]local_library.AssetID{local_library.AssetID(id)}, func(paths []string) error {
		var uploadErr error
		result, uploadErr = a.Upload.UploadFile(paths[0], settings, hash, exifData)
		return uploadErr
	})
	if err != nil {
		return nil, err
	}
	if result != nil && result.Success {
		a.Logger.Info(core.LogCategoryUpload, "upload_success", "上传成功: "+filepath.Base(result.FilePath), "")
		if result.Photo == nil || result.Photo.ID == "" {
			linkErr := errors.New("云端上传成功，但服务端未返回可关联的照片 ID")
			a.Logger.Error(core.LogCategoryUpload, "local_cloud_link_failed", "云端上传成功，但本地关联写回失败", linkErr.Error())
			return result, linkErr
		}
		if linkErr := a.setLocalAssetCloudLink(id, result.Photo); linkErr != nil {
			a.Logger.Error(core.LogCategoryUpload, "local_cloud_link_failed", "云端上传成功，但本地关联写回失败", linkErr.Error())
			return result, fmt.Errorf("云端上传成功，但本地关联写回失败: %w", linkErr)
		}
	} else if result != nil && result.IsDuplicate && result.Existing != nil && result.Existing.ID != "" {
		if a.Photo == nil {
			return result, errors.New("云端照片已存在，但云端服务尚未就绪，无法写回本地关联")
		}
		existingPhoto, getErr := a.Photo.GetByID(result.Existing.ID)
		if getErr != nil {
			a.Logger.Error(core.LogCategoryUpload, "local_cloud_link_failed", "云端照片已存在，但读取云端详情失败", getErr.Error())
			return result, fmt.Errorf("云端照片已存在，但读取云端详情失败: %w", getErr)
		}
		if existingPhoto == nil || existingPhoto.ID == "" {
			return result, errors.New("云端照片已存在，但服务端未返回可关联的照片详情")
		}
		if linkErr := a.setLocalAssetCloudLink(id, existingPhoto); linkErr != nil {
			a.Logger.Error(core.LogCategoryUpload, "local_cloud_link_failed", "云端照片已存在，但本地关联写回失败", linkErr.Error())
			return result, fmt.Errorf("云端照片已存在，但本地关联写回失败: %w", linkErr)
		}
	}
	return result, nil
}

func (a *App) CheckDuplicates(hashes []string) (*media.DuplicateCheckResult, error) {
	return a.Upload.CheckDuplicates(hashes)
}
func (a *App) UploadFile(filePath string, settings media.UploadSettings, hash string, exifData *image.ExifData) (*media.UploadResult, error) {
	result, err := a.Upload.UploadFile(filePath, settings, hash, exifData)
	if err != nil {
		a.Logger.Error(core.LogCategoryUpload, "upload_failed", "上传失败: "+filepath.Base(filePath), err.Error())
	} else if result != nil && result.Success {
		a.Logger.Info(core.LogCategoryUpload, "upload_success", "上传成功: "+filepath.Base(filePath), "")
	}
	return result, err
}

// ─── File Dialog ─────────────────────────────────────

// isDialogCancelled 判断错误是否只是「用户关掉了对话框」。Wails 的 Common Item
// Dialog 把取消当作错误返回（内部 cfd.ErrorCancelled，文本 "cancelled by user"），
// 但对调用方来说「取消」不是失败：前端把 error 当作「原生对话框不可用」而回退到
// <input type=file>，于是用户关掉一次原生窗口就会再弹一个网页版选择框。
// cfd 在 wails 的 internal/ 下无法引用其哨兵值，只能按文案判断（cancel/cancelled）。
func isDialogCancelled(err error) bool {
	if err == nil {
		return false
	}
	return strings.Contains(strings.ToLower(err.Error()), "cancel")
}

// SelectFiles 打开原生「选择照片」对话框。Wails 绑定调用是并发的，连点会让
// 每次调用都开一个系统对话框（叠在窗口外面，选完还会各自回一批文件），
// 因此用 TryLock 串行化：已有对话框在前台时，多出来的调用直接返回空结果
// （不返回 error —— 前端把 error 当作「原生对话框不可用」而回退到 <input>）。
// 用户取消同样按「没选文件」返回，理由同上。
func (a *App) SelectFiles() ([]string, error) {
	if !a.fileDialogMu.TryLock() {
		return []string{}, nil
	}
	defer a.fileDialogMu.Unlock()
	files, err := a.openFileDialog(&application.OpenFileDialogOptions{
		Title:                   "选择照片",
		CanChooseFiles:          true,
		AllowsMultipleSelection: true,
		Filters: []application.FileFilter{
			{DisplayName: "图片文件 (*.jpg;*.jpeg;*.png;*.webp;*.avif;*.tiff;*.tif)", Pattern: "*.jpg;*.jpeg;*.png;*.webp;*.avif;*.tiff;*.tif"},
		},
	}).PromptForMultipleSelection()
	if isDialogCancelled(err) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	if files == nil {
		return []string{}, nil
	}
	return files, nil
}

func (a *App) SelectFolder() (string, error) {
	return a.openFileDialog(&application.OpenFileDialogOptions{
		Title:                "选择文件夹",
		CanChooseDirectories: true,
		CanChooseFiles:       false,
	}).PromptForSingleSelection()
}

// GetFileThumbnail 读取本地文件并返回 base64 data URL（用于缩略图预览）
func (a *App) GetFileThumbnail(filePath string) (string, error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return "", err
	}
	ext := strings.ToLower(filepath.Ext(filePath))
	mime := map[string]string{
		".jpg": "image/jpeg", ".jpeg": "image/jpeg",
		".png": "image/png", ".webp": "image/webp",
		".avif": "image/avif", ".tiff": "image/tiff", ".tif": "image/tiff",
		".bmp": "image/bmp", ".gif": "image/gif",
	}[ext]
	if mime == "" {
		mime = "application/octet-stream"
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

// ─── Settings ────────────────────────────────────────

func (a *App) GetSettings() (map[string]string, error) {
	settings, err := a.Settings.GetSettings()
	if err != nil {
		return nil, err
	}
	settings["official_site_url"] = a.officialCloudSession().BaseURL
	return settings, nil
}
func (a *App) UpdateSettings(data map[string]string) (map[string]string, error) {
	remote := make(map[string]string, len(data))
	for key, value := range data {
		remote[key] = value
	}
	if value, ok := remote["official_site_url"]; ok {
		value = strings.TrimRight(strings.TrimSpace(value), "/")
		if value == "" {
			value = config.DefaultOfficialBaseURL
		}
		if _, err := url.ParseRequestURI(value); err != nil {
			return nil, errors.New("官方站地址无效")
		}
		a.officialMu.Lock()
		if value != a.cfg.Official.BaseURL {
			// A credential is bound to its original server, never to a settings URL.
			a.cfg.Official.Token = ""
			a.officialTokenMem = ""
			a.cfg.Official.SavedPassword = ""
		}
		a.cfg.Official.BaseURL = value
		saveErr := a.cfg.Save("")
		a.officialMu.Unlock()
		delete(remote, "official_site_url")
		if saveErr != nil {
			return nil, saveErr
		}
	}
	result, err := a.Settings.UpdateSettings(remote)
	if result == nil {
		result = map[string]string{}
	}
	result["official_site_url"] = a.officialCloudSession().BaseURL
	return result, err
}

// ─── Linux DO OAuth ───────────────────────────────────

func (a *App) IsLinuxDoEnabled() (bool, error) {
	return a.Auth.IsLinuxDoEnabled()
}
func (a *App) GetLinuxDoBinding() (*official.LinuxDoBindingDTO, error) {
	return a.Auth.GetLinuxDoBinding()
}
func (a *App) GetLinuxDoAuthUrl() (*official.LinuxDoAuthUrlDTO, error) {
	return a.Auth.GetLinuxDoAuthUrl()
}
func (a *App) UnbindLinuxDoAccount() error {
	return a.Auth.UnbindLinuxDoAccount()
}

// ─── 微信公众号绑定（凭据由服务端持有）────────────────────
//
// 自部署站点：凭据是站点级，在站点后台「系统设置 → 账号」录入，由站点服务端校验并加密落库；
// MO 云：凭据按官方账号 per-user 存在官网，桌面端用官方会话 token 代为调用。
// 两处都不在桌面端保存凭据，桌面端只做状态展示、跳转后台与解绑。

func (a *App) GetWeChatBinding() (*official.WeChatBindingDTO, error) {
	if !a.siteCloudConnected() {
		session := a.officialCloudSession()
		return a.WeChatOfficial.GetBinding(session.BaseURL, session.Token)
	}
	return a.WeChat.GetBinding()
}

func (a *App) UnbindWeChatAccount() (*official.WeChatBindingDTO, error) {
	if !a.siteCloudConnected() {
		session := a.officialCloudSession()
		return a.WeChatOfficial.Unbind(session.BaseURL, session.Token)
	}
	return a.WeChat.Unbind()
}

// ─── 微信公众号素材管理（AppSecret 始终只在服务端）──────
//
// 与绑定完全一致的分流：MO 云走官方会话 token，自部署站点走站点代理。
// 桌面端不下发凭据、不直连微信（白名单要求）；取内容返回原始字节，
// 缩略图在桌面端转成 data URL 交给前端。

// weChatMaterialThumbMaxBytes 缩略图 base64 前的字节上限：超过它不往 Wails 桥
// 上塞大字符串，由前端降级为类型图标。
const weChatMaterialThumbMaxBytes = 3 * 1024 * 1024

// weChatMaterialFileFilters 按素材类型给出本地文件选择器的过滤器
func weChatMaterialFileFilters(materialType string) []application.FileFilter {
	switch strings.ToLower(strings.TrimSpace(materialType)) {
	case "voice":
		return []application.FileFilter{
			{DisplayName: "语音素材 (*.amr;*.mp3)", Pattern: "*.amr;*.mp3"},
			{DisplayName: "所有文件 (*.*)", Pattern: "*.*"},
		}
	case "video":
		return []application.FileFilter{
			{DisplayName: "视频素材 (*.mp4)", Pattern: "*.mp4"},
			{DisplayName: "所有文件 (*.*)", Pattern: "*.*"},
		}
	default:
		return []application.FileFilter{
			{DisplayName: "图片素材 (*.bmp;*.png;*.jpg;*.jpeg;*.gif)", Pattern: "*.bmp;*.png;*.jpg;*.jpeg;*.gif"},
			{DisplayName: "所有文件 (*.*)", Pattern: "*.*"},
		}
	}
}

// weChatMaterialContent 按当前云服务取素材原始字节与 Content-Type
func (a *App) weChatMaterialContent(mediaID, kind, materialType string) ([]byte, string, error) {
	if !a.siteCloudConnected() {
		session := a.officialCloudSession()
		return a.WeChatMaterialsMO.GetContent(session.BaseURL, session.Token, mediaID, kind, materialType)
	}
	return a.WeChatMaterials.GetContent(mediaID, kind, materialType)
}

// GetWeChatMaterials 拉取永久 / 临时素材列表（分页）
func (a *App) GetWeChatMaterials(kind string, materialType string, offset int, count int) (*official.WeChatMaterialPage, error) {
	if !a.siteCloudConnected() {
		session := a.officialCloudSession()
		return a.WeChatMaterialsMO.ListMaterials(session.BaseURL, session.Token, kind, materialType, offset, count)
	}
	return a.WeChatMaterials.ListMaterials(kind, materialType, offset, count)
}

// GetWeChatMaterialCapability 能力自检（微信业务错误原样下发，供 UI 展示 errcode）
func (a *App) GetWeChatMaterialCapability() (*official.WeChatMaterialCapability, error) {
	if !a.siteCloudConnected() {
		session := a.officialCloudSession()
		return a.WeChatMaterialsMO.GetCapability(session.BaseURL, session.Token)
	}
	return a.WeChatMaterials.GetCapability()
}

// UploadWeChatMaterial 弹本地文件对话框选文件并上传；用户取消返回 (nil, nil)
func (a *App) UploadWeChatMaterial(kind string, materialType string) (*official.WeChatMaterialItem, error) {
	filePath, err := a.openFileDialog(&application.OpenFileDialogOptions{
		Title:          "选择要上传的公众号素材",
		CanChooseFiles: true,
		Filters:        weChatMaterialFileFilters(materialType),
	}).PromptForSingleSelection()
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(filePath) == "" {
		return nil, nil
	}
	if !a.siteCloudConnected() {
		session := a.officialCloudSession()
		return a.WeChatMaterialsMO.UploadMaterial(session.BaseURL, session.Token, kind, materialType, "", "", filePath)
	}
	return a.WeChatMaterials.UploadMaterial(kind, materialType, "", "", filePath)
}

// DeleteWeChatMaterial 删除素材（临时素材只从服务端索引移除）
func (a *App) DeleteWeChatMaterial(mediaID string, kind string) error {
	if !a.siteCloudConnected() {
		session := a.officialCloudSession()
		return a.WeChatMaterialsMO.DeleteMaterial(session.BaseURL, session.Token, mediaID, kind)
	}
	return a.WeChatMaterials.DeleteMaterial(mediaID, kind)
}

// GetWeChatMaterialThumb 取图片素材内容并转成 data URL；非图片、空内容或超过
// 3MB 一律返回 ""，由前端降级为类型图标。
func (a *App) GetWeChatMaterialThumb(mediaID string, kind string, materialType string) (string, error) {
	if !strings.EqualFold(strings.TrimSpace(materialType), "image") {
		return "", nil
	}
	body, contentType, err := a.weChatMaterialContent(mediaID, kind, materialType)
	if err != nil {
		return "", err
	}
	if len(body) == 0 || len(body) > weChatMaterialThumbMaxBytes {
		return "", nil
	}
	mimeType := strings.ToLower(strings.TrimSpace(strings.SplitN(contentType, ";", 2)[0]))
	// 微信下载素材时可能完全不返回 Content-Type（实测永久图片只有 Content-Disposition /
	// Content-Length），服务端也可能只透传出通用类型，所以响应头不可信：拿不到 image/*
	// 就按字节做一次 MIME 探测（前 512 字节足够），仍然不是图片才降级成类型图标。
	if !strings.HasPrefix(mimeType, "image/") {
		mimeType = strings.ToLower(strings.TrimSpace(strings.SplitN(http.DetectContentType(body), ";", 2)[0]))
	}
	if !strings.HasPrefix(mimeType, "image/") {
		return "", nil
	}
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(body), nil
}

// weChatMaterialSuggestedName 把调用方给的名称收敛为一个安全的文件名
// （服务端返回的名字一律当名称而非路径处理）。
func weChatMaterialSuggestedName(suggestedName, mediaID, materialType string) string {
	raw := strings.TrimSpace(strings.ReplaceAll(suggestedName, "\\", "/"))
	name := filepath.Base(raw)
	name = strings.Trim(strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(":*?<>|\"", r) {
			return '_'
		}
		return r
	}, name), " .")
	if name == "" || name == "." || name == "/" {
		name = "wechat-" + strings.TrimSpace(mediaID)
	}
	if name == "wechat-" || name == "" {
		name = "wechat-material"
	}
	if filepath.Ext(name) == "" {
		switch strings.ToLower(strings.TrimSpace(materialType)) {
		case "image":
			name += ".jpg"
		case "voice":
			name += ".mp3"
		case "video":
			name += ".mp4"
		}
	}
	return name
}

// SaveWeChatMaterial 弹保存对话框并把素材写入本地；用户取消返回 ("", nil)
func (a *App) SaveWeChatMaterial(mediaID string, kind string, materialType string, suggestedName string) (string, error) {
	destination, err := a.saveFileDialog(&application.SaveFileDialogOptions{
		Title:    "保存公众号素材",
		Filename: weChatMaterialSuggestedName(suggestedName, mediaID, materialType),
	}).PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(destination) == "" {
		return "", nil
	}
	body, _, err := a.weChatMaterialContent(mediaID, kind, materialType)
	if err != nil {
		return "", err
	}
	if len(body) == 0 {
		return "", errors.New("素材内容为空")
	}
	if err := os.WriteFile(destination, body, 0o644); err != nil {
		return "", fmt.Errorf("保存素材失败: %w", err)
	}
	return destination, nil
}

// ─── Editor AI ────────────────────────────────────────

func (a *App) GetAiHttpPort() int {
	return a.EditorAi.GetHTTPPort()
}

// GetAgentToken 返回 `/ai/agent/run` 的 capability token。旧名字
// GetDshAgentToken 已随 DSH 下线移除，绑定名直接换掉，渲染层同步更新。
func (a *App) GetAgentToken() string {
	return a.agentToken
}

// DetectExternalAgents 扫描本机已安装的外部 CLI Agent（Claude Code / Codex /
// opencode），供设置页一键添加。只返回候选，不写入配置。
func (a *App) DetectExternalAgents() []agent_runtime.ExternalAgentCandidate {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return a.AgentRuntime.DetectExternalAgents(ctx)
}

// ListExternalModels 返回某个外部 CLI Agent 预设当前可选的模型清单，供设置页
// 填充模型下拉框。来源是 CLI 自己的列表子命令或它配置的网关，只读、不落库。
func (a *App) ListExternalModels(kind string, executable string, executableArgs []string) (agent_runtime.ExternalAgentModelList, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return a.AgentRuntime.ListExternalModels(ctx, kind, executable, executableArgs)
}

func (a *App) GetAiConfig() config.AIConfig {
	return a.cfg.AI.NormalizedCopy()
}

func (a *App) UpdateAiConfig(data config.AIConfig) error {
	data.Normalize()
	a.cfg.AI = data
	return a.cfg.Save("")
}

// SearchWeb 用「系统设置 · AI · 网络搜索」里配置的通道联网检索一次。
// 编辑器 AI 的内建工具与外部 CLI 的 desktop MCP 都走这一个入口，因此这里返回的
// 已经是整理好、可以直接读给模型听的几条结果。
func (a *App) SearchWeb(query string) (aitools.WebSearchResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return aitools.SearchWeb(ctx, a.cfg.AI.Search, query, 0)
}

// Decide 用官方账号的会话向官网问一次判断（桌面端不接触供应商凭据）。
//
// 决策是与「再问一次对话模型」不同的事：它返回可校准的概率，AI 可以据此决定
// 是直接采信还是补一次检索。失败时不阻断对话——调用方（前端工具）会把错误转成
// 一句可读的话，让 AI 用自己的判断继续，并显式说明这次结论未经决策服务校验。
func (a *App) Decide(input aitools.DecisionInput) (*aitools.DecisionResult, error) {
	session := a.officialCloudSession()
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Second)
	defer cancel()
	return a.OfficialDecision.Decide(ctx, session, input)
}

// CollectSignal 用官方账号的会话向官网要一次热点采集结果。
//
// 「运营」菜单的第一步。桌面端不直连内容情报服务，也不持有服务级 Key——
// 与 Decide 同一条链路：桌面端 → 官网 → 微服务。
func (a *App) CollectSignal(input ops.SignalInput) (*ops.SignalResult, error) {
	session := a.officialCloudSession()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Second)
	defer cancel()
	return a.OfficialSignal.Collect(ctx, session, input)
}

// SaveOpsRun 把一次运营任务（采集 + 分析）写进本地 editor-ai.db。
//
// 放在本地而不是官网的 PostgreSQL：这些是个人选题素材，属于「本机的工作草稿」，
// 跟账号数据不是一类东西，也没必要为了它给官网加一套表和接口。
func (a *App) SaveOpsRun(input ops.OpsRunInput) (ops.OpsRunDTO, error) {
	return ops.SaveOpsRun(db.AiDB, input)
}

// ListOpsRuns 列出本机的历史运营任务（新的在前，只带摘要）。
func (a *App) ListOpsRuns(limit int) ([]ops.OpsRunSummary, error) {
	return ops.ListOpsRuns(db.AiDB, limit)
}

// GetOpsRun 读回一次运营任务的完整内容（含全部条目）。
func (a *App) GetOpsRun(id string) (ops.OpsRunDTO, error) {
	return ops.GetOpsRun(db.AiDB, id)
}

// DeleteOpsRun 删掉一次运营任务及其全部条目。
func (a *App) DeleteOpsRun(id string) error {
	return ops.DeleteOpsRun(db.AiDB, id)
}

// SaveOpsBrief 只更新蒸馏产出的选题简报，不动已有的采集与分析结果。
func (a *App) SaveOpsBrief(id string, brief map[string]any, model string) (ops.OpsRunDTO, error) {
	return ops.SaveOpsBrief(db.AiDB, id, brief, model)
}

// LoadOpsDraft 读回「还没归档的那批现场」：采了一批还没点分析、或者手动加了一条
// 还没分析。没有草稿时返回 nil（前端据此干净开局），不当作错误。
//
// 存 SQLite 而不是 localStorage：这批素材是用户真实的采集结果，量级能到 20 条 ×
// 每条几千字，本来就该待在数据库里；浏览器存储既受配额限制，也不会跟着备份走。
func (a *App) LoadOpsDraft() (*ops.OpsDraftDTO, error) {
	return ops.LoadOpsDraft(db.AiDB)
}

// SaveOpsDraft 覆盖写入当前这份现场。传 id 表示在原来那条草稿上改。
func (a *App) SaveOpsDraft(input ops.OpsDraftInput) (ops.OpsDraftDTO, error) {
	return ops.SaveOpsDraft(db.AiDB, input)
}

// ClearOpsDraft 删掉当前这份现场。只删草稿行，已归档的历史任务不受影响。
func (a *App) ClearOpsDraft() error {
	return ops.ClearOpsDraft(db.AiDB)
}

// ListOpsPlans 读回内容日历上的排期（按日期升序）。from / to 为空表示不限。
func (a *App) ListOpsPlans(from string, to string) ([]ops.OpsPlanDTO, error) {
	return ops.ListOpsPlans(db.AiDB, from, to)
}

// SaveOpsPlan 新建或更新一条排期（id 为空即新建）。
func (a *App) SaveOpsPlan(input ops.OpsPlanInput) (ops.OpsPlanDTO, error) {
	return ops.SaveOpsPlan(db.AiDB, input)
}

// DeleteOpsPlan 删掉一条排期。
func (a *App) DeleteOpsPlan(id string) error {
	return ops.DeleteOpsPlan(db.AiDB, id)
}

// GetPersonalProfile 读回本机的个人画像（没有记录时返回空画像，不报错）。
func (a *App) GetPersonalProfile() (ops.PersonalProfileDTO, error) {
	return ops.GetPersonalProfile(db.AiDB)
}

// SavePersonalProfile 覆盖保存个人画像（单行 upsert）。
func (a *App) SavePersonalProfile(input ops.PersonalProfileInput) (ops.PersonalProfileDTO, error) {
	return ops.SavePersonalProfile(db.AiDB, input)
}

// GetModelCatalog 返回 models.dev 模型目录概览（模型源列表 + 缓存新鲜度状态）。
// 目录不可用时返回空列表与状态说明，由设置页提示手动填写，不作为错误上抛。
func (a *App) GetModelCatalog() editorai.ModelCatalogDTO {
	return a.ModelCatalog.GetCatalog(a.ctx)
}

// RefreshModelCatalog 强制刷新模型目录（忽略 TTL）。
func (a *App) RefreshModelCatalog() editorai.ModelCatalogDTO {
	return a.ModelCatalog.RefreshCatalog(a.ctx)
}

// LookupModelSpecs 按『可选 provider 提示 + 模型名列表』批量返回模型规格，
// 供设置页自动填入模型能力与上下文窗口（用户仍可手动覆盖）。
func (a *App) LookupModelSpecs(input editorai.ModelCatalogBatchLookupInput) editorai.ModelCatalogBatchLookupResult {
	return a.ModelCatalog.LookupModelSpecs(a.ctx, input)
}

// Local AI conversations live in the desktop profile's SQLite database and
// must remain available when the app is used without a cloud login.
const localEditorAiUserID = "desktop-local"

func (a *App) GetEditorAiConversations(scopeId string) ([]editorai.EditorAiConversationDTO, error) {
	return a.EditorAi.ListConversations(localEditorAiUserID, scopeId)
}
func (a *App) GetEditorAiConversationPage(scopeId string, offset int, limit int) (*editorai.EditorAiConversationPageDTO, error) {
	return a.EditorAi.ListConversationPage(localEditorAiUserID, scopeId, offset, limit)
}

// GetAiUsageOverview 汇总本地 AI 用量：token 消耗、生图张数，以及按日 / 按模型 /
// 按场景 / 按对话的分布。days <= 0 表示全部历史，供系统设置 → AI → 用量统计 整页使用。
//
// 这是全端唯一的跨会话聚合入口：对话页状态行只算当前这一场对话，历史总消耗只能在这里看。
// 统计直接读 editor-ai.db 中消息自身的 metadata，不另存用量表。
func (a *App) GetAiUsageOverview(days int) (*editorai.AiUsageOverview, error) {
	return a.EditorAi.GetUsageOverview(days)
}

// GetEditorAiWorkspaceConversationPage 按工作区归属分页取对话。AI 对话页的左栏里
// 每个工作区各是一段列表、各自「加载更多」，所以要能只取一个工作区的那一段；
// workspace 传空串表示「未分组」那一组。
func (a *App) GetEditorAiWorkspaceConversationPage(scopeId string, workspace string, offset int, limit int) (*editorai.EditorAiConversationPageDTO, error) {
	return a.EditorAi.ListWorkspaceConversationPage(localEditorAiUserID, scopeId, workspace, offset, limit)
}

// GetEditorAiWorkspaceSummary 返回每个工作区下的对话数，供左栏分组标题与工作区信息卡使用。
func (a *App) GetEditorAiWorkspaceSummary(scopeId string) (*editorai.EditorAiWorkspaceSummaryDTO, error) {
	return a.EditorAi.ListWorkspaceSummary(localEditorAiUserID, scopeId)
}

// GetLocalLibraryRoot 返回当前本地资源库根目录；未打开（或没选过库）时是空串。
// AI 对话页的「资源库」工作区信息卡只要一个路径，走备份概览那种接口太重。
func (a *App) GetLocalLibraryRoot() string {
	if a.LocalLibrary == nil {
		return ""
	}
	return strings.TrimSpace(a.LocalLibrary.CurrentRoot())
}
func (a *App) CreateEditorAiConversation(input editorai.EditorAiConversationCreateInput) (*editorai.EditorAiConversationDTO, error) {
	return a.EditorAi.CreateConversation(localEditorAiUserID, input)
}
func (a *App) GetEditorAiConversation(conversationId string) (*editorai.EditorAiConversationWithMessagesDTO, error) {
	return a.EditorAi.GetConversation(localEditorAiUserID, conversationId)
}
func (a *App) GetEditorAiConversationMessagesPage(conversationId string, beforeCreatedAt string, beforeId string, limit int) (*editorai.EditorAiConversationWithMessagesDTO, error) {
	return a.EditorAi.GetConversationPage(localEditorAiUserID, conversationId, beforeCreatedAt, beforeId, limit)
}
func (a *App) UpdateEditorAiConversation(conversationId string, input editorai.EditorAiConversationUpdateInput) (*editorai.EditorAiConversationDTO, error) {
	return a.EditorAi.UpdateConversation(localEditorAiUserID, conversationId, input)
}
func (a *App) DeleteEditorAiConversation(conversationId string) error {
	return a.EditorAi.DeleteConversation(localEditorAiUserID, conversationId)
}
func (a *App) ClearEditorAiConversation(conversationId string) (*editorai.EditorAiConversationDTO, error) {
	return a.EditorAi.ClearConversation(localEditorAiUserID, conversationId)
}

// GetEditorAiConversationForks 列出从这条对话分叉出去的分支，按分叉点消息分组。
// 会话页用它在被分叉过的那条消息下方标一个「N 个分支」的角标。
func (a *App) GetEditorAiConversationForks(conversationId string) ([]editorai.EditorAiConversationForksDTO, error) {
	return a.EditorAi.ListConversationForks(localEditorAiUserID, conversationId)
}

// GetEditorAiConversationForkSource 返回这条对话的出处（从哪条对话的哪条消息分叉而来），
// 供会话头部的面包屑使用；原创对话返回的 SourceConversationId 为空。
func (a *App) GetEditorAiConversationForkSource(conversationId string) (*editorai.EditorAiConversationForkSourceDTO, error) {
	return a.EditorAi.GetConversationForkSource(localEditorAiUserID, conversationId)
}
func (a *App) AppendEditorAiMessage(input editorai.EditorAiMessageAppendInput) (*editorai.EditorAiMessageDTO, error) {
	return a.EditorAi.AppendMessage(localEditorAiUserID, input)
}

// DeleteEditorAiMessagesFrom 截断对话：删掉这条消息及其之后的全部消息，再让前端把改过的
// 那句话当成新的一轮发出去（会话里的「编辑并重发」）。返回删除条数。
func (a *App) DeleteEditorAiMessagesFrom(conversationId string, messageId string) (int, error) {
	return a.EditorAi.DeleteMessagesFrom(localEditorAiUserID, conversationId, messageId)
}
func (a *App) FinishEditorAiMessage(input editorai.EditorAiMessageFinishInput) (*editorai.EditorAiMessageDTO, error) {
	return a.EditorAi.FinishMessage(localEditorAiUserID, input)
}
func (a *App) UpdateEditorAiTaskState(input editorai.EditorAiTaskStateUpdateInput) (*editorai.EditorAiMessageDTO, error) {
	return a.EditorAi.UpdateTaskState(localEditorAiUserID, input)
}

// GetEditorAiLibraryItems 读一页「AI 资源库」素材（workspace / kind 传空串＝不筛）。
func (a *App) GetEditorAiLibraryItems(scopeId string, workspace string, kind string, offset int, limit int) ([]editorai.AiLibraryItemDTO, error) {
	return a.EditorAi.ListLibraryItems(localEditorAiUserID, scopeId, workspace, kind, offset, limit)
}

// AddEditorAiLibraryItem 手动收一条素材（AI 对话页选中文本后的「添加到 AI 资源库」）。
func (a *App) AddEditorAiLibraryItem(scopeId string, input editorai.AiLibraryItemCreateInput) (*editorai.AiLibraryItemDTO, error) {
	return a.EditorAi.CreateLibraryItem(localEditorAiUserID, scopeId, input)
}

func (a *App) DeleteEditorAiLibraryItem(id string) error {
	return a.EditorAi.DeleteLibraryItem(localEditorAiUserID, id)
}

func (a *App) RenameEditorAiLibraryItem(id string, title string) (string, error) {
	return a.EditorAi.RenameLibraryItem(localEditorAiUserID, id, title)
}

func (a *App) PinEditorAiLibraryItem(id string, pinned bool) (*editorai.AiLibraryItemDTO, error) {
	return a.EditorAi.PinLibraryItem(localEditorAiUserID, id, pinned)
}
func (a *App) GetStoryAiModels() (*editorai.StoryAiModelsResponseDTO, error) {
	return a.EditorAi.GetModels()
}
func (a *App) GetStoryAiProviderModels(providerID string) (*editorai.StoryAiModelsResponseDTO, error) {
	return a.EditorAi.GetProviderModels(providerID)
}
func (a *App) GetAiImageDataURL(messageId string) (string, error) {
	userID, err := a.requireAuthenticatedUserID()
	if err != nil {
		return "", err
	}
	return a.EditorAi.GetImageDataURL(userID, messageId)
}
func (a *App) SaveAiImageToAlbum(messageId string) (*media.PhotoDTO, error) {
	userID, err := a.requireAuthenticatedUserID()
	if err != nil {
		return nil, err
	}
	return a.EditorAi.SaveImageToAlbum(userID, messageId, a.Upload)
}
func (a *App) SaveMessageImageToAlbum(messageId string, imageURL string) (*media.PhotoDTO, error) {
	userID, err := a.requireAuthenticatedUserID()
	if err != nil {
		return nil, err
	}
	return a.EditorAi.SaveMessageImageToAlbum(userID, messageId, imageURL, a.Upload)
}

// SaveAiImageURLToAlbum 把一张「只有地址」的 AI 生图产物保存到当前站点的相册。
// 设计台的生图记录（以及局部重绘在客户端合成后的结果）只有 data URL，没有 messageId 可回查，
// 因此走这个 URL 版入口；与 SaveMessageImageToLocalLibrary 对称，字节同样不下发到渲染层。
func (a *App) SaveAiImageURLToAlbum(imageURL string, title string) (*media.PhotoDTO, error) {
	if _, err := a.requireAuthenticatedUserID(); err != nil {
		return nil, err
	}
	return a.EditorAi.SaveImageURLToAlbum(imageURL, title, a.Upload)
}

func suggestedAiImageExtension(imageURL string) string {
	if strings.HasPrefix(imageURL, "data:image/jpeg") {
		return ".jpg"
	}
	if strings.HasPrefix(imageURL, "data:image/webp") {
		return ".webp"
	}
	if strings.HasPrefix(imageURL, "data:image/gif") {
		return ".gif"
	}
	if strings.HasPrefix(imageURL, "data:image/avif") {
		return ".avif"
	}
	if strings.HasPrefix(imageURL, "data:image/png") {
		return ".png"
	}

	pathWithoutQuery := strings.SplitN(imageURL, "?", 2)[0]
	ext := strings.ToLower(filepath.Ext(pathWithoutQuery))
	switch ext {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif":
		return ext
	default:
		return ".png"
	}
}

func (a *App) DownloadMessageImageToLocal(imageURL string) (string, error) {
	defaultName := "ai-image-" + time.Now().Format("20060102-150405") + suggestedAiImageExtension(imageURL)
	filePath, err := a.saveFileDialog(&application.SaveFileDialogOptions{
		Title:    "????",
		Filename: defaultName,
		Filters: []application.FileFilter{
			{DisplayName: "???? (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.avif)", Pattern: "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.avif"},
		},
	}).PromptForSingleSelection()
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(filePath) == "" {
		return "", nil
	}
	if err := a.EditorAi.DownloadMessageImageToFile(imageURL, filePath); err != nil {
		return "", err
	}
	return filePath, nil
}

// CopyMessageImageToClipboard 把一张对话里的图片复制到系统剪贴板。
// 渲染层只传地址（data URL 或 http(s)），字节读写与剪贴板落盘都在 Go 侧完成，
// 这样 WebView2 的剪贴板权限策略不会影响到这条路径。
func (a *App) CopyMessageImageToClipboard(imageURL string) error {
	if strings.TrimSpace(imageURL) == "" {
		return fmt.Errorf("图片地址为空")
	}
	return a.EditorAi.CopyMessageImageToClipboard(imageURL)
}

func (a *App) SaveMessageImageToLocalLibrary(imageURL string, destination string) ([]local_library.ImportResult, error) {
	extension := suggestedAiImageExtension(imageURL)
	tempFile, err := os.CreateTemp("", "mo-gallery-ai-*"+extension)
	if err != nil {
		return nil, err
	}
	tempPath := tempFile.Name()
	if err := tempFile.Close(); err != nil {
		os.Remove(tempPath)
		return nil, err
	}
	defer os.Remove(tempPath)
	if err := a.EditorAi.DownloadMessageImageToFile(imageURL, tempPath); err != nil {
		return nil, err
	}
	return a.LocalLibrary.ImportFiles([]string{tempPath}, destination)
}

// DownloadCloudPhotoToLocalLibrary downloads the original image of a cloud photo
// into a local library. If libraryPath differs from the currently open session,
// the target library is opened first. The imported asset is then linked to the
// cloud photo and marked as uploaded. Progress is emitted via "download:progress"
// events so the renderer can show a download queue popup. taskID is the ID the
// renderer already created for its download queue entry; it is reused for every
// progress event so the renderer can match them. conflictPolicy decides what
// happens when the destination already has a file with the same name: "rename"
// (default) keeps both via auto-rename, "overwrite" replaces it, "skip" keeps
// the existing file and reports status "skipped".
func (a *App) DownloadCloudPhotoToLocalLibrary(taskID string, photoID string, destination string, libraryPath string, conflictPolicy string) ([]local_library.ImportResult, error) {
	if a.LocalLibrary == nil {
		return nil, errors.New("本地资源库未初始化")
	}
	if a.Photo == nil || !a.Proxy.IsReady() {
		return nil, errors.New("云端服务尚未就绪")
	}
	if strings.TrimSpace(taskID) == "" {
		taskID = photoID + "-" + time.Now().Format("20060102150405.000000000")
	}
	a.emitDownloadProgress(taskID, "fetching", 0, "", photoID, cloudPhotoTitle(nil), 0)
	photo, err := a.Photo.GetByID(photoID)
	if err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("获取云端照片失败: %w", err).Error(), photoID, "", 0)
		return nil, fmt.Errorf("获取云端照片失败: %w", err)
	}
	if photo.URL == "" {
		a.emitDownloadProgress(taskID, "failed", 0, "云端照片没有可下载的原图地址", photoID, cloudPhotoTitle(photo), 0)
		return nil, errors.New("云端照片没有可下载的原图地址")
	}
	// Resolve relative URL to absolute, using the proxy's base URL.
	downloadURL := media.ResolveUploadURL(a.Proxy.BaseURL(), photo.URL)
	// Derive the original file name from the photo's path or URL.
	originalFileName := cloudPhotoFileName(photo)
	fileSize := int64(0)
	if photo.Size != nil {
		fileSize = *photo.Size
	}
	// Download the original to a temp file.
	a.emitDownloadProgress(taskID, "downloading", 0, "", photoID, cloudPhotoTitle(photo), fileSize)
	extension := suggestedAiImageExtension(downloadURL)
	tempFile, err := os.CreateTemp("", "mo-gallery-cloud-*"+extension)
	if err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, err.Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return nil, err
	}
	tempPath := tempFile.Name()
	if err := tempFile.Close(); err != nil {
		os.Remove(tempPath)
		a.emitDownloadProgress(taskID, "failed", 0, err.Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return nil, err
	}
	defer os.Remove(tempPath)
	if err := downloadFileWithAuth(a.ctx, downloadURL, tempPath, a.Proxy, taskID, func(read int64, total int64) {
		if total > 0 {
			a.emitDownloadProgressBytes(taskID, "downloading", int(float64(read)/float64(total)*80), "", photoID, cloudPhotoTitle(photo), total, read, total)
		}
	}); err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("下载原图失败: %w", err).Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return nil, fmt.Errorf("下载原图失败: %w", err)
	}
	a.emitDownloadProgress(taskID, "importing", 85, "", photoID, cloudPhotoTitle(photo), fileSize)
	// Serialize the library-mutation section. Batch downloads start many
	// concurrent DownloadCloudPhotoToLocalLibrary calls; letting them all import,
	// cloud-link, and queue thumbnails at once (while the initial scan of a large
	// library is still walking the tree) can wedge the local library manager.
	a.localDownloadMu.Lock()
	defer a.localDownloadMu.Unlock()
	// Open the target library if it is not the current session.
	if libraryPath != "" {
		if snapshot, snapshotErr := a.LocalLibrary.Snapshot(); snapshotErr != nil || !strings.EqualFold(snapshot.RootPath, libraryPath) {
			if _, openErr := a.LocalLibrary.Open(libraryPath); openErr != nil {
				a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("打开目标资源库失败: %w", openErr).Error(), photoID, cloudPhotoTitle(photo), fileSize)
				return nil, fmt.Errorf("打开目标资源库失败: %w", openErr)
			}
		}
	}
	result, err := a.LocalLibrary.ImportDownloadedFile(tempPath, destination, originalFileName, conflictPolicy)
	results := []local_library.ImportResult{result}
	if err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, err.Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return results, err
	}
	if result.Status == "skipped" {
		a.emitDownloadProgress(taskID, "completed", 100, "", photoID, cloudPhotoTitle(photo), fileSize)
		return results, nil
	}
	// Link the imported asset to the cloud photo and update cloud projection.
	if result.AssetID != "" && result.Status != "failed" {
		_ = a.LocalLibrary.SetAssetCloudLink(local_library.AssetID(result.AssetID), photoID)
		if photo.Path != nil {
			changes := []local_library.CloudPhotoChange{{
				ID:              photoID,
				Path:            photo.Path,
				ThumbPath:       photo.ThumbPath,
				StorageSourceID: photo.StorageSourceID,
				StoragePluginID: photo.StoragePluginID,
				StorageURLType:  photo.StorageURLType,
				UpdatedAt:       photo.UpdatedAt,
			}}
			_ = a.LocalLibrary.ApplyCloudPhotoChanges(changes, "", true)
		}
	}
	a.emitDownloadProgress(taskID, "completed", 100, "", photoID, cloudPhotoTitle(photo), fileSize)
	return results, nil
}

// DownloadCloudPhotoToFolder downloads the original image of a cloud photo into
// an arbitrary local folder picked by the user via the system file manager.
// Unlike DownloadCloudPhotoToLocalLibrary it does not index the file into a
// local library; it is a plain file download. On a name collision the file is
// auto-renamed ("name (1).jpg") so existing files are never overwritten.
// Progress is emitted via "download:progress" events using taskID, and the
// absolute path of the saved file is returned on success.
func (a *App) DownloadCloudPhotoToFolder(taskID string, photoID string, targetDir string) (string, error) {
	if a.Photo == nil || !a.Proxy.IsReady() {
		return "", errors.New("云端服务尚未就绪")
	}
	if strings.TrimSpace(taskID) == "" {
		taskID = photoID + "-" + time.Now().Format("20060102150405.000000000")
	}
	targetDir = filepath.Clean(strings.TrimSpace(targetDir))
	if targetDir == "" || targetDir == "." {
		return "", errors.New("目标目录无效")
	}
	a.emitDownloadProgress(taskID, "fetching", 0, "", photoID, cloudPhotoTitle(nil), 0)
	photo, err := a.Photo.GetByID(photoID)
	if err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("获取云端照片失败: %w", err).Error(), photoID, "", 0)
		return "", fmt.Errorf("获取云端照片失败: %w", err)
	}
	if photo.URL == "" {
		a.emitDownloadProgress(taskID, "failed", 0, "云端照片没有可下载的原图地址", photoID, cloudPhotoTitle(photo), 0)
		return "", errors.New("云端照片没有可下载的原图地址")
	}
	downloadURL := media.ResolveUploadURL(a.Proxy.BaseURL(), photo.URL)
	originalFileName := cloudPhotoFileName(photo)
	fileSize := int64(0)
	if photo.Size != nil {
		fileSize = *photo.Size
	}
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("创建目标目录失败: %w", err).Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return "", fmt.Errorf("创建目标目录失败: %w", err)
	}
	extension := suggestedAiImageExtension(downloadURL)
	tempFile, err := os.CreateTemp(targetDir, ".mo-gallery-download-*"+extension)
	if err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("创建临时文件失败: %w", err).Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return "", fmt.Errorf("创建临时文件失败: %w", err)
	}
	tempPath := tempFile.Name()
	if err := tempFile.Close(); err != nil {
		os.Remove(tempPath)
		a.emitDownloadProgress(taskID, "failed", 0, err.Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return "", err
	}
	defer os.Remove(tempPath)
	a.emitDownloadProgress(taskID, "downloading", 0, "", photoID, cloudPhotoTitle(photo), fileSize)
	if err := downloadFileWithAuth(a.ctx, downloadURL, tempPath, a.Proxy, taskID, func(read int64, total int64) {
		if total > 0 {
			a.emitDownloadProgressBytes(taskID, "downloading", int(float64(read)/float64(total)*90), "", photoID, cloudPhotoTitle(photo), total, read, total)
		}
	}); err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("下载原图失败: %w", err).Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return "", fmt.Errorf("下载原图失败: %w", err)
	}
	destinationPath := filepath.Join(targetDir, originalFileName)
	if _, statErr := os.Stat(destinationPath); statErr == nil {
		destinationPath = nextAvailableDownloadPath(targetDir, originalFileName)
	}
	if err := os.Rename(tempPath, destinationPath); err != nil {
		a.emitDownloadProgress(taskID, "failed", 0, fmt.Errorf("保存文件失败: %w", err).Error(), photoID, cloudPhotoTitle(photo), fileSize)
		return "", fmt.Errorf("保存文件失败: %w", err)
	}
	a.emitDownloadProgress(taskID, "completed", 100, "", photoID, cloudPhotoTitle(photo), fileSize)
	return destinationPath, nil
}

// nextAvailableDownloadPath returns a file path in dir that does not collide
// with an existing file by appending " (n)" before the extension.
func nextAvailableDownloadPath(dir string, fileName string) string {
	ext := filepath.Ext(fileName)
	name := strings.TrimSuffix(fileName, ext)
	for i := 1; ; i++ {
		candidate := filepath.Join(dir, fmt.Sprintf("%s (%d)%s", name, i, ext))
		if _, err := os.Stat(candidate); os.IsNotExist(err) {
			return candidate
		}
	}
}

// CheckCloudDownloadConflict reports whether downloading the given cloud photo
// into the destination folder of the target library would collide with an
// existing file of the same name, so the renderer can ask how to resolve it.
func (a *App) CheckCloudDownloadConflict(photoID string, destination string, libraryPath string) (bool, error) {
	if a.LocalLibrary == nil {
		return false, errors.New("本地资源库未初始化")
	}
	if a.Photo == nil {
		return false, errors.New("云端服务尚未就绪")
	}
	photo, err := a.Photo.GetByID(photoID)
	if err != nil {
		return false, fmt.Errorf("获取云端照片失败: %w", err)
	}
	if libraryPath != "" {
		if snapshot, snapshotErr := a.LocalLibrary.Snapshot(); snapshotErr != nil || !strings.EqualFold(snapshot.RootPath, libraryPath) {
			if _, openErr := a.LocalLibrary.Open(libraryPath); openErr != nil {
				return false, fmt.Errorf("打开目标资源库失败: %w", openErr)
			}
		}
	}
	return a.LocalLibrary.CheckDownloadConflict(destination, cloudPhotoFileName(photo))
}

// CheckCloudDownloadConflictByFileName checks whether importing a file named
// fileName into the destination folder of the target library would collide
// with an existing file. Unlike CheckCloudDownloadConflict it does not fetch
// the cloud photo again — the renderer already holds the photo metadata from
// the list API and derives the file name itself, so this is a local-only
// (os.Stat) check and avoids a network round-trip.
func (a *App) CheckCloudDownloadConflictByFileName(fileName string, destination string, libraryPath string) (bool, error) {
	if a.LocalLibrary == nil {
		return false, errors.New("本地资源库未初始化")
	}
	if libraryPath != "" {
		if snapshot, snapshotErr := a.LocalLibrary.Snapshot(); snapshotErr != nil || !strings.EqualFold(snapshot.RootPath, libraryPath) {
			if _, openErr := a.LocalLibrary.Open(libraryPath); openErr != nil {
				return false, fmt.Errorf("打开目标资源库失败: %w", openErr)
			}
		}
	}
	return a.LocalLibrary.CheckDownloadConflict(destination, fileName)
}

// DownloadProgress reports the current download phase to the renderer so the
// download queue popup can show real-time progress and transfer speed.
type DownloadProgress struct {
	TaskID     string `json:"taskId"`
	Phase      string `json:"phase"` // "fetching" | "downloading" | "importing" | "completed" | "failed"
	Progress   int    `json:"progress"`
	Error      string `json:"error,omitempty"`
	PhotoID    string `json:"photoId"`
	FileName   string `json:"fileName"`
	FileSize   int64  `json:"fileSize"`
	Downloaded int64  `json:"downloaded,omitempty"`
	Total      int64  `json:"total,omitempty"`
}

func (a *App) emitDownloadProgress(taskID, phase string, progress int, errMsg, photoID, fileName string, fileSize int64) {
	a.emitDownloadProgressBytes(taskID, phase, progress, errMsg, photoID, fileName, fileSize, 0, 0)
}

func (a *App) emitDownloadProgressBytes(taskID, phase string, progress int, errMsg, photoID, fileName string, fileSize, downloaded, total int64) {
	if a.wails == nil || strings.TrimSpace(taskID) == "" {
		return
	}
	a.emitEvent("download:progress", DownloadProgress{
		TaskID:     taskID,
		Phase:      phase,
		Progress:   progress,
		Error:      errMsg,
		PhotoID:    photoID,
		FileName:   fileName,
		FileSize:   fileSize,
		Downloaded: downloaded,
		Total:      total,
	})
}

func cloudPhotoTitle(photo *media.PhotoDTO) string {
	if photo == nil {
		return ""
	}
	if photo.Title != "" {
		return photo.Title
	}
	return cloudPhotoFileName(photo)
}

// cloudPhotoFileName derives the original file name from the photo's storage
// path (preferred) or URL. Falls back to the photo title + extension.
func cloudPhotoFileName(photo *media.PhotoDTO) string {
	if photo.Path != nil {
		if name := filepath.Base(*photo.Path); name != "" && name != "." && name != "/" {
			return name
		}
	}
	urlPath := strings.SplitN(photo.URL, "?", 2)[0]
	urlPath = strings.SplitN(urlPath, "#", 2)[0]
	if name := filepath.Base(urlPath); name != "" && name != "." && name != "/" {
		if filepath.Ext(name) != "" {
			return name
		}
	}
	if photo.Title != "" {
		ext := suggestedAiImageExtension(photo.URL)
		return photo.Title + ext
	}
	return "photo" + suggestedAiImageExtension(photo.URL)
}

// downloadFileWithAuth downloads a file from the given URL. If the URL is on the
// proxy's base server, the auth token is attached. The onProgress callback is
// called with bytes read and total bytes (if known) as the download proceeds.
func downloadFileWithAuth(ctx context.Context, imageURL string, filePath string, proxy *core.ProxyClient, taskID string, onProgress func(read int64, total int64)) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, imageURL, nil)
	if err != nil {
		return err
	}
	baseURL := proxy.BaseURL()
	if baseURL != "" && strings.HasPrefix(imageURL, baseURL) {
		if token := proxy.Token(); token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
	}
	resp, err := (&http.Client{Timeout: 5 * time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	total := resp.ContentLength
	out, err := os.Create(filePath)
	if err != nil {
		return err
	}
	defer out.Close()
	buf := make([]byte, 32*1024)
	var read int64
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, writeErr := out.Write(buf[:n]); writeErr != nil {
				return writeErr
			}
			read += int64(n)
			if onProgress != nil {
				onProgress(read, total)
			}
		}
		if readErr != nil {
			if readErr == io.EOF {
				break
			}
			return readErr
		}
	}
	if total > 0 && read > 100*1024*1024 {
		return errors.New("原图超过 100MB 限制")
	}
	return nil
}

// ─── Overview ─────────────────────────────────────────

func (a *App) GetOverview() (*core.OverviewDTO, error) {
	if a.Proxy == nil || !a.Proxy.IsReady() {
		return nil, errors.New("登录状态未就绪，请稍后重试")
	}
	return a.Overview.GetOverview()
}

// GetOverviewYear 按指定年份拉取概览聚合（首页活动图的年份选择）。
func (a *App) GetOverviewYear(year int) (*core.OverviewDTO, error) {
	if a.Proxy == nil || !a.Proxy.IsReady() {
		return nil, errors.New("登录状态未就绪，请稍后重试")
	}
	return a.Overview.GetOverviewYear(year)
}

// ─── Inspiration feeds ──────────────────────────────

func (a *App) ListInspirationSubscriptions() []content.InspirationSubscription {
	if a.Inspiration == nil {
		return []content.InspirationSubscription{}
	}
	return a.Inspiration.ListSubscriptions()
}

func (a *App) SubscribeInspirationFeed(feedURL string) (*content.InspirationSubscription, error) {
	if a.Inspiration == nil {
		return nil, errors.New("灵感订阅服务未初始化")
	}
	return a.Inspiration.Subscribe(feedURL)
}

func (a *App) UnsubscribeInspirationFeed(id string) error {
	if a.Inspiration == nil {
		return errors.New("灵感订阅服务未初始化")
	}
	return a.Inspiration.Unsubscribe(id)
}

// RefreshInspirationFeeds 抓取全部订阅。force=false 时命中 15 分钟内的缓存直接
// 返回——切页签、重开窗口都会走这条路径，不该每次都打外网。
func (a *App) RefreshInspirationFeeds(force bool) ([]content.InspirationFeedItem, error) {
	if a.Inspiration == nil {
		return nil, errors.New("灵感订阅服务未初始化")
	}
	items, feedErr := a.Inspiration.Refresh(force)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	wechatItems, wechatErr := a.refreshWechatInspirationIfDue(ctx, force)
	if len(wechatItems) > 0 {
		if merged, err := a.Inspiration.MergeItems(wechatItems); err == nil {
			items = merged
		}
	}
	if wechatErr != nil {
		return items, wechatErr
	}
	if feedErr != nil && len(items) == 0 {
		return items, feedErr
	}
	return items, nil
}

// ListInspirationFeedItems 读本地缓存，不联网。断网时灵感页靠它出内容。
func (a *App) ListInspirationFeedItems() []content.InspirationFeedItem {
	if a.Inspiration == nil {
		return []content.InspirationFeedItem{}
	}
	return a.Inspiration.ListFeedItems()
}

func (a *App) MarkInspirationFeedItemRead(id string, read bool) error {
	if a.Inspiration == nil {
		return errors.New("灵感订阅服务未初始化")
	}
	return a.Inspiration.MarkFeedItemRead(id, read)
}

func (a *App) SetInspirationFeedItemBookmark(id string, bookmarked bool) error {
	if a.Inspiration == nil {
		return errors.New("灵感订阅服务未初始化")
	}
	return a.Inspiration.SetFeedItemBookmark(id, bookmarked)
}

// ─── Ops accounts ───────────────────────────────────
//
// 运营的社媒平台账号清单（公众号 / 小红书 / 微博 …）。与系统设置里的站点连接、第三方
// 登录绑定是两套东西：那边管凭据与站点身份，这边管「这篇内容要发到哪几个号」。

func (a *App) ListOpsPlatforms() []ops.OpsPlatformDescriptor {
	if a.OpsAccounts == nil {
		return []ops.OpsPlatformDescriptor{}
	}
	return a.OpsAccounts.ListPlatforms()
}

func (a *App) ListOpsAccounts() []ops.OpsPlatformAccount {
	if a.OpsAccounts == nil {
		return []ops.OpsPlatformAccount{}
	}
	return a.OpsAccounts.List()
}

func (a *App) SaveOpsAccount(input ops.OpsPlatformAccount) (*ops.OpsPlatformAccount, error) {
	if a.OpsAccounts == nil {
		return nil, errors.New("运营账号服务未初始化")
	}
	saved, err := a.OpsAccounts.Save(input)
	if err == nil {
		a.emitEvent("ops:accounts-changed", nil)
	}
	return saved, err
}

func (a *App) DeleteOpsAccount(id string) error {
	if a.OpsAccounts == nil {
		return errors.New("运营账号服务未初始化")
	}
	if err := a.OpsAccounts.Delete(id); err != nil {
		return err
	}
	a.emitEvent("ops:accounts-changed", nil)
	return nil
}

// BeginOpsAccountAuth 发起一次本机回环授权（当前只有 X 的 PKCE 通道）。
// 返回的 AuthURL 交给前端用系统浏览器打开；前端随后轮询 GetOpsAccountAuthStatus。
func (a *App) BeginOpsAccountAuth(platform string, clientID string) (*ops.OpsAuthStart, error) {
	if a.OpsAccounts == nil {
		return nil, errors.New("运营账号服务未初始化")
	}
	return a.OpsAccounts.BeginAuth(platform, clientID)
}

func (a *App) GetOpsAccountAuthStatus(state string) ops.OpsAuthStatus {
	if a.OpsAccounts == nil {
		return ops.OpsAuthStatus{State: state, Status: "failed", Message: "运营账号服务未初始化"}
	}
	return a.OpsAccounts.GetAuthStatus(state)
}

// GetOpsAccountRedirectURI 是本机回环回调地址。界面要把它原样显示出来——用户得先
// 在平台开发者后台登记这一条，授权才回得来。
func (a *App) GetOpsAccountRedirectURI() string {
	return ops.OpsAuthRedirectURI
}

// VerifyOpsAccountProfile 探测主页是否可达（best-effort，返回页面标题辅助确认）。
func (a *App) VerifyOpsAccountProfile(profileURL string) ops.OpsProfileProbe {
	if a.OpsAccounts == nil {
		return ops.OpsProfileProbe{Error: "运营账号服务未初始化"}
	}
	return a.OpsAccounts.VerifyProfile(profileURL)
}

// ─── Logger ──────────────────────────────────────────

func (a *App) GetLogConfig() map[string]interface{} {
	return map[string]interface{}{
		"enabled":     a.cfg.Log.Enabled,
		"max_entries": a.cfg.Log.MaxEntries,
	}
}

func (a *App) UpdateLogConfig(data map[string]interface{}) error {
	if v, ok := data["enabled"].(bool); ok {
		a.cfg.Log.Enabled = v
		a.Logger.SetEnabled(v)
	}
	if v, ok := data["max_entries"].(float64); ok {
		a.cfg.Log.MaxEntries = int(v)
		a.Logger.SetMaxEntries(int(v))
	}
	return a.cfg.Save("")
}

func (a *App) GetLogs(categories []string, level string, limit int) []core.LogEntry {
	return a.Logger.GetLogs(categories, level, limit)
}

func (a *App) ClearLogs() {
	a.Logger.ClearLogs()
}

func (a *App) GetLogStats() map[string]interface{} {
	return a.Logger.GetLogStats()
}

func (a *App) GetLogDir() string {
	return a.Logger.GetLogDir()
}

func (a *App) OpenLogDir() {
	dir := a.Logger.GetLogDir()
	// v2 用 runtime.Environment(ctx).Platform；v3 的 EnvironmentInfo 无此字段，
	// 但取值与标准库 runtime.GOOS 完全一致（"windows"/"darwin"/...），直接用后者。
	switch runtime.GOOS {
	case "windows":
		exec.Command("explorer", dir).Start()
	case "darwin":
		exec.Command("open", dir).Start()
	default:
		exec.Command("xdg-open", dir).Start()
	}
}
