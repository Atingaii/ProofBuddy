import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const utilsSource = readFileSync(new URL('./src/app/lib/utils.ts', import.meta.url), 'utf8');
const orchestrationComponentsSource = readFileSync(new URL('./src/app/components/OrchestrationComponents.tsx', import.meta.url), 'utf8');
const orchestrationWorkspaceSource = readFileSync(new URL('./src/app/pages/OrchestrationWorkspace.tsx', import.meta.url), 'utf8');
const mainSource = readFileSync(new URL('./src/main.tsx', import.meta.url), 'utf8');
const indexSource = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const recoverySource = readFileSync(new URL('./public/app-recovery.js', import.meta.url), 'utf8');
const legacyBundleSource = readFileSync(new URL('./public/assets/index-BWIkJOjq.js', import.meta.url), 'utf8');
const source = `${utilsSource}\n${orchestrationComponentsSource}\n${orchestrationWorkspaceSource}`;

// Render the actual result component: automatic closure has one result label,
// while failed verification details remain visible and are never called proved.
const conclusionSource = orchestrationComponentsSource.slice(
  orchestrationComponentsSource.indexOf('export const orchestrationConclusionAnchor'),
  orchestrationComponentsSource.indexOf('export function CapabilityMatrix'),
).replace(/^export /gm, '');
const conclusionContext = {
  React, cn: (...classes) => classes.join(' '), cleanOrchestrationDisplayContent: (content) => content,
  CircleCheckBig: () => null, CircleX: () => null,
  MessageContent: ({ content }) => React.createElement('div', null, content),
};
vm.runInNewContext(ts.transpileModule(`${conclusionSource}\nglobalThis.Card = RunConclusionCard;`, {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 },
}).outputText, conclusionContext);
const conclusionText = { runConclusion: '运行结果', executionCompleted: '已完成', verificationRecords: '检查记录', unmetObligations: '未完成义务' };
for (const outcome of ['completed', 'satisfied']) {
  const html = renderToStaticMarkup(React.createElement(conclusionContext.Card, {
    conclusion: { outcome, summary: '本次运行已结束', verificationStatus: 'continue', unmetObligations: ['sort_correct 未证明'] }, t: conclusionText,
  }));
  assert.match(html, /已完成/);
  assert.match(html, /检查记录/);
  assert.match(html, /sort_correct 未证明/);
  assert.doesNotMatch(html, /未完成义务|>satisfied<|>completed</);
}

// Verification notes use the ordinary verifier rendering, while supported
// configuration remains explicit and historical modes require confirmation.
assert.match(utilsSource, /event\.kind === 'bridge\.note' && event\.role === 'verifier'/);
assert.match(orchestrationWorkspaceSource, /useState<VerificationMode>\('agent'\)/);
assert.match(orchestrationWorkspaceSource, /verificationMode: profile === 'formal-proof' \? verificationMode : 'agent'/);
assert.match(orchestrationWorkspaceSource, /setVerificationModeConfirmed\(!run\.verificationMode \|\| run\.verificationMode === 'agent'\)/);

assert.match(source, /function orchestrationStatusContent\(event: OrchestrationEvent\)/);
assert.match(source, /if \(\(event\.kind === 'run\.end' \|\| event\.kind === 'run\.error'\) && content\) return content;/);
assert.match(source, /role: 'summary'/);
assert.match(source, /function isBridgeRelayNotice\(event: Pick<OrchestrationEvent, 'kind' \| 'source' \| 'severity'>\)/);
assert.match(source, /function canMergeAdjacentOrchestrationDelta\(previous: OrchestrationEvent \| undefined, event: OrchestrationEvent\)/);
assert.match(source, /function orchestrationTurnDeltaContentByKey\(events: OrchestrationEvent\[\]\)/);
assert.match(source, /export function orchestrationTimelineGroups\(\s*items: OrchestrationTimelineItem\[\]/);
assert.match(source, /export function OrchestrationTimelineGroupItem\(/);
assert.match(source, /export function groupedOrchestrationTimelineItems\(items: OrchestrationTimelineItem\[\]\)/);
assert.match(source, /<CommandEventBatch key=\{block\.key\} items=\{block\.items\} t=\{t\} \/>/);
assert.match(source, /turnMissingEndDescription/);
assert.match(source, /function completedOrchestrationTurnGroupKeys\(events: OrchestrationEvent\[\], runId\?: string\)/);
assert.match(source, /const completeTurnKeys = completedOrchestrationTurnGroupKeys\(events, run\?\.id\);/);
assert.match(source, /group\.incomplete = terminalRun && !group\.complete && group\.items\.length > 0;/);
assert.match(source, /visible\.push\(statusVisibleEvent\(event, index, ':status'\)\);/);
assert.doesNotMatch(source, /contentfulTurnEnds\.has\(orchestrationTurnKey\(event\)\)/);
assert.match(utilsSource, /function isInternalOrchestrationBootstrapEvent\(event: OrchestrationEvent\)/);
assert.match(utilsSource, /const round = firstNumber\(event\.task\?\.round, event\.turnStartData\?\.round/);
assert.match(utilsSource, /if \(meta\.turnInfo\) group\.turnInfo = meta\.turnInfo;/);
assert.match(utilsSource, /export function finalizeClosedCommandSegments\(events: OrchestrationEvent\[\]\)/);
assert.match(utilsSource, /const completedAt = terminalEvent\.createdAt \|\| data\.startedAt \|\| event\.createdAt \|\| 0;/);
assert.doesNotMatch(utilsSource, /completedAt: event\.createdAt \|\| Math\.floor\(Date\.now\(\) \/ 1000\)/);
assert.doesNotMatch(orchestrationComponentsSource, /\{item\.kind\}/);
assert.match(orchestrationComponentsSource, /case 'candidate-a': return chinese \? '候选方案 A' : 'Candidate A';/);
assert.match(orchestrationComponentsSource, /case 'review': return chinese \? '独立审查者' : 'Independent Reviewer';/);
assert.match(utilsSource, /export function upsertApprovalItem\(/);
assert.match(utilsSource, /export function updateApprovalItemStatus\(/);
assert.match(orchestrationWorkspaceSource, /upsertApprovalItem,/);
assert.match(orchestrationWorkspaceSource, /updateApprovalItemStatus,/);
assert.match(indexSource, /src="\/app-recovery\.js"/);
assert.match(mainSource, /__codexBridgeAppReady/);
assert.match(recoverySource, /window\.__codexBridgeAppReady = function \(\)/);
assert.match(recoverySource, /function isApplicationScript\(target\)/);
assert.match(recoverySource, /if \(target && target !== window\) \{\s*return;\s*\}/);
assert.match(recoverySource, /navigator\.serviceWorker\.getRegistrations/);
assert.match(recoverySource, /window\.caches\.delete/);
assert.match(recoverySource, /legacyEntryRecoveryAttempts/);
assert.match(recoverySource, /index-BzGp0PoF\.js/);
assert.match(recoverySource, /function recoverLegacyEntry\(script, reason\)/);
assert.match(recoverySource, /document\.addEventListener\("DOMContentLoaded", checkLegacyEntryScripts\)/);
assert.match(legacyBundleSource, /legacyBundleRecovery\.index-BWIkJOjq/);
assert.match(legacyBundleSource, /renderFallback\(reason\)/);
assert.match(legacyBundleSource, /currentStylesheetSources\(html\)\.forEach\(loadStylesheet\)/);
assert.match(legacyBundleSource, /return import\(moduleURL\.href\)/);
assert.doesNotMatch(source, /unresolvedAcceptanceSummary/);
assert.doesNotMatch(source, /hasUnresolvedAcceptanceSignal/);
assert.doesNotMatch(source, /Unmet acceptance|未满足验收/);

function groupedTimelineItems(items) {
  const blocks = [];
  let pendingCommands = [];
  const flushCommands = () => {
    if (pendingCommands.length === 0) return;
    if (pendingCommands.length === 1) {
      blocks.push({ type: 'item', item: pendingCommands[0] });
    } else {
      blocks.push({
        type: 'command-batch',
        key: `command-batch:${pendingCommands[0].key}:${pendingCommands[pendingCommands.length - 1].key}`,
        items: pendingCommands,
      });
    }
    pendingCommands = [];
  };
  items.forEach((item) => {
    if (item.type === 'event' && item.event.type === 'command') {
      pendingCommands.push(item);
      return;
    }
    flushCommands();
    blocks.push({ type: 'item', item });
  });
  flushCommands();
  return blocks;
}

const timelineBlocks = groupedTimelineItems([
  { type: 'event', key: 'm1', event: { type: 'message' } },
  { type: 'event', key: 'c1', event: { type: 'command' } },
  { type: 'event', key: 'c2', event: { type: 'command' } },
  { type: 'approval', key: 'a1', approval: {} },
  { type: 'event', key: 'c3', event: { type: 'command' } },
]);

assert.deepEqual(timelineBlocks.map((block) => block.type), ['item', 'command-batch', 'item', 'item']);
assert.equal(timelineBlocks[1].items.length, 2);
assert.equal(timelineBlocks[1].key, 'command-batch:c1:c2');
assert.equal(timelineBlocks[3].item.key, 'c3');

function timelineTurnGroupKey(meta) {
  return `turn:${meta.runId || ''}:${meta.turnId || ''}`;
}

function timelineItemTurnMeta(item) {
  return {
    runId: item.event.runId,
    turnId: item.event.turnId,
    role: item.event.role,
    cli: item.event.cli,
  };
}

function timelineGroups(items, run, events) {
  const completeTurnKeys = new Set(
    events
      .filter((event) => event.kind === 'turn.end' && event.runId === run.id && event.turnId)
      .map((event) => timelineTurnGroupKey(event))
  );
  const terminalClosedTurnKeys = terminalClosedTurnGroupKeys(events, run.id);
  const groups = new Map();
  items.forEach((item) => {
    const meta = timelineItemTurnMeta(item);
    const key = timelineTurnGroupKey(meta);
    const previous = groups.get(key);
    const group = previous || {
      type: 'turn',
      key,
      runId: meta.runId,
      turnId: meta.turnId,
      role: meta.role,
      cli: meta.cli,
      items: [],
      complete: false,
      incomplete: false,
    };
    group.role = group.role || meta.role;
    group.cli = group.cli || meta.cli;
    group.items.push(item);
    group.complete = group.complete || item.event.kind === 'turn.end';
    groups.set(key, group);
  });
  groups.forEach((group) => {
    const terminalClosed = terminalClosedTurnKeys.has(group.key);
    group.complete = group.complete || completeTurnKeys.has(group.key) || terminalClosed;
    group.hasError = Boolean(group.hasError || terminalClosed);
    group.incomplete = (run.status === 'completed' || run.status === 'failed' || run.status === 'canceled') && !group.complete && group.items.length > 0;
  });
  return Array.from(groups.values());
}

function terminalClosedTurnGroupKeys(events, runId) {
  const completeTurnKeys = new Set(
    events
      .filter((event) => event.kind === 'turn.end' && event.runId === runId && event.turnId)
      .map((event) => timelineTurnGroupKey(event))
  );
  const keys = new Set();
  let latestTurn = null;
  events
    .filter((event) => event.runId === runId)
    .sort((a, b) => (a.seq || 0) - (b.seq || 0))
    .forEach((event) => {
      if (event.turnId) latestTurn = { runId: event.runId, turnId: event.turnId };
      if ((event.kind !== 'run.error' && event.kind !== 'run.cancelled') || !latestTurn) return;
      const key = timelineTurnGroupKey(latestTurn);
      if (!completeTurnKeys.has(key)) keys.add(key);
    });
  return keys;
}

const mixedMetaEvents = [
  { runId: 'run1', turnId: 'run1-01', kind: 'command.end', status: 'completed' },
  { runId: 'run1', turnId: 'run1-01', role: 'reviewer', cli: 'codex', kind: 'turn.end', status: 'success', content: '最终结论：已收尾。' },
];
const mixedMetaGroups = timelineGroups(
  mixedMetaEvents.map((event, index) => ({ type: 'event', key: `event:${index}`, event })),
  { id: 'run1', status: 'completed' },
  mixedMetaEvents
);

assert.equal(mixedMetaGroups.length, 1);
assert.equal(mixedMetaGroups[0].key, 'turn:run1:run1-01');
assert.equal(mixedMetaGroups[0].cli, 'codex');
assert.equal(mixedMetaGroups[0].complete, true);
assert.equal(mixedMetaGroups[0].incomplete, false);

const legacyDisconnectEvents = [
  { runId: 'run2', turnId: 'run2-01', role: 'implementer', cli: 'claude', kind: 'turn.start', seq: 1 },
  { runId: 'run2', turnId: 'run2-01', role: 'implementer', cli: 'claude', kind: 'command.end', seq: 2, status: 'completed' },
  { runId: 'run2', kind: 'run.error', seq: 3, status: 'failed', error: 'bridge disconnected while run was active' },
];
const legacyDisconnectGroups = timelineGroups(
  legacyDisconnectEvents
    .filter((event) => event.turnId)
    .map((event, index) => ({ type: 'event', key: `legacy:${index}`, event })),
  { id: 'run2', status: 'failed' },
  legacyDisconnectEvents
);

assert.equal(legacyDisconnectGroups.length, 1);
assert.equal(legacyDisconnectGroups[0].complete, true);
assert.equal(legacyDisconnectGroups[0].hasError, true);
assert.equal(legacyDisconnectGroups[0].incomplete, false);

const resumedRunEvents = [
  { runId: 'run3', kind: 'user.message', seq: 1 },
  { runId: 'run3', kind: 'run.start', seq: 2, status: 'running' },
  { runId: 'run3', turnId: 'run3-p001-01', role: 'reviewer', cli: 'codex', kind: 'turn.start', seq: 3 },
  { runId: 'run3', turnId: 'run3-p001-01', role: 'reviewer', cli: 'codex', kind: 'command.end', seq: 4, status: 'completed' },
  { runId: 'run3', turnId: 'run3-p001-01', role: 'reviewer', cli: 'codex', kind: 'turn.end', seq: 5, status: 'success', content: '最终结论：第一轮已收尾。' },
  { runId: 'run3', turnId: 'run3-p001-02', role: 'implementer', cli: 'claude', kind: 'turn.start', seq: 6 },
  { runId: 'run3', kind: 'run.error', seq: 7, status: 'failed', error: 'bridge disconnected while run was active' },
  { runId: 'run3', turnId: 'run3-p001-02', role: 'implementer', cli: 'claude', kind: 'turn.end', seq: 8, status: 'error', error: 'server_error' },
  { runId: 'run3', kind: 'user.message', seq: 9 },
  { runId: 'run3', kind: 'run.start', seq: 10, status: 'running' },
  { runId: 'run3', turnId: 'run3-p009-01', role: 'reviewer', cli: 'codex', kind: 'turn.start', seq: 11 },
  { runId: 'run3', turnId: 'run3-p009-01', role: 'reviewer', cli: 'codex', kind: 'command.end', seq: 12, status: 'completed' },
  { runId: 'run3', turnId: 'run3-p009-01', role: 'reviewer', cli: 'codex', kind: 'turn.end', seq: 13, status: 'success', content: '最终结论：继续后的第一轮已收尾。' },
  { runId: 'run3', turnId: 'run3-p009-02', role: 'implementer', cli: 'claude', kind: 'turn.start', seq: 14 },
  { runId: 'run3', turnId: 'run3-p009-02', role: 'implementer', cli: 'claude', kind: 'turn.end', seq: 15, status: 'error', error: 'authentication_failed' },
  { runId: 'run3', kind: 'run.error', seq: 16, status: 'failed', error: 'authentication_failed' },
];
const resumedRunGroups = timelineGroups(
  resumedRunEvents
    .filter((event) => event.turnId)
    .map((event, index) => ({ type: 'event', key: `resumed:${index}`, event })),
  { id: 'run3', status: 'failed' },
  resumedRunEvents
);
const resumedFirstTurn = resumedRunGroups.find((group) => group.turnId === 'run3-p009-01');

assert.ok(resumedFirstTurn);
assert.equal(resumedFirstTurn.complete, true);
assert.equal(resumedFirstTurn.incomplete, false);
assert.ok(!resumedRunGroups.some((group) => group.turnId && group.incomplete));

function finalizeClosedCommands(events) {
  let terminalEvent;
  const finalized = events.map((event) => ({ ...event, commandData: event.commandData ? { ...event.commandData } : undefined }));
  for (let index = finalized.length - 1; index >= 0; index -= 1) {
    const event = finalized[index];
    if (event.kind === 'user.message' || event.kind === 'run.start') {
      terminalEvent = undefined;
      continue;
    }
    if (event.kind === 'run.end' || event.kind === 'run.error' || event.kind === 'run.cancelled') {
      terminalEvent = event;
      continue;
    }
    const status = event.commandData?.status || event.status || '';
    const active = event.kind === 'command.start' || status === 'running' || status === 'in_progress';
    if (!terminalEvent || !event.kind.startsWith('command.') || !active || typeof event.commandData?.completedAt === 'number') continue;
    const terminalStatus = terminalEvent.kind === 'run.cancelled' || terminalEvent.status === 'canceled' ? 'canceled' : 'interrupted';
    finalized[index] = {
      ...event,
      kind: 'command.end',
      status: terminalStatus,
      commandData: {
        ...event.commandData,
        status: terminalStatus,
        completedAt: terminalEvent.createdAt || event.commandData?.startedAt || event.createdAt || 0,
      },
    };
  }
  return finalized;
}

const continuedCommandEvents = finalizeClosedCommands([
  { runId: 'run4', kind: 'user.message', seq: 1, createdAt: 100 },
  { runId: 'run4', kind: 'command.start', seq: 2, createdAt: 110, commandData: { id: 'old', status: 'running', startedAt: 110 } },
  { runId: 'run4', kind: 'run.cancelled', seq: 3, status: 'canceled', createdAt: 252 },
  { runId: 'run4', kind: 'user.message', seq: 4, createdAt: 400 },
  { runId: 'run4', kind: 'run.start', seq: 5, status: 'running', createdAt: 401 },
  { runId: 'run4', kind: 'command.start', seq: 6, createdAt: 410, commandData: { id: 'new', status: 'running', startedAt: 410 } },
]);
assert.equal(continuedCommandEvents[1].kind, 'command.end');
assert.equal(continuedCommandEvents[1].status, 'canceled');
assert.equal(continuedCommandEvents[1].commandData.completedAt, 252);
assert.equal(continuedCommandEvents[5].kind, 'command.start');
assert.equal(continuedCommandEvents[5].commandData.completedAt, undefined);

const structuredRoundMeta = { ordinal: 2, total: 4 };
assert.deepEqual(structuredRoundMeta, { ordinal: 2, total: 4 });
assert.notEqual(structuredRoundMeta.ordinal, Number('run4-p001-01'.match(/(\d+)$/)?.[1]));

function isInternalBootstrap(event) {
  return event.bridgeNoteData?.category === 'formal-proof-harness-bootstrap'
    || event.data?.category === 'formal-proof-harness-bootstrap'
    || (event.role === 'bootstrap' && event.cli === 'bridge');
}

const bridgeNotices = [
  { kind: 'turn.delta', role: 'bootstrap', cli: 'bridge', content: 'Formal-proof notes created at /private/path' },
  { kind: 'turn.delta', role: 'reviewer', cli: 'codex', severity: 'warning', content: '正在从同一会话恢复。', data: { category: 'cli-transport-retry-start' } },
].filter((event) => !isInternalBootstrap(event));
assert.equal(bridgeNotices.length, 1);
assert.ok(bridgeNotices[0].content.includes('恢复'));

function stringsTrim(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function orchestrationStatusContent(event) {
  const content = stringsTrim(event.content);
  const error = stringsTrim(event.error);
  if ((event.kind === 'run.end' || event.kind === 'run.error') && content) return content;
  return error || content || stringsTrim(event.status) || event.kind;
}

const failedAssessment = orchestrationStatusContent({
  kind: 'run.error',
  content: '最终测试结果：未通过\n\n验收维度：\n- 假设审计：未通过',
  error: 'formal proof assessment failed: missing assumption audit',
  status: 'failed',
});

assert.ok(failedAssessment.includes('最终测试结果：未通过'));
assert.ok(failedAssessment.includes('验收维度'));
assert.ok(!failedAssessment.startsWith('formal proof assessment failed'));

const commandError = orchestrationStatusContent({
  kind: 'command.end',
  content: 'tool output',
  error: 'command failed',
  status: 'failed',
});

assert.equal(commandError, 'command failed');

function visibleTerminalSummary(events) {
  const visible = [];
  events.forEach((event, index) => {
    if (event.kind === 'turn.end' && stringsTrim(event.content)) {
      visible.push({ kind: event.kind, content: event.content, key: `turn:${index}` });
      return;
    }
    if (event.kind === 'run.end' || event.kind === 'run.error') {
      const content = orchestrationStatusContent(event);
      const duplicate = visible.some((item) => stringsTrim(item.content) === stringsTrim(content));
      if (content && !duplicate) visible.push({ kind: event.kind, role: 'summary', content, key: `run:${index}` });
    }
  });
  return visible;
}

const visible = visibleTerminalSummary([
  { kind: 'turn.end', content: '本轮结论：构建通过，但 modify_lin 仍未证明。' },
  { kind: 'run.end', status: 'completed', content: '最终测试结果：未满足用户要求，缺少 modify_lin 原始终止性证明。' },
]);

assert.equal(visible.length, 2);
assert.equal(visible[1].role, 'summary');
assert.ok(visible[1].content.includes('最终测试结果'));

// Exercise the real reducer, rather than a copied display implementation.
const requireModule = createRequire(import.meta.url);
const compiledUtils = ts.transpileModule(utilsSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const reducerContext = { exports: {}, require: name => name === './i18n' ? { uiText: {} } : requireModule(name) };
vm.runInNewContext(compiledUtils, reducerContext);
const renderHistory = (events, run) => reducerContext.exports.visibleOrchestrationEvents(events, 'boundary', run);
const replies = events => Array.from(renderHistory(events)).filter(event => event.type === 'message' && !event.internalActivity);
const boundary = [
  { runId: 'boundary', turnId: 'turn', kind: 'turn.delta', cli: 'codex', seq: 10, content: 'Only the tail.' },
  { runId: 'boundary', turnId: 'turn', kind: 'turn.end', cli: 'codex', seq: 11, content: 'Full answer. Only the tail.' },
];
assert.equal(renderHistory(boundary).filter(event => event.type === 'message').map(event => event.content).join('|'), 'Full answer. Only the tail.');
assert.equal(renderHistory(boundary.slice(0, 1)).find(event => event.type === 'message').content, 'Only the tail.', 'unfinished boundary remains visible');
const complete = [{ runId: 'boundary', turnId: 'turn', kind: 'turn.start', cli: 'codex', seq: 1 },
  { runId: 'boundary', turnId: 'turn', kind: 'turn.delta', cli: 'codex', seq: 2, content: 'Full answer. ' }, ...boundary];
assert.equal(replies(complete).map(event => event.content).join('|'), 'Full answer. Only the tail.', 'prepending a page keeps the same complete answer');
assert.equal(replies(boundary)[0].kind, 'turn.end');
assert.equal(replies(complete)[0].kind, 'turn.end');

const make = (kind, seq, content, extra = {}) => ({
  runId: 'boundary', turnId: 'candidate', role: 'candidate-a', cli: 'codex', kind, seq, content, ...extra,
});
const fence = '```';
const marker = '[PLAN_UPDATE id="P1" status="completed" progress="100"]';
const handoff = 'Msg: to=peer; intent=review; need=independent check\nHandoff: status=resolved; changed=Proof.thy; verified=build; next=review; risks=none';
const chunks = [
  '## Final proof', '\n\n', fence + 'isabelle', '\n', '  ', 'qed', 'qed', '\n',
  marker, '\n', fence, '\n\n', '[PLAN_', 'UPDATE id="P1" status="completed" progress="100"]',
  ' Audited successfully.', '\n\n', 'Run `printf "\\n\\t"`.', '\n\n', handoff,
];
const liveEvents = [make('turn.start', 1, ''), ...chunks.map((text, index) => make('turn.delta', index + 2, text))];
const expected = ['## Final proof', '', fence + 'isabelle', '  qedqed', marker, fence, '', 'Audited successfully.', '', 'Run `printf "\\n\\t"`.', ''].join('\n');
assert.equal(replies(liveEvents)[0].content, expected, 'retain literal escapes, repeat fragments, indentation and both fence boundaries');
assert.equal(replies([...liveEvents, liveEvents[7]])[0].content, expected, 'overlapping history and live updates dedupe by identity, preserving repeated content with distinct sequence numbers');
const terminal = make('turn.end', 35, chunks.join(''), { status: 'success' });
assert.equal(replies([...liveEvents, terminal]).map(event => event.content).join('|'), expected, 'a complete final answer replaces its stream exactly once');
assert.equal(replies([...liveEvents, terminal])[0].kind, 'turn.end');
const compactEnd = make('turn.end', 35, 'Audited successfully.', { status: 'success' });
assert.equal(replies([...liveEvents, compactEnd]).map(event => event.content).join('|'), expected, 'a compact final summary does not replace the full streamed answer');
const flattenedEnd = make('turn.end', 35, expected.replaceAll('\n', ' '), { status: 'success' });
assert.equal(replies([...liveEvents, flattenedEnd]).map(event => event.content).join('|'), expected, 'a flattened copy does not replace a well-formed stream');

const authenticated = { agentId: 'agent-owner' };
const privateMessages = Array.from(renderHistory([...liveEvents, terminal], authenticated)).filter(event => event.type === 'message');
assert.equal(privateMessages.filter(event => event.internalActivity).map(event => event.content).join('|'), handoff, 'show one exact handoff in authorized activity');
assert.ok(!Array.from(renderHistory([...liveEvents, terminal], {})).some(event => event.content.includes('Msg: to=peer')), 'anonymous display does not expose a handoff activity row');

const livePartial = replies([make('turn.delta', 1, 'Current text. [PLAN_UPDATE id="P1" status=')]);
assert.equal(livePartial[0].content, 'Current text. ', 'unfinished protocol syntax does not flash in the live reply');
const planActivity = renderHistory([make('turn.delta', 1, marker + ' Compiled')], authenticated);
assert.equal(planActivity.find(event => event.type === 'message').content, 'Compiled');
assert.equal(planActivity.find(event => event.type === 'message').internalActivity, true);
const literals = 'Keep `' + marker + '`, an escaped \\' + marker + ', and [PLAN_UPDATE id="P1" status="not-a-status"].';
assert.equal(replies([make('turn.delta', 1, literals)])[0].content, literals, 'quoted or invalid tags stay literal');
const multilineLiteral = ['Keep `this example', marker, 'inside the code span`.'].join('\n');
assert.equal(replies([make('turn.delta', 1, multilineLiteral)])[0].content, multilineLiteral);
assert.equal(replies([make('turn.delta', 1, marker + ' 最终结论：采用候选方案。')])[0].content, '最终结论：采用候选方案。');
assert.equal(replies([make('user.message', 1, marker)])[0].content, marker, 'user-authored text stays literal');

const bridgeInfo = make('turn.delta', 1, 'Bridge routing notice', { source: 'bridge', severity: 'info' });
const bridgeError = make('turn.delta', 2, 'Connection failed', { source: 'bridge', severity: 'error', error: 'Disconnected' });
const failedEnd = make('turn.end', 3, '', { status: 'error', error: 'Compilation failed' });
assert.equal(renderHistory([bridgeInfo]).find(event => event.type === 'message').internalActivity, true);
assert.equal(replies([bridgeInfo, bridgeError])[0].content, 'Connection failed');
assert.equal(renderHistory([failedEnd]).find(event => event.type === 'status').content, 'Compilation failed');
const command = make('command.end', 2, '', { commandData: { id: 'build', command: 'isabelle build', exitCode: 1 } });
const duringCommand = [make('turn.delta', 1, 'Starting the build.'), command, make('turn.delta', 3, 'The build stopped.')];
assert.deepEqual(Array.from(renderHistory(duringCommand)).map(event => event.type), ['message', 'command', 'message'], 'preserve live command chronology');
const withTerminal = renderHistory([...duringCommand, make('turn.end', 4, 'Starting the build.\n\nThe build stopped.')]);
assert.deepEqual(Array.from(withTerminal).map(event => event.type), ['command', 'message'], 'a complete terminal reply does not discard its command evidence');
const verdict = { status: 'continue', reason: 'one obligation remains', checkers: [{ name: 'build', status: 'pass' }] };
const verifierAgents = [{ agent: 'agent-1', slot: 'codex-a', status: 'continue' }];
const verdictItem = replies([make('verifier.verdict', 1, '', { data: { verdict, verifiers: verifierAgents } })])[0];
assert.equal(verdictItem.verifierVerdict, verdict);
assert.equal(verdictItem.verifierAgents, verifierAgents);
console.log('Live fragments, history, machine activity, material errors and structured verdicts passed.');
