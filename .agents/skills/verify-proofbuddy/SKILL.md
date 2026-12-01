---
name: verify-proofbuddy
description: Verify ProofBuddy through the embedded desktop UI, Go Hub, SQLite and Bridge. Use after a project slice, to triage a failed journey or to qualify a release candidate.
---

# Verify ProofBuddy

Start at the repository root. Read `AGENTS.md` and the relevant feature exit
gate. Record the candidate SHA and whether the checkout differs from it.

## Prepare and diagnose

Use Go from `go.mod`, Node 22 and the frontend lockfile. Check `go version`,
`node --version` and `git status --short`. Run `npm ci` in `frontend/` if
dependencies are missing or the lockfile changed. Browser suites require
Playwright Chromium. On a new test host, install it with `npx playwright install
chromium` from `frontend/`, or use the suite's existing executable setting.
Put the verified Go directory on `PATH` for Go package tests. Set
`PROJECT_WORK_GO_BIN` to the absolute executable when the Hub smoke harness
cannot resolve it.

For a source change under `frontend/`, run `npm run build` there with the intended
site flags before checking embedded assets. To qualify an already committed
artifact, run against its checked-in `internal/web/static/` directly. A fixture
server that builds into a temp directory alone cannot qualify committed assets.

## Launch and check readiness

Launch the default verification from `frontend/`. The harness builds the Hub,
initializes temporary SQLite and test accounts, starts on loopback, waits for
`GET /health` and confirms cookie login before running the Work journey. It
owns the isolated listeners and tears them down on exit. Logs persist outside
the harness's temporary database directory.

```bash
set -o pipefail
proof_dir=$(mktemp -d "${TMPDIR:-/tmp}/proofbuddy-verify.XXXXXXXX")
USE_EMBEDDED_STATIC=1 npm run test:work-execution-assistant-real-hub 2>&1 | tee "$proof_dir/work.log"
```

If the health or login check fails, use the harness's first failing result and
the version/checkout checks above before starting another run. For an already
deployed release, compare its `/health` build label with the approved artifact
record before driving further checks. Never point the isolated seed step at a
shared database.

## Drive the changed journey

Run the applicable entry below. Browser commands in this table run from
`frontend/`. The Go command runs from the repo root.

| Journey | Verification entry | Evidence |
| --- | --- | --- |
| Chat and orchestration continuation | `TEST_STATIC_DIR=../internal/web/static npm run test:desktop-navigation-continuity-browser` and the embedded smoke below | Open Chat, navigate away and return to the original SID or run. Check reload and account transition. Log the native thread ID separately for actual CLI runs. |
| Work, Assistant and Inbox | `USE_EMBEDDED_STATIC=1 npm run test:work-execution-assistant-real-hub` | Playwright, compiled Go Hub, SQLite and embedded UI. Fixture Bridges demonstrate dispatch, receipt replay, exact run and delivery evidence, acceptance, approved knowledge and account isolation. |
| Schedules and knowledge review | `USE_EMBEDDED_STATIC=1 npm run test:project-schedules-real-hub` and `TEST_STATIC_DIR=../internal/web/static npm run test:scheduled-knowledge-review-browser` | Open Work → Schedules or Settings → Automation and the related Inbox item. The real Hub checks receipts and recovery with fixture Bridges. The mock Hub browser checks policy and decisions. Run the [feature](../../../docs/features/scheduled-knowledge-review.md) SQLite and Hub tests for version and restart semantics. |
| Cross-machine preflight | `TEST_STATIC_DIR=../internal/web/static npm run test:project-handoff-preflight-browser` and `go test ./internal/hub -run '^TestProjectHandoffThroughTwoBridges$' -count=1` | Browser fixture checks states. Compiled integration uses two local Bridge clients and real temporary Git repositories. Actual separate hosts require the roadmap R1 run. |

For release, also run `go test ./...`, `npm test` and `npm run test:stats` in
`frontend/`, and `./scripts/check-docs.sh` at the root. Build the Hub for the
target architecture from the same inputs. Follow the production procedure only
for an authorized deployment.

## Capture evidence and clean up

In the existing Trellis task or feature record, list the exact command, SHA,
flags, expected behavior, observed IDs/results and elapsed time if relevant.
Distinguish fixture endpoints, compiled Hub/SQLite, actual Bridges and real CLI
or physical-machine verification. Keep raw logs in a temporary location for
local review. Omit secrets and user data. Use the first failing request, event
or test assertion to choose the next focused check. Allow each harness's
cleanup handler to close its isolated browsers, services and test database.
After an interrupted run, check the processes it started before removing its
temporary data. Confirm the worktree has only intended changes.
