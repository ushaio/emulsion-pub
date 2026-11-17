package platformweb

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

const MediaMaxBytes int64 = 128 << 20
const mediaChunkBytes = 256 << 10

type MediaReadResult struct {
	Bytes                         int64
	SHA256, Extension, MIME, Name string
}

func ValidateMediaURL(raw, kind string) error {
	if len(raw) > 8<<20 {
		return errors.New("素材地址过大")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return errors.New("素材地址无效")
	}
	switch u.Scheme {
	case "http", "https":
		if u.Host == "" || u.User != nil {
			return errors.New("素材地址不支持")
		}
		ext := strings.ToLower(path.Ext(u.Path))
		if ext == ".m3u8" || ext == ".m3u" || ext == ".mpd" {
			return errors.New("暂不支持直播、HLS / DASH 或受保护媒体")
		}
	case "blob":
	case "data":
		if kind != "image" || !strings.HasPrefix(strings.ToLower(raw), "data:image/") {
			return errors.New("仅支持图片 data URL")
		}
	default:
		return errors.New("不支持此素材地址")
	}
	return nil
}

type mediaFrameTree struct {
	Frame       struct{ ID, URL string }
	ChildFrames []mediaFrameTree
}

// CDP Frame.url omits urlFragment while location.href includes it. Document
// generation/frame ID still protects reload/navigation; fragments do not.
func sameCaptureDocumentURL(a, b string) bool {
	left, e1 := url.Parse(a)
	right, e2 := url.Parse(b)
	if e1 != nil || e2 != nil {
		return false
	}
	left.Fragment = ""
	right.Fragment = ""
	return left.String() == right.String()
}

func sourceFrame(tree mediaFrameTree, target MediaTarget) (string, error) {
	if target.FrameID != "" {
		var match string
		var visit func(mediaFrameTree)
		visit = func(node mediaFrameTree) {
			if node.Frame.ID == target.FrameID && sameCaptureDocumentURL(node.Frame.URL, target.FrameURL) {
				match = node.Frame.ID
			}
			for _, child := range node.ChildFrames {
				visit(child)
			}
		}
		visit(tree)
		if match == "" {
			return "", ErrCaptureTargetExpired
		}
		return match, nil
	}
	if target.MainFrame {
		if !sameCaptureDocumentURL(tree.Frame.URL, target.FrameURL) && !sameCaptureDocumentURL(tree.Frame.URL, target.PageURL) {
			return "", ErrCaptureTargetExpired
		}
		return tree.Frame.ID, nil
	}
	var matches []string
	var visit func(mediaFrameTree)
	visit = func(node mediaFrameTree) {
		if sameCaptureDocumentURL(node.Frame.URL, target.FrameURL) {
			matches = append(matches, node.Frame.ID)
		}
		for _, child := range node.ChildFrames {
			visit(child)
		}
	}
	visit(tree)
	if len(matches) != 1 {
		return "", errors.New("无法唯一识别素材所在的嵌入页面，请在独立页签打开后采集")
	}
	return matches[0], nil
}

// ReadMedia executes only on the selected pane. Fetch runs in an isolated world
// in its exact frame, preserving browser cookies/referrer without exporting them.
// Cross-origin fetch failures may use Chromium's credential-aware network stream.
func ReadMedia(ctx context.Context, target MediaTarget, call ProtocolCall, destination io.Writer, progress func(int64)) (MediaReadResult, error) {
	if err := ValidateMediaURL(target.SourceURL, target.Kind); err != nil {
		return MediaReadResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	invoke := func(method string, params any, out any) error {
		step, stop := context.WithTimeout(ctx, 30*time.Second)
		defer stop()
		return call(step, method, params, out)
	}
	var tree struct{ FrameTree mediaFrameTree }
	if err := invoke("Page.getFrameTree", map[string]any{}, &tree); err != nil {
		return MediaReadResult{}, err
	}
	frame, err := sourceFrame(tree.FrameTree, target)
	if err != nil {
		return MediaReadResult{}, err
	}
	var world struct {
		ExecutionContextID int `json:"executionContextId"`
	}
	if err = invoke("Page.createIsolatedWorld", map[string]any{"frameId": frame, "worldName": "emulsion-media-capture"}, &world); err != nil {
		return MediaReadResult{}, err
	}
	key := "__emulsion_capture_" + target.ID
	keyJSON, _ := json.Marshal(key)
	urlJSON, _ := json.Marshal(target.SourceURL)
	cleanup := func() {
		clean, stop := context.WithTimeout(context.Background(), 3*time.Second)
		defer stop()
		_ = call(clean, "Emulsion.cleanup", map[string]any{"expression": fmt.Sprintf(`(()=>{const s=globalThis[%s];if(s){s.controller.abort();if(s.reader)s.reader.cancel().catch(()=>{});delete globalThis[%s]}})()`, keyJSON, keyJSON), "contextId": world.ExecutionContextID}, nil)
		_ = call(clean, "Runtime.releaseObjectGroup", map[string]any{"objectGroup": key}, nil)
	}
	defer cleanup()
	expression := fmt.Sprintf(`(async()=>{
const controller=new AbortController(); const state={controller,reader:null,pending:null,offset:0}; globalThis[%s]=state;
const response=await fetch(%s,{credentials:'include',signal:controller.signal,referrer:location.href});
if(!response.ok||response.status===206||response.headers.get('content-range')||!response.body)throw new Error('素材读取失败 (HTTP '+response.status+')');
if(Number(response.headers.get('content-length'))>%d)throw new Error('素材超过 128 MiB');
const length=response.headers.get('content-length');const encoding=response.headers.get('content-encoding');
state.expected=response.type!=='cors'&&length!==null&&(!encoding||encoding==='identity')?Number(length):-1;
state.mime=response.headers.get('content-type')||'';state.reader=response.body.getReader();return state;
})()`, keyJSON, urlJSON, MediaMaxBytes)
	var remote struct {
		Result struct {
			ObjectID string          `json:"objectId"`
			Value    json.RawMessage `json:"value"`
		}
		ExceptionDetails json.RawMessage `json:"exceptionDetails"`
	}
	err = invoke("Runtime.evaluate", map[string]any{"expression": expression, "contextId": world.ExecutionContextID, "awaitPromise": true, "returnByValue": false, "objectGroup": key}, &remote)
	if err != nil {
		return MediaReadResult{}, err
	}
	if len(remote.ExceptionDetails) > 0 || remote.Result.ObjectID == "" {
		if strings.HasPrefix(target.SourceURL, "http:") || strings.HasPrefix(target.SourceURL, "https:") {
			return readNetworkMedia(ctx, target, frame, call, destination, progress)
		}
		return MediaReadResult{}, errors.New("无法读取该素材；普通 Blob 必须仍有效，MediaSource / DRM 不支持")
	}
	objectID := remote.Result.ObjectID
	expectedBytes := int64(-1)
	result, err := consumeMedia(ctx, target, destination, progress, func() ([]byte, string, bool, error) {
		var response struct {
			Result struct {
				Value struct {
					Data, MIME string
					Done       bool
					Expected   *int64
				}
			}
			ExceptionDetails json.RawMessage `json:"exceptionDetails"`
		}
		err := invoke("Runtime.callFunctionOn", map[string]any{"objectId": objectID, "awaitPromise": true, "returnByValue": true, "functionDeclaration": `async function(){
if(!this.pending||this.offset>=this.pending.length){const r=await this.reader.read();if(r.done)return {done:true,mime:this.mime,expected:this.expected};this.pending=r.value;this.offset=0;}
const bytes=this.pending.subarray(this.offset,this.offset+262144);this.offset+=bytes.length;
let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
return {data:btoa(binary),mime:this.mime,done:false};}`}, &response)
		if err != nil {
			return nil, "", false, err
		}
		if len(response.ExceptionDetails) > 0 {
			return nil, "", false, errors.New("素材读取中断，来源可能已失效或受保护")
		}
		if response.Result.Value.Expected != nil {
			expectedBytes = *response.Result.Value.Expected
		}
		chunk, err := base64.StdEncoding.DecodeString(response.Result.Value.Data)
		return chunk, response.Result.Value.MIME, response.Result.Value.Done, err
	})
	if err == nil && expectedBytes >= 0 && result.Bytes != expectedBytes {
		err = errors.New("素材长度与响应不一致，未保存不完整文件")
	}
	return result, err
}

func readNetworkMedia(ctx context.Context, target MediaTarget, frame string, call ProtocolCall, dst io.Writer, progress func(int64)) (MediaReadResult, error) {
	var response struct {
		Resource struct {
			Success        bool
			HTTPStatusCode int `json:"httpStatusCode"`
			Stream         string
			Headers        map[string]string
		}
	}
	step, cancel := context.WithTimeout(ctx, 30*time.Second)
	err := call(step, "Network.loadNetworkResource", map[string]any{"frameId": frame, "url": target.SourceURL, "options": map[string]any{"includeCredentials": true, "disableCache": false}}, &response)
	cancel()
	if err != nil {
		return MediaReadResult{}, err
	}
	r := response.Resource
	if r.Stream != "" {
		defer func() {
			c, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_ = call(c, "IO.close", map[string]any{"handle": r.Stream}, nil)
		}()
	}
	if !r.Success || r.Stream == "" || r.HTTPStatusCode < 200 || r.HTTPStatusCode >= 300 || r.HTTPStatusCode == 206 {
		return MediaReadResult{}, errors.New("当前登录会话无法读取完整素材，站点可能限制下载")
	}
	mime, contentEncoding := "", ""
	expectedBytes := int64(-1)
	for k, v := range r.Headers {
		switch strings.ToLower(k) {
		case "content-type":
			mime = v
		case "content-range":
			return MediaReadResult{}, errors.New("响应只包含部分素材，未保存不完整文件")
		case "content-encoding":
			contentEncoding = strings.ToLower(strings.TrimSpace(v))
		case "content-length":
			expectedBytes, err = strconv.ParseInt(v, 10, 64)
			if err != nil || expectedBytes < 0 || expectedBytes > MediaMaxBytes {
				return MediaReadResult{}, errors.New("素材长度无效或超过 128 MiB")
			}
		}
	}
	// Chromium returns decoded response bytes; compressed transfer length cannot
	// be compared with the decoded body length.
	if contentEncoding != "" && contentEncoding != "identity" {
		expectedBytes = -1
	}
	result, err := consumeMedia(ctx, target, dst, progress, func() ([]byte, string, bool, error) {
		var chunk struct {
			Data          string
			Base64Encoded bool `json:"base64Encoded"`
			EOF           bool
		}
		step, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		if err := call(step, "IO.read", map[string]any{"handle": r.Stream, "size": mediaChunkBytes}, &chunk); err != nil {
			return nil, "", false, err
		}
		data := []byte(chunk.Data)
		var err error
		if chunk.Base64Encoded {
			data, err = base64.StdEncoding.DecodeString(chunk.Data)
		}
		return data, mime, chunk.EOF, err
	})
	if err == nil && expectedBytes >= 0 && result.Bytes != expectedBytes {
		err = errors.New("素材长度与响应不一致，未保存不完整文件")
	}
	return result, err
}

func consumeMedia(ctx context.Context, target MediaTarget, dst io.Writer, progress func(int64), next func() ([]byte, string, bool, error)) (MediaReadResult, error) {
	result := MediaReadResult{}
	hash := sha256.New()
	var header []byte
	for {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		data, mime, done, err := next()
		if err != nil {
			return result, err
		}
		if len(data) > mediaChunkBytes || result.Bytes+int64(len(data)) > MediaMaxBytes {
			return result, errors.New("素材超过 128 MiB 或浏览器返回过大的数据块")
		}
		if len(header) < 512 {
			header = append(header, data[:min(len(data), 512-len(header))]...)
		}
		result.Bytes += int64(len(data))
		if _, err = io.MultiWriter(dst, hash).Write(data); err != nil {
			return result, err
		}
		if mime != "" {
			result.MIME = mime
		}
		if progress != nil {
			progress(result.Bytes)
		}
		if done {
			break
		}
	}
	if result.Bytes == 0 {
		return result, errors.New("素材为空")
	}
	ext, err := mediaExtension(header, result.MIME, target.Kind)
	if err != nil {
		return result, err
	}
	result.Extension = ext
	result.SHA256 = hex.EncodeToString(hash.Sum(nil))
	result.Name = "素材"
	if u, err := url.Parse(target.SourceURL); err == nil && (u.Scheme == "http" || u.Scheme == "https") {
		name := strings.TrimSuffix(path.Base(u.Path), path.Ext(u.Path))
		if name != "" && name != "." && name != "/" {
			result.Name = name
		}
	}
	return result, nil
}

func mediaExtension(header []byte, declared, kind string) (string, error) {
	mime := strings.ToLower(strings.Split(declared, ";")[0])
	trim := bytes.TrimSpace(header)
	if bytes.HasPrefix(trim, []byte("#EXTM3U")) || bytes.HasPrefix(trim, []byte("<")) || bytes.HasPrefix(trim, []byte("{")) || strings.Contains(mime, "mpegurl") || strings.Contains(mime, "dash+xml") {
		return "", errors.New("响应不是完整媒体文件（HTML / JSON / 流媒体清单）")
	}
	detected := http.DetectContentType(header)
	ext := ""
	mediaKind := ""
	switch {
	case strings.HasPrefix(detected, "image/png"):
		ext, mediaKind = ".png", "image"
	case strings.HasPrefix(detected, "image/jpeg"):
		ext, mediaKind = ".jpg", "image"
	case strings.HasPrefix(detected, "image/gif"):
		ext, mediaKind = ".gif", "image"
	case strings.HasPrefix(detected, "image/webp"):
		ext, mediaKind = ".webp", "image"
	case strings.HasPrefix(detected, "image/bmp"):
		ext, mediaKind = ".bmp", "image"
	case len(header) >= 12 && string(header[4:8]) == "ftyp":
		brand := string(header[8:12])
		switch brand {
		case "avif", "avis":
			ext, mediaKind = ".avif", "image"
		case "heic", "heix", "mif1":
			ext, mediaKind = ".heic", "image"
		case "M4A ":
			ext, mediaKind = ".m4a", "audio"
		default:
			if mime == "audio/mp4" || mime == "audio/x-m4a" {
				ext, mediaKind = ".m4a", "audio"
			} else {
				ext, mediaKind = ".mp4", "video"
			}
		}
	case strings.HasPrefix(detected, "audio/mpeg") || bytes.HasPrefix(header, []byte("ID3")):
		ext, mediaKind = ".mp3", "audio"
	case len(header) > 2 && header[0] == 0xff && header[1]&0xf6 == 0xf0:
		ext, mediaKind = ".aac", "audio"
	case len(header) > 2 && header[0] == 0xff && header[1]&0xe0 == 0xe0 && header[1]&0x06 != 0:
		ext, mediaKind = ".mp3", "audio"
	case len(header) >= 12 && string(header[:4]) == "RIFF" && string(header[8:12]) == "WAVE":
		ext, mediaKind = ".wav", "audio"
	case bytes.HasPrefix(header, []byte("fLaC")):
		ext, mediaKind = ".flac", "audio"
	case (kind == "audio" || kind == "video") && bytes.HasPrefix(header, []byte("OggS")):
		ext, mediaKind = ".ogg", kind
	case (kind == "audio" || kind == "video") && bytes.HasPrefix(header, []byte{0x1a, 0x45, 0xdf, 0xa3}):
		ext, mediaKind = ".webm", kind
	}
	if ext == "" || mediaKind != kind {
		return "", errors.New("无法验证素材类型，未保存为媒体文件")
	}
	return ext, nil
}
