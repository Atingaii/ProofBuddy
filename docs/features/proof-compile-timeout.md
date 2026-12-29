# Per-invocation proof compiler timeout

## Goal and scope

A wrong tactic can leave a worker waiting for hours. With a positive
`connect --proof-compile-timeout 1h` or `bridge.proof_compile_timeout: 1h`,
bound each PATH invocation of coqc, rocq compile or lean in formal-proof
Claude and Codex workers. Zero (default) keeps prior experiments unchanged.
Record the value with benchmark conditions. Choose an audit budget separately.

## Implementation and data

1. Validate a Bridge-local duration, with the connect flag taking precedence.
2. Prepare private, short-lived launchers outside project files and keep
   strict workspace restrictions. Preserve arguments, stdin and output.
3. Kill only the timed-out compilation group. Return 124 and a strategy
   change hint on stderr. Preserve normal tool failures and session identity.

No database, wire, model, credential, Hub or UI changes. No new task deadline,
automatic replay, proof verdict or rollback of files. Excludes chat and the
independent Agent Verifier. A worker's own make/check can inherit the limit
per compiler. Set it high enough for legitimate builds. Absolute paths,
changed PATH, detached jobs and redirected diagnostics are outside this
guarantee. See the pipeline scope below.

## Exit gates and reviewer Q&A

Run the compiler timeout regression tests and existing explicit timeout
tests. Replay a stalled Coq invocation, then compile a corrected probe in
the same worker. Check normal failure, cancellation, cleanup and default off.

Why not cancel the entire CLI? It must receive the tool result to revise the
proof. Does a timeout refute a goal? No. It leaves the check incomplete.

## Operator notes

Use a duration with a unit, at least 1ms, or `0` / `0s` to disable. Update
the worker Bridge binary, including the copy inside a pinned benchmark image.
Pass the flag in the benchmark's Bridge launch arguments. Restarting only
the Hub does not change the workers. The Bridge runtime directory must permit
execution. Use the [regression record](../../postmortem/2026-12-29-proof-compile-timeout.md)
when reproducing the issue.

At worker startup, Bridge resolves installed compilers on its PATH.
The timer skips rocq subcommands other than compile and Lean's
`--server`, `--worker` and `--run` modes. Look for `[PROOF_COMPILE_TIMEOUT]`
in tool output. A direct timeout returns 124. An enclosing make may return
2 and still preserve the diagnostic. A native exit 124 by itself is ambiguous.
A follow-up with a different effective limit refreshes the worker process
and uses the existing native resume path. An individual timeout does not
restart that process.

## Preserving a failed compilation in Bash

A command such as `timeout 300 coqc -q Submission.v 2>&1 | head -60; echo EXIT:$?`
can print `EXIT:0` when head succeeds after the compiler times out. Even with
pipefail enabled, echo normally returns success. With the compiler timer
enabled, Claude Code workers get a per-process Bash PreToolUse hook. It returns
only updated tool input. The CLI retains control of approvals and execution.
The hook does not evaluate shell text or change the model's shorter timeout.

`internal/bridge/proof_pipeline.go:proofPipelineCommand` uses the shell parser
to recognize top-level coqc, rocq compile, lean, make and lake build commands.
It handles head, tail, tee, grep and cat filters, common timeout options,
time, a leading cd with &&, and simple status echoes. A failing compiler
takes precedence over a failing filter. A final status echo reports the
exit code and the shell returns failure. A later statement keeps its own
status and cleanup behavior. The text of the diagnostic is still visible
when intermediate output was cut short. For direct unfiltered invocations,
the compiler launcher alone suffices.

This hook is specific to Claude Code with PreToolUse support. The per-compiler
deadline also applies to Codex. Nested scripts, custom wrappers, unrecognized
filters, complex conditionals and explicit recovery paths retain their normal
shell semantics. A CLI that disables hooks can still mask a failure. In such
cases, explicitly preserve the upstream status, for example in Bash:

```bash
timeout 300 coqc -q Submission.v 2>&1 | head -60
rc=${PIPESTATUS[0]}
printf 'compiler exit %s\n' "$rc"
exit "$rc"
```

Run `go test ./internal/bridge -run 'ProofPipeline|ProofCompile|ExplicitShellTimeout'`
to check both the compiler and the tool-input behavior.
