package editorai

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"gorm.io/datatypes"
	"gorm.io/gorm"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/db"
	"mo-gallery-desktop/local_library"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/media"
)

// ─── 工作区归属 ──────────────────────────────────────

// AI 对话的工作区归属。它现在只剩「历史上这条对话是从哪个入口记下来的」这一层含义：
// AI 对话页已经取消按工作区切分对话，新对话一律不带归属，Agent 每一轮都按统一场景
// （services/agent 的 AgentWorkspaceAll）跑，资源库 / 文章区 / 影集三块区域同时可用。
//
// 这几个字符串是前后端契约，空串表示未分组（历史对话，以及不属于任何工作区的新对话）。
const (
	AiWorkspaceLibrary = "library"
	AiWorkspaceArticle = "article"
)

// AI 对话的运行时种类：记录「这一轮是谁在跑」，而不是某条 Agent 配置的 id。
// 取值与前端 conversationAgentKind（frontend/src/lib/api/editor-ai-local.ts）
// 以及 AgentPopover 的归属标签一一对应：
//   - builtin 后端在应用里叫 MO Agent；
//   - mastra 是随包的常驻 Agent runtime；
//   - external 再按本机 CLI 的 external_kind 细分。
//
// DSH 已下线：历史会话里记着 "dsh" 的，写入时归到 MO Agent，而不是留一个前端不认识
// 的种类。
const (
	AiAgentKindMoAgent    = "moagent"
	AiAgentKindMastra     = "mastra"
	AiAgentKindClaudeCode = "claude-code"
	AiAgentKindCodex      = "codex"
	AiAgentKindOpenCode   = "opencode"
	AiAgentKindExternal   = "external"
)

// normalizeAiAgentKind 把外部传入的来源值归一成上面这组规范值。空串与未知值
// 返回空串（＝不记录），避免在会话上写进一个前端拼错的字符串。
func normalizeAiAgentKind(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case AiAgentKindMoAgent, "builtin", "mo-agent", "mo_agent", "dsh":
		return AiAgentKindMoAgent
	case AiAgentKindMastra:
		return AiAgentKindMastra
	case AiAgentKindClaudeCode, "claudecode":
		return AiAgentKindClaudeCode
	case AiAgentKindCodex, "codex-cli":
		return AiAgentKindCodex
	case AiAgentKindOpenCode:
		return AiAgentKindOpenCode
	case AiAgentKindExternal:
		return AiAgentKindExternal
	default:
		return ""
	}
}

// normalizeAiWorkspace 校验工作区归属：空串合法（未分组），其余只认已定义的那两个。
func normalizeAiWorkspace(workspace string) (string, error) {
	value := strings.TrimSpace(workspace)
	switch value {
	case "", AiWorkspaceLibrary, AiWorkspaceArticle:
		return value, nil
	default:
		return "", fmt.Errorf("未知的工作区: %s", workspace)
	}
}

// normalizeAiWorkspaceTarget 校验「工作区里的具体落点」（空串＝整个工作区）。
//
// 资源库的落点是**相对库根的文件夹路径**：库根可配置、可切换，存绝对路径等于把
// 一个迟早会失效的位置写死在对话上。这里统一成 '/' 分隔（Windows 的 FolderItem
// 给的是反斜杠）并挡掉越界写法与盘符，真正拼路径在跑那一轮时按当时的库根做
// （见 services/agent/agent_runtime_service.go 的 resolveWorkspaceTarget）。
//
// 文章区的落点是文章 key（磁盘上那层文件夹名），只挡路径分隔符与「..」：
// 文章是否存在属于存储层的事，等真正落目录时再核对，这里不假装知道。
func normalizeAiWorkspaceTarget(workspace, target string) (string, error) {
	value := strings.TrimSpace(target)
	if value == "" {
		return "", nil
	}
	switch workspace {
	case AiWorkspaceLibrary:
		normalized := path.Clean(strings.TrimPrefix(strings.ReplaceAll(value, `\`, "/"), "/"))
		if normalized == "." || normalized == "" {
			return "", nil
		}
		if normalized == ".." || strings.HasPrefix(normalized, "../") || strings.Contains(normalized, ":") {
			return "", fmt.Errorf("资源库文件夹位置不合法: %s", target)
		}
		return normalized, nil
	case AiWorkspaceArticle:
		if strings.ContainsAny(value, `/\`) || value == "." || value == ".." {
			return "", fmt.Errorf("文章标识不合法: %s", target)
		}
		return value, nil
	default:
		return "", errors.New("未指定工作区时不能指定具体落点")
	}
}

// ─── DTOs（与 web 端一致）─────────────────────────────

type EditorAiConversationDTO struct {
	ID        string `json:"id"`
	ScopeID   string `json:"scopeId"`
	Workspace string `json:"workspace"`
	// WorkspaceTarget 是工作区里的具体落点：资源库＝文件夹相对路径（空串＝资源库根
	// 目录），文章区＝文章 key（空串＝整个文章区）。AI 对话页取消工作区划分后它只剩
	// 历史含义：新对话不再写它，也不再带它给 Agent（统一场景自己解析可用目录）。
	WorkspaceTarget string  `json:"workspaceTarget,omitempty"`
	Title           *string `json:"title,omitempty"`
	Summary         *string `json:"summary,omitempty"`
	LastModel       *string `json:"lastModel,omitempty"`
	SystemPrompt    *string `json:"systemPrompt,omitempty"`
	// AgentKind 是这条对话用的运行时种类（moagent / mastra / claude-code /
	// codex / opencode），空串＝未记录 / 老对话。它只记录来源，不参与每一轮的
	// 运行时选择——那仍由请求里的 agentId 决定。历史值 "dsh" 落库时归成 moagent。
	AgentKind string `json:"agentKind,omitempty"`
	// ForkedFrom* 是分叉血缘（空串＝原创对话）。分叉走复制语义，历史已经整段复制
	// 过来，这三个字段只描述「从哪来」，不影响这一轮怎么发。
	ForkedFromConversationID string `json:"forkedFromConversationId,omitempty"`
	ForkedFromMessageID      string `json:"forkedFromMessageId,omitempty"`
	ForkedFromTitle          string `json:"forkedFromTitle,omitempty"`
	CreatedAt                string `json:"createdAt"`
	UpdatedAt                string `json:"updatedAt"`
}

type EditorAiMessageDTO struct {
	ID             string      `json:"id"`
	ConversationID string      `json:"conversationId"`
	Role           string      `json:"role"`
	Content        string      `json:"content"`
	Status         string      `json:"status"`
	Model          *string     `json:"model,omitempty"`
	Action         *string     `json:"action,omitempty"`
	Metadata       interface{} `json:"metadata,omitempty"`
	Error          *string     `json:"error,omitempty"`
	CreatedAt      string      `json:"createdAt"`
}

type EditorAiConversationWithMessagesDTO struct {
	EditorAiConversationDTO
	Messages        []EditorAiMessageDTO `json:"messages"`
	HasMoreMessages bool                 `json:"hasMoreMessages"`
}

type EditorAiConversationPageDTO struct {
	Items   []EditorAiConversationDTO `json:"items"`
	HasMore bool                      `json:"hasMore"`
}

// EditorAiWorkspaceCountDTO 是一个工作区下的对话数。
type EditorAiWorkspaceCountDTO struct {
	Workspace     string `json:"workspace"`
	Conversations int64  `json:"conversations"`
}

// EditorAiWorkspaceSummaryDTO 只包含真的有对话的工作区，前端按固定顺序补齐为 0。
type EditorAiWorkspaceSummaryDTO struct {
	Workspaces []EditorAiWorkspaceCountDTO `json:"workspaces"`
}

// EditorAiConversationForkDTO 是一条「从某条消息分叉出来」的对话，从源消息的视角看。
// 只带列表要用的字段：分叉本身已经把历史复制走了，这里不需要再带消息。
type EditorAiConversationForkDTO struct {
	ID                  string  `json:"id"`
	Title               *string `json:"title,omitempty"`
	ForkedFromMessageID string  `json:"forkedFromMessageId"`
	UpdatedAt           string  `json:"updatedAt"`
}

// EditorAiConversationForksDTO 是同一个分叉点上的所有分支。按分叉点分组是因为
// 「这条消息试过几版」本身就是消息级的属性，前端要在消息行下方直接读出这个数。
type EditorAiConversationForksDTO struct {
	MessageID string                        `json:"messageId"`
	Forks     []EditorAiConversationForkDTO `json:"forks"`
}

// EditorAiConversationForkSourceDTO 是一条对话的出处（面包屑）。原创对话所有字段为空。
type EditorAiConversationForkSourceDTO struct {
	// SourceConversationID 为空表示这不是分叉出来的对话。
	SourceConversationID string `json:"sourceConversationId,omitempty"`
	// MessageID 是源对话里的分叉点；MessageExists=false 表示那条消息已经被清掉了，
	// 前端应当只显示出处、不提供跳转。
	MessageID     string `json:"messageId,omitempty"`
	MessageExists bool   `json:"messageExists"`
	// Exists=false 表示源对话已被删除，此时 Title 是分叉当时的快照。
	Exists    bool   `json:"exists"`
	Title     string `json:"title"`
	Workspace string `json:"workspace,omitempty"`
}

type StoryAiModelOption struct {
	ID               string   `json:"id"`
	Label            string   `json:"label"`
	Provider         string   `json:"provider"`
	Model            string   `json:"model"`
	Capabilities     []string `json:"capabilities,omitempty"`
	Vision           bool     `json:"vision"`
	Tools            bool     `json:"tools"`
	StructuredOutput bool     `json:"structuredOutput"`
	ContextWindow    int      `json:"contextWindow"`
	// MaxOutputTokens 单次回复上限；0 表示未配置（不注入 max_tokens）。
	MaxOutputTokens int `json:"maxOutputTokens,omitempty"`
}

type desktopModelCapabilities struct {
	Vision           bool
	Tools            bool
	StructuredOutput bool
	ContextWindow    int
	MaxOutputTokens  int
}

const defaultDesktopModelContextWindow = 8192
const maxProviderModelsResponseBytes = 1024 * 1024
const maxProviderModelsLogBodyBytes = 64 * 1024

// ResolveDesktopModelCapabilities 解析模型能力。配置即事实来源：
// 能力标记与上下文窗口都由设置页写入（新增模型时按 models.dev 目录自动填入，用户可改），
// 这里只读配置，不做运行时目录查询。
func ResolveDesktopModelCapabilities(provider config.AIProviderConfig, modelID string) desktopModelCapabilities {
	contextWindow := defaultDesktopModelContextWindow
	if configured, ok := provider.ContextWindows[modelID]; ok && configured > 0 {
		contextWindow = configured
	}
	return desktopModelCapabilities{
		Vision:           containsModelID(provider.VisionModels, modelID),
		Tools:            containsModelID(provider.ToolModels, modelID),
		StructuredOutput: containsModelID(provider.StructuredOutputModels, modelID),
		ContextWindow:    contextWindow,
		MaxOutputTokens:  maxOutputTokensForModel(provider, modelID),
	}
}

// maxOutputTokensForModel 取该模型配置的单次输出上限。0 = 未配置，
// 表示不注入 max_tokens，交给上游默认值。
func maxOutputTokensForModel(provider config.AIProviderConfig, modelID string) int {
	if configured, ok := provider.MaxOutputTokens[modelID]; ok && configured > 0 {
		return configured
	}
	return 0
}

func containsModelID(values []string, modelID string) bool {
	for _, value := range values {
		if value == modelID {
			return true
		}
	}
	return false
}

func truncateProviderModelsLogBody(body []byte, secret string) (string, bool) {
	value := string(body)
	if secret != "" {
		value = strings.ReplaceAll(value, secret, "[REDACTED]")
	}
	if len(value) <= maxProviderModelsLogBodyBytes {
		return value, false
	}
	return value[:maxProviderModelsLogBodyBytes], true
}

type StoryAiModelsResponseDTO struct {
	DefaultModel      string               `json:"defaultModel"`
	DefaultImageModel string               `json:"defaultImageModel,omitempty"`
	Models            []StoryAiModelOption `json:"models"`
}

type EditorAiConversationCreateInput struct {
	ScopeID string `json:"scopeId"`
	// Workspace 是这条对话的工作区归属，空串 = 未分组。
	Workspace string `json:"workspace,omitempty"`
	// WorkspaceTarget 是工作区里的具体落点（资源库＝文件夹相对路径，文章区＝文章
	// key），空串表示整个工作区。
	WorkspaceTarget string  `json:"workspaceTarget,omitempty"`
	Title           *string `json:"title,omitempty"`
	SystemPrompt    *string `json:"systemPrompt,omitempty"`
	// AgentKind 允许创建时就记录来源种类（分支继承、外部调用方预先指定）；
	// 走正常输入框建的对话留空，等第一轮发送时再写入。
	AgentKind string `json:"agentKind,omitempty"`
	// ForkedFromConversationID / ForkedFromMessageID 在「从某条消息分支出新对话」时
	// 一起给出：前者是源对话，后者是分叉点那条消息。只给其中一个视作没给——
	// 缺了另一半就定位不到出处，存下来只会变成一条读不懂的血缘。
	ForkedFromConversationID string `json:"forkedFromConversationId,omitempty"`
	ForkedFromMessageID      string `json:"forkedFromMessageId,omitempty"`
	// ForkedFromTitle 是调用方手里的源标题快照，用于源对话日后被删时的兜底展示。
	ForkedFromTitle string `json:"forkedFromTitle,omitempty"`
}

// normalizeForkLineage 清洗分叉血缘。源对话与分叉点必须成对出现，标题快照只做兜底，
// 因此单独给标题不构成血缘，直接丢弃。
func normalizeForkLineage(conversationID, messageID, title string) (string, string, string) {
	conversationID = strings.TrimSpace(conversationID)
	messageID = strings.TrimSpace(messageID)
	if conversationID == "" || messageID == "" {
		return "", "", ""
	}
	return conversationID, messageID, strings.TrimSpace(title)
}

type EditorAiConversationUpdateInput struct {
	Title        *string `json:"title,omitempty"`
	SystemPrompt *string `json:"systemPrompt,omitempty"`
	// Workspace 用来把已有对话挪进另一个工作区、或挪回未分组；
	// 用指针是为了把「这次不改」和「改成未分组」分开。
	Workspace *string `json:"workspace,omitempty"`
	// WorkspaceTarget 用来改这条对话的具体落点；同样用指针区分「这次不改」与
	// 「改回整个工作区」（后者传空串）。
	WorkspaceTarget *string `json:"workspaceTarget,omitempty"`
	// AgentKind 用来记录 / 更正这条对话的来源种类。指针语义同上：nil＝这次不改，
	// 空串＝清掉记录。正常链路只在第一轮发送时写一次。
	AgentKind *string `json:"agentKind,omitempty"`
}

type EditorAiGenerateInput struct {
	ConversationID string   `json:"conversationId"`
	AgentID        string   `json:"agentId,omitempty"`
	Action         string   `json:"action,omitempty"`
	ImageModel     string   `json:"imageModel,omitempty"`
	ImageSize      string   `json:"imageSize,omitempty"`
	GenerateImage  bool     `json:"generateImage,omitempty"`
	Prompt         string   `json:"prompt,omitempty"`
	UserPrompt     string   `json:"userPrompt,omitempty"`
	Title          string   `json:"title,omitempty"`
	Images         []string `json:"images,omitempty"`
	// Mask 是局部重绘蒙版（PNG 的 data URL）。按 OpenAI /images/edits 的约定，
	// 蒙版里**透明**的像素才是需要重绘的区域；它必须与参考图像素尺寸一致，
	// 且只在恰好给了一张参考图时有意义。
	Mask string `json:"mask,omitempty"`
	// SkipUserMessage 让这次生图不再写一条用户消息。Agent 的工具调用复用它时，
	// 用户这句话已经由对话轮次落过库了，再写一条会在对话里留下两条一样的提问。
	SkipUserMessage bool `json:"skipUserMessage,omitempty"`
}

type AiImageMetadata struct {
	Type          string  `json:"type"`
	LocalPath     string  `json:"localPath,omitempty"`
	UploadedURL   *string `json:"uploadedUrl,omitempty"`
	StorageKey    *string `json:"storageKey,omitempty"`
	PhotoID       *string `json:"photoId,omitempty"`
	Prompt        string  `json:"prompt"`
	Provider      string  `json:"provider"`
	Model         string  `json:"model"`
	Size          string  `json:"size"`
	MimeType      string  `json:"mimeType"`
	RevisedPrompt string  `json:"revisedPrompt,omitempty"`
	GeneratedAt   string  `json:"generatedAt"`
	Source        string  `json:"source"`
	Masked        bool    `json:"masked,omitempty"`
}

// ─── Service ──────────────────────────────────────────

type EditorAiService struct {
	cfg                *config.Config
	uploadService      *media.UploadService
	logger             *core.Logger
	httpPort           int // 本地流式 HTTP 服务端口
	database           *gorm.DB
	persistenceFailure func(phase string) error
}

func NewEditorAiService(cfg *config.Config, uploadService *media.UploadService) *EditorAiService {
	return &EditorAiService{cfg: cfg, uploadService: uploadService}
}

func (s *EditorAiService) SetLogger(logger *core.Logger) {
	s.logger = logger
}

// SetHTTPPort 设置本地流式 HTTP 服务端口（由 main 调用）
func (s *EditorAiService) SetHTTPPort(port int) {
	s.httpPort = port
}

// GetHTTPPort 获取本地流式 HTTP 服务端口
func (s *EditorAiService) GetHTTPPort() int {
	return s.httpPort
}

// ─── 对话 CRUD（直接操作数据库）────────────────────────

const (
	defaultEditorAiConversationPageSize = 50
	maxEditorAiConversationPageSize     = 100
	defaultEditorAiMessagePageSize      = 50
	maxEditorAiMessagePageSize          = 100
)

func normalizeEditorAiPageSize(value, fallback, maximum int) int {
	if value <= 0 {
		return fallback
	}
	if value > maximum {
		return maximum
	}
	return value
}

func (s *EditorAiService) ListConversations(_ string, scopeId string) ([]EditorAiConversationDTO, error) {
	var conversations []db.AiConversation
	q := s.persistenceDB().Order(`"updatedAt" DESC, "createdAt" DESC`)
	if scopeId != "" {
		q = q.Where(db.AiConversation{ScopeID: scopeId})
	}
	if err := q.Find(&conversations).Error; err != nil {
		return nil, fmt.Errorf("查询对话列表失败: %w", err)
	}
	result := make([]EditorAiConversationDTO, len(conversations))
	for i, c := range conversations {
		result[i] = toConversationDTO(c)
	}
	return result, nil
}

func (s *EditorAiService) ListConversationPage(_ string, scopeId string, offset, limit int) (*EditorAiConversationPageDTO, error) {
	if offset < 0 {
		offset = 0
	}
	limit = normalizeEditorAiPageSize(limit, defaultEditorAiConversationPageSize, maxEditorAiConversationPageSize)
	var conversations []db.AiConversation
	q := s.persistenceDB().Order(`"updatedAt" DESC, "createdAt" DESC`).Offset(offset).Limit(limit + 1)
	if scopeId != "" {
		q = q.Where(db.AiConversation{ScopeID: scopeId})
	}
	if err := q.Find(&conversations).Error; err != nil {
		return nil, fmt.Errorf("查询对话列表失败: %w", err)
	}
	hasMore := len(conversations) > limit
	if hasMore {
		conversations = conversations[:limit]
	}
	items := make([]EditorAiConversationDTO, len(conversations))
	for index, conversation := range conversations {
		items[index] = toConversationDTO(conversation)
	}
	return &EditorAiConversationPageDTO{Items: items, HasMore: hasMore}, nil
}

// ListWorkspaceConversationPage 取某个历史工作区下的一段对话（空串 = 未分组那一组）。
// AI 对话页已经改用 ListConversationPage 拉一条扁平列表，这里保留给「按老归属查历史」
// 的调用方与既有绑定，不再有界面按它分组。
func (s *EditorAiService) ListWorkspaceConversationPage(_ string, scopeId string, workspace string, offset, limit int) (*EditorAiConversationPageDTO, error) {
	normalized, err := normalizeAiWorkspace(workspace)
	if err != nil {
		return nil, err
	}
	if offset < 0 {
		offset = 0
	}
	limit = normalizeEditorAiPageSize(limit, defaultEditorAiConversationPageSize, maxEditorAiConversationPageSize)
	var conversations []db.AiConversation
	// 这里刻意不用 db.AiConversation{...} 那种结构体条件：未分组的 workspace 是空串，
	// 而 GORM 会把结构体里的零值字段整个跳过，条件一省就变成「不过滤」。
	q := s.persistenceDB().
		Where("scopeId = ?", scopeId).
		Where(`"workspace" = ?`, normalized).
		Order(`"updatedAt" DESC, "createdAt" DESC`).
		Offset(offset).
		Limit(limit + 1)
	if err := q.Find(&conversations).Error; err != nil {
		return nil, fmt.Errorf("查询对话列表失败: %w", err)
	}
	hasMore := len(conversations) > limit
	if hasMore {
		conversations = conversations[:limit]
	}
	items := make([]EditorAiConversationDTO, len(conversations))
	for index, conversation := range conversations {
		items[index] = toConversationDTO(conversation)
	}
	return &EditorAiConversationPageDTO{Items: items, HasMore: hasMore}, nil
}

// ListWorkspaceSummary 返回每个工作区下的对话数，供左栏分组标题与工作区信息卡显示。
func (s *EditorAiService) ListWorkspaceSummary(_ string, scopeId string) (*EditorAiWorkspaceSummaryDTO, error) {
	var rows []struct {
		Workspace     string
		Conversations int64
	}
	if err := s.persistenceDB().
		Model(&db.AiConversation{}).
		Select(`"workspace" AS "workspace", COUNT(*) AS "conversations"`).
		Where("scopeId = ?", scopeId).
		Group(`"workspace"`).
		Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("统计工作区对话数失败: %w", err)
	}
	workspaces := make([]EditorAiWorkspaceCountDTO, len(rows))
	for index, row := range rows {
		workspaces[index] = EditorAiWorkspaceCountDTO{Workspace: row.Workspace, Conversations: row.Conversations}
	}
	return &EditorAiWorkspaceSummaryDTO{Workspaces: workspaces}, nil
}

func (s *EditorAiService) CreateConversation(_ string, input EditorAiConversationCreateInput) (*EditorAiConversationDTO, error) {
	if input.ScopeID == "" {
		return nil, errors.New("scopeId 不能为空")
	}
	workspace, err := normalizeAiWorkspace(input.Workspace)
	if err != nil {
		return nil, err
	}
	target, err := normalizeAiWorkspaceTarget(workspace, input.WorkspaceTarget)
	if err != nil {
		return nil, err
	}
	forkedFromConversationID, forkedFromMessageID, forkedFromTitle := normalizeForkLineage(
		input.ForkedFromConversationID, input.ForkedFromMessageID, input.ForkedFromTitle,
	)
	conversation := db.AiConversation{
		ID:                       cuid(),
		ScopeID:                  input.ScopeID,
		Workspace:                workspace,
		WorkspaceTarget:          target,
		Title:                    input.Title,
		SystemPrompt:             input.SystemPrompt,
		AgentKind:                normalizeAiAgentKind(input.AgentKind),
		ForkedFromConversationID: forkedFromConversationID,
		ForkedFromMessageID:      forkedFromMessageID,
		ForkedFromTitle:          forkedFromTitle,
	}
	if err := s.persistenceDB().Create(&conversation).Error; err != nil {
		return nil, fmt.Errorf("创建对话失败: %w", err)
	}
	dto := toConversationDTO(conversation)
	return &dto, nil
}

func editorAiMessageProjection(database *gorm.DB) string {
	metadataSize := `length(CAST("metadata" AS BLOB))`
	if database.Dialector.Name() == "postgres" {
		metadataSize = `pg_column_size("metadata")`
	}
	return `"id", "conversationId", "role", "content", "status", "model", "action", "error", "createdAt", CASE WHEN "metadata" IS NULL OR ` + metadataSize + ` <= ? THEN "metadata" ELSE NULL END AS "metadata"`
}

func (s *EditorAiService) GetConversation(_ string, conversationId string) (*EditorAiConversationWithMessagesDTO, error) {
	var conversation db.AiConversation
	// Legacy image-edit messages may contain an entire data:image Base64 payload
	// in user metadata. Do not transfer oversized metadata through GORM/Wails;
	// generated-image metadata is small and remains available.
	database := s.persistenceDB()
	if err := database.Preload("Messages", func(db2 *gorm.DB) *gorm.DB {
		return db2.Select(editorAiMessageProjection(database), maxEditorAiMetadataBytes).
			Order(`"createdAt" ASC`)
	}).Where("id = ?", conversationId).First(&conversation).Error; err != nil {
		return nil, fmt.Errorf("查询对话失败: %w", err)
	}
	dto := EditorAiConversationWithMessagesDTO{
		EditorAiConversationDTO: toConversationDTO(conversation),
		Messages:                make([]EditorAiMessageDTO, len(conversation.Messages)),
	}
	for i, m := range conversation.Messages {
		dto.Messages[i] = s.toMessageDTO(m)
	}
	return &dto, nil
}

func (s *EditorAiService) GetConversationPage(_ string, conversationID, beforeCreatedAt, beforeID string, limit int) (*EditorAiConversationWithMessagesDTO, error) {
	var conversation db.AiConversation
	if err := s.persistenceDB().Where("id = ?", conversationID).First(&conversation).Error; err != nil {
		return nil, fmt.Errorf("查询对话失败: %w", err)
	}

	limit = normalizeEditorAiPageSize(limit, defaultEditorAiMessagePageSize, maxEditorAiMessagePageSize)
	database := s.persistenceDB()
	query := database.Model(&db.AiMessage{}).
		Select(editorAiMessageProjection(database), maxEditorAiMetadataBytes).
		Where(`"conversationId" = ?`, conversationID)
	if beforeCreatedAt != "" || beforeID != "" {
		cursorTime, err := time.Parse(time.RFC3339Nano, beforeCreatedAt)
		if err != nil || beforeID == "" {
			return nil, errors.New("消息分页游标无效")
		}
		query = query.Where(`("createdAt" < ?) OR ("createdAt" = ? AND "id" < ?)`, cursorTime, cursorTime, beforeID)
	}

	var messages []db.AiMessage
	if err := query.Order(`"createdAt" DESC, "id" DESC`).Limit(limit + 1).Find(&messages).Error; err != nil {
		return nil, fmt.Errorf("查询对话消息失败: %w", err)
	}
	hasMore := len(messages) > limit
	if hasMore {
		messages = messages[:limit]
	}
	for left, right := 0, len(messages)-1; left < right; left, right = left+1, right-1 {
		messages[left], messages[right] = messages[right], messages[left]
	}

	dto := EditorAiConversationWithMessagesDTO{
		EditorAiConversationDTO: toConversationDTO(conversation),
		Messages:                make([]EditorAiMessageDTO, len(messages)),
		HasMoreMessages:         hasMore,
	}
	for index, message := range messages {
		dto.Messages[index] = s.toMessageDTO(message)
	}
	return &dto, nil
}

// RecoverInterruptedMessages 应用启动时把遗留的 streaming 状态消息标记为
// failed（应用崩溃/关闭导致的脏状态），避免残缺内容混入后续对话历史
func (s *EditorAiService) RecoverInterruptedMessages() {
	s.persistenceDB().Model(&db.AiMessage{}).Where("status = 'streaming'").Updates(map[string]interface{}{
		"status": "failed",
		"error":  "生成中断（应用重启）",
	})
}

// ─── 消息持久化（供前端共享 ai-agent 编排层调用）──────

type EditorAiMessageAppendInput struct {
	ConversationID string          `json:"conversationId"`
	Role           string          `json:"role"`
	Content        string          `json:"content"`
	Status         string          `json:"status,omitempty"` // 默认 completed
	Model          string          `json:"model,omitempty"`
	Action         string          `json:"action,omitempty"`
	Metadata       json.RawMessage `json:"metadata,omitempty"`
	Error          string          `json:"error,omitempty"`
}

// AppendMessage 追加一条消息（编辑器 AI 的编排在前端共享包里进行，
// 用户消息与 assistant 流式占位由前端经此写入本地库）
func (s *EditorAiService) AppendMessage(_ string, input EditorAiMessageAppendInput) (*EditorAiMessageDTO, error) {
	if input.ConversationID == "" || input.Role == "" {
		return nil, errors.New("conversationId 和 role 必填")
	}
	if input.Role != "system" && input.Role != "user" && input.Role != "assistant" {
		return nil, errors.New("role 必须是 system、user 或 assistant")
	}
	status := input.Status
	if status == "" {
		status = "completed"
	}
	if status != "pending" && status != "streaming" && status != "completed" && status != "failed" && status != "stopped" {
		return nil, errors.New("status 必须是 pending、streaming、completed、failed 或 stopped")
	}
	metadata, err := validateEditorAiMetadata(input.Metadata)
	if err != nil {
		return nil, err
	}
	var existingConversation db.AiConversation
	if err := s.persistenceDB().Select("id").Where("id = ?", input.ConversationID).First(&existingConversation).Error; err != nil {
		return nil, errors.New("对话不存在")
	}
	msg := db.AiMessage{
		ID:             cuid(),
		ConversationID: input.ConversationID,
		Role:           input.Role,
		Content:        input.Content,
		Status:         status,
	}
	if input.Model != "" {
		msg.Model = &input.Model
	}
	if input.Action != "" {
		msg.Action = &input.Action
	}
	if input.Error != "" {
		msg.Error = &input.Error
	}
	if metadata != nil {
		msg.Metadata = datatypes.JSON(metadata)
	}
	if err := s.persistenceDB().Create(&msg).Error; err != nil {
		return nil, fmt.Errorf("写入消息失败: %w", err)
	}
	dto := s.toMessageDTO(msg)
	return &dto, nil
}

type EditorAiMessageFinishInput struct {
	MessageID string          `json:"messageId"`
	Status    string          `json:"status"`
	Content   string          `json:"content,omitempty"`
	Model     string          `json:"model,omitempty"`
	Metadata  json.RawMessage `json:"metadata,omitempty"`
	Error     string          `json:"error,omitempty"`
}

type EditorAiTaskStateUpdateInput struct {
	MessageID string `json:"messageId"`
	State     string `json:"state"`
}

const (
	maxEditorAiMetadataBytes = 256 * 1024
	maxEditorAiMetadataDepth = 128
)

func (s *EditorAiService) persistenceDB() *gorm.DB {
	if s.database != nil {
		return s.database
	}
	return db.AiDB
}

func validateEditorAiMetadata(raw []byte) ([]byte, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if len(raw) > maxEditorAiMetadataBytes {
		return nil, errors.New("消息元数据超过 256 KiB 限制")
	}

	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value interface{}
	if err := decoder.Decode(&value); err != nil {
		return nil, fmt.Errorf("消息元数据不是合法 JSON: %w", err)
	}
	if err := rejectEditorAiVisualMetadata(value, 1); err != nil {
		return nil, err
	}
	var trailing interface{}
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		if err == nil {
			return nil, errors.New("消息元数据只能包含一个 JSON 值")
		}
		return nil, fmt.Errorf("消息元数据包含无效尾部数据: %w", err)
	}

	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, fmt.Errorf("序列化消息元数据失败: %w", err)
	}
	if len(encoded) > maxEditorAiMetadataBytes {
		return nil, errors.New("消息元数据超过 256 KiB 限制")
	}
	return encoded, nil
}

func rejectEditorAiVisualMetadata(value interface{}, depth int) error {
	switch typed := value.(type) {
	case map[string]interface{}:
		if depth > maxEditorAiMetadataDepth {
			return fmt.Errorf("消息元数据超过 %d 层深度限制", maxEditorAiMetadataDepth)
		}
		for _, child := range typed {
			if err := rejectEditorAiVisualMetadata(child, depth+1); err != nil {
				return err
			}
		}
	case []interface{}:
		if depth > maxEditorAiMetadataDepth {
			return fmt.Errorf("消息元数据超过 %d 层深度限制", maxEditorAiMetadataDepth)
		}
		for _, child := range typed {
			if err := rejectEditorAiVisualMetadata(child, depth+1); err != nil {
				return err
			}
		}
	case string:
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(typed)), "data:image/") {
			return errors.New("消息元数据不能包含 data:image 图片数据")
		}
	}
	return nil
}

// FinishMessage atomically finalizes a streaming message and its conversation.
func (s *EditorAiService) FinishMessage(_ string, input EditorAiMessageFinishInput) (*EditorAiMessageDTO, error) {
	if input.MessageID == "" {
		return nil, errors.New("messageId 必填")
	}
	if input.Status != "completed" && input.Status != "failed" && input.Status != "stopped" {
		return nil, errors.New("status 必须是 completed、failed 或 stopped")
	}
	if input.Status != "completed" && strings.TrimSpace(input.Error) == "" {
		return nil, errors.New("failed 或 stopped 状态必须提供 error")
	}
	metadata, err := validateEditorAiMetadata(input.Metadata)
	if err != nil {
		return nil, err
	}

	var result db.AiMessage
	err = s.persistenceDB().Transaction(func(tx *gorm.DB) error {
		var message db.AiMessage
		if err := tx.Where("id = ?", input.MessageID).First(&message).Error; err != nil {
			return err
		}

		updates := map[string]interface{}{"status": input.Status}
		if input.Status == "completed" || input.Content != "" {
			updates["content"] = input.Content
		}
		if input.Model != "" {
			updates["model"] = input.Model
		}
		if metadata != nil {
			updates["metadata"] = datatypes.JSON(metadata)
		}
		if input.Status == "completed" {
			updates["error"] = nil
		} else {
			updates["error"] = input.Error
		}
		if err := tx.Model(&db.AiMessage{}).Where("id = ?", message.ID).Updates(updates).Error; err != nil {
			return err
		}

		conversationUpdates := map[string]interface{}{"updatedAt": time.Now()}
		if input.Status == "completed" && input.Model != "" {
			conversationUpdates["lastModel"] = input.Model
		}
		if s.persistenceFailure != nil {
			if err := s.persistenceFailure("conversation-update"); err != nil {
				return err
			}
		}
		conversationUpdate := tx.Model(&db.AiConversation{}).Where("id = ?", message.ConversationID).Updates(conversationUpdates)
		if conversationUpdate.Error != nil {
			return conversationUpdate.Error
		}
		if conversationUpdate.RowsAffected != 1 {
			return errors.New("消息所属对话不存在")
		}
		if s.persistenceFailure != nil {
			if err := s.persistenceFailure("final-reload"); err != nil {
				return err
			}
		}
		return tx.Where("id = ?", message.ID).First(&result).Error
	})
	if err != nil {
		return nil, fmt.Errorf("结束消息失败: %w", err)
	}
	// 助手消息里生成的图片顺手收进 AI 资源库（右栏那本素材账）。
	//
	// 放在事务**外面**：素材是这条回答的附带产物，收集失败不该把已经落地的消息一起拖
	// 回滚——用户看到的是「回答没结束」，而素材下一轮还能再收一次。所以这里只吞掉错误。
	if result.Role == "assistant" && input.Status == "completed" && len(metadata) > 0 {
		_ = s.collectLibraryImages(result, metadata)
	}
	dto := s.toMessageDTO(result)
	return &dto, nil
}

// DeleteMessagesFrom 删掉这条消息以及它之后的全部消息，供会话里的「编辑并重发」。
//
// 用户改掉自己那一句之后，后面那条回答和更晚的轮次都必须一起作废：留着它们，下一轮
// 模型会同时看到「改过的问题」和「原来那个问题的答案」，等于把两条互相矛盾的对话喂进去。
//
// 边界按「这个对话当前的插入顺序」定位，而不是拿时间戳做范围比较：本地 SQLite 存的是
// 系统时钟（Windows 上约 0.5ms 一跳），同一轮追加的 user 消息与 assistant 占位经常落在
// 同一时刻，这时候按 `createdAt` 取「之后」根本分不出谁在后。SQLite 用隐式 rowid（插入
// 序、单调递增），Postgres 仍用 `createdAt, id`（微秒精度，撞不上）。
// 返回实际删除的条数：0 通常意味着前端拿的消息 id 不是库里的 id。
func (s *EditorAiService) DeleteMessagesFrom(_ string, conversationId string, messageId string) (int, error) {
	if conversationId == "" || messageId == "" {
		return 0, errors.New("conversationId 和 messageId 必填")
	}
	database := s.persistenceDB()
	orderBy := `"createdAt" ASC, "id" ASC`
	if database.Dialector.Name() == "sqlite" {
		orderBy = "rowid ASC"
	}
	var ordered []db.AiMessage
	if err := database.Select(`"id"`).
		Where(`"conversationId" = ?`, conversationId).
		Order(orderBy).
		Find(&ordered).Error; err != nil {
		return 0, fmt.Errorf("查询消息失败: %w", err)
	}
	boundary := -1
	for index, message := range ordered {
		if message.ID == messageId {
			boundary = index
			break
		}
	}
	if boundary < 0 {
		return 0, errors.New("消息不存在")
	}
	ids := make([]string, 0, len(ordered)-boundary)
	for _, message := range ordered[boundary:] {
		ids = append(ids, message.ID)
	}
	result := database.Where(`"conversationId" = ? AND "id" IN ?`, conversationId, ids).Delete(&db.AiMessage{})
	if result.Error != nil {
		return 0, fmt.Errorf("删除消息失败: %w", result.Error)
	}
	return int(result.RowsAffected), nil
}

// UpdateTaskState mutates only the persisted task change-set state.
func (s *EditorAiService) UpdateTaskState(_ string, input EditorAiTaskStateUpdateInput) (*EditorAiMessageDTO, error) {
	if input.MessageID == "" {
		return nil, errors.New("messageId 必填")
	}
	if input.State != "applied" && input.State != "undone" && input.State != "redone" {
		return nil, errors.New("state 必须是 applied、undone 或 redone")
	}

	var result db.AiMessage
	err := s.persistenceDB().Transaction(func(tx *gorm.DB) error {
		var message db.AiMessage
		if err := tx.Where("id = ?", input.MessageID).First(&message).Error; err != nil {
			return err
		}

		metadata, err := decodeEditorAiMetadataObject(message.Metadata)
		if err != nil {
			return err
		}
		task := metadata
		if metadataType, exists := metadata["type"]; exists {
			if metadataType == "editor_ai_task" {
				var ok bool
				task, ok = metadata["task"].(map[string]interface{})
				if !ok {
					return errors.New("editor_ai_task 元数据缺少有效 task 对象")
				}
			} else {
				return errors.New("消息元数据不是编辑器 AI 任务")
			}
		}
		if task["status"] != "completed" {
			return errors.New("只有 completed 任务可更新状态")
		}
		changeSet, ok := task["changeSet"].(map[string]interface{})
		if !ok {
			return errors.New("编辑器 AI 任务缺少有效 changeSet 对象")
		}
		changeSet["state"] = input.State
		normalized := map[string]interface{}{"type": "editor_ai_task", "task": task}
		if metadata["type"] == "editor_ai_task" {
			normalized = metadata
			normalized["task"] = task
		}

		encoded, err := json.Marshal(normalized)
		if err != nil {
			return fmt.Errorf("序列化任务元数据失败: %w", err)
		}
		validated, err := validateEditorAiMetadata(encoded)
		if err != nil {
			return err
		}
		if err := tx.Model(&db.AiMessage{}).Where("id = ?", message.ID).Update("metadata", datatypes.JSON(validated)).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", message.ID).First(&result).Error
	})
	if err != nil {
		return nil, fmt.Errorf("更新任务状态失败: %w", err)
	}
	dto := s.toMessageDTO(result)
	return &dto, nil
}

func decodeEditorAiMetadataObject(raw []byte) (map[string]interface{}, error) {
	validated, err := validateEditorAiMetadata(raw)
	if err != nil {
		return nil, err
	}
	if validated == nil {
		return nil, errors.New("消息缺少任务元数据")
	}
	decoder := json.NewDecoder(bytes.NewReader(validated))
	decoder.UseNumber()
	var metadata map[string]interface{}
	if err := decoder.Decode(&metadata); err != nil || metadata == nil {
		return nil, errors.New("消息元数据必须是 JSON 对象")
	}
	return metadata, nil
}

// ─── OpenAI 兼容透明代理（供前端共享 ai-agent 包调用）──

// ProxyChatCompletions 把 /v1/chat/completions 请求透明转发到所选
// provider：按 body.model（provider:model）解析上游、改写为真实模型名并
// 注入密钥——前端不接触任何 API key。响应按字节块转发，不做行解析，
// 天然没有 bufio.Scanner 的 64KB 行长限制。
func (s *EditorAiService) ProxyChatCompletions(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 32<<20))
	if err != nil {
		writeAiProxyError(w, http.StatusBadRequest, "读取请求体失败", "invalid_request")
		return
	}

	var payload map[string]interface{}
	if err := json.Unmarshal(body, &payload); err != nil {
		writeAiProxyError(w, http.StatusBadRequest, "请求体不是合法 JSON", "invalid_request")
		return
	}
	selected, _ := payload["model"].(string)

	aiCfg := s.cfg.AI.NormalizedCopy()
	providerID, provider, activeModel, err := aiCfg.ResolveModel(selected)
	if err != nil {
		writeAiProxyError(w, http.StatusBadRequest, err.Error(), "unknown_model")
		return
	}
	payload["model"] = activeModel
	// 输出上限由设置页按模型配置。调用方（共享 ai-agent / 外部兼容客户端）自己带了
	// max_tokens 或 max_completion_tokens 就尊重它，没带才补默认值——否则用户改了设置
	// 却看不到任何效果，或者反过来把调用方显式指定的值悄悄覆盖掉。
	if maxOutput := maxOutputTokensForModel(provider, activeModel); maxOutput > 0 {
		if payload["max_tokens"] == nil && payload["max_completion_tokens"] == nil {
			payload["max_tokens"] = maxOutput
		}
	}

	upstreamBody, err := json.Marshal(payload)
	if err != nil {
		writeAiProxyError(w, http.StatusInternalServerError, "序列化请求失败", "internal_error")
		return
	}

	upstreamURL := strings.TrimRight(provider.BaseURL, "/") + "/chat/completions"
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, upstreamURL, bytes.NewReader(upstreamBody))
	if err != nil {
		writeAiProxyError(w, http.StatusInternalServerError, err.Error(), "internal_error")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+provider.APIKey)
	req.Header.Set("Accept", "text/event-stream")

	client := &http.Client{Timeout: 5 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		// 传输层失败（连不上 / 超时 / TLS）：原因既写日志也写响应体。前端共享
		// ai-agent 走 AI SDK，只在响应体是 JSON 时才读得出 error.message，纯文本
		// 会退化成状态文本——用户就只看到一句「Bad Gateway」，无从排查。
		log.Printf("[editor-ai] 上游请求失败 provider=%s model=%s url=%s err=%v", providerID, selected, upstreamURL, err)
		writeAiProxyError(w, http.StatusBadGateway, fmt.Sprintf("AI 请求失败: %v", err), "upstream_unreachable")
		return
	}
	defer resp.Body.Close()

	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(resp.StatusCode)

	flusher, canFlush := w.(http.Flusher)
	buf := make([]byte, 8192)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, writeErr := w.Write(buf[:n]); writeErr != nil {
				return
			}
			if canFlush {
				flusher.Flush()
			}
		}
		if readErr != nil {
			return
		}
	}
}

// writeAiProxyError 以 OpenAI 兼容的 JSON 错误体回写本代理自身的失败。
//
// 前端共享 ai-agent 是通过 AI SDK 的 openai-compatible provider 访问本代理的，
// 而该 provider 只在响应体是合法 JSON 时才会读出 error.message
// （provider-utils 的 createJsonErrorResponseHandler），否则 message 退化成 HTTP
// 状态文本——用户就只看到一句「Bad Gateway」，完全不知道上游发生了什么。
func writeAiProxyError(w http.ResponseWriter, status int, message string, code string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error": map[string]any{
			"message": message,
			"type":    code,
			"param":   nil,
			"code":    code,
		},
	})
}

func (s *EditorAiService) UpdateConversation(_ string, conversationId string, input EditorAiConversationUpdateInput) (*EditorAiConversationDTO, error) {
	updates := map[string]interface{}{}
	if input.Title != nil {
		updates["title"] = *input.Title
	}
	if input.SystemPrompt != nil {
		updates["systemPrompt"] = *input.SystemPrompt
	}
	if input.AgentKind != nil {
		updates["agentKind"] = normalizeAiAgentKind(*input.AgentKind)
	}
	if input.Workspace != nil {
		workspace, err := normalizeAiWorkspace(*input.Workspace)
		if err != nil {
			return nil, err
		}
		updates["workspace"] = workspace
		// 换工作区时落点必须一起重定：资源库的文件夹相对路径搬到文章区毫无意义，
		// 留着只会让信息卡显示一个对不上的名字。同一次请求里没给新落点就清空。
		updates["workspaceTarget"] = ""
	}
	if input.WorkspaceTarget != nil {
		// 校验要落在「这次之后真正的工作区」上：同一次请求里既换工作区又给落点时，
		// 用新的那个判断合法性，否则会拿旧工作区的规则去放行一个不匹配的落点。
		effective := ""
		if input.Workspace != nil {
			effective, _ = updates["workspace"].(string)
		} else {
			var current db.AiConversation
			if err := s.persistenceDB().Select(`"workspace"`).Where("id = ?", conversationId).First(&current).Error; err != nil {
				return nil, fmt.Errorf("查询对话失败: %w", err)
			}
			effective = current.Workspace
		}
		target, err := normalizeAiWorkspaceTarget(effective, *input.WorkspaceTarget)
		if err != nil {
			return nil, err
		}
		updates["workspaceTarget"] = target
	}
	if len(updates) == 0 {
		return nil, errors.New("没有要更新的字段")
	}
	result := s.persistenceDB().Model(&db.AiConversation{}).Where("id = ?", conversationId).Updates(updates)
	if result.Error != nil {
		return nil, fmt.Errorf("更新对话失败: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return nil, errors.New("对话不存在")
	}
	var conversation db.AiConversation
	if err := s.persistenceDB().Where("id = ?", conversationId).First(&conversation).Error; err != nil {
		return nil, err
	}
	dto := toConversationDTO(conversation)
	return &dto, nil
}

func (s *EditorAiService) DeleteConversation(_ string, conversationId string) error {
	return s.persistenceDB().Transaction(func(tx *gorm.DB) error {
		var conversation db.AiConversation
		if err := tx.Select("id").Where("id = ?", conversationId).First(&conversation).Error; err != nil {
			return errors.New("对话不存在")
		}
		if err := tx.Where(`"conversationId" = ?`, conversationId).Delete(&db.AiMessage{}).Error; err != nil {
			return fmt.Errorf("删除消息失败: %w", err)
		}
		if err := tx.Where(`"conversationId" = ?`, conversationId).Delete(&db.AiInputImage{}).Error; err != nil {
			return fmt.Errorf("删除图片失败: %w", err)
		}
		if err := tx.Where("id = ?", conversationId).Delete(&db.AiConversation{}).Error; err != nil {
			return fmt.Errorf("删除对话失败: %w", err)
		}
		return nil
	})
}

func (s *EditorAiService) ClearConversation(_ string, conversationId string) (*EditorAiConversationDTO, error) {
	var conversation db.AiConversation
	err := s.persistenceDB().Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("id = ?", conversationId).First(&conversation).Error; err != nil {
			return errors.New("对话不存在")
		}
		if err := tx.Where(`"conversationId" = ?`, conversationId).Delete(&db.AiMessage{}).Error; err != nil {
			return fmt.Errorf("清空消息失败: %w", err)
		}
		if err := tx.Where(`"conversationId" = ?`, conversationId).Delete(&db.AiInputImage{}).Error; err != nil {
			return fmt.Errorf("清空图片失败: %w", err)
		}
		updates := map[string]interface{}{"summary": nil, "lastModel": nil}
		return tx.Model(&conversation).Updates(updates).Error
	})
	if err != nil {
		return nil, err
	}
	dto := toConversationDTO(conversation)
	return &dto, nil
}

// ListConversationForks 列出从这条对话分叉出去的所有对话，按分叉点消息分组。
//
// 一次查询拿全：会话页的每条消息都要知道自己被分叉过几次（小角标），点开角标要
// 看到具体是哪几条——两者用的是同一份数据，分成两个接口只会让前端跑两遍。
//
// 只按 forkedFromConversationId 等值查，走复合索引；分叉出去的对话可能已经被挪到
// 别的工作区、甚至改了标题，这里一律按它现在的样子返回，不做过滤。
func (s *EditorAiService) ListConversationForks(_ string, sourceConversationID string) ([]EditorAiConversationForksDTO, error) {
	sourceConversationID = strings.TrimSpace(sourceConversationID)
	if sourceConversationID == "" {
		return []EditorAiConversationForksDTO{}, nil
	}
	var forks []db.AiConversation
	if err := s.persistenceDB().
		Select(`"id", "title", "forkedFromMessageId", "updatedAt"`).
		Where(`"forkedFromConversationId" = ? AND "forkedFromMessageId" <> ''`, sourceConversationID).
		Order(`"createdAt" ASC`).
		Find(&forks).Error; err != nil {
		return nil, fmt.Errorf("查询分支失败: %w", err)
	}
	// 按分叉点消息聚拢，保持首次出现的顺序：同一处分叉通常就是连着建出来的，
	// 按 createdAt 升序读起来正好是「先试的那一版在前」。
	groups := make([]EditorAiConversationForksDTO, 0, len(forks))
	index := make(map[string]int, len(forks))
	for _, fork := range forks {
		position, ok := index[fork.ForkedFromMessageID]
		if !ok {
			position = len(groups)
			index[fork.ForkedFromMessageID] = position
			groups = append(groups, EditorAiConversationForksDTO{MessageID: fork.ForkedFromMessageID})
		}
		groups[position].Forks = append(groups[position].Forks, EditorAiConversationForkDTO{
			ID:                  fork.ID,
			Title:               fork.Title,
			ForkedFromMessageID: fork.ForkedFromMessageID,
			UpdatedAt:           fork.UpdatedAt.Format(time.RFC3339),
		})
	}
	return groups, nil
}

// GetConversationForkSource 返回这条对话的出处，供会话头部的面包屑使用。
//
// 源对话还在就带它的实时信息（标题改了能跟上、可以点进去定位到分叉点那条消息）；
// 已经被删了则退回分叉时留下的标题快照，并标 Exists=false 让前端取消跳转。
func (s *EditorAiService) GetConversationForkSource(_ string, conversationID string) (*EditorAiConversationForkSourceDTO, error) {
	var conversation db.AiConversation
	if err := s.persistenceDB().
		Select(`"forkedFromConversationId", "forkedFromMessageId", "forkedFromTitle"`).
		Where("id = ?", conversationID).First(&conversation).Error; err != nil {
		return nil, errors.New("对话不存在")
	}
	sourceID := strings.TrimSpace(conversation.ForkedFromConversationID)
	if sourceID == "" {
		// 原创对话把每个字段都给空串，前端只看 SourceConversationID 判有无。
		return &EditorAiConversationForkSourceDTO{
			MessageID: conversation.ForkedFromMessageID,
			Title:     conversation.ForkedFromTitle,
		}, nil
	}
	source := EditorAiConversationForkSourceDTO{
		SourceConversationID: sourceID,
		MessageID:            conversation.ForkedFromMessageID,
		Title:                conversation.ForkedFromTitle,
	}
	var parent db.AiConversation
	if err := s.persistenceDB().
		Select(`"id", "title", "workspace"`).
		Where("id = ?", sourceID).First(&parent).Error; err == nil {
		source.Exists = true
		source.Workspace = parent.Workspace
		// 实时标题优先：源对话改名后，面包屑没有理由还念着旧名字。
		if parent.Title != nil && strings.TrimSpace(*parent.Title) != "" {
			source.Title = *parent.Title
		}
	}
	if source.MessageID != "" {
		// 分叉点那条消息可能被清空对话删掉了，跳过去只会停在一个不存在的位置。
		var count int64
		if err := s.persistenceDB().Model(&db.AiMessage{}).
			Where(`"id" = ? AND "conversationId" = ?`, source.MessageID, sourceID).
			Count(&count).Error; err == nil {
			source.MessageExists = count > 0
		}
	}
	return &source, nil
}

// ─── 模型列表（调用 AI API）───────────────────────────

func (s *EditorAiService) GetModels() (*StoryAiModelsResponseDTO, error) {
	aiCfg := s.cfg.AI.NormalizedCopy()
	if len(aiCfg.Providers) == 0 || aiCfg.DefaultModel == "" {
		return nil, errors.New("AI 服务未配置")
	}

	models := []StoryAiModelOption{}
	providerIDs := make([]string, 0, len(aiCfg.Providers))
	for providerID := range aiCfg.Providers {
		providerIDs = append(providerIDs, providerID)
	}
	sort.Strings(providerIDs)
	for _, providerID := range providerIDs {
		provider := aiCfg.Providers[providerID]
		// 停用的模型源不进可选清单：留着它只会让人选到一个必然报错的模型。
		if provider.Disabled {
			continue
		}
		chatModels := make(map[string]bool, len(provider.Models))
		imageModels := make(map[string]bool, len(provider.ImageModels))
		modelNames := make(map[string]bool, len(provider.Models)+len(provider.ImageModels))
		for _, model := range provider.Models {
			if model != "" {
				chatModels[model] = true
				modelNames[model] = true
			}
		}
		for _, model := range provider.ImageModels {
			if model != "" {
				imageModels[model] = true
				modelNames[model] = true
			}
		}
		sortedModels := make([]string, 0, len(modelNames))
		for model := range modelNames {
			sortedModels = append(sortedModels, model)
		}
		sort.Strings(sortedModels)
		for _, model := range sortedModels {
			capabilities := make([]string, 0, 2)
			if chatModels[model] {
				capabilities = append(capabilities, "chat")
			}
			if imageModels[model] {
				capabilities = append(capabilities, "image")
			}
			directEdit := ResolveDesktopModelCapabilities(provider, model)
			models = append(models, StoryAiModelOption{
				ID:               providerID + ":" + model,
				Label:            providerID + " / " + model,
				Provider:         providerID,
				Model:            model,
				Capabilities:     capabilities,
				Vision:           directEdit.Vision,
				Tools:            directEdit.Tools,
				StructuredOutput: directEdit.StructuredOutput,
				ContextWindow:    directEdit.ContextWindow,
				MaxOutputTokens:  directEdit.MaxOutputTokens,
			})
		}
	}
	if len(models) == 0 {
		return nil, errors.New("AI 服务未配置")
	}

	return &StoryAiModelsResponseDTO{
		DefaultModel:      aiCfg.DefaultModel,
		DefaultImageModel: aiCfg.DefaultImageModel,
		Models:            models,
	}, nil
}

func (s *EditorAiService) GetProviderModels(providerID string) (*StoryAiModelsResponseDTO, error) {
	aiCfg := s.cfg.AI.NormalizedCopy()
	provider, ok := aiCfg.Providers[providerID]
	if !ok || provider.BaseURL == "" || provider.APIKey == "" {
		if s.logger != nil {
			s.logger.Warn(core.LogCategoryAI, "fetch_models_invalid_config", "获取模型失败：模型源配置不完整", "provider: "+providerID)
		}
		return nil, errors.New("AI 服务未配置")
	}

	url := strings.TrimRight(provider.BaseURL, "/") + "/models"
	if s.logger != nil {
		s.logger.Info(core.LogCategoryAI, "fetch_models_start", "开始获取模型列表", fmt.Sprintf("provider: %s\nurl: %s", providerID, url))
	}
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		if s.logger != nil {
			s.logger.Error(core.LogCategoryAI, "fetch_models_request_failed", "创建模型列表请求失败", fmt.Sprintf("provider: %s\nurl: %s\nerror: %v", providerID, url, err))
		}
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+provider.APIKey)

	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		if s.logger != nil {
			s.logger.Error(core.LogCategoryAI, "fetch_models_network_failed", "获取模型列表网络请求失败", fmt.Sprintf("provider: %s\nurl: %s\nerror: %v", providerID, url, err))
		}
		return nil, fmt.Errorf("获取模型列表失败: %w", err)
	}
	defer resp.Body.Close()

	body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxProviderModelsResponseBytes+1))
	if readErr != nil {
		if s.logger != nil {
			s.logger.Error(core.LogCategoryAI, "fetch_models_read_failed", "读取模型列表响应失败", fmt.Sprintf("provider: %s\nurl: %s\nstatus: %d\nerror: %v", providerID, url, resp.StatusCode, readErr))
		}
		return nil, fmt.Errorf("读取模型列表失败: %w", readErr)
	}
	if len(body) > maxProviderModelsResponseBytes {
		if s.logger != nil {
			s.logger.Error(core.LogCategoryAI, "fetch_models_response_too_large", "模型列表响应过大", fmt.Sprintf("provider: %s\nurl: %s\nstatus: %d\nlimitBytes: %d", providerID, url, resp.StatusCode, maxProviderModelsResponseBytes))
		}
		return nil, fmt.Errorf("获取模型列表失败: 响应超过 %d 字节", maxProviderModelsResponseBytes)
	}

	logBody, logBodyTruncated := truncateProviderModelsLogBody(body, provider.APIKey)
	responseDetails := fmt.Sprintf("provider: %s\nurl: %s\nstatus: %d\ncontentType: %s\nresponseBytes: %d\nresponseBodyTruncated: %t\nresponseBody:\n%s", providerID, url, resp.StatusCode, resp.Header.Get("Content-Type"), len(body), logBodyTruncated, logBody)

	if resp.StatusCode != http.StatusOK {
		if s.logger != nil {
			s.logger.Error(core.LogCategoryAI, "fetch_models_http_failed", "获取模型列表返回错误状态", responseDetails)
		}
		return nil, fmt.Errorf("获取模型列表失败 (%d): %s", resp.StatusCode, string(body))
	}

	var payload struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		if s.logger != nil {
			s.logger.Error(core.LogCategoryAI, "fetch_models_decode_failed", "解析模型列表响应失败", responseDetails+fmt.Sprintf("\nerror: %v", err))
		}
		return nil, fmt.Errorf("解析模型列表失败: %w", err)
	}

	models := []StoryAiModelOption{}
	for _, item := range payload.Data {
		if item.ID != "" {
			directEdit := ResolveDesktopModelCapabilities(provider, item.ID)
			models = append(models, StoryAiModelOption{
				ID:               providerID + ":" + item.ID,
				Label:            providerID + " / " + item.ID,
				Provider:         providerID,
				Model:            item.ID,
				Vision:           directEdit.Vision,
				Tools:            directEdit.Tools,
				StructuredOutput: directEdit.StructuredOutput,
				ContextWindow:    directEdit.ContextWindow,
				MaxOutputTokens:  directEdit.MaxOutputTokens,
			})
		}
	}
	if s.logger != nil {
		s.logger.Info(core.LogCategoryAI, "fetch_models_success", "模型列表获取成功", responseDetails+fmt.Sprintf("\nmodelCount: %d", len(models)))
	}

	return &StoryAiModelsResponseDTO{
		DefaultModel:      aiCfg.DefaultModel,
		DefaultImageModel: aiCfg.DefaultImageModel,
		Models:            models,
	}, nil
}

// GenerateImageStream serves the local image-generation endpoint. Text generation
// is orchestrated exclusively by the desktop frontend through @mo-gallery/ai-agent.
func (s *EditorAiService) GenerateImageStream(input EditorAiGenerateInput, w http.ResponseWriter) error {
	if !input.GenerateImage {
		return errors.New("文本生成已迁移到桌面前端 AI 编排层")
	}
	return s.handleImageGeneration(input, w)
}

func (s *EditorAiService) handleImageGeneration(input EditorAiGenerateInput, w http.ResponseWriter) error {
	// Validate and resolve the model before committing the SSE response headers.
	// Otherwise an early error is written after a 200 response and the frontend
	// sees an empty stream, leaving its optimistic assistant bubble "streaming".
	if input.ConversationID == "" {
		return errors.New("conversationId 不能为空")
	}
	var conversation db.AiConversation
	if err := s.persistenceDB().Select("id").Where("id = ?", input.ConversationID).First(&conversation).Error; err != nil {
		return errors.New("对话不存在")
	}
	imagePrompt := strings.TrimSpace(input.Prompt)
	if imagePrompt == "" {
		return errors.New("提示词不能为空")
	}
	userPrompt := strings.TrimSpace(input.UserPrompt)
	if userPrompt == "" {
		userPrompt = imagePrompt
	}
	size := normalizeImageSize(input.ImageSize)
	mask := strings.TrimSpace(input.Mask)
	if mask != "" && len(input.Images) != 1 {
		return errors.New("局部重绘需要且只需要一张参考图")
	}

	aiCfg := s.cfg.AI
	aiCfg.Normalize()
	// 图像模型只跟随「模型源」的默认图片模型（input.ImageModel 是用户显式覆盖）；
	// Agent 不再持有模型，因此这里不再回落到 agent.ImageModel。
	providerID, provider, activeModel, err := aiCfg.ResolveImageModel(input.ImageModel)
	if err != nil {
		return err
	}
	selectedImageModel := providerID + ":" + activeModel

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, canFlush := w.(http.Flusher)
	sendEvent := func(event string, payload interface{}) {
		data, _ := json.Marshal(payload)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
		if canFlush {
			flusher.Flush()
		}
	}

	// 经由 Agent 的 generate_image 工具调用进来时 SkipUserMessage 为真：这一轮的
	// 用户消息已经由对话轮次落过库，这里再写一条会在对话里留下两条一样的提问。
	if !input.SkipUserMessage {
		userMsg := db.AiMessage{
			ID:             cuid(),
			ConversationID: input.ConversationID,
			Role:           "user",
			Content:        userPrompt,
			Status:         "completed",
		}
		if input.Action != "" {
			userMsg.Action = &input.Action
		}
		if persistedImages, persistErr := s.PersistInputImages(input.Images, input.ConversationID); persistErr != nil {
			return persistErr
		} else if len(persistedImages) > 0 {
			metadata, _ := json.Marshal(map[string]interface{}{"images": persistedImages})
			userMsg.Metadata = datatypes.JSON(metadata)
		}
		if err := s.persistenceDB().Create(&userMsg).Error; err != nil {
			return fmt.Errorf("保存用户消息失败: %w", err)
		}
	}

	assistantMsg := db.AiMessage{
		ID:             cuid(),
		ConversationID: input.ConversationID,
		Role:           "assistant",
		Content:        "",
		Status:         "streaming",
		Model:          &selectedImageModel,
	}
	if input.Action != "" {
		assistantMsg.Action = &input.Action
	}
	if err := s.persistenceDB().Create(&assistantMsg).Error; err != nil {
		return fmt.Errorf("创建助手消息失败: %w", err)
	}

	updateStatus := func(status string) {
		s.persistenceDB().Model(&db.AiMessage{}).Where("id = ?", assistantMsg.ID).Update("content", status)
		sendEvent("status", status)
	}

	updateStatus("正在生成图片...")
	imageData, mimeType, revisedPrompt, err := s.generateImage(provider, imagePrompt, activeModel, size, input.Images, mask, updateStatus)
	if err != nil {
		s.markMessageFailed(assistantMsg.ID, err.Error())
		sendEvent("error", err.Error())
		return nil
	}

	updateStatus("正在保存本地文件...")
	localPath, err := s.saveImageToTemp(assistantMsg.ID, imageData, mimeType)
	if err != nil {
		s.markMessageFailed(assistantMsg.ID, err.Error())
		sendEvent("error", err.Error())
		return nil
	}

	metadata := AiImageMetadata{
		Type:          "image",
		LocalPath:     localPath,
		Prompt:        imagePrompt,
		Provider:      providerID,
		Model:         activeModel,
		Size:          size,
		MimeType:      mimeType,
		RevisedPrompt: revisedPrompt,
		GeneratedAt:   time.Now().Format(time.RFC3339),
		Source:        "desktop-ai",
		Masked:        mask != "",
	}

	if s.uploadService != nil {
		updateStatus("正在同步图片到共享存储...")
		if uploadResult, uploadErr := s.uploadService.UploadAiImage(localPath); uploadErr == nil {
			metadata.UploadedURL = &uploadResult.URL
			metadata.StorageKey = &uploadResult.Key
		} else {
			// Keep the local file as a fallback. Image generation itself succeeded,
			// so a temporary storage outage must not fail the completed message.
			updateStatus("共享存储上传失败，图片已保存在本机")
		}
	}
	metadataJSON, err := json.Marshal(metadata)
	if err != nil {
		s.markMessageFailed(assistantMsg.ID, err.Error())
		sendEvent("error", err.Error())
		return nil
	}

	content := "已生成图片"
	if err := s.persistenceDB().Model(&db.AiMessage{}).Where("id = ?", assistantMsg.ID).Updates(map[string]interface{}{
		"content":  content,
		"status":   "completed",
		"metadata": datatypes.JSON(metadataJSON),
	}).Error; err != nil {
		s.markMessageFailed(assistantMsg.ID, err.Error())
		sendEvent("error", err.Error())
		return nil
	}

	conversationUpdates := map[string]interface{}{
		"lastModel": selectedImageModel,
		"updatedAt": time.Now(),
	}
	if title := strings.TrimSpace(input.Title); title != "" {
		conversationUpdates["title"] = truncateString(title, 200)
	}
	s.persistenceDB().Model(&db.AiConversation{}).Where("id = ?", input.ConversationID).Updates(conversationUpdates)

	sendEvent("done", map[string]string{"messageId": assistantMsg.ID, "content": content})
	return nil
}

func persistableImageReferences(images []string) []string {
	result := make([]string, 0, len(images))
	for _, image := range images {
		normalized := strings.TrimSpace(image)
		if normalized == "" || strings.HasPrefix(strings.ToLower(normalized), "data:image/") {
			continue
		}
		result = append(result, normalized)
	}
	return result
}

func DownloadImage(url string) ([]byte, string, error) {
	return DownloadImageContext(context.Background(), url)
}

// DownloadImageContext 复用图片下载的大小与类型校验，允许调用方限制整次操作的期限。
func DownloadImageContext(ctx context.Context, url string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, "", err
	}
	// 与桌面端其它外链取图入口一致；部分图片 CDN 拒绝默认 Go HTTP 客户端标识。
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; MoGallery/1.0)")
	resp, err := (&http.Client{Timeout: 3 * time.Minute}).Do(req)
	// 部分图片 CDN / 本机代理在协商 HTTP/2 后直接断流。只对未收到响应的 EOF
	// 做一次 HTTP/1.1 GET 回退，不改全局 Transport，也不重试状态码或写请求。
	if (errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF)) && ctx.Err() == nil {
		if base, ok := http.DefaultTransport.(*http.Transport); ok {
			transport := base.Clone()
			transport.Protocols = new(http.Protocols)
			transport.Protocols.SetHTTP1(true)
			defer transport.CloseIdleConnections()
			resp, err = (&http.Client{Timeout: 3 * time.Minute, Transport: transport}).Do(req.Clone(ctx))
		}
	}
	if err != nil {
		return nil, "", fmt.Errorf("下载图片失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", fmt.Errorf("下载图片失败 (%d)", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 30*1024*1024+1))
	if err != nil {
		return nil, "", fmt.Errorf("读取图片失败: %w", err)
	}
	if len(data) > 30*1024*1024 {
		return nil, "", errors.New("图片超过 30MB 限制")
	}
	mimeType := strings.Split(resp.Header.Get("Content-Type"), ";")[0]
	if !IsAllowedImageMime(mimeType) {
		mimeType = http.DetectContentType(data)
	}
	if !IsAllowedImageMime(mimeType) {
		return nil, "", fmt.Errorf("不支持的图片类型: %s", mimeType)
	}
	return data, mimeType, nil
}

func (s *EditorAiService) DownloadMessageImageToFile(imageURL string, filePath string) error {
	if strings.TrimSpace(filePath) == "" {
		return errors.New("download path is required")
	}
	data, _, err := ReadImageInput(imageURL)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filePath, data, 0644); err != nil {
		return fmt.Errorf("save downloaded image: %w", err)
	}
	return nil
}

// CopyMessageImageToClipboard 把一张对话里的图片复制到系统剪贴板（写 CF_DIB + PNG 两条格式）。
//
// 走 Go 侧而不是渲染层的 navigator.clipboard：WebView2 里 ClipboardItem 写图片在部分
// 版本会被权限策略拒掉，而本仓库已有 Windows 剪贴板基础设施（local_library/clipboard_windows.go
// 里那套 CF_HDROP 的 GlobalAlloc/SetClipboardData），扩一条图片格式比赌浏览器 API 可靠。
// 取图复用 ReadImageInput（data URL 与 http(s) 都吃），解码与 DIB 编码都在 local_library 内完成。
func (s *EditorAiService) CopyMessageImageToClipboard(imageURL string) error {
	data, _, err := ReadImageInput(imageURL)
	if err != nil {
		return err
	}
	return local_library.CopyImageBytesToClipboard(data)
}

func (s *EditorAiService) saveImageToTemp(messageId string, imageData []byte, mimeType string) (string, error) {
	tempDir := aiImageTempDir()
	if err := os.MkdirAll(tempDir, 0755); err != nil {
		return "", fmt.Errorf("创建临时目录失败: %w", err)
	}
	ext := ExtensionForMime(mimeType)
	filePath := filepath.Join(tempDir, messageId+ext)
	if err := os.WriteFile(filePath, imageData, 0644); err != nil {
		return "", fmt.Errorf("保存图片失败: %w", err)
	}
	return filePath, nil
}

func (s *EditorAiService) GetImageDataURL(userID, messageId string) (string, error) {
	metadata, err := s.getImageMetadata(userID, messageId)
	if err != nil {
		return "", err
	}
	if metadata.UploadedURL != nil && *metadata.UploadedURL != "" {
		return *metadata.UploadedURL, nil
	}
	if err := validateAiImagePath(metadata.LocalPath); err != nil {
		return "", err
	}
	data, err := os.ReadFile(metadata.LocalPath)
	if err != nil {
		return "", fmt.Errorf("读取本地图片失败: %w", err)
	}
	mimeType := metadata.MimeType
	if !IsAllowedImageMime(mimeType) {
		mimeType = http.DetectContentType(data)
	}
	if !IsAllowedImageMime(mimeType) {
		return "", fmt.Errorf("不支持的图片类型: %s", mimeType)
	}
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

// SaveImageURLToAlbum 把一张「只有地址的图」保存到站点相册。
//
// 与 SaveImageToAlbum 的区别只在来源与落点：设计台的 AI 生图记录、局部重绘在客户端合成后的
// 结果都只拿得到一个 data URL（MO云 直连生成的那类则是官网云图地址），没有 messageId 可以
// 回查元数据，所以这里省掉「回写消息 metadata」那一段。取图与上传复用同一条链路。
func (s *EditorAiService) SaveImageURLToAlbum(imageURL string, title string, uploadService *media.UploadService) (*media.PhotoDTO, error) {
	if uploadService == nil {
		return nil, errors.New("上传服务未就绪")
	}
	data, mimeType, err := ReadImageInput(imageURL)
	if err != nil {
		return nil, err
	}
	tempDir := aiImageTempDir()
	if err := os.MkdirAll(tempDir, 0755); err != nil {
		return nil, fmt.Errorf("创建临时目录失败: %w", err)
	}
	tempFile, err := os.CreateTemp(tempDir, "ai-album-*"+ExtensionForMime(mimeType))
	if err != nil {
		return nil, fmt.Errorf("创建临时文件失败: %w", err)
	}
	tempPath := tempFile.Name()
	if _, err := tempFile.Write(data); err != nil {
		tempFile.Close()
		os.Remove(tempPath)
		return nil, fmt.Errorf("保存图片失败: %w", err)
	}
	if err := tempFile.Close(); err != nil {
		os.Remove(tempPath)
		return nil, fmt.Errorf("保存图片失败: %w", err)
	}
	defer os.Remove(tempPath)

	// 标题为空时别让上传链路回落到临时文件名（ai-album-xxxx），那会变成相册里的一张乱名照片。
	if strings.TrimSpace(title) == "" {
		title = "AI 生成"
	}
	result, err := uploadService.UploadFile(tempPath, media.UploadSettings{
		Title:      truncateString(title, 80),
		ShowFlag:   true,
		OriginFlag: "desktop-ai",
	}, "", nil)
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, errors.New("保存到相册失败")
	}
	if !result.Success || result.Photo == nil {
		if result.Error != "" {
			return nil, errors.New(result.Error)
		}
		return nil, errors.New("保存到相册失败")
	}
	return result.Photo, nil
}

func (s *EditorAiService) SaveImageToAlbum(userID, messageId string, uploadService *media.UploadService) (*media.PhotoDTO, error) {
	metadata, err := s.getImageMetadata(userID, messageId)
	if err != nil {
		return nil, err
	}
	if metadata.PhotoID != nil && *metadata.PhotoID != "" {
		return &media.PhotoDTO{ID: *metadata.PhotoID}, nil
	}
	if uploadService == nil {
		return nil, errors.New("上传服务未就绪")
	}
	localPath, err := s.ensureLocalImageFile(messageId, metadata)
	if err != nil {
		return nil, err
	}

	result, err := uploadService.UploadFile(localPath, media.UploadSettings{
		Title:      truncateString("AI 生成 - "+metadata.Prompt, 80),
		ShowFlag:   true,
		OriginFlag: "desktop-ai",
	}, "", nil)
	if err != nil {
		return nil, err
	}
	if result == nil || !result.Success || result.Photo == nil {
		if result != nil && result.Error != "" {
			return nil, errors.New(result.Error)
		}
		return nil, errors.New("保存到相册失败")
	}

	// Keep the shared ai-images URL stable after saving to the album. Legacy
	// local-only messages gain a remote URL from the newly created Photo record.
	if metadata.UploadedURL == nil || *metadata.UploadedURL == "" {
		photoURL := uploadService.ResolveURL(result.Photo.URL)
		metadata.UploadedURL = &photoURL
	}
	metadata.PhotoID = &result.Photo.ID
	metadataJSON, err := json.Marshal(metadata)
	if err != nil {
		return nil, err
	}
	if err := s.persistenceDB().Model(&db.AiMessage{}).Where("id = ?", messageId).Update("metadata", datatypes.JSON(metadataJSON)).Error; err != nil {
		return nil, fmt.Errorf("更新消息元数据失败: %w", err)
	}
	return result.Photo, nil
}

func (s *EditorAiService) SaveMessageImageToAlbum(userID, messageId string, imageURL string, uploadService *media.UploadService) (*media.PhotoDTO, error) {
	var message db.AiMessage
	if err := s.persistenceDB().Where("id = ?", messageId).First(&message).Error; err != nil {
		return nil, fmt.Errorf("查询消息失败: %w", err)
	}
	if len(message.Metadata) == 0 {
		return nil, errors.New("消息中没有图片")
	}

	var metadata map[string]interface{}
	if err := json.Unmarshal(message.Metadata, &metadata); err != nil {
		return nil, errors.New("消息图片元数据无效")
	}
	if metadataType, _ := metadata["type"].(string); metadataType == "image" {
		return s.SaveImageToAlbum(userID, messageId, uploadService)
	}

	images, ok := metadata["images"].([]interface{})
	if !ok {
		return nil, errors.New("消息中没有图片")
	}

	imageIndex := -1
	photoID := ""
	for index, item := range images {
		switch image := item.(type) {
		case string:
			// 前端回传的是归一化后的当前端口地址，库里存的是写入时的老端口地址，
			// 两边指向同一张图时字符串并不相等，按图片 ID 兜底匹配。
			if sameMessageImageReference(image, imageURL) {
				imageIndex = index
			}
		case map[string]interface{}:
			urlValue, _ := image["url"].(string)
			if sameMessageImageReference(urlValue, imageURL) {
				imageIndex = index
				photoID, _ = image["photoId"].(string)
			}
		}
		if imageIndex >= 0 {
			break
		}
	}
	if imageIndex < 0 {
		return nil, errors.New("图片不属于该消息")
	}
	if photoID != "" {
		return &media.PhotoDTO{ID: photoID}, nil
	}
	if uploadService == nil {
		return nil, errors.New("上传服务未就绪")
	}

	imageData, mimeType, err := readMessageImage(imageURL, uploadService)
	if err != nil {
		return nil, err
	}
	tempPath, err := s.saveImageToTemp(fmt.Sprintf("%s-%d", messageId, imageIndex), imageData, mimeType)
	if err != nil {
		return nil, err
	}
	defer os.Remove(tempPath)

	title := strings.TrimSpace(message.Content)
	if title == "" {
		title = "AI 对话图片"
	}
	result, err := uploadService.UploadFile(tempPath, media.UploadSettings{
		Title:      truncateString(title, 80),
		ShowFlag:   true,
		OriginFlag: "desktop-ai",
	}, "", nil)
	if err != nil {
		return nil, err
	}
	if result == nil || !result.Success || result.Photo == nil {
		if result != nil && result.Error != "" {
			return nil, errors.New(result.Error)
		}
		return nil, errors.New("保存到相册失败")
	}

	imageMetadata, isObject := images[imageIndex].(map[string]interface{})
	if !isObject {
		imageMetadata = map[string]interface{}{"url": imageURL}
	}
	imageMetadata["photoId"] = result.Photo.ID
	images[imageIndex] = imageMetadata
	metadata["images"] = images
	metadataJSON, err := json.Marshal(metadata)
	if err != nil {
		return nil, err
	}
	if err := s.persistenceDB().Model(&db.AiMessage{}).Where("id = ?", messageId).Update("metadata", datatypes.JSON(metadataJSON)).Error; err != nil {
		return nil, fmt.Errorf("更新消息元数据失败: %w", err)
	}
	return result.Photo, nil
}

func readMessageImage(imageURL string, uploadService *media.UploadService) ([]byte, string, error) {
	if strings.HasPrefix(imageURL, "data:") {
		separator := strings.IndexByte(imageURL, ',')
		if separator < 0 || !strings.HasSuffix(imageURL[:separator], ";base64") {
			return nil, "", errors.New("图片数据格式无效")
		}
		mimeType := strings.ToLower(strings.TrimPrefix(strings.TrimSuffix(imageURL[:separator], ";base64"), "data:"))
		if !IsAllowedImageMime(mimeType) {
			return nil, "", fmt.Errorf("不支持的图片类型: %s", mimeType)
		}
		data, err := base64.StdEncoding.DecodeString(imageURL[separator+1:])
		if err != nil {
			return nil, "", fmt.Errorf("解码图片失败: %w", err)
		}
		if len(data) == 0 || len(data) > 30*1024*1024 {
			return nil, "", errors.New("图片为空或超过 30MB 限制")
		}
		return data, mimeType, nil
	}

	// 回环持久化图片引用：直接读本地库，别去碰那个可能已经失效的旧端口。
	if id, ok := inputImageIDFromLoopbackURL(imageURL); ok {
		if data, mimeType, err := ReadLoopbackInputImage(id); err == nil {
			return data, mimeType, nil
		}
	}

	resolvedURL := imageURL
	if strings.HasPrefix(imageURL, "/") && uploadService != nil {
		resolvedURL = uploadService.ResolveURL(imageURL)
	}
	if !strings.HasPrefix(resolvedURL, "http://") && !strings.HasPrefix(resolvedURL, "https://") {
		return nil, "", errors.New("不支持的图片地址")
	}
	return DownloadImage(resolvedURL)
}

// PersistInputImages stores data URLs in editor-ai.db and returns stable
// loopback URLs that can be rendered after the conversation is reopened.
// Remote URLs are kept as-is because they are already persistence-safe.
// The variadic conversation ID preserves compatibility with older callers.
func (s *EditorAiService) PersistInputImages(images []string, conversationIDs ...string) ([]string, error) {
	conversationID := ""
	if len(conversationIDs) > 0 {
		conversationID = strings.TrimSpace(conversationIDs[0])
	}
	if conversationID != "" {
		var exists db.AiConversation
		if err := s.persistenceDB().Select("id").Where("id = ?", conversationID).First(&exists).Error; err != nil {
			return nil, errors.New("对话不存在")
		}
	}
	result := make([]string, 0, len(images))
	for index, source := range images {
		normalized := strings.TrimSpace(source)
		if normalized == "" {
			continue
		}
		if !strings.HasPrefix(strings.ToLower(normalized), "data:image/") {
			// 非 data: 的引用（远端地址或已持久化的回环地址）原样保留；回环地址的旧端口
			// 会在读取时由 toMessageDTO 统一改写成当前端口，这里不必也不该改动。
			result = append(result, normalized)
			continue
		}

		data, mimeType, err := ReadImageInput(normalized)
		if err != nil {
			return nil, fmt.Errorf("保存参考图片 %d 失败: %w", index+1, err)
		}
		image := db.AiInputImage{ID: cuid(), ConversationID: conversationID, MimeType: mimeType, Data: data}
		if err := s.persistenceDB().Create(&image).Error; err != nil {
			return nil, fmt.Errorf("保存参考图片 %d 失败: %w", index+1, err)
		}
		// 引用写成「当前端口的回环地址」而不是相对路径：前端要用它做 <img src> 渲染，
		// 相对路径会落到 WebView 自身的资源域而非本地 HTTP 服务。
		// 端口只是渲染用的传输细节——读写两侧都按图片 ID 解析（ReadImageInput /
		// readMessageImage），读取时 toMessageDTO 还会把旧端口改写成当前端口，
		// 因此即便应用重启后端口变了，这张图依然可渲染、可复制、可下载。
		result = append(result, fmt.Sprintf("http://127.0.0.1:%d%s%s", s.httpPort, inputImagePathPrefix, image.ID))
	}
	return result, nil
}

// ReadPersistedInputImage serves images stored by PersistInputImages.
func (s *EditorAiService) ReadPersistedInputImage(filename string) ([]byte, string, error) {
	return readPersistedInputImage(s.persistenceDB(), filename)
}

// readPersistedInputImage 是 ReadPersistedInputImage 的实现，抽出成按数据库句柄的函数，
// 这样依赖进程全局 db.AiDB 的取图路径（ReadImageInput）也能复用同一套读取与校验逻辑。
func readPersistedInputImage(database *gorm.DB, filename string) ([]byte, string, error) {
	id := strings.TrimSpace(filename)
	if id == "" || filepath.Base(id) != id {
		return nil, "", errors.New("参考图片地址无效")
	}
	var image db.AiInputImage
	if err := database.Where("id = ?", id).First(&image).Error; err != nil {
		// Keep previously persisted conversations readable after upgrading.
		if !strings.HasPrefix(id, "input-") {
			return nil, "", err
		}
		path := filepath.Join(aiImageTempDir(), id)
		if pathErr := validateAiImagePath(path); pathErr != nil {
			return nil, "", err
		}
		data, readErr := os.ReadFile(path)
		if readErr != nil {
			return nil, "", err
		}
		mimeType := http.DetectContentType(data)
		if !IsAllowedImageMime(mimeType) {
			return nil, "", errors.New("参考图片类型不受支持")
		}
		return data, mimeType, nil
	}
	if !IsAllowedImageMime(image.MimeType) || len(image.Data) == 0 || len(image.Data) > 30*1024*1024 {
		return nil, "", errors.New("参考图片类型不受支持")
	}
	return image.Data, image.MimeType, nil
}

func (s *EditorAiService) ensureLocalImageFile(messageId string, metadata *AiImageMetadata) (string, error) {
	if metadata.LocalPath != "" {
		if err := validateAiImagePath(metadata.LocalPath); err == nil {
			if _, statErr := os.Stat(metadata.LocalPath); statErr == nil {
				return metadata.LocalPath, nil
			}
		}
	}
	if metadata.UploadedURL == nil || *metadata.UploadedURL == "" {
		return "", errors.New("图片在本机不存在，且没有可下载的共享存储地址")
	}

	data, mimeType, err := DownloadImage(*metadata.UploadedURL)
	if err != nil {
		return "", fmt.Errorf("下载共享存储图片失败: %w", err)
	}
	localPath, err := s.saveImageToTemp(messageId, data, mimeType)
	if err != nil {
		return "", err
	}
	metadata.LocalPath = localPath
	metadata.MimeType = mimeType
	return localPath, nil
}

func (s *EditorAiService) getImageMetadata(_ string, messageId string) (*AiImageMetadata, error) {
	var message db.AiMessage
	if err := s.persistenceDB().Where("id = ?", messageId).First(&message).Error; err != nil {
		return nil, fmt.Errorf("查询消息失败: %w", err)
	}
	var metadata AiImageMetadata
	if len(message.Metadata) == 0 || json.Unmarshal(message.Metadata, &metadata) != nil || metadata.Type != "image" {
		return nil, errors.New("不是图片消息")
	}
	if metadata.LocalPath == "" && (metadata.UploadedURL == nil || *metadata.UploadedURL == "") {
		return nil, errors.New("图片路径不存在")
	}
	return &metadata, nil
}

func aiImageTempDir() string {
	return filepath.Join(config.ConfigDir(), "temp", "ai-images")
}

func validateAiImagePath(path string) error {
	if path == "" {
		return errors.New("本地图片路径为空")
	}
	absPath, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	absBase, err := filepath.Abs(aiImageTempDir())
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(absBase, absPath)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return errors.New("图片路径不在 AI 临时目录内")
	}
	if !isAllowedImageExt(filepath.Ext(absPath)) {
		return fmt.Errorf("不支持的图片扩展名: %s", filepath.Ext(absPath))
	}
	return nil
}

func normalizeImageSize(size string) string {
	switch size {
	case "1024x1024", "1024x1792", "1792x1024":
		return size
	default:
		return "1024x1024"
	}
}

func ExtensionForMime(mimeType string) string {
	switch mimeType {
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/avif":
		return ".avif"
	}
	if exts, err := mime.ExtensionsByType(mimeType); err == nil && len(exts) > 0 {
		return exts[0]
	}
	return ".png"
}

func IsAllowedImageMime(mimeType string) bool {
	switch strings.ToLower(mimeType) {
	case "image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "image/avif":
		return true
	default:
		return false
	}
}

func isAllowedImageExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif":
		return true
	default:
		return false
	}
}

func truncateString(value string, maxLen int) string {
	runes := []rune(value)
	if len(runes) <= maxLen {
		return value
	}
	return string(runes[:maxLen])
}

func (s *EditorAiService) markMessageFailed(messageId, errMsg string) {
	s.persistenceDB().Model(&db.AiMessage{}).Where("id = ?", messageId).Updates(map[string]interface{}{
		"status": "failed",
		"error":  errMsg,
	})
}

func toConversationDTO(c db.AiConversation) EditorAiConversationDTO {
	dto := EditorAiConversationDTO{
		ID:              c.ID,
		ScopeID:         c.ScopeID,
		Workspace:       c.Workspace,
		WorkspaceTarget: c.WorkspaceTarget,
		Title:           c.Title,
		Summary:         c.Summary,
		LastModel:       c.LastModel,
		SystemPrompt:    c.SystemPrompt,
		AgentKind:       c.AgentKind,

		ForkedFromConversationID: c.ForkedFromConversationID,
		ForkedFromMessageID:      c.ForkedFromMessageID,
		ForkedFromTitle:          c.ForkedFromTitle,

		CreatedAt: c.CreatedAt.Format(time.RFC3339),
		UpdatedAt: c.UpdatedAt.Format(time.RFC3339),
	}
	return dto
}

func (s *EditorAiService) toMessageDTO(m db.AiMessage) EditorAiMessageDTO {
	dto := EditorAiMessageDTO{
		ID:             m.ID,
		ConversationID: m.ConversationID,
		Role:           m.Role,
		Content:        m.Content,
		Status:         m.Status,
		Model:          m.Model,
		Action:         m.Action,
		Error:          m.Error,
		CreatedAt:      m.CreatedAt.Format(time.RFC3339Nano),
	}
	if len(m.Metadata) > 0 {
		var meta interface{}
		decoder := json.NewDecoder(bytes.NewReader(m.Metadata))
		decoder.UseNumber()
		_ = decoder.Decode(&meta)
		// 持久化时写进 metadata 的回环地址带着「当时的」随机端口，应用重启后那个
		// 端口已经不存在了。这里统一改写成当前进程的端口，旧会话才能继续渲染和复制。
		normalizeMetadataImageURLs(meta, s.httpPort)
		dto.Metadata = meta
	}
	return dto
}

func strPtr(s string) *string {
	return &s
}

// cuid 生成类似 Prisma cuid() 的 ID
func cuid() string {
	b := make([]byte, 12)
	rand.Read(b)
	return fmt.Sprintf("c%x", b)
}

// ─── 编辑器内单图改图（不落会话） ────────────────────────────

// EditorImageEditInput 是编辑器里「对单张图做二次编辑」的入参。
//
// 与 EditorAiGenerateInput 的关键差别是**没有 conversationId**：改一张素材是操作，
// 不是一次对话。走 /ai/generate 会强制建一条 user + assistant 消息，于是每改一张图，
// AI 对话列表里就多出一段用户从没开过的对话 —— 所以这里单独开一条路。
type EditorImageEditInput struct {
	Prompt     string `json:"prompt"`
	ImageModel string `json:"imageModel,omitempty"`
	ImageSize  string `json:"imageSize,omitempty"`
	Title      string `json:"title,omitempty"`
	// Images 是参考图：单图改图时是那张源图，纯文生图时为空。
	// 接受 data URL（编辑器把本地图读成 data URL 传进来），也接受远程地址。
	Images []string `json:"images,omitempty"`
	// Mask 是局部重绘蒙版（PNG data URL，透明处才重绘），与 Images 恰好一张配对。
	Mask string `json:"mask,omitempty"`
}

// EditorImageEditResult 是改图的产物：已经落成一张站点相册里的 Photo，
// 前端拿到 photoId / url 就能直接写进正文的媒体卡。
type EditorImageEditResult struct {
	PhotoID      string `json:"photoId"`
	URL          string `json:"url"`
	ThumbnailURL string `json:"thumbnailUrl,omitempty"`
	Width        int    `json:"width"`
	Height       int    `json:"height"`
}

// EditImage 跑一次改图 / 生图，并把结果登记成相册里的一张新照片。
//
// 刻意**不改写原图**：产物是新增的一张 Photo。改图不可逆，而原图可能已经被别的
// 文章、纸刊、相册引用；就地覆盖会让那些引用一起变样。要替换就在正文里换掉那张卡。
//
// 状态经 onStatus 回调实时汇报（「正在生成图片…」「正在保存…」），让前端能给
// 进度提示，而不是干等一个不知道要多久的请求。
func (s *EditorAiService) EditImage(input EditorImageEditInput, onStatus func(string)) (*EditorImageEditResult, error) {
	prompt := strings.TrimSpace(input.Prompt)
	if prompt == "" {
		return nil, errors.New("提示词不能为空")
	}
	size := normalizeImageSize(input.ImageSize)
	mask := strings.TrimSpace(input.Mask)
	if mask != "" && len(input.Images) != 1 {
		return nil, errors.New("局部重绘需要且只需要一张参考图")
	}

	aiCfg := s.cfg.AI
	aiCfg.Normalize()
	// 与 /ai/generate 同一个口径：模型由用户的模型源决定，input.ImageModel 只是显式覆盖。
	// providerID 在这里用不上 —— 它只服务于「把 provider:model 记进消息元数据」，
	// 而这条链路不落会话、也没有消息可记。
	_, provider, activeModel, err := aiCfg.ResolveImageModel(input.ImageModel)
	if err != nil {
		return nil, err
	}

	if onStatus != nil {
		onStatus("正在生成图片...")
	}
	imageData, mimeType, _, err := s.generateImage(provider, prompt, activeModel, size, input.Images, mask, onStatus)
	if err != nil {
		return nil, err
	}

	if onStatus != nil {
		onStatus("正在保存到相册...")
	}
	// 复用「只拿得到一个 data URL」那条保存链路：它自己写临时文件、上传、建 Photo 行，
	// 最后把整条 PhotoDTO 交回来 —— 正好是媒体卡要的东西，不必再手搓一遍登记逻辑。
	photo, err := s.SaveImageURLToAlbum(
		"data:"+mimeType+";base64,"+base64.StdEncoding.EncodeToString(imageData),
		imageEditPhotoTitle(input.Title, prompt),
		s.uploadService,
	)
	if err != nil {
		return nil, err
	}

	result := &EditorImageEditResult{PhotoID: photo.ID, Width: photo.Width, Height: photo.Height}
	// URL 走与相册一致的解析：存储后端可能只给相对路径，媒体卡需要能直接渲染的地址。
	if s.uploadService != nil {
		result.URL = s.uploadService.ResolveURL(photo.URL)
		if photo.ThumbnailURL != nil {
			result.ThumbnailURL = s.uploadService.ResolveURL(*photo.ThumbnailURL)
		}
	}
	if result.URL == "" {
		result.URL = photo.URL
	}
	if result.URL == "" {
		return nil, errors.New("图片已保存但地址不可用")
	}
	return result, nil
}

// imageEditPhotoTitle 给相册里这张新照片起个认得出的名字。
// 优先用前端给的标题（通常是「XX 改图」），否则截一段提示词 —— 不是正文文案，
// 只是让人在资源库里一眼看出这张图是怎么来的。
func imageEditPhotoTitle(title, prompt string) string {
	if trimmed := strings.TrimSpace(title); trimmed != "" {
		return truncateString(trimmed, 80)
	}
	return truncateString("AI 改图 - "+prompt, 80)
}
