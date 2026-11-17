package ops

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

// 运营账号的「真的连上」那一半：本机回环授权、凭据加密、主页可达性校验。
//
// 为什么只有 X 走这条路：OAuth 2.0 的**公开客户端**（PKCE、不需要应用 secret）是唯一
// 能在纯桌面客户端里安全完成的形态。微博 / B站 / 抖音 / Meta 系都要用 secret 换 token，
// 把 secret 放进客户端等于公开它；微信公众号还要求调接口的 IP 在后台白名单里，桌面端 IP
// 不固定，连 access_token 都换不出来。所以那些平台在清单里是 `server`（需要一台固定 IP
// 的服务端），不是「没做」。
//
// 凭据只用 `config.EncryptPassword`（AES-256-GCM + 机器特征密钥）落盘，且**从不返回给
// 前端**：`List` 只带 `connected` / `remoteName` 这类非敏感字段，界面上没有拿到 token 的路径。

const xAuthorizeURL = "https://x.com/i/oauth2/authorize"
const xTokenURL = "https://api.x.com/2/oauth2/token"
const xMeURL = "https://api.x.com/2/users/me"

// 回调地址**固定端口**，不用随机端口。
//
// OAuth 的回调 URI 在平台后台是逐字符比对的：随机端口意味着用户每授权一次就要回去改一次
// 已注册地址，实际上等于没法用。固定成 8787 之后，用户只需在 X 开发者后台登记一次
// 这一条，之后每次授权都落在同一个地方。端口被占用时宁可报错，也不偷偷换一个——
// 换了就与已注册地址不一致，浏览器那边会直接拒绝回调。
const OpsAuthCallbackAddr = "127.0.0.1:8787"
const OpsAuthRedirectURI = "http://127.0.0.1:8787/callback"

// X 的授权范围：读自己的资料、读推文、拿 refresh_token。
const xScopes = "tweet.read users.read offline.access"

const opsAuthTimeout = 3 * time.Minute

// OpsAccountCredential 是一条账号的本机凭据。`AccessToken` / `RefreshToken` 存的是密文。
type OpsAccountCredential struct {
	AccountID    string    `json:"accountId"`
	Platform     string    `json:"platform"`
	AccessToken  string    `json:"accessToken"`
	RefreshToken string    `json:"refreshToken,omitempty"`
	ExpiresAt    time.Time `json:"expiresAt,omitempty"`
	Scopes       string    `json:"scopes,omitempty"`
	// ClientID 是公开客户端的应用 ID，本身不是秘密（PKCE 不依赖 secret），
	// 留着是为了下次重新授权时不用再让用户翻一遍开发者后台。
	ClientID     string    `json:"clientId,omitempty"`
	RemoteUserID string    `json:"remoteUserId,omitempty"`
	RemoteName   string    `json:"remoteName,omitempty"`
	ConnectedAt  time.Time `json:"connectedAt"`
}

// OpsAuthStart 是一次授权发起的回执：把 URL 交给前端去开系统浏览器。
type OpsAuthStart struct {
	State string `json:"state"`
	// AuthURL 是要在系统浏览器里打开的地址。刻意不用应用内 WebView：
	// 平台的登录态不该混进应用自己的 WebView 配置里，而且用户能看见地址栏更可信。
	AuthURL string `json:"authUrl"`
	// RedirectURI 是本机的回环回调地址，出问题时界面能原样显示出来。
	RedirectURI string `json:"redirectUri"`
}

type OpsAuthStatus struct {
	State  string `json:"state"`
	Status string `json:"status"` // pending | success | failed
	// Message 是失败原因。成功时为空。
	Message string `json:"message,omitempty"`
	// Account 是成功后被写入（或更新）的那条账号记录，前端据此刷新清单。
	Account *OpsPlatformAccount `json:"account,omitempty"`
}

// OpsProfileProbe 是「这个主页是不是真的存在」的探测结果。
//
// 只做 best-effort：很多平台对非浏览器 UA 会返回 403/空壳，所以 `reachable=false`
// 不等于账号不存在，界面必须按「未能验证」而不是「无效」来说。
type OpsProfileProbe struct {
	Reachable  bool   `json:"reachable"`
	StatusCode int    `json:"statusCode"`
	FinalURL   string `json:"finalUrl,omitempty"`
	Title      string `json:"title,omitempty"`
	Error      string `json:"error,omitempty"`
}

type opsAuthSession struct {
	mu          sync.Mutex
	platform    string
	clientID    string
	redirectURI string
	verifier    string
	status      string
	message     string
	account     *OpsPlatformAccount
	expiresAt   time.Time
	cancel      context.CancelFunc
}

func (s *opsAuthSession) snapshot() OpsAuthStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return OpsAuthStatus{State: "", Status: s.status, Message: s.message, Account: s.account}
}

func (s *opsAuthSession) finish(status, message string, account *OpsPlatformAccount) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.status = status
	s.message = message
	s.account = account
	if s.cancel != nil {
		s.cancel()
	}
}

// ─── 凭据存储 ─────────────────────────────────────────

func (s *OpsAccountService) loadCredentials() {
	data, err := core.ReadFile(s.credentialsPath)
	if err != nil {
		return
	}
	var list []OpsAccountCredential
	if err := json.Unmarshal(data, &list); err != nil {
		return
	}
	for _, item := range list {
		s.credentials[item.AccountID] = item
	}
}

// saveCredentialsLocked 必须在持有 s.mu 时调用。
func (s *OpsAccountService) saveCredentialsLocked() error {
	list := make([]OpsAccountCredential, 0, len(s.credentials))
	for _, item := range s.credentials {
		list = append(list, item)
	}
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	return core.WriteFile(s.credentialsPath, data)
}

// ─── 授权 ─────────────────────────────────────────────

// BeginAuth 发起一次授权。目前只有 X（`authKind = pkce`）。
func (s *OpsAccountService) BeginAuth(platform, clientID string) (*OpsAuthStart, error) {
	platform = strings.TrimSpace(platform)
	clientID = strings.TrimSpace(clientID)
	if platform != "x" {
		return nil, errors.New("该平台无法在客户端直接授权：需要服务端持有应用密钥或固定出口 IP")
	}
	if clientID == "" {
		return nil, errors.New("请先填 X 开发者应用的 OAuth 2.0 Client ID")
	}

	verifier, err := randomToken(48)
	if err != nil {
		return nil, err
	}
	state, err := randomToken(24)
	if err != nil {
		return nil, err
	}
	challenge := pkceChallenge(verifier)

	listener, err := net.Listen("tcp", OpsAuthCallbackAddr)
	if err != nil {
		return nil, fmt.Errorf("本机回调端口 %s 被占用，先关掉占用它的程序再试: %w", OpsAuthCallbackAddr, err)
	}
	redirectURI := OpsAuthRedirectURI

	ctx, cancel := context.WithTimeout(context.Background(), opsAuthTimeout)
	session := &opsAuthSession{
		platform:    platform,
		clientID:    clientID,
		redirectURI: redirectURI,
		verifier:    verifier,
		status:      "pending",
		expiresAt:   time.Now().Add(opsAuthTimeout),
		cancel:      cancel,
	}

	s.authMu.Lock()
	if s.authSessions == nil {
		s.authSessions = make(map[string]*opsAuthSession, 2)
	}
	// 只留最近一次授权：并发两个授权会让"点回来的是哪个"变得无法解释。
	for key, stale := range s.authSessions {
		if stale.status == "success" || stale.status == "failed" || time.Now().After(stale.expiresAt) {
			delete(s.authSessions, key)
		}
	}
	s.authSessions[state] = session
	s.authMu.Unlock()

	mux := http.NewServeMux()
	mux.HandleFunc("/callback", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if errCode := query.Get("error"); errCode != "" {
			session.finish("failed", fmt.Sprintf("%s: %s", errCode, query.Get("error_description")), nil)
			writeCallbackPage(w, false, "授权被拒绝或已取消")
			return
		}
		if query.Get("state") != state {
			session.finish("failed", "回调校验失败：state 不一致", nil)
			writeCallbackPage(w, false, "回调校验失败，请重新发起授权")
			return
		}
		code := query.Get("code")
		if code == "" {
			session.finish("failed", "回调里没有授权码", nil)
			writeCallbackPage(w, false, "回调里没有授权码")
			return
		}

		account, err := s.completeXAuth(r.Context(), session, code)
		if err != nil {
			session.finish("failed", err.Error(), nil)
			writeCallbackPage(w, false, err.Error())
			return
		}
		session.finish("success", "", account)
		writeCallbackPage(w, true, "已连接，可以关闭这个页面回到应用")
	})

	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		shutdownCtx, done := context.WithTimeout(context.Background(), 2*time.Second)
		defer done()
		_ = server.Shutdown(shutdownCtx)
		if ctx.Err() == context.DeadlineExceeded {
			session.finish("failed", "授权超时（3 分钟）：确认浏览器里已完成授权后再试", nil)
		}
	}()
	go func() {
		_ = server.Serve(listener)
	}()

	authURL := fmt.Sprintf(
		"%s?response_type=code&client_id=%s&redirect_uri=%s&scope=%s&state=%s&code_challenge=%s&code_challenge_method=S256",
		xAuthorizeURL,
		url.QueryEscape(clientID),
		url.QueryEscape(redirectURI),
		url.QueryEscape(xScopes),
		url.QueryEscape(state),
		url.QueryEscape(challenge),
	)
	return &OpsAuthStart{State: state, AuthURL: authURL, RedirectURI: redirectURI}, nil
}

// GetAuthStatus 供前端轮询。会话过期后返回 failed，避免界面永远等一个不会来的回调。
func (s *OpsAccountService) GetAuthStatus(state string) OpsAuthStatus {
	s.authMu.Lock()
	session := s.authSessions[state]
	s.authMu.Unlock()
	if session == nil {
		return OpsAuthStatus{State: state, Status: "failed", Message: "授权会话不存在或已过期，请重新发起"}
	}
	status := session.snapshot()
	status.State = state
	return status
}

func (s *OpsAccountService) completeXAuth(ctx context.Context, session *opsAuthSession, code string) (*OpsPlatformAccount, error) {
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("redirect_uri", session.redirectURI)
	form.Set("client_id", session.clientID)
	form.Set("code_verifier", session.verifier)

	request, err := http.NewRequestWithContext(ctx, http.MethodPost, xTokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	client := &http.Client{Timeout: 20 * time.Second}
	response, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("换取访问令牌失败: %w", err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("换取访问令牌失败：HTTP %d %s", response.StatusCode, strings.TrimSpace(string(body)))
	}

	var token struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		Scope        string `json:"scope"`
	}
	if err := json.Unmarshal(body, &token); err != nil {
		return nil, fmt.Errorf("访问令牌响应无法解析: %w", err)
	}
	if token.AccessToken == "" {
		return nil, errors.New("访问令牌为空")
	}

	// 拿一次 /me：既验证 token 真的能用，也顺手取回用户名做展示名——
	// 否则清单里只会多一条用户自己瞎起的名字。
	meRequest, err := http.NewRequestWithContext(ctx, http.MethodGet, xMeURL, nil)
	if err != nil {
		return nil, err
	}
	meRequest.Header.Set("Authorization", "Bearer "+token.AccessToken)
	meResponse, err := client.Do(meRequest)
	if err != nil {
		return nil, fmt.Errorf("读取账号资料失败: %w", err)
	}
	defer meResponse.Body.Close()
	meBody, _ := io.ReadAll(io.LimitReader(meResponse.Body, 1<<20))
	if meResponse.StatusCode < 200 || meResponse.StatusCode >= 300 {
		return nil, fmt.Errorf("读取账号资料失败：HTTP %d %s", meResponse.StatusCode, strings.TrimSpace(string(meBody)))
	}
	var me struct {
		Data struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Username string `json:"username"`
		} `json:"data"`
	}
	if err := json.Unmarshal(meBody, &me); err != nil {
		return nil, fmt.Errorf("账号资料无法解析: %w", err)
	}

	encrypted, err := config.EncryptPassword(token.AccessToken)
	if err != nil {
		return nil, fmt.Errorf("保存访问令牌失败: %w", err)
	}
	encryptedRefresh := ""
	if token.RefreshToken != "" {
		encryptedRefresh, err = config.EncryptPassword(token.RefreshToken)
		if err != nil {
			return nil, fmt.Errorf("保存刷新令牌失败: %w", err)
		}
	}

	displayName := strings.TrimSpace(me.Data.Name)
	handle := strings.TrimSpace(me.Data.Username)
	if displayName == "" {
		displayName = handle
	}
	if displayName == "" {
		displayName = "X 账号"
	}

	now := time.Now()
	account, err := s.Save(OpsPlatformAccount{
		Platform:    "x",
		DisplayName: displayName,
		Handle:      handle,
		ProfileURL:  "https://x.com/" + handle,
		BindMethod:  OpsBindMethodOAuth,
	})
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	s.credentials[account.ID] = OpsAccountCredential{
		AccountID:    account.ID,
		Platform:     "x",
		AccessToken:  encrypted,
		RefreshToken: encryptedRefresh,
		ExpiresAt:    expiryFrom(now, token.ExpiresIn),
		Scopes:       token.Scope,
		ClientID:     session.clientID,
		RemoteUserID: me.Data.ID,
		RemoteName:   displayName,
		ConnectedAt:  now,
	}
	for i := range s.accounts {
		if s.accounts[i].ID == account.ID {
			s.accounts[i].Connected = true
			s.accounts[i].ConnectedAt = now
			s.accounts[i].RemoteName = displayName
		}
	}
	_ = s.saveCredentialsLocked()
	_ = s.save()
	s.mu.Unlock()

	connected, err := s.getAccount(account.ID)
	if err != nil {
		return account, nil
	}
	return connected, nil
}

// VerifyProfile 探测主页是否可达，并尽量取回页面标题。
//
// 用桌面 UA：不少站点对非浏览器 UA 直接 403，那样探测结果会变成噪声。
func (s *OpsAccountService) VerifyProfile(rawURL string) OpsProfileProbe {
	target := strings.TrimSpace(rawURL)
	if target == "" {
		return OpsProfileProbe{Error: "主页链接为空"}
	}
	parsed, err := url.Parse(target)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return OpsProfileProbe{Error: "请输入以 http(s):// 开头的完整地址"}
	}

	request, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		return OpsProfileProbe{Error: err.Error()}
	}
	request.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36")
	request.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")

	client := &http.Client{Timeout: 12 * time.Second}
	response, err := client.Do(request)
	if err != nil {
		return OpsProfileProbe{Error: err.Error()}
	}
	defer response.Body.Close()

	probe := OpsProfileProbe{}
	if response.Request != nil && response.Request.URL != nil {
		probe.FinalURL = response.Request.URL.String()
	}
	probe.StatusCode = response.StatusCode
	probe.Reachable = response.StatusCode >= 200 && response.StatusCode < 400
	if !probe.Reachable {
		probe.Error = fmt.Sprintf("HTTP %d", response.StatusCode)
		return probe
	}
	body, _ := io.ReadAll(io.LimitReader(response.Body, 512<<10))
	probe.Title = htmlTitle(body)
	return probe
}

var titlePattern = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)

func htmlTitle(body []byte) string {
	match := titlePattern.FindSubmatch(body)
	if len(match) < 2 {
		return ""
	}
	title := html.UnescapeString(string(match[1]))
	return strings.Join(strings.Fields(title), " ")
}

func randomToken(bytesLen int) (string, error) {
	buffer := make([]byte, bytesLen)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buffer), nil
}

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func expiryFrom(now time.Time, expiresIn int) time.Time {
	if expiresIn <= 0 {
		return time.Time{}
	}
	return now.Add(time.Duration(expiresIn) * time.Second)
}

// writeCallbackPage 是回环回调落地的那一页：此时用户已经离开应用，页面越简单越好，
// 只说明结果与「可以关掉了」。
func writeCallbackPage(w http.ResponseWriter, ok bool, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	title := "授权失败"
	mark := "✕"
	if ok {
		title = "授权完成"
		mark = "✓"
	}
	fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><title>%s</title>
<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0b0c;color:#f5f5f5;font:14px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif">
<div style="text-align:center;max-width:28rem;padding:2rem">
<div style="font-size:34px;line-height:1;margin-bottom:12px">%s</div>
<div style="font-size:15px;font-weight:600;margin-bottom:6px">%s</div>
<div style="opacity:.7">%s</div>
</div></body>`, html.EscapeString(title), mark, html.EscapeString(title), html.EscapeString(message))
}
