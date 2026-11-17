package local_library

import (
	"context"
	"errors"
	"sort"
	"sync"
	"testing"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

// ── 查询路径的进程内替身 ────────────────────────────────────────────────
//
// 索引侧的替身（embedding_index_test.go 的 fakeEmbeddingEngine）只会回「各维相同」
// 的向量，用它断言排序等于断言所有分数相等。查询路径要看的恰恰是「谁排第一」，
// 所以这里另写一个：文本按内容、图像按调用顺序，逐条由测试指定向量——「一句话找图」
// 与「以图搜图」这两条查询路径因此都能直接算出期望名次。

const semanticTestEpsilon = 1e-12

// semanticTestSpecs 是真实插件声明的缩小版：任务前缀与真机一致（非对称检索的
// query 侧是 searchQuery，索引侧是 document），其余取 fakeEmbeddingSpecs 的档位，
// 这样派生的向量空间与索引侧完全同形。
func semanticTestSpecs() storage_plugins.EmbeddingModelSpecs {
	specs := fakeEmbeddingSpecs()
	specs.Prompts = []string{"searchQuery", "document"}
	return specs
}

// semanticTestEngine 按 request.Text 回测试指定的向量；没准备就报错，让「插件被问了
// 一段没准备过的文本」显式失败而不是悄悄回一个默认向量。
type semanticTestEngine struct {
	specs storage_plugins.EmbeddingModelSpecs
	texts map[string][]float32

	mu        sync.Mutex
	textCalls int
	lastText  string
	lastDim   int
	lastTask  string

	// 图像侧按调用顺序发：插件只拿得到像素与档位，拿不到 asset id，所以「哪张图编出
	// 哪个向量」只能由调用顺序表达。以图搜图的查询侧也只编这一次。
	imageVectors  [][]float32
	imageCalls    int
	lastImageDim  int
	lastImageGrid int
}

func (e *semanticTestEngine) Text(_ context.Context, request storage_plugins.EmbeddingTextRequest) (storage_plugins.EmbeddingVector, error) {
	e.mu.Lock()
	e.textCalls++
	e.lastText = request.Text
	e.lastDim = request.Dim
	e.lastTask = request.Prompt
	e.mu.Unlock()
	vector, ok := e.texts[request.Text]
	if !ok {
		return storage_plugins.EmbeddingVector{}, errors.New("替身没有为这段文本准备向量")
	}
	// Norm 报 1：向量本来就是单位向量，宿主侧还会再归一化一次，两者一致。
	return storage_plugins.EmbeddingVector{Embedding: vector, Norm: 1, Dim: len(vector)}, nil
}

func (e *semanticTestEngine) Image(_ context.Context, request storage_plugins.EmbeddingImageRequest) (storage_plugins.EmbeddingVector, error) {
	e.mu.Lock()
	index := e.imageCalls
	e.imageCalls++
	e.lastImageDim = request.Dim
	e.lastImageGrid = request.Grid
	var vector []float32
	if index < len(e.imageVectors) {
		vector = e.imageVectors[index]
	}
	e.mu.Unlock()
	if vector == nil {
		// 没准备就报错，理由同 Text：「以图搜图偷偷拿了个默认向量去比」必须显式失败。
		return storage_plugins.EmbeddingVector{}, errors.New("替身没有为这次 embedding.image 准备向量")
	}
	return storage_plugins.EmbeddingVector{Embedding: vector, Norm: 1, Dim: len(vector)}, nil
}

func (e *semanticTestEngine) Health(_ context.Context) (storage_plugins.EmbeddingHealth, error) {
	return storage_plugins.EmbeddingHealth{Ready: true, Protocol: 1}, nil
}

func (e *semanticTestEngine) ModelSpecs() storage_plugins.EmbeddingModelSpecs { return e.specs }
func (e *semanticTestEngine) Close() error                                    { return nil }

func (e *semanticTestEngine) calls() (textCalls, lastDim int, lastText, lastTask string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.textCalls, e.lastDim, e.lastText, e.lastTask
}

func (e *semanticTestEngine) imageCall() (imageCalls, lastImageDim, lastImageGrid int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.imageCalls, e.lastImageDim, e.lastImageGrid
}

// semanticTestClient 把替身接成一个查询路径能用的客户端（与生产同一套懒启动/串行/
// 错误码翻译代码，只是没有子进程）。
func semanticTestClient(t *testing.T, engine *semanticTestEngine) *embeddingInferenceClient {
	t.Helper()
	client := newEmbeddingInferenceClient(func(context.Context) (EmbeddingInferenceEngine, func(), error) {
		return engine, func() {}, nil
	})
	client.timeout = 200 * time.Millisecond
	t.Cleanup(client.close)
	return client
}

// semanticSearchHarness 是「已建库 + 替身就位 + 空间键已算好」的一包。
type semanticSearchHarness struct {
	manager      *Manager
	session      *librarySession
	engine       *semanticTestEngine
	modelID      string
	modelVersion string
}

// semanticTestHarness 建库、按 texts 准备替身。默认不写任何向量：需要向量的测试自己
// 调 seedVector——「库里还没建过向量」是一个必须能压出来的起点，不该被脚手架藏起来。
func semanticTestHarness(t *testing.T, texts map[string][]float32) *semanticSearchHarness {
	t.Helper()
	manager, session := newIndexedTestLibrary(t, nil)
	specs := semanticTestSpecs()
	target, err := embeddingIndexTargetFrom(specs, EmbeddingIndexScope{})
	if err != nil {
		t.Fatalf("derive default space: %v", err)
	}
	engine := &semanticTestEngine{specs: specs, texts: texts}
	manager.embeddingInference = semanticTestClient(t, engine)
	return &semanticSearchHarness{
		manager: manager, session: session, engine: engine,
		modelID: target.ModelID, modelVersion: target.ModelVersion,
	}
}

// seed 写一张真实 JPEG 并返回它的 id。
func (h *semanticSearchHarness) seed(t *testing.T, name string) AssetID {
	t.Helper()
	id, _ := seedLibraryImage(t, h.session, name, 32, 32)
	return id
}

// seedVector 按当前默认空间写一条向量，形状与索引侧写入的完全一致（归一化后的
// float32 小端）。
func (h *semanticSearchHarness) seedVector(t *testing.T, id AssetID, vector []float32) {
	t.Helper()
	h.seedVectorIn(t, h.modelID, h.modelVersion, id, vector)
}

func (h *semanticSearchHarness) seedVectorIn(t *testing.T, modelID, modelVersion string, id AssetID, vector []float32) {
	t.Helper()
	if err := h.session.store.upsertAssetEmbedding(h.session.ctx, assetEmbeddingRecord{
		AssetID: id, ModelID: modelID, ModelVersion: modelVersion,
		Dim: len(vector), Embedding: encodeEmbedding(vector), CreatedAt: embeddingIndexNow(),
	}); err != nil {
		t.Fatalf("seed vector for %s: %v", id, err)
	}
}

// seedImageVector 准备「查询图被现编出来」的那个向量。以图搜图的查询侧一次只编这一张
// 图，所以顺序队列就够了——插件拿不到 asset id，只能按调用顺序对齐。
func (h *semanticSearchHarness) seedImageVector(t *testing.T, vector []float32) {
	t.Helper()
	h.engine.mu.Lock()
	defer h.engine.mu.Unlock()
	h.engine.imageVectors = append(h.engine.imageVectors, vector)
}

// unitAxis 是第 index 根坐标轴上的单位向量。正交的向量两两点积为 0，测试因此可以直接
// 算出期望排名，而不必把「插件上报了什么」当成前提。
func unitAxis(dim, index int) []float32 {
	vector := make([]float32, dim)
	vector[index] = 1
	return vector
}

// idsAscending 按 id 升序排一份期望名次：融合与语义通道的并列兜底都是这条规则。
func idsAscending(ids ...AssetID) []AssetID {
	sorted := append([]AssetID(nil), ids...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	return sorted
}

func pageIDs(page AssetPage) []AssetID {
	ids := make([]AssetID, 0, len(page.Items))
	for _, item := range page.Items {
		ids = append(ids, item.ID)
	}
	return ids
}

func assertIDs(t *testing.T, got, want []AssetID, label string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: got %v, want %v", label, got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("%s: got %v, want %v", label, got, want)
		}
	}
}

func appErrorCode(t *testing.T, err error) ErrorCode {
	t.Helper()
	var appErr *AppError
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *AppError, got %v", err)
	}
	return appErr.Code
}

// ── 向量空间的对齐 ────────────────────────────────────────────────────

// 查询侧与索引侧必须派生出一模一样的 (model_id, model_version, dim)。这条断言把派生
// 串钉死：模态段 img/txt 是最容易漏掉的，漏了会让图像与文本向量写进同一行。
func TestEmbeddingSearchSpaceDerivesLikeTheIndexer(t *testing.T) {
	specs := semanticTestSpecs()
	image, err := embeddingIndexTargetFrom(specs, EmbeddingIndexScope{})
	if err != nil {
		t.Fatalf("derive image space: %v", err)
	}
	if image.ModelID != "emulsion-embedding" {
		t.Fatalf("image model id: got %q", image.ModelID)
	}
	if image.ModelVersion != "2025aug+gemma-2+d256+g50+img" {
		t.Fatalf("image model version: got %q", image.ModelVersion)
	}
	text, err := embeddingIndexTargetFrom(specs, EmbeddingIndexScope{TextOnly: true})
	if err != nil {
		t.Fatalf("derive text space: %v", err)
	}
	if text.ModelVersion != "2025aug+gemma-2+d256+txt" {
		t.Fatalf("text model version: got %q", text.ModelVersion)
	}
	// 派生串的读者只有查询路径一个：解析必须与生产者互逆。
	if grid, textOnly := embeddingSearchSpaceShape(image.ModelVersion); grid != 50 || textOnly {
		t.Fatalf("image shape: got grid=%d textOnly=%v", grid, textOnly)
	}
	if grid, textOnly := embeddingSearchSpaceShape(text.ModelVersion); grid != 0 || !textOnly {
		t.Fatalf("text shape: got grid=%d textOnly=%v", grid, textOnly)
	}
	if _, textOnly := embeddingSearchSpaceShape("garbage"); textOnly {
		t.Fatal("unparsable model version must not claim to be a text space")
	}
}

// 库里只有一个空间时选它；并存多个档位时优先插件声明的默认档。多个候选必须确定性收敛，
// 否则同一句话两次搜出来的顺序可能不同。
func TestEmbeddingSearchSelectSpacePrefersImageAndDefaultTier(t *testing.T) {
	specs := semanticTestSpecs()
	spaces := []embeddingSearchSpace{
		{ModelID: "emulsion-embedding", ModelVersion: "2025aug+gemma-2+d256+g26+img", Dim: 256, Grid: 26, Rows: 900},
		{ModelID: "emulsion-embedding", ModelVersion: "2025aug+gemma-2+d256+g50+img", Dim: 256, Grid: 50, Rows: 10},
		{ModelID: "emulsion-embedding", ModelVersion: "2025aug+gemma-2+d256+txt", Dim: 256, TextOnly: true, Rows: 5000},
	}
	space, err := embeddingSearchSelectSpace(specs, spaces, &SemanticQuery{Text: "cat"}, false)
	if err != nil {
		t.Fatalf("select space: %v", err)
	}
	if space.ModelVersion != "2025aug+gemma-2+d256+g50+img" {
		t.Fatalf("image space should win over the text space and over a bigger grid tier: got %q", space.ModelVersion)
	}
	// 只剩文本空间时退到它：比直接降级成纯关键词更接近用户想要的检索。
	text, err := embeddingSearchSelectSpace(specs, spaces[2:], &SemanticQuery{Text: "cat"}, false)
	if err != nil {
		t.Fatalf("select text-only space: %v", err)
	}
	if !text.TextOnly {
		t.Fatalf("expected the text space, got %q", text.ModelVersion)
	}
	// 显式钉住另一个空间时不被默认档抢走。
	pinned, err := embeddingSearchSelectSpace(specs, spaces, &SemanticQuery{Text: "cat", ModelVersion: "2025aug+gemma-2+d256+g26+img"}, false)
	if err != nil {
		t.Fatalf("select pinned space: %v", err)
	}
	if pinned.Grid != 26 {
		t.Fatalf("pinned space ignored: got %q", pinned.ModelVersion)
	}
	// 请求了一个库里不存在的空间是可降级错误：调用方回落关键词，而不是把搜索框弄坏。
	if _, err := embeddingSearchSelectSpace(specs, nil, &SemanticQuery{Text: "cat"}, false); appErrorCode(t, err) != ErrSemanticUnavailable {
		t.Fatalf("empty library should be SEMANTIC_UNAVAILABLE, got %v", err)
	}
	if _, err := embeddingSearchSelectSpace(specs, spaces, &SemanticQuery{Text: "cat", ModelVersion: "nope"}, false); appErrorCode(t, err) != ErrSemanticUnavailable {
		t.Fatalf("unknown space should be SEMANTIC_UNAVAILABLE, got %v", err)
	}
	// 以图搜图没有「退到文本空间」这条退路：图像向量与文本向量互比不报错，只会给出
	// 一堆看似合理的错结果，所以这里必须是硬失败。
	if _, err := embeddingSearchSelectSpace(specs, spaces[2:], &SemanticQuery{AssetID: "a1"}, true); appErrorCode(t, err) != ErrSemanticUnavailable {
		t.Fatalf("image query must not fall back to a text space, got %v", err)
	}
	// 图像空间存在时，以图搜图照常选中它。
	imageOnly, err := embeddingSearchSelectSpace(specs, spaces, &SemanticQuery{AssetID: "a1"}, true)
	if err != nil {
		t.Fatalf("image query should pick the image space: %v", err)
	}
	if imageOnly.TextOnly {
		t.Fatalf("image query picked a text space: got %q", imageOnly.ModelVersion)
	}
}

// ── 语义排序 ──────────────────────────────────────────────────────────

// 一句话找图：查询向量与库内向量在同一空间里算余弦，'cat' 必须把猫排第一。
// 顺带钉住「query 侧用的是 searchQuery 前缀、维度用的是库内维度」。
func TestSearchAssetsSemanticRanksByCosine(t *testing.T) {
	harness := semanticTestHarness(t, map[string][]float32{"cat": unitAxis(fakeEmbeddingDefaultDim, 0)})
	catID := harness.seed(t, "cat.jpg")
	dogID := harness.seed(t, "dog.jpg")
	beachID := harness.seed(t, "beach.jpg")
	harness.seedVector(t, catID, unitAxis(fakeEmbeddingDefaultDim, 0))
	harness.seedVector(t, dogID, unitAxis(fakeEmbeddingDefaultDim, 1))
	harness.seedVector(t, beachID, unitAxis(fakeEmbeddingDefaultDim, 2))

	page, err := harness.manager.ListAssets(AssetQuery{Semantic: &SemanticQuery{Text: "cat"}})
	if err != nil {
		t.Fatalf("semantic search: %v", err)
	}
	// 猫得分 1；狗与沙滩都与查询正交（0 分），并列按 id 升序兜底。
	want := append([]AssetID{catID}, idsAscending(dogID, beachID)...)
	assertIDs(t, pageIDs(page), want, "cosine ranking")
	if page.Total != 3 {
		t.Fatalf("total: got %d, want 3", page.Total)
	}
	textCalls, dim, text, task := harness.engine.calls()
	if textCalls != 1 || text != "cat" {
		t.Fatalf("expected exactly one text call for %q, got %d (%q)", "cat", textCalls, text)
	}
	if task != embeddingSearchPrompt {
		t.Fatalf("query side prompt: got %q, want %q", task, embeddingSearchPrompt)
	}
	if dim != 256 {
		t.Fatalf("query dim: got %d, want the library dim 256", dim)
	}
}

// 维度不符必须显式报错而不是算出一个分数：768 维的查询打 256 维的库会得到「看起来
// 完全合理」的相似度，那是最坏的一种错。断言连插件都没被问过。
func TestSearchAssetsSemanticRejectsDimensionMismatchWithoutScoring(t *testing.T) {
	harness := semanticTestHarness(t, map[string][]float32{"cat": unitAxis(256, 0)})
	catID := harness.seed(t, "cat.jpg")
	// 库里躺着一个 128 维的空间（曾经用 d128 建过库）。
	specs := semanticTestSpecs()
	other, err := embeddingIndexTargetFrom(specs, EmbeddingIndexScope{Dim: 128})
	if err != nil {
		t.Fatalf("derive 128d space: %v", err)
	}
	harness.seedVectorIn(t, other.ModelID, other.ModelVersion, catID, unitAxis(128, 0))

	query := AssetQuery{Semantic: &SemanticQuery{Text: "cat", Dim: 256}}
	_, err = harness.manager.ListAssets(query)
	if err == nil {
		t.Fatal("a dimension mismatch must not produce a score")
	}
	if code := appErrorCode(t, err); code != ErrInvalidScope {
		t.Fatalf("got %s, want %s", code, ErrInvalidScope)
	}
	// 这不是可降级错误：调用方明确要了另一个空间的语义，静默回落只会把 bug 藏起来。
	if embeddingSearchDegradable(err) {
		t.Fatal("dimension mismatch must not be treated as degradable")
	}
	if textCalls, _, _, _ := harness.engine.calls(); textCalls != 0 {
		t.Fatalf("the plugin must not be asked to encode anything, got %d call(s)", textCalls)
	}
}

// ── 以图搜图 ──────────────────────────────────────────────────────────

// 右键一张照片「以图搜索」：查询向量由这张图自己现编（与索引侧同一条预处理、同一次
// image 调用），在图像空间里做最近邻。查询图自己必须被剔除——它与自己的余弦恒为 1，
// 留在结果里就是把用户右键的那张照片当成「最像的一张」还给他，其余名次还整体后推一位。
func TestSearchAssetsSemanticByImageSkipsTheQueryImageItself(t *testing.T) {
	harness := semanticTestHarness(t, nil)
	catID := harness.seed(t, "cat.jpg")
	dogID := harness.seed(t, "dog.jpg")
	beachID := harness.seed(t, "beach.jpg")
	// 查询图编成第 0 根轴；库里的猫与它同向（1 分），狗与沙滩都与它正交（0 分）。
	harness.seedImageVector(t, unitAxis(fakeEmbeddingDefaultDim, 0))
	harness.seedVector(t, catID, unitAxis(fakeEmbeddingDefaultDim, 0))
	harness.seedVector(t, dogID, unitAxis(fakeEmbeddingDefaultDim, 1))
	harness.seedVector(t, beachID, unitAxis(fakeEmbeddingDefaultDim, 2))

	page, err := harness.manager.ListAssets(AssetQuery{Semantic: &SemanticQuery{AssetID: string(catID)}})
	if err != nil {
		t.Fatalf("image search: %v", err)
	}
	for _, id := range pageIDs(page) {
		if id == catID {
			t.Fatal("查询图自己不能出现在结果里：那是回声，不是搜索")
		}
	}
	// 猫被剔除后，两个 0 分者并列，按 id 升序兜底。
	assertIDs(t, pageIDs(page), idsAscending(dogID, beachID), "image neighbours")
	if page.Total != 2 {
		t.Fatalf("total: got %d, want 2", page.Total)
	}
	imageCalls, dim, grid := harness.engine.imageCall()
	if imageCalls != 1 {
		t.Fatalf("expected exactly one image call, got %d", imageCalls)
	}
	// 图像查询必须与索引侧同维同档：换档就是另一个空间，比出来的分数没有意义。
	if dim != fakeEmbeddingDefaultDim || grid != 50 {
		t.Fatalf("query image encoded at dim=%d grid=%d, want %d/50", dim, grid, fakeEmbeddingDefaultDim)
	}
	// 也不该顺手编一句话：以图搜图没有文本侧。
	if textCalls, _, _, _ := harness.engine.calls(); textCalls != 0 {
		t.Fatalf("image search must not encode text, got %d call(s)", textCalls)
	}
	// 严格入口给出同一份名次（列表页与严格入口共用这条主干）。查询向量不缓存——「现编
	// 一张图」的代价与索引侧编同一张图相同，所以第二次查询要再准备一次。
	harness.seedImageVector(t, unitAxis(fakeEmbeddingDefaultDim, 0))
	strict, err := harness.manager.SearchAssetsSemantic(context.Background(), AssetQuery{Semantic: &SemanticQuery{AssetID: string(catID)}})
	if err != nil {
		t.Fatalf("strict image search: %v", err)
	}
	assertIDs(t, pageIDs(strict), idsAscending(dogID, beachID), "strict entry image neighbours")
}

// 以图搜图没有「关键词版本」可以回落：摘掉 Semantic 之后剩下的是一条不带 search 的
// 全库列表，用户看到的是「搜出来一整库」这种看似成功、实则无关的结果。所以查询图编不
// 出来时（插件不可用 / 这张图读不了）必须把原因报出来，而不是静默给一库结果。
func TestImageSearchDoesNotFallBackToKeyword(t *testing.T) {
	harness := semanticTestHarness(t, nil)
	catID := harness.seed(t, "cat.jpg")
	neighbourID := harness.seed(t, "dog.jpg")
	// 图像空间得先存在，否则错误会退化成「还没有可比的空间」，测不到这条规则。
	harness.seedVector(t, neighbourID, unitAxis(fakeEmbeddingDefaultDim, 1))

	query := AssetQuery{Search: "cat", Semantic: &SemanticQuery{AssetID: string(catID)}}
	page, err := harness.manager.ListAssets(query)
	if err == nil {
		t.Fatalf("以图搜图不能回落成关键词，却拿到了 %v", pageIDs(page))
	}
	// 这个错本身是可降级的（插件侧报的），唯独图像查询不允许降级：判据在 listAssetsSemantic。
	if !embeddingSearchDegradable(err) {
		t.Fatalf("expected a degradable plugin error, got %v", err)
	}
	if code := EmbeddingInferenceErrorCode(err); code == "" {
		t.Fatalf("expected a plugin error code, got %v", err)
	}
	if len(page.Items) != 0 {
		t.Fatalf("a failed image search must not return items, got %v", pageIDs(page))
	}
	if _, err := harness.manager.SearchAssetsSemantic(context.Background(), query); err == nil {
		t.Fatal("strict entry must report the same failure")
	}
}

// 查询图不在库里是调用方给错了 id：报 ASSET_NOT_FOUND，而且连插件都不该被问一次。
func TestImageSearchRejectsAnUnknownQueryImage(t *testing.T) {
	harness := semanticTestHarness(t, nil)
	neighbourID := harness.seed(t, "dog.jpg")
	harness.seedVector(t, neighbourID, unitAxis(fakeEmbeddingDefaultDim, 1))

	_, err := harness.manager.ListAssets(AssetQuery{Semantic: &SemanticQuery{AssetID: "does-not-exist"}})
	if code := appErrorCode(t, err); code != ErrAssetNotFound {
		t.Fatalf("got %s, want %s", code, ErrAssetNotFound)
	}
	if imageCalls, _, _ := harness.engine.imageCall(); imageCalls != 0 {
		t.Fatalf("the plugin must not be asked to encode anything, got %d call(s)", imageCalls)
	}
}

// ── 降级 ──────────────────────────────────────────────────────────────

// 库里还没有任何向量是很常见的起点（装了插件但没建向量）。这时的正确行为是「像以前
// 一样按关键词搜」，而不是报错或搜出空列表。
func TestSemanticSearchFallsBackToKeywordWhenNoVectors(t *testing.T) {
	harness := semanticTestHarness(t, map[string][]float32{"cat": unitAxis(256, 0)})
	harness.seed(t, "cat.jpg")
	harness.seed(t, "dog.jpg")

	query := AssetQuery{Search: "cat", Semantic: &SemanticQuery{Text: "cat"}}
	page, err := harness.manager.ListAssets(query)
	if err != nil {
		t.Fatalf("semantic search must degrade, got %v", err)
	}
	assertIDs(t, pageIDs(page), []AssetID{pageIDFor(t, harness, "cat.jpg")}, "keyword fallback")
	if page.Total != 1 {
		t.Fatalf("total: got %d, want 1", page.Total)
	}

	// 严格入口把同一个局面报成可判定错误：调用方据此决定要不要回落。
	_, err = harness.manager.SearchAssetsSemantic(context.Background(), query)
	if err == nil || appErrorCode(t, err) != ErrSemanticUnavailable {
		t.Fatalf("strict entrypoint: got %v, want %s", err, ErrSemanticUnavailable)
	}
	if !embeddingSearchDegradable(err) {
		t.Fatal("a missing vector space must be degradable")
	}
}

// 用户把本地模型从 q4 换到 fp32（或 int8）后，库里旧空间的派生串里 variant 段变了，但
// model_id 没变——引擎还是同一个。这时的正确行为是「按关键词搜 + 严格入口给出可判定
// 原因」，而不是让列表页抛 INVALID_SCOPE 把搜索框弄坏：换精度档是设置里的正常操作，
// 不是调用方查错了。
func TestSemanticSearchDegradesWhenThePrecisionVariantChanged(t *testing.T) {
	harness := semanticTestHarness(t, map[string][]float32{"cat": unitAxis(fakeEmbeddingDefaultDim, 0)})
	catID := harness.seed(t, "cat.jpg")
	harness.seed(t, "dog.jpg")

	// 库里那份向量是上一个档位建的：只写旧空间，当前空间一行都没有。
	stale := semanticTestSpecs()
	stale.Variant = "gemma-2-fp32"
	staleTarget, err := embeddingIndexTargetFrom(stale, EmbeddingIndexScope{})
	if err != nil {
		t.Fatalf("derive stale space: %v", err)
	}
	if staleTarget.ModelID != harness.modelID {
		t.Fatalf("换档不该改 model_id：got %q, want %q", staleTarget.ModelID, harness.modelID)
	}
	if staleTarget.ModelVersion == harness.modelVersion {
		t.Fatalf("换档必须改 model_version，否则这条测试压的不是换档：%q", staleTarget.ModelVersion)
	}
	harness.seedVectorIn(t, staleTarget.ModelID, staleTarget.ModelVersion, catID, unitAxis(fakeEmbeddingDefaultDim, 0))

	query := AssetQuery{Search: "cat", Semantic: &SemanticQuery{Text: "cat"}}
	page, err := harness.manager.ListAssets(query)
	if err != nil {
		t.Fatalf("换档后的语义检索必须降级为关键词，got %v", err)
	}
	assertIDs(t, pageIDs(page), []AssetID{catID}, "keyword fallback after variant switch")

	// 严格入口把同一个局面报成可判定错误，调用方据此提示「请重新构建索引」。
	_, err = harness.manager.SearchAssetsSemantic(context.Background(), query)
	if err == nil || appErrorCode(t, err) != ErrSemanticUnavailable {
		t.Fatalf("strict entrypoint: got %v, want %s", err, ErrSemanticUnavailable)
	}
	if !embeddingSearchDegradable(err) {
		t.Fatal("a precision-variant switch must be degradable")
	}
}

// provider 压根没注入（插件没装/没启用）是一个插件侧错误码，同样是可降级的。
func TestSemanticSearchFallsBackWhenInferenceUnavailable(t *testing.T) {
	manager, session := newIndexedTestLibrary(t, nil)
	seedLibraryImage(t, session, "cat.jpg", 32, 32)

	query := AssetQuery{Search: "cat", Semantic: &SemanticQuery{Text: "cat"}}
	page, err := manager.ListAssets(query)
	if err != nil {
		t.Fatalf("semantic search must degrade, got %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("keyword fallback returned %d item(s), want 1", len(page.Items))
	}
	_, err = manager.SearchAssetsSemantic(context.Background(), query)
	if code := EmbeddingInferenceErrorCode(err); code != EmbeddingInferenceCodeUnavailable {
		t.Fatalf("strict entrypoint: got code %q (err %v), want %q", code, err, EmbeddingInferenceCodeUnavailable)
	}
	if !embeddingSearchDegradable(err) {
		t.Fatal("an unavailable runtime must be degradable")
	}
}

// ── 融合 ──────────────────────────────────────────────────────────────

// RRF 的具体数值就是这条路径的排序定义，必须钉住：score = Σ 1/(60 + rank)。
func TestEmbeddingSearchFuseUsesReciprocalRankFusion(t *testing.T) {
	keyword := []AssetID{"a", "b", "c"}
	semantic := []AssetID{"b"}
	order, scores := embeddingSearchFuse(keyword, semantic)
	// b 两条通道都上榜（关键词第 2、语义第 1），因此超过只在关键词排第 1 的 a。
	assertIDs(t, order, []AssetID{"b", "a", "c"}, "fusion order")
	expectations := map[AssetID]float64{
		"a": 1.0 / (embeddingSearchRRFConstant + 1),
		"b": 1.0/(embeddingSearchRRFConstant+2) + 1.0/(embeddingSearchRRFConstant+1),
		"c": 1.0 / (embeddingSearchRRFConstant + 3),
	}
	for id, want := range expectations {
		if delta := scores[id] - want; delta > semanticTestEpsilon || delta < -semanticTestEpsilon {
			t.Fatalf("score(%s): got %v, want %v", id, scores[id], want)
		}
	}
	// 幂等：同一份输入两次必须给出同一个顺序。
	again, _ := embeddingSearchFuse(keyword, semantic)
	assertIDs(t, again, order, "fusion determinism")
	// 并列按 id 升序兜底，不依赖 map 迭代顺序。
	tied, _ := embeddingSearchFuse([]AssetID{"z"}, []AssetID{"a"})
	assertIDs(t, tied, []AssetID{"a", "z"}, "tie break by asset id")
}

// 端到端：关键词命中与语义命中合并后顺序可复现，且两边都真正参与了排序 ——
// 同时命中两条通道的图排在只命中一条的前面。
func TestSemanticSearchFusesKeywordAndSemanticRanks(t *testing.T) {
	harness := semanticTestHarness(t, map[string][]float32{"beach": unitAxis(256, 2)})
	catID := harness.seed(t, "cat.jpg")
	dogID := harness.seed(t, "dog.jpg")
	beachID := harness.seed(t, "beach.jpg")
	harness.seedVector(t, catID, unitAxis(256, 0))
	harness.seedVector(t, dogID, unitAxis(256, 1))
	harness.seedVector(t, beachID, unitAxis(256, 2))

	query := AssetQuery{Search: "cat", Semantic: &SemanticQuery{Text: "beach"}}
	first, err := harness.manager.ListAssets(query)
	if err != nil {
		t.Fatalf("hybrid search: %v", err)
	}
	second, err := harness.manager.ListAssets(query)
	if err != nil {
		t.Fatalf("hybrid search (repeat): %v", err)
	}
	if len(first.Items) != 3 {
		t.Fatalf("hybrid search returned %d item(s), want 3", len(first.Items))
	}
	// cat 被关键词（"cat.jpg"）与语义同时命中，因此压过只在语义通道排第一的 beach；
	// dog 只在语义通道垫底。语义通道内部的并列（dog 与 cat 都是 0 分）按 id 升序。
	assertIDs(t, pageIDs(first), append([]AssetID{catID, beachID}, dogID), "hybrid order")
	assertIDs(t, pageIDs(second), pageIDs(first), "hybrid determinism")
	if first.Total != 3 {
		t.Fatalf("total: got %d, want 3", first.Total)
	}
}

// ── 既有筛选与分页 ────────────────────────────────────────────────────

// 语义只在「既有筛选条件选出的候选集」内重排：按文件夹筛过之后，语义分再高的库外资源
// 也不能挤进来。分页语义与列表页一致（Total 是融合结果的大小，还有更多 = 游标非空）。
func TestSemanticSearchRespectsFiltersAndPagination(t *testing.T) {
	harness := semanticTestHarness(t, map[string][]float32{"cat": unitAxis(256, 0)})
	catID := harness.seed(t, "a/cat.jpg")
	dogID := harness.seed(t, "a/dog.jpg")
	beachID := harness.seed(t, "b/beach.jpg")
	harness.seedVector(t, catID, unitAxis(256, 0))
	harness.seedVector(t, dogID, unitAxis(256, 1))
	harness.seedVector(t, beachID, unitAxis(256, 2))

	// 不筛：语义排名是 cat, dog, beach（同分并列按 id 升序）。
	all, err := harness.manager.ListAssets(AssetQuery{Semantic: &SemanticQuery{Text: "cat"}})
	if err != nil {
		t.Fatalf("unfiltered semantic search: %v", err)
	}
	want := append([]AssetID{catID}, idsAscending(dogID, beachID)...)
	assertIDs(t, pageIDs(all), want, "unfiltered order")

	// 只搜文件夹 a：库外的 beach 不进候选集。
	folderQuery := AssetQuery{Folder: "a", Semantic: &SemanticQuery{Text: "cat"}}
	folder, err := harness.manager.ListAssets(folderQuery)
	if err != nil {
		t.Fatalf("folder-filtered semantic search: %v", err)
	}
	assertIDs(t, pageIDs(folder), []AssetID{catID, dogID}, "folder-filtered order")
	if folder.Total != 2 {
		t.Fatalf("folder-scoped total: got %d, want 2", folder.Total)
	}

	// 分页：一页一张，第二页靠融合分数游标续上，且不再有下一页。
	folderQuery.Limit = 1
	firstPage, err := harness.manager.ListAssets(folderQuery)
	if err != nil {
		t.Fatalf("first page: %v", err)
	}
	assertIDs(t, pageIDs(firstPage), []AssetID{catID}, "first page")
	if firstPage.Total != 2 || firstPage.NextCursor == "" {
		t.Fatalf("first page: total=%d cursor=%q", firstPage.Total, firstPage.NextCursor)
	}
	folderQuery.Cursor = firstPage.NextCursor
	secondPage, err := harness.manager.ListAssets(folderQuery)
	if err != nil {
		t.Fatalf("second page: %v", err)
	}
	assertIDs(t, pageIDs(secondPage), []AssetID{dogID}, "second page")
	if secondPage.Total != 2 || secondPage.NextCursor != "" {
		t.Fatalf("second page: total=%d cursor=%q", secondPage.Total, secondPage.NextCursor)
	}

	// 纯关键词检索完全不受影响：没有 Semantic 时连插件都不会被碰。
	keywordOnly, err := harness.manager.ListAssets(AssetQuery{Search: "beach"})
	if err != nil {
		t.Fatalf("keyword-only search: %v", err)
	}
	assertIDs(t, pageIDs(keywordOnly), []AssetID{beachID}, "keyword-only search")
	// 每次语义查询各自编一次查询向量（这一层是无状态的，翻页也重新编）；纯关键词那次不碰插件。
	if textCalls, _, _, _ := harness.engine.calls(); textCalls != 4 {
		t.Fatalf("text calls: got %d, want 4", textCalls)
	}
}

// pageIDFor 按文件名找回种子资源的 id，让断言读起来是「这张图」而不是一串 uuid。
func pageIDFor(t *testing.T, harness *semanticSearchHarness, name string) AssetID {
	t.Helper()
	var id AssetID
	if err := harness.session.store.db.QueryRowContext(harness.session.ctx,
		`SELECT id FROM assets WHERE relative_path=?`, name).Scan(&id); err != nil {
		t.Fatalf("lookup %s: %v", name, err)
	}
	return id
}
