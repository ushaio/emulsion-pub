package assets

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPluginIconHandlerFallsBackToBuiltInPlaceholder(t *testing.T) {
	handler := NewPluginIconHandler(nil)
	req := httptest.NewRequest(http.MethodGet, "/__plugin-icon/unknown", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); got != "image/svg+xml" {
		t.Fatalf("content type = %q, want image/svg+xml", got)
	}
	if !strings.Contains(rec.Body.String(), "<svg") {
		t.Fatalf("body does not contain the fallback svg: %q", rec.Body.String())
	}
}

func TestPluginIconHandlerRejectsNonReadMethods(t *testing.T) {
	handler := NewPluginIconHandler(nil)
	req := httptest.NewRequest(http.MethodPost, "/__plugin-icon/psd-preview", nil)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want 405", rec.Code)
	}
}
