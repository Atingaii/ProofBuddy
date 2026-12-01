//go:build !linux && !darwin

package bridge

func waitManagedProcessExit(int) bool {
	return false
}
