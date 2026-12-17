package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"mo-gallery-desktop/db"
)

// 小红书创作平台「接口直连」：**借页面签名**（在账号自己的 WebView2 里调用页面的签名函数
// `window._webmsxyw` 生成 `x-s` / `x-t`），再由 Go 侧发 HTTP 调创作平台的内部接口
// （取上传许可 → 上传图片 → 提交笔记/存草稿）。不做 DOM 点击，也不在 Go 里硬编码签名算法。
//
// 为什么这样切：
//   - 小红书前端接口带 `x-s`/`x-t` 签名（输入是「接口路径 + 请求体」），裸 HTTP 会被 406；
//     而签名函数就在创作页里，借它来算，永远用平台当前版本的算法，抗改版能力最强。
//   - 签名只是「算一串 header」，不依赖请求来源；真正的 HTTP 交给 Go 发，天然绕开浏览器
//     跨域（creator.xiaohongshu.com → edith.xiaohongshu.com 的 CORS）与二进制上传的麻烦。
//   - cookie 从该账号 profile 现读（CDP Network.getAllCookies），全程不出本机。
//
// 边界：接口字段会随平台版本变化。这里对请求体支持用 `.tmp/xhs-note-template.json` 覆盖，
// 并提供 `ProbeXhsApi` 直接回读「签名函数在不在 / 取许可返回什么」，便于对照真实抓包校准；
// 抓不到 / 返回非预期时**如实报错**，绝不假装存草稿成功。

const (
	xhsCreatorOrigin = "https://creator.xiaohongshu.com"
	xhsEdithOrigin   = "https://edith.xiaohongshu.com"
	xhsUA            = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36"
	xhsReferer       = "https://creator.xiaohongshu.com/publish/publish?from=tab_switch"
)

// xhsApiProbe 是接口直连的「体检」结果，用来校准：签名函数是否存在、cookie 是否读到、
// 取上传许可接口是否通。不含 cookie 明文与完整签名。
type xhsApiProbe struct {
	AccountID    string   `json:"accountId"`
	Port         int      `json:"port"`
	SignerFound  bool     `json:"signerFound"`
	SignerNames  []string `json:"signerNames"`
	CookieCount  int      `json:"cookieCount"`
	PermitStatus int      `json:"permitStatus"`
	PermitOK     bool     `json:"permitOk"`
	PermitBrief  string   `json:"permitBrief"`
	Message      string   `json:"message"`
}

// xhsSignResult 是签名 JS 的返回。
type xhsSignResult struct {
	OK      bool              `json:"ok"`
	Names   []string          `json:"names"`
	Headers map[string]string `json:"headers"`
	Error   string            `json:"error"`
}

// xhsPageSign 在创作页里调用页面自带签名函数，返回要带上的签名 header（如 X-s / X-t）。
//
// path 对 GET 要带 query，对 POST 只给路径；body 对 POST 是「与发送完全一致」的 JSON 字符串。
// 支持多个历史上见过的函数名，并在都没有时明确报错（页面没加载完 / 已改版 / 需登录）。
func xhsPageSign(ctx context.Context, conn PlatformConn, path, body string) (map[string]string, error) {
	expr := fmt.Sprintf(`(function(){
  var names=["_webmsxyw","_web_mss_xyw","webmsxyw","_xhsSign","window._webmsxyw"];
  var found=[];
  for(var i=0;i<names.length;i++){ if(typeof window[names[i]]==="function"){ found.push(names[i]); } }
  var signer=null, used="";
  for(var j=0;j<found.length;j++){ signer=window[found[j]]; used=found[j]; break; }
  if(!signer){ return JSON.stringify({ok:false,names:found,headers:{},error:"页面没有找到签名函数（_webmsxyw 等）"}); }
  var out=null;
  try{ out=signer(%s, %s); }catch(e){ return JSON.stringify({ok:false,names:found,headers:{},error:"调用签名函数失败: "+String(e)}); }
  var headers={};
  if(out && typeof out==="object"){ for(var k in out){ if(out[k]!=null) headers[k]=String(out[k]); } }
  else if(typeof out==="string"){ headers["X-s"]=out; }
  return JSON.stringify({ok:true,names:found,headers:headers,error:""});
})()`, xhsJSString(path), xhsJSString(body))
	raw, err := xhsEvalString(ctx, conn, expr)
	if err != nil {
		return nil, fmt.Errorf("读取页面签名失败：%w", err)
	}
	var res xhsSignResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return nil, fmt.Errorf("签名返回无法解析：%w", err)
	}
	if !res.OK {
		if res.Error != "" {
			return nil, errors.New(res.Error)
		}
		return nil, errors.New("页面签名失败")
	}
	if len(res.Headers) == 0 {
		return nil, errors.New("页面签名函数没有返回任何签名头")
	}
	return res.Headers, nil
}

// xhsCookieHeader 把 cookie map 拼成 Cookie 头。
func xhsCookieHeader(cookies map[string]string) string {
	parts := make([]string, 0, len(cookies))
	for k, v := range cookies {
		parts = append(parts, k+"="+v)
	}
	return strings.Join(parts, "; ")
}

// xhsHTTP 用 Go 发一次请求（带 cookie / UA / Referer / 自定义签名头）。
func xhsHTTP(ctx context.Context, method, url string, body []byte, cookies map[string]string, headers map[string]string) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("User-Agent", xhsUA)
	req.Header.Set("Referer", xhsReferer)
	req.Header.Set("Origin", xhsCreatorOrigin)
	if c := xhsCookieHeader(cookies); c != "" {
		req.Header.Set("Cookie", c)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	client := &http.Client{Timeout: 60 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

// xhsSignedRequest 签名后再发请求：签名函数在页面里算，HTTP 由 Go 发。
func xhsSignedRequest(ctx context.Context, conn PlatformConn, method, pathWithQuery, bodyJSON string, cookies map[string]string) (int, []byte, error) {
	origin := xhsEdithOrigin
	if strings.HasPrefix(pathWithQuery, "/api/media/") {
		origin = xhsCreatorOrigin
	}
	return xhsSignedRequestAt(ctx, conn, origin, method, pathWithQuery, bodyJSON, cookies)
}

// xhsSignedRequestAt 与 xhsSignedRequest 相同，但由调用方指定 origin。
// 创作平台的接口分散在 creator / edith / www 三个域名上（见项目抓包），
// 不能只按路径前缀猜。
func xhsSignedRequestAt(ctx context.Context, conn PlatformConn, origin, method, pathWithQuery, bodyJSON string, cookies map[string]string) (int, []byte, error) {
	headers, err := xhsPageSign(ctx, conn, pathWithQuery, bodyJSON)
	if err != nil {
		return 0, nil, err
	}
	var payload []byte
	if bodyJSON != "" {
		payload = []byte(bodyJSON)
		headers["Content-Type"] = "application/json"
	}
	return xhsHTTP(ctx, method, origin+pathWithQuery, payload, cookies, headers)
}

// ProbeXhsApi 体检：签名函数在不在、cookie 读到几条、取上传许可接口返回什么。
// 前端可把它当成「接口直连是否可用的自检」入口。
func (a *App) ProbeXhsApi(accountId string) (xhsApiProbe, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return xhsApiProbe{}, errors.New("缺少小红书账号")
	}
	key := "xiaohongshu#" + accountId
	probe := xhsApiProbe{AccountID: accountId}

	port, err := xhsEnsurePort(key)
	if err != nil {
		return probe, err
	}
	probe.Port = port

	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()

	conn, err := xhsComposeConn(ctx, port, key)
	if err != nil {
		return probe, err
	}
	defer conn.Close()

	// 签名函数探测
	namesExpr := `(function(){
  var names=["_webmsxyw","_web_mss_xyw","webmsxyw","_xhsSign"];
  var found=[]; for(var i=0;i<names.length;i++){ if(typeof window[names[i]]==="function"){ found.push(names[i]); } }
  return JSON.stringify({names:found});
})()`
	if raw, err := xhsEvalString(ctx, conn, namesExpr); err == nil {
		var meta struct {
			Names []string `json:"names"`
		}
		_ = json.Unmarshal([]byte(raw), &meta)
		probe.SignerNames = meta.Names
		probe.SignerFound = len(meta.Names) > 0
	}

	cookies, err := conn.getAllCookiesAll(ctx)
	if err != nil {
		probe.Message = "读取 cookie 失败：" + err.Error()
		return probe, nil
	}
	probe.CookieCount = len(cookies)

	// 取上传许可（只读请求，不会真的写任何东西）
	permitPath := "/api/media/v1/upload/web/permit?biz_name=spectrum&scene=image&file_count=1&file_type=image"
	status, data, err := xhsSignedRequest(ctx, conn, http.MethodGet, permitPath, "", cookies)
	probe.PermitStatus = status
	if err != nil {
		probe.Message = "取上传许可失败：" + err.Error()
		return probe, nil
	}
	brief := string(data)
	if len(brief) > 400 {
		brief = brief[:400]
	}
	probe.PermitBrief = brief
	probe.PermitOK = status == 200 && strings.Contains(brief, "success")
	return probe, nil
}

// ─── 上传 + 提交笔记 ────────────────────────────────────────────────────────

// xhsDig 在嵌套 map 里按 key 逐层取值（容错不同版本的返回结构）。
func xhsDig(v any, keys ...string) any {
	cur := v
	for _, k := range keys {
		m, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = m[k]
	}
	return cur
}

// xhsUploadOne 上传一张本机图片，返回提交笔记用的 image_info 片段。
func xhsUploadOne(ctx context.Context, conn PlatformConn, cookies map[string]string, filePath string) (map[string]any, error) {
	info, err := os.Stat(filePath)
	if err != nil {
		return nil, err
	}
	_ = info

	// ① 取上传许可
	permitPath := "/api/media/v1/upload/web/permit?biz_name=spectrum&scene=image&file_count=1&file_type=image"
	status, data, err := xhsSignedRequest(ctx, conn, http.MethodGet, permitPath, "", cookies)
	if err != nil {
		return nil, fmt.Errorf("取上传许可失败：%w", err)
	}
	if status != 200 {
		return nil, fmt.Errorf("取上传许可返回 HTTP %d：%s", status, brief(data, 300))
	}
	var permit any
	if err := json.Unmarshal(data, &permit); err != nil {
		return nil, fmt.Errorf("上传许可返回无法解析：%w", err)
	}
	permits, _ := xhsDig(permit, "data", "uploadTempPermits").([]any)
	if len(permits) == 0 {
		return nil, fmt.Errorf("上传许可里没有 uploadTempPermits：%s", brief(data, 300))
	}
	first, _ := permits[0].(map[string]any)
	fileID := firstNonEmptyStr(xhsDig(first, "fileId"), xhsDig(first, "file_id"))
	uploadURL := firstNonEmptyStr(xhsDig(first, "uploadUrl"), xhsDig(first, "upload_url"))
	if fileID == "" {
		return nil, fmt.Errorf("上传许可缺 fileId：%s", brief(data, 300))
	}

	// ② 上传字节（multipart）
	raw, err := os.ReadFile(filePath)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", filepath.Base(filePath))
	if err != nil {
		return nil, err
	}
	if _, err := fw.Write(raw); err != nil {
		return nil, err
	}
	_ = mw.Close()

	target := uploadURL
	if target == "" {
		target = xhsEdithOrigin + "/api/media/v1/upload/web-files?file_id=" + fileID
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, &buf)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", xhsUA)
	req.Header.Set("Referer", xhsReferer)
	req.Header.Set("Origin", xhsCreatorOrigin)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if c := xhsCookieHeader(cookies); c != "" {
		req.Header.Set("Cookie", c)
	}
	client := &http.Client{Timeout: 120 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("上传图片失败：%w", err)
	}
	defer resp.Body.Close()
	upBody, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("上传图片返回 HTTP %d：%s", resp.StatusCode, brief(upBody, 300))
	}

	// ③ 组装 image_info（宽高尽量从上传返回里取，取不到按 0 交给平台）
	var up any
	_ = json.Unmarshal(upBody, &up)
	w := toInt(xhsDig(up, "data", "width"))
	h := toInt(xhsDig(up, "data", "height"))
	if w == 0 || h == 0 {
		w, h = imageSize(filePath)
	}
	return map[string]any{
		"file_id":     fileID,
		"width":       w,
		"height":      h,
		"image_scene": "CRD_WM_WEBP",
	}, nil
}

// xhsPostNote 提交笔记（草稿或发布）。返回 note id 与原始响应片段。
func xhsPostNote(ctx context.Context, conn PlatformConn, cookies map[string]string, title, desc string, images []map[string]any, publish bool) (bool, string, string, int, error) {
	body, err := xhsNoteBody(title, desc, images, publish)
	if err != nil {
		return false, "", "", 0, err
	}
	path := "/web_api/sns/v2/note"
	status, data, err := xhsSignedRequest(ctx, conn, http.MethodPost, path, body, cookies)
	if err != nil {
		return false, "", "", status, err
	}
	var res any
	_ = json.Unmarshal(data, &res)
	ok := status == 200 && (xhsDig(res, "success") == true || toInt(xhsDig(res, "code")) == 0)
	noteID := firstNonEmptyStr(
		xhsDig(res, "data", "note_id"), xhsDig(res, "data", "id"), xhsDig(res, "data", "noteId"),
	)
	return ok, noteID, string(data), status, nil
}

// xhsNoteBody 构造提交笔记的 JSON 字符串。若 `.tmp/xhs-note-template.json` 存在，用它当骨架，
// 只替换 common.title / common.desc / common.image_info_list（便于按真实抓包校准字段）。
func xhsNoteBody(title, desc string, images []map[string]any, publish bool) (string, error) {
	body := map[string]any{
		"common": map[string]any{
			"type":            "normal",
			"title":           title,
			"desc":            desc,
			"note_id":         "",
			"source":          "",
			"image_info_list": images,
			"at_user_list":    []any{},
			"topic_list":      []any{},
			"post_time":       0,
			"ai_agent":        nil,
		},
		"image_info_list": images,
		"type":            "normal",
	}
	if !publish {
		// 草稿与发布在服务端靠接口/字段区分；保留常见标记，具体以真实抓包为准。
		body["status"] = "draft"
	}
	// 可选模板覆盖
	if raw, err := os.ReadFile(filepath.Join(".tmp", "xhs-note-template.json")); err == nil && len(bytes.TrimSpace(raw)) > 0 {
		var tpl map[string]any
		if json.Unmarshal(raw, &tpl) == nil {
			if c, ok := tpl["common"].(map[string]any); ok {
				c["title"] = title
				c["desc"] = desc
				c["image_info_list"] = images
				body = tpl
			}
		}
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

// PublishXhsNoteViaApi 用「借页面签名 + 调接口」的方式提交小红书笔记：
// 上传草稿里的本地图片 → 提交 note（草稿或发布）。与 DOM 版 `PublishXhsDraft` 并列，互不替代。
func (a *App) PublishXhsNoteViaApi(accountId string, input xhsDraftInput) (*xhsDraftResult, error) {
	accountId = strings.TrimSpace(accountId)
	if accountId == "" {
		return nil, errors.New("缺少小红书账号")
	}
	title, body, clipped := xhsClipDraft(input.Title, input.Body)
	if strings.TrimSpace(body) == "" {
		return nil, errors.New("正文为空，没有可提交的内容")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	files, skipped, cleanup, err := xhsPrepareImages(ctx, input.Images, db.DraftsWorkspaceDir())
	defer cleanup()
	if err != nil {
		return nil, err
	}

	key := "xiaohongshu#" + accountId
	port, err := xhsEnsurePort(key)
	if err != nil {
		return nil, err
	}
	conn, err := xhsComposeConn(ctx, port, key)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	cookies, err := conn.getAllCookiesAll(ctx)
	if err != nil {
		return nil, fmt.Errorf("读取小红书 cookie 失败：%w", err)
	}

	images := make([]map[string]any, 0, len(files))
	for _, f := range files {
		info, err := xhsUploadOne(ctx, conn, cookies, f)
		if err != nil {
			return nil, err
		}
		images = append(images, info)
	}

	publish := strings.EqualFold(strings.TrimSpace(input.Mode), "publish")
	ok, noteID, raw, status, err := xhsPostNote(ctx, conn, cookies, title, body, images, publish)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, fmt.Errorf("提交笔记失败（HTTP %d）：%s", status, brief([]byte(raw), 400))
	}

	result := &xhsDraftResult{
		Title:     title,
		Body:      body,
		Images:    len(images),
		Skipped:   skipped,
		Clipped:   clipped,
		Published: publish,
		NoteURL:   noteID,
	}
	if publish {
		result.Message = fmt.Sprintf("已通过接口发布小红书笔记（note_id=%s）", noteID)
	} else {
		result.Saved = true
		result.Message = fmt.Sprintf("已通过接口保存为小红书草稿（note_id=%s）", noteID)
	}
	return result, nil
}

// ─── 小工具 ────────────────────────────────────────────────────────────────

func brief(b []byte, n int) string {
	s := strings.TrimSpace(string(b))
	if len(s) > n {
		return s[:n] + "…"
	}
	return s
}

func firstNonEmptyStr(values ...any) string {
	for _, v := range values {
		if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}

func toInt(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case json.Number:
		i, _ := n.Int64()
		return int(i)
	}
	return 0
}

// imageSize 读本地图片的宽高（上传返回里没有宽高时的兜底）。
func imageSize(path string) (int, int) {
	f, err := os.Open(path)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}
