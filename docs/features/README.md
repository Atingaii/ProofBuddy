# Feature Docs

Feature-level designs live here. Add one before implementing any non-trivial
user-visible workflow, endpoint, WebSocket frame, runner behavior, or UI flow.

Use this shape:

```markdown
# <Feature Name>

## Goal
## Non-Goals
## Current State
## Design
## Implementation Steps
## Exit Gates
## Reviewer Q&A
```

Private tickets, scan reports, and operational notes belong in `docs/private/`,
not in this directory.

Public engineering article: [Orchestration design](orchestration-design-article.md).

Project, requirement revision, same-run tasks and delivery acceptance are
described in [Project work](project-work.md).
[Cross-machine delivery preflight](cross-machine-delivery-preflight.md) checks an accepted commit on two authorized project machines.

Owned knowledge and native task context are described in [project knowledge](project-knowledge.md).
User-reviewed knowledge from accepted deliveries is described in [delivery knowledge candidates](delivery-knowledge-candidates.md).
Periodic source review and approval are described in [scheduled knowledge review](scheduled-knowledge-review.md).
Persistent chat and user-adopted routing are described in [default Assistant](default-assistant.md).
Account-wide pause and resume for project schedules are covered by [project dispatch supervision](project-dispatch-supervision.md).
Live interactions and delivery reviews are covered by [Action Inbox](action-inbox.md).
OpenCode machine settings are covered by [runtime asset sync](runtime-asset-sync.md).

Native structured questions: [feature contract](native-structured-user-input.md), [v3 regression baseline](native-structured-user-input-regression-plan.md), and [runtime interaction plan awaiting review](native-structured-user-input-runtime-plan.md).

Participant identity and question navigation: [A/B labels and question flow](participant-identity-and-question-flow.md).

Desktop reliability and history: [drafts, request recovery and history management](desktop-audit-fixes.md).

Conversation and statistics performance: [sparse queries and cancellable loading](site-loading-performance.md).

Official Codex A/B model and reasoning selectors: [feature contract](official-codex-worker-models.md).

Android and phone presentation: [shared feature contract](android-mobile-redesign.md) and [lightweight host ADR](../adr/028-lightweight-android-webview.md).

Natural-language access and task email: [MCP + Skill feature](mcp-skill-task-notifications.md), [ADR-029](../adr/029-hub-mcp-and-submission-notifications.md), and [current-source evidence](../reviews/proofbridge-mcp-current-state.md).

Compact completion email: [result card, Token/cost snapshot and multipart contract](completion-email-summary.md) and [outbox projection ADR](../adr/031-completion-mail-usage-snapshot.md).

Mail status: [outbound SMTP and local preview](mail-delivery-status.md).

Skill installation without Hub downloads: [fixed GitHub release and TLS boundaries](github-skill-distribution.md).

Project branding and identifier compatibility: [ProofBuddy rename](proofbuddy-brand-rename.md).

Multi-platform and multi-agent development: [14-section rollout plan](proofbuddy-multi-agent-roadmap.md).
Workstation experience and tests: [multi-agent workspace design](proofbuddy-multi-agent-workspace.md).
Chat usage: [owner-scoped turn statistics](chat-turn-usage.md).
Selectable native chat runtime: [Antigravity ACP](antigravity-chat.md).

- [可复现的 8088 部署](reproducible-8088-deployment.md)

- [主线集成与实验室部署](main-lab-deployment.md)
