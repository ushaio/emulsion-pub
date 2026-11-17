package aitools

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
	"mo-gallery-desktop/services/official"
)

// OfficialDecisionService 决策能力（MO 云 / 官网 SaaS 模式）。
//
// 调用链是 **桌面端 → 官网 `/api/decision` → mo-service/decision-service**。
// 桌面端只用官方账号的会话 token，**不持有任何供应商凭据**：决策模型跑在哪家、
// 用谁的额度扣费，全部由官网服务端的环境变量决定。这与 MO云、公众号绑定同一套
// 归属关系——客户端只是"借用"账号身份去问一句，能力本身属于服务端。
//
// 为什么不把决策做成"再调一次对话模型"：对话模型给不出可校准的概率，也没法保证
// 同一套判据每次都得出同一结论。决策协议返回的是 noul 的 0–1 概率、choice 的选项
// 分布、score 的加权等级，调用方可以拿这些数值做阈值分流（例如 >0.9 自动通过、
// 0.3–0.9 转人工），这正是对话模型做不到的事。
//
// 失败语义：能力未接入（官网未配置服务 Key）时官网回 503 DECISION_NOT_CONFIGURED，
// 这里转成一条可读的中文错误交给 AI，而不是让整轮对话中断——决策是可选的第二意见，
// 拿不到时 AI 仍可用自己的判断回答，只要如实说明未经校验即可。
const decisionRequestTimeout = 80 * time.Second

// DecisionQuestion 是一个待判断的问题。字段名直接对齐上游协议（snake_case 无需转换，
// 该协议本身没有 camelCase 惯例）。
//
// Type 取 noul / choice / score：
//   - noul   判断成立的概率，Criteria 可省略；
//   - choice 从选项里分类，Criteria 是 optionID → 说明；
//   - score  对有序等级评分，Criteria 是等级说明数组。
type DecisionQuestion struct {
	Type         string `json:"type"`
	Instructions any    `json:"instructions"`
	Criteria     any    `json:"criteria,omitempty"`
}

// DecisionInput 是一次决策请求。State 是被判断的材料（文本、对象或数组）。
type DecisionInput struct {
	// Model 留空时由官网侧填默认模型，桌面端不需要知道具体是哪个供应商的模型。
	Model     string                      `json:"model,omitempty"`
	State     any                         `json:"state"`
	Questions map[string]DecisionQuestion `json:"questions"`
}

// DecisionUsage 记录本次判断消耗的 token。上游仅在有有效值时才给。
type DecisionUsage struct {
	InputTokens  int `json:"input_tokens"`
	OutputTokens int `json:"output_tokens"`
}

// DecisionResult 是归一化后的响应。Answers 按问题 ID 原样返回上游算出的结构，
// 不在这里改写任何字段——概率是调用方要用的数值，改一位都会让阈值失去意义。
type DecisionResult struct {
	ID            string         `json:"id"`
	Model         string         `json:"model"`
	Answers       map[string]any `json:"answers"`
	Usage         DecisionUsage  `json:"usage"`
	Degraded      bool           `json:"degraded,omitempty"`
	Note          string         `json:"note,omitempty"`
	Cached        bool           `json:"cached,omitempty"`
	ProviderError string         `json:"provider_error,omitempty"`
}

// officialDecisionResponse 官网转发层的包络：{ success, data } 或 { success:false, code, message, ... }
type officialDecisionResponse struct {
	Success bool           `json:"success"`
	Data    DecisionResult `json:"data"`
	Code    string         `json:"code"`
	Error   string         `json:"error"`
	Message string         `json:"message"`
}

// OfficialDecisionService 把一次决策请求转发到官网。
type OfficialDecisionService struct {
	cfg        *config.Config
	httpClient *http.Client
}

// NewOfficialDecisionService 创建决策服务
func NewOfficialDecisionService(cfg *config.Config) *OfficialDecisionService {
	return &OfficialDecisionService{
		cfg:        cfg,
		httpClient: &http.Client{Timeout: decisionRequestTimeout},
	}
}

// Decide 判断一份材料。session 由调用方用 officialCloudSession() 现取，
// 保证不会把旧 token 配到新服务器上（与 MO云 同一口径）。
func (s *OfficialDecisionService) Decide(ctx context.Context, session official.OfficialCloudSession, input DecisionInput) (*DecisionResult, error) {
	if strings.TrimSpace(session.Token) == "" {
		return nil, official.ErrCloudServiceLoginRequired
	}
	server, err := official.NormalizeOfficialBaseURL(session.BaseURL)
	if err != nil {
		return nil, err
	}
	if len(input.Questions) == 0 {
		return nil, fmt.Errorf("决策至少需要一个待判断的问题")
	}

	body, err := json.Marshal(input)
	if err != nil {
		return nil, fmt.Errorf("无法编码决策请求: %w", err)
	}

	if ctx == nil {
		ctx = context.Background()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server+"/api/decision", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("无法创建决策请求: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+session.Token)
	official.SetClientHeader(req)

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("无法连接官方服务器 %s: %w", server, err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, fmt.Errorf("读取决策响应失败: %w", err)
	}

	var parsed officialDecisionResponse
	if err := json.Unmarshal(respBody, &parsed); err != nil {
		return nil, fmt.Errorf("官方服务器返回了无法识别的响应（HTTP %d）", resp.StatusCode)
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return nil, official.ErrOfficialTokenInvalid
	}
	if resp.StatusCode == http.StatusOK && parsed.Success {
		result := parsed.Data
		return &result, nil
	}

	// 官网的 message 已经是面向用户的中文（含未接入提示），优先原样透传，
	// 这样「官网没配决策服务」和「决策服务挂了」在界面上能分辨。
	message := strings.TrimSpace(parsed.Message)
	if message == "" {
		message = strings.TrimSpace(parsed.Error)
	}
	if message != "" {
		return nil, &official.OfficialAuthError{Code: parsed.Code, Msg: message}
	}
	return nil, official.OfficialAPIError(resp.StatusCode, parsed.Code, "")
}
