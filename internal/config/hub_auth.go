package config

import (
	"errors"
	"net"
	"strings"
)

const developmentJWTSecret = "dev-only-change-me-32-byte-minimum-secret"

// ValidateHubJWTSecret checks the configuration before the Hub opens its database.
func (c *Config) ValidateHubJWTSecret() error {
	secret := strings.TrimSpace(c.Auth.JWTSecret)
	if len(secret) < 32 {
		return errors.New("auth.jwt_secret must be at least 32 bytes")
	}
	switch secret {
	case "replace-with-a-private-random-secret-at-least-32-bytes",
		"replace-with-openssl-rand-hex-32",
		"portable-placeholder-change-at-startup":
		return errors.New("auth.jwt_secret must be replaced with a private signing secret")
	case developmentJWTSecret:
		host := strings.Trim(strings.TrimSpace(c.Gateway.Host), "[]")
		if ip := net.ParseIP(host); c.App.Env != "dev" || ip == nil || !ip.IsLoopback() {
			return errors.New("auth.jwt_secret must be private outside a loopback dev Hub")
		}
	}
	return nil
}
