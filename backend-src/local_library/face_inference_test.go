package local_library

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"mo-gallery-desktop/storage_plugins"
)

// 人脸推理的替身。传输层（二进制帧、JSON-RPC 信封、进程生死）由 storage_plugins
// 自己的测试覆盖；这里替身直接实现 FaceInferenceEngine，因为 local_library 只关心
// 「流水线怎么用一个引擎」：懒启动、串行、空闲退出、错误码翻译。
//
// 替身保留了旧 sidecar 替身做过的两件事，好让 face_analyze_test / face_index_test
// 的断言不必改：
//   - 检测结果与特征向量经环境变量注入（faceInferenceFakeDetected / Embed）；
//   - 每次调用按 NDJSON 记一行到 faceInferenceFakeLog，供「调用序列」类断言读取。
const (
	faceInferenceFakeDetected = "MO_GALLERY_FACE_INFERENCE_FAKE_DETECTIONS"
	faceInferenceFakeEmbed    = "MO_GALLERY_FACE_INFERENCE_FAKE_EMBEDDING"
	// faceInferenceFakeLog 让替身把收到的请求逐行追加到文件里。旧替身是另一个进程，
	// 跨进程的调用序列只能这样从外部断言；现在替身在进程内，这个文件仍然是「送了哪张
	// 缓冲、embed 带的是哪些关键点」最直接的证据。
	faceInferenceFakeLog = "MO_GALLERY_FACE_INFERENCE_FAKE_LOG"
)

// 替身声明的引擎身份与模型清单。ID 与文件名必须与真实插件一致：face_index 的
// (model_id, model_version) 隔离键就写在 face_models 表里。
const (
	fakeFaceEngineName    = "emulsion-inference"
	fakeFaceEngineVersion = "0.1.0"
	fakeFaceModelsDir     = "fake-models"
)

// fakeFaceEngine 是一个可以按模式坏掉的引擎。
//
//	mode == ""       正常：检测结果与特征向量来自环境变量注入。
//	mode == "die"    每次调用都失败，且不带插件错误码（等价于进程没了）。
//	mode == "error"  每次调用都回插件错误码 MODEL_MISSING（插件还活着，只是这张算不了）。
//	mode == "silent" 收下不回，直到调用方取消。
type fakeFaceEngine struct {
	mode string

	mu     sync.Mutex
	closed bool
}

func (e *fakeFaceEngine) fail(ctx context.Context, method string) error {
	switch e.mode {
	case "silent":
		<-ctx.Done()
		return ctx.Err()
	case "die":
		// 不带插件码：翻译层会把它算成 INFERENCE_UNAVAILABLE，流水线据此中止整轮。
		return errors.New("人脸推理插件已退出")
	case "error":
		return storage_plugins.PluginFailureError(method, FaceInferenceCodeModelMissing, "模型缺失：face_recognition_sface_2021dec.onnx")
	}
	return ctx.Err()
}

func (e *fakeFaceEngine) Detect(ctx context.Context, image storage_plugins.FacesImage, scoreThreshold float64) (storage_plugins.FacesDetectResult, error) {
	if err := e.fail(ctx, "face.detect"); err != nil {
		return storage_plugins.FacesDetectResult{}, err
	}
	e.record("face.detect", map[string]any{
		"image":          fakeFaceImageParams(image),
		"scoreThreshold": scoreThreshold,
	})
	payload := os.Getenv(faceInferenceFakeDetected)
	if payload == "" {
		// 没有注入检测结果就等于「这张照片没有脸」。
		return storage_plugins.FacesDetectResult{}, nil
	}
	var result storage_plugins.FacesDetectResult
	if err := json.Unmarshal([]byte(payload), &result); err != nil {
		return storage_plugins.FacesDetectResult{}, storage_plugins.PluginFailureError("face.detect", FaceInferenceCodeInternal, err.Error())
	}
	return result, nil
}

func (e *fakeFaceEngine) Embed(ctx context.Context, image storage_plugins.FacesImage, landmarks [][2]float64) (storage_plugins.FacesEmbedResult, error) {
	if err := e.fail(ctx, "face.embed"); err != nil {
		return storage_plugins.FacesEmbedResult{}, err
	}
	e.record("face.embed", map[string]any{
		"image":     fakeFaceImageParams(image),
		"landmarks": landmarks,
	})
	payload := os.Getenv(faceInferenceFakeEmbed)
	if payload == "" {
		// [3,4] L2 归一化后是 [0.6,0.8]：face_analyze_test 直接断言这两个值。
		payload = `{"embedding":[3,4],"norm":5}`
	}
	var result storage_plugins.FacesEmbedResult
	if err := json.Unmarshal([]byte(payload), &result); err != nil {
		return storage_plugins.FacesEmbedResult{}, storage_plugins.PluginFailureError("face.embed", FaceInferenceCodeInternal, err.Error())
	}
	return result, nil
}

func (e *fakeFaceEngine) Health(ctx context.Context) (storage_plugins.FacesHealth, error) {
	if err := e.fail(ctx, "faces.health"); err != nil {
		return storage_plugins.FacesHealth{}, err
	}
	var health storage_plugins.FacesHealth
	if err := json.Unmarshal([]byte(e.healthPayload()), &health); err != nil {
		return storage_plugins.FacesHealth{}, err
	}
	return health, nil
}

// healthPayload 用 JSON 拼装：FacesHealth.Models 是匿名结构体，跨包写不出复合字面量，
// 而这样恰好走的是插件真实回包的同一条解码路径。替身永远没装模型（Present=false）。
func (e *fakeFaceEngine) healthPayload() string {
	var builder strings.Builder
	builder.WriteString(`{"engine":{"name":"` + fakeFaceEngineName + `","version":"` + fakeFaceEngineVersion + `"},"modelsDir":"` + fakeFaceModelsDir + `","models":[`)
	for index, spec := range e.ModelSpecs().Models {
		if index > 0 {
			builder.WriteByte(',')
		}
		fmt.Fprintf(&builder, `{"id":%q,"present":false,"sizeBytes":0,"expectedSizeBytes":%d}`, spec.ID, spec.SizeBytes)
	}
	builder.WriteString(`],"cache":{"entries":0,"bytes":0}}`)
	return builder.String()
}

func (e *fakeFaceEngine) ModelSpecs() storage_plugins.FacesModelSpecs {
	return storage_plugins.FacesModelSpecs{
		Protocol: 1,
		Engine:   storage_plugins.FacesEngine{Name: fakeFaceEngineName, Version: fakeFaceEngineVersion},
		Models: []storage_plugins.FacesModelSpec{
			{
				ID: "yunet", Kind: "detector", Version: "2026may", File: "face_detection_yunet_2026may.onnx",
				SizeBytes: 229738, SHA256: strings.Repeat("a", 64), License: "MIT",
				Source: "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2026may.onnx",
			},
			{
				ID: "sface", Kind: "recognizer", Version: "2021dec", File: "face_recognition_sface_2021dec.onnx",
				SizeBytes: 38696353, SHA256: strings.Repeat("b", 64), License: "Apache-2.0",
				Source: "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
			},
		},
	}
}

func (e *fakeFaceEngine) Close() error {
	e.mu.Lock()
	e.closed = true
	e.mu.Unlock()
	return nil
}

func (e *fakeFaceEngine) isClosed() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.closed
}

// record 把一次调用按 NDJSON 追加到 faceInferenceFakeLog。路径每次现读环境变量：
// 调用方是先建客户端、再 t.Setenv 的（faceAnalysisTestManager 就是这个顺序）。
func (e *fakeFaceEngine) record(method string, params any) {
	path := os.Getenv(faceInferenceFakeLog)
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

// fakeFaceImageParams 是送检缓冲记进日志的形状：像素用 base64，与旧 sidecar 的
// 二进制帧参数一一对应，face_analyze_test 直接把它解码回来核对尺寸与字节数。
func fakeFaceImageParams(image storage_plugins.FacesImage) map[string]any {
	return map[string]any{
		"width":  image.Width,
		"height": image.Height,
		"data":   base64.StdEncoding.EncodeToString(image.RGB),
	}
}

// fakeFaceInference 是替身工厂。它记下被拉起过几个引擎，并能让前 dead 个引擎一上场
// 就坏：「崩了之后会不会重起」「换回可用服务后能不能续跑」这类断言要靠它。
type fakeFaceInference struct {
	mu      sync.Mutex
	mode    string
	dead    int
	mutate  func(*fakeFaceEngine)
	starts  int
	engines []*fakeFaceEngine
}

func newFakeFaceInference(mode string, dead int, mutate func(*fakeFaceEngine)) *fakeFaceInference {
	return &fakeFaceInference{mode: mode, dead: dead, mutate: mutate}
}

func (p *fakeFaceInference) provide(_ context.Context) (FaceInferenceEngine, func(), error) {
	p.mu.Lock()
	p.starts++
	index := p.starts
	mode := p.mode
	if index <= p.dead {
		mode = "die"
	}
	mutate := p.mutate
	engine := &fakeFaceEngine{mode: mode}
	p.engines = append(p.engines, engine)
	p.mu.Unlock()
	if mutate != nil {
		mutate(engine)
	}
	stop := func() { _ = engine.Close() }
	return engine, stop, nil
}

func (p *fakeFaceInference) startCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.starts
}

// faceInferenceTestOptions 造一个把进程内替身接上来的客户端。名字与签名保留：调用方
// （face_analyze_test / face_index_test）只关心「给我一个能用的推理句柄」。
func faceInferenceTestOptions(t *testing.T, mode string, mutate func(*fakeFaceEngine)) *faceInferenceClient {
	t.Helper()
	return newFakeFaceClient(t, newFakeFaceInference(mode, 0, mutate))
}

func newFakeFaceClient(t *testing.T, factory *fakeFaceInference) *faceInferenceClient {
	t.Helper()
	client := newFaceInferenceClient(factory.provide)
	// 200ms 的空闲寿命：断言「空闲会退出」不必等生产的 5 分钟。
	client.timeout = 200 * time.Millisecond
	t.Cleanup(client.close)
	return client
}

func fakeFaceTestImage() faceAnalysisImage {
	return faceAnalysisImage{Width: 4, Height: 4, RGB: make([]byte, 4*4*3)}
}

func TestFaceInferenceLazyStartHealthAndIdleExit(t *testing.T) {
	factory := newFakeFaceInference("", 0, nil)
	client := newFakeFaceClient(t, factory)
	if client.isRunning() {
		t.Fatal("还没请求就不该有引擎")
	}
	health, err := client.health(context.Background())
	if err != nil {
		t.Fatalf("探活失败: %v", err)
	}
	if health.Engine != fakeFaceEngineName || health.EngineVer != fakeFaceEngineVersion {
		t.Fatalf("引擎标识应来自插件: %+v", health)
	}
	if health.Protocol != 1 {
		t.Fatalf("协议版本应为 1，得到 %d", health.Protocol)
	}
	if health.ModelsDir != fakeFaceModelsDir {
		t.Fatalf("模型目录应原样透传，得到 %q", health.ModelsDir)
	}
	if len(health.Models) != 2 {
		t.Fatalf("应把插件状态与声明合并成两个模型，得到 %d 个", len(health.Models))
	}
	for _, model := range health.Models {
		if model.Present {
			t.Fatalf("替身没装模型，%s 不该报 Present", model.ID)
		}
		if model.Kind == "" || model.File == "" || model.ExpectedSizeBytes == 0 {
			t.Fatalf("类型、文件名与期望体积应从插件声明补齐，得到 %+v", model)
		}
	}
	if factory.startCount() != 1 {
		t.Fatalf("应只拉起一个引擎，得到 %d", factory.startCount())
	}
	if !client.isRunning() {
		t.Fatal("探活之后引擎应在跑")
	}
	// 空闲到期后引擎退出：批量索引期间不反复重启，随手看两眼也不留常驻进程。
	deadline := time.Now().Add(3 * time.Second)
	for client.isRunning() && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if client.isRunning() {
		t.Fatal("空闲 200ms 之后引擎应已退出")
	}
}

// 插件自己回的错说明它还活着：引擎不该被丢掉，错误码要原样透传，流水线才会只把账
// 记在这一张照片上。
func TestFaceInferencePluginErrorKeepsEngine(t *testing.T) {
	client := faceInferenceTestOptions(t, "error", nil)
	_, err := client.detectFaces(context.Background(), fakeFaceTestImage(), 0.5)
	if FaceInferenceErrorCode(err) != FaceInferenceCodeModelMissing {
		t.Fatalf("应透传 MODEL_MISSING，得到 %v", err)
	}
	if !strings.Contains(err.Error(), "模型缺失") {
		t.Fatalf("插件给的说明不该被丢掉，得到 %v", err)
	}
	if !client.isRunning() {
		t.Fatal("插件回了错误码，引擎还活着，不该被丢掉")
	}
}

// 没有插件码的失败只能算「插件没了」：句柄必须把死引擎丢掉。
func TestFaceInferenceTransportFailureDropsEngine(t *testing.T) {
	client := faceInferenceTestOptions(t, "die", nil)
	_, err := client.detectFaces(context.Background(), fakeFaceTestImage(), 0.5)
	if FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable {
		t.Fatalf("引擎没了应报 INFERENCE_UNAVAILABLE，得到 %v", err)
	}
	if client.isRunning() {
		t.Fatal("死掉的引擎不该留在句柄里")
	}
}

// 丢掉死引擎之后下一次调用要能重新问宿主要一个：插件重启对流水线是透明的。
func TestFaceInferenceRestartsEngineAfterFailure(t *testing.T) {
	factory := newFakeFaceInference("", 1, nil)
	client := newFakeFaceClient(t, factory)
	image := fakeFaceTestImage()
	if _, err := client.detectFaces(context.Background(), image, 0.5); FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable {
		t.Fatalf("第一个引擎应报 INFERENCE_UNAVAILABLE，得到 %v", err)
	}
	if _, err := client.detectFaces(context.Background(), image, 0.5); err != nil {
		t.Fatalf("换一个引擎之后应成功: %v", err)
	}
	if factory.startCount() != 2 {
		t.Fatalf("应重起一个引擎，共拉起 %d 个", factory.startCount())
	}
}

// 取消在途请求会把引擎一起丢掉：一条卡住的管道不值得再信，而且调用方仍要能
// 用 errors.Is 问出底下的 context 错误（FaceInferenceError 必须留着错误链）。
func TestFaceInferenceCancelDropsEngine(t *testing.T) {
	client := faceInferenceTestOptions(t, "silent", nil)
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	_, err := client.detectFaces(ctx, fakeFaceTestImage(), 0.5)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("取消应能被 errors.Is 认出来，得到 %v", err)
	}
	if FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable {
		t.Fatalf("取消失败应算插件不可用，得到 %v", err)
	}
	if client.isRunning() {
		t.Fatal("被取消的引擎不该留在句柄里")
	}
}

func TestFaceInferenceCloseIsFinal(t *testing.T) {
	client := faceInferenceTestOptions(t, "", nil)
	if _, err := client.health(context.Background()); err != nil {
		t.Fatalf("探活失败: %v", err)
	}
	client.close()
	if client.isRunning() {
		t.Fatal("关闭之后不该还在跑")
	}
	if _, err := client.health(context.Background()); FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable {
		t.Fatalf("关闭之后应报 INFERENCE_UNAVAILABLE，得到 %v", err)
	}
}

// 管理器的生命周期：没插件时报不可用；接上之后能探活；关库只丢句柄不丢 provider，
// 所以重新接上还能再要一个引擎；关管理器则不再留句柄。
func TestManagerFaceInferenceLifecycle(t *testing.T) {
	manager := NewManager(t.TempDir(), nil)
	if _, err := manager.FaceInferenceHealth(context.Background()); FaceInferenceErrorCode(err) != FaceInferenceCodeUnavailable {
		t.Fatalf("没有插件时应报 INFERENCE_UNAVAILABLE，得到 %v", err)
	}
	factory := newFakeFaceInference("", 0, nil)
	manager.SetFaceInference(factory.provide, t.TempDir())
	health, err := manager.FaceInferenceHealth(context.Background())
	if err != nil {
		t.Fatalf("接上插件后应能探活: %v", err)
	}
	if health.Engine != fakeFaceEngineName {
		t.Fatalf("引擎标识不对: %+v", health)
	}
	client := manager.faceInferenceClient()
	if client == nil || !client.isRunning() {
		t.Fatal("探活之后管理器的句柄里应有活引擎")
	}
	if specs, err := manager.FaceModelSpecs(context.Background()); err != nil || len(specs) != 2 {
		t.Fatalf("模型声明应透传两个，得到 %d 个（%v）", len(specs), err)
	}

	manager.closeFaceInference()
	if manager.faceInferenceClient() != nil {
		t.Fatal("关库之后不该还留着句柄")
	}
	// 关库不代表插件被卸载：重新 SetFaceInference 之后还能要到一个新引擎。
	manager.SetFaceInference(factory.provide, t.TempDir())
	if _, err := manager.FaceInferenceHealth(context.Background()); err != nil {
		t.Fatalf("重新接上之后应能再探活: %v", err)
	}
	if factory.startCount() != 2 {
		t.Fatalf("应重新拉起一个引擎，共拉起 %d 个", factory.startCount())
	}

	if err := manager.Close(); err != nil {
		t.Fatalf("关闭管理器失败: %v", err)
	}
	if manager.faceInferenceClient() != nil {
		t.Fatal("关闭管理器之后不该还留着句柄")
	}
}
