package mcp

// Desktop MCP：把「用户此刻打开的那一页」交给外部 CLI Agent（Claude Code / Codex /
// opencode）：既读它的内容，也把改写结果写回去。与 Zine MCP 共用同一台协议机（见
// zine_mcp.go 的 mcpScene），差别只有两点：场景说明与工具目录，以及工具由前端回答
// 而不是 zine 编辑器。
//
// 关于写：早先这里只有读，理由是「外部 Agent 要改文章时写的是它自己 CLI 工作目录里的
// 文件」。实际用下来这条不成立 —— 用户指的是**应用里打开的那一篇**，不在那个工作目录里，
// 于是模型只能把整段改写贴进对话让用户自己复制。现在补一条写通道，但落点仍是宿主：
// 前端收到 page_apply_edit 后按原文定位、弹差异浮窗、用户点确认才以一次事务写入编辑器，
// 因此「能不能改」始终由用户当场决定（和 zine 的宿主校验 + 可撤销改动集同一个思路）。
const (
	DesktopMCPLibraryReadView   = "library_read_view"
	DesktopMCPLibraryUpdateView = "library_update_view"
	// DesktopMCPPageReadContext 读取桌面应用当前打开页面的渲染快照。
	DesktopMCPPageReadContext = "page_read_context"

	// DesktopMCPPageApplyEdit 按原文定位替换当前正文；用户在应用里确认后才真正写入。
	DesktopMCPPageApplyEdit = "page_apply_edit"

	// DesktopMCPWebSearch 联网检索：走用户在设置里配置的搜索通道（博查 / Jina /
	// SearXNG / Tavily）。与页面无关 —— 没打开任何页面时也能用。
	DesktopMCPWebSearch = "web_search"

	// DesktopMCPDecide 向决策服务问一次判断（noul 概率 / choice 分类 / score 分级）。
	// 与 web_search 互补：搜索给材料，决策给结论与概率。请求经官网转发，
	// 凭据只在官网服务端，本进程与外部 CLI 都不持有供应商 Key。
	DesktopMCPDecide = "decide"

	// DesktopMCPOpsReadRadar 读取「运营工作台 · 热点雷达」当前这一批素材。
	// 与 page_read_context 的区别是对象：那边是一篇文章，这边是一组待筛选的选题，
	// 各带分析结论（worth / angle / heat）与精选状态。
	DesktopMCPOpsReadRadar = "ops_read_radar"

	// DesktopMCPOpsAddLink 按链接往这批素材里加一条：桌面端抓正文、挑配图、
	// 由本机模型提炼标题与 Markdown 摘要后追加，已有素材不动。
	DesktopMCPOpsAddLink = "ops_add_link"

	// DesktopMCPPhotosContext 按照片 id 查真实拍摄元数据（时间/地点/器材），
	// 供「根据这些照片写文章」类创作使用：事实必须来自这里，而不是模型的想象。
	DesktopMCPPhotosContext = "photos_context"

	// DesktopMCPArticleProposeDraft 把聊天里已展示的文章落为本地草稿；
	// 用户在应用里预览确认后才真正创建，与 page_apply_edit 的确认语义一致。
	DesktopMCPArticleProposeDraft = "article_propose_draft"

	// DesktopMCPListArticles 列出用户本地文章工作区里的文章（只读）。
	//
	// 下面五条与页面无关：它们问的是「用户自己有什么」（文章、资源库、今天几号），
	// 而不是「此刻打开着什么」。之所以挂在这个场景，是因为能力面必须统一 ——
	// 早先它们只装在内建模型的循环里，换个后端就消失，用户问「我最近写的文章」
	// 时外部 Agent 只能让人把正文贴进来。desktop 是三份目录里唯一与应用本体
	// 同一层的一份，因此跨页面的只读能力都归它。
	DesktopMCPListArticles = "list_articles"

	// DesktopMCPReadArticle 读取一篇文章的正文与素材（长正文分段返回，只读）。
	DesktopMCPReadArticle = "read_article"

	// DesktopMCPReadConversation 按 Session ID 读取本地数据库里某条历史会话的原始内容
	// （只读）。Session ID 即 AiConversation.id，用户在对话列表右键「复制 Session ID」取得。
	DesktopMCPReadConversation = "read_conversation"

	// DesktopMCPLibrarySearchAssets 在本地资源库里检索素材（默认查全部已登记库，只读）。
	DesktopMCPLibrarySearchAssets = "library_search_assets"

	// DesktopMCPLibraryList 列出已登记的资源库与当前打开的那个（只读）。
	DesktopMCPLibraryList = "library_list"

	// DesktopMCPCurrentDateTime 取用户本机的当前日期 / 时间 / 时区（只读）。
	DesktopMCPCurrentDateTime = "get_current_datetime"

	// DesktopMCPRunCommand 在文章工作区里跑一条 shell 命令。
	//
	// 它和上面几条只读工具不同：每次调用都要用户在审批条上点「允许本次」，而审批条
	// 挂在对话里 —— 会话身份不在 MCP 调用里，由渲染层按「用户此刻看着的那个对话」
	// 解析（见 renderer 的 chat/active-surface.ts）。没有对话 / 用户没在时限内批准，
	// 命令都不会执行，工具结果里如实写明。
	DesktopMCPRunCommand = "run_command"

	// DesktopMCPAskUserQuestion 弹一张提问卡等用户作答。
	//
	// 与 run_command 共用同一套「卡片投在当前对话」的口径；它问的是「你选哪个」，
	// 不产生副作用，所以没有审批语义。
	DesktopMCPAskUserQuestion = "ask_user_question"

	// DesktopMCPGenerateImage 出一张图并以独立消息落库。
	//
	// MCP 工具表是静态的（一个 server 一份白名单），没法像内建循环那样「只在生图模式
	// 装这个工具」，所以整条门放在渲染层：执行器读本轮现场（chat/current-turn.ts），
	// 不在生图模式就直接拒绝，本轮已经画过一张也不再放行。参考图同样来自那里。
	DesktopMCPGenerateImage = "generate_image"

	// DesktopMCPSocialListPlatforms 列出「社媒平台 · 账号管理」认识的平台（slug、名称、
	// 接入方式、账号 ID / 主页占位），只读。新建账号前先查一遍，才能用对 slug 与字段格式。
	DesktopMCPSocialListPlatforms = "social_list_platforms"

	// DesktopMCPSocialListAccounts 列出用户的社媒账号清单（只读）；可选按平台 / 关键词
	// 筛选，includeLoginStatus 时附带检测各账号的登录态（不打开窗口）。
	DesktopMCPSocialListAccounts = "social_list_accounts"

	// DesktopMCPSocialSaveAccount 新建或修改一条社媒账号记录（只存人可读资料，不建立
	// 登录态）；跟着 Agent 业务权限档位走，confirm 档先弹审批卡。
	DesktopMCPSocialSaveAccount = "social_save_account"

	// DesktopMCPSocialDeleteAccount 按 id 删除一条社媒账号记录，并清掉本机登录态（不删
	// 平台上的账号）；跟着 Agent 业务权限档位走。
	DesktopMCPSocialDeleteAccount = "social_delete_account"

	// DesktopMCPSocialLoginAccount 真实登录并新增一个社媒账号：在 AI 对话里显示登录卡片
	// （平台登录页嵌在卡片里，扫码 / 验证码 / 密码都在卡片中完成），用户确认后才创建。
	// 卡片自带确认环节（user-confirmed），只读档拒绝。
	DesktopMCPSocialLoginAccount = "social_login_account"

	// DesktopMCPServerName 是暴露给各 CLI 的 server 名（Claude Code 会拼成
	// mcp__desktop__<tool>）。
	DesktopMCPServerName = "desktop"

	// DesktopMCPToolCallPath 是桌面场景回环桥上的工具调用入口。取值与 zine 相同，
	// 但挂在自己的监听与 token 上：每条桥只认自己那条监听。
	DesktopMCPToolCallPath = "/tools/call"
)

// DesktopMCPTools returns the tool catalog. Order is stable: tools/list output is
// part of what the model sees, so it must not shuffle between turns.
func DesktopMCPTools() []MCPTool {
	return catalogTools(catalogSceneDesktop)
}

// DesktopMCPToolNames returns the catalog's names, for CLI allow-lists.
func DesktopMCPToolNames() []string {
	tools := DesktopMCPTools()
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.Name)
	}
	return names
}

// IsDesktopMCPTool reports whether a tool name belongs to this server. The app
// bridge refuses anything else before the request reaches the frontend.
func IsDesktopMCPTool(name string) bool {
	for _, tool := range DesktopMCPTools() {
		if tool.Name == name {
			return true
		}
	}
	return false
}

// desktopMCPScene 描述 desktop 场景。文案同样构成对 Agent 可见的界面。
func desktopMCPScene() mcpScene {
	return mcpScene{
		serverName:         "emulsion-desktop",
		instructions:       catalogInstructions(catalogSceneDesktop),
		tools:              DesktopMCPTools,
		toolCallPath:       DesktopMCPToolCallPath,
		bridgeLabel:        "Desktop MCP",
		unavailableMessage: "desktop tools are unavailable: the Emulsion desktop app is not reachable",
		toolErrorFallback:  "desktop tool call failed",
	}
}

// NewDesktopMCPStdioServer 用 desktop 场景配置建一台 stdio MCP 服务：协议部分与
// zine 完全相同，工具执行由运行中的应用转交前端。
func NewDesktopMCPStdioServer(client MCPToolClient) *MCPStdioServer {
	return &MCPStdioServer{client: client, scene: desktopMCPScene()}
}

// NewDesktopMCPHTTPClient 建 desktop 场景的回环客户端；超时与体积上限与 zine 一致。
func NewDesktopMCPHTTPClient(baseURL, token string) *MCPHTTPClient {
	return newMCPHTTPClient(baseURL, token, desktopMCPScene())
}
