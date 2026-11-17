package aitools

import (
	"context"
	"fmt"
	"io"
	"mo-gallery-desktop/services/core"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
	"golang.org/x/net/html/charset"
)

// 抓任意网页正文。
//
// 与 app.go 的 FetchURLMetadata 是两件事：那个只取 title/og:* 给链接卡用，正文
// 一个字都不留；运营工作台的「手动添加链接」要的是「这篇文章讲了什么」，得把
// DOM 里的可见文本按块抽出来再交给模型。
//
// 为什么不用 goquery/readability：正文抽取的启发式规则各家实现差异极大，而这个
// 场景下游还有一个模型在读——它比任何阈值都更能判断哪几段是正文。这里只做到
// 「把导航/脚本/样式这些绝不可能是正文的节点摘掉，块级元素分行」，把判断权留给
// 模型，因此不需要为它引一个新依赖。
const (
	// URLContentTimeout 抓正文的默认超时。正文页比元信息重得多（图片站会连着
	// 几十 KB 的内联样式和 JSON 一起吐出来），元信息那 10s 撑不住。
	URLContentTimeout = 20 * time.Second
	// URLContentMaxBytes 读取上限。多数中文文章 200KB 内就结束了，留到 4MB 是
	// 给「把推荐位和埋点数据直接内联进 HTML」的页面兜底。
	URLContentMaxBytes = 4 << 20
	// URLContentMaxChars 交给模型的正文上限。再长也读不完，反而挤掉提取指令。
	URLContentMaxChars = 12000
	// URLContentMaxImages 配图候选上限。一页长文常常 30 张图以上，全给模型只会
	// 挤占正文；12 张足够覆盖「封面 + 正文配图」，再多也不是挑图该看的量级。
	URLContentMaxImages = 12
	urlContentUserAgent = "Mozilla/5.0 (compatible; MoGallery/1.0)"
)

// URLImage 是正文里的一张图。
//
// 带 Alt 而不是只带 URL：图片该不该进素材，靠的是「它在这段文字里承担什么」，
// 而模型看不见图，只能靠 alt/文件名/位置判断。只给一串 URL 等于让它瞎猜。
type URLImage struct {
	URL    string `json:"url"`
	Alt    string `json:"alt,omitempty"`
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
}

// URLContent 是一个网页的「可读正文」以及顺带拿到的元信息。
type URLContent struct {
	URL         string
	Title       string
	SiteName    string
	Description string
	PublishedAt string
	Content     string
	Truncated   bool
	// Images 是正文配图的候选（含 og:image 封面），按出现顺序去重。
	Images []URLImage

	// ogImage 是 og:image / twitter:image 声明的封面地址，只在抓取过程中用来
	// 给 Images 打头，不对外暴露（它对读者没有额外含义，Images 里已经有一份）。
	ogImage string
}

// urlContentSkip 里是永远不可能是正文的容器：直接整棵子树跳过，而不是抽完再过滤。
var urlContentSkip = map[string]bool{
	"script": true, "style": true, "noscript": true, "template": true,
	"nav": true, "header": true, "footer": true, "aside": true,
	"form": true, "button": true, "select": true, "option": true, "textarea": true,
	"svg": true, "canvas": true, "iframe": true, "object": true, "embed": true,
}

// urlContentBlock 标记「这里要换行」的块级元素。只影响分行，不影响取舍。
var urlContentBlock = map[string]bool{
	"p": true, "div": true, "section": true, "article": true, "main": true,
	"h1": true, "h2": true, "h3": true, "h4": true, "h5": true, "h6": true,
	"li": true, "ul": true, "ol": true, "dl": true, "dd": true, "dt": true,
	"blockquote": true, "pre": true, "table": true, "tr": true, "td": true, "th": true,
	"figure": true, "figcaption": true, "hr": true, "br": true,
}

// FetchURLContent 抓一个网页并抽出正文。
//
// 失败信息是给用户看的：调用方（前端）会把 error.Error() 直接塞进 toast，
// 所以这里不写 "fetch url: xxx" 这种只有日志才好读的措辞。
func FetchURLContent(ctx context.Context, rawURL string) (*URLContent, error) {
	target, err := normalizeHTTPURL(rawURL)
	if err != nil {
		return nil, err
	}

	reqCtx, cancel := context.WithTimeout(ctx, URLContentTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, target, nil)
	if err != nil {
		return nil, fmt.Errorf("链接格式不对：%w", err)
	}
	req.Header.Set("User-Agent", urlContentUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,text/plain")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.6")

	client := &http.Client{Timeout: URLContentTimeout}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("打不开这个链接：%w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("这个链接返回 HTTP %d，抓不到正文", resp.StatusCode)
	}

	contentType := resp.Header.Get("Content-Type")
	// 编码自己喂给 charset：中文站点大量还是 GBK/GB18030，直接按 UTF-8 解析
	// 会得到一整页乱码，模型再聪明也提取不出东西。
	reader := io.Reader(resp.Body)
	if converted, convErr := charset.NewReader(resp.Body, contentType); convErr == nil {
		reader = converted
	}
	body, err := io.ReadAll(io.LimitReader(reader, URLContentMaxBytes))
	if err != nil {
		return nil, fmt.Errorf("读取网页内容失败：%w", err)
	}

	result := &URLContent{URL: target}

	// 纯文本响应（少数博客、pastebin、txt 发布页）没有 DOM 可抽，整段就是正文。
	if isPlainTextResponse(contentType) {
		result.Content = strings.TrimSpace(string(body))
		result.Title = firstLine(result.Content)
	} else {
		doc, parseErr := html.Parse(strings.NewReader(string(body)))
		if parseErr != nil {
			return nil, fmt.Errorf("这个页面不是可以解析的 HTML：%w", parseErr)
		}
		readURLContentMeta(doc, result)
		walker := &urlContentWalker{base: target, seen: make(map[string]bool, 16)}
		walker.addImage(result.ogImage, "", 0, 0)
		walker.text(doc)
		result.Content = walker.out.String()
		result.Images = walker.images
	}

	result.Content = cleanURLContent(result.Content)
	if utf8.RuneCountInString(result.Content) > URLContentMaxChars {
		result.Content = core.ClipText(result.Content, URLContentMaxChars)
		result.Truncated = true
	}

	if result.Content == "" && result.Description == "" {
		return nil, fmt.Errorf("这个页面没抓到正文，可能需要登录或者是纯图片页")
	}
	if result.Content == "" {
		// 正文一段都没抽到时，至少把 description 顶上——比空着手回去有用。
		result.Content = result.Description
	}
	if result.Title == "" {
		result.Title = core.ClipText(firstLine(result.Content), 80)
	}
	return result, nil
}

// normalizeHTTPURL 补全协议并把明显不是网页的输入挡在外面。
//
// 用户粘贴的常常是「标题 + 空格 + 链接」或者不带协议头的 "36kr.com/p/xxx"，
// 所以这里按空格切开取第一个像链接的片段，缺协议就补 https。
func normalizeHTTPURL(raw string) (string, error) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return "", fmt.Errorf("先粘贴一个链接")
	}
	candidate := ""
	for _, field := range strings.Fields(text) {
		field = strings.Trim(field, "\"'<>()（）【】[]，。、")
		if strings.Contains(field, "://") || strings.Contains(field, ".") {
			candidate = field
			break
		}
	}
	if candidate == "" {
		return "", fmt.Errorf("这段文字里没有找到链接")
	}
	if !strings.Contains(candidate, "://") {
		candidate = "https://" + candidate
	}
	parsed, err := url.Parse(candidate)
	if err != nil || parsed.Host == "" {
		return "", fmt.Errorf("链接格式不对：%s", candidate)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("只支持 http / https 链接")
	}
	return parsed.String(), nil
}

func isPlainTextResponse(contentType string) bool {
	value := strings.ToLower(contentType)
	if value == "" {
		return false
	}
	if strings.Contains(value, "html") || strings.Contains(value, "xml") {
		return false
	}
	return strings.HasPrefix(value, "text/") || strings.Contains(value, "json")
}

// readURLContentMeta 抽标题 / 站点名 / 描述 / 发布时间。
//
// 发布时间各家写法极其分散：og/article 命名空间、schema.org 的 itemprop、
// 还有最朴素的 <time datetime>。三个都试一遍，先到先得。
func readURLContentMeta(doc *html.Node, out *URLContent) {
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.DataAtom {
			case atom.Title:
				if out.Title == "" && n.FirstChild != nil {
					out.Title = strings.TrimSpace(n.FirstChild.Data)
				}
			case atom.Time:
				if out.PublishedAt == "" {
					for _, attr := range n.Attr {
						if attr.Key == "datetime" && strings.TrimSpace(attr.Val) != "" {
							out.PublishedAt = strings.TrimSpace(attr.Val)
						}
					}
				}
			case atom.Meta:
				var name, property, itemprop, content string
				for _, attr := range n.Attr {
					switch attr.Key {
					case "name":
						name = attr.Val
					case "property":
						property = attr.Val
					case "itemprop":
						itemprop = attr.Val
					case "content":
						content = attr.Val
					}
				}
				content = strings.TrimSpace(content)
				if content == "" {
					break
				}
				switch {
				case out.Title == "" && strings.EqualFold(property, "og:title"):
					out.Title = content
				case out.Title == "" && strings.EqualFold(name, "twitter:title"):
					out.Title = content
				case out.Description == "" && strings.EqualFold(name, "description"):
					out.Description = content
				case out.Description == "" && strings.EqualFold(property, "og:description"):
					out.Description = content
				case out.Description == "" && strings.EqualFold(name, "twitter:description"):
					out.Description = content
				case out.SiteName == "" && strings.EqualFold(property, "og:site_name"):
					out.SiteName = content
				case out.SiteName == "" && strings.EqualFold(name, "application-name"):
					out.SiteName = content
				case out.ogImage == "" && isImageMeta(name, property):
					out.ogImage = content
				case out.PublishedAt == "" && isPublishedAtMeta(name, property, itemprop):
					out.PublishedAt = content
				}
			}
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
	}
	walk(doc)

	out.Title = core.ClipText(out.Title, 200)
	out.Description = core.ClipText(out.Description, 500)
	out.SiteName = core.ClipText(out.SiteName, 100)
	out.PublishedAt = core.ClipText(out.PublishedAt, 40)
}

func isPublishedAtMeta(name, property, itemprop string) bool {
	for _, key := range []string{name, property, itemprop} {
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "article:published_time", "article:published", "og:published_time",
			"datepublished", "date", "pubdate", "publishdate", "publish_date",
			"publish-date", "sailthru.date", "parsely-pub-date", "weibo:article:create_at":
			return true
		}
	}
	return false
}

// isImageMeta 认封面图那几种 meta 写法。og:image 最通用，twitter:image 是它缺席
// 时的替补；两者都可能有多张（og:image:1 之类），只看第一张。
func isImageMeta(name, property string) bool {
	for _, key := range []string{name, property} {
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src":
			return true
		}
	}
	return false
}

// urlContentWalker 一边把可见文本写进 out，一边收集正文里出现过的图片。
//
// 为什么把两件事放在同一次遍历里：正文与配图是同一份 DOM 的两个投影，分两次走
// 就得维护两份「哪些节点算正文」的判断，早晚会不一致（比如改了 skip 表只改了一处）。
type urlContentWalker struct {
	out    strings.Builder
	base   string
	images []URLImage
	seen   map[string]bool
}

// text 是原来的 writeURLContentText，改名进方法集后多了收图这一步。
func (w *urlContentWalker) text(n *html.Node) {
	switch n.Type {
	case html.TextNode:
		w.out.WriteString(n.Data)
		return
	case html.ElementNode:
		tag := strings.ToLower(n.Data)
		if urlContentSkip[tag] {
			// 图床/统计用的 <img> 经常藏在 <noscript> 里，整棵跳过正好一并挡掉。
			return
		}
		if tag == "img" {
			w.image(n)
			return
		}
		if tag == "br" {
			w.out.WriteString("\n")
			return
		}
		block := urlContentBlock[tag]
		if block {
			w.out.WriteString("\n")
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			w.text(child)
		}
		if block {
			w.out.WriteString("\n")
		}
		return
	}
	for child := n.FirstChild; child != nil; child = child.NextSibling {
		w.text(child)
	}
}

// image 从 <img> 上挑出真正可用的地址与随图属性。
//
// 地址优先级：src → data-src / data-original / data-actualsrc（懒加载占位图的
// 真实地址几乎都在这几个 data-* 上，src 里只有一个 1px 的 base64）。srcset 只在
// 前两者都拿不到时才用，取宽度最大的那一项。
func (w *urlContentWalker) image(n *html.Node) {
	var src, dataSrc, dataActual, srcset, alt string
	width, height := 0, 0
	for _, attr := range n.Attr {
		value := strings.TrimSpace(attr.Val)
		switch strings.ToLower(attr.Key) {
		case "src":
			src = value
		case "data-src", "data-lazy-src", "data-original", "data-original-src":
			if dataSrc == "" {
				dataSrc = value
			}
		case "data-actualsrc", "data-real-src", "data-echo":
			if dataActual == "" {
				dataActual = value
			}
		case "srcset", "data-srcset":
			if srcset == "" {
				srcset = value
			}
		case "alt":
			if alt == "" {
				alt = value
			}
		case "width":
			width = parseIntPrefix(value)
		case "height":
			height = parseIntPrefix(value)
		}
	}
	candidate := core.FirstNonEmpty(dataSrc, dataActual, biggestSrcset(srcset), src)
	w.addImage(candidate, alt, width, height)
}

// addImage 过滤噪声后把图收进列表。
//
// 过滤的是「不可能是正文配图」的东西：埋点像素（1×1）、base64 内联占位、数据
// URI、以及站点图标/emoji 那类文件名特征明显的资源。这些留在列表里，模型会
// 把一张 1px 透明图当成文章的封面引用出去。
func (w *urlContentWalker) addImage(rawURL, alt string, width, height int) {
	if len(w.images) >= URLContentMaxImages {
		return
	}
	if w.seen == nil {
		w.seen = make(map[string]bool, 16)
	}
	resolved := w.resolve(rawURL)
	if resolved == "" {
		return
	}
	// 尺寸门槛取 80 而不是 40：声明了 40–72px 的几乎都是头像、来源站点图标与分享
	// 按钮，正文配图极少小于这个数（实测少数派文章里的作者头像正好是 40×40 与
	// 「thumbnail/!72x72r」两种形态，40 那条拦不住）。
	if (width > 0 && width < 80) || (height > 0 && height < 80) {
		return
	}
	if isNoiseImageURL(resolved) {
		return
	}
	if w.seen[resolved] {
		return
	}
	w.seen[resolved] = true
	w.images = append(w.images, URLImage{
		URL:    resolved,
		Alt:    core.ClipText(strings.Join(strings.Fields(alt), " "), 120),
		Width:  width,
		Height: height,
	})
}

// resolve 把相对地址、协议相对地址换成绝对地址；认不出来的直接丢掉。
func (w *urlContentWalker) resolve(candidate string) string {
	value := strings.TrimSpace(candidate)
	if value == "" {
		return ""
	}
	// 内联图（data:image/...）与 javascript: 一律不要：前者塞不进素材，后者不是图。
	lower := strings.ToLower(value)
	if strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "javascript:") || strings.HasPrefix(lower, "blob:") {
		return ""
	}
	base, err := url.Parse(w.base)
	if err != nil {
		return ""
	}
	parsed, err := base.Parse(value)
	if err != nil {
		return ""
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return ""
	}
	return parsed.String()
}

// isNoiseImageURL 按路径特征挡掉图标、emoji、埋点、分享按钮这类资源。
//
// 分两档扫描：`avatar` / `favicon` / `placeholder` 这类词出现在任何一段路径上都说明
// 它是站点装饰（少数派的头像是 `/2021/12/03/avatar/419232….png`，只看最后一段文件名
// 抓不到）；而 `icon` / `logo` / `sprite` 这类太容易出现在正文图里（讲 logo 设计的
// 文章），只认文件名本身。
func isNoiseImageURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil {
		return true
	}
	lower := strings.ToLower(parsed.Path)
	base := path.Base(lower)
	for _, marker := range []string{"icon", "sprite", "logo"} {
		if strings.Contains(base, marker) {
			return true
		}
	}
	for _, marker := range []string{"favicon", "avatar", "placeholder", "spinner", "loading", "pixel", "blank", "1x1"} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	for _, ext := range []string{".svg", ".ico", ".gif"} {
		// GIF 多为埋点或表情；SVG 是图标。正文配图极少是这两种。
		if strings.HasSuffix(base, ext) {
			return true
		}
	}
	return false
}

// biggestSrcset 从 srcset 里挑宽度最大的一项的地址。
func biggestSrcset(value string) string {
	if strings.TrimSpace(value) == "" {
		return ""
	}
	best := ""
	bestWidth := -1
	for _, part := range strings.Split(value, ",") {
		fields := strings.Fields(strings.TrimSpace(part))
		if len(fields) == 0 {
			continue
		}
		width := 0
		if len(fields) > 1 {
			width = parseIntPrefix(strings.TrimSuffix(fields[1], "w"))
		}
		if width > bestWidth {
			bestWidth = width
			best = fields[0]
		}
	}
	return best
}

// parseIntPrefix 读开头的整数（"1200px" / "630" 都能读）。
func parseIntPrefix(value string) int {
	digits := 0
	for digits < len(value) && value[digits] >= '0' && value[digits] <= '9' {
		digits++
	}
	if digits == 0 {
		return 0
	}
	number := 0
	for i := 0; i < digits; i++ {
		number = number*10 + int(value[i]-'0')
	}
	return number
}

// cleanURLContent 归一空白、丢掉空行与重复的短行。
//
// 短行去重是为了「导航条 / 版权声明 / 分享按钮文案」这类跟在正文前后的噪声：
// 它们在 DOM 里各出现一次，抽成文本后会整片重复，白占模型上下文。
func cleanURLContent(raw string) string {
	if raw == "" {
		return ""
	}
	lines := strings.Split(raw, "\n")
	cleaned := make([]string, 0, len(lines))
	seen := make(map[string]bool, len(lines))
	for _, line := range lines {
		line = strings.Join(strings.Fields(line), " ")
		if line == "" || utf8.RuneCountInString(line) < 2 {
			continue
		}
		if utf8.RuneCountInString(line) < 24 {
			if seen[line] {
				continue
			}
			seen[line] = true
		}
		cleaned = append(cleaned, line)
	}
	return strings.Join(cleaned, "\n")
}

func firstLine(text string) string {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			return line
		}
	}
	return ""
}
