import fs from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('./src/app/lib/utils.ts', import.meta.url), 'utf8');
const start = source.indexOf('export function escapeBasic');
const end = source.indexOf('export function readImageAttachment');

if (start === -1 || end === -1 || end <= start) {
  throw new Error('failed to locate Markdown renderer source');
}

const rendererSource = source
  .slice(start, end)
  .replace(/export (?=(?:function|type) )/g, '');

const context = {};
const { outputText } = ts.transpileModule(
  `${rendererSource}\nglobalThis.renderMarkdown = renderMarkdown;`,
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

function assertIncludes(value, expected) {
  if (!value.includes(expected)) {
    throw new Error(`expected rendered Markdown to include ${expected}`);
  }
}
