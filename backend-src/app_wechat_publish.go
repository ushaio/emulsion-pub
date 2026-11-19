package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/official"
)

// 公众号「发表」：在建好草稿之后，驱动该账号自己的 WebView2 打开这篇草稿的编辑页、
// 点「发表」，并把发表过程中平台弹出的**扫码确认二维码**取出来交给前端弹窗显示。
//
// 为什么走 CDP 驱动网页、而不是继续纯接口：
//   - 建草稿能走接口（`operate_appmsg?sub=create`，见 app_wechat_web.go）；但真正「发表」
//     这一步，平台常要求管理员用微信扫码确认 —— 接口不会替用户把二维码递到手上。
//   - 这个账号的网页实例本来就登录着（同一个 WebView2 profile，见 platformweb），让平台
//     自己的页面去做它该做的事，比逆向那串易变的发表接口稳得多，也正好把二维码原样拿到。
//
// 边界（刻意不做的事）：
//   - 只点「发表」，不代替用户在后台做「群发通知粉丝」这类更高的不可逆动作；
//   - 二维码只在本机、只给前端当图片显示，不落日志、不落盘；
//   - 抓不到二维码又不报成功时，如实把页面停在的位置告诉用户，不谎报已发表。
//
// 事件 `wechat:publish` 广播状态；权威值始终可用 GetWeChatPublishState 重新取（前端漏事件
// 不会卡死）。绑定：StartWeChatPublish / GetWeChatPublishState / CancelWeChatPublish。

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

// wechatPublishSnapshot 是会话的只读快照，直接作为绑定返回值与事件 payload。
// 字段全部是可给前端看的非敏感信息。
type wechatPublishSnapshot struct {
	SessionID string `json:"sessionId"`
	AccountID string `json:"accountId"`
	State     string `json:"state"`
	Message   string `json:"message"`
	// AppMsgID 是这次建的草稿 id（发表成功后也用它定位「发表记录」）。
	AppMsgID string `json:"appMsgId"`
	// QrImage 是扫码确认二维码的 PNG data URL；不需要扫码、或还没到扫码那一步时为空。
	QrImage string `json:"qrImage"`
	// NeedScan 表示当前正停在「等用户扫码」这一步（前端据此展示二维码区）。
	NeedScan  bool  `json:"needScan"`
	UpdatedAt int64 `json:"updatedAt"`
}

type wechatPublishSession struct {
	id        string
	key       string // platformweb 实例键：`wechat_mp#账号ID`
	accountID string

	mu        sync.Mutex
	state     string
	message   string
	appMsgID  string
	qrImage   string
	needScan  bool
	updatedAt time.Time
	done      bool
	cancel    context.CancelFunc
}

var wechatPublishes = struct {
	mu   sync.Mutex
	list map[string]*wechatPublishSession
}{list: map[string]*wechatPublishSession{}}

func newWechatPublishSession(key, accountID string) *wechatPublishSession {
	return &wechatPublishSession{
		id:        newPlatformAccountID(),
		key:       key,
		accountID: accountID,
		state:     wechatPublishDraftCreated,
		updatedAt: time.Now(),
	}
}

func (s *wechatPublishSession) snapshot() wechatPublishSnapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return wechatPublishSnapshot{
		SessionID: s.id,
		AccountID: s.accountID,
		State:     s.state,
		Message:   s.message,
		AppMsgID:  s.appMsgID,
		QrImage:   s.qrImage,
		NeedScan:  s.needScan,
		UpdatedAt: s.updatedAt.Unix(),
	}
}

// setState 写入过程态（终态写入被忽略：终态只允许由 finish 写一次）。
func (s *wechatPublishSession) setState(state, message string) bool {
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

func (s *wechatPublishSession) setAppMsgID(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id != "" {
		s.appMsgID = id
	}
	s.updatedAt = time.Now()
}

// setQR 记录二维码并切到「等扫码」。
func (s *wechatPublishSession) setQR(qr string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return
	}
	s.qrImage = qr
	s.needScan = true
	s.state = wechatPublishScanning
	s.message = "请用微信扫一扫下方二维码，确认发表这篇公众号文章"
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

func registerWechatPublish(s *wechatPublishSession) {
	wechatPublishes.mu.Lock()
	defer wechatPublishes.mu.Unlock()
	if wechatPublishes.list == nil {
		wechatPublishes.list = map[string]*wechatPublishSession{}
	}
	if len(wechatPublishes.list) >= wechatPublishMaxSessions {
		var oldestID string
		var oldest int64
		for id, candidate := range wechatPublishes.list {
			ts := candidate.snapshot().UpdatedAt
			if oldestID == "" || ts < oldest {
				oldestID, oldest = id, ts
			}
		}
		if oldestID != "" {
			delete(wechatPublishes.list, oldestID)
		}
	}
	wechatPublishes.list[s.id] = s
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
	a.emitEvent(wechatPublishEvent, s.snapshot())
}

// StartWeChatPublish 发起一次「建草稿 → 打开后台 → 点发表 → 需要就显示二维码」的完整流程。
// 立即返回首个快照；后续状态经 `wechat:publish` 事件推送，也可用 GetWeChatPublishState 轮询。
func (a *App) StartWeChatPublish(accountId string, input wechatWebPublishInput) (wechatPublishSnapshot, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return wechatPublishSnapshot{}, errors.New("缺少公众号账号")
	}
	if strings.TrimSpace(input.Title) == "" {
		return wechatPublishSnapshot{}, errors.New("文章标题不能为空")
	}
	key := "wechat_mp#" + accountId
	s := newWechatPublishSession(key, accountId)
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	s.cancel = cancel
	s.mu.Unlock()
	registerWechatPublish(s)
	a.emitWeChatPublish(s)
	go a.runWeChatPublish(ctx, s, input)
	return s.snapshot(), nil
}

// GetWeChatPublishState 取会话当前状态。前端漏收事件时用它兜底轮询（低频）。
func (a *App) GetWeChatPublishState(sessionID string) (wechatPublishSnapshot, error) {
	s := wechatPublishByID(strings.TrimSpace(sessionID))
	if s == nil {
		return wechatPublishSnapshot{}, errors.New("发表会话不存在或已过期")
	}
	return s.snapshot(), nil
}

// CancelWeChatPublish 取消一次发表：停流程、把网页窗口恢复出来、状态置 canceled。
func (a *App) CancelWeChatPublish(sessionID string) error {
	s := wechatPublishByID(strings.TrimSpace(sessionID))
	if s == nil {
		return errors.New("发表会话不存在或已过期")
	}
	s.finish(wechatPublishCanceled, "已取消发表（草稿仍在后台草稿箱）")
	a.setPlatformWindowVisible(s.key, true)
	a.emitWeChatPublish(s)
	return nil
}

// runWeChatPublish 是完整的发表流程。所有失败都通过 finish(failed) 收尾，不 panic 到外层。
func (a *App) runWeChatPublish(parent context.Context, s *wechatPublishSession, input wechatWebPublishInput) {
	c := getWeChatWeb(a)
	ctx, cancel := context.WithTimeout(parent, 4*time.Minute)
	defer cancel()

	fail := func(err error) {
		if s.finish(wechatPublishFailed, err.Error()) {
			a.setPlatformWindowVisible(s.key, true)
			a.emitWeChatPublish(s)
		}
	}

	// ① 会话：网页还在就现抓一份（token 会轮换），抓不到退回已存会话。
	session, ok := c.vault.LoadFor(s.accountID)
	if fresh, err := c.captureFor(s.accountID); err == nil && fresh.Valid() {
		session, ok = fresh, true
	}
	if !ok || !session.Valid() {
		fail(errors.New("该公众号账号还没有可用会话，请先登录"))
		return
	}

	// ② 先确保该账号有一份可调试的公众号网页实例：既要用页面里的 wx.data 取封面上传票据，
	//    稍后也要在这个页面里点「发表」——绝不把主窗口当兜底（见 wechatPublishEnsurePort）。
	port, err := wechatPublishEnsurePort(s.key)
	if err != nil {
		fail(err)
		return
	}
	conn, err := wechatPublishConn(ctx, port, "")
	if err != nil {
		fail(err)
		return
	}
	defer conn.Close()

	// ②.1 尽力从页面取一次素材上传票据（拿不到不影响建草稿，只是封面要后台手动补）。
	if wd := wechatReadWxData(ctx, conn); wd.Ticket != "" {
		session.Ticket = wd.Ticket
		if wd.User != "" {
			session.UserName = wd.User
		}
		if wd.Svr != 0 {
			session.SvrTime = wd.Svr
		}
	}

	// ③ 建草稿（接口）。封面失败降级为「不带封面」，绝不阻断发表；封面 id 不被接受时也重试一次。
	art := official.WeChatWebArticle{
		Title:       input.Title,
		Author:      input.Author,
		ContentHTML: input.ContentHTML,
		Digest:      input.Digest,
	}
	coverWarning := ""
	if cover := strings.TrimSpace(input.CoverURL); cover != "" {
		thumb, cerr := c.client.UploadImageMaterial(ctx, session, cover)
		if cerr != nil {
			coverWarning = "封面未自动上传，请在后台手动补封面"
		} else {
			art.CoverThumbMediaID = thumb
		}
	}
	appMsgID, err := c.client.PublishDraft(ctx, session, art)
	if err != nil && art.CoverThumbMediaID != "" {
		art.CoverThumbMediaID = ""
		coverWarning = "封面未能设置，已先建无封面草稿"
		appMsgID, err = c.client.PublishDraft(ctx, session, art)
	}
	if err != nil {
		fail(err)
		return
	}
	s.setAppMsgID(appMsgID)
	msg := "草稿已建好，正在打开后台并点发表…"
	if coverWarning != "" {
		msg = coverWarning + "；" + msg
	}
	s.setState(wechatPublishDraftCreated, msg)
	a.emitWeChatPublish(s)

	// ④ 打开这篇草稿的编辑页（明确带 appmsgid 与 token，直接落到「已有草稿」编辑器）。
	editURL := fmt.Sprintf(
		"https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&appmsgid=%s&token=%s&lang=zh_CN",
		url.QueryEscape(appMsgID), url.QueryEscape(session.Token),
	)
	if _, err := conn.call(ctx, "Page.navigate", map[string]any{"url": editURL}); err != nil {
		fail(fmt.Errorf("打开公众号草稿编辑页失败：%w", err))
		return
	}

	// ⑤ 等编辑器渲染出来（底部按钮出现即可操作）。
	if _, err := wechatWaitProbe(ctx, conn, func(p wechatPublishProbe) bool {
		return p.PublishBtn != ""
	}, 30*time.Second); err != nil {
		fail(fmt.Errorf("公众号草稿编辑页没有就绪（后台结构可能变了）：%w", err))
		return
	}

	// ⑥ 关掉可能挡住底部按钮的引导弹窗（「我知道了」之类）。
	_, _ = xhsEvalString(ctx, conn, wechatDismissDialogExpr)

	// ⑦ 点「发表」。找不到就如实报错，不去猜别的按钮。
	label, err := xhsEvalString(ctx, conn, wechatClickPublishExpr)
	if err != nil {
		fail(fmt.Errorf("点击公众号「发表」失败：%w", err))
		return
	}
	if strings.TrimSpace(label) == "" {
		fail(errors.New("没找到公众号的「发表」按钮（后台结构可能变了），请到后台手动发表"))
		return
	}
	s.setState(wechatPublishPublishing, fmt.Sprintf("已点「%s」，等待平台处理…", label))
	a.emitWeChatPublish(s)

	// ⑧ 轮询：要么弹出二维码（藏窗口、交给前端弹窗），要么成功 / 失败。
	wechatPublishWatch(ctx, a, s, conn)
}

// wechatPublishWatch 轮询页面，推进「扫码 → 完成」的状态机，直到终态或超时。
func wechatPublishWatch(ctx context.Context, a *App, s *wechatPublishSession, conn *wechatCDPConn) {
	deadline := time.Now().Add(3 * time.Minute)
	var lastQR string
	hidden := false
	for {
		if time.Now().After(deadline) {
			if s.finish(wechatPublishTimeout, "等待发表结果超时：请到后台「发表记录」确认是否已发出") {
				a.setPlatformWindowVisible(s.key, true)
				a.emitWeChatPublish(s)
			}
			return
		}
		probe, err := wechatReadProbe(ctx, conn)
		if err == nil {
			// 出现二维码：第一次出现时把原生网页窗口藏起来（它会盖住 HTML 弹窗），并广播。
			if probe.QR != "" && probe.QR != lastQR {
				lastQR = probe.QR
				if !hidden {
					a.setPlatformWindowVisible(s.key, false)
					hidden = true
				}
				s.setQR(probe.QR)
				a.emitWeChatPublish(s)
			}
			// 成功：平台 toast 报成功，或页面跳到了「发表记录」。
			if wechatProbeSucceeded(probe) {
				if s.finish(wechatPublishPublished, "已发表成功") {
					a.closePlatformWindow(s.key)
					a.emitWeChatPublish(s)
				}
				return
			}
			// 失败：平台给出明确错误。
			if wechatProbeFailed(probe) {
				if s.finish(wechatPublishFailed, "发表失败："+probe.Toast) {
					a.setPlatformWindowVisible(s.key, true)
					a.emitWeChatPublish(s)
				}
				return
			}
		}
		select {
		case <-ctx.Done():
			// 取消 / 超时由调用方（CancelWeChatPublish 或上层 context）收尾；这里只退出。
			return
		case <-time.After(900 * time.Millisecond):
		}
	}
}

// ─── CDP：读取页面状态、点击发表 ─────────────────────────────────────────

type wechatPublishProbe struct {
	Href       string `json:"href"`
	Ready      bool   `json:"ready"`
	PublishBtn string `json:"publishBtn"`
	QR         string `json:"qr"`
	Toast      string `json:"toast"`
	Dialog     bool   `json:"dialog"`
}

// wechatPublishProbeExpr 一次读齐：页面地址、编辑区是否就绪、底部「发表」按钮文案、
// 扫码二维码（img/canvas 转 data URL）、平台 toast 文案、是否有弹窗。
//
// 二维码识别不写死选择器：先找 src 里带 qrcode/safeqr 的 img，再退到「弹窗里接近正方形、
// 边长 ≥100 的 img/canvas」，最后退到「页面上任何够大的 canvas」。抓到后优先转成 PNG data URL，
// 跨域污染 canvas 时退回原始 src（mp.weixin 的二维码多为同源，正常不会走到退路）。
const wechatPublishProbeExpr = `(function(){
  function vis(el){ return !!(el && el.offsetParent !== null); }
  var btns=[].slice.call(document.querySelectorAll('button,a,[role="button"],.weui-desktop-btn')).filter(vis);
  var pub='';
  for(var i=0;i<btns.length;i++){
    var t=(btns[i].textContent||'').replace(/\s+/g,'');
    if(t==='发表'||t==='群发'||t==='发表并群发'||t==='群发通知'){ pub=t; break; }
  }
  var cand=null;
  var imgs=[].slice.call(document.querySelectorAll('img')).filter(vis);
  for(var j=0;j<imgs.length;j++){
    var src=imgs[j].currentSrc||imgs[j].src||'';
    if(/qrcode|safeqr|qr_code|showqrcode|safe\//i.test(src)){ cand=imgs[j]; break; }
  }
  if(!cand){
    var cvs=[].slice.call(document.querySelectorAll('canvas')).filter(vis);
    for(var k=0;k<cvs.length;k++){
      var c=cvs[k], cw=c.width||c.clientWidth, ch=c.height||c.clientHeight;
      if(cw>=120 && ch>=120 && Math.abs(cw-ch)<=Math.max(14,cw*0.18)){ cand=c; break; }
    }
  }
  if(!cand){
    var dlgs=[].slice.call(document.querySelectorAll('.weui-desktop-dialog,[role="dialog"]')).filter(vis);
    if(dlgs.length){
      var sc=dlgs[dlgs.length-1];
      var inner=[].slice.call(sc.querySelectorAll('img,canvas')).filter(vis);
      for(var m=0;m<inner.length;m++){
        var el=inner[m];
        var w=el.clientWidth||el.naturalWidth||el.width, h=el.clientHeight||el.naturalHeight||el.height;
        if(w>=100 && h>=100 && Math.abs(w-h)<=Math.max(14,w*0.18)){ cand=el; break; }
      }
    }
  }
  var qr='';
  if(cand){
    try{
      if(cand.tagName==='CANVAS'){ qr=cand.toDataURL('image/png'); }
      else{
        var w2=cand.naturalWidth||cand.width||cand.clientWidth, h2=cand.naturalHeight||cand.height||cand.clientHeight;
        var cc=document.createElement('canvas'); cc.width=w2; cc.height=h2;
        cc.getContext('2d').drawImage(cand,0,0,w2,h2);
        qr=cc.toDataURL('image/png');
      }
    }catch(e){ qr=cand.currentSrc||cand.src||''; }
  }
  var toastEls=[].slice.call(document.querySelectorAll('.weui-desktop-toast,[class*="toast"],[class*="Toast"]')).filter(vis);
  var toast=toastEls.map(function(e){return (e.textContent||'').trim();}).join(' ');
  var ready=document.querySelectorAll('.ProseMirror').length>=1 || !!document.querySelector('div[contenteditable="true"]');
  return JSON.stringify({href:location.href, ready:ready, publishBtn:pub, qr:qr, toast:toast, dialog:!!document.querySelector('.weui-desktop-dialog')});
})()`

// wechatDismissDialogExpr 关掉引导弹窗：优先右上角 ×，其次「我知道了 / 知道了」按钮。
const wechatDismissDialogExpr = `(function(){
  var close=document.querySelector('.weui-desktop-dialog__close-btn');
  if(close){ close.click(); return '1'; }
  var btns=[].slice.call(document.querySelectorAll('button,a,[role="button"]')).filter(function(b){return b.offsetParent!==null;});
  for(var i=0;i<btns.length;i++){ var t=(btns[i].textContent||'').replace(/\s+/g,''); if(t==='我知道了'||t==='知道了'||t==='确定'){ btns[i].click(); return '1'; } }
  return '0';
})()`

// wechatClickPublishExpr 点底部「发表」按钮，返回点到的文案（找不到返回空串）。
const wechatClickPublishExpr = `(function(){
  var btns=[].slice.call(document.querySelectorAll('button,a,[role="button"],.weui-desktop-btn')).filter(function(b){return b.offsetParent!==null;});
  var want=['发表','群发','发表并群发','群发通知'];
  for(var w=0;w<want.length;w++){
    for(var i=0;i<btns.length;i++){
      var t=(btns[i].textContent||'').replace(/\s+/g,'');
      if(t===want[w]){ btns[i].click(); return t; }
    }
  }
  return '';
})()`

func wechatReadProbe(ctx context.Context, conn *wechatCDPConn) (wechatPublishProbe, error) {
	var probe wechatPublishProbe
	value, err := xhsEvalString(ctx, conn, wechatPublishProbeExpr)
	if err != nil {
		return probe, err
	}
	if strings.TrimSpace(value) == "" {
		return probe, errors.New("页面无响应")
	}
	if err := json.Unmarshal([]byte(value), &probe); err != nil {
		return probe, err
	}
	return probe, nil
}

// wechatWaitProbe 轮询页面状态直到满足条件或超时；返回最后一次读到的状态。
func wechatWaitProbe(ctx context.Context, conn *wechatCDPConn, done func(wechatPublishProbe) bool, timeout time.Duration) (wechatPublishProbe, error) {
	deadline := time.Now().Add(timeout)
	var last wechatPublishProbe
	var lastHref string
	for {
		if probe, err := wechatReadProbe(ctx, conn); err == nil {
			last = probe
			lastHref = probe.Href
			if done(probe) {
				return probe, nil
			}
		}
		if time.Now().After(deadline) {
			if lastHref == "" {
				return last, errors.New("页面一直没有响应")
			}
			return last, fmt.Errorf("页面停在 %s", lastHref)
		}
		select {
		case <-ctx.Done():
			return last, ctx.Err()
		case <-time.After(700 * time.Millisecond):
		}
	}
}

func wechatProbeSucceeded(p wechatPublishProbe) bool {
	if strings.Contains(p.Href, "/cgi-bin/appmsgpublish") {
		return true
	}
	return strings.Contains(p.Toast, "成功") || strings.Contains(p.Toast, "已发表") || strings.Contains(p.Toast, "完成")
}

func wechatProbeFailed(p wechatPublishProbe) bool {
	for _, token := range []string{"失败", "错误", "异常", "超出", "达到上限", "无权限", "被限制"} {
		if strings.Contains(p.Toast, token) {
			return true
		}
	}
	return false
}

// wechatPublishEnsurePort 取该账号「公众号网页」实例的调试端口，并确保端口上确实有一个公众号页面。
//
// 关键：Electron sidecar 下所有网页共用一个 CDP 端口（见 platformweb.ElectronDebugPort），
// 端口存在**不等于**有一个公众号页面。以前这里拿到全局端口就直接返回，下游再「挑第一个 page」
// 兜底，选中的其实是主窗口本身，`Page.navigate` 把整个应用导航到了公众号登录页。
// 现在只复用该账号自己的公众号页面；没有就用它的持久分区（登录态是共享的）开一个公众号窗口，
// 等它的 target 就绪后再返回。
func wechatPublishEnsurePort(key string) (int, error) {
	if port, err := platformweb.DebugPort(key); err == nil && port > 0 {
		// 已经有该账号的公众号页面（内嵌 pane / 已开的窗口）就直接复用。
		if wechatPublishTargetReady(port) {
			return port, nil
		}
		if platformweb.ElectronDebugPort != nil {
			// 全局端口上没有公众号页：让 Electron 用该账号的持久分区另开一个公众号网页窗口，
			// 绝不再把主窗口当兜底导航过去。
			electronOpenPlatform(key, platformWebURLs["wechat_mp"], "微信公众号 · 发表 · Emulsion", key, false)
			return wechatPublishWaitTarget(port, 25*time.Second)
		}
		// Wails：端口是按实例分配的，窗口刚开时 target 可能还没公布，稍等一会儿。
		return wechatPublishWaitTarget(port, 20*time.Second)
	}
	var openErr error
	// Electron sidecar 没有 Wails 应用：application.InvokeSync 会 nil 解引用 panic，跳过即可
	//（Electron 下 DebugPort 总是返回全局端口，正常情况下走不到这里）。
	if platformweb.ElectronDebugPort == nil {
		application.InvokeSync(func() {
			if openErr = ensurePlatformMainWindow(); openErr != nil {
				return
			}
			openErr = platformweb.OpenWindow(key, platformWebURLs["wechat_mp"], 1280, 920, "微信公众号 · 发表 · Emulsion")
		})
	}
	if openErr != nil {
		return 0, openErr
	}
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		if port, err := platformweb.DebugPort(key); err == nil && port > 0 {
			return wechatPublishWaitTarget(port, 15*time.Second)
		}
		time.Sleep(300 * time.Millisecond)
	}
	return 0, errors.New("公众号网页窗口还没就绪，请稍后重试")
}

// pickWeChatPublishTarget 只从该 CDP 端口上的网页 target 里挑「公众号后台」的页面；
// 优先命中带本次草稿 appmsgid 的页面，其次任意 mp.weixin.qq.com 页面，找不到返回 nil。
//
// 注意：**不能**像以前那样「没有公众号页面就挑第一个 page 兜底」——Electron 下所有页面
// 共用一个 CDP 端口，那个“第一个 page”往往就是主窗口本身，导航过去会把整个应用变成
// 公众号登录页（与小红书当初的致命回退同一类问题）。
func pickWeChatPublishTarget(targets []wechatCDPTarget, wantAppMsgID string) *wechatCDPTarget {
	var first *wechatCDPTarget
	for i := range targets {
		t := &targets[i]
		if (t.Type != "page" && t.Type != "webview") || strings.HasPrefix(t.URL, "devtools://") || t.WebSocketDebuggerURL == "" {
			continue
		}
		if !strings.Contains(t.URL, wechatCDPMatchHost) {
			continue
		}
		if wantAppMsgID != "" && strings.Contains(t.URL, wantAppMsgID) {
			return t
		}
		if first == nil {
			first = t
		}
	}
	return first
}

// wechatPublishTargetReady 判断该端口上是否已出现公众号后台页面 target。
func wechatPublishTargetReady(port int) bool {
	if port <= 0 {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	targets, err := listCDPTargetsAt(ctx, fmt.Sprintf("http://127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	return pickWeChatPublishTarget(targets, "") != nil
}

// wechatPublishWaitTarget 在超时内等待公众号页面 target 出现；等到返回端口，否则报错。
func wechatPublishWaitTarget(port int, timeout time.Duration) (int, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if wechatPublishTargetReady(port) {
			return port, nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return 0, errors.New("公众号网页窗口还没就绪，请稍后重试")
}

// wechatPublishConn 连上该端口上「公众号后台」那个 page target。
// 只认公众号后台页面；找不到就如实报错，绝不回退到任意（更可能是主窗口的）页面。
func wechatPublishConn(ctx context.Context, port int, wantAppMsgID string) (*wechatCDPConn, error) {
	origin := fmt.Sprintf("http://127.0.0.1:%d", port)
	targets, err := listCDPTargetsAt(ctx, origin)
	if err != nil {
		return nil, fmt.Errorf("读取公众号网页调试目标失败: %w", err)
	}
	picked := pickWeChatPublishTarget(targets, wantAppMsgID)
	if picked == nil {
		return nil, errors.New("没有找到该公众号账号的网页页面，请打开该账号的公众号后台后重试")
	}
	return dialWeChatCDP(ctx, picked.WebSocketDebuggerURL)
}

// wechatWxDataExpr 从公众号后台页面里读「网页素材上传」要用的票据（wx.data / wx.cgiData）。
// 这些值随会话轮换，发布前现读一次最准；读不到只是封面自动上传跳过。
const wechatWxDataExpr = `(function(){
  try {
    var w = (typeof wx !== 'undefined' && wx) ? wx : (window.wx || null);
    var d = (w && w.data) || {};
    var c = (w && w.cgiData) || {};
    return JSON.stringify({
      ticket: d.ticket || '',
      user: d.user_name || '',
      svr: Number(c.svr_time || d.svr_time || 0) || 0
    });
  } catch (e) { return '{}'; }
})()`

type wechatWxUploadData struct {
	Ticket string `json:"ticket"`
	User   string `json:"user"`
	Svr    int64  `json:"svr"`
}

// wechatReadWxData 在页面里取一次上传票据；页面 JS 可能还没就绪，做几轮短重试。
func wechatReadWxData(ctx context.Context, conn *wechatCDPConn) wechatWxUploadData {
	deadline := time.Now().Add(4 * time.Second)
	for {
		if raw, err := xhsEvalString(ctx, conn, wechatWxDataExpr); err == nil && strings.TrimSpace(raw) != "" {
			var d wechatWxUploadData
			if json.Unmarshal([]byte(raw), &d) == nil && d.Ticket != "" {
				return d
			}
		}
		if time.Now().After(deadline) {
			return wechatWxUploadData{}
		}
		select {
		case <-ctx.Done():
			return wechatWxUploadData{}
		case <-time.After(400 * time.Millisecond):
		}
	}
}
