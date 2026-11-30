package content

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/html"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

// InspirationSubscription is a locally stored RSS/Atom source. Keeping the
// list local makes the desktop inspiration workspace useful offline and avoids
// adding a new cloud schema just for feed preferences.
type InspirationSubscription struct {
	ID          string    `json:"id"`
	URL         string    `json:"url"`
	Title       string    `json:"title"`
	SiteURL     string    `json:"siteUrl,omitempty"`
	Description string    `json:"description,omitempty"`
	AddedAt     time.Time `json:"addedAt"`
	LastFetched time.Time `json:"lastFetched,omitempty"`
	LastError   string    `json:"lastError,omitempty"`

	// 公众号订阅：Kind="wechat" 时用 FakeID 作为查询键，条目由 App 层用公众号会话拉取。
	Kind      string `json:"kind,omitempty"`
	FakeID    string `json:"fakeId,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
}

type InspirationFeedItem struct {
	ID            string    `json:"id"`
	FeedID        string    `json:"feedId"`
	FeedTitle     string    `json:"feedTitle"`
	Title         string    `json:"title"`
	URL           string    `json:"url"`
	Summary       string    `json:"summary,omitempty"`
	Author        string    `json:"author,omitempty"`
	PublishedAt   time.Time `json:"publishedAt,omitempty"`
	ImageURL      string    `json:"imageUrl,omitempty"`
	SourceSiteURL string    `json:"sourceSiteUrl,omitempty"`

	// FetchedAt 是首次抓到这条的时间。有些源不给 pubDate，淘汰时只能用它代替
	// PublishedAt 排序，否则零值时间会被当成「很久以前」直接清掉。
	FetchedAt time.Time `json:"fetchedAt,omitempty"`
	// FeedKind 让前端区分来源类型（"wechat" 显示公众号图标）。
	FeedKind string `json:"feedKind,omitempty"`
	// Read / Bookmarked 是本机状态，随条目一起落盘。收藏的条目永不淘汰，
	// 见 evictFeedItems 与用户决议「留档优先于时间窗口」。
	Read         bool      `json:"read"`
	Bookmarked   bool      `json:"bookmarked"`
	BookmarkedAt time.Time `json:"bookmarkedAt,omitempty"`
}

// inspirationStore 是 inspiration-feeds.json 的落盘形状。
//
// 早期版本直接把订阅列表存成裸数组；加 seed 标记时需要多一个字段，所以包成对象。
// load 对两种形状都认，避免已有用户的订阅在升级后凭空消失。
type inspirationStore struct {
	Subscriptions []InspirationSubscription `json:"subscriptions"`
	SeededAt      time.Time                 `json:"seededAt,omitempty"`
}

type InspirationService struct {
	mu            sync.Mutex
	path          string
	itemsPath     string
	subscriptions []InspirationSubscription
	seededAt      time.Time
	// items 是条目缓存。订阅列表落盘而条目落盘是后来补的：原先条目只在内存里，
	// 每次进页面都要重新联网，断网即空。
	items       []InspirationFeedItem
	lastRefresh time.Time
}

func NewInspirationService() *InspirationService {
	dir := config.StateDir()
	s := &InspirationService{
		path:      filepath.Join(dir, "inspiration-feeds.json"),
		itemsPath: filepath.Join(dir, "inspiration-items.json"),
	}
	_ = s.load()
	_ = s.loadItems()
	s.ensureSeeded()
	return s
}

func (s *InspirationService) load() error {
	data, err := core.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, core.ErrFileNotFound) {
			return nil
		}
		return err
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil
	}
	if trimmed[0] == '[' {
		return json.Unmarshal(trimmed, &s.subscriptions)
	}
	var store inspirationStore
	if err := json.Unmarshal(trimmed, &store); err != nil {
		return err
	}
	s.subscriptions = store.Subscriptions
	s.seededAt = store.SeededAt
	return nil
}

func (s *InspirationService) save() error {
	data, err := json.MarshalIndent(inspirationStore{Subscriptions: s.subscriptions, SeededAt: s.seededAt}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	return core.WriteFile(s.path, data)
}

func (s *InspirationService) loadItems() error {
	data, err := core.ReadFile(s.itemsPath)
	if err != nil {
		if errors.Is(err, core.ErrFileNotFound) {
			return nil
		}
		return err
	}
	return json.Unmarshal(data, &s.items)
}

// saveItems 必须在持有 s.mu 时调用（Refresh / 已读 / 收藏都会改 s.items）。
func (s *InspirationService) saveItems() error {
	data, err := json.MarshalIndent(s.items, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.itemsPath), 0o700); err != nil {
		return err
	}
	return core.WriteFile(s.itemsPath, data)
}

// inspirationSeedFeeds 是出厂写入的源。
//
// 只写一次（靠 SeededAt 标记）：用户把种子删光之后不会再被塞回来——「删了又长
// 出来」比空列表更让人恼火。选源以实测可达性为准：kosmofoto 2.5s、emulsive
// 3.8s 各自返回 200；35mmc 要 6.7s，逼近 httpClient 的 15s 超时，因此没进种子。
var inspirationSeedFeeds = []struct{ URL, Title, Description string }{
	{URL: "https://kosmofoto.com/feed/", Title: "Kosmo Foto", Description: "胶片相机评测与暗房手记"},
	{URL: "https://emulsive.org/feed", Title: "EMULSIVE", Description: "全球胶片创作者社区与小志"},
}

func (s *InspirationService) ensureSeeded() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.seededAt.IsZero() {
		return
	}
	now := time.Now()
	for _, seed := range inspirationSeedFeeds {
		exists := false
		for _, sub := range s.subscriptions {
			if sub.URL == seed.URL {
				exists = true
				break
			}
		}
		if exists {
			continue
		}
		s.subscriptions = append(s.subscriptions, InspirationSubscription{
			ID:          core.StableFeedID(seed.URL),
			URL:         seed.URL,
			Title:       seed.Title,
			Description: seed.Description,
			AddedAt:     now,
		})
	}
	s.seededAt = now
	_ = s.save()
}

// ListSubscriptions returns the saved sources without doing network work.
func (s *InspirationService) ListSubscriptions() []InspirationSubscription {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.subscriptions) == 0 {
		return []InspirationSubscription{}
	}
	return append([]InspirationSubscription{}, s.subscriptions...)
}

// Subscribe discovers an RSS/Atom endpoint from a feed URL or a normal site
// URL, then stores the canonical endpoint. This supports MO Gallery sites as
// well as WordPress, Ghost, Hugo and other blogs exposing standard feed links.
func (s *InspirationService) Subscribe(rawURL string) (*InspirationSubscription, error) {
	feedURL, title, siteURL, description, err := discoverFeed(rawURL)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.subscriptions {
		if s.subscriptions[i].URL == feedURL {
			return &s.subscriptions[i], nil
		}
	}
	now := time.Now()
	item := InspirationSubscription{ID: core.StableFeedID(feedURL), URL: feedURL, Title: title, SiteURL: siteURL, Description: description, AddedAt: now}
	s.subscriptions = append(s.subscriptions, item)
	if err := s.save(); err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *InspirationService) Unsubscribe(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.subscriptions {
		if s.subscriptions[i].ID == id {
			s.subscriptions = append(s.subscriptions[:i], s.subscriptions[i+1:]...)
			return s.save()
		}
	}
	return fmt.Errorf("订阅不存在: %s", id)
}

// SubscribeWechat 保存一个公众号订阅（条目由 App 层用公众号会话拉取后 MergeItems 进来）。
func (s *InspirationService) SubscribeWechat(fakeID, nickname, avatarURL string) (*InspirationSubscription, error) {
	fakeID = strings.TrimSpace(fakeID)
	if fakeID == "" {
		return nil, errors.New("缺少公众号 fakeId")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.subscriptions {
		if s.subscriptions[i].Kind == "wechat" && s.subscriptions[i].FakeID == fakeID {
			if nickname != "" {
				s.subscriptions[i].Title = nickname
			}
			if avatarURL != "" {
				s.subscriptions[i].AvatarURL = avatarURL
			}
			return &s.subscriptions[i], s.save()
		}
	}
	now := time.Now()
	url := "wechat://" + fakeID
	item := InspirationSubscription{
		ID:        core.StableFeedID(url),
		URL:       url,
		Title:     nickname,
		Kind:      "wechat",
		FakeID:    fakeID,
		AvatarURL: avatarURL,
		AddedAt:   now,
	}
	s.subscriptions = append(s.subscriptions, item)
	if err := s.save(); err != nil {
		return nil, err
	}
	return &item, nil
}

// MergeItems 把外部（公众号）抓到的条目并进缓存，保留已读 / 收藏状态。
func (s *InspirationService) MergeItems(incoming []InspirationFeedItem) ([]InspirationFeedItem, error) {
	if len(incoming) == 0 {
		return s.ListFeedItems(), nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items = evictFeedItems(mergeFeedItems(s.items, incoming), time.Now())
	if err := s.saveItems(); err != nil {
		return nil, err
	}
	return append([]InspirationFeedItem{}, s.items...), nil
}

// SetSubscriptionFetchResult 记录某个订阅最近一次拉取的时间与错误（公众号来源用）。
func (s *InspirationService) SetSubscriptionFetchResult(id, errMsg string, at time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.subscriptions {
		if s.subscriptions[i].ID == id {
			s.subscriptions[i].LastFetched = at
			s.subscriptions[i].LastError = errMsg
			return s.save()
		}
	}
	return nil
}

// Refresh fetches all subscriptions. One failing source does not hide healthy
// sources; its error is retained on the subscription for the UI to explain.
//
// force=false 时，15 分钟内的缓存直接返回，不发网络请求。这个门槛是给「切页签
// 回来」这类被动调用准备的——编辑器自动化、窗口重开都会打到这条路径上，不加
// 门槛等于每切一次就抓一轮外网。
func (s *InspirationService) Refresh(force bool) ([]InspirationFeedItem, error) {
	const staleAfter = 15 * time.Minute
	s.mu.Lock()
	if !force && len(s.items) > 0 && time.Since(s.lastRefresh) < staleAfter {
		cached := append([]InspirationFeedItem{}, s.items...)
		s.mu.Unlock()
		return cached, nil
	}
	sources := append([]InspirationSubscription(nil), s.subscriptions...)
	cached := append([]InspirationFeedItem{}, s.items...)
	s.mu.Unlock()
	if len(sources) == 0 {
		// 订阅被删光时不再联网，但也别把已有条目与收藏一起抹掉：收藏是留档。
		return cached, nil
	}
	fetched := make([]InspirationFeedItem, 0)
	var firstErr error
	for _, source := range sources {
		if source.Kind == "wechat" {
			continue
		}
		feed, err := fetchFeed(source.URL)
		s.mu.Lock()
		for i := range s.subscriptions {
			if s.subscriptions[i].ID == source.ID {
				s.subscriptions[i].URL = source.URL
				if source.Title != "" {
					s.subscriptions[i].Title = source.Title
				}
				if source.SiteURL != "" {
					s.subscriptions[i].SiteURL = source.SiteURL
				}
				if source.Description != "" {
					s.subscriptions[i].Description = source.Description
				}
				s.subscriptions[i].LastFetched = time.Now()
				if err != nil {
					s.subscriptions[i].LastError = err.Error()
				} else {
					s.subscriptions[i].LastError = ""
				}
				break
			}
		}
		_ = s.save()
		s.mu.Unlock()
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		for i := range feed {
			feed[i].FeedID = source.ID
			feed[i].FeedTitle = source.Title
			feed[i].SourceSiteURL = source.SiteURL
			feed[i].FetchedAt = time.Now()
		}
		fetched = append(fetched, feed...)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if firstErr != nil && len(fetched) == 0 {
		return append([]InspirationFeedItem{}, s.items...), firstErr
	}
	s.items = evictFeedItems(mergeFeedItems(s.items, fetched), time.Now())
	s.lastRefresh = time.Now()
	_ = s.saveItems()
	return append([]InspirationFeedItem{}, s.items...), firstErr
}

// RefreshSource 只抓一个 RSS/Atom 源，并把结果并进缓存。
//
// 与 Refresh 的区别只在范围：全量刷新会把每个源都打一遍外网，订阅多时又慢又容易撞
// 频率限制；用户只关心某一路来源时走这里。
func (s *InspirationService) RefreshSource(id string) ([]InspirationFeedItem, error) {
	s.mu.Lock()
	var source InspirationSubscription
	found := false
	for _, sub := range s.subscriptions {
		if sub.ID == id {
			source = sub
			found = true
			break
		}
	}
	s.mu.Unlock()
	if !found {
		return nil, errors.New("订阅不存在")
	}
	if source.Kind == "wechat" {
		return nil, errors.New("公众号订阅由抓取通道刷新")
	}
	feed, err := fetchFeed(source.URL)
	s.mu.Lock()
	for i := range s.subscriptions {
		if s.subscriptions[i].ID != id {
			continue
		}
		s.subscriptions[i].LastFetched = time.Now()
		if err != nil {
			s.subscriptions[i].LastError = err.Error()
		} else {
			s.subscriptions[i].LastError = ""
		}
		break
	}
	_ = s.save()
	if err != nil {
		s.mu.Unlock()
		return append([]InspirationFeedItem{}, s.items...), err
	}
	for i := range feed {
		feed[i].FeedID = source.ID
		feed[i].FeedTitle = source.Title
		feed[i].SourceSiteURL = source.SiteURL
		feed[i].FetchedAt = time.Now()
	}
	s.items = evictFeedItems(mergeFeedItems(s.items, feed), time.Now())
	_ = s.saveItems()
	merged := append([]InspirationFeedItem{}, s.items...)
	s.mu.Unlock()
	return merged, nil
}

// mergeFeedItems 把新抓到的条目并进缓存：同 ID 覆盖内容字段，但保留本机状态
// （已读、收藏、收藏时间）。否则每次刷新都会把已读标记与收藏清空。
func mergeFeedItems(existing, incoming []InspirationFeedItem) []InspirationFeedItem {
	merged := append([]InspirationFeedItem{}, existing...)
	index := make(map[string]int, len(merged))
	for i, item := range merged {
		index[item.ID] = i
	}
	for _, item := range incoming {
		if item.ID == "" {
			continue
		}
		if at, ok := index[item.ID]; ok {
			item.Read = merged[at].Read
			item.Bookmarked = merged[at].Bookmarked
			item.BookmarkedAt = merged[at].BookmarkedAt
			if !merged[at].FetchedAt.IsZero() {
				item.FetchedAt = merged[at].FetchedAt
			}
			merged[at] = item
			continue
		}
		index[item.ID] = len(merged)
		merged = append(merged, item)
	}
	return merged
}

const (
	// inspirationMaxItems 是全局上限，inspirationPerFeedFloor 是每源保底。
	//
	// 只有全局上限是不够的：一个每天更十篇的源能把一周只更两篇的源彻底挤出窗口，
	// 订阅了 5 个源结果只看得见 1 个。保底配额让慢源至少留得下最近几条。
	//
	// 保底同时是「每个源最多留多少条」：公众号主页这类源总量就几十篇，保底给小了
	// 等于把订阅来的文章丢掉一大半（用户订阅了就是要看全）。60 条能覆盖这类源，
	// 全局 400 留得下 6 个满额源。
	inspirationMaxItems     = 400
	inspirationPerFeedFloor = 60
	inspirationMaxAge       = 30 * 24 * time.Hour
)

// evictFeedItems 按「收藏豁免 → 每源保底 → 全局上限」的顺序淘汰。
//
// 收藏放在第一步而不是最后一步：用户明确留档的条目不该被时间窗口或配额挤掉，
// 哪怕源站已经把它删了。
//
// 保底按**条数**而不是按时间窗口算：公众号这类低频源可能整年只更几篇，若保底也受
// inspirationMaxAge 约束，订阅一个久未更新的号会一条都留不下（拉到却没显示）。
// sorted 是新的在前，所以每源最先遇到的就是它最新的几条。
func evictFeedItems(items []InspirationFeedItem, now time.Time) []InspirationFeedItem {
	if len(items) == 0 {
		return []InspirationFeedItem{}
	}
	sorted := append([]InspirationFeedItem{}, items...)
	sort.SliceStable(sorted, func(i, j int) bool { return feedItemTime(sorted[i]).After(feedItemTime(sorted[j])) })

	keep := make([]bool, len(sorted))
	perFeed := make(map[string]int, 8)
	kept := 0

	for i, item := range sorted {
		if item.Bookmarked {
			keep[i] = true
			perFeed[item.FeedID]++
			kept++
		}
	}
	for i, item := range sorted {
		if kept >= inspirationMaxItems {
			break
		}
		if keep[i] || perFeed[item.FeedID] >= inspirationPerFeedFloor {
			continue
		}
		keep[i] = true
		perFeed[item.FeedID]++
		kept++
	}
	for i, item := range sorted {
		if kept >= inspirationMaxItems {
			break
		}
		if keep[i] {
			continue
		}
		if now.Sub(feedItemTime(item)) > inspirationMaxAge {
			continue
		}
		keep[i] = true
		kept++
	}

	result := make([]InspirationFeedItem, 0, kept)
	for i, item := range sorted {
		if keep[i] {
			result = append(result, item)
		}
	}
	return result
}

// feedItemTime 优先用发布时间；源不给 pubDate 时退回首次抓到的时间。
// 直接拿零值时间参与排序会把这类条目一律当成「很久以前」清掉。
func feedItemTime(item InspirationFeedItem) time.Time {
	if !item.PublishedAt.IsZero() {
		return item.PublishedAt
	}
	return item.FetchedAt
}

// feedSummaryTagPattern 认标签与注释，但要求 `<` 后面紧跟着字母或 `/`：摘要里真实
// 出现的式子（`3 < 5`）不该被当成标签吃掉。
var feedSummaryTagPattern = regexp.MustCompile(`(?is)<(?:/)?[a-z][^>]*>|<!--.*?-->`)

// plainFeedText 把订阅源的富文本摘要压成纯文本：去标签 → 解实体（`&nbsp;`、`&amp;`、
// `&#8217;`）→ 再去一遍标签（有的源把整段 HTML 转义过一次，解完才现形），最后按
// cleanText 收敛空白。
func plainFeedText(value string) string {
	if value == "" {
		return ""
	}
	text := feedSummaryTagPattern.ReplaceAllString(value, " ")
	text = html.UnescapeString(text)
	text = feedSummaryTagPattern.ReplaceAllString(text, " ")
	return cleanText(text)
}

// ListFeedItems 只读缓存，不联网。断网时页面靠它出内容。
//
// 出口处把摘要洗成纯文本，而不是只洗新抓到的条目：条目是落盘缓存的，旧条目里
// 同样躺着 HTML。
func (s *InspirationService) ListFeedItems() []InspirationFeedItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.items) == 0 {
		return []InspirationFeedItem{}
	}
	items := append([]InspirationFeedItem{}, s.items...)
	for index := range items {
		items[index].Summary = plainFeedText(items[index].Summary)
	}
	return items
}

// MarkFeedItemRead 记录已读。找不到条目时静默返回：条目可能已经被淘汰，
// 这时报错对用户没有意义。
func (s *InspirationService) MarkFeedItemRead(id string, read bool) error {
	return s.updateFeedItem(id, func(item *InspirationFeedItem) { item.Read = read })
}

// SetFeedItemBookmark 切换收藏。收藏的条目从此不被淘汰（见 evictFeedItems）。
func (s *InspirationService) SetFeedItemBookmark(id string, bookmarked bool) error {
	return s.updateFeedItem(id, func(item *InspirationFeedItem) {
		item.Bookmarked = bookmarked
		if bookmarked {
			item.BookmarkedAt = time.Now()
		} else {
			item.BookmarkedAt = time.Time{}
		}
	})
}

func (s *InspirationService) updateFeedItem(id string, apply func(*InspirationFeedItem)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.items {
		if s.items[i].ID == id {
			apply(&s.items[i])
			return s.saveItems()
		}
	}
	return nil
}

type rssDocument struct {
	Channel struct {
		Title       string    `xml:"title"`
		Link        string    `xml:"link"`
		Description string    `xml:"description"`
		Items       []rssItem `xml:"item"`
	} `xml:"channel"`
	Entries []atomEntry `xml:"entry"`
}
type rssItem struct {
	GUID        string        `xml:"guid"`
	Title       string        `xml:"title"`
	Link        string        `xml:"link"`
	Description string        `xml:"description"`
	Author      string        `xml:"author"`
	PubDate     string        `xml:"pubDate"`
	Content     string        `xml:"encoded"`
	Enclosure   *rssEnclosure `xml:"enclosure"`
}
type rssEnclosure struct {
	URL  string `xml:"url,attr"`
	Type string `xml:"type,attr"`
}
type atomDocument struct {
	Title    string      `xml:"title"`
	Link     []atomLink  `xml:"link"`
	Subtitle string      `xml:"subtitle"`
	Entries  []atomEntry `xml:"entry"`
}
type atomEntry struct {
	ID        string     `xml:"id"`
	Title     string     `xml:"title"`
	Summary   string     `xml:"summary"`
	Updated   string     `xml:"updated"`
	Published string     `xml:"published"`
	Author    string     `xml:"author"`
	Content   string     `xml:"content"`
	Link      []atomLink `xml:"link"`
}
type atomLink struct {
	Href string `xml:"href,attr"`
	Rel  string `xml:"rel,attr"`
	Type string `xml:"type,attr"`
}

func fetchFeed(feedURL string) ([]InspirationFeedItem, error) {
	resp, err := core.HTTPClient().Get(feedURL)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("feed returned HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	var rss rssDocument
	if err := xml.Unmarshal(body, &rss); err == nil && (rss.Channel.Title != "" || len(rss.Channel.Items) > 0) {
		items := make([]InspirationFeedItem, 0, len(rss.Channel.Items))
		for _, item := range rss.Channel.Items {
			itemURL := resolveFeedURL(feedURL, item.Link)
			items = append(items, InspirationFeedItem{ID: core.StableFeedID(item.GUID + itemURL), Title: cleanText(item.Title), URL: itemURL, Summary: cleanText(firstFeedValue(item.Description, item.Content)), Author: cleanText(item.Author), PublishedAt: parseFeedTime(item.PubDate), ImageURL: resolveFeedURL(feedURL, enclosureImage(item.Enclosure))})
		}
		return items, nil
	}
	var atom atomDocument
	if err := xml.Unmarshal(body, &atom); err != nil {
		return nil, fmt.Errorf("parse RSS/Atom: %w", err)
	}
	items := make([]InspirationFeedItem, 0, len(atom.Entries))
	for _, entry := range atom.Entries {
		entryURL := resolveFeedURL(feedURL, entryTitleLink(entry))
		items = append(items, InspirationFeedItem{ID: core.StableFeedID(entry.ID + entryURL), Title: cleanText(entry.Title), URL: entryURL, Summary: cleanText(firstFeedValue(entry.Summary, entry.Content)), Author: cleanText(entry.Author), PublishedAt: parseFeedTime(firstFeedValue(entry.Published, entry.Updated))})
	}
	return items, nil
}

func discoverFeed(rawURL string) (string, string, string, string, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", "", "", "", errors.New("请输入有效的 http(s) 地址")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", "", "", "", errors.New("仅支持 http(s) 订阅地址")
	}
	// A feed URL is often entered directly. Try parsing it first so a site
	// homepage that intentionally returns 404 does not prevent /feed.xml (or
	// another explicit feed URL) from being accepted.
	if _, feedErr := fetchFeed(u.String()); feedErr == nil {
		header, _ := fetchFeedHeader(u.String())
		return u.String(), header.title, u.String(), header.description, nil
	}
	resp, err := core.HTTPClient().Get(u.String())
	if err != nil {
		return "", "", "", "", err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", "", "", "", err
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if items, parseErr := parseFeedHeader(body); parseErr == nil {
			return u.String(), items.title, u.String(), items.description, nil
		}
		if _, feedErr := fetchFeed(u.String()); feedErr == nil {
			return u.String(), u.Host, u.String(), "", nil
		}
		if feedURL := discoverHTMLFeed(u, body); feedURL != "" {
			header, _ := fetchFeedHeader(feedURL)
			return feedURL, header.title, u.String(), header.description, nil
		}
	}
	for _, suffix := range []string{"/feed", "/rss.xml", "/atom.xml", "/feed.xml"} {
		candidate := strings.TrimRight(u.String(), "/") + suffix
		if _, err := fetchFeed(candidate); err == nil {
			return candidate, u.Host, u.String(), "", nil
		}
	}
	return "", "", "", "", errors.New("没有找到可解析的 RSS/Atom Feed")
}

type feedHeader struct{ title, description string }

func fetchFeedHeader(feedURL string) (feedHeader, error) {
	response, err := core.HTTPClient().Get(feedURL)
	if err != nil {
		return feedHeader{}, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 512<<10))
	if err != nil {
		return feedHeader{}, err
	}
	return parseFeedHeader(body)
}
func parseFeedHeader(body []byte) (feedHeader, error) {
	var rss rssDocument
	if err := xml.Unmarshal(body, &rss); err == nil && rss.Channel.Title != "" {
		return feedHeader{cleanText(rss.Channel.Title), cleanText(rss.Channel.Description)}, nil
	}
	var atom atomDocument
	if err := xml.Unmarshal(body, &atom); err != nil || atom.Title == "" {
		return feedHeader{}, errors.New("not a feed")
	}
	return feedHeader{cleanText(atom.Title), cleanText(atom.Subtitle)}, nil
}
func discoverHTMLFeed(base *url.URL, body []byte) string {
	token := xml.NewDecoder(bytes.NewReader(body))
	for {
		t, err := token.Token()
		if err != nil {
			return ""
		}
		if start, ok := t.(xml.StartElement); ok && strings.EqualFold(start.Name.Local, "link") {
			var rel, typ, href string
			for _, attr := range start.Attr {
				switch strings.ToLower(attr.Name.Local) {
				case "rel":
					rel = attr.Value
				case "type":
					typ = attr.Value
				case "href":
					href = attr.Value
				}
			}
			if strings.Contains(strings.ToLower(rel), "alternate") && (strings.Contains(strings.ToLower(typ), "rss") || strings.Contains(strings.ToLower(typ), "atom") || strings.Contains(strings.ToLower(typ), "xml")) && href != "" {
				resolved, err := base.Parse(href)
				if err == nil {
					return resolved.String()
				}
			}
		}
	}
}
func entryTitleLink(entry atomEntry) string {
	for _, link := range entry.Link {
		if link.Rel == "" || link.Rel == "alternate" {
			return link.Href
		}
	}
	return ""
}
func enclosureImage(enclosure *rssEnclosure) string {
	if enclosure != nil && strings.HasPrefix(enclosure.Type, "image/") {
		return enclosure.URL
	}
	return ""
}
func resolveFeedURL(baseURL, candidate string) string {
	if strings.TrimSpace(candidate) == "" {
		return ""
	}
	parsedBase, err := url.Parse(baseURL)
	if err != nil {
		return candidate
	}
	parsed, err := parsedBase.Parse(strings.TrimSpace(candidate))
	if err != nil {
		return candidate
	}
	return parsed.String()
}
func parseFeedTime(value string) time.Time {
	for _, layout := range []string{time.RFC1123Z, time.RFC1123, time.RFC3339, time.RFC822, time.RFC822Z} {
		if parsed, err := time.Parse(layout, strings.TrimSpace(value)); err == nil {
			return parsed
		}
	}
	return time.Time{}
}
func cleanText(value string) string { return strings.Join(strings.Fields(value), " ") }
func firstFeedValue(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func sha256Sum(value []byte) [32]byte { return sha256.Sum256(value) }
