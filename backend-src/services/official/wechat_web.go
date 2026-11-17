package official

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

// 微信公众号「网页会话复用」发布通道（P1 的发布核心）。
//
// 与 WeChatService（官方 AppID/AppSecret + 出口 IP 白名单，凭据只在服务端）不同，
// 这条通道复用的是**用户在网页版后台登录后的会话**：token + 一组 httpOnly cookie。
// 它带来一个硬约束——会话 cookie 等于账号最高权限，所以：
//   - 只在内存与加密文件里出现，**绝不返回前端、绝不打日志**；
//   - 落盘走 config.EncryptPassword（AES-256-GCM + 机器特征密钥），与站点 token 同一口径。
//
// 本文件只负责「拿到会话之后怎么发」：解析登录页、构造 cgi-bin/appmsg 草稿请求、
// 把会话加密存取。会话从哪来（内嵌 WebView / 原生 CookieManager）由后续 P1 的
// 登录窗口负责，本层不关心，也因此可以脱离 GUI 单测。

// WeChatWebSession 是一份网页版公众号登录会话。
type WeChatWebSession struct {
	Token     string            `json:"token"`
	Cookies   map[string]string `json:"cookies"`
	UserName  string            `json:"userName,omitempty"`
	NickName  string            `json:"nickName,omitempty"`
	AvatarURL string            `json:"avatarUrl,omitempty"`
	SavedAt   int64             `json:"savedAt"`
}

// Valid 判断会话是否具备发布的最小条件。
func (s WeChatWebSession) Valid() bool {
	return strings.TrimSpace(s.Token) != "" && len(s.Cookies) > 0
}

// WeChatWebArticle 是发到草稿箱所需的最小文章形状。
type WeChatWebArticle struct {
	Title       string
	Author      string
	ContentHTML string
	Digest      string
	// CoverThumbMediaID 是封面素材 id（由 UploadImageMaterial 得到）；
	// 表单带上它才会真的显示封面，否则 show_cover_pic0=0。
	CoverThumbMediaID string
}

// 登录后台首页 HTML 里抠 token / 用户名 / 昵称，与网页后台自己的字段口径一致。
// token 是发布接口的必备参数；用户名/昵称只用于界面展示，取不到不影响发布。
var (
	wechatTokenRe    = regexp.MustCompile(`t:\s*["']([^"']+)["']`)
	wechatUserNameRe = regexp.MustCompile(`user_name:\s*["']([^"']+)["']`)
	wechatNickNameRe = regexp.MustCompile(`nick_name:\s*["']([^"']*)["']`)
	// 头像字段在不同页面叫法不一：headimgurl / head_img / round_head_img 等。
	wechatAvatarRe = regexp.MustCompile(`(?i)(?:headimgurl|head_img|headimg|round_head_img)\s*[:=]\s*["']([^"']+)["']`)
)

// parseWeChatAvatar 从后台 HTML 里抽头像地址（取不到返回空串）。
func parseWeChatAvatar(html string) string {
	m := wechatAvatarRe.FindStringSubmatch(html)
	if len(m) < 2 {
		return ""
	}
	// JSON 里常见转义 `\/`，还原成 `/`。
	return strings.ReplaceAll(strings.TrimSpace(m[1]), `\/`, `/`)
}

// ParseWeChatHome 从登录后的后台首页 HTML 中解析会话 token 与账号信息。
// ok=false 表示页面里没有 token，或没有非空 user_name —— 通常是未登录（会被重定向到登录页）。
// 注意：token 正则很宽（登录页里也可能出现 `t:` 之类），因此**必须同时命中非空 user_name**
// 才算已登录，否则会把"刚打开登录页"误判成已登录。
func ParseWeChatHome(html string) (token, userName, nickName string, ok bool) {
	m := wechatTokenRe.FindStringSubmatch(html)
	if len(m) < 2 || strings.TrimSpace(m[1]) == "" {
		return "", "", "", false
	}
	u := wechatUserNameRe.FindStringSubmatch(html)
	if len(u) < 2 || strings.TrimSpace(u[1]) == "" {
		return "", "", "", false
	}
	token = m[1]
	userName = u[1]
	if n := wechatNickNameRe.FindStringSubmatch(html); len(n) >= 2 {
		nickName = n[1]
	}
	return token, userName, nickName, true
}

// BuildWeChatDraftForm 构造 cgi-bin/appmsg?action=add 的表单字段。
// 只保留发布图文必须的字段；微信对未列出的字段按默认值处理。
func BuildWeChatDraftForm(token string, art WeChatWebArticle) url.Values {
	form := url.Values{}
	form.Set("token", token)
	form.Set("lang", "zh_CN")
	form.Set("f", "json")
	form.Set("ajax", "1")
	form.Set("random", fmt.Sprintf("%.6f", float64(time.Now().UnixNano())/1e9))
	form.Set("AppMsgId", "")
	form.Set("count", "1")
	form.Set("data_seq", "0")
	form.Set("operate_from", "Chrome")
	form.Set("isnew", "0")
	form.Set("title0", art.Title)
	form.Set("author0", art.Author)
	form.Set("writerid0", "0")
	form.Set("fileid0", "")
	form.Set("digest0", art.Digest)
	form.Set("auto_gen_digest0", "1")
	form.Set("content0", art.ContentHTML)
	form.Set("sourceurl0", "")
	form.Set("need_open_comment0", "1")
	form.Set("only_fans_can_comment0", "0")
	// 有封面素材才置 1；没有就保持原样（0），后台仍可手补封面。
	if strings.TrimSpace(art.CoverThumbMediaID) != "" {
		form.Set("thumb_media_id0", art.CoverThumbMediaID)
		form.Set("show_cover_pic0", "1")
	} else {
		form.Set("show_cover_pic0", "0")
	}
	form.Set("copyright_type0", "0")
	form.Set("platform0", "")
	form.Set("reprint_permit_type0", "")
	form.Set("allow_reprint0", "")
	form.Set("allow_reprint_modify0", "")
	form.Set("original_article_type0", "")
	form.Set("free_content0", "")
	form.Set("fee0", "0")
	form.Set("dot0", "{}")
	form.Set("categories_list0", "[]")
	form.Set("share_voice_id0", "")
	form.Set("insert_ad_mode0", "")
	return form
}

// WeChatWebBase 是网页版公众号后台的根地址（测试可替换）。
const WeChatWebBase = "https://mp.weixin.qq.com"

// ErrWeChatNotLoggedIn 表示"cookie 存在但页面不是已登录后台"——明确未登录，可据此清理本地绑定。
var ErrWeChatNotLoggedIn = errors.New("未登录或登录态已失效，请重新登录公众号")

// WeChatWebClient 用一份会话对公众号后台发请求。
type WeChatWebClient struct {
	HTTP    *http.Client
	BaseURL string
}

// NewWeChatWebClient 返回默认客户端。
func NewWeChatWebClient() *WeChatWebClient {
	return &WeChatWebClient{HTTP: core.HTTPClient(), BaseURL: WeChatWebBase}
}

func (c *WeChatWebClient) base() string {
	if strings.TrimSpace(c.BaseURL) != "" {
		return strings.TrimRight(c.BaseURL, "/")
	}
	return WeChatWebBase
}

func (c *WeChatWebClient) httpClient() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return core.HTTPClient()
}

// applySession 把会话 cookie 挂到请求上（httpOnly 只影响 JS，不影响 Go 侧组包）。
func applySession(req *http.Request, session WeChatWebSession) {
	for name, value := range session.Cookies {
		req.AddCookie(&http.Cookie{Name: name, Value: value})
	}
	if req.Header.Get("Origin") == "" {
		req.Header.Set("Origin", WeChatWebBase)
	}
	if req.Header.Get("Referer") == "" {
		req.Header.Set("Referer", WeChatWebBase+"/")
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36")
	}
}

// CheckAuth 用会话去拉后台首页，能解析出 token 即视为登录有效。
// 返回的会话带最新 token（网页后台的 token 会随会话轮换）。
func (c *WeChatWebClient) CheckAuth(ctx context.Context, session WeChatWebSession) (WeChatWebSession, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base()+"/", nil)
	if err != nil {
		return session, err
	}
	applySession(req, session)
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return session, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	token, userName, nickName, ok := ParseWeChatHome(string(body))
	if !ok {
		return session, ErrWeChatNotLoggedIn
	}
	session.Token = token
	if userName != "" {
		session.UserName = userName
	}
	if nickName != "" {
		session.NickName = nickName
	}
	if av := parseWeChatAvatar(string(body)); av != "" {
		session.AvatarURL = av
	}
	// 首页里没有头像时，再去「设置」页捞一次（best-effort，失败不影响登录判定）。
	if session.AvatarURL == "" {
		if av := c.fetchSettingAvatar(ctx, session); av != "" {
			session.AvatarURL = av
		}
	}
	return session, nil
}

// fetchSettingAvatar 拉公众号「设置」页并从中解析头像地址；失败返回空串。沿用同一会话（含 cookie）。
func (c *WeChatWebClient) fetchSettingAvatar(ctx context.Context, session WeChatWebSession) string {
	token := strings.TrimSpace(session.Token)
	if token == "" {
		return ""
	}
	u := c.base() + "/cgi-bin/settingpage?t=setting/index&action=index&lang=zh_CN&token=" + url.QueryEscape(token)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return ""
	}
	applySession(req, session)
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	return parseWeChatAvatar(string(body))
}

type weChatBaseResp struct {
	Ret    flexString `json:"ret"`
	ErrMsg flexString `json:"err_msg"`
}

type weChatDraftResponse struct {
	BaseResp weChatBaseResp `json:"base_resp"`
	Ret      flexString     `json:"ret"`
	ErrMsg   flexString     `json:"errmsg"`
	AppMsgID flexString     `json:"appMsgId"`
}

// flexString 容忍 JSON 字段是字符串或数字：微信接口的 ret / appMsgId 有时是 "0"、有时是 0。
type flexString string

func (f *flexString) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if s == "" || s == "null" {
		*f = ""
		return nil
	}
	if len(s) >= 2 && s[0] == '"' {
		var v string
		if err := json.Unmarshal(b, &v); err != nil {
			return err
		}
		*f = flexString(v)
		return nil
	}
	*f = flexString(s)
	return nil
}

// PublishDraft 把一篇文章写入公众号「草稿箱」，返回 appMsgId。
// 只建草稿、不群发——群发风控最严，留给用户在后台人工确认。
func (c *WeChatWebClient) PublishDraft(ctx context.Context, session WeChatWebSession, art WeChatWebArticle) (string, error) {
	if !session.Valid() {
		return "", errors.New("会话缺少 token 或 cookie，无法发布")
	}
	if strings.TrimSpace(art.Title) == "" {
		return "", errors.New("文章标题不能为空")
	}
	query := url.Values{}
	query.Set("t", "ajax-response")
	query.Set("sub", "create")
	query.Set("type", "77")
	query.Set("token", session.Token)
	query.Set("lang", "zh_CN")
	endpoint := c.base() + "/cgi-bin/operate_appmsg?" + query.Encode()

	form := BuildWeChatDraftForm(session.Token, art)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8")
	applySession(req, session)

	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))

	var parsed weChatDraftResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", fmt.Errorf("解析公众号返回失败（可能登录态失效或被风控拦截）：%w", err)
	}
	if s := string(parsed.BaseResp.Ret); s != "" && s != "0" {
		return "", fmt.Errorf("公众号拒绝创建草稿：ret=%s %s", s, string(parsed.BaseResp.ErrMsg))
	}
	if s := string(parsed.Ret); s != "" && s != "0" {
		return "", fmt.Errorf("公众号拒绝创建草稿：ret=%s %s", s, string(parsed.ErrMsg))
	}
	if string(parsed.AppMsgID) == "" {
		return "", errors.New("公众号未返回 appMsgId（草稿可能已建，请到后台确认）")
	}
	return string(parsed.AppMsgID), nil
}

// ─── 会话保险箱（加密落盘） ──────────────────────────────────────────

// WeChatWebSessionStore 把会话以密文形式落在本地配置目录，一次只保存一个账号。
type WeChatWebSessionStore struct {
	mu   sync.Mutex
	path string
}

// NewWeChatWebSessionStore 使用默认配置目录。
func NewWeChatWebSessionStore() *WeChatWebSessionStore {
	return &WeChatWebSessionStore{path: configFile("wechat-web-session.json")}
}

// NewWeChatWebSessionStoreAt 供测试指定路径。
func NewWeChatWebSessionStoreAt(path string) *WeChatWebSessionStore {
	return &WeChatWebSessionStore{path: path}
}

func configFile(name string) string {
	return filepath.Join(config.ConfigDir(), name)
}

// Save 加密写入。空会话等价于清空。
func (s *WeChatWebSessionStore) Save(session WeChatWebSession) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !session.Valid() {
		return s.clearLocked()
	}
	if session.SavedAt == 0 {
		session.SavedAt = time.Now().UnixMilli()
	}
	raw, err := json.Marshal(session)
	if err != nil {
		return err
	}
	cipher, err := config.EncryptPassword(string(raw))
	if err != nil {
		return err
	}
	payload, err := json.Marshal(map[string]string{"v": "1", "session": cipher})
	if err != nil {
		return err
	}
	return core.WriteFile(s.path, payload)
}

// Load 读取并解密；不存在或损坏返回 ok=false，不报错（界面按未登录处理）。
func (s *WeChatWebSessionStore) Load() (WeChatWebSession, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := core.ReadFile(s.path)
	if err != nil {
		return WeChatWebSession{}, false
	}
	var payload map[string]string
	if json.Unmarshal(data, &payload) != nil {
		return WeChatWebSession{}, false
	}
	plain, err := config.DecryptPassword(payload["session"])
	if err != nil || plain == "" {
		return WeChatWebSession{}, false
	}
	var session WeChatWebSession
	if json.Unmarshal([]byte(plain), &session) != nil {
		return WeChatWebSession{}, false
	}
	return session, session.Valid()
}

// Clear 删除会话。
func (s *WeChatWebSessionStore) Clear() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.clearLocked()
}

func (s *WeChatWebSessionStore) clearLocked() error {
	if err := core.WriteFile(s.path, []byte("{}")); err != nil {
		return err
	}
	return nil
}

// UploadImageMaterial 把一张网络图片上传成公众号「永久素材」，返回 media_id。
//
// 为什么必须有这一步：图文草稿的封面靠 `thumb_media_id` 引用素材，
// 直接给一个图片 URL 是不生效的（旧实现干脆 show_cover_pic0=0，发出去没有封面）。
//
// 限制：只接受 http/https 地址（公众号不会去拉本机文件）；5MB 以内、jpg/png。
// 失败一律返回错误——封面是这次发布的显式要求，静默降级会让用户以为已经带上了。
func (c *WeChatWebClient) UploadImageMaterial(ctx context.Context, session WeChatWebSession, imageURL string) (string, error) {
	if !session.Valid() {
		return "", errors.New("会话缺少 token 或 cookie，无法上传封面")
	}
	imageURL = strings.TrimSpace(imageURL)
	parsed, err := url.Parse(imageURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", errors.New("封面图必须是 http/https 地址")
	}

	getReq, err := http.NewRequestWithContext(ctx, http.MethodGet, imageURL, nil)
	if err != nil {
		return "", err
	}
	getResp, err := c.httpClient().Do(getReq)
	if err != nil {
		return "", fmt.Errorf("下载封面图失败：%w", err)
	}
	defer getResp.Body.Close()
	if getResp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载封面图失败：HTTP %d", getResp.StatusCode)
	}
	// 上限 8MB：公众号素材本身限制 10MB，留点余量给 multipart 封装。
	data, err := io.ReadAll(io.LimitReader(getResp.Body, 8<<20))
	if err != nil {
		return "", fmt.Errorf("读取封面图失败：%w", err)
	}
	if len(data) == 0 {
		return "", errors.New("封面图内容为空")
	}

	query := url.Values{}
	query.Set("action", "add_material")
	query.Set("type", "image")
	query.Set("token", session.Token)
	endpoint := c.base() + "/cgi-bin/material/add_material?" + query.Encode()

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	fileName := filepath.Base(parsed.Path)
	if fileName == "" || fileName == "." || fileName == "/" {
		fileName = "cover.png"
	}
	part, err := writer.CreateFormFile("media", fileName)
	if err != nil {
		return "", err
	}
	if _, err := part.Write(data); err != nil {
		return "", err
	}
	if err := writer.Close(); err != nil {
		return "", err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	applySession(req, session)

	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))

	var parsedResp struct {
		MediaID string `json:"media_id"`
		ErrCode int    `json:"errcode"`
		ErrMsg  string `json:"errmsg"`
	}
	if err := json.Unmarshal(raw, &parsedResp); err != nil {
		return "", fmt.Errorf("解析封面素材返回失败（可能登录态失效）：%w", err)
	}
	if parsedResp.ErrCode != 0 {
		return "", fmt.Errorf("上传封面素材被拒绝（errcode=%d）：%s", parsedResp.ErrCode, parsedResp.ErrMsg)
	}
	if strings.TrimSpace(parsedResp.MediaID) == "" {
		return "", errors.New("公众号未返回封面 media_id")
	}
	return parsedResp.MediaID, nil
}
