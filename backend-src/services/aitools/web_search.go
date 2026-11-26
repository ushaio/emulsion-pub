package aitools

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

// 网络搜索：给「编辑器里的 AI」与外部 CLI Agent（经 desktop MCP）一条真正出网的通道。
//
// 为什么不自己做检索：Desktop 手上没有索引，也没有爬虫，能做的只有「把问题转给一家
// 搜索服务，再把结果整理成人能读的几条」。因此这里只管协议差异，不管排序质量 ——
// 选哪家由用户在「系统设置 · AI · 网络搜索」里决定，键也由他持有。
//
// 返回值是给模型读的，所以刻意保持扁平：每条只有标题、链接、摘要，没有 raw JSON、
// 没有分页游标。摘要统一截断，避免一次搜索就把上下文窗口塞满。

const (
	// webSearchTimeout 是单次检索的总超时。搜索是对话里的一个中间步骤，
	// 再久用户就会以为卡住了，不如让他重试或换个说法。
	webSearchTimeout = 20 * time.Second

	// webSearchMaxSnippet 是单条摘要的硬上限（按字符计）。
	webSearchMaxSnippet = 1200

	// webSearchUserAgent 让各家服务能识别调用方；个别服务会拒绝空 UA。
	webSearchUserAgent = "EmulsionDesktop/1.0 (+https://mo.shaio.top)"
)

// WebSearchHit 是一条搜索结果。Published 只有部分通道给，给了就带上，
// 因为「这条说法是哪一年的」经常决定它还能不能用。
type WebSearchHit struct {
	Title     string `json:"title"`
	URL       string `json:"url"`
	Snippet   string `json:"snippet"`
	Published string `json:"published,omitempty"`
}

// WebSearchResult 是一次检索的完整结果。Provider 回填实际通道，
// 便于用户在看到「结果不像我选的那家」时确认配置有没有生效。
type WebSearchResult struct {
	Query    string         `json:"query"`
	Provider string         `json:"provider"`
	Hits     []WebSearchHit `json:"hits"`
}

// SearchWeb 用 cfg 指定的通道检索一次。maxResults <= 0 时取配置里的条数。
//
// 所有失败都返回中文原因并且带上通道名：用户看到的 toast 与模型看到的工具结果
// 是同一句话，写清楚是哪家、缺什么，他才知道下一步去设置里改哪一项。
func SearchWeb(ctx context.Context, cfg config.AISearchConfig, query string, maxResults int) (WebSearchResult, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return WebSearchResult{}, fmt.Errorf("搜索词是空的")
	}
	cfg.Normalize()
	if err := ValidateWebSearchConfig(cfg); err != nil {
		return WebSearchResult{}, err
	}
	if maxResults <= 0 {
		maxResults = cfg.MaxResults
	}
	if maxResults > config.AISearchMaxResultsLimit {
		maxResults = config.AISearchMaxResultsLimit
	}

	client := &http.Client{Timeout: webSearchTimeout}
	var hits []WebSearchHit
	var err error
	switch cfg.Provider {
	case config.AISearchProviderBocha:
		hits, err = searchBocha(ctx, client, cfg, query, maxResults)
	case config.AISearchProviderTavily:
		hits, err = searchTavily(ctx, client, cfg, query, maxResults)
	case config.AISearchProviderSearXNG:
		hits, err = searchSearXNG(ctx, client, cfg, query, maxResults)
	case config.AISearchProviderJina:
		hits, err = searchJina(ctx, client, cfg, query, maxResults)
	case config.AISearchProviderExa:
		hits, err = searchExa(ctx, client, cfg, query, maxResults)
	default:
		err = fmt.Errorf("未知的搜索通道 %q", cfg.Provider)
	}
	if err != nil {
		return WebSearchResult{}, fmt.Errorf("%s：%w", searchProviderLabel(cfg.Provider), err)
	}

	if len(hits) > maxResults {
		hits = hits[:maxResults]
	}
	for index := range hits {
		hits[index].Title = core.ClipText(cleanSearchText(hits[index].Title), 200)
		hits[index].Snippet = core.ClipText(cleanSearchText(hits[index].Snippet), webSearchMaxSnippet)
		hits[index].URL = strings.TrimSpace(hits[index].URL)
	}
	return WebSearchResult{Query: query, Provider: cfg.Provider, Hits: hits}, nil
}

func ValidateWebSearchConfig(cfg config.AISearchConfig) error {
	cfg.Normalize()
	switch cfg.Provider {
	case config.AISearchProviderJina:
		return nil
	case config.AISearchProviderBocha, config.AISearchProviderTavily, config.AISearchProviderExa:
		if cfg.APIKey == "" {
			return fmt.Errorf("%s 缺少 API Key，请到「系统设置 · AI · 网络搜索」中配置", searchProviderLabel(cfg.Provider))
		}
	case config.AISearchProviderSearXNG:
		endpoint, err := url.Parse(cfg.BaseURL)
		if err != nil || endpoint.Host == "" || (endpoint.Scheme != "http" && endpoint.Scheme != "https") {
			return fmt.Errorf("SearXNG 缺少有效的 HTTP(S) 实例地址，请到「系统设置 · AI · 网络搜索」中配置")
		}
	default:
		return fmt.Errorf("还没有启用网络搜索，请先到「系统设置 · AI · 网络搜索」里选一个通道")
	}
	return nil
}

// searchProviderLabel 是给人和模型看的通道名，与设置页下拉里的写法一致。
func searchProviderLabel(provider string) string {
	switch provider {
	case config.AISearchProviderBocha:
		return "博查"
	case config.AISearchProviderTavily:
		return "Tavily"
	case config.AISearchProviderSearXNG:
		return "SearXNG"
	case config.AISearchProviderJina:
		return "Jina"
	case config.AISearchProviderExa:
		return "Exa"
	default:
		return provider
	}
}

// ---------------------------------------------------------------------------
// 各家通道
// ---------------------------------------------------------------------------

// bochaBody 是博查 /v1/web-search 的请求体。summary 让它在摘要之外多给一段
// 概括，对「问一个概念」比零散片段有用，因此只要拿到就优先用它。
type bochaBody struct {
	Query   string `json:"query"`
	Summary bool   `json:"summary"`
	Count   int    `json:"count"`
}

type bochaResponse struct {
	Code    int    `json:"code"`
	Msg     string `json:"msg"`
	Message string `json:"message"`
	Data    struct {
		WebPages struct {
			Value []struct {
				Name          string `json:"name"`
				URL           string `json:"url"`
				Snippet       string `json:"snippet"`
				Summary       string `json:"summary"`
				DatePublished string `json:"datePublished"`
			} `json:"value"`
		} `json:"webPages"`
	} `json:"data"`
}

func searchBocha(ctx context.Context, client *http.Client, cfg config.AISearchConfig, query string, maxResults int) ([]WebSearchHit, error) {
	if cfg.APIKey == "" {
		return nil, fmt.Errorf("缺少 API Key，请到博查控制台申请后填入设置")
	}
	payload, err := json.Marshal(bochaBody{Query: query, Summary: true, Count: maxResults})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.bochaai.com/v1/web-search", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	req.Header.Set("User-Agent", webSearchUserAgent)

	var body bochaResponse
	if err := webSearchJSON(client, req, &body); err != nil {
		return nil, err
	}
	if body.Code != 0 && body.Code != 200 {
		return nil, fmt.Errorf("%s", core.FirstNonEmpty(body.Message, body.Msg, fmt.Sprintf("服务返回状态码 %d", body.Code)))
	}

	hits := make([]WebSearchHit, 0, len(body.Data.WebPages.Value))
	for _, item := range body.Data.WebPages.Value {
		snippet := core.FirstNonEmpty(item.Summary, item.Snippet)
		hits = append(hits, WebSearchHit{
			Title:     item.Name,
			URL:       item.URL,
			Snippet:   snippet,
			Published: item.DatePublished,
		})
	}
	return hits, nil
}

type tavilyBody struct {
	APIKey      string `json:"api_key"`
	Query       string `json:"query"`
	MaxResults  int    `json:"max_results"`
	SearchDepth string `json:"search_depth"`
}

type tavilyResponse struct {
	Results []struct {
		Title         string `json:"title"`
		URL           string `json:"url"`
		Content       string `json:"content"`
		PublishedDate string `json:"published_date"`
	} `json:"results"`
	Detail string `json:"detail"`
}

func searchTavily(ctx context.Context, client *http.Client, cfg config.AISearchConfig, query string, maxResults int) ([]WebSearchHit, error) {
	if cfg.APIKey == "" {
		return nil, fmt.Errorf("缺少 API Key，请到 tavily.com 申请后填入设置")
	}
	payload, err := json.Marshal(tavilyBody{APIKey: cfg.APIKey, Query: query, MaxResults: maxResults, SearchDepth: "basic"})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.tavily.com/search", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", webSearchUserAgent)

	var body tavilyResponse
	if err := webSearchJSON(client, req, &body); err != nil {
		return nil, err
	}
	if len(body.Results) == 0 && body.Detail != "" {
		return nil, fmt.Errorf("%s", body.Detail)
	}
	hits := make([]WebSearchHit, 0, len(body.Results))
	for _, item := range body.Results {
		hits = append(hits, WebSearchHit{
			Title:     item.Title,
			URL:       item.URL,
			Snippet:   item.Content,
			Published: item.PublishedDate,
		})
	}
	return hits, nil
}

type searxResponse struct {
	Results []struct {
		Title         string `json:"title"`
		URL           string `json:"url"`
		Content       string `json:"content"`
		PublishedDate string `json:"publishedDate"`
	} `json:"results"`
	Error string `json:"error"`
}

func searchSearXNG(ctx context.Context, client *http.Client, cfg config.AISearchConfig, query string, maxResults int) ([]WebSearchHit, error) {
	if cfg.BaseURL == "" {
		return nil, fmt.Errorf("缺少实例地址，请填入你自建 SearXNG 的地址（例如 https://searx.example.com）")
	}
	endpoint, err := url.Parse(cfg.BaseURL + "/search")
	if err != nil {
		return nil, fmt.Errorf("实例地址不是合法 URL：%s", cfg.BaseURL)
	}
	params := endpoint.Query()
	params.Set("q", query)
	params.Set("format", "json")
	endpoint.RawQuery = params.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", webSearchUserAgent)
	if cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}

	var body searxResponse
	if err := webSearchJSON(client, req, &body); err != nil {
		return nil, err
	}
	if body.Error != "" {
		return nil, fmt.Errorf("%s", body.Error)
	}
	hits := make([]WebSearchHit, 0, len(body.Results))
	for _, item := range body.Results {
		hits = append(hits, WebSearchHit{
			Title:     item.Title,
			URL:       item.URL,
			Snippet:   item.Content,
			Published: item.PublishedDate,
		})
		if len(hits) >= maxResults {
			break
		}
	}
	return hits, nil
}

type jinaResponse struct {
	Code int `json:"code"`
	Data []struct {
		Title       string `json:"title"`
		URL         string `json:"url"`
		Description string `json:"description"`
		Content     string `json:"content"`
		Date        string `json:"date"`
	} `json:"data"`
}

func searchJina(ctx context.Context, client *http.Client, cfg config.AISearchConfig, query string, maxResults int) ([]WebSearchHit, error) {
	endpoint := "https://s.jina.ai/?q=" + url.QueryEscape(query)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	// Jina 用 Accept 决定回 JSON 还是纯文本；要结构化结果必须显式声明。
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", webSearchUserAgent)
	if cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}

	var body jinaResponse
	if err := webSearchJSON(client, req, &body); err != nil {
		return nil, err
	}
	hits := make([]WebSearchHit, 0, len(body.Data))
	for _, item := range body.Data {
		hits = append(hits, WebSearchHit{
			Title:     item.Title,
			URL:       item.URL,
			Snippet:   core.FirstNonEmpty(item.Description, item.Content),
			Published: item.Date,
		})
		if len(hits) >= maxResults {
			break
		}
	}
	return hits, nil
}

// exaBody 是 Exa /search 的请求体。contents.text 显式要一段正文片段 ——
// Exa 默认只回标题与链接，没有摘要的结果对模型几乎没有用。
type exaBody struct {
	Query      string      `json:"query"`
	Type       string      `json:"type"`
	NumResults int         `json:"numResults"`
	Contents   exaContents `json:"contents"`
}

type exaContents struct {
	Text exaText `json:"text"`
}

type exaText struct {
	MaxCharacters int `json:"maxCharacters"`
}

type exaResponse struct {
	RequestID string `json:"requestId"`
	Error     string `json:"error"`
	Results   []struct {
		Title         string `json:"title"`
		URL           string `json:"url"`
		Text          string `json:"text"`
		PublishedDate string `json:"publishedDate"`
	} `json:"results"`
}

func searchExa(ctx context.Context, client *http.Client, cfg config.AISearchConfig, query string, maxResults int) ([]WebSearchHit, error) {
	if cfg.APIKey == "" {
		return nil, fmt.Errorf("缺少 API Key，请到 dashboard.exa.ai 申请后填入设置")
	}
	payload, err := json.Marshal(exaBody{
		Query: query,
		// type=auto 让 Exa 自己选神经检索还是关键词检索；写死 neural 在查专有名词时反而更差。
		Type:       "auto",
		NumResults: maxResults,
		Contents:   exaContents{Text: exaText{MaxCharacters: 1000}},
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.exa.ai/search", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	// Exa 的鉴权头是 x-api-key，不是 Bearer；写成 Bearer 只会拿到 401。
	req.Header.Set("x-api-key", cfg.APIKey)
	req.Header.Set("User-Agent", webSearchUserAgent)

	var body exaResponse
	if err := webSearchJSON(client, req, &body); err != nil {
		return nil, err
	}
	if len(body.Results) == 0 && body.Error != "" {
		return nil, fmt.Errorf("%s", body.Error)
	}
	hits := make([]WebSearchHit, 0, len(body.Results))
	for _, item := range body.Results {
		hits = append(hits, WebSearchHit{
			Title:     item.Title,
			URL:       item.URL,
			Snippet:   item.Text,
			Published: item.PublishedDate,
		})
		if len(hits) >= maxResults {
			break
		}
	}
	return hits, nil
}

// ---------------------------------------------------------------------------
// 公共 http / 文本处理
// ---------------------------------------------------------------------------

// webSearchJSON 发请求并解 JSON。非 2xx 时把响应体前一段贴进错误里 ——
// 各家都习惯用 4xx + JSON 说明「key 无效 / 配额用完」，这段文字比状态码有用得多。
func webSearchJSON(client *http.Client, req *http.Request, out any) error {
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("请求失败：%w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("读取响应失败：%w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		detail := core.ClipText(cleanSearchText(string(raw)), 300)
		if detail == "" {
			detail = http.StatusText(resp.StatusCode)
		}
		return fmt.Errorf("%s", detail)
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("服务返回的不是预期的 JSON：%s", core.ClipText(string(raw), 200))
	}
	return nil
}

var searchTagPattern = regexp.MustCompile(`<[^>]+>`)

// cleanSearchText 去掉摘要里的高亮标签与多余空白。各家都会把命中的词包成
// <b> 或 <em>，原样交给模型既浪费 token 又会诱导它把标签抄进正文。
func cleanSearchText(text string) string {
	text = searchTagPattern.ReplaceAllString(text, "")
	text = strings.ReplaceAll(text, "&nbsp;", " ")
	text = strings.ReplaceAll(text, "&amp;", "&")
	text = strings.ReplaceAll(text, "&lt;", "<")
	text = strings.ReplaceAll(text, "&gt;", ">")
	text = strings.ReplaceAll(text, "&quot;", "\"")
	text = strings.ReplaceAll(text, "&#39;", "'")
	return strings.Join(strings.Fields(text), " ")
}
