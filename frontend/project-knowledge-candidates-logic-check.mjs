import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const compile = (file) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

const dataURL = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

const projectWorkUrl = dataURL(compile('./src/app/lib/projectWork.ts'));
const projectTaskExecutionCode = compile('./src/app/lib/projectTaskExecution.ts').replace(
  /['"]\.\/projectWork['"]/g,
  JSON.stringify(projectWorkUrl),
);
const projectTaskExecutionUrl = dataURL(projectTaskExecutionCode);
const projectKnowledgeCandidateStorageUrl = dataURL(
  compile('./src/app/lib/projectKnowledgeCandidateStorage.ts'),
);
const projectKnowledgeCandidateStateUrl = dataURL(
  compile('./src/app/lib/projectKnowledgeCandidateState.ts'),
);
const projectKnowledgeCandidatesCode = compile('./src/app/lib/projectKnowledgeCandidates.ts')
  .replace(/['"]\.\/projectWork['"]/g, JSON.stringify(projectWorkUrl))
  .replace(/['"]\.\/projectTaskExecution['"]/g, JSON.stringify(projectTaskExecutionUrl))
  .replace(
    /['"]\.\/projectKnowledgeCandidateStorage['"]/g,
    JSON.stringify(projectKnowledgeCandidateStorageUrl),
  )
  .replace(
    /['"]\.\/projectKnowledgeCandidateState['"]/g,
    JSON.stringify(projectKnowledgeCandidateStateUrl),
  );
const projectKnowledgeCandidatesUrl = dataURL(projectKnowledgeCandidatesCode);
const projectKnowledgeCandidatesI18nCode = compile(
  './src/app/lib/projectKnowledgeCandidatesI18n.ts',
).replace(/['"]\.\/projectKnowledgeCandidates['"]/g, JSON.stringify(projectKnowledgeCandidatesUrl));

const storageMod = await import(projectKnowledgeCandidateStorageUrl);
const stateMod = await import(projectKnowledgeCandidateStateUrl);
const kc = await import(projectKnowledgeCandidatesUrl);
const i18n = await import(dataURL(projectKnowledgeCandidatesI18nCode));

const {
  KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES,
  KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES,
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_MAX_ENTRIES,
  INVALID_CANDIDATE_RESPONSE_CODE,
  PROJECT_KNOWLEDGE_CANDIDATE_STATES,
  PROJECT_KNOWLEDGE_CANDIDATE_BUCKETS,
  ProjectWorkApiError,
  formatWorkTimestamp,
  orchestrationRunPath,
  utf8ByteLength,
  normalizeProjectKnowledgeCandidate,
  parseProjectKnowledgeCandidateStrict,
  parseProjectKnowledgeCandidateListResponse,
  parseProjectKnowledgeCandidateMutationResponse,
  extractAuthoritativeCandidateFromConflictError,
  buildApproveProjectKnowledgeCandidatePayload,
  buildRejectProjectKnowledgeCandidatePayload,
  validateApproveProjectKnowledgeCandidateInput,
  listProjectKnowledgeCandidates,
  approveProjectKnowledgeCandidate,
  rejectProjectKnowledgeCandidate,
  isProjectKnowledgeCandidatesUnsupportedError,
  extractKnowledgeCandidateErrorCode,
  classifyKnowledgeCandidateMutationError,
  clampUtf8Bytes,
  buildKnowledgeCandidateProposalTemplate,
  createKnowledgeCandidateDraft,
  updateKnowledgeCandidateDraft,
  isKnowledgeCandidateDraftDirty,
  reseedPristineKnowledgeCandidateDraft,
  mergeKnowledgeCandidatesByDeliveryId,
  replaceKnowledgeCandidateByDeliveryId,
  reconcileKnowledgeCandidatePage1,
  reconcileKnowledgeCandidateLoadMore,
  applyAuthoritativeKnowledgeCandidate,
  candidateScopeKey,
  shouldPreserveDirtyStaleDraft,
  pruneDraftOnCandidateTransition,
  classifyKnowledgeCandidateBucket,
  canApproveKnowledgeCandidate,
  canRejectKnowledgeCandidate,
  countKnowledgeCandidates,
  filterKnowledgeCandidates,
  loadPendingKnowledgeCandidateStorage,
  savePendingKnowledgeCandidateStorage,
  loadPendingKnowledgeCandidateActionsForProject,
  upsertPendingKnowledgeCandidateAction,
  removePendingKnowledgeCandidateAction,
  clearPendingKnowledgeCandidateStorage,
  isDraftMatchingPendingApproval,
} = kc;

const {
  projectKnowledgeCandidatesText,
  describeProjectKnowledgeCandidateValidation,
  describeKnowledgeCandidateState,
  describeKnowledgeCandidateBucket,
  describeProjectKnowledgeCandidateError,
} = i18n;

function createMemoryStorage(options = {}) {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key) {
      if (options.throwOnGet) throw new Error('SecurityError');
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (options.throwOnSet) throw new Error('QuotaExceededError');
      map.set(String(key), String(value));
    },
    removeItem(key) {
      if (options.throwOnRemove) throw new Error('SecurityError');
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    _keys() {
      return Array.from(map.keys());
    },
  };
}

const SAMPLE_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const SAMPLE_DIGEST = 'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

// 1. Constants, re-exports, zero-dependency storage module & App.tsx import boundary
assert.equal(KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES, 480);
assert.equal(KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES, 32768);
assert.equal(
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
  'codexBridge.projectKnowledgeCandidatePending.v1:',
);
assert.equal(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_MAX_ENTRIES, 64);
assert.equal(INVALID_CANDIDATE_RESPONSE_CODE, 'INVALID_CANDIDATE_RESPONSE');
assert.deepEqual(PROJECT_KNOWLEDGE_CANDIDATE_STATES, ['pending', 'approved', 'rejected']);
assert.deepEqual(PROJECT_KNOWLEDGE_CANDIDATE_BUCKETS, [
  'pending_current',
  'pending_stale',
  'approved',
  'rejected',
]);
assert.equal(orchestrationRunPath('run_77'), '/orchestrate/runs/run_77');
assert.ok(formatWorkTimestamp(1735689600, 'en').length > 0);
assert.equal(utf8ByteLength('中'), 3);

{
  const storageSource = readFileSync(
    new URL('./src/app/lib/projectKnowledgeCandidateStorage.ts', import.meta.url),
    'utf8',
  );
  assert.equal(
    /^\s*import\b/m.test(storageSource),
    false,
    'projectKnowledgeCandidateStorage.ts must have zero imports',
  );
  assert.equal(
    /\bimport\s*\(/.test(storageSource),
    false,
    'projectKnowledgeCandidateStorage.ts must have zero dynamic imports',
  );
  assert.deepEqual(Object.keys(storageMod).sort(), [
    'PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX',
    'clearPendingKnowledgeCandidateStorage',
  ]);
  assert.equal(
    storageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
    PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
  );
  assert.equal(
    storageMod.clearPendingKnowledgeCandidateStorage,
    clearPendingKnowledgeCandidateStorage,
  );
  assert.equal(stateMod.reconcileKnowledgeCandidatePage1, reconcileKnowledgeCandidatePage1);
  assert.equal(stateMod.reconcileKnowledgeCandidateLoadMore, reconcileKnowledgeCandidateLoadMore);
  assert.equal(
    stateMod.applyAuthoritativeKnowledgeCandidate,
    applyAuthoritativeKnowledgeCandidate,
  );
  assert.equal(stateMod.candidateScopeKey, candidateScopeKey);
  assert.equal(stateMod.shouldPreserveDirtyStaleDraft, shouldPreserveDirtyStaleDraft);
  assert.equal(stateMod.pruneDraftOnCandidateTransition, pruneDraftOnCandidateTransition);

  const appSource = readFileSync(new URL('./src/app/App.tsx', import.meta.url), 'utf8');
  assert.ok(
    appSource.includes(
      "import { clearPendingKnowledgeCandidateStorage } from './lib/projectKnowledgeCandidateStorage';",
    ),
    'App.tsx must import clearPendingKnowledgeCandidateStorage from ./lib/projectKnowledgeCandidateStorage',
  );
  assert.equal(
    appSource.includes('./lib/projectKnowledgeCandidates'),
    false,
    'App.tsx must not import ./lib/projectKnowledgeCandidates',
  );
}

// 2. Normalizer (all 15 Go fields, optional omission, standalone v0, defensive fallbacks)
{
  const fullApproved = normalizeProjectKnowledgeCandidate({
    deliveryId: '  dlv_1  ',
    taskId: '  ptk_1  ',
    taskTitle: 'Verify build pipeline',
    runId: '  run_1  ',
    promptSeq: 4,
    requirementId: '  req_1  ',
    requirementVersion: 2,
    gitHead: `  ${SAMPLE_SHA}  `,
    evidenceSeq: 9,
    sourceDigest: `  ${SAMPLE_DIGEST}  `,
    acceptedAt: 1735689600,
    current: true,
    state: 'approved',
    entryId: '  pkn_1  ',
    decidedAt: 1735690200,
    extraServerField: 'ignored',
  });
  assert.deepEqual(fullApproved, {
    deliveryId: 'dlv_1',
    taskId: 'ptk_1',
    taskTitle: 'Verify build pipeline',
    runId: 'run_1',
    promptSeq: 4,
    requirementId: 'req_1',
    requirementVersion: 2,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 9,
    sourceDigest: SAMPLE_DIGEST,
    acceptedAt: 1735689600,
    current: true,
    state: 'approved',
    entryId: 'pkn_1',
    decidedAt: 1735690200,
  });
  assert.equal('extraServerField' in fullApproved, false);

  // Standalone v0 pending candidate omits requirementId, entryId, decidedAt
  const standalonePending = normalizeProjectKnowledgeCandidate({
    deliveryId: 'dlv_standalone',
    taskId: 'ptk_standalone',
    taskTitle: 'Standalone hygiene pass',
    runId: 'run_s',
    promptSeq: 1,
    requirementId: '   ',
    requirementVersion: 0,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 3,
    sourceDigest: '',
    acceptedAt: 1735689600,
    current: true,
    state: 'pending',
    entryId: '',
    decidedAt: 0,
  });
  assert.equal('requirementId' in standalonePending, false);
  assert.equal('entryId' in standalonePending, false);
  assert.equal('decidedAt' in standalonePending, false);
  assert.equal(standalonePending.requirementVersion, 0);
  assert.equal(standalonePending.current, true);
  assert.equal(standalonePending.state, 'pending');

  // Rejected candidate omits entryId while retaining decidedAt
  const rejected = normalizeProjectKnowledgeCandidate({
    deliveryId: 'dlv_rej',
    taskId: 'ptk_1',
    taskTitle: 'Task',
    runId: 'run_1',
    promptSeq: 2,
    requirementId: 'req_1',
    requirementVersion: 1,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 6,
    sourceDigest: SAMPLE_DIGEST,
    acceptedAt: 1735689600,
    current: false,
    state: 'rejected',
    entryId: '',
    decidedAt: 1735690500,
  });
  assert.equal('entryId' in rejected, false);
  assert.equal(rejected.decidedAt, 1735690500);
  assert.equal(rejected.current, false);
  assert.equal(rejected.state, 'rejected');

  // Defensive normalization on unknown state & invalid numerics
  const malformed = normalizeProjectKnowledgeCandidate({
    deliveryId: 'dlv_bad',
    promptSeq: -5,
    requirementVersion: 1.5,
    evidenceSeq: Number.NaN,
    acceptedAt: -10,
    decidedAt: -1,
    current: 0,
    state: 'bogus_state',
  });
  assert.equal(malformed.promptSeq, 0);
  assert.equal(malformed.requirementVersion, 0);
  assert.equal(malformed.evidenceSeq, 0);
  assert.equal(malformed.acceptedAt, 0);
  assert.equal('decidedAt' in malformed, false);
  assert.equal(malformed.current, false);
  assert.equal(malformed.state, 'pending');
}

// 3. Strict payload builders (exact Go DisallowUnknownFields key sets)
{
  const approvePayload = buildApproveProjectKnowledgeCandidatePayload({
    title: '  Keep migration lock order  ',
    body: '  Run schema check before creating indexes.  ',
    deliveryId: 'must-be-dropped',
    requirementVersion: 1,
    entryId: 'must-be-dropped',
  });
  assert.deepEqual(Object.keys(approvePayload).sort(), ['body', 'title']);
  assert.deepEqual(approvePayload, {
    title: 'Keep migration lock order',
    body: 'Run schema check before creating indexes.',
  });

  const rejectPayload = buildRejectProjectKnowledgeCandidatePayload();
  assert.deepEqual(Object.keys(rejectPayload), []);
  assert.deepEqual(rejectPayload, {});
  assert.equal(JSON.stringify(rejectPayload), '{}');
}

// 4. Validation (required fields & exact UTF-8 multi-byte boundaries)
{
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({ title: '', body: 'Valid body' }),
    'KNOWLEDGE_TITLE_REQUIRED',
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({ title: '   \n\t  ', body: 'Valid body' }),
    'KNOWLEDGE_TITLE_REQUIRED',
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({ title: 'Valid title', body: '' }),
    'KNOWLEDGE_BODY_REQUIRED',
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({ title: 'Valid title', body: '  \n  ' }),
    'KNOWLEDGE_BODY_REQUIRED',
  );

  // Title exact 480B / 481B with multi-byte CJK (3B each: 160 * 3 = 480B) and emoji (4B each: 120 * 4 = 480B)
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: '中'.repeat(160),
      body: 'Valid body',
    }),
    null,
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: '中'.repeat(160) + 'a',
      body: 'Valid body',
    }),
    'KNOWLEDGE_TITLE_TOO_LONG',
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: '  ' + '中'.repeat(160) + '  ',
      body: 'Valid body',
    }),
    null,
    'trimmed title of exact 480B must pass',
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: '🚀'.repeat(120),
      body: 'Valid body',
    }),
    null,
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: '🚀'.repeat(120) + 'x',
      body: 'Valid body',
    }),
    'KNOWLEDGE_TITLE_TOO_LONG',
  );

  // Body exact 32768B / 32769B with multi-byte CJK (10922 * 3 + 2 = 32768B) and emoji (8192 * 4 = 32768B)
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: 'Title',
      body: '中'.repeat(10922) + 'ab',
    }),
    null,
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: 'Title',
      body: '中'.repeat(10923),
    }),
    'KNOWLEDGE_BODY_TOO_LONG',
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: 'Title',
      body: '🚀'.repeat(8192),
    }),
    null,
  );
  assert.equal(
    validateApproveProjectKnowledgeCandidateInput({
      title: 'Title',
      body: '🚀'.repeat(8192) + 'a',
    }),
    'KNOWLEDGE_BODY_TOO_LONG',
  );
}

// 5. Older-Hub detection & error classification
{
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(new ProjectWorkApiError('HTTP 404', 404)),
    true,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(new ProjectWorkApiError('HTTP 405', 405)),
    true,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(new ProjectWorkApiError('HTTP 501', 501)),
    true,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(new ProjectWorkApiError('HTTP 404', 404, '   ')),
    true,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(
      new ProjectWorkApiError('not found', 404, 'NOT_FOUND'),
    ),
    false,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(
      new ProjectWorkApiError('method not allowed', 405, 'METHOD_NOT_ALLOWED'),
    ),
    false,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(new ProjectWorkApiError('conflict', 409)),
    false,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(new ProjectWorkApiError('server', 500)),
    false,
  );
  assert.equal(
    isProjectKnowledgeCandidatesUnsupportedError(new ProjectWorkApiError('unauth', 401)),
    false,
  );
  assert.equal(isProjectKnowledgeCandidatesUnsupportedError(new TypeError('Failed to fetch')), false);
  assert.equal(isProjectKnowledgeCandidatesUnsupportedError(null), false);

  assert.equal(
    extractKnowledgeCandidateErrorCode(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE'),
    ),
    'KNOWLEDGE_CANDIDATE_STALE',
  );
  assert.equal(extractKnowledgeCandidateErrorCode('KNOWLEDGE_CANDIDATE_DECIDED'), 'KNOWLEDGE_CANDIDATE_DECIDED');
  assert.equal(extractKnowledgeCandidateErrorCode('plain text message'), undefined);
  assert.equal(
    extractKnowledgeCandidateErrorCode({ payload: { code: 'PROJECT_ARCHIVED' } }),
    'PROJECT_ARCHIVED',
  );

  assert.equal(
    classifyKnowledgeCandidateMutationError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE'),
    ),
    'stale',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(
      new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_CANDIDATE_DECIDED'),
    ),
    'decided',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(
      new ProjectWorkApiError('archived', 409, 'PROJECT_ARCHIVED'),
    ),
    'archived',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('bad', 400, 'BAD_KNOWLEDGE')),
    'definitive_rejection',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('not found', 404, 'NOT_FOUND')),
    'definitive_rejection',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('unauth', 401, 'UNAUTHORIZED')),
    'definitive_rejection',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('timeout', 408)),
    'uncertain',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('rate', 429)),
    'uncertain',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('store', 500, 'STORE_ERROR')),
    'uncertain',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('unavailable', 503)),
    'uncertain',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new ProjectWorkApiError('zero', 0)),
    'uncertain',
  );
  assert.equal(
    classifyKnowledgeCandidateMutationError(new TypeError('Failed to fetch')),
    'uncertain',
  );
}

// 6. Factual proposal template generation, UTF-8 clamping, and draft dirty/reseed behavior
{
  const linkedCandidate = {
    deliveryId: 'dlv_101',
    taskId: 'ptk_101',
    taskTitle: 'Verify SQLite WAL checkpointing',
    runId: 'run_101',
    promptSeq: 5,
    requirementId: 'req_101',
    requirementVersion: 3,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 12,
    sourceDigest: SAMPLE_DIGEST,
    acceptedAt: 1735689600,
    current: true,
    state: 'pending',
  };

  const enTemplate = buildKnowledgeCandidateProposalTemplate(linkedCandidate, 'en', {
    requirementTitle: 'Durable SQLite persistence',
  });
  assert.equal(validateApproveProjectKnowledgeCandidateInput(enTemplate), null);
  assert.ok(enTemplate.title.includes('Verify SQLite WAL checkpointing'));
  assert.ok(enTemplate.body.includes('not yet approved project knowledge'));
  assert.ok(enTemplate.body.includes('Verify SQLite WAL checkpointing (ptk_101)'));
  assert.ok(enTemplate.body.includes('dlv_101'));
  assert.ok(enTemplate.body.includes('Durable SQLite persistence (req_101) · v3'));
  assert.ok(enTemplate.body.includes('run_101'));
  assert.ok(enTemplate.body.includes('#5'));
  assert.ok(enTemplate.body.includes('#12'));
  assert.ok(enTemplate.body.includes(SAMPLE_SHA));
  assert.ok(enTemplate.body.includes(SAMPLE_DIGEST));
  assert.ok(enTemplate.body.includes(formatWorkTimestamp(1735689600, 'en')));
  assert.equal(/\bagents?\b/i.test(enTemplate.title), false);
  assert.equal(/\bagents?\b/i.test(enTemplate.body), false);

  const zhTemplate = buildKnowledgeCandidateProposalTemplate(linkedCandidate, 'zh', {
    requirementTitle: '持久化 SQLite 存储',
  });
  assert.equal(validateApproveProjectKnowledgeCandidateInput(zhTemplate), null);
  assert.ok(zhTemplate.title.includes('Verify SQLite WAL checkpointing'));
  assert.ok(zhTemplate.body.includes('尚未批准为项目知识'));
  assert.ok(zhTemplate.body.includes('Verify SQLite WAL checkpointing（ptk_101）'));
  assert.ok(zhTemplate.body.includes('dlv_101'));
  assert.ok(zhTemplate.body.includes('持久化 SQLite 存储（req_101）· v3'));
  assert.ok(zhTemplate.body.includes('run_101'));
  assert.ok(zhTemplate.body.includes('#5'));
  assert.ok(zhTemplate.body.includes('#12'));
  assert.ok(zhTemplate.body.includes(SAMPLE_SHA));
  assert.ok(zhTemplate.body.includes(SAMPLE_DIGEST));
  assert.ok(zhTemplate.body.includes(formatWorkTimestamp(1735689600, 'zh')));
  assert.equal(/\bagents?\b/i.test(zhTemplate.title), false);
  assert.equal(/\bagents?\b/i.test(zhTemplate.body), false);

  // Standalone v0 without sourceDigest & acceptedAt=0, and blank taskTitle fallback
  const standaloneCandidate = {
    deliveryId: 'dlv_v0',
    taskId: 'ptk_v0',
    taskTitle: '   ',
    runId: 'run_v0',
    promptSeq: 1,
    requirementVersion: 0,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 2,
    sourceDigest: '',
    acceptedAt: 0,
    current: true,
    state: 'pending',
  };
  const enStandalone = buildKnowledgeCandidateProposalTemplate(standaloneCandidate, 'en');
  assert.ok(enStandalone.title.includes('ptk_v0'));
  assert.ok(enStandalone.body.includes('Standalone task (v0)'));
  assert.equal(enStandalone.body.includes('Source digest:'), false);
  assert.equal(enStandalone.body.includes('Accepted at:'), false);

  const zhStandalone = buildKnowledgeCandidateProposalTemplate(standaloneCandidate, 'zh');
  assert.ok(zhStandalone.title.includes('ptk_v0'));
  assert.ok(zhStandalone.body.includes('独立任务（v0）'));
  assert.equal(zhStandalone.body.includes('来源摘要：'), false);
  assert.equal(zhStandalone.body.includes('验收时间：'), false);

  // Huge CJK & emoji taskTitle clamping: never exceeds 480B, never splits surrogate pairs, always valid
  const hugeTitleCandidate = {
    ...linkedCandidate,
    taskTitle: '🚀中文标题'.repeat(200),
  };
  const hugeEn = buildKnowledgeCandidateProposalTemplate(hugeTitleCandidate, 'en', {
    requirementTitle: '中'.repeat(500),
  });
  const hugeZh = buildKnowledgeCandidateProposalTemplate(hugeTitleCandidate, 'zh', {
    requirementTitle: '中'.repeat(500),
  });
  for (const tpl of [hugeEn, hugeZh]) {
    assert.ok(utf8ByteLength(tpl.title) <= KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES);
    assert.ok(utf8ByteLength(tpl.body) <= KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES);
    assert.equal(validateApproveProjectKnowledgeCandidateInput(tpl), null);
    assert.ok(tpl.body.includes(SAMPLE_SHA), 'huge titles must not push gitHead out of body');
    // Verify no broken UTF-16 surrogate pairs
    assert.equal(Buffer.from(tpl.title, 'utf8').toString('utf8'), tpl.title);
    assert.equal(Buffer.from(tpl.body, 'utf8').toString('utf8'), tpl.body);
  }
  assert.equal(clampUtf8Bytes('🚀a', 3), '');
  assert.equal(clampUtf8Bytes('🚀a', 4), '🚀');
  assert.equal(clampUtf8Bytes('中文', 5), '中');

  // Draft dirty tracking & pristine reseed vs dirty preservation
  const pristineEn = createKnowledgeCandidateDraft(linkedCandidate, 'en');
  assert.equal(pristineEn.dirty, false);
  assert.equal(isKnowledgeCandidateDraftDirty(pristineEn), false);

  const reseededZh = reseedPristineKnowledgeCandidateDraft(pristineEn, linkedCandidate, 'zh');
  assert.equal(reseededZh.dirty, false);
  assert.equal(isKnowledgeCandidateDraftDirty(reseededZh), false);
  assert.ok(reseededZh.body.includes('尚未批准为项目知识'));

  const editedDraft = updateKnowledgeCandidateDraft(reseededZh, {
    title: 'Custom owner title',
    body: 'Verified invariant: always lock DB before snapshot.',
  });
  assert.equal(editedDraft.dirty, true);
  assert.equal(isKnowledgeCandidateDraftDirty(editedDraft), true);

  // Switching language back to EN must NOT clobber dirty draft
  const preservedAfterLangSwitch = reseedPristineKnowledgeCandidateDraft(
    editedDraft,
    linkedCandidate,
    'en',
  );
  assert.equal(preservedAfterLangSwitch.title, 'Custom owner title');
  assert.equal(
    preservedAfterLangSwitch.body,
    'Verified invariant: always lock DB before snapshot.',
  );
  assert.equal(isKnowledgeCandidateDraftDirty(preservedAfterLangSwitch), true);

  // Even if caller edits title/body directly without updating `.dirty`, dirty detection catches it
  const directMutatedDraft = { ...pristineEn, body: 'Direct edit without dirty flag' };
  assert.equal(isKnowledgeCandidateDraftDirty(directMutatedDraft), true);
  const preservedDirect = reseedPristineKnowledgeCandidateDraft(
    directMutatedDraft,
    linkedCandidate,
    'zh',
  );
  assert.equal(preservedDirect.body, 'Direct edit without dirty flag');
  assert.equal(preservedDirect.dirty, true);

  // Reverting edits via updateKnowledgeCandidateDraft returns dirty to false
  const revertedDraft = updateKnowledgeCandidateDraft(editedDraft, {
    title: editedDraft.templateTitle,
    body: editedDraft.templateBody,
  });
  assert.equal(revertedDraft.dirty, false);
  assert.equal(isKnowledgeCandidateDraftDirty(revertedDraft), false);
}

// 7. Buckets, permissions, counts, filtering & pagination merge/replace
{
  const cPendingCurrent = normalizeProjectKnowledgeCandidate({
    deliveryId: 'dlv_1',
    taskId: 'ptk_1',
    taskTitle: 'Task 1',
    runId: 'run_1',
    promptSeq: 1,
    requirementId: 'req_1',
    requirementVersion: 2,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 2,
    sourceDigest: SAMPLE_DIGEST,
    acceptedAt: 1735689600,
    current: true,
    state: 'pending',
  });
  const cPendingStale = normalizeProjectKnowledgeCandidate({
    ...cPendingCurrent,
    deliveryId: 'dlv_2',
    taskId: 'ptk_1',
    requirementId: 'req_1',
    requirementVersion: 1,
    current: false,
    state: 'pending',
  });
  const cApproved = normalizeProjectKnowledgeCandidate({
    ...cPendingCurrent,
    deliveryId: 'dlv_3',
    taskId: 'ptk_2',
    requirementId: 'req_2',
    requirementVersion: 1,
    current: true,
    state: 'approved',
    entryId: 'pkn_3',
    decidedAt: 1735690000,
  });
  const cRejected = normalizeProjectKnowledgeCandidate({
    ...cPendingCurrent,
    deliveryId: 'dlv_4',
    taskId: 'ptk_3',
    requirementId: undefined,
    requirementVersion: 0,
    current: false,
    state: 'rejected',
    decidedAt: 1735690100,
  });

  assert.equal(classifyKnowledgeCandidateBucket(cPendingCurrent), 'pending_current');
  assert.equal(classifyKnowledgeCandidateBucket(cPendingStale), 'pending_stale');
  assert.equal(classifyKnowledgeCandidateBucket(cApproved), 'approved');
  assert.equal(classifyKnowledgeCandidateBucket(cRejected), 'rejected');

  // Active project permissions
  assert.equal(canApproveKnowledgeCandidate(cPendingCurrent, false), true);
  assert.equal(canApproveKnowledgeCandidate(cPendingStale, false), false);
  assert.equal(canApproveKnowledgeCandidate(cApproved, false), false);
  assert.equal(canApproveKnowledgeCandidate(cRejected, false), false);

  // Reject is allowed for BOTH current and stale pending candidates on active projects
  assert.equal(canRejectKnowledgeCandidate(cPendingCurrent, false), true);
  assert.equal(canRejectKnowledgeCandidate(cPendingStale, false), true);
  assert.equal(canRejectKnowledgeCandidate(cApproved, false), false);
  assert.equal(canRejectKnowledgeCandidate(cRejected, false), false);

  // Archived project disables all mutations
  assert.equal(canApproveKnowledgeCandidate(cPendingCurrent, true), false);
  assert.equal(canRejectKnowledgeCandidate(cPendingCurrent, true), false);
  assert.equal(canRejectKnowledgeCandidate(cPendingStale, true), false);

  const all = [cPendingCurrent, cPendingStale, cApproved, cRejected];
  assert.deepEqual(countKnowledgeCandidates(all), {
    all: 4,
    pendingCurrent: 1,
    pendingStale: 1,
    approved: 1,
    rejected: 1,
  });

  assert.deepEqual(
    filterKnowledgeCandidates(all, { bucket: 'all' }).map((c) => c.deliveryId),
    ['dlv_1', 'dlv_2', 'dlv_3', 'dlv_4'],
  );
  assert.deepEqual(
    filterKnowledgeCandidates(all, { bucket: 'pending_current' }).map((c) => c.deliveryId),
    ['dlv_1'],
  );
  assert.deepEqual(
    filterKnowledgeCandidates(all, { bucket: 'pending_stale' }).map((c) => c.deliveryId),
    ['dlv_2'],
  );
  assert.deepEqual(
    filterKnowledgeCandidates(all, { taskId: ' ptk_1 ' }).map((c) => c.deliveryId),
    ['dlv_1', 'dlv_2'],
  );
  assert.deepEqual(
    filterKnowledgeCandidates(all, { requirementId: 'req_2' }).map((c) => c.deliveryId),
    ['dlv_3'],
  );
  assert.deepEqual(
    filterKnowledgeCandidates(all, { bucket: 'pending_stale', taskId: 'ptk_1', requirementId: 'req_1' }).map(
      (c) => c.deliveryId,
    ),
    ['dlv_2'],
  );

  // Deduplicating pagination merge & in-place replace
  const merged = mergeKnowledgeCandidatesByDeliveryId(
    [cPendingCurrent, cPendingStale],
    [{ ...cPendingStale, state: 'rejected', decidedAt: 1735690999 }, cApproved],
  );
  assert.deepEqual(
    merged.map((c) => c.deliveryId),
    ['dlv_1', 'dlv_2', 'dlv_3'],
  );
  assert.equal(merged[1].state, 'rejected');
  assert.equal(merged[1].decidedAt, 1735690999);

  const replacedInPlace = replaceKnowledgeCandidateByDeliveryId(merged, {
    ...cPendingCurrent,
    state: 'approved',
    entryId: 'pkn_1',
    decidedAt: 1735691000,
  });
  assert.deepEqual(
    replacedInPlace.map((c) => c.deliveryId),
    ['dlv_1', 'dlv_2', 'dlv_3'],
  );
  assert.equal(replacedInPlace[0].entryId, 'pkn_1');

  const prependedNew = replaceKnowledgeCandidateByDeliveryId(merged, cRejected);
  assert.deepEqual(
    prependedNew.map((c) => c.deliveryId),
    ['dlv_4', 'dlv_1', 'dlv_2', 'dlv_3'],
  );
}

// 8. Account-scoped + project-scoped sessionStorage persistence for uncertain approve/reject retries
{
  const storage = createMemoryStorage();
  const approveAction = {
    kind: 'approve',
    payload: { title: '  WAL rule  ', body: '  Keep single writer.  ' },
    uncertain: true,
  };
  const rejectAction = { kind: 'reject', uncertain: true };

  upsertPendingKnowledgeCandidateAction(storage, 'usr_a', 'prj_1', 'dlv_1', approveAction, 1000);
  upsertPendingKnowledgeCandidateAction(storage, 'usr_a', 'prj_1', 'dlv_2', rejectAction, 2000);
  upsertPendingKnowledgeCandidateAction(storage, 'usr_a', 'prj_2', 'dlv_1', rejectAction, 3000);
  upsertPendingKnowledgeCandidateAction(storage, 'usr_b', 'prj_1', 'dlv_1', rejectAction, 4000);

  const mapA1 = loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_a', 'prj_1');
  assert.deepEqual(Object.keys(mapA1).sort(), ['dlv_1', 'dlv_2']);
  assert.deepEqual(mapA1.dlv_1, {
    kind: 'approve',
    payload: { title: 'WAL rule', body: 'Keep single writer.' },
    uncertain: true,
  });
  assert.deepEqual(mapA1.dlv_2, { kind: 'reject', uncertain: true });

  // Isolated by projectId
  const mapA2 = loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_a', 'prj_2');
  assert.deepEqual(mapA2, { dlv_1: { kind: 'reject', uncertain: true } });

  // Isolated by userId
  const mapB1 = loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_b', 'prj_1');
  assert.deepEqual(mapB1, { dlv_1: { kind: 'reject', uncertain: true } });

  // Exact trimmed payload match check for idempotent replay safety
  assert.equal(
    isDraftMatchingPendingApproval(
      { title: '  WAL rule ', body: ' Keep single writer.  ' },
      mapA1.dlv_1,
    ),
    true,
  );
  assert.equal(
    isDraftMatchingPendingApproval(
      { title: 'WAL rule', body: 'Changed body' },
      mapA1.dlv_1,
    ),
    false,
  );
  assert.equal(
    isDraftMatchingPendingApproval(
      { title: 'WAL rule', body: 'Keep single writer.' },
      mapA1.dlv_2,
    ),
    false,
  );
  assert.equal(
    isDraftMatchingPendingApproval({ title: 'WAL rule', body: 'Keep single writer.' }, null),
    false,
  );

  // Remove single delivery leaves sibling & other project/user intact
  removePendingKnowledgeCandidateAction(storage, 'usr_a', 'prj_1', 'dlv_1');
  assert.deepEqual(
    Object.keys(loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_a', 'prj_1')),
    ['dlv_2'],
  );
  assert.ok(loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_a', 'prj_2').dlv_1);
  assert.ok(loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_b', 'prj_1').dlv_1);

  // Corrupt JSON & tampered storage entries are safely ignored / sanitized
  storage.setItem(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX + 'usr_bad', '{broken-json');
  assert.deepEqual(loadPendingKnowledgeCandidateStorage(storage, 'usr_bad'), []);

  storage.setItem(
    PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX + 'usr_tampered',
    JSON.stringify([
      {
        userId: 'usr_other',
        projectId: 'prj_1',
        deliveryId: 'dlv_wrong_user',
        kind: 'reject',
        createdAt: 1,
      },
      {
        userId: 'usr_tampered',
        projectId: 'prj_1',
        deliveryId: 'dlv_empty_approve',
        kind: 'approve',
        payload: { title: '   ', body: 'ok' },
        createdAt: 2,
      },
      {
        userId: 'usr_tampered',
        projectId: 'prj_1',
        deliveryId: 'dlv_clean',
        kind: 'approve',
        payload: { title: ' Clean ', body: ' Body ', extra: 'strip-me' },
        createdAt: 3,
      },
    ]),
  );
  const sanitized = loadPendingKnowledgeCandidateStorage(storage, 'usr_tampered');
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].deliveryId, 'dlv_clean');
  assert.deepEqual(Object.keys(sanitized[0].payload).sort(), ['body', 'title']);
  assert.deepEqual(sanitized[0].payload, { title: 'Clean', body: 'Body' });

  // Bounded max 64 entries (retains most recent 64 by createdAt)
  const boundedEntries = Array.from({ length: 70 }, (_, idx) => ({
    userId: 'usr_bound',
    projectId: 'prj_1',
    deliveryId: `dlv_${idx}`,
    kind: 'reject',
    createdAt: idx + 1,
  }));
  savePendingKnowledgeCandidateStorage(storage, 'usr_bound', boundedEntries);
  const loadedBounded = loadPendingKnowledgeCandidateStorage(storage, 'usr_bound');
  assert.equal(loadedBounded.length, 64);
  assert.equal(loadedBounded[0].deliveryId, 'dlv_69');
  assert.equal(loadedBounded[63].deliveryId, 'dlv_6');

  // Clear single user vs clear all users (keeping unrelated storage keys)
  storage.setItem('unrelated.key', 'keep');
  clearPendingKnowledgeCandidateStorage(storage, 'usr_a');
  assert.deepEqual(loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_a', 'prj_1'), {});
  assert.deepEqual(loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_a', 'prj_2'), {});
  assert.ok(loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_b', 'prj_1').dlv_1);

  clearPendingKnowledgeCandidateStorage(storage);
  assert.deepEqual(loadPendingKnowledgeCandidateActionsForProject(storage, 'usr_b', 'prj_1'), {});
  assert.deepEqual(loadPendingKnowledgeCandidateStorage(storage, 'usr_bound'), []);
  assert.equal(storage.getItem('unrelated.key'), 'keep');

  // QuotaExceededError / SecurityError resilience
  const quotaStorage = createMemoryStorage({ throwOnSet: true, throwOnRemove: true });
  assert.doesNotThrow(() =>
    upsertPendingKnowledgeCandidateAction(quotaStorage, 'usr_q', 'prj_1', 'dlv_1', rejectAction, 100),
  );
  assert.doesNotThrow(() => clearPendingKnowledgeCandidateStorage(quotaStorage, 'usr_q'));
  assert.doesNotThrow(() => clearPendingKnowledgeCandidateStorage(quotaStorage));
  const lockedStorage = createMemoryStorage({ throwOnGet: true });
  assert.deepEqual(loadPendingKnowledgeCandidateActionsForProject(lockedStorage, 'usr_q', 'prj_1'), {});
}

// 9. Mock fetch contract tests for all 3 API endpoints
const originalFetch = globalThis.fetch;
try {
  const calls = [];
  let nextResponse = () => ({ ok: true, status: 200, text: async () => '{}' });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return nextResponse(url, init);
  };

  // (a) GET /api/projects/{projectId}/knowledge-candidates (without & with beforeId, URL encoding)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        candidates: [
          {
            deliveryId: 'dlv_2',
            taskId: 'ptk_1',
            taskTitle: 'Check setup',
            runId: 'run_1',
            promptSeq: 2,
            requirementId: 'req_1',
            requirementVersion: 1,
            gitHead: SAMPLE_SHA,
            evidenceSeq: 7,
            sourceDigest: SAMPLE_DIGEST,
            acceptedAt: 1735689600,
            current: true,
            state: 'pending',
          },
        ],
        nextBeforeId: 'dlv_2',
      }),
  });
  const page1 = await listProjectKnowledgeCandidates('prj/alpha');
  assert.equal(calls.at(-1).url, '/api/projects/prj%2Falpha/knowledge-candidates');
  assert.equal(calls.at(-1).init.method, 'GET');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.body, undefined);
  assert.equal(page1.candidates.length, 1);
  assert.equal(page1.nextBeforeId, 'dlv_2');
  assert.equal('entryId' in page1.candidates[0], false);
  assert.equal('decidedAt' in page1.candidates[0], false);

  const ac = new AbortController();
  await listProjectKnowledgeCandidates('prj_1', ' dlv_2 ', ac.signal);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/knowledge-candidates?beforeId=dlv_2');
  assert.equal(calls.at(-1).init.signal, ac.signal);

  // (b) POST /api/projects/{projectId}/knowledge-candidates/{deliveryId}/approve
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        candidate: {
          deliveryId: 'dlv/2',
          taskId: 'ptk_1',
          taskTitle: 'Check setup',
          runId: 'run_1',
          promptSeq: 2,
          requirementId: 'req_1',
          requirementVersion: 1,
          gitHead: SAMPLE_SHA,
          evidenceSeq: 7,
          sourceDigest: SAMPLE_DIGEST,
          acceptedAt: 1735689600,
          current: true,
          state: 'approved',
          entryId: 'pkn_42',
          decidedAt: 1735690500,
        },
      }),
  });
  const approved = await approveProjectKnowledgeCandidate('prj/alpha', 'dlv/2', {
    title: '  Verified setup rule  ',
    body: '  Run go test before shipping.  ',
    extraUnknown: 'strip-me',
  });
  assert.equal(
    calls.at(-1).url,
    '/api/projects/prj%2Falpha/knowledge-candidates/dlv%2F2/approve',
  );
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    title: 'Verified setup rule',
    body: 'Run go test before shipping.',
  });
  assert.equal(approved.state, 'approved');
  assert.equal(approved.entryId, 'pkn_42');
  assert.equal(approved.decidedAt, 1735690500);

  // (c) POST /api/projects/{projectId}/knowledge-candidates/{deliveryId}/reject MUST send "{}" + JSON Content-Type
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        candidate: {
          deliveryId: 'dlv/3',
          taskId: 'ptk_1',
          taskTitle: 'Old task',
          runId: 'run_1',
          promptSeq: 1,
          requirementId: 'req_1',
          requirementVersion: 1,
          gitHead: SAMPLE_SHA,
          evidenceSeq: 3,
          sourceDigest: SAMPLE_DIGEST,
          acceptedAt: 1735689000,
          current: false,
          state: 'rejected',
          decidedAt: 1735690600,
        },
      }),
  });
  const rejected = await rejectProjectKnowledgeCandidate('prj/alpha', 'dlv/3');
  assert.equal(
    calls.at(-1).url,
    '/api/projects/prj%2Falpha/knowledge-candidates/dlv%2F3/reject',
  );
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.headers['Content-Type'], 'application/json');
  assert.equal(calls.at(-1).init.body, '{}');
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.current, false);
  assert.equal('entryId' in rejected, false);
  assert.equal(rejected.decidedAt, 1735690600);

  // (d) Structured error extraction, payload attachment, authoritative conflict extraction & classification
  const staleCandidateWire = {
    deliveryId: 'dlv_stale',
    taskId: 'ptk_1',
    taskTitle: 'Check setup',
    runId: 'run_1',
    promptSeq: 2,
    requirementId: 'req_1',
    requirementVersion: 1,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 7,
    sourceDigest: SAMPLE_DIGEST,
    acceptedAt: 1735689600,
    current: false,
    state: 'pending',
  };
  nextResponse = () => ({
    ok: false,
    status: 409,
    text: async () =>
      JSON.stringify({
        code: 'KNOWLEDGE_CANDIDATE_STALE',
        message: 'this delivery belongs to an earlier task requirement version',
        candidate: staleCandidateWire,
      }),
  });
  await assert.rejects(
    () => approveProjectKnowledgeCandidate('prj_1', 'dlv_stale', { title: 'T', body: 'B' }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'KNOWLEDGE_CANDIDATE_STALE');
      assert.deepEqual(err.payload, {
        code: 'KNOWLEDGE_CANDIDATE_STALE',
        message: 'this delivery belongs to an earlier task requirement version',
        candidate: staleCandidateWire,
      });
      assert.equal(classifyKnowledgeCandidateMutationError(err), 'stale');
      assert.equal(
        describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.en),
        projectKnowledgeCandidatesText.en.errors.KNOWLEDGE_CANDIDATE_STALE,
      );
      const authoritative = extractAuthoritativeCandidateFromConflictError(
        err,
        'dlv_stale',
        'stale',
      );
      assert.deepEqual(authoritative, staleCandidateWire);
      return true;
    },
  );

  const decidedCandidateWire = {
    deliveryId: 'dlv_decided',
    taskId: 'ptk_1',
    taskTitle: 'Check setup',
    runId: 'run_1',
    promptSeq: 2,
    requirementId: 'req_1',
    requirementVersion: 2,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 8,
    sourceDigest: SAMPLE_DIGEST,
    acceptedAt: 1735689600,
    current: true,
    state: 'approved',
    entryId: 'pkn_99',
    decidedAt: 1735690900,
  };
  nextResponse = () => ({
    ok: false,
    status: 409,
    text: async () =>
      JSON.stringify({
        code: 'KNOWLEDGE_CANDIDATE_DECIDED',
        message: 'this knowledge candidate already has a different decision',
        candidate: decidedCandidateWire,
      }),
  });
  await assert.rejects(
    () => rejectProjectKnowledgeCandidate('prj_1', 'dlv_decided'),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'KNOWLEDGE_CANDIDATE_DECIDED');
      assert.equal(classifyKnowledgeCandidateMutationError(err), 'decided');
      const authoritative = extractAuthoritativeCandidateFromConflictError(
        err,
        'dlv_decided',
        'decided',
      );
      assert.deepEqual(authoritative, decidedCandidateWire);
      return true;
    },
  );

  nextResponse = () => ({
    ok: false,
    status: 404,
    text: async () => '404 page not found\n',
  });
  await assert.rejects(
    () => listProjectKnowledgeCandidates('prj_1'),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.payload, undefined, 'plain-text 404 must leave ProjectWorkApiError.payload undefined');
      assert.equal(isProjectKnowledgeCandidatesUnsupportedError(err), true);
      assert.equal(
        describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.en),
        projectKnowledgeCandidatesText.en.unsupportedDescription,
      );
      assert.equal(
        describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.zh),
        projectKnowledgeCandidatesText.zh.unsupportedDescription,
      );
      return true;
    },
  );

  nextResponse = () => ({
    ok: false,
    status: 404,
    text: async () =>
      JSON.stringify({
        code: 'NOT_FOUND',
        message: 'project, requirement, task or machine was not found',
      }),
  });
  await assert.rejects(
    () => listProjectKnowledgeCandidates('prj_missing'),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.deepEqual(err.payload, {
        code: 'NOT_FOUND',
        message: 'project, requirement, task or machine was not found',
      });
      assert.equal(isProjectKnowledgeCandidatesUnsupportedError(err), false);
      assert.equal(
        describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.en),
        projectKnowledgeCandidatesText.en.errors.NOT_FOUND,
      );
      return true;
    },
  );

  // (e) Strict 200 list & mutation validation (proxy HTML, empty {}, malformed items, wrong ID/state, missing entryId)
  const assertInvalidCandidateResponse = (err) => {
    assert.ok(err instanceof ProjectWorkApiError);
    assert.equal(err.status, 502);
    assert.equal(err.code, INVALID_CANDIDATE_RESPONSE_CODE);
    assert.equal(classifyKnowledgeCandidateMutationError(err), 'uncertain');
    assert.equal(
      describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.en),
      projectKnowledgeCandidatesText.en.errors.INVALID_CANDIDATE_RESPONSE,
    );
    assert.equal(
      describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.zh),
      projectKnowledgeCandidatesText.zh.errors.INVALID_CANDIDATE_RESPONSE,
    );
    return true;
  };

  const validBaseWire = {
    deliveryId: 'dlv_valid',
    taskId: 'ptk_1',
    taskTitle: 'Valid task',
    runId: 'run_1',
    promptSeq: 1,
    requirementVersion: 0,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 2,
    sourceDigest: SAMPLE_DIGEST,
    acceptedAt: 1735689600,
    current: true,
    state: 'pending',
  };

  for (const badListBody of [
    '<!doctype html><html><body>Proxy Login</body></html>',
    '{}',
    JSON.stringify({ candidates: null, nextBeforeId: '' }),
    JSON.stringify({ candidates: [], nextBeforeId: 123 }),
    JSON.stringify({ candidates: [{ ...validBaseWire, current: 1 }], nextBeforeId: '' }),
    JSON.stringify({ candidates: [{ ...validBaseWire, acceptedAt: 0 }], nextBeforeId: '' }),
    JSON.stringify({
      candidates: [{ ...validBaseWire, state: 'approved', entryId: '   ' }],
      nextBeforeId: '',
    }),
    JSON.stringify({
      candidates: [validBaseWire, { ...validBaseWire }],
      nextBeforeId: '',
    }),
  ]) {
    nextResponse = () => ({ ok: true, status: 200, text: async () => badListBody });
    await assert.rejects(
      () => listProjectKnowledgeCandidates('prj_1'),
      assertInvalidCandidateResponse,
    );
  }

  for (const badApproveBody of [
    '<html><body>Gateway OK</body></html>',
    '{}',
    JSON.stringify({ candidate: null }),
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_other', state: 'approved', entryId: 'pkn_1' },
    }),
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_target', state: 'pending' },
    }),
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_target', state: 'rejected', decidedAt: 1735690000 },
    }),
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_target', state: 'approved' },
    }),
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_target', state: 'approved', entryId: '   ' },
    }),
  ]) {
    nextResponse = () => ({ ok: true, status: 200, text: async () => badApproveBody });
    await assert.rejects(
      () => approveProjectKnowledgeCandidate('prj_1', 'dlv_target', { title: 'T', body: 'B' }),
      assertInvalidCandidateResponse,
    );
  }

  for (const badRejectBody of [
    '<html><body>Gateway OK</body></html>',
    '{}',
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_other', state: 'rejected' },
    }),
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_target', state: 'pending' },
    }),
    JSON.stringify({
      candidate: { ...validBaseWire, deliveryId: 'dlv_target', state: 'approved', entryId: 'pkn_1' },
    }),
  ]) {
    nextResponse = () => ({ ok: true, status: 200, text: async () => badRejectBody });
    await assert.rejects(
      () => rejectProjectKnowledgeCandidate('prj_1', 'dlv_target'),
      assertInvalidCandidateResponse,
    );
  }
} finally {
  globalThis.fetch = originalFetch;
}

// 9b. Direct strict parser & authoritative conflict extraction edge cases
{
  const baseValid = {
    deliveryId: 'dlv_edge',
    taskId: 'ptk_edge',
    taskTitle: 'Edge checks',
    runId: 'run_edge',
    promptSeq: 0,
    requirementVersion: 0,
    gitHead: SAMPLE_SHA,
    evidenceSeq: 0,
    sourceDigest: '',
    acceptedAt: 1735689600,
    current: true,
    state: 'pending',
  };

  assert.equal(parseProjectKnowledgeCandidateStrict(baseValid).deliveryId, 'dlv_edge');
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict(new Date()),
    (err) => err instanceof ProjectWorkApiError && err.status === 502 && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict({ ...baseValid, deliveryId: '   ' }),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict({ ...baseValid, taskId: '' }),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict({ ...baseValid, promptSeq: -1 }),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict({ ...baseValid, requirementVersion: 1.5 }),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict({ ...baseValid, requirementId: null }),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict({ ...baseValid, decidedAt: -5 }),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateStrict({ ...baseValid, entryId: 123 }),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateListResponse([]),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );
  assert.throws(
    () => parseProjectKnowledgeCandidateMutationResponse({}, 'dlv_edge', 'approved'),
    (err) => err instanceof ProjectWorkApiError && err.code === INVALID_CANDIDATE_RESPONSE_CODE,
  );

  // Authoritative conflict extraction: valid Go 409 STALE/DECIDED, direct candidate, legacy missing, mismatch, contradictory
  const staleValid = { ...baseValid, current: false, state: 'pending' };
  const decidedApproved = {
    ...baseValid,
    state: 'approved',
    entryId: 'pkn_1',
    decidedAt: 1735690100,
  };
  const decidedRejected = {
    ...baseValid,
    current: false,
    state: 'rejected',
    decidedAt: 1735690200,
  };

  assert.deepEqual(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE', {
        code: 'KNOWLEDGE_CANDIDATE_STALE',
        candidate: staleValid,
      }),
      'dlv_edge',
      'stale',
    ),
    staleValid,
  );
  assert.deepEqual(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_CANDIDATE_DECIDED', {
        code: 'KNOWLEDGE_CANDIDATE_DECIDED',
        candidate: decidedApproved,
      }),
      'dlv_edge',
      'decided',
    ),
    decidedApproved,
  );
  assert.deepEqual(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_CANDIDATE_DECIDED', {
        code: 'KNOWLEDGE_CANDIDATE_DECIDED',
        candidate: decidedRejected,
      }),
      'dlv_edge',
      'decided',
    ),
    decidedRejected,
  );
  // Direct `.candidate` shape without `.payload`
  assert.deepEqual(
    extractAuthoritativeCandidateFromConflictError(
      { candidate: decidedRejected },
      'dlv_edge',
      'decided',
    ),
    decidedRejected,
  );
  // Legacy 409 without candidate
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE', {
        code: 'KNOWLEDGE_CANDIDATE_STALE',
      }),
      'dlv_edge',
      'stale',
    ),
    null,
  );
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE'),
      'dlv_edge',
      'stale',
    ),
    null,
  );
  // Mismatched deliveryId
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE', {
        candidate: { ...staleValid, deliveryId: 'dlv_other' },
      }),
      'dlv_edge',
      'stale',
    ),
    null,
  );
  // Contradictory: decided with state === 'pending'
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_CANDIDATE_DECIDED', {
        candidate: baseValid,
      }),
      'dlv_edge',
      'decided',
    ),
    null,
  );
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_CANDIDATE_DECIDED', {
        candidate: baseValid,
      }),
      'dlv_edge',
    ),
    null,
  );
  // Contradictory: stale with state === 'pending' && current === true
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE', {
        candidate: baseValid,
      }),
      'dlv_edge',
      'stale',
    ),
    null,
  );
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_CANDIDATE_STALE', {
        candidate: baseValid,
      }),
      'dlv_edge',
    ),
    null,
  );
  // Approved without entryId inside conflict error is invalid -> null
  assert.equal(
    extractAuthoritativeCandidateFromConflictError(
      new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_CANDIDATE_DECIDED', {
        candidate: { ...baseValid, state: 'approved' },
      }),
      'dlv_edge',
      'decided',
    ),
    null,
  );
}

// 9c. Pure state reconciliation (exact 50-item boundaries, open/dirty preservation, concurrent refresh + load-more, scope key & draft transitions)
{
  const makeCandidate = (num, overrides = {}) =>
    normalizeProjectKnowledgeCandidate({
      deliveryId: `dlv_${num}`,
      taskId: `ptk_${num}`,
      taskTitle: `Task ${num}`,
      runId: `run_${num}`,
      promptSeq: 1,
      requirementId: 'req_1',
      requirementVersion: 1,
      gitHead: SAMPLE_SHA,
      evidenceSeq: num,
      sourceDigest: SAMPLE_DIGEST,
      acceptedAt: 1735689600 + num,
      current: true,
      state: 'pending',
      ...overrides,
    });

  const makeRangeDesc = (high, low) => {
    const out = [];
    for (let n = high; n >= low; n -= 1) out.push(makeCandidate(n));
    return out;
  };

  // !preservePagination replaces completely
  {
    const prev = { candidates: makeRangeDesc(60, 11), nextBeforeId: 'dlv_11' };
    const incoming = { candidates: makeRangeDesc(61, 12), nextBeforeId: 'dlv_12' };
    const next = reconcileKnowledgeCandidatePage1(prev, incoming, { preservePagination: false });
    assert.equal(next.candidates.length, 50);
    assert.equal(next.candidates[0].deliveryId, 'dlv_61');
    assert.equal(next.candidates[49].deliveryId, 'dlv_12');
    assert.equal(next.nextBeforeId, 'dlv_12');
  }

  // Empty incoming with nextBeforeId === '' clears; non-empty nextBeforeId keeps prev
  {
    const prev = { candidates: makeRangeDesc(5, 1), nextBeforeId: '' };
    assert.deepEqual(
      reconcileKnowledgeCandidatePage1(
        prev,
        { candidates: [], nextBeforeId: '' },
        { preservePagination: true },
      ),
      { candidates: [], nextBeforeId: '' },
    );
    assert.deepEqual(
      reconcileKnowledgeCandidatePage1(
        prev,
        { candidates: [], nextBeforeId: 'dlv_keep' },
        { preservePagination: true },
      ),
      prev,
    );
  }

  // Exact 50-item boundary with prevCursor '' (50 total on server): 0, 1, 5, and 55 new items
  {
    const prev50EmptyCursor = { candidates: makeRangeDesc(50, 1), nextBeforeId: '' };

    // 0 new items (with in-place state update on dlv_50)
    const incoming0 = {
      candidates: [
        makeCandidate(50, { state: 'approved', entryId: 'pkn_50', decidedAt: 1735699999 }),
        ...makeRangeDesc(49, 1),
      ],
      nextBeforeId: '',
    };
    const res0 = reconcileKnowledgeCandidatePage1(prev50EmptyCursor, incoming0, {
      preservePagination: true,
    });
    assert.equal(res0.candidates.length, 50);
    assert.equal(res0.candidates[0].state, 'approved');
    assert.equal(res0.candidates[0].entryId, 'pkn_50');
    assert.equal(res0.nextBeforeId, '');

    // 1 new item (51 total on server): page 1 returns dlv_51..dlv_2 with nextBeforeId 'dlv_2'
    const incoming1 = { candidates: makeRangeDesc(51, 2), nextBeforeId: 'dlv_2' };
    const res1 = reconcileKnowledgeCandidatePage1(prev50EmptyCursor, incoming1, {
      preservePagination: true,
    });
    assert.equal(res1.candidates.length, 51);
    assert.equal(res1.candidates[0].deliveryId, 'dlv_51');
    assert.equal(res1.candidates[50].deliveryId, 'dlv_1');
    assert.equal(res1.nextBeforeId, '', '50 total + 1 new must keep prev empty cursor');

    // 5 new items (55 total on server): page 1 returns dlv_55..dlv_6 with nextBeforeId 'dlv_6'
    const incoming5 = { candidates: makeRangeDesc(55, 6), nextBeforeId: 'dlv_6' };
    const res5 = reconcileKnowledgeCandidatePage1(prev50EmptyCursor, incoming5, {
      preservePagination: true,
    });
    assert.equal(res5.candidates.length, 55);
    assert.equal(res5.candidates[0].deliveryId, 'dlv_55');
    assert.equal(res5.candidates[54].deliveryId, 'dlv_1');
    assert.equal(res5.nextBeforeId, '', '50 total + 5 new must keep prev empty cursor');

    // 55 new items (105 total on server, NO overlap): page 1 returns dlv_105..dlv_56, nextBeforeId 'dlv_56'
    const incoming55 = { candidates: makeRangeDesc(105, 56), nextBeforeId: 'dlv_56' };
    const res55NoPreserve = reconcileKnowledgeCandidatePage1(prev50EmptyCursor, incoming55, {
      preservePagination: true,
    });
    assert.equal(res55NoPreserve.candidates.length, 50);
    assert.equal(res55NoPreserve.candidates[0].deliveryId, 'dlv_105');
    assert.equal(res55NoPreserve.candidates[49].deliveryId, 'dlv_56');
    assert.equal(res55NoPreserve.nextBeforeId, 'dlv_56');

    // With preservedDeliveryIds (open/dirty editor or pending uncertain action)
    const res55Preserved = reconcileKnowledgeCandidatePage1(prev50EmptyCursor, incoming55, {
      preservePagination: true,
      preservedDeliveryIds: new Set(['dlv_40', 'dlv_2']),
    });
    assert.equal(res55Preserved.candidates.length, 52);
    assert.equal(res55Preserved.candidates[0].deliveryId, 'dlv_105');
    assert.equal(res55Preserved.candidates[49].deliveryId, 'dlv_56');
    assert.equal(res55Preserved.candidates[50].deliveryId, 'dlv_40');
    assert.equal(res55Preserved.candidates[51].deliveryId, 'dlv_2');
    assert.equal(
      res55Preserved.nextBeforeId,
      'dlv_56',
      'no-overlap refresh must set nextBeforeId to incoming.nextBeforeId so Load more fetches the gap',
    );
  }

  // Exact 50-item boundary with prevCursor 'dlv_11' (60 total on server, 50 loaded): 0, 1, 5, 55 new items
  {
    const prev50Cursor11 = { candidates: makeRangeDesc(60, 11), nextBeforeId: 'dlv_11' };

    const res0 = reconcileKnowledgeCandidatePage1(
      prev50Cursor11,
      { candidates: makeRangeDesc(60, 11), nextBeforeId: 'dlv_11' },
      { preservePagination: true },
    );
    assert.equal(res0.candidates.length, 50);
    assert.equal(res0.nextBeforeId, 'dlv_11');

    const res1 = reconcileKnowledgeCandidatePage1(
      prev50Cursor11,
      { candidates: makeRangeDesc(61, 12), nextBeforeId: 'dlv_12' },
      { preservePagination: true },
    );
    assert.equal(res1.candidates.length, 51);
    assert.equal(res1.candidates[0].deliveryId, 'dlv_61');
    assert.equal(res1.candidates[50].deliveryId, 'dlv_11');
    assert.equal(res1.nextBeforeId, 'dlv_11', '60 total with 50 loaded + 1 new must keep dlv_11 cursor');

    const res5 = reconcileKnowledgeCandidatePage1(
      prev50Cursor11,
      { candidates: makeRangeDesc(65, 16), nextBeforeId: 'dlv_16' },
      { preservePagination: true },
    );
    assert.equal(res5.candidates.length, 55);
    assert.equal(res5.candidates[0].deliveryId, 'dlv_65');
    assert.equal(res5.candidates[54].deliveryId, 'dlv_11');
    assert.equal(res5.nextBeforeId, 'dlv_11', '60 total with 50 loaded + 5 new must keep dlv_11 cursor');

    const res55 = reconcileKnowledgeCandidatePage1(
      prev50Cursor11,
      { candidates: makeRangeDesc(115, 66), nextBeforeId: 'dlv_66' },
      { preservePagination: true, preservedDeliveryIds: new Set(['dlv_15']) },
    );
    assert.equal(res55.candidates.length, 51);
    assert.equal(res55.candidates[50].deliveryId, 'dlv_15');
    assert.equal(res55.nextBeforeId, 'dlv_66');
  }

  // Concurrent refresh + load-more in BOTH orders converge to the exact same state
  {
    const initial = { candidates: makeRangeDesc(100, 51), nextBeforeId: 'dlv_51' };
    const page2 = { candidates: makeRangeDesc(50, 1), nextBeforeId: '' };
    const page1Refresh = {
      candidates: [
        makeCandidate(101),
        makeCandidate(100, { state: 'rejected', decidedAt: 1735699100 }),
        ...makeRangeDesc(99, 52),
      ],
      nextBeforeId: 'dlv_52',
    };

    // Order A: Load more finishes first, then Page 1 refresh finishes
    const afterLoadMoreFirst = reconcileKnowledgeCandidateLoadMore(initial, page2);
    assert.equal(afterLoadMoreFirst.candidates.length, 100);
    assert.equal(afterLoadMoreFirst.nextBeforeId, '');
    const orderA = reconcileKnowledgeCandidatePage1(afterLoadMoreFirst, page1Refresh, {
      preservePagination: true,
    });

    // Order B: Page 1 refresh finishes first, then in-flight Load more finishes
    const afterRefreshFirst = reconcileKnowledgeCandidatePage1(initial, page1Refresh, {
      preservePagination: true,
    });
    assert.equal(afterRefreshFirst.candidates.length, 51);
    assert.equal(afterRefreshFirst.nextBeforeId, 'dlv_51');
    const orderB = reconcileKnowledgeCandidateLoadMore(afterRefreshFirst, page2);

    assert.deepEqual(orderA, orderB);
    assert.equal(orderA.candidates.length, 101);
    assert.equal(orderA.candidates[0].deliveryId, 'dlv_101');
    assert.equal(orderA.candidates[1].deliveryId, 'dlv_100');
    assert.equal(orderA.candidates[1].state, 'rejected');
    assert.equal(orderA.candidates[100].deliveryId, 'dlv_1');
    assert.equal(orderA.nextBeforeId, '');
  }

  // applyAuthoritativeKnowledgeCandidate updates page-2+ items in place and prepends absent items
  {
    const loaded100 = makeRangeDesc(100, 1);
    const updatedPage2 = makeCandidate(12, {
      state: 'approved',
      entryId: 'pkn_12',
      decidedAt: 1735699200,
    });
    const replaced = applyAuthoritativeKnowledgeCandidate(loaded100, updatedPage2);
    assert.equal(replaced.length, 100);
    assert.equal(replaced[88].deliveryId, 'dlv_12');
    assert.equal(replaced[88].state, 'approved');
    assert.equal(replaced[88].entryId, 'pkn_12');

    const unseen = makeCandidate(105, { state: 'rejected', decidedAt: 1735699300 });
    const prepended = applyAuthoritativeKnowledgeCandidate(loaded100, unseen);
    assert.equal(prepended.length, 101);
    assert.equal(prepended[0].deliveryId, 'dlv_105');
  }

  // candidateScopeKey
  {
    assert.equal(candidateScopeKey('usr_1', 'prj_1'), candidateScopeKey(' usr_1 ', ' prj_1 '));
    assert.notEqual(candidateScopeKey('usr_1', 'prj_1'), candidateScopeKey('usr_2', 'prj_1'));
    assert.notEqual(candidateScopeKey('usr_1', 'prj_1'), candidateScopeKey('usr_1', 'prj_2'));
    assert.notEqual(candidateScopeKey('a::b', 'c'), candidateScopeKey('a', 'b::c'));
  }

  // shouldPreserveDirtyStaleDraft & pruneDraftOnCandidateTransition
  {
    const c = makeCandidate(1);
    const pristine = createKnowledgeCandidateDraft(c, 'en');
    const dirty = updateKnowledgeCandidateDraft(pristine, { body: 'Owner edited text' });

    assert.equal(shouldPreserveDirtyStaleDraft(dirty, 'pending_stale'), true);
    assert.equal(shouldPreserveDirtyStaleDraft(pristine, 'pending_stale'), false);
    assert.equal(shouldPreserveDirtyStaleDraft(dirty, 'pending_current'), false);
    assert.equal(shouldPreserveDirtyStaleDraft(dirty, 'approved'), false);
    assert.equal(shouldPreserveDirtyStaleDraft(dirty, 'rejected'), false);
    assert.equal(shouldPreserveDirtyStaleDraft(null, 'pending_stale'), false);
    assert.equal(shouldPreserveDirtyStaleDraft(undefined, 'pending_stale'), false);

    const drafts = { dlv_1: pristine, dlv_2: dirty };
    // Missing deliveryId returns same reference
    assert.equal(pruneDraftOnCandidateTransition(drafts, 'dlv_missing', 'approved'), drafts);
    // Transition to pending (e.g., became stale): drops pristine, preserves dirty
    const prunedPristinePending = pruneDraftOnCandidateTransition(drafts, 'dlv_1', 'pending');
    assert.equal('dlv_1' in prunedPristinePending, false);
    assert.equal(prunedPristinePending.dlv_2, dirty);
    const keptDirtyPending = pruneDraftOnCandidateTransition(drafts, 'dlv_2', 'pending');
    assert.equal(keptDirtyPending, drafts);
    // Transition to approved or rejected: deletes even dirty drafts
    const prunedDirtyApproved = pruneDraftOnCandidateTransition(drafts, 'dlv_2', 'approved');
    assert.equal('dlv_2' in prunedDirtyApproved, false);
    assert.equal(prunedDirtyApproved.dlv_1, pristine);
    const prunedDirtyRejected = pruneDraftOnCandidateTransition(drafts, 'dlv_2', 'rejected');
    assert.equal('dlv_2' in prunedDirtyRejected, false);
    assert.equal(prunedDirtyRejected.dlv_1, pristine);
  }
}

// 10. Complete EN/ZH i18n parity, zero "Agent"/"Agents" terminology guard, and exhaustive describers
{
  const collectLeaves = (obj, prefix = '') => {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object') {
        Object.assign(out, collectLeaves(v, path));
      } else {
        out[path] = v;
      }
    }
    return out;
  };

  const enLeaves = collectLeaves(projectKnowledgeCandidatesText.en);
  const zhLeaves = collectLeaves(projectKnowledgeCandidatesText.zh);
  assert.deepEqual(
    Object.keys(enLeaves).sort(),
    Object.keys(zhLeaves).sort(),
    'en and zh i18n keys must match verbatim',
  );

  for (const [lang, leaves] of [
    ['en', enLeaves],
    ['zh', zhLeaves],
  ]) {
    for (const [key, value] of Object.entries(leaves)) {
      assert.equal(typeof value, 'string', `${lang}.${key} must be string`);
      assert.ok(value.trim().length > 0, `${lang}.${key} must be non-empty`);
      assert.equal(
        /\bagents?\b/i.test(value),
        false,
        `${lang}.${key} must NEVER contain "Agent"/"Agents": ${value}`,
      );
    }
  }

  // Distinct domain copy checks (proposal vs approved vs rejected vs stale)
  assert.ok(
    projectKnowledgeCandidatesText.en.proposalBannerTitle
      .toLowerCase()
      .includes('not yet approved project knowledge'),
  );
  assert.ok(projectKnowledgeCandidatesText.zh.proposalBannerTitle.includes('尚未批准'));
  assert.ok(
    projectKnowledgeCandidatesText.en.approvedBannerDescription.toLowerCase().includes('withdrawal'),
  );
  assert.ok(projectKnowledgeCandidatesText.zh.approvedBannerDescription.includes('撤回'));
  assert.ok(
    projectKnowledgeCandidatesText.en.rejectedBannerDescription
      .toLowerCase()
      .includes('no project knowledge'),
  );
  assert.ok(projectKnowledgeCandidatesText.zh.rejectedBannerDescription.includes('未创建'));

  const requiredErrorCodes = [
    'BAD_KNOWLEDGE',
    'KNOWLEDGE_CANDIDATE_STALE',
    'KNOWLEDGE_CANDIDATE_DECIDED',
    'PROJECT_ARCHIVED',
    'NOT_FOUND',
    'BAD_CURSOR',
    'BAD_REQUEST',
    'INVALID_CANDIDATE_RESPONSE',
    'STORE_ERROR',
    'UNAUTHORIZED',
    'NETWORK_ERROR',
    'UNKNOWN_ERROR',
  ];

  const requiredValidationCodes = [
    'KNOWLEDGE_TITLE_REQUIRED',
    'KNOWLEDGE_TITLE_TOO_LONG',
    'KNOWLEDGE_BODY_REQUIRED',
    'KNOWLEDGE_BODY_TOO_LONG',
  ];

  for (const lang of ['en', 'zh']) {
    const copy = projectKnowledgeCandidatesText[lang];

    for (const state of PROJECT_KNOWLEDGE_CANDIDATE_STATES) {
      assert.equal(describeKnowledgeCandidateState(state, copy), copy.states[state]);
    }
    assert.equal(describeKnowledgeCandidateState('custom_state', copy), 'custom_state');

    for (const bucket of PROJECT_KNOWLEDGE_CANDIDATE_BUCKETS) {
      assert.equal(describeKnowledgeCandidateBucket(bucket, copy), copy.buckets[bucket]);
    }
    assert.equal(describeKnowledgeCandidateBucket('custom_bucket', copy), 'custom_bucket');

    for (const code of requiredErrorCodes) {
      const err = new ProjectWorkApiError('raw backend message', 409, code);
      assert.equal(
        describeProjectKnowledgeCandidateError(err, copy),
        copy.errors[code],
        `missing ${lang} error mapping for ${code}`,
      );
    }

    assert.equal(
      describeProjectKnowledgeCandidateError(
        new ProjectWorkApiError('nope', 401, 'INVALID_TOKEN'),
        copy,
      ),
      copy.errors.UNAUTHORIZED,
    );
    assert.equal(
      describeProjectKnowledgeCandidateError(new ProjectWorkApiError('HTTP 405', 405), copy),
      copy.unsupportedDescription,
    );
    assert.equal(
      describeProjectKnowledgeCandidateError(new ProjectWorkApiError('HTTP 501', 501), copy),
      copy.unsupportedDescription,
    );
    assert.equal(
      describeProjectKnowledgeCandidateError(new ProjectWorkApiError('boom', 503), copy),
      copy.errors.STORE_ERROR,
    );
    assert.equal(
      describeProjectKnowledgeCandidateError(new TypeError('Failed to fetch'), copy),
      copy.errors.NETWORK_ERROR,
    );
    assert.equal(
      describeProjectKnowledgeCandidateError(new Error('Custom error'), copy),
      'Custom error',
    );
    assert.equal(describeProjectKnowledgeCandidateError(null, copy), copy.errors.UNKNOWN_ERROR);

    for (const validationCode of requiredValidationCodes) {
      assert.equal(
        describeProjectKnowledgeCandidateValidation(validationCode, copy),
        copy.validation[validationCode],
      );
    }
    assert.equal(describeProjectKnowledgeCandidateValidation(null, copy), null);
    assert.equal(describeProjectKnowledgeCandidateValidation('UNKNOWN_VAL', copy), 'UNKNOWN_VAL');
  }
}

console.log(
  'Project Knowledge Candidates protocol, validation, proposal template, draft safety, persistence, i18n, and API contract checks passed.',
);
