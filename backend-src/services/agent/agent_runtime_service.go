package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/db"
	agent_runtime "mo-gallery-desktop/services/agent_runtime"
	"mo-gallery-desktop/services/editorai"
)

// MaxDSHTaskBytes 是一轮本地 Agent 任务的字节上限。名字保留是为了不打断既有
// 调用点；它同时约束 DSH 与外部 CLI Agent。

// 外部 CLI Agent 的工作目录按使用场景解析，用户不再手工配置。调用方在
// /ai/agent/run 的 workspace 字段里声明场景；不声明时按「文章创作」处理——
// 文章工作区是应用自己的创作目录，交给 CLI 永远可用，也不会在用户毫无察觉时
// 把整个照片库交出去（要资源库就必须显式声明）。
const (
	// AgentWorkspaceLibrary：针对资源库的 AI 操作，工作目录 = 当前本地资源库根目录。
	AgentWorkspaceLibrary = "library"
	// AgentWorkspaceArticle：文章创作，工作目录 = 文章工作区（一篇文章一个文件夹的父目录）。
	AgentWorkspaceArticle = "article"
	// AgentWorkspaceZine：zine 影集编辑，工作目录 = 配置目录下的 zine Agent 工作区。
	// 它只是外部 CLI 的沙箱边界（进程必须有 cwd），真正的读写走 zine MCP 工具回到
	// 编辑器宿主，因此这里不需要（也不该）暴露项目文件。
	AgentWorkspaceZine = "zine"
	// AgentWorkspaceEditor：TipTap 编辑器直控，工作目录 = 文章工作区。
	//
	// 这五个值现在只决定子进程的工作目录（沙箱边界），不再决定能力面：每一轮都会
	// 注入全部 MCP 目录（desktop / zine / editor），做什么由用户和模型自己决定。
	// 目标没打开时，对应工具会回一句可读的原因，而不是从工具表里消失。
	AgentWorkspaceEditor = "editor"
	// AgentWorkspaceAll：AI 对话页的统一场景。一条对话不再绑在某块素材上——资源库 /
	// 文章 / 影集的 AI 操作都通过每轮注入的全部 MCP 工具完成；这里只给子进程一个
	// cwd（文章工作区优先、资源库兜底）。刻意不往任务里拼目录清单：那会让模型把每个
	// 问题都当成「先去翻工作区」。library / article / zine / editor 老场景语义不变。
	AgentWorkspaceAll = "all"
)
const MaxDSHTaskBytes = 512 * 1024

// AgentRuntimeService owns desktop-side agent processes. A runtime — the DSH
// sidecar or a user-installed CLI agent — is short-lived per turn so
// cancellation cannot leak a child process between conversations.
type AgentRuntimeService struct {
	configDir             string
	allowExternalFallback bool
	nodePath              string
	configuration         func() config.AIConfig
	libraryRoot           func() (string, error)
	// articlesWorkspace 返回文章工作区目录。与 libraryRoot 一样用回调而非直接
	// import db：services 已经被 db 依赖（db 的素材入口按结构匹配接 services 的
	// 接口），反过来 import db 会成环。
	articlesWorkspace func() string
	// zineMCPServer 是桌面为 zine 场景准备的 MCP 服务（stdio 桥）。Name 为空
	// 表示桥没起来（例如端口不可用），此时外部 CLI 照常跑，只是拿不到 zine 工具。
	zineMCPServer agent_runtime.ExternalMCPServer
	// desktopMCPServer 是桌面为文章场景准备的 MCP 服务（stdio 桥）。它只回答
	// 「用户当前打开的是哪一页」，与 zine 那份互不替代：场景不同，注入不同的那份。
	desktopMCPServer agent_runtime.ExternalMCPServer
	// editorMCPServer 是编辑器直控场景的 MCP 服务（stdio 桥）。它回答的是实时
	// TipTap 状态、选区、工具栏与草稿库，与 desktop 那份是两条授权语义不同的写通道。
	editorMCPServer agent_runtime.ExternalMCPServer
	// httpPortGetter 返回本地模型代理端口（/v1），由 app 注入
	// (EditorAi.GetHTTPPort)。Mastra sidecar 只拿到 http://127.0.0.1:<port>/v1，
	// 密钥在代理侧注入；注入成回调是因为端口要等本地 HTTP 服务起来才知道。
	httpPortGetter func() int
	closed         bool
	mu             sync.Mutex
	runtimes       map[agent_runtime.Runtime]struct{}
}

// SetZineMCPBridge 登记 zine 场景的 MCP 服务。传空 server 即关闭注入。
func (s *AgentRuntimeService) SetZineMCPBridge(server agent_runtime.ExternalMCPServer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.zineMCPServer = server
}

// SetDesktopMCPServer 登记文章场景的 MCP 服务。传空 server 即关闭注入。
func (s *AgentRuntimeService) SetDesktopMCPServer(server agent_runtime.ExternalMCPServer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.desktopMCPServer = server
}

// SetEditorMCPServer 登记编辑器直控场景的 MCP 服务。传空 server 即关闭注入。
func (s *AgentRuntimeService) SetEditorMCPServer(server agent_runtime.ExternalMCPServer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.editorMCPServer = server
}

// SetHTTPPortGetter 注入本地模型代理端口来源（app 侧传 EditorAi.GetHTTPPort）。
// Mastra sidecar 的 baseURL 就是 http://127.0.0.1:<port>/v1；端口要等本地 HTTP
// 服务起来才确定，所以这里存的是取值函数而不是端口快照。
func (s *AgentRuntimeService) SetHTTPPortGetter(getter func() int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.httpPortGetter = getter
}

// httpPort 读取本地模型代理端口；未注入或端口尚未就绪时返回 0。
func (s *AgentRuntimeService) httpPort() int {
	s.mu.Lock()
	getter := s.httpPortGetter
	s.mu.Unlock()
	if getter == nil {
		return 0
	}
	return getter()
}

func NewAgentRuntimeService(configDir, nodePath string, development bool, configuration func() config.AIConfig, libraryRoot func() (string, error), articlesWorkspace func() string) *AgentRuntimeService {
	return &AgentRuntimeService{
		configDir:             configDir,
		allowExternalFallback: development,
		nodePath:              nodePath,
		configuration:         configuration,
		libraryRoot:           libraryRoot,
		articlesWorkspace:     articlesWorkspace,
		runtimes:              make(map[agent_runtime.Runtime]struct{}),
	}
}

// StreamDSH executes one DSH headless turn and forwards transport events to the
// caller. It only accepts Agent profiles whose backend is dsh, so the legacy
// /ai/agent/dsh endpoint keeps its original contract;外部 CLI Agent 走 StreamAgent。
func (s *AgentRuntimeService) StreamDSH(ctx context.Context, task, agentID, selectedModel string, emit func(agent_runtime.Event) error) error {
	if err := validateAgentTask(task); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if s.configuration == nil {
		return errors.New("DSH 桌面 AI 配置不可用")
	}
	selected, ai, err := s.resolveAgentProfile(agentID)
	if err != nil || !selected.Enabled || selected.Backend != config.AIAgentBackendDSH {
		return errors.New("DSH Agent 不存在或已停用")
	}
	return s.streamDSH(ctx, task, selected, ai, selectedModel, "", "", emit)
}

// StreamAgent executes one local Agent turn and dispatches on the profile's
// backend. The caller owns serialization and flushing so this service stays
// independent of HTTP and Wails.
//
// workspace 声明本轮的使用场景（AgentWorkspaceLibrary / AgentWorkspaceArticle /
// AgentWorkspaceZine / AgentWorkspaceEditor / AgentWorkspaceAll）；空串按文章创作
// 处理。它只决定子进程的 cwd 与沙箱边界（见 resolveExternalWorkspace），不改写任务文本。
//
// workspaceTarget 是这条对话在工作区里的具体落点（资源库＝相对库根的文件夹路径，
// 文章区＝文章 key），空串表示整个工作区。它把用户眼里「这条对话绑在哪儿」变成
// 子进程真正的工作目录；落点失效时退回按 workspace 解析出的缺省目录，不会让整轮
// 因为一个被删掉的文件夹而跑不起来。
//
// images 是本轮附带的图片引用（持久化后的回环 URL，或内联 data: URL）。缺省为空
// 即纯文本轮次。
//
// reasoningEffort 是本轮请求的思考强度（low/medium/high，空串=不指定）。只有外部
// CLI Agent 用它：执行侧把它映射成各 CLI 自己的旋钮。内建后端的思考强度走别的
// 通道（/v1/chat/completions），不经过这里。
func (s *AgentRuntimeService) StreamAgent(ctx context.Context, task, agentID, selectedModel, workspace, workspaceTarget, reasoningEffort string, images []string, emit func(agent_runtime.Event) error) error {
	if err := validateAgentTask(task); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if s.configuration == nil {
		return errors.New("桌面 AI 配置不可用")
	}
	selected, ai, err := s.resolveAgentProfile(agentID)
	if err != nil {
		return err
	}
	if !selected.Enabled {
		return errors.New("Agent 已停用")
	}
	switch selected.Backend {
	case config.AIAgentBackendDSH:
		return s.streamDSH(ctx, task, selected, ai, selectedModel, workspace, workspaceTarget, emit)
	case config.AIAgentBackendExternal:
		return s.streamExternal(ctx, task, selected, selectedModel, workspace, workspaceTarget, reasoningEffort, images, emit)
	case config.AIAgentBackendMastra:
		return s.streamMastra(ctx, task, selected, ai, selectedModel, workspace, workspaceTarget, reasoningEffort, images, emit)
	default:
		return errors.New("该 Agent 使用内建（Built-in）后端，不由桌面 Agent runtime 执行")
	}
}

// DetectExternalAgents scans the machine for locally installed CLI agents so the
// settings page can offer them as one-click presets. It only reports candidates;
// nothing is persisted until the user picks one.
func (s *AgentRuntimeService) DetectExternalAgents(ctx context.Context) []agent_runtime.ExternalAgentCandidate {
	return agent_runtime.DetectExternalAgents(ctx)
}

// ListExternalModels 返回某个外部 CLI 预设当前可选的模型清单，供设置页填充下拉框。
// 它只读取 CLI 自己的列表输出与其配置的网关，不写任何配置。
func (s *AgentRuntimeService) ListExternalModels(ctx context.Context, kind, executable string, executableArgs []string) (agent_runtime.ExternalAgentModelList, error) {
	return agent_runtime.ListExternalModels(ctx, agent_runtime.ExternalModelOptions{
		Kind:           kind,
		Executable:     executable,
		ExecutableArgs: executableArgs,
	})
}

// validateAgentTask 校验一轮任务。两处后端共用同一份上限。
func validateAgentTask(task string) error {
	if strings.TrimSpace(task) == "" {
		return errors.New("本地 Agent 任务不能为空")
	}
	if len([]byte(task)) > MaxDSHTaskBytes {
		return fmt.Errorf("本地 Agent 任务超过 %d 字节限制", MaxDSHTaskBytes)
	}
	return nil
}

// resolveAgentProfile returns a detached, normalized configuration plus the
// selected profile. Callers must already know that configuration is available.
func (s *AgentRuntimeService) resolveAgentProfile(agentID string) (config.AIAgentProfile, config.AIConfig, error) {
	ai := s.configuration().NormalizedCopy()
	if agentID == "" {
		agentID = ai.DefaultAgentID
	}
	for index := range ai.Agents {
		if ai.Agents[index].ID == agentID {
			return ai.Agents[index], ai, nil
		}
	}
	return config.AIAgentProfile{}, ai, fmt.Errorf("Agent 不存在: %s", agentID)
}

// streamDSH 执行一轮 DSH。workspaceScope / workspaceTarget 是这条对话的工作区归属
// 与具体落点：DSH 的沙箱边界就是子进程的 cwd，所以「这条对话绑在某个文件夹 / 某篇
// 文章下」只能在这里体现。两者都为空时按缺省目录（文章存放位置）跑。
func (s *AgentRuntimeService) streamDSH(ctx context.Context, task string, selected config.AIAgentProfile, ai config.AIConfig, selectedModel, workspaceScope, workspaceTarget string, emit func(agent_runtime.Event) error) error {
	// 模型来源与其它后端保持一致：本轮显式指定的 provider:model 优先，否则用
	// profile 的 PrimaryModel。凭据始终归 AIProviderConfig，这里只解析出 provider。
	reference := strings.TrimSpace(selectedModel)
	if reference == "" {
		reference = strings.TrimSpace(selected.PrimaryModel)
	}
	if reference == "" {
		return errors.New("DSH Agent 未配置主模型")
	}
	_, provider, model, err := ai.ResolveModel(reference)
	if err != nil {
		return fmt.Errorf("DSH 需要有效的桌面模型源和模型: %w", err)
	}
	// 工作目录按「具体落点 → 工作区归属 → Agent 设置里的目录 → 本机文章存放位置」
	// 依次取，谁都拿不到才报错。工作区是这条对话的归属（左栏那两栏），所以资源库
	// 工作区优先落在当前的资源库根；而 DSH 的沙箱边界只有这一个目录（见
	// agent_runtime/runtime.go 里 SessionOptions.WorkspaceRoot 的说明），库没打开
	// 时仍然往下退——把家安在资源库里换不来「资源库也能读写」，报错却会让整轮
	// 直接跑不了。
	workspace := ""
	// 具体落点最具体，先看它。落点解析不出来（文件夹被删、文章被移走）时静默退回
	// 上一级：一个过期的落点不该让整轮对话报错，用户要的是继续干活，换目录这件事
	// 会通过 EventWorkspace 如实通报给界面。
	if target, targetErr := s.resolveWorkspaceTarget(workspaceScope, workspaceTarget); targetErr == nil && target != "" {
		workspace = target
	}
	if workspace == "" && workspaceScope == AgentWorkspaceLibrary {
		workspace = s.libraryRootPath()
	}
	if workspace == "" {
		workspace = strings.TrimSpace(ai.DSHWorkspaceRoot)
	}
	if workspace == "" {
		workspace = s.articlesWorkspacePath()
	}
	if workspace == "" {
		return errors.New("工作目录不可用；请在 Agent 设置中为 DSH 选择工作目录，或打开本地资源库")
	}
	workspace, err = resolveAgentWorkspace(workspace, "DSH 工作目录")
	if err != nil {
		return err
	}
	homeRoot := filepath.Join(s.configDir, "dsh")
	if err := os.MkdirAll(homeRoot, 0700); err != nil {
		return err
	}
	home, err := os.MkdirTemp(homeRoot, "turn-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(home)
	patch, err := buildDSHProviderPatch(provider, model)
	if err != nil {
		return err
	}
	patchPath := filepath.Join(home, "desktop.patch.yml")
	if err := os.WriteFile(patchPath, patch, 0600); err != nil {
		return err
	}
	root := agent_runtime.ResolveDSHRuntimeRoot("", s.allowExternalFallback)
	runtimeBackend := agent_runtime.NewDSHRuntime(agent_runtime.DSHOptions{
		Root: root, WorkspaceRoot: workspace, NodePath: s.nodePath, Home: home,
		PatchPath: patchPath, APIKey: provider.APIKey,
		Profile: agent_runtime.DefaultDSHProfile,
		Bundles: ai.DSHProfileBundles,
		// 能力面同样不随入口收窄：DSH 也拿全部桌面 MCP server，workspace 只
		// 决定子进程 cwd。
		MCPServers: s.externalMCPServers(),
	})
	return s.runAgentTurn(ctx, runtimeBackend, agent_runtime.SessionOptions{
		WorkspaceRoot:  workspace,
		PermissionMode: agent_runtime.PermissionWorkspaceWrite,
	}, task, func(event agent_runtime.Event) agent_runtime.Event {
		return redactDSHEvent(event, provider.APIKey)
	}, emit)
}

// streamExternal executes one turn of a locally installed CLI agent.
//
// The profile pins an absolute executable, so nothing is resolved through PATH
// here. Credentials stay owned by the CLI: the desktop never injects a key, and
// the model identifier is a free-form string because each vendor's namespace is
// incompatible with the desktop's provider:model references.
//
// reasoningEffort 是本轮请求的思考强度（low/medium/high，空串=不指定）。它原样交给
// runtime，由 reasoningArgs 归一化成各 CLI 自己的旋钮；空串不产生任何 argv。
func (s *AgentRuntimeService) streamExternal(ctx context.Context, task string, selected config.AIAgentProfile, selectedModel, workspaceScope, workspaceTarget, reasoningEffort string, images []string, emit func(agent_runtime.Event) error) error {
	if strings.TrimSpace(selected.ExternalKind) == "" || strings.TrimSpace(selected.ExternalExecutable) == "" {
		return errors.New("外部 Agent 尚未配置；请在 Agent 设置中检测并选择本机已安装的 CLI")
	}
	workspace, err := s.resolveExternalWorkspace(workspaceScope)
	if err != nil {
		return err
	}
	// 对话绑定的具体落点优先于按场景解析出来的缺省目录；解析不出来就沿用缺省目录
	// （理由同 streamDSH：过期的绑定不该让整轮失败，实际目录由 EventWorkspace 通报）。
	if target, targetErr := s.resolveWorkspaceTarget(workspaceScope, workspaceTarget); targetErr == nil && target != "" {
		workspace = target
	}
	// 图片必须落在本轮工作目录内：它既是 CLI 的 cwd，也是 workspace-write 权限的
	// 边界。取不到 / 写不进去就整轮失败，不退化成「看不到图也照跑」。
	imagePaths, cleanupImages, err := StageAgentImages(images, workspace)
	if err != nil {
		return err
	}
	defer cleanupImages()
	model := strings.TrimSpace(selectedModel)
	if model == "" {
		model = strings.TrimSpace(selected.ExternalModel)
	}
	runtimeBackend := agent_runtime.NewExternalRuntime(agent_runtime.ExternalOptions{
		Kind:           selected.ExternalKind,
		Executable:     selected.ExternalExecutable,
		ExecutableArgs: selected.ExternalExecutableArgs,
		WorkspaceRoot:  workspace,
		Model:          model,
		// 思考强度交给 runtime 归一化：只放行 low/medium/high，空串不产生任何 argv。
		ReasoningEffort: reasoningEffort,
		PermissionMode:  config.NormalizeExternalPermissionMode(selected.ExternalKind, selected.ExternalPermissionMode),
		MCPServers:      s.externalMCPServers(),
		ImageFiles:      imagePaths,
	})
	// 先把这一轮的工作目录通报出去：目录是按场景算出来的、设置里已经看不到，
	// 界面上要回答「Agent 这次在哪个目录里干活」只能靠这条事件。
	if emit != nil {
		if err := emit(agent_runtime.Event{Kind: agent_runtime.EventWorkspace, Workspace: workspace}); err != nil {
			return err
		}
	}
	return s.runAgentTurn(ctx, runtimeBackend, agent_runtime.SessionOptions{
		WorkspaceRoot:  workspace,
		PermissionMode: selected.ExternalPermissionMode,
	}, appendAgentImagePrompt(task, imagePaths), nil, emit)
}

// streamMastra executes one turn of the bundled Mastra sidecar.
//
// 模型走桌面自己的 /v1 代理：sidecar 只拿到 http://127.0.0.1:<port>/v1，凭据在代理
// 侧注入，因此它既不读桌面配置也不持有密钥。工作目录与外部 CLI 同源（按场景 + 具体
// 落点解析），因为它同样是子进程的 cwd。
//
// images：**后端不设限制**，能不能带图只由本轮实际使用的模型决定（设置页的「视觉理
// 解」标记，见 mastraImages）；图片以 base64 直接进 RunRequest，不落盘、不进工作目录。
func (s *AgentRuntimeService) streamMastra(ctx context.Context, task string, selected config.AIAgentProfile, ai config.AIConfig, selectedModel, workspaceScope, workspaceTarget, reasoningEffort string, images []string, emit func(agent_runtime.Event) error) error {
	// 模型引用保持 provider:model 原形交给代理解析；先本地校验一次，让用户看到
	// 「模型源不存在」而不是等到代理返回一个 400。
	reference := strings.TrimSpace(selectedModel)
	if reference == "" {
		reference = strings.TrimSpace(selected.PrimaryModel)
	}
	if reference == "" {
		return errors.New("Mastra Agent 未配置主模型")
	}
	_, provider, modelID, err := ai.ResolveModel(reference)
	if err != nil {
		return fmt.Errorf("Mastra 需要有效的桌面模型源和模型: %w", err)
	}
	// 图片的唯一裁决点：模型能力。没有图片时连这项都不查，所以纯文本轮次不受任何
	// 视觉标记影响。
	imageParts, err := mastraImages(reference, provider, modelID, images)
	if err != nil {
		return err
	}
	// Node 运行时与 DSH 共用一份；没装好就直接失败，不猜系统 PATH 上的那个。
	if strings.TrimSpace(s.nodePath) == "" {
		return errors.New("Mastra 需要随包的 Node 运行时；请重新安装桌面端，或在设置中安装 Node 运行时")
	}
	port := s.httpPort()
	if port <= 0 {
		return errors.New("本地模型代理未就绪，无法启动 Mastra Agent")
	}
	root := agent_runtime.ResolveMastraRuntimeRoot("", s.allowExternalFallback)
	if root == "" {
		return errors.New("Mastra 运行时未安装；请重新安装桌面端（开发态先在 runtime/mastra 执行 pnpm install）")
	}
	workspace, err := s.resolveExternalWorkspace(workspaceScope)
	if err != nil {
		return err
	}
	// 对话绑定的具体落点优先于按场景解析出来的缺省目录；解析不出来就沿用缺省目录
	// （理由同 streamExternal：过期的绑定不该让整轮失败，实际目录由 EventWorkspace
	// 通报）。
	if target, targetErr := s.resolveWorkspaceTarget(workspaceScope, workspaceTarget); targetErr == nil && target != "" {
		workspace = target
	}
	maxSteps := selected.MaxSteps
	if maxSteps <= 0 {
		maxSteps = agent_runtime.DefaultMastraMaxSteps
	}
	runtimeBackend := agent_runtime.NewMastraRuntime(agent_runtime.MastraOptions{
		Root:            root,
		NodePath:        s.nodePath,
		BaseURL:         fmt.Sprintf("http://127.0.0.1:%d/v1", port),
		Model:           reference,
		Instructions:    selected.SystemPrompt,
		MaxSteps:        maxSteps,
		Temperature:     selected.Temperature,
		ReasoningEffort: reasoningEffort,
		Images:          imageParts,
		MCPServers:      s.externalMCPServers(),
		Workspace:       workspace,
	})
	// 与 streamExternal 一样先把本轮工作目录通报出去：目录是按场景算出来的，设置里
	// 看不到，界面只能靠这条事件回答「Agent 这次在哪个目录里干活」。
	if emit != nil {
		if err := emit(agent_runtime.Event{Kind: agent_runtime.EventWorkspace, Workspace: workspace}); err != nil {
			return err
		}
	}
	return s.runAgentTurn(ctx, runtimeBackend, agent_runtime.SessionOptions{
		WorkspaceRoot:  workspace,
		PermissionMode: agent_runtime.PermissionWorkspaceWrite,
	}, task, nil, emit)
}

// Mastra 单轮附图的硬上限。它们同时受两处约束夹着：桌面 /v1 代理只读 32MB 请求体，
// 而图片要 base64（体积 ×4/3）后整条塞进 sidecar 的 stdin，所以单张 10MB、合计 20MB
// 是「还能跑」与「一眼就知道超了」之间的分界。
const (
	mastraMaxImageCount      = 8
	mastraMaxImageBytes      = 10 * 1024 * 1024
	mastraMaxImageTotalBytes = 20 * 1024 * 1024
)

// mastraImages 把本轮的图片引用读成 sidecar 协议里的 image part。
//
// 「能不能带图」只看本轮实际使用的模型是否标记了视觉能力（ResolveDesktopModelCapabilities
// 读的就是设置页的「视觉理解」开关），后端本身不设限制——这样带图与否跟 built-in / dsh
// 是同一套判断，而不是按后端分裂。没有图片时整段跳过，连能力都不查。
//
// 图片以 base64 直接进 RunRequest，不落盘：sidecar 把字节交给模型，工作目录里不该出现
// 这些只活一轮的临时文件（与 external 后端相反，那是 CLI 只能读文件才不得不落盘）。
// 读取复用 ReadImageInput，因此回环引用与内联 data: URL 都能吃下；只放行
// IsAllowedImageMime 认得的类型，未知类型在本地就报错，不交给模型去猜。
func mastraImages(reference string, provider config.AIProviderConfig, modelID string, images []string) ([]agent_runtime.MastraImage, error) {
	sources := make([]string, 0, len(images))
	for _, image := range images {
		if source := strings.TrimSpace(image); source != "" {
			sources = append(sources, source)
		}
	}
	if len(sources) == 0 {
		return nil, nil
	}
	if !editorai.ResolveDesktopModelCapabilities(provider, modelID).Vision {
		return nil, fmt.Errorf("所选模型「%s」未标记视觉理解，不能处理图片；请在设置中为它开启视觉能力，或换用视觉模型", reference)
	}
	if len(sources) > mastraMaxImageCount {
		return nil, fmt.Errorf("本轮附图 %d 张，超过 Mastra 单轮上限 %d 张；请减少图片后重试", len(sources), mastraMaxImageCount)
	}
	parts := make([]agent_runtime.MastraImage, 0, len(sources))
	total := 0
	for index, source := range sources {
		data, mimeType, err := editorai.ReadImageInput(source)
		if err != nil {
			return nil, fmt.Errorf("读取第 %d 张图片失败: %w", index+1, err)
		}
		if !editorai.IsAllowedImageMime(mimeType) {
			return nil, fmt.Errorf("第 %d 张图片的类型「%s」不受支持；请使用 PNG、JPEG、WebP、GIF 或 AVIF", index+1, mimeType)
		}
		if len(data) > mastraMaxImageBytes {
			return nil, fmt.Errorf("第 %d 张图片 %d 字节，超过单张 %d MB 上限；请压缩后重试", index+1, len(data), mastraMaxImageBytes/(1024*1024))
		}
		total += len(data)
		if total > mastraMaxImageTotalBytes {
			return nil, fmt.Errorf("本轮附图合计超过 %d MB 上限；请减少或压缩图片后重试", mastraMaxImageTotalBytes/(1024*1024))
		}
		parts = append(parts, agent_runtime.NewMastraImage(mimeType, data))
	}
	return parts, nil
}

// resolveWorkspaceTarget 把「工作区 + 具体落点」解析成一个绝对目录。落点为空返回
// 空串（调用方沿用缺省工作目录）；解析不出来返回 error，由调用方决定怎么退。
//
// 两类落点的语义不同：资源库的落点是**相对库根的文件夹路径**，必须拼回当前库根，
// 并确认结果仍在库内——库根可配置、落点也可能来自手工构造的值，不能让子进程被领
// 到库外去读写；文章区的落点是文章 key，交给文章存储换出磁盘目录。
func (s *AgentRuntimeService) resolveWorkspaceTarget(scope, target string) (string, error) {
	relative := strings.TrimSpace(target)
	if relative == "" {
		return "", nil
	}
	switch scope {
	case AgentWorkspaceLibrary:
		if s.libraryRoot == nil {
			return "", errors.New("资源库未打开")
		}
		root, err := s.libraryRoot()
		if err != nil {
			return "", err
		}
		root = strings.TrimSpace(root)
		if root == "" {
			return "", errors.New("资源库未打开")
		}
		candidate := filepath.Join(root, filepath.FromSlash(relative))
		rel, err := filepath.Rel(filepath.Clean(root), candidate)
		if err != nil || rel == "." || filepath.IsAbs(rel) || strings.HasPrefix(rel, "..") {
			return "", fmt.Errorf("工作区落点超出资源库范围: %s", relative)
		}
		info, err := os.Stat(candidate)
		if err != nil || !info.IsDir() {
			return "", fmt.Errorf("工作区文件夹不存在: %s", relative)
		}
		return candidate, nil
	case AgentWorkspaceArticle:
		folder := strings.TrimSpace(db.ArticleDir(relative))
		if folder == "" {
			return "", fmt.Errorf("工作区文章不存在: %s", relative)
		}
		return resolveAgentWorkspace(folder, "文章工作目录")
	case AgentWorkspaceEditor:
		// editor 场景的落点与 workbench_target 无关（编辑器实例在内存里，不是磁盘目录），
		// 因此显式忽略而不是报错：悬浮球在文章页传 target 时不该因为场景不同而失败。
		return "", nil
	default:
		// 悬浮球、zine 这些场景没有工作区概念，落点也随之无意义。
		return "", nil
	}
}

// agentImageInputDirName 是本轮图片的落点：工作目录下一个点开头的隐藏目录里的
// 固定子目录。点开头保证它不会出现在资源库的扫描 / 文件夹树 / 媒体判定里（三处
// 都跳过点开头的目录），因此既不会被云端同步，也不会让用户看到多余条目。
const agentImageInputDirName = "input"

// agentImageInputDir 返回本轮图片目录。调用方保证 workspace 是已解析的绝对路径。
func agentImageInputDir(workspace string) string {
	return filepath.Join(workspace, ".emulsion-agent", agentImageInputDirName)
}

// assertAgentDirInsideWorkspace 拦住「路径字面上在 workspace 内、实际被重解析点
// （符号链接 / NTFS junction）引到 workspace 外」的情况。filepath.Rel 只做词法比较，
// 看不到重解析点：只要 `<workspace>/.emulsion-agent` 是一个指向别处的链接，
// `RemoveAll` 就会顺着它删掉目标目录的内容、`WriteFile` 也会把图片写到沙箱外，而
// 词法校验仍然报「在 workspace 内」（本机已复现）。workspace 本身已由
// resolveExternalWorkspace 做 EvalSymlinks，这里只需守住点目录这一层。
func assertAgentDirInsideWorkspace(workspace, dir string) error {
	parent := filepath.Dir(dir)
	// os.Readlink 在普通目录上失败、在符号链接与 NTFS junction 上都成功，是检测
	// 两种重解析点的可移植写法（Windows 上 Readlink 对 junction 同样有效）。
	if target, err := os.Readlink(parent); err == nil {
		return fmt.Errorf("外部 Agent 图片目录被重解析点占用，拒绝写入沙箱外: %q -> %q", parent, target)
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		// 目录还不存在时 EvalSymlinks 会失败，这是正常情况：parent 已确认不是重解析点，
		// 接下来由 MkdirAll 在 workspace 内新建。
		if os.IsNotExist(err) {
			return nil
		}
		resolved, err = filepath.EvalSymlinks(parent)
		if err != nil || os.IsNotExist(err) {
			return nil
		}
	}
	rel, err := filepath.Rel(workspace, resolved)
	if err != nil || rel == "." || rel == ".." ||
		strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return fmt.Errorf("外部 Agent 图片目录解析后不在本轮工作目录内: %q", resolved)
	}
	return nil
}

// StageAgentImages 把这一轮附带的图片落进本轮工作目录（= CLI 的沙箱边界），返回
// 可直接写进 argv 的绝对路径与一个清理函数。
//
// 逐张取出时复用 ReadImageInput，因此既接受持久化后的回环引用
// （http://127.0.0.1:<port>/ai/input-image/<id>），也接受内联的 data: URL——服务端不
// 假设调用方一定是前端。
//
// 回环引用现在按图片 ID 直接读本地库（ReadLoopbackInputImage），URL 上的端口只是历史
// 遗留的渲染信息、应用重启后可能早已失效，取图不再依赖它；只有库里查不到该 ID 时才退回
// 真实 HTTP 下载。退回的这条 HTTP 路径依赖一个跨层事实：`/ai/input-image/` 的门禁是
// 应用的全局登录态（requireAuthenticatedUserID，见 app.go），不是每请求的凭据；而
// PersistInputImages 只在登录态下才会把 data: 换成回环 URL（未登录的调用方原样拿回
// data:）。改动那条路由的门禁时必须同时看这里。
//
// 失败关闭：任何一张取不到 / 认不出 MIME / 写不进去，都返回错误并清掉本轮已写的
// 文件，绝不退化成「少一张图继续跑」。
func StageAgentImages(images []string, workspace string) (paths []string, cleanup func(), err error) {
	noop := func() {}
	if len(images) == 0 {
		return nil, noop, nil
	}
	if strings.TrimSpace(workspace) == "" || !filepath.IsAbs(workspace) {
		return nil, noop, errors.New("外部 Agent 图片落盘需要绝对工作目录")
	}
	// 工作目录必须真的存在：MkdirAll 会把整条路径（含 workspace 本身）建出来，
	// 于是一个不存在的目录会静默变成「CLI 的沙箱」，图片写进去、CLI 在那里跑，
	// 谁都没发现沙箱是凭空造出来的。resolveExternalWorkspace 已经保证了这一点，
	// 这里是对独立调用者的防御。
	if info, statErr := os.Stat(workspace); statErr != nil || !info.IsDir() {
		return nil, noop, fmt.Errorf("外部 Agent 图片工作目录不可用: %q", workspace)
	}
	dir := agentImageInputDir(workspace)
	// 先确认点目录没有被重解析点引到 workspace 外，再动手清理 / 写入：否则
	// RemoveAll 会删掉链接目标的内容，写入也会落到沙箱外（失败关闭）。
	if err := assertAgentDirInsideWorkspace(workspace, dir); err != nil {
		return nil, noop, err
	}
	// 只清这个固定子目录：上一轮的残留不会攒下来，也绝不 RemoveAll 整个
	// .emulsion-agent/（那里还可能有其它场景的东西）。
	if err := os.RemoveAll(dir); err != nil {
		return nil, noop, fmt.Errorf("清理图片目录失败: %w", err)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, noop, fmt.Errorf("创建图片目录失败: %w", err)
	}
	cleanup = func() { _ = os.RemoveAll(dir) }
	paths = make([]string, 0, len(images))
	for index, source := range images {
		reference := strings.TrimSpace(source)
		if reference == "" {
			continue
		}
		data, mimeType, err := editorai.ReadImageInput(reference)
		if err != nil {
			cleanup()
			return nil, noop, fmt.Errorf("读取本轮图片失败: %w", err)
		}
		path := filepath.Join(dir, fmt.Sprintf("ip-%d%s", index+1, editorai.ExtensionForMime(mimeType)))
		if err := os.WriteFile(path, data, 0o600); err != nil {
			cleanup()
			return nil, noop, fmt.Errorf("写入本轮图片失败: %w", err)
		}
		paths = append(paths, path)
	}
	if len(paths) == 0 {
		cleanup()
		return nil, noop, errors.New("本轮图片引用全部为空")
	}
	return paths, cleanup, nil
}

// appendAgentImagePrompt 把图片路径追加进任务文本。codex / opencode 同时拿到原生
// flag，但 claude-code 没有原生图片 flag，路径只能走 stdin 的 task——三种预设一套
// 机制，Agent 不必在目录里摸索。
//
// 每行一条路径：路径里可能带空格（Windows 用户目录常见），不加引号、不拼成一行的
// 话会被读成多个路径。
func appendAgentImagePrompt(task string, paths []string) string {
	if len(paths) == 0 {
		return task
	}
	var builder strings.Builder
	builder.WriteString(task)
	builder.WriteString("\n\n## images\n图片文件（本轮工作目录内，可直接读取）：\n")
	for _, path := range paths {
		builder.WriteString(path)
		builder.WriteString("\n")
	}
	return builder.String()
}

// resolveExternalWorkspace 按场景解析外部 CLI 的子进程工作目录，返回一个存在的
// 绝对路径——CLI 的沙箱边界就是它，解析不出来就不能启动。
//
// 首选场景目录，其次另一侧：资源库没打开时文章工作区仍在（配置目录下），
// 文章工作区不可用时资源库通常还在，因此两端互为兜底，不必让用户先满足某个前提。
func (s *AgentRuntimeService) resolveExternalWorkspace(scope string) (string, error) {
	var preferred, fallback string
	switch strings.TrimSpace(scope) {
	case AgentWorkspaceLibrary:
		preferred, fallback = s.libraryRootPath(), s.articlesWorkspacePath()
	case AgentWorkspaceZine:
		// zine 项目不在磁盘上（它在本地库里），场景目录只当 CLI 的沙箱与草稿区；
		// 拿不到就退到文章工作区，仍然不需要用户先打开资源库。
		preferred, fallback = s.zineWorkspacePath(), s.articlesWorkspacePath()
	case AgentWorkspaceEditor:
		// editor 直控的是内存里的 TipTap 实例，磁盘上只有草稿索引与文章工作区；
		// 沙箱边界给文章工作区（与 article 场景同一目录），拿不到就退到资源库。
		preferred, fallback = s.articlesWorkspacePath(), s.libraryRootPath()
	case AgentWorkspaceArticle, AgentWorkspaceAll, "":
		// 统一场景没有自己的目录：cwd 按文章创作解析（文章工作区优先、资源库兜底）。
		// 资源库 / 文章 / 影集的操作走每轮都注入的 MCP 工具，不靠 cwd 也不靠提示词。
		preferred, fallback = s.articlesWorkspacePath(), s.libraryRootPath()
	default:
		return "", fmt.Errorf("未知的外部 Agent 工作目录场景: %q", scope)
	}
	for _, candidate := range []string{preferred, fallback} {
		if candidate == "" {
			continue
		}
		return resolveAgentWorkspace(candidate, "外部 Agent 工作目录")
	}
	return "", errors.New("外部 Agent 工作目录不可用；请打开本地资源库，或在系统设置里检查文章工作区")
}

// libraryRootPath 返回当前本地资源库根目录，未打开或不可用时返回空串。
func (s *AgentRuntimeService) libraryRootPath() string {
	if s.libraryRoot == nil {
		return ""
	}
	root, err := s.libraryRoot()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(root)
}

// articlesWorkspacePath 返回文章工作区目录，必要时先建出来：它是外部 Agent 的
// 默认工作目录，拿不到目录就等于这一轮没法跑。
func (s *AgentRuntimeService) articlesWorkspacePath() string {
	if s.articlesWorkspace == nil {
		return ""
	}
	dir := strings.TrimSpace(s.articlesWorkspace())
	if dir == "" || !filepath.IsAbs(dir) {
		return ""
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return ""
	}
	return dir
}

// zineWorkspacePath 返回 zine 场景给外部 CLI 用的沙箱目录，必要时先建出来。它存在
// 配置目录下，因此永远可用（不依赖资源库是否打开）；项目内容不走这里，只走 MCP。
func (s *AgentRuntimeService) zineWorkspacePath() string {
	if strings.TrimSpace(s.configDir) == "" {
		return ""
	}
	dir := filepath.Join(s.configDir, "zine-agent-workspace")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return ""
	}
	return dir
}

// externalMCPServers 返回交给外部 Agent 的 MCP 服务：永远是全部三份，与场景无关。
//
// 早先这里按场景各给一份（zine 只拿 zine，article 只拿 desktop，editor 拿 editor +
// desktop）。那个分界只对应用户从哪个入口发起对话，却把「AI 能做什么」也一并决定了：
// 在 AI 对话页问影集，模型手上根本没有影集工具，只能让用户切回去。现在取消这条分界，
// 用户和模型自己决定要操作什么；目标没打开时由工具自己回一句可读的原因。
//
// workspace 仍然有用，但它只决定子进程的工作目录（见 resolveExternalWorkspace），
// 不再决定能力面。三份目录的工具名互不冲突，bridges 也各自校验自己的工具名。
//
// 写通道的分工写在各自的 instructions 里：改稿走 page_apply_edit（有差异确认），
// 影集走 zine_submit_operations（可整批撤销），编辑器格式/选区走 editor_*（无二次
// 确认）。模型按用户的意思挑一条，而不是按自己被注入在哪一份目录里挑。
func (s *AgentRuntimeService) externalMCPServers() []agent_runtime.ExternalMCPServer {
	s.mu.Lock()
	servers := []agent_runtime.ExternalMCPServer{s.desktopMCPServer, s.zineMCPServer, s.editorMCPServer}
	s.mu.Unlock()
	usable := make([]agent_runtime.ExternalMCPServer, 0, len(servers))
	for _, server := range servers {
		if strings.TrimSpace(server.Name) == "" || strings.TrimSpace(server.Command) == "" {
			continue
		}
		usable = append(usable, server)
	}
	if len(usable) == 0 {
		return nil
	}
	return usable
}

// runAgentTurn owns the shared lifecycle of one local agent turn: register the
// runtime, run exactly one session, forward redacted events, and always tear the
// runtime down so no child process outlives the turn.
func (s *AgentRuntimeService) runAgentTurn(ctx context.Context, runtimeBackend agent_runtime.Runtime, sessionOptions agent_runtime.SessionOptions, task string, redact func(agent_runtime.Event) agent_runtime.Event, emit func(agent_runtime.Event) error) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return errors.New("Agent runtime service 已关闭")
	}
	s.runtimes[runtimeBackend] = struct{}{}
	s.mu.Unlock()
	defer func() { s.unregister(runtimeBackend); _ = runtimeBackend.Close() }()
	if err := runtimeBackend.Start(ctx); err != nil {
		return err
	}
	sessionID, err := runtimeBackend.NewSession(ctx, sessionOptions)
	if err != nil {
		return err
	}
	events, err := runtimeBackend.Prompt(ctx, sessionID, task)
	if err != nil {
		return err
	}
	var runtimeError error
	for event := range events {
		if redact != nil {
			event = redact(event)
		}
		if event.Kind == agent_runtime.EventError && runtimeError == nil {
			runtimeError = errors.New(event.Error)
		}
		if emit != nil {
			if err := emit(event); err != nil {
				_ = runtimeBackend.Cancel(context.Background(), sessionID)
				for range events {
				}
				return err
			}
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return runtimeError
}

func redactDSHEvent(event agent_runtime.Event, secret string) agent_runtime.Event {
	if secret == "" {
		return event
	}
	event.Text = strings.ReplaceAll(event.Text, secret, "[redacted]")
	event.Error = strings.ReplaceAll(event.Error, secret, "[redacted]")
	return event
}

func (s *AgentRuntimeService) register(runtimeBackend agent_runtime.Runtime) {
	s.mu.Lock()
	s.runtimes[runtimeBackend] = struct{}{}
	s.mu.Unlock()
}

func (s *AgentRuntimeService) unregister(runtimeBackend agent_runtime.Runtime) {
	s.mu.Lock()
	delete(s.runtimes, runtimeBackend)
	s.mu.Unlock()
}

func (s *AgentRuntimeService) Close() {
	s.mu.Lock()
	s.closed = true
	runtimes := make([]agent_runtime.Runtime, 0, len(s.runtimes))
	for runtimeBackend := range s.runtimes {
		runtimes = append(runtimes, runtimeBackend)
	}
	s.runtimes = make(map[agent_runtime.Runtime]struct{})
	s.mu.Unlock()
	for _, runtimeBackend := range runtimes {
		_ = runtimeBackend.Close()
	}
}

// resolveAgentWorkspace validates one agent working directory: an existing
// absolute directory. DSH and external CLIs both derive their file sandbox
// boundary from it, so the check is deliberately identical.
func resolveAgentWorkspace(workspace, label string) (string, error) {
	if !filepath.IsAbs(workspace) {
		return "", fmt.Errorf("%s必须是绝对路径", label)
	}
	resolved, err := filepath.EvalSymlinks(workspace)
	if err != nil {
		return "", fmt.Errorf("%s不可用: %w", label, err)
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("%s不可用或不是目录", label)
	}
	return resolved, nil
}

func buildDSHProviderPatch(provider config.AIProviderConfig, model string) ([]byte, error) {
	window := provider.ContextWindows[model]
	if window <= 0 {
		window = 8192
	}
	return json.Marshal([]any{
		map[string]any{"id": "llm-pi-ai", "config": map[string]any{"providers": map[string]any{"mo-gallery-desktop": map[string]any{
			"displayName": "Desktop", "api": "openai-completions", "baseURL": provider.BaseURL,
			"apiKeyEnv": "MO_GALLERY_DSH_KEY", "models": []any{map[string]any{"id": model, "contextWindow": window}},
		}}}},
		map[string]any{"id": "agent-default-model", "config": map[string]any{"provider": "mo-gallery-desktop", "model": model}},
		map[string]any{"id": "approval", "config": map[string]any{"policy": "never"}},
		map[string]any{"id": "permission", "config": map[string]any{"defaultPreset": "workspace-write", "presets": map[string]any{"workspace-write": map[string]any{"sandbox": "workspace-write", "approval": "never"}}}},
	})
}
