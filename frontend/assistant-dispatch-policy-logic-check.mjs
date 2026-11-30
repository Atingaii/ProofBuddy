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
const projectSchedulesCode = compile('./src/app/lib/projectSchedules.ts')
  .replace(/['"]\.\/projectWork['"]/g, JSON.stringify(projectWorkUrl))
  .replace(/['"]\.\/projectTaskExecution['"]/g, JSON.stringify(projectTaskExecutionUrl));
const projectSchedulesUrl = dataURL(projectSchedulesCode);
const projectSchedulesI18nCode = compile('./src/app/lib/projectSchedulesI18n.ts').replace(
  /['"]\.\/projectSchedules['"]/g,
  JSON.stringify(projectSchedulesUrl),
);

const policyCode = compile('./src/app/lib/assistantDispatchPolicy.ts').replace(
  /['"]\.\/projectWork['"]/g,
  JSON.stringify(projectWorkUrl),
);
const policyUrl = dataURL(policyCode);
const policyI18nCode = compile('./src/app/lib/assistantDispatchPolicyI18n.ts').replace(
  /['"]\.\/assistantDispatchPolicy['"]/g,
  JSON.stringify(policyUrl),
);

const policyMod = await import(policyUrl);
const policyI18n = await import(dataURL(policyI18nCode));
const schedI18n = await import(dataURL(projectSchedulesI18nCode));

const {
  ASSISTANT_DISPATCH_POLICY_PATH,
  INITIAL_ASSISTANT_DISPATCH_POLICY_STATE,
  ProjectWorkApiError,
  extractDispatchPolicyErrorCode,
  parseAssistantDispatchPolicyResponse,
  buildUpdateAssistantDispatchPolicyPayload,
  validateUpdateAssistantDispatchPolicyInput,
  isDispatchPolicyUnsupportedError,
  classifyDispatchPolicyMutationError,
  resolveDispatchPolicyTransition,
  canMutateDispatchPolicy,
  canRetryPendingDispatchPolicyMutation,
  getAssistantDispatchPolicy,
  updateAssistantDispatchPolicy,
} = policyMod;

const {
  assistantDispatchPolicyText,
  describeDispatchPolicyError,
  describeDispatchPolicyValidation,
} = policyI18n;

const {
  projectSchedulesText,
  describeProjectScheduleError,
  describeScheduleOccurrenceReason,
} = schedI18n;

// 1. Constants & initial state invariants
{
  assert.equal(ASSISTANT_DISPATCH_POLICY_PATH, '/api/assistant/dispatch-policy');
  assert.deepEqual(INITIAL_ASSISTANT_DISPATCH_POLICY_STATE, {
    status: 'unknown',
    policy: null,
    loading: true,
    mutating: false,
    needsRefresh: false,
    pendingRetry: null,
    conflictNotice: null,
    error: null,
  });
  assert.equal(canMutateDispatchPolicy(INITIAL_ASSISTANT_DISPATCH_POLICY_STATE), false);
  assert.equal(
    canRetryPendingDispatchPolicyMutation(INITIAL_ASSISTANT_DISPATCH_POLICY_STATE),
    false,
  );
}

// 2. Strict payload builder (exact 2 keys for Go DisallowUnknownFields)
{
  const pausePayload = buildUpdateAssistantDispatchPolicyPayload({
    paused: true,
    expectedRevision: 3,
    revision: 99,
    extraUnknown: 'must-be-dropped',
    userId: 'usr_1',
  });
  assert.deepEqual(Object.keys(pausePayload).sort(), ['expectedRevision', 'paused']);
  assert.deepEqual(pausePayload, { paused: true, expectedRevision: 3 });

  const resumePayload = buildUpdateAssistantDispatchPolicyPayload({
    paused: false,
    expectedRevision: 1,
    bogus: true,
  });
  assert.deepEqual(Object.keys(resumePayload).sort(), ['expectedRevision', 'paused']);
  assert.deepEqual(resumePayload, { paused: false, expectedRevision: 1 });
}

// 3. Input validation
{
  assert.equal(
    validateUpdateAssistantDispatchPolicyInput({ paused: false, expectedRevision: 1 }),
    null,
  );
  assert.equal(
    validateUpdateAssistantDispatchPolicyInput({ paused: true, expectedRevision: 42 }),
    null,
  );
  for (const badPaused of ['true', 'false', 1, 0, null, undefined, {}]) {
    assert.equal(
      validateUpdateAssistantDispatchPolicyInput({ paused: badPaused, expectedRevision: 1 }),
      'DISPATCH_POLICY_PAUSED_INVALID',
    );
  }
  assert.equal(
    validateUpdateAssistantDispatchPolicyInput(null),
    'DISPATCH_POLICY_PAUSED_INVALID',
  );
  for (const badRev of [
    0,
    -1,
    -100,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    '1',
    null,
    undefined,
  ]) {
    assert.equal(
      validateUpdateAssistantDispatchPolicyInput({ paused: true, expectedRevision: badRev }),
      'DISPATCH_POLICY_EXPECTED_REVISION_INVALID',
    );
  }
}

// 4. Strict response parsing (never fabricates default { paused: false, revision: 1 })
{
  const defaultPolicy = parseAssistantDispatchPolicyResponse({
    policy: { paused: false, revision: 1 },
  });
  assert.deepEqual(defaultPolicy, { paused: false, revision: 1 });

  const pausedPolicy = parseAssistantDispatchPolicyResponse({
    policy: { paused: true, revision: 7, extraIgnored: 'drop-me' },
    unrelated: true,
  });
  assert.deepEqual(Object.keys(pausedPolicy).sort(), ['paused', 'revision']);
  assert.deepEqual(pausedPolicy, { paused: true, revision: 7 });

  const malformedPayloads = [
    null,
    undefined,
    '',
    '<html><body>200 OK</body></html>',
    123,
    [],
    {},
    { policy: null },
    { policy: undefined },
    { policy: [] },
    { policy: 'paused' },
    { policy: {} },
    { policy: { paused: false } },
    { policy: { revision: 1 } },
    { policy: { paused: 'false', revision: 1 } },
    { policy: { paused: 0, revision: 1 } },
    { policy: { paused: 1, revision: 1 } },
    { policy: { paused: null, revision: 1 } },
    { policy: { paused: false, revision: 0 } },
    { policy: { paused: false, revision: -1 } },
    { policy: { paused: true, revision: 1.5 } },
    { policy: { paused: true, revision: Number.NaN } },
    { policy: { paused: true, revision: Number.POSITIVE_INFINITY } },
    { policy: { paused: true, revision: Number.MAX_SAFE_INTEGER + 1 } },
    { policy: { paused: false, revision: '1' } },
  ];

  for (const raw of malformedPayloads) {
    assert.throws(
      () => parseAssistantDispatchPolicyResponse(raw),
      (err) => {
        assert.ok(err instanceof ProjectWorkApiError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'INVALID_POLICY_RESPONSE');
        assert.equal(err.message, 'Invalid dispatch policy response');
        return true;
      },
      `expected INVALID_POLICY_RESPONSE for malformed payload: ${JSON.stringify(raw)}`,
    );
  }
}

// 5. Error code extraction, older-Hub unsupported detection & mutation error classification
{
  assert.equal(
    extractDispatchPolicyErrorCode(
      new ProjectWorkApiError('changed', 409, '  PROJECT_DISPATCH_POLICY_CHANGED  '),
    ),
    'PROJECT_DISPATCH_POLICY_CHANGED',
  );
  assert.equal(extractDispatchPolicyErrorCode(new ProjectWorkApiError('plain', 404)), undefined);
  assert.equal(
    extractDispatchPolicyErrorCode({ payload: { code: 'NOT_FOUND' } }),
    'NOT_FOUND',
  );
  assert.equal(extractDispatchPolicyErrorCode('PROJECT_DISPATCH_PAUSED'), 'PROJECT_DISPATCH_PAUSED');
  assert.equal(extractDispatchPolicyErrorCode('not a code'), undefined);
  assert.equal(extractDispatchPolicyErrorCode(null), undefined);

  // Older-Hub 404/405/501 without structured domain error code
  assert.equal(isDispatchPolicyUnsupportedError(new ProjectWorkApiError('HTTP 404', 404)), true);
  assert.equal(isDispatchPolicyUnsupportedError(new ProjectWorkApiError('HTTP 405', 405)), true);
  assert.equal(isDispatchPolicyUnsupportedError(new ProjectWorkApiError('HTTP 501', 501)), true);
  assert.equal(
    isDispatchPolicyUnsupportedError(new ProjectWorkApiError('HTTP 404', 404, '   ')),
    true,
  );
  // JSON domain errors on 404/405/501 MUST NOT be treated as feature-unavailable
  assert.equal(
    isDispatchPolicyUnsupportedError(new ProjectWorkApiError('not found', 404, 'NOT_FOUND')),
    false,
  );
  assert.equal(
    isDispatchPolicyUnsupportedError({ status: 404, payload: { code: 'NOT_FOUND' } }),
    false,
  );
  assert.equal(
    isDispatchPolicyUnsupportedError(
      new ProjectWorkApiError('method not allowed', 405, 'METHOD_NOT_ALLOWED'),
    ),
    false,
  );
  assert.equal(
    isDispatchPolicyUnsupportedError(new ProjectWorkApiError('not impl', 501, 'NOT_IMPLEMENTED')),
    false,
  );
  // Other statuses & non-HTTP errors
  assert.equal(isDispatchPolicyUnsupportedError(new ProjectWorkApiError('conflict', 409)), false);
  assert.equal(isDispatchPolicyUnsupportedError(new ProjectWorkApiError('boom', 500)), false);
  assert.equal(isDispatchPolicyUnsupportedError(new ProjectWorkApiError('unauth', 401)), false);
  assert.equal(isDispatchPolicyUnsupportedError(new TypeError('Failed to fetch')), false);
  assert.equal(isDispatchPolicyUnsupportedError(null), false);
  assert.equal(isDispatchPolicyUnsupportedError(undefined), false);

  // classifyDispatchPolicyMutationError
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('HTTP 404', 404)),
    'unavailable',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('HTTP 405', 405)),
    'unavailable',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('HTTP 501', 501)),
    'unavailable',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(
      new ProjectWorkApiError('changed', 409, 'PROJECT_DISPATCH_POLICY_CHANGED'),
    ),
    'conflict',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('conflict', 409)),
    'conflict',
  );
  assert.equal(
    classifyDispatchPolicyMutationError({ status: 412, code: 'PROJECT_DISPATCH_POLICY_CHANGED' }),
    'conflict',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('zero', 0)),
    'uncertain',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('timeout', 408)),
    'uncertain',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('rate limited', 429)),
    'uncertain',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('store', 500, 'STORE_ERROR')),
    'uncertain',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(
      new ProjectWorkApiError('Invalid dispatch policy response', 502, 'INVALID_POLICY_RESPONSE'),
    ),
    'uncertain',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('unavailable', 503)),
    'uncertain',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new TypeError('Failed to fetch')),
    'uncertain',
  );
  assert.equal(classifyDispatchPolicyMutationError(new Error('socket hang up')), 'uncertain');
  assert.equal(classifyDispatchPolicyMutationError({ status: Number.NaN }), 'uncertain');
  assert.equal(classifyDispatchPolicyMutationError(null), 'uncertain');
  assert.equal(
    classifyDispatchPolicyMutationError(
      new ProjectWorkApiError(
        'supply paused and the current revision',
        400,
        'BAD_PROJECT_DISPATCH_POLICY',
      ),
    ),
    'rejected',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('bad', 400, 'BAD_DISPATCH_POLICY')),
    'rejected',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('unauth', 401, 'UNAUTHORIZED')),
    'rejected',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('forbidden', 403, 'FORBIDDEN')),
    'rejected',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(new ProjectWorkApiError('missing', 404, 'NOT_FOUND')),
    'rejected',
  );
  assert.equal(
    classifyDispatchPolicyMutationError(
      new ProjectWorkApiError('method', 405, 'METHOD_NOT_ALLOWED'),
    ),
    'rejected',
  );
}

// 6. Full pure state machine transitions & guards
{
  // (a) unknown -> load_succeeded -> ready
  const ready1 = resolveDispatchPolicyTransition(INITIAL_ASSISTANT_DISPATCH_POLICY_STATE, {
    type: 'load_succeeded',
    policy: { paused: false, revision: 1 },
  });
  assert.equal(ready1.status, 'ready');
  assert.deepEqual(ready1.policy, { paused: false, revision: 1 });
  assert.equal(ready1.loading, false);
  assert.equal(ready1.mutating, false);
  assert.equal(ready1.needsRefresh, false);
  assert.equal(ready1.pendingRetry, null);
  assert.equal(ready1.conflictNotice, null);
  assert.equal(ready1.error, null);
  assert.equal(canMutateDispatchPolicy(ready1), true);
  assert.equal(canRetryPendingDispatchPolicyMutation(ready1), false);

  // (b) unknown -> load_unavailable -> unavailable
  const unavail = resolveDispatchPolicyTransition(INITIAL_ASSISTANT_DISPATCH_POLICY_STATE, {
    type: 'load_unavailable',
  });
  assert.equal(unavail.status, 'unavailable');
  assert.equal(unavail.policy, null);
  assert.equal(unavail.loading, false);
  assert.equal(unavail.mutating, false);
  assert.equal(unavail.needsRefresh, false);
  assert.equal(unavail.error, null);
  assert.equal(canMutateDispatchPolicy(unavail), false);
  assert.equal(canRetryPendingDispatchPolicyMutation(unavail), false);

  // (c) unknown -> load_failed -> error (NEVER fabricates policy)
  const loadErrRaw = new ProjectWorkApiError('store down', 500, 'STORE_ERROR');
  const loadFailed = resolveDispatchPolicyTransition(INITIAL_ASSISTANT_DISPATCH_POLICY_STATE, {
    type: 'load_failed',
    raw: loadErrRaw,
  });
  assert.equal(loadFailed.status, 'error');
  assert.equal(loadFailed.policy, null);
  assert.equal(loadFailed.loading, false);
  assert.equal(loadFailed.needsRefresh, true);
  assert.deepEqual(loadFailed.error, {
    code: 'STORE_ERROR',
    raw: loadErrRaw,
    kind: 'load',
  });
  assert.equal(canMutateDispatchPolicy(loadFailed), false);
  assert.equal(canRetryPendingDispatchPolicyMutation(loadFailed), false);

  // (d) Pause & resume transitions + no-bump same-state PATCH
  const mutatingPause = resolveDispatchPolicyTransition(ready1, { type: 'mutation_started' });
  assert.equal(mutatingPause.mutating, true);
  assert.equal(canMutateDispatchPolicy(mutatingPause), false);

  const paused2 = resolveDispatchPolicyTransition(mutatingPause, {
    type: 'mutation_succeeded',
    policy: { paused: true, revision: 2 },
  });
  assert.equal(paused2.status, 'ready');
  assert.deepEqual(paused2.policy, { paused: true, revision: 2 });
  assert.equal(paused2.mutating, false);
  assert.equal(canMutateDispatchPolicy(paused2), true);

  // Non-changing state with current revision returns same revision with no bump
  const mutatingNoBump = resolveDispatchPolicyTransition(paused2, { type: 'mutation_started' });
  const stillPaused2 = resolveDispatchPolicyTransition(mutatingNoBump, {
    type: 'mutation_succeeded',
    policy: { paused: true, revision: 2 },
  });
  assert.equal(stillPaused2.status, 'ready');
  assert.deepEqual(stillPaused2.policy, { paused: true, revision: 2 });
  assert.equal(stillPaused2.error, null);
  assert.equal(stillPaused2.conflictNotice, null);
  assert.equal(canMutateDispatchPolicy(stillPaused2), true);

  // Resume rev 2 -> rev 3
  const resumed3 = resolveDispatchPolicyTransition(
    resolveDispatchPolicyTransition(stillPaused2, { type: 'mutation_started' }),
    { type: 'mutation_succeeded', policy: { paused: false, revision: 3 } },
  );
  assert.deepEqual(resumed3.policy, { paused: false, revision: 3 });
  assert.equal(canMutateDispatchPolicy(resumed3), true);

  // (e) 409 conflict refetch success + conflictNotice dismiss + preserveConflictNotice option
  const conflictRefetching = resolveDispatchPolicyTransition(
    resolveDispatchPolicyTransition(resumed3, { type: 'mutation_started' }),
    { type: 'mutation_conflict_refetching' },
  );
  assert.equal(conflictRefetching.mutating, false);
  assert.equal(conflictRefetching.loading, true);
  assert.equal(conflictRefetching.needsRefresh, true);
  assert.equal(conflictRefetching.pendingRetry, null);
  assert.equal(conflictRefetching.error, null);
  assert.equal(canMutateDispatchPolicy(conflictRefetching), false);
  assert.equal(canRetryPendingDispatchPolicyMutation(conflictRefetching), false);

  const conflictReconciled = resolveDispatchPolicyTransition(conflictRefetching, {
    type: 'mutation_conflict_reconciled',
    attemptedPaused: true,
    attemptedRevision: 3,
    reconciledPolicy: { paused: true, revision: 4 },
  });
  assert.equal(conflictReconciled.status, 'ready');
  assert.deepEqual(conflictReconciled.policy, { paused: true, revision: 4 });
  assert.equal(conflictReconciled.loading, false);
  assert.equal(conflictReconciled.mutating, false);
  assert.equal(conflictReconciled.needsRefresh, false);
  assert.equal(conflictReconciled.pendingRetry, null);
  assert.equal(conflictReconciled.error, null);
  assert.deepEqual(conflictReconciled.conflictNotice, {
    code: 'PROJECT_DISPATCH_POLICY_CHANGED',
    attemptedPaused: true,
    attemptedRevision: 3,
    reconciledPolicy: { paused: true, revision: 4 },
  });
  assert.equal(canMutateDispatchPolicy(conflictReconciled), true);

  // load_succeeded clears conflictNotice by default, keeps it when preserveConflictNotice: true
  const preservedAfterLoad = resolveDispatchPolicyTransition(conflictReconciled, {
    type: 'load_succeeded',
    policy: { paused: true, revision: 4 },
    preserveConflictNotice: true,
  });
  assert.deepEqual(preservedAfterLoad.conflictNotice, conflictReconciled.conflictNotice);
  const clearedAfterLoad = resolveDispatchPolicyTransition(conflictReconciled, {
    type: 'load_succeeded',
    policy: { paused: true, revision: 4 },
  });
  assert.equal(clearedAfterLoad.conflictNotice, null);

  // Explicit dismiss_conflict_notice
  const dismissed = resolveDispatchPolicyTransition(conflictReconciled, {
    type: 'dismiss_conflict_notice',
  });
  assert.equal(dismissed.conflictNotice, null);
  assert.deepEqual(dismissed.policy, { paused: true, revision: 4 });
  assert.equal(
    resolveDispatchPolicyTransition(dismissed, { type: 'dismiss_conflict_notice' }),
    dismissed,
  );

  // (f) 409 conflict refetch failure: wipes stale policy so outdated revision can NEVER be submitted again
  const refetchFailRaw = new TypeError('Failed to fetch');
  const conflictRefetchFailed = resolveDispatchPolicyTransition(conflictRefetching, {
    type: 'mutation_conflict_refetch_failed',
    raw: refetchFailRaw,
  });
  assert.equal(conflictRefetchFailed.status, 'error');
  assert.equal(conflictRefetchFailed.policy, null);
  assert.equal(conflictRefetchFailed.mutating, false);
  assert.equal(conflictRefetchFailed.loading, false);
  assert.equal(conflictRefetchFailed.needsRefresh, true);
  assert.equal(conflictRefetchFailed.pendingRetry, null);
  assert.equal(conflictRefetchFailed.conflictNotice, null);
  assert.deepEqual(conflictRefetchFailed.error, {
    code: 'PROJECT_DISPATCH_POLICY_CHANGED',
    raw: refetchFailRaw,
    kind: 'conflict',
  });
  assert.equal(canMutateDispatchPolicy(conflictRefetchFailed), false);
  assert.equal(canRetryPendingDispatchPolicyMutation(conflictRefetchFailed), false);

  // Recovery from conflict refetch failure via manual refresh
  const recovered = resolveDispatchPolicyTransition(
    resolveDispatchPolicyTransition(conflictRefetchFailed, { type: 'load_started' }),
    { type: 'load_succeeded', policy: { paused: true, revision: 5 } },
  );
  assert.equal(recovered.status, 'ready');
  assert.deepEqual(recovered.policy, { paused: true, revision: 5 });
  assert.equal(canMutateDispatchPolicy(recovered), true);

  // (g) Transport uncertain retry: preserve exact target + expectedRevision -> succeed OR 409 reconcile
  const netErr = new TypeError('Failed to fetch');
  const uncertain = resolveDispatchPolicyTransition(
    resolveDispatchPolicyTransition(recovered, { type: 'mutation_started' }),
    {
      type: 'mutation_uncertain',
      paused: false,
      expectedRevision: 5,
      raw: netErr,
    },
  );
  assert.equal(uncertain.status, 'ready');
  assert.deepEqual(uncertain.policy, { paused: true, revision: 5 });
  assert.equal(uncertain.mutating, false);
  assert.equal(uncertain.loading, false);
  assert.deepEqual(uncertain.pendingRetry, { paused: false, expectedRevision: 5 });
  assert.deepEqual(uncertain.error, { raw: netErr, kind: 'uncertain' });
  assert.equal(canMutateDispatchPolicy(uncertain), false);
  assert.equal(canRetryPendingDispatchPolicyMutation(uncertain), true);

  // Retrying while in-flight disables retry button
  const retrying = resolveDispatchPolicyTransition(uncertain, { type: 'mutation_started' });
  assert.equal(retrying.mutating, true);
  assert.equal(canRetryPendingDispatchPolicyMutation(retrying), false);
  assert.equal(canMutateDispatchPolicy(retrying), false);

  // Path 1: Retry succeeds
  const retrySucceeded = resolveDispatchPolicyTransition(retrying, {
    type: 'mutation_succeeded',
    policy: { paused: false, revision: 6 },
  });
  assert.equal(retrySucceeded.pendingRetry, null);
  assert.equal(retrySucceeded.error, null);
  assert.deepEqual(retrySucceeded.policy, { paused: false, revision: 6 });
  assert.equal(canMutateDispatchPolicy(retrySucceeded), true);
  assert.equal(canRetryPendingDispatchPolicyMutation(retrySucceeded), false);

  // Path 2: Retry encounters 409 conflict and reconciles
  const retryConflictRefetching = resolveDispatchPolicyTransition(retrying, {
    type: 'mutation_conflict_refetching',
  });
  assert.equal(retryConflictRefetching.pendingRetry, null);
  const retryConflictReconciled = resolveDispatchPolicyTransition(retryConflictRefetching, {
    type: 'mutation_conflict_reconciled',
    code: 'PROJECT_DISPATCH_POLICY_CHANGED',
    attemptedPaused: false,
    attemptedRevision: 5,
    reconciledPolicy: { paused: false, revision: 6 },
  });
  assert.equal(retryConflictReconciled.pendingRetry, null);
  assert.deepEqual(retryConflictReconciled.policy, { paused: false, revision: 6 });
  assert.equal(retryConflictReconciled.conflictNotice.attemptedRevision, 5);
  assert.equal(canMutateDispatchPolicy(retryConflictReconciled), true);

  // Path 3: Mutation rejected (4xx) clears pendingRetry & records rejected error
  const badErr = new ProjectWorkApiError(
    'supply paused and the current revision',
    400,
    'BAD_PROJECT_DISPATCH_POLICY',
  );
  const rejected = resolveDispatchPolicyTransition(retrying, {
    type: 'mutation_rejected',
    raw: badErr,
  });
  assert.equal(rejected.mutating, false);
  assert.equal(rejected.pendingRetry, null);
  assert.deepEqual(rejected.error, {
    code: 'BAD_PROJECT_DISPATCH_POLICY',
    raw: badErr,
    kind: 'rejected',
  });

  // Path 4: Mutation unavailable transitions cleanly to unavailable
  const mutUnavail = resolveDispatchPolicyTransition(retrying, { type: 'mutation_unavailable' });
  assert.equal(mutUnavail.status, 'unavailable');
  assert.equal(mutUnavail.policy, null);
  assert.equal(mutUnavail.pendingRetry, null);
  assert.equal(canMutateDispatchPolicy(mutUnavail), false);
  assert.equal(canRetryPendingDispatchPolicyMutation(mutUnavail), false);

  // (h) Refresh-failure guard when policy was already loaded
  const refreshLoading = resolveDispatchPolicyTransition(paused2, { type: 'load_started' });
  assert.equal(refreshLoading.loading, true);
  assert.deepEqual(refreshLoading.policy, { paused: true, revision: 2 });
  assert.equal(canMutateDispatchPolicy(refreshLoading), false);

  const refreshFailed = resolveDispatchPolicyTransition(refreshLoading, {
    type: 'load_failed',
    raw: netErr,
  });
  assert.equal(refreshFailed.status, 'ready');
  assert.deepEqual(
    refreshFailed.policy,
    { paused: true, revision: 2 },
    'keeps previously confirmed policy visible for context',
  );
  assert.equal(refreshFailed.needsRefresh, true);
  assert.deepEqual(refreshFailed.error, { raw: netErr, kind: 'load' });
  assert.equal(
    canMutateDispatchPolicy(refreshFailed),
    false,
    'must block mutations until a successful refresh confirms revision',
  );

  // Successful refresh unlocks mutations again
  const refreshRecovered = resolveDispatchPolicyTransition(refreshFailed, {
    type: 'load_succeeded',
    policy: { paused: true, revision: 2 },
  });
  assert.equal(refreshRecovered.needsRefresh, false);
  assert.equal(refreshRecovered.error, null);
  assert.equal(canMutateDispatchPolicy(refreshRecovered), true);

  // (i) Account switch / logout reset
  const resetState = resolveDispatchPolicyTransition(conflictReconciled, { type: 'reset' });
  assert.deepEqual(resetState, INITIAL_ASSISTANT_DISPATCH_POLICY_STATE);
  assert.equal(canMutateDispatchPolicy(resetState), false);
  assert.equal(canRetryPendingDispatchPolicyMutation(resetState), false);
}

// 7. Mock fetch contract tests for getAssistantDispatchPolicy & updateAssistantDispatchPolicy
const originalFetch = globalThis.fetch;
try {
  const calls = [];
  let nextResponse = () => ({ ok: true, status: 200, text: async () => '{}' });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return nextResponse(url, init);
  };

  // GET default policy (paused: false, revision: 1) with AbortSignal
  const controller = new AbortController();
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ policy: { paused: false, revision: 1 } }),
  });
  const initialPolicy = await getAssistantDispatchPolicy(controller.signal);
  assert.deepEqual(initialPolicy, { paused: false, revision: 1 });
  assert.equal(calls.at(-1).url, '/api/assistant/dispatch-policy');
  assert.equal(calls.at(-1).init.method, 'GET');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.signal, controller.signal);
  assert.equal(calls.at(-1).init.body, undefined);

  // GET HTTP 200 empty {} throws INVALID_POLICY_RESPONSE (502)
  nextResponse = () => ({ ok: true, status: 200, text: async () => '{}' });
  await assert.rejects(
    () => getAssistantDispatchPolicy(),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 502);
      assert.equal(err.code, 'INVALID_POLICY_RESPONSE');
      return true;
    },
  );

  // GET HTTP 200 HTML SPA fallback throws INVALID_POLICY_RESPONSE (502), never fabricates default
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => '<!doctype html><html><body>ProofBuddy</body></html>',
  });
  await assert.rejects(
    () => getAssistantDispatchPolicy(),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 502);
      assert.equal(err.code, 'INVALID_POLICY_RESPONSE');
      return true;
    },
  );

  // GET older-Hub plain 404/405/501 -> unsupported; JSON 404 NOT_FOUND -> domain error
  for (const status of [404, 405, 501]) {
    nextResponse = () => ({
      ok: false,
      status,
      text: async () => `${status} plain text\n`,
    });
    await assert.rejects(
      () => getAssistantDispatchPolicy(),
      (err) => {
        assert.equal(isDispatchPolicyUnsupportedError(err), true);
        assert.equal(classifyDispatchPolicyMutationError(err), 'unavailable');
        return true;
      },
    );
  }

  nextResponse = () => ({
    ok: false,
    status: 404,
    text: async () => JSON.stringify({ code: 'NOT_FOUND', message: 'not found' }),
  });
  await assert.rejects(
    () => getAssistantDispatchPolicy(),
    (err) => {
      assert.equal(isDispatchPolicyUnsupportedError(err), false);
      assert.equal(classifyDispatchPolicyMutationError(err), 'rejected');
      assert.equal(err.code, 'NOT_FOUND');
      return true;
    },
  );

  // PATCH pause sends exact 2-key payload, drops extra fields
  const patchController = new AbortController();
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ policy: { paused: true, revision: 2 } }),
  });
  const patched = await updateAssistantDispatchPolicy(
    { paused: true, expectedRevision: 1, extra: 'must-not-be-sent' },
    patchController.signal,
  );
  assert.deepEqual(patched, { paused: true, revision: 2 });
  assert.equal(calls.at(-1).url, '/api/assistant/dispatch-policy');
  assert.equal(calls.at(-1).init.method, 'PATCH');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.signal, patchController.signal);
  assert.equal(calls.at(-1).init.headers['Content-Type'], 'application/json');
  const sentBody = JSON.parse(calls.at(-1).init.body);
  assert.deepEqual(Object.keys(sentBody).sort(), ['expectedRevision', 'paused']);
  assert.deepEqual(sentBody, { paused: true, expectedRevision: 1 });

  // PATCH same-state no-bump response
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ policy: { paused: true, revision: 2 } }),
  });
  const sameState = await updateAssistantDispatchPolicy({ paused: true, expectedRevision: 2 });
  assert.deepEqual(sameState, { paused: true, revision: 2 });

  // PATCH 400 BAD_PROJECT_DISPATCH_POLICY (strict Go serverutil.WriteError { code, message })
  nextResponse = () => ({
    ok: false,
    status: 400,
    text: async () =>
      JSON.stringify({
        code: 'BAD_PROJECT_DISPATCH_POLICY',
        message: 'supply paused and the current revision',
      }),
  });
  await assert.rejects(
    () => updateAssistantDispatchPolicy({ paused: true, expectedRevision: 0 }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 400);
      assert.equal(err.code, 'BAD_PROJECT_DISPATCH_POLICY');
      assert.equal(err.message, 'supply paused and the current revision');
      assert.equal(classifyDispatchPolicyMutationError(err), 'rejected');
      return true;
    },
  );

  // PATCH 409 PROJECT_DISPATCH_POLICY_CHANGED (strict Go serverutil.WriteError { code, message })
  nextResponse = () => ({
    ok: false,
    status: 409,
    text: async () =>
      JSON.stringify({
        code: 'PROJECT_DISPATCH_POLICY_CHANGED',
        message: 'reload the dispatch policy before changing it',
      }),
  });
  await assert.rejects(
    () => updateAssistantDispatchPolicy({ paused: false, expectedRevision: 1 }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'PROJECT_DISPATCH_POLICY_CHANGED');
      assert.equal(err.message, 'reload the dispatch policy before changing it');
      assert.equal(classifyDispatchPolicyMutationError(err), 'conflict');
      return true;
    },
  );

  // PATCH HTTP 200 malformed body -> 502 INVALID_POLICY_RESPONSE classified as 'uncertain'
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true }),
  });
  await assert.rejects(
    () => updateAssistantDispatchPolicy({ paused: false, expectedRevision: 2 }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 502);
      assert.equal(err.code, 'INVALID_POLICY_RESPONSE');
      assert.equal(classifyDispatchPolicyMutationError(err), 'uncertain');
      return true;
    },
  );

  // PATCH transport TypeError classified as 'uncertain'
  nextResponse = () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    () => updateAssistantDispatchPolicy({ paused: false, expectedRevision: 2 }),
    (err) => {
      assert.equal(classifyDispatchPolicyMutationError(err), 'uncertain');
      return true;
    },
  );
} finally {
  globalThis.fetch = originalFetch;
}

// 8. Bilingual EN/ZH i18n coverage, parity, zero "Agent" guard, and projectSchedulesI18n additions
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

  const policyEnLeaves = collectLeaves(assistantDispatchPolicyText.en);
  const policyZhLeaves = collectLeaves(assistantDispatchPolicyText.zh);
  assert.deepEqual(
    Object.keys(policyEnLeaves).sort(),
    Object.keys(policyZhLeaves).sort(),
    'assistantDispatchPolicyText en and zh keys must match verbatim',
  );

  for (const [lang, leaves] of [
    ['en', policyEnLeaves],
    ['zh', policyZhLeaves],
  ]) {
    for (const [key, value] of Object.entries(leaves)) {
      assert.equal(typeof value, 'string', `policy.${lang}.${key} must be string`);
      assert.ok(value.trim().length > 0, `policy.${lang}.${key} must be non-empty`);
      assert.equal(
        /\bagent\b/i.test(value),
        false,
        `policy.${lang}.${key} must NEVER use the word "Agent": ${value}`,
      );
    }
  }

  // Policy revision labels explicitly distinguish from numeric schedule plan revisions
  assert.equal(assistantDispatchPolicyText.en.policyRevisionPrefix, 'policy rev');
  assert.equal(assistantDispatchPolicyText.zh.policyRevisionPrefix, '策略修订');

  // Scope copy explicitly names PROJECT_DISPATCH_PAUSED in both active & paused states (EN & ZH)
  for (const lang of ['en', 'zh']) {
    const copy = assistantDispatchPolicyText[lang];
    assert.ok(copy.activeDescription.includes('PROJECT_DISPATCH_PAUSED'));
    assert.ok(copy.pausedDescription.includes('PROJECT_DISPATCH_PAUSED'));
    assert.ok(copy.scopeSuspendedDetail.includes('PROJECT_DISPATCH_PAUSED'));

    for (const code of Object.keys(copy.errors)) {
      assert.equal(
        describeDispatchPolicyError(new ProjectWorkApiError('raw', 409, code), copy),
        copy.errors[code],
        `missing ${lang} dispatch policy error description for ${code}`,
      );
    }
    for (const code of Object.keys(copy.validation)) {
      assert.equal(describeDispatchPolicyValidation(code, copy), copy.validation[code]);
      assert.equal(describeDispatchPolicyError(code, copy), copy.validation[code]);
    }
    assert.equal(describeDispatchPolicyValidation(null, copy), null);
    assert.equal(describeDispatchPolicyValidation('FUTURE_CODE', copy), 'FUTURE_CODE');

    // Older-Hub 404/405/501 vs JSON 404 NOT_FOUND
    assert.equal(
      describeDispatchPolicyError(new ProjectWorkApiError('HTTP 404', 404), copy),
      copy.unavailableDescription,
    );
    assert.equal(
      describeDispatchPolicyError(new ProjectWorkApiError('HTTP 405', 405), copy),
      copy.unavailableDescription,
    );
    assert.equal(
      describeDispatchPolicyError(new ProjectWorkApiError('HTTP 501', 501), copy),
      copy.unavailableDescription,
    );
    assert.equal(
      describeDispatchPolicyError(
        new ProjectWorkApiError(
          'supply paused and the current revision',
          400,
          'BAD_PROJECT_DISPATCH_POLICY',
        ),
        copy,
      ),
      copy.errors.BAD_PROJECT_DISPATCH_POLICY,
    );
    assert.equal(
      describeDispatchPolicyError(new ProjectWorkApiError('not found', 404, 'NOT_FOUND'), copy),
      copy.errors.NOT_FOUND,
    );
    assert.equal(
      describeDispatchPolicyError(new ProjectWorkApiError('nope', 401, 'INVALID_TOKEN'), copy),
      copy.errors.UNAUTHORIZED,
    );
    assert.equal(
      describeDispatchPolicyError(new ProjectWorkApiError('conflict', 409), copy),
      copy.errors.PROJECT_DISPATCH_POLICY_CHANGED,
    );
    assert.equal(
      describeDispatchPolicyError(new ProjectWorkApiError('boom', 503), copy),
      copy.errors.STORE_ERROR,
    );
    assert.equal(
      describeDispatchPolicyError(new TypeError('Failed to fetch'), copy),
      copy.errors.NETWORK_ERROR,
    );
    // AssistantDispatchPolicyError wrapper support
    assert.equal(
      describeDispatchPolicyError(
        { raw: new TypeError('Failed to fetch'), kind: 'uncertain' },
        copy,
      ),
      copy.errors.NETWORK_ERROR,
    );
    assert.equal(
      describeDispatchPolicyError(
        {
          code: 'PROJECT_DISPATCH_POLICY_CHANGED',
          raw: new TypeError('Failed to fetch'),
          kind: 'conflict',
        },
        copy,
      ),
      copy.errors.PROJECT_DISPATCH_POLICY_CHANGED,
    );
    assert.equal(describeDispatchPolicyError('Custom message', copy), 'Custom message');
    assert.equal(describeDispatchPolicyError(null, copy), copy.errors.UNKNOWN_ERROR);
  }

  // projectSchedulesI18n.ts additions: PROJECT_DISPATCH_PAUSED + workspace pause notice keys + zero "Agent"
  const schedEnLeaves = collectLeaves(projectSchedulesText.en);
  const schedZhLeaves = collectLeaves(projectSchedulesText.zh);
  assert.deepEqual(Object.keys(schedEnLeaves).sort(), Object.keys(schedZhLeaves).sort());
  for (const [lang, leaves] of [
    ['en', schedEnLeaves],
    ['zh', schedZhLeaves],
  ]) {
    for (const [key, value] of Object.entries(leaves)) {
      assert.equal(
        /\bagent\b/i.test(value),
        false,
        `schedules.${lang}.${key} must NEVER use the word "Agent": ${value}`,
      );
    }
  }

  for (const lang of ['en', 'zh']) {
    const scopy = projectSchedulesText[lang];
    assert.ok(scopy.errors.PROJECT_DISPATCH_PAUSED.trim().length > 0);
    assert.ok(scopy.reasons.PROJECT_DISPATCH_PAUSED.trim().length > 0);
    assert.equal(
      describeProjectScheduleError(
        new ProjectWorkApiError('paused', 409, 'PROJECT_DISPATCH_PAUSED'),
        scopy,
      ),
      scopy.errors.PROJECT_DISPATCH_PAUSED,
    );
    assert.equal(
      describeScheduleOccurrenceReason('PROJECT_DISPATCH_PAUSED', scopy),
      scopy.reasons.PROJECT_DISPATCH_PAUSED,
    );
    assert.ok(scopy.workspaceDispatchPausedTitle.trim().length > 0);
    assert.ok(scopy.workspaceDispatchPausedDescription.includes('PROJECT_DISPATCH_PAUSED'));
    assert.ok(scopy.workspaceDispatchManageInAssistant.trim().length > 0);
    assert.equal(
      scopy.workspaceDispatchPolicyRevPrefix,
      lang === 'en' ? 'policy rev' : '策略修订',
    );
  }
}

console.log(
  'Assistant Dispatch Policy domain, validation, state machine, guards, API contract, and bilingual i18n checks passed.',
);
