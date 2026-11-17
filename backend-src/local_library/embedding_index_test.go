package local_library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

// ── 替身 ──────────────────────────────────────────────

// embeddingInferenceFakeLog 让替身把收到的请求逐行追加到文件里。替身在进程内运行，
// 这个 NDJSON 文件是「文本路径到底有没有碰图像」唯一能直接断言的证据。
const embeddingInferenceFakeLog = "MO_GALLERY_EMBEDDING_INFERENCE_FAKE_LOG"

const (
	fakeEmbeddingEngineName    = "emulsion-embedding"
	fakeEmbeddingEngineVersion = "0.1.0"
	fakeEmbeddingRevision      = "2025aug"
	fakeEmbeddingVariant       = "gemma-2"
	fakeEmbeddingNative        = 768
	fakeEmbeddingDefaultDim    = 256
	fakeEmbeddingDefaultGrid   = 50
	fakeEmbeddingMinGrid       = 26

	// embeddingIndexTestImageSize 是种子照片的边长：≤ embeddingAnalysisMaxEdge，
	// 所以复用 face_image.go 那条管线时不会被缩小。256×256 解码也够快。
	embeddingIndexTestImageSize = 256
)

// fakeEmbeddingSpecs 是替身声明的「请求菜单」。宿主所有默认值/下限都从这里读，所以
// 一个声明就能覆盖默认维度、可选维度、网格下限与任务前缀。
func fakeEmbeddingSpecs() storage_plugins.EmbeddingModelSpecs {
	return storage_plugins.EmbeddingModelSpecs{
		Protocol: 1,
		Engine:   storage_plugins.EmbeddingEngine{Name: fakeEmbeddingEngineName, Version: fakeEmbeddingEngineVersion},
		Revision: fakeEmbeddingRevision,
		Variant:  fakeEmbeddingVariant,
		Dims: storage_plugins.EmbeddingDims{
			Native:  fakeEmbeddingNative,
			Default: fakeEmbeddingDefaultDim,
			Choices: []int{128, 256, 512, 768},
		},
		Grid:    storage_plugins.EmbeddingGrid{Default: fakeEmbeddingDefaultGrid, Min: fakeEmbeddingMinGrid},
		Prompts: []string{"document", "query"},
		License: storage_plugins.EmbeddingLicense{License: "Apache-2.0"},
		Models: []storage_plugins.EmbeddingModelSpec{
			{
				ID: "embeddinggemma", Kind: "embedding", File: "model_q4.onnx",
				SizeBytes: 316 << 20, SHA256: strings.Repeat("a", 64), License: "Apache-2.0",
			},
		},
	}
}

// fakeEmbeddingEngine 是一个可以按模式坏掉的引擎。
//
//	mode == ""        正常：文本回 0.25、图像回 1.0 的 768 维向量（都不为零，能过零向量门）。
//	mode == "die"     不带插件码地失败（等价于进程没了），翻译层算 INFERENCE_UNAVAILABLE。
//	mode == "decode"  回 DECODE_FAILED：这是这张图自己的错，不该给整轮记致命。
//	mode == "silent"  收下不回，直到调用方取消。
//
// failImageAt 是「第几张图（1 起）以 DECODE_FAILED 失败」，用来验证「单张失败不中断」。
// 向量一律回原生 768 维：这样请求 256 维时走的就是生产路径上的 MRL 截断 + 再归一化。
type fakeEmbeddingEngine struct {
	mode        string
	failImageAt int

	mu         sync.Mutex
	closed     bool
	imageCalls int
	textCalls  int
}

func (e *fakeEmbeddingEngine) fail(ctx context.Context, method string, imageIndex int) error {
	switch e.mode {
	case "silent":
		<-ctx.Done()
		return ctx.Err()
	case "die":
		// 不带插件码：翻译层会把它算成 INFERENCE_UNAVAILABLE，流水线据此中止整轮。
		return errors.New("embedding 推理插件已退出")
	case "decode":
		return storage_plugins.PluginFailureError(method, EmbeddingInferenceCodeDecodeFailed, "无法解码这张图")
	}
	if e.failImageAt != 0 && imageIndex == e.failImageAt {
		return storage_plugins.PluginFailureError(method, EmbeddingInferenceCodeDecodeFailed, "无法解码这张图")
	}
	return nil
}

func (e *fakeEmbeddingEngine) Text(ctx context.Context, request storage_plugins.EmbeddingTextRequest) (storage_plugins.EmbeddingVector, error) {
	e.mu.Lock()
	e.textCalls++
	index := e.textCalls
	e.mu.Unlock()
	if err := e.fail(ctx, "embedding.text", index); err != nil {
		return storage_plugins.EmbeddingVector{}, err
	}
	e.record("embedding.text", map[string]any{
		"prompt": request.Prompt,
		"title":  request.Title,
		"text":   request.Text,
		"dim":    request.Dim,
	})
	// 文本向量刻意与图像向量取不同常数：两条路径要是被混用，断言会立刻看出来。
	return fakeEmbeddingVector(0.25), nil
}

func (e *fakeEmbeddingEngine) Image(ctx context.Context, request storage_plugins.EmbeddingImageRequest) (storage_plugins.EmbeddingVector, error) {
	e.mu.Lock()
	e.imageCalls++
	index := e.imageCalls
	e.mu.Unlock()
	if err := e.fail(ctx, "embedding.image", index); err != nil {
		return storage_plugins.EmbeddingVector{}, err
	}
	e.record("embedding.image", map[string]any{
		"width":  request.Image.Width,
		"height": request.Image.Height,
		"bytes":  len(request.Image.RGB),
		"grid":   request.Grid,
		"dim":    request.Dim,
	})
	return fakeEmbeddingVector(1), nil
}

func (e *fakeEmbeddingEngine) Health(ctx context.Context) (storage_plugins.EmbeddingHealth, error) {
	if err := e.fail(ctx, "embedding.health", 0); err != nil {
		return storage_plugins.EmbeddingHealth{}, err
	}
	return storage_plugins.EmbeddingHealth{
		Engine:   storage_plugins.EmbeddingEngine{Name: fakeEmbeddingEngineName, Version: fakeEmbeddingEngineVersion},
		Protocol: 1,
		Ready:    true,
	}, nil
}

func (e *fakeEmbeddingEngine) ModelSpecs() storage_plugins.EmbeddingModelSpecs {
	return fakeEmbeddingSpecs()
}

func (e *fakeEmbeddingEngine) Close() error {
	e.mu.Lock()
	e.closed = true
	e.mu.Unlock()
	return nil
}

func (e *fakeEmbeddingEngine) counts() (int, int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.imageCalls, e.textCalls
}

// fakeEmbeddingVector 造一个各维相同的非零向量。各维相同是刻意的：归一化后每维都是
// 1/√dim，测试里可以直接算出来，不必把插件上报的 Norm 当回事。
func fakeEmbeddingVector(value float32) storage_plugins.EmbeddingVector {
	vector := make([]float32, fakeEmbeddingNative)
	for index := range vector {
		vector[index] = value
	}
	return storage_plugins.EmbeddingVector{Embedding: vector, Norm: 1, Dim: len(vector)}
}

// record 把一次调用按 NDJSON 追加到 embeddingInferenceFakeLog。路径每次现读环境变量：
// 调用方是先建客户端、再 t.Setenv 的。
func (e *fakeEmbeddingEngine) record(method string, params any) {
	path := os.Getenv(embeddingInferenceFakeLog)
	if path == "" {
		return
	}
	line, err := json.Marshal(map[string]any{"method": method, "params": params})
	if err != nil {
		return
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer func() { _ = file.Close() }()
	_, _ = file.Write(append(line, '\n'))
}

// fakeEmbeddingInference 是替身工厂：每次要被拉起时新建一个引擎，测试可以从最后
// 一个引擎上读调用计数。
type fakeEmbeddingInference struct {
	mu      sync.Mutex
	mode    string
	mutate  func(*fakeEmbeddingEngine)
	engines []*fakeEmbeddingEngine
}

func (p *fakeEmbeddingInference) provide(_ context.Context) (EmbeddingInferenceEngine, func(), error) {
	p.mu.Lock()
	mode := p.mode
	mutate := p.mutate
	engine := &fakeEmbeddingEngine{mode: mode}
	p.engines = append(p.engines, engine)
	p.mu.Unlock()
	if mutate != nil {
		mutate(engine)
	}
	return engine, func() { _ = engine.Close() }, nil
}

func (p *fakeEmbeddingInference) last() *fakeEmbeddingEngine {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.engines) == 0 {
		return nil
	}
	return p.engines[len(p.engines)-1]
}

// embeddingInferenceTestOptions 造一个把进程内替身接上来的客户端。
func embeddingInferenceTestOptions(t *testing.T, mode string, mutate func(*fakeEmbeddingEngine)) *embeddingInferenceClient {
	t.Helper()
	return newFakeEmbeddingClient(t, &fakeEmbeddingInference{mode: mode, mutate: mutate})
}

func newFakeEmbeddingClient(t *testing.T, factory *fakeEmbeddingInference) *embeddingInferenceClient {
	t.Helper()
	client := newEmbeddingInferenceClient(factory.provide)
	// 200ms 的空闲寿命：断言「空闲会退出」不必等生产的 5 分钟。
	client.timeout = 200 * time.Millisecond
	t.Cleanup(client.close)
	return client
}

// ── 测试脚手架 ────────────────────────────────────────

// embeddingIndexHarness 把「已建库 + 已注入替身 + 事件收集」打成一包。等终态靠事件
// 而不是轮询状态：被跳过的行几乎不耗时间，轮询可能整轮都没轮到就结束了，「先看到
// running 再看到终态」那条约定在快轮次上会直接超时。
type embeddingIndexHarness struct {
	manager *Manager
	session *librarySession
	logPath string
	ids     []AssetID

	mu       sync.Mutex
	events   []EmbeddingIndexStatus
	pending  int
	cancelAt int
}

// embeddingIndexTestHarness 造 count 张真实 JPEG 的库，并把替身接上。mutate 用来把
// 替身换成会坏的模式，或注入单张失败。
func embeddingIndexTestHarness(t *testing.T, count int, mutate func(*Manager)) *embeddingIndexHarness {
	t.Helper()
	harness := &embeddingIndexHarness{}
	manager, session := newIndexedTestLibrary(t, harness.observe)
	harness.manager = manager
	harness.session = session
	manager.embeddingInference = embeddingInferenceTestOptions(t, "", nil)
	harness.logPath = filepath.Join(t.TempDir(), "embedding-index-requests.ndjson")
	t.Setenv(embeddingInferenceFakeLog, harness.logPath)
	for index := 1; index <= count; index++ {
		id, _ := seedLibraryImage(t, session, fmt.Sprintf("photo-%02d.jpg", index), embeddingIndexTestImageSize, embeddingIndexTestImageSize)
		harness.ids = append(harness.ids, id)
	}
	if mutate != nil {
		mutate(manager)
	}
	return harness
}

// observe 收下每一份进度快照；达到 cancelAt 时在其中一次回调里请求取消。
func (h *embeddingIndexHarness) observe(event LocalLibraryEvent) {
	if event.Kind != embeddingIndexEventKind || event.EmbeddingIndex == nil {
		return
	}
	status := *event.EmbeddingIndex
	h.mu.Lock()
	h.events = append(h.events, status)
	cancelAt := h.cancelAt
	h.mu.Unlock()
	if cancelAt > 0 && status.State == EmbeddingIndexStateRunning && status.Processed >= cancelAt {
		_ = h.manager.CancelEmbeddingIndex()
	}
}

func (h *embeddingIndexHarness) setCancelAt(processed int) {
	h.mu.Lock()
	h.cancelAt = processed
	h.mu.Unlock()
}

// start 记下事件水位再启动：水位必须在 Start 之前取，否则先发出来的 running 会被
// 当成上一轮的残留。
func (h *embeddingIndexHarness) start(t *testing.T, scope EmbeddingIndexScope) EmbeddingIndexStatus {
	t.Helper()
	h.mu.Lock()
	h.pending = len(h.events)
	h.mu.Unlock()
	status, err := h.manager.StartEmbeddingIndex(scope)
	if err != nil {
		t.Fatalf("StartEmbeddingIndex: %v", err)
	}
	return status
}

func (h *embeddingIndexHarness) runEvents() []EmbeddingIndexStatus {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]EmbeddingIndexStatus(nil), h.events[h.pending:]...)
}

func (h *embeddingIndexHarness) finished(t *testing.T) EmbeddingIndexStatus {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		for _, status := range h.runEvents() {
			if embeddingIndexSettled(status) {
				return status
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("等待向量索引终态超时，当前 %+v", h.manager.EmbeddingIndex())
	return EmbeddingIndexStatus{}
}

// waitRunStopped 等任务连收尾都做完，否则紧接着的 StartEmbeddingIndex 会被单飞槽位
// 挡掉（它看的是「有没有在跑」，不是「状态是什么」）。
func (h *embeddingIndexHarness) waitRunStopped(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		h.manager.embeddingIndexMu.Lock()
		running := h.manager.embeddingIndexRun
		h.manager.embeddingIndexMu.Unlock()
		if !running {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("向量索引任务没有在预期时间内收尾")
}

func embeddingIndexSettled(status EmbeddingIndexStatus) bool {
	switch status.State {
	case EmbeddingIndexStateCompleted, EmbeddingIndexStateFailed, EmbeddingIndexStateCanceled:
		return true
	default:
		return false
	}
}

func readEmbeddingRequests(t *testing.T, logPath string) []map[string]any {
	t.Helper()
	data, err := os.ReadFile(logPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		t.Fatalf("读取替身调用日志失败: %v", err)
	}
	requests := make([]map[string]any, 0)
	for _, line := range strings.Split(string(data), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		request := map[string]any{}
		if err := json.Unmarshal([]byte(line), &request); err != nil {
			t.Fatalf("解析替身调用日志失败: %v", err)
		}
		requests = append(requests, request)
	}
	return requests
}

func embeddingCallCount(t *testing.T, logPath, method string) int {
	t.Helper()
	total := 0
	for _, request := range readEmbeddingRequests(t, logPath) {
		if request["method"] == method {
			total++
		}
	}
	return total
}

func embeddingStatusRows(t *testing.T, session *librarySession, modelVersion, status string) int {
	t.Helper()
	var total int
	if err := session.store.db.QueryRow(
		`SELECT COUNT(*) FROM asset_embedding_status WHERE model_id = ? AND model_version = ? AND status = ?`,
		fakeEmbeddingEngineName, modelVersion, status).Scan(&total); err != nil {
		t.Fatalf("统计 asset_embedding_status 失败: %v", err)
	}
	return total
}

func embeddingStatusRow(t *testing.T, session *librarySession, id AssetID, modelVersion string) (assetEmbeddingStatusRecord, bool) {
	t.Helper()
	record, found, err := session.store.assetEmbeddingStatus(session.ctx, id, fakeEmbeddingEngineName, modelVersion)
	if err != nil {
		t.Fatalf("读取 asset_embedding_status 失败: %v", err)
	}
	return record, found
}

func embeddingStatusSpaces(t *testing.T, session *librarySession) int {
	t.Helper()
	var total int
	if err := session.store.db.QueryRow(
		`SELECT COUNT(*) FROM (SELECT model_id, model_version FROM asset_embedding_status GROUP BY model_id, model_version)`).Scan(&total); err != nil {
		t.Fatalf("统计向量空间失败: %v", err)
	}
	return total
}

// ── 表结构与迁移 ──────────────────────────────────────

func requireEmbeddingTable(t *testing.T, store *store, table string) {
	t.Helper()
	var name string
	if err := store.db.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`, table).Scan(&name); err != nil {
		t.Fatalf("表 %s 不存在: %v", table, err)
	}
}

// M024 的回归价值在「老库」：M024 之前的库没有这两张表，schema_version 还停在 23。
// 只比对新库的两个常量等于什么都没测，所以这里把库降级回上一版的形状，再用真实的
// 开库路径（openStore → migrate → createUpgradeBackup）重新打开。
func TestMigrateCreatesEmbeddingIndexTables(t *testing.T) {
	const previousSchemaVersion = 23
	root := t.TempDir()
	// .mo-gallery 内部目录必须先存在：SQLite 不会替我们建它。
	if err := os.MkdirAll(internalPath(root), 0o700); err != nil {
		t.Fatalf("create internal dir: %v", err)
	}
	current, err := openStore(root)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	// 新库就该有这两张表，且版本号已经是最新。
	for _, table := range []string{"asset_embeddings", "asset_embedding_status"} {
		requireEmbeddingTable(t, current, table)
	}
	version, needsMigration, err := readStoreSchemaVersion(current.db)
	if err != nil {
		t.Fatalf("读取 schema 版本失败: %v", err)
	}
	if version != currentSchemaVersion {
		t.Fatalf("新库 schema 版本应为 %d，得到 %d", currentSchemaVersion, version)
	}
	if version < 24 {
		t.Fatalf("M024 之后 schema 版本应至少为 24，得到 %d", version)
	}
	if needsMigration {
		t.Fatal("刚建好的新库不应需要迁移")
	}

	// 降级成上一版的库：删掉 M024 才引入的表，并把版本号写回去。
	for _, table := range []string{"asset_embeddings", "asset_embedding_status"} {
		if _, err := current.db.Exec(`DROP TABLE ` + table); err != nil {
			t.Fatalf("降级 %s 失败: %v", table, err)
		}
	}
	if _, err := current.db.Exec(`UPDATE library_meta SET value=? WHERE key='schema_version'`, strconv.Itoa(previousSchemaVersion)); err != nil {
		t.Fatalf("回写 schema 版本失败: %v", err)
	}
	if err := current.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	reopened, err := openStore(root)
	if err != nil {
		t.Fatalf("打开上一版的库失败: %v", err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	for _, table := range []string{"asset_embeddings", "asset_embedding_status"} {
		requireEmbeddingTable(t, reopened, table)
	}
	version, needsMigration, err = readStoreSchemaVersion(reopened.db)
	if err != nil {
		t.Fatalf("升级后读取 schema 版本失败: %v", err)
	}
	if version != currentSchemaVersion {
		t.Fatalf("升级后 schema 版本应为 %d（M024），得到 %d", currentSchemaVersion, version)
	}
	if needsMigration {
		t.Fatal("刚升级完的库不应还需要迁移")
	}
}

// ── 编解码 ────────────────────────────────────────────

func TestEmbeddingVectorEncodeDecodeRoundTrip(t *testing.T) {
	vector := make([]float32, 256)
	for index := range vector {
		vector[index] = float32(index) / 256
	}
	decoded, err := decodeEmbedding(encodeEmbedding(vector))
	if err != nil {
		t.Fatalf("decodeEmbedding: %v", err)
	}
	if len(decoded) != len(vector) {
		t.Fatalf("往返后维度应保持 %d，得到 %d", len(vector), len(decoded))
	}
	for index := range vector {
		if decoded[index] != vector[index] {
			t.Fatalf("第 %d 维往返后不一致：%v != %v", index, decoded[index], vector[index])
		}
	}
	if _, err := decodeEmbedding([]byte{1, 2, 3}); err == nil {
		t.Fatal("字节数不是 4 的倍数时应报错")
	}
}

func TestAssetEmbeddingStoreRoundTrip(t *testing.T) {
	_, session := newIndexedTestLibrary(t, nil)
	assetID, _ := seedLibraryImage(t, session, "a.jpg", 8, 8)
	ctx := context.Background()

	if err := session.store.upsertAssetEmbedding(ctx, assetEmbeddingRecord{
		AssetID: assetID, ModelID: "engine", ModelVersion: "space-a", Dim: 4,
		Embedding: encodeEmbedding([]float32{0.5, 0.5, 0.5, 0.5}), CreatedAt: embeddingIndexNow(),
	}); err != nil {
		t.Fatalf("upsertAssetEmbedding: %v", err)
	}
	rows, err := session.store.assetEmbeddingRows(ctx, "engine", "space-a")
	if err != nil {
		t.Fatalf("assetEmbeddingRows: %v", err)
	}
	if len(rows) != 1 || rows[0].AssetID != assetID || rows[0].Dim != 4 || len(rows[0].Vector) != 4 {
		t.Fatalf("读回的向量不符: %+v", rows)
	}
	if rows[0].Vector[0] != 0.5 {
		t.Fatalf("向量内容应完整往返，得到 %v", rows[0].Vector)
	}

	// 同一个 (asset, 空间) 再写是替换：KNN 每张照片只该看到一个向量。
	if err := session.store.upsertAssetEmbedding(ctx, assetEmbeddingRecord{
		AssetID: assetID, ModelID: "engine", ModelVersion: "space-a", Dim: 4,
		Embedding: encodeEmbedding([]float32{1, 0, 0, 0}), CreatedAt: embeddingIndexNow(),
	}); err != nil {
		t.Fatalf("upsertAssetEmbedding 更新: %v", err)
	}
	count, err := session.store.countAssetEmbeddings(ctx, "engine", "space-a")
	if err != nil {
		t.Fatalf("countAssetEmbeddings: %v", err)
	}
	if count != 1 {
		t.Fatalf("每个 (照片, 空间) 只该有一行，得到 %d", count)
	}

	// 另一个空间读不到这一行：向量空间是按 (model_id, model_version) 隔离的。
	other, err := session.store.assetEmbeddingRows(ctx, "engine", "space-b")
	if err != nil {
		t.Fatalf("assetEmbeddingRows 另一空间: %v", err)
	}
	if len(other) != 0 {
		t.Fatalf("换空间不该读到旧向量，得到 %d 行", len(other))
	}

	// 字节数与维度对不上时读回应当报错，而不是把坏向量交给 KNN。
	if _, err := session.store.db.Exec(
		`INSERT INTO asset_embeddings (asset_id, model_id, model_version, dim, embedding, created_at) VALUES (?, 'engine', 'bad-bytes', 4, ?, 0)`,
		assetID, []byte{1, 2, 3}); err != nil {
		t.Fatalf("插入坏字节行失败: %v", err)
	}
	if _, err := session.store.assetEmbeddingRows(ctx, "engine", "bad-bytes"); err == nil {
		t.Fatal("字节数不是 4 的倍数时读取应报错")
	}
	if _, err := session.store.db.Exec(
		`INSERT INTO asset_embeddings (asset_id, model_id, model_version, dim, embedding, created_at) VALUES (?, 'engine', 'short', 4, ?, 0)`,
		assetID, encodeEmbedding([]float32{1, 2})); err != nil {
		t.Fatalf("插入短向量行失败: %v", err)
	}
	if _, err := session.store.assetEmbeddingRows(ctx, "engine", "short"); err == nil {
		t.Fatal("维度与声明不符时读取应报错")
	}

	if err := session.store.deleteAssetEmbeddings(ctx, assetID, "engine", "space-a"); err != nil {
		t.Fatalf("deleteAssetEmbeddings: %v", err)
	}
	count, err = session.store.countAssetEmbeddings(ctx, "engine", "space-a")
	if err != nil {
		t.Fatalf("countAssetEmbeddings 删除后: %v", err)
	}
	if count != 0 {
		t.Fatalf("删除后不该还有行，得到 %d", count)
	}
}

// ── 参数合成 ──────────────────────────────────────────

func TestEmbeddingIndexTargetRules(t *testing.T) {
	declaration := fakeEmbeddingSpecs()

	target, err := embeddingIndexTargetFrom(declaration, EmbeddingIndexScope{})
	if err != nil {
		t.Fatalf("embeddingIndexTargetFrom: %v", err)
	}
	if target.Dim != fakeEmbeddingDefaultDim || target.Grid != fakeEmbeddingDefaultGrid {
		t.Fatalf("默认维度/网格应来自插件声明，得到 %+v", target)
	}
	if target.ModelID != fakeEmbeddingEngineName {
		t.Fatalf("model_id 应取插件引擎名，得到 %q", target.ModelID)
	}
	if target.ModelVersion != "2025aug+gemma-2+d256+g50+img" {
		t.Fatalf("图像空间派生串不符: %q", target.ModelVersion)
	}
	if target.Prompt != "" {
		t.Fatalf("图像路径不该带任务前缀，得到 %q", target.Prompt)
	}

	// 文本空间：网格不进派生串（改网格不该让文本向量作废），前缀必须是 document。
	text, err := embeddingIndexTargetFrom(declaration, EmbeddingIndexScope{TextOnly: true})
	if err != nil {
		t.Fatalf("文本 target: %v", err)
	}
	if text.ModelVersion != "2025aug+gemma-2+d256+txt" {
		t.Fatalf("文本空间派生串不符: %q", text.ModelVersion)
	}
	if text.Prompt != embeddingIndexDocumentPrompt {
		t.Fatalf("文本路径应使用 document 前缀，得到 %q", text.Prompt)
	}

	// 低于插件声明的下限直接拒绝。
	if _, err := embeddingIndexTargetFrom(declaration, EmbeddingIndexScope{Grid: fakeEmbeddingMinGrid - 1}); err == nil {
		t.Fatal("低于声明下限的网格应被拒绝")
	}
	// 声明之外的可选维度直接拒绝。
	if _, err := embeddingIndexTargetFrom(declaration, EmbeddingIndexScope{Dim: 100}); err == nil {
		t.Fatal("不在声明可选维度里的维度应被拒绝")
	}
	// 插件下限比宿主已知的崩溃阈值还低时，取两者较大值：16×16 会让插件自己的视觉图
	// 越界，所以宿主宁可直接拒绝，也不拿整库去试一个已知会崩的网格。
	low := declaration
	low.Grid = storage_plugins.EmbeddingGrid{Default: 20, Min: 16}
	if _, err := embeddingIndexTargetFrom(low, EmbeddingIndexScope{Grid: embeddingIndexMinGrid}); err != nil {
		t.Fatalf("等于宿主下限（%d）的网格应当接受: %v", embeddingIndexMinGrid, err)
	}
	if _, err := embeddingIndexTargetFrom(low, EmbeddingIndexScope{Grid: 20}); err == nil {
		t.Fatal("低于宿主下限的网格应被拒绝，即便插件声明允许")
	}
	if _, err := embeddingIndexTargetFrom(low, EmbeddingIndexScope{Grid: embeddingIndexMinGrid - 1}); err == nil {
		t.Fatal("低于宿主下限的网格应被拒绝")
	}
	// 插件没声明维度时不能猜。
	empty := declaration
	empty.Dims = storage_plugins.EmbeddingDims{}
	if _, err := embeddingIndexTargetFrom(empty, EmbeddingIndexScope{}); err == nil {
		t.Fatal("插件没声明维度时应报错")
	}
}

func TestEmbeddingIndexScopeValidation(t *testing.T) {
	if _, err := normalizeEmbeddingIndexScope(EmbeddingIndexScope{Grid: -1}); err == nil {
		t.Fatal("负数网格应同步报错")
	}
	if _, err := normalizeEmbeddingIndexScope(EmbeddingIndexScope{Dim: -1}); err == nil {
		t.Fatal("负数维度应同步报错")
	}
	if _, err := normalizeEmbeddingIndexScope(EmbeddingIndexScope{AssetIDs: []AssetID{"", ""}}); err == nil {
		t.Fatal("只给了空 id 的选中范围应报错")
	}
	filter, err := normalizeEmbeddingIndexScope(EmbeddingIndexScope{})
	if err != nil {
		t.Fatalf("空 scope 是整库，不该报错: %v", err)
	}
	if filter != nil {
		t.Fatal("整库范围应是 nil 过滤器")
	}
}

// ── 批处理 ────────────────────────────────────────────

// 没有打开的库时不能开始：定位不到该往哪个库写。
func TestEmbeddingIndexRequiresOpenLibrary(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	t.Cleanup(func() { _ = manager.Close() })
	if _, err := manager.StartEmbeddingIndex(EmbeddingIndexScope{}); err == nil {
		t.Fatal("没有打开的库时应拒绝开始向量索引")
	}
	if status := manager.EmbeddingIndex(); status.State != EmbeddingIndexStateIdle {
		t.Fatalf("从未跑过时应是 idle，得到 %s", status.State)
	}
}

func TestEmbeddingIndexSecondRunSkipsReady(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 3, nil)

	harness.start(t, EmbeddingIndexScope{})
	first := harness.finished(t)
	if first.State != EmbeddingIndexStateCompleted {
		t.Fatalf("首轮应完成，得到 %+v", first)
	}
	if first.Total != 3 || first.Indexed != 3 || first.Processed != 3 {
		t.Fatalf("首轮应编 3 张，得到 %+v", first)
	}
	if calls := embeddingCallCount(t, harness.logPath, "embedding.image"); calls != 3 {
		t.Fatalf("首轮应请求 3 次图像编码，得到 %d", calls)
	}
	if rows := embeddingStatusRows(t, harness.session, first.ModelVersion, embeddingIndexStatusReady); rows != 3 {
		t.Fatalf("首轮应有 3 行 ready，得到 %d", rows)
	}
	harness.waitRunStopped(t)

	// 第二轮：文件大小/mtime 与模型都没变，第一级跳过门应当直接放行，不再请求插件。
	if err := os.Remove(harness.logPath); err != nil {
		t.Fatalf("清空替身日志失败: %v", err)
	}
	harness.start(t, EmbeddingIndexScope{})
	second := harness.finished(t)
	if second.State != EmbeddingIndexStateCompleted {
		t.Fatalf("第二轮应完成，得到 %+v", second)
	}
	if second.Indexed != 0 || second.Skipped != 3 || second.Processed != 3 {
		t.Fatalf("第二轮应全部跳过，得到 %+v", second)
	}
	if calls := embeddingCallCount(t, harness.logPath, "embedding.image"); calls != 0 {
		t.Fatalf("跳过的行不该再请求插件，得到 %d 次", calls)
	}
	if rows := embeddingStatusRows(t, harness.session, second.ModelVersion, embeddingIndexStatusReady); rows != 3 {
		t.Fatalf("跳过不该丢掉已入库的向量，得到 %d 行 ready", rows)
	}
}

func TestEmbeddingIndexResumesAfterCancel(t *testing.T) {
	saved := embeddingIndexProgressInterval
	embeddingIndexProgressInterval = 0
	t.Cleanup(func() { embeddingIndexProgressInterval = saved })

	harness := embeddingIndexTestHarness(t, 5, nil)
	harness.setCancelAt(2)

	harness.start(t, EmbeddingIndexScope{})
	canceled := harness.finished(t)
	if canceled.State != EmbeddingIndexStateCanceled {
		t.Fatalf("第 2 张之后应被取消，得到 %+v", canceled)
	}
	if canceled.Processed >= 5 {
		t.Fatalf("取消后不该跑完整轮，得到 %+v", canceled)
	}
	ready := embeddingStatusRows(t, harness.session, canceled.ModelVersion, embeddingIndexStatusReady)
	if ready != canceled.Indexed {
		t.Fatalf("ready 行数（%d）应等于快照里的 Indexed（%d）", ready, canceled.Indexed)
	}
	if ready == 0 {
		t.Fatal("取消前编好的向量应当已经落库")
	}

	// 接着跑：已经 ready 的会走跳过门，剩下的继续编。
	if err := os.Remove(harness.logPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("清空替身日志失败: %v", err)
	}
	harness.setCancelAt(0)
	harness.waitRunStopped(t)
	harness.start(t, EmbeddingIndexScope{})
	resumed := harness.finished(t)
	if resumed.State != EmbeddingIndexStateCompleted {
		t.Fatalf("续跑应完成，得到 %+v", resumed)
	}
	if resumed.Total != 5 || resumed.Indexed != 5-ready || resumed.Skipped != ready {
		t.Fatalf("续跑应只补剩下的 %d 张，得到 %+v", 5-ready, resumed)
	}
	calls := embeddingCallCount(t, harness.logPath, "embedding.image")
	if calls != 5-ready {
		t.Fatalf("续跑应只请求 %d 次编码，得到 %d", 5-ready, calls)
	}
	if rows := embeddingStatusRows(t, harness.session, resumed.ModelVersion, embeddingIndexStatusReady); rows != 5 {
		t.Fatalf("续跑后应有 5 行 ready，得到 %d", rows)
	}
}

// 一张图自己的错（DECODE_FAILED）不该让整轮停下：记一行 failed，继续下一张。
func TestEmbeddingIndexContinuesAfterOneFailure(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 3, func(manager *Manager) {
		manager.embeddingInference = embeddingInferenceTestOptions(t, "", func(engine *fakeEmbeddingEngine) {
			engine.failImageAt = 2
		})
	})

	harness.start(t, EmbeddingIndexScope{})
	status := harness.finished(t)
	if status.State != EmbeddingIndexStateCompleted {
		t.Fatalf("单张失败不该中断整轮，得到 %+v", status)
	}
	if status.Failed != 1 || status.Indexed != 2 || status.Processed != 3 {
		t.Fatalf("应记 1 失败 2 成功，得到 %+v", status)
	}
	if rows := embeddingStatusRows(t, harness.session, status.ModelVersion, embeddingIndexStatusFailed); rows != 1 {
		t.Fatalf("应有 1 行 failed，得到 %d", rows)
	}
	if rows := embeddingStatusRows(t, harness.session, status.ModelVersion, embeddingIndexStatusReady); rows != 2 {
		t.Fatalf("应有 2 行 ready，得到 %d", rows)
	}
	record, found := embeddingStatusRow(t, harness.session, harness.ids[1], status.ModelVersion)
	if !found || record.Status != embeddingIndexStatusFailed {
		t.Fatalf("第二张应记 failed，得到 %+v（found=%t）", record, found)
	}
	if !strings.Contains(record.ErrorText, "无法解码") {
		t.Fatalf("failed 行应带可读的 error_text，得到 %q", record.ErrorText)
	}
}

// 服务本身连续失败（没有插件码 ⇒ INFERENCE_UNAVAILABLE）时整轮中止，而不是让后面
// 几千张白跑。
func TestEmbeddingIndexAbortsWhenInferenceKeepsFailing(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 5, func(manager *Manager) {
		manager.embeddingInference = embeddingInferenceTestOptions(t, "die", nil)
	})

	harness.start(t, EmbeddingIndexScope{})
	status := harness.finished(t)
	if status.State != EmbeddingIndexStateFailed {
		t.Fatalf("推理持续失败应中止整轮，得到 %+v", status)
	}
	if status.Processed >= 5 {
		t.Fatalf("不该把 5 张全跑完，得到 %+v", status)
	}
	if !strings.Contains(status.ErrorText, "连续") {
		t.Fatalf("中止原因应可读，得到 %q", status.ErrorText)
	}
}

// 换维度 ⇒ 派生 model_version 变了 ⇒ 旧行查不到 ⇒ 全量重算；旧空间的向量仍按旧键留着。
func TestEmbeddingIndexDimensionChangeRecomputes(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 3, nil)

	harness.start(t, EmbeddingIndexScope{})
	first := harness.finished(t)
	if first.State != EmbeddingIndexStateCompleted || first.Indexed != 3 {
		t.Fatalf("首轮应编 3 张，得到 %+v", first)
	}
	if first.Dim != fakeEmbeddingDefaultDim {
		t.Fatalf("首轮应使用插件默认维度 %d，得到 %d", fakeEmbeddingDefaultDim, first.Dim)
	}
	harness.waitRunStopped(t)

	harness.start(t, EmbeddingIndexScope{Dim: 128})
	second := harness.finished(t)
	if second.State != EmbeddingIndexStateCompleted {
		t.Fatalf("换维度后应完成，得到 %+v", second)
	}
	if second.Dim != 128 {
		t.Fatalf("第二轮维度应为 128，得到 %d", second.Dim)
	}
	if second.Indexed != 3 || second.Skipped != 0 {
		t.Fatalf("换维度应触发全量重算，得到 %+v", second)
	}
	if second.ModelVersion == first.ModelVersion {
		t.Fatalf("维度变了，向量空间键必须跟着变，两者都是 %q", second.ModelVersion)
	}
	if spaces := embeddingStatusSpaces(t, harness.session); spaces != 2 {
		t.Fatalf("两个维度应留下两个向量空间，得到 %d", spaces)
	}
	// 旧空间仍在，且行还在——换档不是删数据。
	if rows := embeddingStatusRows(t, harness.session, first.ModelVersion, embeddingIndexStatusReady); rows != 3 {
		t.Fatalf("旧空间应保留 3 行 ready，得到 %d", rows)
	}
	if rows := embeddingStatusRows(t, harness.session, second.ModelVersion, embeddingIndexStatusReady); rows != 3 {
		t.Fatalf("新空间应有 3 行 ready，得到 %d", rows)
	}
}

// 文本路径只读 display_title / file_name / notes，绝不碰图像：这是设计文档 §7.7 的
// 降级路径（单图 4.4 s ⇒ 一万张 ≈ 12.3 h）。
func TestEmbeddingIndexTextOnlyNeverTouchesImages(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 3, nil)

	harness.start(t, EmbeddingIndexScope{TextOnly: true})
	status := harness.finished(t)
	if status.State != EmbeddingIndexStateCompleted {
		t.Fatalf("文本路径应完成，得到 %+v", status)
	}
	if !status.TextOnly {
		t.Fatalf("快照应记录 TextOnly，得到 %+v", status)
	}
	if status.Indexed != 3 || status.Processed != 3 {
		t.Fatalf("应编 3 张，得到 %+v", status)
	}
	if calls := embeddingCallCount(t, harness.logPath, "embedding.image"); calls != 0 {
		t.Fatalf("文本路径不该请求图像编码，收到 %d 次 embedding.image", calls)
	}
	if calls := embeddingCallCount(t, harness.logPath, "embedding.text"); calls != 3 {
		t.Fatalf("应请求 3 次 embedding.text，得到 %d", calls)
	}
	for _, request := range readEmbeddingRequests(t, harness.logPath) {
		if request["method"] != "embedding.text" {
			t.Fatalf("文本路径只该发 embedding.text，收到 %v", request["method"])
		}
		params, _ := request["params"].(map[string]any)
		if params["prompt"] != embeddingIndexDocumentPrompt {
			t.Fatalf("任务前缀应为 %q，得到 %v", embeddingIndexDocumentPrompt, params["prompt"])
		}
		if params["dim"] != float64(fakeEmbeddingDefaultDim) {
			t.Fatalf("请求维度应为 %d，得到 %v", fakeEmbeddingDefaultDim, params["dim"])
		}
	}
	if !strings.Contains(status.ModelVersion, "txt") || strings.Contains(status.ModelVersion, "img") {
		t.Fatalf("文本空间应标 txt 且不含网格/模态标记，得到 %q", status.ModelVersion)
	}
	if rows := embeddingStatusRows(t, harness.session, status.ModelVersion, embeddingIndexStatusReady); rows != 3 {
		t.Fatalf("文本向量应落库，得到 %d 行 ready", rows)
	}
}

// 先跑图像再跑文本：两条路径落在两个空间里，后者不会覆盖前者。
func TestEmbeddingIndexTextAndImageAreSeparateSpaces(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 2, nil)

	harness.start(t, EmbeddingIndexScope{})
	image := harness.finished(t)
	if image.State != EmbeddingIndexStateCompleted {
		t.Fatalf("图像轮应完成，得到 %+v", image)
	}
	harness.waitRunStopped(t)

	harness.start(t, EmbeddingIndexScope{TextOnly: true})
	text := harness.finished(t)
	if text.State != EmbeddingIndexStateCompleted {
		t.Fatalf("文本轮应完成，得到 %+v", text)
	}
	// 换了模态 ⇒ 换了向量空间，所以文本这一轮也是全量编码，而不是跳过。
	if text.Indexed != 2 || text.Skipped != 0 {
		t.Fatalf("文本轮应编 2 张，得到 %+v", text)
	}
	if image.ModelVersion == text.ModelVersion {
		t.Fatalf("图像与文本必须落在不同空间，两者都是 %q", text.ModelVersion)
	}
	if spaces := embeddingStatusSpaces(t, harness.session); spaces != 2 {
		t.Fatalf("应留下 2 个向量空间，得到 %d", spaces)
	}
	for _, modelVersion := range []string{image.ModelVersion, text.ModelVersion} {
		if rows := embeddingStatusRows(t, harness.session, modelVersion, embeddingIndexStatusReady); rows != 2 {
			t.Fatalf("空间 %q 应有 2 行 ready，得到 %d", modelVersion, rows)
		}
		var vectors int
		if err := harness.session.store.db.QueryRow(
			`SELECT COUNT(*) FROM asset_embeddings WHERE model_id = ? AND model_version = ?`,
			fakeEmbeddingEngineName, modelVersion).Scan(&vectors); err != nil {
			t.Fatalf("统计 asset_embeddings 失败: %v", err)
		}
		if vectors != 2 {
			t.Fatalf("空间 %q 应有 2 条向量，得到 %d", modelVersion, vectors)
		}
	}
}

// 进度事件：Running 与终态都要经 embedding_index_status 发出去，载荷里带着完整快照。
func TestEmbeddingIndexPublishesProgressEvents(t *testing.T) {
	harness := embeddingIndexTestHarness(t, 2, nil)

	harness.start(t, EmbeddingIndexScope{})
	status := harness.finished(t)
	if status.State != EmbeddingIndexStateCompleted {
		t.Fatalf("应完成，得到 %+v", status)
	}
	events := harness.runEvents()
	if len(events) == 0 {
		t.Fatal("应至少收到一份进度事件")
	}
	seenRunning := false
	seenTerminal := false
	for _, event := range events {
		if event.Total != 2 {
			t.Fatalf("事件载荷应带完整快照，得到 %+v", event)
		}
		switch event.State {
		case EmbeddingIndexStateRunning:
			seenRunning = true
		case EmbeddingIndexStateCompleted:
			seenTerminal = true
		}
	}
	if !seenRunning {
		t.Fatalf("应发过 running 事件，收到 %+v", events)
	}
	if !seenTerminal {
		t.Fatalf("应发过终态事件，收到 %+v", events)
	}
	last := events[len(events)-1]
	if last.State != EmbeddingIndexStateCompleted {
		t.Fatalf("最后一份事件应是终态，得到 %+v", last)
	}
	if last.FinishedAt == nil || status.FinishedAt == nil {
		t.Fatalf("终态快照应带 FinishedAt，得到 %+v", last)
	}
	if !last.FinishedAt.Equal(*status.FinishedAt) {
		t.Fatal("最后一份事件应就是终态快照")
	}
}
