package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func futureTime() time.Time { return time.Now().Add(time.Hour) }

// 前端 bindings 里手写的 $Call.ByID 必须和后端的反射索引对上，否则面板点开就报「未知方法 ID」。
func TestMobileTransferBindingIDs(t *testing.T) {
	cases := map[string]uint32{
		"StartMobileTransfer":          747340042,
		"StopMobileTransfer":           4122973332,
		"GetMobileTransferState":       3676870071,
		"SetMobileTransferDestination": 3298403426,
	}
	for name, want := range cases {
		if got := fnv32a("main.App." + name); got != want {
			t.Errorf("fnv32a(main.App.%s) = %d, want %d（同步更新 renderer/bindings/mo-gallery-desktop/app.ts）", name, got, want)
		}
	}
}

func TestSanitizeUploadName(t *testing.T) {
	cases := []struct{ raw, contentType, want string }{
		{"IMG_1234.HEIC", "image/heic", "IMG_1234.HEIC"},
		{"../../evil.jpg", "image/jpeg", "evil.jpg"},
		{"a/b/c.png", "image/png", "c.png"},
		{"", "video/quicktime", "手机照片_"},
		{"无名", "image/jpeg", "无名.jpg"},
	}
	for _, tc := range cases {
		got := sanitizeUploadName(tc.raw, tc.contentType)
		if !strings.HasPrefix(got, tc.want) {
			t.Errorf("sanitizeUploadName(%q, %q) = %q, want prefix %q", tc.raw, tc.contentType, got, tc.want)
		}
		if strings.ContainsAny(got, `/\`) {
			t.Errorf("sanitizeUploadName(%q) leaked a path separator: %q", tc.raw, got)
		}
	}
}

func TestAllowedUploadName(t *testing.T) {
	cases := []struct {
		name        string
		contentType string
		want        bool
	}{
		{"a.jpg", "image/jpeg", true},
		{"a.HEIC", "application/octet-stream", true},
		{"a.exe", "image/jpeg", false},
		{"a.txt", "text/plain", false},
		{"photo", "image/png", true},
		{"movie", "video/mp4", true},
		{"payload", "application/octet-stream", false},
	}
	for _, tc := range cases {
		if got := allowedUploadName(tc.name, tc.contentType); got != tc.want {
			t.Errorf("allowedUploadName(%q, %q) = %v, want %v", tc.name, tc.contentType, got, tc.want)
		}
	}
}

func TestExtForMime(t *testing.T) {
	cases := []struct{ mime, want string }{
		{"image/jpeg; charset=binary", ".jpg"},
		{"image/png", ".png"},
		{"video/quicktime", ".mov"},
		{"", ".jpg"},
	}
	for _, tc := range cases {
		if got := extForMime(tc.mime); got != tc.want {
			t.Errorf("extForMime(%q) = %q, want %q", tc.mime, got, tc.want)
		}
	}
}

func TestProxyAdapterDetection(t *testing.T) {
	benchmark := map[string]bool{
		"198.18.0.1":   true,
		"198.19.255.1": true,
		"192.168.1.8":  false,
		"8.8.8.8":      false,
	}
	for value, want := range benchmark {
		if got := isBenchmarkIPv4(net.ParseIP(value).To4()); got != want {
			t.Errorf("isBenchmarkIPv4(%s) = %v, want %v", value, got, want)
		}
	}

	proxyNames := map[string]bool{
		"Clash":                   true,
		"Mihomo":                  true,
		"WireGuard Tunnel":        true,
		"vEthernet (WSL)":         true,
		"WLAN":                    false,
		"以太网":                     false,
		"Ethernet 2":              false,
		"MediaTek Wi-Fi 6 MT7921": false,
		"Realtek Gaming 2.5GbE":   false,
	}
	for name, want := range proxyNames {
		if got := isVirtualAdapterName(name); got != want {
			t.Errorf("isVirtualAdapterName(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestAdapterRankPrefersPhysical(t *testing.T) {
	if adapterRank("WLAN") >= adapterRank("以太网") {
		t.Error("Wi‑Fi 应排在以太网前面")
	}
	if adapterRank("以太网") >= adapterRank("TAP-Windows Adapter V9") {
		t.Error("有线应排在未知网卡前面")
	}
}

func TestLanAddressesSkipsProxyTunnel(t *testing.T) {
	addrs, warnings := lanAddresses()
	for _, ip := range addrs {
		if strings.HasPrefix(ip, "198.18.") || strings.HasPrefix(ip, "198.19.") {
			t.Errorf("二维码候选里混进了代理 TUN 地址: %s", ip)
		}
	}
	t.Logf("局域网候选=%v 跳过说明=%v", addrs, warnings)
	if len(addrs) == 0 {
		t.Log("本机没有可用局域网地址（离线环境可忽略）")
	}
}

func TestValidateMobileTransferDestination(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "素材", "2026"), 0o755); err != nil {
		t.Fatal(err)
	}
	valid := map[string]string{
		"采集箱":      "采集箱",
		"素材/2026":  "素材/2026",
		"/素材/2026": "素材/2026",
	}
	for input, want := range valid {
		got, err := validateMobileTransferDestination(root, input)
		if err != nil || got != want {
			t.Errorf("validate(%q) = (%q, %v), want (%q, nil)", input, got, err, want)
		}
	}
	invalid := []string{"", "不存在的文件夹", "../outside", "素材/2026/../../../../outside"}
	for _, input := range invalid {
		if _, err := validateMobileTransferDestination(root, input); err == nil {
			t.Errorf("validate(%q) 应该被拒绝", input)
		}
	}
}

func TestIsPrivateRemote(t *testing.T) {
	cases := []struct {
		addr string
		want bool
	}{
		{"192.168.1.8:5000", true},
		{"10.0.0.2:5000", true},
		{"172.20.3.4:5000", true},
		{"100.101.102.103:5000", true},
		{"127.0.0.1:5000", true},
		{"[::1]:5000", true},
		{"[fe80::1]:5000", true},
		{"8.8.8.8:5000", false},
		{"172.32.0.1:5000", false},
		{"100.63.0.1:5000", false},
	}
	for _, tc := range cases {
		if got := isPrivateRemote(tc.addr); got != tc.want {
			t.Errorf("isPrivateRemote(%q) = %v, want %v", tc.addr, got, tc.want)
		}
	}
}

// token 正确时返回嵌入式手机页，且模板占位符必须已经替换。
func TestMobileTransferHandlerServesPage(t *testing.T) {
	svc := &mobileTransferService{token: "secret", expires: futureTime()}
	srv := httptest.NewServer(http.HandlerFunc(svc.handle))
	defer srv.Close()

	res, err := http.Get(srv.URL + "/t/secret/")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET 页面 = %d, want 200", res.StatusCode)
	}
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	page := string(body)
	if !strings.Contains(page, "手机传图") {
		t.Error("页面没有标题「手机传图」")
	}
	if strings.Contains(page, "{{TOKEN}}") || strings.Contains(page, "{{MAX_MB}}") || strings.Contains(page, "{{DEST}}") {
		t.Error("页面模板占位符没有被替换")
	}
	if !strings.Contains(page, "采集箱") {
		t.Error("页面没有显示接收目录")
	}
	if !strings.Contains(page, `var TOKEN = "secret"`) {
		t.Error("页面没有注入本次会话的 token")
	}
}

func TestMobileTransferHandlerRejectsBadRequests(t *testing.T) {
	svc := &mobileTransferService{token: "secret", expires: futureTime()}
	srv := httptest.NewServer(http.HandlerFunc(svc.handle))
	defer srv.Close()

	bad := []struct {
		method string
		path   string
		want   int
	}{
		{http.MethodGet, "/t/wrong/", http.StatusForbidden},
		{http.MethodGet, "/", http.StatusForbidden},
		{http.MethodPost, "/t/secret/", http.StatusMethodNotAllowed},
		{http.MethodGet, "/t/secret/nope", http.StatusNotFound},
	}
	for _, tc := range bad {
		req, _ := http.NewRequest(tc.method, srv.URL+tc.path, nil)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
			continue
		}
		res.Body.Close()
		if res.StatusCode != tc.want {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, res.StatusCode, tc.want)
		}
	}
}
