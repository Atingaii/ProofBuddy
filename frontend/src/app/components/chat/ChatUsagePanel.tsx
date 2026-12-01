import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Info,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  buildChatUsageExportCSV,
  buildChatUsageExportJSON,
  CHAT_USAGE_SOURCE_ANTIGRAVITY,
  CHAT_USAGE_SOURCE_CODEX,
  CHAT_USAGE_SOURCE_OPENCODE,
  describeChatUsageSummary,
  formatTokenCount,
  projectChatUsageChartPoints,
} from '../../lib/chatUsage';
import type { UIText } from '../../lib/i18n';
import type { ChatUsagePage, ChatUsageTurn } from '../../lib/types';
import { cn, copyText } from '../../lib/utils';
import { MobileSurface } from '../MobileSurface';
import { Button } from '../ui';

// Keep recharts strictly out of the initial Workspace bundle until the user opens the inspector.
const LazyChatUsageCharts = lazy(() =>
  import('./ChatUsageCharts').then((mod) => ({ default: mod.ChatUsageCharts })),
);

export type ChatUsagePanelProps = {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  sessionTitle: string;
  page: ChatUsagePage | null;
  pageIndex: number;
  pageLimit: number;
  hasNewerPage: boolean;
  hasOlderPage: boolean;
  loading: boolean;
  error: string;
  timedOut: boolean;
  unsupported: boolean;
  isGenerating: boolean;
  onRefresh: () => void;
  onRetry: () => void;
  onNewerPage: () => void;
  onOlderPage: () => void;
  t: UIText;
};

function formatPageNumberLabel(pageIndex: number, t: UIText): string {
  const num = pageIndex + 1;
  return t.chatUsagePageSuffix
    ? `${t.chatUsagePagePrefix}${num}${t.chatUsagePageSuffix}`
    : `${t.chatUsagePagePrefix} ${num}`;
}

function formatSourceLabel(source: string | null, t: UIText): string {
  if (source === CHAT_USAGE_SOURCE_CODEX) return t.chatUsageSourceCodex;
  if (source === CHAT_USAGE_SOURCE_ANTIGRAVITY) return t.chatUsageSourceAntigravity;
  if (source === CHAT_USAGE_SOURCE_OPENCODE) return t.chatUsageSourceOpenCode;
  return source || t.chatUsageSourceUnreported;
}

function formatStatusLabel(status: string, t: UIText): string {
  switch (status) {
    case 'succeeded':
    case 'completed':
      return t.chatUsageStatusSucceeded;
    case 'failed':
      return t.chatUsageStatusFailed;
    case 'canceled':
      return t.chatUsageStatusCanceled;
    default:
      return status || '—';
  }
}

function formatStateLabel(state: ChatUsageTurn['usageState'], t: UIText): string {
  switch (state) {
    case 'complete':
      return t.chatUsageStateComplete;
    case 'partial':
      return t.chatUsageStatePartial;
    default:
      return t.chatUsageStateUnavailable;
  }
}

function formatTurnTimestamp(unixSec: number): string {
  if (!unixSec) return '—';
  const date = new Date(unixSec * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function usageStateBadgeClass(state: ChatUsageTurn['usageState']): string {
  if (state === 'complete') return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20';
  if (state === 'partial') return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25';
  return 'bg-muted text-muted-foreground border-border';
}

function statusBadgeClass(status: string): string {
  if (status === 'succeeded' || status === 'completed') return 'text-foreground';
  if (status === 'failed') return 'text-destructive';
  return 'text-muted-foreground';
}

export function ChatUsagePanel({
  open,
  onClose,
  sessionId,
  sessionTitle,
  page,
  pageIndex,
  pageLimit,
  hasNewerPage,
  hasOlderPage,
  loading,
  error,
  timedOut,
  unsupported,
  isGenerating,
  onRefresh,
  onRetry,
  onNewerPage,
  onOlderPage,
  t,
}: ChatUsagePanelProps) {
  const [expandedRunIds, setExpandedRunIds] = useState<Record<string, boolean>>({});
  const [copyFeedback, setCopyFeedback] = useState<'' | 'csv-ok' | 'json-ok' | 'fail'>('');

  useEffect(() => {
    setExpandedRunIds({});
    setCopyFeedback('');
  }, [sessionId, pageIndex]);

  const summaryStatus = useMemo(
    () => (page ? describeChatUsageSummary(page, pageIndex) : null),
    [page, pageIndex],
  );
  const chartPoints = useMemo(
    () => (page ? projectChatUsageChartPoints(page.turns) : []),
    [page],
  );

  const pageLabel = formatPageNumberLabel(pageIndex, t);

  const handleCopy = async (format: 'csv' | 'json') => {
    if (!page || !sessionId) return;
    const scope = {
      sessionId,
      sessionTitle,
      pageIndex,
      limit: pageLimit,
      hasMore: Boolean(page.nextCursor),
      nextCursor: page.nextCursor,
      exportedAt: new Date().toISOString(),
    };
    const payload =
      format === 'csv'
        ? buildChatUsageExportCSV(page, scope)
        : buildChatUsageExportJSON(page, scope);
    const ok = await copyText(payload).catch(() => false);
    setCopyFeedback(ok ? (format === 'csv' ? 'csv-ok' : 'json-ok') : 'fail');
    window.setTimeout(() => {
      setCopyFeedback((current) =>
        (format === 'csv' && current === 'csv-ok') ||
        (format === 'json' && current === 'json-ok') ||
        current === 'fail'
          ? ''
          : current,
      );
    }, 1800);
  };

  const toggleCard = (runId: string) => {
    setExpandedRunIds((current) => ({ ...current, [runId]: !current[runId] }));
  };

  return (
    <MobileSurface
      id="chat-usage-inspector"
      open={open}
      onClose={onClose}
      title={t.chatUsageTitle}
      closeLabel={t.chatUsageClose}
      className={cn(
        open
          ? 'hidden md:flex md:flex-col md:w-[360px] lg:w-[380px] 2xl:w-[440px] shrink-0 border-l border-border bg-card/50 min-h-0'
          : 'hidden',
      )}
      bodyClassName="min-h-0 flex flex-1 flex-col"
    >
      {open ? (
        <div className="flex flex-1 min-h-0 flex-col" data-testid="chat-usage-panel">
          <div className="phone-desktop-only h-14 shrink-0 border-b border-border px-4 flex items-center justify-between gap-2 bg-background/80">
            <div className="flex items-center gap-2 min-w-0">
              <BarChart3 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <h2 className="text-sm font-semibold truncate">{t.chatUsageTitle}</h2>
              <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground shrink-0 tabular-nums">
                {pageLabel}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground"
                onClick={onRefresh}
                disabled={loading || !sessionId}
                aria-label={t.refresh}
                title={t.refresh}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground"
                onClick={onClose}
                aria-label={t.chatUsageClose}
                title={t.chatUsageClose}
                data-testid="chat-usage-close"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-3 md:p-4 space-y-3 elegant-scrollbar">
            {isGenerating && (
              <div
                className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
                data-testid="chat-usage-running-banner"
                role="status"
              >
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
                <span className="leading-relaxed">{t.chatUsageRunningNotice}</span>
              </div>
            )}

            {unsupported ? (
              <div
                className="rounded-lg border border-border bg-background p-4 space-y-1.5"
                data-testid="chat-usage-unsupported"
              >
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Info className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>{t.chatUsageUnsupportedTitle}</span>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t.chatUsageUnsupportedBody}
                </p>
              </div>
            ) : error || timedOut ? (
              <div
                className="rounded-lg border border-border bg-background p-4 space-y-3"
                role="alert"
                data-testid="chat-usage-error"
              >
                <p className="text-xs leading-relaxed text-foreground">
                  {timedOut ? t.chatUsageTimeout : error || t.chatUsageFailed}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="gap-1.5"
                  onClick={onRetry}
                  disabled={loading}
                  data-testid="chat-usage-retry"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                  <span>{t.retry}</span>
                </Button>
              </div>
            ) : loading && !page ? (
              <div
                className="flex items-center justify-center gap-2 rounded-lg border border-border bg-background p-6 text-xs text-muted-foreground"
                data-testid="chat-usage-loading"
              >
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>{t.chatUsageLoading}</span>
              </div>
            ) : !page || !summaryStatus || page.turns.length === 0 ? (
              <div
                className="rounded-lg border border-border bg-background p-5 text-center text-xs text-muted-foreground"
                data-testid="chat-usage-empty"
              >
                {t.chatUsageEmpty}
              </div>
            ) : (
              <>
                <div className="space-y-1.5" data-testid="chat-usage-page-scope">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-medium text-foreground tabular-nums">
                        {pageLabel} · {summaryStatus.turnCount} {t.chatUsageFinishedTurnsUnit}
                      </span>
                      <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {t.chatUsagePageScope}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="phone-only h-8 w-8 text-muted-foreground shrink-0"
                      onClick={onRefresh}
                      disabled={loading || !sessionId}
                      aria-label={t.refresh}
                    >
                      <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
                    </Button>
                  </div>
                  {summaryStatus.isPartialSessionScope && (
                    <p
                      className="text-[11px] leading-relaxed text-muted-foreground"
                      data-testid="chat-usage-partial-scope-note"
                    >
                      {t.chatUsagePageScopeNote}
                    </p>
                  )}
                </div>

                {summaryStatus.allUnknown ? (
                  <div
                    className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
                    data-testid="chat-usage-all-unknown-banner"
                  >
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="leading-relaxed">{t.chatUsageAllUnknownNotice}</span>
                  </div>
                ) : summaryStatus.totalIsLowerBound ? (
                  <div
                    className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                    data-testid="chat-usage-lower-bound-banner"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="leading-relaxed">{t.chatUsageLowerBoundBanner}</span>
                  </div>
                ) : summaryStatus.hasBreakdownOnlyPartial ? (
                  <div
                    className="flex items-start gap-2 rounded-lg border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-xs text-sky-900 dark:text-sky-200"
                    data-testid="chat-usage-partial-breakdown-banner"
                  >
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="leading-relaxed">{t.chatUsagePartialBreakdownBanner}</span>
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-2" data-testid="chat-usage-kpi">
                  <div
                    className="rounded-lg border border-border bg-background p-3 space-y-1 min-w-0"
                    data-testid="chat-usage-kpi-total"
                  >
                    <div className="text-[11px] text-muted-foreground">{t.chatUsageTotal}</div>
                    <div className="text-base font-semibold tabular-nums break-all">
                      {formatTokenCount(page.summary.knownTokens.totalTokens, {
                        lowerBound: summaryStatus.totalIsLowerBound,
                      })}
                    </div>
                  </div>

                  <div
                    className="rounded-lg border border-border bg-background p-3 space-y-1 min-w-0"
                    data-testid="chat-usage-kpi-input"
                  >
                    {page.summary.knownTokens.inputUncachedTokens === null &&
                    page.summary.knownTokens.inputTokens !== null ? (
                      <>
                        <div className="text-[11px] text-muted-foreground">{t.chatUsageInputTotal}</div>
                        <div className="text-base font-semibold tabular-nums break-all">
                          {formatTokenCount(page.summary.knownTokens.inputTokens, {
                            lowerBound: summaryStatus.inputTotalIsLowerBound,
                          })}
                        </div>
                        <div className="text-[10px] text-muted-foreground tabular-nums break-all">
                          {t.chatUsageInputUncached}:{' '}
                          {formatTokenCount(page.summary.knownTokens.inputUncachedTokens)}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-[11px] text-muted-foreground">{t.chatUsageInputUncached}</div>
                        <div className="text-base font-semibold tabular-nums break-all">
                          {formatTokenCount(page.summary.knownTokens.inputUncachedTokens, {
                            lowerBound: summaryStatus.isLowerBound,
                          })}
                        </div>
                        <div className="text-[10px] text-muted-foreground tabular-nums break-all">
                          {t.chatUsageInputTotal}:{' '}
                          {formatTokenCount(page.summary.knownTokens.inputTokens, {
                            lowerBound: summaryStatus.inputTotalIsLowerBound,
                          })}
                        </div>
                      </>
                    )}
                  </div>

                  <div
                    className="rounded-lg border border-border bg-background p-3 space-y-1 min-w-0"
                    data-testid="chat-usage-kpi-cache"
                  >
                    <div className="text-[11px] text-muted-foreground">{t.cacheTokens}</div>
                    <div className="space-y-0.5 text-xs tabular-nums">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10px] text-muted-foreground">{t.chatUsageCacheRead}</span>
                        <span className="font-medium">
                          {formatTokenCount(page.summary.knownTokens.cacheReadTokens, {
                            lowerBound: summaryStatus.isLowerBound,
                          })}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10px] text-muted-foreground">{t.chatUsageCacheWrite}</span>
                        <span className="font-medium">
                          {formatTokenCount(page.summary.knownTokens.cacheWriteTokens, {
                            lowerBound: summaryStatus.isLowerBound,
                          })}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div
                    className="rounded-lg border border-border bg-background p-3 space-y-1 min-w-0"
                    data-testid="chat-usage-kpi-output"
                  >
                    <div className="text-[11px] text-muted-foreground">{t.chatUsageOutput}</div>
                    <div className="text-base font-semibold tabular-nums break-all">
                      {formatTokenCount(page.summary.knownTokens.outputTokens, {
                        lowerBound: summaryStatus.outputIsLowerBound,
                      })}
                    </div>
                    <div className="text-[10px] text-muted-foreground tabular-nums break-all">
                      {t.chatUsageReasoningIncl}:{' '}
                      {formatTokenCount(page.summary.knownTokens.reasoningTokens, {
                        lowerBound: summaryStatus.isLowerBound,
                      })}
                    </div>
                  </div>
                </div>

                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {t.chatUsageReasoningNote}
                </p>

                <Suspense
                  fallback={
                    <div className="flex h-[224px] items-center justify-center rounded-lg border border-border bg-background text-xs text-muted-foreground">
                      <RefreshCw className="mr-2 h-3.5 w-3.5 animate-spin" />
                      <span>{t.chatUsageLoading}</span>
                    </div>
                  }
                >
                  <LazyChatUsageCharts points={chartPoints} t={t} />
                </Suspense>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="gap-1 px-2.5"
                      onClick={onNewerPage}
                      disabled={!hasNewerPage || loading}
                      data-testid="chat-usage-newer-page"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>{t.chatUsageNewerPage}</span>
                    </Button>
                    <span className="px-1.5 text-xs text-muted-foreground tabular-nums">
                      {pageLabel}
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="gap-1 px-2.5"
                      onClick={onOlderPage}
                      disabled={!hasOlderPage || loading}
                      data-testid="chat-usage-older-page"
                    >
                      <span>{t.chatUsageOlderPage}</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className={cn(
                        'gap-1 px-2.5',
                        copyFeedback === 'csv-ok' && 'text-emerald-600 dark:text-emerald-400',
                      )}
                      onClick={() => handleCopy('csv')}
                      data-testid="chat-usage-copy-csv"
                    >
                      {copyFeedback === 'csv-ok' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {copyFeedback === 'csv-ok'
                          ? t.chatUsageCopiedCsv
                          : copyFeedback === 'fail'
                            ? t.chatUsageCopyFailed
                            : t.chatUsageCopyCsv}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className={cn(
                        'gap-1 px-2.5',
                        copyFeedback === 'json-ok' && 'text-emerald-600 dark:text-emerald-400',
                      )}
                      onClick={() => handleCopy('json')}
                      data-testid="chat-usage-copy-json"
                    >
                      {copyFeedback === 'json-ok' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {copyFeedback === 'json-ok' ? t.chatUsageCopiedJson : t.chatUsageCopyJson}
                      </span>
                    </Button>
                  </div>
                </div>

                <section className="space-y-2 pt-1">
                  <h3 className="text-xs font-semibold text-foreground">{t.chatUsageDetailsTitle}</h3>

                  {/* Desktop scrollable table */}
                  <div
                    className="hidden md:block overflow-x-auto rounded-lg border border-border bg-background elegant-scrollbar"
                    tabIndex={0}
                    role="region"
                    aria-label={t.chatUsageDetailsTitle}
                    data-testid="chat-usage-table"
                  >
                    <table className="w-full min-w-[700px] text-left text-[11px]">
                      <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                        <tr>
                          <th className="whitespace-nowrap px-2.5 py-2 font-medium">{t.chatUsageColumnTurn}</th>
                          <th className="whitespace-nowrap px-2 py-2 font-medium">{t.chatUsageColumnStatus}</th>
                          <th className="whitespace-nowrap px-2 py-2 font-medium">{t.chatUsageColumnSource}</th>
                          <th className="whitespace-nowrap px-2 py-2 font-medium">{t.chatUsageColumnModel}</th>
                          <th className="whitespace-nowrap px-2 py-2 font-medium">{t.chatUsageColumnState}</th>
                          <th className="whitespace-nowrap px-2 py-2 text-right font-medium">{t.chatUsageInputUncached}</th>
                          <th className="whitespace-nowrap px-2 py-2 text-right font-medium">{t.chatUsageCacheRead}</th>
                          <th className="whitespace-nowrap px-2 py-2 text-right font-medium">{t.chatUsageCacheWrite}</th>
                          <th className="whitespace-nowrap px-2 py-2 text-right font-medium">{t.chatUsageOutput}</th>
                          <th className="whitespace-nowrap px-2.5 py-2 text-right font-medium">{t.chatUsageTotal}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {page.turns.map((turn, index) => {
                          const turnNumber = page.turns.length - index;
                          return (
                            <tr key={turn.runId} className="align-top hover:bg-muted/20" data-run-id={turn.runId}>
                              <td className="whitespace-nowrap px-2.5 py-2 tabular-nums">
                                <div className="font-medium text-foreground">#{turnNumber}</div>
                                <div className="text-[10px] text-muted-foreground">
                                  {formatTurnTimestamp(turn.finishedAt || turn.createdAt)}
                                </div>
                              </td>
                              <td className={cn('whitespace-nowrap px-2 py-2', statusBadgeClass(turn.status))}>
                                {formatStatusLabel(turn.status, t)}
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                                {formatSourceLabel(turn.source, t)}
                              </td>
                              <td className="max-w-[130px] truncate px-2 py-2 font-mono text-[10px]" title={turn.model || '—'}>
                                {turn.model || '—'}
                              </td>
                              <td className="whitespace-nowrap px-2 py-2">
                                <span
                                  className={cn(
                                    'inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium',
                                    usageStateBadgeClass(turn.usageState),
                                  )}
                                >
                                  {formatStateLabel(turn.usageState, t)}
                                </span>
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                                <div>{formatTokenCount(turn.tokens.inputUncachedTokens)}</div>
                                {turn.tokens.inputUncachedTokens === null && turn.tokens.inputTokens !== null && (
                                  <div className="text-[10px] text-muted-foreground">
                                    {t.chatUsageInputTotal}{' '}
                                    <span className="font-medium text-foreground">
                                      {formatTokenCount(turn.tokens.inputTokens)}
                                    </span>
                                  </div>
                                )}
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                                {formatTokenCount(turn.tokens.cacheReadTokens)}
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                                {formatTokenCount(turn.tokens.cacheWriteTokens)}
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                                <div>{formatTokenCount(turn.tokens.outputTokens)}</div>
                                {(turn.tokens.reasoningTokens !== null || turn.tokens.outputTokens !== null) && (
                                  <div className="text-[10px] text-muted-foreground">
                                    {t.chatUsageReasoningIncl} {formatTokenCount(turn.tokens.reasoningTokens)}
                                  </div>
                                )}
                              </td>
                              <td className="whitespace-nowrap px-2.5 py-2 text-right font-medium tabular-nums">
                                {formatTokenCount(turn.tokens.totalTokens)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile expandable cards */}
                  <div className="space-y-2 md:hidden" data-testid="chat-usage-mobile-cards">
                    {page.turns.map((turn, index) => {
                      const turnNumber = page.turns.length - index;
                      const expanded = Boolean(expandedRunIds[turn.runId]);
                      return (
                        <article
                          key={turn.runId}
                          className="rounded-lg border border-border bg-background overflow-hidden"
                          data-run-id={turn.runId}
                        >
                          <button
                            type="button"
                            onClick={() => toggleCard(turn.runId)}
                            aria-expanded={expanded}
                            className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                <span className="font-semibold tabular-nums">#{turnNumber}</span>
                                <span className="text-[11px] text-muted-foreground tabular-nums">
                                  {formatTurnTimestamp(turn.finishedAt || turn.createdAt)}
                                </span>
                                <span className={cn('text-[11px]', statusBadgeClass(turn.status))}>
                                  {formatStatusLabel(turn.status, t)}
                                </span>
                                <span
                                  className={cn(
                                    'inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium',
                                    usageStateBadgeClass(turn.usageState),
                                  )}
                                >
                                  {formatStateLabel(turn.usageState, t)}
                                </span>
                              </div>
                              <div className="truncate text-[11px] text-muted-foreground">
                                {formatSourceLabel(turn.source, t)}
                                {turn.model ? ` · ${turn.model}` : ''}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-xs font-semibold tabular-nums">
                                {formatTokenCount(turn.tokens.totalTokens)}
                              </span>
                              {expanded ? (
                                <ChevronUp className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                              ) : (
                                <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                              )}
                            </div>
                          </button>

                          {expanded && (
                            <div className="border-t border-border bg-muted/20 px-3 py-2.5 text-xs space-y-2">
                              {turn.usageState === 'unavailable' ? (
                                <p className="text-[11px] text-muted-foreground">{t.chatUsageUnavailableHint}</p>
                              ) : (
                                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 tabular-nums">
                                  <div>
                                    {turn.tokens.inputUncachedTokens === null && turn.tokens.inputTokens !== null ? (
                                      <>
                                        <dt className="text-[10px] text-muted-foreground">{t.chatUsageInputTotal}</dt>
                                        <dd className="font-medium">{formatTokenCount(turn.tokens.inputTokens)}</dd>
                                        <dd className="text-[10px] text-muted-foreground">
                                          {t.chatUsageInputUncached}: {formatTokenCount(turn.tokens.inputUncachedTokens)}
                                        </dd>
                                      </>
                                    ) : (
                                      <>
                                        <dt className="text-[10px] text-muted-foreground">{t.chatUsageInputUncached}</dt>
                                        <dd className="font-medium">{formatTokenCount(turn.tokens.inputUncachedTokens)}</dd>
                                      </>
                                    )}
                                  </div>
                                  <div>
                                    <dt className="text-[10px] text-muted-foreground">{t.chatUsageOutput}</dt>
                                    <dd className="font-medium">{formatTokenCount(turn.tokens.outputTokens)}</dd>
                                    {(turn.tokens.reasoningTokens !== null || turn.tokens.outputTokens !== null) && (
                                      <dd className="text-[10px] text-muted-foreground">
                                        {t.chatUsageReasoningIncl} {formatTokenCount(turn.tokens.reasoningTokens)}
                                      </dd>
                                    )}
                                  </div>
                                  <div>
                                    <dt className="text-[10px] text-muted-foreground">{t.chatUsageCacheRead}</dt>
                                    <dd className="font-medium">{formatTokenCount(turn.tokens.cacheReadTokens)}</dd>
                                  </div>
                                  <div>
                                    <dt className="text-[10px] text-muted-foreground">{t.chatUsageCacheWrite}</dt>
                                    <dd className="font-medium">{formatTokenCount(turn.tokens.cacheWriteTokens)}</dd>
                                  </div>
                                </dl>
                              )}
                              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
                                <span>{formatSourceLabel(turn.source, t)}</span>
                                <span className="font-mono text-[10px] break-all">{turn.model || '—'}</span>
                              </div>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      ) : null}
    </MobileSurface>
  );
}
