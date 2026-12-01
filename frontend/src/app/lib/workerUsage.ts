import type { OrchestrationRoundStats, OrchestrationUsageStats } from './types';

export type WorkerMetric = 'totalTokens' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'estimatedCostUsd';
export type WorkerUsageCompleteness = 'measured' | 'partial' | 'estimated' | 'unknown';

export type UsageCompletenessInput = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheTokens?: number;
  totalTokens?: number;
  callCount?: number;
  native?: boolean;
  estimated?: boolean;
};

export type ParticipantUsageSummary = {
  key: string;
  workerSlot: string;
  cli: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  costKnown: boolean;
  costSource: string;
  native: boolean;
  estimated: boolean;
  completeness: WorkerUsageCompleteness;
  callCount: number;
};

export type RoundParticipantUsage = ParticipantUsageSummary & {
  round: number;
};

const amount = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;

function mergeCostSource(current: string, next: string): string {
  if (!current) return next;
  if (next && current !== next) return 'mixed';
  return current;
}

export function runtimeDisplayName(cli?: string): string {
  const raw = (cli || '').trim();
  const normalized = raw.toLowerCase();
  if (normalized === 'codex') return 'Codex';
  if (normalized === 'claude') return 'Claude';
  if (normalized === 'antigravity') return 'Antigravity';
  return raw;
}

export const workerKey = (item: Pick<OrchestrationUsageStats, 'cli' | 'workerSlot' | 'model'>) =>
  JSON.stringify([item.cli, item.workerSlot || 'unknown', item.model || '']);

export function workerLabel(item: Pick<OrchestrationUsageStats, 'cli' | 'workerSlot'>, unknown: string): string {
  const rawSlot = (item.workerSlot || '').trim();
  const verifier = rawSlot.startsWith('verifier:');
  const slot = verifier ? rawSlot.slice('verifier:'.length).trim() : rawSlot;
  const runtime = runtimeDisplayName(item.cli);
  if (slot === 'verifier') return runtime ? `${runtime} · verifier` : 'verifier';
  if (!slot || slot === 'unknown') return runtime ? `${runtime} · ${unknown}` : unknown;
  const formatted = slot
    .replace(/^codex(?=$|-)/i, 'Codex')
    .replace(/^claude(?=$|-)/i, 'Claude')
    .replace(/^antigravity(?=$|-)/i, 'Antigravity')
    .replace(/-([ab])$/i, (_, letter: string) => ` ${letter.toUpperCase()}`);
  return formatted + (verifier ? ' · verifier' : '');
}

export function workerUsageCompleteness(item: UsageCompletenessInput | null | undefined): WorkerUsageCompleteness {
  if (!item) return 'unknown';
  if (item.native && !item.estimated) return 'measured';
  if (item.native && item.estimated) return 'partial';
  const cache = item.cacheTokens !== undefined && item.cacheReadTokens === undefined && item.cacheWriteTokens === undefined
    ? amount(item.cacheTokens)
    : amount(item.cacheReadTokens) + amount(item.cacheWriteTokens);
  const tokenSum = Math.max(
    amount(item.totalTokens),
    amount(item.inputTokens) + amount(item.outputTokens) + cache,
  );
  const calls = amount(item.callCount);
  if (item.estimated && (calls > 0 || tokenSum > 0)) return 'estimated';
  if (tokenSum > 0) return 'estimated';
  return 'unknown';
}

function summarizeParticipantItems(items: OrchestrationUsageStats[]): ParticipantUsageSummary[] {
  const merged = new Map<string, ParticipantUsageSummary>();
  for (const item of items) {
    const cli = (item.cli || '').trim();
    const workerSlot = (item.workerSlot || '').trim() || 'unknown';
    const model = (item.model || '').trim();
    const key = JSON.stringify([cli, workerSlot, model]);
    const inputTokens = amount(item.inputTokens);
    const outputTokens = amount(item.outputTokens);
    const cacheReadTokens = amount(item.cacheReadTokens);
    const cacheWriteTokens = amount(item.cacheWriteTokens);
    const cacheTokens = cacheReadTokens + cacheWriteTokens;
    const reasoningTokens = amount(item.reasoningTokens);
    const totalTokens = inputTokens + outputTokens + cacheTokens;
    const estimatedCostUsd = amount(item.estimatedCostUsd);
    const costKnown = item.costKnown === true;
    const costSource = (item.costSource || '').trim();
    const native = item.native === true;
    const estimated = item.estimated === true;
    const callCount = amount(item.callCount);
    const itemCompleteness = workerUsageCompleteness({
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      callCount,
      native,
      estimated,
    });

    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        key,
        workerSlot,
        cli,
        model,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cacheTokens,
        reasoningTokens,
        totalTokens,
        estimatedCostUsd,
        costKnown,
        costSource,
        native,
        estimated,
        completeness: itemCompleteness,
        callCount,
      });
      continue;
    }

    const hadUnknownOrUnreported = existing.completeness === 'unknown' || itemCompleteness === 'unknown';
    existing.inputTokens += inputTokens;
    existing.outputTokens += outputTokens;
    existing.cacheReadTokens += cacheReadTokens;
    existing.cacheWriteTokens += cacheWriteTokens;
    existing.cacheTokens += cacheTokens;
    existing.reasoningTokens += reasoningTokens;
    existing.totalTokens += totalTokens;
    existing.estimatedCostUsd += estimatedCostUsd;
    existing.costKnown = existing.costKnown && costKnown;
    existing.costSource = mergeCostSource(existing.costSource, costSource);
    existing.native = existing.native || native;
    existing.estimated = existing.estimated || estimated || (existing.native && hadUnknownOrUnreported);
    existing.callCount += callCount;
    existing.completeness = workerUsageCompleteness(existing);
  }
  return [...merged.values()];
}

export function roundParticipantUsage(rounds: OrchestrationRoundStats[] = []): RoundParticipantUsage[] {
  return [...(Array.isArray(rounds) ? rounds : [])]
    .sort((a, b) => a.round - b.round)
    .flatMap((round) =>
      summarizeParticipantItems(Array.isArray(round.byWorker) ? round.byWorker : []).map((summary) => ({
        ...summary,
        round: round.round,
      })),
    );
}

export function participantUsageTotals(
  byWorker?: OrchestrationUsageStats[] | null,
  rounds?: OrchestrationRoundStats[] | null,
): ParticipantUsageSummary[] {
  if (Array.isArray(byWorker) && byWorker.length > 0) {
    return summarizeParticipantItems(byWorker);
  }
  const flattened = roundParticipantUsage(Array.isArray(rounds) ? rounds : []).map(
    ({ round: _round, key: _key, cacheTokens: _cacheTokens, totalTokens: _totalTokens, completeness: _completeness, ...item }) => item,
  );
  return summarizeParticipantItems(flattened);
}

export function workerMetric(item: OrchestrationUsageStats | undefined, metric: WorkerMetric): number | null {
  if (!item) return 0;
  if (metric === 'estimatedCostUsd' && !item.costKnown) return null;
  if (metric === 'totalTokens') {
    return amount(item.inputTokens) + amount(item.outputTokens) + amount(item.cacheReadTokens) + amount(item.cacheWriteTokens);
  }
  return amount(item[metric]);
}

export function workerChartRows(rounds: OrchestrationRoundStats[], series: OrchestrationUsageStats[], metric: WorkerMetric, cumulative: boolean) {
  const sums: (number | null)[] = series.map(() => 0);
  return rounds.map((round) => {
    const row: Record<string, number | null> = { round: round.round };
    const workers = new Map((round.byWorker || []).map((worker) => [workerKey(worker), worker]));
    series.forEach((worker, index) => {
      const value = workerMetric(workers.get(workerKey(worker)), metric);
      sums[index] = sums[index] === null || value === null ? null : sums[index]! + value;
      row[`worker${index}`] = cumulative ? sums[index] : value;
    });
    return row;
  });
}
