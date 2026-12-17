package official

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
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
	// Ticket / SvrTime 是网页后台 `wx.data.ticket` 与 `wx.cgiData.svr_time`，
	// 调用网页素材上传接口（cgi-bin/filetransfer?action=upload_material）时必须带上。
	// 它们会随会话轮换，发布前能现抓就现抓；取不到只影响封面自动上传，不影响建草稿。
	Ticket  string `json:"ticket,omitempty"`
	SvrTime int64  `json:"svrTime,omitempty"`
	SavedAt int64  `json:"savedAt"`
}

// Valid 判断会话是否具备发布的最小条件。
func (s WeChatWebSession) Valid() bool {
	return strings.TrimSpace(s.Token) != "" && len(s.Cookies) > 0
}

// WeChatWebArticle 是发到草稿箱所需的最小文章形状。
type WeChatWebArticle struct {
	AppMsgID    string
	CoverCDNURL string
	Title       string
	Author      string
	ContentHTML string
	Digest      string
	// CoverThumbMediaID 是网页素材上传返回的文件 ID。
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
	// 网页素材上传所需的 ticket / svr_time（来自页面里的 wx.data / wx.cgiData）。
	// ticket 是 40 位左右的十六进制串；svr_time 是秒级时间戳。
	wechatTicketRe  = regexp.MustCompile(`(?i)\bticket\s*:\s*["']([0-9a-zA-Z]{16,})["']`)
	wechatSvrTimeRe = regexp.MustCompile(`(?i)\bsvr_time\s*:\s*["']?(\d{9,12})`)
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
	form.Set("AppMsgId", art.AppMsgID)
	form.Set("count", "1")
	form.Set("data_seq", "0")
	form.Set("operate_from", "Chrome")
	form.Set("isnew", "0")
	form.Set("title0", art.Title)
	form.Set("author0", art.Author)
	form.Set("writerid0", "0")
	form.Set("fileid0", art.CoverThumbMediaID)
	form.Set("cdn_url0", art.CoverCDNURL)
	form.Set("cdn_url_back0", art.CoverCDNURL)
	form.Set("digest0", art.Digest)
	if strings.TrimSpace(art.Digest) == "" {
		form.Set("auto_gen_digest0", "1")
	} else {
		form.Set("auto_gen_digest0", "0")
	}
	form.Set("content0", art.ContentHTML)
	form.Set("sourceurl0", "")
	form.Set("need_open_comment0", "1")
	form.Set("only_fans_can_comment0", "0")
	form.Set("show_cover_pic0", "0")
	if strings.TrimSpace(art.CoverThumbMediaID) != "" {
		form.Set("thumb_media_id0", art.CoverThumbMediaID)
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
	parseHome      func(context.Context, string) (WeChatWebSession, error)
	accountRequest func(*http.Request) (*http.Response, error)
	HTTP           *http.Client
	BaseURL        string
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

func (c *WeChatWebClient) WithAccountRequest(request func(*http.Request) (*http.Response, error)) *WeChatWebClient {
	scoped := *c
	scoped.accountRequest = request
	return &scoped
}

func (c *WeChatWebClient) WithHomeParser(parse func(context.Context, string) (WeChatWebSession, error)) *WeChatWebClient {
	scoped := *c
	scoped.parseHome = parse
	return &scoped
}

func (c *WeChatWebClient) canUseSession(session WeChatWebSession) bool {
	if c.accountRequest != nil {
		return session.UserName != "" && session.Token != ""
	}
	return session.Valid()
}

func (c *WeChatWebClient) doAccount(req *http.Request, session WeChatWebSession) (*http.Response, error) {
	return logWechatRequest(req, func() (*http.Response, error) {
		if c.accountRequest != nil {
			return c.accountRequest(req)
		}
		applySession(req, session)
		return c.httpClient().Do(req)
	})
}

// CheckAuth 用会话去拉后台首页，能解析出 token 即视为登录有效。
// 返回的会话带最新 token（网页后台的 token 会随会话轮换）。
func (c *WeChatWebClient) CheckAuth(ctx context.Context, session WeChatWebSession) (WeChatWebSession, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base()+"/", nil)
	if err != nil {
		return session, err
	}
	resp, err := c.doAccount(req, session)
	if err != nil {
		return session, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		return session, ErrWeChatNotLoggedIn
	}
	if resp.StatusCode != http.StatusOK {
		return session, fmt.Errorf("微信后台返回 HTTP %d，未能确认账号状态", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return session, fmt.Errorf("读取微信后台首页失败：%w", err)
	}
	if c.parseHome != nil {
		profile, err := c.parseHome(ctx, string(body))
		profile.Cookies = session.Cookies
		return profile, err
	}
	token, userName, nickName, ok := ParseWeChatHome(string(body))
	if !ok {
		return session, errors.New("微信后台首页未返回可确认的账号信息，请在打开的后台核对当前账号")
	}
	session.Token = token
	if userName != "" {
		session.UserName = userName
	}
	if nickName != "" {
		session.NickName = nickName
	}
	// 顺手取一次网页素材上传要用的 ticket / svr_time（拿不到不报错）。
	if m := wechatTicketRe.FindStringSubmatch(string(body)); len(m) > 1 {
		session.Ticket = m[1]
	}
	if m := wechatSvrTimeRe.FindStringSubmatch(string(body)); len(m) > 1 {
		if v, err := strconv.ParseInt(m[1], 10, 64); err == nil {
			session.SvrTime = v
		}
	}
	if av := parseWeChatAvatar(string(body)); av != "" {
		session.AvatarURL = av
	}
	// 首页里没有头像时，再去「设置」页捞一次（best-effort，失败不影响登录判定）。
	if c.accountRequest == nil && session.AvatarURL == "" {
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
	resp, err := c.doAccount(req, session)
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
	if !c.canUseSession(session) {
		return "", errors.New("会话缺少 token 或 cookie，无法发布")
	}
	if strings.TrimSpace(art.Title) == "" {
		return "", errors.New("文章标题不能为空")
	}
	query := url.Values{}
	query.Set("t", "ajax-response")
	operation := "create"
	if art.AppMsgID != "" {
		operation = "update"
	}
	query.Set("sub", operation)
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

	resp, err := c.doAccount(req, session)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("微信保存草稿返回 HTTP %d", resp.StatusCode)
	}
	var parsed weChatDraftResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", fmt.Errorf("解析公众号返回失败（可能登录态失效或被风控拦截）：%w", err)
	}
	if s := string(parsed.BaseResp.Ret); s != "" && s != "0" {
		return "", weChatDraftSaveError(s, string(parsed.BaseResp.ErrMsg), art.AppMsgID)
	}
	if s := string(parsed.Ret); s != "" && s != "0" {
		return "", weChatDraftSaveError(s, string(parsed.ErrMsg), art.AppMsgID)
	}
	if art.AppMsgID != "" {
		if parsed.AppMsgID != "" && string(parsed.AppMsgID) != art.AppMsgID {
			return "", errors.New("微信返回了不同的草稿编号，请到后台核对")
		}
		if parsed.BaseResp.Ret != "0" && parsed.Ret != "0" && parsed.AppMsgID == "" {
			return "", errors.New("微信未确认草稿更新，请到后台核对")
		}
		return art.AppMsgID, nil
	}
	if string(parsed.AppMsgID) == "" {
		return "", errors.New("公众号未返回 appMsgId（草稿可能已建，请到后台确认）")
	}
	return string(parsed.AppMsgID), nil
}

// WeChatPublishedArticle 是公众号「已发表」列表里的一篇文章（多图文会展开成多条）。
type WeChatPublishedArticle struct {
	AppMsgID    int64  `json:"appMsgId"`
	Title       string `json:"title"`
	Link        string `json:"link"`
	Cover       string `json:"cover,omitempty"`
	PublishedAt int64  `json:"publishedAt"`
	ReadNum     int64  `json:"readNum"`
	LikeNum     int64  `json:"likeNum"`
}

type wechatPublishInfo struct {
	SentInfo struct {
		Time int64 `json:"time"`
	} `json:"sent_info"`
	AppMsgEx []struct {
		AppMsgID   int64  `json:"appmsgid"`
		Title      string `json:"title"`
		Link       string `json:"link"`
		Cover      string `json:"cover"`
		CreateTime int64  `json:"create_time"`
	} `json:"appmsgex"`
}

func wechatFirstNonZero(values ...int64) int64 {
	for _, v := range values {
		if v != 0 {
			return v
		}
	}
	return 0
}

// ListPublished 拉取「已发表」列表（网页后台 cgi-bin/appmsgpublish，只读）。
func (c *WeChatWebClient) ListPublished(ctx context.Context, session WeChatWebSession, begin, count int) ([]WeChatPublishedArticle, error) {
	if !c.canUseSession(session) {
		return nil, errors.New("会话缺少 token 或 cookie，无法拉取已发表文章")
	}
	if begin < 0 {
		begin = 0
	}
	if count <= 0 || count > 20 {
		count = 20
	}
	out := make([]WeChatPublishedArticle, 0, count)
	for page := 0; page < 100; page++ {
		items, listLen, total, err := c.fetchPublishedPage(ctx, session, begin, count)
		if err != nil {
			return nil, err
		}
		out = append(out, items...)
		if listLen < count {
			break
		}
		begin += count
		if total > 0 && begin >= total {
			break
		}
	}
	return out, nil
}

// fetchPublishedPage 拉一页「已发表」列表；返回扁平后的文章、本页 publish_list 条数与 total_count。
func (c *WeChatWebClient) fetchPublishedPage(ctx context.Context, session WeChatWebSession, begin, count int) ([]WeChatPublishedArticle, int, int, error) {
	query := url.Values{}
	query.Set("sub", "list")
	query.Set("search_field", "null")
	query.Set("begin", strconv.Itoa(begin))
	query.Set("count", strconv.Itoa(count))
	query.Set("query", "")
	query.Set("type", "101_1")
	query.Set("free_publish_type", "1")
	query.Set("sub_action", "list_ex")
	query.Set("token", session.Token)
	query.Set("lang", "zh_CN")
	endpoint := c.base() + "/cgi-bin/appmsgpublish?" + query.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, 0, 0, err
	}
	req.Header.Set("Referer", c.base()+"/cgi-bin/home?t=home/index&lang=zh_CN&token="+url.QueryEscape(session.Token))
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	req.Header.Set("Accept", "application/json, text/javascript, */*; q=0.01")

	resp, err := c.doAccount(req, session)
	if err != nil {
		return nil, 0, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, 0, 0, fmt.Errorf("读取公众号发表记录返回 HTTP %d", resp.StatusCode)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))

	htmlBody := string(body)
	if !strings.Contains(htmlBody, "publish_page") {
		return nil, 0, 0, errors.New("公众号返回的页面里没有已发表列表（登录态可能已失效，或被风控拦截）")
	}
	rawPage, err := extractWeChatPublishPage(htmlBody)
	if err != nil {
		return nil, 0, 0, err
	}
	var page struct {
		TotalCount  int `json:"total_count"`
		PublishList []struct {
			PublishInfo string `json:"publish_info"`
		} `json:"publish_list"`
	}
	if err := json.Unmarshal([]byte(rawPage), &page); err != nil {
		return nil, 0, 0, fmt.Errorf("解析公众号已发表列表失败：%w", err)
	}

	out := make([]WeChatPublishedArticle, 0, len(page.PublishList))
	for _, item := range page.PublishList {
		record := strings.TrimSpace(item.PublishInfo)
		if record == "" {
			continue
		}
		if fields, ok := strings.CutPrefix(record, "{"); ok && strings.HasPrefix(strings.TrimSpace(fields), "&") {
			record = html.UnescapeString(record)
		}
		var info wechatPublishInfo
		if err := json.Unmarshal([]byte(record), &info); err != nil {
			return nil, 0, 0, fmt.Errorf("读取公众号发表记录失败：%w", err)
		}
		for _, ex := range info.AppMsgEx {
			out = append(out, WeChatPublishedArticle{
				AppMsgID:    ex.AppMsgID,
				Title:       ex.Title,
				Link:        ex.Link,
				Cover:       ex.Cover,
				PublishedAt: wechatFirstNonZero(ex.CreateTime, info.SentInfo.Time),
			})
		}
	}
	return out, len(page.PublishList), page.TotalCount, nil
}

// extractWeChatPublishPage 从「已发表」页面脚本里的 `publish_page = {...};` 抠出那个 JSON 对象。
func extractWeChatPublishPage(body string) (string, error) {
	if strings.HasPrefix(strings.TrimSpace(body), "{") {
		var reply struct {
			BaseResp weChatBaseResp `json:"base_resp"`
			Page     string         `json:"publish_page"`
		}
		if err := json.Unmarshal([]byte(body), &reply); err != nil {
			return "", err
		}
		if reply.BaseResp.Ret != "0" || reply.Page == "" {
			return "", errors.New("微信未返回可核对的发表记录")
		}
		return reply.Page, nil
	}
	const marker = "publish_page = "
	idx := strings.Index(body, marker)
	if idx < 0 {
		return "", errors.New("页面里没有 publish_page 数据")
	}
	rest := body[idx+len(marker):]
	end := strings.Index(rest, "};")
	if end < 0 {
		return "", errors.New("publish_page 数据不完整")
	}
	return rest[:end+1], nil
}

// WeChatOfficialAccount 是「搜索公众号」返回的一条账号。
type WeChatOfficialAccount struct {
	FakeID    string `json:"fakeId"`
	NickName  string `json:"nickName"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	Signature string `json:"signature,omitempty"`
}

// WeChatAccountArticle 是某个公众号的一篇文章（超链接检索接口返回）。
type WeChatAccountArticle struct {
	Aid        int64  `json:"aid"`
	Title      string `json:"title"`
	Link       string `json:"link"`
	Cover      string `json:"cover,omitempty"`
	Digest     string `json:"digest,omitempty"`
	CreateTime int64  `json:"createTime"`
}

// wechatBackendGet 用公众号后台会话发一次同源 GET（返回 JSON）。
func (c *WeChatWebClient) wechatBackendGet(ctx context.Context, session WeChatWebSession, endpoint string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Referer", c.base()+"/cgi-bin/home?t=home/index&lang=zh_CN&token="+url.QueryEscape(session.Token))
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	req.Header.Set("Accept", "application/json, text/javascript, */*; q=0.01")
	resp, err := c.doAccount(req, session)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return io.ReadAll(io.LimitReader(resp.Body, 4<<20))
}

// SearchOfficialAccounts 用公众号后台的「超链接→搜索公众号」接口按名称搜索账号。
func (c *WeChatWebClient) SearchOfficialAccounts(ctx context.Context, session WeChatWebSession, query string, begin, count int) ([]WeChatOfficialAccount, error) {
	if !c.canUseSession(session) {
		return nil, errors.New("会话缺少 token 或 cookie")
	}
	if count <= 0 || count > 20 {
		count = 5
	}
	values := url.Values{}
	values.Set("action", "search_biz")
	values.Set("begin", strconv.Itoa(begin))
	values.Set("count", strconv.Itoa(count))
	values.Set("query", query)
	values.Set("token", session.Token)
	values.Set("lang", "zh_CN")
	body, err := c.wechatBackendGet(ctx, session, c.base()+"/cgi-bin/searchbiz?"+values.Encode())
	if err != nil {
		return nil, err
	}
	var parsed struct {
		BaseResp struct {
			Ret    flexString `json:"ret"`
			ErrMsg string     `json:"err_msg"`
		} `json:"base_resp"`
		List []struct {
			FakeID    string `json:"fakeid"`
			NickName  string `json:"nickname"`
			AvatarURL string `json:"round_head_img"`
			Signature string `json:"signature"`
		} `json:"list"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("解析公众号搜索结果失败：%w", err)
	}
	if s := string(parsed.BaseResp.Ret); s != "" && s != "0" {
		return nil, fmt.Errorf("搜索公众号被拒绝：ret=%s %s", s, parsed.BaseResp.ErrMsg)
	}
	out := make([]WeChatOfficialAccount, 0, len(parsed.List))
	for _, item := range parsed.List {
		if item.FakeID == "" {
			continue
		}
		out = append(out, WeChatOfficialAccount{
			FakeID: item.FakeID, NickName: item.NickName, AvatarURL: item.AvatarURL, Signature: item.Signature,
		})
	}
	return out, nil
}

// ErrWeChatFreqControl 表示公众号后台接口触发了频率控制（ret=200013）。
//
// 该限制按会话/IP 计，没有「等一下重试就能过」的保证，通常要静默几分钟；调用方应当
// 立刻停下这一轮、不要继续打后续请求，否则只会把窗口拖长。
var ErrWeChatFreqControl = errors.New("微信接口限频（ret=200013 freq control），请等几分钟再试")

// IsWeChatFreqControl 判断错误是否由频率控制引起。
func IsWeChatFreqControl(err error) bool {
	return errors.Is(err, ErrWeChatFreqControl)
}

// ErrWeChatDraftStale 表示网页后台拒绝继续更新这份草稿：320002/320003 是后台
// operate_appmsg 的内部码，常见于草稿已被发表、被删除，或后台认为它不能再改。
// 这时继续 update 同一 appmsgid 没有意义，需要新建一份草稿。
var ErrWeChatDraftStale = errors.New("微信草稿已失效或已发表，需要重新创建草稿")

// IsWeChatDraftStale 判断错误是否表示原草稿不能再更新。
func IsWeChatDraftStale(err error) bool {
	return errors.Is(err, ErrWeChatDraftStale)
}

func weChatDraftStaleRet(ret string) bool {
	return ret == "320002" || ret == "320003"
}

// weChatDraftSaveError 把草稿保存接口的 ret 翻成调用方可以识别的错误。
// 320002/320003 只在更新已有草稿时视为「草稿失效」；新建草稿遇到它们仍是普通失败。
func weChatDraftSaveError(ret, errMsg, appMsgID string) error {
	if ret == "200013" {
		return ErrWeChatFreqControl
	}
	if appMsgID != "" && weChatDraftStaleRet(ret) {
		return fmt.Errorf("%w（ret=%s）", ErrWeChatDraftStale, ret)
	}
	return fmt.Errorf("公众号拒绝保存草稿：ret=%s %s", ret, errMsg)
}

// ListAccountArticles 用公众号后台的「超链接 → 查找文章」接口按 fakeid 列出某个公众号的文章。
//
// 这是微信自己的文章索引：覆盖各号的近期文章；更早的历史只有该号公开主页才有（见
// ParseWeChatHomepageArticles），两者互补，不是替代关系。
//
// 接口要求后台会话（cookie + token），并且对频率敏感：短时间连续请求会返回
// ret=200013（freq control），调用方必须自己节流。count 上限也很小（一般 5～20）。
// 返回本页文章与索引里的总数（总数用于让调用方判断还要不要翻页）。
func (c *WeChatWebClient) ListAccountArticles(ctx context.Context, session WeChatWebSession, fakeID string, begin, count int) ([]WeChatAccountArticle, int, error) {
	if !c.canUseSession(session) {
		return nil, 0, errors.New("会话缺少 token 或 cookie")
	}
	if strings.TrimSpace(fakeID) == "" {
		return nil, 0, errors.New("缺少公众号 fakeid")
	}
	if count <= 0 || count > 20 {
		count = 5
	}
	values := url.Values{}
	values.Set("action", "list_ex")
	// type=9 是图文消息；query 留空表示「这个号的全部文章」。
	values.Set("type", "9")
	values.Set("fakeid", fakeID)
	values.Set("begin", strconv.Itoa(begin))
	values.Set("count", strconv.Itoa(count))
	values.Set("token", session.Token)
	values.Set("lang", "zh_CN")
	values.Set("f", "json")
	values.Set("ajax", "1")
	values.Set("random", "0.1")
	body, err := c.wechatBackendGet(ctx, session, c.base()+"/cgi-bin/appmsg?"+values.Encode())
	if err != nil {
		return nil, 0, err
	}
	var parsed struct {
		BaseResp struct {
			Ret    flexString `json:"ret"`
			ErrMsg string     `json:"err_msg"`
		} `json:"base_resp"`
		Total flexString `json:"app_msg_cnt"`
		List  []struct {
			Aid        int64      `json:"aid"`
			Title      string     `json:"title"`
			Link       string     `json:"link"`
			Cover      string     `json:"cover"`
			Digest     string     `json:"digest"`
			CreateTime flexString `json:"create_time"`
		} `json:"app_msg_list"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, 0, fmt.Errorf("解析公众号文章列表失败：%w", err)
	}
	if ret := string(parsed.BaseResp.Ret); ret != "" && ret != "0" {
		if ret == "200013" {
			return nil, 0, ErrWeChatFreqControl
		}
		return nil, 0, fmt.Errorf("公众号文章列表被拒绝：ret=%s %s", ret, parsed.BaseResp.ErrMsg)
	}
	out := make([]WeChatAccountArticle, 0, len(parsed.List))
	for _, item := range parsed.List {
		link := html.UnescapeString(item.Link)
		if link == "" {
			continue
		}
		out = append(out, WeChatAccountArticle{
			Aid:        item.Aid,
			Title:      html.UnescapeString(item.Title),
			Link:       link,
			Cover:      html.UnescapeString(item.Cover),
			Digest:     html.UnescapeString(item.Digest),
			CreateTime: parseWeChatEpoch(string(item.CreateTime)),
		})
	}
	total, _ := strconv.Atoi(string(parsed.Total))
	return out, total, nil
}

// WeChatDraft 是公众号草稿箱里的一条草稿（网页后台 type=77）。
type WeChatDraft struct {
	AppMsgID   int64  `json:"appMsgId"`
	Title      string `json:"title"`
	Cover      string `json:"cover,omitempty"`
	ItemCount  int    `json:"itemCount"`
	CreateTime int64  `json:"createTime,omitempty"`
	UpdateTime int64  `json:"updateTime,omitempty"`
}

// WeChatDraftCounts 是草稿箱页头的素材统计。
type WeChatDraftCounts struct {
	DraftCount  int `json:"draftCount"`
	AppMsgCount int `json:"appMsgCount"`
	SentCount   int `json:"sentCount"`
	ImageCount  int `json:"imageCount"`
	Total       int `json:"total"`
}

// WeChatDraftPage 是一页草稿列表。
type WeChatDraftPage struct {
	Items       []WeChatDraft     `json:"items"`
	DraftCount  int               `json:"draftCount"`
	SearchCount int               `json:"searchCount"`
	NextOffset  int               `json:"nextOffset"`
	Counts      WeChatDraftCounts `json:"counts"`
}

// ListDraftPage 拉取一页公众号草稿箱（网页后台 cgi-bin/appmsg?action=list&type=77）。
//
// query 非空时按标题搜索；begin/count 与网页后台一致，next_offset 是下一页起点，
// 0 表示没有更多。只读，不改草稿。
func (c *WeChatWebClient) ListDraftPage(ctx context.Context, session WeChatWebSession, query string, begin, count int) (WeChatDraftPage, error) {
	if !c.canUseSession(session) {
		return WeChatDraftPage{}, errors.New("会话缺少 token 或 cookie")
	}
	if begin < 0 {
		begin = 0
	}
	if count <= 0 || count > 50 {
		count = 10
	}
	query = strings.TrimSpace(query)

	values := url.Values{}
	values.Set("action", "list")
	values.Set("type", "77")
	values.Set("begin", strconv.Itoa(begin))
	values.Set("count", strconv.Itoa(count))
	values.Set("item_show_type", "0")
	if query != "" {
		values.Set("query", query)
		values.Set("isFromOldMsg", "")
	}
	values.Set("token", session.Token)
	values.Set("lang", "zh_CN")
	values.Set("f", "json")
	values.Set("ajax", "1")

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base()+"/cgi-bin/appmsg?"+values.Encode(), nil)
	if err != nil {
		return WeChatDraftPage{}, err
	}
	// 与草稿箱页面（list_card）一致：XHR + 列表页 Referer，后台才返回 JSON。
	req.Header.Set("Referer", c.base()+"/cgi-bin/appmsg?begin=0&count=10&type=77&action=list_card&token="+url.QueryEscape(session.Token)+"&lang=zh_CN")
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	req.Header.Set("Accept", "application/json, text/javascript, */*; q=0.01")

	resp, err := c.doAccount(req, session)
	if err != nil {
		return WeChatDraftPage{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return WeChatDraftPage{}, fmt.Errorf("读取公众号草稿箱返回 HTTP %d", resp.StatusCode)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))

	var parsed struct {
		BaseResp weChatBaseResp `json:"base_resp"`
		Info     struct {
			FileCount struct {
				DraftCount  int `json:"draft_count"`
				AppMsgCount int `json:"app_msg_cnt"`
				SentCount   int `json:"app_msg_sent_cnt"`
				ImageCount  int `json:"img_cnt"`
				Total       int `json:"total"`
			} `json:"file_cnt"`
			Item []struct {
				AppID      flexString `json:"app_id"`
				Title      string     `json:"title"`
				ImgURL     string     `json:"img_url"`
				CreateTime flexString `json:"create_time"`
				UpdateTime flexString `json:"update_time"`
				MultiItem  []struct {
					Title string `json:"title"`
				} `json:"multi_item"`
			} `json:"item"`
			NextOffset  flexString `json:"next_offset"`
			SearchCount flexString `json:"search_cnt"`
		} `json:"app_msg_info"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return WeChatDraftPage{}, fmt.Errorf("解析公众号草稿箱失败（登录态可能已失效）：%w", err)
	}
	if ret := string(parsed.BaseResp.Ret); ret != "" && ret != "0" {
		if ret == "200013" {
			return WeChatDraftPage{}, ErrWeChatFreqControl
		}
		return WeChatDraftPage{}, fmt.Errorf("读取公众号草稿箱被拒绝：ret=%s %s", ret, string(parsed.BaseResp.ErrMsg))
	}

	page := WeChatDraftPage{
		Items:       make([]WeChatDraft, 0, len(parsed.Info.Item)),
		DraftCount:  parsed.Info.FileCount.DraftCount,
		SearchCount: parseFlexInt(parsed.Info.SearchCount),
		NextOffset:  parseFlexInt(parsed.Info.NextOffset),
		Counts: WeChatDraftCounts{
			DraftCount:  parsed.Info.FileCount.DraftCount,
			AppMsgCount: parsed.Info.FileCount.AppMsgCount,
			SentCount:   parsed.Info.FileCount.SentCount,
			ImageCount:  parsed.Info.FileCount.ImageCount,
			Total:       parsed.Info.FileCount.Total,
		},
	}
	for _, item := range parsed.Info.Item {
		id, err := strconv.ParseInt(strings.TrimSpace(string(item.AppID)), 10, 64)
		if err != nil || id == 0 {
			continue
		}
		title := item.Title
		if title == "" && len(item.MultiItem) > 0 {
			title = item.MultiItem[0].Title
		}
		updateTime := parseWeChatEpoch(string(item.UpdateTime))
		if updateTime == 0 {
			updateTime = parseWeChatEpoch(string(item.CreateTime))
		}
		page.Items = append(page.Items, WeChatDraft{
			AppMsgID:   id,
			Title:      html.UnescapeString(title),
			Cover:      html.UnescapeString(item.ImgURL),
			ItemCount:  len(item.MultiItem),
			CreateTime: parseWeChatEpoch(string(item.CreateTime)),
			UpdateTime: updateTime,
		})
	}
	return page, nil
}

// ListDrafts 拉取一页公众号草稿箱，只返回条目和草稿总数。
func (c *WeChatWebClient) ListDrafts(ctx context.Context, session WeChatWebSession, begin, count int) ([]WeChatDraft, int, error) {
	page, err := c.ListDraftPage(ctx, session, "", begin, count)
	if err != nil {
		return nil, 0, err
	}
	return page.Items, page.DraftCount, nil
}

// SearchDrafts 按标题搜索公众号草稿箱。
func (c *WeChatWebClient) SearchDrafts(ctx context.Context, session WeChatWebSession, query string, begin, count int) (WeChatDraftPage, error) {
	return c.ListDraftPage(ctx, session, query, begin, count)
}

// DraftExists 判断一个 appmsgid 是否还在草稿箱里。
//
// 只用于发布前的提示，不替用户做决定：草稿可能已经被发表（发表后原草稿不可再更新）
// 或手动删除，这时发布流程应当先问用户是否新建草稿。
func (c *WeChatWebClient) DraftExists(ctx context.Context, session WeChatWebSession, appMsgID string) (bool, WeChatDraft, error) {
	want := strings.TrimSpace(appMsgID)
	if want == "" {
		return false, WeChatDraft{}, nil
	}
	const pageSize = 10
	seen := make(map[int64]bool)
	seenBegin := make(map[int]bool)
	for begin, page := 0, 0; page < 100; page++ {
		if seenBegin[begin] {
			break
		}
		seenBegin[begin] = true
		result, err := c.ListDraftPage(ctx, session, "", begin, pageSize)
		if err != nil {
			return false, WeChatDraft{}, err
		}
		fresh := 0
		for _, draft := range result.Items {
			if seen[draft.AppMsgID] {
				continue
			}
			seen[draft.AppMsgID] = true
			fresh++
			if strconv.FormatInt(draft.AppMsgID, 10) == want {
				return true, draft, nil
			}
		}
		if fresh == 0 {
			break
		}
		// 后台给了下一页起点就用它；否则按本页条数推进。
		if result.NextOffset > begin {
			begin = result.NextOffset
			continue
		}
		if len(result.Items) < pageSize {
			break
		}
		begin += len(result.Items)
	}
	return false, WeChatDraft{}, nil
}

// parseFlexInt 把接口里可能是字符串或数字的计数字段转成 int；空值对应 0。
func parseFlexInt(raw flexString) int {
	n, _ := strconv.Atoi(strings.TrimSpace(string(raw)))
	return n
}

// parseWeChatEpoch 把接口里可能以字符串给出的秒级时间戳转成 int64；空值对应 0。
func parseWeChatEpoch(raw string) int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return 0
	}
	return value
}

// wechatHomepageArticleItem 是主页 appmsg_list 里的一条。
type wechatHomepageArticleItem struct {
	AppMsgID int64  `json:"appmsgid"`
	Title    string `json:"title"`
	Link     string `json:"link"`
	Cover    string `json:"cover"`
	Digest   string `json:"digest"`
	SendTime int64  `json:"sendtime"`
}

// ParseWeChatHomepageArticles 从公众号公开主页 HTML 里解析文章列表。
//
// 一个主页栏目的页面里会同时出现多段 `appmsg_list`（栏目内的不同分组），只取第一段会漏掉
// 大部分文章，所以这里解析所有数组并按链接去重。
func ParseWeChatHomepageArticles(body string) ([]WeChatAccountArticle, error) {
	if !strings.Contains(body, `"appmsg_list"`) {
		return nil, errors.New("公众号主页里没有文章列表（该号可能未开通主页，或被验证页拦截）")
	}
	arrays := extractJSONArrays(body, `"appmsg_list"`)
	seen := make(map[string]bool)
	out := make([]WeChatAccountArticle, 0)
	for _, raw := range arrays {
		var list []wechatHomepageArticleItem
		if err := json.Unmarshal([]byte(raw), &list); err != nil {
			continue
		}
		for _, item := range list {
			link := html.UnescapeString(item.Link)
			if link == "" || seen[link] {
				continue
			}
			seen[link] = true
			out = append(out, WeChatAccountArticle{
				Aid:        item.AppMsgID,
				Title:      html.UnescapeString(item.Title),
				Link:       link,
				Cover:      html.UnescapeString(item.Cover),
				Digest:     html.UnescapeString(item.Digest),
				CreateTime: item.SendTime,
			})
		}
	}
	if len(out) == 0 {
		return nil, errors.New("公众号主页里没有可解析的文章")
	}
	return out, nil
}

// extractJSONArrays 取出 key 之后出现的每一段 JSON 数组（同一 key 在页面里会重复多次）。
func extractJSONArrays(body, key string) []string {
	var out []string
	idx := 0
	for {
		at := strings.Index(body[idx:], key)
		if at < 0 {
			return out
		}
		idx += at + len(key)
		raw, next, err := scanJSONArray(body, idx)
		if err != nil {
			return out
		}
		out = append(out, raw)
		idx = next
	}
}

// scanJSONArray 从 from 之后第一个 `[` 开始做括号配对，返回数组原文与结束位置。
func scanJSONArray(body string, from int) (string, int, error) {
	startRel := strings.Index(body[from:], "[")
	if startRel < 0 {
		return "", from, errors.New("页面里没有数组")
	}
	start := from + startRel
	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(body); i++ {
		ch := body[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '[':
			depth++
		case ']':
			depth--
			if depth == 0 {
				return body[start : i+1], i + 1, nil
			}
		}
	}
	return "", from, errors.New("JSON 数组不完整")
}

// extractJSONArray 从页面脚本里按 key 取出后面的 JSON 数组（括号配对，字符串内的括号不计数）。
func extractJSONArray(body, key string) (string, error) {
	idx := strings.Index(body, key)
	if idx < 0 {
		return "", errors.New("页面里没有 " + key)
	}
	startRel := strings.Index(body[idx:], "[")
	if startRel < 0 {
		return "", errors.New("页面里 " + key + " 不是数组")
	}
	start := idx + startRel
	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(body); i++ {
		ch := body[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '[':
			depth++
		case ']':
			depth--
			if depth == 0 {
				return body[start : i+1], nil
			}
		}
	}
	return "", errors.New("JSON 数组不完整")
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
	return filepath.Join(config.SettingsDir(), name)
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

var ErrWeChatCoverUnavailable = errors.New("缺少公众号图片上传票据，请重新登录该账号")

type WeChatImageMaterial struct {
	FileID string
	CDNURL string
}

func (c *WeChatWebClient) UploadImageMaterial(ctx context.Context, session WeChatWebSession, imageURL string) (*WeChatImageMaterial, error) {
	if !c.canUseSession(session) {
		return nil, errors.New("会话缺少 token 或 cookie，无法上传图片")
	}
	if strings.TrimSpace(session.Ticket) == "" || strings.TrimSpace(session.UserName) == "" {
		return nil, ErrWeChatCoverUnavailable
	}
	imageURL = strings.TrimSpace(imageURL)
	parsed, err := url.Parse(imageURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, errors.New("图片必须是 http/https 地址")
	}

	getReq, err := http.NewRequestWithContext(ctx, http.MethodGet, imageURL, nil)
	if err != nil {
		return nil, err
	}
	getResp, err := c.httpClient().Do(getReq)
	if err != nil {
		return nil, fmt.Errorf("下载图片失败：%w", err)
	}
	defer getResp.Body.Close()
	if getResp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("下载图片失败：HTTP %d", getResp.StatusCode)
	}
	// 上限 8MB：公众号素材本身限制 10MB，留点余量给 multipart 封装。
	data, err := io.ReadAll(io.LimitReader(getResp.Body, (8<<20)+1))
	if err != nil {
		return nil, fmt.Errorf("读取图片失败：%w", err)
	}
	if len(data) > 8<<20 {
		return nil, errors.New("图片超过 8 MB")
	}
	if len(data) == 0 {
		return nil, errors.New("图片内容为空")
	}
	// 必须是图片：避免把登录页 / HTML 当成封面传给微信（这类错误最终只会得到看不懂的解析失败）。
	mimeType := http.DetectContentType(data)
	if !strings.HasPrefix(mimeType, "image/") {
		return nil, fmt.Errorf("封面地址下载到的不是图片（Content-Type: %s）", mimeType)
	}

	svr := session.SvrTime
	if svr == 0 {
		svr = time.Now().Unix()
	}
	query := url.Values{}
	query.Set("action", "upload_material")
	query.Set("f", "json")
	query.Set("ticket_id", session.UserName)
	query.Set("ticket", session.Ticket)
	query.Set("svr_time", strconv.FormatInt(svr, 10))
	query.Set("scene", "5")
	query.Set("writetype", "doublewrite")
	query.Set("groupid", "1")
	query.Set("token", session.Token)
	query.Set("lang", "zh_CN")
	query.Set("seq", strconv.FormatInt(time.Now().UnixMilli(), 10))
	endpoint := c.base() + "/cgi-bin/filetransfer?" + query.Encode()

	fileName := filepath.Base(parsed.Path)
	if fileName == "" || fileName == "." || fileName == "/" || fileName == "filetransfer" {
		ext := ".png"
		if strings.Contains(mimeType, "jpeg") {
			ext = ".jpg"
		}
		fileName = "cover" + ext
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("id", "WU_FILE_0")
	_ = writer.WriteField("name", fileName)
	_ = writer.WriteField("type", mimeType)
	_ = writer.WriteField("lastModifiedDate", time.Now().UTC().Format("Mon Jan 02 2006 15:04:05")+" GMT+0000")
	_ = writer.WriteField("size", strconv.Itoa(len(data)))
	part, err := writer.CreateFormFile("file", fileName)
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(data); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())

	resp, err := c.doAccount(req, session)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, rerr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if rerr != nil {
		return nil, fmt.Errorf("读取图片素材返回失败：%w", rerr)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("上传图片素材失败：HTTP %d %s", resp.StatusCode, wechatBodySnippet(raw))
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, fmt.Errorf("上传图片素材返回空响应（HTTP %d）", resp.StatusCode)
	}

	var parsedResp struct {
		BaseResp struct {
			Ret    int    `json:"ret"`
			ErrMsg string `json:"err_msg"`
		} `json:"base_resp"`
		Content string `json:"content"`
		CdnURL  string `json:"cdn_url"`
		ErrCode int    `json:"errcode"`
		ErrMsg  string `json:"errmsg"`
	}
	if err := json.Unmarshal(raw, &parsedResp); err != nil {
		return nil, fmt.Errorf("解析图片素材返回失败：%w（响应：%s）", err, wechatBodySnippet(raw))
	}
	if parsedResp.ErrCode != 0 {
		return nil, fmt.Errorf("上传图片素材被拒绝（errcode=%d）：%s", parsedResp.ErrCode, parsedResp.ErrMsg)
	}
	if parsedResp.BaseResp.Ret != 0 {
		return nil, fmt.Errorf("上传图片素材被拒绝（ret=%d）：%s", parsedResp.BaseResp.Ret, parsedResp.BaseResp.ErrMsg)
	}
	if strings.TrimSpace(parsedResp.Content) == "" {
		return nil, errors.New("公众号未返回图片文件 id")
	}
	return &WeChatImageMaterial{FileID: parsedResp.Content, CDNURL: strings.TrimSpace(parsedResp.CdnURL)}, nil
}

// wechatBodySnippet 截取响应片段用于报错（不包含会话等敏感信息）。
func wechatBodySnippet(raw []byte) string {
	s := strings.TrimSpace(string(raw))
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}
