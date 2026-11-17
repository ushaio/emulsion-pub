package local_library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// embeddingModelFixture 造一段可复算的假权重。
func embeddingModelFixture(size int) []byte {
	data := make([]byte, size)
	for index := range data {
		data[index] = byte((index*31 + 7) % 251)
	}
	return data
}

func embeddingModelDigest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// embeddingModelTestSpec 的 kind 用 text：向量模型这条流水线里最先被下载的就是文本塔，
// 用它当基线最贴近真实声明。
func embeddingModelTestSpec(file string, data []byte, source string) EmbeddingInferenceModel {
	return EmbeddingInferenceModel{
		ID:         strings.TrimSuffix(file, filepath.Ext(file)),
		Kind:       "text",
		Version:    "q4",
		File:       file,
		SizeBytes:  int64(len(data)),
		SHA256:     embeddingModelDigest(data),
		License:    "Apache-2.0",
		LicenseURL: "https://example.test/license",
		Source:     source,
	}
}

func newEmbeddingModelInstallerTest(t *testing.T, dir string, client *http.Client) (*embeddingModelInstaller, *embeddingProgressSink) {
	t.Helper()
	sink := &embeddingProgressSink{}
	installer := &embeddingModelInstaller{
		modelsDir: dir,
		client:    client,
		onProgress: func(status EmbeddingModelFileStatus) {
			sink.add(status)
		},
	}
	return installer, sink
}

// embeddingProgressSink 记录下载器上报的每一帧进度。它不能复用 progressSink：那个记录的是
// 人脸的文件状态，字段类型不同。
type embeddingProgressSink struct {
	mu       sync.Mutex
	statuses []EmbeddingModelFileStatus
}

func (s *embeddingProgressSink) add(status EmbeddingModelFileStatus) {
	s.mu.Lock()
	s.statuses = append(s.statuses, status)
	s.mu.Unlock()
}

func (s *embeddingProgressSink) states() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	states := make([]string, 0, len(s.statuses))
	for _, status := range s.statuses {
		states = append(states, status.State)
	}
	return states
}

// The happy path: bytes land under the declared name, the temporary file is gone,
// and the caller is told about the whole lifecycle.
func TestEmbeddingModelInstallerDownloadsAndVerifies(t *testing.T) {
	data := embeddingModelFixture(4096)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := t.TempDir()
	installer, sink := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")

	status, err := installer.install(context.Background(), spec)
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if status.State != EmbeddingModelFileStateInstalled || status.InstalledBytes != int64(len(data)) {
		t.Fatalf("安装状态不符: %+v", status)
	}
	written, err := os.ReadFile(filepath.Join(dir, "model_q4.onnx"))
	if err != nil {
		t.Fatalf("读取已安装模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("已安装的字节与下载内容不符")
	}
	if _, err := os.Stat(filepath.Join(dir, embeddingModelsTempDirName, "model_q4.onnx"+embeddingModelsPartSuffix)); !os.IsNotExist(err) {
		t.Fatalf("校验通过后不应留下 .part: %v", err)
	}
	states := strings.Join(sink.states(), ",")
	for _, want := range []string{EmbeddingModelFileStateDownloading, EmbeddingModelFileStateVerifying, EmbeddingModelFileStateInstalled} {
		if !strings.Contains(states, want) {
			t.Errorf("进度未上报 %s：%s", want, states)
		}
	}
}

// A corrupted download must never become a model: report the mismatch and drop
// the partial file so the next attempt starts clean.
func TestEmbeddingModelInstallerRejectsHashMismatch(t *testing.T) {
	data := embeddingModelFixture(2048)
	corrupted := embeddingModelFixture(2048)
	corrupted[0] ^= 0xff // 同长度、不同内容
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(corrupted)
	}))
	defer server.Close()

	dir := t.TempDir()
	installer, _ := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")

	_, err := installer.install(context.Background(), spec)
	if EmbeddingInferenceErrorCode(err) != EmbeddingInferenceCodeModelHashMismatch {
		t.Fatalf("期望 MODEL_HASH_MISMATCH，得到 %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "model_q4.onnx")); !os.IsNotExist(err) {
		t.Fatalf("校验失败不应产出模型文件: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, embeddingModelsTempDirName, "model_q4.onnx"+embeddingModelsPartSuffix)); !os.IsNotExist(err) {
		t.Fatalf("校验失败应删除 .part: %v", err)
	}
}

// An interrupted download resumes from the byte count already on disk.
func TestEmbeddingModelInstallerResumesPartialDownload(t *testing.T) {
	data := embeddingModelFixture(8192)
	const offset = 3000

	var ranges []string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		ranges = append(ranges, request.Header.Get("Range"))
		writer.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", offset, len(data)-1, len(data)))
		writer.WriteHeader(http.StatusPartialContent)
		_, _ = writer.Write(data[offset:])
	}))
	defer server.Close()

	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, embeddingModelsTempDirName), 0o755); err != nil {
		t.Fatalf("创建 .tmp 失败: %v", err)
	}
	part := filepath.Join(dir, embeddingModelsTempDirName, "model_q4.onnx"+embeddingModelsPartSuffix)
	if err := os.WriteFile(part, data[:offset], 0o644); err != nil {
		t.Fatalf("预置部分下载失败: %v", err)
	}

	installer, sink := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")
	status, err := installer.install(context.Background(), spec)
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if status.InstalledBytes != int64(len(data)) {
		t.Fatalf("续传后体积应为 %d，得到 %d", len(data), status.InstalledBytes)
	}
	if len(ranges) != 1 || ranges[0] != fmt.Sprintf("bytes=%d-", offset) {
		t.Fatalf("续传请求应带 Range: bytes=%d-，实际 %v", offset, ranges)
	}
	written, err := os.ReadFile(filepath.Join(dir, "model_q4.onnx"))
	if err != nil {
		t.Fatalf("读取已安装模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("续传拼接后的字节不符")
	}
	if states := sink.states(); len(states) == 0 || states[0] != EmbeddingModelFileStateDownloading {
		t.Fatalf("第一帧进度应报 downloading（含已有字节），实际 %v", states)
	}
}

// When the server ignores Range and answers 200, the partial file must be
// truncated: appending full content onto stale bytes would corrupt the model.
func TestEmbeddingModelInstallerRestartsWhenServerIgnoresRange(t *testing.T) {
	data := embeddingModelFixture(6000)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, embeddingModelsTempDirName), 0o755); err != nil {
		t.Fatalf("创建 .tmp 失败: %v", err)
	}
	part := filepath.Join(dir, embeddingModelsTempDirName, "model_q4.onnx"+embeddingModelsPartSuffix)
	if err := os.WriteFile(part, []byte("stale-partial-bytes"), 0o644); err != nil {
		t.Fatalf("预置残缺文件失败: %v", err)
	}

	installer, _ := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("install: %v", err)
	}
	written, err := os.ReadFile(filepath.Join(dir, "model_q4.onnx"))
	if err != nil {
		t.Fatalf("读取已安装模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("服务器忽略 Range 时应从头重写")
	}
}

// A model that is already in place is reused without touching the network.
func TestEmbeddingModelInstallerReusesVerifiedFile(t *testing.T) {
	data := embeddingModelFixture(1024)
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("已就位的模型不应触发下载")
	}))
	defer server.Close()

	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "model_q4.onnx"), data, 0o644); err != nil {
		t.Fatalf("预置模型失败: %v", err)
	}
	installer, sink := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")

	status, err := installer.install(context.Background(), spec)
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if status.State != EmbeddingModelFileStateInstalled {
		t.Fatalf("复用时应直接是 installed，得到 %+v", status)
	}
	if states := strings.Join(sink.states(), ","); strings.Contains(states, EmbeddingModelFileStateDownloading) {
		t.Fatalf("复用不应报下载状态：%s", states)
	}
	// 体积相符但内容不对的文件必须被换掉，而不是被当成已安装。
	if err := os.WriteFile(filepath.Join(dir, "model_q4.onnx"), embeddingModelFixture(1024), 0o644); err != nil {
		t.Fatalf("写入坏模型失败: %v", err)
	}
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("替换坏模型失败: %v", err)
	}
	written, err := os.ReadFile(filepath.Join(dir, "model_q4.onnx"))
	if err != nil {
		t.Fatalf("读取替换后的模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("体积相同但哈希不符的旧文件应被替换")
	}
}

// A directory squatting on the model path would make rename fail (or worse,
// delete a directory); report it instead and leave it alone.
func TestEmbeddingModelInstallerRejectsDirectoryTarget(t *testing.T) {
	data := embeddingModelFixture(512)
	dir := t.TempDir()
	target := filepath.Join(dir, "model_q4.onnx")
	if err := os.MkdirAll(target, 0o755); err != nil {
		t.Fatalf("创建占位目录失败: %v", err)
	}
	installer, _ := newEmbeddingModelInstallerTest(t, dir, http.DefaultClient)
	spec := embeddingModelTestSpec("model_q4.onnx", data, "https://example.test/model_q4.onnx")

	_, err := installer.install(context.Background(), spec)
	if EmbeddingInferenceErrorCode(err) != EmbeddingInferenceCodeDownloadFailed {
		t.Fatalf("期望 MODEL_DOWNLOAD_FAILED，得到 %v", err)
	}
	if info, statErr := os.Stat(target); statErr != nil || !info.IsDir() {
		t.Fatalf("占位目录不应被改动: %v", statErr)
	}
}

// The model directory is created on demand (a fresh install has no models/embedding).
func TestEmbeddingModelInstallerCreatesMissingDirectory(t *testing.T) {
	data := embeddingModelFixture(2048)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := filepath.Join(t.TempDir(), "models", "embedding")
	installer, _ := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("install: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "model_q4.onnx")); err != nil {
		t.Fatalf("模型应落在新建目录里: %v", err)
	}
}

// A connection that dies mid-transfer must keep the .part for the next attempt
// and say the file is incomplete rather than silently installing it.
func TestEmbeddingModelInstallerKeepsPartialOnTruncatedDownload(t *testing.T) {
	data := embeddingModelFixture(4000)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := t.TempDir()
	installer, _ := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")
	spec.SizeBytes = int64(len(data) + 4096) // 服务器给的比声明的少

	_, err := installer.install(context.Background(), spec)
	if EmbeddingInferenceErrorCode(err) != EmbeddingInferenceCodeDownloadFailed || !strings.Contains(err.Error(), "不完整") {
		t.Fatalf("期望「不完整」的 MODEL_DOWNLOAD_FAILED，得到 %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(dir, "model_q4.onnx")); !os.IsNotExist(statErr) {
		t.Fatalf("不完整的下载不应就位: %v", statErr)
	}
	part := filepath.Join(dir, embeddingModelsTempDirName, "model_q4.onnx"+embeddingModelsPartSuffix)
	info, statErr := os.Stat(part)
	if statErr != nil {
		t.Fatalf("应保留 .part 供续传: %v", statErr)
	}
	if info.Size() != int64(len(data)) {
		t.Fatalf(".part 体积应为 %d，得到 %d", len(data), info.Size())
	}
}

// The mirror override only rewrites the prefix; the hash is still enforced.
func TestEmbeddingModelInstallerMirrorOverride(t *testing.T) {
	data := embeddingModelFixture(1500)
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		paths = append(paths, request.URL.Path)
		_, _ = writer.Write(data)
	}))
	defer server.Close()
	t.Setenv(EmbeddingModelSourceEnv, server.URL+"/mirror/")

	dir := t.TempDir()
	installer, _ := newEmbeddingModelInstallerTest(t, dir, server.Client())
	spec := embeddingModelTestSpec("model_q4.onnx", data, "https://upstream.invalid/model_q4.onnx")
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("install: %v", err)
	}
	if len(paths) != 1 || paths[0] != "/mirror/model_q4.onnx" {
		t.Fatalf("镜像覆盖后的路径不符: %v", paths)
	}
}

// A read-only model directory fails loudly instead of pretending to install.
func TestEmbeddingModelInstallerFailsOnUnwritableDirectory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows 上目录只读不影响创建文件")
	}
	if os.Geteuid() == 0 {
		t.Skip("root 会绕过目录权限")
	}
	data := embeddingModelFixture(512)
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })

	installer, _ := newEmbeddingModelInstallerTest(t, dir, http.DefaultClient)
	spec := embeddingModelTestSpec("model_q4.onnx", data, "https://example.test/model_q4.onnx")
	if _, err := installer.install(context.Background(), spec); err == nil {
		t.Fatal("只读目录应报错")
	}
}

// Specs come from the embedding plugin, so they are validated before touching the disk.
func TestValidateEmbeddingModelSpec(t *testing.T) {
	valid := embeddingModelTestSpec("model_q4.onnx", embeddingModelFixture(64), "https://example.test/model_q4.onnx")

	cases := []struct {
		name   string
		mutate func(*EmbeddingInferenceModel)
	}{
		{"空 id", func(spec *EmbeddingInferenceModel) { spec.ID = " " }},
		{"空文件名", func(spec *EmbeddingInferenceModel) { spec.File = "" }},
		{"文件名带目录", func(spec *EmbeddingInferenceModel) { spec.File = "sub/model_q4.onnx" }},
		{"文件名上跳目录", func(spec *EmbeddingInferenceModel) { spec.File = "../model_q4.onnx" }},
		{"缺少体积", func(spec *EmbeddingInferenceModel) { spec.SizeBytes = 0 }},
		{"sha256 长度不对", func(spec *EmbeddingInferenceModel) { spec.SHA256 = "abcd" }},
		{"sha256 不是十六进制", func(spec *EmbeddingInferenceModel) { spec.SHA256 = strings.Repeat("z", 64) }},
		{"没有下载源", func(spec *EmbeddingInferenceModel) { spec.Source = "file:///tmp/model_q4.onnx" }},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			spec := valid
			testCase.mutate(&spec)
			if err := validateEmbeddingModelSpec(spec); EmbeddingInferenceErrorCode(err) != EmbeddingInferenceCodeInternal {
				t.Fatalf("期望 INFERENCE_INTERNAL，得到 %v", err)
			}
		})
	}
	if err := validateEmbeddingModelSpec(valid); err != nil {
		t.Fatalf("合法规格被拒: %v", err)
	}
}

// Two installs cannot run at once: the second caller gets the current snapshot.
func TestEnsureEmbeddingModelsIsSingleFlight(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	manager.embeddingModelsDir = t.TempDir()
	if !manager.beginEmbeddingModelsInstall() {
		t.Fatal("第一次安装应成功占位")
	}
	defer manager.endEmbeddingModelsInstall()
	_, err := manager.EnsureEmbeddingModels(context.Background())
	if EmbeddingInferenceErrorCode(err) != EmbeddingInferenceCodeUnavailable || !strings.Contains(err.Error(), "进行中") {
		t.Fatalf("期望「安装已在进行中」，得到 %v", err)
	}
}

// Without a configured model directory there is nothing to install into.
func TestEnsureEmbeddingModelsRequiresModelsDirectory(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	if _, err := manager.EnsureEmbeddingModels(context.Background()); EmbeddingInferenceErrorCode(err) != EmbeddingInferenceCodeUnavailable {
		t.Fatalf("期望 INFERENCE_UNAVAILABLE，得到 %v", err)
	}
}

// The whole pipeline: specs from the embedding plugin → resumable verified
// download → authoritative re-check → embedding_models row → progress events.
func TestEnsureEmbeddingModelsInstallsVerifiesAndRecords(t *testing.T) {
	data := embeddingModelFixture(2048)

	var emitted []LocalLibraryEvent
	var emittedMu sync.Mutex
	manager, session := newIndexedTestLibrary(t, func(event LocalLibraryEvent) {
		emittedMu.Lock()
		emitted = append(emitted, event)
		emittedMu.Unlock()
	})
	modelsDir := t.TempDir()

	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")
	// 声明与下载都是宿主自己的事：插件只负责声明。直接把声明注入管理器即可，
	// 不必为了装模型把推理插件拉起来。
	manager.embeddingModelsDir = modelsDir
	manager.embeddingModelsHTTP = server.Client()
	manager.embeddingModelsSpecs = func(context.Context) ([]EmbeddingInferenceModel, error) {
		return []EmbeddingInferenceModel{spec}, nil
	}

	status, err := manager.EnsureEmbeddingModels(context.Background())
	if err != nil {
		t.Fatalf("EnsureEmbeddingModels: %v", err)
	}
	if status.State != EmbeddingModelsStateReady || status.ErrorText != "" {
		t.Fatalf("安装状态不符: %+v", status)
	}
	if len(status.Files) != 1 || status.Files[0].State != EmbeddingModelFileStateInstalled {
		t.Fatalf("文件状态不符: %+v", status.Files)
	}
	if status.UpdatedAt <= 0 {
		t.Error("快照应带更新时间")
	}
	if _, err := os.Stat(filepath.Join(modelsDir, "model_q4.onnx")); err != nil {
		t.Fatalf("模型应已就位: %v", err)
	}

	records, err := session.store.listEmbeddingModels(session.ctx)
	if err != nil {
		t.Fatalf("listEmbeddingModels: %v", err)
	}
	if len(records) != 1 || records[0].ID != spec.ID || records[0].SHA256 != spec.SHA256 {
		t.Fatalf("embedding_models 记录不符: %+v", records)
	}
	if records[0].License != spec.License || records[0].Source != spec.Source || records[0].InstalledAt <= 0 {
		t.Fatalf("embedding_models 应记录许可、来源与安装时间: %+v", records[0])
	}

	emittedMu.Lock()
	defer emittedMu.Unlock()
	var sawProgress, sawReady bool
	for _, event := range emitted {
		if event.Kind != embeddingModelsEventKind || event.EmbeddingModels == nil {
			continue
		}
		switch event.EmbeddingModels.State {
		case EmbeddingModelsStateDownloading:
			sawProgress = true
		case EmbeddingModelsStateReady:
			sawReady = true
		}
	}
	if !sawProgress || !sawReady {
		t.Fatalf("应发出下载中与完成两类进度事件（共 %d 条）", len(emitted))
	}
}

// 换档位时宿主会叫停在跑的下载：那条正在写的连接必须立刻断开，字节留在 .part 里，
// 快照落成 paused 而不是 failed——后者会让界面把「换了个档位」显示成「安装失败」。
func TestEnsureEmbeddingModelsPausesOnVariantSwitch(t *testing.T) {
	// 1 MiB：够跨过 512 KiB 的上报步长，让暂停发生在「写了一半」而不是「还没开始」。
	data := embeddingModelFixture(1 << 20)

	streaming := make(chan struct{})
	var streamingOnce sync.Once
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("Content-Length", strconv.Itoa(len(data)))
		writer.WriteHeader(http.StatusOK)
		_, _ = writer.Write(data[:len(data)/2])
		if flusher, ok := writer.(http.Flusher); ok {
			flusher.Flush()
		}
		streamingOnce.Do(func() { close(streaming) })
		// 故意不结束：只有客户端取消才能让这一路返回，正好证明暂停能打断「卡在流里」的下载。
		<-request.Context().Done()
	}))
	defer server.Close()

	manager := NewManager(t.TempDir(), nil)
	modelsDir := t.TempDir()
	spec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")
	manager.embeddingModelsDir = modelsDir
	manager.embeddingModelsHTTP = server.Client()
	manager.embeddingModelsSpecs = func(context.Context) ([]EmbeddingInferenceModel, error) {
		return []EmbeddingInferenceModel{spec}, nil
	}

	type outcome struct {
		status EmbeddingModelsStatus
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		status, err := manager.EnsureEmbeddingModels(context.Background())
		done <- outcome{status: status, err: err}
	}()

	<-streaming
	partPath := filepath.Join(modelsDir, ".tmp", "model_q4.onnx.part")
	deadline := time.Now().Add(10 * time.Second)
	for embeddingModelPartSize(partPath) < int64(len(data)/2) {
		if time.Now().After(deadline) {
			t.Fatal("下载没有把字节写进 .part")
		}
		time.Sleep(5 * time.Millisecond)
	}

	manager.PauseEmbeddingModelsInstall("档位已切到 fp32 档，下载已暂停，已下载的进度已保留")

	var result outcome
	select {
	case result = <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("暂停后 EnsureEmbeddingModels 没有返回")
	}

	if code := EmbeddingInferenceErrorCode(result.err); code != EmbeddingInferenceCodeModelsPaused {
		t.Fatalf("期望 %s，得到 %q（%v）", EmbeddingInferenceCodeModelsPaused, code, result.err)
	}
	if result.status.State != EmbeddingModelsStatePaused {
		t.Fatalf("快照状态应为 paused，得到 %q", result.status.State)
	}
	if !strings.Contains(result.status.ErrorText, "fp32") {
		t.Fatalf("快照应保留暂停原因，得到 %q", result.status.ErrorText)
	}
	// 「暂停」与「失败」的区别就在这里：字节确实还在磁盘上。
	size := embeddingModelPartSize(partPath)
	if size <= 0 || size >= spec.SizeBytes {
		t.Fatalf(".part 应保留部分进度，实际 %d / %d 字节", size, spec.SizeBytes)
	}
	if len(result.status.Files) != 1 || result.status.Files[0].State != EmbeddingModelFileStatePending {
		t.Fatalf("暂停后没装好的行应退回 pending: %+v", result.status.Files)
	}
	if result.status.Files[0].InstalledBytes != size {
		t.Fatalf("快照应报告 .part 的真实字节 %d，得到 %d", size, result.status.Files[0].InstalledBytes)
	}
	// 单飞占位必须释放：否则暂停一次就再也点不动下载。
	if !manager.beginEmbeddingModelsInstall() {
		t.Fatal("暂停后应释放单飞占位")
	}
	manager.endEmbeddingModelsInstall()
}

// 暂停时「已装好的文件」不能被退回 pending：它们的 .part 早已改名成目标文件，
// 从磁盘上找不回「已完成」这个事实，只能沿用快照里的记录。
func TestEmbeddingModelPausedFilesKeepsInstalledRows(t *testing.T) {
	modelsDir := t.TempDir()
	done := embeddingModelTestSpec("model_q4.onnx", embeddingModelFixture(512), "https://example.test/a")
	half := embeddingModelTestSpec("vision_q4.onnx", embeddingModelFixture(1024), "https://example.test/b")
	current := []EmbeddingModelFileStatus{
		{ID: done.ID, File: done.File, Kind: done.Kind, State: EmbeddingModelFileStateInstalled, InstalledBytes: 512, TotalBytes: 512},
		{ID: half.ID, File: half.File, Kind: half.Kind, State: EmbeddingModelFileStateFailed, TotalBytes: 1024},
	}
	files := embeddingModelPausedFiles(current, []EmbeddingInferenceModel{done, half}, modelsDir)
	if files[0].State != EmbeddingModelFileStateInstalled || files[0].InstalledBytes != 512 {
		t.Fatalf("已装好的文件应保持 installed: %+v", files[0])
	}
	if files[1].State != EmbeddingModelFileStatePending || files[1].InstalledBytes != 0 {
		t.Fatalf("未装好的文件应退回 pending 且字节取自磁盘（此处无 .part，应为 0）: %+v", files[1])
	}
}

// 初始清单也要带 .part 的字节数：那是上一轮暂停/关应用留下的进度，界面不能显示成 0。
func TestEmbeddingModelFileStatusesReportsPartBytes(t *testing.T) {
	modelsDir := t.TempDir()
	data := embeddingModelFixture(1024)
	spec := embeddingModelTestSpec("model_q4.onnx", data, "https://example.test/model_q4.onnx")
	if err := os.MkdirAll(filepath.Join(modelsDir, ".tmp"), 0o755); err != nil {
		t.Fatalf("建临时目录: %v", err)
	}
	partPath := filepath.Join(modelsDir, ".tmp", "model_q4.onnx.part")
	if err := os.WriteFile(partPath, data[:256], 0o644); err != nil {
		t.Fatalf("写 .part: %v", err)
	}
	files := embeddingModelFileStatuses([]EmbeddingInferenceModel{spec}, modelsDir)
	if len(files) != 1 || files[0].State != EmbeddingModelFileStatePending || files[0].InstalledBytes != 256 {
		t.Fatalf("应报告 .part 的 256 字节: %+v", files)
	}
	// .part 比声明还大只可能是声明变了（换档位后的残留）：进度条不能超过 100%。
	if err := os.WriteFile(partPath, embeddingModelFixture(4096), 0o644); err != nil {
		t.Fatalf("写超额 .part: %v", err)
	}
	files = embeddingModelFileStatuses([]EmbeddingInferenceModel{spec}, modelsDir)
	if files[0].InstalledBytes != spec.SizeBytes {
		t.Fatalf("超额的 .part 应封顶在声明体积 %d，得到 %d", spec.SizeBytes, files[0].InstalledBytes)
	}
}

// 暂停正好落在「最后一个文件装完、校验还没开始」这一瞬：校验会重新取一遍声明，
// 拿到的是新档位的清单，量旧档文件必然 MODEL_MISSING。这里必须认暂停，否则一次换档
// 仍会被记成安装失败 —— 也就是这个缺陷原本的症状，只是窗口更窄。
func TestEnsureEmbeddingModelsPausesWhenVariantChangesBeforeVerify(t *testing.T) {
	data := embeddingModelFixture(512)

	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	manager := NewManager(t.TempDir(), nil)
	modelsDir := t.TempDir()
	oldSpec := embeddingModelTestSpec("model_q4.onnx", data, server.URL+"/model_q4.onnx")
	newSpec := embeddingModelTestSpec("model_fp32.onnx", data, server.URL+"/model_fp32.onnx")
	// 第一次调用给安装清单，第二次（VerifyEmbeddingModels 里那次）返回新档位并触发暂停。
	// 全程只有一个 goroutine，不必加锁。
	calls := 0
	manager.embeddingModelsSpecs = func(context.Context) ([]EmbeddingInferenceModel, error) {
		calls++
		if calls == 1 {
			return []EmbeddingInferenceModel{oldSpec}, nil
		}
		manager.PauseEmbeddingModelsInstall("档位已切到 fp32 档，下载已暂停，已下载的进度已保留")
		return []EmbeddingInferenceModel{newSpec}, nil
	}
	manager.embeddingModelsDir = modelsDir
	manager.embeddingModelsHTTP = server.Client()

	status, err := manager.EnsureEmbeddingModels(context.Background())
	if code := EmbeddingInferenceErrorCode(err); code != EmbeddingInferenceCodeModelsPaused {
		t.Fatalf("期望 %s，得到 %q（%v）", EmbeddingInferenceCodeModelsPaused, code, err)
	}
	if status.State != EmbeddingModelsStatePaused {
		t.Fatalf("快照状态应为 paused，得到 %q", status.State)
	}
	// 旧档那个文件是真装完了，不能被退回 pending：这些字节就是「已保留的进度」。
	if _, err := os.Stat(filepath.Join(modelsDir, "model_q4.onnx")); err != nil {
		t.Fatalf("旧档文件应已就位并保留: %v", err)
	}
	if len(status.Files) != 1 || status.Files[0].State != EmbeddingModelFileStateInstalled {
		t.Fatalf("已装好的旧档行应保持 installed: %+v", status.Files)
	}
}

// A failed download leaves the batch failed with the reason attached.
func TestEnsureEmbeddingModelsReportsFailure(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	manager.embeddingModelsDir = t.TempDir()
	manager.embeddingModelsHTTP = &http.Client{Timeout: 2 * time.Second}
	manager.embeddingModelsSpecs = func(context.Context) ([]EmbeddingInferenceModel, error) {
		data := embeddingModelFixture(256)
		spec := embeddingModelTestSpec("model_q4.onnx", data, "http://127.0.0.1:1/model_q4.onnx")
		return []EmbeddingInferenceModel{spec}, nil
	}

	status, err := manager.EnsureEmbeddingModels(context.Background())
	if EmbeddingInferenceErrorCode(err) != EmbeddingInferenceCodeDownloadFailed {
		t.Fatalf("期望 MODEL_DOWNLOAD_FAILED，得到 %v", err)
	}
	if status.State != EmbeddingModelsStateFailed || status.ErrorText == "" {
		t.Fatalf("失败快照不符: %+v", status)
	}
	if manager.EmbeddingModels().State != EmbeddingModelsStateFailed {
		t.Fatal("失败状态应留在快照里")
	}
}

// 校验就是冷启动时唯一的「磁盘真相」来源：结果必须落进安装快照，否则界面会一直停在
// 上一次运行的旧状态。
func TestVerifyEmbeddingModelsPublishesSnapshot(t *testing.T) {
	data := embeddingModelFixture(512)
	spec := embeddingModelTestSpec("model_q4.onnx", data, "https://example.test/model_q4.onnx")
	modelsDir := t.TempDir()

	// 校验是纯 Go 的：它只读插件声明与磁盘，不需要拉起推理插件。
	setupVerify := func(t *testing.T, specs []EmbeddingInferenceModel) *Manager {
		t.Helper()
		manager := NewManager(t.TempDir(), nil)
		manager.embeddingModelsDir = modelsDir
		manager.embeddingModelsSpecs = func(context.Context) ([]EmbeddingInferenceModel, error) {
			return specs, nil
		}
		return manager
	}

	t.Run("校验通过写成 ready", func(t *testing.T) {
		// 磁盘真相由宿主自己看：插件不再替宿主「汇报」模型装没装。
		if err := os.WriteFile(filepath.Join(modelsDir, spec.File), data, 0o644); err != nil {
			t.Fatalf("写入模型失败: %v", err)
		}
		manager := setupVerify(t, []EmbeddingInferenceModel{spec})

		if manager.EmbeddingModels().State == EmbeddingModelsStateReady {
			t.Fatal("校验之前不该是 ready")
		}
		if _, err := manager.VerifyEmbeddingModels(context.Background()); err != nil {
			t.Fatalf("VerifyEmbeddingModels: %v", err)
		}
		status := manager.EmbeddingModels()
		if status.State != EmbeddingModelsStateReady || status.ErrorText != "" {
			t.Fatalf("校验通过后快照应为 ready: %+v", status)
		}
		if len(status.Files) != 1 {
			t.Fatalf("应有一个文件: %+v", status.Files)
		}
		file := status.Files[0]
		if file.ID != spec.ID || file.State != EmbeddingModelFileStateInstalled {
			t.Fatalf("文件状态不符: %+v", file)
		}
		if file.InstalledBytes != spec.SizeBytes || file.TotalBytes != spec.SizeBytes {
			t.Fatalf("校验通过的文件应视为整体已下载: %+v", file)
		}
		if status.UpdatedAt <= 0 {
			t.Error("快照应带更新时间")
		}
	})

	t.Run("清单为空不谎报 ready", func(t *testing.T) {
		manager := setupVerify(t, nil)
		if _, err := manager.VerifyEmbeddingModels(context.Background()); err != nil {
			t.Fatalf("VerifyEmbeddingModels: %v", err)
		}
		if status := manager.EmbeddingModels(); status.State != EmbeddingModelsStateIdle {
			t.Fatalf("没有模型时应保持 idle: %+v", status)
		}
	})
}

func TestEmbeddingModelStoreRoundTrip(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	data := embeddingModelFixture(128)
	spec := embeddingModelTestSpec("model_q4.onnx", data, "https://example.test/model_q4.onnx")

	if err := store.upsertEmbeddingModel(ctx, embeddingModelRecordFor(spec, time.Now())); err != nil {
		t.Fatalf("upsertEmbeddingModel: %v", err)
	}
	// 同一 id 再次写入是更新，不是新增。
	updated := spec
	updated.Version = "q8"
	if err := store.upsertEmbeddingModel(ctx, embeddingModelRecordFor(updated, time.Now())); err != nil {
		t.Fatalf("upsertEmbeddingModel 更新: %v", err)
	}
	records, err := store.listEmbeddingModels(ctx)
	if err != nil {
		t.Fatalf("listEmbeddingModels: %v", err)
	}
	if len(records) != 1 || records[0].Version != "q8" || records[0].File != "model_q4.onnx" {
		t.Fatalf("记录不符: %+v", records)
	}
}

// 这一版真正的回归价值在「老库」：M023 之前的库没有 embedding_models 表，schema_version
// 还停在 22。只比对新库的常量等于什么都没测，所以这里把库降级回上一版的形状，再用真实的
// 开库路径（openStore → migrate → createUpgradeBackup）重新打开。
func TestMigrateCreatesEmbeddingModelsTable(t *testing.T) {
	const previousSchemaVersion = 22
	root := t.TempDir()
	// .mo-gallery 内部目录必须先存在：SQLite 不会替我们建它（openTestStore 同样先建）。
	if err := os.MkdirAll(internalPath(root), 0o700); err != nil {
		t.Fatalf("create internal dir: %v", err)
	}
	current, err := openStore(root)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	// 降级成上一版的库：删掉 M023 才引入的表，并把版本号写回去。
	if _, err := current.db.Exec(`DROP TABLE embedding_models`); err != nil {
		t.Fatalf("降级库失败: %v", err)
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
	var name string
	if err := reopened.db.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name='embedding_models'`).Scan(&name); err != nil {
		t.Fatalf("升级后 embedding_models 表仍不存在: %v", err)
	}
	version, needsMigration, err := readStoreSchemaVersion(reopened.db)
	if err != nil {
		t.Fatalf("读取 schema 版本失败: %v", err)
	}
	if version != currentSchemaVersion {
		t.Fatalf("升级后 schema 版本应为 %d（M023），得到 %d", currentSchemaVersion, version)
	}
	if needsMigration {
		t.Fatal("刚升级完的库不应还需要迁移")
	}
}
