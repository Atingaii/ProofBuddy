import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('./src/app/lib/utils.ts', import.meta.url), 'utf8');
const start = source.indexOf('export function escapeBasic');
const end = source.indexOf('export function readImageAttachment');

if (start === -1 || end === -1 || end <= start) {
  throw new Error('failed to locate Markdown renderer source');
}

const rawRendererSection = source.slice(start, end);
const rendererSource = rawRendererSection
  .replace(/export (?=(?:function|type|const) )/g, '');

const context = { URL };
const { outputText } = ts.transpileModule(
  `${rendererSource}
globalThis.escapeBasic = escapeBasic;
globalThis.markdownClasses = markdownClasses;
globalThis.markdownHeadingClass = markdownHeadingClass;
globalThis.markdownTableAlignmentClass = markdownTableAlignmentClass;
globalThis.parseMarkdown = parseMarkdown;
globalThis.parseInlineMarkdown = parseInlineMarkdown;
globalThis.renderInlineMarkdown = renderInlineMarkdown;
globalThis.renderMarkdown = renderMarkdown;`,
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2020,
    },
  },
);
vm.runInNewContext(outputText, context);

const html = context.renderMarkdown(`# Title

| Path | Purpose |
| --- | --- |
| \`internal/web/static\` | Embedded UI |

- **bold**
- _emphasis_

> quoted

<script>alert(1)</script>

[docs](https://example.com)

\`\`\`ts
const value = "<safe>";
\`\`\`
`);

assertIncludes(html, '<table');
assertIncludes(html, '<thead>');
assertIncludes(html, '<tbody>');
assertIncludes(html, '<th');
assertIncludes(html, '<td');
assertIncludes(html, '<h1');
assertIncludes(html, '<ul');
assertIncludes(html, '<blockquote');
assertIncludes(html, '<strong>bold</strong>');
assertIncludes(html, '<em>emphasis</em>');
assertIncludes(html, 'href="https://example.com"');
assertIncludes(html, '&lt;script&gt;alert(1)&lt;/script&gt;');
assertIncludes(html, 'const value = &quot;&lt;safe&gt;&quot;');

if (html.includes('<script>')) {
  throw new Error('raw script tag was rendered');
}

const compactFenceHTML = context.renderMarkdown('```textHWQ_U/,\n```');
assertIncludes(compactFenceHTML, '<pre');
assertIncludes(compactFenceHTML, 'HWQ_U/,');
if (compactFenceHTML.includes('textHWQ_U/,')) {
  throw new Error('compact text fence leaked the info prefix into rendered code');
}

const normalFenceHTML = context.renderMarkdown('```text\nHWQ_U/,\n```');
assertIncludes(normalFenceHTML, 'HWQ_U/,');

const openCompactFenceHTML = context.renderMarkdown('```textHWQ_U/,前端在渲染时还是会出现这样的小问题');
assertIncludes(openCompactFenceHTML, '<pre');
assertIncludes(openCompactFenceHTML, 'HWQ_U/,前端在渲染时还是会出现这样的小问题');
if (openCompactFenceHTML.includes('textHWQ_U/,')) {
  throw new Error('open compact text fence leaked the info prefix into rendered code');
}

const workspaceOutput = context.renderMarkdown('### [Euclid.thy](/home/worker/Euclid.thy)');
assertIncludes(workspaceOutput, 'markdown-file-reference');
assertIncludes(workspaceOutput, '/home/worker/Euclid.thy');
if (workspaceOutput.includes('href=')) throw new Error('remote workspace paths are not browser links');

const originalCode = '\r\n\tlet value = "\\n";  \r\n\r\n';
const copyBlocks = [];
context.renderMarkdown(`### [script.ts](/home/worker/script.ts)\r\n\r\n\`\`\`ts\r\n${originalCode}\`\`\``, (block) => {
  copyBlocks.push(block);
  return '';
});
if (copyBlocks.length !== 1 || copyBlocks[0].source !== originalCode || copyBlocks[0].language !== 'ts'
  || copyBlocks[0].fileName !== 'script.ts' || copyBlocks[0].filePath !== '/home/worker/script.ts') {
  throw new Error('code fence did not preserve the exact source, info string and workspace file name');
}

const fileSource = '### [ROOT](/home/worker/ROOT)\n\n```text\nsession Proof = HOL +\n  theories Euclid\n```';
const folded = context.renderMarkdown(fileSource);
assertIncludes(folded, 'data-language="isabelle"');
assertIncludes(folded, '/home/worker/ROOT');
if (folded.includes('<h3')) throw new Error('identical code heading was repeated');

const customFileTitle = context.renderMarkdown(fileSource.replace('[ROOT]', '[Session configuration]'));
assertIncludes(customFileTitle, '<h3');
assertIncludes(customFileTitle, 'Session configuration');
assertIncludes(customFileTitle, 'data-language="isabelle"');

const inferredCode = [
  ['```\ntheory Euclid\n  imports Main\nbegin\nend\n```', 'isabelle'],
  ['```Euclid.thy\nlemma test: True by simp\n```', 'isabelle', 'Euclid.thy'],
  ['```\ntheorem same : True := by\n  trivial\n```', 'lean'],
  ['```\nLemma same : True.\nProof.\n  exact I.\nQed.\n```', 'coq'],
  ['[test.go](/tmp/test.go)\n```text\nfunc main() {}\n```', 'go', 'test.go'],
  ['```ts linenos\nconst x = 1;\n```', 'ts'],
  ['```\nplaceholder\n```', ''],
];
for (const [input, language, fileName] of inferredCode) {
  const blocks = [];
  context.renderMarkdown(input, (block) => { blocks.push(block); return ''; });
  if (blocks.length !== 1 || blocks[0].language !== language || blocks[0].fileName !== fileName) {
    throw new Error(`unexpected inferred language or filename for ${input}`);
  }
}

const joined = context.renderMarkdown('已完成。## 最终结论Isabelle/HOL 证明成立。\n> 保留引用。## 最终结论\n\n```text\n保留源码。## 最终结论\n```\n\n例子 `先输入。## 最终结论`');
assertIncludes(joined, '>最终结论</h2>');
assertIncludes(joined, '>Isabelle/HOL 证明成立。</p>');
assertIncludes(joined, '保留引用。## 最终结论');
assertIncludes(joined, '保留源码。## 最终结论');
assertIncludes(joined, '先输入。## 最终结论</code>');
if ((joined.match(/<h2/g) || []).length !== 1) throw new Error('headings in code or a quote were changed');

const saved = context.renderMarkdown('```isabelletheory Euclid\n  by simp```\n\n## 最终测试结果\n- 通过');
assertIncludes(saved, 'data-language="isabelle">theory Euclid\n  by simp</code>');
assertIncludes(saved, '<h2');
assertIncludes(saved, '>通过</li>');

const quoted = [];
context.renderMarkdown('> ~~~lean\r\n>   exact h\r\n> ~~~\r\n\r\nDone', (block) => { quoted.push(block); return ''; });
if (quoted.length !== 1 || quoted[0].source !== '  exact h\r\n' || quoted[0].language !== 'lean') {
  throw new Error('quoted fence did not retain its source and language');
}

const nested = context.renderMarkdown('````markdown\n```python\npass\n```\n````\n\n## Completion');
assertIncludes(nested, 'data-language="markdown">```python\npass\n```\n</code>');
assertIncludes(nested, '<h2');

const literalFence = context.renderMarkdown('```text\nliteral```\n\n## Still source\n```\n\n## Completion');
assertIncludes(literalFence, 'literal```\n\n## Still source\n</code>');
if ((literalFence.match(/<h2/g) || []).length !== 1) throw new Error('valid fenced code was mistaken for a joined closing fence');

// 1. Literal marker-like text alongside inline code, workspace refs, images, and links
//    must remain verbatim literal text and never be substituted or alter markup.
const markerInput = 'Before \u0000MD0\u0000 `inline_code` \u0000MD1\u0000 [Euclid.thy](/home/worker/Euclid.thy) ![diagram](https://example.com/diagram.png) [docs](https://example.com/guide) \u0000MD2\u0000';
const markerAST = context.parseInlineMarkdown(markerInput);
assert.equal(markerAST[0].type, 'text');
assert.equal(markerAST[0].text, 'Before \u0000MD0\u0000 ');
assert.equal(markerAST[1].type, 'code');
assert.equal(markerAST[1].code, 'inline_code');
assert.equal(markerAST[2].type, 'text');
assert.equal(markerAST[2].text, ' \u0000MD1\u0000 ');
assert.equal(markerAST[3].type, 'fileReference');
assert.equal(markerAST[3].label, 'Euclid.thy');
assert.equal(markerAST[3].path, '/home/worker/Euclid.thy');
assert.equal(markerAST[5].type, 'image');
assert.equal(markerAST[5].alt, 'diagram');
assert.equal(markerAST[5].src, 'https://example.com/diagram.png');
assert.equal(markerAST[7].type, 'link');
assert.equal(markerAST[7].href, 'https://example.com/guide');
assert.equal(markerAST[8].type, 'text');
assert.equal(markerAST[8].text, ' \u0000MD2\u0000');

const markerHTML = context.renderInlineMarkdown(markerInput);
assertIncludes(markerHTML, 'Before \u0000MD0\u0000 <code');
assertIncludes(markerHTML, '</code> \u0000MD1\u0000 <span class="markdown-file-reference">');
assertIncludes(markerHTML, 'alt="diagram" src="https://example.com/diagram.png"');
assertIncludes(markerHTML, 'href="https://example.com/guide"');
assertIncludes(markerHTML, '</a> \u0000MD2\u0000');
assert.equal((markerHTML.match(/<code /g) || []).length, 1);

const plain = (value) => JSON.parse(JSON.stringify(value));

// 2. Links with underscores, asterisks, tildes, and query parameters preserve exact href.
const complexUrl = 'https://example.com/a_b_c/*x*/~y~?k=1&v=2';
const linkAST = context.parseInlineMarkdown(`[docs](${complexUrl})`);
assert.equal(linkAST.length, 1);
assert.equal(linkAST[0].type, 'link');
assert.equal(linkAST[0].href, complexUrl);
assert.deepEqual(plain(linkAST[0].children), [{ type: 'text', text: 'docs' }]);

const linkHTML = context.renderInlineMarkdown(`[docs](https://example.com/a_b_c?k=1&v=2)`);
assertIncludes(linkHTML, 'href="https://example.com/a_b_c?k=1&amp;v=2"');
assert.equal(linkHTML.includes('<em>'), false);
const starLinkHTML = context.renderInlineMarkdown(`[ref](${complexUrl})`);
assertIncludes(starLinkHTML, 'href="https://example.com/a_b_c/*x*/~y~?k=1&amp;v=2"');
assert.equal(starLinkHTML.includes('<em>'), false);
assert.equal(starLinkHTML.includes('<del>'), false);

// 3. Non-http(s), protocol-relative, and malformed URLs stay literal plain text.
const rejectedLinks = [
  '[proto](//example.com/path)',
  '[mail](mailto:user@example.com)',
  '[ftp](ftp://example.com/archive.tar.gz)',
  '[plain](data:text/plain,hello)',
  '[space](https://example.com/a b)',
  '[tab](https://example.com/a\tb)',
  '[ctl](https://example.com/a\u0000b)',
];
for (const sample of rejectedLinks) {
  const rendered = context.renderInlineMarkdown(sample);
  assert.equal(rendered.includes('href='), false, `unexpected href for ${sample}: ${rendered}`);
  assert.equal(rendered.includes('<a '), false, `unexpected anchor for ${sample}: ${rendered}`);
}

// Image URL validation: allow https/http/blob/safe base64 raster data URLs, reject others.
const allowedImages = [
  '![photo](https://example.com/a_b.png)',
  '![http](http://example.com/pic.jpg)',
  '![blob](blob:https://example.com/550e8400-e29b-41d4-a716-446655440000)',
  '![tiny](data:image/png;base64,iVBORw0KGgo=)',
];
for (const sample of allowedImages) {
  const rendered = context.renderInlineMarkdown(sample);
  assertIncludes(rendered, '<img ');
}
const rejectedImages = [
  '![proto](//example.com/a.png)',
  '![svg](data:image/svg+xml;base64,PHN2Zz4=)',
  '![space](https://example.com/a b.png)',
  '![ctl](blob:https://example.com/id\u0007)',
];
for (const sample of rejectedImages) {
  const rendered = context.renderInlineMarkdown(sample);
  assert.equal(rendered.includes('<img'), false, `unexpected img for ${sample}: ${rendered}`);
}

// 4. Nested inline formatting, snake_case preservation, and no nested links.
const nestedBoldCode = context.renderInlineMarkdown('**bold `code`** and **bold `a**b` end**');
assertIncludes(nestedBoldCode, '<strong>bold <code');
assertIncludes(nestedBoldCode, '>code</code></strong>');
assertIncludes(nestedBoldCode, '>a**b</code> end</strong>');

const boldLink = context.renderInlineMarkdown('[**bold link**](https://example.com)');
assertIncludes(boldLink, 'href="https://example.com"');
assertIncludes(boldLink, '><strong>bold link</strong></a>');

const noNestedLinks = context.renderInlineMarkdown('[outer [inner](https://b.example)](https://a.example)');
assert.equal((noNestedLinks.match(/<a /g) || []).length, 1);
assertIncludes(noNestedLinks, 'href="https://a.example"');
assertIncludes(noNestedLinks, 'outer [inner](https://b.example)</a>');

const snakeCase = context.renderInlineMarkdown('keep snake_case_name and _italic_ and *star* and ~~gone~~');
assertIncludes(snakeCase, 'keep snake_case_name and <em>italic</em> and <em>star</em> and <del>gone</del>');
assert.equal(snakeCase.includes('<em>case</em>'), false);

// Workspace file reference strips optional single backticks on label safely.
const backtickFileRef = context.parseInlineMarkdown('[`Model.thy`](/home/worker/Model.thy)');
assert.deepEqual(plain(backtickFileRef), [
  { type: 'fileReference', label: 'Model.thy', path: '/home/worker/Model.thy' },
]);

// Bounded recursion depth prevents deep delimiter nesting from overflowing.
const deepDelims = '**'.repeat(40) + 'core' + '**'.repeat(40);
const deepInline = plain(context.parseInlineMarkdown(deepDelims));
assert.ok(Array.isArray(deepInline) && deepInline.length > 0);
const deepQuotes = '> '.repeat(40) + 'deep quote';
const deepBlocks = plain(context.parseMarkdown(deepQuotes));
assert.ok(Array.isArray(deepBlocks) && deepBlocks.length > 0);

// Linear-time scanning on long lines with repeated unmatched delimiters, brackets, and parens.
const linearCases = [
  ['unmatched stars', ' *a'.repeat(4000)],
  ['unmatched underscores', ' _a'.repeat(4000)],
  ['unmatched brackets', '['.repeat(4000) + ']'],
  ['unmatched parens', '[a]('.repeat(3000)],
  ['unmatched bold + parens', '**x ' + '[a]('.repeat(2000)],
];
for (const [label, sample] of linearCases) {
  const startedAt = Date.now();
  const parsed = plain(context.parseInlineMarkdown(sample));
  const elapsedMs = Date.now() - startedAt;
  assert.deepEqual(parsed, [{ type: 'text', text: sample }], `expected literal text for ${label}`);
  assert.ok(elapsedMs < 200, `expected linear-time inline scan for ${label}, took ${elapsedMs}ms`);
}
// Multiline direct parseInlineMarkdown resets per-line single-delimiter caches cleanly.
const multilineInline = context.renderInlineMarkdown(' *unclosed\n *closed*');
assertIncludes(multilineInline, ' *unclosed\n <em>closed</em>');

// Trailing unclosed backticks (common during streaming or literal prose) must never
// suppress earlier valid inline code spans on the same line or earlier lines.
const streamingWithLink = context.renderInlineMarkdown('[docs](https://example.com) run `npm test` then `npm');
assertIncludes(streamingWithLink, 'href="https://example.com"');
assertIncludes(streamingWithLink, '>npm test</code> then `npm');

const codeInsideUnclosedTail = context.renderInlineMarkdown('[a] `**bold**` `unclosed');
assertIncludes(codeInsideUnclosedTail, '>**bold**</code> `unclosed');
assert.equal(codeInsideUnclosedTail.includes('<strong>'), false);

const unclosedBoldWithCode = context.renderInlineMarkdown('**unclosed `code` `unclosed');
assertIncludes(unclosedBoldWithCode, '**unclosed <code');
assertIncludes(unclosedBoldWithCode, '>code</code> `unclosed');

const unclosedStarWithCode = context.renderInlineMarkdown('*unclosed `code` `unclosed');
assertIncludes(unclosedStarWithCode, '*unclosed <code');
assertIncludes(unclosedStarWithCode, '>code</code> `unclosed');

const multilineBacktickTail = context.renderInlineMarkdown('[x `code`\n`unclosed');
assertIncludes(multilineBacktickTail, '>code</code>\n`unclosed');

const adjacentBacktickPrefix = context.renderInlineMarkdown('``a`');
assertIncludes(adjacentBacktickPrefix, '`<code');
assertIncludes(adjacentBacktickPrefix, '>a</code>');

// 5. Structured parseMarkdown AST verification across block constructs.
const structuredAST = plain(context.parseMarkdown(`# Overview

Paragraph line one
Paragraph line two

---

| Key | Value | Align |
| :--- | :---: | ---: |
| \`a|b\` | **ok** | 42 |

- [x] Done task
- [ ] Pending task

1. First
2. Second

> Nested quote
>
> \`\`\`ts
> const n = 1;
> \`\`\`
`));
assert.deepEqual(
  structuredAST.map((block) => block.type),
  ['heading', 'paragraph', 'hr', 'table', 'list', 'list', 'blockquote'],
);
assert.equal(structuredAST[0].level, 1);
assert.equal(structuredAST[1].lines.length, 2);
assert.deepEqual(structuredAST[3].alignments, ['left', 'center', 'right']);
assert.equal(structuredAST[3].rows[0][0][0].type, 'code');
assert.equal(structuredAST[3].rows[0][0][0].code, 'a|b');
assert.equal(structuredAST[4].ordered, false);
assert.deepEqual(structuredAST[4].items.map((item) => item.task), [{ checked: true }, { checked: false }]);
assert.equal(structuredAST[5].ordered, true);
assert.deepEqual(structuredAST[6].children.map((block) => block.type), ['paragraph', 'code']);
assert.equal(structuredAST[6].children[1].block.language, 'ts');

// 6. Verify structured syntax highlighting tokens preserve exact source text and safe class names.
const syntaxSource = fs.readFileSync(new URL('./src/app/lib/markdownSyntax.ts', import.meta.url), 'utf8');
assertIncludes(syntaxSource, 'export async function highlightMarkdownCodeTokens');
const syntaxTranspiled = ts.transpileModule(syntaxSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(
  /(['"])(highlight\.js\/[^'"]+)\1/g,
  (_match, _quote, spec) => JSON.stringify(import.meta.resolve(spec)),
);
const syntaxMod = await import(`data:text/javascript;base64,${Buffer.from(syntaxTranspiled).toString('base64')}`);
const pySample = 'def example(value):\n    return "<tag>" + value\n';
const pyTokens = await syntaxMod.highlightMarkdownCodeTokens({ language: 'python', source: pySample });
assert.ok(Array.isArray(pyTokens) && pyTokens.length > 0, 'expected structured highlight tokens for python');
const flattenTokens = (nodes) => nodes.map((node) => {
  if (typeof node === 'string') return node;
  assert.match(node.className, /^[A-Za-z0-9_ -]+$/);
  return flattenTokens(node.children);
}).join('');
const collectClasses = (nodes, out = []) => {
  for (const node of nodes) {
    if (typeof node !== 'string') {
      out.push(node.className);
      collectClasses(node.children, out);
    }
  }
  return out;
};
assert.equal(flattenTokens(pyTokens), pySample);
assert.ok(collectClasses(pyTokens).some((cls) => cls.includes('hljs-keyword')), 'expected hljs-keyword class');

const isaSample = 'theory Euclid imports Main begin\nlemma demo: True by simp\nend\n';
const isaTokens = await syntaxMod.highlightMarkdownCodeTokens({ language: 'isabelle', source: isaSample });
assert.ok(Array.isArray(isaTokens) && isaTokens.length > 0);
assert.equal(flattenTokens(isaTokens), isaSample);
assert.ok(collectClasses(isaTokens).some((cls) => cls.includes('hljs-keyword')));

// 7. Source-level defensive invariants on Markdown renderer, MessageContent, and shared pages.
assert.equal(rawRendererSection.includes('\\u0000MD'), false, 'utils.ts Markdown section must not use in-band \\u0000MD placeholders');
const messageContentSource = fs.readFileSync(new URL('./src/app/components/chat/MessageContent.tsx', import.meta.url), 'utf8');
assert.equal(messageContentSource.includes('dangerouslySetInnerHTML'), false, 'MessageContent.tsx must not use dangerouslySetInnerHTML');
assert.equal(messageContentSource.includes('.innerHTML'), false, 'MessageContent.tsx must not assign .innerHTML');
assertIncludes(messageContentSource, 'parseMarkdown');
assertIncludes(messageContentSource, 'highlightMarkdownCodeTokens');

const publicShareSource = fs.readFileSync(new URL('./src/app/pages/PublicSharePage.tsx', import.meta.url), 'utf8');
const messageItemSource = fs.readFileSync(new URL('./src/app/components/chat/MessageItem.tsx', import.meta.url), 'utf8');
const snapshotPageSource = fs.readFileSync(new URL('./src/app/pages/ConversationSnapshotPage.tsx', import.meta.url), 'utf8');
assert.equal(publicShareSource.includes('dangerouslySetInnerHTML'), false);
assert.equal(publicShareSource.includes('.innerHTML'), false);
assert.equal(snapshotPageSource.includes('dangerouslySetInnerHTML'), false);
assert.equal(snapshotPageSource.includes('.innerHTML'), false);
assertIncludes(publicShareSource, '<MessageItem');
assertIncludes(publicShareSource, '<OrchestrationTimelineGroupItem');
assertIncludes(messageItemSource, '<MessageContent');

// 8. Verify MessageContent React JSX output preserves DOM structure, hooks, and escaping.
const utilsBridgeModule = `data:text/javascript;base64,${Buffer.from(
  `${ts.transpileModule(rawRendererSection, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText}\nexport async function copyText() { return true; }\n`,
).toString('base64')}`;

const messageContentTranspiled = ts.transpileModule(messageContentSource, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
  },
}).outputText
  .replace(/import\s+['"]\.\/message-content\.css['"];?\s*/g, '')
  .replace(/(['"])react\1/g, JSON.stringify(import.meta.resolve('react')))
  .replace(/(['"])\.\.\/\.\.\/lib\/utils\1/g, JSON.stringify(utilsBridgeModule));

const { MessageContent } = await import(
  `data:text/javascript;base64,${Buffer.from(messageContentTranspiled).toString('base64')}`
);

const longLines = Array.from({ length: 22 }, (_, i) => `line_${i + 1} = ${i + 1}`).join('\n') + '\n';
const jsxSample = [
  '# Proof Summary',
  '',
  'Literal \u0000MD0\u0000 and <tag> and snake_case_value and [**docs**](https://example.com/a_b_c?k=1&v=2) and [proto](//example.com/p)',
  '',
  '### [sample.py](/tmp/sample.py)',
  '',
  '```python',
  'def demo(x):',
  '    return "<ok>"',
  '```',
  '',
  '```python',
  longLines.trimEnd(),
  '```',
  '',
  '> ```lean',
  '> theorem t : True := by trivial',
  '> ```',
  '',
  '- [x] Verified',
  '- [ ] Pending',
].join('\n');

const stubText = {
  plainCode: 'Text',
  wrapCode: 'Wrap',
  expandCode: 'Expand',
  collapseCode: 'Collapse',
  copy: 'Copy',
  copied: 'Copied',
  copyCodeFailed: 'Copy failed',
  codeFilePath: 'File path',
};

const jsxHTML = renderToStaticMarkup(React.createElement(MessageContent, { content: jsxSample, t: stubText }));
assertIncludes(jsxHTML, 'class="markdown-reply text-[14px] leading-relaxed text-foreground"');
assertIncludes(jsxHTML, 'Literal \u0000MD0\u0000 and &lt;tag&gt; and snake_case_value');
assertIncludes(jsxHTML, 'href="https://example.com/a_b_c?k=1&amp;v=2"');
assertIncludes(jsxHTML, '><strong>docs</strong></a>');
assertIncludes(jsxHTML, '[proto](//example.com/p)');
assert.equal(jsxHTML.includes('href="//example.com'), false);
assert.equal(jsxHTML.includes('<em>case</em>'), false);
assertIncludes(jsxHTML, 'data-code-index="0"');
assertIncludes(jsxHTML, '<strong>sample.py</strong>');
assertIncludes(jsxHTML, '<details class="markdown-code-path"><summary>File path</summary><div><span>/tmp/sample.py</span><button type="button" data-code-action="path" aria-live="polite">Copy</button></div></details>');
assertIncludes(jsxHTML, 'data-code-action="wrap" aria-pressed="false"');
assertIncludes(jsxHTML, 'data-code-action="copy" aria-live="polite"');
assertIncludes(jsxHTML, 'data-code-index="1" data-collapsed="true"');
assertIncludes(jsxHTML, 'data-code-action="expand" aria-expanded="false"');
assertIncludes(jsxHTML, 'data-code-preview=""');
assertIncludes(jsxHTML, 'data-code-full=""');
assertIncludes(jsxHTML, 'data-code-index="2"');
assertIncludes(jsxHTML, 'Lean');
assert.match(jsxHTML, /<input[^>]*type="checkbox"[^>]*disabled=""[^>]*checked=""[^>]*\/>/);
assertIncludes(jsxHTML, '&quot;&lt;ok&gt;&quot;');

function assertIncludes(value, expected) {
  if (!value.includes(expected)) {
    throw new Error(`expected rendered Markdown to include ${expected}`);
  }
}
