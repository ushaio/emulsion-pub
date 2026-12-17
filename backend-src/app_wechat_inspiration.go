package main

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"mo-gallery-desktop/services/content"
	"mo-gallery-desktop/services/core"
	"mo-gallery-desktop/services/official"
)

// wechatChannelSession 用「任意一个已登录的公众号账号」作为查询通道，返回一份新鲜会话
// 与该账号 id（调用方要用它的分区键去请求网页视图里的接口）。
func (a *App) wechatChannelSession(ctx context.Context, wechat *wechatWebController) (official.WeChatWebSession, string, error) {
	var accountID string
	for id := range wechat.vault.List() {
		accountID = id
		break
	}
	if accountID == "" {
		return official.WeChatWebSession{}, "", errors.New("请先登录一个公众号账号，作为查询公众号的通道")
	}
	core.SetWeChatTraceAccount(ctx, accountID)
	cookies, err := electronPlatformCookies(ctx, wechat.accountKey(accountID))
	if err != nil || len(cookies) == 0 {
		return official.WeChatWebSession{}, "", errors.New("读不到公众号登录 cookie，请先打开公众号后台或重新登录该账号")
	}
	session, err := wechat.client.CheckAuth(ctx, official.WeChatWebSession{Cookies: cookies})
	if err != nil {
		return official.WeChatWebSession{}, "", err
	}
	if !session.Valid() {
		return official.WeChatWebSession{}, "", errors.New("公众号登录态已失效，请重新登录该公众号账号")
	}
	_ = wechat.vault.SaveFor(accountID, session)
	return session, accountID, nil
}

// SearchWechatAccounts 按名称搜索公众号（用于「订阅公众号」）。
func (a *App) SearchWechatAccounts(query string) ([]official.WeChatOfficialAccount, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return []official.WeChatOfficialAccount{}, nil
	}
	ctx, cancel := context.WithTimeout(core.WithWeChatTrace(context.Background(), newPlatformAccountID(), "", "search_accounts"), 30*time.Second)
	defer cancel()
	wechat := getWeChatWeb(a)
	session, _, err := a.wechatChannelSession(ctx, wechat)
	if err != nil {
		return nil, err
	}
	return wechat.client.SearchOfficialAccounts(ctx, session, query, 0, 5)
}

// SubscribeWechatAccount 保存一个公众号订阅。
func (a *App) SubscribeWechatAccount(fakeID, nickname, avatarURL string) (*content.InspirationSubscription, error) {
	if a.Inspiration == nil {
		return nil, errors.New("灵感订阅服务未初始化")
	}
	return a.Inspiration.SubscribeWechat(fakeID, nickname, avatarURL)
}

// 微信「超链接 → 查找文章」接口的分页与节流参数。
// count 在该接口上上限很小（5～20），并且短时间连打会返回 ret=200013（freq control），
// 所以页与页、号与号之间都留间隔。
const (
	wechatArticlePageSize = 5
	wechatArticleMaxPages = 3
	wechatFetchGap        = 1500 * time.Millisecond
)

// wechatLimitCooldown 是撞到频率控制后的客户端冷静期。限频按会话/IP 计，这期间再发
// 请求既拿不到数据、又会把窗口拖长；所以直接不发，把「请等几分钟」的错误交给界面。
const wechatLimitCooldown = 10 * time.Minute

// wechatLimitBlocked 判断是否还在冷静期内。
func (a *App) wechatLimitBlocked() error {
	a.wechatRefreshMu.Lock()
	defer a.wechatRefreshMu.Unlock()
	if time.Now().Before(a.wechatLimitedUntil) {
		return official.ErrWeChatFreqControl
	}
	return nil
}

// markWechatLimited 记下这次被限频，进入冷静期。
func (a *App) markWechatLimited() {
	a.wechatRefreshMu.Lock()
	a.wechatLimitedUntil = time.Now().Add(wechatLimitCooldown)
	a.wechatRefreshMu.Unlock()
}

// wechatRefreshInterval 是公众号抓取的静默期。RSS 那条路本来就有 15 分钟缓存，
// 但公众号抓取原先每次调用都真的去打后台接口，连刷两次就会拿到 ret=200013。
const wechatRefreshInterval = 15 * time.Minute

// refreshWechatInspirationIfDue 只在「强制刷新」或静默期已过时才真的抓公众号。
// 时间戳在请求前就更新：失败（含被限频）同样要计入，否则连续失败会变成连续重打。
func (a *App) refreshWechatInspirationIfDue(ctx context.Context, force bool) ([]content.InspirationFeedItem, error) {
	a.wechatRefreshMu.Lock()
	if !force && !a.wechatRefreshAt.IsZero() && time.Since(a.wechatRefreshAt) < wechatRefreshInterval {
		a.wechatRefreshMu.Unlock()
		return nil, nil
	}
	a.wechatRefreshAt = time.Now()
	a.wechatRefreshMu.Unlock()
	return a.refreshWechatInspiration(ctx)
}

// refreshWechatInspiration 拉取所有公众号订阅的文章（并进灵感订阅流）。
//
// 单个号失败只写在该订阅的 LastError 上（界面「来源」对话框可见），不影响其它号；
// 只有「没有可用登录通道」这类整体性错误才返回给上层。
func (a *App) refreshWechatInspiration(ctx context.Context) ([]content.InspirationFeedItem, error) {
	if a.Inspiration == nil {
		return nil, nil
	}
	subs := a.Inspiration.ListSubscriptions()
	wechatSubs := make([]content.InspirationSubscription, 0)
	for _, sub := range subs {
		if sub.Kind == "wechat" && strings.TrimSpace(sub.FakeID) != "" {
			wechatSubs = append(wechatSubs, sub)
		}
	}
	if len(wechatSubs) == 0 {
		return nil, nil
	}
	if err := a.wechatLimitBlocked(); err != nil {
		return nil, err
	}
	wechat := getWeChatWeb(a)
	session, accountID, err := a.wechatChannelSession(ctx, wechat)
	if err != nil {
		return nil, err
	}
	partitionKey := wechat.accountKey(accountID)
	items := make([]content.InspirationFeedItem, 0)
	for index, sub := range wechatSubs {
		if index > 0 {
			time.Sleep(wechatFetchGap)
		}
		arts, fetchErr := a.fetchWechatAccountArticles(ctx, session, partitionKey, sub.FakeID)
		if fetchErr != nil {
			_ = a.Inspiration.SetSubscriptionFetchResult(sub.ID, fetchErr.Error(), time.Now())
			// 被限频就停在这一号：继续打后面的只会把限频窗口拖长。
			if official.IsWeChatFreqControl(fetchErr) {
				a.markWechatLimited()
				break
			}
			continue
		}
		_ = a.Inspiration.SetSubscriptionFetchResult(sub.ID, "", time.Now())
		items = append(items, wechatFeedItems(sub, arts)...)
	}
	return items, nil
}

// wechatFeedItems 把抓回来的文章映射成订阅流条目。
func wechatFeedItems(sub content.InspirationSubscription, arts []official.WeChatAccountArticle) []content.InspirationFeedItem {
	items := make([]content.InspirationFeedItem, 0, len(arts))
	for _, art := range arts {
		items = append(items, content.InspirationFeedItem{
			ID:          core.StableFeedID(art.Link),
			FeedID:      sub.ID,
			FeedTitle:   sub.Title,
			FeedKind:    "wechat",
			Title:       art.Title,
			URL:         art.Link,
			Summary:     art.Digest,
			ImageURL:    art.Cover,
			PublishedAt: time.Unix(art.CreateTime, 0),
			FetchedAt:   time.Now(),
		})
	}
	return items
}

// RefreshInspirationSource 只拉一个订阅源：公众号走抓取通道，RSS 走服务层的单源刷新。
func (a *App) RefreshInspirationSource(id string) ([]content.InspirationFeedItem, error) {
	if a.Inspiration == nil {
		return nil, errors.New("灵感订阅服务未初始化")
	}
	var target *content.InspirationSubscription
	for _, sub := range a.Inspiration.ListSubscriptions() {
		if sub.ID == id {
			candidate := sub
			target = &candidate
			break
		}
	}
	if target == nil {
		return nil, errors.New("订阅不存在")
	}
	if target.Kind != "wechat" {
		return a.Inspiration.RefreshSource(id)
	}
	ctx, cancel := context.WithTimeout(core.WithWeChatTrace(context.Background(), newPlatformAccountID(), "", "refresh_subscription"), 40*time.Second)
	defer cancel()
	if err := a.wechatLimitBlocked(); err != nil {
		return nil, err
	}
	wechat := getWeChatWeb(a)
	session, accountID, err := a.wechatChannelSession(ctx, wechat)
	if err != nil {
		return nil, err
	}
	arts, err := a.fetchWechatAccountArticles(ctx, session, wechat.accountKey(accountID), target.FakeID)
	if err != nil {
		_ = a.Inspiration.SetSubscriptionFetchResult(target.ID, err.Error(), time.Now())
		if official.IsWeChatFreqControl(err) {
			a.markWechatLimited()
		}
		return nil, err
	}
	_ = a.Inspiration.SetSubscriptionFetchResult(target.ID, "", time.Now())
	return a.Inspiration.MergeItems(wechatFeedItems(*target, arts))
}

// fetchWechatAccountArticles 取一个公众号的文章，两个来源互补：
//
//   - 搜索索引（cgi-bin/appmsg list_ex）：任意被微信索引到的号都有，覆盖近期文章，是主来源；
//   - 公开主页（mp/homepage）：只有作者自己配了栏目的号才有，能补到更早的归档。
//
// 主来源失败即该号失败（不退回主页单独凑）；主页拿不到只影响历史覆盖，不算失败。
func (a *App) fetchWechatAccountArticles(ctx context.Context, session official.WeChatWebSession, partitionKey, fakeID string) ([]official.WeChatAccountArticle, error) {
	client := getWeChatWeb(a).client
	seen := make(map[string]bool)
	out := make([]official.WeChatAccountArticle, 0)
	total := 0
	for page := 0; page < wechatArticleMaxPages; page++ {
		if page > 0 {
			time.Sleep(wechatFetchGap)
		}
		arts, count, err := client.ListAccountArticles(ctx, session, fakeID, page*wechatArticlePageSize, wechatArticlePageSize)
		if err != nil {
			return nil, err
		}
		total = count
		for _, art := range arts {
			if seen[art.Link] {
				continue
			}
			seen[art.Link] = true
			out = append(out, art)
		}
		if len(arts) < wechatArticlePageSize || (total > 0 && len(out) >= total) {
			break
		}
	}
	if archive, err := fetchWechatHomepageArticles(ctx, partitionKey, fakeID); err == nil {
		for _, art := range archive {
			if seen[art.Link] {
				continue
			}
			seen[art.Link] = true
			out = append(out, art)
		}
	}
	if len(out) == 0 {
		return nil, errors.New("该公众号没有可读的文章")
	}
	return out, nil
}

// fetchWechatHomepageArticles 逐个「主页栏目」（hid）抓公众号主页并合并去重。
//
// 公众号把历史文章暴露在作者自己编排的主页栏目里，每栏目一页、页面内含多段 appmsg_list；
// hid 是栏目序号，第一段没有文章列表就说明这个号没有更多栏目。
func fetchWechatHomepageArticles(ctx context.Context, partitionKey, fakeID string) ([]official.WeChatAccountArticle, error) {
	const maxHids = 10
	seen := make(map[string]bool)
	out := make([]official.WeChatAccountArticle, 0)
	for hid := 1; hid <= maxHids; hid++ {
		values := url.Values{}
		values.Set("__biz", fakeID)
		values.Set("hid", strconv.Itoa(hid))
		values.Set("sn", "0")
		endpoint := "https://mp.weixin.qq.com/mp/homepage?" + values.Encode()
		status, body, err := electronPlatformFetch(ctx, partitionKey, endpoint, map[string]string{
			"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40",
		})
		if err != nil {
			return nil, err
		}
		if status != 200 {
			return nil, fmt.Errorf("公众号主页返回 HTTP %d", status)
		}
		arts, parseErr := official.ParseWeChatHomepageArticles(string(body))
		if parseErr != nil {
			// 这一栏没有 appmsg_list 就说明该号没有更多栏目（有栏目的号从 hid=1 起连续编号）。
			break
		}
		for _, art := range arts {
			if seen[art.Link] {
				continue
			}
			seen[art.Link] = true
			out = append(out, art)
		}
	}
	if len(out) == 0 {
		return nil, errors.New("公众号主页里没有文章列表（该号可能未开通主页，或被验证页拦截）")
	}
	return out, nil
}
