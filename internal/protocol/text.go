package protocol

import "unicode/utf8"

// ClipUTF8 keeps a contiguous prefix within the byte limit.
func ClipUTF8(text string, limit int) string {
	if limit <= 0 {
		return ""
	}
	if len(text) <= limit {
		return text
	}
	for limit > 0 && !utf8.RuneStart(text[limit]) {
		limit--
	}
	return text[:limit]
}
