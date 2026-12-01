import type {
  ChatUsagePage,
  ChatUsageSource,
  ChatUsageState,
  ChatUsageSummary,
  ChatUsageTokens,
  ChatUsageTurn,
} from './types';

export const CHAT_USAGE_SOURCE_CODEX = 'codex-app-server-turn';
export const CHAT_USAGE_SOURCE_ANTIGRAVITY = 'antigravity-acp-turn';
export const CHAT_USAGE_SOURCE_OPENCODE = 'opencode-acp-turn';

export type ChatUsageTokenField = keyof ChatUsageTokens;

export type ChatUsageChartPoint = {
  index: number;
  label: string;
  runId: string;
  promptId: string;
  status: string;
  createdAt: number;
  finishedAt: number;
  model: string | null;
  source: ChatUsageSource | null;
  usageState: ChatUsageState;
  tokens: ChatUsageTokens;
  inputUncached: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  output: number | null;
  unclassifiedKnown: number | null;
  totalValue: number | null;
  knownFloorTotal: number | null;
  placeholderValue: number | null;
  isComplete: boolean;
  isPartial: boolean;
  isUnavailable: boolean;
  isMeasuredZero: boolean;
  hasCompleteBreakdown: boolean;
  hasExactReportedTotal: boolean;
  totalIsLowerBound: boolean;
  missingFields: ChatUsageTokenField[];
};

export type ChatUsageSummaryStatus = {
  isLowerBound: boolean;
  totalIsLowerBound: boolean;
  inputTotalIsLowerBound: boolean;
  outputIsLowerBound: boolean;
  hasBreakdownOnlyPartial: boolean;
  allUnknown: boolean;
  isPartialSessionScope: boolean;
  hasMeasuredZeroTotal: boolean;
  turnCount: number;
  completeTurnCount: number;
  partialTurnCount: number;
  unknownTurnCount: number;
  knownTurnCount: number;
};

export type ChatUsageExportScope = {
  sessionId: string;
  sessionTitle?: string;
  pageIndex: number;
  limit: number;
  hasMore?: boolean;
  nextCursor?: string;
  exportedAt?: string;
};

const BREAKDOWN_MISSING_FIELDS: ChatUsageTokenField[] = [
  'inputUncachedTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'outputTokens',
  'reasoningTokens',
  'totalTokens',
];

export function parseNullableTokenCounter(value: unknown): number | null {
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  ) {
    return value;
  }
  return null;
}

export function emptyChatUsageTokens(): ChatUsageTokens {
  return {
    inputTokens: null,
    inputUncachedTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: null,
  };
}

export function normalizeChatUsageTokens(raw: unknown): ChatUsageTokens {
  if (!raw || typeof raw !== 'object') {
    return emptyChatUsageTokens();
  }
  const source = raw as Record<string, unknown>;
  const tokens: ChatUsageTokens = {
    inputTokens: parseNullableTokenCounter(source.inputTokens),
    inputUncachedTokens: parseNullableTokenCounter(source.inputUncachedTokens),
    cacheReadTokens: parseNullableTokenCounter(source.cacheReadTokens),
    cacheWriteTokens: parseNullableTokenCounter(source.cacheWriteTokens),
    outputTokens: parseNullableTokenCounter(source.outputTokens),
    reasoningTokens: parseNullableTokenCounter(source.reasoningTokens),
    totalTokens: parseNullableTokenCounter(source.totalTokens),
  };
  if (
    tokens.reasoningTokens !== null &&
    tokens.outputTokens !== null &&
    tokens.reasoningTokens > tokens.outputTokens
  ) {
    tokens.reasoningTokens = null;
  }
  return tokens;
}

function hasAnyKnownToken(tokens: ChatUsageTokens): boolean {
  return (
    tokens.inputTokens !== null ||
    tokens.inputUncachedTokens !== null ||
    tokens.cacheReadTokens !== null ||
    tokens.cacheWriteTokens !== null ||
    tokens.outputTokens !== null ||
    tokens.reasoningTokens !== null ||
    tokens.totalTokens !== null
  );
}

function normalizeUsageState(raw: unknown, tokens: ChatUsageTokens): ChatUsageState {
  if (raw === 'complete' || raw === 'partial' || raw === 'unavailable') {
    return raw;
  }
  return hasAnyKnownToken(tokens) ? 'partial' : 'unavailable';
}

function parseNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

function parseOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function normalizeChatUsageTurn(raw: unknown): ChatUsageTurn | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const runId = parseOptionalString(record.runId);
  if (!runId) return null;
  const tokens = normalizeChatUsageTokens(record.tokens);
  const usageState = normalizeUsageState(record.usageState, tokens);
  return {
    runId,
    promptId: typeof record.promptId === 'string' ? record.promptId : '',
    status: typeof record.status === 'string' ? record.status : '',
    createdAt: parseNonNegativeInt(record.createdAt),
    finishedAt: parseNonNegativeInt(record.finishedAt),
    model: parseOptionalString(record.model),
    source: parseOptionalString(record.source),
    usageState,
    tokens,
  };
}

function addKnownCounter(current: number | null, value: number | null): number | null {
  if (value === null) return current;
  return (current ?? 0) + value;
}

export function computeChatUsageSummary(turns: ChatUsageTurn[]): ChatUsageSummary {
  const knownTokens = emptyChatUsageTokens();
  let unknownTurnCount = 0;
  let partialTurnCount = 0;
  for (const turn of turns) {
    if (turn.usageState === 'unavailable') {
      unknownTurnCount += 1;
    } else if (turn.usageState === 'partial') {
      partialTurnCount += 1;
    }
    knownTokens.inputTokens = addKnownCounter(knownTokens.inputTokens, turn.tokens.inputTokens);
    knownTokens.inputUncachedTokens = addKnownCounter(
      knownTokens.inputUncachedTokens,
      turn.tokens.inputUncachedTokens,
    );
    knownTokens.cacheReadTokens = addKnownCounter(knownTokens.cacheReadTokens, turn.tokens.cacheReadTokens);
    knownTokens.cacheWriteTokens = addKnownCounter(
      knownTokens.cacheWriteTokens,
      turn.tokens.cacheWriteTokens,
    );
    knownTokens.outputTokens = addKnownCounter(knownTokens.outputTokens, turn.tokens.outputTokens);
    knownTokens.reasoningTokens = addKnownCounter(knownTokens.reasoningTokens, turn.tokens.reasoningTokens);
    knownTokens.totalTokens = addKnownCounter(knownTokens.totalTokens, turn.tokens.totalTokens);
  }
  return {
    turnCount: turns.length,
    unknownTurnCount,
    partialTurnCount,
    knownTokens,
  };
}

function normalizeChatUsageSummary(raw: unknown, turns: ChatUsageTurn[]): ChatUsageSummary {
  if (!raw || typeof raw !== 'object') {
    return computeChatUsageSummary(turns);
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.turnCount !== 'number' || !Number.isInteger(record.turnCount) || record.turnCount < 0) {
    return computeChatUsageSummary(turns);
  }
  return {
    turnCount: record.turnCount,
    unknownTurnCount: parseNonNegativeInt(record.unknownTurnCount),
    partialTurnCount: parseNonNegativeInt(record.partialTurnCount),
    knownTokens: normalizeChatUsageTokens(record.knownTokens),
  };
}

export function normalizeChatUsagePage(raw: unknown): ChatUsagePage {
  if (!raw || typeof raw !== 'object') {
    return {
      turns: [],
      summary: computeChatUsageSummary([]),
      nextCursor: '',
    };
  }
  const record = raw as Record<string, unknown>;
  const rawTurns = Array.isArray(record.turns) ? record.turns : [];
  const turns: ChatUsageTurn[] = [];
  for (const item of rawTurns) {
    const normalized = normalizeChatUsageTurn(item);
    if (normalized) turns.push(normalized);
  }
  const summary = normalizeChatUsageSummary(record.summary, turns);
  const nextCursor = typeof record.nextCursor === 'string' ? record.nextCursor.trim() : '';
  return { turns, summary, nextCursor };
}

export function computeChatUsagePlaceholderHeight(points: Pick<ChatUsageChartPoint, 'totalValue' | 'knownFloorTotal'>[]): number {
  let maxKnown = 0;
  for (const point of points) {
    const candidate = point.totalValue ?? point.knownFloorTotal;
    if (candidate !== null && candidate > maxKnown) {
      maxKnown = candidate;
    }
  }
  if (maxKnown <= 0) return 16;
  return Math.max(1, Math.round(maxKnown * 0.16));
}

function hasExactReportedTurnTotal(turn: ChatUsageTurn): boolean {
  if (turn.usageState === 'complete') return true;
  return (
    turn.source === CHAT_USAGE_SOURCE_OPENCODE &&
    turn.status === 'succeeded' &&
    turn.tokens.totalTokens !== null
  );
}

function hasReconciledOpenCodeInputOutput(turn: ChatUsageTurn): boolean {
  return (
    turn.source === CHAT_USAGE_SOURCE_OPENCODE &&
    turn.status === 'succeeded' &&
    turn.tokens.inputTokens !== null &&
    turn.tokens.outputTokens !== null &&
    turn.tokens.totalTokens !== null &&
    turn.tokens.inputTokens + turn.tokens.outputTokens === turn.tokens.totalTokens
  );
}

function hasExactReportedTurnInputTotal(turn: ChatUsageTurn): boolean {
  if (turn.usageState === 'complete' && turn.tokens.inputTokens !== null) return true;
  return hasReconciledOpenCodeInputOutput(turn);
}

function hasExactReportedTurnOutput(turn: ChatUsageTurn): boolean {
  if (turn.usageState === 'complete' && turn.tokens.outputTokens !== null) return true;
  return hasReconciledOpenCodeInputOutput(turn);
}

export function projectChatUsageChartPoints(turns: readonly ChatUsageTurn[]): ChatUsageChartPoint[] {
  // Hub returns turns newest-first; charts display chronologically oldest -> newest left-to-right.
  const chronological = [...turns].reverse();
  const basePoints: ChatUsageChartPoint[] = chronological.map((turn, idx) => {
    const { tokens } = turn;
    const inputUncached = tokens.inputUncachedTokens;
    const cacheRead = tokens.cacheReadTokens;
    const cacheWrite = tokens.cacheWriteTokens;
    const output = tokens.outputTokens;

    let unclassifiedInput = 0;
    let hasUnclassifiedInput = false;
    if (inputUncached === null && tokens.inputTokens !== null) {
      if (cacheRead === null) {
        unclassifiedInput = tokens.inputTokens;
        hasUnclassifiedInput = true;
      } else if (tokens.inputTokens >= cacheRead) {
        unclassifiedInput = tokens.inputTokens - cacheRead;
        hasUnclassifiedInput = true;
      }
    }

    let knownStackSum: number | null = null;
    for (const part of [inputUncached, cacheRead, cacheWrite, output]) {
      if (part !== null) {
        knownStackSum = (knownStackSum ?? 0) + part;
      }
    }
    if (hasUnclassifiedInput) {
      knownStackSum = (knownStackSum ?? 0) + unclassifiedInput;
    }

    let unclassifiedKnown: number | null = hasUnclassifiedInput ? unclassifiedInput : null;
    if (tokens.totalTokens !== null) {
      if (knownStackSum === null) {
        unclassifiedKnown = tokens.totalTokens;
      } else if (tokens.totalTokens > knownStackSum) {
        unclassifiedKnown = (unclassifiedKnown ?? 0) + (tokens.totalTokens - knownStackSum);
      }
    }

    const totalValue = tokens.totalTokens;
    const knownFloorTotal = totalValue !== null ? totalValue : knownStackSum;
    const isComplete = turn.usageState === 'complete';
    const isPartial = turn.usageState === 'partial';
    const isUnavailable = turn.usageState === 'unavailable';
    const isMeasuredZero = isComplete && totalValue === 0;
    const hasCompleteBreakdown =
      inputUncached !== null &&
      cacheRead !== null &&
      cacheWrite !== null &&
      output !== null &&
      unclassifiedKnown === null;
    const hasExactReportedTotal = hasExactReportedTurnTotal(turn);
    const totalIsLowerBound = !hasExactReportedTotal && (isPartial || isUnavailable);
    const missingFields = BREAKDOWN_MISSING_FIELDS.filter((field) => tokens[field] === null);

    return {
      index: idx + 1,
      label: `#${idx + 1}`,
      runId: turn.runId,
      promptId: turn.promptId,
      status: turn.status,
      createdAt: turn.createdAt,
      finishedAt: turn.finishedAt,
      model: turn.model,
      source: turn.source,
      usageState: turn.usageState,
      tokens,
      inputUncached,
      cacheRead,
      cacheWrite,
      output,
      unclassifiedKnown,
      totalValue,
      knownFloorTotal,
      placeholderValue: null,
      isComplete,
      isPartial,
      isUnavailable,
      isMeasuredZero,
      hasCompleteBreakdown,
      hasExactReportedTotal,
      totalIsLowerBound,
      missingFields,
    };
  });

  const placeholderHeight = computeChatUsagePlaceholderHeight(basePoints);
  return basePoints.map((point) => ({
    ...point,
    placeholderValue: point.isUnavailable || point.knownFloorTotal === null ? placeholderHeight : null,
  }));
}

export function describeChatUsageSummary(page: ChatUsagePage, pageIndex = 0): ChatUsageSummaryStatus {
  const { summary } = page;
  const isLowerBound = summary.unknownTurnCount > 0 || summary.partialTurnCount > 0;
  const allUnknown = summary.turnCount > 0 && !hasAnyKnownToken(summary.knownTokens);
  const canInspectPageTurns = summary.turnCount > 0 && page.turns.length === summary.turnCount;
  const totalIsLowerBound =
    isLowerBound &&
    (canInspectPageTurns ? page.turns.some((turn) => !hasExactReportedTurnTotal(turn)) : true);
  const inputTotalIsLowerBound =
    isLowerBound &&
    (canInspectPageTurns ? page.turns.some((turn) => !hasExactReportedTurnInputTotal(turn)) : true);
  const outputIsLowerBound =
    isLowerBound &&
    (canInspectPageTurns ? page.turns.some((turn) => !hasExactReportedTurnOutput(turn)) : true);
  const hasBreakdownOnlyPartial = isLowerBound && !totalIsLowerBound && !allUnknown;
  const isPartialSessionScope = pageIndex > 0 || page.nextCursor.length > 0;
  const completeTurnCount = Math.max(
    0,
    summary.turnCount - summary.unknownTurnCount - summary.partialTurnCount,
  );
  const knownTurnCount = Math.max(0, summary.turnCount - summary.unknownTurnCount);
  const hasMeasuredZeroTotal =
    summary.turnCount > 0 && !isLowerBound && summary.knownTokens.totalTokens === 0;
  return {
    isLowerBound,
    totalIsLowerBound,
    inputTotalIsLowerBound,
    outputIsLowerBound,
    hasBreakdownOnlyPartial,
    allUnknown,
    isPartialSessionScope,
    hasMeasuredZeroTotal,
    turnCount: summary.turnCount,
    completeTurnCount,
    partialTurnCount: summary.partialTurnCount,
    unknownTurnCount: summary.unknownTurnCount,
    knownTurnCount,
  };
}

export function formatTokenCount(
  value: number | null | undefined,
  options?: { lowerBound?: boolean; compact?: boolean; digits?: number },
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const prefix = options?.lowerBound ? '≥ ' : '';
  if (options?.compact) {
    const absolute = Math.abs(value);
    const digits = options.digits ?? 1;
    const units = [
      { threshold: 1e12, suffix: 'T' },
      { threshold: 1e9, suffix: 'B' },
      { threshold: 1e6, suffix: 'M' },
      { threshold: 1e3, suffix: 'K' },
    ];
    const unit = units.find((item) => absolute >= item.threshold);
    if (!unit) {
      return `${prefix}${value.toLocaleString('en-US')}`;
    }
    const formatted = (value / unit.threshold)
      .toFixed(absolute >= unit.threshold * 100 ? 0 : digits)
      .replace(/\.0+$/, '');
    return `${prefix}${formatted}${unit.suffix}`;
  }
  return `${prefix}${value.toLocaleString('en-US')}`;
}

export function formatCompactTokenCount(
  value: number | null | undefined,
  lowerBound = false,
): string {
  return formatTokenCount(value, { compact: true, lowerBound });
}

export function isChatStatsUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: unknown }).status;
  if (status !== 404) return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && code.trim().toUpperCase() === 'NOT_FOUND') {
    return false;
  }
  return true;
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildChatUsageExportJSON(page: ChatUsagePage, scope: ChatUsageExportScope): string {
  const status = describeChatUsageSummary(page, scope.pageIndex);
  const nextCursor = scope.nextCursor ?? page.nextCursor;
  const hasMore = Boolean(scope.hasMore ?? nextCursor);
  const partialSessionScope = scope.pageIndex > 0 || hasMore;
  const payload = {
    scope: {
      kind: 'chat-session-page',
      sessionId: scope.sessionId,
      ...(scope.sessionTitle ? { sessionTitle: scope.sessionTitle } : {}),
      pageNumber: scope.pageIndex + 1,
      limit: scope.limit,
      partialSessionScope,
      hasMore,
      nextCursor,
      summaryIsLowerBound: status.isLowerBound,
      ...(scope.exportedAt ? { exportedAt: scope.exportedAt } : {}),
    },
    summary: page.summary,
    turns: page.turns,
  };
  return JSON.stringify(payload, null, 2);
}

export function buildChatUsageExportCSV(page: ChatUsagePage, scope: ChatUsageExportScope): string {
  const nextCursor = scope.nextCursor ?? page.nextCursor;
  const hasMore = Boolean(scope.hasMore ?? nextCursor);
  const pageScope = scope.pageIndex > 0 || hasMore ? 'partial-session-page' : 'full-session-page';
  const pageNumber = scope.pageIndex + 1;
  const header = [
    'pageNumber',
    'pageScope',
    'runId',
    'promptId',
    'status',
    'createdAt',
    'finishedAt',
    'source',
    'model',
    'usageState',
    'inputTokens',
    'inputUncachedTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'outputTokens',
    'reasoningTokens',
    'totalTokens',
  ].join(',');
  const rows = page.turns.map((turn) =>
    [
      csvCell(pageNumber),
      csvCell(pageScope),
      csvCell(turn.runId),
      csvCell(turn.promptId),
      csvCell(turn.status),
      csvCell(turn.createdAt),
      csvCell(turn.finishedAt),
      csvCell(turn.source),
      csvCell(turn.model),
      csvCell(turn.usageState),
      csvCell(turn.tokens.inputTokens),
      csvCell(turn.tokens.inputUncachedTokens),
      csvCell(turn.tokens.cacheReadTokens),
      csvCell(turn.tokens.cacheWriteTokens),
      csvCell(turn.tokens.outputTokens),
      csvCell(turn.tokens.reasoningTokens),
      csvCell(turn.tokens.totalTokens),
    ].join(','),
  );
  return [header, ...rows].join('\n');
}
