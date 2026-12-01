# Markdown Message Rendering

## Goals

Render common Markdown blocks in chat, orchestration, and public transcript
messages through the shared `frontend/src/app/components/chat/MessageContent.tsx`
component. In particular, GitHub-style pipe tables such as:

```markdown
| Path | Purpose |
| --- | --- |
```

must display as tables instead of plain text with `<br>` separators.

The renderer should also cover the common formats produced by Codex and Claude:
headings, paragraphs, unordered and ordered lists, blockquotes, horizontal
rules, fenced code blocks, inline code, strong/emphasis, links, and safe image
Markdown.

Fence rendering preserves the source text for copying. Common explicit language
tags load highlighting on demand, with a plain rendering for other tags.
The orchestration conversation and activity rules are described in
[Readable Orchestration Replies](orchestration-readable-replies.md).

## Non-Goals

- Do not change HTTP endpoints, WebSocket frames, SQLite schema, runners, auth,
  or continuity behavior.
- Do not execute or render arbitrary HTML from model output.
- Do not add a server-side Markdown rendering service.
- Do not make a full CommonMark-compatible parser in this pass.

## Data And Protocol Impact

None. Persisted message content remains plain text Markdown in
`internal/store/store.go:Message`. The change is display-only in
`frontend/src/app/components/chat/MessageContent.tsx:MessageContent` and shared
helpers in `frontend/src/app/lib/utils.ts`.

## Design

`frontend/src/app/lib/utils.ts:parseMarkdown` parses message text into typed
blocks and inline nodes. `frontend/src/app/components/chat/MessageContent.tsx:MessageContent`
renders those nodes as React elements. Literal HTML stays text. The parser
limits nesting and scans incomplete delimiters in bounded passes, including
while streaming. Links accept explicit HTTP or HTTPS. Image nodes also support
blob URLs and raster base64 data. Syntax highlighting supplies text and CSS
class tokens through `frontend/src/app/lib/markdownSyntax.ts:highlightMarkdownCodeTokens`.

Tables are detected as a header row followed by a delimiter row. Delimiter cells
may use `---`, `:---`, `---:`, or `:---:` for left, right, or center alignment.
Rows are split on unescaped pipe characters so inline code such as `` `a|b` ``
does not create extra columns.

## Implementation Steps

1. Add this feature document before code changes.
2. Replace the message component's newline-to-`<br>` path with the shared block
   Markdown renderer.
3. Add CSS classes through Tailwind utility class strings emitted by the
   renderer so tables and other blocks match the existing chat card density.
4. Rebuild `internal/web/static/` with `npm run build` from `frontend/`.
5. Run focused and broad verification gates.

## Exit Gates

- Pipe tables render with `<table>`, `<thead>`, `<tbody>`, `<th>`, and `<td>`.
- Markdown headings, lists, blockquotes, horizontal rules, fenced code blocks,
  inline code, bold, emphasis, links, and safe image syntax render correctly.
- Raw HTML in model output is escaped instead of executed.
- Chat, orchestration, and public share/snapshot transcripts keep using the
  shared message renderer.
- Markdown checks cover literal markup, incomplete delimiters, safe URL
  formatting, React output and fidelity of copied source text.
- `npm run build` refreshes `internal/web/static/`.
- `/usr/local/go/bin/go test ./...`, `make doc-lint`, and `git diff --check`
  pass.

## Reviewer Q&A

**Q: Why not add a Markdown package?**

A: The current app has no Markdown dependency or sanitizer. A small constrained
renderer keeps the security model explicit and avoids rendering arbitrary HTML.

**Q: Does this alter stored conversations?**

A: No. Messages stay stored as Markdown/plain text. Only browser presentation
changes.

**Q: Does this affect follow-up continuity?**

A: No. Chat still reuses the same `sid` and orchestration follow-ups still use
`POST /api/orchestrations/{runID}/prompts`.
