package official

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"mo-gallery-desktop/services/core"
)

var wechatRequestSequence atomic.Int64

type wechatResponseLog struct {
	io.ReadCloser
	request *http.Request
	fields  map[string]any
	start   time.Time
	preview bytes.Buffer
	bytes   int64
	readErr error
	once    sync.Once
}

func (body *wechatResponseLog) Read(p []byte) (int, error) {
	n, err := body.ReadCloser.Read(p)
	body.bytes += int64(n)
	if remaining := 64*1024 - body.preview.Len(); remaining > 0 {
		body.preview.Write(p[:min(n, remaining)])
	}
	if err != nil && err != io.EOF {
		body.readErr = err
	}
	return n, err
}

func (body *wechatResponseLog) Close() error {
	err := body.ReadCloser.Close()
	body.once.Do(func() {
		fields := body.fields
		fields["durationMs"] = time.Since(body.start).Milliseconds()
		fields["responseBytes"] = body.bytes
		fields["bodyTruncated"] = body.bytes > int64(body.preview.Len())
		if body.readErr != nil {
			fields["error"] = body.readErr
		}
		if err != nil {
			fields["closeError"] = err
		}
		var reply struct {
			BaseResp *weChatBaseResp `json:"base_resp"`
			Ret      flexString      `json:"ret"`
			ErrCode  flexString      `json:"errcode"`
			ErrMsg   string          `json:"errmsg"`
		}
		if json.Unmarshal(body.preview.Bytes(), &reply) == nil {
			if reply.BaseResp != nil {
				fields["ret"], fields["errMsg"] = string(reply.BaseResp.Ret), string(reply.BaseResp.ErrMsg)
			}
			if reply.Ret != "" {
				fields["ret"], fields["apiMessage"] = string(reply.Ret), reply.ErrMsg
			}
			if reply.ErrCode != "" {
				fields["errcode"], fields["apiMessage"] = string(reply.ErrCode), reply.ErrMsg
			}
		}
		core.LogWeChat(body.request.Context(), "request.end", fields)
	})
	return err
}

func logWechatRequest(req *http.Request, request func() (*http.Response, error)) (*http.Response, error) {
	start := time.Now()
	fields := map[string]any{"requestId": wechatRequestSequence.Add(1), "method": req.Method, "path": req.URL.Path}
	for _, key := range []string{"action", "sub"} {
		if value := req.URL.Query().Get(key); value != "" {
			fields[key] = value
		}
	}
	core.LogWeChat(req.Context(), "request.start", fields)
	response, err := request()
	if err != nil {
		fields["durationMs"], fields["error"] = time.Since(start).Milliseconds(), err
		core.LogWeChat(req.Context(), "request.end", fields)
		return response, err
	}
	fields["status"] = response.StatusCode
	for _, key := range []string{"X-Wechat-Bridge-Error", "X-Wechat-Upstream-Status", "X-Wechat-Redirect-Path"} {
		if value := response.Header.Get(key); value != "" {
			fields[key] = value
		}
	}
	response.Body = &wechatResponseLog{ReadCloser: response.Body, request: req, fields: fields, start: start}
	return response, nil
}
