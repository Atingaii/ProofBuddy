package config

import (
	"strings"
	"testing"
)

func TestHubJWTSecretRequiresPrivateKeyOutsideLoopbackDev(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		env     string
		host    string
		secret  string
		wantErr bool
	}{
		{name: "loopback development", env: "dev", host: "127.0.0.1", secret: developmentJWTSecret},
		{name: "IPv6 loopback development", env: "dev", host: "::1", secret: developmentJWTSecret},
		{name: "public development", env: "dev", host: "0.0.0.0", secret: developmentJWTSecret, wantErr: true},
		{name: "production behind proxy", env: "prod", host: "127.0.0.1", secret: developmentJWTSecret, wantErr: true},
		{name: "documented environment placeholder", env: "prod", host: "127.0.0.1", secret: "replace-with-a-private-random-secret-at-least-32-bytes", wantErr: true},
		{name: "empty key", env: "prod", host: "127.0.0.1", wantErr: true},
		{name: "private key", env: "prod", host: "127.0.0.1", secret: strings.Repeat("test-", 8)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := Default()
			cfg.App.Env, cfg.Gateway.Host, cfg.Auth.JWTSecret = tc.env, tc.host, tc.secret
			if err := cfg.ValidateHubJWTSecret(); (err != nil) != tc.wantErr {
				t.Fatalf("ValidateHubJWTSecret() = %v, want error %t", err, tc.wantErr)
			}
		})
	}
}
