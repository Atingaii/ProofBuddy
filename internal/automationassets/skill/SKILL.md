---
name: proofbridge
description: Use ProofBuddy (formerly ProofBridge, Codex Bridge or CodexBridge) to check account context and connected endpoints, discover model configurations, run project verification, manage defaults, or inspect task questions and results.
metadata:
  version: "1"
---

# ProofBuddy

ProofBuddy is the current name of the service. ProofBridge, Codex Bridge and CodexBridge are aliases for the same workflow.
Use the configured `proofbridge` MCP server. The Hub manages the account,
configuration, task history and email. The user's selected Bridge owns the project
and runs the selected native agents and project tools.

For account or endpoint queries, use the discovery tools and report the findings.
Start project work only when the user requests it.

If `PROOFBRIDGE_MANAGED_WORKER=1`, do not invoke this entrypoint, create a nested
ProofBuddy run, or bypass the disabled MCP through shell/HTTP. Complete the assigned
local worker task instead. Do not change CLI permissions or disable other MCP servers.

## Select and submit

1. Call `proofbridge_get_context`. Resolve the user's endpoint, model options, execution
   preset and preferences with the discovery tools. Reuse an unambiguous saved default.
   Model presets, named execution presets and `profile=formal-proof` have different meanings.
   For a project or requirement question, use `proofbridge_list_projects` and
   `proofbridge_get_project` when the server advertises them.
   For engineering guidance, `proofbridge_search_project_knowledge` returns approved sources for the selected project. Cite the returned versions.
   To suggest routing work to an existing project task, use its current requirement version
   with `proofbridge_propose_project_route`. Give the user the proposal ID and its review state.
2. Apply explicit choices over project defaults, then account defaults.
   If several endpoints/projects match without a selection, ask which one.
   For an unsupported model, effort or verifier, explain the available choices;
   do not silently replace it. MCP access does not provide model credentials or credits.
3. Ask the target Bridge to read the project's README as part of the task prompt.
   A local README can help interpret a same-machine request, but do not assume the CLI's
   current directory belongs to a different endpoint. The actual workspace is on the selected Bridge.
4. Use `proofbridge_preview_run` to resolve the configuration. Pass a collaboration template
   when the user selects one and model options advertise it for the endpoint. Report the
   resolved endpoint, template or worker pair, profile, verification mode and participant
   settings. Treat `nativeDefault` as the CLI default and leave missing settings unspecified.
   Continue directly to submission after a successful preview.
5. Call `proofbridge_start_run` with one stable `clientRequestId` for this action.
   On a lost reply, repeat the same arguments and key. Do not generate another key/run
   because a timeout or disconnect left acceptance uncertain.
6. Show the accepted `runId`, `submissionId`, actual endpoint/configuration and notification
   state. Accepted does not mean the proof passed.

## Observe or leave running

For “email me when done”, choose `background-mail` monitoring and check that completion
and attention notifications are ready. Check `mailDeliveryMode`: `preview` sends only to
a local preview inbox, so explain that external email is unavailable. If the address or
service setup is missing, explain the personal-center action before submitting; do not
promise an unavailable notification.
After acceptance, return control. The Hub sends email without keeping this CLI open.

For “wait here”, choose `interactive` and bounded `proofbridge_wait_run` calls.
Use returned cursors and limits for events. A wait timeout or canceled observation does not
cancel the task. Call `proofbridge_cancel_run` when the user asks to stop the work.

Closing the submitting CLI leaves accepted work running. The execution machine, its Bridge,
and its connection/VPN to the Hub must remain available. Attention email can link back to a
later approval or question; it does not automatically answer or grant permission.

## Continue and interact

- For a finished task, use `proofbridge_continue_run` with `operation=follow_up`,
  retaining the `runId`, endpoint and native context. A new top-level submission gets
  its own stable request key and `submissionId`.
- For a supported running-task instruction, use `operation=live_instruction` with the
  required message identity and explicit delivery mode. Preserve queued/delivered/unknown
  receipts. A rejection is not permission to create another run.
- Query `proofbridge_get_run_interactions` for an authoritative read-only snapshot.
  Do not reconstruct pending questions from old event text.
- Present native questions or command/file approvals to the user. Use
  `proofbridge_respond_run_interaction` to return their answer/decision to the same request.
  Do not convert answers into follow-up prompts, guess missing answers, or auto-approve.
- For uncertain delivery, call `proofbridge_respond_run_interaction` with `operation=reconcile`.
  Reconciliation can fence an old submission; it is not a read-only poll.
  Never replay unknown delivery as a new answer.
  Retry only after authoritative `not_sent` confirms the old ID is fenced and the request remains open.

## Preferences, results and reports

Save execution presets or persistent preferences when the user asks to remember or change
a default. A per-run override does not change global CLI configuration.
Read current model metadata rather than keeping a permanent model catalog in this skill.

Read `proofbridge_get_run` and the requested submission's evidence before reporting a result.
Keep execution status, verification authority/verdict, and mail status separate.
Mail `sent` means SMTP accepted the message, not that the recipient's inbox received it.
A completed run, exhausted budget, stalled work or compiler exit code alone does not
establish that the requested proof is satisfied. Preserve unmet obligations and checker evidence.
Report unavailable/truncated usage honestly; API-price estimates are not bills.

For history, statistics, notification troubleshooting and the full tool map, read
[the tool reference](references/tools.md). Missing MCP access should lead to the site's
personal-center setup/VPN instructions, not shell workarounds or credential requests.
