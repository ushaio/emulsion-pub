package agent_runtime

import (
	"reflect"
	"testing"
)

func TestExternalArgvPresets(t *testing.T) {
	cases := []struct {
		name    string
		options ExternalOptions
		want    []string
	}{
		{
			name: "claude workspace-write with model",
			options: ExternalOptions{
				Kind: ExternalKindClaudeCode, Executable: `C:\tools\claude.exe`,
				Model: "claude-sonnet-4-5", PermissionMode: PermissionWorkspaceWrite,
			},
			want: []string{`C:\tools\claude.exe`, "-p", "--output-format", "stream-json", "--verbose",
				"--model=claude-sonnet-4-5", "--permission-mode", "acceptEdits"},
		},
		{
			name: "claude read-only maps to plan",
			options: ExternalOptions{
				Kind: ExternalKindClaudeCode, Executable: `C:\tools\claude.exe`,
				PermissionMode: PermissionReadOnly,
			},
			want: []string{`C:\tools\claude.exe`, "-p", "--output-format", "stream-json", "--verbose",
				"--permission-mode", "plan"},
		},
		{
			name: "claude danger maps to bypassPermissions",
			options: ExternalOptions{
				Kind: ExternalKindClaudeCode, Executable: `C:\tools\claude.exe`,
				PermissionMode: PermissionDangerFullAccess,
			},
			want: []string{`C:\tools\claude.exe`, "-p", "--output-format", "stream-json", "--verbose",
				"--permission-mode", "bypassPermissions"},
		},
		{
			name: "codex through node script with model",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\node\node.exe`,
				ExecutableArgs: []string{`C:\node\codex.js`},
				Model:          "gpt-5-codex", PermissionMode: PermissionWorkspaceWrite,
			},
			want: []string{`C:\node\node.exe`, `C:\node\codex.js`, "exec", "--json", "--skip-git-repo-check",
				"-m", "gpt-5-codex", "-s", "workspace-write", "-"},
		},
		{
			name: "codex read-only",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
				PermissionMode: PermissionReadOnly,
			},
			want: []string{`C:\tools\codex.exe`, "exec", "--json", "--skip-git-repo-check", "-s", "read-only", "-"},
		},
		{
			name: "codex danger skips the sandbox",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
				PermissionMode: PermissionDangerFullAccess,
			},
			want: []string{`C:\tools\codex.exe`, "exec", "--json", "--skip-git-repo-check",
				"--dangerously-bypass-approvals-and-sandbox", "-"},
		},
		{
			name: "opencode workspace-write stays without --auto",
			options: ExternalOptions{
				Kind: ExternalKindOpenCode, Executable: `C:\tools\opencode.exe`,
				Model: "anthropic/claude-sonnet-4-5", PermissionMode: PermissionWorkspaceWrite,
			},
			want: []string{`C:\tools\opencode.exe`, "run", "--format", "json",
				"-m", "anthropic/claude-sonnet-4-5"},
		},
		{
			name: "opencode danger adds --auto",
			options: ExternalOptions{
				Kind: ExternalKindOpenCode, Executable: `C:\tools\opencode.exe`,
				PermissionMode: PermissionDangerFullAccess,
			},
			want: []string{`C:\tools\opencode.exe`, "run", "--format", "json", "--auto"},
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := externalArgv(testCase.options)
			if err != nil {
				t.Fatalf("externalArgv returned error: %v", err)
			}
			if !reflect.DeepEqual(got, testCase.want) {
				t.Fatalf("argv mismatch\n got: %#v\nwant: %#v", got, testCase.want)
			}
		})
	}
}

// 思考强度的 argv 契约：三预设各取一档，外加「带图时 sentinel 仍然不出现」。
// 空串与非法取值见下一个用例——它们必须不留痕迹。
func TestExternalArgvReasoningEffort(t *testing.T) {
	cases := []struct {
		name    string
		options ExternalOptions
		want    []string
	}{
		{
			name: "claude high",
			options: ExternalOptions{
				Kind: ExternalKindClaudeCode, Executable: `C:\tools\claude.exe`,
				Model: "claude-sonnet-4-5", PermissionMode: PermissionWorkspaceWrite,
				ReasoningEffort: "high",
			},
			want: []string{`C:\tools\claude.exe`, "-p", "--output-format", "stream-json", "--verbose",
				"--model=claude-sonnet-4-5", "--effort", "high", "--permission-mode", "acceptEdits"},
		},
		{
			name: "codex medium",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
				PermissionMode: PermissionWorkspaceWrite, ReasoningEffort: "medium",
			},
			want: []string{`C:\tools\codex.exe`, "exec", "--json", "--skip-git-repo-check",
				"-c", "model_reasoning_effort=medium", "-s", "workspace-write", "-"},
		},
		{
			name: "opencode low",
			options: ExternalOptions{
				Kind: ExternalKindOpenCode, Executable: `C:\tools\opencode.exe`,
				ReasoningEffort: "low",
			},
			want: []string{`C:\tools\opencode.exe`, "run", "--format", "json", "--variant", "low"},
		},
		{
			name: "codex with images keeps the sentinel out",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
				PermissionMode: PermissionWorkspaceWrite, ReasoningEffort: "high",
				WorkspaceRoot: `C:\work\articles`,
				ImageFiles:    []string{`C:\work\articles\.emulsion-agent\input\ip-1.jpg`},
			},
			want: []string{`C:\tools\codex.exe`, "exec", "--json", "--skip-git-repo-check",
				"-c", "model_reasoning_effort=high", "-s", "workspace-write",
				"-i", `C:\work\articles\.emulsion-agent\input\ip-1.jpg`},
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := externalArgv(testCase.options)
			if err != nil {
				t.Fatalf("externalArgv returned error: %v", err)
			}
			if !reflect.DeepEqual(got, testCase.want) {
				t.Fatalf("argv mismatch\n got: %#v\nwant: %#v", got, testCase.want)
			}
		})
	}
}

// 只有 low/medium/high 能进 argv。上游送来别的取值（含大小写变体与注入尝试）时按
// 「不指定」处理，argv 与不带这个字段时逐字符一致。
func TestExternalArgvReasoningEffortRejectsUnknownLevels(t *testing.T) {
	base := ExternalOptions{
		Kind: ExternalKindClaudeCode, Executable: `C:\tools\claude.exe`,
		PermissionMode: PermissionWorkspaceWrite,
	}
	want, err := externalArgv(base)
	if err != nil {
		t.Fatalf("externalArgv returned error: %v", err)
	}
	for _, value := range []string{"", "   ", "HIGHEST", "xhigh", "max", "medium; rm -rf /"} {
		options := base
		options.ReasoningEffort = value
		got, err := externalArgv(options)
		if err != nil {
			t.Fatalf("externalArgv(%q) returned error: %v", value, err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("ReasoningEffort %q changed argv\n got: %#v\nwant: %#v", value, got, want)
		}
	}
}

// 图片输入的 argv 契约：三预设 × {无图, 单图, 多图}。无图时返回的 slice 必须与
// 上面 TestExternalArgvPresets 的断言逐字符一致——这是 R 里「不带图的一轮 argv
// 一个字符都不变」的回归锁。
//
// codex 的 sentinel 是条件性的：`-` 只在无图时出现（见 externalArgv 的注释——
// `-i` 会把结尾的 `-` 当成一张真图片，导致每轮多一个坏附件）；带图时省略，
// codex 照样从 stdin 读 prompt。
func TestExternalArgvImageFlags(t *testing.T) {
	workspace := `C:\work\articles`
	one := []string{`C:\work\articles\.emulsion-agent\input\ip-1.jpg`}
	two := []string{
		`C:\work\articles\.emulsion-agent\input\ip-1.jpg`,
		`C:\work\articles\.emulsion-agent\input\ip-2.webp`,
	}
	cases := []struct {
		name    string
		options ExternalOptions
		want    []string
	}{
		{
			name: "codex without images is unchanged",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
				WorkspaceRoot: workspace, PermissionMode: PermissionWorkspaceWrite,
			},
			want: []string{`C:\tools\codex.exe`, "exec", "--json", "--skip-git-repo-check", "-s", "workspace-write", "-"},
		},
		{
			name: "codex single image drops the stdin sentinel",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
				WorkspaceRoot: workspace, PermissionMode: PermissionWorkspaceWrite, ImageFiles: one,
			},
			want: []string{`C:\tools\codex.exe`, "exec", "--json", "--skip-git-repo-check", "-s", "workspace-write",
				"-i", one[0]},
		},
		{
			name: "codex multiple images repeat the single-value flag without the sentinel",
			options: ExternalOptions{
				Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
				WorkspaceRoot: workspace, Model: "gpt-5-codex", PermissionMode: PermissionWorkspaceWrite, ImageFiles: two,
			},
			want: []string{`C:\tools\codex.exe`, "exec", "--json", "--skip-git-repo-check", "-m", "gpt-5-codex",
				"-s", "workspace-write", "-i", two[0], "-i", two[1]},
		},
		{
			name: "opencode single image uses -f after --auto",
			options: ExternalOptions{
				Kind: ExternalKindOpenCode, Executable: `C:\tools\opencode.exe`,
				WorkspaceRoot: workspace, PermissionMode: PermissionDangerFullAccess, ImageFiles: one,
			},
			want: []string{`C:\tools\opencode.exe`, "run", "--format", "json", "--auto", "-f", one[0]},
		},
		{
			name: "opencode multiple images repeat the single-value flag",
			options: ExternalOptions{
				Kind: ExternalKindOpenCode, Executable: `C:\tools\opencode.exe`,
				WorkspaceRoot: workspace, PermissionMode: PermissionWorkspaceWrite, ImageFiles: two,
			},
			want: []string{`C:\tools\opencode.exe`, "run", "--format", "json", "-f", two[0], "-f", two[1]},
		},
		{
			name: "claude-code never gets an image flag",
			options: ExternalOptions{
				Kind: ExternalKindClaudeCode, Executable: `C:\tools\claude.exe`,
				WorkspaceRoot: workspace, PermissionMode: PermissionWorkspaceWrite, ImageFiles: two,
			},
			want: []string{`C:\tools\claude.exe`, "-p", "--output-format", "stream-json", "--verbose",
				"--permission-mode", "acceptEdits"},
		},
		{
			name: "claude-code without images is unchanged",
			options: ExternalOptions{
				Kind: ExternalKindClaudeCode, Executable: `C:\tools\claude.exe`,
				WorkspaceRoot: workspace, PermissionMode: PermissionWorkspaceWrite,
			},
			want: []string{`C:\tools\claude.exe`, "-p", "--output-format", "stream-json", "--verbose",
				"--permission-mode", "acceptEdits"},
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := externalArgv(testCase.options)
			if err != nil {
				t.Fatalf("externalArgv returned error: %v", err)
			}
			if !reflect.DeepEqual(got, testCase.want) {
				t.Fatalf("argv mismatch\n got: %#v\nwant: %#v", got, testCase.want)
			}
		})
	}
}

// 图片路径必须落在本轮工作目录内：写进 argv 的路径要真的在 CLI 的沙箱里，
// 否则失败关闭，绝不静默传一个读不到的路径。
func TestExternalArgvRejectsImagesOutsideTheWorkspace(t *testing.T) {
	cases := map[string]ExternalOptions{
		"relative image path": {
			Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`, WorkspaceRoot: `C:\work\articles`,
			ImageFiles: []string{`ip-1.jpg`},
		},
		"image in a sibling directory": {
			Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`, WorkspaceRoot: `C:\work\articles`,
			ImageFiles: []string{`C:\work\photos\ip-1.jpg`},
		},
		"image escaping through ..": {
			Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`, WorkspaceRoot: `C:\work\articles`,
			ImageFiles: []string{`C:\work\articles\..\ip-1.jpg`},
		},
		"images without a workspace": {
			Kind: ExternalKindCodex, Executable: `C:\tools\codex.exe`,
			ImageFiles: []string{`C:\work\articles\ip-1.jpg`},
		},
	}
	for name, options := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := externalArgv(options); err == nil {
				t.Fatalf("expected externalArgv to reject %s", name)
			}
		})
	}
}

func TestExternalArgvRejectsUnlaunchableTargets(t *testing.T) {
	cases := map[string]ExternalOptions{
		"empty executable":  {Kind: ExternalKindClaudeCode},
		"relative path":     {Kind: ExternalKindClaudeCode, Executable: `claude.exe`},
		"cmd shim":          {Kind: ExternalKindClaudeCode, Executable: `C:\Users\a\AppData\Roaming\npm\claude.cmd`},
		"powershell script": {Kind: ExternalKindClaudeCode, Executable: `C:\Users\a\claude.ps1`},
		"unknown preset":    {Kind: "aider", Executable: `C:\tools\aider.exe`},
	}
	for name, options := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := externalArgv(options); err == nil {
				t.Fatalf("expected externalArgv to reject %s", name)
			}
		})
	}
}

// collect 把一个适配器喂进去的原始行翻译成便于断言的扁平结构。
func collect(t *testing.T, adapter externalAdapter, lines ...string) []Event {
	t.Helper()
	var events []Event
	for _, line := range lines {
		events = append(events, adapter.Handle([]byte(line))...)
	}
	return events
}

func TestClaudeAdapter(t *testing.T) {
	adapter := &claudeAdapter{}
	events := collect(t, adapter,
		`{"type":"system","subtype":"init","session_id":"abc"}`,
		`{"type":"assistant","message":{"content":[{"type":"text","text":"checking"}]}}`,
		`{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]}}`,
		`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_1","is_error":false,"content":"a.txt"}]}}`,
		`{"type":"result","subtype":"success","is_error":false,"result":"done","usage":{"input_tokens":11,"output_tokens":3,"cache_read_input_tokens":7}}`,
	)
	want := []Event{
		{Kind: EventMessageChunk, MessageID: "claude-1", Text: "checking"},
		{Kind: EventToolCall, ToolCallID: "toolu_1", ToolTitle: "Bash", ToolKind: "Bash", ToolStatus: "running", ToolInput: map[string]any{"command": "ls"}},
		{Kind: EventToolCallUpdate, ToolCallID: "toolu_1", ToolStatus: "completed", ToolOutput: "a.txt"},
		{Kind: EventUsage, Usage: &Usage{InputTokens: 11, OutputTokens: 3, CacheReadTokens: 7}},
		{Kind: EventMessageFinal, MessageID: "claude-result", Text: "done"},
	}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("claude events mismatch\n got: %#v\nwant: %#v", events, want)
	}
	if adapter.FinalText() != "done" {
		t.Fatalf("FinalText = %q, want %q", adapter.FinalText(), "done")
	}
}

func TestClaudeAdapterErrorResult(t *testing.T) {
	adapter := &claudeAdapter{}
	events := collect(t, adapter, `{"type":"result","subtype":"error_during_execution","is_error":true,"result":"invalid api key"}`)
	want := []Event{{Kind: EventError, Error: "invalid api key"}}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("claude error events mismatch\n got: %#v\nwant: %#v", events, want)
	}
}

func TestCodexAdapter(t *testing.T) {
	adapter := &codexAdapter{}
	events := collect(t, adapter,
		`{"type":"thread.started","thread_id":"t1"}`,
		`{"type":"turn.started"}`,
		`{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"hello"}}`,
		`{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"ls","status":"in_progress"}}`,
		`{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"ls","aggregated_output":"a.txt","exit_code":0,"status":"completed"}}`,
		`{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":9,"reasoning_output_tokens":5}}`,
	)
	want := []Event{
		{Kind: EventMessageChunk, MessageID: "item_0", Text: "hello"},
		{Kind: EventToolCall, ToolCallID: "item_1", ToolTitle: "ls", ToolKind: "command_execution", ToolStatus: "running", ToolInput: map[string]any{"command": "ls"}},
		{Kind: EventToolCallUpdate, ToolCallID: "item_1", ToolTitle: "ls", ToolKind: "command_execution", ToolStatus: "completed", ToolOutput: map[string]any{"command": "ls", "output": "a.txt", "exitCode": 0}},
		{Kind: EventUsage, Usage: &Usage{InputTokens: 100, OutputTokens: 9, ReasoningTokens: 5, CacheReadTokens: 40}},
		{Kind: EventMessageFinal, MessageID: "item_0", Text: "hello"},
	}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("codex events mismatch\n got: %#v\nwant: %#v", events, want)
	}
}

// codex 实测会把 "<key> is ignored" 这类配置告警当作 item 错误重复吐出来，
// 它不影响本轮，绝不能升级成 EventError。
func TestCodexAdapterDowngradesIgnoredKeyWarnings(t *testing.T) {
	adapter := &codexAdapter{}
	events := collect(t, adapter,
		`{"type":"item.completed","item":{"id":"item_0","type":"error","message":"model_provider is ignored"}}`,
		`{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"ok"}}`,
	)
	want := []Event{
		{Kind: EventThoughtChunk, Text: "model_provider is ignored"},
		{Kind: EventMessageChunk, MessageID: "item_1", Text: "ok"},
	}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("codex warning events mismatch\n got: %#v\nwant: %#v", events, want)
	}
}

func TestCodexAdapterTurnFailed(t *testing.T) {
	adapter := &codexAdapter{}
	events := collect(t, adapter, `{"type":"turn.failed","error":{"message":"stream error: 401"}}`)
	want := []Event{{Kind: EventError, Error: "stream error: 401"}}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("codex failed events mismatch\n got: %#v\nwant: %#v", events, want)
	}
}

func TestOpenCodeAdapter(t *testing.T) {
	adapter := &openCodeAdapter{}
	events := collect(t, adapter,
		`{"type":"step_start","part":{"id":"p1","type":"step-start"}}`,
		`{"type":"tool_use","part":{"callID":"call_1","tool":"read","state":{"status":"completed","input":{"filePath":"a.txt"},"output":"hello","title":"Read a.txt"}}}`,
		`{"type":"text","part":{"id":"p2","type":"text","text":"all done"}}`,
		`{"type":"step_finish","part":{"id":"p3","reason":"stop","tokens":{"input":120,"output":8,"reasoning":2,"total":130,"cache":{"read":50,"write":0}}}}`,
	)
	want := []Event{
		{Kind: EventToolCall, ToolCallID: "call_1", ToolTitle: "Read a.txt", ToolKind: "read", ToolStatus: "running", ToolInput: map[string]any{"filePath": "a.txt"}},
		{Kind: EventToolCallUpdate, ToolCallID: "call_1", ToolTitle: "Read a.txt", ToolKind: "read", ToolStatus: "completed", ToolOutput: "hello"},
		{Kind: EventMessageChunk, MessageID: "p2", Text: "all done"},
		{Kind: EventUsage, Usage: &Usage{Used: 130, InputTokens: 120, OutputTokens: 8, ReasoningTokens: 2, CacheReadTokens: 50}},
		{Kind: EventMessageFinal, MessageID: "p2", Text: "all done"},
	}
	if !reflect.DeepEqual(events, want) {
		t.Fatalf("opencode events mismatch\n got: %#v\nwant: %#v", events, want)
	}
}

// step_finish 携带的是会话累计用量。中间步骤（reason == "tool-calls"）必须
// 完全跳过，否则用量会被重复累加。
func TestOpenCodeAdapterSkipsIntermediateSteps(t *testing.T) {
	adapter := &openCodeAdapter{}
	events := collect(t, adapter,
		`{"type":"step_finish","part":{"reason":"tool-calls","tokens":{"input":120,"output":4,"total":124}}}`,
	)
	if len(events) != 0 {
		t.Fatalf("expected no events for an intermediate step, got %#v", events)
	}
}

func TestUnknownAdapterIgnoresEverything(t *testing.T) {
	adapter := newExternalAdapter("aider")
	for _, line := range []string{`{"type":"anything"}`, `not json at all`} {
		if events := adapter.Handle([]byte(line)); len(events) != 0 {
			t.Fatalf("unknown adapter produced %#v for %q", events, line)
		}
	}
}
