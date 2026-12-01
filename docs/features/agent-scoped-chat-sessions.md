# Agent Scoped CLI Workspaces

## Goal

Chat sessions and orchestration runs should be isolated by CLI endpoint. When
the user switches the selected CLI endpoint in the browser, the visible chat
history, active session, thread id, run state, orchestration timeline, and
sidebar lists should switch to that endpoint's own space.
An explicit chat link opens the named session and preserves its persisted native
thread, including when the session is older than the sidebar's recent list.

## Non-Goals

- Do not migrate SQLite data. `sessions.agent_id` and orchestration
  `agent_id` already exist.
- Do not change Hub-Bridge protocol frames.
- Do not delete or move sessions or orchestration runs across agents.

## Current State

- `internal/store/store.go:Session` already stores `AgentID`.
- `internal/hub/server.go:handleCreateSession` creates sessions for the chosen
  agent.
- `frontend/src/app/pages/Workspace.tsx:Workspace` loads recent sessions and
  restores the active session for the selected agent. Explicit session links
  can open older owned sessions through the exact lookup.
- `frontend/src/app/pages/OrchestrationWorkspace.tsx:OrchestrationWorkspace`
  loads all orchestration runs and previously kept one global active run id, so
  switching endpoints could leave another endpoint's run list and timeline
  visible.

## Design

Partition the recent session and run lists in the frontend:

- Compute `agentSessions` from all loaded sessions where
  `session.agentId === selectedAgent.id`.
- The sidebar groups and searches only `agentSessions`.
- Store the selected session per agent in local storage as
  `codexBridge.activeSessionByAgent`.
- Keep the CLI selector controlled by the persisted `selectedAgentId`. Online
  agents are only a first-load fallback, not a render-time fallback after the
  user chooses a different endpoint.
- Switching agents closes the current chat WebSocket, clears transient chat
  items/run/runner/thread state, then selects that agent's saved session when it
  still exists, otherwise that agent's latest session.
- Late message/run loads and WebSocket frames are ignored unless they still
  match the active session id, so a previous endpoint cannot repopulate the new
  endpoint's empty chat space.
- If the new agent has no sessions, the chat area becomes an empty draft state.
  Sending a prompt creates the first session for that selected agent.
- Deleting the active session selects the next remaining session for the same
  agent, not a session from another agent.
- Resolve `/?sid=<sid>` against the exact existing session. Use
  `GET /api/sessions/{sid}` when the recent list does not contain it. If the
  lookup fails, keep the link visible and show recovery actions. Until the user
  resolves or leaves the link, the browser disables prompt submission and
  opening another chat automatically. Ignore responses that arrive after the
  user has chosen another conversation.
- Compute `agentRuns` from loaded orchestration runs where
  `run.agentId === selectedAgent.id`.
- The orchestration sidebar renders only `agentRuns`.
- Store the selected orchestration run per agent in local storage as
  `codexBridge.activeOrchestrationRunByAgent`.
- Switching agents closes the current orchestration WebSocket, clears transient
  timeline state, then selects that agent's saved run when it still exists,
  otherwise that agent's latest run.
- If the new agent has no orchestration runs, the timeline becomes an empty
  draft state that shows the selected CLI endpoint and "No orchestration runs".
- Starting a new orchestration run uses the currently selected endpoint and
  remembers that run only for that endpoint.

## Data And Protocol Impact

- No SQLite schema change.
- `GET /api/sessions/{sid}` returns `{session}` in the same shape as the list.
  It uses the same owner check as chat history and returns `404` for a foreign
  or missing session.
- The optional `prompt_complete.contentTruncated` flag carries a Bridge-side
  transcript limit to the Hub. A missing flag retains compatibility with
  older Bridges. The Hub persists and broadcasts the same bounded content
  with one visible notice when either side clips the transcript.
- The Hub accepts chat completion only for the active run belonging to the
  authenticated Bridge session. It commits the terminal status, assistant
  message, and native thread binding together. Cancellation selects the run
  from the owned browser session.
- The Hub checks the Bridge assignment before broadcasting orchestration
  approvals. Chat status frames use the same session ownership check as
  chat output. Unsupported frames are ignored.
- The Hub limits buffered chat output by response size, aggregate bytes and
  session count. A turn update must identify the active run by run ID or
  prompt ID before the Hub buffers it or sends it to the browser. When both
  identifiers are present they must agree. Completion, failure and
  cancellation release the active buffer, and reconnects replay only active
  output. When the Hub settles interrupted work after the reconnect grace
  period, it closes persisted chat runs before discarding the Bridge's buffers.
- Streaming buffers retain contiguous UTF-8. When slots fill, live updates and
  final Bridge content still work. If a slot becomes available and only later
  deltas can be retained, the fallback transcript includes a clipping notice.
- Frontend local storage gains `codexBridge.activeSessionByAgent`.
- Frontend local storage gains `codexBridge.activeOrchestrationRunByAgent`.

## Implementation Steps

1. Add local-storage helpers for active session ids by agent.
2. Filter chat session lists by selected agent.
3. Update agent selection to switch active session state.
4. Update create/delete/refresh flows to preserve agent-local selection.
5. Add local-storage helpers for active orchestration run ids by agent.
6. Filter orchestration run lists by selected agent.
7. Update orchestration agent selection to switch active run and timeline state.
8. Wire the exact-session lookup through `internal/hub/server.go:handleGetSession`
   and the workspace's existing chat selection.
9. Build the frontend static assets and run the full verification set.
10. Exercise active run completion and cancellation, duplicate completion
    delivery, and the assigned Bridge approval routing path in Go tests.

## Exit Gates

- Switching CLI endpoints changes the sidebar session list to that endpoint's
  sessions only.
- Switching to an endpoint with no sessions clears the active chat view without
  deleting other sessions.
- Sending a prompt in an empty endpoint space creates a session for that
  endpoint.
- Deleting an active session stays within the selected endpoint's remaining
  sessions.
- Existing WebSocket messages cannot bleed into the newly selected session.
- Switching CLI endpoints on the orchestration page changes the run list and
  timeline to that endpoint's saved run space.
- Switching to an endpoint with no orchestration runs clears the active timeline
  without deleting other endpoints' runs.
- Starting a run from an empty orchestration endpoint space creates the run for
  that selected endpoint.
- An asynchronous refresh started for one endpoint must be ignored after the
  user selects another endpoint; late session/run loads must not restore the
  previous endpoint or overwrite `codexBridge.selectedAgentId`.
- An owned session outside the recent list opens with the same `sid` and native
  thread. A missing or foreign link displays an unavailable state, with no
  socket or prompt directed at a different chat. Cover delayed exact-session
  lookup, refresh, and explicit sidebar selection.
- Full verification passes:
  `/usr/local/go/bin/go test ./...`, `cd frontend && npm run build`,
  `CGO_ENABLED=0 /usr/local/go/bin/go build -ldflags "-s -w" -o bin/codex-bridge .`,
  and `make doc-lint`.

## Reviewer Q&A

**Q1: Why filter in frontend instead of adding `GET /api/sessions?agentId=`?**

A: The existing API already returns `agentId` per session, and all session detail
endpoints enforce ownership by session id. Frontend partitioning achieves the
agent-local recent-list behavior. Explicit links use a separate exact lookup.

**Q2: What happens to old mixed sessions?**

A: They remain unchanged and appear under the CLI endpoint stored in their
existing `sessions.agent_id`.

**Q3. What if an older Hub lacks the lookup route?** The recent list can still
resolve an exact owned match. When the target cannot be resolved, the browser
keeps the link unavailable and offers an explicit way back to the chat list.
