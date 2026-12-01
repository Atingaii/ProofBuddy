package protocol

import "regexp"

var nativeCLIIdentityPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

func ValidNativeCLIIdentity(id string) bool {
	return nativeCLIIdentityPattern.MatchString(id)
}
