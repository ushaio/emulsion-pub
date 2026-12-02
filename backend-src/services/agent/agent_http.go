package agent

// Agent 流式 HTTP 端点：`POST /ai/agent/run` 的唯一实现。
//
// 原先是 DSH 专用入口（`/ai/agent/dsh`），DSH 下线后只剩这一个用途：把一轮任务交给
// `AgentRuntimeService.StreamAgent`，按 profile 的 backend 分派给外部 CLI 或 Mastra。
// 内建后端不走这里——它由渲染层自己的循环驱动。
//
// 契约保持不变：bearer capability、请求体上限、NDJSON 事件流。

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"mo-gallery-desktop/services/agent_runtime"
)

// AgentStreamFunc 执行一轮本地 Agent 任务。workspace 是调用方声明的使用场景
// （agent.AgentWorkspaceLibrary / AgentWorkspaceArticle，空串按文章创作），
// 空串之外只有外部 CLI Agent 用它决定子进程的工作目录；未知取值由执行侧拒绝。
//
// workspaceTarget 是这条对话在工作区里的具体落点（资源库＝相对库根的文件夹路径，
// 文章区＝文章 key），空串＝整个工作区。字段同样是增量契约：老前端不带它，
// 行为与改动前一致（按 workspace 解析缺省目录）。
//
// images 是本轮附带的图片引用，缺省为 nil（老前端不带这个字段，行为与纯文本轮次
// 完全一致）。已持久化的引用形如 http://127.0.0.1:<port>/ai/input-image/<id>，
// 由执行侧取出并落进工作目录。
//
// reasoningEffort 是本轮请求的思考强度（low/medium/high，空串=不指定）。同样只有
// 外部 CLI Agent 用它；空串时它映射出的参数不出现，argv 与改动前逐字符一致。
type AgentStreamFunc func(ctx context.Context, task, agentID, model, workspace, workspaceTarget, reasoningEffort string, images, requiredTools []string, emit func(agent_runtime.Event) error) error

type zineRequestIDContextKey struct{}

// NewAgentHTTPHandler 包一层 capability 校验与请求体校验，把一轮任务交给 stream。
func NewAgentHTTPHandler(token string, stream AgentStreamFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		header := request.Header.Get("Authorization")
		provided, ok := strings.CutPrefix(header, "Bearer ")
		if token == "" || !ok || subtle.ConstantTimeCompare([]byte(provided), []byte(token)) != 1 {
			http.Error(w, "Agent capability required", http.StatusUnauthorized)
			return
		}
		if request.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var input struct {
			ZineRequestID string `json:"zineRequestId"`
			Task          string `json:"task"`
			AgentID       string `json:"agentId"`
			Model         string `json:"model"`
			// Workspace 声明本轮的使用场景：资源库操作传 library，文章创作传
			// article，留空按文章创作处理。设置里不再有「工作目录」这一项，
			// 目录由执行侧按场景解析（见 resolveExternalWorkspace）。
			Workspace string `json:"workspace"`
			// WorkspaceTarget 是这条对话在工作区里的具体落点：资源库传相对库根的
			// 文件夹路径，文章区传文章 key，空串表示整个工作区。增量字段：不出现
			// 就是空串，行为与带这个字段之前一致。
			WorkspaceTarget string `json:"workspaceTarget"`
			// Images 是本轮附带的图片引用（已持久化的回环 URL）。字段是增量
			// 契约：不出现就是 nil，服务端按纯文本轮次处理。请求体上限
			// （MaxAgentTaskBytes+64KiB）本身就是数量闸门——这些引用是短 URL，
			// 而内联 data: 的原始图片必然撑爆上限被 400 挡下，所以图片永远以
			// 「本机回环引用」而不是 base64 的形式进来。
			Images []string `json:"images"`
			// ReasoningEffort 是本轮请求的思考强度（low/medium/high）。同样是
			// 增量字段：不出现就是空串，执行侧按「不指定」处理，这一轮的 argv
			// 与带这个字段之前逐字符一致。
			ReasoningEffort string   `json:"reasoningEffort"`
			RequiredTools   []string `json:"requiredTools"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, request.Body, MaxAgentTaskBytes+64*1024))
		if err := decoder.Decode(&input); err != nil || strings.TrimSpace(input.Task) == "" || len(input.Task) > MaxAgentTaskBytes {
			http.Error(w, "Invalid agent request body", http.StatusBadRequest)
			return
		}
		var extra any
		if err := decoder.Decode(&extra); err != io.EOF {
			http.Error(w, "Invalid agent request body", http.StatusBadRequest)
			return
		}
		for _, name := range input.RequiredTools {
			if name == "" || strings.TrimSpace(name) != name || strings.ContainsAny(name, " \t\r\n") {
				http.Error(w, "Invalid required tool name", http.StatusBadRequest)
				return
			}
		}
		if stream == nil {
			http.Error(w, "Agent runtime unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Header().Set("Cache-Control", "no-store")
		flusher, canFlush := w.(http.Flusher)
		if canFlush {
			flusher.Flush()
		}
		emittedError := false
		emit := func(event agent_runtime.Event) error {
			if event.Kind == agent_runtime.EventError {
				emittedError = true
			}
			if err := json.NewEncoder(w).Encode(event); err != nil {
				return err
			}
			if canFlush {
				flusher.Flush()
			}
			return nil
		}
		ctx := context.WithValue(request.Context(), zineRequestIDContextKey{}, input.ZineRequestID)
		if err := stream(ctx, input.Task, input.AgentID, input.Model, input.Workspace, input.WorkspaceTarget, input.ReasoningEffort, input.Images, input.RequiredTools, emit); err != nil && !emittedError && request.Context().Err() == nil {
			_ = emit(agent_runtime.Event{Kind: agent_runtime.EventError, Error: err.Error()})
		}
	})
}
