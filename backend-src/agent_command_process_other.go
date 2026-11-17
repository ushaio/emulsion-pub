//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

// 非 Windows 平台没有需要额外设置的进程属性。
func agentCommandSysProcAttr() *syscall.SysProcAttr {
	return nil
}

// killAgentCommandTree 结束 shell 进程（shell 被终止后，其子进程通常随之收到
// 信号；这里保持与 Windows 侧相同的语义：超时即终止整条命令）。
func killAgentCommandTree(command *exec.Cmd) error {
	if command.Process == nil {
		return nil
	}
	return command.Process.Kill()
}
