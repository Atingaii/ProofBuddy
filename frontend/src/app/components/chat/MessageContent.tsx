import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { UIText } from '../../lib/i18n';
import type { HighlightedCodeNode } from '../../lib/markdownSyntax';
import {
  copyText,
  markdownClasses,
  markdownHeadingClass,
  markdownTableAlignmentClass,
  parseMarkdown,
  type MarkdownBlockNode,
  type MarkdownCodeBlock,
  type MarkdownInlineNode,
} from '../../lib/utils';
import './message-content.css';

type CodePreferences = { wrap?: boolean; expanded?: boolean };

type IndexedMarkdownBlock =
  | Exclude<MarkdownBlockNode, { type: 'code' | 'blockquote' }>
  | { type: 'code'; block: MarkdownCodeBlock; codeIndex: number }
  | { type: 'blockquote'; children: IndexedMarkdownBlock[] };

const languageNames = new Map([
  ['isabelle', 'Isabelle'],
  ['lean', 'Lean'],
  ['lean4', 'Lean 4'],
  ['coq', 'Coq'],
  ['rocq', 'Rocq'],
]);

function codePreview(source: string) {
  if (source.length <= 1800 && (source.match(/\r\n|\r|\n/g)?.length || 0) < 18) return;
  const firstLines = source.match(/^(?:[^\r\n]*(?:\r\n|\r|\n)){12}/)?.[0] || source;
  return firstLines.slice(0, 1800).replace(/[\uD800-\uDBFF]$/, '');
}

function indexMarkdownBlocks(nodes: MarkdownBlockNode[], counter = { next: 0 }): IndexedMarkdownBlock[] {
  return nodes.map((node) => {
    if (node.type === 'code') {
      const codeIndex = counter.next;
      counter.next += 1;
      return { type: 'code', block: node.block, codeIndex };
    }
    if (node.type === 'blockquote') {
      return { type: 'blockquote', children: indexMarkdownBlocks(node.children, counter) };
    }
    return node;
  });
}

function renderHighlightedTokens(nodes: HighlightedCodeNode[]): React.ReactNode {
  return nodes.map((node, index) => {
    if (typeof node === 'string') {
      return <React.Fragment key={index}>{node}</React.Fragment>;
    }
    return (
      <span key={index} className={node.className}>
        {renderHighlightedTokens(node.children)}
      </span>
    );
  });
}

function renderInlineNodes(nodes: MarkdownInlineNode[]): React.ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <React.Fragment key={index}>{node.text}</React.Fragment>;
      case 'code':
        return (
          <code key={index} className={markdownClasses.inlineCode}>
            {node.code}
          </code>
        );
      case 'image':
        return (
          <img
            key={index}
            alt={node.alt}
            src={node.src}
            className={markdownClasses.inlineImage}
          />
        );
      case 'fileReference':
        return (
          <span key={index} className="markdown-file-reference">
            <code>{node.label}</code>
            <code>{node.path}</code>
          </span>
        );
      case 'link':
        return (
          <a
            key={index}
            href={node.href}
            target="_blank"
            rel="noreferrer"
            className={markdownClasses.inlineLink}
          >
            {renderInlineNodes(node.children)}
          </a>
        );
      case 'strong':
        return <strong key={index}>{renderInlineNodes(node.children)}</strong>;
      case 'del':
        return <del key={index}>{renderInlineNodes(node.children)}</del>;
      case 'em':
        return <em key={index}>{renderInlineNodes(node.children)}</em>;
    }
  });
}

function MarkdownCodeBlockView({
  block,
  index,
  preferences,
  onToggleWrap,
  onToggleExpand,
  t,
}: {
  block: MarkdownCodeBlock;
  index: number;
  preferences?: CodePreferences;
  onToggleWrap: (index: number) => void;
  onToggleExpand: (index: number) => void;
  t: UIText;
}) {
  const language = languageNames.get(block.language.toLowerCase()) || block.language || t.plainCode;
  const heading = block.fileName ? `${block.fileName} · ${language}` : language;
  const preview = useMemo(() => codePreview(block.source), [block.source]);
  const wrapped = Boolean(preferences?.wrap);
  const expanded = Boolean(preferences?.expanded);
  const collapsed = preview !== undefined && !expanded;

  const [copyFeedback, setCopyFeedback] = useState<{ source: string; status: 'copied' | 'failed' } | null>(null);
  const [pathFeedback, setPathFeedback] = useState<{ path: string; status: 'copied' | 'failed' } | null>(null);
  const [highlighted, setHighlighted] = useState<{
    language: string;
    source: string;
    full?: HighlightedCodeNode[];
    preview?: HighlightedCodeNode[];
  } | null>(null);

  useEffect(() => {
    if (!block.language || !block.source) return;
    let current = true;
    void import('../../lib/markdownSyntax')
      .then(async ({ highlightMarkdownCodeTokens }) => {
        if (!current) return;
        const [fullTokens, previewTokens] = await Promise.all([
          highlightMarkdownCodeTokens({ language: block.language, source: block.source }),
          preview !== undefined
            ? highlightMarkdownCodeTokens({ language: block.language, source: preview })
            : Promise.resolve(undefined),
        ]);
        if (!current) return;
        if (fullTokens !== undefined || previewTokens !== undefined) {
          setHighlighted({
            language: block.language,
            source: block.source,
            full: fullTokens,
            preview: previewTokens,
          });
        }
      })
      .catch(() => {
        /* Plain text source is already displayed. */
      });
    return () => {
      current = false;
    };
  }, [block.language, block.source, preview]);

  const activeHighlight = highlighted && highlighted.language === block.language && highlighted.source === block.source
    ? highlighted
    : null;
  const copyStatus = copyFeedback && copyFeedback.source === block.source ? copyFeedback.status : null;
  const pathCopyStatus = pathFeedback && pathFeedback.path === (block.filePath || '') ? pathFeedback.status : null;

  async function handleCopyCode() {
    const copied = await copyText(block.source).catch(() => false);
    setCopyFeedback({ source: block.source, status: copied ? 'copied' : 'failed' });
  }

  async function handleCopyPath() {
    const filePath = block.filePath || '';
    const copied = await copyText(filePath).catch(() => false);
    setPathFeedback({ path: filePath, status: copied ? 'copied' : 'failed' });
  }

  return (
    <figure
      className="markdown-code-block"
      data-code-index={index}
      data-collapsed={collapsed ? 'true' : undefined}
      data-wrap={wrapped ? '' : undefined}
    >
      <figcaption className="markdown-code-toolbar">
        <span>
          {block.fileName ? (
            <>
              <strong>{block.fileName}</strong>{' '}
            </>
          ) : null}
          {language}
        </span>
        <div className="markdown-code-controls">
          <button
            type="button"
            data-code-action="wrap"
            aria-pressed={wrapped ? 'true' : 'false'}
            onClick={() => onToggleWrap(index)}
          >
            {t.wrapCode}
          </button>
          {preview !== undefined ? (
            <button
              type="button"
              data-code-action="expand"
              aria-expanded={expanded ? 'true' : 'false'}
              onClick={() => onToggleExpand(index)}
            >
              {expanded ? t.collapseCode : t.expandCode}
            </button>
          ) : null}
          <button
            type="button"
            data-code-action="copy"
            aria-live="polite"
            onClick={handleCopyCode}
          >
            {copyStatus === 'copied' ? t.copied : copyStatus === 'failed' ? t.copyCodeFailed : t.copy}
          </button>
        </div>
      </figcaption>
      {block.filePath ? (
        <details className="markdown-code-path">
          <summary>{t.codeFilePath}</summary>
          <div>
            <span>{block.filePath}</span>
            <button
              type="button"
              data-code-action="path"
              aria-live="polite"
              onClick={handleCopyPath}
            >
              {pathCopyStatus === 'copied' ? t.copied : pathCopyStatus === 'failed' ? t.copyCodeFailed : t.copy}
            </button>
          </div>
        </details>
      ) : null}
      {preview !== undefined ? (
        <pre
          data-code-preview=""
          className="elegant-scrollbar"
          tabIndex={0}
          aria-label={heading}
        >
          <code>
            {activeHighlight?.preview ? renderHighlightedTokens(activeHighlight.preview) : preview}
          </code>
        </pre>
      ) : null}
      <pre
        data-code-full=""
        className="elegant-scrollbar"
        tabIndex={0}
        aria-label={heading}
      >
        <code>
          {activeHighlight?.full ? renderHighlightedTokens(activeHighlight.full) : block.source}
        </code>
      </pre>
    </figure>
  );
}

function renderBlockNodes(
  nodes: IndexedMarkdownBlock[],
  codePreferences: Record<number, CodePreferences>,
  onToggleWrap: (index: number) => void,
  onToggleExpand: (index: number) => void,
  t: UIText,
): React.ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'code':
        return (
          <MarkdownCodeBlockView
            key={`code-${node.codeIndex}`}
            block={node.block}
            index={node.codeIndex}
            preferences={codePreferences[node.codeIndex]}
            onToggleWrap={onToggleWrap}
            onToggleExpand={onToggleExpand}
            t={t}
          />
        );
      case 'table':
        return (
          <div key={index} className={markdownClasses.tableWrap}>
            <table className={markdownClasses.table}>
              <thead>
                <tr>
                  {node.headers.map((header, colIndex) => (
                    <th
                      key={colIndex}
                      className={`${markdownClasses.tableHeadCell} ${markdownTableAlignmentClass(node.alignments[colIndex] || 'left')}`}
                    >
                      {renderInlineNodes(header)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {node.rows.map((row, rowIndex) => {
                  const baseCellClass = rowIndex === node.rows.length - 1
                    ? markdownClasses.tableCell
                    : `${markdownClasses.tableCell} border-b`;
                  return (
                    <tr key={rowIndex}>
                      {row.map((cell, colIndex) => (
                        <td
                          key={colIndex}
                          className={`${baseCellClass} ${markdownTableAlignmentClass(node.alignments[colIndex] || 'left')}`}
                        >
                          {renderInlineNodes(cell)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      case 'heading': {
        const HeadingTag = `h${node.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        return (
          <HeadingTag key={index} className={markdownHeadingClass(node.level)}>
            {renderInlineNodes(node.children)}
          </HeadingTag>
        );
      }
      case 'hr':
        return <hr key={index} className={markdownClasses.horizontalRule} />;
      case 'blockquote':
        return (
          <blockquote key={index} className={markdownClasses.blockquote}>
            {renderBlockNodes(node.children, codePreferences, onToggleWrap, onToggleExpand, t)}
          </blockquote>
        );
      case 'list': {
        const ListTag = node.ordered ? 'ol' : 'ul';
        const markerClass = node.ordered ? 'list-decimal' : 'list-disc';
        return (
          <ListTag key={index} className={`${markdownClasses.list} ${markerClass}`}>
            {node.items.map((item, itemIndex) => (
              <li key={itemIndex} className={markdownClasses.listItem}>
                {item.task ? (
                  <span className={markdownClasses.taskListWrap}>
                    <input
                      type="checkbox"
                      disabled
                      checked={item.task.checked}
                      readOnly
                      className={markdownClasses.taskCheckbox}
                    />{' '}
                    <span>{renderInlineNodes(item.children)}</span>
                  </span>
                ) : (
                  renderInlineNodes(item.children)
                )}
              </li>
            ))}
          </ListTag>
        );
      }
      case 'paragraph':
        return (
          <p key={index} className={markdownClasses.paragraph}>
            {node.lines.map((line, lineIndex) => (
              <React.Fragment key={lineIndex}>
                {lineIndex > 0 ? <br /> : null}
                {renderInlineNodes(line)}
              </React.Fragment>
            ))}
          </p>
        );
    }
  });
}

export function MessageContent({ content, t }: { content: string; t: UIText }) {
  const [codePreferences, setCodePreferences] = useState<Record<number, CodePreferences>>({});
  const blocks = useMemo(() => indexMarkdownBlocks(parseMarkdown(content)), [content]);

  const handleToggleWrap = useCallback((index: number) => {
    setCodePreferences((current) => ({
      ...current,
      [index]: { ...current[index], wrap: !current[index]?.wrap },
    }));
  }, []);

  const handleToggleExpand = useCallback((index: number) => {
    setCodePreferences((current) => ({
      ...current,
      [index]: { ...current[index], expanded: !current[index]?.expanded },
    }));
  }, []);

  return (
    <div className="markdown-reply text-[14px] leading-relaxed text-foreground">
      {renderBlockNodes(blocks, codePreferences, handleToggleWrap, handleToggleExpand, t)}
    </div>
  );
}
