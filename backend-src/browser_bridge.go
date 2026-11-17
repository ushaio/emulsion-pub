package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/local_library"
)

// 浏览器扩展本地桥。
//
// 与 automation.go 的关系：那个是给编辑器自动化用的，token 从 descriptor
// 文件读取。**扩展读不了本地文件**，所以这里换成「固定端口段 + 配对码」：
//   1. 扩展并发扫描 43617–43626，找第一个响应 /v1/ping 的端口
//   2. 用户在桌面端设置页看到 6 位配对码，粘进扩展
//   3. 扩展 POST /v1/pair 换取长期 token
//
// 安全边界：
//   - 只绑 127.0.0.1，绝不监听 0.0.0.0
//   - token 用 subtle.ConstantTimeCompare 比较
//   - 配对时记录扩展 Origin，后续请求校验 Origin
//   - 配对码 TTL 5 分钟 + 失败限流

const (
	browserBridgePortStart = 43617
	browserBridgePortCount = 10
	browserBridgeTokenFile = "browser-bridge.json"

	pairCodeTTL       = 5 * time.Minute
	pairCodeLength    = 6
	pairMaxAttempts   = 5
	pairAttemptWindow = time.Minute

	// 单次投递的体积上限。官网云端上限是 20MB，本地这里放宽到 128MB ——
	// 本地资源库没有理由受云端限制约束。
	browserBridgeMaxUpload = 128 << 20
)

type browserBridgePairing struct {
	Token     string `json:"token"`
	Origin    string `json:"origin"`
	PairedAt  string `json:"pairedAt"`
	Extension string `json:"extensionId,omitempty"`
}

type browserBridgeStore struct {
	Pairings []browserBridgePairing `json:"pairings"`
}

type browserBridgeServer struct {
	app      *App
	server   *http.Server
	listener net.Listener

	mu sync.Mutex
	// 当前有效的配对码（设置页展示的那个）
	pairCode    string
	pairExpires time.Time
	// 失败计数，防暴力枚举
	attempts     int
	attemptReset time.Time
	// 已配对的 token
	pairings []browserBridgePairing
}

// startBrowserBridge 启动本地桥。仅在设置开启时调用。
func (a *App) startBrowserBridge() {
	if !a.cfg.BrowserBridge.Enabled {
		return
	}

	bridge := &browserBridgeServer{app: a}
	bridge.loadPairings()

	listener, err := bridge.listen()
	if err != nil {
		log.Printf("browser bridge: 启动监听失败: %v", err)
		return
	}
	bridge.listener = listener

	mux := http.NewServeMux()
	mux.HandleFunc("/v1/ping", bridge.handlePing)
	mux.HandleFunc("/v1/pair", bridge.handlePair)
	mux.HandleFunc("/v1/auth/verify", bridge.handleVerify)
	mux.HandleFunc("/v1/library/folders", bridge.handleFolders)
	mux.HandleFunc("/v1/deliver", bridge.handleDeliver)

	bridge.server = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		// 大图上传需要时间，但不能无限等
		ReadTimeout: 5 * time.Minute,
	}

	a.browserBridge = bridge
	bridge.rotatePairCode()

	go func() {
		if serveErr := bridge.server.Serve(listener); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			log.Printf("browser bridge: 服务退出: %v", serveErr)
		}
	}()
	log.Printf("browser bridge: 已启动于 http://127.0.0.1:%d", listener.Addr().(*net.TCPAddr).Port)
}

// listen 在端口段里找一个可用端口。
func (b *browserBridgeServer) listen() (net.Listener, error) {
	var lastErr error
	for i := 0; i < browserBridgePortCount; i++ {
		addr := fmt.Sprintf("127.0.0.1:%d", browserBridgePortStart+i)
		listener, err := net.Listen("tcp", addr)
		if err == nil {
			return listener, nil
		}
		lastErr = err
	}
	return nil, fmt.Errorf("端口段 %d-%d 全部被占用: %w",
		browserBridgePortStart, browserBridgePortStart+browserBridgePortCount-1, lastErr)
}

func (a *App) stopBrowserBridge() {
	if a.browserBridge == nil || a.browserBridge.server == nil {
		return
	}
	_ = a.browserBridge.server.Close()
	a.browserBridge = nil
}

// ── 配对码 ────────────────────────────────────────────

// rotatePairCode 生成新的配对码。设置页打开时调用。
func (b *browserBridgeServer) rotatePairCode() string {
	b.mu.Lock()
	defer b.mu.Unlock()

	code, err := randomDigits(pairCodeLength)
	if err != nil {
		return ""
	}
	b.pairCode = code
	b.pairExpires = time.Now().Add(pairCodeTTL)
	b.attempts = 0
	b.attemptReset = time.Now().Add(pairAttemptWindow)
	return code
}

// PairCode 返回当前配对码与过期时间，供设置页展示。
func (b *browserBridgeServer) PairCode() (string, time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if time.Now().After(b.pairExpires) {
		return "", b.pairExpires
	}
	return b.pairCode, b.pairExpires
}

func randomDigits(n int) (string, error) {
	var sb strings.Builder
	for i := 0; i < n; i++ {
		v, err := rand.Int(rand.Reader, big.NewInt(10))
		if err != nil {
			return "", err
		}
		sb.WriteString(v.String())
	}
	return sb.String(), nil
}

func randomToken(bytes int) (string, error) {
	buf := make([]byte, bytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// ── 持久化 ────────────────────────────────────────────

func (b *browserBridgeServer) storePath() string {
	return filepath.Join(config.SettingsDir(), browserBridgeTokenFile)
}

func (b *browserBridgeServer) loadPairings() {
	data, err := os.ReadFile(b.storePath())
	if err != nil {
		return
	}
	var stored browserBridgeStore
	if json.Unmarshal(data, &stored) != nil {
		return
	}
	b.pairings = stored.Pairings
}

func (b *browserBridgeServer) savePairings() error {
	if err := os.MkdirAll(config.SettingsDir(), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(browserBridgeStore{Pairings: b.pairings}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(b.storePath(), data, 0o600)
}

// ── CORS / PNA ────────────────────────────────────────

// applyBrowserCORS 处理扩展的跨域请求。
//
// 两个必须点：
//  1. 精确回显 Origin（扩展的 origin 形如 chrome-extension://<id>）
//  2. **必须**回 Access-Control-Allow-Private-Network: true ——
//     Chrome 对「扩展页面 → 127.0.0.1」的请求会发 PNA preflight，
//     不回这个头请求会被静默拦截，控制台报错极难定位。
func applyBrowserCORS(w http.ResponseWriter, r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin != "" && (strings.HasPrefix(origin, "chrome-extension://") ||
		strings.HasPrefix(origin, "moz-extension://") ||
		strings.HasPrefix(origin, "safari-web-extension://")) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Add("Vary", "Origin")
	}
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
	w.Header().Set("Access-Control-Allow-Private-Network", "true")
	w.Header().Set("Access-Control-Max-Age", "600")

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	return false
}

func writeBridgeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// authorised 校验 Bearer token，并确认 Origin 与配对记录一致。
func (b *browserBridgeServer) authorised(r *http.Request) bool {
	provided := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	if provided == "" {
		return false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))

	b.mu.Lock()
	defer b.mu.Unlock()
	for _, p := range b.pairings {
		if len(p.Token) != len(provided) {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(p.Token), []byte(provided)) != 1 {
			continue
		}
		// Origin 必须与配对时记录的一致 —— 任意网页即使猜到 token 也过不了这关
		if p.Origin != "" && origin != "" && p.Origin != origin {
			return false
		}
		return true
	}
	return false
}

// ── 路由 ──────────────────────────────────────────────

func (b *browserBridgeServer) handlePing(w http.ResponseWriter, r *http.Request) {
	if applyBrowserCORS(w, r) {
		return
	}
	b.mu.Lock()
	paired := len(b.pairings) > 0
	b.mu.Unlock()

	writeBridgeJSON(w, http.StatusOK, map[string]any{
		"version": 1,
		"paired":  paired,
		"app":     "emulsion-desktop",
	})
}

func (b *browserBridgeServer) handlePair(w http.ResponseWriter, r *http.Request) {
	if applyBrowserCORS(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeBridgeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	var body struct {
		Code        string `json:"code"`
		ExtensionID string `json:"extensionId"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&body); err != nil {
		writeBridgeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求格式错误"})
		return
	}

	b.mu.Lock()
	// 限流：窗口内失败次数超限直接拒绝
	if time.Now().After(b.attemptReset) {
		b.attempts = 0
		b.attemptReset = time.Now().Add(pairAttemptWindow)
	}
	if b.attempts >= pairMaxAttempts {
		b.mu.Unlock()
		writeBridgeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "尝试过于频繁"})
		return
	}
	if b.pairCode == "" || time.Now().After(b.pairExpires) {
		b.mu.Unlock()
		writeBridgeJSON(w, http.StatusUnauthorized, map[string]string{"error": "配对码已过期"})
		return
	}
	if subtle.ConstantTimeCompare([]byte(b.pairCode), []byte(strings.TrimSpace(body.Code))) != 1 {
		b.attempts++
		b.mu.Unlock()
		writeBridgeJSON(w, http.StatusUnauthorized, map[string]string{"error": "配对码错误"})
		return
	}

	token, err := randomToken(32)
	if err != nil {
		b.mu.Unlock()
		writeBridgeJSON(w, http.StatusInternalServerError, map[string]string{"error": "生成凭证失败"})
		return
	}

	origin := strings.TrimSpace(r.Header.Get("Origin"))
	pairing := browserBridgePairing{
		Token:     token,
		Origin:    origin,
		PairedAt:  time.Now().UTC().Format(time.RFC3339),
		Extension: body.ExtensionID,
	}
	b.pairings = append(b.pairings, pairing)
	// 配对码一次性使用
	b.pairCode = ""
	b.attempts = 0
	b.mu.Unlock()

	if err := b.savePairings(); err != nil {
		log.Printf("browser bridge: 保存配对失败: %v", err)
	}

	writeBridgeJSON(w, http.StatusOK, map[string]any{"token": token})
}

func (b *browserBridgeServer) handleVerify(w http.ResponseWriter, r *http.Request) {
	if applyBrowserCORS(w, r) {
		return
	}
	if !b.authorised(r) {
		writeBridgeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	writeBridgeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (b *browserBridgeServer) handleFolders(w http.ResponseWriter, r *http.Request) {
	if applyBrowserCORS(w, r) {
		return
	}
	if !b.authorised(r) {
		writeBridgeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}

	folders, err := b.app.ListLocalFolders()
	if err != nil {
		writeBridgeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
		return
	}
	writeBridgeJSON(w, http.StatusOK, map[string]any{"folders": folders})
}

func (b *browserBridgeServer) handleDeliver(w http.ResponseWriter, r *http.Request) {
	if applyBrowserCORS(w, r) {
		return
	}
	if !b.authorised(r) {
		writeBridgeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	if r.Method != http.MethodPost {
		writeBridgeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	// 限制请求体大小，避免恶意/异常请求打爆内存
	r.Body = http.MaxBytesReader(w, r.Body, browserBridgeMaxUpload)
	if err := r.ParseMultipartForm(16 << 20); err != nil {
		writeBridgeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "请求体过大或格式错误"})
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeBridgeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 file 字段"})
		return
	}
	defer file.Close()

	folder := strings.TrimSpace(r.FormValue("folder"))
	createIfMissing := r.FormValue("createIfMissing") == "true"
	fileName := strings.TrimSpace(header.Filename)
	sourceNote := r.FormValue("sourceNote")
	markFavorite := r.FormValue("markFavorite") == "true"

	var tags []string
	if raw := r.FormValue("tags"); raw != "" {
		_ = json.Unmarshal([]byte(raw), &tags)
	}

	if createIfMissing && folder != "" {
		if err := b.app.ensureLibraryFolders(folder); err != nil {
			writeBridgeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
	}

	// 落到系统临时目录，导入后立刻删掉。
	//
	// **临时文件的 basename 必须就是目标文件名** —— ImportFiles 用
	// filepath.Base(sourceAbs) 当落地文件名，如果这里用 CreateTemp 的随机名，
	// 扩展算好的 `<slug>-<sha8>` 就会被丢掉（踩过：投递成功但文件名变成
	// emulsion-capture-123456.png，短哈希去重机制随之失效）。
	tempDir, err := os.MkdirTemp("", "emulsion-capture-")
	if err != nil {
		writeBridgeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建临时目录失败"})
		return
	}
	defer os.RemoveAll(tempDir)

	tempPath := filepath.Join(tempDir, fileName)
	tempFile, err := os.OpenFile(tempPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		writeBridgeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建临时文件失败"})
		return
	}
	if _, copyErr := io.Copy(tempFile, file); copyErr != nil {
		_ = tempFile.Close()
		writeBridgeJSON(w, http.StatusInternalServerError, map[string]string{"error": "写入临时文件失败"})
		return
	}
	if closeErr := tempFile.Close(); closeErr != nil {
		writeBridgeJSON(w, http.StatusInternalServerError, map[string]string{"error": "关闭临时文件失败"})
		return
	}

	result, err := b.app.LocalLibrary.ImportForBrowserBridge(local_library.BrowserBridgeImportRequest{
		Folder:       folder,
		FileName:     fileName,
		AbsolutePath: tempPath,
		SourceNote:   sourceNote,
		Tags:         tags,
		MarkFavorite: markFavorite,
	})
	if err != nil {
		writeBridgeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	status := http.StatusOK
	if result.Status == "duplicate" {
		status = http.StatusConflict
	}
	writeBridgeJSON(w, status, map[string]any{
		"status":       result.Status,
		"assetId":      result.AssetID,
		"relativePath": result.RelativePath,
	})
}

// ensureLibraryFolders 逐级创建资源库目录。
//
// Desktop 的 CreateFolder 是单层的，不能一次建出多级路径，
// 所以要按 a → a/b → a/b/c 逐层来。
func (a *App) ensureLibraryFolders(relativePath string) error {
	parts := strings.Split(strings.Trim(strings.TrimSpace(relativePath), "/"), "/")
	parent := ""
	for _, name := range parts {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if _, err := a.CreateLocalLibraryFolder(parent, name); err != nil {
			// 目录已存在不算失败 —— 这是「确保存在」语义。
			//
			// 必须按**错误码**判断，不能匹配文案：CreateFolder 抛的是
			// 「目标文件夹已经存在」，而「已经存在」里并没有连续的「已存在」
			// 子串，按文案匹配会漏判（踩过）。
			var appErr *local_library.AppError
			if errors.As(err, &appErr) && appErr.Code == local_library.ErrPathConflict {
				// 继续下一层
			} else {
				return err
			}
		}
		if parent == "" {
			parent = name
		} else {
			parent = parent + "/" + name
		}
	}
	return nil
}
