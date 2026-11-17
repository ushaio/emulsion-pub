package main

// 文章工作区 → 内建 Agent 的只读工具后端。
//
// 内建模型的工具循环跑在前端（见 docs/ai-floating-ball.md），但「有哪些文章、
// 正文写了什么」只有 Go 侧知道：文章工作区是磁盘目录，一篇文章一个文件夹
// （article.json + content/milkdown.md + assets/）。
//
// 没有这一层，助手在非文章编辑页手里一个工具都没有：用户问「最近写的文章」，
// 它只能反问用户把文章贴进来（2026-10 用户报障的原始现象）。
//
// 只读：List/Read 都不写盘；唯一的写动作是 db.ArticleStore 惰性记住默认根目录。

import (
	"fmt"
	"html"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"

	"mo-gallery-desktop/articles"
	"mo-gallery-desktop/db"
)

const (
	// aiArticleDefaultLimit 不传 limit 时返回的文章数。
	aiArticleDefaultLimit = 20
	// aiArticleMaxLimit 单次最多返回多少篇：再多模型也用不上，白烧 token。
	aiArticleMaxLimit = 200
	// aiArticleExcerptRunes 摘要长度（正文短就原样）。
	aiArticleExcerptRunes = 200
	// aiArticleWindowRunes 关键词命中时，围绕命中处向前后各取多少字。
	aiArticleWindowRunes = 120
)

// AiArticleSummaryDTO 是文章列表/搜索里的索引项（不含正文）。
type AiArticleSummaryDTO struct {
	Key          string `json:"key"`
	Kind         string `json:"kind"`
	Title        string `json:"title"`
	Category     string `json:"category,omitempty"`
	Tags         string `json:"tags,omitempty"`
	ContentDate  string `json:"contentDate,omitempty"`
	IsPublished  bool   `json:"isPublished"`
	CloudSynced  bool   `json:"cloudSynced"`
	CreatedAt    string `json:"createdAt,omitempty"`
	SavedAt      int64  `json:"savedAt"`
	UpdatedAt    int64  `json:"updatedAt"`
	UpdatedAtISO string `json:"updatedAtIso,omitempty"`
	WordCount    int    `json:"wordCount"`
	AssetCount   int    `json:"assetCount"`
	FolderPath   string `json:"folderPath,omitempty"`
	Excerpt      string `json:"excerpt,omitempty"`
}

// AiArticleDetailDTO 是一篇文章的完整内容：索引项 + 正文 + 素材清单。
type AiArticleDetailDTO struct {
	AiArticleSummaryDTO
	BodyFormat string              `json:"bodyFormat,omitempty"`
	BodyPath   string              `json:"bodyPath,omitempty"`
	Body       string              `json:"body"`
	Assets     []AiArticleAssetDTO `json:"assets,omitempty"`
}

// AiArticleAssetDTO 是文章里用到的一个素材（图片/文件/站外链接）。
type AiArticleAssetDTO struct {
	Role         string `json:"role,omitempty"`
	Source       string `json:"source,omitempty"`
	Name         string `json:"name,omitempty"`
	RelPath      string `json:"relPath,omitempty"`
	LocalName    string `json:"localName,omitempty"`
	CloudPhotoID string `json:"cloudPhotoId,omitempty"`
	Status       string `json:"status,omitempty"`
}

// ListArticles 列出文章工作区里的文章，最近保存的在前。
//
// keyword 非空时在标题、分类、标签、内容日期与正文里做子串匹配（大小写不敏感），
// 并在摘要里带回命中处上下文 —— 模型据此判断「是不是用户说的那篇」。
func (a *App) ListArticles(limit int, keyword string) ([]AiArticleSummaryDTO, error) {
	store, err := db.ArticleStore()
	if err != nil {
		return nil, err
	}
	entries, err := store.List()
	if err != nil {
		return nil, fmt.Errorf("list articles: %w", err)
	}

	limit = normalizeAiArticleLimit(limit)
	needle := strings.ToLower(strings.TrimSpace(keyword))
	result := make([]AiArticleSummaryDTO, 0, len(entries))
	for _, entry := range entries {
		article, loadErr := store.Load(entry.Key)
		if loadErr != nil || article == nil {
			continue
		}
		_, _, body := aiArticleBody(article)
		if needle != "" && !aiArticleMatches(article, body, needle) {
			continue
		}
		// 摘要与字数用摊平后的文本：正文是 Milkdown 源码，直接摘出来全是 ::media{...}、
		// :::block-style{...} 与实体转义，模型读不出这是哪一篇。read_article 仍返回原文。
		display := cleanArticleText(body)
		summary := aiArticleSummary(article, display)
		summary.Excerpt = aiArticleExcerpt(display, needle)
		result = append(result, summary)
		if len(result) >= limit {
			break
		}
	}
	return result, nil
}

// ReadArticle 读一篇文章的完整内容：元数据 + 正文全文 + 素材清单。
func (a *App) ReadArticle(key string) (*AiArticleDetailDTO, error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, fmt.Errorf("article key is required")
	}
	store, err := db.ArticleStore()
	if err != nil {
		return nil, err
	}
	article, err := store.Load(key)
	if err != nil {
		return nil, fmt.Errorf("load article %q: %w", key, err)
	}
	if article == nil {
		return nil, fmt.Errorf("article not found: %s", key)
	}
	format, path, body := aiArticleBody(article)
	return &AiArticleDetailDTO{
		AiArticleSummaryDTO: aiArticleSummary(article, cleanArticleText(body)),
		BodyFormat:          format,
		BodyPath:            path,
		Body:                body,
		Assets:              aiArticleAssets(article),
	}, nil
}

func normalizeAiArticleLimit(limit int) int {
	if limit <= 0 {
		return aiArticleDefaultLimit
	}
	if limit > aiArticleMaxLimit {
		return aiArticleMaxLimit
	}
	return limit
}

// aiArticleSummary 把一篇文章的元数据摊平成给模型看的索引项。
// displayText 是 cleanArticleText 处理过的正文（用于字数统计），不是磁盘原文。
func aiArticleSummary(article *articles.Article, displayText string) AiArticleSummaryDTO {
	meta := article.Meta
	updatedAt := meta.UpdatedAt
	if updatedAt == 0 {
		updatedAt = meta.SavedAt
	}
	summary := AiArticleSummaryDTO{
		Key:          meta.Key,
		Kind:         meta.Kind,
		Title:        strings.TrimSpace(meta.Title),
		Category:     strings.TrimSpace(meta.Category),
		Tags:         strings.TrimSpace(meta.Tags),
		ContentDate:  strings.TrimSpace(meta.ContentDate),
		IsPublished:  meta.IsPublished,
		CloudSynced:  meta.CloudSynced,
		CreatedAt:    meta.CreatedAt,
		SavedAt:      meta.SavedAt,
		UpdatedAt:    updatedAt,
		UpdatedAtISO: aiArticleTimeISO(updatedAt),
		WordCount:    aiArticleWordCount(displayText),
		AssetCount:   len(article.Links),
		FolderPath:   article.Dir,
	}
	if summary.Title == "" {
		summary.Title = "（无标题）"
	}
	if summary.Kind == "" {
		summary.Kind = articles.KindFor(meta.Key)
	}
	return summary
}

func aiArticleTimeISO(ms int64) string {
	if ms <= 0 {
		return ""
	}
	return time.UnixMilli(ms).Local().Format(time.RFC3339)
}

// aiArticleBody 按 milkdown → tiptap JSON → tiptap HTML 找正文 ——
// Milkdown 是叙事/博客的事实源，taipap 产物是编辑器的原样快照。
// 返回格式名、磁盘绝对路径与内容；都没有时三项为空。
func aiArticleBody(article *articles.Article) (string, string, string) {
	if article == nil {
		return "", "", ""
	}
	candidates := []struct{ format, rel string }{
		{"markdown", article.Meta.Body.Milkdown},
		{"tiptap-json", article.Meta.Body.TiptapJSON},
		{"tiptap-html", article.Meta.Body.TiptapHTML},
	}
	for _, candidate := range candidates {
		rel := strings.TrimSpace(candidate.rel)
		if rel == "" {
			continue
		}
		full := filepath.Join(article.Dir, filepath.FromSlash(rel))
		data, err := os.ReadFile(full)
		if err != nil {
			continue
		}
		return candidate.format, full, string(data)
	}
	return "", "", ""
}

// aiArticleWordCount 按中文习惯数字数：一个汉字算一个字，一串拉丁字母/数字算一个词。
func aiArticleWordCount(text string) int {
	count := 0
	inWord := false
	for _, r := range text {
		switch {
		case unicode.Is(unicode.Han, r):
			count++
			inWord = false
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			if !inWord {
				count++
				inWord = true
			}
		default:
			inWord = false
		}
	}
	return count
}

// cleanArticleText 把 Milkdown 源码摊成「人能读、模型能用」的纯文本：
// 去掉 ::media{...} / :::block-style{...} 这类指令与 HTML 标签、解码实体，
// 行内标记（:text-style[...]）只脱壳、保留里面的字。
//
// 只用于索引项的摘要与字数统计：正文本身（read_article 的 body）保持原样，
// 那是编辑器语法，摊平了就没法照着重写。
func cleanArticleText(text string) string {
	if text == "" {
		return ""
	}
	// 硬换行（行尾反斜杠）与分割线在单行摘要里只是噪音，先摘掉再逐字扫指令。
	decoded := articleHardBreakPattern.ReplaceAllString(html.UnescapeString(text), " ")
	runes := []rune(articleHorizontalRulePattern.ReplaceAllString(decoded, " "))
	var builder strings.Builder
	for index := 0; index < len(runes); {
		if runes[index] == ':' {
			if marker, next, matched := readMilkdownMarker(runes, index); matched {
				builder.WriteString(marker)
				index = next
				continue
			}
		}
		builder.WriteRune(runes[index])
		index++
	}
	return collapseAiArticleWhitespace(stripHTMLTags(stripMilkdownStyleGroups(builder.String())))
}

// readMilkdownMarker 从 `::` / `:::` / `:` 开始读一个 Milkdown 记号。
// 返回替换文本（指令丢弃、图片留个位置标记、行内标记保留内容）与记号之后的游标。
func readMilkdownMarker(runes []rune, start int) (string, int, bool) {
	index := start
	for index < len(runes) && runes[index] == ':' {
		index++
	}
	colons := index - start
	nameStart := index
	for index < len(runes) && (unicode.IsLetter(runes[index]) || runes[index] == '-' || runes[index] == '_') {
		index++
	}
	name := string(runes[nameStart:index])

	// 收尾栅栏：单独的 ::: 没有任何名字与参数。
	if colons >= 3 && name == "" {
		return "", index, true
	}
	if name != "" && index < len(runes) && runes[index] == '{' {
		end := skipBalanced(runes, index, '{', '}')
		if name == "media" {
			return mediaMarker(string(runes[index:end])), end, true
		}
		return "", end, true
	}
	// 行内标记 :text-style[正文] —— 壳丢掉，字留下。
	if colons == 1 && name != "" && index < len(runes) && runes[index] == '[' {
		end := skipBalanced(runes, index, '[', ']')
		innerStart := min(index+1, len(runes))
		innerEnd := min(max(innerStart, end-1), len(runes))
		return string(runes[innerStart:innerEnd]), end, true
	}
	return "", start, false
}

// mediaMarker 给图片指令留个位置标记：写作建议里「第二段后面有张图」是有用的信息。
func mediaMarker(args string) string {
	if strings.Contains(args, `kind="gallery"`) {
		return " [图片组] "
	}
	return " [图片] "
}

// skipBalanced 从 runes[start] 是 open 的位置起，找到配对的 close 并返回其后一位。
// 引号内的括号不算数 —— 指令参数里常嵌着 JSON（images="[{...}]"）。
func skipBalanced(runes []rune, start int, open rune, close rune) int {
	depth := 0
	var quote rune
	for index := start; index < len(runes); index++ {
		current := runes[index]
		if quote != 0 {
			if current == '\\' {
				index++ // 跳过被转义的字符，它不可能是引号结尾
				continue
			}
			if current == quote {
				quote = 0
			}
			continue
		}
		if current == '"' || current == '\'' {
			quote = current
			continue
		}
		switch current {
		case open:
			depth++
		case close:
			depth--
			if depth <= 0 {
				return index + 1
			}
		}
	}
	return len(runes)
}

// articleStyleGroupPattern 匹配紧跟文字后的内联样式组，如 {font="pingfang" size="14"}：
// Milkdown 把粘贴样式序列化成这种花括号尾巴，不是正文。
// 组内至少要有一个 key="value"，免得把正文里的大括号一起删掉。
// articleHardBreakPattern / articleHorizontalRulePattern 去掉 Markdown 的硬换行与分割线，
// 它们在单行摘要里只是噪音。
var articleHardBreakPattern = regexp.MustCompile(`\\[ \t]*\r?\n`)

var articleHorizontalRulePattern = regexp.MustCompile(`(?m)^[ \t]*(?:\*{3,}|-{3,}|_{3,})[ \t]*$`)

var articleStyleGroupPattern = regexp.MustCompile(`\{[^{}]*[A-Za-z][A-Za-z0-9_-]*\s*=\s*"[^"]*"[^{}]*\}`)

func stripMilkdownStyleGroups(text string) string {
	return articleStyleGroupPattern.ReplaceAllString(text, " ")
}

var articleHTMLTagPattern = regexp.MustCompile(`<[^>]*>`)

func stripHTMLTags(text string) string {
	return articleHTMLTagPattern.ReplaceAllString(text, " ")
}

func aiArticleMatches(article *articles.Article, body, needle string) bool {
	meta := article.Meta
	for _, value := range []string{meta.Title, meta.Category, meta.Tags, meta.ContentDate, meta.Key} {
		if strings.Contains(strings.ToLower(value), needle) {
			return true
		}
	}
	return strings.Contains(strings.ToLower(body), needle)
}

// aiArticleExcerpt 给索引项配一段摘要：有关键词就围绕第一次命中处取窗口，
// 否则取正文开头。空白折叠成单空格，免得把排版空白灌进模型上下文。
func aiArticleExcerpt(body, needle string) string {
	text := strings.TrimSpace(body)
	if text == "" {
		return ""
	}
	if index := aiArticleIndex(text, needle); index >= 0 {
		prefix := []rune(text[:index])
		start := len(prefix) - aiArticleWindowRunes
		if start < 0 {
			start = 0
		}
		snippet := append(prefix[start:], excerptFollowRunes(text[index:])...)
		return "…" + collapseAiArticleWhitespace(string(snippet)) + "…"
	}
	// 开头的 Markdown 记号（# 标题、> 引用）对「这是哪篇」没有帮助，去掉让摘要直接是正文。
	flattened := strings.TrimLeft(collapseAiArticleWhitespace(text), "#> ")
	if flattened == "" {
		flattened = collapseAiArticleWhitespace(text)
	}
	runes := []rune(flattened)
	if len(runes) > aiArticleExcerptRunes {
		return string(runes[:aiArticleExcerptRunes]) + "…"
	}
	return string(runes)
}

func excerptFollowRunes(rest string) []rune {
	runes := []rune(rest)
	size := aiArticleWindowRunes * 2
	if len(runes) < size {
		size = len(runes)
	}
	return runes[:size]
}

// aiArticleIndex 找第一次命中；needle 是已小写的（可能是中文），
// 先原样匹配，再对纯 ASCII 关键词退化成小写匹配。
func aiArticleIndex(text, needle string) int {
	if needle == "" {
		return -1
	}
	if index := strings.Index(text, needle); index >= 0 {
		return index
	}
	if aiArticleIsASCII(needle) {
		return strings.Index(strings.ToLower(text), needle)
	}
	return -1
}

func aiArticleIsASCII(text string) bool {
	for i := 0; i < len(text); i++ {
		if text[i] > unicode.MaxASCII {
			return false
		}
	}
	return true
}

func collapseAiArticleWhitespace(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

func aiArticleAssets(article *articles.Article) []AiArticleAssetDTO {
	if article == nil || len(article.Links) == 0 {
		return nil
	}
	assets := make([]AiArticleAssetDTO, 0, len(article.Links))
	for _, link := range article.Links {
		name := link.FileName
		if name == "" {
			name = link.RelPath
		}
		if name == "" {
			name = link.LocalName
		}
		assets = append(assets, AiArticleAssetDTO{
			Role:         link.Role,
			Source:       link.Source,
			Name:         name,
			RelPath:      link.RelPath,
			LocalName:    link.LocalName,
			CloudPhotoID: link.CloudPhotoID,
			Status:       link.Status,
		})
	}
	return assets
}
