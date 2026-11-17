package official

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

// OfficialWeChatMaterialService 微信公众号素材管理（MO 云 / 官网 SaaS 模式）。
//
// 与 WeChatMaterialService（自部署站点）只差凭据归属：站点模式下凭据是站点级、
// 由站点服务端持有；MO 云模式下凭据按官方账号 per-user 存在 official 站，桌面端
// 用官方会话 token 代为调用。两者返回同一组 DTO，前端无需区分来源。
//
// 官网可能整体未开放该功能（WECHAT_MATERIALS_ENABLED 未开启），此时接口返回
// 403 WECHAT_NOT_ENABLED，文案原样透传给前端。
type OfficialWeChatMaterialService struct {
	cfg        *config.Config
	httpClient *http.Client
	// uploadClient 用于素材上传：文件要先到官网、再被官网转投微信，
	// 大文件耗时远超普通请求，30s 超时会让客户端先报错而服务端仍在入库。
	uploadClient *http.Client
}

// NewOfficialWeChatMaterialService 创建 MO 云公众号素材服务
func NewOfficialWeChatMaterialService(cfg *config.Config) *OfficialWeChatMaterialService {
	return &OfficialWeChatMaterialService{
		cfg:          cfg,
		httpClient:   &http.Client{Timeout: 30 * time.Second},
		uploadClient: &http.Client{Timeout: 10 * time.Minute},
	}
}

// officialWeChatMaterialResponse official 站素材接口的 { success, data, code, error } 信封
type officialWeChatMaterialResponse struct {
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Code    string          `json:"code"`
	Error   string          `json:"error"`
}

// resolveServer 取生效的官方站根地址；token 为空时给面向用户的中文错误
func (s *OfficialWeChatMaterialService) resolveServer(baseURL, token string) (string, error) {
	if strings.TrimSpace(token) == "" {
		return "", errors.New("请先登录 MO 云账号")
	}
	if strings.TrimSpace(baseURL) == "" && s.cfg != nil {
		baseURL = s.cfg.Official.BaseURL
	}
	return NormalizeOfficialBaseURL(baseURL)
}

// request 执行一次官方素材接口请求，返回响应体与 Content-Type。
// 2xx 之外按错误信封解析并封装（沿用 official_wechat.go 的错误类型，
// 未开放等中文文案原样透传）。
func (s *OfficialWeChatMaterialService) request(baseURL, token, method, path string, body io.Reader, contentType string, client *http.Client) ([]byte, string, error) {
	server, err := s.resolveServer(baseURL, token)
	if err != nil {
		return nil, "", err
	}

	req, err := http.NewRequest(method, server+"/api"+path, body)
	if err != nil {
		return nil, "", fmt.Errorf("创建请求失败: %w", err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	SetClientHeader(req)
	// 请求体非幂等（上传），禁止 transport 在连接复用出错时静默重放整个请求。
	req.GetBody = nil

	resp, err := client.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("无法连接到官方服务器 %s: %w", server, err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, "", fmt.Errorf("读取响应失败: %w", err)
	}

	if resp.StatusCode == 401 {
		return nil, "", ErrOfficialTokenInvalid
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", officialWeChatMaterialError(resp.StatusCode, respBody)
	}

	return respBody, resp.Header.Get("Content-Type"), nil
}

// officialWeChatMaterialError 把非 2xx 响应体解析为带原始 code 的错误
func officialWeChatMaterialError(statusCode int, body []byte) error {
	var parsed struct {
		Code  string `json:"code"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(body, &parsed)
	if message := strings.TrimSpace(parsed.Error); message != "" {
		return &OfficialAuthError{Code: parsed.Code, Msg: message}
	}
	return OfficialAPIError(statusCode, parsed.Code, "")
}

// decodeOfficialWeChatData 解开 { success, data } 信封并把 data 解析到 out
func decodeOfficialWeChatData(body []byte, out interface{}) error {
	var parsed officialWeChatMaterialResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return fmt.Errorf("官方服务器返回了无法识别的响应: %w", err)
	}
	if !parsed.Success {
		if message := strings.TrimSpace(parsed.Error); message != "" {
			return &OfficialAuthError{Code: parsed.Code, Msg: message}
		}
		return errors.New("官方服务器返回了失败响应")
	}
	if len(parsed.Data) == 0 || string(parsed.Data) == "null" {
		return nil
	}
	if err := json.Unmarshal(parsed.Data, out); err != nil {
		return fmt.Errorf("解析官方服务器数据失败: %w", err)
	}
	return nil
}

// ListMaterials 拉取永久 / 临时素材列表（分页）
func (s *OfficialWeChatMaterialService) ListMaterials(baseURL, token, kind, materialType string, offset, count int) (*WeChatMaterialPage, error) {
	path := withQuery("/wechat/materials", weChatMaterialQuery(kind, materialType, offset, count))
	body, _, err := s.request(baseURL, token, http.MethodGet, path, nil, "", s.httpClient)
	if err != nil {
		return nil, err
	}
	var page WeChatMaterialPage
	if err := decodeOfficialWeChatData(body, &page); err != nil {
		return nil, err
	}
	return &page, nil
}

// GetCapability 能力自检：微信业务错误（如 48001 无权限）在 data 里原样下发
func (s *OfficialWeChatMaterialService) GetCapability(baseURL, token string) (*WeChatMaterialCapability, error) {
	body, _, err := s.request(baseURL, token, http.MethodGet, "/wechat/materials/capability", nil, "", s.httpClient)
	if err != nil {
		return nil, err
	}
	var capability WeChatMaterialCapability
	if err := decodeOfficialWeChatData(body, &capability); err != nil {
		return nil, err
	}
	return &capability, nil
}

// UploadMaterial 上传本地文件为素材（部件名 media；视频可带 title / introduction）
func (s *OfficialWeChatMaterialService) UploadMaterial(baseURL, token, kind, materialType, title, introduction, filePath string) (*WeChatMaterialItem, error) {
	file, err := os.Open(filePath)
	if err != nil {
		return nil, fmt.Errorf("打开文件失败: %w", err)
	}
	defer file.Close()

	fileName := filepath.Base(filePath)
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	fields := map[string]string{"kind": kind, "type": materialType, "fileName": fileName}
	if strings.TrimSpace(title) != "" {
		fields["title"] = title
	}
	if strings.TrimSpace(introduction) != "" {
		fields["introduction"] = introduction
	}
	for key, val := range fields {
		if err := writer.WriteField(key, val); err != nil {
			return nil, fmt.Errorf("写入字段 %s 失败: %w", key, err)
		}
	}

	header := make(textproto.MIMEHeader)
	header.Set("Content-Disposition", fmt.Sprintf(
		`form-data; name="media"; filename="%s"`,
		core.EscapeMultipartValue(fileName),
	))
	contentType := mime.TypeByExtension(strings.ToLower(filepath.Ext(filePath)))
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	header.Set("Content-Type", contentType)
	part, err := writer.CreatePart(header)
	if err != nil {
		return nil, fmt.Errorf("创建表单文件失败: %w", err)
	}
	if _, err := io.Copy(part, file); err != nil {
		return nil, fmt.Errorf("写入文件失败: %w", err)
	}
	if err := writer.Close(); err != nil {
		return nil, fmt.Errorf("结束表单失败: %w", err)
	}

	body, _, err := s.request(baseURL, token, http.MethodPost, "/wechat/materials", &buf, writer.FormDataContentType(), s.uploadClient)
	if err != nil {
		return nil, err
	}
	var item WeChatMaterialItem
	if err := decodeOfficialWeChatData(body, &item); err != nil {
		return nil, err
	}
	return &item, nil
}

// GetContent 取素材原始字节与 Content-Type（成功为字节流，失败是 JSON 错误信封）
func (s *OfficialWeChatMaterialService) GetContent(baseURL, token, mediaID, kind, materialType string) ([]byte, string, error) {
	query := url.Values{}
	query.Set("mediaId", mediaID)
	if kind != "" {
		query.Set("kind", kind)
	}
	if materialType != "" {
		query.Set("type", materialType)
	}
	return s.request(baseURL, token, http.MethodGet, withQuery("/wechat/materials/content", query.Encode()), nil, "", s.httpClient)
}

// DeleteMaterial 删除素材（永久素材删微信侧，临时素材只从服务端索引移除）
func (s *OfficialWeChatMaterialService) DeleteMaterial(baseURL, token, mediaID, kind string) error {
	query := url.Values{}
	if kind != "" {
		query.Set("kind", kind)
	}
	path := withQuery("/wechat/materials/"+url.PathEscape(mediaID), query.Encode())
	_, _, err := s.request(baseURL, token, http.MethodDelete, path, nil, "", s.httpClient)
	return err
}
