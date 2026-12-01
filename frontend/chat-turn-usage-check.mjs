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

// 8. OpenCode ACP (`opencode-acp-turn`) turn usage: exact reported provider totals alongside honest null cache/reasoning
assert.equal(chatUsage.CHAT_USAGE_SOURCE_OPENCODE, 'opencode-acp-turn');

const openCodeTurn1 = {
  runId: 'run-opencode-1',
  promptId: 'p-oc-1',
  status: 'succeeded',
  createdAt: 1700001000,
  finishedAt: 1700001005,
  model: null,
  source: 'opencode-acp-turn',
  usageState: 'partial',
  tokens: {
    inputTokens: 11,
    inputUncachedTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: 5,
    reasoningTokens: null,
    totalTokens: 16,
  },
};
const openCodeTurn2 = {
  runId: 'run-opencode-2',
  promptId: 'p-oc-2',
  status: 'succeeded',
  createdAt: 1700001100,
  finishedAt: 1700001106,
  model: 'claude-sonnet-4',
  source: 'opencode-acp-turn',
  usageState: 'partial',
  tokens: {
    inputTokens: 29,
    inputUncachedTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: 13,
    reasoningTokens: null,
    totalTokens: 42,
  },
};
const openCodeCanceledTurn = {
  runId: 'run-opencode-canceled',
  promptId: 'p-oc-3',
  status: 'canceled',
  createdAt: 1700001200,
  finishedAt: 1700001203,
  model: null,
  source: 'opencode-acp-turn',
  usageState: 'partial',
  tokens: {
    inputTokens: 11,
    inputUncachedTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: 5,
    reasoningTokens: null,
    totalTokens: 16,
  },
};

const openCodeOnlyPage = chatUsage.normalizeChatUsagePage({
  turns: [openCodeTurn2, openCodeTurn1],
  summary: null,
  nextCursor: '',
});
assert.equal(openCodeOnlyPage.summary.turnCount, 2);
assert.equal(openCodeOnlyPage.summary.partialTurnCount, 2);
assert.equal(openCodeOnlyPage.summary.unknownTurnCount, 0);
assert.equal(openCodeOnlyPage.summary.knownTokens.inputTokens, 40);
assert.equal(openCodeOnlyPage.summary.knownTokens.inputUncachedTokens, null);
assert.equal(openCodeOnlyPage.summary.knownTokens.cacheReadTokens, null);
assert.equal(openCodeOnlyPage.summary.knownTokens.cacheWriteTokens, null);
assert.equal(openCodeOnlyPage.summary.knownTokens.outputTokens, 18);
assert.equal(openCodeOnlyPage.summary.knownTokens.reasoningTokens, null);
assert.equal(openCodeOnlyPage.summary.knownTokens.totalTokens, 58);

const openCodePoints = chatUsage.projectChatUsageChartPoints(openCodeOnlyPage.turns);
assert.equal(openCodePoints.length, 2);
assert.equal(openCodePoints[0].runId, 'run-opencode-1');
assert.equal(openCodePoints[0].isPartial, true);
assert.equal(openCodePoints[0].isComplete, false);
assert.equal(openCodePoints[0].hasExactReportedTotal, true);
assert.equal(openCodePoints[0].totalIsLowerBound, false);
assert.equal(openCodePoints[0].inputUncached, null);
assert.equal(openCodePoints[0].cacheRead, null);
assert.equal(openCodePoints[0].cacheWrite, null);
assert.equal(openCodePoints[0].unclassifiedKnown, 11);
assert.equal(openCodePoints[0].output, 5);
assert.equal(openCodePoints[0].totalValue, 16);
assert.equal(openCodePoints[0].unclassifiedKnown + openCodePoints[0].output, openCodePoints[0].totalValue);
assert.equal(openCodePoints[0].placeholderValue, null);
assert.deepEqual(openCodePoints[0].missingFields, [
  'inputUncachedTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
]);

// Existing Codex complete vs Antigravity recovery partial vs Codex missing-cache vs unavailable point flags
assert.equal(codexPoint.hasExactReportedTotal, true);
assert.equal(codexPoint.totalIsLowerBound, false);
assert.equal(agyPoint.hasExactReportedTotal, false);
assert.equal(agyPoint.totalIsLowerBound, true);
assert.equal(missingCachePoint.hasExactReportedTotal, false);
assert.equal(missingCachePoint.totalIsLowerBound, true);
assert.equal(unavailablePoint.hasExactReportedTotal, false);
assert.equal(unavailablePoint.totalIsLowerBound, true);

// Canceled OpenCode turn does NOT get exact reported total status
const canceledOpenCodePoints = chatUsage.projectChatUsageChartPoints([openCodeCanceledTurn]);
assert.equal(canceledOpenCodePoints[0].hasExactReportedTotal, false);
assert.equal(canceledOpenCodePoints[0].totalIsLowerBound, true);

// Summary status: pure succeeded OpenCode page has exact total/input/output & breakdown-only partial banner
const openCodeSummaryStatus = chatUsage.describeChatUsageSummary(openCodeOnlyPage, 0);
assert.equal(openCodeSummaryStatus.isLowerBound, true);
assert.equal(openCodeSummaryStatus.totalIsLowerBound, false);
assert.equal(openCodeSummaryStatus.inputTotalIsLowerBound, false);
assert.equal(openCodeSummaryStatus.outputIsLowerBound, false);
assert.equal(openCodeSummaryStatus.hasBreakdownOnlyPartial, true);
assert.equal(openCodeSummaryStatus.allUnknown, false);

// Mixed Codex complete + OpenCode succeeded keeps exact totals while flagging breakdown-only partial
const mixedCompleteAndOpenCodePage = chatUsage.normalizeChatUsagePage({
  turns: [openCodeTurn1, rawPage.turns[5]],
  summary: null,
  nextCursor: '',
});
const mixedCompleteOpenCodeStatus = chatUsage.describeChatUsageSummary(mixedCompleteAndOpenCodePage, 0);
assert.equal(mixedCompleteOpenCodeStatus.isLowerBound, true);
assert.equal(mixedCompleteOpenCodeStatus.totalIsLowerBound, false);
assert.equal(mixedCompleteOpenCodeStatus.inputTotalIsLowerBound, false);
assert.equal(mixedCompleteOpenCodeStatus.outputIsLowerBound, false);
assert.equal(mixedCompleteOpenCodeStatus.hasBreakdownOnlyPartial, true);
assert.equal(mixedCompleteAndOpenCodePage.summary.knownTokens.totalTokens, 131);

// Mixed OpenCode succeeded + unavailable/canceled turn MUST still keep totalIsLowerBound = true
const mixedWithUnavailablePage = chatUsage.normalizeChatUsagePage({
  turns: [rawPage.turns[0], openCodeTurn1],
  summary: null,
  nextCursor: '',
});
const mixedWithUnavailableStatus = chatUsage.describeChatUsageSummary(mixedWithUnavailablePage, 0);
assert.equal(mixedWithUnavailableStatus.isLowerBound, true);
assert.equal(mixedWithUnavailableStatus.totalIsLowerBound, true);
assert.equal(mixedWithUnavailableStatus.inputTotalIsLowerBound, true);
assert.equal(mixedWithUnavailableStatus.outputIsLowerBound, true);
assert.equal(mixedWithUnavailableStatus.hasBreakdownOnlyPartial, false);

// Canceled OpenCode turn page keeps totalIsLowerBound = true
const canceledOpenCodePage = chatUsage.normalizeChatUsagePage({
  turns: [openCodeCanceledTurn],
  summary: null,
  nextCursor: '',
});
const canceledOpenCodeStatus = chatUsage.describeChatUsageSummary(canceledOpenCodePage, 0);
assert.equal(canceledOpenCodeStatus.totalIsLowerBound, true);
assert.equal(canceledOpenCodeStatus.hasBreakdownOnlyPartial, false);

// OpenCode CSV & JSON exports preserve exact reported integers and empty/null unreported fields
const openCodeExportScope = {
  sessionId: 'sess-oc',
  sessionTitle: 'OpenCode Proof Chat',
  pageIndex: 0,
  limit: 100,
  hasMore: false,
  nextCursor: '',
  exportedAt: '2026-11-30T00:00:00Z',
};
const openCodeJson = JSON.parse(chatUsage.buildChatUsageExportJSON(openCodeOnlyPage, openCodeExportScope));
assert.equal(openCodeJson.turns[1].source, 'opencode-acp-turn');
assert.equal(openCodeJson.turns[1].tokens.inputTokens, 11);
assert.equal(openCodeJson.turns[1].tokens.inputUncachedTokens, null);
assert.equal(openCodeJson.turns[1].tokens.cacheReadTokens, null);
assert.equal(openCodeJson.turns[1].tokens.cacheWriteTokens, null);
assert.equal(openCodeJson.turns[1].tokens.outputTokens, 5);
assert.equal(openCodeJson.turns[1].tokens.reasoningTokens, null);
assert.equal(openCodeJson.turns[1].tokens.totalTokens, 16);

const openCodeCsvLines = chatUsage.buildChatUsageExportCSV(openCodeOnlyPage, openCodeExportScope).split('\n');
assert.equal(openCodeCsvLines.length, 3);
const openCodeCsvRow = openCodeCsvLines[2].split(',');
assert.equal(openCodeCsvRow[7], 'opencode-acp-turn');
assert.equal(openCodeCsvRow[9], 'partial');
assert.deepEqual(openCodeCsvRow.slice(10), ['11', '', '', '', '5', '', '16']);

// 8b. Exact OpenCode Bridge breakdown marker shapes (matching internal/hub/chat_usage_test.go:15-38)
// Shape 1: new Bridge breakdown=true, native gateway reasoning + real 0 cache -> complete
const openCodeBreakdownReasoningTurn = {
  runId: 'run-oc-bd-reasoning',
  promptId: 'p-oc-bd-1',
  status: 'succeeded',
  createdAt: 1700001400,
  finishedAt: 1700001404,
  model: 'gpt-6.1-terra',
  source: 'opencode-acp-turn',
  usageState: 'complete',
  tokens: {
    inputTokens: 5148,
    inputUncachedTokens: 5148,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 49,
    reasoningTokens: 32,
    totalTokens: 5197,
  },
};
// Shape 2: new Bridge breakdown=true, read+write cache + real 0 reasoning -> complete
const openCodeBreakdownCacheTurn = {
  runId: 'run-oc-bd-cache',
  promptId: 'p-oc-bd-2',
  status: 'succeeded',
  createdAt: 1700001500,
  finishedAt: 1700001504,
  model: 'gpt-6.1-terra',
  source: 'opencode-acp-turn',
  usageState: 'complete',
  tokens: {
    inputTokens: 60,
    inputUncachedTokens: 20,
    cacheReadTokens: 40,
    cacheWriteTokens: 5,
    outputTokens: 3,
    reasoningTokens: 0,
    totalTokens: 68,
  },
};
// Shape 3: new Bridge breakdown=true, unexplained balance -> partial (inputTokens/outputTokens null, inputUncached 20, total 28)
const openCodeUnexplainedBalanceTurn = {
  runId: 'run-oc-bd-unexplained',
  promptId: 'p-oc-bd-3',
  status: 'succeeded',
  createdAt: 1700001600,
  finishedAt: 1700001604,
  model: 'gpt-6.1-terra',
  source: 'opencode-acp-turn',
  usageState: 'partial',
  tokens: {
    inputTokens: null,
    inputUncachedTokens: 20,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: 28,
  },
};
// Shape 4a: old Bridge record without breakdown marker (20 + 3 != 28) -> partial, input/output are lower bounds
const openCodeOldUnreconciledTurn = {
  runId: 'run-oc-old-28',
  promptId: 'p-oc-old-28',
  status: 'succeeded',
  createdAt: 1700001700,
  finishedAt: 1700001704,
  model: null,
  source: 'opencode-acp-turn',
  usageState: 'partial',
  tokens: {
    inputTokens: 20,
    inputUncachedTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: 3,
    reasoningTokens: null,
    totalTokens: 28,
  },
};

const openCodeCompleteBreakdownPage = chatUsage.normalizeChatUsagePage({
  turns: [openCodeBreakdownCacheTurn, openCodeBreakdownReasoningTurn],
  summary: null,
  nextCursor: '',
});
assert.equal(openCodeCompleteBreakdownPage.summary.turnCount, 2);
assert.equal(openCodeCompleteBreakdownPage.summary.partialTurnCount, 0);
assert.equal(openCodeCompleteBreakdownPage.summary.unknownTurnCount, 0);
assert.deepEqual(openCodeCompleteBreakdownPage.summary.knownTokens, {
  inputTokens: 5208,
  inputUncachedTokens: 5168,
  cacheReadTokens: 40,
  cacheWriteTokens: 5,
  outputTokens: 52,
  reasoningTokens: 32,
  totalTokens: 5265,
});
const openCodeCompleteBreakdownStatus = chatUsage.describeChatUsageSummary(openCodeCompleteBreakdownPage, 0);
assert.equal(openCodeCompleteBreakdownStatus.isLowerBound, false);
assert.equal(openCodeCompleteBreakdownStatus.totalIsLowerBound, false);
assert.equal(openCodeCompleteBreakdownStatus.inputTotalIsLowerBound, false);
assert.equal(openCodeCompleteBreakdownStatus.outputIsLowerBound, false);
assert.equal(openCodeCompleteBreakdownStatus.hasBreakdownOnlyPartial, false);
assert.equal(openCodeCompleteBreakdownStatus.completeTurnCount, 2);

const openCodeCompletePoints = chatUsage.projectChatUsageChartPoints(openCodeCompleteBreakdownPage.turns);
assert.equal(openCodeCompletePoints[0].runId, 'run-oc-bd-reasoning');
assert.equal(openCodeCompletePoints[0].isComplete, true);
assert.equal(openCodeCompletePoints[0].hasCompleteBreakdown, true);
assert.equal(openCodeCompletePoints[0].cacheRead, 0);
assert.equal(openCodeCompletePoints[0].cacheWrite, 0);
assert.equal(openCodeCompletePoints[0].tokens.reasoningTokens, 32);
assert.equal(openCodeCompletePoints[0].unclassifiedKnown, null);
assert.deepEqual(openCodeCompletePoints[0].missingFields, []);
assert.equal(openCodeCompletePoints[1].runId, 'run-oc-bd-cache');
assert.equal(openCodeCompletePoints[1].isComplete, true);
assert.equal(openCodeCompletePoints[1].hasCompleteBreakdown, true);
assert.equal(openCodeCompletePoints[1].inputUncached, 20);
assert.equal(openCodeCompletePoints[1].cacheRead, 40);
assert.equal(openCodeCompletePoints[1].cacheWrite, 5);
assert.equal(openCodeCompletePoints[1].output, 3);
assert.equal(openCodeCompletePoints[1].tokens.reasoningTokens, 0);
assert.equal(openCodeCompletePoints[1].unclassifiedKnown, null);
assert.deepEqual(openCodeCompletePoints[1].missingFields, []);

// CSV preserves literal 0s for new Bridge complete breakdown turns (never blanks)
const openCodeCompleteCsv = chatUsage.buildChatUsageExportCSV(openCodeCompleteBreakdownPage, openCodeExportScope).split('\n');
assert.deepEqual(openCodeCompleteCsv[1].split(',').slice(10), ['60', '20', '40', '5', '3', '0', '68']);
assert.deepEqual(openCodeCompleteCsv[2].split(',').slice(10), ['5148', '5148', '0', '0', '49', '32', '5197']);

// Unexplained balance (breakdown=true, total 28, uncached 20, input/output null) -> exact total, lower-bound input/output
const openCodeUnexplainedPage = chatUsage.normalizeChatUsagePage({
  turns: [openCodeUnexplainedBalanceTurn],
  summary: null,
  nextCursor: '',
});
const openCodeUnexplainedStatus = chatUsage.describeChatUsageSummary(openCodeUnexplainedPage, 0);
assert.equal(openCodeUnexplainedStatus.isLowerBound, true);
assert.equal(openCodeUnexplainedStatus.totalIsLowerBound, false);
assert.equal(openCodeUnexplainedStatus.inputTotalIsLowerBound, true);
assert.equal(openCodeUnexplainedStatus.outputIsLowerBound, true);
assert.equal(openCodeUnexplainedStatus.hasBreakdownOnlyPartial, true);
const openCodeUnexplainedPoint = chatUsage.projectChatUsageChartPoints(openCodeUnexplainedPage.turns)[0];
assert.equal(openCodeUnexplainedPoint.inputUncached, 20);
assert.equal(openCodeUnexplainedPoint.unclassifiedKnown, 8);
assert.equal(openCodeUnexplainedPoint.totalValue, 28);
assert.equal(openCodeUnexplainedPoint.hasExactReportedTotal, true);
assert.equal(openCodeUnexplainedPoint.totalIsLowerBound, false);

// Old Bridge unreconciled record (20 + 3 != 28) -> exact total 28, lower-bound input & output!
const openCodeOld28Page = chatUsage.normalizeChatUsagePage({
  turns: [openCodeOldUnreconciledTurn],
  summary: null,
  nextCursor: '',
});
const openCodeOld28Status = chatUsage.describeChatUsageSummary(openCodeOld28Page, 0);
assert.equal(openCodeOld28Status.isLowerBound, true);
assert.equal(openCodeOld28Status.totalIsLowerBound, false);
assert.equal(openCodeOld28Status.inputTotalIsLowerBound, true);
assert.equal(openCodeOld28Status.outputIsLowerBound, true);
assert.equal(openCodeOld28Status.hasBreakdownOnlyPartial, true);
const openCodeOld28Point = chatUsage.projectChatUsageChartPoints(openCodeOld28Page.turns)[0];
assert.equal(openCodeOld28Point.unclassifiedKnown, 25);
assert.equal(openCodeOld28Point.output, 3);
assert.equal(openCodeOld28Point.totalValue, 28);

// Mixed page: new complete breakdown turns + old Bridge partial turn -> exact total 5293, partial breakdown banner, lower-bound input/output/cache/reasoning
const openCodeMixedNewAndOldPage = chatUsage.normalizeChatUsagePage({
  turns: [openCodeOldUnreconciledTurn, openCodeBreakdownCacheTurn, openCodeBreakdownReasoningTurn],
  summary: null,
  nextCursor: '',
});
const openCodeMixedNewAndOldStatus = chatUsage.describeChatUsageSummary(openCodeMixedNewAndOldPage, 0);
assert.equal(openCodeMixedNewAndOldStatus.completeTurnCount, 2);
assert.equal(openCodeMixedNewAndOldStatus.partialTurnCount, 1);
assert.equal(openCodeMixedNewAndOldStatus.totalIsLowerBound, false);
assert.equal(openCodeMixedNewAndOldStatus.inputTotalIsLowerBound, true);
assert.equal(openCodeMixedNewAndOldStatus.outputIsLowerBound, true);
assert.equal(openCodeMixedNewAndOldStatus.hasBreakdownOnlyPartial, true);
assert.equal(openCodeMixedNewAndOldPage.summary.knownTokens.totalTokens, 5293);
assert.equal(openCodeMixedNewAndOldPage.summary.knownTokens.cacheReadTokens, 40);
assert.equal(openCodeMixedNewAndOldPage.summary.knownTokens.cacheWriteTokens, 5);
assert.equal(openCodeMixedNewAndOldPage.summary.knownTokens.reasoningTokens, 32);

// 9. Bilingual i18n key parity for all new chatUsage* and chatRuntime* keys
const i18nSource = readFileSync(new URL('./src/app/lib/i18n.ts', import.meta.url), 'utf8');
const enBlock = i18nSource.slice(i18nSource.indexOf('  en: {'), i18nSource.indexOf('  zh: {'));
const zhBlock = i18nSource.slice(i18nSource.indexOf('  zh: {'));
const extractKeys = (block) =>
  [...block.matchAll(/^\s+(chat(?:Usage|Runtime)[A-Za-z0-9_]+):/gm)].map((match) => match[1]).sort();
const enKeys = extractKeys(enBlock);
const zhKeys = extractKeys(zhBlock);
assert.ok(enKeys.length >= 69, `expected >= 69 chatUsage/chatRuntime i18n keys, got ${enKeys.length}`);
assert.deepEqual(enKeys, zhKeys, 'en and zh chatUsage/chatRuntime keys must match 1:1');

console.log('Chat turn usage: nullable parsing, breakdown/partial/zero/unavailable/OpenCode projection, lower-bound & exact-total summary, legacy 404, CSV/JSON exports, $0.00* cost helper and i18n parity passed.');
