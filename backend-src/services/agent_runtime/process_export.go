package agent_runtime

// 子进程终止语义的对外出口。
//
// 常驻的 Mastra 服务由 services/agent 的 supervisor 拉起，但它必须和外部 CLI
// 用同一套终止逻辑（Windows 上是 taskkill /T，Unix 上是进程组），否则 Windows 上
// 关掉服务会留下一串 MCP 子进程。这里只做一次导出，不复制实现。
import "os/exec"

// ConfigureChildProcess 让 command 及其派生的进程能被一起终止。
func ConfigureChildProcess(command *exec.Cmd) {
	configureChildProcess(command)
}
