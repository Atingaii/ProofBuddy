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
const projectKnowledgeCandidatesCode = compile('./src/app/lib/projectKnowledgeCandidates.ts')
  .replace(/['"]\.\/projectWork['"]/g, JSON.stringify(projectWorkUrl))
  .replace(/['"]\.\/projectTaskExecution['"]/g, JSON.stringify(projectTaskExecutionUrl));
const projectKnowledgeCandidatesUrl = dataURL(projectKnowledgeCandidatesCode);
const projectKnowledgeCandidatesI18nCode = compile(
  './src/app/lib/projectKnowledgeCandidatesI18n.ts',
).replace(/['"]\.\/projectKnowledgeCandidates['"]/g, JSON.stringify(projectKnowledgeCandidatesUrl));

const kc = await import(projectKnowledgeCandidatesUrl);
const i18n = await import(dataURL(projectKnowledgeCandidatesI18nCode));

const {
  KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES,
  KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES,
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_MAX_ENTRIES,
  PROJECT_KNOWLEDGE_CANDIDATE_STATES,
  PROJECT_KNOWLEDGE_CANDIDATE_BUCKETS,
  ProjectWorkApiError,
  formatWorkTimestamp,
  orchestrationRunPath,
  utf8ByteLength,
  normalizeProjectKnowledgeCandidate,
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

// 1. Constants & re-exports
assert.equal(KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES, 480);
assert.equal(KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES, 32768);
assert.equal(
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
  'codexBridge.projectKnowledgeCandidatePending.v1:',
);
assert.equal(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_MAX_ENTRIES, 64);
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

  // (d) Structured error extraction & classification (409 stale, 409 decided, older-Hub 404 vs JSON 404)
  nextResponse = () => ({
    ok: false,
    status: 409,
    text: async () =>
      JSON.stringify({
        code: 'KNOWLEDGE_CANDIDATE_STALE',
        message: 'this delivery belongs to an earlier task requirement version',
      }),
  });
  await assert.rejects(
    () => approveProjectKnowledgeCandidate('prj_1', 'dlv_stale', { title: 'T', body: 'B' }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'KNOWLEDGE_CANDIDATE_STALE');
      assert.equal(classifyKnowledgeCandidateMutationError(err), 'stale');
      assert.equal(
        describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.en),
        projectKnowledgeCandidatesText.en.errors.KNOWLEDGE_CANDIDATE_STALE,
      );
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
      assert.equal(isProjectKnowledgeCandidatesUnsupportedError(err), false);
      assert.equal(
        describeProjectKnowledgeCandidateError(err, projectKnowledgeCandidatesText.en),
        projectKnowledgeCandidatesText.en.errors.NOT_FOUND,
      );
      return true;
    },
  );
} finally {
  globalThis.fetch = originalFetch;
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
