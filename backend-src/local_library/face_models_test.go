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
	"strings"
	"sync"
	"testing"
	"time"
)

// faceModelFixture 造一段可复算的假权重。
func faceModelFixture(size int) []byte {
	data := make([]byte, size)
	for index := range data {
		data[index] = byte((index*31 + 7) % 251)
	}
	return data
}

func faceModelDigest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func faceModelTestSpec(file string, data []byte, source string) FaceInferenceModel {
	return FaceInferenceModel{
		ID:         strings.TrimSuffix(file, filepath.Ext(file)),
		Kind:       "detector",
		Version:    "test",
		File:       file,
		SizeBytes:  int64(len(data)),
		SHA256:     faceModelDigest(data),
		License:    "MIT",
		LicenseURL: "https://example.test/license",
		Source:     source,
	}
}

func newFaceModelInstallerTest(t *testing.T, dir string, client *http.Client) (*faceModelInstaller, *progressSink) {
	t.Helper()
	sink := &progressSink{}
	installer := &faceModelInstaller{
		modelsDir: dir,
		client:    client,
		onProgress: func(status FaceModelFileStatus) {
			sink.add(status)
		},
	}
	return installer, sink
}

// progressSink 记录下载器上报的每一帧进度。
type progressSink struct {
	mu       sync.Mutex
	statuses []FaceModelFileStatus
}

func (s *progressSink) add(status FaceModelFileStatus) {
	s.mu.Lock()
	s.statuses = append(s.statuses, status)
	s.mu.Unlock()
}

func (s *progressSink) states() []string {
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
func TestFaceModelInstallerDownloadsAndVerifies(t *testing.T) {
	data := faceModelFixture(4096)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := t.TempDir()
	installer, sink := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("yunet.onnx", data, server.URL+"/yunet.onnx")

	status, err := installer.install(context.Background(), spec)
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if status.State != FaceModelFileStateInstalled || status.InstalledBytes != int64(len(data)) {
		t.Fatalf("安装状态不符: %+v", status)
	}
	written, err := os.ReadFile(filepath.Join(dir, "yunet.onnx"))
	if err != nil {
		t.Fatalf("读取已安装模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("已安装的字节与下载内容不符")
	}
	if _, err := os.Stat(filepath.Join(dir, faceModelsTempDirName, "yunet.onnx"+faceModelsPartSuffix)); !os.IsNotExist(err) {
		t.Fatalf("校验通过后不应留下 .part: %v", err)
	}
	states := strings.Join(sink.states(), ",")
	for _, want := range []string{FaceModelFileStateDownloading, FaceModelFileStateVerifying, FaceModelFileStateInstalled} {
		if !strings.Contains(states, want) {
			t.Errorf("进度未上报 %s：%s", want, states)
		}
	}
}

// A corrupted download must never become a model: report the mismatch and drop
// the partial file so the next attempt starts clean.
func TestFaceModelInstallerRejectsHashMismatch(t *testing.T) {
	data := faceModelFixture(2048)
	corrupted := faceModelFixture(2048)
	corrupted[0] ^= 0xff // 同长度、不同内容
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(corrupted)
	}))
	defer server.Close()

	dir := t.TempDir()
	installer, _ := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("sface.onnx", data, server.URL+"/sface.onnx")

	_, err := installer.install(context.Background(), spec)
	if FaceInferenceErrorCode(err) != FaceInferenceCodeModelHashMismatch {
		t.Fatalf("期望 MODEL_HASH_MISMATCH，得到 %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "sface.onnx")); !os.IsNotExist(err) {
		t.Fatalf("校验失败不应产出模型文件: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, faceModelsTempDirName, "sface.onnx"+faceModelsPartSuffix)); !os.IsNotExist(err) {
		t.Fatalf("校验失败应删除 .part: %v", err)
	}
}

// An interrupted download resumes from the byte count already on disk.
func TestFaceModelInstallerResumesPartialDownload(t *testing.T) {
	data := faceModelFixture(8192)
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
	if err := os.MkdirAll(filepath.Join(dir, faceModelsTempDirName), 0o755); err != nil {
		t.Fatalf("创建 .tmp 失败: %v", err)
	}
	part := filepath.Join(dir, faceModelsTempDirName, "yunet.onnx"+faceModelsPartSuffix)
	if err := os.WriteFile(part, data[:offset], 0o644); err != nil {
		t.Fatalf("预置部分下载失败: %v", err)
	}

	installer, sink := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("yunet.onnx", data, server.URL+"/yunet.onnx")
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
	written, err := os.ReadFile(filepath.Join(dir, "yunet.onnx"))
	if err != nil {
		t.Fatalf("读取已安装模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("续传拼接后的字节不符")
	}
	if states := sink.states(); len(states) == 0 || states[0] != FaceModelFileStateDownloading {
		t.Fatalf("第一帧进度应报 downloading（含已有字节），实际 %v", states)
	}
}

// When the server ignores Range and answers 200, the partial file must be
// truncated: appending full content onto stale bytes would corrupt the model.
func TestFaceModelInstallerRestartsWhenServerIgnoresRange(t *testing.T) {
	data := faceModelFixture(6000)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, faceModelsTempDirName), 0o755); err != nil {
		t.Fatalf("创建 .tmp 失败: %v", err)
	}
	part := filepath.Join(dir, faceModelsTempDirName, "yunet.onnx"+faceModelsPartSuffix)
	if err := os.WriteFile(part, []byte("stale-partial-bytes"), 0o644); err != nil {
		t.Fatalf("预置残缺文件失败: %v", err)
	}

	installer, _ := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("yunet.onnx", data, server.URL+"/yunet.onnx")
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("install: %v", err)
	}
	written, err := os.ReadFile(filepath.Join(dir, "yunet.onnx"))
	if err != nil {
		t.Fatalf("读取已安装模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("服务器忽略 Range 时应从头重写")
	}
}

// A model that is already in place is reused without touching the network.
func TestFaceModelInstallerReusesVerifiedFile(t *testing.T) {
	data := faceModelFixture(1024)
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("已就位的模型不应触发下载")
	}))
	defer server.Close()

	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "yunet.onnx"), data, 0o644); err != nil {
		t.Fatalf("预置模型失败: %v", err)
	}
	installer, sink := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("yunet.onnx", data, server.URL+"/yunet.onnx")

	status, err := installer.install(context.Background(), spec)
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if status.State != FaceModelFileStateInstalled {
		t.Fatalf("复用时应直接是 installed，得到 %+v", status)
	}
	if states := strings.Join(sink.states(), ","); strings.Contains(states, FaceModelFileStateDownloading) {
		t.Fatalf("复用不应报下载状态：%s", states)
	}
	// 体积相符但内容不对的文件必须被换掉，而不是被当成已安装。
	if err := os.WriteFile(filepath.Join(dir, "yunet.onnx"), faceModelFixture(1024), 0o644); err != nil {
		t.Fatalf("写入坏模型失败: %v", err)
	}
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("替换坏模型失败: %v", err)
	}
	written, err := os.ReadFile(filepath.Join(dir, "yunet.onnx"))
	if err != nil {
		t.Fatalf("读取替换后的模型失败: %v", err)
	}
	if string(written) != string(data) {
		t.Fatal("体积相同但哈希不符的旧文件应被替换")
	}
}

// A directory squatting on the model path would make rename fail (or worse,
// delete a directory); report it instead and leave it alone.
func TestFaceModelInstallerRejectsDirectoryTarget(t *testing.T) {
	data := faceModelFixture(512)
	dir := t.TempDir()
	target := filepath.Join(dir, "yunet.onnx")
	if err := os.MkdirAll(target, 0o755); err != nil {
		t.Fatalf("创建占位目录失败: %v", err)
	}
	installer, _ := newFaceModelInstallerTest(t, dir, http.DefaultClient)
	spec := faceModelTestSpec("yunet.onnx", data, "https://example.test/yunet.onnx")

	_, err := installer.install(context.Background(), spec)
	if FaceInferenceErrorCode(err) != FaceInferenceCodeDownloadFailed {
		t.Fatalf("期望 MODEL_DOWNLOAD_FAILED，得到 %v", err)
	}
	if info, statErr := os.Stat(target); statErr != nil || !info.IsDir() {
		t.Fatalf("占位目录不应被改动: %v", statErr)
	}
}

// The model directory is created on demand (a fresh install has no models/face).
func TestFaceModelInstallerCreatesMissingDirectory(t *testing.T) {
	data := faceModelFixture(2048)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := filepath.Join(t.TempDir(), "models", "face")
	installer, _ := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("yunet.onnx", data, server.URL+"/yunet.onnx")
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("install: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "yunet.onnx")); err != nil {
		t.Fatalf("模型应落在新建目录里: %v", err)
	}
}

// A connection that dies mid-transfer must keep the .part for the next attempt
// and say the file is incomplete rather than silently installing it.
func TestFaceModelInstallerKeepsPartialOnTruncatedDownload(t *testing.T) {
	data := faceModelFixture(4000)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write(data)
	}))
	defer server.Close()

	dir := t.TempDir()
	installer, _ := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("yunet.onnx", data, server.URL+"/yunet.onnx")
	spec.SizeBytes = int64(len(data) + 4096) // 服务器给的比声明的少

	_, err := installer.install(context.Background(), spec)
	if FaceInferenceErrorCode(err) != FaceInferenceCodeDownloadFailed || !strings.Contains(err.Error(), "不完整") {
		t.Fatalf("期望「不完整」的 MODEL_DOWNLOAD_FAILED，得到 %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(dir, "yunet.onnx")); !os.IsNotExist(statErr) {
		t.Fatalf("不完整的下载不应就位: %v", statErr)
	}
	part := filepath.Join(dir, faceModelsTempDirName, "yunet.onnx"+faceModelsPartSuffix)
	info, statErr := os.Stat(part)
	if statErr != nil {
		t.Fatalf("应保留 .part 供续传: %v", statErr)
	}
	if info.Size() != int64(len(data)) {
		t.Fatalf(".part 体积应为 %d，得到 %d", len(data), info.Size())
	}
}

// The mirror override only rewrites the prefix; the hash is still enforced.
func TestFaceModelInstallerMirrorOverride(t *testing.T) {
	data := faceModelFixture(1500)
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		paths = append(paths, request.URL.Path)
		_, _ = writer.Write(data)
	}))
	defer server.Close()
	t.Setenv(FaceModelSourceEnv, server.URL+"/mirror/")

	dir := t.TempDir()
	installer, _ := newFaceModelInstallerTest(t, dir, server.Client())
	spec := faceModelTestSpec("yunet.onnx", data, "https://upstream.invalid/yunet.onnx")
	if _, err := installer.install(context.Background(), spec); err != nil {
		t.Fatalf("install: %v", err)
	}
	if len(paths) != 1 || paths[0] != "/mirror/yunet.onnx" {
		t.Fatalf("镜像覆盖后的路径不符: %v", paths)
	}
}

// A read-only model directory fails loudly instead of pretending to install.
func TestFaceModelInstallerFailsOnUnwritableDirectory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows 上目录只读不影响创建文件")
	}
	if os.Geteuid() == 0 {
		t.Skip("root 会绕过目录权限")
	}
	data := faceModelFixture(512)
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })

	installer, _ := newFaceModelInstallerTest(t, dir, http.DefaultClient)
	spec := faceModelTestSpec("yunet.onnx", data, "https://example.test/yunet.onnx")
	if _, err := installer.install(context.Background(), spec); err == nil {
		t.Fatal("只读目录应报错")
	}
}

// Specs come from the face plugin, so they are validated before touching the disk.
func TestValidateFaceModelSpec(t *testing.T) {
	valid := faceModelTestSpec("yunet.onnx", faceModelFixture(64), "https://example.test/yunet.onnx")

	cases := []struct {
		name   string
		mutate func(*FaceInferenceModel)
	}{
		{"空 id", func(spec *FaceInferenceModel) { spec.ID = " " }},
		{"空文件名", func(spec *FaceInferenceModel) { spec.File = "" }},
		{"文件名带目录", func(spec *FaceInferenceModel) { spec.File = "sub/yunet.onnx" }},
		{"文件名上跳目录", func(spec *FaceInferenceModel) { spec.File = "../yunet.onnx" }},
		{"缺少体积", func(spec *FaceInferenceModel) { spec.SizeBytes = 0 }},
		{"sha256 长度不对", func(spec *FaceInferenceModel) { spec.SHA256 = "abcd" }},
		{"sha256 不是十六进制", func(spec *FaceInferenceModel) { spec.SHA256 = strings.Repeat("z", 64) }},
		{"没有下载源", func(spec *FaceInferenceModel) { spec.Source = "file:///tmp/yunet.onnx" }},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			spec := valid
			testCase.mutate(&spec)
			if err := validateFaceModelSpec(spec); FaceInferenceErrorCode(err) != FaceInferenceCodeInternal {
				t.Fatalf("期望 INFERENCE_INTERNAL，得到 %v", err)
			}
		})
	}
	if err := validateFaceModelSpec(valid); err != nil {
		t.Fatalf("合法规格被拒: %v", err)
	}
}

// Two installs cannot run at once: the second caller gets the current snapshot.
func TestEnsureFaceModelsIsSingleFlight(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	manager.faceModelsDir = t.TempDir()
	if !manager.beginFaceModelsInstall() {
		t.Fatal("第一次安装应成功占位")
	}
	defer manager.endFaceModelsInstall()
	_, err := manager.EnsureFaceModels(context.Background())
	if FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable || !strings.Contains(err.Error(), "进行中") {
		t.Fatalf("期望「安装已在进行中」，得到 %v", err)
	}
}

// Without a configured model directory there is nothing to install into.
func TestEnsureFaceModelsRequiresModelsDirectory(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	if _, err := manager.EnsureFaceModels(context.Background()); FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable {
		t.Fatalf("期望 INFERENCE_UNAVAILABLE，得到 %v", err)
	}
}

// The whole Step 3 pipeline: specs from the face plugin → resumable verified
// download → authoritative re-check → face_models row → progress events.
func TestEnsureFaceModelsInstallsVerifiesAndRecords(t *testing.T) {
	data := faceModelFixture(2048)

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

	spec := faceModelTestSpec("yunet.onnx", data, server.URL+"/yunet.onnx")
	// 声明与下载都是宿主自己的事：插件只负责声明。直接把声明注入管理器即可，
	// 不必为了装模型把推理插件拉起来。
	manager.faceModelsDir = modelsDir
	manager.faceModelsHTTP = server.Client()
	manager.faceModelsSpecs = func(context.Context) ([]FaceInferenceModel, error) {
		return []FaceInferenceModel{spec}, nil
	}

	status, err := manager.EnsureFaceModels(context.Background())
	if err != nil {
		t.Fatalf("EnsureFaceModels: %v", err)
	}
	if status.State != FaceModelsStateReady || status.ErrorText != "" {
		t.Fatalf("安装状态不符: %+v", status)
	}
	if len(status.Files) != 1 || status.Files[0].State != FaceModelFileStateInstalled {
		t.Fatalf("文件状态不符: %+v", status.Files)
	}
	if status.UpdatedAt <= 0 {
		t.Error("快照应带更新时间")
	}
	if _, err := os.Stat(filepath.Join(modelsDir, "yunet.onnx")); err != nil {
		t.Fatalf("模型应已就位: %v", err)
	}

	records, err := session.store.listFaceModels(session.ctx)
	if err != nil {
		t.Fatalf("listFaceModels: %v", err)
	}
	if len(records) != 1 || records[0].ID != spec.ID || records[0].SHA256 != spec.SHA256 {
		t.Fatalf("face_models 记录不符: %+v", records)
	}
	if records[0].License != spec.License || records[0].Source != spec.Source || records[0].InstalledAt <= 0 {
		t.Fatalf("face_models 应记录许可、来源与安装时间: %+v", records[0])
	}

	emittedMu.Lock()
	defer emittedMu.Unlock()
	var sawProgress, sawReady bool
	for _, event := range emitted {
		if event.Kind != faceModelsEventKind || event.FaceModels == nil {
			continue
		}
		switch event.FaceModels.State {
		case FaceModelsStateDownloading:
			sawProgress = true
		case FaceModelsStateReady:
			sawReady = true
		}
	}
	if !sawProgress || !sawReady {
		t.Fatalf("应发出下载中与完成两类进度事件（共 %d 条）", len(emitted))
	}
}

// A failed download leaves the batch failed with the reason attached.
func TestEnsureFaceModelsReportsFailure(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	manager.faceModelsDir = t.TempDir()
	manager.faceModelsHTTP = &http.Client{Timeout: 2 * time.Second}
	manager.faceModelsSpecs = func(context.Context) ([]FaceInferenceModel, error) {
		data := faceModelFixture(256)
		spec := faceModelTestSpec("yunet.onnx", data, "http://127.0.0.1:1/yunet.onnx")
		return []FaceInferenceModel{spec}, nil
	}

	status, err := manager.EnsureFaceModels(context.Background())
	if FaceInferenceErrorCode(err) != FaceInferenceCodeDownloadFailed {
		t.Fatalf("期望 MODEL_DOWNLOAD_FAILED，得到 %v", err)
	}
	if status.State != FaceModelsStateFailed || status.ErrorText == "" {
		t.Fatalf("失败快照不符: %+v", status)
	}
	if manager.FaceModels().State != FaceModelsStateFailed {
		t.Fatal("失败状态应留在快照里")
	}
}

// 校验就是冷启动时唯一的「磁盘真相」来源：结果必须落进安装快照，否则
// GetLocalFaceModels 会一直返回上一次运行的旧状态，界面停在「尚未安装」。
func TestVerifyFaceModelsPublishesSnapshot(t *testing.T) {
	data := faceModelFixture(512)
	spec := faceModelTestSpec("yunet.onnx", data, "https://example.test/yunet.onnx")
	modelsDir := t.TempDir()

	// 校验是纯 Go 的：它只读插件声明与磁盘，不需要拉起推理插件。
	setupVerify := func(t *testing.T, specs []FaceInferenceModel) *Manager {
		t.Helper()
		manager := NewManager(t.TempDir(), nil)
		manager.faceModelsDir = modelsDir
		manager.faceModelsSpecs = func(context.Context) ([]FaceInferenceModel, error) {
			return specs, nil
		}
		return manager
	}

	t.Run("校验通过写成 ready", func(t *testing.T) {
		// 磁盘真相由宿主自己看：插件不再替宿主「汇报」模型装没装。
		if err := os.WriteFile(filepath.Join(modelsDir, spec.File), data, 0o644); err != nil {
			t.Fatalf("写入模型失败: %v", err)
		}
		manager := setupVerify(t, []FaceInferenceModel{spec})

		if manager.FaceModels().State == FaceModelsStateReady {
			t.Fatal("校验之前不该是 ready")
		}
		if _, err := manager.VerifyFaceModels(context.Background()); err != nil {
			t.Fatalf("VerifyFaceModels: %v", err)
		}
		status := manager.FaceModels()
		if status.State != FaceModelsStateReady || status.ErrorText != "" {
			t.Fatalf("校验通过后快照应为 ready: %+v", status)
		}
		if len(status.Files) != 1 {
			t.Fatalf("应有一个文件: %+v", status.Files)
		}
		file := status.Files[0]
		if file.ID != spec.ID || file.State != FaceModelFileStateInstalled {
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
		if _, err := manager.VerifyFaceModels(context.Background()); err != nil {
			t.Fatalf("VerifyFaceModels: %v", err)
		}
		if status := manager.FaceModels(); status.State != FaceModelsStateIdle {
			t.Fatalf("没有模型时应保持 idle: %+v", status)
		}
	})
}

func TestFaceModelStoreRoundTrip(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	data := faceModelFixture(128)
	spec := faceModelTestSpec("yunet.onnx", data, "https://example.test/yunet.onnx")

	if err := store.upsertFaceModel(ctx, faceModelRecordFor(spec, time.Now())); err != nil {
		t.Fatalf("upsertFaceModel: %v", err)
	}
	// 同一 id 再次写入是更新，不是新增。
	updated := spec
	updated.Version = "next"
	if err := store.upsertFaceModel(ctx, faceModelRecordFor(updated, time.Now())); err != nil {
		t.Fatalf("upsertFaceModel 更新: %v", err)
	}
	records, err := store.listFaceModels(ctx)
	if err != nil {
		t.Fatalf("listFaceModels: %v", err)
	}
	if len(records) != 1 || records[0].Version != "next" || records[0].File != "yunet.onnx" {
		t.Fatalf("记录不符: %+v", records)
	}
}

// M020 must exist and the version must have moved with it.
func TestMigrateCreatesFaceModelsTable(t *testing.T) {
	store := openTestStore(t)
	var name string
	if err := store.db.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name='face_models'`).Scan(&name); err != nil {
		t.Fatalf("face_models 表未创建: %v", err)
	}
	// 第二个返回值是「还需要迁移吗」；新库应已是最新版本、无事可做。
	version, needsMigration, err := readStoreSchemaVersion(store.db)
	if err != nil {
		t.Fatalf("读取 schema 版本失败: %v", err)
	}
	if version != currentSchemaVersion {
		t.Fatalf("schema 版本应为 %d（M020），得到 %d", currentSchemaVersion, version)
	}
	if needsMigration {
		t.Fatal("刚迁移完的库不应还需要迁移")
	}
}
