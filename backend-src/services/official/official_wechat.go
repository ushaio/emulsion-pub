package official

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"mo-gallery-desktop/config"
)

// OfficialWeChatService 微信公众号绑定（MO 云 / 官网 SaaS 模式）。
//
// 与 WeChatService（自部署站点）只差凭据归属：站点模式下凭据是站点级、由站点
// 服务端持有；MO 云模式下凭据按官方账号 per-user 存在 official 站，桌面端用官方
// 会话 token 代为调用。两者都返回 WeChatBindingDTO，前端无需区分来源。
//
// 官网可能整体未开放该功能（WECHAT_BINDING_ENABLED 未开启），此时接口返回
// 403 WECHAT_NOT_ENABLED，文案「微信公众号绑定暂未开放」原样透传给前端。
type OfficialWeChatService struct {
	cfg        *config.Config
	httpClient *http.Client
}

// NewOfficialWeChatService 创建 MO 云公众号绑定服务
func NewOfficialWeChatService(cfg *config.Config) *OfficialWeChatService {
	return &OfficialWeChatService{
		cfg:        cfg,
		httpClient: &http.Client{Timeout: 15 * time.Second},
	}
}

// officialWeChatResponse official 站 /api/wechat/binding 响应 { success, data, code, error }
type officialWeChatResponse struct {
	Success bool             `json:"success"`
	Data    WeChatBindingDTO `json:"data"`
	Code    string           `json:"code"`
	Error   string           `json:"error"`
}

// GetBinding 读取当前官方账号的公众号绑定状态
func (s *OfficialWeChatService) GetBinding(baseURL, token string) (*WeChatBindingDTO, error) {
	return s.request(baseURL, token, http.MethodGet)
}

// Unbind 解除当前官方账号的公众号绑定
func (s *OfficialWeChatService) Unbind(baseURL, token string) (*WeChatBindingDTO, error) {
	return s.request(baseURL, token, http.MethodDelete)
}

func (s *OfficialWeChatService) request(baseURL, token, method string) (*WeChatBindingDTO, error) {
	if strings.TrimSpace(token) == "" {
		return nil, errors.New("请先登录 MO 云账号")
	}
	if strings.TrimSpace(baseURL) == "" && s.cfg != nil {
		baseURL = s.cfg.Official.BaseURL
	}
	server, err := NormalizeOfficialBaseURL(baseURL)
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequest(method, server+"/api/wechat/binding", nil)
	if err != nil {
		return nil, fmt.Errorf("创建请求失败: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	SetClientHeader(req)

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("无法连接到官方服务器 %s: %w", server, err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("读取响应失败: %w", err)
	}

	var parsed officialWeChatResponse
	if err := json.Unmarshal(respBody, &parsed); err != nil {
		return nil, fmt.Errorf("官方服务器返回了无法识别的响应（HTTP %d）", resp.StatusCode)
	}
	if resp.StatusCode == 401 {
		return nil, ErrOfficialTokenInvalid
	}
	if resp.StatusCode != 200 || !parsed.Success {
		// official 站的错误文案已经是面向用户的中文（含未开放提示），优先原样透传。
		if message := strings.TrimSpace(parsed.Error); message != "" {
			return nil, &OfficialAuthError{Code: parsed.Code, Msg: message}
		}
		return nil, OfficialAPIError(resp.StatusCode, parsed.Code, "")
	}
	binding := parsed.Data
	return &binding, nil
}
