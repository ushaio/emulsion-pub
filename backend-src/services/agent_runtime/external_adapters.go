package agent_runtime

import (
	"encoding/json"
	"strconv"
	"strings"
)

// externalAdapter 把某一个 CLI 的原生事件流翻译成统一的 Event 序列。Handle
// 收到的每一行都保证是合法 JSON 对象；返回的 EventError 表示本轮已经失败。
//
// 适配器只做归一化，不做策略：沙箱、审批、工作目录全部由 CLI 自己按 argv 执行。
type externalAdapter interface {
	Handle(line []byte) []Event
	// FinalText 返回最后一段完整回答，用作缺少明确收尾事件时的兜底。
	FinalText() string
	FinalMessageID() string
}

func newExternalAdapter(kind string) externalAdapter {
	switch strings.TrimSpace(kind) {
	case ExternalKindClaudeCode:
		return &claudeAdapter{}
	case ExternalKindCodex:
		return &codexAdapter{}
	case ExternalKindOpenCode:
		return &openCodeAdapter{}
	default:
		return &unknownAdapter{}
	}
}

// unknownAdapter 匹配不到预设时静默吞掉所有事件，由进程退出码判定成败。
type unknownAdapter struct{}

func (a *unknownAdapter) Handle(_ []byte) []Event { return nil }
func (a *unknownAdapter) FinalText() string       { return "" }
func (a *unknownAdapter) FinalMessageID() string  { return "" }

// ---------------------------------------------------------------------------
// Claude Code — `claude -p --output-format stream-json --verbose`
//
// 每次助手发言是一条完整的 assistant 事件，工具结果是随后的 user 事件；
// 最后一条 result 事件带走最终文本、用量与错误状态。
// ---------------------------------------------------------------------------

type claudeAdapter struct {
	final        string
	messageID    string
	messageCount int
}

type claudeContentBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	Content   json.RawMessage `json:"content"`
	IsError   bool            `json:"is_error"`
}

type claudeWireEvent struct {
	Type    string `json:"type"`
	Subtype string `json:"subtype"`
	Message struct {
		Content []claudeContentBlock `json:"content"`
	} `json:"message"`
	ToolUseResult json.RawMessage `json:"tool_use_result"`
	Result        string          `json:"result"`
	IsError       bool            `json:"is_error"`
	Usage         struct {
		InputTokens              int64 `json:"input_tokens"`
		OutputTokens             int64 `json:"output_tokens"`
		CacheReadInputTokens     int64 `json:"cache_read_input_tokens"`
		CacheCreationInputTokens int64 `json:"cache_creation_input_tokens"`
	} `json:"usage"`
}

func (a *claudeAdapter) Handle(line []byte) []Event {
	var wire claudeWireEvent
	if err := json.Unmarshal(line, &wire); err != nil {
		return nil
	}
	switch wire.Type {
	case "assistant":
		a.final = ""
		continuingText := false
		events := make([]Event, 0, len(wire.Message.Content))
		for _, block := range wire.Message.Content {
			switch block.Type {
			case "text":
				if strings.TrimSpace(block.Text) == "" {
					continue
				}
				if !continuingText {
					a.messageCount++
					a.messageID = "claude-" + strconv.Itoa(a.messageCount)
					continuingText = true
				}
				a.final += block.Text
				events = append(events, Event{Kind: EventMessageChunk, MessageID: a.messageID, Text: block.Text})
			case "tool_use":
				continuingText = false
				a.final = ""
				events = append(events, Event{
					Kind:       EventToolCall,
					ToolCallID: block.ID,
					ToolKind:   block.Name,
					ToolTitle:  block.Name,
					ToolStatus: "running",
					ToolInput:  rawJSONValue(block.Input),
				})
			}
		}
		return events
	case "user":
		events := make([]Event, 0, len(wire.Message.Content))
		for _, block := range wire.Message.Content {
			if block.Type != "tool_result" {
				continue
			}
			status := "completed"
			if block.IsError {
				status = "failed"
			}
			output := claudeToolResultValue(block.Content)
			if output == nil {
				output = rawJSONValue(wire.ToolUseResult)
			}
			events = append(events, Event{
				Kind:       EventToolCallUpdate,
				ToolCallID: block.ToolUseID,
				ToolStatus: status,
				ToolOutput: output,
			})
		}
		return events
	case "result":
		if wire.IsError {
			message := strings.TrimSpace(wire.Result)
			if message == "" {
				message = "Claude Code 返回错误"
			}
			return []Event{{Kind: EventError, Error: message}}
		}
		text := wire.Result
		if strings.TrimSpace(text) == "" {
			text = a.final
		}
		if a.final == "" {
			a.messageID = "claude-result"
		}
		a.final = text
		return []Event{
			{Kind: EventUsage, Usage: &Usage{
				InputTokens:     wire.Usage.InputTokens,
				OutputTokens:    wire.Usage.OutputTokens,
				CacheReadTokens: wire.Usage.CacheReadInputTokens,
			}},
			{Kind: EventMessageFinal, MessageID: a.messageID, Text: text},
		}
	}
	return nil
}

func (a *claudeAdapter) FinalText() string      { return a.final }
func (a *claudeAdapter) FinalMessageID() string { return a.messageID }

// claudeToolResultValue 归一化 tool_result 的 content：可能是字符串，也可能是
// 文本块数组。
func claudeToolResultValue(raw json.RawMessage) any {
	value := rawJSONValue(raw)
	blocks, ok := value.([]any)
	if !ok {
		return value
	}
	texts := make([]string, 0, len(blocks))
	for _, block := range blocks {
		object, ok := block.(map[string]any)
		if !ok {
			continue
		}
		if text, ok := object["text"].(string); ok {
			texts = append(texts, text)
		}
	}
	if len(texts) == 0 {
		return value
	}
	return strings.Join(texts, "\n")
}

// ---------------------------------------------------------------------------
// Codex — `codex exec --json -`
//
// item.started / item.completed 成对出现；agent_message 是完整助手发言，
// turn.completed 带走用量。
// ---------------------------------------------------------------------------

type codexAdapter struct {
	final     string
	messageID string
}

type codexItem struct {
	ID               string          `json:"id"`
	Type             string          `json:"type"`
	Text             string          `json:"text"`
	Phase            string          `json:"phase"`
	Command          string          `json:"command"`
	AggregatedOutput string          `json:"aggregated_output"`
	ExitCode         *int            `json:"exit_code"`
	Status           string          `json:"status"`
	Message          string          `json:"message"`
	Changes          json.RawMessage `json:"changes"`
	Server           string          `json:"server"`
	Tool             string          `json:"tool"`
	Arguments        json.RawMessage `json:"arguments"`
	Result           json.RawMessage `json:"result"`
	Query            string          `json:"query"`
}

type codexWireEvent struct {
	Type  string    `json:"type"`
	Item  codexItem `json:"item"`
	Usage struct {
		InputTokens           int64 `json:"input_tokens"`
		CachedInputTokens     int64 `json:"cached_input_tokens"`
		CacheWriteInputTokens int64 `json:"cache_write_input_tokens"`
		OutputTokens          int64 `json:"output_tokens"`
		ReasoningOutputTokens int64 `json:"reasoning_output_tokens"`
	} `json:"usage"`
	Error struct {
		Message string `json:"message"`
	} `json:"error"`
	Message string `json:"message"`
}

func (a *codexAdapter) Handle(line []byte) []Event {
	var wire codexWireEvent
	if err := json.Unmarshal(line, &wire); err != nil {
		return nil
	}
	switch wire.Type {
	case "item.started":
		if wire.Item.Type == "agent_message" || wire.Item.Type == "reasoning" {
			return nil
		}
		return []Event{codexToolEvent(wire.Item, false, "running")}
	case "item.completed":
		switch wire.Item.Type {
		case "agent_message":
			if strings.TrimSpace(wire.Item.Text) == "" {
				return nil
			}
			if wire.Item.Phase != "commentary" {
				a.final = wire.Item.Text
				a.messageID = wire.Item.ID
			}
			return []Event{{Kind: EventMessageChunk, MessageID: wire.Item.ID, Text: wire.Item.Text}}
		case "error":
			// 实测 Codex 会把 "\<key\> is ignored" 这类配置告警作为 item 错误
			// 重复吐两次，但它并不影响本轮。降级成诊断文本，绝不当失败。
			if strings.TrimSpace(wire.Item.Message) == "" {
				return nil
			}
			return []Event{{Kind: EventThoughtChunk, Text: wire.Item.Message}}
		case "reasoning":
			if strings.TrimSpace(wire.Item.Text) == "" {
				return nil
			}
			return []Event{{Kind: EventThoughtChunk, Text: wire.Item.Text}}
		default:
			return []Event{codexToolEvent(wire.Item, true, codexToolStatus(wire.Item.Status))}
		}
	case "turn.completed":
		events := []Event{{Kind: EventUsage, Usage: &Usage{
			InputTokens:     wire.Usage.InputTokens,
			OutputTokens:    wire.Usage.OutputTokens,
			ReasoningTokens: wire.Usage.ReasoningOutputTokens,
			CacheReadTokens: wire.Usage.CachedInputTokens,
		}}}
		if strings.TrimSpace(a.final) != "" {
			events = append(events, Event{Kind: EventMessageFinal, MessageID: a.messageID, Text: a.final})
		}
		return events
	case "turn.failed":
		message := strings.TrimSpace(wire.Error.Message)
		if message == "" {
			message = "Codex 本轮失败"
		}
		return []Event{{Kind: EventError, Error: message}}
	case "error":
		message := strings.TrimSpace(wire.Message)
		if message == "" {
			message = "Codex 返回错误"
		}
		return []Event{{Kind: EventError, Error: message}}
	}
	return nil
}

func (a *codexAdapter) FinalText() string      { return a.final }
func (a *codexAdapter) FinalMessageID() string { return a.messageID }

func codexToolStatus(status string) string {
	switch status {
	case "failed":
		return "failed"
	case "completed", "success":
		return "completed"
	default:
		return "running"
	}
}

// codexToolEvent 把 codex 的一个 item 归一化成工具调用或工具结果。
func codexToolEvent(item codexItem, update bool, status string) Event {
	kind := EventToolCall
	if update {
		kind = EventToolCallUpdate
	}
	event := Event{Kind: kind, ToolCallID: item.ID, ToolKind: item.Type, ToolStatus: status}
	switch item.Type {
	case "command_execution":
		event.ToolTitle = item.Command
		if update {
			output := map[string]any{"command": item.Command, "output": item.AggregatedOutput}
			if item.ExitCode != nil {
				output["exitCode"] = *item.ExitCode
			}
			event.ToolOutput = output
		} else {
			event.ToolInput = map[string]any{"command": item.Command}
		}
	case "file_change":
		event.ToolTitle = "file_change"
		if len(item.Changes) > 0 {
			if update {
				event.ToolOutput = rawJSONValue(item.Changes)
			} else {
				event.ToolInput = rawJSONValue(item.Changes)
			}
		}
	case "mcp_tool_call":
		event.ToolTitle = strings.TrimPrefix(item.Server+"/"+item.Tool, "/")
		if update {
			if len(item.Result) > 0 {
				event.ToolOutput = rawJSONValue(item.Result)
			}
		} else if len(item.Arguments) > 0 {
			event.ToolInput = rawJSONValue(item.Arguments)
		}
	case "web_search":
		event.ToolTitle = item.Query
		if !update && item.Query != "" {
			event.ToolInput = map[string]any{"query": item.Query}
		}
	}
	if event.ToolTitle == "" {
		event.ToolTitle = item.Type
	}
	return event
}

// ---------------------------------------------------------------------------
// opencode — `opencode run --format json`
//
// tool_use 是唯一一次工具上报，state.status 已经是终态；step_finish 携带的是
// 会话累计用量，所以只在最后一步采集，避免逐轮累加翻倍。
// ---------------------------------------------------------------------------

type openCodeAdapter struct {
	final     string
	messageID string
}

type openCodeWireEvent struct {
	Type string `json:"type"`
	Part struct {
		ID     string `json:"id"`
		Type   string `json:"type"`
		Text   string `json:"text"`
		Tool   string `json:"tool"`
		CallID string `json:"callID"`
		Reason string `json:"reason"`
		State  struct {
			Status string          `json:"status"`
			Input  json.RawMessage `json:"input"`
			Output string          `json:"output"`
			Title  string          `json:"title"`
		} `json:"state"`
		Tokens struct {
			Input     int64 `json:"input"`
			Output    int64 `json:"output"`
			Reasoning int64 `json:"reasoning"`
			Total     int64 `json:"total"`
			Cache     struct {
				Read  int64 `json:"read"`
				Write int64 `json:"write"`
			} `json:"cache"`
		} `json:"tokens"`
	} `json:"part"`
	Error struct {
		Message string `json:"message"`
	} `json:"error"`
	Message string `json:"message"`
}

func (a *openCodeAdapter) Handle(line []byte) []Event {
	var wire openCodeWireEvent
	if err := json.Unmarshal(line, &wire); err != nil {
		return nil
	}
	switch wire.Type {
	case "text":
		if strings.TrimSpace(wire.Part.Text) == "" {
			return nil
		}
		a.final = wire.Part.Text
		a.messageID = wire.Part.ID
		return []Event{{Kind: EventMessageChunk, MessageID: wire.Part.ID, Text: wire.Part.Text}}
	case "tool_use":
		state := wire.Part.State
		title := state.Title
		if title == "" {
			title = wire.Part.Tool
		}
		return []Event{
			{
				Kind:       EventToolCall,
				ToolCallID: wire.Part.CallID,
				ToolKind:   wire.Part.Tool,
				ToolTitle:  title,
				ToolStatus: "running",
				ToolInput:  rawJSONValue(state.Input),
			},
			{
				Kind:       EventToolCallUpdate,
				ToolCallID: wire.Part.CallID,
				ToolKind:   wire.Part.Tool,
				ToolTitle:  title,
				ToolStatus: openCodeToolStatus(state.Status),
				ToolOutput: state.Output,
			},
		}
	case "step_finish":
		// reason == "tool-calls" 表示还有下一步，此时不结算也不上报用量。
		if wire.Part.Reason == "tool-calls" {
			return nil
		}
		tokens := wire.Part.Tokens
		used := tokens.Total
		if used == 0 {
			used = tokens.Input + tokens.Output
		}
		events := []Event{{Kind: EventUsage, Usage: &Usage{
			Used:            used,
			InputTokens:     tokens.Input,
			OutputTokens:    tokens.Output,
			ReasoningTokens: tokens.Reasoning,
			CacheReadTokens: tokens.Cache.Read,
		}}}
		if strings.TrimSpace(a.final) != "" {
			events = append(events, Event{Kind: EventMessageFinal, MessageID: a.messageID, Text: a.final})
		}
		return events
	case "error":
		message := strings.TrimSpace(wire.Error.Message)
		if message == "" {
			message = strings.TrimSpace(wire.Message)
		}
		if message == "" {
			message = "opencode 返回错误"
		}
		return []Event{{Kind: EventError, Error: message}}
	}
	return nil
}

func (a *openCodeAdapter) FinalText() string      { return a.final }
func (a *openCodeAdapter) FinalMessageID() string { return a.messageID }

func openCodeToolStatus(status string) string {
	switch status {
	case "completed":
		return "completed"
	case "error", "failed":
		return "failed"
	default:
		return "running"
	}
}
