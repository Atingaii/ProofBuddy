package bridge

import (
	"syscall"

	"golang.org/x/sys/unix"
)

func managedCommandSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{
		Setpgid:   true,
		Pdeathsig: syscall.SIGKILL,
	}
}

// waitManagedProcessExit observes exit while reserving the child PID for the
// caller's process-group cleanup. The caller reaps with cmd.Wait afterward.
func waitManagedProcessExit(pid int) bool {
	var status unix.Siginfo
	for {
		err := unix.Waitid(unix.P_PID, pid, &status, unix.WEXITED|unix.WNOWAIT, nil)
		if err != unix.EINTR {
			return err == nil
		}
	}
}
