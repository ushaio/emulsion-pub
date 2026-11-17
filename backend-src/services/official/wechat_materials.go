package official

import (
	"errors"
	"mo-gallery-desktop/services/core"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
)

// WeChatMaterialService 微信公众号素材管理（自部署站点通道）。
//
// 与 WeChatService（绑定状态）同一口径：公众号接口要求调用方出口 IP 在白名单内，
// AppSecret 只能由服务端持有，因此这里只做薄转发——桌面端下发列表查询、上传、
// 取内容与删除，凭据与微信请求全在站点服务端完成。
type WeChatMaterialService struct{ proxy *core.ProxyClient }

func NewWeChatMaterialService(proxy *core.ProxyClient) *WeChatMaterialService {
	return &WeChatMaterialService{proxy: proxy}
}

// WeChatMaterialItem 单个公众号素材（永久 / 临时）
type WeChatMaterialItem struct {
	MediaID     string `json:"mediaId"`
	Kind        string `json:"kind"`
	Type        string `json:"type"`
	Name        string `json:"name"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	UpdateTime  string `json:"updateTime,omitempty"`
	UploadedAt  string `json:"uploadedAt,omitempty"`
	ExpiresAt   string `json:"expiresAt,omitempty"`
	Expired     bool   `json:"expired"`
	Size        int64  `json:"size,omitempty"`
	HasContent  bool   `json:"hasContent"`
}

// WeChatMaterialPage 素材列表分页（临时素材不传 type 时服务端回 type="all"）
type WeChatMaterialPage struct {
	Items   []WeChatMaterialItem `json:"items"`
	Kind    string               `json:"kind"`
	Type    string               `json:"type"`
	Offset  int                  `json:"offset"`
	Count   int                  `json:"count"`
	Total   int                  `json:"total"`
	HasMore bool                 `json:"hasMore"`
}

// WeChatMaterialCapability 能力自检结果（微信业务错误也原样下发，便于 UI 直显）
type WeChatMaterialCapability struct {
	OK        bool           `json:"ok"`
	Errcode   int            `json:"errcode"`
	Errmsg    string         `json:"errmsg"`
	Counts    map[string]int `json:"counts"`
	CheckedAt string         `json:"checkedAt"`
}

func (s *WeChatMaterialService) checkReady() error {
	if s.proxy == nil || !s.proxy.IsReady() {
		return errors.New("未连接到服务器")
	}
	return nil
}

// weChatMaterialQuery 拼装素材接口的查询串（空值不下发，交给服务端取默认）
func weChatMaterialQuery(kind, materialType string, offset, count int) string {
	query := url.Values{}
	if kind != "" {
		query.Set("kind", kind)
	}
	if materialType != "" {
		query.Set("type", materialType)
	}
	if offset > 0 {
		query.Set("offset", strconv.Itoa(offset))
	}
	if count > 0 {
		query.Set("count", strconv.Itoa(count))
	}
	return query.Encode()
}

// withQuery 把已编码的查询串接到路径后（为空则原样返回路径）
func withQuery(path, encoded string) string {
	if encoded == "" {
		return path
	}
	return path + "?" + encoded
}

// ListMaterials 拉取永久 / 临时素材列表（分页）
func (s *WeChatMaterialService) ListMaterials(kind, materialType string, offset, count int) (*WeChatMaterialPage, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	path := withQuery("/wechat/materials", weChatMaterialQuery(kind, materialType, offset, count))
	var page WeChatMaterialPage
	if err := s.proxy.GET(path, &page); err != nil {
		return nil, err
	}
	return &page, nil
}

// GetCapability 能力自检：读微信素材计数，未绑定 / 网络不可达时才是错误
func (s *WeChatMaterialService) GetCapability() (*WeChatMaterialCapability, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	var capability WeChatMaterialCapability
	if err := s.proxy.GET("/wechat/materials/capability", &capability); err != nil {
		return nil, err
	}
	return &capability, nil
}

// UploadMaterial 上传本地文件为素材（部件名 media；视频可带 title / introduction）
func (s *WeChatMaterialService) UploadMaterial(kind, materialType, title, introduction, filePath string) (*WeChatMaterialItem, error) {
	if err := s.checkReady(); err != nil {
		return nil, err
	}
	fields := map[string]string{
		"kind":     kind,
		"type":     materialType,
		"fileName": filepath.Base(filePath),
	}
	if strings.TrimSpace(title) != "" {
		fields["title"] = title
	}
	if strings.TrimSpace(introduction) != "" {
		fields["introduction"] = introduction
	}
	var item WeChatMaterialItem
	if err := s.proxy.POSTMultipart("/wechat/materials", fields, map[string]string{"media": filePath}, &item); err != nil {
		return nil, err
	}
	return &item, nil
}

// GetContent 取素材原始字节与 Content-Type（成功为字节流，失败是 JSON 错误信封）
func (s *WeChatMaterialService) GetContent(mediaID, kind, materialType string) ([]byte, string, error) {
	if err := s.checkReady(); err != nil {
		return nil, "", err
	}
	query := url.Values{}
	query.Set("mediaId", mediaID)
	if kind != "" {
		query.Set("kind", kind)
	}
	if materialType != "" {
		query.Set("type", materialType)
	}
	return s.proxy.GETRaw(withQuery("/wechat/materials/content", query.Encode()))
}

// DeleteMaterial 删除素材（永久素材删微信侧，临时素材只从服务端索引移除）
func (s *WeChatMaterialService) DeleteMaterial(mediaID, kind string) error {
	if err := s.checkReady(); err != nil {
		return err
	}
	query := url.Values{}
	if kind != "" {
		query.Set("kind", kind)
	}
	path := withQuery("/wechat/materials/"+url.PathEscape(mediaID), query.Encode())
	var result struct {
		MediaID string `json:"mediaId"`
		Kind    string `json:"kind"`
	}
	return s.proxy.DELETEWithResult(path, &result)
}
