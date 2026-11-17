package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// 用真实 WebSocket 验证 CDP 命令契约；若回到 requestNode，模拟未下发文档树的 nodeId=0。
func TestXhsUploadImagesUsesObjectAndDoesNotReplayUpload(t *testing.T) {
	for _, tc := range []struct {
		name          string
		detachedFirst bool
		missing       bool
		uploadFails   bool
		wantErr       string
		wantLocates   int32
		wantUploads   int32
		wantReleases  int32
	}{
		{name: "direct object without DOM tree", wantLocates: 1, wantUploads: 1, wantReleases: 1},
		{name: "rerender before upload", detachedFirst: true, wantLocates: 2, wantUploads: 1, wantReleases: 2},
		{name: "missing input is bounded", missing: true, wantErr: "没找到可用", wantLocates: 3},
		{name: "upload failure is not replayed", uploadFails: true, wantErr: "确认图片是否已添加", wantLocates: 1, wantUploads: 1, wantReleases: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var locates, uploads, releases atomic.Int32
			files := []string{`C:\photos\first.png`, `C:\photos\second.jpg`}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ws, err := websocket.Accept(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer ws.CloseNow()
				for {
					_, data, err := ws.Read(r.Context())
					if err != nil {
						return
					}
					var call struct {
						ID     int             `json:"id"`
						Method string          `json:"method"`
						Params json.RawMessage `json:"params"`
					}
					if err := json.Unmarshal(data, &call); err != nil {
						t.Error(err)
						return
					}
					result := map[string]any{}
					response := map[string]any{"id": call.ID}
					switch call.Method {
					case "Runtime.evaluate":
						locates.Add(1)
						if tc.missing {
							result["result"] = map[string]any{"type": "object", "subtype": "null"}
						} else {
							result["result"] = map[string]any{"type": "object", "subtype": "node", "objectId": "input-object"}
						}
					case "Runtime.callFunctionOn":
						result["result"] = map[string]any{"type": "boolean", "value": !tc.detachedFirst || locates.Load() > 1}
					case "DOM.requestNode":
						t.Error("must not depend on frontend DOM node IDs")
						result["nodeId"] = 0
					case "DOM.setFileInputFiles":
						uploads.Add(1)
						var params struct {
							ObjectID string   `json:"objectId"`
							NodeID   *int     `json:"nodeId"`
							Files    []string `json:"files"`
						}
						if err := json.Unmarshal(call.Params, &params); err != nil {
							t.Error(err)
						}
						if params.ObjectID != "input-object" || params.NodeID != nil || !reflect.DeepEqual(params.Files, files) {
							t.Errorf("wrong file input params: %s", call.Params)
						}
						if tc.uploadFails {
							response["error"] = map[string]any{"code": -32000, "message": "Node is detached"}
						}
					case "Runtime.releaseObject":
						releases.Add(1)
					default:
						t.Errorf("unexpected command %s", call.Method)
					}
					if response["error"] == nil {
						response["result"] = result
					}
					encoded, _ := json.Marshal(response)
					if err := ws.Write(r.Context(), websocket.MessageText, encoded); err != nil {
						return
					}
				}
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			conn, err := dialWeChatCDP(ctx, "ws"+strings.TrimPrefix(server.URL, "http"))
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			err = xhsUploadImages(ctx, conn, files)
			if (tc.wantErr == "" && err != nil) || (tc.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tc.wantErr))) {
				t.Fatalf("want error %q, got %v", tc.wantErr, err)
			}
			if locates.Load() != tc.wantLocates || uploads.Load() != tc.wantUploads || releases.Load() != tc.wantReleases {
				t.Fatalf("locates=%d uploads=%d releases=%d", locates.Load(), uploads.Load(), releases.Load())
			}
		})
	}
}
