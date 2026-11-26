package agent

// supervisor 的端到端测试：用真实 node 拉起 testdata 里的假服务，验证端口分配、token
// 注入、探活复用、启动失败诊断与退出回收。它不依赖仓库里装好的 runtime，只依赖 node
// 可执行文件，所以 CI 上有 node 就会跑。
import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	agent_runtime "mo-gallery-desktop/services/agent_runtime"
)

// mastraFakeServerRoot 造一个「装好了」的运行时目录，入口文件就是假服务的源码。
// 假服务放在本包的 testdata 下：go:embed 与 import 都进不了别人的 testdata 目录。
func mastraFakeServerRoot(t *testing.T) string {
	t.Helper()
	source, err := os.ReadFile(filepath.Join("testdata", "mastra-fake", "server.mjs"))
	if err != nil {
		t.Fatalf("读取假服务源码: %v", err)
	}
	root := t.TempDir()
	entry := filepath.Join(root, agent_runtime.MastraRuntimeEntryFile)
	if err := os.MkdirAll(filepath.Dir(entry), 0o700); err != nil {
		t.Fatalf("创建入口目录: %v", err)
	}
	if err := os.WriteFile(entry, source, 0o600); err != nil {
		t.Fatalf("写入假服务: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(root, agent_runtime.MastraRuntimeModulesDir), 0o700); err != nil {
		t.Fatalf("创建假依赖树: %v", err)
	}
	return root
}

func requireNode(t *testing.T) string {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("未安装 node，跳过 Mastra supervisor 端到端测试")
	}
	return node
}

// TestMastraServerSpawnsAndServesTurn 覆盖 happy path：拉起 → 探活 → 跑一轮 → 复用同一
// 地址 → 退出回收。
func TestMastraServerSpawnsAndServesTurn(t *testing.T) {
	node := requireNode(t)
	root := mastraFakeServerRoot(t)
	dump := filepath.Join(t.TempDir(), "request.json")
	t.Setenv("MASTRA_FAKE_MODE", "events")
	t.Setenv("MASTRA_FAKE_DUMP", dump)

	server := NewMastraServer(root, node, t.Logf)
	t.Cleanup(server.Stop)

	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	endpoint, err := server.Endpoint(ctx)
	if err != nil {
		t.Fatalf("Endpoint: %v", err)
	}
	if !strings.HasPrefix(endpoint.BaseURL, "http://127.0.0.1:") || len(endpoint.Token) < 16 {
		t.Fatalf("连接信息 = %#v", endpoint)
	}
	// 第二次必须复用同一个进程：常驻的意义就在这里。
	again, err := server.Endpoint(ctx)
	if err != nil {
		t.Fatalf("第二次 Endpoint: %v", err)
	}
	if again != endpoint {
		t.Fatalf("第二次连接信息 = %#v，want %#v", again, endpoint)
	}

	backend := agent_runtime.NewMastraRuntime(endpoint, agent_runtime.MastraOptions{
		BaseURL: "http://127.0.0.1:1/v1",
		Model:   "mo-gallery:gpt-test",
	})
	if err := backend.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	session, err := backend.NewSession(ctx, agent_runtime.SessionOptions{})
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	events, err := backend.Prompt(ctx, session, "跑一轮完整对话")
	if err != nil {
		t.Fatalf("Prompt: %v", err)
	}
	var kinds []string
	deadline := time.After(30 * time.Second)
loop:
	for {
		select {
		case event, ok := <-events:
			if !ok {
				break loop
			}
			kinds = append(kinds, string(event.Kind))
		case <-deadline:
			t.Fatalf("事件流没有结束，已收到 %v", kinds)
		}
	}
	if len(kinds) == 0 || kinds[len(kinds)-1] != string(agent_runtime.EventStop) {
		t.Fatalf("末条事件 = %v，want stop", kinds)
	}

	raw, err := os.ReadFile(dump)
	if err != nil {
		t.Fatalf("读取 RunRequest: %v", err)
	}
	if !strings.Contains(string(raw), "跑一轮完整对话") {
		t.Fatalf("RunRequest 未包含任务文本: %s", raw)
	}
}

// TestMastraServerReportsStartupFailure 验证「进程起来了但立刻退出」会带出 stderr 末尾，
// 而不是让用户对着「服务未就绪」猜。
func TestMastraServerReportsStartupFailure(t *testing.T) {
	node := requireNode(t)
	root := mastraFakeServerRoot(t)
	t.Setenv("MASTRA_FAKE_MODE", "exit1")

	server := NewMastraServer(root, node, t.Logf)
	t.Cleanup(server.Stop)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, err := server.Endpoint(ctx)
	if err == nil {
		t.Fatal("进程立即退出时 Endpoint 应该失败")
	}
	if !strings.Contains(err.Error(), "退出") && !strings.Contains(err.Error(), "未就绪") {
		t.Fatalf("错误 = %v，want 含启动失败原因", err)
	}
	if !strings.Contains(err.Error(), "故意退出") {
		t.Fatalf("错误应带上 stderr 诊断，实际 = %v", err)
	}
}

// TestMastraServerRequiresRuntimeMarkers 验证缺入口 / 缺依赖树的中文错误。
func TestMastraServerRequiresRuntimeMarkers(t *testing.T) {
	node := requireNode(t)
	empty := t.TempDir()
	server := NewMastraServer(empty, node, t.Logf)
	t.Cleanup(server.Stop)
	if _, err := server.Endpoint(context.Background()); err == nil || !strings.Contains(err.Error(), "未安装") {
		t.Fatalf("缺入口时错误 = %v", err)
	}

	root := t.TempDir()
	entry := filepath.Join(root, agent_runtime.MastraRuntimeEntryFile)
	if err := os.MkdirAll(filepath.Dir(entry), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entry, []byte("// fake\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	server2 := NewMastraServer(root, node, t.Logf)
	t.Cleanup(server2.Stop)
	if _, err := server2.Endpoint(context.Background()); err == nil || !strings.Contains(err.Error(), "node_modules") {
		t.Fatalf("缺依赖树时错误 = %v", err)
	}
}

// TestMastraServerNilLogger 守的是生产路径：AgentRuntimeService 传 nil 日志函数，
// 服务拉起来走到「service ready」那一行时空指针 panic，整条连接被 net/http 掐断，
// 界面第一次点重试只会看到 network error，第二次因为进程已在跑才成功。
func TestMastraServerNilLogger(t *testing.T) {
	node := requireNode(t)
	root := mastraFakeServerRoot(t)
	t.Setenv("MASTRA_FAKE_MODE", "events")

	server := NewMastraServer(root, node, nil)
	t.Cleanup(server.Stop)
	if server.logf == nil {
		t.Fatal("nil 日志函数没有被补成空实现")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	endpoint, err := server.Endpoint(ctx)
	if err != nil {
		t.Fatalf("nil 日志函数不该影响启动: %v", err)
	}
	if endpoint.BaseURL == "" || endpoint.Token == "" {
		t.Fatalf("endpoint = %+v，want 可用地址与令牌", endpoint)
	}
}
