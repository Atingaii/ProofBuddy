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
assert.equal(inbox.INBOX_SCHEDULE_ISSUE_LIMIT, 50);
assert.equal(inbox.INBOX_KNOWLEDGE_REVIEW_LIMIT, 50);
assert.deepEqual(inbox.normalizeActionInboxSnapshot(null), {
  interactions: [],
  deliveries: [],
  scheduleIssues: [],
  knowledgeReviews: [],
  unavailableRunIds: [],
  hasMoreRuns: false,
  hasMoreDeliveries: false,
  hasMoreScheduleIssues: false,
  scheduleIssuesUnavailable: false,
  hasMoreKnowledgeReviews: false,
  knowledgeReviewsUnavailable: false,
});
assert.deepEqual(inbox.normalizeActionInboxSnapshot(undefined), inbox.emptyActionInboxSnapshot());
assert.deepEqual(
  inbox.normalizeActionInboxSnapshot({
    interactions: null,
    deliveries: 'not-an-array',
    scheduleIssues: 'not-an-array',
    unavailableRunIds: ['  ', 'run-off-1', 'run-off-1', 42, 'run-off-2'],
    hasMoreRuns: 'yes',
    hasMoreDeliveries: 1,
    hasMoreScheduleIssues: 'true',
    scheduleIssuesUnavailable: 1,
    hasMoreKnowledgeReviews: 'true',
    knowledgeReviewsUnavailable: 1,
  }),
  {
    interactions: [],
    deliveries: [],
    scheduleIssues: [],
    knowledgeReviews: [],
    unavailableRunIds: ['run-off-1', 'run-off-2'],
    hasMoreRuns: false,
    hasMoreDeliveries: false,
    hasMoreScheduleIssues: false,
    scheduleIssuesUnavailable: false,
    hasMoreKnowledgeReviews: false,
    knowledgeReviewsUnavailable: false,
  },
);

// 1b. Old Hub / rollout-off compatibility: omitting schedule-issue & knowledge-review fields defaults cleanly
assert.deepEqual(
  inbox.normalizeActionInboxSnapshot({
    interactions: [],
    deliveries: [
      {
        projectId: 'proj-old',
        taskId: 'task-old',
        deliveryId: 'del-old',
        runId: 'run-old',
        title: 'Old Hub Delivery',
        requirementVersion: 1,
        gitHead: 'deadbeef1234',
      },
    ],
    unavailableRunIds: [],
    hasMoreRuns: false,
    hasMoreDeliveries: false,
  }),
  {
    interactions: [],
    deliveries: [
      {
        projectId: 'proj-old',
        taskId: 'task-old',
        deliveryId: 'del-old',
        runId: 'run-old',
        title: 'Old Hub Delivery',
        requirementVersion: 1,
        gitHead: 'deadbeef1234',
      },
    ],
    scheduleIssues: [],
    knowledgeReviews: [],
    unavailableRunIds: [],
    hasMoreRuns: false,
    hasMoreDeliveries: false,
    hasMoreScheduleIssues: false,
    scheduleIssuesUnavailable: false,
    hasMoreKnowledgeReviews: false,
    knowledgeReviewsUnavailable: false,
  },
);
assert.deepEqual(
  inbox.normalizeActionInboxSnapshot({
    knowledgeReviewsUnavailable: true,
  }),
  {
    ...inbox.emptyActionInboxSnapshot(),
    knowledgeReviewsUnavailable: true,
  },
);

// 1c. Schedule issue defensive normalization: drop malformed rows & normalize nextAttemptAt
const scheduleNorm = inbox.normalizeActionInboxSnapshot({
  scheduleIssues: [
    null,
    undefined,
    'bad-string',
    42,
    ['not', 'an', 'object'],
    { projectId: '', taskId: 't1', scheduleId: 's1', occurrenceId: 'o1', state: 'blocked' },
    { projectId: 'p1', taskId: '  ', scheduleId: 's1', occurrenceId: 'o1', state: 'blocked' },
    { projectId: 'p1', taskId: 't1', scheduleId: '', occurrenceId: 'o1', state: 'deferred' },
    { projectId: 'p1', taskId: 't1', scheduleId: 's1', occurrenceId: '', state: 'deferred' },
    { projectId: 'p1', taskId: 't1', scheduleId: 's1', occurrenceId: 'o-pending', state: 'pending' },
    { projectId: 'p1', taskId: 't1', scheduleId: 's1', occurrenceId: 'o-accepted', state: 'accepted' },
    { projectId: 'p1', taskId: 't1', scheduleId: 's1', occurrenceId: 'o-canceled', state: 'canceled' },
    { projectId: 'p1', taskId: 't1', scheduleId: 's1', occurrenceId: 'o-empty-state', state: '' },
    {
      projectId: '  prj_a  ',
      projectName: '  Alpha Repo  ',
      taskId: '  ptk_1  ',
      taskTitle: '  Nightly Proofs  ',
      scheduleId: '  psc_1  ',
      occurrenceId: '  pso_1  ',
      requirementVersion: 4.9,
      state: 'blocked',
      reason: '  PROJECT_TASK_REVISION_CHANGED  ',
      nextAttemptAt: 0,
    },
    {
      projectId: 'prj_a',
      projectName: '',
      taskId: 'ptk_2',
      taskTitle: '',
      scheduleId: 'psc_2',
      occurrenceId: 'pso_neg',
      requirementVersion: -3,
      state: 'blocked',
      reason: 'PROJECT_ARCHIVED',
      nextAttemptAt: -50,
    },
    {
      projectId: 'prj_a',
      projectName: 'Alpha Repo',
      taskId: 'ptk_2',
      taskTitle: 'Offline sync',
      scheduleId: 'psc_2',
      occurrenceId: 'pso_nan',
      requirementVersion: Number.NaN,
      state: 'deferred',
      reason: 'AGENT_OFFLINE',
      nextAttemptAt: Number.NaN,
    },
    {
      projectId: 'prj_a',
      projectName: 'Alpha Repo',
      taskId: 'ptk_2',
      taskTitle: 'Offline sync inf',
      scheduleId: 'psc_2',
      occurrenceId: 'pso_inf',
      requirementVersion: 2,
      state: 'deferred',
      reason: 'AGENT_OFFLINE',
      nextAttemptAt: Number.POSITIVE_INFINITY,
    },
    {
      projectId: 'prj_a',
      projectName: 'Alpha Repo',
      taskId: 'ptk_2',
      taskTitle: 'Offline sync str',
      scheduleId: 'psc_2',
      occurrenceId: 'pso_str',
      requirementVersion: 2,
      state: 'deferred',
      reason: 'AGENT_OFFLINE',
      nextAttemptAt: '1764500123',
    },
    {
      projectId: 'prj_a',
      projectName: 'Alpha Repo',
      taskId: 'ptk_2',
      taskTitle: 'Offline sync frac < 1',
      scheduleId: 'psc_2',
      occurrenceId: 'pso_sub1',
      requirementVersion: 1,
      state: 'deferred',
      reason: 'AGENT_OFFLINE',
      nextAttemptAt: 0.9,
    },
    {
      projectId: 'prj_b',
      projectName: 'Beta Repo',
      taskId: 'ptk_3',
      taskTitle: 'Retryable run',
      scheduleId: 'psc_3',
      occurrenceId: 'pso_valid_ts',
      requirementVersion: 7,
      state: 'deferred',
      reason: 'AGENT_OFFLINE',
      nextAttemptAt: 1764501234.89,
    },
  ],
  hasMoreScheduleIssues: true,
  scheduleIssuesUnavailable: true,
});
assert.equal(scheduleNorm.hasMoreScheduleIssues, true);
assert.equal(scheduleNorm.scheduleIssuesUnavailable, true);
assert.deepEqual(scheduleNorm.scheduleIssues, [
  {
    projectId: 'prj_a',
    projectName: 'Alpha Repo',
    taskId: 'ptk_1',
    taskTitle: 'Nightly Proofs',
    scheduleId: 'psc_1',
    occurrenceId: 'pso_1',
    requirementVersion: 4,
    state: 'blocked',
    reason: 'PROJECT_TASK_REVISION_CHANGED',
  },
  {
    projectId: 'prj_a',
    projectName: '',
    taskId: 'ptk_2',
    taskTitle: '',
    scheduleId: 'psc_2',
    occurrenceId: 'pso_neg',
    requirementVersion: 0,
    state: 'blocked',
    reason: 'PROJECT_ARCHIVED',
  },
  {
    projectId: 'prj_a',
    projectName: 'Alpha Repo',
    taskId: 'ptk_2',
    taskTitle: 'Offline sync',
    scheduleId: 'psc_2',
    occurrenceId: 'pso_nan',
    requirementVersion: 0,
    state: 'deferred',
    reason: 'AGENT_OFFLINE',
  },
  {
    projectId: 'prj_a',
    projectName: 'Alpha Repo',
    taskId: 'ptk_2',
    taskTitle: 'Offline sync inf',
    scheduleId: 'psc_2',
    occurrenceId: 'pso_inf',
    requirementVersion: 2,
    state: 'deferred',
    reason: 'AGENT_OFFLINE',
  },
  {
    projectId: 'prj_a',
    projectName: 'Alpha Repo',
    taskId: 'ptk_2',
    taskTitle: 'Offline sync str',
    scheduleId: 'psc_2',
    occurrenceId: 'pso_str',
    requirementVersion: 2,
    state: 'deferred',
    reason: 'AGENT_OFFLINE',
  },
  {
    projectId: 'prj_a',
    projectName: 'Alpha Repo',
    taskId: 'ptk_2',
    taskTitle: 'Offline sync frac < 1',
    scheduleId: 'psc_2',
    occurrenceId: 'pso_sub1',
    requirementVersion: 1,
    state: 'deferred',
    reason: 'AGENT_OFFLINE',
  },
  {
    projectId: 'prj_b',
    projectName: 'Beta Repo',
    taskId: 'ptk_3',
    taskTitle: 'Retryable run',
    scheduleId: 'psc_3',
    occurrenceId: 'pso_valid_ts',
    requirementVersion: 7,
    state: 'deferred',
    reason: 'AGENT_OFFLINE',
    nextAttemptAt: 1764501234,
  },
]);
assert.equal('nextAttemptAt' in scheduleNorm.scheduleIssues[0], false, 'nextAttemptAt=0 must be omitted');
assert.equal('nextAttemptAt' in scheduleNorm.scheduleIssues[1], false, 'negative nextAttemptAt must be omitted');
assert.equal('nextAttemptAt' in scheduleNorm.scheduleIssues[2], false, 'NaN nextAttemptAt must be omitted');
assert.equal('nextAttemptAt' in scheduleNorm.scheduleIssues[3], false, 'Infinity nextAttemptAt must be omitted');
assert.equal('nextAttemptAt' in scheduleNorm.scheduleIssues[4], false, 'string nextAttemptAt must be omitted');
assert.equal('nextAttemptAt' in scheduleNorm.scheduleIssues[5], false, 'fractional < 1 nextAttemptAt must be omitted');
assert.equal(scheduleNorm.scheduleIssues[6].nextAttemptAt, 1764501234, 'positive nextAttemptAt must be integer-truncated');

// 1d. Knowledge review strict normalization: malformed envelopes, state invariants, duplicates, and non-actionable filtering
const validProposalBase = (overrides = {}) => ({
  id: 'krp_1',
  projectId: 'prj_kr',
  projectName: 'Formal Kernel',
  entryId: 'pke_1',
  entryTitle: 'Spec Invariant',
  baseVersion: 2,
  requirementId: 'req_1',
  sourceVersion: 1,
  targetVersion: 3,
  sweepId: 'kws_1',
  createdAt: 1764500000,
  current: true,
  state: 'pending',
  decidedAt: 0,
  appliedVersion: 0,
  ...overrides,
});

for (const badEnvelope of [null, 'not-an-array', 42, {}, true]) {
  const res = inbox.normalizeActionInboxSnapshot({
    knowledgeReviews: badEnvelope,
    hasMoreKnowledgeReviews: true,
    knowledgeReviewsUnavailable: false,
  });
  assert.deepEqual(res.knowledgeReviews, [], 'malformed knowledgeReviews envelope must yield empty array');
  assert.equal(res.hasMoreKnowledgeReviews, false, 'malformed knowledgeReviews envelope must not claim hasMore');
  assert.equal(
    res.knowledgeReviewsUnavailable,
    true,
    `malformed knowledgeReviews envelope (${String(badEnvelope)}) must mark knowledgeReviewsUnavailable=true`,
  );
}

// Valid actionable + structurally valid non-actionable proposals -> non-actionable filtered cleanly without unavailable flag
const krFiltered = inbox.normalizeActionInboxSnapshot({
  knowledgeReviews: [
    validProposalBase({
      id: '  krp_active  ',
      projectId: '  prj_kr  ',
      projectName: '  Formal Kernel  ',
      entryId: '  pke_1  ',
      entryTitle: '  Spec Invariant  ',
      requirementId: '  req_1  ',
      sweepId: '  kws_1  ',
    }),
    validProposalBase({
      id: 'krp_empty_labels',
      projectName: '',
      entryTitle: '',
    }),
    validProposalBase({
      id: 'krp_stale_pending',
      current: false,
      state: 'pending',
      decidedAt: 0,
      appliedVersion: 0,
    }),
    validProposalBase({
      id: 'krp_approved',
      current: false,
      state: 'approved',
      decidedAt: 1764500500,
      appliedVersion: 3,
    }),
    validProposalBase({
      id: 'krp_rejected_current',
      current: true,
      state: 'rejected',
      decidedAt: 1764500600,
      appliedVersion: 0,
    }),
    validProposalBase({
      id: 'krp_rejected_stale',
      current: false,
      state: 'rejected',
      decidedAt: 1764500700,
      appliedVersion: 0,
    }),
  ],
  hasMoreKnowledgeReviews: true,
  knowledgeReviewsUnavailable: false,
});
assert.equal(krFiltered.knowledgeReviewsUnavailable, false, 'valid non-actionable proposals must not trigger unavailable');
assert.equal(krFiltered.hasMoreKnowledgeReviews, true);
assert.deepEqual(krFiltered.knowledgeReviews, [
  validProposalBase({ id: 'krp_active' }),
  validProposalBase({ id: 'krp_empty_labels', projectName: '', entryTitle: '' }),
]);

// Every malformed element shape must be dropped AND force knowledgeReviewsUnavailable=true
const malformedProposals = [
  null,
  undefined,
  'bad-string',
  42,
  ['not', 'plain', 'object'],
  new Date(),
  validProposalBase({ id: '   ' }),
  validProposalBase({ id: 123 }),
  validProposalBase({ projectId: '' }),
  validProposalBase({ projectName: null }),
  validProposalBase({ entryId: '  ' }),
  validProposalBase({ entryTitle: 42 }),
  validProposalBase({ requirementId: '' }),
  validProposalBase({ sweepId: ' ' }),
  validProposalBase({ baseVersion: 0 }),
  validProposalBase({ baseVersion: 1.5 }),
  validProposalBase({ sourceVersion: 0 }),
  validProposalBase({ sourceVersion: 2, targetVersion: 2 }),
  validProposalBase({ sourceVersion: 3, targetVersion: 2 }),
  validProposalBase({ targetVersion: 3.5 }),
  validProposalBase({ createdAt: 0 }),
  validProposalBase({ createdAt: -10 }),
  validProposalBase({ createdAt: Number.MAX_SAFE_INTEGER + 1 }),
  validProposalBase({ decidedAt: -1 }),
  validProposalBase({ decidedAt: 0.5 }),
  validProposalBase({ appliedVersion: -1 }),
  validProposalBase({ appliedVersion: 0.5 }),
  validProposalBase({ current: 'true' }),
  validProposalBase({ state: 'stale' }),
  validProposalBase({ state: '' }),
  // Broken state invariants
  validProposalBase({ state: 'pending', decidedAt: 1764500100, appliedVersion: 0 }),
  validProposalBase({ state: 'pending', decidedAt: 0, appliedVersion: 3 }),
  validProposalBase({ state: 'approved', current: false, decidedAt: 0, appliedVersion: 3 }),
  validProposalBase({ state: 'approved', current: false, decidedAt: 1764500100, appliedVersion: 0 }),
  validProposalBase({ state: 'approved', current: false, baseVersion: 2, decidedAt: 1764500100, appliedVersion: 2 }),
  validProposalBase({ state: 'rejected', current: false, decidedAt: 0, appliedVersion: 0 }),
  validProposalBase({ state: 'rejected', current: false, decidedAt: 1764500100, appliedVersion: 3 }),
];
for (let idx = 0; idx < malformedProposals.length; idx += 1) {
  const bad = malformedProposals[idx];
  const res = inbox.normalizeActionInboxSnapshot({
    knowledgeReviews: [validProposalBase({ id: 'krp_good' }), bad],
    knowledgeReviewsUnavailable: false,
  });
  assert.equal(
    res.knowledgeReviewsUnavailable,
    true,
    `malformed proposal case #${idx} must mark knowledgeReviewsUnavailable=true`,
  );
  assert.deepEqual(
    res.knowledgeReviews,
    [validProposalBase({ id: 'krp_good' })],
    `malformed proposal case #${idx} must be dropped while keeping valid proposals`,
  );
}

// Duplicate proposal IDs (including trimmed match or collision with filtered proposal) -> drop duplicate & mark unavailable
const dupActive = inbox.normalizeActionInboxSnapshot({
  knowledgeReviews: [
    validProposalBase({ id: 'krp_dup' }),
    validProposalBase({ id: '  krp_dup  ', entryTitle: 'Duplicate' }),
  ],
});
assert.equal(dupActive.knowledgeReviewsUnavailable, true, 'duplicate proposal id must mark unavailable');
assert.deepEqual(dupActive.knowledgeReviews, [validProposalBase({ id: 'krp_dup' })]);

const dupWithFiltered = inbox.normalizeActionInboxSnapshot({
  knowledgeReviews: [
    validProposalBase({ id: 'krp_seen', current: false }),
    validProposalBase({ id: 'krp_seen', current: true }),
  ],
});
assert.equal(dupWithFiltered.knowledgeReviewsUnavailable, true, 'duplicate id colliding with filtered row must mark unavailable');
assert.deepEqual(dupWithFiltered.knowledgeReviews, []);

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

// 2. Priority sorting: approvals (1) > blocking questions (2) > non-blocking questions (3) > deliveries (4) > blocked schedule issues (5) > deferred schedule issues (6) > knowledge reviews (7)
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
  // Scrambled order: deferred first, then blocked, then deferred, then blocked
  scheduleIssues: [
    {
      projectId: 'p1',
      projectName: 'Alpha',
      taskId: 't3',
      taskTitle: 'Deferred 1',
      scheduleId: 's3',
      occurrenceId: 'occ-def-1',
      requirementVersion: 2,
      state: 'deferred',
      reason: 'AGENT_OFFLINE',
      nextAttemptAt: 1764500500,
    },
    {
      projectId: 'p1',
      projectName: 'Alpha',
      taskId: 't4',
      taskTitle: 'Blocked 1',
      scheduleId: 's4',
      occurrenceId: 'occ-blk-1',
      requirementVersion: 1,
      state: 'blocked',
      reason: 'PROJECT_TASK_REVISION_CHANGED',
    },
    {
      projectId: 'p2',
      projectName: 'Beta',
      taskId: 't5',
      taskTitle: 'Deferred 2',
      scheduleId: 's5',
      occurrenceId: 'occ-def-2',
      requirementVersion: 0,
      state: 'deferred',
      reason: 'AGENT_OFFLINE',
      nextAttemptAt: 1764500900,
    },
    {
      projectId: 'p2',
      projectName: 'Beta',
      taskId: 't6',
      taskTitle: 'Blocked 2',
      scheduleId: 's6',
      occurrenceId: 'occ-blk-2',
      requirementVersion: 3,
      state: 'blocked',
      reason: 'PROJECT_ARCHIVED',
    },
  ],
  knowledgeReviews: [
    validProposalBase({
      id: 'krp-order-1',
      projectId: 'p1',
      projectName: 'Alpha',
      entryId: 'k1',
      entryTitle: 'Theorem 1',
      createdAt: 1764501000,
    }),
    validProposalBase({
      id: 'krp-order-2',
      projectId: 'p2',
      projectName: 'Beta',
      entryId: 'k2',
      entryTitle: 'Theorem 2',
      baseVersion: 4,
      sourceVersion: 2,
      targetVersion: 5,
      createdAt: 1764500900,
    }),
  ],
  unavailableRunIds: ['run-u1'],
  hasMoreRuns: true,
  hasMoreDeliveries: false,
  hasMoreScheduleIssues: true,
  scheduleIssuesUnavailable: false,
  hasMoreKnowledgeReviews: true,
  knowledgeReviewsUnavailable: false,
});

const items = inbox.buildActionInboxItems(orderingSnapshot);
assert.deepEqual(
  items.map((item) => [
    item.kind,
    item.priority,
    item.kind === 'approval'
      ? item.approval.requestId
      : item.kind === 'question'
        ? item.question.requestId
        : item.kind === 'delivery'
          ? item.delivery.deliveryId
          : item.kind === 'schedule_issue'
            ? item.issue.occurrenceId
            : item.proposal.id,
  ]),
  [
    ['approval', 1, 'app-a'],
    ['approval', 1, 'app-b'],
    ['question', 2, 'q-b-1'],
    ['question', 2, 'q-b-2'],
    ['question', 3, 'q-nb-1'],
    ['question', 3, 'q-nb-2'],
    ['delivery', 4, 'd1'],
    ['delivery', 4, 'd2'],
    ['schedule_issue', 5, 'occ-blk-1'],
    ['schedule_issue', 5, 'occ-blk-2'],
    ['schedule_issue', 6, 'occ-def-1'],
    ['schedule_issue', 6, 'occ-def-2'],
    ['knowledge_review', 7, 'krp-order-1'],
    ['knowledge_review', 7, 'krp-order-2'],
  ],
);
assert.equal(items[8].id, 'schedule-issue:p1:t4:s4:occ-blk-1');
assert.equal(items[8].targetPath, '/work/projects/p1?task=t4&schedule=s4&occurrence=occ-blk-1');
assert.equal(items[10].id, 'schedule-issue:p1:t3:s3:occ-def-1');
assert.equal(items[10].targetPath, '/work/projects/p1?task=t3&schedule=s3&occurrence=occ-def-1');
assert.equal(items[12].id, 'knowledge-review:p1:krp-order-1');
assert.equal(items[12].priority, 7);
assert.equal(items[13].id, 'knowledge-review:p2:krp-order-2');
assert.equal(items[13].priority, 7);

// Rollout-off suppression: includeKnowledgeReviews=false omits tier-7 knowledge_review items
assert.deepEqual(
  inbox.buildActionInboxItems(orderingSnapshot, { includeKnowledgeReviews: true }),
  items,
);
const suppressedItems = inbox.buildActionInboxItems(orderingSnapshot, {
  includeKnowledgeReviews: false,
});
assert.equal(suppressedItems.length, 12);
assert.equal(
  suppressedItems.some((item) => item.kind === 'knowledge_review'),
  false,
  'includeKnowledgeReviews:false must suppress all knowledge_review items',
);
assert.deepEqual(inbox.summarizeActionInbox(orderingSnapshot, suppressedItems), {
  all: 12,
  approvals: 2,
  questions: 4,
  blockingQuestions: 2,
  nonBlockingQuestions: 2,
  deliveries: 2,
  scheduleIssues: 4,
  blockedScheduleIssues: 2,
  deferredScheduleIssues: 2,
  knowledgeReviews: 0,
  unavailableRuns: 1,
});

// 3. Summary counts and filtering
const counts = inbox.summarizeActionInbox(orderingSnapshot, items);
assert.deepEqual(counts, {
  all: 14,
  approvals: 2,
  questions: 4,
  blockingQuestions: 2,
  nonBlockingQuestions: 2,
  deliveries: 2,
  scheduleIssues: 4,
  blockedScheduleIssues: 2,
  deferredScheduleIssues: 2,
  knowledgeReviews: 2,
  unavailableRuns: 1,
});
assert.equal(inbox.filterActionInboxItems(items, 'all').length, 14);
assert.equal(inbox.filterActionInboxItems(items, 'approvals').length, 2);
assert.equal(inbox.filterActionInboxItems(items, 'questions').length, 4);
assert.equal(inbox.filterActionInboxItems(items, 'deliveries').length, 2);
assert.deepEqual(
  inbox.filterActionInboxItems(items, 'schedule_issues').map((item) => item.issue.occurrenceId),
  ['occ-blk-1', 'occ-blk-2', 'occ-def-1', 'occ-def-2'],
);
assert.deepEqual(
  inbox.filterActionInboxItems(items, 'knowledge_reviews').map((item) => item.proposal.id),
  ['krp-order-1', 'krp-order-2'],
);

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
  scheduleIssues: 0,
  blockedScheduleIssues: 0,
  deferredScheduleIssues: 0,
  knowledgeReviews: 0,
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
assert.equal(
  inbox.buildInboxScheduleIssueWorkPath({
    projectId: 'p1',
    taskId: 't1',
    scheduleId: 's1',
    occurrenceId: 'o1',
  }),
  '/work/projects/p1?task=t1&schedule=s1&occurrence=o1',
);
assert.equal(
  inbox.buildInboxScheduleIssueWorkPath({
    projectId: 'proj/1 #a',
    taskId: 'task 2&b=3',
    scheduleId: 'sched/4#5',
    occurrenceId: 'occ 6&7=8',
  }),
  '/work/projects/proj%2F1%20%23a?task=task%202%26b%3D3&schedule=sched%2F4%235&occurrence=occ%206%267%3D8',
);
assert.equal(
  inbox.buildInboxScheduleIssueWorkPath({
    projectId: '   ',
    taskId: 't1',
    scheduleId: 's1',
    occurrenceId: 'o1',
  }),
  '/work',
);
assert.equal(
  inbox.buildInboxScheduleIssueWorkPath({
    projectId: 'p1',
    taskId: '  ',
    scheduleId: 's1',
    occurrenceId: '',
  }),
  '/work/projects/p1?schedule=s1',
);
assert.equal(
  inbox.buildInboxScheduleIssueWorkPath({
    projectId: 'p1',
    taskId: '',
    scheduleId: '',
    occurrenceId: '',
  }),
  '/work/projects/p1',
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
    assert.doesNotMatch(val, /\bagent\b/i, `machine terminology must never say "Agent" in ${key}`);
  }
}

assert.equal(i18n.actionInboxNavLabel('en'), 'Action Inbox');
assert.equal(i18n.actionInboxNavLabel('zh'), '待办收件箱');
assert.equal(i18n.actionInboxText.en.navWork, 'Work');
assert.equal(i18n.actionInboxText.zh.navWork, '工作');
assert.equal(i18n.actionInboxText.en.filterScheduleIssues, 'Schedule issues');
assert.equal(i18n.actionInboxText.zh.filterScheduleIssues, '计划异常');
assert.equal(i18n.actionInboxText.en.filterKnowledgeReviews, 'Knowledge reviews');
assert.equal(i18n.actionInboxText.zh.filterKnowledgeReviews, '知识复核');
assert.equal(
  i18n.actionInboxText.en.readOnlyNotice,
  'Read-only triage queue: approvals, answers, delivery acceptances, and schedule recovery are completed inside the authoritative run or project work screen.',
);
for (const key of [
  'pageSubtitleWithKnowledgeReviews',
  'readOnlyNoticeWithKnowledgeReviews',
  'summaryKnowledgeReviews',
  'summaryKnowledgeReviewsUnavailable',
  'filterKnowledgeReviews',
  'knowledgeReviewsUnavailableTitle',
  'knowledgeReviewsUnavailableBody',
  'knowledgeReviewsUnavailableAction',
  'moreKnowledgeReviewsTitle',
  'moreKnowledgeReviewsBody',
  'emptyBodyWithKnowledgeReviews',
  'statusKnowledgeReviewsUnavailable',
]) {
  assert.ok(key in i18n.actionInboxText.en, `missing en.${key}`);
  assert.ok(key in i18n.actionInboxText.zh, `missing zh.${key}`);
}
assert.equal(i18n.formatActionInboxText('Checked {limit} runs', { limit: 24 }), 'Checked 24 runs');
assert.equal(
  i18n.formatActionInboxText(i18n.actionInboxText.en.moreScheduleIssuesTitle, { limit: inbox.INBOX_SCHEDULE_ISSUE_LIMIT }),
  'Showing the first 50 schedule issues',
);
assert.equal(
  i18n.formatActionInboxText(i18n.actionInboxText.en.moreKnowledgeReviewsTitle, { limit: inbox.INBOX_KNOWLEDGE_REVIEW_LIMIT }),
  'Showing the first 50 knowledge reviews',
);
assert.equal(
  i18n.formatActionInboxText(i18n.actionInboxText.zh.moreKnowledgeReviewsTitle, { limit: inbox.INBOX_KNOWLEDGE_REVIEW_LIMIT }),
  '仅展示前 50 条知识复核提案',
);

console.log('Action Inbox unit checks passed: normalization (including scheduleIssues, knowledgeReviews & Old Hub compat), priority sorting (1-7 + rollout suppression), URL builders, legacy 404 classification, read-only GET transport, summaries, and en/zh i18n parity.');
