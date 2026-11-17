package main

import (
	"encoding/json"
	"strings"
	"testing"

	"mo-gallery-desktop/articles"
	"mo-gallery-desktop/db"
)

// useTempArticleStore 把一个临时文章工作区装进 db.DraftsStore，测试结束恢复原值。
func useTempArticleStore(t *testing.T) *articles.Store {
	t.Helper()
	store := articles.New(t.TempDir())
	previous := db.DraftsStore
	db.DraftsStore = store
	t.Cleanup(func() { db.DraftsStore = previous })
	return store
}

func saveTestArticle(t *testing.T, store *articles.Store, key, title, body string, savedAt int64) {
	t.Helper()
	payload := map[string]json.RawMessage{
		"id":            json.RawMessage(`"` + key + `"`),
		"title":         json.RawMessage(`"` + title + `"`),
		"editorType":    json.RawMessage(`"tiptap"`),
		"storyId":       json.RawMessage(`"` + key + `-story"`),
		"milkContent":   json.RawMessage(mustJSONString(t, body)),
		"tiptapContent": json.RawMessage(`"<p>` + title + `</p>"`),
		"savedAt":       json.RawMessage(formatInt64(savedAt)),
	}
	if _, err := store.Save(key, payload); err != nil {
		t.Fatalf("save %s: %v", key, err)
	}
}

func mustJSONString(t *testing.T, value string) string {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal %q: %v", value, err)
	}
	return string(encoded)
}

func formatInt64(value int64) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return string(encoded)
}

func TestAiArticleListArticlesOrdersBySavedAtDesc(t *testing.T) {
	store := useTempArticleStore(t)
	saveTestArticle(t, store, "story_editor_old", "旧的一篇", "# 旧\n\n冬天的事。", 1_700_000_000_000)
	saveTestArticle(t, store, "story_editor_new", "新的一篇", "# 山谷的清晨\n\n雾还没散。", 1_700_000_100_000)

	app := &App{}
	list, err := app.ListArticles(0, "")
	if err != nil {
		t.Fatalf("list articles: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 articles, got %d (%+v)", len(list), list)
	}
	if list[0].Key != "story_editor_new" {
		t.Fatalf("expected newest first, got %q", list[0].Key)
	}
	if list[0].Title != "新的一篇" {
		t.Errorf("unexpected title: %q", list[0].Title)
	}
	if list[0].WordCount == 0 {
		t.Errorf("expected a non-zero word count")
	}
	if list[0].Excerpt == "" || strings.Contains(list[0].Excerpt, "\n") {
		t.Errorf("expected a single-line excerpt, got %q", list[0].Excerpt)
	}
	if list[0].UpdatedAtISO == "" {
		t.Errorf("expected an ISO timestamp")
	}
	if list[0].FolderPath == "" {
		t.Errorf("expected the article folder path")
	}
}

func TestAiArticleListArticlesFiltersByBodyKeyword(t *testing.T) {
	store := useTempArticleStore(t)
	saveTestArticle(t, store, "story_editor_a", "山谷", "山谷的清晨，雾还没散。", 1_700_000_000_000)
	saveTestArticle(t, store, "story_editor_b", "海边", "海边的正午，浪很大。", 1_700_000_100_000)

	app := &App{}
	list, err := app.ListArticles(5, "清晨")
	if err != nil {
		t.Fatalf("list articles: %v", err)
	}
	if len(list) != 1 || list[0].Key != "story_editor_a" {
		t.Fatalf("expected only the matching article, got %+v", list)
	}
	if !strings.Contains(list[0].Excerpt, "清晨") {
		t.Errorf("expected the excerpt to center on the hit, got %q", list[0].Excerpt)
	}
}

func TestAiArticleListArticlesMatchesTitleAndHonoursLimit(t *testing.T) {
	store := useTempArticleStore(t)
	saveTestArticle(t, store, "story_editor_c", "雪夜归途", "正文甲。", 1_700_000_000_000)
	saveTestArticle(t, store, "story_editor_d", "雪夜归途（二）", "正文乙。", 1_700_000_100_000)
	saveTestArticle(t, store, "story_editor_e", "夏天", "正文丙。", 1_700_000_200_000)

	app := &App{}
	all, err := app.ListArticles(2, "")
	if err != nil {
		t.Fatalf("list articles: %v", err)
	}
	if len(all) != 2 {
		t.Fatalf("expected the limit to apply, got %d", len(all))
	}

	matched, err := app.ListArticles(0, "雪夜归途")
	if err != nil {
		t.Fatalf("list articles: %v", err)
	}
	if len(matched) != 2 {
		t.Fatalf("expected 2 title matches, got %d", len(matched))
	}
}

func TestAiArticleReadArticleReturnsBodyAndAssets(t *testing.T) {
	store := useTempArticleStore(t)
	saveTestArticle(t, store, "story_editor_read", "读我", "# 标题\n\n正文在这里。", 1_700_000_000_000)

	app := &App{}
	detail, err := app.ReadArticle("story_editor_read")
	if err != nil {
		t.Fatalf("read article: %v", err)
	}
	if detail.BodyFormat != "markdown" {
		t.Errorf("expected markdown body, got %q", detail.BodyFormat)
	}
	if !strings.Contains(detail.Body, "正文在这里。") {
		t.Errorf("unexpected body: %q", detail.Body)
	}
	if !strings.HasSuffix(detail.BodyPath, "milkdown.md") {
		t.Errorf("unexpected body path: %q", detail.BodyPath)
	}
	if detail.Key != "story_editor_read" || detail.Kind == "" {
		t.Errorf("unexpected detail meta: %+v", detail.AiArticleSummaryDTO)
	}
}

func TestAiArticleReadArticleRejectsUnknownKey(t *testing.T) {
	useTempArticleStore(t)
	app := &App{}
	if _, err := app.ReadArticle("story_editor_missing"); err == nil {
		t.Fatal("expected an error for a missing article")
	}
	if _, err := app.ReadArticle("   "); err == nil {
		t.Fatal("expected an error for an empty key")
	}
}

func TestAiArticleWordCountCountsHanPerCharacter(t *testing.T) {
	cases := []struct {
		text  string
		count int
	}{
		{"", 0},
		{"你好世界", 4},
		{"hello world", 2},
		{"你好 hello", 3},
		{"line\none", 2},
	}
	for _, testCase := range cases {
		if got := aiArticleWordCount(testCase.text); got != testCase.count {
			t.Errorf("aiArticleWordCount(%q) = %d, want %d", testCase.text, got, testCase.count)
		}
	}
}

func TestAiArticleExcerptWithoutKeywordFallsBackToBodyStart(t *testing.T) {
	excerpt := aiArticleExcerpt("# 标题\n\n第一段\n第二段", "")
	if excerpt != "标题 第一段 第二段" {
		t.Errorf("unexpected excerpt: %q", excerpt)
	}
	if got := aiArticleExcerpt("   ", ""); got != "" {
		t.Errorf("expected an empty excerpt, got %q", got)
	}
	long := strings.Repeat("字", aiArticleExcerptRunes+50)
	if got := []rune(aiArticleExcerpt(long, "")); len(got) != aiArticleExcerptRunes+1 || got[len(got)-1] != '…' {
		t.Errorf("expected a truncated excerpt, got %d runes", len(got))
	}
}

func TestNormalizeAiArticleLimit(t *testing.T) {
	if got := normalizeAiArticleLimit(0); got != aiArticleDefaultLimit {
		t.Errorf("expected the default limit, got %d", got)
	}
	if got := normalizeAiArticleLimit(-5); got != aiArticleDefaultLimit {
		t.Errorf("expected the default limit, got %d", got)
	}
	if got := normalizeAiArticleLimit(aiArticleMaxLimit + 1); got != aiArticleMaxLimit {
		t.Errorf("expected the max limit, got %d", got)
	}
	if got := normalizeAiArticleLimit(3); got != 3 {
		t.Errorf("expected 3, got %d", got)
	}
}

// 摘要与字数必须先摊平 Milkdown 源码，否则模型看到的是 ::media{...} 与实体转义。
func TestCleanArticleTextStripsMilkdownSyntax(t *testing.T) {
	raw := strings.Join([]string{
		":::block-style{align=\"right\"}",
		"# 山谷的清晨",
		"",
		"拼图：::media{kind=\"gallery\" images=\"[{\\\"src\\\":\\\"https://example.com/a.jpg&#x22;}]\"}",
		"",
		"这段&#x22;正文&#x22;里有{笑}。<br />",
		"",
		"滨江大道{font=\"optima\" size=\"14\"}",
		"",
		":::",
		"",
		"***",
		"",
		":text-style[保留我]",
	}, "\n")

	cleaned := cleanArticleText(raw)
	for _, unwanted := range []string{"::media", ":::", "block-style", "kind=", "font=", "size=", "&#x22;", "<br", "***"} {
		if strings.Contains(cleaned, unwanted) {
			t.Errorf("cleanArticleText left %q in %q", unwanted, cleaned)
		}
	}
	for _, wanted := range []string{"山谷的清晨", "[图片组]", "正文", "{笑}", "滨江大道", "保留我"} {
		if !strings.Contains(cleaned, wanted) {
			t.Errorf("cleanArticleText dropped %q from %q", wanted, cleaned)
		}
	}
	if strings.ContainsAny(cleaned, "\n\r") {
		t.Errorf("expected a single line, got %q", cleaned)
	}
	if rawCount, cleanCount := aiArticleWordCount(raw), aiArticleWordCount(cleaned); cleanCount >= rawCount {
		t.Errorf("expected the cleanup to drop words: raw=%d cleaned=%d", rawCount, cleanCount)
	}
}

// 索引项的字数与摘要都用摊平后的文本，正文原文只属于 read_article。
func TestAiArticleListArticlesUsesCleanedText(t *testing.T) {
	store := useTempArticleStore(t)
	body := "# 标题\n\n正文一句。{font=\"optima\" size=\"14\"}\n"
	saveTestArticle(t, store, "story_editor_clean", "带样式的正文", body, 1_700_000_000_000)

	app := &App{}
	list, err := app.ListArticles(0, "")
	if err != nil {
		t.Fatalf("list articles: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("expected 1 article, got %d", len(list))
	}
	if strings.Contains(list[0].Excerpt, "font=") {
		t.Errorf("expected a cleaned excerpt, got %q", list[0].Excerpt)
	}
	// 标题 + 正文一句 = 6 个汉字；样式组里的 font/optima/size/14 不该算进去。
	if list[0].WordCount != 6 {
		t.Errorf("expected 6 words after cleanup, got %d", list[0].WordCount)
	}
	if aiArticleWordCount(body) <= list[0].WordCount {
		t.Errorf("expected the raw body to count more words than the cleaned text")
	}

	detail, err := app.ReadArticle("story_editor_clean")
	if err != nil {
		t.Fatalf("read article: %v", err)
	}
	if !strings.Contains(detail.Body, "font=") {
		t.Errorf("expected the raw body to stay raw, got %q", detail.Body)
	}
}
