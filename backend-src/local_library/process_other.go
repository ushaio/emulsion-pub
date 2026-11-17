//go:build !windows

package local_library

import (
	"os"
	"os/exec"
	"syscall"
	"time"
)

func configureHiddenProcess(_ *exec.Cmd) {}

func processMatchesLock(process *os.Process, _ time.Time) bool {
	return process.Signal(syscall.Signal(0)) == nil
}
