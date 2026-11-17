package editorai

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 前端共享 ai-agent 通过 AI SDK 的 openai-compatible provider 读取本代理的错误，
// 而该 provider 只在响应体是 JSON 时才会取 error.message；退回纯文本的话，界面上
// 就只剩一句「Bad Gateway」（见 normalizeAiError 与 provider-utils 的行为）。
// 这个测试把「错误体必须是 OpenAI 兼容 JSON」钉死，防止以后又被改回纯文本。
func TestWriteAiProxyErrorUsesOpenAICompatibleBody(t *testing.T) {
	recorder := httptest.NewRecorder()
	writeAiProxyError(recorder, http.StatusBadGateway, "AI 请求失败: connection refused", "upstream_unreachable")

	result := recorder.Result()
	defer func() { _ = result.Body.Close() }()

	if result.StatusCode != http.StatusBadGateway {
		t.Fatalf("status = %d, want %d", result.StatusCode, http.StatusBadGateway)
	}
	if contentType := result.Header.Get("Content-Type"); !strings.HasPrefix(contentType, "application/json") {
		t.Fatalf("Content-Type = %q, want application/json", contentType)
	}

	var payload struct {
		Error struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Code    string `json:"code"`
		} `json:"error"`
	}
	if err := json.NewDecoder(result.Body).Decode(&payload); err != nil {
		t.Fatalf("decode error body: %v", err)
	}
	if payload.Error.Message != "AI 请求失败: connection refused" {
		t.Errorf("error.message = %q, want the upstream reason", payload.Error.Message)
	}
	if payload.Error.Type != "upstream_unreachable" || payload.Error.Code != "upstream_unreachable" {
		t.Errorf("error.type/code = %q/%q, want upstream_unreachable", payload.Error.Type, payload.Error.Code)
	}
}
