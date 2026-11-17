package official

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testCloudID = "00000000-0000-4000-8000-000000000001"

func TestOfficialCloudSessionAndRedirectIsolation(t *testing.T) {
	leaked := false
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { leaked = true }))
	defer other.Close()
	mode := "ok"
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Authorization") != "Bearer owner-token" {
			t.Error("missing owner auth")
		}
		if mode == "redirect" {
			http.Redirect(w, r, other.URL, 302)
			return
		}
		if r.URL.Path == "/api/cloud/images/"+testCloudID {
			fmt.Fprintf(w, `{"success":true,"data":{"id":%q,"fileName":"photo.png","size":5,"requiresAuth":true}}`, testCloudID)
			return
		}
		if r.URL.Path != "/api/cloud/images/"+testCloudID+"/content" {
			t.Error("unexpected path")
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Content-Length", "5")
		if r.Method != http.MethodHead {
			_, _ = w.Write([]byte("image"))
		}
	}))
	defer upstream.Close()
	session := OfficialCloudSession{BaseURL: upstream.URL, Token: "owner-token"}
	current := func() OfficialCloudSession { return session }
	scope := OfficialCloudScope(session.BaseURL, session.Token)
	client, err := NewOfficialCloudClient(current, scope)
	if err != nil {
		t.Fatal(err)
	}
	image, err := client.Image(context.Background(), testCloudID)
	if err != nil || image.FileName != "photo.png" {
		t.Fatalf("metadata: %v", err)
	}
	var target bytes.Buffer
	if err := client.CopyContent(context.Background(), testCloudID, &target, nil); err != nil || target.String() != "image" {
		t.Fatalf("download: %v", err)
	}
	before := calls
	if _, err := client.Content(context.Background(), "../../other", false); err == nil {
		t.Fatal("accepted arbitrary path")
	}
	if calls != before {
		t.Fatal("invalid id reached network")
	}
	mode = "redirect"
	if _, err := client.Content(context.Background(), testCloudID, false); err == nil {
		t.Fatal("accepted redirect")
	}
	if leaked {
		t.Fatal("followed redirect")
	}
	session.Token = "another-owner"
	before = calls
	if _, err := NewOfficialCloudClient(current, scope); err == nil {
		t.Fatal("old scope accepted")
	}
	if _, err := client.Content(context.Background(), testCloudID, false); err == nil {
		t.Fatal("captured session survived switch")
	}
	if calls != before {
		t.Fatal("old request reached new account")
	}
}

func TestOfficialCloudAssetAuthorizationAndHead(t *testing.T) {
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Authorization") != "Bearer owner-token" {
			t.Error("missing auth")
		}
		if r.Header.Get("Range") != "" || r.Header.Get("If-None-Match") != "" {
			t.Error("forwarded conditional cache headers")
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Content-Length", "5")
		if r.Method != http.MethodHead {
			_, _ = w.Write([]byte("image"))
		}
	}))
	defer upstream.Close()
	session := OfficialCloudSession{BaseURL: upstream.URL, Token: "owner-token"}
	scope := OfficialCloudScope(session.BaseURL, session.Token)
	handler := NewOfficialCloudAssetHandler(func() OfficialCloudSession { return session })
	path := OfficialCloudPrefix + scope + "/" + testCloudID + "/content"
	for _, method := range []string{"GET", "HEAD"} {
		req := httptest.NewRequest(method, "http://wails.localhost"+path, nil)
		req.Header.Set("Range", "bytes=0-1")
		req.Header.Set("If-None-Match", "*")
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != 200 || !strings.Contains(res.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("bad asset response: %d", res.Code)
		}
		if method == "HEAD" && res.Body.Len() != 0 {
			t.Fatal("HEAD body")
		}
	}
	before := calls
	for _, headers := range []map[string]string{{"Sec-Fetch-Site": "cross-site"}, {"Origin": "https://evil.test"}} {
		req := httptest.NewRequest("GET", "http://wails.localhost"+path, nil)
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != 403 {
			t.Fatalf("cross-site status %d", res.Code)
		}
	}
	session.Token = ""
	req := httptest.NewRequest("GET", "http://wails.localhost"+path, nil)
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != 401 || calls != before {
		t.Fatal("logout did not revoke local assets")
	}
}

func TestOfficialCloudCancelsDownloadOnSessionChange(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(bytes.Repeat([]byte("a"), 100000)) }))
	defer upstream.Close()
	session := OfficialCloudSession{BaseURL: upstream.URL, Token: "owner"}
	client, err := NewOfficialCloudClient(func() OfficialCloudSession { return session }, OfficialCloudScope(session.BaseURL, session.Token))
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	err = client.CopyContent(context.Background(), testCloudID, &out, func(_, _ int64) { session.Token = "" })
	if err == nil {
		t.Fatal("completed download after logout")
	}
}
