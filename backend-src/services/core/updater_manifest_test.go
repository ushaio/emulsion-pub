package core

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

// 本文件覆盖「自有更新清单」这套单来源逻辑（多地址按顺序尝试），以及下载地址/重定向
// 的主机白名单。样本按 schema_version 2 构造（版本/时间/说明在 releases.<platform> 里），
// 客户端已不再访问 github.com，任何越界请求都会让测试失败。

const testDigest = "sha256:0000000000000000000000000000000000000000000000000000000000000000"

// testAssetName 造一个在当前平台会被 selectReleaseAsset 选中的文件名。
func testAssetName(version string) string {
	suffix := "-unknown-"
	switch runtime.GOOS {
	case "windows":
		suffix = "-windows-" + runtime.GOARCH + "-setup.exe"
	case "darwin":
		suffix = "-macos-" + runtime.GOARCH + ".pkg"
	}
	return "emulsion-" + version + suffix
}

// requireDesktopPlatform 跳过不在桌面端支持范围内的平台（清单只会给 windows/macos 发包）。
func requireDesktopPlatform(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
		t.Skip("只在 Windows / macOS 上验证更新检查")
	}
}

// testReleaseJSON 造一份 v2 清单：任一清单地址都能直接喂进去。
func testReleaseJSON(tag string) string {
	version := strings.TrimPrefix(tag, "v")
	name := testAssetName(version)
	platformName := manifestPlatformName(runtime.GOOS)
	encoded, _ := json.Marshal(map[string]any{
		"schema_version": 2,
		"html_url":       "https://mo.shaio.top/download",
		"generated_at":   "2026-01-02T03:04:05Z",
		"releases": map[string]any{
			platformName: map[string]any{
				"version":      version,
				"published_at": "2026-01-02T03:04:05Z",
				"notes":        "## v" + version + "\n说明",
			},
		},
		"assets": []map[string]any{{
			"name":                 name,
			"platform":             platformName,
			"arch":                 runtime.GOARCH,
			"install_mode":         "installer",
			"version":              version,
			"browser_download_url": "https://mo-dl.shaio.top/releases/" + version + "/" + name,
			"size":                 1024,
			"digest":               testDigest,
		}},
	})
	return string(encoded)
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) { return fn(request) }

func stubReleaseServer(t *testing.T, body string, calls *int32) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls != nil {
			atomic.AddInt32(calls, 1)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return server
}

func useManifestURLs(t *testing.T, rawURLs ...string) {
	t.Helper()
	previous := releaseManifestURLs
	releaseManifestURLs = rawURLs
	t.Cleanup(func() { releaseManifestURLs = previous })
}

// guardManifestHosts 把清单客户端锁死在当前配置的清单主机上，越界请求直接失败。
// 这是「更新检查不再访问 github.com」这条约束的可执行断言：允许的主机就是
// releaseManifestURLs 里的主机（测试里只有 stub 服务器），任何第三方请求都会打挂测试。
func guardManifestHosts(service *UpdateService) {
	transport := service.manifestClient.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	allowed := make(map[string]struct{}, len(releaseManifestURLs))
	for _, raw := range releaseManifestURLs {
		if parsed, err := url.Parse(raw); err == nil {
			allowed[parsed.Host] = struct{}{}
		}
	}
	service.manifestClient.Transport = roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if _, ok := allowed[request.URL.Host]; ok {
			return transport.RoundTrip(request)
		}
		return nil, fmt.Errorf("更新检查请求了清单之外的地址: %s", request.URL)
	})
}

func TestDesktopUsesOwnManifest(t *testing.T) {
	requireDesktopPlatform(t)
	var primaryCalls, fallbackCalls int32
	primary := stubReleaseServer(t, testReleaseJSON("v0.9.0"), &primaryCalls)
	fallback := stubReleaseServer(t, testReleaseJSON("v0.1.0"), &fallbackCalls)
	useManifestURLs(t, primary.URL+"/releases/latest.json", fallback.URL+"/releases/latest.json")

	service := NewUpdateService(t.TempDir())
	guardManifestHosts(service)

	info, err := service.Check(context.Background(), "0.8.3", false)
	if err != nil {
		t.Fatal(err)
	}
	if info.LatestVersion != "0.9.0" || !info.UpdateAvailable {
		t.Fatalf("自有清单未被采信: %#v", info)
	}
	if info.PublishedAt != "2026-01-02T03:04:05Z" {
		t.Errorf("发布时间 = %q", info.PublishedAt)
	}
	if info.Notes != "## v0.9.0\n说明" {
		t.Errorf("发布说明 = %q", info.Notes)
	}
	if atomic.LoadInt32(&primaryCalls) != 1 {
		t.Errorf("首个清单请求次数 = %d; want 1", primaryCalls)
	}
	if atomic.LoadInt32(&fallbackCalls) != 0 {
		t.Errorf("首个清单成功时仍访问了备用地址 %d 次", fallbackCalls)
	}
	if info.Asset == nil || info.Asset.Name != testAssetName("0.9.0") {
		t.Errorf("选中资产 = %#v; want %q", info.Asset, testAssetName("0.9.0"))
	}
}

func TestDesktopFallsBackToSecondManifestSource(t *testing.T) {
	requireDesktopPlatform(t)
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "manifest unavailable", http.StatusServiceUnavailable)
	}))
	t.Cleanup(broken.Close)

	var apiCalls int32
	direct := stubReleaseServer(t, testReleaseJSON("v0.9.0"), &apiCalls)
	useManifestURLs(t, broken.URL+"/releases/latest.json", direct.URL+"/releases/latest.json")

	service := NewUpdateService(t.TempDir())
	guardManifestHosts(service)

	info, err := service.Check(context.Background(), "0.8.3", false)
	if err != nil {
		t.Fatal(err)
	}
	if info.LatestVersion != "0.9.0" || !info.UpdateAvailable {
		t.Fatalf("备用清单结果不对: %#v", info)
	}
	if atomic.LoadInt32(&apiCalls) != 1 {
		t.Errorf("备用清单请求次数 = %d; want 1", apiCalls)
	}
	if info.Asset == nil {
		t.Errorf("没有从备用清单里选出资产")
	}
}

func TestDesktopReportsUnavailableManifestWithoutGitHub(t *testing.T) {
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "manifest unavailable", http.StatusServiceUnavailable)
	}))
	t.Cleanup(broken.Close)
	useManifestURLs(t, broken.URL+"/releases/latest.json", broken.URL+"/releases/latest.json")

	service := NewUpdateService(t.TempDir())
	guardManifestHosts(service)

	// 自动检查与手动检查都只认自有清单：清单全挂时报清单不可用，而不是去第三方站点。
	for _, force := range []bool{false, true} {
		_, err := service.Check(context.Background(), "0.8.3", force)
		if err == nil {
			t.Fatalf("清单不可用时应报错（force=%v）", force)
		}
		if !strings.Contains(err.Error(), "自有更新清单不可用") {
			t.Errorf("force=%v 的报错 = %q", force, err.Error())
		}
		if strings.Contains(strings.ToLower(err.Error()), "github") {
			t.Errorf("报错里不该再出现 GitHub: %q", err.Error())
		}
	}
}

func TestDesktopForceRefetchesManifest(t *testing.T) {
	var manifestCalls int32
	manifest := stubReleaseServer(t, testReleaseJSON("v0.8.3"), &manifestCalls)
	useManifestURLs(t, manifest.URL+"/releases/latest.json")

	service := NewUpdateService(t.TempDir())
	guardManifestHosts(service)

	// 自动检查命中 15 分钟缓存。
	for index := 0; index < 2; index++ {
		if _, err := service.Check(context.Background(), "0.8.3", false); err != nil {
			t.Fatal(err)
		}
	}
	if atomic.LoadInt32(&manifestCalls) != 1 {
		t.Errorf("自动检查打出 %d 次清单请求; want 1", manifestCalls)
	}

	// 手动检查绕过缓存重取清单，但依然只打自有清单。
	info, err := service.Check(context.Background(), "0.8.3", true)
	if err != nil {
		t.Fatal(err)
	}
	if info.LatestVersion != "0.8.3" || info.UpdateAvailable {
		t.Fatalf("手动检查结果不对: %#v", info)
	}
	if atomic.LoadInt32(&manifestCalls) != 2 {
		t.Errorf("手动检查后的清单请求次数 = %d; want 2", manifestCalls)
	}
}

func TestDesktopReleaseManifestIsCached(t *testing.T) {
	var mirrorCalls int32
	mirror := stubReleaseServer(t, testReleaseJSON("v0.9.0"), &mirrorCalls)
	useManifestURLs(t, mirror.URL+"/releases/latest.json")

	service := NewUpdateService(t.TempDir())
	for index := 0; index < 3; index++ {
		if _, err := service.Check(context.Background(), "0.8.3", false); err != nil {
			t.Fatal(err)
		}
	}
	if atomic.LoadInt32(&mirrorCalls) != 1 {
		t.Errorf("15 分钟内重复检查打出了 %d 次清单请求; want 1", mirrorCalls)
	}
}

func TestDesktopReleaseAssetHostWhitelist(t *testing.T) {
	allowed := []string{
		"https://mo-dl.shaio.top/releases/emulsion-0.9.0-windows-amd64-setup.exe",
		"https://shaio.top/emulsion.exe",
		"https://files.shaio.top/deep/path/emulsion.deb",
	}
	for _, raw := range allowed {
		if err := validateAssetURL(raw); err != nil {
			t.Errorf("validateAssetURL(%q) = %v; want nil", raw, err)
		}
	}

	rejected := []string{
		"http://mo-dl.shaio.top/emulsion.exe",                                                 // 非 HTTPS
		"https://evil.example/emulsion.exe",                                                   // 陌生主机
		"https://shaio.top.evil.example/emulsion.exe",                                         // 后缀伪装（必须拒绝）
		"https://mo-dl.shaio.top.evil.example/emulsion.exe",                                   // 子域伪装
		"https://notshaio.top/emulsion.exe",                                                   // 相似但不属于自有域
		"https://github.com/ushaio/emulsion-desktop-v3/releases/download/v0.9.0/emulsion.exe", // 不再从 GitHub 下载
	}
	for _, raw := range rejected {
		if err := validateAssetURL(raw); err == nil {
			t.Errorf("validateAssetURL(%q) 被错误接受", raw)
		}
	}
}

func TestDesktopDownloadRedirectHostWhitelist(t *testing.T) {
	for _, fixture := range []struct {
		raw     string
		allowed bool
	}{
		{"https://mo-dl.shaio.top/emulsion.exe", true},
		{"https://files.shaio.top/x", true},
		{"https://github.com/ushaio/emulsion-desktop-v3/releases/download/v1/x.exe", false},
		{"https://objects.githubusercontent.com/x", false},
		{"https://release-assets.githubusercontent.com/x", false},
		{"https://mo-dl.shaio.top.evil.example/x", false},
		{"https://evil.example/x", false},
		{"http://mo-dl.shaio.top/x", false},
	} {
		parsed, err := url.Parse(fixture.raw)
		if err != nil {
			t.Fatal(err)
		}
		actual := validateDownloadRedirect(&http.Request{URL: parsed}, nil) == nil
		if actual != fixture.allowed {
			t.Errorf("validateDownloadRedirect(%q) allowed = %v; want %v", fixture.raw, actual, fixture.allowed)
		}
	}
}

func TestOwnedReleaseHostMatching(t *testing.T) {
	for _, fixture := range []struct {
		host string
		want bool
	}{
		{"shaio.top", true},
		{"SHAIO.TOP", true},
		{"mo-dl.shaio.top", true},
		{"a.b.shaio.top", true},
		{"notshaio.top", false},
		{"shaio.top.evil.example", false},
		{"github.com", false},
		{"objects.githubusercontent.com", false},
		{"shaio.top.", false},
		{"", false},
	} {
		if actual := isOwnedReleaseHost(fixture.host); actual != fixture.want {
			t.Errorf("isOwnedReleaseHost(%q) = %v; want %v", fixture.host, actual, fixture.want)
		}
	}
}
