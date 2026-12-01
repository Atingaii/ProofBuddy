import hljs from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js';
import type { MarkdownCodeBlock } from './utils';

function proofGrammar(name: string, keyword: string, comment: [string, string], lineComment?: string, literal?: RegExp): LanguageFn {
  return (core) => ({
    name,
    disableAutodetect: true,
    keywords: { keyword },
    contains: [
      core.COMMENT(...comment, { contains: ['self'] }),
      ...(lineComment ? [core.COMMENT(lineComment, '$')] : []),
      core.QUOTE_STRING_MODE,
      core.C_NUMBER_MODE,
      ...(literal ? [{ scope: 'literal', match: literal }] : []),
    ],
  });
}

const proofGrammars = new Map<string, LanguageFn>([
  ['isabelle', proofGrammar('Isabelle', 'session theory imports begin end theories options directories sessions chapter fixes assumes shows definition fun function primrec inductive datatype locale context interpretation lemma theorem corollary proposition proof qed done by apply using unfolding hence thus have from then moreover ultimately obtain show case next simp auto sorry', ['\\(\\*', '\\*\\)'], undefined, /\\<[^>\r\n]+>/)],
  ['lean', proofGrammar('Lean', 'import open namespace section end variable universe abbrev axiom def theorem lemma example instance class structure inductive deriving private protected noncomputable where let in fun match with if then else do by exact apply intro intros have show calc rw simp rfl cases rcases constructor induction omega first aesop sorry', ['/\\-', '\\-/'], '--', /[∀∃∧∨¬→↔≤≥≠λ]/)],
  ['coq', proofGrammar('Coq', 'From Require Import Export Module End Section Context Variable Variables Definition Fixpoint CoFixpoint Inductive Record Class Instance Theorem Lemma Example Corollary Proof Qed Defined Admitted Goal forall exists fun fix match with return end let in if then else intros exact apply rewrite simpl reflexivity induction destruct assumption auto', ['\\(\\*', '\\*\\)'], undefined, /(?:\/\\|\\\/|->|<->)/)],
]);

const grammars = {
  bash: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  css: () => import('highlight.js/lib/languages/css'),
  diff: () => import('highlight.js/lib/languages/diff'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  go: () => import('highlight.js/lib/languages/go'),
  java: () => import('highlight.js/lib/languages/java'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  lua: () => import('highlight.js/lib/languages/lua'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  python: () => import('highlight.js/lib/languages/python'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  rust: () => import('highlight.js/lib/languages/rust'),
  sql: () => import('highlight.js/lib/languages/sql'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

type Grammar = keyof typeof grammars;

const aliases: ReadonlyMap<string, Grammar> = new Map([
  ['sh', 'bash'], ['shell', 'bash'], ['zsh', 'bash'], ['c++', 'cpp'], ['c#', 'csharp'],
  ['cs', 'csharp'], ['patch', 'diff'], ['golang', 'go'], ['js', 'javascript'], ['jsx', 'javascript'],
  ['kt', 'kotlin'], ['md', 'markdown'], ['py', 'python'], ['rb', 'ruby'], ['rs', 'rust'],
  ['ts', 'typescript'], ['tsx', 'typescript'], ['html', 'xml'], ['svg', 'xml'], ['yml', 'yaml'],
]);

export type HighlightedCodeNode =
  | string
  | { className: string; children: HighlightedCodeNode[] };

type HighlightTokenTreeNode =
  | string
  | { scope?: string; children?: HighlightTokenTreeNode[] };

type HighlightTokenTreeEmitter = {
  rootNode?: HighlightTokenTreeNode;
  options?: { classPrefix?: string };
};

const safeHighlightClassTokenPattern = /^[A-Za-z0-9_-]+$/;

function scopeToCSSClass(name: string, prefix: string): string {
  if (name.startsWith('language:')) {
    return name.replace('language:', 'language-');
  }
  if (name.includes('.')) {
    const pieces = name.split('.');
    return [
      `${prefix}${pieces.shift()}`,
      ...pieces.map((piece, index) => `${piece}${'_'.repeat(index + 1)}`),
    ].join(' ');
  }
  return `${prefix}${name}`;
}

function sanitizeHighlightClassName(rawClassName: string): string {
  return rawClassName
    .split(/\s+/)
    .filter((token) => safeHighlightClassTokenPattern.test(token))
    .join(' ');
}

function convertHighlightTree(
  node: HighlightTokenTreeNode | undefined,
  classPrefix: string,
): HighlightedCodeNode[] {
  if (typeof node === 'string') {
    return node ? [node] : [];
  }
  if (!node || !Array.isArray(node.children)) {
    return [];
  }
  const children: HighlightedCodeNode[] = [];
  for (const child of node.children) {
    children.push(...convertHighlightTree(child, classPrefix));
  }
  if (!node.scope) {
    return children;
  }
  const className = sanitizeHighlightClassName(scopeToCSSClass(node.scope, classPrefix));
  if (!className) {
    return children;
  }
  return [{ className, children }];
}

async function resolveHighlightLanguage(language: string): Promise<string | undefined> {
  const label = language.toLowerCase();
  const formal = label === 'lean4' ? 'lean' : label === 'rocq' ? 'coq' : label;
  const proof = proofGrammars.get(formal);
  if (proof) {
    if (!hljs.getLanguage(formal)) hljs.registerLanguage(formal, proof);
    return formal;
  }
  const grammar = aliases.get(label) || label;
  if (!Object.hasOwn(grammars, grammar)) return undefined;
  if (!hljs.getLanguage(grammar)) {
    const { default: definition } = await grammars[grammar as Grammar]();
    if (!hljs.getLanguage(grammar)) hljs.registerLanguage(grammar, definition);
  }
  return grammar;
}

export async function highlightMarkdownCode({ source, language }: MarkdownCodeBlock) {
  if (!source || source.length > 24_000) return;
  const resolved = await resolveHighlightLanguage(language);
  if (!resolved) return;
  return hljs.highlight(source, { language: resolved, ignoreIllegals: true }).value;
}

export async function highlightMarkdownCodeTokens({ source, language }: MarkdownCodeBlock): Promise<HighlightedCodeNode[] | undefined> {
  if (!source || source.length > 24_000) return;
  const resolved = await resolveHighlightLanguage(language);
  if (!resolved) return;
  const result = hljs.highlight(source, { language: resolved, ignoreIllegals: true });
  const emitter = result._emitter as unknown as HighlightTokenTreeEmitter | undefined;
  if (!emitter?.rootNode) return;
  const classPrefix = typeof emitter.options?.classPrefix === 'string' ? emitter.options.classPrefix : 'hljs-';
  return convertHighlightTree(emitter.rootNode, classPrefix);
}
