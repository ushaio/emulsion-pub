package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/local_library"
)

func newTransferTestService(t *testing.T) (*App, *mobileTransferService) {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", ".tmp", "mobile-transfer-tests"))
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	fixture, err := os.MkdirTemp(root, "case-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(fixture) })
	t.Setenv("EMULSION_DATA_DIR", filepath.Join(fixture, "data"))
	m := local_library.NewManager(filepath.Join(fixture, "config"), nil)
	libraryRoot := filepath.Join(fixture, "library")
	if err = os.MkdirAll(libraryRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	identity, err := m.Create(libraryRoot, "transfer test", true)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	a := &App{LocalLibrary: m}
	ctx, cancel := context.WithCancel(context.Background())
	svc := &mobileTransferService{app: a, sessionID: "panel-a", identity: identity, token: "secret", expires: futureTime(), ctx: ctx, cancel: cancel, destination: mobileTransferDefaultDestination}
	srv := httptest.NewServer(http.HandlerFunc(svc.handle))
	svc.srv = srv.Config
	mobileTransferMu.Lock()
	mobileTransferActive = svc
	mobileTransferMu.Unlock()
	t.Cleanup(func() { _, _ = a.StopMobileTransfer("panel-a", true); srv.Close() })
	return a, svc
}

func transferRequest(t *testing.T, svc *mobileTransferService, route, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/t/secret/"+route, strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:1234"
	res := httptest.NewRecorder()
	svc.handle(res, req)
	return res
}

func registerTransferFiles(t *testing.T, svc *mobileTransferService, batch string) {
	t.Helper()
	res := transferRequest(t, svc, "batch", `{"batchId":"`+batch+`","files":[{"id":"one","name":"one.jpg","bytes":3},{"id":"two","name":"two.jpg","bytes":3}]}`)
	if res.Code != http.StatusOK {
		t.Fatalf("register: %s", res.Body.String())
	}
}

func TestMobileTransferExpiryOnlyStopsItsOwnSession(t *testing.T) {
	app, svc := newTransferTestService(t)
	previous := &mobileTransferService{sessionID: svc.sessionID}
	previous.expire()
	if !app.GetMobileTransferState().Active {
		t.Fatal("old expiry stopped the current receiver")
	}
	svc.expire()
	if app.GetMobileTransferState().Active {
		t.Fatal("expired background receiver is still active")
	}
}

func TestMobileTransferAcceptsLocalFilesWithoutChangingNames(t *testing.T) {
	_, svc := newTransferTestService(t)
	for i, file := range []struct{ name, body string }{
		{"notes.txt", "plain text"}, {"document.pdf", "%PDF-test"}, {"archive.zip", "zip bytes"},
		{"design.psd", "design bytes"}, {"tool.exe", "MZ-test bytes only"}, {"README", "no extension"},
		{"empty.txt", ""}, {"照片.HEIC", "heic bytes"},
	} {
		t.Run(file.name, func(t *testing.T) {
			batch := fmt.Sprintf("file-%d", i)
			data, err := json.Marshal(map[string]any{"batchId": batch, "files": []map[string]any{{"id": "file", "name": file.name, "bytes": len(file.body)}}})
			if err != nil {
				t.Fatal(err)
			}
			res := transferRequest(t, svc, "batch", string(data))
			if res.Code != http.StatusOK {
				t.Fatalf("register %q: %d %s", file.name, res.Code, res.Body.String())
			}
			res = transferRequest(t, svc, "upload?batchId="+batch+"&fileId=file", file.body)
			if res.Code != http.StatusOK {
				t.Fatalf("upload %q: %d %s", file.name, res.Code, res.Body.String())
			}
			saved, err := os.ReadFile(filepath.Join(svc.identity.RootPath, mobileTransferDefaultDestination, file.name))
			if err != nil || string(saved) != file.body {
				t.Fatalf("name or bytes changed for %q: %q %v", file.name, saved, err)
			}
			item := svc.state().Items[len(svc.state().Items)-1]
			if item.Name != file.name || item.Status != "imported" || item.AssetID == "" {
				t.Fatalf("file not indexed: %+v", item)
			}
		})
	}
}

func TestMobileTransferCloseGuardsEveryUnfinishedStateAndKeepsOtherPhones(t *testing.T) {
	a, svc := newTransferTestService(t)
	registerTransferFiles(t, svc, "phone-a")
	registerTransferFiles(t, svc, "phone-b")
	for _, status := range []string{"waiting", "uploading", "importing", "failed"} {
		svc.mu.Lock()
		svc.items[0].Status = status
		svc.mu.Unlock()
		result, err := a.StopMobileTransfer("panel-a", false)
		if err != nil || !result.RequiresConfirmation || result.State.PendingCount != 4 || !result.State.Active {
			t.Fatalf("%s must preserve all unfinished files: %+v %v", status, result, err)
		}
	}
	if _, err := a.StopMobileTransfer("old-panel", true); err != nil || !a.GetMobileTransferState().Active {
		t.Fatal("old cleanup stopped current session")
	}
	svc.mu.Lock()
	for i := range svc.items {
		svc.items[i].Status = "imported"
	}
	svc.mu.Unlock()
	result, err := a.StopMobileTransfer("panel-a", false)
	if err != nil || result.RequiresConfirmation || result.State.Active || a.GetMobileTransferState().Active {
		t.Fatalf("completed session did not close: %+v %v", result, err)
	}
	if res := transferRequest(t, svc, "batch", `{"batchId":"late","files":[{"id":"one","name":"one.jpg","bytes":3}]}`); res.Code != http.StatusGone {
		t.Fatalf("closed session accepted late batch: %d", res.Code)
	}
}

func TestMobileTransferBatchAndCloseAreAtomic(t *testing.T) {
	for attempt := 0; attempt < 30; attempt++ {
		t.Run(fmt.Sprint(attempt), func(t *testing.T) {
			a, svc := newTransferTestService(t)
			gate := make(chan struct{})
			done := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				<-gate
				done <- transferRequest(t, svc, "batch", `{"batchId":"phone","files":[{"id":"one","name":"one.jpg","bytes":3}]}`)
			}()
			close(gate)
			result, err := a.StopMobileTransfer("panel-a", false)
			res := <-done
			if err != nil {
				t.Fatal(err)
			}
			if res.Code == http.StatusOK && !result.RequiresConfirmation {
				t.Fatal("accepted batch was silently stopped")
			}
			if res.Code != http.StatusOK && res.Code != http.StatusGone {
				t.Fatalf("unexpected status %d", res.Code)
			}
		})
	}
}

type blockedTransferBody struct {
	entered chan struct{}
	closed  chan struct{}
	once    sync.Once
}

func (b *blockedTransferBody) Read([]byte) (int, error) {
	b.once.Do(func() { close(b.entered) })
	<-b.closed
	return 0, io.ErrClosedPipe
}
func (b *blockedTransferBody) Close() error {
	select {
	case <-b.closed:
	default:
		close(b.closed)
	}
	return nil
}

func TestMobileTransferForceCancelsUploadAndCleansTemporaryFile(t *testing.T) {
	a, svc := newTransferTestService(t)
	registerTransferFiles(t, svc, "phone")
	body := &blockedTransferBody{entered: make(chan struct{}), closed: make(chan struct{})}
	req := httptest.NewRequest(http.MethodPost, "/t/secret/upload?batchId=phone&fileId=one", body)
	req.RemoteAddr = "127.0.0.1:1234"
	done := make(chan struct{})
	go func() { svc.handle(httptest.NewRecorder(), req); close(done) }()
	<-body.entered
	result, err := a.StopMobileTransfer("panel-a", false)
	if err != nil || !result.RequiresConfirmation {
		t.Fatal("upload did not require confirmation")
	}
	select {
	case <-body.closed:
		t.Fatal("ordinary close interrupted bytes")
	default:
	}
	if _, err = a.StopMobileTransfer("panel-a", true); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("upload did not exit")
	}
	files, err := os.ReadDir(config.Paths().Temp)
	if err != nil || len(files) != 0 {
		t.Fatalf("temporary uploads leaked: %v %v", files, err)
	}
}

func TestMobileTransferImportFailureRetryAndCompletedFileSurvivesStop(t *testing.T) {
	a, svc := newTransferTestService(t)
	registerTransferFiles(t, svc, "phone")
	if res := transferRequest(t, svc, "upload?batchId=phone&fileId=one", "a"); res.Code != http.StatusBadRequest {
		t.Fatal("truncated body accepted")
	}
	if svc.state().Items[0].Status != "failed" || svc.state().PendingCount != 2 {
		t.Fatal("failed upload lost retry state")
	}
	res := transferRequest(t, svc, "upload?batchId=phone&fileId=one", "abc")
	if res.Code != http.StatusOK {
		t.Fatalf("retry failed: %s", res.Body.String())
	}
	if svc.state().PendingCount != 1 {
		t.Fatal("queued gap was treated as idle")
	}
	res = transferRequest(t, svc, "upload?batchId=phone&fileId=one", "")
	if res.Code != http.StatusOK {
		t.Fatal("completed file ID was uploaded again")
	}
	registerTransferFiles(t, svc, "phone")
	if len(svc.state().Items) != 2 {
		t.Fatal("batch retry duplicated files")
	}
	_, _ = a.StopMobileTransfer("panel-a", true)
	data, err := os.ReadFile(filepath.Join(svc.identity.RootPath, "采集箱", "one.jpg"))
	if err != nil || string(data) != "abc" {
		t.Fatalf("completed file lost: %q %v", data, err)
	}
}

func TestMobileTransferForceDuringImportAndStartWaitsForStop(t *testing.T) {
	if addresses, _ := lanAddresses(); len(addresses) == 0 {
		t.Skip("starting a LAN listener requires a local network adapter")
	}
	a, svc := newTransferTestService(t)
	registerTransferFiles(t, svc, "phone")
	entered, release := make(chan struct{}), make(chan struct{})
	oldSink := electronEventSink
	electronEventSink = func(_ string, data any) {
		event, ok := data.(MobileTransferEvent)
		if ok && event.Item != nil && event.Item.Status == "importing" {
			close(entered)
			<-release
		}
	}
	t.Cleanup(func() { electronEventSink = oldSink })
	uploadDone := make(chan struct{})
	go func() { transferRequest(t, svc, "upload?batchId=phone&fileId=one", "abc"); close(uploadDone) }()
	<-entered
	result, err := a.StopMobileTransfer("panel-a", false)
	if err != nil || !result.RequiresConfirmation {
		t.Fatal("import transition was treated as idle")
	}
	stopped := make(chan struct{})
	go func() { _, _ = a.StopMobileTransfer("panel-a", true); close(stopped) }()
	<-svc.ctx.Done()
	started := make(chan error, 1)
	go func() { _, err := a.StartMobileTransfer("panel-b"); started <- err }()
	select {
	case <-started:
		t.Fatal("new start passed an unfinished stop")
	case <-time.After(20 * time.Millisecond):
	}
	close(release)
	<-uploadDone
	<-stopped
	if err := <-started; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = a.StopMobileTransfer("panel-b", true) })
	if _, err = os.Stat(filepath.Join(svc.identity.RootPath, "采集箱", "one.jpg")); !os.IsNotExist(err) {
		t.Fatal("cancelled import wrote a file")
	}
	_, _ = a.StopMobileTransfer("panel-a", true)
	if state := a.GetMobileTransferState(); !state.Active || state.SessionID != "panel-b" {
		t.Fatal("old cleanup stopped new service")
	}
	if _, err := a.StartMobileTransfer("panel-c"); err == nil {
		t.Fatal("different panel stole current session")
	}
}

func TestMobileTransferKeepsOriginalLibraryAfterSwitch(t *testing.T) {
	a, svc := newTransferTestService(t)
	registerTransferFiles(t, svc, "phone")
	other := filepath.Join(filepath.Dir(svc.identity.RootPath), "other")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := a.LocalLibrary.Create(other, "new library", true); err != nil {
		t.Fatal(err)
	}
	if err := a.SetMobileTransferDestination("panel-a", "采集箱"); err == nil {
		t.Fatal("new library changed old transfer destination")
	}
	res := transferRequest(t, svc, "upload?batchId=phone&fileId=one", "abc")
	if res.Code != http.StatusInternalServerError || svc.state().Items[0].Status != "failed" {
		t.Fatal("switched library accepted upload")
	}
	if _, err := os.Stat(filepath.Join(other, "采集箱")); !os.IsNotExist(err) {
		t.Fatal("upload touched new library")
	}
	state, err := a.StartMobileTransfer("panel-a")
	if err != nil || state.LibraryName != "transfer test" || state.LibrarySessionID != svc.identity.SessionID || state.PendingCount != 2 {
		t.Fatalf("reopen retargeted transfer: %+v %v", state, err)
	}
}

func TestMobileTransferConcurrentStartsShareOneListener(t *testing.T) {
	if addresses, _ := lanAddresses(); len(addresses) == 0 {
		t.Skip("starting a LAN listener requires a local network adapter")
	}
	a, _ := newTransferTestService(t)
	_, _ = a.StopMobileTransfer("panel-a", true)
	states := make(chan MobileTransferState, 16)
	errors := make(chan error, 16)
	var workers sync.WaitGroup
	for i := 0; i < 16; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			state, err := a.StartMobileTransfer("panel-a")
			states <- state
			errors <- err
		}()
	}
	workers.Wait()
	close(states)
	close(errors)
	for err := range errors {
		if err != nil {
			t.Fatal(err)
		}
	}
	ports := map[int]bool{}
	for state := range states {
		ports[state.Port] = true
	}
	if len(ports) != 1 {
		t.Fatalf("concurrent starts created listeners: %v", ports)
	}
	_, _ = a.StopMobileTransfer("panel-a", true)
	client := &http.Client{Timeout: time.Second}
	for port := range ports {
		response, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/", port))
		if err == nil {
			response.Body.Close()
			t.Fatalf("listener %d survived close", port)
		}
	}
}

func TestMobileTransferRegistersWaitingBatchBeforeUploads(t *testing.T) {
	svc := &mobileTransferService{app: &App{}, token: "secret", expires: futureTime()}
	req := httptest.NewRequest(http.MethodPost, "/t/secret/batch", strings.NewReader(`{"batchId":"phone-a","files":[{"id":"one","name":"one.jpg","bytes":10},{"id":"two","name":"two.jpg","bytes":20}]}`))
	req.RemoteAddr = "127.0.0.1:1234"
	res := httptest.NewRecorder()
	svc.handle(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("register queued files = %d, want 200: %s", res.Code, res.Body.String())
	}
	data, _ := json.Marshal(svc.state())
	if !bytes.Contains(data, []byte(`"pendingCount":2`)) {
		t.Fatalf("waiting files were lost from authoritative state: %s", data)
	}
}

func TestMobileTransferBatchValidationIsAtomicAndRetriesCannotReplaceFiles(t *testing.T) {
	_, svc := newTransferTestService(t)
	for _, body := range []string{
		`{"batchId":"phone","files":[{"id":"one","name":"","bytes":3}]}`,
		`{"batchId":"phone","files":[{"id":"one","name":"large.zip","bytes":2147483649}]}`,
		`{"batchId":"phone","files":[{"id":"one","name":"one.jpg","bytes":3},{"id":"two","name":"two.zip","bytes":-1}]}`,
		`{"batchId":"phone","files":[{"id":"one","name":"one.jpg","bytes":3},{"id":"one","name":"two.jpg","bytes":3}]}`,
	} {
		res := transferRequest(t, svc, "batch", body)
		if res.Code != http.StatusBadRequest || len(svc.state().Items) != 0 {
			t.Fatalf("invalid batch partially registered: %d %+v", res.Code, svc.state().Items)
		}
	}
	res := transferRequest(t, svc, "batch", `{"batchId":"phone","files":[{"id":"one","name":"video","bytes":3,"contentType":"video/mp4"}]}`)
	if res.Code != http.StatusOK || svc.state().Items[0].Name != "video" {
		t.Fatalf("filename sanitization changed: %d %+v", res.Code, svc.state().Items)
	}
	res = transferRequest(t, svc, "batch", `{"batchId":"phone","files":[{"id":"one","name":"different.jpg","bytes":3}]}`)
	if res.Code != http.StatusConflict || svc.state().Items[0].Name != "video" {
		t.Fatal("retry replaced original file identity")
	}
}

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
	for _, tc := range []struct{ raw, want string }{
		{"IMG_1234.HEIC", "IMG_1234.HEIC"}, {"../../notes.txt", "notes.txt"},
		{"a/b/c.zip", "c.zip"}, {"", ""}, {"..", ""}, {"README", "README"},
		{"无名", "无名"}, {"document.pdf", "document.pdf"}, {"a\x00b.txt", "ab.txt"},
		{strings.Repeat("文", 60) + ".pdf", strings.Repeat("文", 60) + ".pdf"},
	} {
		if got := sanitizeUploadName(tc.raw); got != tc.want {
			t.Errorf("sanitizeUploadName(%q) = %q, want %q", tc.raw, got, tc.want)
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
	if !strings.Contains(page, "手机文件传输") {
		t.Error("页面没有标题「手机文件传输」")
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
