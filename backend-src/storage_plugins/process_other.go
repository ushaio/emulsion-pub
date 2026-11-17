//go:build !windows

package storage_plugins

import "os/exec"

func configureHiddenProcess(_ *exec.Cmd) {}
