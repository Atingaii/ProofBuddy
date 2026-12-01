import React, { useState } from 'react';
import { BarChart3, ChartLine } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { OrchestrationRunStatsBase } from '../lib/types';
import type { UIText } from '../lib/i18n';
import { formatOptionalCostUsd } from '../lib/costFormat';
import { modelUsageTotals, roundModelUsage } from '../lib/roundModelUsage';
import {
  roundParticipantUsage,
  runtimeDisplayName,
  workerLabel,
  workerUsageCompleteness,
  type RoundParticipantUsage,
  type WorkerUsageCompleteness,
} from '../lib/workerUsage';

const colors = ['#38bdf8', '#a78bfa', '#34d399', '#f59e0b', '#f472b6', '#fb7185'];
const compact = (n: number) => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);

function completenessBadge(completeness: WorkerUsageCompleteness, t: UIText): { label: string; className: string } {
  switch (completeness) {
    case 'measured':
      return {
        label: t.usageExactNativeBadge,
        className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'partial':
      return {
        label: t.usagePartialNativeBadge,
        className: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'estimated':
      return {
        label: t.usageEstimatedBadge,
        className: 'border-border bg-muted/60 text-muted-foreground',
      };
    default:
      return {
        label: t.usageUnknownBadge,
        className: 'border-dashed border-border bg-muted/30 text-muted-foreground',
      };
  }
}

function formatRowTokens(value: number, completeness: WorkerUsageCompleteness, withLowerBound = false): string {
  if (completeness === 'unknown') return '—';
  const formatted = value.toLocaleString();
  return withLowerBound && completeness === 'partial' ? `≥ ${formatted}` : formatted;
}

export function RoundModelUsageCharts({ stats, t }: { stats: OrchestrationRunStatsBase; t: UIText }) {
  const [chartType, setChartType] = useState<'bar' | 'line'>('bar');
  const [participantChartType, setParticipantChartType] = useState<'bar' | 'line'>('bar');
  const sortedRounds = [...(Array.isArray(stats.rounds) ? stats.rounds : [])].sort((a, b) => a.round - b.round);
  const rows = roundModelUsage(sortedRounds);
  const totals = modelUsageTotals(rows);
  const maxTokens = Math.max(1, ...totals.map(row => row.totalTokens));
  const maxCost = Math.max(0, ...totals.map(row => row.estimatedCostUsd));
  const models = [...new Set(rows.map(row => row.model))];

  const partialRoundModelKeys = new Set<string>();
  const partialModels = new Set<string>();
  const reasoningByRoundModel = new Map<string, number>();
  const reasoningByModel = new Map<string, number>();
  for (const round of sortedRounds) {
    for (const worker of round.byWorker || []) {
      const model = worker.model?.trim() || '';
      const roundModelKey = JSON.stringify([round.round, model]);
      if (workerUsageCompleteness(worker) === 'partial') {
        partialRoundModelKeys.add(roundModelKey);
        partialModels.add(model);
      }
      const reasoning = typeof worker.reasoningTokens === 'number' && Number.isFinite(worker.reasoningTokens)
        ? Math.max(0, worker.reasoningTokens)
        : 0;
      if (reasoning > 0) {
        reasoningByRoundModel.set(roundModelKey, (reasoningByRoundModel.get(roundModelKey) || 0) + reasoning);
        reasoningByModel.set(model, (reasoningByModel.get(model) || 0) + reasoning);
      }
    }
  }
  const hasModelReasoning = [...reasoningByModel.values()].some(v => v > 0);

  const data = sortedRounds.map(round => {
    const values: Record<string, number> = { round: round.round };
    for (const row of rows) if (row.round === round.round) values[`model${models.indexOf(row.model)}`] = row.totalTokens;
    return values;
  });
  const modelLabel = (model: string) => model || t.unknownUsageModel;
  const tooltip = ({ active, payload, label }: any) => {
    if (!active || !payload?.length) return null;
    const visible = payload.filter((entry: any) => typeof entry.value === 'number' && Number.isFinite(entry.value));
    if (!visible.length) return null;
    return (
      <div className="max-w-[min(28rem,85vw)] rounded-md border border-border bg-popover p-3 text-xs shadow-sm">
        <div className="mb-2 text-muted-foreground">{t.roundNumberColumn} #{label}</div>
        {visible.map((entry: any) => {
          const modelIndex = Number(String(entry.dataKey).replace('model', ''));
          const model = Number.isInteger(modelIndex) ? (models[modelIndex] ?? '') : '';
          const isPartial = partialRoundModelKeys.has(JSON.stringify([Number(label), model]));
          const reasoning = reasoningByRoundModel.get(JSON.stringify([Number(label), model])) || 0;
          return (
            <div key={entry.dataKey} className="space-y-0.5 py-1">
              <div className="flex items-start justify-between gap-4">
                <span className="break-all" style={{ color: entry.color }}>{entry.name}</span>
                <span className="shrink-0 tabular-nums">{isPartial ? '≥ ' : ''}{Number(entry.value).toLocaleString()}</span>
              </div>
              {reasoning > 0 && (
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {t.chatUsageReasoningIncl}: {reasoning.toLocaleString()}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  // Per-round participant series (Claude, Codex, Antigravity, Verifier).
  const participantRows = roundParticipantUsage(sortedRounds);
  type ParticipantSeries = {
    key: string;
    workerSlot: string;
    cli: string;
    model: string;
    label: string;
    runtime: string;
    hasPartial: boolean;
    hasKnown: boolean;
    hasUnknown: boolean;
  };
  const seriesMap = new Map<string, ParticipantSeries>();
  for (const row of participantRows) {
    const existing = seriesMap.get(row.key);
    const isPartial = row.completeness === 'partial';
    const isUnknown = row.completeness === 'unknown';
    const isKnown = !isUnknown;
    if (!existing) {
      seriesMap.set(row.key, {
        key: row.key,
        workerSlot: row.workerSlot,
        cli: row.cli,
        model: row.model,
        label: workerLabel(row, t.unknownWorker),
        runtime: runtimeDisplayName(row.cli),
        hasPartial: isPartial,
        hasKnown: isKnown,
        hasUnknown: isUnknown,
      });
    } else {
      existing.hasPartial ||= isPartial;
      existing.hasKnown ||= isKnown;
      existing.hasUnknown ||= isUnknown;
    }
  }
  const participantSeries = [...seriesMap.values()];
  const participantSeriesIndex = new Map(participantSeries.map((series, index) => [series.key, index]));
  const participantRoundLookup = new Map<string, RoundParticipantUsage>();
  for (const row of participantRows) {
    const index = participantSeriesIndex.get(row.key);
    if (index !== undefined) {
      participantRoundLookup.set(`${row.round}:${index}`, row);
    }
  }
  const hasReportableParticipantPoints = participantRows.some(row => row.completeness !== 'unknown');
  const hasPartialParticipants = participantRows.some(row => row.completeness === 'partial');
  const hasParticipantReasoning = participantRows.some(row => row.reasoningTokens > 0);
  const participantData = sortedRounds.map(round => {
    const entry: Record<string, number | null> = { round: round.round };
    participantSeries.forEach((_series, index) => {
      const row = participantRoundLookup.get(`${round.round}:${index}`);
      if (!row) return;
      entry[`p${index}`] = row.completeness === 'unknown' ? null : row.totalTokens;
    });
    return entry;
  });

  const participantTooltip = ({ active, label }: any) => {
    if (!active) return null;
    const roundNum = Number(label);
    const roundEntries = participantSeries
      .map((series, index) => ({
        series,
        index,
        row: participantRoundLookup.get(`${roundNum}:${index}`),
      }))
      .filter((item): item is { series: ParticipantSeries; index: number; row: RoundParticipantUsage } => Boolean(item.row));
    if (!roundEntries.length) return null;
    return (
      <div className="max-w-[min(28rem,85vw)] rounded-md border border-border bg-popover p-3 text-xs shadow-sm">
        <div className="mb-2 text-muted-foreground">{t.roundNumberColumn} #{label}</div>
        {roundEntries.map(({ series, index, row }) => {
          const color = colors[index % colors.length];
          const cost = formatOptionalCostUsd(row.estimatedCostUsd, row.costKnown, 6);
          return (
            <div key={series.key} className="space-y-0.5 border-t border-border/60 py-1.5 first:border-t-0 first:pt-0">
              <div className="flex items-start justify-between gap-4">
                <span className="break-all font-medium" style={{ color }}>
                  {series.label}
                </span>
                <span className="shrink-0 font-medium tabular-nums">
                  {formatRowTokens(row.totalTokens, row.completeness, true)}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="break-all">{modelLabel(row.model)}</span>
                <span className="shrink-0 tabular-nums">{cost}</span>
              </div>
              {row.reasoningTokens > 0 && (
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {t.chatUsageReasoningIncl}: {row.reasoningTokens.toLocaleString()}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return <><section className="space-y-5 rounded-lg border border-border bg-card p-4 md:p-5" data-testid="round-model-usage">
    <div><h2 className="text-sm font-semibold">{t.roundModelSummary}</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t.roundModelNotice}</p></div>
    <p className="rounded-md bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">{t.roundModelCycleNotice}</p>
    {partialModels.size > 0 && <p className="rounded-md border border-amber-500/20 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-700 dark:text-amber-300">{t.usagePartialCountsNotice}</p>}
    <div className="inline-flex max-w-full gap-1.5 rounded-xl border border-primary/30 bg-primary/10 p-1.5" role="group" aria-label={t.roundModelSummary}>
      {([{ value: 'bar', label: t.roundModelBarButton, icon: BarChart3 }, { value: 'line', label: t.roundModelLineButton, icon: ChartLine }] as const).map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-pressed={chartType === value} onClick={() => setChartType(value)} className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${chartType === value ? 'bg-primary text-primary-foreground shadow-md' : 'text-foreground hover:bg-primary/15'}`}><Icon className="h-4 w-4" aria-hidden="true" />{label}</button>)}
    </div>
    <ul className="flex flex-wrap gap-x-5 gap-y-2 text-xs" aria-label={t.roundModelColumn}>{models.map((model, index) => <li key={model} className="flex min-w-0 items-start gap-2"><span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colors[index % colors.length] }} /><span className="break-all">{modelLabel(model)}</span></li>)}</ul>
    <div className="min-w-0">
      {chartType === 'bar' ? <div className="min-w-0" data-testid="round-model-bars"><h3 className="mb-3 text-xs font-medium">{t.roundModelBars} · {t.totalTokens}</h3><div className="overflow-x-auto"><div className="h-64" style={{ minWidth: Math.max(280, data.length * 48) }}>
      {rows.length ? <ResponsiveContainer width="100%" height="100%"><BarChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 4 }} accessibilityLayer><CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" /><XAxis dataKey="round" tickFormatter={(value) => `#${value}`} tick={{ fontSize: 11 }} /><YAxis width={54} tick={{ fontSize: 11 }} tickFormatter={compact} /><Tooltip content={tooltip} />{models.map((model, index) => <Bar key={model} dataKey={`model${index}`} name={modelLabel(model)} stackId="tokens" fill={colors[index % colors.length]} maxBarSize={64} isAnimationActive={false} />)}</BarChart></ResponsiveContainer> : <div className="flex h-full items-center justify-center text-xs text-muted-foreground">{t.noUsageYet}</div>}
      </div></div></div> :
      <div className="min-w-0" data-testid="round-model-lines"><h3 className="mb-3 text-xs font-medium">{t.roundModelLines} · {t.totalTokens}</h3><div className="overflow-x-auto"><div className="h-64" style={{ minWidth: Math.max(280, data.length * 48) }}>
      {rows.length ? <ResponsiveContainer width="100%" height="100%"><LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 4 }} accessibilityLayer><CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" /><XAxis dataKey="round" tickFormatter={(value) => `#${value}`} tick={{ fontSize: 11 }} /><YAxis width={54} tick={{ fontSize: 11 }} tickFormatter={compact} /><Tooltip content={tooltip} />{models.map((model, index) => <Line key={model} type="linear" dataKey={`model${index}`} name={modelLabel(model)} stroke={colors[index % colors.length]} strokeWidth={2} dot={{ r: 3, fill: colors[index % colors.length] }} activeDot={{ r: 5 }} connectNulls={false} isAnimationActive={false} />)}</LineChart></ResponsiveContainer> : <div className="flex h-full items-center justify-center text-xs text-muted-foreground">{t.noUsageYet}</div>}
      </div></div></div>}
    </div>
    {hasModelReasoning && <p className="text-xs leading-relaxed text-muted-foreground">{t.usageReasoningSubsetNote}</p>}
    <div className="max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label={t.roundModelSummary}>
      <table className="w-full min-w-[760px] text-left text-xs"><caption className="sr-only">{t.roundModelSummary}</caption><thead><tr>{[t.roundNumberColumn, t.roundModelColumn, t.inputTokens, t.outputTokens, t.cacheTokens, t.totalTokens, t.usageCost].map((label, i) => <th key={label} className={`whitespace-nowrap p-2 font-medium text-muted-foreground ${i > 1 ? 'text-right' : ''}`}>{label}</th>)}</tr></thead><tbody>{rows.map(row => {
        const roundModelKey = JSON.stringify([row.round, row.model]);
        const isPartial = partialRoundModelKeys.has(roundModelKey);
        const reasoning = reasoningByRoundModel.get(roundModelKey) || 0;
        return <tr key={roundModelKey} className="border-t border-border">
          <td className="p-2">#{row.round}</td>
          <td className="break-all p-2">{modelLabel(row.model)}</td>
          <td className="p-2 text-right tabular-nums">{row.inputTokens.toLocaleString()}</td>
          <td className="p-2 text-right tabular-nums">
            {row.outputTokens.toLocaleString()}
            {reasoning > 0 && <div className="text-[11px] text-muted-foreground">{t.chatUsageReasoningIncl}: {reasoning.toLocaleString()}</div>}
          </td>
          <td className="p-2 text-right tabular-nums">{row.cacheTokens.toLocaleString()}</td>
          <td className="p-2 text-right tabular-nums">{isPartial ? `≥ ${row.totalTokens.toLocaleString()}` : row.totalTokens.toLocaleString()}</td>
          <td className="whitespace-nowrap p-2 text-right tabular-nums">{formatOptionalCostUsd(row.estimatedCostUsd, row.costKnown, 6)}</td>
        </tr>;
      })}</tbody></table>
    </div>
  </section>
  {participantRows.length > 0 && (
    <section className="space-y-5 rounded-lg border border-border bg-card p-4 md:p-5" data-testid="round-participant-usage">
      <div>
        <h2 className="text-sm font-semibold">{t.roundWorkerUsage}</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t.usageByParticipantNotice}</p>
      </div>
      {hasPartialParticipants && (
        <p className="rounded-md border border-amber-500/20 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
          {t.usagePartialCountsNotice}
        </p>
      )}
      <div className="inline-flex max-w-full gap-1.5 rounded-xl border border-primary/30 bg-primary/10 p-1.5" role="group" aria-label={t.roundWorkerUsage}>
        {([{ value: 'bar', label: t.roundModelBarButton, icon: BarChart3 }, { value: 'line', label: t.roundModelLineButton, icon: ChartLine }] as const).map(({ value, label, icon: Icon }) => (
          <button
            key={value}
            type="button"
            aria-pressed={participantChartType === value}
            onClick={() => setParticipantChartType(value)}
            className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${participantChartType === value ? 'bg-primary text-primary-foreground shadow-md' : 'text-foreground hover:bg-primary/15'}`}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-2 text-xs" aria-label={t.usageParticipantColumn}>
        {participantSeries.map((series, index) => {
          const isPartialSeries = series.hasPartial || (series.hasKnown && series.hasUnknown);
          const isAllUnknown = !series.hasKnown && series.hasUnknown;
          return (
            <li key={series.key} className="flex min-w-0 items-start gap-2">
              <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colors[index % colors.length] }} />
              <span className="break-all">
                <span className="font-medium">{series.label}</span>
                <span className="ml-1 text-muted-foreground">({modelLabel(series.model)})</span>
                {isPartialSeries && <span className="ml-1 text-amber-700 dark:text-amber-300">{t.usagePartialNativeBadge}</span>}
                {isAllUnknown && <span className="ml-1 text-muted-foreground">{t.usageUnknownBadge}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="min-w-0">
        {participantChartType === 'bar' ? (
          <div className="min-w-0" data-testid="round-participant-bars">
            <h3 className="mb-3 text-xs font-medium">{t.roundModelBars} · {t.usageParticipantColumn}</h3>
            <div className="overflow-x-auto">
              <div className="h-64" style={{ minWidth: Math.max(280, participantData.length * 48) }}>
                {hasReportableParticipantPoints ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={participantData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }} accessibilityLayer>
                      <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
                      <XAxis dataKey="round" tickFormatter={(value) => `#${value}`} tick={{ fontSize: 11 }} />
                      <YAxis width={54} tick={{ fontSize: 11 }} tickFormatter={compact} />
                      <Tooltip content={participantTooltip} />
                      {participantSeries.map((series, index) => (
                        <Bar
                          key={series.key}
                          dataKey={`p${index}`}
                          name={`${series.label} (${modelLabel(series.model)})`}
                          stackId="participantTokens"
                          fill={colors[index % colors.length]}
                          maxBarSize={64}
                          isAnimationActive={false}
                        />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">{t.unavailableUsage}</div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="min-w-0" data-testid="round-participant-lines">
            <h3 className="mb-3 text-xs font-medium">{t.roundModelLines} · {t.usageParticipantColumn}</h3>
            <div className="overflow-x-auto">
              <div className="h-64" style={{ minWidth: Math.max(280, participantData.length * 48) }}>
                {hasReportableParticipantPoints ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={participantData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }} accessibilityLayer>
                      <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
                      <XAxis dataKey="round" tickFormatter={(value) => `#${value}`} tick={{ fontSize: 11 }} />
                      <YAxis width={54} tick={{ fontSize: 11 }} tickFormatter={compact} />
                      <Tooltip content={participantTooltip} />
                      {participantSeries.map((series, index) => (
                        <Line
                          key={series.key}
                          type="linear"
                          dataKey={`p${index}`}
                          name={`${series.label} (${modelLabel(series.model)})`}
                          stroke={colors[index % colors.length]}
                          strokeWidth={2}
                          dot={{ r: 3, fill: colors[index % colors.length] }}
                          activeDot={{ r: 5 }}
                          connectNulls={false}
                          isAnimationActive={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">{t.unavailableUsage}</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {hasParticipantReasoning && <p className="text-xs leading-relaxed text-muted-foreground">{t.usageReasoningSubsetNote}</p>}
      <div className="max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label={t.workerRoundDetails}>
        <table className="w-full min-w-[820px] text-left text-xs">
          <caption className="sr-only">{t.workerRoundDetails}</caption>
          <thead>
            <tr>
              {[
                t.roundNumberColumn,
                t.usageParticipantColumn,
                t.usageRuntimeColumn,
                t.roundModelColumn,
                t.inputTokens,
                t.cacheTokens,
                t.outputTokens,
                t.totalTokens,
                t.usageCost,
                t.usageCompletenessColumn,
              ].map((label, i) => (
                <th key={label} className={`whitespace-nowrap p-2 font-medium text-muted-foreground ${i >= 4 && i <= 8 ? 'text-right' : ''}`}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {participantRows.map(row => {
              const badge = completenessBadge(row.completeness, t);
              const cost = formatOptionalCostUsd(row.estimatedCostUsd, row.costKnown, 6);
              return (
                <tr key={JSON.stringify([row.round, row.key])} className="border-t border-border">
                  <td className="whitespace-nowrap p-2">#{row.round}</td>
                  <td className="whitespace-nowrap p-2 font-medium">{workerLabel(row, t.unknownWorker)}</td>
                  <td className="whitespace-nowrap p-2 text-muted-foreground">{runtimeDisplayName(row.cli) || '—'}</td>
                  <td className={`break-all p-2 ${row.model ? '' : 'text-muted-foreground'}`}>{modelLabel(row.model)}</td>
                  <td className="p-2 text-right tabular-nums">{formatRowTokens(row.inputTokens, row.completeness)}</td>
                  <td className="p-2 text-right tabular-nums">{formatRowTokens(row.cacheTokens, row.completeness)}</td>
                  <td className="p-2 text-right tabular-nums">
                    {formatRowTokens(row.outputTokens, row.completeness)}
                    {row.reasoningTokens > 0 && (
                      <div className="text-[11px] text-muted-foreground">
                        {t.chatUsageReasoningIncl}: {row.reasoningTokens.toLocaleString()}
                      </div>
                    )}
                  </td>
                  <td className="p-2 text-right font-medium tabular-nums">{formatRowTokens(row.totalTokens, row.completeness, true)}</td>
                  <td className="whitespace-nowrap p-2 text-right tabular-nums">{cost}</td>
                  <td className="whitespace-nowrap p-2">
                    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}>
                      {badge.label}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  )}
  <section className="space-y-4 rounded-lg border border-border bg-card p-4 md:p-5" data-testid="model-usage-summary">
    <div><h2 className="text-sm font-semibold">{t.modelTotalSummary}</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t.modelTotalNotice}</p></div>
    {totals.length ? <div className="grid gap-4 lg:grid-cols-2">{totals.map((row, index) => {
      const color = colors[index % colors.length];
      const cost = formatOptionalCostUsd(row.estimatedCostUsd, row.costKnown, 6);
      const isPartial = partialModels.has(row.model);
      const reasoning = reasoningByModel.get(row.model) || 0;
      return <article key={row.model} className="min-w-0 space-y-4 rounded-lg border border-border p-4" data-testid="model-total">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="flex items-start gap-2 text-sm font-semibold"><span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} /><span className="break-all">{modelLabel(row.model)}</span></h3>
          {isPartial && <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">{t.usagePartialNativeBadge}</span>}
        </div>
        <div className="space-y-3">
          {[{ label: t.totalTokens, value: isPartial ? `≥ ${row.totalTokens.toLocaleString()}` : row.totalTokens.toLocaleString(), width: row.totalTokens / maxTokens * 100 }, { label: t.usageCost, value: cost, width: maxCost ? row.estimatedCostUsd / maxCost * 100 : 0 }].map(metric => <div key={metric.label}>
            <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><span className="text-xs text-muted-foreground">{metric.label}</span><strong className="tabular-nums text-lg">{metric.value}</strong></div>
            {metric.value !== '—' && <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true"><div className="h-full rounded-full" style={{ width: `${metric.width}%`, backgroundColor: color }} /></div>}
          </div>)}
        </div>
        <dl className="grid grid-cols-3 gap-2 border-t border-border pt-3 text-xs">
          <div className="min-w-0"><dt className="text-muted-foreground">{t.inputTokens}</dt><dd className="mt-1 break-all font-medium tabular-nums">{row.inputTokens.toLocaleString()}</dd></div>
          <div className="min-w-0"><dt className="text-muted-foreground">{t.outputTokens}</dt><dd className="mt-1 break-all font-medium tabular-nums">{row.outputTokens.toLocaleString()}{reasoning > 0 && <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">{t.chatUsageReasoningIncl}: {reasoning.toLocaleString()}</span>}</dd></div>
          <div className="min-w-0"><dt className="text-muted-foreground">{t.cacheTokens}</dt><dd className="mt-1 break-all font-medium tabular-nums">{row.cacheTokens.toLocaleString()}</dd></div>
        </dl>
      </article>;
    })}</div> : <p className="text-xs text-muted-foreground">{t.noUsageYet}</p>}
  </section></>;
}
