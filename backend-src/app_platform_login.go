package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/official"
)

// 平台登录会话：把「打开登录窗口 → 等扫码 → 读会话/取资料 → 落库 → 关窗」从一段
// 没人能观测的后台 goroutine，变成一个有 id、可查询、可取消的对象。
//
// 为什么需要它（而不是继续 OpenPlatformWindow + 前端各猜各的）：
//   - 登录结果过去只能靠前端「猜」：发布矩阵每 2.5s 拉一次账号列表，社媒平台页听
//     `ops:accounts-changed`。两者都不知道失败 / 取消 / 超时，也无法把「成功后是哪个
//     账号、要选中谁」回传给发起方；
//   - 入口已经不止一个（`/accounts` 的添加账号、文章创作的发布矩阵），后面还要挂到别处，
//     需要一个所有入口共用、且**与承载 UI（独立窗口或弹窗）无关**的状态机。
//
// 边界：会话只负责「这一次登录」的状态与收尾；登录态本身仍按账号落在独立的
// platformweb profile（`instanceKey(key)`）与 `WeChatWebSessionVault` 里，与承载 UI 无关。
//
// 绑定：StartPlatformLogin / GetPlatformLoginState / ConfirmPlatformLogin / CancelPlatformLogin。
// 状态变化通过 `ops:platform-login` 事件广播，payload 是 platformLoginSnapshot；
// 事件只是通知，权威值始终可用 GetPlatformLoginState 重新取（前端漏事件不会卡死）。

const (
	// 会话状态。pending / scanning / confirming 是过程态，success / failed / canceled / timeout 是终态。
	platformLoginPending    = "pending"
	platformLoginScanning   = "scanning"
	platformLoginConfirming = "confirming"
	platformLoginSuccess    = "success"
	platformLoginFailed     = "failed"
	platformLoginCanceled   = "canceled"
	platformLoginTimeout    = "timeout"

	platformLoginEvent = "ops:platform-login"

	// 轮询节奏沿用改造前的取值：2s 一轮、最多 180 轮（≈6 分钟）。
	platformLoginPollInterval = 2 * time.Second
	platformLoginMaxRounds    = 180

	// 会话只用于「观察最近一次登录」，长跑进程里不需要无限积累。
	// 超过上限时丢最旧的一条（已结束的会话被丢掉不影响任何进行中的登录）。
	platformLoginMaxSessions = 64

	// 连续多少次取不到调试端口就认为「登录窗口被用户关掉了」。
	// 放宽到 3 次（≈6s）是为了容忍窗口刚创建、WebView2 环境尚未就绪的短暂空窗。
	platformLoginPortMissLimit = 3
)

// platformLoginSnapshot 是会话的只读快照，直接作为绑定返回值与事件 payload。
// 字段全部是可给前端看的非敏感信息——会话 cookie 明文既不在这里、也不进日志。
type platformLoginSnapshot struct {
	SessionID string `json:"sessionId"`
	Platform  string `json:"platform"`
	AccountID string `json:"accountId"`
	State     string `json:"state"`
	Message   string `json:"message"`
	Name      string `json:"name"`
	Handle    string `json:"handle"`
	Avatar    string `json:"avatar"`
	UpdatedAt int64  `json:"updatedAt"`
}

// platformLoginSession 是一次进行中的登录。除 cancel 外所有字段都在 mu 下读写。
type platformLoginSession struct {
	id        string
	key       string // platformweb 实例键：`平台#账号ID`
	platform  string
	accountID string
	title     string
	logCtx    context.Context

	mu        sync.Mutex
	state     string
	message   string
	name      string
	handle    string
	avatar    string
	updatedAt time.Time
	done      bool
	cancel    context.CancelFunc

	confirmBusy   bool
	wechatSession *official.WeChatWebSession
}

var platformLogins = struct {
	mu   sync.Mutex
	list map[string]*platformLoginSession
}{list: map[string]*platformLoginSession{}}

func init() {
	// 占位：确保 map 在使用前一定已初始化（被测试或早期调用覆盖时也不会 nil panic）。
	if platformLogins.list == nil {
		platformLogins.list = map[string]*platformLoginSession{}
	}
}

func newPlatformLoginSession(key, platform, accountID, title string) *platformLoginSession {
	s := &platformLoginSession{
		id:        newPlatformAccountID(),
		key:       key,
		platform:  platform,
		accountID: accountID,
		title:     title,
		state:     platformLoginPending,
		updatedAt: time.Now(),
	}
	s.logCtx = context.Background()
	if platform == "wechat_mp" {
		s.logCtx = core.WithWeChatTrace(s.logCtx, s.id, accountID, "login")
	}
	return s
}

// newPlatformAccountID 生成账号 ID（同时充当该账号独立 profile 的键）。
// 与前端原本的 crypto.randomUUID() 去掉横线后等长：32 个 hex 字符。
func newPlatformAccountID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		// crypto/rand 失败在实践中只可能是系统级问题；退化成时间戳仍然保证唯一性足够可用。
		return "tmp" + hex.EncodeToString([]byte(time.Now().Format("20060102150405.000000000")))
	}
	return hex.EncodeToString(b[:])
}

// snapshot 返回当前状态的拷贝。
func (s *platformLoginSession) snapshot() platformLoginSnapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return platformLoginSnapshot{
		SessionID: s.id,
		Platform:  s.platform,
		AccountID: s.accountID,
		State:     s.state,
		Message:   s.message,
		Name:      s.name,
		Handle:    s.handle,
		Avatar:    s.avatar,
		UpdatedAt: s.updatedAt.Unix(),
	}
}

// setState 写入过程态（终态写入被忽略：终态只允许由 finish 写一次）。
func (s *platformLoginSession) setState(state, message string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return false
	}
	if s.state == state && s.message == message {
		return false
	}
	s.state = state
	s.message = message
	s.updatedAt = time.Now()
	return true
}

// setProfile 记录登录拿到的资料（不改变状态机）。
func (s *platformLoginSession) setProfile(name, handle, avatar string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if name != "" {
		s.name = name
	}
	if handle != "" {
		s.handle = handle
	}
	if avatar != "" {
		s.avatar = avatar
	}
	s.updatedAt = time.Now()
}

// setWechatSession 暂存公众号登录凭据，等用户在确认弹窗确认后再写入 vault 并创建账号。
func (s *platformLoginSession) setWechatSession(session official.WeChatWebSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.wechatSession = &session
}

// finish 写入终态并停止轮询。返回是否写入成功（重复调用只有第一次生效）。
func (s *platformLoginSession) finish(state, message string) bool {
	s.mu.Lock()
	if s.done {
		s.mu.Unlock()
		return false
	}
	s.done = true
	s.state = state
	s.message = message
	s.updatedAt = time.Now()
	cancel := s.cancel
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return true
}

func registerPlatformLogin(s *platformLoginSession) {
	platformLogins.mu.Lock()
	defer platformLogins.mu.Unlock()
	if platformLogins.list == nil {
		platformLogins.list = map[string]*platformLoginSession{}
	}
	if len(platformLogins.list) >= platformLoginMaxSessions {
		var oldestID string
		var oldest int64
		for id, candidate := range platformLogins.list {
			ts := candidate.snapshot().UpdatedAt
			if oldestID == "" || ts < oldest {
				oldestID, oldest = id, ts
			}
		}
		if oldestID != "" {
			delete(platformLogins.list, oldestID)
		}
	}
	platformLogins.list[s.id] = s
}

func platformLoginByID(id string) *platformLoginSession {
	platformLogins.mu.Lock()
	defer platformLogins.mu.Unlock()
	return platformLogins.list[id]
}

// emitPlatformLogin 把会话当前状态广播给前端（前端据此更新弹窗/入口）。
func (a *App) emitPlatformLogin(s *platformLoginSession) {
	if a == nil || s == nil {
		return
	}
	snapshot := s.snapshot()
	core.ObserveWeChat(s.logCtx, "login.state", map[string]any{"state": snapshot.State, "message": snapshot.Message})
	a.emitEvent(platformLoginEvent, snapshot)
}

// StartPlatformLogin 为某个平台开一次登录：分配新的账号 ID（新账号 = 新 profile = 与
// 其它账号互不串号），打开登录窗口并开始等待扫码。
//
// 账号只在**登录成功且用户在确认弹窗点「确认创建」后**落库（见 runPlatformLogin / ConfirmPlatformLogin），
// 所以「取消」不会留下空账号。
func (a *App) StartPlatformLogin(platform string) (platformLoginSnapshot, error) {
	base := platform
	if i := strings.IndexByte(platform, '#'); i >= 0 {
		base = platform[:i]
	}
	s, err := a.startPlatformLogin(base, "")
	if err != nil {
		return platformLoginSnapshot{}, err
	}
	return s.snapshot(), nil
}

// GetPlatformLoginState 取会话当前状态。前端漏收事件时用它兜底轮询（低频）。
func (a *App) GetPlatformLoginState(sessionID string) (platformLoginSnapshot, error) {
	s := platformLoginByID(strings.TrimSpace(sessionID))
	if s == nil {
		return platformLoginSnapshot{}, errors.New("登录会话不存在或已过期")
	}
	return s.snapshot(), nil
}

// ConfirmPlatformLogin 确认账号信息后才创建账号记录。
// 登录检测命中后会话停在 confirming，识别到的昵称 / 账号 ID / 头像直接作为账号资料落库
// （展示在弹窗里供核对，不再由用户改写）；用户在弹窗里补充软件侧的自定义名称、分组、
// 备注，三者都可选，其中自定义名称留空时列表使用识别到的昵称。
func (a *App) ConfirmPlatformLogin(sessionID, customName, group, note string) (platformLoginSnapshot, error) {
	s := platformLoginByID(strings.TrimSpace(sessionID))
	if s == nil {
		return platformLoginSnapshot{}, errors.New("登录会话不存在或已过期")
	}
	customName = strings.TrimSpace(customName)
	group = strings.TrimSpace(group)
	note = strings.TrimSpace(note)

	s.mu.Lock()
	if s.done || s.state != platformLoginConfirming {
		s.mu.Unlock()
		return s.snapshot(), errors.New("当前登录会话没有待确认的账号")
	}
	if s.confirmBusy {
		s.mu.Unlock()
		return s.snapshot(), errors.New("账号正在创建，请稍候")
	}
	name, handle := strings.TrimSpace(s.name), s.handle
	if name == "" {
		s.mu.Unlock()
		return s.snapshot(), errors.New("未识别到账号名称，请重新登录")
	}
	s.confirmBusy = true
	avatar, wechatSession := s.avatar, s.wechatSession
	s.updatedAt = time.Now()
	s.mu.Unlock()

	if s.platform == "wechat_mp" && wechatSession != nil && wechatSession.Valid() {
		err := getWeChatWeb(a).vault.SaveFor(s.accountID, *wechatSession)
		core.LogWeChat(s.logCtx, "login.session_saved", map[string]any{"success": err == nil, "error": err})
	}

	if err := a.createPlatformAccount(s.accountID, s.platform, name, handle, avatar, customName, group, note); err != nil {
		s.mu.Lock()
		s.confirmBusy = false
		s.updatedAt = time.Now()
		s.mu.Unlock()
		return s.snapshot(), err
	}

	s.mu.Lock()
	s.confirmBusy = false
	s.mu.Unlock()
	if s.finish(platformLoginSuccess, "") {
		a.emitPlatformLogin(s)
	}
	logLW("login success sid=%s account=%s platform=%s name=%q", s.id, s.accountID, s.platform, name)
	return s.snapshot(), nil
}

// CancelPlatformLogin 取消一次登录：停轮询、关掉该实例的登录窗口、状态置 canceled。
// 已结束的会话重复取消不报错（前端可能在弹窗关闭动画里再调一次）。
func (a *App) CancelPlatformLogin(sessionID string) error {
	s := platformLoginByID(strings.TrimSpace(sessionID))
	if s == nil {
		return errors.New("登录会话不存在或已过期")
	}
	s.finish(platformLoginCanceled, "已取消登录")
	key := s.key
	a.closePlatformWindow(key)
	a.emitPlatformLogin(s)
	return nil
}

// closePlatformWindow 关闭某次登录的原生网页窗口。
//
// Wails 模式必须在 UI 线程（InvokeSync）关 WebView2；Electron sidecar 模式没有 Wails
// 应用，application.InvokeSync 会解引用 nil 而 panic（曾导致「关掉弹窗后网页还在」），
// 此时直接调用 platformweb.CloseWindow——它内部经 ElectronCloseWindow 交给 Electron 关窗。
func (a *App) closePlatformWindow(key string) {
	if a.wails == nil {
		platformweb.CloseWindow(key)
		return
	}
	application.InvokeSync(func() { platformweb.CloseWindow(key) })
}

// setPlatformWindowVisible 显示/隐藏某个平台网页窗口。
// 同 closePlatformWindow：Electron sidecar 没有 Wails 应用，application.InvokeSync 会 nil 解引用
// panic（曾让「重试存草稿/推送」直接把整个 Go sidecar 打挂，前端报「Emulsion 后端已退出 code=2」）。
func (a *App) setPlatformWindowVisible(key string, visible bool) {
	if a.wails == nil {
		_ = platformweb.SetWindowVisible(key, visible)
		return
	}
	application.InvokeSync(func() { _ = platformweb.SetWindowVisible(key, visible) })
}

// platformLoginTarget 解析某个平台的登录入口 URL 与窗口标题。两条入口
// （StartPlatformLogin / OpenPlatformWindow）共用，避免各写一份 URL 表与禁用规则。
func platformLoginTarget(base string) (url, title string, err error) {
	if strings.TrimSpace(base) == "" {
		return "", "", errors.New("缺少平台参数")
	}
	// 这个入口只用于「添加账号」。平台被暂时禁用新增时直接拦掉，
	// 但已存在账号的内嵌网页走的是 AttachPlatformWebView，不受影响。
	if reason := platformAddBlockedReason(base); reason != "" {
		return "", "", errors.New(reason)
	}
	url = platformWebURLs[base]
	if lu := platformWebLoginURLs[base]; lu != "" {
		url = lu
	}
	if url == "" {
		return "", "", errors.New("这个平台没有网页版入口")
	}
	name := platformWebTitles[base]
	if name == "" {
		name = base
	}
	return url, "登录 · " + name + " · Emulsion", nil
}

// startPlatformLogin 是两条入口（StartPlatformLogin / OpenPlatformWindow）共用的实现：
// 校验平台 → 建会话 → 开窗口 → 起轮询。accountID 为空时自动分配。
func (a *App) startPlatformLogin(base, accountID string) (*platformLoginSession, error) {
	url, title, err := platformLoginTarget(base)
	if err != nil {
		return nil, err
	}
	if accountID == "" {
		accountID = newPlatformAccountID()
	}
	key := base + "#" + accountID

	s := newPlatformLoginSession(key, base, accountID, title)
	registerPlatformLogin(s)

	ctx, cancel := context.WithCancel(s.logCtx)
	s.mu.Lock()
	s.cancel = cancel
	s.mu.Unlock()

	if a.wails == nil {
		// Electron sidecar：用 Electron 打开平台网页窗口（每账号持久分区）；登录检测走
		// Electron 的 CDP 端口（platformweb.ElectronDebugPort 注入），runPlatformLogin 逻辑不变。
		electronOpenPlatform(base, url, title, key, true)
		a.emitPlatformLogin(s)
		go a.runPlatformLogin(ctx, s)
		return s, nil
	}

	var openErr error
	application.InvokeSync(func() {
		if openErr = ensurePlatformMainWindow(); openErr != nil {
			return
		}
		openErr = platformweb.OpenPopup(key, url)
	})
	if openErr != nil {
		// 窗口没开起来：会话直接终结并返回明确原因，轮询不启动。
		s.finish(platformLoginFailed, openErr.Error())
		a.emitPlatformLogin(s)
		return nil, openErr
	}

	a.emitPlatformLogin(s)
	go a.runPlatformLogin(ctx, s)
	return s, nil
}

// PlacePlatformLoginWindow 把登录弹窗摆到主窗口客户区里的矩形（CSS px + dpr）。
// 前端每次「洞」的位置/尺寸变化（窗口缩放、卡片布局、状态行换行）都会调它，
// 让原生网页始终落在弹窗卡片里，看起来就是一个整体。
func (a *App) PlacePlatformLoginWindow(sessionID string, x, y, w, h int, dpr float64) error {
	s := platformLoginByID(strings.TrimSpace(sessionID))
	if s == nil {
		return errors.New("登录会话不存在或已过期")
	}
	if a.wails == nil {
		// Electron 模式：登录网页是主窗口的无边框 owned 子窗口，交给 Electron 把它摆进
		// 弹窗卡片中间那块「洞」里（换算屏幕坐标后 setBounds），从而看起来是应用内弹窗。
		electronPlacePlatformLogin(s.key, x, y, w, h, dpr)
		return nil
	}
	var placeErr error
	application.InvokeSync(func() {
		placeErr = platformweb.PlacePopupInMainWindow(s.key, x, y, w, h, dpr)
	})
	return placeErr
}

// HideAllPlatformWebViews 隐藏所有内嵌平台网页。登录弹窗打开时前端调用：
// 内嵌网页是原生子窗口，会盖住 HTML 遮罩与弹窗卡片，模态期间必须先让位。
func (a *App) HideAllPlatformWebViews() {
	if a.wails == nil {
		// Electron sidecar：内嵌网页是 DOM <webview>，无需让位；直接调用即可（panes 为空）。
		platformweb.HideAllVisible()
		return
	}
	application.InvokeSync(platformweb.HideAllVisible)
}
