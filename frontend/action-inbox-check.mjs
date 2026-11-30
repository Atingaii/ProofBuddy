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

const inbox = await loadTS('./src/app/lib/actionInbox.ts');
const i18n = await loadTS('./src/app/lib/actionInboxI18n.ts');

// 1. Defensive normalization of null / missing / malformed payloads
assert.deepEqual(inbox.normalizeActionInboxSnapshot(null), {
  interactions: [],
  deliveries: [],
  unavailableRunIds: [],
  hasMoreRuns: false,
  hasMoreDeliveries: false,
});
assert.deepEqual(inbox.normalizeActionInboxSnapshot(undefined), inbox.emptyActionInboxSnapshot());
assert.deepEqual(
  inbox.normalizeActionInboxSnapshot({
    interactions: null,
    deliveries: 'not-an-array',
    unavailableRunIds: ['  ', 'run-off-1', 'run-off-1', 42, 'run-off-2'],
    hasMoreRuns: 'yes',
    hasMoreDeliveries: 1,
  }),
  {
    interactions: [],
    deliveries: [],
    unavailableRunIds: ['run-off-1', 'run-off-2'],
    hasMoreRuns: false,
    hasMoreDeliveries: false,
  },
);

const normalized = inbox.normalizeActionInboxSnapshot({
  interactions: [
    null,
    { id: '', agentId: 'a1', title: 'Missing id' },
    {
      id: 'run-mixed',
      agentId: 'agent-1',
      title: '  Mixed Run  ',
      approvals: [
        { requestId: '', kind: 'command' },
        {
          requestId: 'app-1',
          kind: 'command',
          command: 'go test ./...',
          cwd: '/repo/app',
          reason: 'Run unit tests',
        },
      ],
      questions: [
        {
          requestId: 'q-nonblock',
          cli: 'claude',
          blocking: false,
          questions: [{ id: 'q1', question: 'Optional preference?' }],
          revision: 2,
        },
        {
          requestId: 'q-omitted-blocking',
          cli: 'codex',
          questions: [{ id: 'q2', header: 'Scope', question: 'Which module?' }],
          revision: 3,
        },
      ],
    },
  ],
  deliveries: [
    { projectId: '', taskId: 't1', deliveryId: 'd1' },
    {
      projectId: 'proj-1',
      taskId: 'task-1',
      deliveryId: 'del-1',
      runId: 'run-del-1',
      title: 'Implement inbox',
      requirementVersion: 3,
      gitHead: 'a1b2c3d4e5f60000',
    },
    {
      projectId: 'proj-2',
      taskId: 'task-2',
      deliveryId: 'del-2',
      runId: '',
      title: 'Docs review',
      requirementVersion: -5,
      gitHead: '',
    },
  ],
  unavailableRunIds: ['run-offline', 'run-offline', 'run-timeout'],
  hasMoreRuns: true,
  hasMoreDeliveries: true,
});

assert.equal(normalized.interactions.length, 1);
assert.equal(normalized.interactions[0].title, 'Mixed Run');
assert.equal(normalized.interactions[0].approvals.length, 1);
assert.equal(normalized.interactions[0].questions.length, 2);
assert.equal(normalized.interactions[0].questions[0].blocking, false);
assert.equal(normalized.interactions[0].questions[1].blocking, true, 'omitted blocking defaults to true');
assert.equal(normalized.interactions[0].questions[0].runId, 'run-mixed', 'falls back to parent run id');
assert.equal(normalized.deliveries.length, 2);
assert.equal(normalized.deliveries[1].requirementVersion, 0, 'negative version clamps to 0');
assert.deepEqual(normalized.unavailableRunIds, ['run-offline', 'run-timeout']);
assert.equal(normalized.hasMoreRuns, true);
assert.equal(normalized.hasMoreDeliveries, true);

// 2. Priority sorting: approvals (1) > blocking questions (2) > non-blocking questions (3) > deliveries (4)
const orderingSnapshot = inbox.normalizeActionInboxSnapshot({
  interactions: [
    {
      id: 'run-q-first',
      agentId: 'agent-1',
      title: 'Questions first run',
      approvals: [],
      questions: [
        { requestId: 'q-nb-1', runId: 'run-q-first', cli: 'claude', blocking: false, questions: [{ id: 'a', question: 'NB 1' }], revision: 1 },
        { requestId: 'q-b-1', runId: 'run-q-first', cli: 'codex', blocking: true, questions: [{ id: 'b', question: 'Blocking 1' }], revision: 1 },
      ],
    },
    {
      id: 'run-app-second',
      agentId: 'agent-2',
      title: 'Approval second run',
      approvals: [
        { requestId: 'app-a', kind: 'command', command: 'rm -rf tmp' },
        { requestId: 'app-b', kind: 'file_change', command: 'apply patch' },
      ],
      questions: [
        { requestId: 'q-b-2', runId: 'run-app-second', cli: 'codex', questions: [{ id: 'c', question: 'Blocking 2 (default)' }], revision: 2 },
        { requestId: 'q-nb-2', runId: 'run-app-second', cli: 'claude', blocking: false, questions: [{ id: 'd', question: 'NB 2' }], revision: 2 },
      ],
    },
  ],
  deliveries: [
    { projectId: 'p1', taskId: 't1', deliveryId: 'd1', runId: 'r1', title: 'Delivery 1', requirementVersion: 2, gitHead: '1234567890abcdef' },
    { projectId: 'p1', taskId: 't2', deliveryId: 'd2', runId: '', title: 'Delivery 2', requirementVersion: 1, gitHead: 'fedcba0987654321' },
  ],
  unavailableRunIds: ['run-u1'],
  hasMoreRuns: true,
  hasMoreDeliveries: false,
});

const items = inbox.buildActionInboxItems(orderingSnapshot);
assert.deepEqual(
  items.map((item) => [item.kind, item.priority, item.kind === 'approval' ? item.approval.requestId : item.kind === 'question' ? item.question.requestId : item.delivery.deliveryId]),
  [
    ['approval', 1, 'app-a'],
    ['approval', 1, 'app-b'],
    ['question', 2, 'q-b-1'],
    ['question', 2, 'q-b-2'],
    ['question', 3, 'q-nb-1'],
    ['question', 3, 'q-nb-2'],
    ['delivery', 4, 'd1'],
    ['delivery', 4, 'd2'],
  ],
);

// 3. Summary counts and filtering
const counts = inbox.summarizeActionInbox(orderingSnapshot, items);
assert.deepEqual(counts, {
  all: 8,
  approvals: 2,
  questions: 4,
  blockingQuestions: 2,
  nonBlockingQuestions: 2,
  deliveries: 2,
  unavailableRuns: 1,
});
assert.equal(inbox.filterActionInboxItems(items, 'all').length, 8);
assert.equal(inbox.filterActionInboxItems(items, 'approvals').length, 2);
assert.equal(inbox.filterActionInboxItems(items, 'questions').length, 4);
assert.equal(inbox.filterActionInboxItems(items, 'deliveries').length, 2);

// 3b. Partial coverage overlap: same runId legitimately in BOTH interactions (known approvals OR known questions) AND unavailableRunIds
const partialOverlapSnapshot = inbox.normalizeActionInboxSnapshot({
  interactions: [
    {
      id: 'run-partial-overlap',
      agentId: 'agent-1',
      title: 'Approvals-only partial coverage run',
      approvals: [
        {
          requestId: 'app-partial',
          runId: 'run-partial-overlap',
          kind: 'command',
          command: 'go test ./internal/hub/...',
        },
      ],
      questions: [],
    },
    {
      id: 'run-partial-q-overlap',
      agentId: 'agent-2',
      title: 'Questions-only partial coverage run',
      approvals: [],
      questions: [
        {
          requestId: 'q-partial',
          runId: 'run-partial-q-overlap',
          cli: 'codex',
          blocking: true,
          questions: [{ id: 'q1', question: 'Confirm fallback target while approvals timed out?' }],
          revision: 1,
        },
      ],
    },
  ],
  deliveries: [],
  unavailableRunIds: ['run-partial-overlap', 'run-partial-q-overlap', 'run-fully-offline'],
  hasMoreRuns: false,
  hasMoreDeliveries: false,
});
assert.equal(partialOverlapSnapshot.interactions.length, 2);
assert.deepEqual(
  partialOverlapSnapshot.interactions.map((r) => r.id),
  ['run-partial-overlap', 'run-partial-q-overlap'],
);
assert.deepEqual(partialOverlapSnapshot.unavailableRunIds, [
  'run-partial-overlap',
  'run-partial-q-overlap',
  'run-fully-offline',
]);
const partialOverlapItems = inbox.buildActionInboxItems(partialOverlapSnapshot);
assert.equal(partialOverlapItems.length, 2);
assert.equal(partialOverlapItems[0].kind, 'approval');
assert.equal(partialOverlapItems[0].priority, 1);
assert.equal(partialOverlapItems[0].runId, 'run-partial-overlap');
assert.equal(partialOverlapItems[0].targetPath, '/orchestrate/runs/run-partial-overlap');
assert.equal(partialOverlapItems[1].kind, 'question');
assert.equal(partialOverlapItems[1].priority, 2);
assert.equal(partialOverlapItems[1].runId, 'run-partial-q-overlap');
assert.equal(partialOverlapItems[1].targetPath, '/orchestrate/runs/run-partial-q-overlap');
assert.deepEqual(inbox.summarizeActionInbox(partialOverlapSnapshot, partialOverlapItems), {
  all: 2,
  approvals: 1,
  questions: 1,
  blockingQuestions: 1,
  nonBlockingQuestions: 0,
  deliveries: 0,
  unavailableRuns: 3,
});

// 4. Deep-link URL builders (aligned with parseProjectWorkPath)
assert.equal(inbox.buildInboxRunPath('run-123'), '/orchestrate/runs/run-123');
assert.equal(inbox.buildInboxRunPath('run/with space?'), '/orchestrate/runs/run%2Fwith%20space%3F');
assert.equal(inbox.buildInboxRunPath('   '), '/orchestrate');

assert.equal(
  inbox.buildInboxDeliveryWorkPath({ projectId: 'p1', taskId: 't1', deliveryId: 'd1' }),
  '/work/projects/p1?task=t1&delivery=d1',
);
assert.equal(
  inbox.buildInboxDeliveryWorkPath({ projectId: 'proj/1', taskId: 'task 2', deliveryId: 'del&3' }),
  '/work/projects/proj%2F1?task=task%202&delivery=del%263',
);
assert.equal(
  inbox.buildInboxDeliveryWorkPath({ projectId: '', taskId: 't1', deliveryId: 'd1' }),
  '/work',
);
assert.equal(items[6].runPath, '/orchestrate/runs/r1');
assert.equal(items[7].runPath, null, 'delivery without runId omits View run path');

// 5. Legacy Hub 404 classification
assert.equal(inbox.isInboxUnsupportedError(new inbox.ActionInboxApiError('HTTP 404', 404)), true);
assert.equal(inbox.isInboxUnsupportedError({ status: 404 }), true);
assert.equal(inbox.isInboxUnsupportedError({ status: 404, code: '   ' }), true);
assert.equal(inbox.isInboxUnsupportedError(new inbox.ActionInboxApiError('Not found', 404, 'NOT_FOUND')), false);
assert.equal(inbox.isInboxUnsupportedError({ status: 404, code: 'RUN_NOT_FOUND' }), false);
assert.equal(inbox.isInboxUnsupportedError(new inbox.ActionInboxApiError('Server error', 500, 'STORE_ERROR')), false);
assert.equal(inbox.isInboxUnsupportedError(new inbox.ActionInboxApiError('Unauthorized', 401)), false);
assert.equal(inbox.isInboxUnsupportedError(new Error('Failed to fetch')), false);
assert.equal(inbox.isInboxUnsupportedError(null), false);

// 6. Display helpers
assert.equal(inbox.shortGitSha('a1b2c3d4e5f67890'), 'a1b2c3d4');
assert.equal(inbox.shortGitSha('   '), '');
assert.deepEqual(
  inbox.firstQuestionPreview({
    questions: [
      { id: '1', header: 'Module', question: 'Which target?', selectionMode: 'single' },
      { id: '2', question: 'Second question', selectionMode: 'single' },
    ],
  }),
  { header: 'Module', question: 'Which target?', totalCount: 2, remainingCount: 1 },
);
assert.deepEqual(
  inbox.resolveInboxMachine('agent-1', [{ id: 'agent-1', name: 'GPU Lab', hostname: 'gpu-01', online: true }]),
  { name: 'GPU Lab', online: true, found: true },
);
assert.deepEqual(
  inbox.resolveInboxMachine('agent-missing', [{ id: 'agent-1', name: 'GPU Lab', hostname: 'gpu-01', online: true }]),
  { name: 'agent-missing', online: null, found: false },
);
assert.equal(inbox.formatInboxParticipant('codex', 'codex-a'), 'Codex A');
assert.equal(inbox.formatInboxParticipant('claude', 'verifier:claude-b'), 'Claude B · Verifier');

// 7. Read-only GET transport enforcement
const originalFetch = globalThis.fetch;
try {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, method: init?.method, credentials: init?.credentials });
    if (url === '/api/inbox') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ interactions: [], deliveries: [], unavailableRunIds: [], hasMoreRuns: false, hasMoreDeliveries: false }),
      };
    }
    if (url === '/api/agents') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ agents: [{ id: 'a1', name: 'Box 1', online: true }] }),
      };
    }
    throw new Error(`unexpected fetch url: ${url}`);
  };

  const fetchedInbox = await inbox.fetchActionInbox();
  const fetchedAgents = await inbox.fetchInboxAgents();
  assert.deepEqual(fetchedInbox, inbox.emptyActionInboxSnapshot());
  assert.equal(fetchedAgents.length, 1);
  assert.deepEqual(seen, [
    { url: '/api/inbox', method: 'GET', credentials: 'include' },
    { url: '/api/agents', method: 'GET', credentials: 'include' },
  ]);

  // Plain-text 404 classifies as legacy unsupported Hub
  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    text: async () => '404 page not found\n',
  });
  await assert.rejects(
    () => inbox.fetchActionInbox(),
    (err) => inbox.isInboxUnsupportedError(err) === true && err.status === 404 && err.code === undefined,
  );

  // Structured 500 error preserves code and does NOT classify as unsupported
  globalThis.fetch = async () => ({
    ok: false,
    status: 500,
    text: async () => JSON.stringify({ code: 'STORE_ERROR', message: 'pending runs could not be listed' }),
  });
  await assert.rejects(
    () => inbox.fetchActionInbox(),
    (err) => inbox.isInboxUnsupportedError(err) === false && err.status === 500 && err.code === 'STORE_ERROR',
  );
} finally {
  globalThis.fetch = originalFetch;
}

// 8. Bilingual en/zh i18n parity, placeholder matching, and brand hygiene
const enKeys = Object.keys(i18n.actionInboxText.en).sort();
const zhKeys = Object.keys(i18n.actionInboxText.zh).sort();
assert.deepEqual(enKeys, zhKeys, 'actionInboxText.en and .zh must have exact 1:1 key parity');
assert.ok(enKeys.length >= 40, 'actionInboxText must cover complete Action Inbox copy');

const extractPlaceholders = (text) => Array.from(text.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]).sort();
for (const key of enKeys) {
  const enVal = i18n.actionInboxText.en[key];
  const zhVal = i18n.actionInboxText.zh[key];
  assert.equal(typeof enVal, 'string', `en.${key} must be string`);
  assert.equal(typeof zhVal, 'string', `zh.${key} must be string`);
  assert.ok(enVal.trim().length > 0, `en.${key} must be non-empty`);
  assert.ok(zhVal.trim().length > 0, `zh.${key} must be non-empty`);
  assert.deepEqual(
    extractPlaceholders(enVal),
    extractPlaceholders(zhVal),
    `placeholders must match between en.${key} and zh.${key}`,
  );
  for (const val of [enVal, zhVal]) {
    assert.doesNotMatch(val, /ProofBridge|Codex Bridge|Codex-Bridge/i, `retired brand leaked in ${key}`);
  }
}

assert.equal(i18n.actionInboxNavLabel('en'), 'Action Inbox');
assert.equal(i18n.actionInboxNavLabel('zh'), '待办收件箱');
assert.equal(i18n.actionInboxText.en.navWork, 'Work');
assert.equal(i18n.actionInboxText.zh.navWork, '工作');
assert.equal(i18n.formatActionInboxText('Checked {limit} runs', { limit: 24 }), 'Checked 24 runs');

console.log('Action Inbox unit checks passed: normalization, priority sorting, URL builders, legacy 404 classification, read-only GET transport, summaries, and en/zh i18n parity.');
