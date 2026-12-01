# Workspace evolution design

Status: Slice 1 in implementation on baseline `eb88d94`.

This document defines the global product architecture, navigation model, visual system, preserved capability mapping, backend API gaps, phased migration plan, acceptance gates, and rollback path for the ProofBuddy frontend workbench.

## Goals

1. Unify all authenticated ProofBuddy screens under one persistent, cross-device shell so switching between Chat, Orchestration, Work, Assistant, Action Inbox, Usage, and Admin keeps orientation, keyboard focus, and access to Settings and Account controls.
2. Replace five conflicting per-page navigation bars with one coherent navigation rail on desktop and tablet and one five-tab bottom bar on phones, keeping every stable URL, account-isolation rule, draft, scroll position, and native session or run continuity contract intact.
3. Introduce a keyboard-first global Command Palette (`Cmd+K` or `Ctrl+K`) backed strictly by real Go Hub HTTP reads for sessions, orchestration runs, projects, machines, and global commands.
4. Upgrade Action Inbox (`/inbox`) into a split-pane triage workbench on desktop and a push-detail flow on phones without fabricating unsupported HTTP mutations.
5. Establish an original ProofBuddy visual system (Editorial Graphite and Verdigris) with clear light and dark surface elevation, WCAG AA contrast, monospaced technical identifiers, and full Android WebView compatibility.
6. Deliver Slice 1 as an independently verifiable end-to-end frontend path against the existing Go Hub and SQLite runtime with zero Go modifications.

## Explicit non-goals

- No edits to Go Hub, Go Bridge, SQLite schema, wire protocol frames, or deployment manifests in Slice 1.
- No fabricated or mocked production state in application code. Capabilities that lack a Go Hub endpoint stay documented in the API gap table and never simulate server behavior.
- No changes to public unauthenticated routes (`/share/*`, `/help`, `/hlep`, `/updates`, `/blog/orchestration-design`) bootstrapping behavior; they remain isolated from `/api/me` and private APIs.
- No silent session or run creation during navigation or reload. Continuation keeps the owning `sid` or `runID` per `AGENTS.md` R8.
- No merging, pushing, production deployment, endpoint binary publication, or APK release.

## Baseline audit and upstream research

### Observed baseline defects on `eb88d94`

Direct inspection of `frontend/src/app/App.tsx:App`, all five authenticated pages, and rendered screenshots against a local compiled Go Hub revealed five structural defects.

1. **Five incompatible navigation layouts.** Chat (`frontend/src/app/components/SidebarContent.tsx:SidebarContent` and `frontend/src/app/pages/Workspace.tsx:Workspace`) duplicates all four surface links in both the left sidebar and top header. Orchestration (`frontend/src/app/pages/OrchestrationWorkspace.tsx:OrchestrationWorkspace`) stacks surface links inside `#orchestration-history`. Work (`frontend/src/app/components/project-work/ProjectSidebar.tsx:ProjectSidebar`) draws a 2x2 plus full-width grid (`work-surface-switcher`). Assistant (`frontend/src/app/pages/AssistantWorkspace.tsx:AssistantWorkspace`) draws a centered top segmented bar (`assistant-topbar`). Action Inbox (`frontend/src/app/pages/ActionInboxWorkspace.tsx:ActionInboxWorkspace`) draws four flat header buttons and omits its own active state.
2. **Broken utility reachability.** Work, Assistant, Action Inbox, Usage, and Admin expose no Settings trigger, no Machine enrollment entry, no Usage navigation, no Admin shortcut, and no Sign Out control. Users must navigate back to Chat or Orchestration to open `SettingsModal`.
3. **No cross-surface quick jump.** Jumping from a project task to its run, a chat session, or a machine requires multi-click route traversal and separate per-page search inputs.
4. **Redundant visual hierarchy in Inbox and Login.** Action Inbox renders five tall summary cards repeating the exact counts already shown in the five filter pills directly below them, then stacks tall cards vertically with no split inspector. Login renders dark-on-dark borders on `#0a0a0a` with low input boundary definition.
5. **Flat monochrome styling.** `frontend/src/styles/theme.css` uses pure grayscale neutrals with no semantic surface stepping between navigation chrome, contextual sidebars, working canvas, and elevated inspectors.

### Verified upstream mechanisms

The design adapts verified interaction mechanics from the five pinned reference snapshots in `docs/reuse-ledger.md`. No source code is copied across licenses, and visual styling remains original to ProofBuddy.

| Upstream snapshot and license | Verified source anchor | Observed mechanism | ProofBuddy adaptation |
| --- | --- | --- | --- |
| T3 Code (`bede1303c5`, MIT) | `apps/web/src/components/CommandPalette.logic.ts` lines 47 to 90, `apps/web/src/components/AppSidebarLayout.tsx` lines 13 to 66, `apps/web/src/components/Sidebar.logic.ts` lines 81 to 90 | Client-ranked global command palette, editable-focus keyboard guards (`isEditableFocused`), explicit `aria-current="page"` accessibility metadata, and tabbed right inspector panels (`RightPanelTabs.tsx`) | Global `Cmd+K` / `Ctrl+K` palette with input-focus guards, explicit `aria-current="page"`, and phased right-inspector tabs in Slices 3 and 4 |
| Multica (`78fb71705e`, Multica License, design reference only) | `apps/web/app/[workspaceSlug]/(dashboard)/layout.tsx` lines 13 to 38, `apps/desktop/src/renderer/src/components/workspace-route-layout.tsx` lines 50 to 90, `packages/core/inbox/filters.ts` lines 12 to 90 | Persistent shell layout mounting global search once across routes, per-instance identity fencing during account or workspace transitions, and grouped inbox priority filtering | Persistent `WorkspaceShell` wrapping authenticated routes in `App.tsx`, generation and account fencing on palette and inbox reads, and grouped triage queue |
| Paseo (`eadd7c21bb`, Apache-2.0) | `packages/app/src/command-center/tabs.ts` lines 5 to 39, `packages/app/src/command-center/sections.ts` lines 17 to 90 | Tabbed command center (`all`, scoped entity tabs, `actions`) with deterministic ranking bands that keep active matches above archived records and exclude the already-open target from recents | Tabbed Command Palette (`All`, `Sessions`, `Runs`, `Projects`, `Machines`, `Actions`) using real Hub lists with deterministic client scoring |
| Eta (`b699c98a29`, MIT) | `apps/client/src/navigation/sidebar.tsx` lines 25 to 103, `apps/client/src/navigation/tablet-rail.tsx` lines 13 to 80, `apps/client/src/navigation/phone-tabs.tsx` lines 16 to 90, `apps/client/src/pages/tasks/task-workspace.tsx` lines 10 to 94 | Single destination definition rendered across three breakpoints (desktop rail, compact tablet rail, 5-column 20% phone tab bar with attention count badges) and push-detail master-detail on phones | Single destination registry powering desktop labeled rail, compact tablet icon rail, 5-tab phone bottom bar with live Inbox badge, and responsive split-or-push Action Inbox |
| Orca (`ca70120ed0`, MIT) | `src/renderer/src/app-shell/chrome/AppShellLeftColumn.tsx` lines 15 to 96, `src/renderer/src/components/app-rail/AppRail.tsx` lines 39 to 110, `src/renderer/src/app-shell/AppWorkspaceShell.tsx` lines 77 to 98 | Non-remounting keyed left `AppRail` separate from view-owned contextual lists, roving keyboard focus, overflow discipline, and isolated error boundaries | Stable keyed `WorkspaceShell` rail so route switches preserve rail DOM and focus while each workspace owns its contextual list |

## Global task flow and information architecture

ProofBuddy organizes one end-to-end delivery lifecycle across five primary destinations and three global utilities.

```mermaid
flowchart LR
  Connect["1. Connect Machine (Settings)"] --> Frame["2. Frame Work (Chat / Assistant)"]
  Frame --> Execute["3. Execute and Verify (Work / Orchestration)"]
  Execute --> Triage["4. Triage Decisions (Action Inbox)"]
  Triage --> Execute
  Triage --> Measure["5. Audit Usage and Knowledge (Usage / Work)"]
```

### Primary destinations

Every authenticated route mounts inside `WorkspaceShell` (`frontend/src/app/components/shell/WorkspaceShell.tsx:WorkspaceShell`) keyed by `user.id` so account switches tear down all account-scoped state synchronously while intra-account navigation keeps the rail mounted.

| Destination | Canonical route prefix | Owned contextual pane | Main stage |
| --- | --- | --- | --- |
| Chat | `/` | Agent-scoped session list, runtime creation (`Default`, `Antigravity`, `OpenCode`) | Live transcript, approval cards, ACP takeover bar, composer, chat turn usage |
| Orchestration | `/orchestrate` | Resizable run history with server search, status, and archive filters | Live timeline, native structured questions, planning progress, resizable configuration sidebar |
| Work | `/work` | Machine-bound project list with Active, Archived, and All filters | Project header, immutable requirement revisions, tasks, delivery evidence, schedules, knowledge candidates, right inspector |
| Assistant | `/workspace` | Account dispatch supervision bar | Bound persistent Assistant chat paired with docked structured route proposals |
| Action Inbox | `/inbox` | Priority-ordered triage queue with category filters and text filter | Selected-item evidence inspector (approval command, question preview, Git delivery metadata, schedule backoff, inline knowledge review approval) |

### Global utilities in the persistent shell

- **Quick Jump (`Cmd+K` or `Ctrl+K`).** Opens `CommandPalette` (`frontend/src/app/components/shell/CommandPalette.tsx:CommandPalette`). Fetches `/api/sessions`, `/api/orchestrations?limit=40`, `/api/projects`, and `/api/agents` only when opened, avoiding idle background requests. Supports `Tab` category cycling, `ArrowUp`/`ArrowDown` selection, `Enter` navigation, and `Escape` close.
- **Usage Overview (`/orchestrate/usage`) and Run Statistics (`/orchestrate/stats`).** Reachable directly from the rail footer on every authenticated route.
- **Admin Dashboard (`/admin/usage`, `/admin/usage/users/:userID`).** Shown in the rail footer only when `user.isAdmin` is true.
- **Global Settings (`SettingsModal`).** Reachable from every authenticated route via the rail footer or `Cmd+,` / `Ctrl+,`. Opens the existing `frontend/src/app/components/Settings.tsx:SettingsModal` backed by real `GET /api/agents` and `onLogout`.
- **Theme and language switches.** Single canonical controls in the rail footer (and phone utility sheet) updating `codexBridge.theme` and `codexBridge.language`.
- **Help (`/help`) and Updates (`/updates`).** Linked cleanly inside the rail footer utility menu and login footer without cluttering session or run lists.

### Cross-device geometry

| Viewport tier | Media condition | Shell navigation | Workspace behavior |
| --- | --- | --- | --- |
| Wide desktop | `>= 1024px` | `68px` left rail with icon and concise label, `⌘K` button, utility footer | Full contextual sidebars and split inspectors side by side |
| Compact desktop / tablet | `768px` to `1023px` | `56px` left icon rail with tooltip titles and `aria-label` | Contextual sidebars collapse on demand; `scrollWidth <= innerWidth` |
| Phone portrait | `<= 767px` and height `> 500px` | Fixed bottom 5-tab bar (`>= 52px` + `env(safe-area-inset-bottom)`), top utility trigger for `⌘K` and Settings | Full-width canvas, `>= 48px` touch targets, `MobileSurface` full-height drawers, push detail in Action Inbox |
| Short landscape phone | `max-height: 500px` and `pointer: coarse` (or `<= 767px` and `<= 500px`) | Bottom tab bar collapses to `44px` compact strip (hidden while keyboard input panels open) | Preserves `>= 120px` active transcript height per `docs/features/android-mobile-redesign.md` |

## Visual design system

ProofBuddy adopts an original **Editorial Graphite and Verdigris** visual identity built around architectural warmth in light mode, deep instrument slate in dark mode, and calibrated verdigris accents that distinguish ProofBuddy from monochrome clones and purple IDE themes.

| Semantic token | Light (Mineral Paper) | Dark (Obsidian Slate) | Usage |
| --- | --- | --- | --- |
| `--background` | `#F7F6F2` | `#0E1114` | Main workspace canvas |
| `--rail` | `#ECE9E1` | `#090B0E` | Persistent primary navigation rail and phone tab bar |
| `--sidebar` | `#F2F0EA` | `#12161B` | Contextual session, run, project, and triage lists |
| `--card` | `#FFFFFF` | `#171C22` | Elevated panels, inspectors, forms, and login frame |
| `--border` | `#DFDBD2` | `#252C35` | 1px structural hairlines |
| `--foreground` | `#16191D` | `#ECEFF3` | Primary body and heading ink |
| `--muted-foreground` | `#5B626E` | `#929CA8` | Secondary labels and timestamps (WCAG AA contrast) |
| `--brand` | `#0F6B5D` | `#2DB8A0` | Active rail indicator bar, primary brand emphasis, focus highlights |
| `--brand-surface` | `rgba(15, 107, 93, 0.10)` | `rgba(45, 184, 160, 0.14)` | Active navigation pill background and selected badges |
| `--signal-approval` | `#B45309` | `#F59E0B` | Pending native approval attention |
| `--signal-question` | `#1D4ED8` | `#60A5FA` | Blocking native structured question attention |
| `--signal-verified` | `#15803D` | `#34D399` | Online Bridge, accepted delivery, passed verification |
| `--destructive` | `#BE123C` | `#F43F5E` | Errors, destructive actions, blocked schedule failures |

Typography retains `Inter` for UI copy and `JetBrains Mono` with `font-variant-numeric: tabular-nums` for Git SHAs, session IDs, run IDs, token counts, costs, and working directories.

## Preserved capability mapping

Every stable URL, backend API, WebSocket path, and isolation rule from `eb88d94` maps cleanly into the unified shell without regression.

| Route | Existing backend contract | Continuity and isolation invariant | Shell integration |
| --- | --- | --- | --- |
| `/` and `/?sid=<id>` | `GET /api/agents`, `GET/POST/PATCH/DELETE /api/sessions`, `GET /api/sessions/{sid}`, `GET /api/sessions/{sid}/messages`, `/runs`, `/stats`, `POST /share`, `WSS /ws/chat?sid=<id>` | `frontend/src/app/lib/navigationContinuity.ts:pickRecoveredChatSession`, per-account drafts, exact deep-link resolution before fallback, max 1 open WS | Inside `WorkspaceShell`; Chat sidebar keeps session/runtime actions without duplicated nav links |
| `/orchestrate` and `/orchestrate/runs/<id>` | `GET/POST /api/orchestrations`, `GET/PATCH/DELETE /api/orchestrations/{runID}`, `/progress`, `/events`, `/prompts`, `/cancel`, `/share`, `/usage-sync`, `WSS /ws/orchestrations?runId=<id>` | Follow-up prompts always call `POST /api/orchestrations/{runID}/prompts`; remembered run ID and scroll snapshots isolated per user | Inside `WorkspaceShell`; `#orchestration-history` focuses on New Run, filters, and run history |
| `/orchestrate/stats` and `/orchestrate/usage` | `GET /api/orchestrations/{runID}/stats`, `GET /api/usage/overview` | Preserves remembered run fallback via `readRememberedOrchestrationRunId` and timeout/retry cancellation | Inside `WorkspaceShell`; directly reachable from rail footer Usage button |
| `/work` and `/work/projects/<id>[/tasks/<tid>]` | `GET/POST /api/projects`, `GET /api/projects/{id}`, `POST /archive`, requirements, tasks, runs, deliveries, handoff-check, schedules, knowledge, candidates | Preserves `?req=`, `?task=`, `?delivery=`, `?schedule=`, `?occurrence=` deep links, 10-page scan budget, keyed retry receipts, and session storage account purge | Inside `WorkspaceShell`; `ProjectSidebar` focuses on project list and creation |
| `/workspace` | `GET/POST /api/assistant`, `GET/PATCH /api/assistant/dispatch-policy`, `GET/POST /api/assistant/routes`, `POST /accept`, `POST /reject`, `WSS /ws/chat?sid=<assistantSid>` | Renders unbound setup only after explicit `assistant: null`; preserves route proposal receipts | Inside `WorkspaceShell`; slim top header without duplicated 5-surface bar |
| `/inbox` | `GET /api/inbox`, `GET /api/agents`, `GET/POST /api/projects/{id}/knowledge-review/proposals/{pid}/*` | Read-only triage for approvals, questions, deliveries, and schedule issues; explicit rollout gate for knowledge reviews; exact deep-link targets | Inside `WorkspaceShell`; upgraded to split-pane master-detail workbench with keyboard triage |
| `/admin/usage` and `/admin/usage/users/<id>` | `GET /api/admin/usage`, `GET /api/admin/users/{id}/usage`, `GET /api/admin/users/{id}/conversations/{kind}/{cid}` | Redirects non-admin users to `/` in `App.tsx`; rail hides Admin link unless `user.isAdmin` | Inside `WorkspaceShell`; directly reachable for admins from every surface |
| `/share/<id>`, `/help`, `/hlep`, `/updates`, `/blog/orchestration-design` | Public static or `GET /api/public/shares/{shareID}` only | Skips `/api/me` bootstrap completely; never mounts `WorkspaceShell` | Unchanged standalone public routes |
| `/conversation-snapshot` | Authenticated read-only snapshot | Requires authenticated `user`; keeps clean print/snapshot chrome | Unchanged standalone authenticated snapshot view |

## Data, protocol, and missing API gap inventory

### Slice 1 data and protocol impact

None. Slice 1 adds no SQLite tables, no Hub HTTP endpoints, and no WebSocket envelope frames. All browser storage keys introduced for shell preferences remain strictly non-sensitive UI preferences, while all account-scoped continuity, drafts, and pending submission caches remain governed by `frontend/src/app/App.tsx:reconcileBrowserAccountStorage`.

### Verified backend API gaps for future slices

Inspection of `internal/hub/server.go:NewServer` and its handlers confirms seven concrete backend gaps. Slice 1 documents them honestly instead of simulating them.

| Gap ID | Missing Go Hub capability | Verified current behavior in `internal/hub/` | Slice 1 truthful handling | Target slice |
| --- | --- | --- | --- | --- |
| GAP-01 | Lightweight Inbox count endpoint (`GET /api/inbox/summary`) or push event | `internal/hub/inbox.go:handleInbox` actively polls up to 24 active runs across Bridge connections with a 4-second timeout | Rail displays the real Inbox count only after `/inbox` has been loaded in the current account session; zero unrequested background polling | Slice 5 |
| GAP-02 | Unified server-side search endpoint (`GET /api/search?q=...`) | `internal/hub/server.go:handleListSessions` returns a flat 100-session cap without `q`; `GET /api/projects` is cursor-paginated without `q`; only `internal/hub/orchestration_history.go:handleListOrchestrations` accepts `q` | Command Palette searches real loaded sessions (top 100), projects (first page), runs (server-queryable), and agents, and labels the loaded scope honestly | Slice 5 |
| GAP-03 | Direct HTTP approval and native question answer endpoints for Inbox | Approvals and structured questions currently flow only through `GET /ws/orchestrations?runId={runID}` (`internal/hub/user_input.go:handleUserInputFromBrowser`) | Action Inbox inspector displays full evidence and routes directly to `/orchestrate/runs/{runID}` with explicit read-only provenance copy | Slice 4 / 5 |
| GAP-04 | Default Assistant rebinding endpoint (`PUT /api/assistant` or `DELETE /api/assistant`) | `internal/hub/default_assistant.go:handleCreateDefaultAssistant` returns `409 ASSISTANT_ALREADY_BOUND` on different machine or runtime | Assistant setup continues to honor binding immutability and displays exact conflict feedback | Slice 2 / 5 |
| GAP-05 | Real-time workspace event stream (Hub SSE or account WS) | Only Chat (`/ws/chat`) and Orchestration (`/ws/orchestrations`) stream live updates; Work, Inbox, and `/api/agents` are pull-based | Shell and Inbox provide explicit manual Refresh with timestamp and never fake live status pushes | Slice 5 |
| GAP-06 | Server-persisted UI preferences (`GET/PUT /api/me/preferences`) | Theme, language, and sidebar widths live in browser `localStorage` only | Shell keeps theme, language, and rail state in `localStorage` without pretending cross-device sync | Slice 5 |
| GAP-07 | Paginated and archivable chat sessions (`GET /api/sessions?cursor=&q=&archived=`) | `internal/hub/server.go:handleListSessions` hardcodes limit `100` with no archive field | Chat sidebar and Command Palette display the real 100-session list returned by Hub | Slice 2 / 5 |

## Phased migration plan

| Phase | Scope | Depends on | Acceptance gate |
| --- | --- | --- | --- |
| **Slice 1 (this delivery)** | Original Editorial Graphite and Verdigris tokens (`theme.css`), persistent cross-device `WorkspaceShell` (desktop rail, compact tablet rail, phone 5-tab bar), global `Cmd+K` Command Palette on real Hub APIs, global `SettingsModal` accessible from every authenticated route, removal of redundant per-page nav switchers, refined `LoginScreen`, and split-pane `ActionInboxWorkspace` with keyboard triage | Existing Go Hub APIs on `eb88d94` | Unit logic checks (`npm test`, `npm run test:stats`), migrated browser continuity and Work/Inbox checks, new real-Hub + SQLite + embedded-UI E2E suite (`test:workspace-evolution-real-hub`), and desktop + compact + phone screenshots covering login, happy path, empty/error/loading, deep links, and continuity |
| Slice 2 | Unified Chat and Assistant transcript, composer, runtime takeover strip, and inline turn-usage disclosure | Slice 1 | Chat/Assistant browser regressions, `test:chat-workspace-browser`, `test:opencode-chat-browser`, real-Hub continuity smoke |
| Slice 3 | Work project board/list switch, unified requirement diff inspector, and side-by-side delivery plus cross-machine preflight drawer | Slice 1 | `test:project-work-real-hub`, `test:project-schedules-real-hub`, `test:project-handoff-preflight-browser` |
| Slice 4 | Orchestration tabbed right panel (Configuration, Plan Map, Task Graph, Live Stats, Native Questions) | Slice 1 | `test:user-input-browser`, `test:live-input-browser`, `test:official-models-browser`, `test:orchestration-reply-browser` |
| Slice 5 | Backend-assisted real-time signals (GAP-01 to GAP-07) | Approved Go Hub API ADRs | Go Hub + SQLite integration tests plus full desktop and phone release qualification |

## Slice 1 implementation steps

1. Update `frontend/src/styles/theme.css` and add `frontend/src/styles/workspace-shell.css` with the Editorial Graphite and Verdigris light and dark token sets, rail geometry, split-pane inbox styles, and phone/short-landscape breakpoints.
2. Add pure, unit-tested domain modules:
   - `frontend/src/app/lib/workspaceShell.ts`: canonical destination registry, route-to-destination resolver, keyboard shortcut guard (`isEditableEventTarget`), and inbox badge count state helpers.
   - `frontend/src/app/lib/commandPalette.ts`: tabbed item model (`all`, `sessions`, `runs`, `projects`, `machines`, `actions`), deterministic client ranking (active above archived, current URL excluded from recents), and account-scoped request guards.
3. Build `frontend/src/app/components/shell/WorkspaceShell.tsx` and `frontend/src/app/components/shell/CommandPalette.tsx`, hosting the persistent rail, phone bottom tab bar, global `SettingsModal` (loading `/api/agents` on demand), and Command Palette.
4. Wire `WorkspaceShell` around authenticated workspace routes in `frontend/src/app/App.tsx:App`, preserving public route isolation, `applyAccount` storage reconciliation, and `/admin` guards.
5. Remove duplicated per-page surface switchers from `SidebarContent.tsx`, `Workspace.tsx`, `OrchestrationWorkspace.tsx`, `ProjectSidebar.tsx`, `AssistantWorkspace.tsx`, and `ActionInboxWorkspace.tsx` while keeping contextual controls and callbacks intact.
6. Upgrade `frontend/src/app/pages/LoginScreen.tsx` and `frontend/src/app/pages/ActionInboxWorkspace.tsx` (split-pane master-detail queue and inspector on desktop, responsive push detail on phone, keyboard `J`/`K`/`Enter`/`R` triage, search filter, and preserved deep links and knowledge-review flows).
7. Migrate affected frontend browser test scripts to the canonical `WorkspaceShell` selectors, add dedicated logic tests (`workspace-shell-logic-check.mjs`) and a real-Hub + SQLite + embedded-UI E2E test (`workspace-evolution-real-hub-smoke.mjs`), rebuild `internal/web/static/` via `npm run build`, and verify with live screenshots and full checks.

## Slice 1 exit gates

- `cd frontend && npm test && npm run test:stats` passes with new `workspace-shell-logic-check.mjs` included.
- `cd frontend && npm run build` produces clean embedded static output in `internal/web/static/`.
- `USE_EMBEDDED_STATIC=1 npm run test:workspace-evolution-real-hub` passes against a freshly compiled real Go Hub binary, isolated temporary SQLite database, and embedded `internal/web/static/`, using a deterministic reverse-WS fixture Bridge (explicitly distinguished from real native CLI runtime runs) to cover:
  - Cookie login failure (wrong password error state) and valid login.
  - Persistent shell navigation across Chat, Orchestration, Work, Assistant, Action Inbox, Usage, and Admin (for admin account) plus Global Settings opened directly from Work and Inbox.
  - Global `Cmd+K` / `Ctrl+K` Command Palette loading real sessions, runs, projects, and machines, filtering, empty search state, and navigating to existing `/?sid=` and `/work/projects/:id`.
  - Split-pane Action Inbox triage with real approval, blocking native question, and submitted project delivery items, empty inbox state (clean second user), error state with Retry recovery, and deep-link jump preserving run/task continuity.
  - Deep-link failure handling (`/?sid=missing`, `/orchestrate/runs/missing`, `/work/projects/missing`) and recovery.
  - Account switch and logout isolation (zero stale drafts, continuity, or inbox badge leakage).
  - Desktop (`1440x900`), compact desktop (`1024x768`), mobile portrait (`390x844`), and short landscape (`844x390`) checks with zero horizontal overflow and `>= 48px` phone touch targets.
- Existing `verify-proofbuddy` checks (`test:desktop-navigation-continuity-browser`, `test:work-execution-assistant-real-hub`, `test:action-inbox-browser`) pass against the rebuilt embedded bundle.
- `make doc-lint` exits with zero errors and introduces zero new anchor warnings.
- `go test ./...` passes with zero Go file changes in `git diff`.

## Rollback strategy

Slice 1 modifies only `frontend/`, `docs/features/workspace-evolution-design.md`, and the generated static bundle under `internal/web/static/`. No database migration, configuration key, protocol frame, or Bridge behavior changes.

To roll back Slice 1:

1. Revert the single Slice 1 commit (`git revert <slice1-sha>`).
2. Rebuild the host-architecture Hub binary (`CGO_ENABLED=0 go build -ldflags "-s -w" -o bin/codex-bridge .`) using the restored `internal/web/static/` from `eb88d94`.
3. Verify `GET /health` and browser login against the restored bundle. Existing SQLite records, sessions, runs, projects, and connected Bridges remain unaffected.

## Reviewer Q&A

**Does `WorkspaceShell` add background `/api/inbox` or `/api/agents` polling on every page?** No. Command Palette fetches sessions, runs, projects, and machines only when opened. Global Settings fetches machines only when opened. Action Inbox fetches `/api/inbox` on `/inbox` mount or manual refresh and publishes the observed count to the rail badge without adding extra Bridge RPCs on other pages.

**Does replacing the five old navigation bars break session or run continuity?** No. `WorkspaceShell` calls the same `navigate` function in `App.tsx`, preserves `navigationContinuity.ts` storage and `reconcileBrowserAccountStorage`, keeps at most one active Chat or Orchestration WebSocket on its owning page, and never silently opens a new session or run.

**Why does Action Inbox still navigate to Orchestration for approvals and questions instead of approving inline?** Because Go Hub currently accepts browser approvals and native question answers only over the run-scoped WebSocket `/ws/orchestrations?runId={runID}` (GAP-03). Slice 1 upgrades inspection, filtering, keyboard triage, and split-pane evidence review without faking an unsupported HTTP mutation.

**How are fixture Bridge tests distinguished from native runtime acceptance?** `workspace-evolution-real-hub-smoke.mjs` runs against a real compiled Go Hub, real SQLite database, and real embedded `internal/web/static/`, paired with a deterministic reverse-WS fixture Bridge that emits reproducible approvals, questions, and verified Git delivery evidence without calling live LLM CLIs. Real physical-machine and native CLI runtime proof remains governed by `docs/features/proofbuddy-multi-agent-roadmap.md` gates R1 through R3.

**How does phone and Android WebView presentation avoid losing transcript space?** Below `768px`, the left rail switches to a 5-tab bottom bar using `env(safe-area-inset-bottom)` and `>= 48px` targets. On short coarse-pointer viewports (`max-height: 500px`), the bottom bar compacts and yields to input panels so active transcripts keep at least `120px` of visible height.
