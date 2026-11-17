package storage_plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestValidateManifestPermissions(t *testing.T) {
	cases := []struct {
		name     string
		manifest string
		want     string
	}{
		{
			name:     "network is registered",
			manifest: `{"id":"p1","version":"1.0.0","permissions":["network:configured-endpoint"]}`,
		},
		{
			name:     "unknown permission names the id",
			manifest: `{"id":"p2","version":"1.0.0","permissions":["sqlite:library:write"]}`,
			want:     "sqlite:library:write",
		},
		{
			name:     "unknown permission suggests updating",
			manifest: `{"id":"p3","version":"1.0.0","permissions":["fs:any"]}`,
			want:     "请更新 Desktop",
		},
		{
			name:     "duplicate permission",
			manifest: `{"id":"p4","version":"1.0.0","permissions":["sqlite:data:read","sqlite:data:read"]}`,
			want:     "duplicated",
		},
		{
			name:     "addons onnx is limited to faces",
			manifest: `{"id":"p5","version":"1.0.0","permissions":["addons:onnx"]}`,
			want:     "faces",
		},
		{
			name:     "sqlite block without capability",
			manifest: `{"id":"p6","version":"1.0.0","sqlite":{"databases":["cache.sqlite"]}}`,
			want:     "sqlite 能力",
		},
		{
			name:     "sqlite block with capability",
			manifest: `{"id":"p7","version":"1.0.0","permissions":["sqlite:data:read"],"sqlite":{"databases":["cache.sqlite"],"quotaBytes":1048576}}`,
		},
		{
			name:     "sqlite database name must be a bare file",
			manifest: `{"id":"p8","version":"1.0.0","permissions":["sqlite:data:read"],"sqlite":{"databases":["../escape.sqlite"]}}`,
			want:     "无效",
		},
		{
			name:     "sqlite quota is bounded",
			manifest: `{"id":"p9","version":"1.0.0","permissions":["sqlite:data:read"],"sqlite":{"databases":["c.sqlite"],"quotaBytes":9999999999}}`,
			want:     "配额",
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			var manifest Manifest
			if err := json.Unmarshal([]byte(test.manifest), &manifest); err != nil {
				t.Fatal(err)
			}
			err := validateManifestPermissions(manifest)
			if test.want == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("want error containing %q, got %v", test.want, err)
			}
		})
	}
}

func TestValidateFacesContribution(t *testing.T) {
	base := func(inner string) string {
		return `{"id":"faces-mock","version":"1.0.0","coreApiVersion":"1","runtime":{"type":"node","version":"node22","entry":"index.mjs"},` + inner + `}`
	}
	cases := []struct {
		name     string
		manifest string
		want     string
	}{
		{
			name:     "complete declaration",
			manifest: base(`"contributions":[{"domain":"faces","apiVersion":"1","capabilities":["faces.models","faces.detect","faces.embed"]}],"permissions":["sqlite:data:read-write","addons:onnx"]`),
		},
		{
			name:     "missing detect",
			manifest: base(`"contributions":[{"domain":"faces","apiVersion":"1","capabilities":["faces.models","faces.embed"]}],"permissions":["addons:onnx"]`),
			want:     "faces.detect",
		},
		{
			name:     "missing onnx permission",
			manifest: base(`"contributions":[{"domain":"faces","apiVersion":"1","capabilities":["faces.models","faces.detect","faces.embed"]}],"permissions":[]`),
			want:     "addons:onnx",
		},
		{
			name:     "network permission is not valid for faces",
			manifest: base(`"contributions":[{"domain":"faces","apiVersion":"1","capabilities":["faces.models","faces.detect","faces.embed"]}],"permissions":["addons:onnx","network:configured-endpoint"]`),
			want:     "network:configured-endpoint",
		},
		{
			name:     "executable plugin cannot host faces",
			manifest: `{"id":"faces-mock","version":"1.0.0","type":"executable","entry":"main","contributions":[{"domain":"faces","apiVersion":"1","capabilities":["faces.models","faces.detect","faces.embed"]}],"permissions":["addons:onnx"]}`,
			want:     "Node",
		},
		{
			name:     "wrong api version",
			manifest: base(`"contributions":[{"domain":"faces","apiVersion":"2","capabilities":["faces.models","faces.detect","faces.embed"]}],"permissions":["addons:onnx"]`),
			want:     "apiVersion",
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			var manifest Manifest
			if err := json.Unmarshal([]byte(test.manifest), &manifest); err != nil {
				t.Fatal(err)
			}
			err := normalizeManifest(&manifest)
			if test.want == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("want error containing %q, got %v", test.want, err)
			}
		})
	}
}

// facesMockManifest is the manifest of the inline framed mock plugin.
const facesMockManifest = `{"id":"faces-mock","version":"1.0.0","coreApiVersion":"1","name":"Faces mock","runtime":{"type":"node","version":"node22","entry":"index.mjs"},"platforms":["windows-amd64","darwin-amd64","darwin-arm64","linux-amd64","linux-arm64"],"contributions":[{"domain":"faces","apiVersion":"1","capabilities":["faces.models","faces.detect","faces.embed"]}],"permissions":["sqlite:data:read-write","addons:onnx"],"sqlite":{"databases":["cache.sqlite"],"quotaBytes":8388608}}`

// facesMockScript speaks the real binary frame transport and reads the real
// environment, so the framing, the permission flags and the capability-derived
// variables are all exercised rather than stubbed.
const facesMockScript = `import process from 'node:process';
import fs from 'node:fs';
const manifest = ` + facesMockManifest + `;
const HASH = 'a'.repeat(64);
const spec = {
  protocol: 1,
  engine: { name: 'faces-mock', version: '1.0.0' },
  models: [
    { id: 'yunet', kind: 'detector', version: '2026may', file: 'yunet.onnx', sizeBytes: 229738, sha256: HASH, license: 'MIT', licenseUrl: 'https://example.invalid/mit', source: 'https://example.invalid/yunet' },
    { id: 'sface', kind: 'recognizer', version: '2021dec', file: 'sface.onnx', sizeBytes: 38696353, sha256: HASH, license: 'Apache-2.0', licenseUrl: 'https://example.invalid/apache', source: 'https://example.invalid/sface' },
  ],
};
if (process.env.MO_PREVIEW_SECRET || process.env.NODE_OPTIONS) throw Error('leaked environment');
if (!process.env.MO_GALLERY_PLUGIN_DATA || !process.env.MO_GALLERY_FACE_MODELS || !process.env.MO_GALLERY_FACE_RUNTIME) throw Error('missing capability environment');
fs.writeFileSync(process.env.MO_GALLERY_PLUGIN_DATA + '/probe.txt', 'ok');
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
  if (message.method === 'faces.getModelSpecs') return control({ jsonrpc: '2.0', id: message.id, result: spec });
  if (message.method === 'faces.health') return control({ jsonrpc: '2.0', id: message.id, result: { engine: spec.engine, modelsDir: process.env.MO_GALLERY_FACE_MODELS, models: spec.models.map(item => ({ id: item.id, present: false, sizeBytes: 0, expectedSizeBytes: item.sizeBytes })), cache: { entries: blobs.size, bytes: 0 } } });
  if (message.method === 'face.detect' || message.method === 'face.embed') {
    const declared = message.params.image.blob;
    if (declared.length !== message.params.image.width * message.params.image.height * 3) throw Error('declared length mismatch');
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
  if (message.method === 'face.detect') {
    return control({ jsonrpc: '2.0', id: message.id, result: { width: message.params.image.width, height: message.params.image.height, paddedWidth: 640, paddedHeight: 640, faces: [{ score: 0.99, x: 10, y: 20, width: 30, height: 40, landmarks: [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]] }] } });
  }
  const landmarks = message.params.landmarks;
  if (!Array.isArray(landmarks) || landmarks.length !== 5) throw Error('landmarks missing');
  return control({ jsonrpc: '2.0', id: message.id, result: { embedding: Array.from({ length: 128 }, (_, index) => index / 128), norm: 12.5 } });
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

func installFacesMock(t *testing.T) (*Manager, PluginDescriptor) {
	t.Helper()
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager.SetDeveloperMode(true)
	t.Cleanup(manager.StopAll)
	source := t.TempDir()
	if err := os.WriteFile(filepath.Join(source, pluginManifestFileName), []byte(facesMockManifest), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "index.mjs"), []byte(facesMockScript), 0o600); err != nil {
		t.Fatal(err)
	}
	descriptor, err := manager.InstallPlugin(source)
	if err != nil {
		t.Fatal(err)
	}
	manager.SetFaceRuntimeDir(t.TempDir())
	t.Setenv("MO_PREVIEW_SECRET", "must-not-inherit")
	return manager, descriptor
}

func TestFacesEngineRunsFramedPlugin(t *testing.T) {
	manager, descriptor := installFacesMock(t)
	ctx := context.Background()
	engine, err := manager.FacesEngine(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if engine.PluginID != descriptor.ID {
		t.Fatalf("engine bound to %s, want %s", engine.PluginID, descriptor.ID)
	}
	if !engine.runtime.framed {
		t.Fatal("faces@1 must use the framed transport")
	}
	models := engine.ModelSpecs().Models
	if len(models) != 2 {
		t.Fatalf("expected 2 declared models, got %d", len(models))
	}
	if models[0].SHA256 != strings.Repeat("a", 64) {
		t.Fatalf("sha256 was not carried through: %q", models[0].SHA256)
	}

	// The launch must grant exactly the directories the declaration asks for.
	args := strings.Join(engine.runtime.command.Args, " ")
	for _, expected := range []string{"--experimental-permission", "--allow-addons", "--max-old-space-size=512"} {
		if !strings.Contains(args, expected) {
			t.Fatalf("missing %s in %s", expected, args)
		}
	}
	dataDir := filepath.Join(manager.pluginDir, descriptor.ID, "data")
	if !strings.Contains(args, "--allow-fs-read="+dataDir) || !strings.Contains(args, "--allow-fs-write="+dataDir) {
		t.Fatalf("data directory not granted in %s", args)
	}
	if !strings.Contains(args, "--allow-fs-read="+manager.FaceModelsDir()) {
		t.Fatalf("model directory not granted in %s", args)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "probe.txt")); err != nil {
		t.Fatalf("plugin could not write its private data directory: %v", err)
	}

	image := FacesImage{Width: 4, Height: 2, RGB: make([]byte, 4*2*3)}
	for index := range image.RGB {
		image.RGB[index] = byte(index)
	}
	detected, err := engine.Detect(ctx, image, 0.9)
	if err != nil {
		t.Fatal(err)
	}
	if len(detected.Faces) != 1 || detected.Faces[0].Score != 0.99 {
		t.Fatalf("unexpected detections: %+v", detected)
	}
	if detected.Faces[0].Landmarks[4] != [2]float64{9, 10} {
		t.Fatalf("landmarks were not decoded: %+v", detected.Faces[0].Landmarks)
	}
	embedded, err := engine.Embed(ctx, image, [][2]float64{{1, 2}, {3, 4}, {5, 6}, {7, 8}, {9, 10}})
	if err != nil {
		t.Fatal(err)
	}
	if len(embedded.Embedding) != 128 || embedded.Norm != 12.5 {
		t.Fatalf("unexpected embedding: %d dims, norm %v", len(embedded.Embedding), embedded.Norm)
	}
	if _, err := engine.Embed(ctx, image, [][2]float64{{1, 2}}); err == nil {
		t.Fatal("embedding with the wrong landmark count must fail")
	}
}

func TestFacesEngineGateOnPermissionsAndSwitch(t *testing.T) {
	manager, descriptor := installFacesMock(t)
	ctx := context.Background()
	if status := manager.FacesStatus(); !status.Available || status.PluginID != descriptor.ID || !status.Enabled {
		t.Fatalf("unexpected status: %+v", status)
	}
	if err := manager.SetPluginEnabled(descriptor.ID, false); err != nil {
		t.Fatal(err)
	}
	status := manager.FacesStatus()
	if status.Available {
		t.Fatalf("a disabled plugin must not expose the faces entry: %+v", status)
	}
	if !status.Installed || status.Enabled {
		t.Fatalf("status should report an installed but disabled plugin: %+v", status)
	}
	if _, err := manager.FacesEngine(ctx); err == nil {
		t.Fatal("a disabled plugin must not start")
	}
	if err := manager.SetPluginEnabled(descriptor.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.FacesEngine(ctx); err != nil {
		t.Fatal(err)
	}
	manager.CloseFacesEngine()
	if manager.facesRuntime != nil {
		t.Fatal("CloseFacesEngine left the runtime registered")
	}

	// An executable faces plugin is rejected at manifest normalisation time, so
	// nothing can be installed that the launch path would have to reject later.
	var manifest Manifest
	manifestText := `{"id":"faces-bad","version":"1.0.0","type":"executable","entry":"main","contributions":[{"domain":"faces","apiVersion":"1","capabilities":["faces.models","faces.detect","faces.embed"]}],"permissions":["addons:onnx"]}`
	if err := json.Unmarshal([]byte(manifestText), &manifest); err != nil {
		t.Fatal(err)
	}
	if err := normalizeManifest(&manifest); err == nil {
		t.Fatal("an executable faces plugin must be rejected")
	}
}

// facesTestSpec 是一份「除了被测字段以外全都合法」的模型声明：合法的基线让每个
// 用例只暴露它自己那一处错误，而不是被更早的检查先拦下。
func facesTestSpec(id string) FacesModelSpec {
	return FacesModelSpec{
		ID:        id,
		Kind:      "detector",
		Version:   "v",
		File:      id + ".onnx",
		SizeBytes: 1,
		SHA256:    strings.Repeat("a", 64),
		License:   "MIT",
		Source:    "https://example.test/" + id + ".onnx",
	}
}

func facesTestSpecs(first, second FacesModelSpec) FacesModelSpecs {
	return FacesModelSpecs{
		Protocol: 1,
		Engine:   FacesEngine{Name: "x", Version: "1"},
		Models:   []FacesModelSpec{first, second},
	}
}

func TestFacesEngineRejectsBadModelDeclaration(t *testing.T) {
	recognizer := func() FacesModelSpec {
		spec := facesTestSpec("b")
		spec.Kind = "recognizer"
		return spec
	}
	detector := func() FacesModelSpec { return facesTestSpec("a") }
	type declarationCase struct {
		name string
		spec FacesModelSpecs
		want string
	}
	cases := []declarationCase{{name: "no models", spec: FacesModelSpecs{Protocol: 1, Engine: FacesEngine{Name: "x", Version: "1"}}, want: "模型数量"}}
	add := func(name, want string, mutate func(*FacesModelSpecs)) {
		specs := facesTestSpecs(detector(), recognizer())
		mutate(&specs)
		cases = append(cases, declarationCase{name: name, spec: specs, want: want})
	}
	add("protocol mismatch", "协议版本", func(specs *FacesModelSpecs) { specs.Protocol = 2 })
	add("recognizer missing", "recognizer", func(specs *FacesModelSpecs) { specs.Models[1].Kind = "detector" })
	add("file must be a bare name", "简单文件名", func(specs *FacesModelSpecs) { specs.Models[0].File = "sub/a.onnx" })
	add("hash must be hex", "sha256", func(specs *FacesModelSpecs) { specs.Models[0].SHA256 = strings.Repeat("z", 64) })
	add("license is required", "许可", func(specs *FacesModelSpecs) { specs.Models[0].License = "" })
	add("source must travel over https", "https", func(specs *FacesModelSpecs) { specs.Models[0].Source = "http://example.test/a.onnx" })
	add("source is required", "https", func(specs *FacesModelSpecs) { specs.Models[1].Source = "" })
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			err := validateFacesModelSpecs("faces-mock", test.spec)
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("want error containing %q, got %v", test.want, err)
			}
		})
	}
}

type bufferWriteCloser struct {
	*bytes.Buffer
}

func (bufferWriteCloser) Close() error { return nil }

func TestFrameEncodingAndReassembly(t *testing.T) {
	stream := &bufferWriteCloser{Buffer: &bytes.Buffer{}}
	runtime := &pluginRuntime{stdin: stream, blobs: map[string]*pendingBlob{}, responses: map[int64]chan rpcResponse{}}
	if err := runtime.writeFrameLocked(frameTypeControl, []byte(`{"jsonrpc":"2.0"}`)); err != nil {
		t.Fatal(err)
	}
	if err := runtime.writeFrameLocked(frameTypeData, encodeDataFrame("image", 0, []byte{7, 8, 9})); err != nil {
		t.Fatal(err)
	}
	frame := stream.Bytes()
	if length := int(frame[0])<<24 | int(frame[1])<<16 | int(frame[2])<<8 | int(frame[3]); length != 1+len(`{"jsonrpc":"2.0"}`) {
		t.Fatalf("control frame length = %d", length)
	}
	if frame[4] != frameTypeControl {
		t.Fatalf("control frame type = %d", frame[4])
	}
	controlLength := 5 + len(`{"jsonrpc":"2.0"}`)
	if frame[controlLength+4] != frameTypeData {
		t.Fatalf("data frame type = %d", frame[controlLength+4])
	}

	channel := make(chan rpcResponse, 1)
	runtime.responses[7] = channel
	runtime.awaitBlob(&blobRef{ID: "image", Length: 5}, rpcResponse{ID: 7})
	if err := runtime.handleDataFrame(encodeDataFrame("image", 0, []byte{1, 2})); err != nil {
		t.Fatal(err)
	}
	select {
	case <-channel:
		t.Fatal("a partial blob must not complete the response")
	default:
	}
	if err := runtime.handleDataFrame(encodeDataFrame("image", 2, []byte{3, 4, 5})); err != nil {
		t.Fatal(err)
	}
	select {
	case response := <-channel:
		if !bytes.Equal(response.blobs["image"], []byte{1, 2, 3, 4, 5}) {
			t.Fatalf("reassembled blob = %v", response.blobs["image"])
		}
	default:
		t.Fatal("a complete blob must deliver the parked response")
	}
}

func TestFrameRejectsMalformedChunks(t *testing.T) {
	newRuntime := func() (*pluginRuntime, chan rpcResponse) {
		channel := make(chan rpcResponse, 1)
		runtime := &pluginRuntime{blobs: map[string]*pendingBlob{}, responses: map[int64]chan rpcResponse{7: channel}}
		runtime.awaitBlob(&blobRef{ID: "image", Length: 5}, rpcResponse{ID: 7})
		return runtime, channel
	}
	t.Run("unknown id", func(t *testing.T) {
		runtime, _ := newRuntime()
		if err := runtime.handleDataFrame(encodeDataFrame("other", 0, []byte{1})); err == nil {
			t.Fatal("unknown blob id must fail")
		}
	})
	t.Run("out of order", func(t *testing.T) {
		runtime, _ := newRuntime()
		if err := runtime.handleDataFrame(encodeDataFrame("image", 3, []byte{1})); err == nil {
			t.Fatal("a gap must fail")
		}
	})
	t.Run("exceeds declared length", func(t *testing.T) {
		runtime, _ := newRuntime()
		if err := runtime.handleDataFrame(encodeDataFrame("image", 0, []byte{1, 2, 3, 4, 5, 6})); err == nil {
			t.Fatal("oversized chunk must fail")
		}
	})
	t.Run("bad header", func(t *testing.T) {
		runtime, _ := newRuntime()
		if err := runtime.handleDataFrame([]byte{0}); err == nil {
			t.Fatal("an empty id must fail")
		}
	})
	t.Run("declared blob beyond the limit", func(t *testing.T) {
		runtime, _ := newRuntime()
		runtime.blobs = map[string]*pendingBlob{}
		runtime.awaitBlob(&blobRef{ID: "huge", Length: maxBlobBytes + 1}, rpcResponse{ID: 7})
		if _, ok := runtime.blobs["huge"]; ok {
			t.Fatal("an oversized declaration must be refused")
		}
	})
	t.Run("outbound blob id must be printable ascii", func(t *testing.T) {
		if err := validateOutboundBlob(outboundBlob{ID: "bad id", Data: []byte{1}}); err == nil {
			t.Fatal("ids with spaces must be refused")
		}
		if err := validateOutboundBlob(outboundBlob{ID: "ok", Data: make([]byte, maxBlobBytes+1)}); err == nil {
			t.Fatal("an oversized payload must be refused")
		}
	})
}

func TestFacesCapabilityArgsOrder(t *testing.T) {
	scope := capabilityScope{DataDir: "/data", LibraryDir: "/library", LibraryDB: "/library/library.db"}
	args := capabilityLaunchArgs([]string{permissionSQLiteDataRead, permissionSQLiteDataReadWrite, permissionSQLiteLibraryRead}, scope)
	want := []string{"--allow-fs-read=/data", "--allow-fs-write=/data", "--allow-fs-read=/library"}
	if !slices.Equal(args, want) {
		t.Fatalf("args = %v, want %v", args, want)
	}
	env := capabilityEnvironment([]string{permissionSQLiteDataRead, permissionSQLiteLibraryRead}, scope)
	if !slices.Contains(env, "MO_GALLERY_PLUGIN_DATA=/data") || !slices.Contains(env, "MO_GALLERY_LIBRARY_DB=/library/library.db") {
		t.Fatalf("env = %v", env)
	}
	// A read-only data permission must never widen to a write grant.
	readOnly := capabilityLaunchArgs([]string{permissionSQLiteDataRead}, scope)
	if slices.Contains(readOnly, "--allow-fs-write=/data") {
		t.Fatalf("read-only data permission granted write: %v", readOnly)
	}
}

func TestPluginDataDirUsesPluginID(t *testing.T) {
	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir, err := manager.pluginDataDir("faces-mock")
	if err != nil {
		t.Fatal(err)
	}
	if dir != filepath.Join(manager.pluginDir, "faces-mock", "data") {
		t.Fatalf("data dir = %s", dir)
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		t.Fatalf("data dir was not created: %v", err)
	}
	for _, bad := range []string{"", "..", "../escape", `a\b`, "a/b"} {
		if _, err := manager.pluginDataDir(bad); err == nil {
			t.Fatalf("plugin id %q must be refused", bad)
		}
	}
}

// syntheticFaceNoise 复刻插件侧 tests/helpers/host.mjs 的伪随机 RGB 生成器：同一个
// 种子给出同一批字节，于是「噪声里恰好冒出候选框」这件事两侧都能复现。
func syntheticFaceNoise(width, height int, seed uint32) []byte {
	rgb := make([]byte, width*height*3)
	state := seed
	for index := range rgb {
		state = (state*1103515245 + 12345) & 0x7fffffff
		rgb[index] = byte((state >> 16) & 0xff)
	}
	return rgb
}

// linkOrCopy 把模型权重借到测试的配置目录里：优先硬链接（同卷零成本），跨卷再退回复制。
func linkOrCopy(source, target string) error {
	if err := os.Link(source, target); err == nil {
		return nil
	}
	data, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	return os.WriteFile(target, data, 0o600)
}

// TestFacesPluginRealRuntime 是这次迁移的验收证据：它装的是**真的**
// `mo-gallery-plugin/plugins/faces`，用宿主真实的启动参数（权限开关、能力环境变量、二进制帧）
// 拉起来，再让真的 YuNet/SFace 权重在上面跑一遍。
//
// 默认跳过，因为它要三样普通 `go test` 不该要求的东西：隔壁插件仓的检出、约 39 MiB 的模型权重、
// 以及随包的 onnxruntime-node 原生 addon。`MO_GALLERY_FACE_SMOKE=1` 打开它。
func TestFacesPluginRealRuntime(t *testing.T) {
	if os.Getenv("MO_GALLERY_FACE_SMOKE") != "1" {
		t.Skip("set MO_GALLERY_FACE_SMOKE=1 to run the real faces plugin smoke")
	}
	pluginDir, err := filepath.Abs("../../mo-gallery-plugin/plugins/faces")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(pluginDir, pluginManifestFileName)); err != nil {
		t.Skipf("the faces plugin checkout is not next to this repository: %v", err)
	}
	runtimeDir := os.Getenv("MO_GALLERY_FACE_RUNTIME")
	if runtimeDir == "" {
		runtimeDir, err = filepath.Abs("../runtime/inference")
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(filepath.Join(runtimeDir, "node_modules", "onnxruntime-node", "package.json")); err != nil {
		t.Skipf("the native onnxruntime staging is not installed: %v", err)
	}
	modelsSource := os.Getenv("MO_GALLERY_FACE_MODELS_DIR")
	if modelsSource == "" {
		configDir, err := os.UserConfigDir()
		if err != nil {
			t.Skipf("cannot locate the user config directory: %v", err)
		}
		modelsSource = filepath.Join(configDir, "mo-gallery-desktop", "models", "face")
	}

	manager, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager.SetDeveloperMode(true)
	manager.SetFaceRuntimeDir(runtimeDir)
	t.Cleanup(manager.StopAll)
	descriptor, err := manager.InstallPlugin(pluginDir)
	if err != nil {
		t.Fatalf("installing the real faces plugin failed: %v", err)
	}
	ctx := context.Background()
	if status := manager.FacesStatus(); !status.Available || status.PluginID != descriptor.ID {
		t.Fatalf("the real plugin must expose the faces entry: %+v", status)
	}
	engine, err := manager.FacesEngine(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// 声明与实际启动参数都必须来自插件自己的 manifest，宿主不猜。
	specs := engine.ModelSpecs()
	if len(specs.Models) != 2 {
		t.Fatalf("expected the two declared models, got %d", len(specs.Models))
	}
	wantSize := map[string]int64{"yunet": 229738, "sface": 38696353}
	for _, spec := range specs.Models {
		if wantSize[spec.ID] != spec.SizeBytes {
			t.Fatalf("unexpected declared size for %s: %d", spec.ID, spec.SizeBytes)
		}
		if len(spec.SHA256) != 64 {
			t.Fatalf("%s has no real sha256: %q", spec.ID, spec.SHA256)
		}
		source := filepath.Join(modelsSource, spec.File)
		if _, err := os.Stat(source); err != nil {
			t.Skipf("the real %s weight is not installed in %s: %v", spec.ID, modelsSource, err)
		}
		// 权重是全局共享的（<配置目录>/models/face），这里借进测试的配置目录，绝不能改动原件。
		if err := linkOrCopy(source, filepath.Join(manager.FaceModelsDir(), spec.File)); err != nil {
			t.Fatal(err)
		}
	}

	health, err := engine.Health(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if health.Engine.Name == "" || health.ModelsDir != manager.FaceModelsDir() {
		t.Fatalf("health did not report the granted model directory: %+v", health)
	}
	for _, model := range health.Models {
		if !model.Present || model.SizeBytes != wantSize[model.ID] {
			t.Fatalf("model %s was not verified through the plugin: %+v", model.ID, model)
		}
	}

	// 320×240 噪声 + 0.05 的极低阈值：随机像素里确实会冒出真实候选框（插件侧同一用例
	// 实测 1–31 个），所以这里能连框、分数、五点关键点一起验到，而不是只验「没报错」。
	image := FacesImage{Width: 320, Height: 240, RGB: syntheticFaceNoise(320, 240, 11)}
	detected, err := engine.Detect(ctx, image, 0.05)
	if err != nil {
		t.Fatal(err)
	}
	if len(detected.Faces) == 0 {
		t.Fatal("the real detector returned no candidates on the parity fixture")
	}
	for _, face := range detected.Faces {
		if face.Score <= 0.05 || face.Width <= 0 || face.Height <= 0 || len(face.Landmarks) != 5 {
			t.Fatalf("malformed detection came back from the plugin: %+v", face)
		}
	}
	landmarks := [][2]float64{{70, 60}, {110, 60}, {90, 92}, {72, 122}, {108, 122}}
	embedded, err := engine.Embed(ctx, image, landmarks)
	if err != nil {
		t.Fatal(err)
	}
	if len(embedded.Embedding) != 128 || embedded.Norm <= 0 {
		t.Fatalf("unexpected real embedding: %d dims, norm %v", len(embedded.Embedding), embedded.Norm)
	}

	manager.CloseFacesEngine()
	if manager.facesRuntime != nil {
		t.Fatal("CloseFacesEngine left the real runtime registered")
	}
}

func TestFacesImageValidation(t *testing.T) {
	cases := []struct {
		name  string
		image FacesImage
		want  string
	}{
		{name: "ok", image: FacesImage{Width: 2, Height: 2, RGB: make([]byte, 12)}},
		{name: "too large", image: FacesImage{Width: FacesMaxEdge + 1, Height: 1, RGB: make([]byte, 3)}, want: "outside"},
		{name: "wrong buffer", image: FacesImage{Width: 2, Height: 2, RGB: make([]byte, 11)}, want: "expected"},
		{name: "zero", image: FacesImage{}, want: "outside"},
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
