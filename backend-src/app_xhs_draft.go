package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mo-gallery-desktop/db"
	"mo-gallery-desktop/platformweb"
	assetsvc "mo-gallery-desktop/services/assets"
)

// 小红书图文草稿：把一篇挂载文章「填进」小红书创作平台的图文编辑页。
//
// 为什么不能像公众号那样直接调接口：小红书没有开放发布接口（公众号有 `PublishWeChatWebDraft`
// 走 `official.WeChatWebClient`），创作者后台的图文编辑页只能由浏览器里的人工操作完成。
// 于是这里走**另一条路**：在这个账号自己的 WebView2 实例上（每个 `xiaohongshu#<账号ID>`
// 独立 profile，登录态已经在里面）用 CDP 打开图文发布页、上传草稿里的本地图片、填标题与正文，
// 最后点「暂存离开 / 存草稿」。cookie 不离开本机、不落前端，与公众号那条链路的信息暴露面一致。
//
// 边界（刻意不做的事）：
//   - **不点「发布」**：发布是账号侧不可撤销的动作，最后一步留给用户在那个窗口里确认；
//   - 不做「登录态探测」：找不到标题/正文输入框就报错并让用户先登录，不猜；
//   - 平台结构变了就**明确报错**（哪一步没找到），不静默只复制文本 —— 用户点的是「填入草稿」，
//     悄悄降级成「复制到剪贴板」会让人以为草稿已经建好了。
//
// 为什么在这个文件里还留着一组纯函数（`xhsClipDraft` / `xhsArticleAssetRef`）：它们的输入是
// 前端给的一串地址与文本，输出是「贴到平台上的样子」，都是可单测的；CDP 那部分只能真机验收。

// 小红书图文发布页：`target=image` 直接落在「上传图文」这一栏（不是视频那一栏）。
const xhsComposeURL = "https://creator.xiaohongshu.com/publish/publish?source=official&from=menu&target=image"

// 平台上限，与 `frontend/src/components/xhs-preview/XhsNotePreview.tsx` 的 `XHS_*_LIMIT` 同值。
// 超限的部分由我们**先截断**再填，而不是交给创作页去截：那边截断是静默的，用户看不出丢了什么，
// 这里的截断会在结果里明说（并且前端仍可用「复制标题与正文」拿到全文）。
const (
	xhsTitleLimit = 20
	xhsBodyLimit  = 1000
	xhsImageLimit = 18
)

// xhsTopicRef / xhsLocationRef / xhsCollectionRef / xhsActivityRef 是发布资料里
// 由用户选中的平台对象。它们只带「在页面上认得出这一项」的最小字段：真正的 id / link
// 由创作页自己的联想和设置项校验，我们不在 Go 侧拼接口请求。
type xhsTopicRef struct {
	ID   string `json:"id,omitempty"`
	Name string `json:"name"`
	Link string `json:"link,omitempty"`
}

type xhsLocationRef struct {
	PoiID   string `json:"poiId,omitempty"`
	PoiType int    `json:"poiType,omitempty"`
	Name    string `json:"name"`
	Subname string `json:"subname,omitempty"`
}

type xhsCollectionRef struct {
	// ID 为空表示「按名称在创作页里找，找不到就新建」。
	ID   string `json:"id,omitempty"`
	Name string `json:"name"`
	Desc string `json:"desc,omitempty"`
}

type xhsActivityRef struct {
	ActivityID   int64  `json:"activityId,omitempty"`
	ActivityName string `json:"activityName"`
}

// xhsDraftInput 是「把这篇填进小红书图文编辑页」的入参。
//
// `Images` 给的是草稿里的文章素材地址或 HTTP(S) 图片。**前端不碰文件系统**：
// 由 Go 侧解析原文件或下载到文章工作区 .tmp，准备成真实路径 —— 页面里上传
// 图片必须交给 WebView2 的 `<input type=file>`，而它只认本机绝对路径。
type xhsDraftInput struct {
	Title  string   `json:"title"`
	Body   string   `json:"body"`
	Images []string `json:"images"`
	// Mode 决定收尾动作：空 / "draft" 走「存草稿」，"publish" 直接在创作页点「发布」。
	// 两者都仍在账号自己的 WebView2 里由平台页面完成，不调小红书接口。
	Mode string `json:"mode"`
	// 发布资料：正文、图片填好后，按页面自己的交互逐项应用，避免把话题当纯文本塞进去。
	Topics     []xhsTopicRef     `json:"topics,omitempty"`
	Location   *xhsLocationRef   `json:"location,omitempty"`
	Collection *xhsCollectionRef `json:"collection,omitempty"`
	Activity   *xhsActivityRef   `json:"activity,omitempty"`
}

// xhsDraftResult 描述这次填入**实际**发生了什么，前端据此写挂载状态与提示。
type xhsDraftResult struct {
	// Title / Body 是真正填进去的那份内容（可能已被按平台上限截断）。
	Title string `json:"title"`
	Body  string `json:"body"`
	// Images 是成功随草稿上传的图片数，Skipped 是超过 18 张上限而未上传的数量。
	Images  int `json:"images"`
	Skipped int `json:"skipped"`
	// Saved 表示是否点到了「暂存离开 / 存草稿」。
	Saved bool `json:"saved"`
	// Published 表示是否在创作页点到了「发布」并拿到平台的成功回执。
	Published bool `json:"published"`
	// NoteURL 是发布成功后的小红书笔记地址（拿不到时为空）。
	NoteURL string `json:"noteUrl"`
	// Clipped 表示标题或正文按平台上限被截断过。
	Clipped bool `json:"clipped"`
	// Warnings 是发布资料里没能自动应用的项（话题 / 地点 / 合集 / 活动）。
	// 内容仍然填好了，用户可在窗口里手动补齐；不把整次填入判成失败。
	Warnings []string `json:"warnings,omitempty"`
	// Message 是可以直接写进挂载记录、给用户看的一句话。
	Message string `json:"message"`
}

// xhsProbe 是页面状态探针的结果（一段 JS 返回的 JSON）。
type xhsProbe struct {
	Upload bool   `json:"upload"`
	Title  bool   `json:"title"`
	Editor bool   `json:"editor"`
	Login  bool   `json:"login"`
	Href   string `json:"href"`
}

// PublishXhsDraft 把一篇挂载文章填进该账号的小红书图文编辑页。
//
// 窗口策略：该账号的实例（内嵌 pane 或应用内窗口）已经存在就直接用它；没有就开一个应用内
// 顶层窗口并导航到图文发布页。两种情况都能保证「用户看到的就是被填好的那一页」。
//
// 为什么先开窗口再连 CDP：`--remote-debugging-port` 是 platformweb 给**每个实例**分配的
// （见 `platformweb.DebugPort`），没有实例就没有端口，也就没有页面可操作。
func (a *App) PublishXhsDraft(accountId string, input xhsDraftInput) (result *xhsDraftResult, err error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("缺少小红书账号")
	}
	title, body, clipped := xhsClipDraft(input.Title, input.Body)
	if strings.TrimSpace(body) == "" {
		return nil, errors.New("正文为空，没有可填入的内容")
	}
	// 图片准备与发布资料（话题 / 地点 / 合集 / 活动）都在总时限内；
	// 页面交互比单纯填字慢，留足时间，避免最后一两项被上下文取消。
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	defer cancel()
	files, skipped, cleanup, err := xhsPrepareImages(ctx, input.Images, db.DraftsWorkspaceDir())
	defer cleanup()
	if err != nil {
		return nil, err
	}

	key := "xiaohongshu#" + accountId
	port, opened, err := xhsEnsurePortWithOwnership(key)
	if err != nil {
		return nil, err
	}

	keepWindow := false
	defer func() {
		if err != nil && opened && !keepWindow {
			xhsCloseOwnedWindow(key, port)
		}
	}()

	conn, err := xhsComposeConn(ctx, port, key)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	// ① 等创作页起来。登录态失效时小红书会跳到登录页，这时要给出「先登录」而不是
	// 「没找到输入框」——两者的处理动作完全不同。
	probe, err := xhsWaitProbe(ctx, conn, func(p xhsProbe) bool { return p.Upload || p.Login }, 35*time.Second)
	if err != nil {
		return nil, fmt.Errorf("小红书创作页没有打开：%w", err)
	}
	if probe.Login {
		keepWindow = true // 留给用户登录；既有窗口与已填内容也不能被失败清理误关。
		return nil, errors.New("这个账号的小红书登录态已失效：请在弹出的窗口里登录后再试")
	}

	// ② 先传图再填字：图文笔记的图片是正文的前提，图片没进去时右侧表单可能是空的。
	keepWindow = true
	if err := xhsUploadImages(ctx, conn, files); err != nil {
		return nil, err
	}
	uploaded := len(files)

	// ③ 等表单出现（图片上传后小红书才渲染完整的发布表单）。
	probe, err = xhsWaitProbe(ctx, conn, func(p xhsProbe) bool { return p.Title && p.Editor }, 45*time.Second)
	if err != nil {
		return nil, fmt.Errorf("没找到小红书的标题 / 正文输入框（创作页结构可能变了）：%w", err)
	}

	// ④ 填标题与正文。标题走原生 setter + input 事件（React 受控输入只认这条路），
	// 正文是一次真正的输入事件（contenteditable 用 JS 改 innerHTML 不会被编辑器接管）。
	if err := xhsFillTitle(ctx, conn, title); err != nil {
		return nil, err
	}
	if err := xhsFillBody(ctx, conn, body); err != nil {
		return nil, err
	}

	// ④.5 应用发布资料：活动会顺带写入活动话题，所以先关联活动，再补用户选的话题；
	// 地点 / 合集走页面自己的设置项。任何一项没应用成功都只记 warning，不推翻已填内容。
	warnings := xhsApplyPublicationFields(ctx, conn, input)

	// ⑤ 收尾：
	//   - "publish"（一键发布）：点「发布」并等小红书给出成功回执；
	//   - 其它（存草稿）：尽力点「暂存离开 / 存草稿」，找不到就如实说，不假装已保存。
	if strings.EqualFold(strings.TrimSpace(input.Mode), "publish") {
		published, publishLabel, noteURL := xhsPublishNote(ctx, conn)
		result := &xhsDraftResult{
			Title:     title,
			Body:      body,
			Images:    uploaded,
			Skipped:   skipped,
			Clipped:   clipped,
			Warnings:  warnings,
			Published: published,
			NoteURL:   noteURL,
		}
		result.Message = xhsResultMessage(result, publishLabel)
		if !published {
			if strings.TrimSpace(publishLabel) == "" {
				result.Message = "已填入小红书图文编辑页，但没找到「发布」按钮，请在窗口里确认后自己点发布"
			} else {
				result.Message = "已填入小红书图文编辑页并点了「发布」，但没等到成功回执，请在窗口里确认是否已发出"
			}
		}
		return result, nil
	}

	saved, saveLabel := xhsSaveDraft(ctx, conn)
	time.Sleep(1200 * time.Millisecond)

	result = &xhsDraftResult{
		Title:    title,
		Body:     body,
		Images:   uploaded,
		Skipped:  skipped,
		Saved:    saved,
		Clipped:  clipped,
		Warnings: warnings,
	}
	result.Message = xhsResultMessage(result, saveLabel)
	return result, nil
}

// xhsResultMessage 把这次填入的结果写成一句给用户看的提示（也是挂载记录的 message）。
func xhsResultMessage(result *xhsDraftResult, saveLabel string) string {
	var b strings.Builder
	b.WriteString("已填入小红书图文编辑页")
	if result.Images > 0 {
		b.WriteString(fmt.Sprintf("（%d 张图）", result.Images))
	}
	if result.Saved {
		target := saveLabel
		if target == "" {
			target = "存草稿"
		}
		b.WriteString(fmt.Sprintf("，并已点「%s」保存草稿：到窗口里确认后点发布，完成回来点「已发表」", target))
	} else if result.Published {
		target := saveLabel
		if target == "" {
			target = "发布"
		}
		b.WriteString(fmt.Sprintf("，并已点「%s」完成发布", target))
		if result.NoteURL != "" {
			b.WriteString(fmt.Sprintf("（笔记地址：%s）", result.NoteURL))
		}
	} else {
		if strings.EqualFold(saveLabel, "发布") || strings.EqualFold(saveLabel, "发布笔记") {
			b.WriteString("：点了「发布」但没等到成功回执，请在窗口里确认是否已发出，完成回来点「已发表」")
		} else {
			b.WriteString("：没找到「暂存 / 存草稿」按钮，请在窗口里确认内容后自己点保存或发布，完成回来点「已发表」")
		}
	}
	if result.Clipped {
		b.WriteString(fmt.Sprintf("。标题按 %d 字、正文按 %d 字截断，超出的部分没有填入（可用「复制标题与正文」取全文）", xhsTitleLimit, xhsBodyLimit))
	}
	if result.Skipped > 0 {
		b.WriteString(fmt.Sprintf("。另有 %d 张图超过 %d 张上限，没有随草稿上传", result.Skipped, xhsImageLimit))
	}
	if len(result.Warnings) > 0 {
		b.WriteString("。以下发布资料没能自动应用，请在窗口里手动补齐：" + strings.Join(result.Warnings, "；"))
	}
	return b.String()
}

// ─── 纯函数：内容裁剪与图片地址解析（可单测）───────────────────────────────

// xhsClipDraft 按小红书上限裁剪标题与正文，返回裁剪结果与「是否裁剪过」。
//
// 按**字符**（rune）而不是字节裁：中文按字算，平台也是按字算的。
func xhsClipDraft(title, body string) (string, string, bool) {
	clippedTitle := xhsClipRunes(strings.TrimSpace(title), xhsTitleLimit)
	clippedBody := xhsClipRunes(strings.TrimSpace(body), xhsBodyLimit)
	clipped := clippedTitle != strings.TrimSpace(title) || clippedBody != strings.TrimSpace(body)
	return clippedTitle, clippedBody, clipped
}

// xhsClipRunes 截到 limit 个字符（不追加省略号：补的字会占掉真正的内容）。
func xhsClipRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}

// xhsLocalImagePath 把一个 `/__articles/...` 地址解析成存在的本机文件路径。
func xhsLocalImagePath(raw string) (string, bool) {
	key, name, ok := xhsArticleAssetRef(raw)
	if !ok {
		return "", false
	}
	path, err := db.DraftAssetPath(key, name)
	if err != nil || path == "" {
		return "", false
	}
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return "", false
	}
	return path, true
}

// xhsArticleAssetRef 从 `/__articles/<草稿键>/<素材名>` 形状的地址里取出两个段。
//
// 地址可能是相对的（`/__articles/...`），也可能是带应用 origin 的绝对地址（`resolveAssetUrl`
// 会给成 `http://wails.localhost/__articles/...`），所以先找前缀再切，不整段解析。
// 两段都按 URL 组件解码一次（前端写进去时 `encodeURIComponent` 过），并拒绝 `..` / 分隔符。
func xhsArticleAssetRef(raw string) (key, name string, ok bool) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", "", false
	}
	if u, err := url.Parse(value); err == nil && u.Path != "" {
		value = u.EscapedPath()
	}
	index := strings.Index(value, assetsvc.ArticleAssetsPrefix)
	if index < 0 {
		return "", "", false
	}
	parts := strings.SplitN(value[index+len(assetsvc.ArticleAssetsPrefix):], "/", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	key, err := url.PathUnescape(parts[0])
	if err != nil {
		return "", "", false
	}
	name, err = url.PathUnescape(parts[1])
	if err != nil {
		return "", "", false
	}
	if !xhsSafeAssetSegment(key) || !xhsSafeAssetSegment(name) {
		return "", "", false
	}
	return key, name, true
}

// xhsSafeAssetSegment 拒绝任何可能跳出文章目录的形状（与 `services/assets` 同一口径）。
func xhsSafeAssetSegment(value string) bool {
	if value == "" || value == "." || value == ".." {
		return false
	}
	return !strings.ContainsAny(value, `/\`)
}

// ─── CDP：把内容填进创作页 ────────────────────────────────────────────────

// xhsEnsurePort 取某个账号实例分配的调试端口；没有实例就先开一个应用内窗口。
// 分配端口不代表 WebView2 已监听，实际就绪由 xhsComposeConn 等待。
func xhsEnsurePort(key string) (int, error) {
	port, _, err := xhsEnsurePortWithOwnership(key)
	return port, err
}

func xhsEnsurePortWithOwnership(key string) (int, bool, error) {
	if port, err := platformweb.DebugPort(key); err == nil && port > 0 {
		// Electron（全局 CDP 端口）/ 已分配端口：已有小红书页面就直接用；没有就让 Electron
		// 用该账号的持久分区开一个「应用内平台窗口」——它与内嵌 pane 共用登录态，其
		// webContents 会成为新的 CDP target。这样发布助手标签页里没有挂载网页时也能发布。
		if xhsTargetReady(port, key) {
			return port, false, nil
		}
		if platformweb.ElectronDebugPort != nil {
			electronOpenPlatform(key, xhsComposeURL, "小红书 · 图文草稿 · Emulsion", key, false)
			deadline := time.Now().Add(25 * time.Second)
			for time.Now().Before(deadline) {
				if xhsTargetReady(port, key) {
					return port, true, nil
				}
				time.Sleep(300 * time.Millisecond)
			}
			return 0, true, errors.New("小红书窗口还没就绪，请稍后重试")
		}
		return port, false, nil
	}
	var openErr error
	opened := false
	application.InvokeSync(func() {
		if port, err := platformweb.DebugPort(key); err == nil && port > 0 {
			return
		}
		if openErr = ensurePlatformMainWindow(); openErr != nil {
			return
		}
		openErr = platformweb.OpenWindow(key, xhsComposeURL, 1280, 920, "小红书 · 图文草稿 · Emulsion")
		opened = openErr == nil
	})
	if openErr != nil {
		return 0, opened, openErr
	}
	// 窗口创建与 WebView2 环境是异步的（Attach 那条链路同样如此），这里等端口出现。
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		if port, err := platformweb.DebugPort(key); err == nil && port > 0 {
			return port, opened, nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return 0, opened, errors.New("小红书窗口还没就绪，请稍后重试")
}

// xhsTargetReady 判断指定的 CDP 端口上是否已出现小红书创作平台的页面 target。
func xhsTargetReady(port int, key string) bool {
	if port <= 0 {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	targets, err := listCDPTargetsAt(ctx, fmt.Sprintf("http://127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	return xhsPickPageTarget(targets, key) != nil
}

func xhsCloseOwnedWindow(key string, port int) {
	if platformweb.ElectronDebugPort != nil {
		// Electron：关闭的是我们刚开的那个平台窗口。
		electronClosePlatform(key)
		return
	}
	application.InvokeSync(func() {
		if current, err := platformweb.DebugPort(key); err == nil && current == port {
			platformweb.CloseWindow(key)
		}
	})
}

// xhsComposeConn 等待该账号的 CDP 服务与 page target 就绪，再导航到图文发布页。
// 只重试建连：导航及后续上传、存草稿或发布都不重放。
func xhsComposeConn(ctx context.Context, port int, key string) (PlatformConn, error) {
	origin := fmt.Sprintf("http://127.0.0.1:%d", port)
	readyCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	conn, target, err := xhsWaitPageConn(readyCtx, origin, key)
	if err != nil {
		return nil, err
	}
	if strings.Contains(target.URL, "/publish/publish") {
		return conn, nil
	}
	if _, err := conn.call(ctx, "Page.navigate", map[string]any{"url": xhsComposeURL}); err != nil {
		conn.Close()
		return nil, fmt.Errorf("打开小红书图文发布页失败: %w", err)
	}
	return conn, nil
}

// xhsWaitPageConn 覆盖 WebView2 异步启动的三个阶段：端口未监听、target 未出现、
// target 已公布但 WebSocket 尚不可连接。等待受调用方取消与就绪超时共同约束。
func xhsWaitPageConn(ctx context.Context, origin, key string) (PlatformConn, wechatCDPTarget, error) {
	var lastErr error
	waitError := func() error {
		if lastErr != nil {
			return fmt.Errorf("等待小红书网页调试连接就绪失败（最后一次连接：%v）: %w", lastErr, ctx.Err())
		}
		return fmt.Errorf("等待小红书网页调试连接就绪失败: %w", ctx.Err())
	}
	for {
		if ctx.Err() != nil {
			return nil, wechatCDPTarget{}, waitError()
		}
		// 单次请求也有限时，避免端口接受连接却不响应时耗尽整个等待窗口。
		attemptCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		targets, err := listCDPTargetsAt(attemptCtx, origin)
		if err == nil {
			target := xhsPickPageTarget(targets, key)
			if target == nil {
				err = errors.New("尚无可连接的网页调试目标")
			} else {
				var conn PlatformConn
				conn, err = dialWeChatCDP(attemptCtx, target.WebSocketDebuggerURL)
				if err == nil {
					cancel()
					return conn, *target, nil
				}
			}
		}
		cancel()
		lastErr = err
		timer := time.NewTimer(300 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, wechatCDPTarget{}, waitError()
		case <-timer.C:
		}
	}
}

// xhsPickPageTarget 只选有 WebSocket 地址的网页，忽略仍在初始化的 target。
//
// 优先挑 URL 里已经是 creator.xiaohongshu.com 的 target（用户可能正开着后台）。
// 注意：**不能**像以前那样「没有小红书页面就挑第一个 page 兜底」——Electron sidecar 下
// 所有页面共用同一个 CDP 端口，那个“第一个 page”就是主窗口自己，把整个应用导航到
// 小红书登录页就是这么来的。这里只认小红书账号的页面（www 首页或 creator 创作页），
// 找不到就返回 nil。
func xhsPickPageTarget(targets []wechatCDPTarget, key string) *wechatCDPTarget {
	var compose *wechatCDPTarget
	var page *wechatCDPTarget
	for i := range targets {
		t := &targets[i]
		if t.Type != "page" || strings.HasPrefix(t.URL, "devtools://") || t.WebSocketDebuggerURL == "" {
			continue
		}
		if !platformTargetMatchesAccount(*t, key, platformweb.ElectronDebugPort != nil) {
			continue
		}
		if !platformPageURLMatches("xiaohongshu", t.URL) {
			continue
		}
		if strings.Contains(t.URL, "/publish/publish") {
			compose = t
			break
		}
		if page == nil {
			page = t
		}
	}
	if compose != nil {
		return compose
	}
	return page
}

// xhsProbeExpr 读一次页面状态：有没有上传入口 / 标题输入框 / 正文编辑区，以及是不是登录页。
//
// 全部走「按语义找」而不是写死设计系统类名（小红书的类名会随版本变）：
//   - 上传入口 = `<input type=file>`；
//   - 标题 = 占位文案里带「标题」的 text input（小红书是「填写标题会有更多赞哦」）；
//   - 正文 = 可见的 `contenteditable` 或 textarea。
//
// 文件输入框常被平台隐藏，点击可见的上传区域才触发它；不能按 input 自身可见性过滤。
// 优先可见区域中的图片控件，再选隐藏图片控件，最后才选未声明类型的通用上传控件。
const xhsImageUploadExpr = `(function(){
  var inputs=Array.from(document.querySelectorAll('input[type="file"]')).filter(function(el){
    return el.isConnected && !el.matches(':disabled');
  });
  function visibleArea(el){
    return el.getClientRects().length>0 || (el.parentElement && el.parentElement.getClientRects().length>0);
  }
  var images=inputs.filter(function(el){return /image\/|\.(?:jpe?g|png|webp|gif|avif)\b/i.test(el.accept||'');});
  var generic=inputs.filter(function(el){return !(el.accept||'').trim();});
  return images.find(visibleArea) || images[0] || generic.find(visibleArea) || null;
})()`

const xhsProbeExpr = `(function(){
  function visible(el){ return !!(el && el.offsetParent !== null); }
  var upload=` + xhsImageUploadExpr + `;
  var texts=[].slice.call(document.querySelectorAll('input[type=text],input:not([type])')).filter(visible);
  var title=texts.filter(function(el){return (el.getAttribute('placeholder')||'').indexOf('标题')>=0;});
  var editors=[].slice.call(document.querySelectorAll('[contenteditable="true"],textarea')).filter(visible);
  return JSON.stringify({
    upload: !!upload,
    title: title.length>0,
    editor: editors.length>0,
    login: /(^|\.)creator\.xiaohongshu\.com\/login|login/i.test(location.pathname),
    href: location.href
  });
})()`

// xhsEvalString 在页面里跑一段返回字符串的表达式。
func xhsEvalString(ctx context.Context, conn PlatformConn, expr string) (string, error) {
	raw, err := conn.call(ctx, "Runtime.evaluate", map[string]any{
		"expression":    expr,
		"returnByValue": true,
		"awaitPromise":  true,
	})
	if err != nil {
		return "", err
	}
	var res struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		ExceptionDetails *struct {
			Text string `json:"text"`
		} `json:"exceptionDetails"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", err
	}
	if res.ExceptionDetails != nil {
		return "", fmt.Errorf("页面脚本报错: %s", strings.TrimSpace(res.ExceptionDetails.Text))
	}
	if len(res.Result.Value) == 0 {
		return "", nil
	}
	var out string
	if err := json.Unmarshal(res.Result.Value, &out); err != nil {
		return "", nil
	}
	return out, nil
}

// xhsWaitProbe 轮询页面状态直到满足条件或超时；返回最后一次读到的状态。
//
// 不用固定的「等 N 秒」：小红书的首屏与图片上传都是异步渲染，机器不同耗时差别很大。
func xhsWaitProbe(ctx context.Context, conn PlatformConn, done func(xhsProbe) bool, timeout time.Duration) (xhsProbe, error) {
	deadline := time.Now().Add(timeout)
	var last xhsProbe
	var lastHref string
	for {
		if value, err := xhsEvalString(ctx, conn, xhsProbeExpr); err == nil && value != "" {
			var probe xhsProbe
			if json.Unmarshal([]byte(value), &probe) == nil {
				last = probe
				lastHref = probe.Href
				if done(probe) {
					return probe, nil
				}
			}
		}
		if time.Now().After(deadline) {
			if lastHref == "" {
				return last, errors.New("页面一直没有响应")
			}
			return last, fmt.Errorf("页面停在 %s", lastHref)
		}
		select {
		case <-ctx.Done():
			return last, ctx.Err()
		case <-time.After(700 * time.Millisecond):
		}
	}
}

// xhsUploadImages 把本机文件塞进页面的 `<input type=file>`。
//
// 走 CDP 的 `DOM.setFileInputFiles`：它直接给渲染进程一份真实路径，页面自己走自己的上传流程
// （校验、压缩、切片都交给小红书），比在页面里拼 base64 或 fetch 本地 HTTP 都干净 ——
// 创作页是 https，去 fetch 本机 http 端口会被混合内容策略拦掉。
func xhsUploadImages(ctx context.Context, conn PlatformConn, files []string) error {
	objectID, err := xhsUploadObject(ctx, conn)
	if err != nil {
		return err
	}
	defer xhsReleaseObject(ctx, conn, objectID)
	// setFileInputFiles 原生接受 RemoteObjectId。requestNode 依赖已下发的 DOM 文档树，
	// 仅 DOM.enable 并不能建立它；nodeId=0 并不意味着页面刷新。
	// 上传只发一次：若连接中断，不能确定页面是否已接收文件，不盲目重放。
	if _, err := conn.call(ctx, "DOM.setFileInputFiles", map[string]any{
		"files":    files,
		"objectId": objectID,
	}); err != nil {
		return fmt.Errorf("上传图片到小红书失败，请先在窗口确认图片是否已添加后再重试: %w", err)
	}
	return nil
}

// xhsUploadObject 只在无控件或明确已脱离文档时重新定位，重试不包含上传动作。
func xhsUploadObject(ctx context.Context, conn PlatformConn) (string, error) {
	for attempt := 0; attempt < 3; attempt++ {
		objectID, err := xhsFindUploadObject(ctx, conn)
		if err != nil {
			return "", err
		}
		if objectID != "" {
			return objectID, nil
		}
		if attempt < 2 {
			timer := time.NewTimer(300 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return "", ctx.Err()
			case <-timer.C:
			}
		}
	}
	return "", errors.New("没找到可用的小红书图片上传入口，请确认已打开图文编辑页")
}

func xhsFindUploadObject(ctx context.Context, conn PlatformConn) (string, error) {
	raw, err := conn.call(ctx, "Runtime.evaluate", map[string]any{
		"expression":    xhsImageUploadExpr,
		"returnByValue": false,
	})
	if err != nil {
		return "", fmt.Errorf("读取小红书上传入口失败: %w", err)
	}
	var located struct {
		Result struct {
			ObjectID string `json:"objectId"`
			Subtype  string `json:"subtype"`
		} `json:"result"`
		ExceptionDetails *json.RawMessage `json:"exceptionDetails"`
	}
	if err := json.Unmarshal(raw, &located); err != nil {
		return "", err
	}
	if located.ExceptionDetails != nil {
		return "", errors.New("读取小红书上传入口时页面脚本执行失败")
	}
	objectID := located.Result.ObjectID
	if objectID == "" || located.Result.Subtype == "null" {
		return "", nil
	}
	raw, err = conn.call(ctx, "Runtime.callFunctionOn", map[string]any{
		"objectId":            objectID,
		"functionDeclaration": `function(){return this.isConnected && this.ownerDocument===document && this instanceof HTMLInputElement && this.type==='file' && !this.matches(':disabled');}`,
		"returnByValue":       true,
	})
	if err != nil {
		xhsReleaseObject(ctx, conn, objectID)
		return "", fmt.Errorf("检查小红书上传入口失败: %w", err)
	}
	var connected struct {
		Result struct {
			Value bool `json:"value"`
		} `json:"result"`
		ExceptionDetails *json.RawMessage `json:"exceptionDetails"`
	}
	if err := json.Unmarshal(raw, &connected); err != nil {
		xhsReleaseObject(ctx, conn, objectID)
		return "", err
	}
	if connected.ExceptionDetails != nil {
		xhsReleaseObject(ctx, conn, objectID)
		return "", errors.New("检查小红书上传入口时页面脚本执行失败")
	}
	if !connected.Result.Value {
		xhsReleaseObject(ctx, conn, objectID)
		return "", nil
	}
	return objectID, nil
}

func xhsReleaseObject(ctx context.Context, conn PlatformConn, objectID string) {
	releaseCtx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	_, _ = conn.call(releaseCtx, "Runtime.releaseObject", map[string]any{"objectId": objectID})
}

// xhsFillTitle 填标题。
//
// 必须用原生 value setter + `input` / `change` 事件：小红书是 React 受控输入，直接改 `el.value`
// 会被下一次渲染覆盖，等于没填。
func xhsFillTitle(ctx context.Context, conn PlatformConn, title string) error {
	if title == "" {
		return nil
	}
	expr := fmt.Sprintf(`(function(text){
  var el=null;
  var inputs=[].slice.call(document.querySelectorAll('input[type=text],input:not([type])')).filter(function(e){return e.offsetParent !== null;});
  for (var i=0;i<inputs.length;i++){ if ((inputs[i].getAttribute('placeholder')||'').indexOf('标题')>=0){ el=inputs[i]; break; } }
  if(!el) return '0';
  var setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
  setter.call(el, text);
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
  el.blur();
  return '1';
})(%s)`, xhsJSString(title))
	value, err := xhsEvalString(ctx, conn, expr)
	if err != nil {
		return fmt.Errorf("填写小红书标题失败: %w", err)
	}
	if value != "1" {
		return errors.New("没找到小红书的标题输入框（创作页结构可能变了）")
	}
	return nil
}

// xhsFillBody 填正文。
//
// 分成两步：先把光标放到正文编辑区末尾（JS），再用 `Input.insertText` 真正「打字」进去。
// 直接改 contenteditable 的 innerHTML 不会被富文本编辑器接管（它的内部模型还是空的，
// 一发布就被覆盖），而 insertText 走的是真实输入事件，编辑器与 React 状态都会跟着更新。
// xhsFocusBodyEndExpr 把光标放到正文编辑区末尾；发布资料里插入话题时也复用它。
const xhsFocusBodyEndExpr = `(function(){
  var eds=[].slice.call(document.querySelectorAll('div[contenteditable="true"],[contenteditable="true"],textarea')).filter(function(e){return e.offsetParent !== null;});
  var el=eds[eds.length-1] || null;
  if(!el) return '0';
  el.focus();
  if (el.tagName === 'TEXTAREA') {
    el.setSelectionRange(el.value.length, el.value.length);
  } else {
    var range=document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    var sel=window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return '1';
})()`

func xhsFillBody(ctx context.Context, conn PlatformConn, body string) error {
	if body == "" {
		return nil
	}
	value, err := xhsEvalString(ctx, conn, xhsFocusBodyEndExpr)
	if err != nil {
		return fmt.Errorf("定位小红书正文编辑区失败: %w", err)
	}
	if value != "1" {
		return errors.New("没找到小红书的正文编辑区（创作页结构可能变了）")
	}
	if _, err := conn.call(ctx, "Input.insertText", map[string]any{"text": body}); err != nil {
		return fmt.Errorf("填写小红书正文失败: %w", err)
	}
	return nil
}

// xhsSaveDraft 尽力点「暂存离开 / 存草稿」，返回是否成功与按钮文案。
//
// 按钮文案各版本不同（「暂存离开」「存草稿」「保存草稿」都见过），所以按文本正则找，
// 找不到就返回 false —— 前端据此提示「你自己在窗口里点保存」而不是谎报已保存。
func xhsSaveDraft(ctx context.Context, conn PlatformConn) (bool, string) {
	expr := `(function(){
  var btns=[].slice.call(document.querySelectorAll('button,[role="button"]')).filter(function(b){return b.offsetParent !== null;});
  for (var i=0;i<btns.length;i++){
    var text=(btns[i].textContent||'').replace(/\s+/g,'');
    if (/暂存离开|存草稿|保存草稿|暂存/.test(text)) { btns[i].click(); return text; }
  }
  return '';
})()`
	value, err := xhsEvalString(ctx, conn, expr)
	if err != nil || strings.TrimSpace(value) == "" {
		return false, ""
	}
	return true, strings.TrimSpace(value)
}

// xhsJSString 把 Go 字符串变成一段 JS 字符串字面量（引号 / 换行 / 中文都由 json 转义）。
func xhsJSString(value string) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		return `""`
	}
	return string(encoded)
}

// ─── 小红书：一键发布 ──────────────────────────────────────────────────────

// xhsClickPublishExpr 点创作页底部的「发布」按钮，返回点到的文案（找不到返回空串）。
const xhsClickPublishExpr = `(function(){
  var btns=[].slice.call(document.querySelectorAll('button,[role="button"]')).filter(function(b){return b.offsetParent!==null;});
  for(var i=0;i<btns.length;i++){
    var t=(btns[i].textContent||'').replace(/\s+/g,'');
    if(t==='发布'||t==='发布笔记'||t==='立即发布'){ btns[i].click(); return t; }
  }
  return '';
})()`

// xhsConfirmPublishExpr 处理发布前的二次确认弹窗：在可见的弹窗/抽屉里再点一次「发布 / 确定」。
const xhsConfirmPublishExpr = `(function(){
  var scopes=[].slice.call(document.querySelectorAll('[role="dialog"],[class*="dialog"],[class*="Dialog"],[class*="modal"],[class*="Modal"],[class*="drawer"],[class*="Drawer"]')).filter(function(e){return e.offsetParent!==null;});
  for(var s=0;s<scopes.length;s++){
    var btns=[].slice.call(scopes[s].querySelectorAll('button,[role="button"]')).filter(function(b){return b.offsetParent!==null;});
    for(var i=0;i<btns.length;i++){
      var t=(btns[i].textContent||'').replace(/\s+/g,'');
      if(t==='发布'||t==='确认发布'||t==='确定'||t==='继续发布'){ btns[i].click(); return t; }
    }
  }
  return '';
})()`

// xhsPublishOutcomeExpr 读一次发布结果：成功 / 失败 / 笔记地址。
const xhsPublishOutcomeExpr = `(function(){
  function vis(el){return !!(el&&el.offsetParent!==null);}
  var toasts=[].slice.call(document.querySelectorAll('[class*="toast"],[class*="Toast"],[class*="message"],[class*="Message"],[role="alert"]')).filter(vis).map(function(e){return (e.textContent||'').trim();}).join(' ');
  var body=(document.body?document.body.innerText:'').slice(0,5000);
  var href=location.href;
  var ok=false, fail=false, noteUrl='';
  if(/发布成功|提交成功|已发布|发布完成/.test(toasts)) ok=true;
  if(/publish\/success|explore|discovery\/item|note-detail/.test(href)) ok=true;
  if(!ok && /发布成功|提交成功|发布完成/.test(body)) ok=true;
  if(/发布失败|提交失败|违规|异常|请稍后重试|网络错误/.test(toasts)) fail=true;
  var m=href.match(/[?&](?:noteId|note_id)=([^&]+)/); if(m) noteUrl=decodeURIComponent(m[1]);
  if(!noteUrl){
    var anchors=[].slice.call(document.querySelectorAll('a[href]'));
    for(var i=0;i<anchors.length;i++){
      var link=anchors[i].getAttribute('href')||'';
      var hit=link.match(/(?:explore|discovery\/item|note-detail)\/([0-9a-f]{16,32})/i);
      if(hit){ noteUrl=hit[1]; break; }
    }
  }
  return JSON.stringify({ok:ok, fail:fail, noteUrl:noteUrl, href:href});
})()`

// xhsPublishNote 点「发布」并轮询是否拿到成功回执。返回 是否成功 / 点到按钮文案 / 笔记地址。
//
// 发布是账号侧不可撤销的动作：调用方（前端）必须先用确认弹窗拿到用户明确同意，再传 mode=publish。
// 这里点不到按钮或等不到回执就返回 false —— 前端据此提示「请到窗口确认」，不谎报已发布。
func xhsPublishNote(ctx context.Context, conn PlatformConn) (bool, string, string) {
	label, err := xhsEvalString(ctx, conn, xhsClickPublishExpr)
	if err != nil || strings.TrimSpace(label) == "" {
		return false, "", ""
	}
	// 有些版本点「发布」会弹二次确认，这里补点一次（没有弹窗就是空操作）。
	time.Sleep(900 * time.Millisecond)
	_, _ = xhsEvalString(ctx, conn, xhsConfirmPublishExpr)

	deadline := time.Now().Add(75 * time.Second)
	for time.Now().Before(deadline) {
		if value, err := xhsEvalString(ctx, conn, xhsPublishOutcomeExpr); err == nil && value != "" {
			var out struct {
				OK      bool   `json:"ok"`
				Fail    bool   `json:"fail"`
				NoteURL string `json:"noteUrl"`
				Href    string `json:"href"`
			}
			if json.Unmarshal([]byte(value), &out) == nil {
				if out.OK {
					return true, label, out.NoteURL
				}
				if out.Fail {
					return false, label, ""
				}
			}
		}
		select {
		case <-ctx.Done():
			return false, label, ""
		case <-time.After(900 * time.Millisecond):
		}
	}
	return false, label, ""
}
