# Formal worker blocked on a single Coq compilation

## Trigger and impact

A Coq 8.18.0 negative benchmark asked a worker to build a candidate.
The first step of a backwards reachability proof used the first forward
transition. Conversion during `apply` did not return within the observation
window. The operator canceled the original run after the compiler had used
over ten hours. Neither timeout nor cancellation establishes a verdict.

## Why the existing checks missed it

The CLI waited for Bash. The benchmark launcher suppressed the CLI's Bash
timer. Heartbeats do not measure proof progress. The long-command observer
is advisory, and `internal/bridge/orchestration_timeout.go:explicitShellTimeout`
only recognizes explicit shell timeouts. A plain `coqc -q Submission.v` has
none. Interrupting the entire CLI loses the tool feedback needed for recovery.

## Change and regression

[ADR 034](../docs/adr/034-proof-compile-timeout.md) places the optional timer
at the compiler. Keep launchers in an executable private runtime directory.
A shell can silently skip a launcher on a noexec temporary filesystem.
On profile changes, refresh only the affected CLI while retaining native identity.

Run `go test ./internal/bridge ./internal/config -run 'ProofCompile|ExplicitTimeout'`.
The tests cover normal errors, timeout feedback, cancellation, child processes,
worker reuse, profile changes, configuration and unrelated commands.

## Evidence and limits

2026-12-29. In a disconnected replay with the archived input, Claude Code
2.1.259 and Coq 8.18.0, both the original binary and the default configuration
were still compiling at four seconds. With a two-second cap, the next model
request carried the timeout marker for direct invocation and via make. A
scripted model response then requested a successful one-step probe in the same
turn. The model and Hub were local fixtures. No inference about autonomous
model recovery, the full proof or production rollout follows from this replay.

## A second failure mode — exit 124 hidden by the shell

In live HSY runs, a shorter timeout chosen by the worker could expire first.
The following head, tail or status echo reported success. This hid the error
from the model even though the compiler had stopped. Enabling pipefail alone
still left a final echo returning zero. A closed output pipe could also cause
the supervisor's last diagnostic to end the process with SIGPIPE (141).

The Claude Code Bash hook in `internal/bridge/proof_pipeline.go:RunProofPipelineHook`
preserves the failure without overriding the selected time limit. After killing
and reaping the compiler on deadline, the dedicated supervisor ignores SIGPIPE
for its final diagnostic. A subsequent explicit cleanup command keeps its own
semantics. No global shell startup file changes.

Offline replay using Claude Code 2.1.259 and the archived stalled input observed
a failed tool result with 124 for both the shorter GNU timeout and the Bridge
deadline. Both allowed a subsequent corrected probe to run. The regression
suite includes a full output pipe, a failed filter, set -e, non-final echoes,
unrelated commands and intentionally handled errors.

## One-hour live recovery drill

On 2026-12-29 a separate local ProofBuddy MCP trial started from the original
374-line submission (SHA-256
`61b1966906ddf458a4555f42cea2be90ec494a4e239392d8b8cd1270f48ba66f`).
The first worker was asked to execute
`coqc -q Submission.v 2>&1 | head -60; echo EXIT:$?` once and then repair
only the reachability proof. No corrected tactics were supplied. The image
retained its original suppression of the Claude Code Bash timer. The worker
was isolated with one CPU and 8 GiB of RAM.

The tool took 3,600,158 ms. Bridge returned `[PROOF_COMPILE_TIMEOUT]`,
`EXIT:124` and a failed tool event. The native Claude Code transcript
recorded a tool error with the same ID. DeepSeek Flash continued in the same
session. After reversing 21 steps it saw a normal parameter inference error,
then changed apply to eapply and compiled successfully about 39 seconds after
the timeout. A separate offline build and coqchk verified
`HSYRefute.reach_pre` with no assumptions. The drill demonstrates one recovery
under a prescribed initial command. It does not verify the complete HSY
benchmark or guarantee automatic correction in other runs.
