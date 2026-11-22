package main

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/db"
	"mo-gallery-desktop/platformweb"
	"mo-gallery-desktop/services/official"
	"mo-gallery-desktop/services/ops"
)

// 公众号「网页会话复用」—— 登录窗口与其它平台完全共用，会话按账号分开存。
//
// 统一后的分工：
//   - **登录窗口**不再单独实现：走 `OpenPlatformWindow("wechat_mp", accountId)` →
//     `platformweb.OpenWindow("wechat_mp#<账号ID>", …)`，与微博/小红书等同一个原生窗口、
//     同一套尺寸/标题/居中/图标，每个账号一个独立 WebView2 profile（多账号登录态互不串）。
//   - **登录检测**由 `watchLoginWindow` 统一负责（CDP 读该实例的 cookie → `CheckAuth`）。
//   - **会话**按账号 ID 存进 `official.WeChatWebSessionVault`（加密、一账号一条），发布时按账号取。
//   - **发布**用 `official.WeChatWebClient` 在 Go 里重放 cgi-bin/appmsg，仅建草稿。
//
// 前端全程不接触 cookie；会话明文不返回前端、不打日志。

// wechatWebStatus 是某个公众号账号的绑定状态（不敏感，可给前端）。
type wechatWebStatus struct {
	AccountID string `json:"accountId"`
	Bound     bool   `json:"bound"`
	NickName  string `json:"nickName"`
	UserName  string `json:"userName"`
	AvatarURL string `json:"avatarUrl"`
	UpdatedAt int64  `json:"updatedAt"`
}

// wechatWebPublishInput 是前端发起"发到公众号草稿箱"的入参。
type wechatWebPublishInput struct {
	Title       string `json:"title"`
	Author      string `json:"author"`
	ContentHTML string `json:"contentHtml"`
	Digest      string `json:"digest"`
	// CoverURL 是封面图地址（http/https）。公众号图文需要封面，
	// 发布前会把它上传成素材换 thumb_media_id；留空则不带封面（后台仍可手补）。
	CoverURL string `json:"coverUrl"`
}

// wechatWebPublishResult 发布结果。
type wechatWebPublishResult struct {
	AppMsgID string `json:"appMsgId"`
	// CoverWarning 非空表示封面没有自动带上（网页素材票据缺失/上传失败），
	// 草稿已建好但需到后台手动补封面。
	CoverWarning string `json:"coverWarning,omitempty"`
}

type wechatWebController struct {
	app *App

	vault  *official.WeChatWebSessionVault
	client *official.WeChatWebClient

	captureMu   sync.Mutex
	publishMu   sync.Mutex
	migrateOnce sync.Once
}

var (
	wechatWebSingletonMu sync.Mutex
	wechatWebSingleton   *wechatWebController
)

func getWeChatWeb(a *App) *wechatWebController {
	wechatWebSingletonMu.Lock()
	defer wechatWebSingletonMu.Unlock()
	if wechatWebSingleton == nil {
		wechatWebSingleton = &wechatWebController{
			app:    a,
			vault:  official.NewWeChatWebSessionVault(),
			client: official.NewWeChatWebClient(),
		}
	}
	wechatWebSingleton.app = a
	wechatWebSingleton.migrateOnce.Do(wechatWebSingleton.migrateLegacySession)
	return wechatWebSingleton
}

// migrateLegacySession 把单账号时代的会话（wechat-web-session.json，存在主窗口默认 profile 里）
// 迁到某个账号键下，避免升级后"明明登录着却要重新扫码"。
//
// 老会话的 cookie 属于应用默认 profile，没有独立的账号 profile 目录，所以迁移出来的账号
// 能直接用于发布，但点开它的内嵌网页会看到登录页 —— 重新登录一次即可补齐 profile。
func (c *wechatWebController) migrateLegacySession() {
	legacy := official.NewWeChatWebSessionStore()
	session, ok := legacy.Load()
	if !ok {
		return
	}
	if len(c.vault.List()) > 0 {
		_ = legacy.Clear()
		return
	}
	accountID := ""
	if c.app != nil && c.app.OpsAccounts != nil {
		for _, acc := range c.app.OpsAccounts.List() {
			if acc.Platform == "wechat_mp" {
				accountID = acc.ID
				break
			}
		}
		if accountID == "" {
			accountID = "wechat-legacy"
			if _, err := c.app.OpsAccounts.Create(ops.OpsPlatformAccount{
				ID: accountID, Platform: "wechat_mp", DisplayName: session.NickName,
				Handle: session.UserName, AvatarURL: session.AvatarURL,
				BindMethod: "wechat", Connected: true,
			}); err != nil {
				return
			}
			c.app.emitEvent("ops:accounts-changed", nil)
		}
	}
	if accountID == "" {
		return
	}
	if err := c.vault.SaveFor(accountID, session); err != nil {
		return
	}
	_ = legacy.Clear()
}

// ─── 状态 ────────────────────────────────────────────────────────────

func (c *wechatWebController) accountKey(accountID string) string {
	return "wechat_mp#" + accountID
}

// listStatuses 返回全部公众号账号的状态（含已登录与未登录的账号记录）。
func (c *wechatWebController) listStatuses() []wechatWebStatus {
	sessions := c.vault.List()
	seen := make(map[string]bool, len(sessions))
	out := make([]wechatWebStatus, 0, len(sessions))
	if c.app != nil && c.app.OpsAccounts != nil {
		for _, acc := range c.app.OpsAccounts.List() {
			if acc.Platform != "wechat_mp" {
				continue
			}
			seen[acc.ID] = true
			st := wechatWebStatus{AccountID: acc.ID, NickName: acc.DisplayName, UserName: acc.Handle, AvatarURL: acc.AvatarURL}
			if s, ok := sessions[acc.ID]; ok {
				st.Bound = true
				st.UpdatedAt = s.SavedAt
				if s.NickName != "" {
					st.NickName = s.NickName
				}
				if s.UserName != "" {
					st.UserName = s.UserName
				}
				if s.AvatarURL != "" {
					st.AvatarURL = s.AvatarURL
				}
			}
			out = append(out, st)
		}
	}
	// 有会话但没有账号记录的（迁移出来的孤儿）也要能发布，列在最后。
	for id, s := range sessions {
		if seen[id] {
			continue
		}
		out = append(out, wechatWebStatus{
			AccountID: id, Bound: true, NickName: s.NickName,
			UserName: s.UserName, AvatarURL: s.AvatarURL, UpdatedAt: s.SavedAt,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Bound != out[j].Bound {
			return out[i].Bound
		}
		return out[i].UpdatedAt > out[j].UpdatedAt
	})
	return out
}

// ─── 会话捕获（按账号）────────────────────────────────────────────────

// captureFor 从某个账号的网页实例（内嵌 pane 或登录窗口）读会话并落盘。
// 该账号的网页没打开时会返回错误 —— 调用方按"没有新会话"处理即可。
func (c *wechatWebController) captureFor(accountID string) (official.WeChatWebSession, error) {
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return official.WeChatWebSession{}, errors.New("缺少公众号账号")
	}
	c.captureMu.Lock()
	defer c.captureMu.Unlock()
	port, err := platformweb.DebugPort(c.accountKey(accountID))
	if err != nil {
		return official.WeChatWebSession{}, errors.New("请先打开该公众号账号的网页，再读取登录态")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cookies, _, ok, err := captureWeChatCookiesAt(ctx, port)
	if err != nil {
		return official.WeChatWebSession{}, err
	}
	if !ok || len(cookies) == 0 {
		return official.WeChatWebSession{}, errors.New("还没读到公众号会话，请先完成登录")
	}
	final, err := c.client.CheckAuth(ctx, official.WeChatWebSession{Cookies: cookies})
	if err != nil {
		return official.WeChatWebSession{}, err
	}
	if !final.Valid() {
		return official.WeChatWebSession{}, errors.New("公众号登录态解析失败")
	}
	if err := c.vault.SaveFor(accountID, final); err != nil {
		return final, err
	}
	return final, nil
}

// forget 清掉某个账号的会话（账号记录与 profile 由调用方处理）。
func (c *wechatWebController) forget(accountID string) {
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return
	}
	_ = c.vault.ClearFor(accountID)
}

// ─── 发布 ────────────────────────────────────────────────────────────

func (c *wechatWebController) publish(accountID string, input wechatWebPublishInput) (*wechatWebPublishResult, error) {
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return nil, errors.New("请先选择要发布的公众号账号")
	}
	if strings.TrimSpace(input.Title) == "" {
		return nil, errors.New("文章标题不能为空")
	}
	c.publishMu.Lock()
	defer c.publishMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	session, ok := c.vault.LoadFor(accountID)
	// 网页还开着就现抓一份（token 会轮换，现抓更新）；抓不到就退回已存的会话。
	if fresh, err := c.captureFor(accountID); err == nil && fresh.Valid() {
		session, ok = fresh, true
	}
	if !ok || !session.Valid() {
		return nil, errors.New("该公众号账号还没有可用会话，请先登录")
	}

	art := official.WeChatWebArticle{
		Title:       input.Title,
		Author:      input.Author,
		ContentHTML: input.ContentHTML,
		Digest:      input.Digest,
	}
	// 封面：网页后台的素材接口要 ticket/票根，拿不到或上传失败时**降级为不带封面建草稿**，
	// 而不是让整次投递失败（用户可在后台手动补封面）。封面 id 不被接受时同样重试一次。
	coverWarning := ""
	if cover := strings.TrimSpace(input.CoverURL); cover != "" {
		thumb, err := c.client.UploadImageMaterial(ctx, session, cover)
		if err != nil {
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
		return nil, err
	}
	return &wechatWebPublishResult{AppMsgID: appMsgID, CoverWarning: coverWarning}, nil
}

// ─── App 绑定（前端调用；改完需 `wails3 generate bindings`）──────────────

// ListWeChatWebAccounts 返回全部公众号账号的登录状态（发布矩阵按账号选）。
func (a *App) ListWeChatWebAccounts() ([]wechatWebStatus, error) {
	return getWeChatWeb(a).listStatuses(), nil
}

// PublishWeChatWebDraft 把文章发布到指定公众号账号的草稿箱（Go 侧重放，仅建草稿）。
func (a *App) PublishWeChatWebDraft(accountId string, input wechatWebPublishInput) (*wechatWebPublishResult, error) {
	return getWeChatWeb(a).publish(accountId, input)
}

// ListWechatPublishedArticles 拉取指定公众号账号的「已发表」文章列表（只读，不打开窗口）。
func (a *App) ListWechatPublishedArticles(accountId string, begin int, count int) ([]official.WeChatPublishedArticle, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("请先选择要查看的公众号账号")
	}
	c := getWeChatWeb(a)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// 用该账号分区里的**实时 cookie** 重新校验一次登录并换新 token（后台 token 会轮换，
	// 直接用落盘的旧 token 拉列表会被当成未登录返回登录页 HTML）。
	cookies, err := electronPlatformCookies(ctx, c.accountKey(accountId))
	if err != nil || len(cookies) == 0 {
		return nil, errors.New("读不到该公众号的登录 cookie，请先打开公众号后台或重新登录该账号")
	}
	session, err := c.client.CheckAuth(ctx, official.WeChatWebSession{Cookies: cookies})
	if err != nil {
		return nil, fmt.Errorf("校验公众号登录态失败：%w", err)
	}
	if !session.Valid() {
		return nil, errors.New("公众号登录态已失效，请重新登录该公众号账号")
	}
	_ = c.vault.SaveFor(accountId, session)
	items, err := c.client.ListPublished(ctx, session, begin, count)
	if err != nil {
		return nil, err
	}
	if db.DraftsDB != nil {
		records := make([]db.WechatPublishedArticleRecord, 0, len(items))
		now := time.Now().UnixMilli()
		for _, item := range items {
			records = append(records, db.WechatPublishedArticleRecord{
				ID:          accountId + "|" + item.Link,
				AccountID:   accountId,
				AppMsgID:    item.AppMsgID,
				Title:       item.Title,
				Link:        item.Link,
				Cover:       item.Cover,
				PublishedAt: item.PublishedAt,
				FetchedAt:   now,
			})
		}
		_ = db.ReplaceWechatPublishedArticles(db.DraftsDB, accountId, records)
	}
	return items, nil
}

// LoadWechatPublishedArticles 读取本地缓存的已发表文章（不访问网络）。
func (a *App) LoadWechatPublishedArticles(accountId string) ([]official.WeChatPublishedArticle, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" || db.DraftsDB == nil {
		return []official.WeChatPublishedArticle{}, nil
	}
	records, err := db.ListWechatPublishedArticleRecords(db.DraftsDB, accountId)
	if err != nil {
		return nil, err
	}
	out := make([]official.WeChatPublishedArticle, 0, len(records))
	for _, record := range records {
		out = append(out, official.WeChatPublishedArticle{
			AppMsgID:    record.AppMsgID,
			Title:       record.Title,
			Link:        record.Link,
			Cover:       record.Cover,
			PublishedAt: record.PublishedAt,
		})
	}
	return out, nil
}
