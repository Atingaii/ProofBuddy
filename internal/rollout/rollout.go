// Package rollout evaluates named, user-scoped feature rollout policies.
package rollout

import (
	"hash/fnv"
	"strconv"
	"strings"
)

const (
	FeatureStrictWorkspace            = "strict-workspace"
	FeatureOrchestrationPlanWorkspace = "orchestration-plan-workspace"
	FeatureNativeUserInput            = "native-user-input"
	FeatureOfficialCodexWorkerModels  = "official-codex-worker-models"
	FeatureScheduledKnowledgeReview   = "scheduled-knowledge-review"
)

var registeredFeatures = []string{
	FeatureStrictWorkspace,
	FeatureOrchestrationPlanWorkspace,
	FeatureNativeUserInput,
	FeatureOfficialCodexWorkerModels,
	FeatureScheduledKnowledgeReview,
}

// RegisteredFeatures returns the user-visible capabilities that may be exposed
// to clients. A feature must be registered here before it can appear in
// user.features.
func RegisteredFeatures() []string {
	return append([]string(nil), registeredFeatures...)
}

type Subject struct {
	ID       string
	Username string
	Admin    bool
}

type Evaluator struct {
	policies map[string]policy
}

type policyKind uint8

const (
	rolloutOff policyKind = iota
	rolloutAll
	rolloutAdmin
	rolloutPercent
	rolloutUsers
)

type policy struct {
	kind    policyKind
	percent int
	users   []string
}

func parsePolicy(value string) policy {
	value = strings.TrimSpace(strings.ToLower(value))
	switch value {
	case "all", "on", "enabled":
		return policy{kind: rolloutAll}
	case "admin":
		return policy{kind: rolloutAdmin}
	}
	if raw, ok := strings.CutPrefix(value, "percent:"); ok {
		percent, err := strconv.Atoi(strings.TrimSpace(raw))
		if err == nil && percent > 0 {
			if percent >= 100 {
				return policy{kind: rolloutAll}
			}
			return policy{kind: rolloutPercent, percent: percent}
		}
	}
	if raw, ok := strings.CutPrefix(value, "users:"); ok {
		var users []string
		for candidate := range strings.SplitSeq(raw, ",") {
			if name := strings.TrimSpace(candidate); name != "" {
				users = append(users, name)
			}
		}
		if len(users) > 0 {
			return policy{kind: rolloutUsers, users: users}
		}
	}
	return policy{}
}

func New(policies map[string]string) Evaluator {
	parsed := make(map[string]policy, len(policies))
	for feature, value := range policies {
		if feature = normalizeFeature(feature); feature != "" {
			parsed[feature] = parsePolicy(value)
		}
	}
	return Evaluator{policies: parsed}
}

func (e Evaluator) Enabled(feature string, subject Subject) bool {
	feature = normalizeFeature(feature)
	p := e.policies[feature]
	switch p.kind {
	case rolloutAll:
		return true
	case rolloutAdmin:
		return subject.Admin
	case rolloutPercent:
		if strings.TrimSpace(subject.ID) == "" {
			return false
		}
		h := fnv.New32a()
		_, _ = h.Write([]byte(feature + "\x00" + subject.ID))
		return int(h.Sum32()%100) < p.percent
	case rolloutUsers:
		username := strings.TrimSpace(subject.Username)
		for _, configured := range p.users {
			if strings.EqualFold(configured, username) {
				return true
			}
		}
	}
	return false
}

// HasRollout avoids polling for work whose rollout is absent or disabled.
// Use Enabled to authorize any subject.
func (e Evaluator) HasRollout(feature string) bool {
	return e.policies[normalizeFeature(feature)].kind != rolloutOff
}

func (e Evaluator) EnabledFeatures(features []string, subject Subject) []string {
	enabled := make([]string, 0, len(features))
	for _, feature := range features {
		if e.Enabled(feature, subject) {
			enabled = append(enabled, normalizeFeature(feature))
		}
	}
	return enabled
}

func normalizeFeature(feature string) string {
	return strings.TrimSpace(strings.ToLower(feature))
}
