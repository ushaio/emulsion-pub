//go:build !windows

package agent_extensions

import "os/exec"

func configureHiddenProcess(_ *exec.Cmd) {}
