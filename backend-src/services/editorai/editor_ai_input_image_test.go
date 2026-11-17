package editorai

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"testing"

	"mo-gallery-desktop/db"
)

// 用户报障的复现：会话里残留的图片引用带着上一次启动的随机端口（如 52009），
// 应用重启后那个端口已经没人监听。复制 / 另存这类操作必须仍然成功——图片字节就在
// 本地库里，不该因为端口变了就报「下载图片失败 … actively refused it」。
func TestReadImageInputResolvesStaleLoopbackPortFromLocalStore(t *testing.T) {
	database, err := db.OpenLocalAI(filepath.Join(t.TempDir(), "editor-ai.db"))
	if err != nil {
		t.Fatalf("open local AI database: %v", err)
	}
	previous := db.AiDB
	db.AiDB = database
	t.Cleanup(func() {
		db.AiDB = previous
		if sqlDB, err := database.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	image := db.AiInputImage{ID: "cf9ed02c8d5e4711cf4a3f9a1", MimeType: "image/png", Data: pngBytes()}
	if err := database.Create(&image).Error; err != nil {
		t.Fatalf("seed AiInputImage: %v", err)
	}

	// 端口 1 是不可连接的死端口；解析必须走本地库，而不是真的发 HTTP。
	for _, reference := range []string{
		"http://127.0.0.1:52009/ai/input-image/cf9ed02c8d5e4711cf4a3f9a1",
		"http://localhost:1/ai/input-image/cf9ed02c8d5e4711cf4a3f9a1",
	} {
		data, mimeType, err := ReadImageInput(reference)
		if err != nil {
			t.Fatalf("ReadImageInput(%q) failed: %v", reference, err)
		}
		if !bytes.Equal(data, pngBytes()) {
			t.Fatalf("ReadImageInput(%q) returned different bytes", reference)
		}
		if mimeType != "image/png" {
			t.Fatalf("ReadImageInput(%q) mimeType = %q", reference, mimeType)
		}
	}

	// 同一条底层路径也要覆盖到「保存到相册」所用的 readMessageImage。
	if data, _, err := readMessageImage("http://127.0.0.1:52009/ai/input-image/cf9ed02c8d5e4711cf4a3f9a1", nil); err != nil || !bytes.Equal(data, pngBytes()) {
		t.Fatalf("readMessageImage stale port failed: %v", err)
	}
}

// 库里查不到时（例如测试用 httptest 起的服务），ReadImageInput 必须退回真实 HTTP 下载，
// 保持既有行为不变。
func TestReadImageInputFallsBackToHTTPForUnknownLoopbackID(t *testing.T) {
	previous := db.AiDB
	db.AiDB = nil
	t.Cleanup(func() { db.AiDB = previous })

	if _, _, err := ReadImageInput("http://127.0.0.1:1/ai/input-image/does-not-exist"); err == nil {
		t.Fatal("an unknown loopback id with a dead port was accepted")
	}
}

// 读取消息时要把 metadata 里残留的旧端口改写成当前进程端口，前端拿到的 URL 才始终可用。
func TestToMessageDTOrewritesStaleLoopbackPort(t *testing.T) {
	service := &EditorAiService{httpPort: 64120}
	metadata := `{"images":["http://127.0.0.1:52009/ai/input-image/cf9e",{"url":"http://127.0.0.1:53771/ai/input-image/abc","photoId":"p1"}],"note":"keep"}`
	dto := service.toMessageDTO(db.AiMessage{ID: "m1", Role: "user", Metadata: []byte(metadata)})

	encoded, err := json.Marshal(dto.Metadata)
	if err != nil {
		t.Fatalf("marshal metadata: %v", err)
	}
	got := string(encoded)
	want := []string{
		"http://127.0.0.1:64120/ai/input-image/cf9e",
		"http://127.0.0.1:64120/ai/input-image/abc",
		`"note":"keep"`,
	}
	for _, fragment := range want {
		if !bytes.Contains([]byte(got), []byte(fragment)) {
			t.Fatalf("metadata %s missing %q", got, fragment)
		}
	}
	if bytes.Contains([]byte(got), []byte("52009")) || bytes.Contains([]byte(got), []byte("53771")) {
		t.Fatalf("stale ports survived normalization: %s", got)
	}
}

// httpPort 未就绪（服务还没起 / 测试环境）时不能把地址改坏。
func TestToMessageDTOLeavesMetadataUntouchedWithoutPort(t *testing.T) {
	service := &EditorAiService{}
	dto := service.toMessageDTO(db.AiMessage{ID: "m1", Metadata: []byte(`{"images":["http://127.0.0.1:52009/ai/input-image/cf9e"]}`)})
	encoded, _ := json.Marshal(dto.Metadata)
	if !bytes.Contains(encoded, []byte("127.0.0.1:52009/ai/input-image/cf9e")) {
		t.Fatalf("metadata changed without a serving port: %s", encoded)
	}
}

// 前端回传的是当前端口、库里存的是旧端口，字符串不等但指向同一张图，必须按 ID 命中。
func TestSameMessageImageReferenceMatchesById(t *testing.T) {
	cases := []struct {
		stored, requested string
		want              bool
	}{
		{"http://127.0.0.1:52009/ai/input-image/abc", "http://127.0.0.1:64120/ai/input-image/abc", true},
		{"http://127.0.0.1:64120/ai/input-image/abc", "http://127.0.0.1:64120/ai/input-image/abc", true},
		{"http://127.0.0.1:52009/ai/input-image/abc", "http://127.0.0.1:64120/ai/input-image/def", false},
		{"https://cdn.example.com/a.png", "https://cdn.example.com/a.png", true},
		{"https://cdn.example.com/a.png", "https://cdn.example.com/b.png", false},
		// 回环与非回环不能凭 ID 混为一谈。
		{"http://127.0.0.1:1/ai/input-image/abc", "https://cdn.example.com/abc", false},
	}
	for _, testCase := range cases {
		if got := sameMessageImageReference(testCase.stored, testCase.requested); got != testCase.want {
			t.Fatalf("sameMessageImageReference(%q, %q) = %v, want %v", testCase.stored, testCase.requested, got, testCase.want)
		}
	}
}

// 只认本机回环 + /ai/input-image/<单段 id>，其余一律不当持久化图片处理。
func TestInputImageIDFromLoopbackURL(t *testing.T) {
	accepted := map[string]string{
		"http://127.0.0.1:52009/ai/input-image/abc": "abc",
		"http://localhost/ai/input-image/abc":       "abc",
		"http://[::1]:8080/ai/input-image/abc":      "abc",
	}
	for raw, want := range accepted {
		got, ok := inputImageIDFromLoopbackURL(raw)
		if !ok || got != want {
			t.Fatalf("inputImageIDFromLoopbackURL(%q) = (%q, %v), want (%q, true)", raw, got, ok, want)
		}
	}

	rejected := []string{
		"https://cdn.example.com/ai/input-image/abc",
		"http://127.0.0.1:52009/other/abc",
		"http://127.0.0.1:52009/ai/input-image/",
		"http://127.0.0.1:52009/ai/input-image/a/b",
		"data:image/png;base64,AAAA",
		"not a url",
	}
	for _, raw := range rejected {
		if id, ok := inputImageIDFromLoopbackURL(raw); ok {
			t.Fatalf("inputImageIDFromLoopbackURL(%q) unexpectedly accepted as %q", raw, id)
		}
	}
}
