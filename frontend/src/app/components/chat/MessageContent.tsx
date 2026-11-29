import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { UIText } from '../../lib/i18n';
import { copyText, escapeBasic, renderMarkdown, type MarkdownCodeBlock } from '../../lib/utils';
import './message-content.css';

type CodePreferences = { wrap?: boolean; expanded?: boolean };

const languageNames = new Map([['isabelle', 'Isabelle'], ['lean', 'Lean'], ['lean4', 'Lean 4'], ['coq', 'Coq'], ['rocq', 'Rocq']]);

function codePreview(source: string) {
  if (source.length <= 1800 && (source.match(/\r\n|\r|\n/g)?.length || 0) < 18) return;
  const firstLines = source.match(/^(?:[^\r\n]*(?:\r\n|\r|\n)){12}/)?.[0] || source;
  return firstLines.slice(0, 1800).replace(/[\uD800-\uDBFF]$/, '');
}

function renderCodeSource(source: string, heading: string, preview = false) {
  return `<pre${preview ? ' data-code-preview' : ' data-code-full'} class="elegant-scrollbar" tabindex="0" aria-label="${escapeBasic(heading)}"><code>${escapeBasic(source)}</code></pre>`;
}

function renderCodeBlock(block: MarkdownCodeBlock, index: number, t: UIText) {
  const language = languageNames.get(block.language.toLowerCase()) || block.language || t.plainCode;
  const heading = block.fileName ? `${block.fileName} · ${language}` : language;
  const preview = codePreview(block.source);
  const expand = preview !== undefined
    ? `<button type="button" data-code-action="expand" aria-expanded="false">${t.expandCode}</button>`
    : '';
  const filePath = block.filePath ? `<details class="markdown-code-path">
    <summary>${t.codeFilePath}</summary>
    <div><span>${escapeBasic(block.filePath)}</span><button type="button" data-code-action="path" aria-live="polite">${t.copy}</button></div>
  </details>` : '';
  return `<figure class="markdown-code-block" data-code-index="${index}"${preview !== undefined ? ' data-collapsed="true"' : ''}>
    <figcaption class="markdown-code-toolbar">
      <span>${block.fileName ? `<strong>${escapeBasic(block.fileName)}</strong> ` : ''}${escapeBasic(language)}</span>
      <div class="markdown-code-controls">
        <button type="button" data-code-action="wrap" aria-pressed="false">${t.wrapCode}</button>
        ${expand}
        <button type="button" data-code-action="copy" aria-live="polite">${t.copy}</button>
      </div>
    </figcaption>
    ${filePath}
    ${preview === undefined ? '' : renderCodeSource(preview, heading, true)}
    ${renderCodeSource(block.source, heading)}
  </figure>`;
}

function applyCodePreferences(figure: HTMLElement, preferences: CodePreferences | undefined, t: UIText) {
  if (preferences?.wrap !== undefined) {
    figure.toggleAttribute('data-wrap', preferences.wrap);
    figure.querySelector('[data-code-action="wrap"]')?.setAttribute('aria-pressed', String(preferences.wrap));
  }
  const expand = figure.querySelector('[data-code-action="expand"]');
  if (expand && preferences?.expanded !== undefined) {
    figure.toggleAttribute('data-collapsed', !preferences.expanded);
    expand.setAttribute('aria-expanded', String(preferences.expanded));
    expand.textContent = preferences.expanded ? t.collapseCode : t.expandCode;
  }
}

export function MessageContent({ content, t }: { content: string; t: UIText }) {
  const root = useRef<HTMLDivElement>(null);
  const codePreferences = useRef(new Map<number, CodePreferences>());
  const { html, blocks } = useMemo(() => {
    const blocks: MarkdownCodeBlock[] = [];
    const html = renderMarkdown(content, (block) => renderCodeBlock(block, blocks.push(block) - 1, t));
    return { html, blocks };
  }, [content, t]);

  useLayoutEffect(() => {
    root.current?.querySelectorAll<HTMLElement>('[data-code-index]').forEach((figure) => {
      applyCodePreferences(figure, codePreferences.current.get(Number(figure.dataset.codeIndex)), t);
    });
  }, [html, t]);

  useEffect(() => {
    const container = root.current;
    if (!container || !blocks.some(({ language }) => language)) return;
    let current = true;
    void import('../../lib/markdownSyntax').then(({ highlightMarkdownCode }) => {
      if (!current) return;
      return Promise.all(Array.from(container.querySelectorAll<HTMLElement>('[data-code-index]'), async (figure) => {
        const block = blocks[Number(figure.dataset.codeIndex)];
        if (!block?.language) return;
        return Promise.all(Array.from(figure.querySelectorAll<HTMLElement>('pre > code'), async (code) => {
          const source = code.parentElement?.hasAttribute('data-code-preview') ? codePreview(block.source) : block.source;
          if (source === undefined) return;
          const highlighted = await highlightMarkdownCode({ language: block.language, source });
          if (highlighted !== undefined && current && container.contains(code)) code.innerHTML = highlighted;
        }));
      }));
    }).catch(() => { /* The escaped source is already displayed. */ });
    return () => { current = false; };
  }, [blocks]);

  async function handleClick(event: React.MouseEvent<HTMLDivElement>) {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-code-action]');
    const figure = button?.closest<HTMLElement>('[data-code-index]');
    if (!button || !figure) return;
    const index = Number(figure.dataset.codeIndex);
    const block = blocks[index];
    if (!block) return;

    if (button.dataset.codeAction === 'copy' || button.dataset.codeAction === 'path') {
      const value = button.dataset.codeAction === 'path' ? block.filePath || '' : block.source;
      const copied = await copyText(value).catch(() => false);
      button.textContent = copied ? t.copied : t.copyCodeFailed;
      return;
    }

    const preferences = codePreferences.current.get(index) || {};
    if (button.dataset.codeAction === 'wrap') preferences.wrap = !preferences.wrap;
    if (button.dataset.codeAction === 'expand') preferences.expanded = !preferences.expanded;
    codePreferences.current.set(index, preferences);
    applyCodePreferences(figure, preferences, t);
  }

  return <div ref={root} onClick={handleClick} className="markdown-reply text-[14px] leading-relaxed text-foreground" dangerouslySetInnerHTML={{ __html: html }} />;
}
