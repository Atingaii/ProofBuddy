# ADR 034 — Bound individual proof compilations at the worker

Status: proposed

The CLI owns Bash. Observing a tool event and interrupting the native turn
also interrupts the model that needs the result. Bash settings can affect
unrelated commands and can be overridden by the CLI. Instead, opt in on the
private Bridge. Put temporary compiler launchers first on the formal worker's
PATH. Each launcher invokes the same Bridge binary as a local supervisor,
keeps standard streams, limits one compiler process group and returns a
diagnostic through the existing tool result. Do not replay the tool or
close the native session. Do not change Hub, approval or audit policy.

This is a reliability aid, not an enforcement boundary. Absolute paths and
tools which reset PATH can bypass it. See [contract](../features/proof-compile-timeout.md).

## Follow-up — preserve the result of a filtered proof command

In the two HSY trials, an upstream timeout could be hidden by a successful
head or tail. Even after pipefail, a final status echo itself returns zero.
For opted-in Claude Code proof workers use a command-scoped PreToolUse
hook. Parse the Bash command with the existing shell parser. Limit changes
to a trailing proof pipeline or a proof command with a simple status echo.
Keep shell options local to a subshell. Preserve the first failing compiler
status even if another filter fails. Print the true status and propagate it
when the pipeline or its status echo is the final result. Do not set a permission decision, change a timeout,
modify a global startup file, or rewrite intentional error recovery.
Tests must observe the tool result delivered to the model. Use short deadlines for offline regression tests and a separate
real-time, one-hour recovery drill with the archived source. Keep both
previous trial records unchanged.
