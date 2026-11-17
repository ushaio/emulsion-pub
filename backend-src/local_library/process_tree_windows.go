//go:build windows

package local_library

import (
	"os/exec"
	"strconv"
	"syscall"
)

// configureInferenceProcess 让人脸插件进程能被整棵进程树终止。
// Node 自身不派生常驻子进程，但只 Kill 直接子进程会留下孤儿的风险不值得赌：
// Windows 上照 services/agent_runtime/process_windows.go 用 taskkill /T /F。
func configureInferenceProcess(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	command.Cancel = func() error {
		if command.Process == nil {
			return nil
		}
		kill := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(command.Process.Pid))
		kill.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		if err := kill.Run(); err != nil {
			return command.Process.Kill()
		}
		return nil
	}
}
