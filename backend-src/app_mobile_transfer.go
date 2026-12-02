package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/local_library"
	"mo-gallery-desktop/media_capture"
)

//go:embed mobile_transfer_page.html
var mobileTransferPageFS embed.FS

const mobileTransferPageName = "mobile_transfer_page.html"

// 单文件上限 2 GiB。
const mobileTransferMaxBytes int64 = 2 << 30

// 面板打开后最长存活 6 小时，防止用户忘了关一直开着接收口。
const mobileTransferTTL = 6 * time.Hour

// mobileTransferDefaultDestination 与 ImportCapturedFile 的约定一致：不存在时会自动创建。
const mobileTransferDefaultDestination = "采集箱"

type MobileTransferItem struct {
	ID          string `json:"id"`
	BatchID     string `json:"batchId"`
	Name        string `json:"name"`
	Status      string `json:"status"`
	AssetID     string `json:"assetId,omitempty"`
	Destination string `json:"destination,omitempty"`
	Error       string `json:"error,omitempty"`
	Bytes       int64  `json:"bytes"`
	ReceivedAt  string `json:"receivedAt"`
	Device      string `json:"device,omitempty"`
}

type MobileTransferState struct {
	SessionID        string               `json:"sessionId"`
	LibrarySessionID string               `json:"librarySessionId"`
	LibraryName      string               `json:"libraryName"`
	PendingCount     int                  `json:"pendingCount"`
	Active           bool                 `json:"active"`
	URL              string               `json:"url"`
	Port             int                  `json:"port"`
	Addresses        []string             `json:"addresses"`
	StartedAt        string               `json:"startedAt"`
	ExpiresAt        string               `json:"expiresAt"`
	MaxBytes         int64                `json:"maxBytes"`
	Items            []MobileTransferItem `json:"items"`
	// Destination 是当前接收目录（相对资源库根，默认「采集箱」）。
	Destination string `json:"destination"`
	// Warnings 是给面板的说明（例如「已跳过代理虚拟网卡 198.18.0.1」），不阻断使用。
	Warnings []string `json:"warnings"`
}

type MobileTransferEvent struct {
	SessionID string              `json:"sessionId"`
	Type      string              `json:"type"`
	Name      string              `json:"name,omitempty"`
	Item      *MobileTransferItem `json:"item,omitempty"`
}

type MobileTransferStopResult struct {
	RequiresConfirmation bool                `json:"requiresConfirmation"`
	State                MobileTransferState `json:"state"`
}

type mobileTransferService struct {
	app         *App
	mu          sync.Mutex
	sessionID   string
	identity    local_library.LibrarySnapshot
	ctx         context.Context
	cancel      context.CancelFunc
	workers     sync.WaitGroup
	stopping    bool
	srv         *http.Server
	ln          net.Listener
	token       string
	url         string
	port        int
	addr        []string
	started     time.Time
	expires     time.Time
	expiryTimer *time.Timer
	items       []MobileTransferItem
	notes       []string
	// destination 相对资源库根，默认「采集箱」；面板里可以改成任意已存在的文件夹。
	destination string
}

var (
	mobileTransferMu     sync.Mutex
	mobileTransferActive *mobileTransferService
)

func newMobileTransferToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// StartMobileTransfer 打开接收页并返回二维码里要用的地址；重复调用返回当前会话。
func (a *App) StartMobileTransfer(transferSessionID string) (MobileTransferState, error) {
	if !validMobileTransferID(transferSessionID) {
		return MobileTransferState{}, errors.New("传输会话标识无效")
	}
	mobileTransferMu.Lock()
	defer mobileTransferMu.Unlock()
	if svc := mobileTransferActive; svc != nil {
		if svc.sessionID != transferSessionID {
			return MobileTransferState{}, errors.New("另一个局域网传输面板正在使用接收服务")
		}
		return svc.state(), nil
	}
	identity, err := a.LocalLibrary.CaptureIdentity()
	if err != nil {
		return MobileTransferState{}, errors.New("请先打开本地资源库")
	}

	token, err := newMobileTransferToken()
	if err != nil {
		return MobileTransferState{}, err
	}
	// 显式绑 IPv4 通配地址：二维码里给的就是 IPv4，避免某些系统上 tcp 监听只开 IPv6、
	// 结果手机按 192.168.x.x 连不上。
	ln, err := net.Listen("tcp4", "0.0.0.0:0")
	if err != nil {
		return MobileTransferState{}, fmt.Errorf("无法在局域网端口上监听：%w（若系统弹出了防火墙提示，请允许专用网络访问）", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	addresses, warnings := lanAddresses()
	if len(addresses) == 0 {
		_ = ln.Close()
		detail := ""
		if len(warnings) > 0 {
			detail = "（" + strings.Join(warnings, "；") + "）"
		}
		return MobileTransferState{}, errors.New("没有找到可用的局域网地址" + detail + "。请确认电脑已连接 Wi‑Fi 或网线；若开着代理，请先关闭代理或把代理设为规则模式再试")
	}
	ctx, cancel := context.WithCancel(context.Background())
	svc := &mobileTransferService{
		sessionID: transferSessionID,
		identity:  identity,
		ctx:       ctx,
		cancel:    cancel,
		app:       a,
		ln:        ln,
		token:     token,
		port:      port,
		addr:      addresses,
		url:       fmt.Sprintf("http://%s:%d/t/%s/", addresses[0], port, token),
		started:   time.Now(),
		expires:   time.Now().Add(mobileTransferTTL),
		notes:     warnings,
		// 默认落采集箱，保持「手机随拍先扔进来再整理」的直觉；面板里可改。
		destination: mobileTransferDefaultDestination,
	}
	svc.srv = &http.Server{
		Handler:           http.HandlerFunc(svc.handle),
		ReadHeaderTimeout: 15 * time.Second,
		// 允许手机端慢速上传大文件：不设 WriteTimeout，ReadTimeout 交给请求体本身。
		IdleTimeout: 2 * time.Minute,
	}
	go func() {
		if serveErr := svc.srv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			log.Printf("[mobile-transfer] 接收页异常退出: %v", serveErr)
		}
	}()

	mobileTransferActive = svc
	svc.expiryTimer = time.AfterFunc(time.Until(svc.expires), svc.expire)

	svc.emit(MobileTransferEvent{Type: "started"})
	return svc.state(), nil
}

func (a *App) StopMobileTransfer(transferSessionID string, force bool) (MobileTransferStopResult, error) {
	mobileTransferMu.Lock()
	defer mobileTransferMu.Unlock()
	svc := mobileTransferActive
	if svc == nil || svc.sessionID != transferSessionID {
		return MobileTransferStopResult{}, nil
	}
	return svc.stopLocked(force), nil
}

func (svc *mobileTransferService) expire() {
	mobileTransferMu.Lock()
	defer mobileTransferMu.Unlock()
	if mobileTransferActive == svc {
		svc.stopLocked(true)
	}
}

func (svc *mobileTransferService) stopLocked(force bool) MobileTransferStopResult {
	svc.mu.Lock()
	state := svc.stateLocked()
	if !force && state.PendingCount > 0 {
		svc.mu.Unlock()
		return MobileTransferStopResult{RequiresConfirmation: true, State: state}
	}
	svc.stopping = true
	svc.mu.Unlock()
	if svc.expiryTimer != nil {
		svc.expiryTimer.Stop()
	}
	svc.cancel()
	_ = svc.srv.Close()
	svc.workers.Wait()
	mobileTransferActive = nil
	svc.emit(MobileTransferEvent{Type: "stopped"})
	return MobileTransferStopResult{State: svc.state()}
}

func (a *App) GetMobileTransferState() MobileTransferState {
	mobileTransferMu.Lock()
	svc := mobileTransferActive
	mobileTransferMu.Unlock()
	if svc == nil {
		return MobileTransferState{}
	}
	return svc.state()
}

// SetMobileTransferDestination 在接收过程中切换落点文件夹（相对资源库根，例如 "素材/2026"）。
// 只接受资源库里已经存在的目录；「采集箱」例外，它由导入流程按需创建。
func (a *App) SetMobileTransferDestination(transferSessionID, destination string) error {
	mobileTransferMu.Lock()
	defer mobileTransferMu.Unlock()
	svc := mobileTransferActive
	if svc == nil || svc.sessionID != transferSessionID {
		return errors.New("接收页还没打开，请先点「局域网传输」")
	}
	identity, err := a.LocalLibrary.CaptureIdentity()
	if err != nil || identity.SessionID != svc.identity.SessionID {
		return errors.New("本次传输的资源库已切换或关闭，请先结束传输再重新打开")
	}
	normalized, err := validateMobileTransferDestination(svc.identity.RootPath, destination)
	if err != nil {
		return err
	}
	svc.mu.Lock()
	svc.destination = normalized
	svc.mu.Unlock()
	svc.emit(MobileTransferEvent{Type: "destination-changed", Name: normalized})
	return nil
}

func validateMobileTransferDestination(root, destination string) (string, error) {
	dest := strings.TrimSpace(destination)
	dest = strings.ReplaceAll(dest, "\\", "/")
	dest = strings.Trim(dest, "/")
	if dest == "" {
		return "", errors.New("请选择目标文件夹")
	}
	if dest == mobileTransferDefaultDestination {
		return dest, nil
	}
	clean := filepath.Clean(filepath.FromSlash(dest))
	if clean == "." || filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", errors.New("目标文件夹必须在资源库内")
	}
	full := filepath.Join(root, clean)
	rel, err := filepath.Rel(root, full)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errors.New("目标文件夹必须在资源库内")
	}
	info, err := os.Stat(full)
	if err != nil || !info.IsDir() {
		return "", errors.New("目标文件夹不存在，请重新选择")
	}
	return filepath.ToSlash(rel), nil
}

func (s *mobileTransferService) state() MobileTransferState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stateLocked()
}

func (s *mobileTransferService) stateLocked() MobileTransferState {
	items := make([]MobileTransferItem, len(s.items))
	copy(items, s.items)
	pending := 0
	for _, item := range items {
		if item.Status != "imported" && item.Status != "duplicate" {
			pending++
		}
	}
	return MobileTransferState{
		SessionID:        s.sessionID,
		LibrarySessionID: s.identity.SessionID,
		LibraryName:      s.identity.Name,
		PendingCount:     pending,
		Active:           !s.stopping,
		URL:              s.url,
		Port:             s.port,
		Addresses:        s.addr,
		StartedAt:        s.started.Format(time.RFC3339),
		ExpiresAt:        s.expires.Format(time.RFC3339),
		MaxBytes:         mobileTransferMaxBytes,
		Items:            items,
		// Destination 与 items 同锁，保证面板看到的落点就是下一张的落点。
		Destination: s.destination,
		Warnings:    append([]string(nil), s.notes...),
	}
}

func (s *mobileTransferService) updateItem(index int, item MobileTransferItem) {
	s.mu.Lock()
	s.items[index] = item
	s.mu.Unlock()
	s.emit(MobileTransferEvent{Type: "state-changed", Item: &item})
}

func (s *mobileTransferService) currentDestination() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.destination == "" {
		return mobileTransferDefaultDestination
	}
	return s.destination
}

func (s *mobileTransferService) emit(event MobileTransferEvent) {
	event.SessionID = s.sessionID
	s.app.emitEvent("mobile-transfer:event", event)
}

func validMobileTransferID(value string) bool {
	if len(value) == 0 || len(value) > 96 {
		return false
	}
	for _, ch := range value {
		if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '-' || ch == '_') {
			return false
		}
	}
	return true
}

func (s *mobileTransferService) handleBatch(w http.ResponseWriter, r *http.Request) {
	var batch struct {
		BatchID string `json:"batchId"`
		Files   []struct {
			ID    string `json:"id"`
			Name  string `json:"name"`
			Bytes int64  `json:"bytes"`
		} `json:"files"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(&batch); err != nil || !validMobileTransferID(batch.BatchID) || len(batch.Files) == 0 || len(batch.Files) > 2000 {
		writeMobileJSON(w, http.StatusBadRequest, map[string]any{"error": "上传批次无效"})
		return
	}
	seen := map[string]bool{}
	for i, file := range batch.Files {
		name := sanitizeUploadName(file.Name)
		if !validMobileTransferID(file.ID) || seen[file.ID] || file.Bytes < 0 || file.Bytes > mobileTransferMaxBytes || name == "" {
			writeMobileJSON(w, http.StatusBadRequest, map[string]any{"error": "批次包含无效文件"})
			return
		}
		batch.Files[i].Name = name
		seen[file.ID] = true
	}
	s.mu.Lock()
	if s.stopping || time.Now().After(s.expires) {
		s.mu.Unlock()
		writeMobileJSON(w, http.StatusGone, map[string]any{"error": "接收服务已关闭"})
		return
	}
	existing := []MobileTransferItem{}
	for _, item := range s.items {
		if item.BatchID == batch.BatchID {
			existing = append(existing, item)
		}
	}
	if len(existing) > 0 {
		matches := len(existing) == len(batch.Files)
		if matches {
			for i, file := range batch.Files {
				if existing[i].ID != file.ID || existing[i].Name != file.Name || existing[i].Bytes != file.Bytes {
					matches = false
					break
				}
			}
		}
		s.mu.Unlock()
		if !matches {
			writeMobileJSON(w, http.StatusConflict, map[string]any{"error": "批次标识已被其他文件使用"})
			return
		}
		writeMobileJSON(w, http.StatusOK, map[string]any{"items": existing})
		return
	}
	if len(s.items)+len(batch.Files) > 10000 {
		s.mu.Unlock()
		writeMobileJSON(w, http.StatusConflict, map[string]any{"error": "本次传输文件过多，请完成后重新打开传输面板"})
		return
	}
	for _, file := range batch.Files {
		item := MobileTransferItem{ID: file.ID, BatchID: batch.BatchID, Name: file.Name, Bytes: file.Bytes, Status: "waiting", Device: transferDeviceLabel(r)}
		s.items = append(s.items, item)
		existing = append(existing, item)
	}
	s.mu.Unlock()
	s.emit(MobileTransferEvent{Type: "state-changed"})
	writeMobileJSON(w, http.StatusOK, map[string]any{"items": existing})
}

// handle 只有一个入口：路径必须形如 /t/<token>/...，token 不符合一律 410/403。
func (s *mobileTransferService) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")

	if time.Now().After(s.expires) {
		http.Error(w, "本次传输已过期，请在电脑端重新打开局域网传输", http.StatusGone)
		return
	}
	if !isPrivateRemote(r.RemoteAddr) {
		http.Error(w, "只接受局域网内的设备访问", http.StatusForbidden)
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/"), "/")
	// parts = ["t", token, ...rest]
	if len(parts) < 2 || parts[0] != "t" || subtle.ConstantTimeCompare([]byte(parts[1]), []byte(s.token)) != 1 {
		http.Error(w, "链接已失效，请在电脑端重新扫码", http.StatusForbidden)
		return
	}
	rest := strings.Join(parts[2:], "/")
	switch {
	case rest == "":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.servePage(w)
	case rest == "upload":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.handleUpload(w, r)
	case rest == "batch":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.handleBatch(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (s *mobileTransferService) servePage(w http.ResponseWriter) {
	data, err := mobileTransferPageFS.ReadFile(mobileTransferPageName)
	if err != nil {
		http.Error(w, "手机页缺失", http.StatusInternalServerError)
		return
	}
	page := strings.ReplaceAll(string(data), "{{TOKEN}}", s.token)
	page = strings.ReplaceAll(page, "{{MAX_MB}}", fmt.Sprintf("%d", mobileTransferMaxBytes>>20))
	page = strings.ReplaceAll(page, "{{DEST}}", htmlEscape(s.currentDestination()))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'")
	_, _ = w.Write([]byte(page))
}

func (s *mobileTransferService) handleUpload(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	if s.stopping || time.Now().After(s.expires) {
		s.mu.Unlock()
		writeMobileJSON(w, http.StatusGone, map[string]any{"error": "接收服务已关闭"})
		return
	}
	index := -1
	for i, item := range s.items {
		if item.BatchID == r.URL.Query().Get("batchId") && item.ID == r.URL.Query().Get("fileId") {
			index = i
			break
		}
	}
	if index < 0 {
		s.mu.Unlock()
		writeMobileJSON(w, http.StatusConflict, map[string]any{"error": "请先登记上传批次"})
		return
	}
	item := s.items[index]
	if item.Status == "imported" || item.Status == "duplicate" {
		s.mu.Unlock()
		writeMobileUploadResult(w, item)
		return
	}
	if item.Status == "uploading" || item.Status == "importing" {
		s.mu.Unlock()
		writeMobileJSON(w, http.StatusConflict, map[string]any{"error": "文件仍在处理中，请稍后重试"})
		return
	}
	item.Status, item.Error = "uploading", ""
	s.items[index] = item
	destination := s.destination
	s.workers.Add(1)
	s.mu.Unlock()
	defer s.workers.Done()
	s.emit(MobileTransferEvent{Type: "state-changed", Item: &item})
	fail := func(status int, message string) {
		item.Status, item.Error = "failed", message
		s.updateItem(index, item)
		writeMobileJSON(w, status, map[string]any{"ok": false, "error": message})
	}

	r.Body = http.MaxBytesReader(w, r.Body, mobileTransferMaxBytes)
	if err := os.MkdirAll(config.Paths().Temp, 0o755); err != nil {
		fail(http.StatusInternalServerError, "电脑端无法创建临时目录")
		return
	}
	tmp, err := os.CreateTemp(config.Paths().Temp, "emulsion-mobile-*")
	if err != nil {
		fail(http.StatusInternalServerError, "电脑端无法创建临时文件")
		return
	}
	tmpPath := tmp.Name()
	defer func() { _ = tmp.Close(); _ = os.Remove(tmpPath) }()
	ctx, cancel := context.WithCancel(r.Context())
	stopCancel := context.AfterFunc(s.ctx, cancel)
	defer stopCancel()
	defer cancel()
	stopBody := context.AfterFunc(ctx, func() { _ = r.Body.Close() })
	defer stopBody()

	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(tmp, hasher), r.Body)
	closeErr := tmp.Close()
	if copyErr != nil {
		status, message := http.StatusBadRequest, "上传中断："+copyErr.Error()
		var tooLarge *http.MaxBytesError
		if errors.As(copyErr, &tooLarge) {
			status, message = http.StatusRequestEntityTooLarge, fmt.Sprintf("单个文件不能超过 %d MB", mobileTransferMaxBytes>>20)
		}
		fail(status, message)
		return
	}
	if closeErr != nil {
		fail(http.StatusInternalServerError, "写入临时文件失败")
		return
	}
	if written != item.Bytes {
		fail(http.StatusBadRequest, "收到的文件大小与登记的文件不符，请重试")
		return
	}
	if ctx.Err() != nil {
		fail(http.StatusGone, "传输已中止")
		return
	}
	item.Status = "importing"
	s.updateItem(index, item)
	result, importErr := s.app.LocalLibrary.ImportCapturedFile(ctx, s.identity, tmpPath, destination, item.Name, media_capture.Source{
		Title: "手机文件传输（" + item.Device + "）", Kind: "mobile-transfer", CapturedAt: time.Now(), SHA256: hex.EncodeToString(hasher.Sum(nil)),
	})
	item.Status, item.AssetID, item.Destination = result.Status, string(result.AssetID), result.Destination
	item.ReceivedAt = time.Now().Format(time.RFC3339)
	if importErr != nil || result.Status == "failed" {
		item.Status, item.Error = "failed", result.Error
		if importErr != nil {
			item.Error = importErr.Error()
		}
		if item.Error == "" {
			item.Error = "导入资源库失败"
		}
	}
	s.updateItem(index, item)
	s.emit(MobileTransferEvent{Type: "received", Item: &item})
	writeMobileUploadResult(w, item)
}

func writeMobileUploadResult(w http.ResponseWriter, item MobileTransferItem) {
	status := http.StatusOK
	if item.Status == "failed" {
		status = http.StatusInternalServerError
	}
	writeMobileJSON(w, status, map[string]any{"ok": item.Status != "failed", "status": item.Status, "name": item.Name, "duplicate": item.Status == "duplicate", "error": item.Error})
}

// htmlEscape 只用于把资源库文件夹名塞进手机页模板，挡掉 & < > 这类会破坏结构的字符。
func htmlEscape(value string) string {
	return html.EscapeString(value)
}

func writeMobileJSON(w http.ResponseWriter, status int, payload map[string]any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// transferDeviceLabel 从 UA 里判断手机型号，写进采集备注，方便回看时知道是哪台设备传的。
func transferDeviceLabel(r *http.Request) string {
	ua := strings.ToLower(r.Header.Get("User-Agent"))
	switch {
	case strings.Contains(ua, "iphone"):
		return "iPhone"
	case strings.Contains(ua, "ipad"):
		return "iPad"
	case strings.Contains(ua, "android"):
		return "Android"
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		return host
	}
	return "手机"
}

func sanitizeUploadName(raw string) string {
	name := filepath.Base(strings.TrimSpace(raw))
	name = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 || r == '/' || r == '\\' {
			return -1
		}
		return r
	}, name)
	if name == "." || name == ".." {
		return ""
	}
	return name
}

func isPrivateRemote(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 10 {
			return true
		}
		if v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31 {
			return true
		}
		if v4[0] == 192 && v4[1] == 168 {
			return true
		}
		// 100.64.0.0/10：运营商级 NAT（Tailscale 也在这一段里）。
		if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
			return true
		}
		if v4[0] == 127 {
			return true
		}
		if v4[0] == 169 && v4[1] == 254 {
			return true
		}
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}

// lanAddresses 给出手机能访问到的本机 IPv4：物理网卡优先，其余合法地址作备选。
//
// 代理 / 虚拟机 / 容器的虚拟网卡必须跳过，否则二维码会编一个手机根本连不上的地址
// （典型是 Clash / Mihomo 的 TUN 模式：默认路由被 198.18.0.1 接管，UDP 探测拿到的就是它）。
// 返回值第二项是要在面板里说明的跳过原因，让用户知道「为什么二维码里不是那个地址」。
func lanAddresses() ([]string, []string) {
	type record struct {
		iface string
		ip    string
	}
	var valid []record
	var warnings []string
	seenWarning := map[string]bool{}

	ifaces, err := net.Interfaces()
	if err != nil {
		return nil, nil
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		virtual := isVirtualAdapterName(iface.Name)
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipnet.IP.To4()
			if ip == nil {
				continue
			}
			if !isPrivateIPv4(ip) && !isBenchmarkIPv4(ip) {
				continue
			}
			value := ip.String()
			// 198.18.0.0/15 是代理 TUN 常用的保留段；名字像代理隧道的也一并算作代理。
			proxyTunnel := isBenchmarkIPv4(ip) || isProxyAdapterName(iface.Name)
			if proxyTunnel {
				message := fmt.Sprintf("已跳过代理虚拟网卡 %s（%s）", iface.Name, value)
				if !seenWarning[message] {
					seenWarning[message] = true
					warnings = append(warnings, message)
				}
				continue
			}
			if virtual {
				// 普通虚拟机 / 容器网卡：静默跳过，不打扰用户。
				continue
			}
			valid = append(valid, record{iface: iface.Name, ip: value})
		}
	}

	// 物理网卡优先级：Wi‑Fi > 有线 > 其它；同一档内按地址稳定排序。
	sort.SliceStable(valid, func(i, j int) bool {
		if rank := adapterRank(valid[i].iface) - adapterRank(valid[j].iface); rank != 0 {
			return rank < 0
		}
		return valid[i].ip < valid[j].ip
	})

	// UDP 探测给出「当前默认路由」的地址：只有它落在某张物理网卡上时，才提到最前面。
	if primary := defaultRouteIPv4(); primary != "" {
		for i, item := range valid {
			if item.ip == primary {
				if i > 0 {
					valid[0], valid[i] = valid[i], valid[0]
				}
				break
			}
		}
	}

	out := make([]string, 0, len(valid))
	seen := map[string]bool{}
	for _, item := range valid {
		if seen[item.ip] {
			continue
		}
		seen[item.ip] = true
		out = append(out, item.ip)
	}
	return out, warnings
}

func defaultRouteIPv4() string {
	conn, err := net.Dial("udp", "8.8.8.8:80")
	if err != nil {
		return ""
	}
	defer conn.Close()
	if addr, ok := conn.LocalAddr().(*net.UDPAddr); ok && addr != nil && addr.IP.To4() != nil {
		return addr.IP.String()
	}
	return ""
}

func adapterRank(name string) int {
	lower := strings.ToLower(name)
	switch {
	case strings.Contains(lower, "wlan"), strings.Contains(lower, "wi-fi"), strings.Contains(lower, "wifi"), strings.Contains(name, "无线"):
		return 0
	case strings.Contains(lower, "ethernet"), strings.Contains(lower, "en"), strings.Contains(name, "以太网"):
		return 1
	}
	return 2
}

var mobileTransferVirtualAdapterTokens = []string{
	"vethernet", "vmware", "virtualbox", "hyper-v", "hyperv", "wsl", "docker", "loopback",
	"npcap", "tailscale", "zerotier", "radmin", "hamachi", "dummy",
}

var mobileTransferProxyAdapterTokens = []string{
	"clash", "mihomo", "sing-box", "singbox", "tun", "tap", "wintun", "wireguard",
	"openvpn", "v2ray", "xray", "surge", "shadow", "proxy", "vpn",
}

func isVirtualAdapterName(name string) bool {
	lower := strings.ToLower(name)
	for _, token := range mobileTransferVirtualAdapterTokens {
		if strings.Contains(lower, token) {
			return true
		}
	}
	return isProxyAdapterName(name)
}

func isProxyAdapterName(name string) bool {
	lower := strings.ToLower(name)
	for _, token := range mobileTransferProxyAdapterTokens {
		if strings.Contains(lower, token) {
			return true
		}
	}
	return false
}

// isBenchmarkIPv4 判断 198.18.0.0/15：代理 TUN 的固定地址段，永远不会是局域网真实地址。
func isBenchmarkIPv4(ip net.IP) bool {
	return ip[0] == 198 && (ip[1] == 18 || ip[1] == 19)
}

func isPrivateIPv4(ip net.IP) bool {
	if ip[0] == 10 || ip[0] == 127 {
		return true
	}
	if ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31 {
		return true
	}
	if ip[0] == 192 && ip[1] == 168 {
		return true
	}
	if ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127 {
		return true
	}
	return false
}
