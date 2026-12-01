import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const compile = (file) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

const dataURL = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

// Compile and wire modules in dependency order via TypeScript transpileModule.
const projectWorkCompiled = compile('./src/app/lib/projectWork.ts');
assert.equal(
  /\bfrom\s+['"]\./.test(projectWorkCompiled),
  false,
  'projectWork.ts must not emit runtime relative imports',
);
const actionInboxCompiled = compile('./src/app/lib/actionInbox.ts');
assert.equal(
  /\bfrom\s+['"]\./.test(actionInboxCompiled),
  false,
  'actionInbox.ts must not emit runtime relative imports',
);
const actionInboxI18nCompiled = compile('./src/app/lib/actionInboxI18n.ts');
assert.equal(
  /\bfrom\s+['"]\./.test(actionInboxI18nCompiled),
  false,
  'actionInboxI18n.ts must not emit runtime relative imports',
);

const projectWorkUrl = dataURL(projectWorkCompiled);
const knowledgeReviewCode = compile('./src/app/lib/knowledgeReview.ts').replace(
  /['"]\.\/projectWork['"]/g,
  JSON.stringify(projectWorkUrl),
);
const knowledgeReviewUrl = dataURL(knowledgeReviewCode);
const knowledgeReviewI18nCode = compile('./src/app/lib/knowledgeReviewI18n.ts').replace(
  /['"]\.\/knowledgeReview['"]/g,
  JSON.stringify(knowledgeReviewUrl),
);

const projectWork = await import(projectWorkUrl);
const kr = await import(knowledgeReviewUrl);
const krI18n = await import(dataURL(knowledgeReviewI18nCode));
const actionInbox = await import(dataURL(actionInboxCompiled));
const actionInboxI18n = await import(dataURL(actionInboxI18nCompiled));

const { ProjectWorkApiError } = projectWork;
assert.equal(kr.ProjectWorkApiError, ProjectWorkApiError);

// Helper to assert strict 502 INVALID_KNOWLEDGE_REVIEW_RESPONSE errors.
function assertInvalidResponse(fn, label) {
  assert.throws(
    fn,
    (err) => {
      assert.ok(
        err instanceof ProjectWorkApiError,
        `${label}: expected ProjectWorkApiError, got ${err?.constructor?.name}`,
      );
      assert.equal(err.status, 502, `${label}: expected status 502, got ${err.status}`);
      assert.equal(
        err.code,
        'INVALID_KNOWLEDGE_REVIEW_RESPONSE',
        `${label}: expected code INVALID_KNOWLEDGE_REVIEW_RESPONSE, got ${err.code}`,
      );
      return true;
    },
    `${label}: expected parser to throw`,
  );
}

async function assertInvalidResponseAsync(promise, label) {
  await assert.rejects(promise, (err) => {
    assert.ok(
      err instanceof ProjectWorkApiError,
      `${label}: expected ProjectWorkApiError, got ${err?.constructor?.name}`,
    );
    assert.equal(err.status, 502, `${label}: expected status 502, got ${err.status}`);
    assert.equal(
      err.code,
      'INVALID_KNOWLEDGE_REVIEW_RESPONSE',
      `${label}: expected code INVALID_KNOWLEDGE_REVIEW_RESPONSE, got ${err.code}`,
    );
    return true;
  });
}

// ---------------------------------------------------------------------------
// 1. Constants & feature flag gate (hasScheduledKnowledgeReviewFeature)
// ---------------------------------------------------------------------------
assert.equal(kr.SCHEDULED_KNOWLEDGE_REVIEW_FEATURE, 'scheduled-knowledge-review');
assert.equal(kr.KNOWLEDGE_REVIEW_INTERVAL_MIN_SECONDS, 86400);
assert.equal(kr.KNOWLEDGE_REVIEW_INTERVAL_MAX_SECONDS, 2592000);
assert.equal(kr.KNOWLEDGE_REVIEW_INTERVAL_DEFAULT_SECONDS, 604800);
assert.equal(kr.KNOWLEDGE_REVIEW_TITLE_MAX_BYTES, 480);
assert.equal(kr.KNOWLEDGE_REVIEW_BODY_MAX_BYTES, 32768);
assert.equal(kr.INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE, 'INVALID_KNOWLEDGE_REVIEW_RESPONSE');

assert.equal(kr.hasScheduledKnowledgeReviewFeature(['scheduled-knowledge-review']), true);
assert.equal(kr.hasScheduledKnowledgeReviewFeature(['other-flag', 'scheduled-knowledge-review']), true);
assert.equal(kr.hasScheduledKnowledgeReviewFeature(['  SCHEDULED-KNOWLEDGE-REVIEW  ']), true);
assert.equal(kr.hasScheduledKnowledgeReviewFeature([]), false);
assert.equal(kr.hasScheduledKnowledgeReviewFeature(undefined), false);
assert.equal(kr.hasScheduledKnowledgeReviewFeature(null), false);
assert.equal(kr.hasScheduledKnowledgeReviewFeature(['project-work', 'scheduled-knowledge-review-beta']), false);
assert.equal(kr.hasScheduledKnowledgeReviewFeature(['', '   ']), false);
assert.equal(kr.hasScheduledKnowledgeReviewFeature([null, 123, {}]), false);

// ---------------------------------------------------------------------------
// 2. Strict response envelope parsers for ALL 7 endpoints
// ---------------------------------------------------------------------------

// Base valid fixtures
const validPolicyDisabled = {
  enabled: false,
  revision: 1,
  intervalSeconds: 604800,
  nextAt: 0,
};
const validPolicyEnabled = {
  enabled: true,
  revision: 2,
  intervalSeconds: 90000, // non-day-aligned valid interval
  nextAt: 1765000000,
};

const validSweepScanning = {
  id: 'swp_scan_1',
  policyRevision: 2,
  scheduledAt: 1764900000,
  startedAt: 1764900005,
  finishedAt: 0,
  scanned: 12,
  created: 2,
  state: 'scanning',
};
const validSweepCompleted = {
  id: 'swp_done_2',
  policyRevision: 2,
  scheduledAt: 1764800000,
  startedAt: 1764800002,
  finishedAt: 1764800050,
  scanned: 30,
  created: 4,
  state: 'completed',
};
const validSweepCanceled = {
  id: 'swp_cancel_3',
  policyRevision: 1,
  scheduledAt: 1764700000,
  startedAt: 1764700001,
  finishedAt: 1764700010,
  scanned: 5,
  created: 0,
  state: 'canceled',
};

const validProposalPendingCurrent = {
  id: 'prp_1',
  projectId: 'prj_alpha',
  projectName: 'Alpha Proof',
  entryId: 'knw_1',
  entryTitle: 'Monotonicity lemma',
  baseVersion: 2,
  requirementId: 'req_1',
  sourceVersion: 1,
  targetVersion: 3,
  sweepId: 'swp_done_2',
  createdAt: 1764800030,
  current: true,
  state: 'pending',
  decidedAt: 0,
  appliedVersion: 0,
};
const validProposalPendingStale = {
  ...validProposalPendingCurrent,
  id: 'prp_2',
  current: false,
};
const validProposalApproved = {
  ...validProposalPendingCurrent,
  id: 'prp_3',
  current: false,
  state: 'approved',
  decidedAt: 1764850000,
  appliedVersion: 3,
};
const validProposalRejected = {
  ...validProposalPendingCurrent,
  id: 'prp_4',
  current: false,
  state: 'rejected',
  decidedAt: 1764860000,
  appliedVersion: 0,
};
const validProposalRejectedCurrent = {
  ...validProposalPendingCurrent,
  id: 'prp_5',
  current: true,
  state: 'rejected',
  decidedAt: 1764860050,
  appliedVersion: 0,
};

const validDetailsEnvelope = {
  proposal: validProposalPendingCurrent,
  knowledge: {
    entryId: 'knw_1',
    version: 2,
    title: 'Monotonicity lemma',
    body: 'For all n >= 1, f(n) <= f(n + 1).',
    sourceRequirementId: 'req_1',
    sourceVersion: 1,
    sourceStale: true,
    withdrawn: false,
    createdAt: 1764000000,
    approvedAt: 1764000100,
  },
  sourceSpecification: 'Requirement v1 specification text.',
  targetSpecification: 'Requirement v3 updated specification text.',
};

// 2a. Policy parser (GET /policy & PUT /policy)
assert.deepEqual(
  kr.parseKnowledgeReviewPolicyResponse({ policy: validPolicyDisabled }),
  validPolicyDisabled,
);
assert.deepEqual(
  kr.parseKnowledgeReviewPolicyResponse({ policy: validPolicyEnabled }),
  validPolicyEnabled,
);
assert.deepEqual(
  kr.parseKnowledgeReviewPolicyResponse({
    policy: { enabled: true, revision: 1, intervalSeconds: 86400, nextAt: 1765000000 },
  }),
  { enabled: true, revision: 1, intervalSeconds: 86400, nextAt: 1765000000 },
);
assert.deepEqual(
  kr.parseKnowledgeReviewPolicyResponse({
    policy: { enabled: true, revision: 1, intervalSeconds: 2592000, nextAt: 1765000000 },
  }),
  { enabled: true, revision: 1, intervalSeconds: 2592000, nextAt: 1765000000 },
);

for (const [label, bad] of [
  ['empty object', {}],
  ['null', null],
  ['undefined', undefined],
  ['array', []],
  ['HTML string', '<!doctype html><html><body>502</body></html>'],
  ['number', 42],
  ['policy null', { policy: null }],
  ['policy array', { policy: [] }],
  ['enabled non-boolean', { policy: { ...validPolicyDisabled, enabled: 'false' } }],
  ['revision zero', { policy: { ...validPolicyDisabled, revision: 0 } }],
  ['revision float', { policy: { ...validPolicyDisabled, revision: 1.5 } }],
  ['revision negative', { policy: { ...validPolicyDisabled, revision: -1 } }],
  ['interval below min', { policy: { ...validPolicyDisabled, intervalSeconds: 86399 } }],
  ['interval above max', { policy: { ...validPolicyDisabled, intervalSeconds: 2592001 } }],
  ['interval string', { policy: { ...validPolicyDisabled, intervalSeconds: '86400' } }],
  ['interval float', { policy: { ...validPolicyDisabled, intervalSeconds: 86400.5 } }],
  ['nextAt negative', { policy: { ...validPolicyEnabled, nextAt: -1 } }],
  ['nextAt string', { policy: { ...validPolicyEnabled, nextAt: '1765000000' } }],
  ['disabled policy with nextAt > 0', { policy: { ...validPolicyDisabled, nextAt: 1765000000 } }],
  ['enabled policy with nextAt === 0', { policy: { ...validPolicyEnabled, nextAt: 0 } }],
]) {
  assertInvalidResponse(() => kr.parseKnowledgeReviewPolicyResponse(bad), `policy:${label}`);
}

assert.deepEqual(
  kr.parseKnowledgeReviewDecisionResponse(
    { proposal: validProposalRejectedCurrent },
    'prj_alpha',
    'prp_5',
    'rejected',
  ),
  validProposalRejectedCurrent,
);
assert.equal(kr.classifyKnowledgeReviewProposalBucket(validProposalRejectedCurrent), 'rejected');

// 2b. Sweep list parser (GET /sweeps)
assert.deepEqual(
  kr.parseKnowledgeReviewSweepListResponse({ sweeps: [], nextBeforeId: '' }),
  { sweeps: [], nextBeforeId: '' },
);
assert.deepEqual(
  kr.parseKnowledgeReviewSweepListResponse({
    sweeps: [validSweepScanning, validSweepCompleted, validSweepCanceled],
    nextBeforeId: '  swp_cancel_3  ',
  }),
  {
    sweeps: [validSweepScanning, validSweepCompleted, validSweepCanceled],
    nextBeforeId: 'swp_cancel_3',
  },
);

for (const [label, bad] of [
  ['empty object', {}],
  ['array', []],
  ['HTML string', '<html>nope</html>'],
  ['sweeps non-array', { sweeps: {}, nextBeforeId: '' }],
  ['missing nextBeforeId', { sweeps: [] }],
  ['nextBeforeId non-string', { sweeps: [], nextBeforeId: null }],
  ['non-empty nextBeforeId on empty page', { sweeps: [], nextBeforeId: 'swp_1' }],
  ['duplicate sweep IDs', { sweeps: [validSweepCompleted, { ...validSweepCompleted }], nextBeforeId: '' }],
  ['sweep blank id', { sweeps: [{ ...validSweepCompleted, id: '   ' }], nextBeforeId: '' }],
  ['sweep policyRevision 0', { sweeps: [{ ...validSweepCompleted, policyRevision: 0 }], nextBeforeId: '' }],
  ['sweep scheduledAt 0', { sweeps: [{ ...validSweepCompleted, scheduledAt: 0 }], nextBeforeId: '' }],
  ['sweep startedAt 0', { sweeps: [{ ...validSweepCompleted, startedAt: 0 }], nextBeforeId: '' }],
  ['sweep scanned negative', { sweeps: [{ ...validSweepCompleted, scanned: -1 }], nextBeforeId: '' }],
  ['sweep created negative', { sweeps: [{ ...validSweepCompleted, created: -1 }], nextBeforeId: '' }],
  ['sweep invalid state', { sweeps: [{ ...validSweepCompleted, state: 'failed' }], nextBeforeId: '' }],
  ['scanning with finishedAt > 0', { sweeps: [{ ...validSweepScanning, finishedAt: 1764900099 }], nextBeforeId: '' }],
  ['completed with finishedAt === 0', { sweeps: [{ ...validSweepCompleted, finishedAt: 0 }], nextBeforeId: '' }],
  ['canceled with finishedAt === 0', { sweeps: [{ ...validSweepCanceled, finishedAt: 0 }], nextBeforeId: '' }],
]) {
  assertInvalidResponse(() => kr.parseKnowledgeReviewSweepListResponse(bad), `sweeps:${label}`);
}

// 2c. Proposal list parser (GET /proposals)
assert.deepEqual(
  kr.parseKnowledgeReviewProposalListResponse({ proposals: [], nextBeforeId: '' }, 'prj_alpha'),
  { proposals: [], nextBeforeId: '' },
);
assert.deepEqual(
  kr.parseKnowledgeReviewProposalListResponse(
    {
      proposals: [
        validProposalPendingCurrent,
        validProposalPendingStale,
        validProposalApproved,
        validProposalRejected,
      ],
      nextBeforeId: 'prp_4',
    },
    'prj_alpha',
  ),
  {
    proposals: [
      validProposalPendingCurrent,
      validProposalPendingStale,
      validProposalApproved,
      validProposalRejected,
    ],
    nextBeforeId: 'prp_4',
  },
);

for (const [label, bad, expectedProjectId] of [
  ['empty object', {}, 'prj_alpha'],
  ['array', [], 'prj_alpha'],
  ['HTML string', '<html>err</html>', 'prj_alpha'],
  ['proposals non-array', { proposals: null, nextBeforeId: '' }, 'prj_alpha'],
  ['nextBeforeId non-string', { proposals: [], nextBeforeId: 123 }, 'prj_alpha'],
  ['non-empty nextBeforeId on empty page', { proposals: [], nextBeforeId: 'prp_1' }, 'prj_alpha'],
  [
    'duplicate proposal IDs',
    { proposals: [validProposalPendingCurrent, { ...validProposalPendingCurrent }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'projectId ownership mismatch',
    { proposals: [{ ...validProposalPendingCurrent, projectId: 'prj_foreign' }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'targetVersion <= sourceVersion',
    { proposals: [{ ...validProposalPendingCurrent, sourceVersion: 3, targetVersion: 3 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'baseVersion 0',
    { proposals: [{ ...validProposalPendingCurrent, baseVersion: 0 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'pending with decidedAt > 0',
    { proposals: [{ ...validProposalPendingCurrent, decidedAt: 1764850000 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'pending with appliedVersion > 0',
    { proposals: [{ ...validProposalPendingCurrent, appliedVersion: 3 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'approved with decidedAt === 0',
    { proposals: [{ ...validProposalApproved, decidedAt: 0 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'approved with appliedVersion === baseVersion',
    { proposals: [{ ...validProposalApproved, appliedVersion: validProposalApproved.baseVersion }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'approved with appliedVersion < baseVersion',
    { proposals: [{ ...validProposalApproved, appliedVersion: 1 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'rejected with decidedAt === 0',
    { proposals: [{ ...validProposalRejected, decidedAt: 0 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'rejected with appliedVersion > 0',
    { proposals: [{ ...validProposalRejected, appliedVersion: 3 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'missing sweepId',
    { proposals: [{ ...validProposalPendingCurrent, sweepId: '' }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'current non-boolean',
    { proposals: [{ ...validProposalPendingCurrent, current: 1 }], nextBeforeId: '' },
    'prj_alpha',
  ],
  [
    'unknown state',
    { proposals: [{ ...validProposalPendingCurrent, state: 'expired' }], nextBeforeId: '' },
    'prj_alpha',
  ],
]) {
  assertInvalidResponse(
    () => kr.parseKnowledgeReviewProposalListResponse(bad, expectedProjectId),
    `proposals:${label}`,
  );
}

// 2d. Proposal details parser (GET /proposals/{id})
assert.deepEqual(
  kr.parseKnowledgeReviewDetailsResponse(validDetailsEnvelope, 'prj_alpha', 'prp_1'),
  validDetailsEnvelope,
);
// Optional knowledge provenance fields omitted must parse cleanly.
const minimalDetails = {
  proposal: validProposalPendingCurrent,
  knowledge: {
    entryId: 'knw_1',
    version: 2,
    title: 'Monotonicity lemma',
    body: 'Original body.',
    withdrawn: false,
    createdAt: 1764000000,
  },
  sourceSpecification: '',
  targetSpecification: 'Updated spec',
};
assert.deepEqual(
  kr.parseKnowledgeReviewDetailsResponse(minimalDetails, 'prj_alpha', 'prp_1'),
  minimalDetails,
);

for (const [label, bad] of [
  ['empty object', {}],
  ['array', []],
  ['HTML string', '<html>bad</html>'],
  ['missing knowledge', { ...validDetailsEnvelope, knowledge: null }],
  ['projectId mismatch', { ...validDetailsEnvelope, proposal: { ...validProposalPendingCurrent, projectId: 'prj_other' } }],
  ['proposalId mismatch', { ...validDetailsEnvelope, proposal: { ...validProposalPendingCurrent, id: 'prp_other' } }],
  ['knowledge.entryId mismatch', { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, entryId: 'knw_other' } }],
  ['knowledge.version mismatch', { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, version: 99 } }],
  [
    'knowledge.sourceRequirementId mismatch',
    { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, sourceRequirementId: 'req_other' } },
  ],
  [
    'knowledge.sourceVersion mismatch',
    { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, sourceVersion: 2 } },
  ],
  [
    'knowledge.sourceVersion negative',
    { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, sourceVersion: -1 } },
  ],
  [
    'knowledge.sourceStale non-boolean',
    { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, sourceStale: 'yes' } },
  ],
  [
    'knowledge.approvedAt negative',
    { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, approvedAt: -5 } },
  ],
  [
    'knowledge.withdrawn non-boolean',
    { ...validDetailsEnvelope, knowledge: { ...validDetailsEnvelope.knowledge, withdrawn: 0 } },
  ],
  ['sourceSpecification non-string', { ...validDetailsEnvelope, sourceSpecification: null }],
  ['targetSpecification non-string', { ...validDetailsEnvelope, targetSpecification: 42 }],
]) {
  assertInvalidResponse(
    () => kr.parseKnowledgeReviewDetailsResponse(bad, 'prj_alpha', 'prp_1'),
    `details:${label}`,
  );
}

// 2e. Decision response parser (POST /approve & POST /reject)
assert.deepEqual(
  kr.parseKnowledgeReviewDecisionResponse(
    { proposal: validProposalApproved },
    'prj_alpha',
    'prp_3',
    'approved',
  ),
  validProposalApproved,
);
assert.deepEqual(
  kr.parseKnowledgeReviewDecisionResponse(
    { proposal: validProposalRejected },
    'prj_alpha',
    'prp_4',
    'rejected',
  ),
  validProposalRejected,
);

for (const [label, bad, projectId, proposalId, expectedState] of [
  ['empty object', {}, 'prj_alpha', 'prp_3', 'approved'],
  ['array', [], 'prj_alpha', 'prp_3', 'approved'],
  ['HTML string', '<html>err</html>', 'prj_alpha', 'prp_3', 'approved'],
  ['approve returned pending', { proposal: { ...validProposalPendingCurrent, id: 'prp_3' } }, 'prj_alpha', 'prp_3', 'approved'],
  ['approve returned rejected', { proposal: { ...validProposalRejected, id: 'prp_3' } }, 'prj_alpha', 'prp_3', 'approved'],
  ['reject returned approved', { proposal: { ...validProposalApproved, id: 'prp_4' } }, 'prj_alpha', 'prp_4', 'rejected'],
  ['approve projectId mismatch', { proposal: validProposalApproved }, 'prj_other', 'prp_3', 'approved'],
  ['approve proposalId mismatch', { proposal: validProposalApproved }, 'prj_alpha', 'prp_other', 'approved'],
  [
    'approve appliedVersion <= baseVersion',
    { proposal: { ...validProposalApproved, appliedVersion: 2 } },
    'prj_alpha',
    'prp_3',
    'approved',
  ],
  [
    'reject appliedVersion > 0',
    { proposal: { ...validProposalRejected, appliedVersion: 3 } },
    'prj_alpha',
    'prp_4',
    'rejected',
  ],
]) {
  assertInvalidResponse(
    () => kr.parseKnowledgeReviewDecisionResponse(bad, projectId, proposalId, expectedState),
    `decision:${label}`,
  );
}

// ---------------------------------------------------------------------------
// 3. Strict payload builders (DisallowUnknownFields)
// ---------------------------------------------------------------------------
{
  const policyPayload = kr.buildUpdateKnowledgeReviewPolicyPayload({
    enabled: true,
    expectedRevision: 3,
    intervalSeconds: 90000,
    extraField: 'must-be-stripped',
    projectId: 'prj_alpha',
  });
  assert.deepEqual(Object.keys(policyPayload).sort(), ['enabled', 'expectedRevision', 'intervalSeconds']);
  assert.deepEqual(policyPayload, {
    enabled: true,
    expectedRevision: 3,
    intervalSeconds: 90000,
  });

  const approvePayload = kr.buildApproveKnowledgeReviewPayload({
    title: '  Updated Lemma Title  ',
    body: '\n  Confirmed body text\n  ',
    proposalId: 'prp_1',
    baseVersion: 2,
  });
  assert.deepEqual(Object.keys(approvePayload).sort(), ['body', 'title']);
  assert.deepEqual(approvePayload, {
    title: 'Updated Lemma Title',
    body: 'Confirmed body text',
  });

  const rejectPayload = kr.buildRejectKnowledgeReviewPayload();
  assert.deepEqual(Object.keys(rejectPayload), []);
  assert.deepEqual(rejectPayload, {});
}

// ---------------------------------------------------------------------------
// 4. Validators (policy interval/revision & approval title/body UTF-8 bytes)
// ---------------------------------------------------------------------------
{
  // Policy validator
  assert.equal(
    kr.validateUpdateKnowledgeReviewPolicyInput({ enabled: false, expectedRevision: 1, intervalSeconds: 86400 }),
    null,
  );
  assert.equal(
    kr.validateUpdateKnowledgeReviewPolicyInput({ enabled: true, expectedRevision: 5, intervalSeconds: 90000 }),
    null,
  );
  assert.equal(
    kr.validateUpdateKnowledgeReviewPolicyInput({ enabled: true, expectedRevision: 5, intervalSeconds: 2592000 }),
    null,
  );
  assert.equal(
    kr.validateUpdateKnowledgeReviewPolicyInput({ enabled: 'yes', expectedRevision: 1, intervalSeconds: 86400 }),
    'KNOWLEDGE_REVIEW_ENABLED_INVALID',
  );
  assert.equal(
    kr.validateUpdateKnowledgeReviewPolicyInput(null),
    'KNOWLEDGE_REVIEW_ENABLED_INVALID',
  );
  for (const badRev of [0, -1, 1.5, Number.NaN, '1']) {
    assert.equal(
      kr.validateUpdateKnowledgeReviewPolicyInput({ enabled: true, expectedRevision: badRev, intervalSeconds: 86400 }),
      'KNOWLEDGE_REVIEW_EXPECTED_REVISION_INVALID',
      `expectedRevision ${String(badRev)} must fail`,
    );
  }
  for (const badInterval of [Number.NaN, Number.POSITIVE_INFINITY, 86400.5, '86400']) {
    assert.equal(
      kr.validateUpdateKnowledgeReviewPolicyInput({ enabled: true, expectedRevision: 1, intervalSeconds: badInterval }),
      'KNOWLEDGE_REVIEW_INTERVAL_INVALID',
      `intervalSeconds ${String(badInterval)} must fail invalid`,
    );
  }
  for (const outOfRange of [0, -86400, 86399, 2592001]) {
    assert.equal(
      kr.validateUpdateKnowledgeReviewPolicyInput({ enabled: true, expectedRevision: 1, intervalSeconds: outOfRange }),
      'KNOWLEDGE_REVIEW_INTERVAL_OUT_OF_RANGE',
      `intervalSeconds ${outOfRange} must fail out of range`,
    );
  }

  // Approval validator: non-empty trimmed + UTF-8 byte limits (ASCII, 3-byte CJK, 4-byte emoji)
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: '   ', body: 'Valid body' }),
    'KNOWLEDGE_REVIEW_TITLE_REQUIRED',
  );
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: 'Valid title', body: ' \n\t ' }),
    'KNOWLEDGE_REVIEW_BODY_REQUIRED',
  );

  // Title exact 480 bytes ASCII & 481 bytes ASCII
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: 'a'.repeat(480), body: 'ok' }),
    null,
  );
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: `  ${'a'.repeat(480)}  `, body: 'ok' }),
    null,
    'trimming should happen before title byte length check',
  );
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: 'a'.repeat(481), body: 'ok' }),
    'KNOWLEDGE_REVIEW_TITLE_TOO_LONG',
  );

  // Multi-byte CJK (3 UTF-8 bytes per char): 160 chars = 480 bytes (pass), 161 chars = 483 bytes (fail)
  const cjk480 = '知'.repeat(160);
  assert.equal(kr.utf8ByteLength(cjk480), 480);
  assert.equal(kr.validateApproveKnowledgeReviewInput({ title: cjk480, body: 'ok' }), null);
  const cjk483 = '知'.repeat(161);
  assert.equal(kr.utf8ByteLength(cjk483), 483);
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: cjk483, body: 'ok' }),
    'KNOWLEDGE_REVIEW_TITLE_TOO_LONG',
  );

  // 4-byte emoji: 120 chars = 480 bytes (pass), 121 chars = 484 bytes (fail)
  const emoji480 = '🔬'.repeat(120);
  assert.equal(kr.utf8ByteLength(emoji480), 480);
  assert.equal(kr.validateApproveKnowledgeReviewInput({ title: emoji480, body: 'ok' }), null);
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: `${emoji480}🔬`, body: 'ok' }),
    'KNOWLEDGE_REVIEW_TITLE_TOO_LONG',
  );

  // Body exact 32768 bytes & 32769 bytes (ASCII + CJK)
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: 'ok', body: 'b'.repeat(32768) }),
    null,
  );
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: 'ok', body: 'b'.repeat(32769) }),
    'KNOWLEDGE_REVIEW_BODY_TOO_LONG',
  );
  const cjkBody32768 = `${'识'.repeat(10922)}ab`;
  assert.equal(kr.utf8ByteLength(cjkBody32768), 32768);
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: 'ok', body: cjkBody32768 }),
    null,
  );
  assert.equal(
    kr.validateApproveKnowledgeReviewInput({ title: 'ok', body: `${cjkBody32768}c` }),
    'KNOWLEDGE_REVIEW_BODY_TOO_LONG',
  );
}

// ---------------------------------------------------------------------------
// 5. Error classification (policy & decision)
// ---------------------------------------------------------------------------
{
  // Unsupported vs NOT_FOUND distinction
  for (const status of [404, 405, 501]) {
    const bareErr = new ProjectWorkApiError(`HTTP ${status}`, status);
    assert.equal(kr.isKnowledgeReviewUnsupportedError(bareErr), true);
    assert.equal(kr.classifyKnowledgeReviewPolicyError(bareErr), 'unsupported');
    assert.equal(kr.classifyKnowledgeReviewDecisionError(bareErr), 'unsupported');
  }
  const structuredNotFound = new ProjectWorkApiError('not found', 404, 'NOT_FOUND');
  assert.equal(kr.isKnowledgeReviewUnsupportedError(structuredNotFound), false);
  assert.equal(kr.classifyKnowledgeReviewPolicyError(structuredNotFound), 'not_found');
  assert.equal(kr.classifyKnowledgeReviewDecisionError(structuredNotFound), 'not_found');

  assert.equal(
    kr.isKnowledgeReviewUnsupportedError(new ProjectWorkApiError('method not allowed', 405, 'METHOD_NOT_ALLOWED')),
    false,
  );
  assert.equal(
    kr.isKnowledgeReviewUnsupportedError(new ProjectWorkApiError('not implemented', 501, 'NOT_IMPLEMENTED')),
    false,
  );

  // Policy-specific & shared conflict/archived codes
  assert.equal(
    kr.classifyKnowledgeReviewPolicyError(
      new ProjectWorkApiError('policy changed', 409, 'KNOWLEDGE_REVIEW_POLICY_CHANGED'),
    ),
    'conflict',
  );
  assert.equal(
    kr.classifyKnowledgeReviewPolicyError(
      new ProjectWorkApiError('archived', 409, 'PROJECT_ARCHIVED'),
    ),
    'archived',
  );

  // Decision-specific & shared conflict/archived codes
  assert.equal(
    kr.classifyKnowledgeReviewDecisionError(
      new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_REVIEW_STALE'),
    ),
    'stale',
  );
  assert.equal(
    kr.classifyKnowledgeReviewDecisionError(
      new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_REVIEW_DECIDED'),
    ),
    'decided',
  );
  assert.equal(
    kr.classifyKnowledgeReviewDecisionError(
      new ProjectWorkApiError('archived', 409, 'PROJECT_ARCHIVED'),
    ),
    'archived',
  );

  // Uncertain transport/transient errors (0 / 408 / 429 / 5xx / TypeError)
  const uncertainErrors = [
    new ProjectWorkApiError('network', 0),
    new ProjectWorkApiError('timeout', 408),
    new ProjectWorkApiError('rate limit', 429),
    new ProjectWorkApiError('internal', 500, 'STORE_ERROR'),
    new ProjectWorkApiError('bad gateway', 502),
    new ProjectWorkApiError('unavailable', 503),
    new TypeError('Failed to fetch'),
  ];
  for (const err of uncertainErrors) {
    assert.equal(kr.classifyKnowledgeReviewPolicyError(err), 'uncertain', `policy uncertain: ${err.message}`);
    assert.equal(kr.classifyKnowledgeReviewDecisionError(err), 'uncertain', `decision uncertain: ${err.message}`);
  }

  // Definite 4xx rejections
  const rejectedErrors = [
    new ProjectWorkApiError('bad policy', 400, 'BAD_KNOWLEDGE_REVIEW_POLICY'),
    new ProjectWorkApiError('bad knowledge', 400, 'BAD_KNOWLEDGE'),
    new ProjectWorkApiError('bad req', 400, 'BAD_REQUEST'),
    new ProjectWorkApiError('unauthorized', 401, 'UNAUTHORIZED'),
    new ProjectWorkApiError('forbidden', 403),
    new ProjectWorkApiError('unprocessable', 422),
  ];
  for (const err of rejectedErrors) {
    assert.equal(kr.classifyKnowledgeReviewPolicyError(err), 'rejected', `policy rejected: ${err.message}`);
    assert.equal(kr.classifyKnowledgeReviewDecisionError(err), 'rejected', `decision rejected: ${err.message}`);
  }

  // Localized error descriptions
  for (const lang of ['en', 'zh']) {
    const copy = krI18n.knowledgeReviewText[lang];
    assert.equal(
      krI18n.describeKnowledgeReviewPolicyError(new ProjectWorkApiError('HTTP 404', 404), copy),
      copy.unsupportedDescription,
    );
    assert.equal(
      krI18n.describeKnowledgeReviewPolicyError(structuredNotFound, copy),
      copy.errors.NOT_FOUND,
    );
    assert.equal(
      krI18n.describeKnowledgeReviewPolicyError(
        new ProjectWorkApiError('changed', 409, 'KNOWLEDGE_REVIEW_POLICY_CHANGED'),
        copy,
      ),
      copy.errors.KNOWLEDGE_REVIEW_POLICY_CHANGED,
    );
    assert.equal(
      krI18n.describeKnowledgeReviewDecisionError(
        new ProjectWorkApiError('stale', 409, 'KNOWLEDGE_REVIEW_STALE'),
        copy,
      ),
      copy.errors.KNOWLEDGE_REVIEW_STALE,
    );
    assert.equal(
      krI18n.describeKnowledgeReviewDecisionError(
        new ProjectWorkApiError('decided', 409, 'KNOWLEDGE_REVIEW_DECIDED'),
        copy,
      ),
      copy.errors.KNOWLEDGE_REVIEW_DECIDED,
    );
    assert.equal(
      krI18n.describeKnowledgeReviewDecisionError(
        new TypeError('Failed to fetch'),
        copy,
      ),
      copy.errors.NETWORK_ERROR,
    );
  }
}

// ---------------------------------------------------------------------------
// 6. Mocked fetch API calls for ALL 7 endpoints
// ---------------------------------------------------------------------------
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  let nextResponse = null;

  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    assert.ok(nextResponse, `unexpected fetch to ${url}`);
    const spec = nextResponse;
    nextResponse = null;
    return {
      ok: spec.status >= 200 && spec.status < 300,
      status: spec.status,
      async text() {
        return typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body);
      },
    };
  };

  try {
    const projectId = 'prj/alpha 1';
    const encodedProject = encodeURIComponent(projectId);
    const proposalId = 'prp/1#a';
    const encodedProposal = encodeURIComponent(proposalId);
    const ac = new AbortController();

    // Endpoint 1: GET /api/projects/{id}/knowledge-review/policy
    nextResponse = { status: 200, body: { policy: validPolicyDisabled } };
    const gotPolicy = await kr.getKnowledgeReviewPolicy(`  ${projectId}  `, ac.signal);
    assert.deepEqual(gotPolicy, validPolicyDisabled);
    assert.equal(calls.at(-1).url, `/api/projects/${encodedProject}/knowledge-review/policy`);
    assert.equal(calls.at(-1).init.method, 'GET');
    assert.equal(calls.at(-1).init.credentials, 'include');
    assert.equal(calls.at(-1).init.signal, ac.signal);
    assert.equal(calls.at(-1).init.body, undefined);

    // Endpoint 2: PUT /api/projects/{id}/knowledge-review/policy
    nextResponse = { status: 200, body: { policy: validPolicyEnabled } };
    const updatedPolicy = await kr.updateKnowledgeReviewPolicy(
      projectId,
      { enabled: true, expectedRevision: 1, intervalSeconds: 90000, unexpected: 'drop-me' },
      ac.signal,
    );
    assert.deepEqual(updatedPolicy, validPolicyEnabled);
    assert.equal(calls.at(-1).url, `/api/projects/${encodedProject}/knowledge-review/policy`);
    assert.equal(calls.at(-1).init.method, 'PUT');
    assert.equal(calls.at(-1).init.credentials, 'include');
    const putBody = JSON.parse(calls.at(-1).init.body);
    assert.deepEqual(Object.keys(putBody).sort(), ['enabled', 'expectedRevision', 'intervalSeconds']);
    assert.deepEqual(putBody, { enabled: true, expectedRevision: 1, intervalSeconds: 90000 });

    // Endpoint 3: GET /api/projects/{id}/knowledge-review/sweeps (page 1 + cursor page 2)
    nextResponse = { status: 200, body: { sweeps: [validSweepScanning], nextBeforeId: 'swp_scan_1' } };
    const sweepsPage1 = await kr.listKnowledgeReviewSweeps(projectId);
    assert.equal(sweepsPage1.sweeps.length, 1);
    assert.equal(sweepsPage1.nextBeforeId, 'swp_scan_1');
    assert.equal(calls.at(-1).url, `/api/projects/${encodedProject}/knowledge-review/sweeps`);
    assert.equal(calls.at(-1).init.method, 'GET');
    assert.equal(calls.at(-1).init.credentials, 'include');

    nextResponse = { status: 200, body: { sweeps: [validSweepCompleted], nextBeforeId: '' } };
    const sweepsPage2 = await kr.listKnowledgeReviewSweeps(projectId, '  swp_scan_1  ');
    assert.equal(sweepsPage2.sweeps.length, 1);
    assert.equal(
      calls.at(-1).url,
      `/api/projects/${encodedProject}/knowledge-review/sweeps?beforeId=swp_scan_1`,
    );

    // Endpoint 4: GET /api/projects/{id}/knowledge-review/proposals (page 1 + cursor page 2)
    const encodedProposalItem = { ...validProposalPendingCurrent, projectId, id: proposalId };
    nextResponse = { status: 200, body: { proposals: [encodedProposalItem], nextBeforeId: proposalId } };
    const proposalsPage1 = await kr.listKnowledgeReviewProposals(projectId);
    assert.equal(proposalsPage1.proposals.length, 1);
    assert.equal(calls.at(-1).url, `/api/projects/${encodedProject}/knowledge-review/proposals`);
    assert.equal(calls.at(-1).init.method, 'GET');
    assert.equal(calls.at(-1).init.credentials, 'include');

    nextResponse = { status: 200, body: { proposals: [], nextBeforeId: '' } };
    await kr.listKnowledgeReviewProposals(projectId, proposalId);
    assert.equal(
      calls.at(-1).url,
      `/api/projects/${encodedProject}/knowledge-review/proposals?beforeId=${encodeURIComponent(proposalId)}`,
    );

    // Endpoint 5: GET /api/projects/{id}/knowledge-review/proposals/{proposalId}
    const encodedDetails = {
      ...validDetailsEnvelope,
      proposal: encodedProposalItem,
    };
    nextResponse = { status: 200, body: encodedDetails };
    const details = await kr.getKnowledgeReviewDetails(projectId, proposalId, ac.signal);
    assert.deepEqual(details, encodedDetails);
    assert.equal(
      calls.at(-1).url,
      `/api/projects/${encodedProject}/knowledge-review/proposals/${encodedProposal}`,
    );
    assert.equal(calls.at(-1).init.method, 'GET');
    assert.equal(calls.at(-1).init.credentials, 'include');

    // Endpoint 6: POST /api/projects/{id}/knowledge-review/proposals/{proposalId}/approve
    const approvedItem = {
      ...encodedProposalItem,
      current: false,
      state: 'approved',
      decidedAt: 1764900100,
      appliedVersion: 3,
    };
    nextResponse = { status: 200, body: { proposal: approvedItem } };
    const approved = await kr.approveKnowledgeReviewProposal(
      projectId,
      proposalId,
      { title: '  Confirmed Lemma  ', body: '  Confirmed Body  ', bogus: true },
      ac.signal,
    );
    assert.deepEqual(approved, approvedItem);
    assert.equal(
      calls.at(-1).url,
      `/api/projects/${encodedProject}/knowledge-review/proposals/${encodedProposal}/approve`,
    );
    assert.equal(calls.at(-1).init.method, 'POST');
    assert.equal(calls.at(-1).init.credentials, 'include');
    const approveBody = JSON.parse(calls.at(-1).init.body);
    assert.deepEqual(Object.keys(approveBody).sort(), ['body', 'title']);
    assert.deepEqual(approveBody, { title: 'Confirmed Lemma', body: 'Confirmed Body' });

    // Endpoint 7: POST /api/projects/{id}/knowledge-review/proposals/{proposalId}/reject
    const rejectedItem = {
      ...encodedProposalItem,
      current: false,
      state: 'rejected',
      decidedAt: 1764900200,
      appliedVersion: 0,
    };
    nextResponse = { status: 200, body: { proposal: rejectedItem } };
    const rejected = await kr.rejectKnowledgeReviewProposal(projectId, proposalId, ac.signal);
    assert.deepEqual(rejected, rejectedItem);
    assert.equal(
      calls.at(-1).url,
      `/api/projects/${encodedProject}/knowledge-review/proposals/${encodedProposal}/reject`,
    );
    assert.equal(calls.at(-1).init.method, 'POST');
    assert.equal(calls.at(-1).init.credentials, 'include');
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), {});

    // Strict response parsing on live fetch responses: HTML 200 & foreign projectId both throw 502
    nextResponse = { status: 200, body: '<!doctype html><html>login</html>' };
    await assertInvalidResponseAsync(kr.getKnowledgeReviewPolicy(projectId), 'fetch HTML policy');

    nextResponse = {
      status: 200,
      body: {
        ...validDetailsEnvelope,
        proposal: { ...encodedProposalItem, projectId: 'prj_foreign' },
      },
    };
    await assertInvalidResponseAsync(
      kr.getKnowledgeReviewDetails(projectId, proposalId),
      'fetch foreign details',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ---------------------------------------------------------------------------
// 7. Pure helpers + Action Inbox integration
// ---------------------------------------------------------------------------
{
  // Scope key account / project / proposal isolation
  const k1 = kr.knowledgeReviewScopeKey(' usr_a ', ' prj_1 ');
  const k2 = kr.knowledgeReviewScopeKey('usr_b', 'prj_1');
  const k3 = kr.knowledgeReviewScopeKey('usr_a', 'prj_2');
  const kp1 = kr.knowledgeReviewScopeKey('usr_a', 'prj_1', 'prp_1');
  const kp2 = kr.knowledgeReviewScopeKey('usr_b', 'prj_1', 'prp_1');
  const kp3 = kr.knowledgeReviewScopeKey('usr_a', 'prj_1', 'prp_2');
  assert.equal(k1, 'usr_a::prj_1');
  assert.equal(kp1, 'usr_a::prj_1::prp_1');
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, kp1);
  assert.notEqual(kp1, kp2);
  assert.notEqual(kp1, kp3);

  // mergePaginatedById
  const p1 = [
    { id: 'a', val: 1 },
    { id: 'b', val: 2 },
  ];
  const p2 = [
    { id: 'b', val: 20 },
    { id: 'c', val: 3 },
  ];
  const merged = kr.mergePaginatedById(p1, p2);
  assert.deepEqual(merged, [
    { id: 'a', val: 1 },
    { id: 'b', val: 20 },
    { id: 'c', val: 3 },
  ]);
  assert.deepEqual(p1, [
    { id: 'a', val: 1 },
    { id: 'b', val: 2 },
  ], 'mergePaginatedById must not mutate existing array');
  assert.deepEqual(kr.mergePaginatedById(p1, []), p1);

  // classifyKnowledgeReviewProposalBucket
  assert.equal(kr.classifyKnowledgeReviewProposalBucket(validProposalPendingCurrent), 'pending_current');
  assert.equal(kr.classifyKnowledgeReviewProposalBucket(validProposalPendingStale), 'pending_stale');
  assert.equal(kr.classifyKnowledgeReviewProposalBucket(validProposalApproved), 'approved');
  assert.equal(kr.classifyKnowledgeReviewProposalBucket(validProposalRejected), 'rejected');

  // Draft lifecycle & payload match
  const draft0 = kr.createKnowledgeReviewDraft(validDetailsEnvelope);
  assert.equal(draft0.title, validDetailsEnvelope.knowledge.title);
  assert.equal(draft0.body, validDetailsEnvelope.knowledge.body);
  assert.equal(draft0.dirty, false);
  assert.equal(kr.isKnowledgeReviewDraftDirty(draft0), false);
  assert.equal(kr.isKnowledgeReviewDraftDirty(null), false);

  const draft1 = kr.updateKnowledgeReviewDraft(draft0, { title: 'Edited Title' });
  assert.equal(draft1.dirty, true);
  assert.equal(kr.isKnowledgeReviewDraftDirty(draft1), true);
  assert.equal(
    kr.isKnowledgeReviewDraftMatchingPayload(draft1, {
      title: 'Edited Title',
      body: draft0.body,
    }),
    true,
  );
  assert.equal(
    kr.isKnowledgeReviewDraftMatchingPayload(
      { title: '  Edited Title  ', body: ` ${draft0.body} ` },
      { title: 'Edited Title', body: draft0.body },
    ),
    true,
  );
  assert.equal(
    kr.isKnowledgeReviewDraftMatchingPayload(draft1, {
      title: 'Different Title',
      body: draft0.body,
    }),
    false,
  );
  const draftReverted = kr.updateKnowledgeReviewDraft(draft1, { title: draft0.baseTitle });
  assert.equal(draftReverted.dirty, false);
  assert.equal(kr.isKnowledgeReviewDraftDirty(draftReverted), false);

  // UTC timestamp & interval formatting
  assert.equal(kr.formatKnowledgeReviewTimestampUtc(0, 'en'), '');
  assert.equal(kr.formatKnowledgeReviewTimestampUtc(-5, 'zh'), '');
  assert.equal(kr.formatKnowledgeReviewTimestampUtc(Number.NaN, 'en'), '');
  // 2025-12-01 00:00 UTC -> 1764547200
  assert.equal(kr.formatKnowledgeReviewTimestampUtc(1764547200, 'en'), '2025-12-01 00:00 UTC');
  assert.equal(kr.formatKnowledgeReviewTimestampUtc(1764547200, 'zh'), '2025-12-01 00:00 UTC');
  assert.equal(kr.formatKnowledgeReviewTimestampUtc(1764547200 + 3660, 'en'), '2025-12-01 01:01 UTC');

  // Whole-day intervals
  assert.equal(kr.formatKnowledgeReviewInterval(86400, 'en'), '1 day (86400 UTC seconds)');
  assert.equal(kr.formatKnowledgeReviewInterval(86400, 'zh'), '1 天（86400 UTC 秒）');
  assert.equal(kr.formatKnowledgeReviewInterval(604800, 'en'), '7 days (604800 UTC seconds)');
  assert.equal(kr.formatKnowledgeReviewInterval(604800, 'zh'), '7 天（604800 UTC 秒）');
  assert.equal(kr.formatKnowledgeReviewInterval(2592000, 'en'), '30 days (2592000 UTC seconds)');
  assert.equal(kr.formatKnowledgeReviewInterval(2592000, 'zh'), '30 天（2592000 UTC 秒）');

  // Non-day-aligned intervals
  assert.equal(kr.formatKnowledgeReviewInterval(90000, 'en'), '1 day 1 hour (90000 UTC seconds)');
  assert.equal(kr.formatKnowledgeReviewInterval(90000, 'zh'), '1 天 1 小时（90000 UTC 秒）');
  assert.equal(
    kr.formatKnowledgeReviewInterval(90061, 'en'),
    '1 day 1 hour 1 minute 1 second (90061 UTC seconds)',
  );
  assert.equal(
    kr.formatKnowledgeReviewInterval(90061, 'zh'),
    '1 天 1 小时 1 分钟 1 秒（90061 UTC 秒）',
  );
  assert.equal(kr.formatKnowledgeReviewInterval(45, 'en'), '45 UTC seconds');
  assert.equal(kr.formatKnowledgeReviewInterval(45, 'zh'), '45 UTC 秒');
  assert.equal(kr.formatKnowledgeReviewInterval(0, 'en'), '');
  assert.equal(kr.formatKnowledgeReviewInterval(86400.5, 'en'), '');

  // Action Inbox integration: priority ordering, rollout toggle, unavailable handling
  const snap = actionInbox.normalizeActionInboxSnapshot({
    interactions: [
      {
        id: 'run_1',
        agentId: 'agt_1',
        title: 'Proof run',
        approvals: [{ requestId: 'apr_1', kind: 'command' }],
        questions: [
          { requestId: 'q_nonblock', blocking: false, cli: 'codex', questions: [{ id: '1', question: 'Optional?' }], revision: 1 },
          { requestId: 'q_block', blocking: true, cli: 'claude', questions: [{ id: '1', question: 'Blocking?' }], revision: 1 },
        ],
      },
    ],
    deliveries: [
      { projectId: 'prj_alpha', taskId: 'tsk_1', deliveryId: 'del_1', runId: 'run_1', title: 'Delivery', requirementVersion: 1, gitHead: 'abcdef12' },
    ],
    scheduleIssues: [
      { projectId: 'prj_alpha', projectName: 'Alpha', taskId: 'tsk_1', taskTitle: 'Task', scheduleId: 'sch_1', occurrenceId: 'occ_def', requirementVersion: 1, state: 'deferred', reason: 'AGENT_OFFLINE' },
      { projectId: 'prj_alpha', projectName: 'Alpha', taskId: 'tsk_1', taskTitle: 'Task', scheduleId: 'sch_1', occurrenceId: 'occ_blk', requirementVersion: 1, state: 'blocked', reason: 'PROJECT_TASK_REVISION_CHANGED' },
    ],
    knowledgeReviews: [
      validProposalPendingCurrent,
      validProposalPendingStale, // non-current filtered out
      validProposalApproved, // non-pending filtered out
    ],
  });
  assert.equal(snap.knowledgeReviews.length, 1);
  assert.equal(snap.knowledgeReviewsUnavailable, false);

  const fullItems = actionInbox.buildActionInboxItems(snap, { includeKnowledgeReviews: true });
  assert.deepEqual(
    fullItems.map((item) => item.priority),
    [1, 2, 3, 4, 5, 6, 7],
    'knowledge reviews (priority 7) must rank strictly after all existing tiers (1..6)',
  );
  assert.equal(fullItems.at(-1).kind, 'knowledge_review');
  assert.equal(actionInbox.filterActionInboxItems(fullItems, 'knowledge_reviews').length, 1);
  assert.equal(actionInbox.summarizeActionInbox(snap, fullItems).knowledgeReviews, 1);

  const gatedOffItems = actionInbox.buildActionInboxItems(snap, { includeKnowledgeReviews: false });
  assert.deepEqual(
    gatedOffItems.map((item) => item.priority),
    [1, 2, 3, 4, 5, 6],
    'includeKnowledgeReviews: false must exclude knowledge reviews completely',
  );
  assert.equal(actionInbox.summarizeActionInbox(snap, gatedOffItems).knowledgeReviews, 0);

  // Malformed or duplicate knowledgeReviews rows flip knowledgeReviewsUnavailable -> true
  const malformedInbox = actionInbox.normalizeActionInboxSnapshot({
    knowledgeReviews: [{ id: 'broken' }],
  });
  assert.equal(malformedInbox.knowledgeReviews.length, 0);
  assert.equal(malformedInbox.knowledgeReviewsUnavailable, true);

  const duplicateInbox = actionInbox.normalizeActionInboxSnapshot({
    knowledgeReviews: [validProposalPendingCurrent, { ...validProposalPendingCurrent }],
  });
  assert.equal(duplicateInbox.knowledgeReviews.length, 1);
  assert.equal(duplicateInbox.knowledgeReviewsUnavailable, true);
}

// ---------------------------------------------------------------------------
// 8. Complete EN/ZH i18n parity, placeholder parity, brand & terminology hygiene
// ---------------------------------------------------------------------------
function collectLeaves(obj, prefix = '') {
  const out = {};
  for (const [key, val] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      Object.assign(out, collectLeaves(val, full));
    } else {
      out[full] = val;
    }
  }
  return out;
}

const extractPlaceholders = (text) =>
  Array.from(text.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]).sort();

for (const [moduleName, enObj, zhObj] of [
  ['knowledgeReviewI18n', krI18n.knowledgeReviewText.en, krI18n.knowledgeReviewText.zh],
  ['actionInboxI18n', actionInboxI18n.actionInboxText.en, actionInboxI18n.actionInboxText.zh],
]) {
  const enLeaves = collectLeaves(enObj);
  const zhLeaves = collectLeaves(zhObj);
  assert.deepEqual(
    Object.keys(enLeaves).sort(),
    Object.keys(zhLeaves).sort(),
    `${moduleName}: en and zh keys must have exact 1:1 parity`,
  );
  for (const key of Object.keys(enLeaves)) {
    const enVal = enLeaves[key];
    const zhVal = zhLeaves[key];
    assert.equal(typeof enVal, 'string', `${moduleName}.en.${key} must be string`);
    assert.equal(typeof zhVal, 'string', `${moduleName}.zh.${key} must be string`);
    assert.ok(enVal.trim().length > 0, `${moduleName}.en.${key} must be non-empty`);
    assert.ok(zhVal.trim().length > 0, `${moduleName}.zh.${key} must be non-empty`);
    assert.deepEqual(
      extractPlaceholders(enVal),
      extractPlaceholders(zhVal),
      `${moduleName}.${key}: placeholders must match between en and zh`,
    );
    for (const [lang, val] of [
      ['en', enVal],
      ['zh', zhVal],
    ]) {
      assert.doesNotMatch(
        val,
        /ProofBridge|Codex Bridge|Codex-Bridge/i,
        `${moduleName}.${lang}.${key} leaked retired brand: ${val}`,
      );
      assert.doesNotMatch(
        val,
        /\bagent\b/i,
        `${moduleName}.${lang}.${key} must not contain standalone "agent" wording: ${val}`,
      );
    }
  }
}

console.log('Scheduled knowledge review logic checks passed.');
