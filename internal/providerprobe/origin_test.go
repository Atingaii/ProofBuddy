package providerprobe

import "testing"

func TestProviderOriginAllowsPathChangesOnly(t *testing.T) {
	t.Parallel()
	const provider = "https://provider.example/v1"
	for _, tc := range []struct {
		raw  string
		want bool
	}{
		{raw: "https://PROVIDER.example:443/models", want: true},
		{raw: "https://provider.example:8443/v1"},
		{raw: "http://provider.example/v1"},
		{raw: "https://other.example/v1"},
		{raw: "https://user@provider.example/v1"},
		{raw: "/models"},
	} {
		if got := SameOrigin(provider, tc.raw); got != tc.want {
			t.Errorf("SameOrigin(%q) = %t, want %t", tc.raw, got, tc.want)
		}
	}
}
