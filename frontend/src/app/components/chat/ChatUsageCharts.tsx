import React, { useMemo, useState } from 'react';
import { BarChart3, ChartLine } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CHAT_USAGE_SOURCE_ANTIGRAVITY,
  CHAT_USAGE_SOURCE_CODEX,
  CHAT_USAGE_SOURCE_OPENCODE,
  formatCompactTokenCount,
  formatTokenCount,
  type ChatUsageChartPoint,
  type ChatUsageTokenField,
} from '../../lib/chatUsage';
import type { UIText } from '../../lib/i18n';
import { cn } from '../../lib/utils';

const SERIES_COLORS = {
  inputUncached: '#38bdf8',
  cacheRead: '#34d399',
  cacheWrite: '#f59e0b',
  output: '#a78bfa',
  unclassifiedKnown: '#94a3b8',
  total: '#38bdf8',
  partial: '#f59e0b',
} as const;

type ChartDatum = ChatUsageChartPoint & {
  barInputUncached: number | null;
  barCacheRead: number | null;
  barCacheWrite: number | null;
  barOutput: number | null;
  barUnclassified: number | null;
  barCompleteTotal: number | null;
  barPartialTotal: number | null;
  barMeasuredZero: number | null;
  barPlaceholder: number | null;
  lineTotal: number | null;
  linePartialFloor: number | null;
};

type BarShapeProps = {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  payload?: ChartDatum;
};

function MeasuredZeroBarShape(props: BarShapeProps) {
  const { x = 0, y = 0, width = 0, height = 0, payload } = props;
  if (!payload?.isMeasuredZero || width <= 0) return null;
  const barHeight = 2;
  const baseY = y + Math.max(0, height) - barHeight;
  return (
    <rect
      x={x}
      y={baseY}
      width={width}
      height={barHeight}
      rx={1}
      fill={SERIES_COLORS.total}
      data-testid="chat-usage-zero-bar"
    />
  );
}

function UnavailablePlaceholderBarShape(props: BarShapeProps) {
  const { x = 0, y = 0, width = 0, height = 0, payload } = props;
  if (!payload || payload.barPlaceholder === null || width <= 0 || height <= 0) return null;
  const clampedHeight = Math.max(height, 10);
  const adjustedY = height < 10 ? y - (10 - height) : y;
  return (
    <rect
      x={x}
      y={adjustedY}
      width={width}
      height={clampedHeight}
      rx={3}
      fill="url(#chat-usage-unavailable-hatch)"
      stroke="var(--muted-foreground)"
      strokeWidth={1}
      strokeDasharray="3 3"
      opacity={0.85}
      data-testid="chat-usage-unavailable-bar"
    />
  );
}

function PartialTotalBarShape(props: BarShapeProps) {
  const { x = 0, y = 0, width = 0, height = 0, payload } = props;
  if (!payload || payload.barPartialTotal === null || width <= 0 || height <= 0) return null;
  return (
    <rect
      x={x}
      y={y}
      width={width}
      height={height}
      rx={3}
      fill={SERIES_COLORS.partial}
      fillOpacity={0.28}
      stroke={SERIES_COLORS.partial}
      strokeWidth={1.5}
      strokeDasharray="3 2"
      data-testid="chat-usage-partial-bar"
    />
  );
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

function formatStateLabel(state: ChatUsageChartPoint['usageState'], t: UIText): string {
  switch (state) {
    case 'complete':
      return t.chatUsageStateComplete;
    case 'partial':
      return t.chatUsageStatePartial;
    default:
      return t.chatUsageStateUnavailable;
  }
}

function formatMissingField(field: ChatUsageTokenField, t: UIText): string {
  switch (field) {
    case 'inputUncachedTokens':
      return t.chatUsageInputUncached;
    case 'inputTokens':
      return t.chatUsageInputTotal;
    case 'cacheReadTokens':
      return t.chatUsageCacheRead;
    case 'cacheWriteTokens':
      return t.chatUsageCacheWrite;
    case 'outputTokens':
      return t.chatUsageOutput;
    case 'reasoningTokens':
      return t.reasoningTokens;
    case 'totalTokens':
      return t.chatUsageTotal;
  }
}

function ChatUsageTooltip({
  active,
  payload,
  t,
}: {
  active?: boolean;
  payload?: Array<{ payload?: ChartDatum }>;
  t: UIText;
}) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  const missingLabels = point.missingFields.map((field) => formatMissingField(field, t));

  return (
    <div
      className="max-w-[min(20rem,82vw)] rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-md space-y-2"
      data-testid="chat-usage-tooltip"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-1.5">
        <span className="font-semibold tabular-nums">
          {t.chatUsageColumnTurn} {point.label}
        </span>
        <div className="flex items-center gap-1.5">
          <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {formatStatusLabel(point.status, t)}
          </span>
          <span
            className={cn(
              'rounded px-1.5 py-0.5 text-[10px] font-medium',
              point.isComplete
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : point.isPartial
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'bg-muted text-muted-foreground',
            )}
          >
            {formatStateLabel(point.usageState, t)}
          </span>
        </div>
      </div>

      <div className="space-y-0.5 text-[11px] text-muted-foreground">
        <div className="flex items-center justify-between gap-3">
          <span>{t.chatUsageColumnSource}</span>
          <span className="truncate text-foreground">{formatSourceLabel(point.source, t)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span>{t.chatUsageColumnModel}</span>
          <span className="truncate font-mono text-[10px] text-foreground">{point.model || '—'}</span>
        </div>
      </div>

      {point.isUnavailable ? (
        <div className="rounded-md border border-dashed border-border bg-muted/40 px-2.5 py-2 text-[11px] text-muted-foreground">
          <div className="font-medium text-foreground">{t.chatUsageUnreportedPlaceholder}</div>
          <div className="mt-0.5">{t.chatUsageUnavailableHint}</div>
        </div>
      ) : (
        <div className="space-y-1 tabular-nums">
          <div className="flex items-center justify-between gap-4 font-medium">
            <span>{t.chatUsageTotal}</span>
            <span>
              {point.tokens.totalTokens !== null
                ? formatTokenCount(point.tokens.totalTokens, { lowerBound: point.totalIsLowerBound })
                : point.knownFloorTotal !== null
                  ? formatTokenCount(point.knownFloorTotal, { lowerBound: true })
                  : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 text-[11px]">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.inputUncached }} />
              {t.chatUsageInputUncached}
            </span>
            <span>{formatTokenCount(point.tokens.inputUncachedTokens)}</span>
          </div>
          {point.tokens.inputUncachedTokens === null && point.tokens.inputTokens !== null && (
            <div className="flex items-center justify-between gap-4 text-[11px]">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.unclassifiedKnown }} />
                {t.chatUsageInputTotal}
              </span>
              <span>{formatTokenCount(point.tokens.inputTokens)}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 text-[11px]">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.cacheRead }} />
              {t.chatUsageCacheRead}
            </span>
            <span>{formatTokenCount(point.tokens.cacheReadTokens)}</span>
          </div>
          <div className="flex items-center justify-between gap-4 text-[11px]">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.cacheWrite }} />
              {t.chatUsageCacheWrite}
            </span>
            <span>{formatTokenCount(point.tokens.cacheWriteTokens)}</span>
          </div>
          <div className="flex items-start justify-between gap-4 text-[11px]">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.output }} />
              {t.chatUsageOutput}
            </span>
            <span className="text-right">
              <div>{formatTokenCount(point.tokens.outputTokens)}</div>
              {point.tokens.reasoningTokens !== null && (
                <div className="text-[10px] text-muted-foreground">
                  {t.chatUsageReasoningIncl} {formatTokenCount(point.tokens.reasoningTokens)}
                </div>
              )}
            </span>
          </div>

          {point.isMeasuredZero && (
            <div className="pt-1 text-[10px] text-sky-600 dark:text-sky-400">
              {t.chatUsageMeasuredZero}
            </div>
          )}

          {point.isPartial && missingLabels.length > 0 && (
            <div className="border-t border-border pt-1.5 text-[10px] text-amber-700 dark:text-amber-300">
              {t.chatUsageMissingFields}: {missingLabels.join(', ')}
            </div>
          )}

          {point.tokens.reasoningTokens !== null && (
            <div className="border-t border-border pt-1 text-[10px] text-muted-foreground">
              {t.chatUsageReasoningNote}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatUsageCharts({
  points,
  t,
}: {
  points: ChatUsageChartPoint[];
  t: UIText;
}) {
  const [chartType, setChartType] = useState<'bar' | 'line'>('bar');
  const [seriesMode, setSeriesMode] = useState<'breakdown' | 'total'>('breakdown');

  const chartData = useMemo<ChartDatum[]>(() => {
    return points.map((point) => {
      const hasPlaceholder = point.placeholderValue !== null;
      const useMeasuredZeroBar = point.isMeasuredZero;
      const partialBarTotal = point.totalIsLowerBound && point.isPartial && !hasPlaceholder
        ? (point.totalValue ?? point.knownFloorTotal)
        : null;
      const completeBarTotal = point.hasExactReportedTotal && !useMeasuredZeroBar
        ? point.totalValue
        : null;

      return {
        ...point,
        barInputUncached: hasPlaceholder || useMeasuredZeroBar ? null : point.inputUncached,
        barCacheRead: hasPlaceholder || useMeasuredZeroBar ? null : point.cacheRead,
        barCacheWrite: hasPlaceholder || useMeasuredZeroBar ? null : point.cacheWrite,
        barOutput: hasPlaceholder || useMeasuredZeroBar ? null : point.output,
        barUnclassified: hasPlaceholder || useMeasuredZeroBar ? null : point.unclassifiedKnown,
        barCompleteTotal: completeBarTotal,
        barPartialTotal: partialBarTotal,
        barMeasuredZero: useMeasuredZeroBar ? 0 : null,
        barPlaceholder: hasPlaceholder ? point.placeholderValue : null,
        lineTotal: point.hasExactReportedTotal ? point.totalValue : null,
        linePartialFloor: point.totalIsLowerBound && point.isPartial
          ? (point.totalValue ?? point.knownFloorTotal)
          : null,
      };
    });
  }, [points]);

  const hasUnclassified = useMemo(
    () => chartData.some((point) => point.unclassifiedKnown !== null),
    [chartData],
  );
  const hasPartial = useMemo(
    () => chartData.some((point) => point.totalIsLowerBound && point.isPartial),
    [chartData],
  );
  const hasUnavailable = useMemo(
    () => chartData.some((point) => point.barPlaceholder !== null),
    [chartData],
  );
  const maxY = useMemo(() => {
    let max = 0;
    for (const point of chartData) {
      for (const candidate of [point.totalValue, point.knownFloorTotal, point.barPlaceholder]) {
        if (typeof candidate === 'number' && candidate > max) {
          max = candidate;
        }
      }
    }
    return max;
  }, [chartData]);

  const yDomain: [number, number | 'auto'] = maxY > 0 ? [0, 'auto'] : [0, 10];
  const minChartWidth = Math.max(280, chartData.length * 44);
  const formatYAxis = (value: number) => formatCompactTokenCount(value, false);

  return (
    <section className="space-y-3 rounded-lg border border-border bg-background p-3" data-testid="chat-usage-charts">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5"
          role="group"
          aria-label={`${t.chatUsageBarMode} / ${t.chatUsageLineMode}`}
        >
          {([
            { value: 'bar', label: t.chatUsageBarMode, icon: BarChart3, testId: 'chat-usage-mode-bar' },
            { value: 'line', label: t.chatUsageLineMode, icon: ChartLine, testId: 'chat-usage-mode-line' },
          ] as const).map(({ value, label, icon: Icon, testId }) => (
            <button
              key={value}
              type="button"
              data-testid={testId}
              aria-pressed={chartType === value}
              onClick={() => setChartType(value)}
              className={cn(
                'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                chartType === value
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div
          className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5"
          role="group"
          aria-label={`${t.chatUsageBreakdownMode} / ${t.chatUsageTotalMode}`}
        >
          {([
            { value: 'breakdown', label: t.chatUsageBreakdownMode, testId: 'chat-usage-series-breakdown' },
            { value: 'total', label: t.chatUsageTotalMode, testId: 'chat-usage-series-total' },
          ] as const).map(({ value, label, testId }) => (
            <button
              key={value}
              type="button"
              data-testid={testId}
              aria-pressed={seriesMode === value}
              onClick={() => setSeriesMode(value)}
              className={cn(
                'inline-flex min-h-11 items-center justify-center rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                seriesMode === value
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <ul className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-muted-foreground">
        {seriesMode === 'breakdown' ? (
          <>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.inputUncached }} />
              <span>{t.chatUsageInputUncached}</span>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.cacheRead }} />
              <span>{t.chatUsageCacheRead}</span>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.cacheWrite }} />
              <span>{t.chatUsageCacheWrite}</span>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.output }} />
              <span>{t.chatUsageOutput}</span>
            </li>
            {hasUnclassified && (
              <li className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full shrink-0 border border-dashed border-foreground/50" style={{ backgroundColor: SERIES_COLORS.unclassifiedKnown }} />
                <span>{t.chatUsagePartialKnown}</span>
              </li>
            )}
          </>
        ) : (
          <>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SERIES_COLORS.total }} />
              <span>{t.chatUsageTotal}</span>
            </li>
            {hasPartial && (
              <li className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm shrink-0 border border-dashed border-amber-500 bg-amber-500/25" />
                <span>{t.chatUsagePartialKnown}</span>
              </li>
            )}
          </>
        )}
        {hasUnavailable && (
          <li className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm shrink-0 border border-dashed border-muted-foreground bg-muted/60" />
            <span>{t.chatUsageUnreportedPlaceholder}</span>
          </li>
        )}
      </ul>

      <div
        className="min-w-0 overflow-x-auto elegant-scrollbar"
        data-testid={chartType === 'bar' ? 'chat-usage-bar-chart' : 'chat-usage-line-chart'}
      >
        <div className="w-full min-w-0" style={{ minWidth: minChartWidth, height: 224 }}>
          {chartType === 'bar' ? (
            <ResponsiveContainer width="100%" height={224} minWidth={0}>
              <BarChart data={chartData} margin={{ top: 8, right: 10, left: 0, bottom: 4 }} accessibilityLayer>
                <defs>
                  <pattern
                    id="chat-usage-unavailable-hatch"
                    width="6"
                    height="6"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <line
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="6"
                      stroke="var(--muted-foreground)"
                      strokeWidth="1.5"
                      strokeOpacity="0.45"
                    />
                  </pattern>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  axisLine={{ stroke: 'var(--border)' }}
                  tickLine={false}
                />
                <YAxis
                  width={48}
                  domain={yDomain}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickFormatter={formatYAxis}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ChatUsageTooltip t={t} />} cursor={{ fill: 'var(--muted)', opacity: 0.35 }} />

                {seriesMode === 'breakdown' ? (
                  <>
                    <Bar
                      dataKey="barInputUncached"
                      name={t.chatUsageInputUncached}
                      stackId="usage"
                      fill={SERIES_COLORS.inputUncached}
                      maxBarSize={42}
                      isAnimationActive={false}
                    >
                      {chartData.map((entry) => (
                        <Cell
                          key={`in-${entry.runId}`}
                          stroke={entry.isPartial ? SERIES_COLORS.partial : undefined}
                          strokeDasharray={entry.isPartial ? '3 2' : undefined}
                          strokeWidth={entry.isPartial ? 1 : 0}
                        />
                      ))}
                    </Bar>
                    <Bar
                      dataKey="barCacheRead"
                      name={t.chatUsageCacheRead}
                      stackId="usage"
                      fill={SERIES_COLORS.cacheRead}
                      maxBarSize={42}
                      isAnimationActive={false}
                    >
                      {chartData.map((entry) => (
                        <Cell
                          key={`cr-${entry.runId}`}
                          stroke={entry.isPartial ? SERIES_COLORS.partial : undefined}
                          strokeDasharray={entry.isPartial ? '3 2' : undefined}
                          strokeWidth={entry.isPartial ? 1 : 0}
                        />
                      ))}
                    </Bar>
                    <Bar
                      dataKey="barCacheWrite"
                      name={t.chatUsageCacheWrite}
                      stackId="usage"
                      fill={SERIES_COLORS.cacheWrite}
                      maxBarSize={42}
                      isAnimationActive={false}
                    >
                      {chartData.map((entry) => (
                        <Cell
                          key={`cw-${entry.runId}`}
                          stroke={entry.isPartial ? SERIES_COLORS.partial : undefined}
                          strokeDasharray={entry.isPartial ? '3 2' : undefined}
                          strokeWidth={entry.isPartial ? 1 : 0}
                        />
                      ))}
                    </Bar>
                    <Bar
                      dataKey="barOutput"
                      name={t.chatUsageOutput}
                      stackId="usage"
                      fill={SERIES_COLORS.output}
                      maxBarSize={42}
                      isAnimationActive={false}
                    >
                      {chartData.map((entry) => (
                        <Cell
                          key={`out-${entry.runId}`}
                          stroke={entry.isPartial ? SERIES_COLORS.partial : undefined}
                          strokeDasharray={entry.isPartial ? '3 2' : undefined}
                          strokeWidth={entry.isPartial ? 1 : 0}
                        />
                      ))}
                    </Bar>
                    {hasUnclassified && (
                      <Bar
                        dataKey="barUnclassified"
                        name={t.chatUsagePartialKnown}
                        stackId="usage"
                        fill={SERIES_COLORS.unclassifiedKnown}
                        stroke={SERIES_COLORS.partial}
                        strokeDasharray="3 2"
                        strokeWidth={1}
                        maxBarSize={42}
                        isAnimationActive={false}
                      />
                    )}
                    <Bar
                      dataKey="barMeasuredZero"
                      name={t.chatUsageMeasuredZero}
                      stackId="usage"
                      fill={SERIES_COLORS.total}
                      minPointSize={(value: number | undefined) => (value === 0 ? 2 : 0)}
                      shape={MeasuredZeroBarShape}
                      maxBarSize={42}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="barPlaceholder"
                      name={t.chatUsageUnreportedPlaceholder}
                      stackId="usage"
                      fill="url(#chat-usage-unavailable-hatch)"
                      shape={UnavailablePlaceholderBarShape}
                      maxBarSize={42}
                      isAnimationActive={false}
                    />
                  </>
                ) : (
                  <>
                    <Bar
                      dataKey="barCompleteTotal"
                      name={t.chatUsageTotal}
                      stackId="total"
                      fill={SERIES_COLORS.total}
                      radius={[3, 3, 0, 0]}
                      maxBarSize={42}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="barPartialTotal"
                      name={t.chatUsagePartialKnown}
                      stackId="total"
                      fill={SERIES_COLORS.partial}
                      minPointSize={(value: number | undefined) => (value === 0 ? 2 : 0)}
                      shape={PartialTotalBarShape}
                      maxBarSize={42}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="barMeasuredZero"
                      name={t.chatUsageMeasuredZero}
                      stackId="total"
                      fill={SERIES_COLORS.total}
                      minPointSize={(value: number | undefined) => (value === 0 ? 2 : 0)}
                      shape={MeasuredZeroBarShape}
                      maxBarSize={42}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="barPlaceholder"
                      name={t.chatUsageUnreportedPlaceholder}
                      stackId="total"
                      fill="url(#chat-usage-unavailable-hatch)"
                      shape={UnavailablePlaceholderBarShape}
                      maxBarSize={42}
                      isAnimationActive={false}
                    />
                  </>
                )}
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <ResponsiveContainer width="100%" height={224} minWidth={0}>
              <LineChart data={chartData} margin={{ top: 8, right: 10, left: 0, bottom: 4 }} accessibilityLayer>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  axisLine={{ stroke: 'var(--border)' }}
                  tickLine={false}
                />
                <YAxis
                  width={48}
                  domain={yDomain}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickFormatter={formatYAxis}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ChatUsageTooltip t={t} />} />

                {seriesMode === 'breakdown' ? (
                  <>
                    <Line
                      type="linear"
                      dataKey="inputUncached"
                      name={t.chatUsageInputUncached}
                      stroke={SERIES_COLORS.inputUncached}
                      strokeWidth={2}
                      dot={{ r: 3, fill: SERIES_COLORS.inputUncached }}
                      activeDot={{ r: 5 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    <Line
                      type="linear"
                      dataKey="cacheRead"
                      name={t.chatUsageCacheRead}
                      stroke={SERIES_COLORS.cacheRead}
                      strokeWidth={2}
                      dot={{ r: 3, fill: SERIES_COLORS.cacheRead }}
                      activeDot={{ r: 5 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    <Line
                      type="linear"
                      dataKey="cacheWrite"
                      name={t.chatUsageCacheWrite}
                      stroke={SERIES_COLORS.cacheWrite}
                      strokeWidth={2}
                      dot={{ r: 3, fill: SERIES_COLORS.cacheWrite }}
                      activeDot={{ r: 5 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    <Line
                      type="linear"
                      dataKey="output"
                      name={t.chatUsageOutput}
                      stroke={SERIES_COLORS.output}
                      strokeWidth={2}
                      dot={{ r: 3, fill: SERIES_COLORS.output }}
                      activeDot={{ r: 5 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    {hasUnclassified && (
                      <Line
                        type="linear"
                        dataKey="unclassifiedKnown"
                        name={t.chatUsagePartialKnown}
                        stroke={SERIES_COLORS.unclassifiedKnown}
                        strokeWidth={2}
                        strokeDasharray="4 3"
                        dot={{ r: 3, fill: 'var(--background)', stroke: SERIES_COLORS.partial, strokeWidth: 1.5 }}
                        activeDot={{ r: 5 }}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <Line
                      type="linear"
                      dataKey="lineTotal"
                      name={t.chatUsageTotal}
                      stroke={SERIES_COLORS.total}
                      strokeWidth={2}
                      dot={{ r: 3.5, fill: SERIES_COLORS.total }}
                      activeDot={{ r: 5 }}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                    {hasPartial && (
                      <Line
                        type="linear"
                        dataKey="linePartialFloor"
                        name={t.chatUsagePartialKnown}
                        stroke={SERIES_COLORS.partial}
                        strokeWidth={2}
                        strokeDasharray="4 3"
                        dot={{ r: 3.5, fill: 'var(--background)', stroke: SERIES_COLORS.partial, strokeWidth: 2 }}
                        activeDot={{ r: 5 }}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                    )}
                  </>
                )}
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </section>
  );
}
