package config

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Config 应用配置
type Config struct {
	// 配置加载/保存路径，不参与序列化。为空时 Save 回退到默认路径。
	path string

	Database  DatabaseConfig  `json:"database"`
	API       APIConfig       `json:"api"`
	UI        UIConfig        `json:"ui"`
	AI        AIConfig        `json:"ai"`
	Official  OfficialConfig  `json:"official"`
	Log       LogConfig       `json:"log"`
	Articles  ArticlesConfig  `json:"articles"`
	Node      NodeConfig      `json:"node"`
	Embedding EmbeddingConfig `json:"embedding"`

	// Cloud 云端入口（资源库「云端」、上传等）当前使用的云服务。
	// 单独成组，避免它的类型名把上面几个字段的对齐列拉长。
	Cloud CloudServiceConfig `json:"cloud"`

	// BrowserBridge 浏览器扩展集成。默认关闭 —— 它会在回环地址上开一个
	// HTTP 服务，属于需要用户明确同意的能力。
	BrowserBridge BrowserBridgeConfig `json:"browserBridge"`
}

// BrowserBridgeConfig 浏览器扩展本地桥。
type BrowserBridgeConfig struct {
	// Enabled 是否启用。关闭时不监听任何端口。
	Enabled bool `json:"enabled"`
}

// NodeConfig 本机 Node 运行时的选择。
//
// 运行时本身不再随安装包分发：宿主按「应用包内 → 官方下载 → 系统 PATH」解析，
// 这里只保存用户的授权决定，因此不会参与任何云端同步。
type NodeConfig struct {
	// AllowSystemNode 允许把系统 PATH 上的 Node 当作兜底运行时。默认关闭：
	// 打开后插件与人脸推理会跑在一个未经官方哈希校验的二进制上。
	AllowSystemNode bool `json:"allow_system_node,omitempty"`
}

// 语义检索（embedding）的编码后端标识。
const (
	// EmbeddingBackendLocal 用 embedding@1 插件在本机跑 ONNX 模型（默认）。
	EmbeddingBackendLocal = "local"
	// EmbeddingBackendRemote 把编码交给模型站的 HTTP 接口（/v1/embeddings 一类）。
	EmbeddingBackendRemote = "remote"
)

// EmbeddingConfig 语义检索的编码后端选择。
//
// 与 AI 那套 providers 故意分开：对话模型和向量模型是两件商品（同一条 Key 常常只
// 支持其中一半），塞进一个列表用户就没法表达「聊天用甲、向量用乙」。
type EmbeddingConfig struct {
	Backend string                `json:"backend,omitempty"`
	Local   EmbeddingLocalConfig  `json:"local,omitempty"`
	Remote  EmbeddingRemoteConfig `json:"remote,omitempty"`
}

// EmbeddingLocalConfig 本地编码器自己的选项（远程后端不看这一段）。
type EmbeddingLocalConfig struct {
	// Variant 是本地权重的精度档位（q4 / quantized / fp32）。空字符串表示「用插件
	// 自己的默认档」，这样旧配置不需要迁移，插件升级换了默认档也不会被旧值钉死。
	//
	// 档位进 model_version 的派生串，换档等于换一个向量空间：旧空间不删不坏，但检索
	// 不会选中它，所以切档后必须重建索引。设置页会把这句话写在档位选择器下面。
	Variant string `json:"variant,omitempty"`
}

// EmbeddingRemoteConfig 一个 OpenAI / Cohere / Jina 风格的向量端点。
type EmbeddingRemoteConfig struct {
	// Protocol 是请求体的方言：openai（默认，/embeddings + {model,input}）、
	// cohere（/embed + input_type）或 jina（/embeddings + task）。
	Protocol string `json:"protocol,omitempty"`
	BaseURL  string `json:"base_url,omitempty"`
	APIKey   string `json:"api_key,omitempty"`
	Model    string `json:"model,omitempty"`
	// Dim 是端点返回的原生维度。0 表示「还没测」：连接测试会写回它，索引时也会现探
	// 一次。它进 model_version，所以填错等于凭空换了一个向量空间。
	Dim int `json:"dim,omitempty"`
	// Images 表示这个端点也吃图像输入（目前只有 Cohere v2 与 Jina 支持）。关掉时语义
	// 检索只走文本路径，以图搜图会明确报错，而不是拿文本向量凑一个看似合理的分数。
	Images bool `json:"images,omitempty"`
	// DocumentPrefix / QueryPrefix 是两条路径各自的指令前缀（BGE / gte / m3 这类模型
	// 需要）。Cohere 的 input_type 与 Jina 的 task 走协议字段，不用填这里。
	DocumentPrefix string `json:"document_prefix,omitempty"`
	QueryPrefix    string `json:"query_prefix,omitempty"`
	// Concurrency 是在飞的 HTTP 请求数上限（归一化到 1..8）。模型站限流时调小。
	Concurrency int `json:"concurrency,omitempty"`
}

// NormalizeEmbeddingBackend 归一化后端标识。未知值一律回落本地：配置文件被外部改坏时
// 应该还能用，而不是让语义检索整个消失。
func NormalizeEmbeddingBackend(backend string) string {
	if strings.TrimSpace(backend) == EmbeddingBackendRemote {
		return EmbeddingBackendRemote
	}
	return EmbeddingBackendLocal
}

// EmbeddingConcurrency 归一化并发上限。默认 4：足够把 HTTP 往返摊薄，又不会一上来就
// 撞到大多数模型站的限流。
func EmbeddingConcurrency(value int) int {
	if value <= 0 {
		return 4
	}
	if value > 8 {
		return 8
	}
	return value
}

type OfficialConfig struct {
	BaseURL       string `json:"base_url"`
	Token         string `json:"token,omitempty"`          // AES-256-GCM 加密的官方账号 JWT
	SavedUsername string `json:"saved_username,omitempty"` // 「记住登录」保存的账号名
	// 「记住登录」保存的账号密码（AES-256-GCM 加密）。退出登录不清除它，
	// 只由登录时未勾选「记住登录」来清除，见 App.clearOfficialSession。
	SavedPassword string `json:"saved_password,omitempty"`
	RememberLogin bool   `json:"remember_login"`
	// BaseURLMigrated 记录「官方站地址默认值」的一次性迁移是否已经跑过。
	// 迁移只对一字不差是旧开发机默认值的配置生效一次，之后就再也不看 BaseURL：
	// 手动填回旧地址（例如开发者要连本机 3001 端的官方站）会被原样保留。
	// 注意：默认配置里必须是 false，否则已存在的配置文件（缺这个键）反而不迁移。
	BaseURLMigrated bool `json:"base_url_migrated,omitempty"`
}

// 云服务标识：self = 自部署站点（走 services/proxy.go 代理到站点 /api），
// mo = MO云（官网 mo-gallery-offical 的 /api/cloud/*）。
const (
	CloudServiceSelf = "self"
	CloudServiceMO   = "mo"
)

// ArticlesConfig 文章创作工作区。
//
// 文章创作（叙事/博客）以「一篇文章一个文件夹」的形式存放在这里：正文与
// 自带素材走真实文件，素材关联（本地资源库、云端照片）落在 drafts.db 的
// 关联表里。路径可配置，是为了让用户能指向同步盘（坚果云/OneDrive）实现
// 本地优先的跨机同步。
type ArticlesConfig struct {
	// WorkspacePath 文章工作区绝对路径。留空表示使用配置目录下的 articles/。
	WorkspacePath string `json:"workspace_path,omitempty"`
}

// ArticleWorkspaceDir 返回文章工作区目录。
//
// 一定返回可用路径：未配置时回落到配置目录下的 articles/，不返回空串，
// 免得调用方各自兜底。
func (c *Config) ArticleWorkspaceDir() string {
	if c != nil {
		if path := strings.TrimSpace(c.Articles.WorkspacePath); path != "" {
			return filepath.Clean(path)
		}
	}
	return Paths().Articles
}

// DefaultArticleWorkspaceDir 返回未配置时的默认文章工作区目录。
func DefaultArticleWorkspaceDir() string {
	return Paths().Articles
}

// CloudServiceConfig 记录云端入口当前使用的云服务。空值与未知值一律回落成
// 自部署站点：配置文件被外部改坏时不应该把云端入口整个打不开。
type CloudServiceConfig struct {
	Service string `json:"service"`
}

// NormalizeCloudService 归一化云服务标识。
func NormalizeCloudService(service string) string {
	if strings.TrimSpace(service) == CloudServiceMO {
		return CloudServiceMO
	}
	return CloudServiceSelf
}

// AIConfig AI 服务配置
type AIConfig struct {
	BaseURL           string                      `json:"base_url,omitempty"`            // 旧版单源配置
	APIKey            string                      `json:"api_key,omitempty"`             // 旧版单源配置
	Model             string                      `json:"model,omitempty"`               // 旧版单源配置
	DefaultModel      string                      `json:"default_model"`                 // provider:model
	DefaultImageModel string                      `json:"default_image_model,omitempty"` // provider:model
	DefaultAgentID    string                      `json:"default_agent_id,omitempty"`
	Providers         map[string]AIProviderConfig `json:"providers"`
	Agents            []AIAgentProfile            `json:"agents,omitempty"`
	// Experts 是「专家」：只描述**这个对话由谁来思考**（人设 + 方法），不绑定运行时。
	// 与 Agents 正交：同一个专家可以跑在 MO Agent 或任意外部 CLI 上，
	// 换运行时不该换掉「谁在回答」。见 AIExpertProfile。
	Experts []AIExpertProfile `json:"experts,omitempty"`
	// DefaultExpertID 是新建对话默认选中的专家；空表示「不指定」（沿用旧行为）。
	DefaultExpertID string `json:"default_expert_id,omitempty"`
	// Prompts 是「系统设置 · AI · 提示词管理」里被用户改过的提示词（键=提示词 id，值=正文）。
	// 没被改过的提示词不落在这里，默认文案由前端目录提供，因此这里只当作不透明 map 持久化。
	Prompts     map[string]string `json:"prompts,omitempty"`
	SceneModels map[string]string `json:"scene_models,omitempty"`
	// Search 是「系统设置 · AI · 网络搜索」的通道配置。Provider 为空表示未启用，
	// 此时 web_search 工具根本不会挂到模型面前（而不是挂上了再报错）。
	Search AISearchConfig `json:"search,omitempty"`
	// AgentPermissionMode 是 Agent 业务操作的统一权限档位（read-only / confirm /
	// full-access）。它约束的是应用内的业务写入（文章、资源库、影集、发布……），
	// 与外部 CLI 自己的沙箱档位（AIAgentProfile.ExternalPermissionMode）各管一段。
	AgentPermissionMode string `json:"agent_permission_mode,omitempty"`
}

// AISearchConfig 网络搜索通道配置。
//
// 检索必须由一个真正出网的第三方服务完成，各家请求形态互不相同，所以这里只存
// 「选哪家 + 凭据 + 结果条数」，具体协议在 services/web_search.go：
//   - bocha   博查，国内直连，必须有 APIKey；
//   - tavily  海外常用，必须有 APIKey；
//   - searxng 自建实例，必须有 BaseURL，APIKey 一般留空；
//   - jina    s.jina.ai，免密钥也能用（有速率限制），填了 key 更稳；
//   - exa     exa.ai 的语义检索，必须有 APIKey，返回带正文片段的结果。
//
// Provider 为空即「关闭」：工具不出现，模型无从得知自己能联网。
type AISearchConfig struct {
	Provider   string `json:"provider,omitempty"`
	APIKey     string `json:"api_key,omitempty"`
	BaseURL    string `json:"base_url,omitempty"`
	MaxResults int    `json:"max_results,omitempty"`
}

// 网络搜索通道标识。取值会写进配置文件，改名等于让老用户的选择失效。
const (
	AISearchProviderBocha   = "bocha"
	AISearchProviderTavily  = "tavily"
	AISearchProviderSearXNG = "searxng"
	AISearchProviderJina    = "jina"
	AISearchProviderExa     = "exa"

	// AISearchDefaultMaxResults 是没填条数时的默认值。
	AISearchDefaultMaxResults = 5
	// AISearchMaxResultsLimit 是条数上限：再多只会把 token 塞满上下文窗口。
	AISearchMaxResultsLimit = 10
)

// AISearchProviders 返回支持的通道标识，顺序即设置页下拉顺序（国内可直连的在前）。
func AISearchProviders() []string {
	return []string{
		AISearchProviderBocha,
		AISearchProviderJina,
		AISearchProviderSearXNG,
		AISearchProviderTavily,
		AISearchProviderExa,
	}
}

// NormalizeAISearchProvider 把任意值归一成已知通道；空值与未知值都返回空（=关闭），
// 这样手工改坏配置的后果是「搜索不可用」，而不是「发到某个意外的地方」。
func NormalizeAISearchProvider(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	for _, provider := range AISearchProviders() {
		if provider == value {
			return provider
		}
	}
	return ""
}

// Enabled 报告这条通道是否已配置好。注意它只回答「选了哪家」，
// 凭据是否齐全由各家的请求函数在真正调用时校验。
func (s AISearchConfig) Enabled() bool {
	return s.Provider != ""
}

// Normalize 清理搜索通道配置。关闭状态下保留凭据与地址：用户只是想暂时关掉，
// 下次打开不该让他重新粘一遍 key。
func (s *AISearchConfig) Normalize() {
	s.Provider = NormalizeAISearchProvider(s.Provider)
	s.APIKey = strings.TrimSpace(s.APIKey)
	s.BaseURL = strings.TrimRight(strings.TrimSpace(s.BaseURL), "/")
	if s.MaxResults <= 0 {
		s.MaxResults = AISearchDefaultMaxResults
	}
	if s.MaxResults > AISearchMaxResultsLimit {
		s.MaxResults = AISearchMaxResultsLimit
	}
}

// AIExpertProfile 是「专家」：**谁来思考**，而不是**用什么执行**。
//
// 它与 AIAgentProfile 正交，两者在输入区是两个独立入口：
//   - Experts 决定人设与方法（这段 system_prompt、建议的模型与思考强度）；
//   - Agents 决定运行时后端（MO Agent / Mastra / Claude Code / Codex / opencode）。
//
// 拆开的原因：以前每条 Agent 记录同时装着「人设」与「后端」，于是换后端等于换掉
// 回答的人，一个对话里只能锁死一位；现在换专家只是换一种工作方式，不涉及上下文
// 作者身份，随时可切，只有**运行时**在发出第一条消息后锁定。
//
// 一条专家**不持有凭据**，也不持有可执行文件路径 —— 那些归 Agent 与供应商所有。
type AIExpertProfile struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Enabled      bool     `json:"enabled"`
	SystemPrompt string   `json:"system_prompt,omitempty"`
	SkillIDs     []string `json:"skill_ids"`
	/** 建议的模型（provider:model）；空表示跟随所选 Agent / 模型源。 */
	SuggestedModel string `json:"suggested_model,omitempty"`
	/** 建议的思考强度（default/low/medium/high）；空表示不指定。 */
	SuggestedReasoningEffort string `json:"suggested_reasoning_effort,omitempty"`
	/** 一句话说明这个专家擅长什么，仅用于选择浮层的副标题。 */
	Tagline string `json:"tagline,omitempty"`
}

// AIAgentProfile describes a reusable Agent routing policy. Models are stored
// as provider:model references; credentials remain owned by AIProviderConfig.
type AIAgentProfile struct {
	ID               string  `json:"id"`
	Name             string  `json:"name"`
	Enabled          bool    `json:"enabled"`
	Backend          string  `json:"backend,omitempty"`
	PrimaryModel     string  `json:"primary_model"`
	TextModel        string  `json:"text_model,omitempty"`
	ImageModel       string  `json:"image_model,omitempty"`
	VisionModel      string  `json:"vision_model,omitempty"`
	VisionOutputMode string  `json:"vision_output_mode,omitempty"`
	SystemPrompt     string  `json:"system_prompt,omitempty"`
	MaxSteps         int     `json:"max_steps,omitempty"`
	Temperature      float64 `json:"temperature,omitempty"`

	// External* 只在 Backend == external 时有意义，描述一个用户本机已安装的
	// CLI coding agent。凭据归该 CLI 自己的配置所有，Desktop 不持有也不注入。
	//
	// ExternalExecutable 必须是可直接 CreateProcess 的绝对路径（原生 exe，或
	// node 这类解释器）；npm/pnpm 生成的 .cmd/.ps1 包装脚本不能作为它，因为
	// Windows 无法直接启动脚本，解析结果放在 ExternalExecutableArgs 里。
	// 工作目录不在 profile 里：外部 CLI 没有「用户自己选一个目录」这个概念
	// （内建 Agent 也没有），目录按每一轮的使用场景解析，见
	// services.AgentWorkspaceLibrary / AgentWorkspaceArticle。
	ExternalKind           string   `json:"external_kind,omitempty"`
	ExternalExecutable     string   `json:"external_executable,omitempty"`
	ExternalExecutableArgs []string `json:"external_executable_args,omitempty"`
	ExternalModel          string   `json:"external_model,omitempty"`
	ExternalPermissionMode string   `json:"external_permission_mode,omitempty"`
}

const (
	AIAgentBackendExternal = "external"
	// AIAgentBackendMastra 是随包的 Mastra 后端：一个常驻的本地 Node 服务
	// （runtime/mastra，dist/index.js），每轮只发一次 HTTP 请求，模型经桌面本地
	// /v1 代理走。进程由 Go 侧 supervisor 拉起并复用，不再每轮 spawn。
	AIAgentBackendMastra = "mastra"
	// 外部 CLI Agent 的内置预设。每个预设对应一个本机已安装的 CLI coding
	// agent，由 Desktop 以子进程方式驱动。
	AIAgentExternalKindClaudeCode = "claude-code"
	AIAgentExternalKindCodex      = "codex"
	AIAgentExternalKindOpenCode   = "opencode"

	// 外部 CLI Agent 的权限档位。取值与 services/agent_runtime 的 Permission*
	// 常量一一对应；config 不能反向依赖 services，因此在此独立定义，由测试
	// 保证两边一致。
	AIAgentPermissionReadOnly         = "read-only"
	AIAgentPermissionWorkspaceWrite   = "workspace-write"
	AIAgentPermissionDangerFullAccess = "danger-full-access"

	// Agent 业务操作权限：应用自己执行的写入闸门。取值刻意独立于外部 CLI 的沙箱
	// 档位：CLI 只管它对文件系统的访问，这里管的是应用业务接口。
	AIAgentOperationPermissionReadOnly   = "read-only"
	AIAgentOperationPermissionConfirm    = "confirm"
	AIAgentOperationPermissionFullAccess = "full-access"

	AIAgentVisionOutputVision  = "vision"
	AIAgentVisionOutputPrimary = "primary"

	// 配置里一个 Agent 都没有时补的那一位。id 取固定值，NormalizedCopy 才幂等，
	// 会话上的 agentKind 也稳定。
	AIAgentDefaultID   = "mo-agent"
	AIAgentDefaultName = "MO Agent"
)

// DefaultAgentProfile 是随包下发的那位 Agent：Mastra 后端、桌面模型源。
// 它只在配置里没有任何 Agent 时出现，用户之后可以照常改名、换模型或换成外部 CLI。
func DefaultAgentProfile() AIAgentProfile {
	return AIAgentProfile{
		ID:               AIAgentDefaultID,
		Name:             AIAgentDefaultName,
		Enabled:          true,
		Backend:          AIAgentBackendMastra,
		MaxSteps:         8,
		Temperature:      0.3,
		VisionOutputMode: AIAgentVisionOutputVision,
	}
}

// AI 供应商类型：既记录图像协议族，也记录设置页里选中的是哪家预置供应商。
// 空值与未知值一律按 openai 处理，因此老配置不需要迁移，新增预置也不会影响既有用户。
//
// 除 DashScope 外，各预置的对话与图像接口都兼容 OpenAI，保留不同类型只是为了
// 记住用户选的是哪一家（默认接入点由前端预置填写），协议实现仍共用同一套。
const (
	// AIProviderTypeOpenAI 通用兼容 OpenAI API：/images/generations 与 multipart /images/edits。
	AIProviderTypeOpenAI = "openai"
	// AIProviderTypeOpenAIOfficial OpenAI 官方端点，协议同 AIProviderTypeOpenAI。
	AIProviderTypeOpenAIOfficial = "openai-official"
	// AIProviderTypeDashScope 阿里百炼：文生图 / 图生图走兼容模式的 /images/generations
	// （带 image 字段），局部重绘走万相图像编辑的异步 image-synthesis。
	AIProviderTypeDashScope = "dashscope"
	// 以下均为兼容 OpenAI 图像协议的预置供应商。
	AIProviderTypeDeepSeek    = "deepseek"
	AIProviderTypeZhipu       = "zhipu"
	AIProviderTypeMoonshot    = "moonshot"
	AIProviderTypeSiliconFlow = "siliconflow"
	AIProviderTypeVolcEngine  = "volcengine"
	AIProviderTypeOpenRouter  = "openrouter"
	AIProviderTypeOllama      = "ollama"
)

// aiProviderTypes 是允许写进配置的预置供应商类型集合。只做小写精确匹配，
// 大小写写错的值一律回落到 openai，不猜用户意图。
var aiProviderTypes = map[string]struct{}{
	AIProviderTypeOpenAI:         {},
	AIProviderTypeOpenAIOfficial: {},
	AIProviderTypeDashScope:      {},
	AIProviderTypeDeepSeek:       {},
	AIProviderTypeZhipu:          {},
	AIProviderTypeMoonshot:       {},
	AIProviderTypeSiliconFlow:    {},
	AIProviderTypeVolcEngine:     {},
	AIProviderTypeOpenRouter:     {},
	AIProviderTypeOllama:         {},
}

// NormalizeAIProviderType 把空值或未知的供应商类型归一成兼容 OpenAI。
func NormalizeAIProviderType(providerType string) string {
	normalized := strings.TrimSpace(providerType)
	if _, known := aiProviderTypes[normalized]; known {
		return normalized
	}
	return AIProviderTypeOpenAI
}

// AIProviderConfig AI 模型源配置
type AIProviderConfig struct {
	BaseURL                string         `json:"base_url"`
	APIKey                 string         `json:"api_key"`
	Models                 []string       `json:"models"`
	ImageModels            []string       `json:"image_models,omitempty"`
	VisionModels           []string       `json:"vision_models,omitempty"`
	ToolModels             []string       `json:"tool_models,omitempty"`
	StructuredOutputModels []string       `json:"structured_output_models,omitempty"`
	ContextWindows         map[string]int `json:"context_windows,omitempty"`
	// MaxOutputTokens 每个模型单次回复的 token 上限（可选，键为模型名）。
	// 未配置 / 0 表示不干预，沿用上游默认值；填了就由本地 /v1/chat/completions 代理
	// 在调用方没有自带 max_tokens / max_completion_tokens 时补上，避免一次回复吃掉
	// 整份上下文预算。
	MaxOutputTokens map[string]int `json:"max_output_tokens,omitempty"`
	// CatalogProvider 记录该模型源对应的 models.dev provider id，
	// 供设置页自动填入模型能力与上下文窗口时优先按此源匹配。为空表示按 base_url 推断。
	CatalogProvider string `json:"catalog_provider,omitempty"`
	// Type 供应商类型：设置页选中的预置供应商（openai / dashscope / deepseek…）。
	// 除 dashscope 外都复用兼容 OpenAI 的图像协议；为空时按 openai 处理。
	Type string `json:"type,omitempty"`
	// Disabled 停用该模型源：配置与模型清单都留着，只是不再参与模型解析，
	// 选中它的模型会明确报「已停用」而不是静默回退到别的源。
	// 存「停用」而不是存「启用」，是为了让历史配置（没有这个字段）默认就是启用，
	// 不会被一次升级判成所有模型源都关掉。
	Disabled bool `json:"disabled,omitempty"`
}

// ExternalAgentPermissionModes 返回该预设实际支持的权限档位，从紧到松。
// opencode 没有分级沙箱，只有一个 --auto 开关，因此不提供 read-only。
func ExternalAgentPermissionModes(kind string) []string {
	if strings.TrimSpace(kind) == AIAgentExternalKindOpenCode {
		return []string{AIAgentPermissionWorkspaceWrite, AIAgentPermissionDangerFullAccess}
	}
	return []string{AIAgentPermissionReadOnly, AIAgentPermissionWorkspaceWrite, AIAgentPermissionDangerFullAccess}
}

// NormalizeAgentBackend 把后端归一成 mastra 或 external：白名单只放行 external，
// 其余（空、未知、以及历史配置里的 "builtin"/"dsh"）一律落到 mastra。
//
// 2026-11 起 Mastra 是唯一的内建执行路径，内建模型循环不再是一档可选后端：
// 桌面把配置数据直接切到 mastra，不做存量兼容，所以旧值在这里静默改道，而不是
// 报错把整条对话打死。
func NormalizeAgentBackend(backend string) string {
	if strings.TrimSpace(backend) == AIAgentBackendExternal {
		return AIAgentBackendExternal
	}
	return AIAgentBackendMastra
}

// NormalizeExternalPermissionMode 把档位夹到该预设支持的集合内，非法值回到
// workspace-write——绝不静默升级成 danger-full-access。
func NormalizeExternalPermissionMode(kind, mode string) string {
	mode = strings.TrimSpace(mode)
	for _, allowed := range ExternalAgentPermissionModes(kind) {
		if mode == allowed {
			return mode
		}
	}
	return AIAgentPermissionWorkspaceWrite
}

// NormalizeAgentOperationPermission 把业务操作权限归一成三档；空值与未知值一律回到
// confirm（用户确认），绝不静默升级成 full-access。
func NormalizeAgentOperationPermission(mode string) string {
	switch strings.TrimSpace(mode) {
	case AIAgentOperationPermissionReadOnly:
		return AIAgentOperationPermissionReadOnly
	case AIAgentOperationPermissionFullAccess:
		return AIAgentOperationPermissionFullAccess
	default:
		return AIAgentOperationPermissionConfirm
	}
}

// normalizeExternalExecutableArgs 去空白并按原顺序丢弃空项。
func normalizeExternalExecutableArgs(args []string) []string {
	normalized := make([]string, 0, len(args))
	for _, arg := range args {
		arg = strings.TrimSpace(arg)
		if arg == "" {
			continue
		}
		normalized = append(normalized, arg)
	}
	if len(normalized) == 0 {
		return nil
	}
	return normalized
}

// Normalize 迁移旧版单源配置并补齐默认值
func (c *AIConfig) Normalize() {
	if c.Providers == nil {
		c.Providers = map[string]AIProviderConfig{}
	}
	if len(c.Providers) == 0 && (c.BaseURL != "" || c.APIKey != "" || c.Model != "") {
		models := []string{}
		if c.Model != "" {
			models = []string{c.Model}
		}
		c.Providers["default"] = AIProviderConfig{
			BaseURL: c.BaseURL,
			APIKey:  c.APIKey,
			Models:  models,
		}
		if c.Model != "" {
			c.DefaultModel = "default:" + c.Model
		}
	}
	for providerID, provider := range c.Providers {
		provider.Type = NormalizeAIProviderType(provider.Type)
		provider.CatalogProvider = strings.TrimSpace(provider.CatalogProvider)
		provider.VisionModels = normalizeModelIDs(provider.VisionModels)
		provider.ToolModels = normalizeModelIDs(provider.ToolModels)
		provider.StructuredOutputModels = normalizeModelIDs(provider.StructuredOutputModels)
		provider.ContextWindows = normalizeModelIntMap(provider.ContextWindows)
		provider.MaxOutputTokens = normalizeModelIntMap(provider.MaxOutputTokens)
		c.Providers[providerID] = provider
	}
	providerIDs := make([]string, 0, len(c.Providers))
	for providerID := range c.Providers {
		providerIDs = append(providerIDs, providerID)
	}
	sort.Strings(providerIDs)
	if c.DefaultModel == "" {
		for _, providerID := range providerIDs {
			provider := c.Providers[providerID]
			if len(provider.Models) > 0 && provider.Models[0] != "" {
				c.DefaultModel = providerID + ":" + provider.Models[0]
				break
			}
		}
	}
	if c.DefaultImageModel == "" {
		for _, providerID := range providerIDs {
			provider := c.Providers[providerID]
			if len(provider.ImageModels) > 0 && provider.ImageModels[0] != "" {
				c.DefaultImageModel = providerID + ":" + provider.ImageModels[0]
				break
			}
		}
	}
	c.normalizePrompts()
	c.normalizeAgents()
	// 必须在 normalizeAgents 之后：迁移要读已经归一好的 agent 列表（名称、id 都以它为准）。
	c.migrateAgentPromptsToExperts()
	c.normalizeExperts()
	c.AgentPermissionMode = NormalizeAgentOperationPermission(c.AgentPermissionMode)
	c.Search.Normalize()
}

// normalizePrompts 清理提示词覆盖表：键与正文都去掉首尾空白，空键或空正文视为未覆盖。
// 这里只做通用清理；具体有哪些提示词、默认文案是什么由前端目录定义。
func (c *AIConfig) normalizePrompts() {
	if len(c.Prompts) == 0 {
		c.Prompts = nil
		return
	}
	prompts := make(map[string]string, len(c.Prompts))
	for key, value := range c.Prompts {
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if key == "" || value == "" {
			continue
		}
		prompts[key] = value
	}
	if len(prompts) == 0 {
		c.Prompts = nil
		return
	}
	c.Prompts = prompts
}

func (c *AIConfig) normalizeAgents() {
	seen := make(map[string]struct{}, len(c.Agents))
	normalized := make([]AIAgentProfile, 0, len(c.Agents))
	for index, agent := range c.Agents {
		agent.ID = strings.TrimSpace(agent.ID)
		if agent.ID == "" {
			agent.ID = fmt.Sprintf("agent%d", index+1)
		}
		if _, exists := seen[agent.ID]; exists {
			continue
		}
		seen[agent.ID] = struct{}{}
		agent.Name = strings.TrimSpace(agent.Name)
		if agent.Name == "" {
			agent.Name = agent.ID
		}
		agent.Backend = NormalizeAgentBackend(agent.Backend)
		agent.ExternalKind = strings.TrimSpace(agent.ExternalKind)
		agent.ExternalExecutable = strings.TrimSpace(agent.ExternalExecutable)
		agent.ExternalExecutableArgs = normalizeExternalExecutableArgs(agent.ExternalExecutableArgs)
		agent.ExternalModel = strings.TrimSpace(agent.ExternalModel)
		agent.ExternalPermissionMode = NormalizeExternalPermissionMode(agent.ExternalKind, agent.ExternalPermissionMode)
		agent.ExternalPermissionMode = NormalizeExternalPermissionMode(agent.ExternalKind, agent.ExternalPermissionMode)
		agent.PrimaryModel = strings.TrimSpace(agent.PrimaryModel)
		agent.TextModel = strings.TrimSpace(agent.TextModel)
		agent.ImageModel = strings.TrimSpace(agent.ImageModel)
		agent.VisionModel = strings.TrimSpace(agent.VisionModel)
		if agent.VisionOutputMode != AIAgentVisionOutputPrimary {
			agent.VisionOutputMode = AIAgentVisionOutputVision
		}
		if agent.MaxSteps <= 0 {
			agent.MaxSteps = 8
		}
		if agent.MaxSteps > 32 {
			agent.MaxSteps = 32
		}
		if agent.Temperature < 0 || agent.Temperature > 2 {
			agent.Temperature = 0.3
		}
		normalized = append(normalized, agent)
	}
	c.Agents = normalized
	// 一个 Agent 都没有时补一位默认的 Mastra Agent。Mastra 成为唯一的内建执行
	// 路径之后，「没有 Agent」不再等于「走渲染层的内建循环」，而是等于「没有执行
	// 者」；首次启动的桌面因此也应当有一条可直接编辑、可换模型的 Agent。
	if len(c.Agents) == 0 {
		c.Agents = []AIAgentProfile{DefaultAgentProfile()}
	}
	if c.DefaultAgentID != "" {
		for _, agent := range c.Agents {
			if agent.ID == c.DefaultAgentID {
				return
			}
		}
		c.DefaultAgentID = ""
	}
	if c.DefaultAgentID == "" {
		for _, agent := range c.Agents {
			if agent.Enabled {
				c.DefaultAgentID = agent.ID
				return
			}
		}
		if len(c.Agents) > 0 {
			c.DefaultAgentID = c.Agents[0].ID
		}
	}
}

// migrateAgentPromptsToExperts 把旧配置里「挂在 Agent 上的人设」搬成独立的专家。
//
// 拆表前每条 AIAgentProfile 同时装着人设（SystemPrompt）与运行时（Backend），于是
// 「换后端 = 换掉回答的人」这件事被焊死。现在两者正交，迁移把每位带提示词的 Agent
// 展开成一条同名专家，并**清空 Agent 上的 SystemPrompt** —— 不清空的话，同一段人设
// 会同时经「专家」和「Agent」两条路注入到 system 里，模型收到两遍。
//
// 幂等：清空之后本轮循环不再命中，重复调用不会重复生成专家。已经存在同 ID 的专家
// （用户手动迁过或新建过）时跳过，不覆盖用户的编辑。
//
// 人设搬走之后，那条 Agent 往往只剩一个应用自带的运行时（内建 / Mastra）——
// 它在默认那几位 Agent 里已经有了。留着它，Agent 清单里就会多一份与专家同名的副本，
// 而「专家」本该与 Agent 正交、谁都能用；所以这种没有自己运行时配置的空壳随迁移清掉。
// 外部 CLI（Backend == external）是用户在本机配过的运行时，绝不动。
func (c *AIConfig) migrateAgentPromptsToExperts() {
	existing := make(map[string]struct{}, len(c.Experts))
	for _, expert := range c.Experts {
		existing[strings.TrimSpace(expert.ID)] = struct{}{}
	}
	kept := make([]AIAgentProfile, 0, len(c.Agents))
	for index := range c.Agents {
		agent := c.Agents[index]
		prompt := strings.TrimSpace(agent.SystemPrompt)
		if prompt == "" {
			kept = append(kept, agent)
			continue
		}
		agent.SystemPrompt = ""
		// 专家 ID 由 agent ID 派生：稳定、可预测，也便于用户对照。
		expertID := "expert-from-" + agent.ID
		if _, exists := existing[expertID]; !exists {
			existing[expertID] = struct{}{}
			c.Experts = append(c.Experts, AIExpertProfile{
				ID:           expertID,
				Name:         agent.Name,
				Enabled:      agent.Enabled,
				SystemPrompt: prompt,
			})
		}
		if agentIsPersonaLegacy(agent) {
			continue
		}
		kept = append(kept, agent)
	}
	// 老配置里已经迁过一轮的（Agent 上没人设、专家 `expert-from-<agentID>` 已在），
	// 这一轮不会再命中上面的分支，所以再扫一遍把它们也清掉 —— 否则这些空壳会永远
	// 留在 Agent 清单里跟专家同名。
	if len(c.Experts) > 0 {
		migrated := make(map[string]struct{}, len(c.Experts))
		for _, expert := range c.Experts {
			migrated[strings.TrimSpace(expert.ID)] = struct{}{}
		}
		filtered := kept[:0]
		for _, agent := range kept {
			_, hasExpert := migrated["expert-from-"+strings.TrimSpace(agent.ID)]
			if hasExpert && agentIsPersonaLegacy(agent) {
				continue
			}
			filtered = append(filtered, agent)
		}
		kept = filtered
	}
	c.Agents = kept
}

// agentIsPersonaLegacy 判断一条 Agent 在把人设搬成专家之后，是否已经不剩「自己的」
// 运行时配置。
//
// 只有外部 CLI 把运行时写进了 profile（可执行文件、权限档位、模型）；内建 / Mastra
// 的运行时由应用提供，同一个后端在默认 Agent 里已经有了。所以只看两件事：
// 后端是不是 external、有没有留下可执行文件。注意归一化会给**所有** Agent 预填
// ExternalKind / 权限档位（即使后端不是 external），那两个字段不能拿来当依据。
func agentIsPersonaLegacy(agent AIAgentProfile) bool {
	if strings.TrimSpace(agent.Backend) == AIAgentBackendExternal {
		return false
	}
	if strings.TrimSpace(agent.ExternalExecutable) != "" || len(agent.ExternalExecutableArgs) > 0 {
		return false
	}
	return true
}

func (c *AIConfig) normalizeExperts() {
	seen := make(map[string]struct{}, len(c.Experts))
	normalized := make([]AIExpertProfile, 0, len(c.Experts))
	for index, expert := range c.Experts {
		expert.ID = strings.TrimSpace(expert.ID)
		if expert.ID == "" {
			expert.ID = fmt.Sprintf("expert%d", index+1)
		}
		if _, exists := seen[expert.ID]; exists {
			continue
		}
		seen[expert.ID] = struct{}{}
		expert.Name = strings.TrimSpace(expert.Name)
		if expert.Name == "" {
			expert.Name = expert.ID
		}
		expert.SystemPrompt = strings.TrimSpace(expert.SystemPrompt)
		expert.SkillIDs = normalizeModelIDs(expert.SkillIDs)
		expert.SuggestedModel = strings.TrimSpace(expert.SuggestedModel)
		expert.Tagline = strings.TrimSpace(expert.Tagline)
		expert.SuggestedReasoningEffort = NormalizeReasoningEffort(expert.SuggestedReasoningEffort)
		normalized = append(normalized, expert)
	}
	c.Experts = normalized
	if c.DefaultExpertID != "" {
		for _, expert := range c.Experts {
			if expert.ID == c.DefaultExpertID {
				return
			}
		}
		c.DefaultExpertID = ""
	}
	// 刻意**不**自动兜底成第一位专家：专家是可选的工作方式，没指定就是「不指定」，
	// 与 Agent 必须有一个默认值不同（Agent 决定谁来执行，缺了没法跑）。
}

// NormalizeReasoningEffort 收敛思考强度的取值：空串与未知值都归成 default
// （= 请求里省略该字段，用模型或 CLI 自己的默认值）。
func NormalizeReasoningEffort(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "low":
		return "low"
	case "medium":
		return "medium"
	case "high":
		return "high"
	default:
		return "default"
	}
}

// NormalizedCopy returns an independently owned, normalized AI configuration.
// Read paths must not call Normalize on a shallow copy because Providers and
// its nested slices/maps would still alias the live application config.
func (c AIConfig) NormalizedCopy() AIConfig {
	clone := c
	clone.Providers = make(map[string]AIProviderConfig, len(c.Providers))
	for providerID, provider := range c.Providers {
		// provider 是按值复制的，CatalogProvider 等标量字段随之独立；
		// 下面只需为共享底层数组/哈希表的 slice 与 map 做深拷贝。
		provider.Models = append([]string(nil), provider.Models...)
		provider.ImageModels = append([]string(nil), provider.ImageModels...)
		provider.VisionModels = append([]string(nil), provider.VisionModels...)
		provider.ToolModels = append([]string(nil), provider.ToolModels...)
		provider.StructuredOutputModels = append([]string(nil), provider.StructuredOutputModels...)
		provider.ContextWindows = cloneModelIntMap(provider.ContextWindows)
		provider.MaxOutputTokens = cloneModelIntMap(provider.MaxOutputTokens)
		clone.Providers[providerID] = provider
	}
	if c.Prompts != nil {
		clone.Prompts = make(map[string]string, len(c.Prompts))
		for key, value := range c.Prompts {
			clone.Prompts[key] = value
		}
	}
	clone.Agents = append([]AIAgentProfile(nil), c.Agents...)
	if c.SceneModels != nil {
		clone.SceneModels = make(map[string]string, len(c.SceneModels))
		for key, value := range c.SceneModels {
			clone.SceneModels[key] = value
		}
	}
	clone.Experts = append([]AIExpertProfile(nil), c.Experts...)
	for index := range clone.Experts {
		clone.Experts[index].SkillIDs = append([]string(nil), c.Experts[index].SkillIDs...)
	}
	clone.Normalize()
	return clone
}

// cloneModelIntMap 深拷贝「模型名 → 正整数」表（上下文窗口 / 输出上限共用）。
func cloneModelIntMap(values map[string]int) map[string]int {
	if values == nil {
		return nil
	}
	clone := make(map[string]int, len(values))
	for modelID, value := range values {
		clone[modelID] = value
	}
	return clone
}

func normalizeModelIDs(values []string) []string {
	normalized := make([]string, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		modelID := strings.TrimSpace(value)
		if modelID == "" {
			continue
		}
		if _, exists := seen[modelID]; exists {
			continue
		}
		seen[modelID] = struct{}{}
		normalized = append(normalized, modelID)
	}
	return normalized
}

// normalizeModelIntMap 归一「模型名 → 正整数」表：去空白键、丢弃非正值、按原始键序
// 稳定去重（lexically last valid key wins），上下文窗口与输出上限共用。
func normalizeModelIntMap(values map[string]int) map[string]int {
	normalized := make(map[string]int)
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		modelID := strings.TrimSpace(key)
		value := values[key]
		if modelID == "" || value <= 0 {
			continue
		}
		// A decoded map no longer retains source order. Sorting original keys
		// makes collisions deterministic: the lexically last valid key wins.
		normalized[modelID] = value
	}
	return normalized
}

// ResolveModel 根据 provider:model 选择模型源和实际模型名
func (c AIConfig) ResolveModel(selected string) (string, AIProviderConfig, string, error) {
	if selected == "" {
		selected = c.DefaultModel
	}
	return c.resolveModel(selected, false)
}

// ResolveImageModel 根据 provider:model 选择图像模型源和实际模型名
func (c AIConfig) ResolveImageModel(selected string) (string, AIProviderConfig, string, error) {
	if selected == "" {
		selected = c.DefaultImageModel
	}
	return c.resolveModel(selected, true)
}

func (c AIConfig) resolveModel(selected string, image bool) (string, AIProviderConfig, string, error) {
	if selected == "" {
		if image {
			return "", AIProviderConfig{}, "", errors.New("未配置默认图像模型")
		}
		return "", AIProviderConfig{}, "", errors.New("未配置默认 AI 模型")
	}
	providerID, model, ok := strings.Cut(selected, ":")
	if !ok || providerID == "" || model == "" {
		return "", AIProviderConfig{}, "", errors.New("AI 模型必须使用 provider:model 格式")
	}
	provider, ok := c.Providers[providerID]
	if !ok {
		return "", AIProviderConfig{}, "", fmt.Errorf("AI 模型源不存在: %s", providerID)
	}
	// 停用的模型源在这里一刀切：对话、生图、纸刊都走 resolveModel，
	// 所以停用后不会出现「设置里关了、某条链路还在偷偷用它」。
	if provider.Disabled {
		return "", AIProviderConfig{}, "", fmt.Errorf("AI 模型源已停用: %s", providerID)
	}
	if provider.BaseURL == "" || provider.APIKey == "" || model == "" {
		return "", AIProviderConfig{}, "", errors.New("AI 服务未配置")
	}
	if image && !containsString(provider.ImageModels, model) {
		return "", AIProviderConfig{}, "", fmt.Errorf("图像模型未在 image_models 中配置: %s", selected)
	}
	return providerID, provider, model, nil
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

// DatabaseConfig 数据库配置
type DatabaseConfig struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Password string `json:"password"`
	DBName   string `json:"dbname"`
	SSLMode  string `json:"sslmode"`
}

// DSN 生成 PostgreSQL 连接字符串
func (d DatabaseConfig) DSN() string {
	if d.Host == "" {
		return ""
	}
	return fmt.Sprintf(
		"host=%s port=%d user=%s password=%s dbname=%s sslmode=%s",
		d.Host, d.Port, d.User, d.Password, d.DBName, d.SSLMode,
	)
}

// APIConfig 外部 API 配置
type APIConfig struct {
	BaseURL       string `json:"base_url"`        // 从 login_url 自动裁剪出的站点根地址
	LoginURL      string `json:"login_url"`       // 根地址或 /login/<安全后缀>
	RememberLogin bool   `json:"remember_login"`  // 是否记住登录凭据
	SavedUsername string `json:"saved_username"`  // 保存的用户名
	SavedPassword string `json:"saved_password"`  // 保存的密码（AES-256-GCM 加密）
	Token         string `json:"token,omitempty"` // 站点会话 JWT（AES-256-GCM 加密，与 Official.Token 同构）
}

// UIConfig 界面配置
type UIConfig struct {
	Language       string `json:"language"`        // zh / en
	Theme          string `json:"theme"`           // light / dark / system
	SetupCompleted bool   `json:"setup_completed"` // whether the first-run setup was completed
}

// LogConfig 日志配置
type LogConfig struct {
	Enabled    bool `json:"enabled"`     // 是否启用日志
	MaxEntries int  `json:"max_entries"` // 最大日志条数
}

// DefaultOfficialBaseURL 官方内容站的正式地址，也是「官方服务器地址」的默认值。
// 用户可以在登录页高级选项 / 设置里改成自部署地址，这里只是开箱默认值。
const DefaultOfficialBaseURL = "https://mo.shaio.top"

// legacyOfficialBaseURL 是 0.8.5 及更早版本误当作默认值写进用户配置的开发机地址
// （官方站的 dev 端口）。正式安装里它连不上，见 Load 里的一次性迁移。
const legacyOfficialBaseURL = "http://localhost:3001"

// defaultConfig 返回默认配置
func defaultConfig() *Config {
	return &Config{
		Database: DatabaseConfig{
			Host:    "localhost",
			Port:    5432,
			User:    "postgres",
			DBName:  "mo_gallery",
			SSLMode: "disable",
		},
		API: APIConfig{
			BaseURL:  "http://localhost:3000",
			LoginURL: "http://localhost:3000",
		},
		UI: UIConfig{
			Language: "zh",
			Theme:    "system",
		},
		Official: OfficialConfig{BaseURL: DefaultOfficialBaseURL},
		Cloud:    CloudServiceConfig{Service: CloudServiceSelf},
		Log: LogConfig{
			Enabled:    false,
			MaxEntries: 1000,
		},
	}
}

// configDir 返回配置文件目录
func configDir() string {
	return filepath.Join(AppDataDir(), "data")
}

// ConfigDir 返回应用配置目录。
func ConfigDir() string {
	return configDir()
}

// LogDir 返回日志文件统一存放目录。
func LogDir() string {
	return Paths().Logs
}

// DBDir 返回本地数据库文件统一存放目录。
func DBDir() string {
	return Paths().DB
}

// SettingsDir 返回各类 JSON 设置文件统一存放目录。
func SettingsDir() string {
	return Paths().Config
}

// CacheDir 返回可重建的缓存文件目录（插件媒体等）。
func CacheDir() string {
	return Paths().Cache
}

// configPath 返回配置文件完整路径
func configPath() string {
	return filepath.Join(SettingsDir(), "config.json")
}

// Load 加载配置文件。如果文件不存在则创建默认配置。
func Load(customPath string) (*Config, error) {
	if _, err := resolveAppDataDir(); err != nil {
		return nil, err
	}
	path := customPath
	if path == "" {
		path = configPath()
	}

	cfg := defaultConfig()
	cfg.path = path

	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			// 首次运行，保存默认配置
			if saveErr := cfg.Save(path); saveErr != nil {
				return nil, fmt.Errorf("创建默认配置失败: %w", saveErr)
			}
			return cfg, nil
		}
		return nil, fmt.Errorf("读取配置文件失败: %w", err)
	}

	if err := json.Unmarshal(data, cfg); err != nil {
		return nil, fmt.Errorf("解析配置文件失败: %w", err)
	}
	// Config files created before the first-run setup field was introduced
	// already represent an established installation when cloud settings exist.
	var raw map[string]json.RawMessage
	if json.Unmarshal(data, &raw) == nil {
		// Migrate the former split API address to the single login_url field.
		if cfg.API.LoginURL == "" {
			var legacyBaseURL string
			var rawAPI map[string]json.RawMessage
			if json.Unmarshal(raw["api"], &rawAPI) == nil {
				_ = json.Unmarshal(rawAPI["base_url"], &legacyBaseURL)
			}
			cfg.API.LoginURL = strings.TrimRight(strings.TrimSpace(legacyBaseURL), "/")
		}
		var rawUI map[string]json.RawMessage
		if json.Unmarshal(raw["ui"], &rawUI) == nil {
			if _, hasSetupFlag := rawUI["setup_completed"]; !hasSetupFlag && (cfg.API.LoginURL != "" || cfg.API.SavedUsername != "") {
				cfg.UI.SetupCompleted = true
			}
		}
	}
	// 旧版本的连接弹窗只写 login_url、不写 base_url：站点根地址（协议 + 主机，
	// 去掉 /login/<后缀>）始终由 login_url 派生，这里补齐，避免老配置升级后
	// 「查看 → 自部署」因缺站点地址而不可点。
	if loginURL := strings.TrimSpace(cfg.API.LoginURL); loginURL != "" {
		if parsed, err := url.Parse(loginURL); err == nil && parsed.Scheme != "" && parsed.Host != "" {
			cfg.API.BaseURL = (&url.URL{Scheme: parsed.Scheme, Host: parsed.Host}).String()
		}
	}
	cfg.AI.Normalize()
	// 一次性迁移：0.8.5 及更早版本把开发机的官方站地址当成默认值写进了用户配置，
	// 正式安装里这个地址连不上，官方账号登录、MO 云图片与创意广场都会失败。
	// 只改「确实只是没被改过的默认值」那一类：地址一字不差等于旧默认值，且官方账号下
	// 没有任何登录痕迹（有账号名或令牌说明这个地址是人为连过的，例如开发者在连本机官方站）。
	// 迁移只跑一次（由 BaseURLMigrated 记录），之后手动填回旧地址也会被原样保留。
	if !cfg.Official.BaseURLMigrated {
		cfg.Official.BaseURLMigrated = true
		untouchedDefault := strings.TrimRight(strings.TrimSpace(cfg.Official.BaseURL), "/") == legacyOfficialBaseURL &&
			strings.TrimSpace(cfg.Official.SavedUsername) == "" &&
			strings.TrimSpace(cfg.Official.Token) == ""
		if untouchedDefault {
			cfg.Official.BaseURL = DefaultOfficialBaseURL
		}
	}
	if strings.TrimSpace(cfg.Official.BaseURL) == "" {
		cfg.Official.BaseURL = DefaultOfficialBaseURL
	}
	// 工作区路径归一化：只有显式配置过才落盘，留空一律表示「用默认目录」。
	if path := strings.TrimSpace(cfg.Articles.WorkspacePath); path != "" {
		cfg.Articles.WorkspacePath = filepath.Clean(path)
	} else {
		cfg.Articles.WorkspacePath = ""
	}

	return cfg, nil
}

// Save 保存配置到文件
func (c *Config) Save(path string) error {
	if path == "" {
		// 优先写回配置加载时的路径（支持 -config 指定独立配置文件），
		// 未记录时回退到默认路径。
		path = c.path
		if path == "" {
			path = configPath()
		}
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("创建配置目录失败: %w", err)
	}

	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return fmt.Errorf("序列化配置失败: %w", err)
	}

	if err := os.WriteFile(path, data, 0o600); err != nil {
		return fmt.Errorf("写入配置文件失败: %w", err)
	}

	return nil
}

// ─── 密码加密/解密 ───────────────────────────────────────────────

// getEncryptionKey 生成基于机器的加密密钥
func getEncryptionKey() []byte {
	// 使用机器特征生成密钥（hostname + 固定 salt）
	hostname, _ := os.Hostname()
	salt := "mo-gallery-desktop-v1"
	key := sha256.Sum256([]byte(hostname + salt))
	return key[:]
}

// EncryptPassword 使用 AES-256-GCM 加密密码
func EncryptPassword(plaintext string) (string, error) {
	if plaintext == "" {
		return "", nil
	}

	key := getEncryptionKey()
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}

	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}

	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}

	ciphertext := gcm.Seal(nonce, nonce, []byte(plaintext), nil)
	return base64.StdEncoding.EncodeToString(ciphertext), nil
}

// DecryptPassword 解密密码
func DecryptPassword(encrypted string) (string, error) {
	if encrypted == "" {
		return "", nil
	}

	key := getEncryptionKey()
	ciphertext, err := base64.StdEncoding.DecodeString(encrypted)
	if err != nil {
		return "", err
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}

	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}

	nonceSize := gcm.NonceSize()
	if len(ciphertext) < nonceSize {
		return "", errors.New("ciphertext too short")
	}

	nonce, ciphertext := ciphertext[:nonceSize], ciphertext[nonceSize:]
	plaintext, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", err
	}

	return string(plaintext), nil
}
