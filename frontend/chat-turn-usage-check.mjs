import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

async function loadTS(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

const chatUsage = await loadTS('./src/app/lib/chatUsage.ts');
const costFormat = await loadTS('./src/app/lib/costFormat.ts');
const apiMod = await loadTS('./src/app/lib/api.ts');

// 1. Nullable token counter parsing: exact 0 preserved, invalid/missing -> null (never 0).
assert.equal(chatUsage.parseNullableTokenCounter(0), 0);
assert.equal(chatUsage.parseNullableTokenCounter(11357), 11357);
for (const invalid of [null, undefined, NaN, Infinity, -Infinity, -1, 1.5, '0', '10', {}, [], Number.MAX_SAFE_INTEGER + 1]) {
  assert.equal(chatUsage.parseNullableTokenCounter(invalid), null, `expected null for ${String(invalid)}`);
}

// 2. Normalize Hub page covering Codex complete, measured 0, Antigravity complete & recovery partial,
//    Codex missing cache split, output-only zero partial, and unavailable/canceled/failed turns.
const rawPage = {
  turns: [
    {
      runId: 'run-unavailable-canceled',
      promptId: 'p-6',
      status: 'canceled',
      createdAt: 1700000600,
      finishedAt: 1700000605,
      model: null,
      source: null,
      usageState: 'unavailable',
      tokens: {
        inputTokens: null,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        totalTokens: null,
      },
    },
    {
      runId: 'run-partial-output-zero',
      promptId: 'p-5',
      status: 'succeeded',
      createdAt: 1700000500,
      finishedAt: 1700000504,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'partial',
      tokens: {
        inputTokens: null,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: 0,
        reasoningTokens: null,
        totalTokens: null,
      },
    },
    {
      runId: 'run-partial-missing-cache',
      promptId: 'p-4',
      status: 'succeeded',
      createdAt: 1700000400,
      finishedAt: 1700000410,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'partial',
      tokens: {
        inputTokens: 100,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: 10,
        reasoningTokens: null,
        totalTokens: null,
      },
    },
    {
      runId: 'run-antigravity-recovery-partial',
      promptId: 'p-3',
      status: 'succeeded',
      createdAt: 1700000300,
      finishedAt: 1700000320,
      model: 'gemini-3-pro',
      source: 'antigravity-acp-turn',
      usageState: 'partial',
      tokens: {
        inputTokens: 11311,
        inputUncachedTokens: 2342,
        cacheReadTokens: 8969,
        cacheWriteTokens: 0,
        outputTokens: 46,
        reasoningTokens: 35,
        totalTokens: 11357,
      },
    },
    {
      runId: 'run-measured-zero',
      promptId: 'p-2',
      status: 'succeeded',
      createdAt: 1700000200,
      finishedAt: 1700000202,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'complete',
      tokens: {
        inputTokens: 0,
        inputUncachedTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      },
    },
    {
      runId: 'run-codex-complete',
      promptId: 'p-1',
      status: 'succeeded',
      createdAt: 1700000100,
      finishedAt: 1700000108,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'complete',
      tokens: {
        inputTokens: 100,
        inputUncachedTokens: 20,
        cacheReadTokens: 80,
        cacheWriteTokens: 5,
        outputTokens: 10,
        reasoningTokens: 2,
        totalTokens: 115,
      },
    },
  ],
  summary: {
    turnCount: 6,
    unknownTurnCount: 1,
    partialTurnCount: 3,
    knownTokens: {
      inputTokens: 11511,
      inputUncachedTokens: 2362,
      cacheReadTokens: 9049,
      cacheWriteTokens: 5,
      outputTokens: 66,
      reasoningTokens: 37,
      totalTokens: 11472,
    },
  },
  nextCursor: 'cursor-page-2',
};

const page = chatUsage.normalizeChatUsagePage(rawPage);
assert.equal(page.turns.length, 6);
assert.equal(page.nextCursor, 'cursor-page-2');
assert.equal(page.summary.knownTokens.totalTokens, 11472);

// Defensive normalization: nil Go slice, negative/NaN counters, reasoning > output, recomputed summary.
const malformed = chatUsage.normalizeChatUsagePage({
  turns: [
    {
      runId: 'bad-counters',
      promptId: 'p-bad',
      status: 'failed',
      createdAt: 100,
      finishedAt: 101,
      model: '  ',
      source: 'codex-app-server-turn',
      usageState: 'partial',
      tokens: {
        inputTokens: -5,
        inputUncachedTokens: NaN,
        cacheReadTokens: '80',
        cacheWriteTokens: undefined,
        outputTokens: 10,
        reasoningTokens: 20, // exceeds output -> stripped to null
        totalTokens: null,
      },
    },
  ],
  summary: null,
  nextCursor: '',
});
assert.equal(malformed.turns[0].model, null);
assert.equal(malformed.turns[0].tokens.inputTokens, null);
assert.equal(malformed.turns[0].tokens.inputUncachedTokens, null);
assert.equal(malformed.turns[0].tokens.cacheReadTokens, null);
assert.equal(malformed.turns[0].tokens.outputTokens, 10);
assert.equal(malformed.turns[0].tokens.reasoningTokens, null);
assert.equal(malformed.summary.turnCount, 1);
assert.equal(malformed.summary.partialTurnCount, 1);
assert.equal(malformed.summary.knownTokens.inputTokens, null);
assert.equal(malformed.summary.knownTokens.outputTokens, 10);
assert.equal(malformed.summary.knownTokens.totalTokens, null);

const nilTurnsPage = chatUsage.normalizeChatUsagePage({ turns: null, summary: null, nextCursor: null });
assert.deepEqual(nilTurnsPage.turns, []);
assert.equal(nilTurnsPage.summary.turnCount, 0);
assert.equal(nilTurnsPage.summary.knownTokens.totalTokens, null);

// 3. Chart projection: oldest -> newest, non-mutating, honest breakdown without double-counting reasoning or input+cacheRead.
const beforeOrder = page.turns.map((t) => t.runId);
const points = chatUsage.projectChatUsageChartPoints(page.turns);
assert.deepEqual(page.turns.map((t) => t.runId), beforeOrder, 'projectChatUsageChartPoints must not mutate input');
assert.deepEqual(
  points.map((p) => p.runId),
  [
    'run-codex-complete',
    'run-measured-zero',
    'run-antigravity-recovery-partial',
    'run-partial-missing-cache',
    'run-partial-output-zero',
    'run-unavailable-canceled',
  ],
);

// Codex complete: stack sum == 20 + 80 + 5 + 10 == 115 (reasoning=2 NOT added, input=100 NOT stacked alongside cacheRead=80)
const codexPoint = points[0];
assert.equal(codexPoint.index, 1);
assert.equal(codexPoint.inputUncached, 20);
assert.equal(codexPoint.cacheRead, 80);
assert.equal(codexPoint.cacheWrite, 5);
assert.equal(codexPoint.output, 10);
assert.equal(codexPoint.unclassifiedKnown, null);
assert.equal(
  codexPoint.inputUncached + codexPoint.cacheRead + codexPoint.cacheWrite + codexPoint.output,
  codexPoint.totalValue,
);
assert.equal(codexPoint.totalValue, 115);
assert.equal(codexPoint.tokens.reasoningTokens, 2);
assert.equal(codexPoint.isComplete, true);
assert.equal(codexPoint.isMeasuredZero, false);
assert.equal(codexPoint.placeholderValue, null);
assert.deepEqual(codexPoint.missingFields, []);

// Measured zero: distinct from unavailable
const zeroPoint = points[1];
assert.equal(zeroPoint.isComplete, true);
assert.equal(zeroPoint.isMeasuredZero, true);
assert.equal(zeroPoint.isUnavailable, false);
assert.equal(zeroPoint.totalValue, 0);
assert.equal(zeroPoint.knownFloorTotal, 0);
assert.equal(zeroPoint.placeholderValue, null);

// Antigravity recovery partial: stack sum == 2342 + 8969 + 0 + 46 == 11357 (thought=35 NOT double-counted)
const agyPoint = points[2];
assert.equal(agyPoint.isPartial, true);
assert.equal(agyPoint.hasCompleteBreakdown, true);
assert.equal(agyPoint.inputUncached + agyPoint.cacheRead + agyPoint.cacheWrite + agyPoint.output, 11357);
assert.equal(agyPoint.unclassifiedKnown, null);
assert.equal(agyPoint.totalValue, 11357);
assert.equal(agyPoint.tokens.reasoningTokens, 35);

// Codex missing cache split: NEVER fabricate inputUncached = inputTokens
const missingCachePoint = points[3];
assert.equal(missingCachePoint.isPartial, true);
assert.equal(missingCachePoint.inputUncached, null);
assert.equal(missingCachePoint.cacheRead, null);
assert.equal(missingCachePoint.cacheWrite, null);
assert.equal(missingCachePoint.output, 10);
assert.equal(missingCachePoint.unclassifiedKnown, 100);
assert.equal(missingCachePoint.totalValue, null);
assert.equal(missingCachePoint.knownFloorTotal, 110);
assert.equal(missingCachePoint.hasCompleteBreakdown, false);
assert.ok(missingCachePoint.missingFields.includes('inputUncachedTokens'));
assert.ok(missingCachePoint.missingFields.includes('cacheReadTokens'));
assert.ok(missingCachePoint.missingFields.includes('totalTokens'));

// Output-only 0 partial: partial, NOT complete measured zero
const partialZeroPoint = points[4];
assert.equal(partialZeroPoint.isPartial, true);
assert.equal(partialZeroPoint.isMeasuredZero, false);
assert.equal(partialZeroPoint.output, 0);
assert.equal(partialZeroPoint.totalValue, null);
assert.equal(partialZeroPoint.knownFloorTotal, 0);

// Unavailable: null values for Line gap (connectNulls=false) + positive hatched placeholder for Bar
const unavailablePoint = points[5];
assert.equal(unavailablePoint.isUnavailable, true);
assert.equal(unavailablePoint.isMeasuredZero, false);
assert.equal(unavailablePoint.totalValue, null);
assert.equal(unavailablePoint.knownFloorTotal, null);
assert.equal(unavailablePoint.inputUncached, null);
assert.equal(unavailablePoint.output, null);
assert.ok(unavailablePoint.placeholderValue > 0, 'unavailable turn needs a non-zero visual placeholder bar height');

// 4. Lower-bound summary, page-scope metadata, and token formatting
const statusPage0WithMore = chatUsage.describeChatUsageSummary(page, 0);
assert.equal(statusPage0WithMore.isLowerBound, true);
assert.equal(statusPage0WithMore.allUnknown, false);
assert.equal(statusPage0WithMore.isPartialSessionScope, true);
assert.equal(statusPage0WithMore.completeTurnCount, 2);
assert.equal(statusPage0WithMore.partialTurnCount, 3);
assert.equal(statusPage0WithMore.unknownTurnCount, 1);

const completeSinglePage = chatUsage.normalizeChatUsagePage({
  turns: [rawPage.turns[5]],
  summary: {
    turnCount: 1,
    unknownTurnCount: 0,
    partialTurnCount: 0,
    knownTokens: rawPage.turns[5].tokens,
  },
  nextCursor: '',
});
const completeStatus = chatUsage.describeChatUsageSummary(completeSinglePage, 0);
assert.equal(completeStatus.isLowerBound, false);
assert.equal(completeStatus.isPartialSessionScope, false);
assert.equal(chatUsage.describeChatUsageSummary(completeSinglePage, 1).isPartialSessionScope, true);

const allUnknownPage = chatUsage.normalizeChatUsagePage({
  turns: [rawPage.turns[0]],
  summary: {
    turnCount: 1,
    unknownTurnCount: 1,
    partialTurnCount: 0,
    knownTokens: chatUsage.emptyChatUsageTokens(),
  },
  nextCursor: '',
});
assert.equal(chatUsage.describeChatUsageSummary(allUnknownPage, 0).allUnknown, true);

const zeroOnlyPage = chatUsage.normalizeChatUsagePage({
  turns: [rawPage.turns[4]],
  summary: {
    turnCount: 1,
    unknownTurnCount: 0,
    partialTurnCount: 0,
    knownTokens: rawPage.turns[4].tokens,
  },
  nextCursor: '',
});
assert.equal(chatUsage.describeChatUsageSummary(zeroOnlyPage, 0).hasMeasuredZeroTotal, true);

assert.equal(chatUsage.formatTokenCount(null), '—');
assert.equal(chatUsage.formatTokenCount(undefined), '—');
assert.equal(chatUsage.formatTokenCount(null, { lowerBound: true }), '—');
assert.equal(chatUsage.formatTokenCount(0), '0');
assert.equal(chatUsage.formatTokenCount(0, { lowerBound: true }), '≥ 0');
assert.equal(chatUsage.formatTokenCount(11472), '11,472');
assert.equal(chatUsage.formatTokenCount(11472, { lowerBound: true }), '≥ 11,472');
assert.equal(chatUsage.formatCompactTokenCount(11357, false), '11.4K');
assert.equal(chatUsage.formatCompactTokenCount(11472, true), '≥ 11.5K');
assert.equal(chatUsage.formatCompactTokenCount(0, false), '0');
assert.equal(chatUsage.formatCompactTokenCount(null, true), '—');

// 5. Legacy Hub 404 classifier & ApiError.code preservation
assert.equal(chatUsage.isChatStatsUnsupportedError(new apiMod.ApiError('HTTP 404', 404)), true);
assert.equal(chatUsage.isChatStatsUnsupportedError(new apiMod.ApiError('404 page not found', 404, undefined)), true);
assert.equal(chatUsage.isChatStatsUnsupportedError({ status: 404 }), true);
assert.equal(chatUsage.isChatStatsUnsupportedError(new apiMod.ApiError('session not found', 404, 'NOT_FOUND')), false);
assert.equal(chatUsage.isChatStatsUnsupportedError(new apiMod.ApiError('unauthorized', 401, 'UNAUTHORIZED')), false);
assert.equal(chatUsage.isChatStatsUnsupportedError(new apiMod.ApiError('timeout', 504, 'TIMEOUT')), false);
assert.equal(chatUsage.isChatStatsUnsupportedError(new apiMod.ApiError('runtime unavailable', 409, 'CHAT_RUNTIME_UNAVAILABLE')), false);
assert.equal(chatUsage.isChatStatsUnsupportedError(new Error('network error')), false);

// 6. CSV & JSON exports preserve empty/null for missing counters and include page scope metadata
const exportScope = {
  sessionId: 'sess-1',
  sessionTitle: 'Proof session, "v1"',
  pageIndex: 0,
  limit: 100,
  hasMore: true,
  nextCursor: 'cursor-page-2',
  exportedAt: '2026-11-30T00:00:00Z',
};
const exportedJson = JSON.parse(chatUsage.buildChatUsageExportJSON(page, exportScope));
assert.equal(exportedJson.scope.kind, 'chat-session-page');
assert.equal(exportedJson.scope.pageNumber, 1);
assert.equal(exportedJson.scope.partialSessionScope, true);
assert.equal(exportedJson.scope.summaryIsLowerBound, true);
assert.equal(exportedJson.turns[0].tokens.totalTokens, null, 'JSON export must keep missing values null');
assert.equal(exportedJson.turns[2].tokens.inputUncachedTokens, null);
assert.equal(exportedJson.turns[4].tokens.totalTokens, 0, 'JSON export must keep measured zero as 0');

const csvLines = chatUsage.buildChatUsageExportCSV(page, exportScope).split('\n');
assert.equal(csvLines.length, 7);
const headerCols = csvLines[0].split(',');
assert.equal(headerCols[0], 'pageNumber');
assert.equal(headerCols[1], 'pageScope');
// Row 1 is run-unavailable-canceled: all 7 token columns must be empty strings, NEVER '0'
const unavailableCols = csvLines[1].split(',');
assert.equal(unavailableCols[1], 'partial-session-page');
assert.equal(unavailableCols[9], 'unavailable');
assert.deepEqual(unavailableCols.slice(10), ['', '', '', '', '', '', '']);
// Row 5 is run-measured-zero: all 7 token columns must be '0'
const measuredZeroCols = csvLines[5].split(',');
assert.equal(measuredZeroCols[9], 'complete');
assert.deepEqual(measuredZeroCols.slice(10), ['0', '0', '0', '0', '0', '0', '0']);
// Row 3 is run-partial-missing-cache: inputTokens=100, outputTokens=10, missing fields empty
const partialCacheCols = csvLines[3].split(',');
assert.deepEqual(partialCacheCols.slice(10), ['100', '', '', '', '10', '', '']);

// 7. Contract-backed $0.00* helper check
assert.equal(costFormat.formatOptionalCostUsd(0, false, 2), '—');
assert.equal(costFormat.formatOptionalCostUsd(0, false, 4), '—');
assert.equal(costFormat.formatOptionalCostUsd(0, false, 6), '—');
assert.equal(costFormat.formatOptionalCostUsd(0, undefined, 2), '—');
assert.equal(costFormat.formatOptionalCostUsd(null, true, 2), '—');
assert.equal(costFormat.formatOptionalCostUsd(undefined, true, 2), '—');
assert.equal(costFormat.formatOptionalCostUsd('', true, 2), '—');
assert.equal(costFormat.formatOptionalCostUsd(NaN, true, 2), '—');
assert.equal(costFormat.formatOptionalCostUsd(-0.5, true, 2), '—');
assert.equal(costFormat.formatOptionalCostUsd(0, true, 2), '$0.00');
assert.equal(costFormat.formatOptionalCostUsd(0.4, false, 6), '$0.400000*');
assert.equal(costFormat.formatOptionalCostUsd(1.25, true, 2), '$1.25');
assert.equal(costFormat.formatOptionalCostUsd(0.05, false, 2), '$0.05*');

// 8. Bilingual i18n key parity for all new chatUsage* and chatRuntime* keys
const i18nSource = readFileSync(new URL('./src/app/lib/i18n.ts', import.meta.url), 'utf8');
const enBlock = i18nSource.slice(i18nSource.indexOf('  en: {'), i18nSource.indexOf('  zh: {'));
const zhBlock = i18nSource.slice(i18nSource.indexOf('  zh: {'));
const extractKeys = (block) =>
  [...block.matchAll(/^\s+(chat(?:Usage|Runtime)[A-Za-z0-9_]+):/gm)].map((match) => match[1]).sort();
const enKeys = extractKeys(enBlock);
const zhKeys = extractKeys(zhBlock);
assert.ok(enKeys.length >= 60, `expected >= 60 chatUsage/chatRuntime i18n keys, got ${enKeys.length}`);
assert.deepEqual(enKeys, zhKeys, 'en and zh chatUsage/chatRuntime keys must match 1:1');

console.log('Chat turn usage: nullable parsing, breakdown/partial/zero/unavailable projection, lower-bound summary, legacy 404, CSV/JSON exports, $0.00* cost helper and i18n parity passed.');
