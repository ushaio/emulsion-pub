package storage_plugins

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestEmbeddingImageValidation(t *testing.T) {
	cases := []struct {
		name  string
		image EmbeddingImage
		want  string
	}{
		{name: "ok", image: EmbeddingImage{Width: 2, Height: 2, RGB: make([]byte, 12)}},
		{name: "too large", image: EmbeddingImage{Width: EmbeddingMaxEdge + 1, Height: 1, RGB: make([]byte, 3)}, want: "outside"},
		{name: "wrong buffer", image: EmbeddingImage{Width: 2, Height: 2, RGB: make([]byte, 11)}, want: "expected"},
		{name: "zero", image: EmbeddingImage{}, want: "outside"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			err := test.image.validate()
			if test.want == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("want %q, got %v", test.want, err)
			}
		})
	}
}

// embeddingTestSpec 是一份「除了被测字段以外全都合法」的模型声明：合法的基线让每个
// 用例只暴露它自己那一处错误，而不是被更早的检查先拦下。注意这里**故意不写 version**：
// embedding@1 不声明逐文件版本，编码器的身份由整份声明的 revision+variant 决定。
func embeddingTestSpec(id string) EmbeddingModelSpec {
	return EmbeddingModelSpec{
		ID:        id,
		Kind:      "text",
		File:      id + ".onnx",
		SizeBytes: 1,
		SHA256:    strings.Repeat("a", 64),
		License:   "Apache-2.0",
		Source:    "https://example.test/" + id + ".onnx",
	}
}

func embeddingTestSpecs(first, second EmbeddingModelSpec) EmbeddingModelSpecs {
	return EmbeddingModelSpecs{
		Protocol: EmbeddingProtocol,
		Engine:   EmbeddingEngine{Name: "x", Version: "1"},
		Dims:     EmbeddingDims{Native: 768, Default: 256, Choices: []int{768, 256, 128}},
		Grid:     EmbeddingGrid{Default: 4, Min: 2},
		Prompts:  []string{"searchQuery", "document"},
		License:  EmbeddingLicense{License: "Apache-2.0", LicenseURL: "https://example.test/license"},
		Models:   []EmbeddingModelSpec{first, second},
	}
}

func TestEmbeddingEngineRejectsBadModelDeclaration(t *testing.T) {
	text := func() EmbeddingModelSpec { return embeddingTestSpec("text") }
	vision := func() EmbeddingModelSpec {
		spec := embeddingTestSpec("vision")
		spec.Kind = "vision"
		return spec
	}
	type declarationCase struct {
		name string
		spec EmbeddingModelSpecs
		want string
	}
	// 没有声明任何档位时必须被拒；其余字段都合法，这样拦下它的只能是「模型数量」这一条。
	emptyModels := embeddingTestSpecs(text(), vision())
	emptyModels.Models = nil
	cases := []declarationCase{{name: "no models", spec: emptyModels, want: "模型数量"}}
	add := func(name, want string, mutate func(*EmbeddingModelSpecs)) {
		specs := embeddingTestSpecs(text(), vision())
		mutate(&specs)
		cases = append(cases, declarationCase{name: name, spec: specs, want: want})
	}
	add("protocol mismatch", "协议版本", func(specs *EmbeddingModelSpecs) { specs.Protocol = 2 })
	add("engine name is required", "算法名称", func(specs *EmbeddingModelSpecs) { specs.Engine.Name = " " })
	add("prompt menu is required", "提示词", func(specs *EmbeddingModelSpecs) { specs.Prompts = nil })
	add("dims are required", "向量维度", func(specs *EmbeddingModelSpecs) { specs.Dims = EmbeddingDims{} })
	add("default dim must be declared", "默认维度", func(specs *EmbeddingModelSpecs) { specs.Dims.Default = 64 })
	add("grid must be usable", "网格", func(specs *EmbeddingModelSpecs) { specs.Grid = EmbeddingGrid{Default: 1, Min: 2} })
	add("text tower missing", "text", func(specs *EmbeddingModelSpecs) { specs.Models[0].Kind = "audio" })
	add("vision tower missing", "vision", func(specs *EmbeddingModelSpecs) { specs.Models[1].Kind = "tokenizer" })
	add("unknown kind", "类型无效", func(specs *EmbeddingModelSpecs) { specs.Models[0].Kind = "encoder" })
	add("model id is required", "id 无效", func(specs *EmbeddingModelSpecs) { specs.Models[0].ID = "" })
	add("file must be a bare name", "简单文件名", func(specs *EmbeddingModelSpecs) { specs.Models[0].File = "sub/a.onnx" })
	add("file must not climb out", "简单文件名", func(specs *EmbeddingModelSpecs) { specs.Models[1].File = "../a.onnx" })
	add("sha256 must be hex", "sha256", func(specs *EmbeddingModelSpecs) { specs.Models[0].SHA256 = strings.Repeat("z", 64) })
	add("sha256 must be full length", "sha256", func(specs *EmbeddingModelSpecs) { specs.Models[0].SHA256 = "abcd" })
	add("size is required", "体积", func(specs *EmbeddingModelSpecs) { specs.Models[0].SizeBytes = 0 })
	add("size is bounded", "上限", func(specs *EmbeddingModelSpecs) { specs.Models[0].SizeBytes = embeddingMaxModelBytes + 1 })
	add("declaration total is bounded", "总体积", func(specs *EmbeddingModelSpecs) {
		// 每个文件都合法，加起来超限：这正是放宽单文件上限之后需要单独挡的那一类。
		specs.Models = append(specs.Models, embeddingTestSpec("tokenizer"))
		for index := range specs.Models {
			specs.Models[index].SizeBytes = embeddingMaxModelBytes
		}
	})
	add("license is required", "许可", func(specs *EmbeddingModelSpecs) { specs.Models[0].License = " " })
	add("license url must travel over https", "许可地址", func(specs *EmbeddingModelSpecs) { specs.Models[0].LicenseURL = "http://example.test/license" })
	add("source must travel over https", "https", func(specs *EmbeddingModelSpecs) { specs.Models[0].Source = "http://example.test/a.onnx" })
	add("source is required", "https", func(specs *EmbeddingModelSpecs) { specs.Models[1].Source = "" })
	add("model count is bounded", "模型数量", func(specs *EmbeddingModelSpecs) {
		for index := 0; index < 15; index++ {
			specs.Models = append(specs.Models, embeddingTestSpec("extra"+string(rune('a'+index))))
		}
	})
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			err := validateEmbeddingModelSpecs("embedding-mock", test.spec)
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("want error containing %q, got %v", test.want, err)
			}
		})
	}

	if err := validateEmbeddingModelSpecs("embedding-mock", embeddingTestSpecs(text(), vision())); err != nil {
		t.Fatalf("合法规格被拒: %v", err)
	}

	// fp32 档的真实体积必须被接受。这三个数字就是 embedding-models.mjs 里 fp32 的
	// 外置权重，也是用户点「下载」时撞上的那一组：单文件上限曾经停在 512 MiB，
	// 于是整个引擎起不来、报成 INFERENCE_UNAVAILABLE。
	fp32Sizes := []int64{1084170240, 671026176, 32170510}
	fp32 := embeddingTestSpecs(text(), vision())
	fp32.Models = append(fp32.Models, embeddingTestSpec("tokenizer"))
	for index := range fp32.Models {
		fp32.Models[index].SizeBytes = fp32Sizes[index]
	}
	if err := validateEmbeddingModelSpecs("embedding-mock", fp32); err != nil {
		t.Fatalf("fp32 档被拒: %v", err)
	}
}

// embeddingMockManifest 是内联分帧 mock 插件的 manifest：能力集合与真实插件一致
// （三个能力缺一不可），另带 sqlite 数据目录权限，因为 mock 要往自己的私有目录写探针。
const embeddingMockManifest = `{"id":"embedding-mock","version":"1.0.0","coreApiVersion":"1","name":"Embedding mock","runtime":{"type":"node","version":"node22","entry":"index.mjs"},"platforms":["windows-amd64","darwin-amd64","darwin-arm64","linux-amd64","linux-arm64"],"contributions":[{"domain":"embedding","apiVersion":"1","capabilities":["embedding.models","embedding.text","embedding.image"]}],"permissions":["sqlite:data:read-write","addons:onnx"],"sqlite":{"databases":["cache.sqlite"],"quotaBytes":8388608}}`

// embeddingMockScript 走真实的分帧传输、读真实的环境变量，于是分帧、权限开关、能力派生
// 出来的环境变量都被真正执行到，而不是被替身糊过去。
//
// `const UNSUPPORTED = [];` 是留给测试的开关：把方法名填进去，插件就按**今天真实插件的样子**
// 回 UNSUPPORTED（分词器未接入），用来验证宿主不会把错误当成功。
//
// 响应体形状是与插件 `embedding@1` 约定好的成功形状：
// `{embedding: []float32, norm: float64, dim: int}`。norm 是未归一化向量的模长，宿主按需做
// L2 归一化；img 侧这里把 grid 回填成 norm，正是为了让用例能证明「grid 确实装在 image 对象里、
// 默认值也确实由宿主补齐」。
const embeddingMockScript = `import process from 'node:process';
import fs from 'node:fs';
const manifest = ` + embeddingMockManifest + `;
const UNSUPPORTED = [];
const HASH = 'a'.repeat(64);
const DEFAULT_DIM = 256;
const spec = {
  protocol: 1,
  engine: { name: 'embedding-mock', version: '1.0.0' },
  revision: 'test-revision',
  variant: 'q4',
  dims: { native: 768, default: DEFAULT_DIM, choices: [768, 256, 128] },
  grid: { default: 4, min: 2 },
  prompts: ['searchQuery', 'document'],
  license: { license: 'Apache-2.0', licenseUrl: 'https://example.invalid/apache' },
  models: [
    { id: 'text-q4', kind: 'text', file: 'model_q4.onnx', sizeBytes: 4096, sha256: HASH, license: 'Apache-2.0', licenseUrl: 'https://example.invalid/apache', source: 'https://example.invalid/model_q4.onnx' },
    { id: 'vision-q4', kind: 'vision', file: 'vision_encoder_q4.onnx', sizeBytes: 2048, sha256: HASH, license: 'Apache-2.0', licenseUrl: 'https://example.invalid/apache', source: 'https://example.invalid/vision_encoder_q4.onnx' },
  ],
};
if (process.env.MO_PREVIEW_SECRET || process.env.NODE_OPTIONS) throw Error('leaked environment');
if (!process.env.MO_GALLERY_EMBEDDING_MODELS || !process.env.MO_GALLERY_EMBEDDING_RUNTIME) throw Error('missing embedding environment');
function writeFrame(type, payload) {
  const header = Buffer.alloc(5);
  header.writeUInt32BE(payload.length + 1, 0);
  header.writeUInt8(type, 4);
  process.stdout.write(Buffer.concat([header, payload]));
}
const control = object => writeFrame(0, Buffer.from(JSON.stringify(object), 'utf8'));
const dataFrame = (id, offset, bytes) => {
  const idBytes = Buffer.from(id, 'ascii');
  const head = Buffer.alloc(1 + idBytes.length + 4);
  head.writeUInt8(idBytes.length, 0);
  idBytes.copy(head, 1);
  head.writeUInt32BE(offset, 1 + idBytes.length);
  writeFrame(1, Buffer.concat([head, bytes]));
};
let buffer = Buffer.alloc(0);
const blobs = new Map();
const waiting = new Map();
function handleControl(message) {
  if (message.method === 'plugin.getManifest') return control({ jsonrpc: '2.0', id: message.id, result: manifest });
  if (message.method === 'embedding.getModelSpecs') return control({ jsonrpc: '2.0', id: message.id, result: spec });
  if (message.method === 'embedding.health') return control({ jsonrpc: '2.0', id: message.id, result: { engine: spec.engine, protocol: 1, node: process.version, platform: process.platform, arch: process.arch, modelsDirectory: process.env.MO_GALLERY_EMBEDDING_MODELS, models: spec.models.map(item => ({ file: item.file, kind: item.kind, present: false, sizeMatches: false })), ready: false } });
  if (UNSUPPORTED.includes(message.method)) return control({ jsonrpc: '2.0', id: message.id, error: { code: 'UNSUPPORTED', message: '分词器尚未接入' } });
  if (message.method === 'embedding.text') {
    const dim = message.params.dim === undefined ? DEFAULT_DIM : message.params.dim;
    return control({ jsonrpc: '2.0', id: message.id, result: { embedding: [0, 0.25, 0.5, 0.75], norm: 12.5, dim } });
  }
  if (message.method === 'embedding.image') {
    const declared = message.params.image.blob;
    if (declared.id !== 'image') throw Error('unexpected blob id');
    if (declared.length !== message.params.image.width * message.params.image.height * 3) throw Error('declared length mismatch');
    if (typeof message.params.image.grid !== 'number') throw Error('grid must travel inside the image object');
    waiting.set(declared.id, message);
    return;
  }
  control({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'method not found' } });
}
function handleData(payload) {
  const idLength = payload.readUInt8(0);
  const id = payload.subarray(1, 1 + idLength).toString('ascii');
  const offset = payload.readUInt32BE(1 + idLength);
  const chunk = payload.subarray(1 + idLength + 4);
  if (offset !== (blobs.get(id) || Buffer.alloc(0)).length) throw Error('out of order chunk');
  blobs.set(id, Buffer.concat([blobs.get(id) || Buffer.alloc(0), chunk]));
  const message = waiting.get(id);
  if (!message) return;
  const image = blobs.get(id);
  if (image.length !== message.params.image.blob.length) return;
  waiting.delete(id);
  blobs.delete(id);
  const dim = message.params.dim === undefined ? DEFAULT_DIM : message.params.dim;
  const grid = message.params.image.grid;
  return control({ jsonrpc: '2.0', id: message.id, result: { embedding: [message.params.image.width, message.params.image.height, grid, 1], norm: grid, dim } });
}
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 5) {
    const length = buffer.readUInt32BE(0);
    if (buffer.length < 5 + length - 1) return;
    const type = buffer.readUInt8(4);
    const payload = buffer.subarray(5, 5 + length - 1);
    buffer = buffer.subarray(5 + length - 1);
    if (type === 0) handleControl(JSON.parse(payload.toString('utf8')));
    else if (type === 1) handleData(payload);
    else throw Error('unknown frame type ' + type);
  }
});
`

// installEmbeddingWorkerMock 把一份内联 stub 放到「运行时目录」下的 lib/embedding-worker.mjs，
// 再用测试专属的路径覆盖指过去。于是启动路径、分帧传输、环境变量与二进制帧都照跑，但不需要
// 随包的 onnxruntime-node 与真实模型。unsupported 里列出的方法会回 UNSUPPORTED，用来覆盖
// 「错误不能被当成向量」这条路径。
func installEmbeddingWorkerMock(t *testing.T, unsupported ...string) *Manager {
	t.Helper()
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	// 开发者模式允许把系统 PATH 上的 Node 当运行时：测试可执行文件旁边没有随包 Node。
	manager.SetDeveloperMode(true)
	t.Cleanup(manager.StopAll)
	runtimeDir := t.TempDir()
	workerDir := filepath.Join(runtimeDir, "lib")
	if err := os.MkdirAll(workerDir, 0o700); err != nil {
		t.Fatal(err)
	}
	script := embeddingMockScript
	if len(unsupported) > 0 {
		quoted, err := json.Marshal(unsupported)
		if err != nil {
			t.Fatal(err)
		}
		script = strings.Replace(script, "const UNSUPPORTED = [];", "const UNSUPPORTED = "+string(quoted)+";", 1)
	}
	entry := filepath.Join(workerDir, "embedding-worker.mjs")
	if err := os.WriteFile(entry, []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	embeddingWorkerEntryOverride = entry
	t.Cleanup(func() { embeddingWorkerEntryOverride = "" })
	manager.SetEmbeddingRuntimeDir(runtimeDir)
	t.Setenv("MO_PREVIEW_SECRET", "must-not-inherit")
	return manager
}

func TestEmbeddingEngineRunsBuiltinWorker(t *testing.T) {
	manager := installEmbeddingWorkerMock(t)
	ctx := context.Background()
	engine, err := manager.EmbeddingEngine(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if engine.PluginID != embeddingBuiltinID {
		t.Fatalf("engine bound to %s, want %s", engine.PluginID, embeddingBuiltinID)
	}
	if !engine.runtime.framed {
		t.Fatal("embedding@1 must use the framed transport")
	}
	specs := engine.ModelSpecs()
	if len(specs.Models) != 2 || specs.Dims.Default != 256 || specs.Variant != "q4" {
		t.Fatalf("unexpected declaration: %+v", specs)
	}
	if !slices.Contains(specs.Prompts, "searchQuery") {
		t.Fatalf("prompt menu was not carried through: %v", specs.Prompts)
	}

	// The launch must grant exactly the directories the declaration asks for.
	args := strings.Join(engine.runtime.command.Args, " ")
	for _, expected := range []string{"--experimental-permission", "--allow-addons", "--max-old-space-size=512"} {
		if !strings.Contains(args, expected) {
			t.Fatalf("missing %s in %s", expected, args)
		}
	}
	// 运行时目录必须被授予：worker 自己的脚本与 onnxruntime-node 都在这棵树里。
	runtimeDir := filepath.Dir(filepath.Dir(embeddingWorkerEntryOverride))
	if !strings.Contains(args, "--allow-fs-read="+runtimeDir) || !strings.Contains(args, "--allow-fs-read="+manager.EmbeddingModelsDir()) {
		t.Fatalf("runtime/model directory not granted in %s", args)
	}

	health, err := engine.Health(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if health.Protocol != EmbeddingProtocol || health.ModelsDir != manager.EmbeddingModelsDir() {
		t.Fatalf("health did not report the granted model directory: %+v", health)
	}
	if len(health.Models) != 2 || health.Models[0].File != "model_q4.onnx" {
		t.Fatalf("health did not report the declared files: %+v", health.Models)
	}

	// 文本：声明过的 prompt + 非空文本走通，成功形状就是本轮的契约。
	vector, err := engine.Text(ctx, EmbeddingTextRequest{Prompt: "searchQuery", Text: "hello"})
	if err != nil {
		t.Fatal(err)
	}
	if len(vector.Embedding) != 4 || vector.Norm != 12.5 || vector.Dim != 256 {
		t.Fatalf("unexpected text vector: %+v", vector)
	}
	if short, err := engine.Text(ctx, EmbeddingTextRequest{Prompt: "searchQuery", Text: "hello", Dim: 128}); err != nil {
		t.Fatal(err)
	} else if short.Dim != 128 {
		t.Fatalf("requested dim was not forwarded: %+v", short)
	}

	// 宿主侧的参数校验必须发生在发请求之前：prompt 不在声明菜单里、文本为空、维度没声明，
	// 这三种都不该浪费一次进程往返。
	if _, err := engine.Text(ctx, EmbeddingTextRequest{Prompt: "invented", Text: "hello"}); err == nil || !strings.Contains(err.Error(), "prompt") {
		t.Fatalf("an undeclared prompt must be refused locally, got %v", err)
	}
	if _, err := engine.Text(ctx, EmbeddingTextRequest{Prompt: "searchQuery", Text: ""}); err == nil {
		t.Fatal("an empty text must be refused locally")
	}
	if _, err := engine.Text(ctx, EmbeddingTextRequest{Prompt: "searchQuery", Text: "hello", Dim: 99}); err == nil || !strings.Contains(err.Error(), "dim") {
		t.Fatalf("an undeclared dim must be refused locally, got %v", err)
	}

	// 图像：像素跟在控制帧之后作为数据帧发出，grid 装在 image 对象里；mock 把收到的 grid
	// 当成 norm 回填，于是默认值与显式值都能被断言到。
	image := EmbeddingImage{Width: 4, Height: 2, RGB: make([]byte, 4*2*3)}
	for index := range image.RGB {
		image.RGB[index] = byte(index)
	}
	embedded, err := engine.Image(ctx, EmbeddingImageRequest{Image: image})
	if err != nil {
		t.Fatal(err)
	}
	if embedded.Norm != 4 || embedded.Dim != 256 {
		t.Fatalf("the declared default grid was not applied: %+v", embedded)
	}
	if len(embedded.Embedding) != 4 || embedded.Embedding[2] != 4 {
		t.Fatalf("unexpected image vector: %+v", embedded)
	}
	if coarse, err := engine.Image(ctx, EmbeddingImageRequest{Image: image, Grid: 6, Dim: 128}); err != nil {
		t.Fatal(err)
	} else if coarse.Norm != 6 || coarse.Dim != 128 {
		t.Fatalf("grid/dim were not forwarded: %+v", coarse)
	}
	if _, err := engine.Image(ctx, EmbeddingImageRequest{Image: image, Grid: 1}); err == nil || !strings.Contains(err.Error(), "grid") {
		t.Fatalf("a grid below the declared minimum must be refused locally, got %v", err)
	}
	if _, err := engine.Image(ctx, EmbeddingImageRequest{Image: EmbeddingImage{Width: 2, Height: 2, RGB: make([]byte, 11)}}); err == nil {
		t.Fatal("a malformed pixel buffer must be refused locally")
	}

	manager.CloseEmbeddingEngine()
	if manager.embeddingRuntime != nil {
		t.Fatal("CloseEmbeddingEngine left the runtime registered")
	}
}

// embedding@1 今天的真实行为是 text/image 都回 UNSUPPORTED（分词器未接入）。宿主必须原样把
// 插件错误码交出去，而不是把空向量当成功——否则调用方会往库里写一堆零向量。
func TestEmbeddingEngineReportsUnsupported(t *testing.T) {
	manager := installEmbeddingWorkerMock(t, "embedding.text", "embedding.image")
	ctx := context.Background()
	engine, err := manager.EmbeddingEngine(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := engine.Text(ctx, EmbeddingTextRequest{Prompt: "searchQuery", Text: "hello"}); PluginFailureCode(err) != "UNSUPPORTED" {
		t.Fatalf("want the plugin's UNSUPPORTED code, got %v", err)
	}
	image := EmbeddingImage{Width: 2, Height: 2, RGB: make([]byte, 12)}
	if _, err := engine.Image(ctx, EmbeddingImageRequest{Image: image}); PluginFailureCode(err) != "UNSUPPORTED" {
		t.Fatalf("want the plugin's UNSUPPORTED code, got %v", err)
	}
}

// TestEmbeddingWorkerRealRuntime 是这条启动路径的验收证据：它用宿主真实的启动参数
// （权限开关、`MO_GALLERY_EMBEDDING_*` 环境变量与二进制帧）把随包的
// `runtime/inference/lib/embedding-worker.mjs` 拉起来，让真实的 `embedding-models.mjs`
// 声明穿过宿主的校验闸门，再打一次 health 与 text。
//
// 默认跳过：它要随包的 onnxruntime-node 原生 addon。`MO_GALLERY_EMBEDDING_SMOKE=1` 打开它。
func TestEmbeddingWorkerRealRuntime(t *testing.T) {
	if os.Getenv("MO_GALLERY_EMBEDDING_SMOKE") != "1" {
		t.Skip("set MO_GALLERY_EMBEDDING_SMOKE=1 to run the real embedding worker smoke")
	}
	runtimeDir := os.Getenv("MO_GALLERY_EMBEDDING_RUNTIME")
	if runtimeDir == "" {
		abs, err := filepath.Abs("../runtime/inference")
		if err != nil {
			t.Fatal(err)
		}
		runtimeDir = abs
	}
	if _, err := os.Stat(filepath.Join(runtimeDir, embeddingWorkerRelPath)); err != nil {
		t.Skipf("the bundled embedding worker is not staged: %v", err)
	}
	if _, err := os.Stat(filepath.Join(runtimeDir, "node_modules", "onnxruntime-node", "package.json")); err != nil {
		t.Skipf("the native onnxruntime staging is not installed: %v", err)
	}

	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager.SetDeveloperMode(true)
	manager.SetEmbeddingRuntimeDir(runtimeDir)
	t.Cleanup(manager.StopAll)
	ctx := context.Background()
	if status := manager.EmbeddingStatus(); !status.Available || status.EntryID != embeddingBuiltinID {
		t.Fatalf("the built-in worker must expose the embedding entry: %+v", status)
	}
	engine, err := manager.EmbeddingEngine(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// 声明来自 worker 自己的 embedding-models.mjs，宿主不猜档位：只要它穿过
	// validateEmbeddingModelSpecs，就说明「非空 + 数量上限 + 纯文件名 + sha256 hex + 体积上限 + https」
	// 这套通用约束对真实声明成立。
	specs := engine.ModelSpecs()
	if len(specs.Models) == 0 {
		t.Fatal("the real worker declared no models")
	}
	if specs.Engine.Name != "embeddinggemma-2" {
		t.Fatalf("the built-in worker must report the model name as its engine identity, got %q", specs.Engine.Name)
	}
	if len(specs.Prompts) == 0 || !slices.Contains(specs.Prompts, "searchQuery") {
		t.Fatalf("unexpected prompt menu from the real worker: %v", specs.Prompts)
	}
	if specs.Dims.Default <= 0 || !slices.Contains(specs.Dims.Choices, specs.Dims.Default) {
		t.Fatalf("unexpected dims from the real worker: %+v", specs.Dims)
	}
	kinds := make(map[string]bool, len(specs.Models))
	for _, spec := range specs.Models {
		if len(spec.SHA256) != 64 {
			t.Fatalf("%s has no real sha256: %q", spec.ID, spec.SHA256)
		}
		kinds[spec.Kind] = true
	}
	if !kinds["text"] || !kinds["vision"] {
		t.Fatalf("the real declaration must carry both towers: %v", kinds)
	}

	health, err := engine.Health(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if health.Engine.Name == "" || health.ModelsDir != manager.EmbeddingModelsDir() {
		t.Fatalf("health did not report the granted model directory: %+v", health)
	}
	if len(health.Models) != len(specs.Models) {
		t.Fatalf("health reported %d files, declaration has %d", len(health.Models), len(specs.Models))
	}

	// 模型没下载时不允许回一个零向量冒充成功：必须带着插件码如实失败。
	if _, err := engine.Text(ctx, EmbeddingTextRequest{Prompt: "searchQuery", Text: "hello"}); PluginFailureCode(err) == "" {
		t.Fatalf("a call without deployed models must surface a failure code, got %v", err)
	}

	manager.CloseEmbeddingEngine()
	if manager.embeddingRuntime != nil {
		t.Fatal("CloseEmbeddingEngine left the real runtime registered")
	}
}
