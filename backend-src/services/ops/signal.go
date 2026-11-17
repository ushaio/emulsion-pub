package ops

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/official"
)

// OfficialSignalService 热点采集（MO 云 / 官网 SaaS 模式）。
//
// 调用链是 **桌面端 → 官网 `/api/signal` → mo-service/content-signal-service**。
// 与决策能力同一套归属关系：桌面端只拿官方账号的会话 token，不接触任何检索源或
// 模型供应商的凭据；用谁家的额度、命中哪些检索源，全由官网服务端的环境变量决定。
//
// 为什么桌面端不自带检索：采集这一步同时要做「多源抓取 → 去重 → 按账号画像重排 →
// 生成摘要」，检索源密钥、限速配额、结果缓存都在服务端。客户端再造一份，既拿不到
// 配额，也会和官网 Console 的热点雷达得出不一致的排序——同一关键词在两个入口给出
// 两套结论，比没有这个功能更糟。
//
// 失败语义：能力未接入（官网未配 SIGNAL_SERVICE_API_KEY）时官网回 503
// SIGNAL_NOT_CONFIGURED，这里把官网的中文 message 原样上抛，界面上能分辨
// 「没接服务」和「服务挂了」。
const signalRequestTimeout = 90 * time.Second

// 采集关键词与服务端的上限保持一致：1–5 个，单个不超过 32 字。
const (
	SignalMaxKeywords     = 5
	SignalMaxKeywordChars = 32
	SignalDefaultLimit    = 8
	SignalMaxLimit        = 20
)

// SignalInput 是一次采集请求。
//
// Profile 允许为空：内容情报服务在画像为空时会用关键词兜底推导检索式，
// 「只给关键词」是最轻的用法，不该被迫先写一段自我描述。
type SignalInput struct {
	Keywords []string `json:"keywords"`
	Profile  string   `json:"profile"`
	Limit    int      `json:"limit,omitempty"`
}

// SignalItem 是一条采集到的热点。
//
// Signals 原样保留服务端给出的评分因子而不在本层解释：不同检索源的因子不同，
// 客户端只负责展示与按 Score 排序，硬编码某几个字段会让换源之后静默丢分。
type SignalItem struct {
	Title       string         `json:"title"`
	Summary     string         `json:"summary"`
	URL         string         `json:"url"`
	Platform    string         `json:"platform"`
	PublishedAt string         `json:"publishedAt,omitempty"`
	Score       float64        `json:"score"`
	Signals     map[string]any `json:"signals,omitempty"`
}

// SignalProfile 是服务端从关键词与自我描述里归纳出的账号画像。
// 它同时是「这次为什么给我这几条」的解释，值得原样带回界面。
type SignalProfile struct {
	Identity string   `json:"identity"`
	Topics   []string `json:"topics"`
	Audience string   `json:"audience"`
	Queries  []string `json:"queries"`
}

// SignalUsage 记录本次采集的 token 消耗与剩余额度。
type SignalUsage struct {
	TokensIn       int `json:"tokensIn"`
	TokensOut      int `json:"tokensOut"`
	QuotaRemaining int `json:"quotaRemaining"`
}

// SignalResult 是官网转发层 `data` 字段的形状，与上游 SignalResponse 一一对应。
type SignalResult struct {
	RequestID string        `json:"requestId"`
	Cached    bool          `json:"cached"`
	Degraded  []string      `json:"degraded,omitempty"`
	Profile   SignalProfile `json:"profile"`
	Items     []SignalItem  `json:"items"`
	Usage     SignalUsage   `json:"usage"`
}

// officialSignalResponse 官网转发层的包络：{ success, data } 或 { success:false, code, message }。
type officialSignalResponse struct {
	Success bool         `json:"success"`
	Data    SignalResult `json:"data"`
	Code    string       `json:"code"`
	Error   string       `json:"error"`
	Message string       `json:"message"`
}

// OfficialSignalService 把一次采集请求转发到官网。
type OfficialSignalService struct {
	cfg        *config.Config
	httpClient *http.Client
}

// NewOfficialSignalService 创建热点采集服务。
func NewOfficialSignalService(cfg *config.Config) *OfficialSignalService {
	return &OfficialSignalService{
		cfg:        cfg,
		httpClient: &http.Client{Timeout: signalRequestTimeout},
	}
}

// Collect 采集一次热点。session 由调用方用 officialCloudSession() 现取，
// 保证不会把旧 token 配到新服务器上（与 MO云、决策同一口径）。
func (s *OfficialSignalService) Collect(ctx context.Context, session official.OfficialCloudSession, input SignalInput) (*SignalResult, error) {
	if strings.TrimSpace(session.Token) == "" {
		return nil, official.ErrCloudServiceLoginRequired
	}
	server, err := official.NormalizeOfficialBaseURL(session.BaseURL)
	if err != nil {
		return nil, err
	}

	keywords, err := normalizeSignalKeywords(input.Keywords)
	if err != nil {
		return nil, err
	}

	payload := map[string]any{
		"keywords": keywords,
		"profile":  strings.TrimSpace(input.Profile),
	}
	// limit 交给服务端取默认值：客户端只在用户显式改过时才传，
	// 免得这里写死一个数、服务端改了默认之后两边对不上。
	if input.Limit > 0 {
		limit := input.Limit
		if limit > SignalMaxLimit {
			limit = SignalMaxLimit
		}
		payload["limit"] = limit
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("无法编码采集请求: %w", err)
	}

	if ctx == nil {
		ctx = context.Background()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server+"/api/signal", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("无法创建采集请求: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+session.Token)
	official.SetClientHeader(req)

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("无法连接官方服务器 %s: %w", server, err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, fmt.Errorf("读取采集响应失败: %w", err)
	}

	var parsed officialSignalResponse
	if err := json.Unmarshal(respBody, &parsed); err != nil {
		return nil, fmt.Errorf("官方服务器返回了无法识别的响应（HTTP %d）", resp.StatusCode)
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return nil, official.ErrOfficialTokenInvalid
	}
	if resp.StatusCode == http.StatusOK && parsed.Success {
		result := parsed.Data
		if result.Items == nil {
			result.Items = []SignalItem{}
		}
		return &result, nil
	}

	// 官网的 message 已经是面向用户的中文（含未接入提示），优先原样透传。
	message := strings.TrimSpace(parsed.Message)
	if message == "" {
		message = strings.TrimSpace(parsed.Error)
	}
	if message != "" {
		return nil, &official.OfficialAuthError{Code: parsed.Code, Msg: message}
	}
	return nil, official.OfficialAPIError(resp.StatusCode, parsed.Code, "")
}

// normalizeSignalKeywords 清洗并校验关键词：去空白、去重、夹到 5 个、单个不超过 32 字。
//
// 在这里挡掉而不是等官网 400：错误提示能具体到「第几个关键词超长」，
// 也省一次往返。
func normalizeSignalKeywords(raw []string) ([]string, error) {
	cleaned := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, value := range raw {
		text := strings.TrimSpace(value)
		if text == "" {
			continue
		}
		runes := []rune(text)
		if len(runes) > SignalMaxKeywordChars {
			return nil, fmt.Errorf("关键词「%s」超过 %d 字，请拆短一些", core.ClipText(text, 12), SignalMaxKeywordChars)
		}
		if _, ok := seen[text]; ok {
			continue
		}
		seen[text] = struct{}{}
		cleaned = append(cleaned, text)
	}
	if len(cleaned) == 0 {
		return nil, fmt.Errorf("采集至少需要一个关键词")
	}
	if len(cleaned) > SignalMaxKeywords {
		cleaned = cleaned[:SignalMaxKeywords]
	}
	return cleaned, nil
}
