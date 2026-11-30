package main

// 局域网传图：桌面端在局域网里起一个一次性的接收页，手机扫码打开后选照片直传，
// 文件落进资源库「采集箱」（复用 ImportCapturedFile 的去重 / 备注 / 索引队列）。
//
// 为什么不用云端中转：同一 Wi-Fi 下这是最快、最省流量的路；只有跨网络才需要 MO云。
// 服务只在用户打开「局域网传输」面板期间存在，监听 0.0.0.0 随机端口，URL 里带一次性
// token（关闭面板即失效），并且只接受私有网段来源，避免同网段的其他机器往里塞文件。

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

	"mo-gallery-desktop/media_capture"
)

//go:embed mobile_transfer_page.html
var mobileTransferPageFS embed.FS

const mobileTransferPageName = "mobile_transfer_page.html"

// 单文件上限 2 GiB：手机照片远小于这个数，视频也够用；再大就不是「传图」了。
const mobileTransferMaxBytes int64 = 2 << 30

// 面板打开后最长存活 6 小时，防止用户忘了关一直开着接收口。
const mobileTransferTTL = 6 * time.Hour

// mobileTransferDefaultDestination 与 ImportCapturedFile 的约定一致：不存在时会自动创建。
const mobileTransferDefaultDestination = "采集箱"

type MobileTransferItem struct {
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
	Active    bool                 `json:"active"`
	URL       string               `json:"url"`
	Port      int                  `json:"port"`
	Addresses []string             `json:"addresses"`
	StartedAt string               `json:"startedAt"`
	ExpiresAt string               `json:"expiresAt"`
	MaxBytes  int64                `json:"maxBytes"`
	Items     []MobileTransferItem `json:"items"`
	// Destination 是当前接收目录（相对资源库根，默认「采集箱」）。
	Destination string `json:"destination"`
	// Warnings 是给面板的说明（例如「已跳过代理虚拟网卡 198.18.0.1」），不阻断使用。
	Warnings []string `json:"warnings"`
}

type MobileTransferEvent struct {
	Type string              `json:"type"`
	Name string              `json:"name,omitempty"`
	Item *MobileTransferItem `json:"item,omitempty"`
}

type mobileTransferService struct {
	app     *App
	mu      sync.Mutex
	srv     *http.Server
	ln      net.Listener
	token   string
	url     string
	port    int
	addr    []string
	started time.Time
	expires time.Time
	items   []MobileTransferItem
	notes   []string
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
func (a *App) StartMobileTransfer() (MobileTransferState, error) {
	if _, err := a.LocalLibrary.CaptureIdentity(); err != nil {
		return MobileTransferState{}, errors.New("请先打开本地资源库")
	}

	mobileTransferMu.Lock()
	if svc := mobileTransferActive; svc != nil {
		mobileTransferMu.Unlock()
		return svc.state(), nil
	}
	mobileTransferMu.Unlock()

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
	svc := &mobileTransferService{
		app:     a,
		ln:      ln,
		token:   token,
		port:    port,
		addr:    addresses,
		url:     fmt.Sprintf("http://%s:%d/t/%s/", addresses[0], port, token),
		started: time.Now(),
		expires: time.Now().Add(mobileTransferTTL),
		notes:   warnings,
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

	mobileTransferMu.Lock()
	mobileTransferActive = svc
	mobileTransferMu.Unlock()

	a.emitEvent("mobile-transfer:event", MobileTransferEvent{Type: "started"})
	return svc.state(), nil
}

func (a *App) StopMobileTransfer() error {
	mobileTransferMu.Lock()
	svc := mobileTransferActive
	mobileTransferActive = nil
	mobileTransferMu.Unlock()
	if svc == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := svc.srv.Shutdown(ctx); err != nil {
		_ = svc.srv.Close()
	}
	a.emitEvent("mobile-transfer:event", MobileTransferEvent{Type: "stopped"})
	return nil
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
func (a *App) SetMobileTransferDestination(destination string) error {
	mobileTransferMu.Lock()
	svc := mobileTransferActive
	mobileTransferMu.Unlock()
	if svc == nil {
		return errors.New("接收页还没打开，请先点「局域网传输」")
	}
	snapshot, err := a.LocalLibrary.CaptureIdentity()
	if err != nil {
		return errors.New("资源库还没打开")
	}
	normalized, err := validateMobileTransferDestination(snapshot.RootPath, destination)
	if err != nil {
		return err
	}
	svc.mu.Lock()
	svc.destination = normalized
	svc.mu.Unlock()
	a.emitEvent("mobile-transfer:event", MobileTransferEvent{Type: "destination-changed", Name: normalized})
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
	items := make([]MobileTransferItem, len(s.items))
	copy(items, s.items)
	return MobileTransferState{
		Active:    true,
		URL:       s.url,
		Port:      s.port,
		Addresses: s.addr,
		StartedAt: s.started.Format(time.RFC3339),
		ExpiresAt: s.expires.Format(time.RFC3339),
		MaxBytes:  mobileTransferMaxBytes,
		Items:     items,
		// Destination 与 items 同锁，保证面板看到的落点就是下一张的落点。
		Destination: s.destination,
		Warnings:    append([]string(nil), s.notes...),
	}
}

func (s *mobileTransferService) appendItem(item MobileTransferItem) {
	s.mu.Lock()
	s.items = append(s.items, item)
	if len(s.items) > 200 {
		s.items = s.items[len(s.items)-200:]
	}
	s.mu.Unlock()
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
	s.app.emitEvent("mobile-transfer:event", event)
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
	r.Body = http.MaxBytesReader(w, r.Body, mobileTransferMaxBytes)
	name := sanitizeUploadName(r.URL.Query().Get("name"), r.Header.Get("Content-Type"))
	if !allowedUploadName(name, r.Header.Get("Content-Type")) {
		writeMobileJSON(w, http.StatusUnsupportedMediaType, map[string]any{"ok": false, "error": "只支持照片与视频文件"})
		return
	}
	device := transferDeviceLabel(r)

	snapshot, err := s.app.LocalLibrary.CaptureIdentity()
	if err != nil {
		writeMobileJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "桌面端的资源库还没打开"})
		return
	}

	tmp, err := os.CreateTemp("", "emulsion-mobile-*")
	if err != nil {
		writeMobileJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "电脑端无法创建临时文件"})
		return
	}
	tmpPath := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}()

	s.emit(MobileTransferEvent{Type: "upload-start", Name: name})

	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(tmp, hasher), r.Body)
	closeErr := tmp.Close()
	if copyErr != nil {
		s.emit(MobileTransferEvent{Type: "upload-failed", Name: name})
		status := http.StatusBadRequest
		msg := "上传中断：" + copyErr.Error()
		if strings.Contains(copyErr.Error(), "http: request body too large") {
			status = http.StatusRequestEntityTooLarge
			msg = fmt.Sprintf("单张不能超过 %d MB", mobileTransferMaxBytes>>20)
		}
		writeMobileJSON(w, status, map[string]any{"ok": false, "error": msg})
		return
	}
	if closeErr != nil {
		writeMobileJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "写入临时文件失败"})
		return
	}
	if written == 0 {
		writeMobileJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "收到的是空文件"})
		return
	}

	result, importErr := s.app.LocalLibrary.ImportCapturedFile(
		context.Background(),
		snapshot,
		tmpPath,
		s.currentDestination(),
		name,
		media_capture.Source{
			Title:      "手机传图（" + device + "）",
			Kind:       "mobile-transfer",
			CapturedAt: time.Now(),
			SHA256:     hex.EncodeToString(hasher.Sum(nil)),
		},
	)
	item := MobileTransferItem{
		Name:       name,
		Status:     result.Status,
		AssetID:    string(result.AssetID),
		Bytes:      written,
		ReceivedAt: time.Now().Format(time.RFC3339),
		Device:     device,
	}
	if result.Destination != "" {
		item.Destination = result.Destination
	}
	if importErr != nil || result.Status == "failed" {
		item.Status = "failed"
		item.Error = result.Error
		if importErr != nil {
			item.Error = importErr.Error()
		}
		if item.Error == "" {
			item.Error = "导入资源库失败"
		}
	}
	if item.Status == "imported" {
		item.Name = filepath.Base(filepath.FromSlash(item.Destination))
	}
	s.appendItem(item)
	s.emit(MobileTransferEvent{Type: "received", Item: &item})

	status := http.StatusOK
	if item.Status == "failed" {
		status = http.StatusInternalServerError
	}
	writeMobileJSON(w, status, map[string]any{
		"ok":        item.Status != "failed",
		"status":    item.Status,
		"name":      item.Name,
		"duplicate": item.Status == "duplicate",
		"error":     item.Error,
	})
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

func sanitizeUploadName(raw, contentType string) string {
	name := filepath.Base(strings.TrimSpace(raw))
	name = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 || r == '/' || r == '\\' {
			return -1
		}
		return r
	}, name)
	if name == "" || name == "." || name == ".." {
		name = "手机照片_" + time.Now().Format("20060102_150405") + extForMime(contentType)
	}
	if ext := filepath.Ext(name); ext == "" {
		name += extForMime(contentType)
	}
	if len(name) > 160 {
		ext := filepath.Ext(name)
		base := strings.TrimSuffix(name, ext)
		if len(base) > 120 {
			base = base[:120]
		}
		name = base + ext
	}
	return name
}

func extForMime(contentType string) string {
	mime := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	switch mime {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	case "image/avif":
		return ".avif"
	case "image/heic", "image/heif":
		return ".heic"
	case "image/tiff":
		return ".tif"
	case "video/quicktime":
		return ".mov"
	case "video/mp4":
		return ".mp4"
	}
	return ".jpg"
}

var mobileTransferAllowedExt = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".gif": true, ".webp": true,
	".avif": true, ".heic": true, ".heif": true, ".tif": true, ".tiff": true,
	".bmp": true, ".dng": true, ".cr2": true, ".cr3": true, ".nef": true,
	".arw": true, ".raf": true, ".orf": true, ".rw2": true,
	".mp4": true, ".mov": true, ".m4v": true,
}

// allowedUploadName 先看扩展名（有扩展名就以它为准，挡住 .exe 改名的东西），
// 没扩展名时再退回 MIME 判断。
func allowedUploadName(name, contentType string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	if ext != "" {
		return mobileTransferAllowedExt[ext]
	}
	mime := strings.ToLower(strings.Split(contentType, ";")[0])
	return strings.HasPrefix(mime, "image/") || strings.HasPrefix(mime, "video/")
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
