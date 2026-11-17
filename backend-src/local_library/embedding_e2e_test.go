package local_library

// embedding_e2e_test.go 是「真实链路」的验收证据，与 embedding_index_test.go /
// embedding_search_test.go 里的进程内替身互补：那两条钉的是宿主的编排逻辑，这一条钉的是
// 「宿主真的能驱动隔壁仓库的 embedding 插件进程，把一张真照片编成 256 维单位向量，
// 再用一句话把它搜出来」。
//
// 整条链路上没有任何替身：
//
//	真实照片 → JPEG 解码 → RGB8 → 二进制分帧 stdio → 真插件进程 → ONNX 推理
//	→ 256 维单位向量 → asset_embeddings → ListAssets + Semantic 的 RRF 混合排序
//
// 以及「插件不可用时静默回落纯 FTS5」这一条契约。
//
// 默认跳过：它要求隔壁插件仓的检出、随包的 onnxruntime-node / @huggingface/tokenizers
// 与 5 个真实模型文件（约 315 MB），这些都不该是普通 `go test` 的前提。门控打开后
// 前置条件缺失会**直接报错**而不是跳过——既然有人显式要求跑真机链路，静默跳过就等于
// 让这条证据消失。

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/jpeg"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

const (
	// embeddingE2EGateEnv 是唯一的总闸：不设或不为 "1" 时整条测试跳过。
	embeddingE2EGateEnv = "MO_GALLERY_EMBEDDING_E2E"
	// 两个可覆盖的位置：默认从仓库相对路径推导，允许用环境变量钉死。
	embeddingE2ERuntimeDirEnv = "MO_GALLERY_EMBEDDING_RUNTIME"
	embeddingE2EModelsDirEnv  = "MO_GALLERY_EMBEDDING_MODELS"

	// embeddingE2EGrid 是实测过的最省网格（26×26 ≈ 1 秒/张，50×50 要 4.4 秒）。
	// 26 是 worker 声明的下限，再小会让视觉图内部越界。
	embeddingE2EGrid = 26
	// embeddingE2EDim 是 worker 声明的默认输出维度（MRL 截断 + L2 归一化之后）。
	embeddingE2EDim = 256
	// embeddingE2EQueryText 是自然语言查询。故意不含文件名里的词，让语义通道有活干。
	embeddingE2EQueryText = "cats sleeping on a couch"

	embeddingE2ECatWidth      = 640
	embeddingE2ECatHeight     = 480
	embeddingE2ENoiseWidth    = 320
	embeddingE2ENoiseHeight   = 240
	embeddingE2ECatFileName   = "cats-in-the-garden.jpg"
	embeddingE2ENoiseFileName = "gradient-noise.jpg"
	// embeddingE2ECatRasterName 是真实猫照的 RGB8 原始字节，与 5 个模型同目录。
	embeddingE2ECatRasterName = "cats-640x480.rgb"

	// 真机推理很慢（ONNX 冷启动 + 315 MB 模型哈希 + 两张图的视觉塔），超时给足。
	embeddingE2EIndexTimeout = 10 * time.Minute
)

// embeddingE2EModelFiles 是 worker 声明（embedding-models.mjs 的 text/vision/tokenizer 三个
// kind）要求的 5 个文件。宿主只按声明读目录，所以这里必须与声明一致。
var embeddingE2EModelFiles = []string{
	"model_q4.onnx",
	"model_q4.onnx_data",
	"vision_encoder_q4.onnx",
	"vision_encoder_q4.onnx_data",
	"tokenizer.json",
}

// TestEmbeddingEndToEndBuiltInWorker 是真机端到端：真照片、真 worker 进程、真向量、真混合排序，
// 最后断言语义通道不可用时静默回落成纯 FTS5。
//
// 用 MO_GALLERY_EMBEDDING_E2E=1 打开：
//
//	MO_GALLERY_EMBEDDING_E2E=1 go test -count=1 -run TestEmbeddingEndToEndBuiltInWorker -v ./local_library/
func TestEmbeddingEndToEndBuiltInWorker(t *testing.T) {
	if os.Getenv(embeddingE2EGateEnv) != "1" {
		t.Skipf("set %s=1 to run the real embedding end-to-end test (it needs the staged onnxruntime, the bundled worker and 5 model files)", embeddingE2EGateEnv)
	}

	repoRoot := embeddingE2ERepoRoot(t)
	runtimeDir := embeddingE2EResolveRuntimeDir(t, repoRoot)
	modelSourceDir := embeddingE2EResolveModelSourceDir(t, repoRoot)
	// 猫照与 5 个模型在同一个目录里（在本仓库根的上层），所以从模型来源目录推导。
	catRGBPath := filepath.Join(modelSourceDir, embeddingE2ECatRasterName)

	// ── 宿主侧接线：一个 configDir 同时给 storage_plugins 与 local_library ─────────
	//
	// 生产是 `applyEmbeddingInferenceSettings`：modelsDir := StoragePlugins.EmbeddingModelsDir()，
	// runtimeDir := ResolveInferenceRuntimeDir()，SetEmbeddingRuntimeDir(runtimeDir)，
	// 再 SetEmbeddingInference(EmbeddingInferenceFromManager(...), modelsDir)。
	// 这里逐行照做，只有 runtimeDir 用显式路径——测试进程的 os.Getwd() 是包目录，
	// ResolveInferenceRuntimeDir() 在测试里必然返回空串（它只认可执行文件旁边与仓库根的布局），
	// 这不是生产代码的缺陷，所以不为了测试去改它。
	configDir := t.TempDir()
	plugins, err := storage_plugins.NewManager(configDir)
	if err != nil {
		t.Fatalf("create the plugin host manager: %v", err)
	}
	// 开发者模式把系统 PATH 上的 Node 当运行时（测试可执行文件旁边没有随包 Node，
	// 这正是既有 real smoke 的做法）。embedding 现在是随包内置的 worker，不用安装插件。
	plugins.SetDeveloperMode(true)
	plugins.SetEmbeddingRuntimeDir(runtimeDir)
	t.Cleanup(plugins.StopAll)
	if status := plugins.EmbeddingStatus(); !status.Available {
		t.Fatalf("the built-in embedding worker must expose the embedding entry: %+v", status)
	}

	// 模型目录由 configDir 派生（storage_plugins.Manager.EmbeddingModelsDir() = <configDir>/models/embedding），
	// 把 5 个真模型硬链/拷贝进去，worker 进程才读得到。
	modelsDir := plugins.EmbeddingModelsDir()
	embeddingE2ELinkModels(t, modelSourceDir, modelsDir, embeddingE2EModelFiles)

	library := embeddingE2EOpenLibrary(t, configDir)
	session, err := library.requireAvailableSession()
	if err != nil {
		t.Fatalf("open the library session: %v", err)
	}
	library.SetEmbeddingInference(EmbeddingInferenceFromManager(plugins.EmbeddingEngineHandle), modelsDir)

	// ── 素材：一张真猫照 + 一张合成图 ────────────────────────────────────────────
	catID := embeddingE2ESeedCat(t, session, catRGBPath)
	noiseID := embeddingE2ESeedNoise(t, session)

	// ── 批量索引 ────────────────────────────────────────────────────────────────
	// 开发商视角的检查：插件活起来之后先报一次健康，模型目录必须就是宿主授予的那个。
	client, err := library.requireEmbeddingInference()
	if err != nil {
		t.Fatalf("the embedding inference client must be wired: %v", err)
	}
	health, err := client.health(context.Background())
	if err != nil {
		t.Fatalf("the real plugin must answer health: %v", err)
	}
	t.Logf("plugin health: engine=%s/%s protocol=%d ready=%v modelsDir=%s files=%d",
		health.Engine, health.EngineVer, health.Protocol, health.Ready, health.ModelsDir, len(health.Models))
	if health.ModelsDir != modelsDir {
		t.Fatalf("health reports modelsDir %q, want the granted %q", health.ModelsDir, modelsDir)
	}

	if _, err := library.StartEmbeddingIndex(EmbeddingIndexScope{Grid: embeddingE2EGrid}); err != nil {
		t.Fatalf("StartEmbeddingIndex: %v", err)
	}
	final := embeddingE2EWaitForIndex(t, library)
	if final.State != EmbeddingIndexStateCompleted {
		t.Fatalf("the real index run must complete: state=%s failed=%d error=%q", final.State, final.Failed, final.ErrorText)
	}
	if final.Indexed != 2 || final.Failed != 0 {
		t.Fatalf("the real index run must embed both photos: indexed=%d skipped=%d failed=%d", final.Indexed, final.Skipped, final.Failed)
	}
	if final.Dim != embeddingE2EDim || final.Grid != embeddingE2EGrid {
		t.Fatalf("the real run must use dim=%d grid=%d, got dim=%d grid=%d", embeddingE2EDim, embeddingE2EGrid, final.Dim, final.Grid)
	}
	t.Logf("real index run: state=%s model_id=%s model_version=%s dim=%d grid=%d indexed=%d skipped=%d failed=%d duration=%s",
		final.State, final.ModelID, final.ModelVersion, final.Dim, final.Grid, final.Indexed, final.Skipped, final.Failed,
		embeddingE2EDuration(final))

	// ── 断言落库的向量形状：256 维、单位长度 ─────────────────────────────────────
	rows, err := session.store.assetEmbeddingRows(session.ctx, final.ModelID, final.ModelVersion)
	if err != nil {
		t.Fatalf("read the stored embeddings: %v", err)
	}
	vectors := make(map[AssetID][]float32, len(rows))
	for _, row := range rows {
		vectors[row.AssetID] = row.Vector
		if row.Dim != embeddingE2EDim {
			t.Fatalf("asset %s stored dim=%d, want %d", row.AssetID, row.Dim, embeddingE2EDim)
		}
	}
	for _, assetID := range []AssetID{catID, noiseID} {
		vector, ok := vectors[assetID]
		if !ok {
			t.Fatalf("asset %s has no stored embedding; rows=%v", assetID, rows)
		}
		if len(vector) != embeddingE2EDim {
			t.Fatalf("asset %s decoded %d dims, want %d", assetID, len(vector), embeddingE2EDim)
		}
		normSquared := embeddingE2ENormSquared(vector)
		t.Logf("stored vector: asset=%s dims=%d norm^2=%.6f", assetID, len(vector), normSquared)
		if diff := normSquared - 1; diff > 1e-3 || diff < -1e-3 {
			t.Fatalf("asset %s vector must be a unit vector: norm^2=%.6f", assetID, normSquared)
		}
	}

	// ── 语义分数：同一句话编出的查询向量，与两张图向量的内积 ──────────────────────
	// 这是整条链路真正的验收点。它不经过 FTS5，所以「猫照更接近」不能靠文件名蒙混过关。
	queryText, err := embeddingE2EQueryVector(t, library, final.Dim)
	if err != nil {
		t.Fatalf("encode the query text with the real plugin: %v", err)
	}
	catScore := faceVectorDot(queryText, vectors[catID])
	noiseScore := faceVectorDot(queryText, vectors[noiseID])
	t.Logf("semantic similarity for %q: cat=%.6f noise=%.6f", embeddingE2EQueryText, catScore, noiseScore)
	if catScore <= noiseScore {
		t.Fatalf("the real cat photo must be semantically closer to %q than the synthetic gradient: cat=%.6f noise=%.6f", embeddingE2EQueryText, catScore, noiseScore)
	}

	// ── 混合排序：ListAssets + Semantic，真实猫照排第一 ──────────────────────────
	query := AssetQuery{Search: "cats", Semantic: &SemanticQuery{Text: embeddingE2EQueryText}}
	page, err := library.ListAssets(query)
	if err != nil {
		t.Fatalf("ListAssets with semantic must not fail: %v", err)
	}
	if len(page.Items) == 0 {
		t.Fatal("ListAssets returned no items")
	}
	t.Logf("hybrid search order: %v (total=%d)", embeddingE2EItemLabels(page), page.Total)
	if page.Items[0].ID != catID {
		t.Fatalf("the real cat photo must rank first, got first=%s (%s)", page.Items[0].ID, page.Items[0].FileName)
	}

	// ── 降级：插件不可用时静默回落纯 FTS5 ────────────────────────────────────────
	// SetEmbeddingInference(nil, ...) 与生产启动路径里「没有插件宿主」那一支等价：
	// 客户端还在，但 provider 为空，任何一次调用都报 INFERENCE_UNAVAILABLE。
	// listAssetsSemantic 必须把它咽下去，回落到关键词通道，而不是把错误抛给调用方。
	library.SetEmbeddingInference(nil, modelsDir)
	fallback, err := library.ListAssets(AssetQuery{Search: "cats", Semantic: &SemanticQuery{Text: embeddingE2EQueryText}})
	if err != nil {
		t.Fatalf("a semantic query without a plugin must degrade silently to FTS5, got: %v", err)
	}
	labels := embeddingE2EItemLabels(fallback)
	t.Logf("degraded (FTS5-only) order: %v (total=%d)", labels, fallback.Total)
	foundKeywordHit := false
	for _, item := range fallback.Items {
		if item.ID == catID {
			foundKeywordHit = true
		}
	}
	if !foundKeywordHit {
		t.Fatalf("the degraded query must still return the keyword hit %s, got %v", catID, labels)
	}
}

// ── 前置条件 ─────────────────────────────────────────────────────────────────

// embeddingE2ERepoRoot 找出仓库根（以 go.mod 为锚），不假设 go test 的 cwd。
func embeddingE2ERepoRoot(t *testing.T) string {
	t.Helper()
	for _, candidate := range []string{".", "..", filepath.Join("..", "..")} {
		absolute, err := filepath.Abs(candidate)
		if err != nil {
			continue
		}
		if _, err := os.Stat(filepath.Join(absolute, "go.mod")); err == nil {
			return absolute
		}
	}
	t.Fatal("could not locate the repository root (no go.mod above the test working directory)")
	return ""
}

// embeddingE2EResolveRuntimeDir 找出随包的推理运行时（onnxruntime-node + @huggingface/tokenizers）。
func embeddingE2EResolveRuntimeDir(t *testing.T, repoRoot string) string {
	t.Helper()
	if dir := strings.TrimSpace(os.Getenv(embeddingE2ERuntimeDirEnv)); dir != "" {
		if err := embeddingE2EValidateRuntimeDir(dir); err != nil {
			t.Fatalf("%s=%s is not a usable inference runtime: %v", embeddingE2ERuntimeDirEnv, dir, err)
		}
		return dir
	}
	candidates := []string{
		filepath.Join(repoRoot, "build", "bin", "resources", "inference", "windows-amd64"),
		filepath.Join(repoRoot, "build", "bin", "resources", "inference"),
		filepath.Join(repoRoot, "runtime", "inference"),
	}
	for _, dir := range candidates {
		if err := embeddingE2EValidateRuntimeDir(dir); err == nil {
			return dir
		}
	}
	t.Fatalf("no staged inference runtime found; looked in %v (override with %s)", candidates, embeddingE2ERuntimeDirEnv)
	return ""
}

func embeddingE2EValidateRuntimeDir(dir string) error {
	if _, err := os.Stat(filepath.Join(dir, "node_modules", "onnxruntime-node", "package.json")); err != nil {
		return fmt.Errorf("onnxruntime-node is missing: %w", err)
	}
	tokenizers := filepath.Join(dir, "node_modules", "@huggingface", "tokenizers", "dist", "tokenizers.mjs")
	if _, err := os.Stat(tokenizers); err != nil {
		return fmt.Errorf("@huggingface/tokenizers is missing: %w", err)
	}
	// worker 自己也在这棵树里：宿主按 lib/embedding-worker.mjs 直接起它，没有清单握手。
	if _, err := os.Stat(filepath.Join(dir, "lib", "embedding-worker.mjs")); err != nil {
		return fmt.Errorf("the bundled embedding worker is missing: %w", err)
	}
	return nil
}

// embeddingE2EResolveModelSourceDir 找出 5 个真实模型的来源目录。
func embeddingE2EResolveModelSourceDir(t *testing.T, repoRoot string) string {
	t.Helper()
	dir := strings.TrimSpace(os.Getenv(embeddingE2EModelsDirEnv))
	if dir == "" {
		dir = filepath.Join(repoRoot, "..", ".tmp", "embedding-models")
	}
	for _, name := range embeddingE2EModelFiles {
		info, err := os.Stat(filepath.Join(dir, name))
		if err != nil {
			t.Fatalf("the real model file %s is missing from %s (override with %s): %v", name, dir, embeddingE2EModelsDirEnv, err)
		}
		if info.Size() == 0 {
			t.Fatalf("the real model file %s in %s is empty", name, dir)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, embeddingE2ECatRasterName)); err != nil {
		t.Fatalf("the real cat raster %s is missing from %s: %v", embeddingE2ECatRasterName, dir, err)
	}
	return dir
}

// ── 建库与素材 ───────────────────────────────────────────────────────────────

// embeddingE2EOpenLibrary 开一个真实库。与 newIndexedTestLibrary 同一套做法（抑制初次扫描、
// 关掉文件监听），只是 configDir 由调用方给：它必须与插件宿主的 configDir 相同，
// 这样「模型目录」在生产里是同一个目录这件事在测试里也是同构的。
func embeddingE2EOpenLibrary(t *testing.T, configDir string) *Manager {
	t.Helper()
	manager := NewManager(configDir, nil)
	manager.skipInitialScan = true
	manager.startWatch = func(*librarySession) error { return nil }
	if _, err := manager.Create(t.TempDir(), "embedding-e2e", true); err != nil {
		t.Fatalf("create the library: %v", err)
	}
	t.Cleanup(func() { _ = manager.Close() })
	return manager
}

// embeddingE2ESeedCat 把真猫照的 RGB8 原始字节重新编成 JPEG 写进库里。
//
// cats-640x480.rgb 是 PowerStorage/System.Drawing 解出来的交错 RGB，无 alpha、无行填充，
// 所以它是 640×480×3 = 921600 字节；Go 侧要按 NRGBA 的 stride（4×宽）逐行搬，
// 直接把这块内存当成 NRGBA.Pix 用会把 stride 搞错、图像整体斜掉。
func embeddingE2ESeedCat(t *testing.T, session *librarySession, rasterPath string) AssetID {
	t.Helper()
	raw, err := os.ReadFile(rasterPath)
	if err != nil {
		t.Fatalf("read the real cat raster %s: %v", rasterPath, err)
	}
	expected := embeddingE2ECatWidth * embeddingE2ECatHeight * 3
	if len(raw) != expected {
		t.Fatalf("cat raster is %d bytes, want %d (RGB8 %dx%d)", len(raw), expected, embeddingE2ECatWidth, embeddingE2ECatHeight)
	}
	photo := embeddingE2ENRGBA(embeddingE2ECatWidth, embeddingE2ECatHeight, func(x, y int) (uint8, uint8, uint8) {
		index := (y*embeddingE2ECatWidth + x) * 3
		return raw[index], raw[index+1], raw[index+2]
	})
	t.Logf("cat source: %d×%d RGB8 (%d bytes) re-encoded as JPEG", embeddingE2ECatWidth, embeddingE2ECatHeight, len(raw))
	return embeddingE2ESeedJPEG(t, session, embeddingE2ECatFileName, photo, embeddingE2ECatWidth, embeddingE2ECatHeight)
}

// embeddingE2ESeedNoise 写一张合成图（渐变彩噪）。它与猫照在语义上必须明显不同，
// 那条「猫照更接近」的断言才有意义。
func embeddingE2ESeedNoise(t *testing.T, session *librarySession) AssetID {
	t.Helper()
	pattern := embeddingE2ENRGBA(embeddingE2ENoiseWidth, embeddingE2ENoiseHeight, func(x, y int) (uint8, uint8, uint8) {
		return uint8((x * 7) % 256), uint8((y * 5) % 256), uint8((x + y) % 256)
	})
	return embeddingE2ESeedJPEG(t, session, embeddingE2ENoiseFileName, pattern, embeddingE2ENoiseWidth, embeddingE2ENoiseHeight)
}

// embeddingE2ESeedJPEG 落盘 + 按扫描器的方式登记成一个正常、可用的图像资源。
// 宽高必须与真实 JPEG 一致，否则 faceImageForAnalysis 解出来的栅格与登记信息不符。
func embeddingE2ESeedJPEG(t *testing.T, session *librarySession, name string, photo image.Image, width, height int) AssetID {
	t.Helper()
	absolute := filepath.Join(session.root, name)
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, photo, &jpeg.Options{Quality: 92}); err != nil {
		t.Fatalf("encode %s: %v", name, err)
	}
	if err := os.WriteFile(absolute, encoded.Bytes(), 0o600); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
	info, err := os.Stat(absolute)
	if err != nil {
		t.Fatalf("stat %s: %v", name, err)
	}
	id, _, err := session.store.upsertAsset(session.ctx, indexedFile{
		RelativePath: name, PathKey: name, FileName: path.Base(name),
		Extension: ".jpg", Format: "jpeg", MimeType: "image/jpeg", ByteSize: info.Size(), ModifiedAtNS: info.ModTime().UnixNano(),
		Width: width, Height: height, Orientation: 1, FrameCount: 1,
		PreviewStatus: "ready", MetadataStatus: "ready",
	}, "embedding-e2e")
	if err != nil {
		t.Fatalf("seed %s: %v", name, err)
	}
	return id
}

// embeddingE2ENRGBA 按逐像素回调造一张 NRGBA。直接填 Pix 是为了明确 stride：
// RGB8 源没有行填充，NRGBA 目标有 4×宽 的行跨距。
func embeddingE2ENRGBA(width, height int, rgbAt func(x, y int) (uint8, uint8, uint8)) *image.NRGBA {
	photo := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		row := photo.Pix[y*photo.Stride : y*photo.Stride+width*4]
		for x := 0; x < width; x++ {
			r, g, b := rgbAt(x, y)
			row[x*4+0] = r
			row[x*4+1] = g
			row[x*4+2] = b
			row[x*4+3] = 0xff
		}
	}
	return photo
}

// ── 模型目录 ─────────────────────────────────────────────────────────────────

// embeddingE2ELinkModels 把 5 个真实模型放进插件宿主声明的模型目录。
//
// 优先硬链（同卷下是零拷贝，315 MB 不必真的复制），跨卷或文件系统不支持时退回拷贝。
// 生产里这些文件由宿主下载并校验；测试里省掉下载，直接指向已经核对过 sha256 的那一份。
func embeddingE2ELinkModels(t *testing.T, sourceDir, targetDir string, names []string) {
	t.Helper()
	if err := os.MkdirAll(targetDir, 0o700); err != nil {
		t.Fatalf("create the model directory %s: %v", targetDir, err)
	}
	for _, name := range names {
		source := filepath.Join(sourceDir, name)
		target := filepath.Join(targetDir, name)
		if existing, err := os.Stat(target); err == nil && existing.Size() > 0 {
			continue
		}
		_ = os.Remove(target)
		if err := os.Link(source, target); err == nil {
			continue
		}
		embeddingE2ECopyFile(t, source, target)
	}
	t.Logf("models staged into %s: %v", targetDir, names)
}

func embeddingE2ECopyFile(t *testing.T, source, target string) {
	t.Helper()
	data, err := os.ReadFile(source)
	if err != nil {
		t.Fatalf("read model %s: %v", source, err)
	}
	if err := os.WriteFile(target, data, 0o600); err != nil {
		t.Fatalf("write model %s: %v", target, err)
	}
}

// ── 等待与观测 ───────────────────────────────────────────────────────────────

// embeddingE2EWaitForIndex 轮询到终态。真机一轮要几十秒，事件驱动的等待在这里没必要：
// 终态会一直留在 EmbeddingIndex() 上，轮询不会错过它。
func embeddingE2EWaitForIndex(t *testing.T, library *Manager) EmbeddingIndexStatus {
	t.Helper()
	deadline := time.Now().Add(embeddingE2EIndexTimeout)
	lastLogged := -1
	for time.Now().Before(deadline) {
		status := library.EmbeddingIndex()
		if status.Processed != lastLogged {
			lastLogged = status.Processed
			t.Logf("indexing: state=%s processed=%d/%d indexed=%d failed=%d current=%s",
				status.State, status.Processed, status.Total, status.Indexed, status.Failed, status.CurrentPath)
		}
		if embeddingIndexSettled(status) {
			return status
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatalf("the real index run did not settle within %s; last status %+v", embeddingE2EIndexTimeout, library.EmbeddingIndex())
	return EmbeddingIndexStatus{}
}

// embeddingE2EQueryVector 用真插件把查询文本编成查询向量，走的是宿主查询路径同一条
// 归一化（MRL 截断 + L2），这样算出来的内积与 embedding_search.go 里的分数同口径。
func embeddingE2EQueryVector(t *testing.T, library *Manager, dim int) ([]float32, error) {
	t.Helper()
	client, err := library.requireEmbeddingInference()
	if err != nil {
		return nil, err
	}
	response, err := client.text(context.Background(), EmbeddingInferenceTextRequest{
		Prompt: embeddingSearchPrompt,
		Text:   embeddingE2EQueryText,
		Dim:    dim,
	})
	if err != nil {
		return nil, err
	}
	return embeddingVectorForSpace(response, dim)
}

func embeddingE2ENormSquared(vector []float32) float64 {
	var total float64
	for _, value := range vector {
		total += float64(value) * float64(value)
	}
	return total
}

func embeddingE2EItemLabels(page AssetPage) []string {
	labels := make([]string, 0, len(page.Items))
	for _, item := range page.Items {
		labels = append(labels, fmt.Sprintf("%s(%s)", item.ID, item.FileName))
	}
	return labels
}

func embeddingE2EDuration(status EmbeddingIndexStatus) time.Duration {
	if status.StartedAt == nil || status.FinishedAt == nil {
		return 0
	}
	return status.FinishedAt.Sub(*status.StartedAt)
}
