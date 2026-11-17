package official

import (
	"errors"
	"mo-gallery-desktop/services/core"
)

// WeChatService 微信公众号绑定（站点级）。
//
// 公众号 access_token 类接口要求调用方出口 IP 在白名单内，凭据只能由服务端持有并校验，
// 因此这里只做薄转发：桌面端读取绑定状态、出口 IP 与解绑，凭据录入在站点后台
// （AppSecret 由服务端加密落库，不回显）。
type WeChatService struct{ proxy *core.ProxyClient }

func NewWeChatService(proxy *core.ProxyClient) *WeChatService {
	return &WeChatService{proxy: proxy}
}

// WeChatBindingDTO 绑定状态视图（AppSecret 不会下发；appId 已脱敏）
type WeChatBindingDTO struct {
	Bound       bool   `json:"bound"`
	AppID       string `json:"appId"`
	AccountName string `json:"accountName"`
	AvatarURL   string `json:"avatarUrl"`
	BoundAt     string `json:"boundAt"`
	EgressIP    string `json:"egressIp"`
	// EgressIPObserved 为 true 表示 EgressIP 是微信返回的真实来源 IP（已落库观测值）；
	// 为 false 时它只是服务端自检的兜底值，可能与微信所见不一致。
	EgressIPObserved   bool   `json:"egressIpObserved"`
	EgressIPObservedAt string `json:"egressIpObservedAt"`
	ProfileAvailable   bool   `json:"profileAvailable"`
}

func (s *WeChatService) checkReady() error {
	if s.proxy == nil || !s.proxy.IsReady() {
		return errors.New("未连接到服务器")
	}
	return nil
}

func (s *WeChatService) GetBinding() (*WeChatBindingDTO, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var binding WeChatBindingDTO
	if err := s.proxy.GET("/wechat/binding", &binding); err != nil {
		return nil, err
	}
	return &binding, nil
}

func (s *WeChatService) Unbind() (*WeChatBindingDTO, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var binding WeChatBindingDTO
	if err := s.proxy.DELETEWithResult("/wechat/binding", &binding); err != nil {
		return nil, err
	}
	return &binding, nil
}
