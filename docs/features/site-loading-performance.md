# Conversation and statistics loading performance

## Goals

- Open long conversations without progress reads monopolizing the Hub database.
- Read Token and administrator statistics without scanning unrelated output.
- Show immediate loading feedback, bounded failures and a retry action.
- Cancel superseded reads and keep slow polling from accumulating requests.

## Progressive account usage overview

`internal/hub/orchestration.go:handleUsageOverview` supports an opt-in bounded
read with `limit=1` and an optional opaque `cursor`. Positive limits are capped
at three runs. Requests without `limit` retain the complete historical response
for older clients; a cursor without a limit is rejected.

The existing `overview` value contains this page's complete per-run aggregates.
An additional `page` object contains `hasMore`, optional `nextCursor`, and
`scannedRuns` (source runs in this page). A run without billable usage still
advances the cursor. Only `hasMore=false` marks the end; a failed or canceled
page returns an error without a successful aggregate/page object.

`internal/hub/usage_overview_page.go:parseUsageOverviewPage` fixes the initial
time-range cutoff and validates the range on subsequent requests. The nested
Store history cursor binds ownership and uses the existing `(created_at,id)`
ordering with archived runs included. Run creation/update times do not filter
billable events. This is a stable traversal with a fixed cutoff, not a database
snapshot spanning all requests; active runs can continue recording usage.

The browser requests one run at a time, displays an explicit in-progress count,
and accumulates successful pages without treating partial values as final.
Machine counts are deduplicated from item machine IDs; daily buckets are summed,
and cost completeness is combined only across nonempty usage contributions.
Failed pages retry their cursor without double counting. Range changes cancel
the traversal. Each page retains the existing server/browser deadline rather
than extending the deadline for the whole account.

Exit gates include page-sum equivalence to the complete API on static fixtures,
same-timestamp runs, archived/foreign runs, empty source pages, event-time ranges,
fixed cutoffs, invalid cursors and failure/cancellation without partial success.
No schema, Bridge, pricing or ledger-priority changes are required. A single
large run can still take seconds; this removes the account-wide deadline trap,
not the cost of reading that run's complete accounting history.

## Non-goals

No mobile redesign, billing-rule changes, Bridge upgrade, additional database
service, connection-pool redesign, or loss of historical plans and usage.
Conversation history stays available through explicit pagination; 1000 is a
per-request ceiling, not a permanent history cutoff.

## Data and protocol impact

API shapes, authorization and conversation identifiers remain compatible.
Additional SQLite indexes are described in
[ADR 027](../adr/027-sparse-orchestration-read-indexes.md). Cancellation or a
deadline returns an error rather than a successful partial aggregate.

`internal/hub/task_graph.go:handleOrchestrationProgress` uses `internal/store/orchestration_progress.go:ListOrchestrationProgressEvents`.
It retains every plan marker and the review boundaries inside the same recent
event window used before this optimization; unrelated output is omitted. `internal/store/store.go:ListOrchestrationPlanEvents` also
serves next-round scheduling, preserving plans from the beginning of a run.
`internal/store/admin_analytics.go:AdminUsageSnapshot` keeps the administrator
projection content-free and the existing Token accounting rules unchanged.

## Implementation steps

1. Index exact plan and legacy-usage predicates and verify query plans.
2. Read only progress-relevant events while retaining complete plan history.
3. Bound administrator aggregation and propagate interrupted reads as failures.
4. Prioritize initial conversation loading, cancel old selections and prevent
   overlapping progress/poll requests in the orchestration workspace.
5. Reuse statistics request cancellation and deadlines in administrator pages.
6. Build standard and leading frontends independently and validate both.

## Exit gates

- Long-history equivalence and sparse-index plan tests pass.
- Permissions, full-history totals and timezone bucketing remain covered.
- Browser tests cover delayed responses, rapid switching and retry.
- Frontend tests/build, Go tests/build and document lint pass.
- Report measured query performance separately from deployment status.

## Reviewer Q&A

**Why not increase the SQLite pool?**

The observed bottleneck is reading unrelated large event bodies. Removing that
work preserves the existing concurrency contract and benefits both websites.

**Can progress or totals omit older history to load faster?**

No. The sparse projection preserves all relevant plan and usage events; output
volume must not determine whether an earlier plan or cost is visible.

**Does either website require a Bridge update?**

No. This change belongs to the Hub database/query and browser request paths.

## Initial history and manual pagination

The workspace fetches the latest 100 events concurrently with run details.
Scrolling to the top does not fetch older history; the explicit load-more
button reads 300 earlier events and preserves the scroll anchor. These defaults
keep the first read small; event counts are not counts of complete messages.
For a boundary turn with a complete final answer, rendering uses that answer
without duplicating streamed fragments. Latest and manual reads opt into
`completeReply=1`. When a page starts inside a reply, the Hub reads the
contiguous prefix in reverse sequence order and returns it in the same
response. The prefix is bounded by 3,000 rows, 512 KiB of message text,
and a 500 ms database deadline. A partial reply remains identified and
the load-more button stays available when recovery reaches a limit. The
previous browser lookback path supports Hubs without the response marker.
Run selection
and request cancellation still govern response ownership. Live reconnection
catch-up uses sequential response cursors, independently of newer WebSocket
event sequence numbers, while plan and usage projections retain full history.

The events API defaults to 200 and caps the requested page at 1,000 source
events. With `completeReply=1`, a latest or before-page response may also
include a contiguous prefix. `replyPrefixIncluded: true` signals that the
server handled that opt-in, including clean and bounded partial pages.
`hasMoreBefore` describes older history; `hasMoreAfter` describes further
incremental pages. On latest and `beforeSeq` pages, `startsInsideReply` uses the
excluded predecessor to identify a reply split across the page boundary.
The normal page excludes the lookahead row. A matched row can be part of the
requested reply prefix.

A manual page whose start cuts a reply must render with one HTTP request on
a supporting Hub. Test both complete and partial prefixes and confirm that the
next manual cursor starts before the earliest displayed event. Realtime
catch-up keeps its existing budget and sequential cursor.

**Does reply recovery need another datastore?** It walks the SQLite run and
sequence index used for pagination and stops at the first unrelated event.
The same stored events, access check, and cursor semantics apply.

Administrator content previews also use bounded pages (default 200, maximum
1000). Orchestration pagination uses `beforeSeq` and returns `nextBeforeSeq`;
chat uses `beforeCreatedAt` plus `beforeId`, returning `nextBeforeCreatedAt`
and `nextBeforeId`. Both return `hasMoreBefore`. Cursors refer to source rows,
even when a page contains no displayable content. Safe orchestration content
is grouped within each source page; a turn spanning pages appears in parts.
The preview never aggregates the entire transcript before applying its limit.

## Per-run usage reads

`internal/store/orchestration_usage_timeline.go:readOrchestrationUsageTimeline`
captures a sequence high-water mark and releases the SQLite connection after
reading each bounded batch. Decode event payloads after closing the rows.
Preserve the complete prefix and check that its high-water event still exists
before publishing totals. Propagate cancellation or deletion as a failed read.
The batch byte limit is soft when a single event exceeds it.

The usage reader keeps SQLite's original JSON bytes in each closed batch and
passes them directly to the Go decoder. It validates the typed turn-start
prompt without allocating the prompt string. Statistics and session recovery
use the surrounding identity, timing and accounting fields. Decode malformed
typed events through the existing legacy fallback using the original bytes.
Preserve the optional turn-start object and the legacy metadata map. Reads
serving full history and completion notification snapshots retain their full
event fields and existing transaction boundaries.

This read-side change requires no table migration or Bridge upgrade. Verify
the shared decoder against historical, malformed, duplicate and case-variant
keys. Compare authenticated stats and overview responses on a long history
with both stored prompt copies, verify the notification cutoff and transcript,
and check account lookup latency while a stats read is in progress.

## Authentication recovery after maintenance

Authentication reads share the Hub's single SQLite connection with statistics.
A temporary database error is not evidence that a valid session has expired.
`internal/hub/server.go:writeAuthUserReadError` maps a missing account to 401,
a context deadline to 504, and other account-read failures to 503; neither
`handleMe` nor `withAdmin` clears the session cookie for these failures.
`internal/hub/auth_availability_test.go:TestAuthUserReadFailuresDoNotInvalidateSession`
covers missing accounts, cancellation, deadlines, a closed database, and recovery
with the same account. Preserve the original route and pending work. Retry
session verification with capped backoff while the page is visible and online.
A 401 ends automatic recovery. Manual, online and visibility triggers share
one in-flight read. `frontend/auth-recovery-browser-check.mjs` covers recovery
without replaying tasks or answers.

## Product evolution baseline

The 2026-12-01 baseline uses deployed source `eb88d94a1b57` on a four-CPU
Linux ARM64 host with Go 1.25.7, Node 22.23.5 and Chromium 158.0.8127.88.
Keep the fixture, toolchain and correctness checks fixed for each comparison.

| Current backend path | Fixture | Median and range over five samples | Median allocated bytes per operation |
| --- | --- | --- | --- |
| Progress projection | 270,000 events, 27 matching plan records | 0.478 ms, 0.393–0.499 ms | 65,424 |
| Per-run usage timeline | 1,516 typed events with 9,600-character prompts | 210.2 ms, 208.1–221.0 ms | 63,475,878 |
| Full usage overview handler | 32 runs with 2,064 events each, usage index enabled | 51.6 ms, 51.2–52.5 ms | 10,561,093 |

The separate timeline profile attributes the largest allocation shares to
SQLite text copies and JSON decoding. Inspect which fields usage consumers
need before designing a smaller projection. Compare API responses and
historical recovery results before replacing any reads. The allocation measure
is per operation. Record peak process RSS separately for memory goals.

```bash
GOTOOLCHAIN=local GOPROXY=off GOMAXPROCS=4 TMPDIR=/tmp \
  go test -p 1 -run '^$' \
  -bench '^Benchmark(OrchestrationProgressLongHistory|UsageTimelineLargePayload|UsageOverviewLargeHistory)$' \
  -benchmem -benchtime=12x -count=5 ./internal/store ./internal/hub
```

The browser baseline uses an isolated Hub, real cookie login and one empty
account. Each 1440×900 sample starts in a fresh browser context with the same
test session and measures from navigation until the page landmark is visible.
Run the routes in rotating order. Browser requests are limited to loopback
during measurement. Asset counts include completed embedded resource transfers
at the observation point.

The table uses the `legacy-nav` landmarks. Work and Orchestration wait for a
page navigation button. Inbox waits for the initial summary. Use that profile
to reproduce this table with its original release.

| Route | Median and range over five samples | Embedded transfer bytes |
| --- | --- | --- |
| Work | 336 ms, 282–415 ms | 1,023,719 |
| Inbox | 365 ms, 294–427 ms | 751,105 |
| Orchestration | 435 ms, 400–498 ms | 1,282,144 |

Build the desired release artifact and set its absolute path, checksum and
`/health` version before running the [browser harness](../../scripts/benchmark-browser-shell.cjs).
`PB_CHROMIUM` can pin the same Chromium executable across builds.

```bash
PB_BASELINE_HUB=/absolute/path/to/codex-bridge \
PB_BASELINE_HUB_SHA256="$artifact_sha256" \
PB_BASELINE_VERSION="$release_version" \
PB_BASELINE_LANDMARKS=legacy-nav \
  node scripts/benchmark-browser-shell.cjs > browser-shell.jsonl
```

For the workspace redesign, the default `route-content` profile waits for the
Work workspace, Inbox summary or Orchestration main panel. These landmarks
exist in both releases. Keep the profile consistent across the compared
artifacts. The JSON header identifies the profile and exact selectors.

For optimization decisions, compare interleaved baseline and candidate runs
under the same workload. Recheck authenticated loaded projects, concurrent
reads and continued sessions separately from the empty-account browser run.
