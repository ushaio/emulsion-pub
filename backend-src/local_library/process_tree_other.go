//go:build !windows

package local_library

import (
	"os/exec"
	"syscall"
)

// configureInferenceProcess 让人脸插件进程能被整棵进程树终止：
// 独立进程组 + 杀整组，等价 services/agent_runtime/process_unix.go 的做法。
func configureInferenceProcess(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	command.Cancel = func() error {
		if command.Process == nil {
			return nil
		}
		return syscall.Kill(-command.Process.Pid, syscall.SIGKILL)
	}
}
