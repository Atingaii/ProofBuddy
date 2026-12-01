package bridge

import "golang.org/x/sys/unix"

// NOTE_EXIT observes the child without reaping it, keeping the PID reserved
// until process-group cleanup completes.
func waitManagedProcessExit(pid int) bool {
	queue, err := unix.Kqueue()
	if err != nil {
		return false
	}
	defer unix.Close(queue)
	change := []unix.Kevent_t{{
		Ident: uint64(pid), Filter: unix.EVFILT_PROC, Flags: unix.EV_ADD | unix.EV_ONESHOT, Fflags: unix.NOTE_EXIT,
	}}
	for {
		_, err = unix.Kevent(queue, change, nil, nil)
		if err != unix.EINTR {
			break
		}
	}
	if err != nil {
		// Registration may lose the race with exit. Only this caller reaps
		// the child, so its PID remains reserved.
		return err == unix.ESRCH
	}
	events := make([]unix.Kevent_t, 1)
	for {
		n, err := unix.Kevent(queue, nil, events, nil)
		if err != unix.EINTR {
			return err == nil && n == 1 && events[0].Fflags&unix.NOTE_EXIT != 0
		}
	}
}
