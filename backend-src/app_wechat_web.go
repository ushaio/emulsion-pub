package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"mo-gallery-desktop/db"
	"mo-gallery-desktop/services/core"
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
	AppMsgID    string `json:"appMsgId,omitempty"`
	Title       string `json:"title"`
	Author      string `json:"author"`
	ContentHTML string `json:"contentHtml"`
	Digest      string `json:"digest"`
	// CoverURL 是封面图地址（http/https）。公众号图文需要封面，
	// 发布前会把它上传成素材换 thumb_media_id；留空则不带封面（后台仍可手补）。
	CoverURL string `json:"coverUrl"`
	// GroupSend 决定发表时是否打开微信的「群发通知」开关；默认关闭，只发表不推送关注者。
	GroupSend bool `json:"groupSend,omitempty"`
	// Preview 为 true 时只打开微信预览二维码，不提交发表。
	Preview bool `json:"preview,omitempty"`
}

// wechatWebPublishResult 发布结果。
type wechatWebPublishResult struct {
	AppMsgID string `json:"appMsgId"`
}

type wechatWebController struct {
	app *App

	vault  *official.WeChatWebSessionVault
	client *official.WeChatWebClient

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

// forget 清掉某个账号的会话（账号记录与 profile 由调用方处理）。
func (c *wechatWebController) forget(accountID string) {
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return
	}
	_ = c.vault.ClearFor(accountID)
}

// ─── 发布 ────────────────────────────────────────────────────────────

func validWechatDraftID(id string) bool {
	n, err := strconv.ParseUint(id, 10, 64)
	return err == nil && n != 0 && strconv.FormatUint(n, 10) == id
}

func validateWechatArticle(input wechatWebPublishInput, direct bool) error {
	if input.AppMsgID != "" && !validWechatDraftID(input.AppMsgID) {
		return errors.New("公众号草稿编号无效，请核对该账号下的草稿")
	}
	if strings.TrimSpace(input.Title) == "" || utf8.RuneCountInString(input.Title) > 32 {
		return errors.New("公众号标题需要 1 至 32 个字")
	}
	if utf8.RuneCountInString(input.Author) > 16 {
		return errors.New("公众号作者不能超过 16 个字")
	}
	if utf8.RuneCountInString(input.Digest) > 120 {
		return errors.New("公众号摘要不能超过 120 个字")
	}
	if strings.TrimSpace(input.ContentHTML) == "" {
		return errors.New("公众号文章正文不能为空")
	}
	if utf8.RuneCountInString(input.ContentHTML) >= 20000 || len(input.ContentHTML) >= 1<<20 {
		return errors.New("公众号正文 HTML 须少于 2 万字符且小于 1 MB")
	}
	cover := strings.TrimSpace(input.CoverURL)
	if cover == "" && direct {
		return errors.New("请先为公众号文章选择封面，再确认发布")
	}
	if cover != "" {
		u, err := url.Parse(cover)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" {
			return errors.New("公众号封面需要可下载的 HTTP(S) 图片地址")
		}
	}
	return nil
}

func (c *wechatWebController) expectedWechatUser(accountID string) string {
	for _, account := range c.listStatuses() {
		if account.AccountID == accountID {
			return account.UserName
		}
	}
	return ""
}

func (c *wechatWebController) publishSession(ctx context.Context, accountID string) (*official.WeChatWebClient, official.WeChatWebSession, error) {
	expected := c.expectedWechatUser(accountID)
	if expected == "" {
		return nil, official.WeChatWebSession{}, errors.New("未找到所选公众号的账号身份")
	}
	client := c.client.WithAccountRequest(func(req *http.Request) (*http.Response, error) {
		return wechatAccountRequest(accountID, req)
	})
	current, err := client.CheckAuth(ctx, official.WeChatWebSession{})
	if err != nil {
		return nil, official.WeChatWebSession{}, fmt.Errorf("校验公众号登录态失败：%w", err)
	}
	if current.UserName != expected {
		return nil, official.WeChatWebSession{}, errors.New("后台当前账号与所选公众号不一致，请核对账号")
	}
	return client, current, nil
}

func (c *wechatWebController) publish(accountID string, input wechatWebPublishInput) (result *wechatWebPublishResult, resultErr error) {
	accountID = strings.TrimSpace(accountID)
	ctx := core.WithWeChatTrace(context.Background(), newPlatformAccountID(), accountID, "draft")
	core.SetWeChatTraceDraft(ctx, input.AppMsgID)
	core.LogWeChat(ctx, "draft.start", nil)
	defer func() {
		if result != nil {
			core.SetWeChatTraceDraft(ctx, result.AppMsgID)
		}
		core.LogWeChat(ctx, "draft.end", map[string]any{"success": resultErr == nil, "error": resultErr})
	}()
	if accountID == "" {
		return nil, errors.New("请先选择要发布的公众号账号")
	}
	if err := validateWechatArticle(input, false); err != nil {
		return nil, err
	}
	c.publishMu.Lock()
	defer c.publishMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	c.emitDraftProgress(ctx, accountID, wechatStageCheck, "正在核对公众号登录状态")
	if electronCallbackBase != "" {
		id, err := c.pythonDraftOrPublish(ctx, accountID, input, nil)
		if err != nil {
			return nil, err
		}
		return &wechatWebPublishResult{AppMsgID: id}, nil
	}
	client, session, err := c.publishSession(ctx, accountID)
	if err != nil {
		return nil, err
	}
	id, err := createWechatArticleDraft(ctx, client, session, input, func(stage int, message string) {
		c.emitDraftProgress(ctx, accountID, stage, message)
	})
	if err != nil {
		return nil, err
	}
	return &wechatWebPublishResult{AppMsgID: id}, nil
}

func (c *wechatWebController) emitDraftProgress(ctx context.Context, accountID string, stage int, message string) {
	core.LogWeChat(ctx, "draft.progress", map[string]any{"stage": stage, "message": message})
	if c.app != nil {
		c.app.emitEvent("wechat:draft-progress", map[string]any{"accountId": accountID, "stage": stage, "message": message})
	}
}

func createWechatArticleDraft(ctx context.Context, client *official.WeChatWebClient, session official.WeChatWebSession, input wechatWebPublishInput, progress func(int, string)) (string, error) {
	art := official.WeChatWebArticle{
		AppMsgID: input.AppMsgID,
		Title:    input.Title,
		Author:   input.Author,

		Digest: input.Digest,
	}
	materials := make(map[string]*official.WeChatImageMaterial)
	upload := func(src string) (*official.WeChatImageMaterial, error) {
		if material := materials[src]; material != nil {
			return material, nil
		}
		material, err := client.UploadImageMaterial(ctx, session, src)
		if err != nil {
			return nil, err
		}
		materials[src] = material
		return material, nil
	}
	if cover := strings.TrimSpace(input.CoverURL); cover != "" {
		if progress != nil {
			progress(wechatStageDraft, "正在上传公众号封面")
		}
		material, err := upload(cover)
		if err != nil {
			return "", fmt.Errorf("公众号封面未能保存：%w", err)
		}
		art.CoverThumbMediaID = material.FileID
		art.CoverCDNURL = material.CDNURL
		if art.CoverCDNURL == "" {
			return "", errors.New("微信未返回封面素材地址，无法保存封面")
		}
	}
	body, err := wechatBodyImages(input.ContentHTML, func(src string, position int) (*official.WeChatImageMaterial, error) {
		if progress != nil {
			progress(wechatStageDraft, fmt.Sprintf("正在处理正文第 %d 张图片", position))
		}
		return upload(src)
	})
	if err != nil {
		return "", err
	}
	input.ContentHTML = body
	if err := validateWechatArticle(input, false); err != nil {
		return "", err
	}
	art.ContentHTML = body
	if progress != nil {
		progress(wechatStageSubmit, "正在将图文保存到微信草稿箱")
	}
	return client.PublishDraft(ctx, session, art)
}

func wechatBodyImages(body string, upload func(string, int) (*official.WeChatImageMaterial, error)) (string, error) {
	var out strings.Builder
	tokens := html.NewTokenizer(strings.NewReader(body))
	count := 0
	for {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			if tokens.Err() != io.EOF {
				return "", tokens.Err()
			}
			return out.String(), nil
		}
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			out.Write(tokens.Raw())
			continue
		}
		raw := string(tokens.Raw())
		tag := tokens.Token()
		if tag.DataAtom != atom.Img {
			out.WriteString(raw)
			continue
		}
		count++
		src := ""
		for _, attr := range tag.Attr {
			if attr.Key == "src" {
				src = strings.TrimSpace(attr.Val)
			}
		}
		u, err := url.Parse(src)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
			return "", fmt.Errorf("正文第 %d 张图片需要可下载的 HTTP(S) 地址", count)
		}
		material, err := upload(src, count)
		if err != nil {
			return "", fmt.Errorf("正文第 %d 张图片未能保存：%w", count, err)
		}
		if material.CDNURL == "" {
			return "", fmt.Errorf("微信未返回正文第 %d 张图片的素材地址", count)
		}
		attrs := tag.Attr[:0]
		for _, attr := range tag.Attr {
			switch attr.Key {
			case "src", "data-src":
				attr.Val = material.CDNURL
			case "srcset", "data-srcset":
				continue
			}
			attrs = append(attrs, attr)
		}
		tag.Attr = attrs
		out.WriteString(tag.String())
	}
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

// wechatDraftCheck 是发布前「草稿还在不在」的只读检查结果。
type wechatDraftCheck struct {
	Exists     bool   `json:"exists"`
	AppMsgID   string `json:"appMsgId,omitempty"`
	Title      string `json:"title,omitempty"`
	UpdateTime int64  `json:"updateTime,omitempty"`
}

// CheckWechatDraft 检查指定草稿是否还在公众号草稿箱。
//
// 只读，不改草稿；发布助手拿到结果后先向用户确认（是否重新创建草稿），
// 不在 Go 侧自动新建或删除。
func (a *App) CheckWechatDraft(accountId string, appMsgId string) (*wechatDraftCheck, error) {
	accountId = strings.TrimSpace(accountId)
	appMsgId = strings.TrimSpace(appMsgId)
	if accountId == "" {
		return nil, errors.New("请先选择要检查的公众号账号")
	}
	if appMsgId == "" {
		return &wechatDraftCheck{}, nil
	}
	c := getWeChatWeb(a)
	ctx, cancel := context.WithTimeout(core.WithWeChatTrace(context.Background(), newPlatformAccountID(), accountId, "draft_check"), 30*time.Second)
	defer cancel()
	client, session, err := c.publishSession(ctx, accountId)
	if err != nil {
		return nil, err
	}
	exists, draft, err := client.DraftExists(ctx, session, appMsgId)
	if err != nil {
		return nil, err
	}
	result := &wechatDraftCheck{Exists: exists}
	if exists {
		result.AppMsgID = strconv.FormatInt(draft.AppMsgID, 10)
		result.Title = draft.Title
		result.UpdateTime = draft.UpdateTime
	}
	return result, nil
}

// wechatDraftPage 是公众号草稿箱的一页（列表或标题搜索）。
type wechatDraftPage struct {
	Items       []official.WeChatDraft `json:"items"`
	DraftCount  int                    `json:"draftCount"`
	SearchCount int                    `json:"searchCount,omitempty"`
	NextOffset  int                    `json:"nextOffset"`
	HasMore     bool                   `json:"hasMore"`
}

// ListWechatDrafts 拉取指定公众号账号的一页草稿箱（只读，不打开窗口）。
func (a *App) ListWechatDrafts(accountId string, begin int, count int) (*wechatDraftPage, error) {
	return a.wechatDrafts(accountId, "", begin, count, "list_drafts")
}

// SearchWechatDrafts 按标题搜索指定公众号账号的草稿箱。
func (a *App) SearchWechatDrafts(accountId string, query string, begin int, count int) (*wechatDraftPage, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, errors.New("请输入要搜索的草稿关键词")
	}
	return a.wechatDrafts(accountId, query, begin, count, "search_drafts")
}

func (a *App) wechatDrafts(accountId string, query string, begin int, count int, operation string) (*wechatDraftPage, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("请先选择要查看的公众号账号")
	}
	c := getWeChatWeb(a)
	ctx, cancel := context.WithTimeout(core.WithWeChatTrace(context.Background(), newPlatformAccountID(), accountId, operation), 30*time.Second)
	defer cancel()
	client, session, err := c.publishSession(ctx, accountId)
	if err != nil {
		return nil, err
	}
	page, err := client.ListDraftPage(ctx, session, query, begin, count)
	if err != nil {
		return nil, err
	}
	return &wechatDraftPage{
		Items:       page.Items,
		DraftCount:  page.DraftCount,
		SearchCount: page.SearchCount,
		NextOffset:  page.NextOffset,
		HasMore:     page.NextOffset > 0,
	}, nil
}

// ListWechatPublishedArticles 拉取指定公众号账号的「已发表」文章列表（只读，不打开窗口）。
func (a *App) ListWechatPublishedArticles(accountId string, begin int, count int) ([]official.WeChatPublishedArticle, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("请先选择要查看的公众号账号")
	}
	c := getWeChatWeb(a)
	ctx, cancel := context.WithTimeout(core.WithWeChatTrace(context.Background(), newPlatformAccountID(), accountId, "list_published"), 30*time.Second)
	defer cancel()

	client, session, err := c.publishSession(ctx, accountId)
	if err != nil {
		return nil, err
	}
	items, err := client.ListPublished(ctx, session, begin, count)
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
