// Package agent_runtime drives the editor's agent backends behind one interface.
//
// Backends:
//
//   - BackendBuiltin — the shipped orchestration in the shared @mo-gallery/ai-agent
//     package, driven from the renderer. It is the default for legacy profiles.
//   - BackendExternal — a CLI coding agent the user installed themselves
//     (Claude Code, Codex, opencode). It is spawned from an absolute path
//     persisted in the agent profile and driven over that CLI's own non-
//     interactive JSON event stream. Detection only suggests candidates; the
//     runtime never resolves a command through PATH.
//   - Mastra — a long-lived local Node service (see mastra.go). It is not a
//     Backend constant because it never spawns per turn; the service holds one
//     Runtime implementation that talks HTTP + SSE to the sidecar.
//
// Everything in this package is transport-shaped: the desktop UI consumes
// Event values and never sees a backend's wire protocol itself.
package agent_runtime

import "context"

// Backend identifies which agent base the user selected.
type Backend string

const (
	// BackendBuiltin is the shipped orchestration in @mo-gallery/ai-agent.
	BackendBuiltin Backend = "builtin"
	// BackendExternal is a locally installed CLI coding agent.
	BackendExternal Backend = "external"
)

// Permission modes accepted by the external runtimes. They map one-to-one onto
// the agent's own presets and are passed through the backend's native flags.
const (
	PermissionReadOnly         = "read-only"
	PermissionWorkspaceWrite   = "workspace-write"
	PermissionDangerFullAccess = "danger-full-access"
)

// EventKind classifies a streamed agent event.
type EventKind string

const (
	EventMessageChunk   EventKind = "message_chunk"
	EventMessageFinal   EventKind = "message_final"
	EventThoughtChunk   EventKind = "thought_chunk"
	EventToolCall       EventKind = "tool_call"
	EventToolCallUpdate EventKind = "tool_call_update"
	EventPermission     EventKind = "permission_request"
	// EventWorkspace 是一轮开始时的通报事件：告诉调用方这一轮的子进程工作目录
	// 落在哪里。桌面端按场景解析出来的目录对用户不可见（设置里已经没有这项），
	// 只能靠这条事件回传，否则「Agent 到底在哪个目录里读写」无从核对。
	EventWorkspace EventKind = "workspace"
	EventUsage     EventKind = "usage"
	EventStop      EventKind = "stop"
	EventError     EventKind = "error"
)

// Usage reports the agent's context accounting for one turn.
type Usage struct {
	Used            int64 `json:"used"`
	Size            int64 `json:"size"`
	InputTokens     int64 `json:"inputTokens,omitempty"`
	OutputTokens    int64 `json:"outputTokens,omitempty"`
	ReasoningTokens int64 `json:"reasoningTokens,omitempty"`
	CacheReadTokens int64 `json:"cacheReadTokens,omitempty"`
}

// PermissionOption is one choice offered for a permission request. Backends
// offer only once-scoped options ("allow-once" / "reject-once"), so "remember
// this decision" has to be implemented by the desktop side rather than
// delegated to the runtime.
type PermissionOption struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Name string `json:"name"`
}

// PermissionRequest 是一次权限请求，形状沿用 ACP 的 session/request_permission。
//
// The agent only asks after the sandbox already refused an operation, so the UI
// must render this as a follow-up to the preceding failed tool call rather than
// as a pre-execution prompt.
type PermissionRequest struct {
	// RequestID is the caller-side handle used to answer the request.
	RequestID string `json:"requestId"`
	// ToolCallID links the request to the tool call that was refused.
	ToolCallID string `json:"toolCallId,omitempty"`
	Title      string `json:"title,omitempty"`
	// Justification carries the model's own reason, when the backend supplies it.
	Justification string             `json:"justification,omitempty"`
	Options       []PermissionOption `json:"options"`
}

// Event is one item of an agent turn. Only the fields relevant to Kind are set.
type Event struct {
	Kind EventKind `json:"kind"`

	// Text carries message and thought chunks.
	Text      string `json:"text"`
	MessageID string `json:"messageId,omitempty"`

	// Tool call fields. ToolInput and ToolOutput are the backend's raw payloads
	// and may contain full file contents; callers apply their own redaction
	// before persisting or displaying them.
	ToolCallID string `json:"toolCallId,omitempty"`
	ToolTitle  string `json:"toolTitle,omitempty"`
	ToolKind   string `json:"toolKind,omitempty"`
	ToolStatus string `json:"toolStatus,omitempty"`
	ToolInput  any    `json:"toolInput,omitempty"`
	ToolOutput any    `json:"toolOutput,omitempty"`

	Permission *PermissionRequest `json:"permission,omitempty"`
	Usage      *Usage             `json:"usage,omitempty"`

	// Workspace is set on EventWorkspace: the absolute working directory of the
	// turn's child process.
	Workspace string `json:"workspace,omitempty"`

	// StopReason is set on EventStop ("end_turn", "cancelled", …).
	StopReason string `json:"stopReason,omitempty"`
	Error      string `json:"error,omitempty"`
}

// SessionOptions configures one turn against a runtime.
type SessionOptions struct {
	// WorkspaceRoot is the child process working directory. The CLI derives its
	// file sandbox boundary from it, so everything outside it needs an explicit
	// permission grant.
	WorkspaceRoot string
	// PermissionMode is one of the Permission* constants.
	PermissionMode string
	// ProviderID and Model select the LLM route for backends that take one from
	// the desktop. CLIs that own their own credentials ignore them.
	ProviderID string
	Model      string
}

// Runtime is one agent base.
type Runtime interface {
	// Start prepares the backend (spawning a child process where the backend
	// needs one).
	Start(ctx context.Context) error
	// NewSession opens a session and returns its identifier.
	NewSession(ctx context.Context, opts SessionOptions) (string, error)
	// Prompt sends one user turn and streams the resulting events. The channel
	// is closed when the turn ends; the final event is EventStop or EventError.
	Prompt(ctx context.Context, sessionID, text string) (<-chan Event, error)
	// RespondPermission answers a pending EventPermission.
	RespondPermission(ctx context.Context, requestID, optionID string) error
	// Cancel interrupts the turn currently running in a session.
	Cancel(ctx context.Context, sessionID string) error
	// Close releases the backend and its child process.
	Close() error
}
