package main

// Electron sidecar 模式：把 App 当成一个普通对象，用反射暴露成本地 JSON-RPC 服务，
// 并在同一端口上提供「渲染层静态资源 + 桌面动态资产路由」（/__local-library/*、
// /__zine/*、/__articles/*、/__plugin-ui/* 等），与 Wails 的资产服务行为对齐。
//
// 本文件只存在于 emulsion/backend-src（Electron 版自包含后端），emulsion-desktop-v3
// 上游不含它。App 及其 466 个导出方法都定义在 package main 里，无法被外部模块 import，
// 因此 Electron 外壳以 `-electron-rpc host:port` 启动本程序复用同一套逻辑：
//   1. 用 NewApp 构造出与 Wails 完全相同的 App（业务逻辑一行未改）；
//   2. 调用 App.ServiceStartup 完成与正式启动一致的服务装配；
//   3. 每个方法按 ID = FNV-1a-32("main.App."+MethodName) 建立索引——这正是 Wails
//      生成前端 bindings 时用的算法，因此前端 `$Call.ByID(id, ...)` 的 id 精确命中；
//   4. 通过 HTTP POST /rpc 接收调用，通过 -electron-callback 把事件/原生对话框请求送回
//      Electron 主进程。

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/db"
	"mo-gallery-desktop/platformweb"
	assetsvc "mo-gallery-desktop/services/assets"
	"mo-gallery-desktop/services/official"
)

// electronEventSink 由 sidecar 模式注入：App 内部 emitEvent 会先把事件交给它，
// 再由它转发到 Electron 主进程，最终到达渲染层。正常 Wails 模式下为 nil。
var electronEventSink func(name string, data any)

// electronCallbackBase 是 Electron 主进程回调服务的基址（-electron-callback）。
var electronCallbackBase string

var electronCtxType = reflect.TypeFor[context.Context]()
var electronErrType = reflect.TypeFor[error]()

type electronBoundMethod struct {
	name         string
	fqn          string
	id           uint32
	method       reflect.Value
	inputs       []reflect.Type
	isVariadic   bool
	needsContext bool
}

type electronRPC struct {
	app        *App
	ctx        context.Context
	callback   string
	methods    map[uint32]*electronBoundMethod
	httpClient *http.Client
	mu         sync.RWMutex
}

// fnv32a 必须与 Wails internal/hash.Fnv 保持一致（FNV-1a, 32bit）。
func fnv32a(s string) uint32 {
	h := uint32(2166136261)
	for i := 0; i < len(s); i++ {
		h ^= uint32(s[i])
		h *= 16777619
	}
	return h
}

// 与 Wails bindings 内部一致：这些方法不暴露给前端。
var electronInternalMethods = map[string]bool{
	"ServiceName":     true,
	"ServiceStartup":  true,
	"ServiceShutdown": true,
	"ServeHTTP":       true,
}

type electronCallError struct {
	Kind    string `json:"kind"`
	Message string `json:"message"`
}

func (e *electronCallError) Error() string { return e.Message }

func newElectronRPC(app *App) *electronRPC {
	r := &electronRPC{
		app:        app,
		methods:    make(map[uint32]*electronBoundMethod),
		httpClient: &http.Client{Timeout: 10 * time.Minute},
	}
	v := reflect.ValueOf(app)
	t := v.Type()
	for i := 0; i < t.NumMethod(); i++ {
		m := t.Method(i)
		name := m.Name
		if electronInternalMethods[name] {
			continue
		}
		mv := v.Method(i)
		mt := mv.Type()
		fqn := "main.App." + name
		em := &electronBoundMethod{
			name:       name,
			fqn:        fqn,
			id:         fnv32a(fqn),
			method:     mv,
			isVariadic: mt.IsVariadic(),
		}
		n := mt.NumIn()
		em.inputs = make([]reflect.Type, 0, n)
		for j := 0; j < n; j++ {
			in := mt.In(j)
			if j == 0 && in.Implements(electronCtxType) {
				em.needsContext = true
			}
			em.inputs = append(em.inputs, in)
		}
		if _, exists := r.methods[em.id]; exists {
			log.Printf("[electron-rpc] 方法 ID 冲突，跳过 %s (id=%d)", fqn, em.id)
			continue
		}
		r.methods[em.id] = em
	}
	return r
}

func (em *electronBoundMethod) call(ctx context.Context, args []json.RawMessage) (result any, err error) {
	defer func() {
		if rec := recover(); rec != nil {
			result = nil
			err = &electronCallError{Kind: "RuntimeError", Message: fmt.Sprintf("%s: panic: %v", em.fqn, rec)}
		}
	}()

	argCount := len(args)
	if em.needsContext {
		argCount++
	}
	if argCount != len(em.inputs) {
		return nil, &electronCallError{Kind: "TypeError", Message: fmt.Sprintf("%s 期望 %d 个参数，实际 %d", em.fqn, len(em.inputs), argCount)}
	}

	callArgs := make([]reflect.Value, len(em.inputs))
	base := 0
	if em.needsContext {
		callArgs[0] = reflect.ValueOf(ctx)
		base = 1
	}
	for i, raw := range args {
		typ := em.inputs[base+i]
		ptr := reflect.New(typ)
		if uerr := json.Unmarshal(raw, ptr.Interface()); uerr != nil {
			return nil, &electronCallError{Kind: "TypeError", Message: fmt.Sprintf("%s: 第 %d 个参数解析失败: %v", em.fqn, i, uerr)}
		}
		callArgs[base+i] = ptr.Elem()
	}

	var results []reflect.Value
	if em.isVariadic {
		results = em.method.CallSlice(callArgs)
	} else {
		results = em.method.Call(callArgs)
	}

	var first any
	hasFirst := false
	var multi []any
	var errs []error
	for _, rv := range results {
		if rv.Type() == electronErrType {
			if rv.IsNil() {
				continue
			}
			errs = append(errs, rv.Interface().(error))
			continue
		}
		val := rv.Interface()
		if !hasFirst {
			first = val
			hasFirst = true
		} else {
			multi = append(multi, val)
		}
	}
	if len(errs) > 0 {
		return nil, &electronCallError{Kind: "RuntimeError", Message: errs[0].Error()}
	}
	if !hasFirst {
		return nil, nil
	}
	if multi != nil {
		return append([]any{first}, multi...), nil
	}
	return first, nil
}

func (r *electronRPC) pushEvent(name string, data any) {
	if r.callback == "" {
		return
	}
	payload, err := json.Marshal(map[string]any{"name": name, "data": data})
	if err != nil {
		return
	}
	go func() {
		resp, perr := r.httpClient.Post(r.callback+"/event", "application/json", bytes.NewReader(payload))
		if perr == nil {
			_ = resp.Body.Close()
		}
	}()
}

func writeJSONError(w http.ResponseWriter, status int, kind, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"kind": kind, "message": message}})
}

// ── Electron 原生对话框桥（供 app_dialogs.go 的 desktopFileDialog 调用）─────────

func apiFilters(filters []application.FileFilter) []map[string]string {
	out := make([]map[string]string, 0, len(filters))
	for _, f := range filters {
		out = append(out, map[string]string{"displayName": f.DisplayName, "pattern": f.Pattern})
	}
	return out
}

func electronPostCallback(pathSuffix string, payload map[string]any) (map[string]any, error) {
	return electronPostCallbackContext(context.Background(), pathSuffix, payload)
}

func electronPostCallbackContext(ctx context.Context, pathSuffix string, payload map[string]any) (map[string]any, error) {
	if electronCallbackBase == "" {
		return nil, fmt.Errorf("Electron 回调未就绪（缺少 -electron-callback）")
	}
	body, _ := json.Marshal(payload)
	client := &http.Client{Timeout: 10 * time.Minute}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, electronCallbackBase+pathSuffix, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var out map[string]any
	if derr := json.NewDecoder(resp.Body).Decode(&out); derr != nil {
		return nil, derr
	}
	return out, nil
}

func electronPostDialog(payload map[string]any) (map[string]any, error) {
	return electronPostCallback("/dialog", payload)
}

// electronWindowCloseHandlers 记录每个 Electron 窗口 key 关闭时该触发的 Go 回调
// （菜单窗口用它把槽位从全局表里摘掉）。
var electronWindowCloseHandlers sync.Map

func electronRegisterWindowClose(key string, fn func()) {
	if key == "" {
		return
	}
	if fn == nil {
		electronWindowCloseHandlers.Delete(key)
		return
	}
	electronWindowCloseHandlers.Store(key, fn)
}

// electronOpenWindow 让 Electron 打开/聚焦一个次级窗口（异步，不阻塞调用方）。
func electronOpenWindow(key, title, url string, width, height, minWidth, minHeight int) {
	go func() {
		_, _ = electronPostCallback("/window", map[string]any{
			"kind":      "window",
			"key":       key,
			"title":     title,
			"url":       url,
			"width":     width,
			"height":    height,
			"minWidth":  minWidth,
			"minHeight": minHeight,
		})
	}()
}

// electronQuit / electronHideToTray 让 Electron 执行退出 / 隐藏主窗口。
func electronQuit() {
	go func() { _, _ = electronPostCallback("/quit", map[string]any{}) }()
}

func electronHideToTray() {
	go func() { _, _ = electronPostCallback("/tray-hide", map[string]any{}) }()
}

// electronOpenPlatform 让 Electron 用「每账号独立持久分区」打开平台网页窗口。
//
// login=true 表示这是「绑定新账号」的登录网页：Electron 会把它做成主窗口的无边框 owned
// 子窗口（不进任务栏），再由 electronPlacePlatformLogin 摆进登录弹窗的「洞」里，
// 看起来就是一个应用内弹窗，而不是另弹一个顶层窗口。login=false 是普通的平台网页窗口。
func electronOpenPlatform(platform, url, title, key string, login bool) {
	go func() {
		_, _ = electronPostCallback("/platform", map[string]any{
			"platform": platform,
			"url":      url,
			"title":    title,
			"key":      key,
			"login":    login,
		})
	}()
}

// electronPlacePlatformLogin 把 Electron 承载的登录网页窗口摆到主窗口客户区里的矩形
// （x/y/w/h 为 CSS px，相对主窗口内容区左上角；dpr 仅供对齐，Electron 侧以 DIP 处理）。
// 前端随「洞」的尺寸/位置变化（打开、缩放、拖动）低频调用，Electron 换算成屏幕坐标后
// setBounds 并在首次摆放时显示窗口。
func electronPlacePlatformLogin(key string, x, y, w, h int, dpr float64) {
	go func() {
		_, _ = electronPostCallback("/platform-login-place", map[string]any{
			"key": key,
			"x":   x,
			"y":   y,
			"w":   w,
			"h":   h,
			"dpr": dpr,
		})
	}()
}

func electronClosePlatform(key string) {
	go func() { _, _ = electronPostCallback("/platform-close", map[string]any{"key": key}) }()
}

// electronSetPlatformVisible 显示 / 隐藏 Electron 承载的平台网页窗口。
// 公众号发表时二维码要盖在原生网页窗口之上：先 hide() 这个 BrowserWindow，扫完 / 失败再 show()。
func electronSetPlatformVisible(key string, visible bool) {
	go func() {
		_, _ = electronPostCallback("/platform-visible", map[string]any{"key": key, "visible": visible})
	}()
}

// ── 内嵌平台 pane 注册（Electron WebContentsView 模式）──────────────────────────
var electronPaneMu sync.Mutex
var electronPanePages = map[string]platformweb.Page{}

func electronPaneSet(key string, p platformweb.Page) {
	electronPaneMu.Lock()
	electronPanePages[key] = p
	electronPaneMu.Unlock()
}

// electronPaneSetTitle 只更新已存在页签的标题（不新增、不覆盖其它字段）。
func electronPaneSetTitle(key, title string) {
	electronPaneMu.Lock()
	if p, ok := electronPanePages[key]; ok {
		p.Title = title
		electronPanePages[key] = p
	}
	electronPaneMu.Unlock()
}
func electronPaneDelete(key string) {
	electronPaneMu.Lock()
	for pageKey, page := range electronPanePages {
		if pageKey == key || page.AccountKey == key {
			delete(electronPanePages, pageKey)
		}
	}
	electronPaneMu.Unlock()
}
func electronPaneGet(key string) (platformweb.Page, bool) {
	electronPaneMu.Lock()
	defer electronPaneMu.Unlock()
	p, ok := electronPanePages[key]
	return p, ok
}
func electronPaneList() []platformweb.Page {
	electronPaneMu.Lock()
	defer electronPaneMu.Unlock()
	out := make([]platformweb.Page, 0, len(electronPanePages))
	for _, p := range electronPanePages {
		out = append(out, p)
	}
	// 固定顺序：Go map 遍历顺序随机，前端每秒轮询 ListPlatformWebPages 会让「已打开网页」
	// 列表顺序来回抖动（用户什么都没点，顺序却在变）。这里按账号键 + 页签键排序，稳定下来。
	sort.Slice(out, func(i, j int) bool {
		if out[i].AccountKey != out[j].AccountKey {
			return out[i].AccountKey < out[j].AccountKey
		}
		if out[i].Key != out[j].Key {
			return out[i].Key < out[j].Key
		}
		return out[i].URL < out[j].URL
	})
	return out
}

func electronPaneAttach(key, url string, x, y, w, h int) {
	accountKey := key
	if i := indexByte(key, '#'); i >= 0 {
		accountKey = key
	}
	electronPaneMu.Lock()
	if _, exists := electronPanePages[key]; !exists {
		electronPanePages[key] = platformweb.Page{Key: key, AccountKey: accountKey, URL: url, Ready: true}
	}
	electronPaneMu.Unlock()
	go func() {
		_, _ = electronPostCallback("/platform-pane-attach", map[string]any{
			"key": key, "url": url, "x": x, "y": y, "w": w, "h": h,
		})
	}()
}

func electronPaneBounds(key string, x, y, w, h int) {
	go func() {
		_, _ = electronPostCallback("/platform-pane-bounds", map[string]any{"key": key, "x": x, "y": y, "w": w, "h": h})
	}()
}

func electronPaneVisible(key string, visible bool) {
	go func() {
		_, _ = electronPostCallback("/platform-pane-visible", map[string]any{"key": key, "visible": visible})
	}()
}

func electronPaneClose(key string) {
	electronPaneDelete(key)
	go func() {
		_, _ = electronPostCallback("/platform-pane-close", map[string]any{"key": key})
	}()
}

// electronPaneLogout 退出账号：删除页签登记，并让 Electron 主进程清空该账号的 persist 分区
// （cookie / localStorage / cache），实现真正的「退出登录」。与 electronPaneClose（只关闭、
// 保留登录态）区分开。
func electronPaneLogout(key string) {
	electronPaneDelete(key)
	go func() {
		_, _ = electronPostCallback("/platform-pane-clear", map[string]any{"key": key})
	}()
}

func electronPaneNav(key, action string) {
	go func() {
		_, _ = electronPostCallback("/platform-pane-nav", map[string]any{"key": key, "action": action})
	}()
}

func indexByte(s string, b byte) int {
	for i := 0; i < len(s); i++ {
		if s[i] == b {
			return i
		}
	}
	return -1
}

func toStringSlice(v any) []string {
	arr, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(arr))
	for _, x := range arr {
		if s, ok := x.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func (a *App) electronOpenFile(opts *application.OpenFileDialogOptions) ([]string, error) {
	if opts == nil {
		return nil, nil
	}
	res, err := electronPostDialog(map[string]any{
		"kind": "openFile",
		"options": map[string]any{
			"title":                   opts.Title,
			"defaultDirectory":        opts.Directory,
			"allowsMultipleSelection": opts.AllowsMultipleSelection,
			"canChooseDirectories":    opts.CanChooseDirectories,
			"canChooseFiles":          opts.CanChooseFiles,
			"filters":                 apiFilters(opts.Filters),
		},
	})
	if err != nil {
		return nil, err
	}
	return toStringSlice(res["paths"]), nil
}

func (a *App) electronSaveFile(opts *application.SaveFileDialogOptions) (string, error) {
	if opts == nil {
		return "", nil
	}
	res, err := electronPostDialog(map[string]any{
		"kind": "saveFile",
		"options": map[string]any{
			"title":            opts.Title,
			"defaultDirectory": opts.Directory,
			"defaultFilename":  opts.Filename,
			"filters":          apiFilters(opts.Filters),
		},
	})
	if err != nil {
		return "", err
	}
	if s, ok := res["path"].(string); ok {
		return s, nil
	}
	return "", nil
}

// ── 静态资源 + 动态资产路由 ─────────────────────────────────────────────────

func buildAssetHandler(app *App, webRoot string) http.Handler {
	pluginMedia := assetsvc.NewPluginMediaHandler(app.StoragePlugins, config.CacheDir())
	pluginUI := assetsvc.NewPluginUIHandler(app.StoragePlugins)
	pluginIcon := assetsvc.NewPluginIconHandler(app.StoragePlugins)
	zine := assetsvc.NewZineAssetHandler(app.Proxy)
	var local http.Handler
	if app.LocalLibrary != nil {
		local = app.LocalLibrary.AssetHandler()
	}
	officialCloud := official.NewOfficialCloudAssetHandler(app.officialCloudSession)
	articleAssets := assetsvc.NewArticleAssetHandler(db.ArticleAssets{})
	mw := assetsvc.NewDesktopAssetMiddleware(pluginMedia, pluginUI, pluginIcon, zine, local, officialCloud, articleAssets)
	return mw(spaHandler(webRoot))
}

func spaHandler(webRoot string) http.Handler {
	if webRoot == "" {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.NotFound(w, r)
		})
	}
	fs := http.FileServer(http.Dir(webRoot))
	index := filepath.Join(webRoot, "index.html")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := path.Clean("/" + r.URL.Path)
		full := filepath.Join(webRoot, filepath.FromSlash(clean))
		if info, err := os.Stat(full); err == nil && !info.IsDir() {
			// Vite 产物里的 assets/* 文件名带内容哈希，内容变了名字就变，可以永久缓存；
			// index.html 是入口，必须每次回源，否则升级后会继续加载旧 index 和旧 bundle。
			if strings.HasPrefix(clean, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			fs.ServeHTTP(w, r)
			return
		}
		// SPA 兜底：未知路径回 index.html（HashRouter 由前端处理路由）
		w.Header().Set("Cache-Control", "no-store")
		http.ServeFile(w, r, index)
	})
}

// runElectronRPCServer 是 `-electron-rpc` 模式的入口：装配服务并阻塞式提供服务。
func runElectronRPCServer(app *App, addr, callback, webRoot string) {
	r := newElectronRPC(app)
	r.callback = callback
	electronCallbackBase = callback

	// 平台登录检测复用上游 CDP 逻辑：把 platformweb 的调试端口指向 Electron 的 CDP，
	// 关窗也交给 Electron。未设置 EMULSION_CDP_PORT 时保持原 WebView2 行为。
	if cdp := os.Getenv("EMULSION_CDP_PORT"); cdp != "" {
		if p, aerr := strconv.Atoi(cdp); aerr == nil && p > 0 {
			platformweb.ElectronDebugPort = func(string) (int, error) { return p, nil }
		}
	}
	platformweb.ElectronCloseWindow = func(key string) { electronClosePlatform(key) }
	platformweb.ElectronWindowVisible = func(key string, visible bool) { electronSetPlatformVisible(key, visible) }

	electronEventSink = r.pushEvent

	ctx := context.Background()
	r.ctx = ctx
	if err := app.ServiceStartup(ctx, application.ServiceOptions{}); err != nil {
		log.Fatalf("[electron-rpc] ServiceStartup 失败: %v", err)
	}

	rpcMux := http.NewServeMux()
	// 本地 RPC 鉴权：主进程每次启动随机生成 token 经 EMULSION_RPC_TOKEN 注入；/rpc 与
	// /window-closed 必须携带正确 Bearer，且 Host 必须是本机监听地址，避免任意本地进程
	// 或跨源网页直接调用后端方法（见 docs/SECURITY-REVIEW.md S2）。
	rpcToken := os.Getenv("EMULSION_RPC_TOKEN")
	expectedHost := addr
	authorized := func(req *http.Request) bool {
		if rpcToken == "" || req.Host != expectedHost {
			return false
		}
		return subtle.ConstantTimeCompare([]byte(req.Header.Get("Authorization")), []byte("Bearer "+rpcToken)) == 1
	}
	rpcMux.HandleFunc("/health", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"ok":true,"methods":%d}`, len(r.methods))
	})
	rpcMux.HandleFunc("/rpc", func(w http.ResponseWriter, req *http.Request) {
		if !authorized(req) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if req.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		req.Body = http.MaxBytesReader(w, req.Body, 8<<20)
		var body struct {
			ID   uint32            `json:"id"`
			Args []json.RawMessage `json:"args"`
		}
		if derr := json.NewDecoder(req.Body).Decode(&body); derr != nil {
			writeJSONError(w, http.StatusBadRequest, "TypeError", "请求解析失败: "+derr.Error())
			return
		}
		em := r.methods[body.ID]
		if em == nil {
			writeJSONError(w, http.StatusNotFound, "ReferenceError", fmt.Sprintf("未知方法 ID %d", body.ID))
			return
		}
		result, cerr := em.call(ctx, body.Args)
		w.Header().Set("Content-Type", "application/json")
		if cerr != nil {
			kind, msg := "RuntimeError", cerr.Error()
			if ce, ok := cerr.(*electronCallError); ok {
				kind, msg = ce.Kind, ce.Message
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"kind": kind, "message": msg}})
			return
		}
		// 先序列化再写：json.Encoder 遇到不可序列化的值（例如 time.Time 年份越界）
		// 会把错误留在返回值里、一个字节都不写，响应就成了「200 + 空 body」。
		// 前端那边 JSON.parse('') 兜成 {}，表现为「结果字段全是空」这种幽灵故障，
		// 排查成本极高（本次 2026-11 的「向量详情弹窗全空」就是这么来的）。
		payload, encErr := json.Marshal(map[string]any{"result": result})
		if encErr != nil {
			log.Printf("[electron-rpc] 方法 %d 返回值序列化失败: %v", body.ID, encErr)
			writeJSONError(w, http.StatusInternalServerError, "RuntimeError",
				fmt.Sprintf("%s 的返回值无法序列化: %v", em.fqn, encErr))
			return
		}
		_, _ = w.Write(payload)
	})

	assets := buildAssetHandler(app, webRoot)
	final := http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/health", "/rpc":
			rpcMux.ServeHTTP(w, req)
			return
		case "/window-closed":
			if !authorized(req) {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			var body struct {
				Key string `json:"key"`
			}
			_ = json.NewDecoder(req.Body).Decode(&body)
			if raw, ok := electronWindowCloseHandlers.Load(body.Key); ok {
				if fn, ok2 := raw.(func()); ok2 && fn != nil {
					go fn()
				}
				electronWindowCloseHandlers.Delete(body.Key)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		assets.ServeHTTP(w, req)
	})

	ln, lerr := net.Listen("tcp", addr)
	if lerr != nil {
		log.Fatalf("[electron-rpc] 监听 %s 失败: %v", addr, lerr)
	}
	log.Printf("[electron-rpc] 已启动 %s（%d 个方法），webRoot=%q，回调 %s", addr, len(r.methods), webRoot, callback)
	// 显式设置超时，避免慢连接/超大请求占用后端（RPC 带鉴权，未授权请求在 handler 内直接 401）。
	srv := &http.Server{
		Handler:           final,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       2 * time.Minute,
	}
	if serr := srv.Serve(ln); serr != nil {
		log.Fatalf("[electron-rpc] 服务退出: %v", serr)
	}
}
