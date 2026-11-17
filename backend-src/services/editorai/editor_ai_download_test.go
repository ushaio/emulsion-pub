package editorai

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDownloadImageContextRetriesEarlyEOF(t *testing.T) {
	var requests atomic.Int32
	data := []byte("\x89PNG\r\n\x1a\nimage-fixture")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.UserAgent(), "MoGallery") {
			t.Errorf("missing application user agent: %s", r.UserAgent())
		}
		if requests.Add(1) == 1 {
			conn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			_ = conn.Close()
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(data)
	}))
	defer server.Close()
	got, mime, err := DownloadImageContext(context.Background(), server.URL)
	if err != nil || mime != "image/png" || !bytes.Equal(got, data) || requests.Load() != 2 {
		t.Fatalf("mime=%s requests=%d err=%v", mime, requests.Load(), err)
	}
}

func TestDownloadImageContextDoesNotRetryHTTPFailure(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		http.Error(w, "forbidden", http.StatusForbidden)
	}))
	defer server.Close()
	if _, _, err := DownloadImageContext(context.Background(), server.URL); err == nil || requests.Load() != 1 {
		t.Fatalf("requests=%d err=%v", requests.Load(), err)
	}
}
