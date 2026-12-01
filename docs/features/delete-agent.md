# Delete CLI Endpoint

## Goal

Users can remove a CLI endpoint from the settings modal after adding it. Deleted
agents disappear from agent selectors, and an online Bridge connection for that
agent is asked to shut down before its Hub connection is closed.

## Non-Goals

- Delete historical chat sessions, messages, orchestration runs, or events.
- Kill arbitrary local OS processes unrelated to the selected Bridge endpoint.
- Remove all user shell artifacts under `~/.codex-bridge`.

## Data And Protocol Impact

- `internal/store.Store.Migrate` adds `agents.deleted_at` for soft deletion.
- `internal/store/store.go:DeleteAgent` soft-deletes the machine, removes its
  consumed enrollment tokens and outstanding machine-bound repair tokens, and
  settles its active work in one SQLite transaction. Session IDs, run IDs and
  prior evidence remain available. In-flight graph attempts become `unknown`.
  Graphs awaiting further dispatch stop until the owner explicitly resumes work.
- Upgrade removes legacy revocation markers and repair tokens still bound to
  deleted machines. Earlier legacy repair tokens did not record their machine.
  Upgrade invalidates unused unbound tokens with the old `repair` label or
  `repair ` prefix, including custom enrollment tokens with those labels. Reissue
  the command when needed. New repair tokens are bound to the original machine in
  both connection modes. Enrollment reserves the legacy marker prefix so it
  cannot become a machine identity.
- `DELETE /api/agents/{agentID}` deletes only agents visible to the current
  user. Admin users may delete any agent visible through the admin listing.
- Hub sends a best-effort `protocol.TypeAgentShutdown` frame through
  `internal/hub/pool.go:ShutdownAgent` before closing the in-memory connection.
- `internal/bridge/client.go:requestShutdown` stops active work, tries to
  disable the generated `systemd --user` service for the endpoint, and exits.
  For `nohup` fallback endpoints, exiting the process is the cleanup action.
- Hub requests shutdown only after the transaction commits. A storage failure
  leaves the machine and its work intact so the owner can retry the deletion.
- Run creation checks machine availability in the same transaction as the first
  durable work records. A pending manual run deletion can finish as part of
  machine settlement.

## Implementation Steps

1. Add the Hub route in `internal/hub/server.go:NewServer`.
2. Add store soft-delete and token-revocation helpers.
3. Filter deleted agents from list and lookup methods.
4. Add a delete icon button in
   `frontend/src/app/components/Settings.tsx:SettingsModal`.
5. Add `protocol.TypeAgentShutdown` and handle it in
   `internal/bridge/client.go:handleEnvelope`.
6. Rebuild embedded static assets.
7. Add store and Hub tests.

## Exit Gates

- `cd frontend && npm run build`
- `/usr/local/go/bin/go test ./...`
- `make doc-lint`
- `make build`
- Check that failed settlement rolls back the deletion and credential changes.
  Check that successful deletion settles in-flight chat and orchestration and
  preserves other machines' enrollment and unbound tokens.

## Reviewer Q&A

**Q: Why soft-delete instead of hard-delete?**

Sessions and orchestration runs reference agents by foreign key. Soft deletion
keeps historical records intact while removing the endpoint from active UI.

**Q: Does this stop the user's local background process?**

If the endpoint is online and was started by the generated connect command, the
Bridge receives `agent_shutdown`, disables its matching `systemd --user`
service, and exits. If the endpoint was started by the `nohup` fallback, the
Bridge exits and is not restarted by ProofBuddy. If the endpoint is offline,
Hub still soft-deletes it and revokes its enrollment and repair credentials.
