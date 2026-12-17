package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/services/core"
)

const (
	wechatPublishDraftCreated = "draft_created"
	wechatPublishPublishing   = "publishing"
	wechatPublishScanning     = "scanning"
	wechatPublishPublished    = "published"
	wechatPublishFailed       = "failed"
	wechatPublishCanceled     = "canceled"
	wechatPublishTimeout      = "timeout"

	wechatPublishEvent = "wechat:publish"

	// 会话只用于「观察最近一次发表」，长跑进程里不需要无限积累。
	wechatPublishMaxSessions = 32
)

const (
	wechatStageCheck = iota
	wechatStageDraft
	wechatStageSubmit
	wechatStageConfirm
)

// wechatPublishSnapshot 是会话的只读快照，直接作为绑定返回值与事件 payload。
type wechatPublishSnapshot struct {
	SessionID string `json:"sessionId"`
	AccountID string `json:"accountId"`
	State     string `json:"state"`
	Stage     int    `json:"stage"`
	Message   string `json:"message"`
	// AppMsgID 是这次建的草稿 id（发表成功后也用它定位「发表记录」）。
	AppMsgID        string `json:"appMsgId"`
	ConfirmationPNG string `json:"confirmationPng,omitempty"`
	// Preview 表示本次会话只展示微信预览二维码，不提交发表。
	Preview   bool  `json:"preview"`
	UpdatedAt int64 `json:"updatedAt"`
}

type wechatPublishSession struct {
	id        string
	key       string // platformweb 实例键：`wechat_mp#账号ID`
	accountID string
	preview   bool
	logCtx    context.Context

	mu              sync.Mutex
	state           string
	stage           int
	message         string
	appMsgID        string
	confirmationPNG string
	updatedAt       time.Time
	done            bool
	cancel          context.CancelFunc
}

var wechatPublishes = struct {
	mu   sync.Mutex
	list map[string]*wechatPublishSession
}{list: map[string]*wechatPublishSession{}}

func newWechatPublishSession(key, accountID string) *wechatPublishSession {
	s := &wechatPublishSession{
		id:        newPlatformAccountID(),
		key:       key,
		accountID: accountID,
		state:     wechatPublishDraftCreated,
		stage:     wechatStageCheck,
		message:   "正在校验公众号登录状态与账号身份",
		updatedAt: time.Now(),
	}
	s.logCtx = core.WithWeChatTrace(context.Background(), s.id, accountID, "publish")
	return s
}

func (s *wechatPublishSession) snapshot() wechatPublishSnapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return wechatPublishSnapshot{
		SessionID:       s.id,
		AccountID:       s.accountID,
		State:           s.state,
		Stage:           s.stage,
		Message:         s.message,
		AppMsgID:        s.appMsgID,
		ConfirmationPNG: s.confirmationPNG,
		Preview:         s.preview,
		UpdatedAt:       s.updatedAt.UnixMilli(),
	}
}

// setState 写入过程态（终态写入被忽略：终态只允许由 finish 写一次）。
func (s *wechatPublishSession) setState(stage int, state, message, confirmationPNG string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return false
	}
	if s.stage == stage && s.state == state && s.message == message && s.confirmationPNG == confirmationPNG {
		return false
	}
	s.state = state
	s.stage = stage
	s.message = message
	s.confirmationPNG = confirmationPNG
	s.updatedAt = time.Now()
	return true
}

func (s *wechatPublishSession) setAppMsgID(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id != "" {
		s.appMsgID = id
		core.SetWeChatTraceDraft(s.logCtx, id)
		core.LogWeChat(s.logCtx, "draft.ready", nil)
	}
	s.updatedAt = time.Now()
}

// finish 写入终态并停止流程。返回是否写入成功（重复调用只有第一次生效）。
func (s *wechatPublishSession) finish(state, message string) bool {
	s.mu.Lock()
	if s.done {
		s.mu.Unlock()
		return false
	}
	s.done = true
	s.confirmationPNG = ""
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

func registerWechatPublish(s *wechatPublishSession) error {
	wechatPublishes.mu.Lock()
	defer wechatPublishes.mu.Unlock()
	if wechatPublishes.list == nil {
		wechatPublishes.list = map[string]*wechatPublishSession{}
	}
	var oldestID string
	var oldest int64
	for id, candidate := range wechatPublishes.list {
		candidate.mu.Lock()
		done, updated := candidate.done, candidate.updatedAt.UnixMilli()
		candidate.mu.Unlock()
		if !done && candidate.accountID == s.accountID {
			return errors.New("该公众号已有文章正在发表，请等待本次操作结束")
		}
		if done && (oldestID == "" || updated < oldest) {
			oldestID, oldest = id, updated
		}
	}
	if len(wechatPublishes.list) >= wechatPublishMaxSessions && oldestID != "" {
		delete(wechatPublishes.list, oldestID)
	}
	wechatPublishes.list[s.id] = s
	return nil
}

func wechatPublishByID(id string) *wechatPublishSession {
	wechatPublishes.mu.Lock()
	defer wechatPublishes.mu.Unlock()
	return wechatPublishes.list[id]
}

func (a *App) emitWeChatPublish(s *wechatPublishSession) {
	if a == nil || s == nil {
		return
	}
	snapshot := s.snapshot()
	core.ObserveWeChat(s.logCtx, "publish.state", map[string]any{"state": snapshot.State, "stage": snapshot.Stage, "message": snapshot.Message, "preview": snapshot.Preview, "qrPresent": snapshot.ConfirmationPNG != ""})
	snapshot.ConfirmationPNG = ""
	a.emitEvent(wechatPublishEvent, snapshot)
}

// StartWeChatPublish 发起一次「建草稿 → 打开后台 → 点发表 → 需要就显示二维码」的完整流程。
// 立即返回首个快照；后续状态经 `wechat:publish` 事件推送，也可用 GetWeChatPublishState 轮询。
func (a *App) StartWeChatPublish(accountId string, input wechatWebPublishInput) (wechatPublishSnapshot, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return wechatPublishSnapshot{}, errors.New("缺少公众号账号")
	}
	if err := validateWechatArticle(input, !input.Preview); err != nil {
		return wechatPublishSnapshot{}, err
	}
	key := "wechat_mp#" + accountId
	s := newWechatPublishSession(key, accountId)
	s.preview = input.Preview
	if input.Preview {
		s.logCtx = core.WithWeChatTrace(context.Background(), s.id, accountId, "preview")
	}
	s.setAppMsgID(input.AppMsgID)
	ctx, cancel := context.WithTimeout(s.logCtx, 4*time.Minute)
	s.cancel = cancel
	if err := registerWechatPublish(s); err != nil {
		core.LogWeChat(ctx, "publish.rejected", map[string]any{"error": err})
		cancel()
		return wechatPublishSnapshot{}, err
	}
	core.LogWeChat(ctx, "publish.start", map[string]any{"groupSend": input.GroupSend, "preview": input.Preview})
	a.emitWeChatPublish(s)
	go a.runWeChatPublish(ctx, s, input)
	return s.snapshot(), nil
}

// GetWeChatPublishState 取会话当前状态。前端漏收事件时用它兜底轮询（低频）。
func (a *App) GetWeChatPublishState(sessionID string) (wechatPublishSnapshot, error) {
	s := wechatPublishByID(strings.TrimSpace(sessionID))
	if s == nil {
		return wechatPublishSnapshot{}, errors.New("发布会话不存在或已过期")
	}
	return s.snapshot(), nil
}

// CancelWeChatPublish 停止本次发表会话。
func (a *App) CancelWeChatPublish(sessionID string) error {
	s := wechatPublishByID(strings.TrimSpace(sessionID))
	if s == nil {
		return errors.New("发布会话不存在或已过期")
	}
	s.cancel()
	return nil
}

// runWeChatPublish 是完整的发表流程。所有失败都通过 finish(failed) 收尾，不 panic 到外层。
func (a *App) runWeChatPublish(ctx context.Context, s *wechatPublishSession, input wechatWebPublishInput) {
	c := getWeChatWeb(a)
	defer s.cancel()

	if input.Preview {
		a.runWeChatPreview(ctx, s, input)
		return
	}

	fail := func(err error) {
		state, message := wechatPublishFailed, err.Error()
		switch ctx.Err() {
		case context.Canceled:
			state, message = wechatPublishCanceled, "已停止等待。如已在微信确认，请核对发布记录。"
		case context.DeadlineExceeded:
			state, message = wechatPublishTimeout, "等待微信回执超时，请核对发布记录后再试"
		}
		if s.finish(state, message) {
			a.emitWeChatPublish(s)
		}
	}

	if electronCallbackBase != "" {
		if _, err := c.pythonDraftOrPublish(ctx, s.accountID, input, s); err != nil {
			fail(err)
		} else if s.finish(wechatPublishPublished, "微信已确认发布成功") {
			a.emitWeChatPublish(s)
		}
		return
	}

	progress := func(stage int, message string) {
		if s.setState(stage, wechatPublishDraftCreated, message, "") {
			a.emitWeChatPublish(s)
		}
	}
	client, session, err := c.publishSession(ctx, s.accountID)
	if err != nil {
		fail(err)
		return
	}
	conn := newElectronPlatformConn(s.key + "/publish-" + s.id)
	progress(wechatStageCheck, "正在连接该公众号的后台")
	if err := wechatWaitPublishPage(ctx, conn, ""); err != nil {
		fail(fmt.Errorf("发布确认页未就绪：%w", err))
		return
	}
	appMsgID := input.AppMsgID
	if appMsgID == "" {
		appMsgID, err = createWechatArticleDraft(ctx, client, session, input, func(_ int, message string) {
			progress(wechatStageDraft, message)
		})
		if err != nil {
			fail(err)
			return
		}
	}
	s.setAppMsgID(appMsgID)
	if ctx.Err() != nil {
		fail(ctx.Err())
		return
	}
	progress(wechatStageSubmit, "草稿已保存，正在打开这篇文章的微信草稿")

	editURL := fmt.Sprintf(
		"https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&appmsgid=%s&token=%s&lang=zh_CN",
		url.QueryEscape(appMsgID), url.QueryEscape(session.Token),
	)
	if _, err := conn.call(ctx, "Page.navigate", map[string]any{"url": editURL}); err != nil {
		fail(fmt.Errorf("打开公众号草稿编辑页失败：%w", err))
		return
	}

	if err := wechatWaitPublishPage(ctx, conn, appMsgID); err != nil {
		fail(fmt.Errorf("微信未显示该草稿的发布按钮，请检查账号登录状态和发布权限：%w", err))
		return
	}
	if ctx.Err() != nil {
		fail(ctx.Err())
		return
	}
	progress(wechatStageSubmit, "正在向微信提交发布请求")
	first, err := wechatReadProbe(ctx, conn, appMsgID, "start", input.GroupSend)
	if err != nil || !first.Clicked {
		fail(errors.New("微信编辑器未能发起这篇草稿的发布确认"))
		return
	}
	waiting := "发布请求已提交，正在等待微信返回确认码或发布结果"
	s.setState(wechatStageConfirm, wechatPublishPublishing, waiting, "")
	a.emitWeChatPublish(s)
	step := "confirm"
	for {
		if ctx.Err() != nil {
			fail(ctx.Err())
			return
		}
		probe, err := wechatReadProbe(ctx, conn, appMsgID, step, input.GroupSend)
		if ctx.Err() != nil {
			fail(ctx.Err())
			return
		}
		state, message, png := wechatPublishPublishing, waiting, ""
		if err == nil && probe.Official {
			if probe.Failure != "" {
				fail(errors.New(probe.Failure))
				return
			}
			if probe.Published {
				if s.finish(wechatPublishPublished, "微信已确认发布成功") {
					a.emitWeChatPublish(s)
				}
				return
			}
			if probe.Clicked || probe.ConfirmationPNG != "" {
				step = "observe"
			}
			if probe.Scanned {
				waiting = "微信已识别扫码，正在等待手机确认和发布结果"
				message = waiting
			} else if probe.ConfirmationPNG != "" {
				waiting = "正在等待微信返回发布结果"
			}
			if probe.ConfirmationPNG != "" {
				state, message, png = wechatPublishScanning, "请用管理员微信扫描上方二维码，在手机上确认发布", probe.ConfirmationPNG
			}
		}
		if s.setState(wechatStageConfirm, state, message, png) {
			a.emitWeChatPublish(s)
		}
		select {
		case <-ctx.Done():
			fail(ctx.Err())
			return
		case <-time.After(750 * time.Millisecond):
		}
	}
}

// runWeChatPreview 打开草稿的微信「扫码预览」，把预览二维码交给前端弹窗。
// 预览不提交发表，拿到二维码后只保持会话，等用户关闭或超时。
func (a *App) runWeChatPreview(ctx context.Context, s *wechatPublishSession, input wechatWebPublishInput) {
	c := getWeChatWeb(a)
	fail := func(err error) {
		state, message := wechatPublishFailed, err.Error()
		switch ctx.Err() {
		case context.Canceled:
			state, message = wechatPublishCanceled, "预览已关闭"
		case context.DeadlineExceeded:
			state, message = wechatPublishTimeout, "预览二维码已失效，请重新打开预览"
		}
		if s.finish(state, message) {
			a.emitWeChatPublish(s)
		}
	}

	client, session, err := c.publishSession(ctx, s.accountID)
	if err != nil {
		fail(err)
		return
	}
	conn := newElectronPlatformConn(s.key + "/publish-" + s.id)
	progress := func(stage int, message string) {
		if s.setState(stage, wechatPublishDraftCreated, message, "") {
			a.emitWeChatPublish(s)
		}
	}
	progress(wechatStageCheck, "正在连接该公众号的后台")
	if err := wechatWaitPublishPage(ctx, conn, ""); err != nil {
		fail(fmt.Errorf("预览页未就绪：%w", err))
		return
	}
	appMsgID := input.AppMsgID
	if appMsgID == "" {
		appMsgID, err = createWechatArticleDraft(ctx, client, session, input, func(_ int, message string) {
			progress(wechatStageDraft, message)
		})
		if err != nil {
			fail(err)
			return
		}
	}
	s.setAppMsgID(appMsgID)
	if ctx.Err() != nil {
		fail(ctx.Err())
		return
	}
	progress(wechatStageSubmit, "草稿已保存，正在打开这篇文章的微信草稿")
	editURL := fmt.Sprintf(
		"https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&appmsgid=%s&token=%s&lang=zh_CN",
		url.QueryEscape(appMsgID), url.QueryEscape(session.Token),
	)
	if _, err := conn.call(ctx, "Page.navigate", map[string]any{"url": editURL}); err != nil {
		fail(fmt.Errorf("打开公众号草稿编辑页失败：%w", err))
		return
	}
	if err := wechatWaitPublishPage(ctx, conn, appMsgID); err != nil {
		fail(fmt.Errorf("微信未能打开这篇草稿的编辑页：%w", err))
		return
	}
	if ctx.Err() != nil {
		fail(ctx.Err())
		return
	}
	progress(wechatStageSubmit, "正在打开微信预览")
	first, err := wechatReadProbe(ctx, conn, appMsgID, "preview", false)
	if err != nil || !first.Clicked {
		fail(errors.New("微信编辑器未能打开预览"))
		return
	}
	for {
		if ctx.Err() != nil {
			fail(ctx.Err())
			return
		}
		probe, err := wechatReadProbe(ctx, conn, appMsgID, "preview-qr", false)
		if ctx.Err() != nil {
			fail(ctx.Err())
			return
		}
		if err == nil && probe.Official && probe.ConfirmationPNG != "" {
			if s.setState(wechatStageConfirm, wechatPublishScanning, "请用微信扫描上方二维码，在手机上预览这篇文章", probe.ConfirmationPNG) {
				a.emitWeChatPublish(s)
			}
			<-ctx.Done()
			fail(ctx.Err())
			return
		}
		select {
		case <-ctx.Done():
			fail(ctx.Err())
			return
		case <-time.After(750 * time.Millisecond):
		}
	}
}

type wechatPublishProbe struct {
	Official        bool
	PublishReady    bool
	Published       bool
	Scanned         bool
	Clicked         bool
	ConfirmationPNG string
	Failure         string
	PagePath        string
	Dialog          string
	DialogText      string
	Action          string
	Notice          string
}

//go:embed wechat_publish_page.js
var wechatPublishPage string

func wechatReadProbe(ctx context.Context, conn PlatformConn, draftID, step string, groupSend bool) (wechatPublishProbe, error) {
	args, _ := json.Marshal([]any{draftID, step, groupSend})
	expr := "(" + wechatPublishPage + ")(..." + string(args) + ")"
	var probe wechatPublishProbe
	value, err := xhsEvalString(ctx, conn, expr)
	if err == nil {
		err = json.Unmarshal([]byte(value), &probe)
	}
	fields := map[string]any{"step": step, "official": probe.Official, "publishReady": probe.PublishReady, "published": probe.Published, "scanned": probe.Scanned, "clicked": probe.Clicked, "qrPresent": probe.ConfirmationPNG != "", "failure": probe.Failure, "pagePath": probe.PagePath, "dialog": probe.Dialog, "dialogText": probe.DialogText, "action": probe.Action, "notice": probe.Notice}
	if err != nil {
		fields["error"] = err
	}
	core.ObserveWeChat(ctx, "publish.probe", fields)
	return probe, err
}

func wechatWaitPublishPage(ctx context.Context, conn PlatformConn, draftID string) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for {
		probe, err := wechatReadProbe(ctx, conn, draftID, "ready", false)
		if err == nil && probe.Official && (draftID == "" || probe.PublishReady) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(400 * time.Millisecond):
		}
	}
}
