package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

// StartDownload 必须在「服务器还没把包吐完」时就返回，任务在后台继续；
// 这件事是「关于」页切走、整页重载后还能恢复进度与安装入口的前提。
func TestStartDownloadRunsInBackground(t *testing.T) {
	body := []byte("emulsion fake installer payload")
	digest := sha256.Sum256(body)

	release := make(chan struct{})
	var requests atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		w.WriteHeader(http.StatusOK)
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		// 先只发响应头再卡住：同步实现的 Download 会一直等在这里。
		select {
		case <-release:
		case <-time.After(2 * time.Second):
		}
		_, _ = w.Write(body)
	}))
	defer srv.Close()

	svc := NewUpdateService(t.TempDir())
	// 测试服务器是自签证书，且真实域名只在白名单校验里用；连接改投到本地监听。
	svc.downloadClient = &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
			},
		},
		CheckRedirect: validateDownloadRedirect,
	}
	asset := &UpdateAsset{
		Name:        "emulsion-0.9.7-windows-amd64-setup.exe",
		DownloadURL: "https://mo-dl.shaio.top/pkg.exe",
		Size:        int64(len(body)),
		Digest:      "sha256:" + hex.EncodeToString(digest[:]),
		InstallMode: "installer",
	}
	svc.mu.Lock()
	svc.selectedAsset = asset
	svc.cachedInfo = &UpdateInfo{LatestVersion: "0.9.7"}
	svc.mu.Unlock()

	var progressEvents atomic.Int32
	started := time.Now()
	if err := svc.StartDownload(context.Background(), func(UpdateDownloadProgress) {
		progressEvents.Add(1)
	}); err != nil {
		t.Fatalf("启动下载失败: %v", err)
	}
	if elapsed := time.Since(started); elapsed > 300*time.Millisecond {
		t.Fatalf("StartDownload 阻塞了 %s，下载没有后台化", elapsed)
	}

	state := svc.DownloadState()
	if !state.Downloading {
		t.Fatalf("启动后状态应为下载中，得到 %#v", state)
	}
	if state.Downloaded {
		t.Fatalf("下载未完成时不应报告「已下载」，得到 %#v", state)
	}

	// 同一时刻再次启动必须被拒绝，避免两个任务写同一个文件。
	if err := svc.StartDownload(context.Background(), nil); err == nil {
		t.Fatal("下载进行中再次启动应被拒绝")
	}

	close(release)

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		state = svc.DownloadState()
		if !state.Downloading {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if state.Downloading {
		t.Fatal("下载未在 5s 内结束")
	}
	if !state.Downloaded || state.Name != asset.Name || state.InstallMode != "installer" {
		t.Fatalf("完成后的状态不对: %#v", state)
	}
	if state.Error != "" {
		t.Fatalf("成功下载不应留下错误: %q", state.Error)
	}
	if requests.Load() != 1 {
		t.Fatalf("期望只有一次下载请求，实际 %d", requests.Load())
	}
	if progressEvents.Load() == 0 {
		t.Fatal("没有收到任何进度回调")
	}

	written, err := os.ReadFile(state.Path)
	if err != nil {
		t.Fatalf("读取下载结果失败: %v", err)
	}
	if !bytes.Equal(written, body) {
		t.Fatalf("下载内容与服务器不一致：%d vs %d 字节", len(written), len(body))
	}
}
