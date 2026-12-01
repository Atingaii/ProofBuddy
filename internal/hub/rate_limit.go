package hub

import (
	"container/list"
	"crypto/sha256"
	"net/http"
	"strings"
	"sync"
	"time"
)

const maxRateBuckets = 4096

type rateBucket struct {
	key   [sha256.Size]byte
	count int
	reset time.Time
}

type requestRateLimiter struct {
	mu      sync.Mutex
	entries map[[sha256.Size]byte]*list.Element
	recent  list.List
}

type publicAuthRateLimits struct {
	clients     requestRateLimiter
	users       requestRateLimiter
	clientUsers requestRateLimiter
}

func (s *Server) allowAuthAttempt(r *http.Request, scope, username string, maxAttempts int, window time.Duration) bool {
	ip := authClientIP(r)
	user := strings.ToLower(username)
	switch scope {
	case "login":
		return s.loginRates.clients.take(ip, 10*maxAttempts, window) &&
			s.loginRates.clientUsers.take(ip+"\x00"+user, maxAttempts/2, window) &&
			s.loginRates.users.take(user, maxAttempts, window)
	case "register":
		return s.registerRates.take(ip, user, maxAttempts, window)
	default:
		return s.cliConfigRates.take(scope+"\x00"+ip+"\x00"+user, maxAttempts, window)
	}
}

func (r *publicAuthRateLimits) take(ip, username string, maxAttempts int, window time.Duration) bool {
	return r.clients.take(ip, 10*maxAttempts, window) && r.users.take(username, maxAttempts, window)
}

func (r *requestRateLimiter) take(identity string, maxAttempts int, window time.Duration) bool {
	key := sha256.Sum256([]byte(identity))
	now := time.Now()
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.entries == nil {
		r.entries = make(map[[sha256.Size]byte]*list.Element)
	}
	entry := r.entries[key]
	if entry == nil {
		if len(r.entries) == maxRateBuckets {
			oldest := r.recent.Back()
			delete(r.entries, oldest.Value.(*rateBucket).key)
			r.recent.Remove(oldest)
		}
		entry = r.recent.PushFront(&rateBucket{key: key})
		r.entries[key] = entry
	} else {
		r.recent.MoveToFront(entry)
	}
	bucket := entry.Value.(*rateBucket)
	if !now.Before(bucket.reset) {
		bucket.reset = now.Add(window)
		bucket.count = 0
	}
	if bucket.count >= maxAttempts {
		return false
	}
	bucket.count++
	return true
}
