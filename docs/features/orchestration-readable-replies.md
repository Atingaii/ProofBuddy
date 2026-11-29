# Readable Orchestration Replies

## Goals

- Keep the run timeline readable as a conversation. Show user input, agent
  responses, actionable requests, independent review outcomes, and the conclusion.
- Make internal handoffs, steps, and command details accessible on demand.
  Preserve evidence and show pending approvals, questions and material errors.
- Render Markdown and code with intact line boundaries in both live and saved
  runs. Keep long content within the message card on narrow screens.
- Let desktop readers reclaim space by collapsing or resizing either sidebar.
  Keep history and configuration available as drawers on phones.

## Scope

The view uses existing event roles, types and status data. Commands and internal
collaboration stay available to authorized viewers in collapsed activity.
The events API adds a page-boundary hint for clipped replies. This presentation
change uses existing run history, share scope, run ID, follow-up endpoint and
approval semantics. It needs no database or Bridge upgrade. Transcript content
and runner routing are outside the scope of the layout controls.
Rendering cannot restore content missing from persisted text. Code and output
copy actions preserve the displayed source bytes and their original indentation.

## Implementation

1. Preserve meaningful whitespace when assembling streaming fragments. Use
   complete final turn answers where the event supplies them.
2. Keep recognized internal events behind disclosures. Remove valid plan tags
   from agent prose while preserving the narrative and code literals. Present
   structured independent verdicts with the corresponding status and reason.
3. Improve Markdown code blocks, Markdown paths, command evidence, and the
   conclusion view. Preserve escaped HTML, readable language labels and recovery
   for incomplete code fences. Show the start of long code before expansion.
   Keep source copying independent of highlighting, wrapping, and preview size.
4. Recover the start of a clipped reply in the requested page response,
   within the limits documented in [loading performance](site-loading-performance.md#initial-history-and-manual-pagination).
5. Give each desktop sidebar its own collapse state and preferred width,
   persisted in the browser. Bound drag and keyboard resize to reserve space
   for the transcript. Use the existing phone drawers.
6. Build the embedded UI and run presentation, history, and Go regression
   checks. Deploy the staged Hub binary with the current binary available for
   rollback and verify the existing run on the website.

## Exit gates

- The supplied historical run renders prose and code in distinct blocks. Raw
  protocol tags and internal relay strings are absent from default agent replies.
- Live fragments and the stored answer converge, including a fence split over
  a blank fragment and legitimately repeated text.
- User actions and verification outcomes stay visible. Activity disclosure
  shows the full command and available output.
- A narrow viewport has no page-level horizontal overflow. Copy preserves
  shell, Isabelle and common language examples including literal escapes.
- The first historical page recovers a clipped reply when its prefix is
  available within the lookback budget. Clean pages keep the single initial read.
- Both sidebars collapse, resize and recover their widths independently.
  The phone history and configuration drawers stay reachable.

## Reviewer Q&A

**How can a reader inspect collaboration details?** Expand the activity for the
relevant round. The default conversation remains readable during live work.

**What does an independent pass mean?** It is the reviewer's recorded outcome.
The overall run state and final conclusion remain distinct.

**What happens at a narrow desktop width?** The sidebar widths are bounded by
available space. Their preferred widths take effect again when space returns.
