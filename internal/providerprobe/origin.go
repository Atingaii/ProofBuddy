package providerprobe

import (
	"net"
	"net/url"
	"strings"
)

// SameOrigin compares HTTP origins without treating an endpoint path as authority.
func SameOrigin(left, right string) bool {
	origin := providerOrigin(left)
	return origin != "" && origin == providerOrigin(right)
}

func providerOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil {
		return ""
	}
	port := u.Port()
	switch u.Scheme {
	case "https":
		if port == "" {
			port = "443"
		}
	case "http":
		if port == "" {
			port = "80"
		}
	default:
		return ""
	}
	return u.Scheme + "://" + net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}
