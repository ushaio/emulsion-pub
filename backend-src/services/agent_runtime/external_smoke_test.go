package agent_runtime

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestExternalRuntimeSmoke 用本机真实安装的 CLI 跑一轮完整轮次。
//
// 默认跳过，需要显式打开：
//
//	MO_GALLERY_EXTERNAL_SMOKE=1 go test ./services/agent_runtime -run ExternalRuntimeSmoke -v -timeout 20m
//
// fixture 单测证明不了本机 CLI 的真实事件形状、权限 flag 是否被接受、以及进程
// 是否真能被拉起来；这个用例补上那一段，因此它必须保持可选（依赖网络、凭据与
// 用户机器上的安装状态）。
func TestExternalRuntimeSmoke(t *testing.T) {
	if os.Getenv("MO_GALLERY_EXTERNAL_SMOKE") != "1" {
		t.Skip("set MO_GALLERY_EXTERNAL_SMOKE=1 to run one real turn per locally installed CLI agent")
	}
	probeContext, probeCancel := context.WithTimeout(context.Background(), time.Minute)
	candidates := DetectExternalAgents(probeContext)
	probeCancel()

	ran := 0
	for _, candidate := range candidates {
		if !candidate.Available {
			t.Logf("%s: 未检测到可用安装，跳过（%s）", candidate.Kind, candidate.Detail)
			continue
		}
		ran++
		t.Run(candidate.Kind, func(t *testing.T) {
			runExternalSmokeTurn(t, candidate)
		})
	}
	if ran == 0 {
		t.Skip("no external CLI agent detected on this machine")
	}
}

// runExternalSmokeTurn 在工作目录里要一个真实文件写入，这样既能验证启动与结算，
// 又能验证工具事件带上了 CLI 原生的 ToolCallID。
func runExternalSmokeTurn(t *testing.T, candidate ExternalAgentCandidate) {
	t.Helper()
	workspace := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	options := ExternalOptions{
		Kind:           candidate.Kind,
		Executable:     candidate.Executable,
		ExecutableArgs: candidate.ExecutableArgs,
		WorkspaceRoot:  workspace,
		PermissionMode: PermissionWorkspaceWrite,
	}
	runtime := NewExternalRuntime(options)
	if err := runtime.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer runtime.Close()

	sessionID, err := runtime.NewSession(ctx, SessionOptions{
		WorkspaceRoot:  workspace,
		PermissionMode: PermissionWorkspaceWrite,
	})
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}

	const task = "Create a file named smoke.txt in the working directory containing exactly the text ok, then reply with one short sentence confirming you did it."
	events, err := runtime.Prompt(ctx, sessionID, task)
	if err != nil {
		t.Fatalf("Prompt: %v", err)
	}

	counts := map[EventKind]int{}
	var finalText string
	var toolTitles []string
	var failure string
	for event := range events {
		counts[event.Kind]++
		switch event.Kind {
		case EventMessageChunk:
			finalText += event.Text
		case EventMessageFinal:
			finalText = event.Text
		case EventThoughtChunk:
			// 只统计；非 JSON 噪声行也会降级到这里。
		case EventToolCall, EventToolCallUpdate:
			if event.ToolCallID == "" {
				t.Errorf("工具事件缺少 ToolCallID: %+v", event)
			}
			if event.ToolTitle != "" {
				toolTitles = append(toolTitles, event.ToolTitle)
			}
		case EventError:
			failure = event.Error
		}
	}

	t.Logf("事件统计: %v", counts)
	t.Logf("工具调用: %v", toolTitles)
	if failure != "" {
		t.Fatalf("轮次以错误结束: %s", failure)
	}
	if counts[EventStop] == 0 {
		t.Fatalf("轮次没有以 stop 结束: %v", counts)
	}
	if strings.TrimSpace(finalText) == "" {
		t.Fatalf("没有拿到最终文本: %v", counts)
	}
	t.Logf("最终文本: %s", truncateForLog(finalText, 240))
	if counts[EventToolCall] == 0 {
		t.Errorf("本轮没有工具调用事件；模型应至少写一次文件")
	}
	// 工作目录是真问题：子进程 cwd 必须是这一轮按场景选定的工作目录，写出的文件
	// 必须落在这里，而不是测试进程自己的 cwd（那是 cwd 没传到子进程的表现）。
	entries, err := os.ReadDir(workspace)
	if err != nil {
		t.Fatalf("读取工作目录 %s: %v", workspace, err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	t.Logf("工作目录 %s 内容: %v", workspace, names)
	content, err := os.ReadFile(filepath.Join(workspace, "smoke.txt"))
	if err != nil {
		t.Errorf("smoke.txt 没有落在配置的工作目录里: %v", err)
	} else if strings.TrimSpace(string(content)) != "ok" {
		t.Errorf("smoke.txt 内容 = %q, want %q", content, "ok")
	}
}

func truncateForLog(value string, limit int) string {
	value = strings.Join(strings.Fields(value), " ")
	if len(value) <= limit {
		return value
	}
	return value[:limit] + "…"
}
