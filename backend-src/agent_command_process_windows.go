//go:build windows

package main

import (
	"os/exec"
	"strconv"
	"syscall"
)

// Windows 上给子进程加 HideWindow，避免每次执行命令都闪一下控制台窗口。
func agentCommandSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{HideWindow: true}
}

// killAgentCommandTree 连同子进程一起结束（cmd /c 或 bash -c 都会派生进程，
// 只杀 shell 会留下孤儿）。taskkill 失败时退回单进程 Kill。
func killAgentCommandTree(command *exec.Cmd) error {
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
