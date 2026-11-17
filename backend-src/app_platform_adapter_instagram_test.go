package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 用 httptest 顶掉真实接口：只验证「cookie 组装 → 解析 → 字段映射」与失败降级。
func withInstagramEndpoint(t *testing.T, handler http.HandlerFunc) {
	t.Helper()
	server := httptest.NewServer(handler)
	prevEndpoints := instagramProfileEndpoints
	prevWebProfile := instagramWebProfileEndpoint
	prevClient := instagramHTTPClient
	instagramProfileEndpoints = []string{server.URL + "/api/v1/accounts/edit/web_form_data/"}
	instagramWebProfileEndpoint = server.URL + "/api/v1/users/web_profile_info/?username=%s"
	instagramHTTPClient = func() *http.Client { return server.Client() }
	t.Cleanup(func() {
		instagramProfileEndpoints = prevEndpoints
		instagramWebProfileEndpoint = prevWebProfile
		instagramHTTPClient = prevClient
		server.Close()
	})
}

func TestInstagramAuthCookie(t *testing.T) {
	adapter := adapterFor("instagram")
	for _, name := range []string{"sessionid", "ds_user_id", "SessionID"} {
		if !adapter.isAuth(name) {
			t.Fatalf("%q should be treated as auth cookie", name)
		}
	}
	// 登录页自己就会下发的 cookie，不能被当成登录态（否则扫码前就误判登录）。
	for _, name := range []string{"csrftoken", "mid", "ig_did", "datr", "dpr"} {
		if adapter.isAuth(name) {
			t.Fatalf("%q must not be treated as auth cookie", name)
		}
	}
}

// edit/web_form_data 是「当前登录用户」接口：真机上页面内 fetch 走这条，Go 侧作为兜底。
func TestFetchInstagramProfile_OK(t *testing.T) {
	var gotCookie, gotAppID, gotCSRF string
	withInstagramEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
		gotCookie = r.Header.Get("Cookie")
		gotAppID = r.Header.Get("X-IG-App-ID")
		gotCSRF = r.Header.Get("X-CSRFToken")
		_, _ = w.Write([]byte(`{"status":"ok","form_data":{"username":"janedoe","full_name":"Jane Doe","profile_pic_url":"https://cdn.example/p.jpg","hd_profile_pic_url_info":{"url":"https://cdn.example/hd.jpg"}}}`))
	})

	got, ok := fetchInstagramProfile(context.Background(), map[string]string{
		"sessionid":  "SESSION",
		"ds_user_id": "17841400000000000",
		"csrftoken":  "CSRF",
	})
	if !ok {
		t.Fatal("expected ok=true")
	}
	if got.Name != "Jane Doe" {
		t.Fatalf("name = %q, want full_name", got.Name)
	}
	if got.Avatar != "https://cdn.example/hd.jpg" {
		t.Fatalf("avatar = %q, want hd profile pic", got.Avatar)
	}
	if got.ID != "@janedoe" {
		t.Fatalf("id = %q, want @janedoe", got.ID)
	}
	if gotAppID != instagramAppID {
		t.Fatalf("x-ig-app-id = %q, want %q", gotAppID, instagramAppID)
	}
	if gotCSRF != "CSRF" {
		t.Fatalf("x-csrftoken = %q, want CSRF", gotCSRF)
	}
	for _, want := range []string{"sessionid=SESSION", "ds_user_id=17841400000000000", "csrftoken=CSRF"} {
		if !strings.Contains(gotCookie, want) {
			t.Fatalf("cookie header %q missing %q", gotCookie, want)
		}
	}
}

func TestFetchInstagramProfile_FallsBackToUsername(t *testing.T) {
	withInstagramEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"form_data":{"username":"onlyuser","full_name":"","profile_pic_url":"https://cdn.example/p.jpg"}}`))
	})
	got, ok := fetchInstagramProfile(context.Background(), map[string]string{
		"sessionid":  "S",
		"ds_user_id": "42",
	})
	if !ok || got.Name != "onlyuser" || got.Avatar != "https://cdn.example/p.jpg" {
		t.Fatalf("unexpected profile: ok=%v %+v", ok, got)
	}
}

// 真机现象：`edit/web_form_data` 给名字但不给头像 —— 必须再用 web_profile_info 补，
// 不能因为「名字已经取到」就返回一个没有头像的账号。
func TestFetchInstagramProfile_AvatarFromWebProfileInfo(t *testing.T) {
	withInstagramEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "/accounts/edit/web_form_data/"):
			_, _ = w.Write([]byte(`{"form_data":{"username":"janedoe","full_name":"Jane Doe"}}`))
		case strings.Contains(r.URL.Path, "/users/web_profile_info/"):
			if got := r.URL.Query().Get("username"); got != "janedoe" {
				t.Errorf("web_profile_info username = %q, want janedoe", got)
			}
			_, _ = w.Write([]byte(`{"data":{"user":{"username":"janedoe","full_name":"Jane Doe","profile_pic_url":"https://cdn.example/small.jpg","profile_pic_url_hd":"https://cdn.example/hd.jpg"}}}`))
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
	})
	got, ok := fetchInstagramProfile(context.Background(), map[string]string{"sessionid": "S"})
	if !ok {
		t.Fatal("expected ok=true")
	}
	if got.Avatar != "https://cdn.example/hd.jpg" {
		t.Fatalf("avatar = %q, want hd from web_profile_info", got.Avatar)
	}
	if got.Name != "Jane Doe" {
		t.Fatalf("name = %q, want full_name", got.Name)
	}
}

// 兼容 /users/{id}/info/ 的 user 形状（旧端点仍可能返回）。
func TestFetchInstagramProfile_UserShape(t *testing.T) {
	withInstagramEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"user":{"pk":17841400000000000,"username":"janedoe","full_name":"","profile_pic_url":"https://cdn.example/p.jpg"}}`))
	})
	got, ok := fetchInstagramProfile(context.Background(), map[string]string{"sessionid": "S"})
	if !ok {
		t.Fatal("expected ok=true")
	}
	if !strings.Contains(got.ID, "@janedoe") || !strings.Contains(got.ID, "17841400000000000") {
		t.Fatalf("id = %q, want @janedoe with pk", got.ID)
	}
}

func TestFetchInstagramProfile_NotLoggedIn(t *testing.T) {
	withInstagramEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"login_required"}`))
	})
	if _, ok := fetchInstagramProfile(context.Background(), map[string]string{
		"sessionid":  "S",
		"ds_user_id": "42",
	}); ok {
		t.Fatal("expected ok=false for 401")
	}
}

func TestFetchInstagramProfile_MissingCookies(t *testing.T) {
	called := false
	withInstagramEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
		called = true
	})
	// 两个 cookie 都没有才不发请求；只有 ds_user_id 时仍应尝试（真机见过这种 profile）。
	if _, ok := fetchInstagramProfile(context.Background(), map[string]string{}); ok {
		t.Fatal("expected ok=false without any session cookie")
	}
	if called {
		t.Fatal("must not hit the network when sessionid and ds_user_id are both missing")
	}
}

// 只有 ds_user_id、没有 sessionid 时也要发请求（sessionid 可能是 httpOnly 未读到）。
func TestFetchInstagramProfile_OnlyDsUserId(t *testing.T) {
	withInstagramEndpoint(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"form_data":{"username":"onlyuid","full_name":""}}`))
	})
	got, ok := fetchInstagramProfile(context.Background(), map[string]string{"ds_user_id": "42"})
	if !ok || got.Name != "onlyuid" {
		t.Fatalf("expected profile from ds_user_id only: ok=%v %+v", ok, got)
	}
}
