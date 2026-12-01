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
const executionI18nCode = compile('./src/app/lib/projectWorkExecutionI18n.ts').replace(
  /['"]\.\/projectTaskExecution['"]/g,
  JSON.stringify(projectTaskExecutionUrl),
);
const mainI18nUrl = dataURL(compile('./src/app/lib/i18n.ts'));
const chatDeepLinkUrl = dataURL(compile('./src/app/lib/chatDeepLink.ts'));

const pw = await import(projectWorkUrl);
const exec = await import(projectTaskExecutionUrl);
const execI18n = await import(dataURL(executionI18nCode));
const mainI18n = await import(mainI18nUrl);
const deepLink = await import(chatDeepLinkUrl);

const { parseProjectWorkPath, buildProjectWorkPath, buildProjectTaskWorkPath } = pw;
const {
  COLLABORATION_TEMPLATE_THREE_RUNTIMES,
  PROJECT_TASK_MIN_CAPABILITY_VERSION,
  PROJECT_TASK_MAX_TURNS_MIN,
  PROJECT_TASK_MAX_TURNS_MAX,
  PROJECT_TASK_MAX_TURNS_DEFAULT,
  PROJECT_TASK_REQUEST_ID_MAX_BYTES,
  PROJECT_TASK_PENDING_STORAGE_PREFIX,
  ASSISTANT_SUPPORTED_RUNTIMES,
  ProjectWorkApiError,
  orchestrationRunPath,
  chatSessionPath,
  normalizeDeliveryHead,
  isValidDeliveryHead,
  isTaskRevisionDrifted,
  isActiveRunStatus,
  isRecoverableEmptyBoundRun,
  classifyDeliveryEvidence,
  canSubmitTaskDelivery,
  generateTaskRunRequestId,
  taskRunInputFingerprint,
  prepareTaskRunSubmission,
  classifyTaskRunError,
  loadPendingTaskRunStorage,
  savePendingTaskRunStorage,
  loadPendingTaskRunForTask,
  upsertPendingTaskRunForTask,
  removePendingTaskRunForTask,
  clearPendingTaskRunStorage,
  assessProjectTaskCapabilities,
  assessAssistantRuntimeCapability,
  buildRunProjectTaskPayload,
  buildSubmitProjectDeliveryPayload,
  buildCreateDefaultAssistantPayload,
  validateRunProjectTaskInput,
  validateSubmitProjectDeliveryInput,
  validateCreateDefaultAssistantInput,
  getProjectTaskExecution,
  runProjectTask,
  listProjectDeliveries,
  submitProjectDelivery,
  acceptProjectDelivery,
  getDefaultAssistant,
  createDefaultAssistant,
  listAssistantRoutes,
  acceptAssistantRoute,
  rejectAssistantRoute,
  INITIAL_ASSISTANT_LOAD_SNAPSHOT,
  resolveAssistantLoadTransition,
} = exec;

const {
  isSessionDetailEndpointUnsupportedError,
  isSessionDetailNotFoundError,
  parseSessionDetailResponse,
  upsertSessionInList,
  stripSidFromSearch,
  classifySessionDetailError,
} = deepLink;

const {
  projectWorkExecutionText,
  extractApiErrorCode,
  describeExecutionAssistantError,
  describeExecutionAssistantValidation,
} = execI18n;

// 1. Constants & main i18n additive check
assert.equal(COLLABORATION_TEMPLATE_THREE_RUNTIMES, 'codex-claude-antigravity-v1');
assert.equal(PROJECT_TASK_MIN_CAPABILITY_VERSION, 2);
assert.equal(PROJECT_TASK_MAX_TURNS_MIN, 1);
assert.equal(PROJECT_TASK_MAX_TURNS_MAX, 12);
assert.equal(PROJECT_TASK_MAX_TURNS_DEFAULT, 2);
assert.equal(PROJECT_TASK_REQUEST_ID_MAX_BYTES, 128);
assert.ok(PROJECT_TASK_PENDING_STORAGE_PREFIX.length > 0);
assert.deepEqual([...ASSISTANT_SUPPORTED_RUNTIMES], ['', 'antigravity', 'opencode']);
assert.equal(mainI18n.uiText.en.assistant, 'Assistant');
assert.equal(mainI18n.uiText.zh.assistant, '助手');

// 2. Route parsing & building (including strict backward-compatibility of object keys & combined path+query routes!)
{
  const indexRoute = parseProjectWorkPath('/work');
  assert.deepEqual(indexRoute, { kind: 'index' });
  assert.deepEqual(Object.keys(indexRoute), ['kind']);

  const projRoute = parseProjectWorkPath('/work/projects/prj_123');
  assert.deepEqual(projRoute, { kind: 'project', projectId: 'prj_123' });
  assert.deepEqual(Object.keys(projRoute).sort(), ['kind', 'projectId']);
  assert.equal('taskId' in projRoute, false);
  assert.equal('requirementId' in projRoute, false);
  assert.equal('deliveryId' in projRoute, false);

  const reqRoute = parseProjectWorkPath('/work/projects/prj_123/requirements/req_456');
  assert.deepEqual(reqRoute, { kind: 'project', projectId: 'prj_123', requirementId: 'req_456' });
  assert.deepEqual(Object.keys(reqRoute).sort(), ['kind', 'projectId', 'requirementId']);
  assert.equal('taskId' in reqRoute, false);
  assert.equal('deliveryId' in reqRoute, false);

  const taskRoute = parseProjectWorkPath('/work/projects/prj_123/tasks/ptk_789');
  assert.deepEqual(taskRoute, { kind: 'project', projectId: 'prj_123', taskId: 'ptk_789' });
  assert.deepEqual(Object.keys(taskRoute).sort(), ['kind', 'projectId', 'taskId']);
  assert.equal('requirementId' in taskRoute, false);
  assert.equal('deliveryId' in taskRoute, false);

  // Combined path + query routes (Action Inbox & direct deep-link interop)
  const taskWithDeliveryRoute = parseProjectWorkPath('/work/projects/prj_1/tasks/ptk_1?delivery=dlv_1');
  assert.deepEqual(taskWithDeliveryRoute, {
    kind: 'project',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    deliveryId: 'dlv_1',
  });
  assert.deepEqual(Object.keys(taskWithDeliveryRoute).sort(), ['deliveryId', 'kind', 'projectId', 'taskId']);
  assert.equal('requirementId' in taskWithDeliveryRoute, false);

  // Path taskId overrides ?task= while preserving ?delivery=
  const taskPathOverrideRoute = parseProjectWorkPath('/work/projects/prj_1/tasks/ptk_1?task=ptk_other&delivery=dlv_1');
  assert.deepEqual(taskPathOverrideRoute, {
    kind: 'project',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    deliveryId: 'dlv_1',
  });
  assert.deepEqual(Object.keys(taskPathOverrideRoute).sort(), ['deliveryId', 'kind', 'projectId', 'taskId']);

  const inboxDeliveryRoute = parseProjectWorkPath('/work/projects/prj_1?task=ptk_1&delivery=dlv_1');
  assert.deepEqual(inboxDeliveryRoute, {
    kind: 'project',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    deliveryId: 'dlv_1',
  });
  assert.deepEqual(Object.keys(inboxDeliveryRoute).sort(), ['deliveryId', 'kind', 'projectId', 'taskId']);
  assert.equal('requirementId' in inboxDeliveryRoute, false);

  const reqWithTaskDeliveryRoute = parseProjectWorkPath('/work/projects/prj_1/requirements/req_1?task=ptk_1&delivery=dlv_1');
  assert.deepEqual(reqWithTaskDeliveryRoute, {
    kind: 'project',
    projectId: 'prj_1',
    requirementId: 'req_1',
    taskId: 'ptk_1',
    deliveryId: 'dlv_1',
  });
  assert.deepEqual(Object.keys(reqWithTaskDeliveryRoute).sort(), [
    'deliveryId',
    'kind',
    'projectId',
    'requirementId',
    'taskId',
  ]);

  const queryOnlyRoute = parseProjectWorkPath('/work?projectId=prj_1&taskId=ptk_1&deliveryId=dlv_1');
  assert.deepEqual(queryOnlyRoute, {
    kind: 'project',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    deliveryId: 'dlv_1',
  });
  assert.deepEqual(Object.keys(queryOnlyRoute).sort(), ['deliveryId', 'kind', 'projectId', 'taskId']);
  assert.equal('requirementId' in queryOnlyRoute, false);

  // Query alias fallback & index fallback when projectId is missing
  assert.deepEqual(parseProjectWorkPath('/work?project=prj_1&task=ptk_1&delivery=dlv_1'), {
    kind: 'project',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    deliveryId: 'dlv_1',
  });
  const indexQueryWithoutProject = parseProjectWorkPath('/work?taskId=ptk_1&deliveryId=dlv_1');
  assert.deepEqual(indexQueryWithoutProject, { kind: 'index' });
  assert.deepEqual(Object.keys(indexQueryWithoutProject), ['kind']);

  // Trailing slash, query/hash, whitespace taskId fallback, malformed percent encoding
  assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123/tasks/ptk_789/?tab=delivery#head'), {
    kind: 'project',
    projectId: 'prj_123',
    taskId: 'ptk_789',
  });
  const emptyTaskRoute = parseProjectWorkPath('/work/projects/prj_123/tasks/%20%20');
  assert.deepEqual(emptyTaskRoute, { kind: 'project', projectId: 'prj_123' });
  assert.equal('taskId' in emptyTaskRoute, false);
  assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123/tasks/%E0%A4%A'), {
    kind: 'project',
    projectId: 'prj_123',
    taskId: '%E0%A4%A',
  });

  // buildProjectTaskWorkPath & round-trips (with and without deliveryId)
  assert.equal(buildProjectTaskWorkPath('prj_123', 'ptk_789'), '/work/projects/prj_123/tasks/ptk_789');
  assert.equal(
    buildProjectTaskWorkPath('prj_1', 'ptk_1', { deliveryId: 'dlv_1' }),
    '/work/projects/prj_1/tasks/ptk_1?delivery=dlv_1',
  );
  assert.equal(
    buildProjectTaskWorkPath('prj_1', 'ptk_1', { deliveryId: '   ' }),
    '/work/projects/prj_1/tasks/ptk_1',
  );
  assert.equal(
    buildProjectTaskWorkPath('prj_1', '', { deliveryId: 'dlv_1' }),
    '/work/projects/prj_1?delivery=dlv_1',
  );
  assert.equal(buildProjectTaskWorkPath(' prj_123 ', '   '), '/work/projects/prj_123');
  assert.equal(buildProjectTaskWorkPath('prj_123', ''), buildProjectWorkPath('prj_123'));
  assert.equal(buildProjectTaskWorkPath('   ', 'ptk_789'), '/work');
  for (const [p, t] of [
    ['prj_1', 'ptk_2'],
    ['prj/with space', 'ptk#特殊'],
  ]) {
    const built = buildProjectTaskWorkPath(p, t);
    assert.deepEqual(parseProjectWorkPath(built), { kind: 'project', projectId: p, taskId: t });
    const builtWithDelivery = buildProjectTaskWorkPath(p, t, { deliveryId: 'dlv/1?ref' });
    assert.deepEqual(parseProjectWorkPath(builtWithDelivery), {
      kind: 'project',
      projectId: p,
      taskId: t,
      deliveryId: 'dlv/1?ref',
    });
  }

  // Deep links
  assert.equal(orchestrationRunPath('run_abc'), '/orchestrate/runs/run_abc');
  assert.equal(orchestrationRunPath(' run/1 '), '/orchestrate/runs/run%2F1');
  assert.equal(orchestrationRunPath('   '), '/orchestrate');
  assert.equal(chatSessionPath('ses_xyz'), '/?sid=ses_xyz');
  assert.equal(chatSessionPath(' ses+1 '), '/?sid=ses%2B1');
  assert.equal(chatSessionPath(''), '/');
}

// 3. Strict payload builders (exact Object.keys for Go DisallowUnknownFields)
{
  const minRun = buildRunProjectTaskPayload({
    requirementVersion: 0,
    prompt: '   ',
    template: '',
    maxTurns: 0,
    requestId: '   ',
    extraField: 'drop-me',
  });
  assert.deepEqual(Object.keys(minRun), ['requirementVersion']);
  assert.deepEqual(minRun, { requirementVersion: 0 });
  assert.equal('restartNativeTasks' in minRun, false);
  assert.equal('requestId' in minRun, false);

  // restartNativeTasks omitted when empty or whitespace-only
  const emptyRecoveryRun = buildRunProjectTaskPayload({
    requirementVersion: 2,
    restartNativeTasks: [],
    extraField: 'drop-me',
  });
  assert.deepEqual(Object.keys(emptyRecoveryRun), ['requirementVersion']);
  assert.equal('restartNativeTasks' in emptyRecoveryRun, false);

  const whitespaceRecoveryRun = buildRunProjectTaskPayload({
    requirementVersion: 2,
    restartNativeTasks: ['', '   ', '\t\n', null],
    extraField: 'drop-me',
  });
  assert.deepEqual(Object.keys(whitespaceRecoveryRun), ['requirementVersion']);
  assert.equal('restartNativeTasks' in whitespaceRecoveryRun, false);

  // restartNativeTasks trimmed, deduped, preserving order + requestId trimmed with zero extra keys
  const recoveryRun = buildRunProjectTaskPayload({
    requirementVersion: 2,
    prompt: '  Recover lane  ',
    restartNativeTasks: ['  impl_codex  ', 'review', 'impl_codex', '   ', 'impl_claude', 'review '],
    requestId: '  ptr_key_123  ',
    cwd: '/must-be-dropped',
    agentId: 'agt_drop',
  });
  assert.deepEqual(Object.keys(recoveryRun).sort(), ['prompt', 'requestId', 'requirementVersion', 'restartNativeTasks']);
  assert.deepEqual(recoveryRun, {
    requirementVersion: 2,
    prompt: 'Recover lane',
    restartNativeTasks: ['impl_codex', 'review', 'impl_claude'],
    requestId: 'ptr_key_123',
  });

  const fullRun = buildRunProjectTaskPayload({
    requirementVersion: 3,
    prompt: '  Implement check  ',
    template: '  codex-claude-antigravity-v1  ',
    maxTurns: 4,
    cwd: '/must-be-dropped',
    agentId: 'agt_drop',
  });
  assert.deepEqual(Object.keys(fullRun).sort(), ['maxTurns', 'prompt', 'requirementVersion', 'template']);
  assert.deepEqual(fullRun, {
    requirementVersion: 3,
    prompt: 'Implement check',
    template: 'codex-claude-antigravity-v1',
    maxTurns: 4,
  });

  const sha40Upper = 'A'.repeat(40);
  const deliveryPayload = buildSubmitProjectDeliveryPayload({
    head: `  ${sha40Upper}  `,
    requirementVersion: 2,
    taskId: 'must-be-dropped',
  });
  assert.deepEqual(Object.keys(deliveryPayload).sort(), ['head', 'requirementVersion']);
  assert.deepEqual(deliveryPayload, {
    head: 'a'.repeat(40),
    requirementVersion: 2,
  });

  const defaultAssistantPayload = buildCreateDefaultAssistantPayload({
    agentId: '  agt_1  ',
    runtime: '',
    title: 'must-be-dropped',
  });
  assert.deepEqual(Object.keys(defaultAssistantPayload), ['agentId']);
  assert.deepEqual(defaultAssistantPayload, { agentId: 'agt_1' });

  const antigravityAssistantPayload = buildCreateDefaultAssistantPayload({
    agentId: ' agt_1 ',
    runtime: 'antigravity',
    extra: true,
  });
  assert.deepEqual(Object.keys(antigravityAssistantPayload).sort(), ['agentId', 'runtime']);
  assert.deepEqual(antigravityAssistantPayload, { agentId: 'agt_1', runtime: 'antigravity' });

  const opencodeAssistantPayload = buildCreateDefaultAssistantPayload({
    agentId: 'agt_2',
    runtime: 'opencode',
  });
  assert.deepEqual(opencodeAssistantPayload, { agentId: 'agt_2', runtime: 'opencode' });
}

// 4. Delivery head normalization & validation (40-hex SHA-1, 64-hex SHA-256)
{
  const sha1 = '0123456789abcdef0123456789abcdef01234567';
  const sha256 = '0123456789abcdef'.repeat(4);
  assert.equal(normalizeDeliveryHead(`  ${sha1.toUpperCase()} \n`), sha1);
  assert.equal(isValidDeliveryHead(sha1), true);
  assert.equal(isValidDeliveryHead(`  ${sha1.toUpperCase()}  `), true);
  assert.equal(isValidDeliveryHead(sha256), true);
  assert.equal(isValidDeliveryHead(sha256.toUpperCase()), true);

  for (const invalid of [
    '',
    '   ',
    'a'.repeat(39),
    'a'.repeat(41),
    'a'.repeat(63),
    'a'.repeat(65),
    'g'.repeat(40),
    'z'.repeat(64),
    '0123456789abcdef0123456789abcdef0123456!',
    'deadbeef',
  ]) {
    assert.equal(isValidDeliveryHead(invalid), false, `expected invalid head: ${invalid}`);
  }
}

// 5. Validators (including requestId 1..128 bytes)
{
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 0 }), null);
  assert.equal(
    validateRunProjectTaskInput({
      requirementVersion: 2,
      prompt: '🚀'.repeat(8192),
      template: COLLABORATION_TEMPLATE_THREE_RUNTIMES,
      maxTurns: 12,
      requestId: 'a'.repeat(128),
    }),
    null,
  );
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, requestId: '  ptr_ok_1  ' }), null);
  assert.equal(validateRunProjectTaskInput({ requirementVersion: -1 }), 'TASK_REQUIREMENT_VERSION_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1.5 }), 'TASK_REQUIREMENT_VERSION_INVALID');
  assert.equal(
    validateRunProjectTaskInput({ requirementVersion: 1, prompt: '🚀'.repeat(8192) + 'x' }),
    'TASK_PROMPT_TOO_LONG',
  );
  assert.equal(
    validateRunProjectTaskInput({ requirementVersion: 1, template: 'unknown-template' }),
    'TASK_TEMPLATE_INVALID',
  );
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, maxTurns: 0 }), 'TASK_MAX_TURNS_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, maxTurns: 13 }), 'TASK_MAX_TURNS_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, maxTurns: 2.5 }), 'TASK_MAX_TURNS_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, requestId: '' }), 'TASK_REQUEST_ID_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, requestId: '   ' }), 'TASK_REQUEST_ID_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, requestId: 'a'.repeat(129) }), 'TASK_REQUEST_ID_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, requestId: '🚀'.repeat(32) + 'x' }), 'TASK_REQUEST_ID_INVALID');
  assert.equal(validateRunProjectTaskInput({ requirementVersion: 1, requestId: 123 }), 'TASK_REQUEST_ID_INVALID');

  assert.equal(validateSubmitProjectDeliveryInput({ head: 'a'.repeat(40), requirementVersion: 0 }), null);
  assert.equal(validateSubmitProjectDeliveryInput({ head: 'A'.repeat(64), requirementVersion: 3 }), null);
  assert.equal(validateSubmitProjectDeliveryInput({ head: '  ', requirementVersion: 1 }), 'DELIVERY_HEAD_REQUIRED');
  assert.equal(validateSubmitProjectDeliveryInput({ head: 'deadbeef', requirementVersion: 1 }), 'DELIVERY_HEAD_INVALID');
  assert.equal(
    validateSubmitProjectDeliveryInput({ head: 'a'.repeat(40), requirementVersion: -1 }),
    'DELIVERY_REQUIREMENT_VERSION_INVALID',
  );

  assert.equal(validateCreateDefaultAssistantInput({ agentId: 'agt_1' }), null);
  assert.equal(validateCreateDefaultAssistantInput({ agentId: 'agt_1', runtime: '' }), null);
  assert.equal(validateCreateDefaultAssistantInput({ agentId: 'agt_1', runtime: 'antigravity' }), null);
  assert.equal(validateCreateDefaultAssistantInput({ agentId: 'agt_1', runtime: 'opencode' }), null);
  assert.equal(validateCreateDefaultAssistantInput({ agentId: '   ' }), 'ASSISTANT_MACHINE_REQUIRED');
  assert.equal(
    validateCreateDefaultAssistantInput({ agentId: 'agt_1', runtime: 'codex' }),
    'ASSISTANT_RUNTIME_INVALID',
  );
}

// 6. Task helpers, server-attested deliveryCandidate readiness, & requestId submission lifecycle
{
  assert.equal(isActiveRunStatus('queued'), true);
  assert.equal(isActiveRunStatus('running'), true);
  assert.equal(isActiveRunStatus('canceling'), true);
  assert.equal(isActiveRunStatus('completed'), false);
  assert.equal(isActiveRunStatus('failed'), false);
  assert.equal(isActiveRunStatus('canceled'), false);
  assert.equal(isActiveRunStatus('missing'), false);
  assert.equal(isActiveRunStatus(undefined), false);

  assert.equal(
    isTaskRevisionDrifted({ runId: '', requirementVersion: 1, runRequirementVersion: 0 }),
    false,
  );
  assert.equal(
    isTaskRevisionDrifted({ runId: 'run_1', requirementVersion: 2, runRequirementVersion: 2 }),
    false,
  );
  assert.equal(
    isTaskRevisionDrifted({ runId: 'run_1', requirementVersion: 2, runRequirementVersion: 1 }),
    true,
  );

  assert.equal(
    isRecoverableEmptyBoundRun({ runId: 'run_1', lastPromptSeq: 0, runStatus: 'queued' }),
    true,
  );
  assert.equal(
    isRecoverableEmptyBoundRun({ runId: 'run_1', lastPromptSeq: 1, runStatus: 'queued' }),
    false,
  );
  assert.equal(
    isRecoverableEmptyBoundRun({ runId: 'run_1', lastPromptSeq: 0, runStatus: 'running' }),
    false,
  );
  assert.equal(
    isRecoverableEmptyBoundRun({ runId: '', lastPromptSeq: 0, runStatus: 'queued' }),
    false,
  );

  const validCandidate = {
    gitHead: 'a'.repeat(40),
    promptSeq: 5,
    requirementVersion: 2,
    evidenceSeq: 14,
  };
  const baseTask = {
    id: 'ptk_1',
    projectId: 'prj_1',
    title: 'Implement check',
    goal: 'Verify everything',
    requirementId: 'req_1',
    requirementVersion: 2,
    archived: false,
    runId: 'run_1',
    runRequirementVersion: 2,
    lastPromptSeq: 5,
    runStatus: 'completed',
    deliveryCandidateSupported: true,
    deliveryCandidate: validCandidate,
  };
  assert.deepEqual(canSubmitTaskDelivery(baseTask), {
    ready: true,
    reason: 'ready',
    candidate: validCandidate,
  });
  assert.deepEqual(canSubmitTaskDelivery({ ...baseTask, archived: true }), {
    ready: false,
    reason: 'project_archived',
  });
  assert.deepEqual(canSubmitTaskDelivery({ ...baseTask, runId: '' }), {
    ready: false,
    reason: 'no_run',
  });
  assert.deepEqual(canSubmitTaskDelivery({ ...baseTask, runStatus: 'running' }), {
    ready: false,
    reason: 'run_not_completed',
  });
  assert.deepEqual(canSubmitTaskDelivery({ ...baseTask, lastPromptSeq: 0 }), {
    ready: false,
    reason: 'no_prompt',
  });
  assert.deepEqual(canSubmitTaskDelivery({ ...baseTask, runRequirementVersion: 1 }), {
    ready: false,
    reason: 'revision_drift',
  });
  // Legacy Hub omits deliveryCandidate -> candidate_unsupported
  assert.deepEqual(
    canSubmitTaskDelivery({ ...baseTask, deliveryCandidateSupported: false, deliveryCandidate: undefined }),
    {
      ready: false,
      reason: 'candidate_unsupported',
    },
  );
  // New Hub explicitly returns deliveryCandidate: null -> no_verified_candidate
  assert.deepEqual(canSubmitTaskDelivery({ ...baseTask, deliveryCandidate: null }), {
    ready: false,
    reason: 'no_verified_candidate',
  });
  // Stale/mismatched deliveryCandidate -> candidate_stale
  assert.deepEqual(
    canSubmitTaskDelivery({ ...baseTask, deliveryCandidate: { ...validCandidate, promptSeq: 4 } }),
    { ready: false, reason: 'candidate_stale' },
  );
  assert.deepEqual(
    canSubmitTaskDelivery({ ...baseTask, deliveryCandidate: { ...validCandidate, requirementVersion: 1 } }),
    { ready: false, reason: 'candidate_stale' },
  );
  assert.deepEqual(
    canSubmitTaskDelivery({ ...baseTask, deliveryCandidate: { ...validCandidate, evidenceSeq: 0 } }),
    { ready: false, reason: 'candidate_stale' },
  );
  assert.deepEqual(
    canSubmitTaskDelivery({ ...baseTask, deliveryCandidate: { ...validCandidate, gitHead: 'not-a-sha' } }),
    { ready: false, reason: 'candidate_stale' },
  );

  // requestId generation, fingerprinting, prepareTaskRunSubmission, and error classification
  const idA = generateTaskRunRequestId();
  const idB = generateTaskRunRequestId();
  assert.ok(idA.startsWith('ptr_') && Buffer.byteLength(idA, 'utf8') <= PROJECT_TASK_REQUEST_ID_MAX_BYTES);
  assert.ok(idB.startsWith('ptr_') && Buffer.byteLength(idB, 'utf8') <= PROJECT_TASK_REQUEST_ID_MAX_BYTES);
  assert.notEqual(idA, idB);

  const fp1 = taskRunInputFingerprint({
    requirementVersion: 2,
    prompt: '  Verify invariant  ',
    maxTurns: 2,
    restartNativeTasks: [' codex ', 'review', 'codex'],
  });
  const fp2 = taskRunInputFingerprint({
    requirementVersion: 2,
    prompt: 'Verify invariant',
    maxTurns: 2,
    restartNativeTasks: ['codex', 'review'],
  });
  const fpEdited = taskRunInputFingerprint({
    requirementVersion: 2,
    prompt: 'Verify invariant v2',
    maxTurns: 2,
    restartNativeTasks: ['codex', 'review'],
  });
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fpEdited);

  let factoryCalls = 0;
  const seqIds = () => `ptr_test_${++factoryCalls}`;
  const firstSub = prepareTaskRunSubmission({ requirementVersion: 2, prompt: 'Run step 1', maxTurns: 2 }, null, seqIds);
  assert.equal(firstSub.requestId, 'ptr_test_1');
  assert.equal(firstSub.payload.requestId, 'ptr_test_1');
  assert.equal(factoryCalls, 1);

  // Retrying identical input reuses EXACT same requestId without calling factory
  const retrySub = prepareTaskRunSubmission(
    { requirementVersion: 2, prompt: '  Run step 1  ', maxTurns: 2 },
    { ...firstSub, uncertain: true },
    seqIds,
  );
  assert.equal(retrySub.requestId, 'ptr_test_1');
  assert.deepEqual(retrySub.payload, firstSub.payload);
  assert.equal(factoryCalls, 1);

  // Editing prompt or changing requirementVersion rotates requestId
  const editedSub = prepareTaskRunSubmission(
    { requirementVersion: 2, prompt: 'Run step 1 edited', maxTurns: 2 },
    { ...firstSub, uncertain: true },
    seqIds,
  );
  assert.equal(editedSub.requestId, 'ptr_test_2');
  assert.equal(editedSub.payload.requestId, 'ptr_test_2');
  assert.equal(factoryCalls, 2);

  const versionChangedSub = prepareTaskRunSubmission(
    { requirementVersion: 3, prompt: 'Run step 1 edited', maxTurns: 2 },
    editedSub,
    seqIds,
  );
  assert.equal(versionChangedSub.requestId, 'ptr_test_3');

  // classifyTaskRunError
  assert.equal(
    classifyTaskRunError(new ProjectWorkApiError('conflict', 409, 'PROJECT_TASK_REQUEST_CONFLICT')),
    'definitive_conflict',
  );
  assert.equal(
    classifyTaskRunError(new ProjectWorkApiError('rev changed', 409, 'PROJECT_TASK_REVISION_CHANGED')),
    'definitive_conflict',
  );
  assert.equal(
    classifyTaskRunError(new ProjectWorkApiError('bad key', 400, 'BAD_PROJECT_TASK_REQUEST_ID')),
    'definitive_rejection',
  );
  assert.equal(
    classifyTaskRunError(new ProjectWorkApiError('not found', 404, 'NOT_FOUND')),
    'definitive_rejection',
  );
  assert.equal(classifyTaskRunError(new ProjectWorkApiError('timeout', 408)), 'uncertain');
  assert.equal(classifyTaskRunError(new ProjectWorkApiError('rate limit', 429)), 'uncertain');
  assert.equal(classifyTaskRunError(new ProjectWorkApiError('unavailable', 503, 'STORE_ERROR')), 'uncertain');
  assert.equal(classifyTaskRunError(new ProjectWorkApiError('gateway', 504)), 'uncertain');
  assert.equal(classifyTaskRunError(new TypeError('Failed to fetch')), 'uncertain');
  assert.equal(classifyTaskRunError({ status: 502 }), 'uncertain');

  // Account-scoped pending storage helpers
  const storeMap = new Map();
  const mockStorage = {
    get length() {
      return storeMap.size;
    },
    key(index) {
      return Array.from(storeMap.keys())[index] ?? null;
    },
    getItem(k) {
      return storeMap.has(k) ? storeMap.get(k) : null;
    },
    setItem(k, v) {
      storeMap.set(k, String(v));
    },
    removeItem(k) {
      storeMap.delete(k);
    },
  };
  upsertPendingTaskRunForTask(mockStorage, 'usr_1', 'prj_1', 'ptk_1', firstSub, 1000);
  const restored = loadPendingTaskRunForTask(mockStorage, 'usr_1', 'prj_1', 'ptk_1');
  assert.equal(restored?.requestId, 'ptr_test_1');
  assert.equal(restored?.uncertain, true);
  assert.equal(loadPendingTaskRunForTask(mockStorage, 'usr_2', 'prj_1', 'ptk_1'), null);
  assert.equal(loadPendingTaskRunStorage(mockStorage, 'usr_1').length, 1);
  removePendingTaskRunForTask(mockStorage, 'usr_1', 'prj_1', 'ptk_1', 'ptr_wrong');
  assert.equal(loadPendingTaskRunForTask(mockStorage, 'usr_1', 'prj_1', 'ptk_1')?.requestId, 'ptr_test_1');
  removePendingTaskRunForTask(mockStorage, 'usr_1', 'prj_1', 'ptk_1', 'ptr_test_1');
  assert.equal(loadPendingTaskRunForTask(mockStorage, 'usr_1', 'prj_1', 'ptk_1'), null);
  savePendingTaskRunStorage(mockStorage, 'usr_1', [
    { userId: 'usr_1', projectId: 'prj_1', taskId: 'ptk_1', requestId: 'ptr_a', fingerprint: 'fp', payload: firstSub.payload, createdAt: 2000 },
  ]);
  clearPendingTaskRunStorage(mockStorage, 'usr_1');
  assert.equal(loadPendingTaskRunStorage(mockStorage, 'usr_1').length, 0);
}

// 7. classifyDeliveryEvidence across ALL cases
{
  const baseTask = {
    id: 'ptk_1',
    projectId: 'prj_1',
    title: 'README',
    goal: 'Verify README',
    requirementId: 'req_1',
    requirementVersion: 2,
    archived: false,
    runId: 'run_1',
    runRequirementVersion: 2,
    lastPromptSeq: 7,
    runStatus: 'completed',
  };
  const baseDelivery = {
    id: 'pdl_1',
    taskId: 'ptk_1',
    runId: 'run_1',
    promptSeq: 7,
    requirementVersion: 2,
    evidenceSeq: 12,
    gitHead: 'a'.repeat(40),
    sourceDigest: 'b'.repeat(64),
    commands: [{ eventSeq: 11, command: 'go test ./...', exitCode: 0 }],
    createdAt: 1700000000,
  };

  // Current unaccepted
  assert.deepEqual(classifyDeliveryEvidence(baseDelivery, baseTask), {
    state: 'current_ready',
    isCurrent: true,
    canAccept: true,
    accepted: false,
    reason: 'current',
  });

  // Current accepted
  assert.deepEqual(
    classifyDeliveryEvidence({ ...baseDelivery, acceptedAt: 1700000050 }, baseTask),
    {
      state: 'current_accepted',
      isCurrent: true,
      canAccept: false,
      accepted: true,
      reason: 'current',
    },
  );

  // Archived project (unaccepted & accepted)
  assert.deepEqual(
    classifyDeliveryEvidence(baseDelivery, { ...baseTask, archived: true }),
    {
      state: 'current_ready',
      isCurrent: true,
      canAccept: false,
      accepted: false,
      reason: 'project_archived',
    },
  );
  assert.deepEqual(
    classifyDeliveryEvidence({ ...baseDelivery, acceptedAt: 1700000050 }, { ...baseTask, archived: true }),
    {
      state: 'current_accepted',
      isCurrent: true,
      canAccept: false,
      accepted: true,
      reason: 'project_archived',
    },
  );

  // Requirement version changed (including previously accepted historical delivery!)
  assert.deepEqual(
    classifyDeliveryEvidence({ ...baseDelivery, acceptedAt: 1700000050 }, { ...baseTask, requirementVersion: 3 }),
    {
      state: 'stale_revision',
      isCurrent: false,
      canAccept: false,
      accepted: true,
      reason: 'requirement_version_changed',
    },
  );

  // runRequirementVersion mismatch
  assert.deepEqual(
    classifyDeliveryEvidence(baseDelivery, { ...baseTask, runRequirementVersion: 1 }),
    {
      state: 'stale_revision',
      isCurrent: false,
      canAccept: false,
      accepted: false,
      reason: 'run_version_mismatch',
    },
  );

  // Superseded promptSeq (newer prompt OR lastPromptSeq === 0)
  assert.deepEqual(
    classifyDeliveryEvidence(baseDelivery, { ...baseTask, lastPromptSeq: 9 }),
    {
      state: 'stale_prompt',
      isCurrent: false,
      canAccept: false,
      accepted: false,
      reason: 'superseded_prompt',
    },
  );
  assert.deepEqual(
    classifyDeliveryEvidence({ ...baseDelivery, promptSeq: 0 }, { ...baseTask, lastPromptSeq: 0 }),
    {
      state: 'stale_prompt',
      isCurrent: false,
      canAccept: false,
      accepted: false,
      reason: 'superseded_prompt',
    },
  );

  // Different runId & empty task runId
  assert.deepEqual(
    classifyDeliveryEvidence(baseDelivery, { ...baseTask, runId: 'run_other' }),
    {
      state: 'stale_run',
      isCurrent: false,
      canAccept: false,
      accepted: false,
      reason: 'different_run',
    },
  );
  assert.deepEqual(
    classifyDeliveryEvidence({ ...baseDelivery, runId: '' }, { ...baseTask, runId: '' }),
    {
      state: 'stale_run',
      isCurrent: false,
      canAccept: false,
      accepted: false,
      reason: 'different_run',
    },
  );
}

// 8. assessProjectTaskCapabilities across ALL cases (including PB-11 v0 / v1 / v2 / v3)
{
  const reviewCap = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const noApprovalCap = { available: true, browserApproval: false, approvalMode: 'auto-execute' };

  const makeAgent = (overrides = {}) => ({
    id: 'agt_1',
    name: 'Workstation',
    machineId: 'm_1',
    hostname: 'devbox',
    workingDirs: ['/workspace/repo'],
    lastSeenAt: 1700000000,
    online: true,
    capabilities: {
      durableTaskGraph: true,
      projectTasks: 2,
      collaborationTemplates: [COLLABORATION_TEMPLATE_THREE_RUNTIMES],
      orchestration: {
        codex: reviewCap,
        claude: reviewCap,
        antigravity: reviewCap,
      },
    },
    ...overrides,
  });

  // Missing machine
  const missing = assessProjectTaskCapabilities(null, '/workspace/repo');
  assert.equal(missing.machineFound, false);
  assert.equal(missing.machineOnline, false);
  assert.equal(missing.directoryAdvertised, false);
  assert.equal(missing.projectTasksVersion, 0);
  assert.equal(missing.legacyProjectTasksOnly, false);
  assert.equal(missing.projectTasksSupported, false);
  assert.equal(missing.canRunDefault, false);
  assert.equal(missing.baseOrchestrationReason, 'machine_unavailable');
  assert.equal(missing.templateThreeRuntimesReady, false);
  assert.equal(missing.templateThreeRuntimesReason, 'machine_unavailable');

  // Offline machine (even if stale capabilities present, Pool treats capabilities as unavailable)
  const offline = assessProjectTaskCapabilities(makeAgent({ online: false }), '/workspace/repo');
  assert.equal(offline.machineFound, true);
  assert.equal(offline.machineOnline, false);
  assert.equal(offline.directoryAdvertised, true);
  assert.equal(offline.durableTaskGraph, false);
  assert.equal(offline.projectTasksVersion, 0);
  assert.equal(offline.projectTasksSupported, false);
  assert.equal(offline.canRunDefault, false);
  assert.equal(offline.baseOrchestrationReason, 'machine_offline');
  assert.equal(offline.templateThreeRuntimesReady, false);
  assert.equal(offline.templateThreeRuntimesReason, 'machine_offline');

  // Unadvertised directory
  const badDir = assessProjectTaskCapabilities(makeAgent(), '/workspace/other');
  assert.equal(badDir.directoryAdvertised, false);
  assert.equal(badDir.canRunDefault, false);
  assert.equal(badDir.baseOrchestrationReason, 'directory_unavailable');

  // Missing durableTaskGraph (even if projectTasks: 2)
  const noDurable = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: false,
        projectTasks: 2,
        orchestration: { codex: reviewCap, claude: reviewCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(noDurable.durableTaskGraph, false);
  assert.equal(noDurable.projectTasksVersion, 2);
  assert.equal(noDurable.legacyProjectTasksOnly, false);
  assert.equal(noDurable.projectTasksSupported, false);
  assert.equal(noDurable.canRunDefault, false);
  assert.equal(noDurable.baseOrchestrationReason, 'durable_runtime_unavailable');
  assert.equal(noDurable.templateThreeRuntimesReady, false);
  assert.equal(noDurable.templateThreeRuntimesReason, 'durable_runtime_unavailable');

  // PB-11: projectTasks: 0
  const pt0 = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 0,
        collaborationTemplates: [COLLABORATION_TEMPLATE_THREE_RUNTIMES],
        orchestration: { codex: reviewCap, claude: reviewCap, antigravity: reviewCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(pt0.projectTasksVersion, 0);
  assert.equal(pt0.legacyProjectTasksOnly, false);
  assert.equal(pt0.projectTasksSupported, false);
  assert.equal(pt0.canRunDefault, false);
  assert.equal(pt0.baseOrchestrationReason, 'durable_runtime_unavailable');
  assert.equal(pt0.templateThreeRuntimesReady, false);
  assert.equal(pt0.templateThreeRuntimesReason, 'durable_runtime_unavailable');

  // PB-11: projectTasks: 1 (legacy fallback / read-only, upgrade required)
  const pt1 = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 1,
        collaborationTemplates: [COLLABORATION_TEMPLATE_THREE_RUNTIMES],
        orchestration: { codex: reviewCap, claude: reviewCap, antigravity: reviewCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(pt1.durableTaskGraph, true);
  assert.equal(pt1.projectTasksVersion, 1);
  assert.equal(pt1.legacyProjectTasksOnly, true);
  assert.equal(pt1.projectTasksSupported, false);
  assert.equal(pt1.baseOrchestrationReady, false);
  assert.equal(pt1.baseOrchestrationReason, 'legacy_bridge_upgrade_required');
  assert.equal(pt1.canRunDefault, false);
  assert.equal(pt1.templateThreeRuntimesReady, false);
  assert.equal(pt1.templateThreeRuntimesReason, 'durable_runtime_unavailable');

  // PB-11: projectTasks: 2 (fully supported)
  const pt2 = assessProjectTaskCapabilities(makeAgent(), '/workspace/repo');
  assert.equal(pt2.durableTaskGraph, true);
  assert.equal(pt2.projectTasksVersion, 2);
  assert.equal(pt2.legacyProjectTasksOnly, false);
  assert.equal(pt2.projectTasksSupported, true);
  assert.equal(pt2.baseOrchestrationReady, true);
  assert.equal(pt2.baseOrchestrationReason, 'ready');
  assert.equal(pt2.canRunDefault, true);
  assert.equal(pt2.templateThreeRuntimesReady, true);
  assert.equal(pt2.templateThreeRuntimesReason, 'ready');
  assert.deepEqual(pt2.missingTemplateRuntimes, []);

  // PB-11: projectTasks: 3 (forward-compatible >= 2)
  const pt3 = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 3,
        collaborationTemplates: [COLLABORATION_TEMPLATE_THREE_RUNTIMES],
        orchestration: { codex: reviewCap, claude: reviewCap, antigravity: reviewCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(pt3.projectTasksVersion, 3);
  assert.equal(pt3.legacyProjectTasksOnly, false);
  assert.equal(pt3.projectTasksSupported, true);
  assert.equal(pt3.canRunDefault, true);
  assert.equal(pt3.baseOrchestrationReason, 'ready');
  assert.equal(pt3.templateThreeRuntimesReady, true);

  // Missing codex or claude CLI
  const missingCodex = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        collaborationTemplates: [COLLABORATION_TEMPLATE_THREE_RUNTIMES],
        orchestration: { claude: reviewCap, antigravity: reviewCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(missingCodex.canRunDefault, false);
  assert.equal(missingCodex.baseOrchestrationReason, 'missing_orchestration_clis');
  assert.equal(missingCodex.templateThreeRuntimesReady, false);
  assert.equal(missingCodex.templateThreeRuntimesReason, 'runtime_review_approval_unavailable');
  assert.deepEqual(missingCodex.missingTemplateRuntimes, ['codex']);

  // Review-required without browserApproval -> approval_mode_unavailable
  const missingApproval = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        orchestration: { codex: noApprovalCap, claude: reviewCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(missingApproval.canRunDefault, false);
  assert.equal(missingApproval.baseOrchestrationReason, 'approval_mode_unavailable');

  // Auto-execute via metadata allows base orchestration, but NOT 3-runtime template!
  const autoExec = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        metadata: { approvalMode: 'auto-execute' },
        collaborationTemplates: [COLLABORATION_TEMPLATE_THREE_RUNTIMES],
        orchestration: { codex: noApprovalCap, claude: noApprovalCap, antigravity: noApprovalCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(autoExec.canRunDefault, true);
  assert.equal(autoExec.baseOrchestrationReason, 'ready');
  assert.equal(autoExec.templateThreeRuntimesReady, false);
  assert.equal(autoExec.templateThreeRuntimesReason, 'runtime_review_approval_unavailable');
  assert.deepEqual(autoExec.missingTemplateRuntimes, ['codex', 'claude', 'antigravity']);

  // Strict-workspace via metadata allows base orchestration
  const strictWs = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        metadata: { approvalMode: 'strict-workspace' },
        orchestration: { codex: noApprovalCap, claude: noApprovalCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(strictWs.canRunDefault, true);
  assert.equal(strictWs.baseOrchestrationReason, 'ready');

  // Legacy never + danger-full-access allows base orchestration
  const legacyNever = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        orchestration: { codex: noApprovalCap, claude: noApprovalCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(legacyNever.canRunDefault, true);
  assert.equal(legacyNever.baseOrchestrationReason, 'ready');

  // Template not advertised
  const noTemplate = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        collaborationTemplates: [],
        orchestration: { codex: reviewCap, claude: reviewCap, antigravity: reviewCap },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(noTemplate.canRunDefault, true);
  assert.equal(noTemplate.templateThreeRuntimesReady, false);
  assert.equal(noTemplate.templateThreeRuntimesReason, 'template_not_advertised');
  assert.deepEqual(noTemplate.missingTemplateRuntimes, []);

  // Template advertised, but antigravity lacks review-required
  const antigravityBad = assessProjectTaskCapabilities(
    makeAgent({
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        collaborationTemplates: [COLLABORATION_TEMPLATE_THREE_RUNTIMES],
        orchestration: {
          codex: reviewCap,
          claude: reviewCap,
          antigravity: { available: true, browserApproval: true, approvalMode: 'auto-execute' },
        },
      },
    }),
    '/workspace/repo',
  );
  assert.equal(antigravityBad.canRunDefault, true);
  assert.equal(antigravityBad.templateThreeRuntimesReady, false);
  assert.equal(antigravityBad.templateThreeRuntimesReason, 'runtime_review_approval_unavailable');
  assert.deepEqual(antigravityBad.missingTemplateRuntimes, ['antigravity']);
}

// 9. assessAssistantRuntimeCapability across '', 'antigravity', 'opencode'
{
  const chatReview = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const agentOnline = {
    id: 'agt_1',
    name: 'Box',
    machineId: 'm1',
    hostname: 'box',
    lastSeenAt: 100,
    online: true,
    capabilities: {
      chat: {
        antigravity: chatReview,
        opencode: { available: true, browserApproval: false, approvalMode: 'review-required' },
      },
    },
  };
  const agentOffline = { ...agentOnline, online: false };

  // Missing machine
  assert.deepEqual(assessAssistantRuntimeCapability(null, ''), {
    runtime: '',
    available: false,
    reason: 'machine_unavailable',
    requiresOnlineForBinding: false,
  });
  assert.deepEqual(assessAssistantRuntimeCapability(undefined, 'antigravity'), {
    runtime: 'antigravity',
    available: false,
    reason: 'machine_unavailable',
    requiresOnlineForBinding: true,
  });

  // Default runtime '' allows offline binding (mirrors internal/hub/default_assistant.go:56)
  assert.deepEqual(assessAssistantRuntimeCapability(agentOffline, ''), {
    runtime: '',
    available: true,
    reason: 'ready',
    requiresOnlineForBinding: false,
  });
  assert.deepEqual(assessAssistantRuntimeCapability(agentOnline, ''), {
    runtime: '',
    available: true,
    reason: 'ready',
    requiresOnlineForBinding: false,
  });

  // Named runtimes require online + review-required browser approval
  assert.deepEqual(assessAssistantRuntimeCapability(agentOffline, 'antigravity'), {
    runtime: 'antigravity',
    available: false,
    reason: 'machine_offline',
    requiresOnlineForBinding: true,
  });
  assert.deepEqual(assessAssistantRuntimeCapability(agentOffline, 'opencode'), {
    runtime: 'opencode',
    available: false,
    reason: 'machine_offline',
    requiresOnlineForBinding: true,
  });
  assert.deepEqual(assessAssistantRuntimeCapability(agentOnline, 'antigravity'), {
    runtime: 'antigravity',
    available: true,
    reason: 'ready',
    requiresOnlineForBinding: true,
  });
  assert.deepEqual(assessAssistantRuntimeCapability(agentOnline, 'opencode'), {
    runtime: 'opencode',
    available: false,
    reason: 'approval_mode_unavailable',
    requiresOnlineForBinding: true,
  });
  assert.deepEqual(
    assessAssistantRuntimeCapability({ ...agentOnline, capabilities: { chat: {} } }, 'opencode'),
    {
      runtime: 'opencode',
      available: false,
      reason: 'runtime_unavailable',
      requiresOnlineForBinding: true,
    },
  );
  assert.deepEqual(
    assessAssistantRuntimeCapability(
      { ...agentOnline, capabilities: { chat: { opencode: chatReview } } },
      'opencode',
    ),
    {
      runtime: 'opencode',
      available: true,
      reason: 'ready',
      requiresOnlineForBinding: true,
    },
  );
}

// 10. Exhaustive error mapping, extractApiErrorCode, bilingual i18n parity & terminology guard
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
  const enLeaves = collectLeaves(projectWorkExecutionText.en);
  const zhLeaves = collectLeaves(projectWorkExecutionText.zh);
  assert.deepEqual(
    Object.keys(enLeaves).sort(),
    Object.keys(zhLeaves).sort(),
    'en and zh keys in projectWorkExecutionText must match verbatim',
  );

  // Explicit EN/ZH parity & non-empty check for Inbox-focused delivery highlight & attested candidate / uncertain retry keys
  for (const key of [
    'deliveryFocusedBadge',
    'deliveryFocusedNotLoadedHint',
    'deliveryFocusedNotFoundHint',
    'deliveryCandidateUnsupportedTitle',
    'deliveryCandidateNoneTitle',
    'deliveryCandidateAlreadySubmitted',
    'runUncertainTitle',
    'runRetrySameRequestButton',
    'runRequestIdLabel',
    'runReceiptLabel',
  ]) {
    assert.equal(typeof projectWorkExecutionText.en[key], 'string', `en.${key} must exist`);
    assert.equal(typeof projectWorkExecutionText.zh[key], 'string', `zh.${key} must exist`);
    assert.ok(projectWorkExecutionText.en[key].trim().length > 0, `en.${key} must be non-empty`);
    assert.ok(projectWorkExecutionText.zh[key].trim().length > 0, `zh.${key} must be non-empty`);
    assert.notEqual(
      projectWorkExecutionText.en[key],
      projectWorkExecutionText.zh[key],
      `${key} must be localized between en and zh`,
    );
  }

  for (const [lang, leaves] of [
    ['en', enLeaves],
    ['zh', zhLeaves],
  ]) {
    for (const [key, value] of Object.entries(leaves)) {
      assert.equal(typeof value, 'string', `${lang}.${key} must be string`);
      assert.ok(value.trim().length > 0, `${lang}.${key} must be non-empty`);
      assert.equal(
        /\bagent\b/i.test(value),
        false,
        `${lang}.${key} must NEVER use "Agent" in Work/Assistant visible UI copy: ${value}`,
      );
    }
  }

  // Verify honest MCP tool explanation is present in empty state copy
  assert.ok(projectWorkExecutionText.en.routesEmptyDescription.includes('proofbridge_propose_project_route'));
  assert.ok(projectWorkExecutionText.zh.routesEmptyDescription.includes('proofbridge_propose_project_route'));

  const requiredErrorCodes = [
    ['PROJECT_TASK_REVISION_CHANGED', 409],
    ['PROJECT_TASK_REQUEST_CONFLICT', 409],
    ['BAD_PROJECT_TASK_REQUEST_ID', 400],
    ['PROJECT_TASK_RUNTIME_UNAVAILABLE', 409],
    ['PROJECT_TASK_HISTORY_MISSING', 409],
    ['PROJECT_TASK_CHANGED', 409],
    ['PROJECT_DIRECTORY_UNAVAILABLE', 400],
    ['PROJECT_PARTICIPANT_CONFLICT', 409],
    ['WORKSPACE_CONFLICT', 409],
    ['PROJECT_ARCHIVED', 409],
    ['BAD_DELIVERY', 400],
    ['PROJECT_DELIVERY_UNVERIFIED', 409],
    ['PROJECT_DELIVERY_STALE', 409],
    ['RUN_ACTIVE', 409],
    ['AGENT_OFFLINE', 409],
    ['BAD_AGENT', 400],
    ['BAD_COLLABORATION_TEMPLATE', 400],
    ['BAD_EXECUTION_MODE', 400],
    ['ORCHESTRATION_CAPABILITY_UNAVAILABLE', 409],
    ['VERIFICATION_CAPABILITY_UNAVAILABLE', 409],
    ['BAD_ASSISTANT_BINDING', 400],
    ['ASSISTANT_ALREADY_BOUND', 409],
    ['CHAT_RUNTIME_UNAVAILABLE', 409],
    ['BAD_ASSISTANT_ROUTE', 400],
    ['ASSISTANT_ROUTE_CONFLICT', 409],
    ['ASSISTANT_ROUTE_CLOSED', 409],
    ['ASSISTANT_ROUTE_UNCONFIRMED', 409],
    ['BAD_NATIVE_RECOVERY', 400],
    ['NATIVE_RECOVERY_UNAVAILABLE', 409],
    ['REQUEST_CONFLICT', 409],
    ['OPERATION_FAILED', 500],
    ['NOT_FOUND', 404],
    ['STORE_ERROR', 500],
    ['UNAUTHORIZED', 401],
    ['NETWORK_ERROR', 0],
  ];

  for (const lang of ['en', 'zh']) {
    const copy = projectWorkExecutionText[lang];
    for (const [code, status] of requiredErrorCodes) {
      const apiErr = new ProjectWorkApiError('raw backend detail', status, code);
      assert.equal(extractApiErrorCode(apiErr), code);
      const described = describeExecutionAssistantError(apiErr, copy);
      assert.equal(described, copy.errors[code], `mismatch for ${lang}.${code}`);
      assert.notEqual(described, copy.errors.UNKNOWN_ERROR, `${lang}.${code} must not fall back to UNKNOWN_ERROR`);
    }

    // extractApiErrorCode on string, WS payload, and unknown inputs
    assert.equal(extractApiErrorCode('PROJECT_TASK_REVISION_CHANGED'), 'PROJECT_TASK_REVISION_CHANGED');
    assert.equal(extractApiErrorCode({ payload: { code: 'CHAT_RUNTIME_UNAVAILABLE' } }), 'CHAT_RUNTIME_UNAVAILABLE');
    assert.equal(extractApiErrorCode('plain text error'), undefined);
    assert.equal(extractApiErrorCode(null), undefined);

    // Status fallbacks, INVALID_TOKEN, TypeError network failure, and validation lookup
    assert.equal(
      describeExecutionAssistantError(new ProjectWorkApiError('bad token', 401, 'INVALID_TOKEN'), copy),
      copy.errors.UNAUTHORIZED,
    );
    assert.equal(
      describeExecutionAssistantError(new ProjectWorkApiError('missing', 404), copy),
      copy.errors.NOT_FOUND,
    );
    assert.equal(
      describeExecutionAssistantError(new ProjectWorkApiError('boom', 503), copy),
      copy.errors.STORE_ERROR,
    );
    assert.equal(
      describeExecutionAssistantError(new TypeError('Failed to fetch'), copy),
      copy.errors.NETWORK_ERROR,
    );
    assert.equal(describeExecutionAssistantError(null, copy), copy.errors.UNKNOWN_ERROR);

    for (const valCode of Object.keys(copy.validation)) {
      assert.equal(describeExecutionAssistantValidation(valCode, copy), copy.validation[valCode]);
    }
    assert.equal(describeExecutionAssistantValidation(null, copy), null);
  }
}

// 11. Mocked fetch round-trips for ALL 10 API functions (including deliveryCandidate & requestId/receipt!)
const originalFetch = globalThis.fetch;
try {
  const calls = [];
  let nextResponse = () => ({ ok: true, status: 200, text: async () => '{}' });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return nextResponse(url, init);
  };

  const controller = new AbortController();

  // 1a. getProjectTaskExecution with server-attested deliveryCandidate (lowercased normalization)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        task: {
          id: 'ptk_1',
          projectId: 'prj/1',
          title: 'Check',
          goal: 'Verify',
          requirementId: 'req_1',
          requirementVersion: 2,
          archived: false,
          runId: 'run_1',
          runRequirementVersion: 2,
          lastPromptSeq: 4,
          runStatus: 'completed',
          deliveryCandidate: {
            gitHead: 'A'.repeat(40),
            promptSeq: 4,
            requirementVersion: 2,
            evidenceSeq: 9,
          },
        },
      }),
  });
  const taskDetail = await getProjectTaskExecution('prj/1', 'ptk 1', controller.signal);
  assert.equal(calls.at(-1).url, '/api/projects/prj%2F1/tasks/ptk%201');
  assert.equal(calls.at(-1).init.method, 'GET');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.signal, controller.signal);
  assert.equal(taskDetail.runId, 'run_1');
  assert.equal(taskDetail.runStatus, 'completed');
  assert.equal(taskDetail.deliveryCandidateSupported, true);
  assert.deepEqual(taskDetail.deliveryCandidate, {
    gitHead: 'a'.repeat(40),
    promptSeq: 4,
    requirementVersion: 2,
    evidenceSeq: 9,
  });

  // 1b. getProjectTaskExecution with deliveryCandidate: null (new Hub, no verified candidate)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        task: {
          id: 'ptk_1',
          projectId: 'prj_1',
          title: 'Check',
          goal: 'Verify',
          requirementId: 'req_1',
          requirementVersion: 2,
          archived: false,
          runId: 'run_1',
          runRequirementVersion: 2,
          lastPromptSeq: 4,
          runStatus: 'completed',
          deliveryCandidate: null,
        },
      }),
  });
  const taskNoCand = await getProjectTaskExecution('prj_1', 'ptk_1');
  assert.equal(taskNoCand.deliveryCandidateSupported, true);
  assert.equal(taskNoCand.deliveryCandidate, null);

  // 1c. getProjectTaskExecution omitting deliveryCandidate (legacy Hub -> candidate_unsupported)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        task: {
          id: 'ptk_1',
          projectId: 'prj_1',
          title: 'Check',
          goal: 'Verify',
          requirementId: 'req_1',
          requirementVersion: 2,
          archived: false,
          runId: 'run_1',
          runRequirementVersion: 2,
          lastPromptSeq: 4,
          runStatus: 'completed',
        },
      }),
  });
  const taskLegacy = await getProjectTaskExecution('prj_1', 'ptk_1');
  assert.equal(taskLegacy.deliveryCandidateSupported, false);
  assert.equal(taskLegacy.deliveryCandidate, undefined);

  // 2. runProjectTask (with requestId + receipt, and with restartNativeTasks)
  nextResponse = () => ({
    ok: true,
    status: 201,
    text: async () =>
      JSON.stringify({
        run: {
          id: 'run_1',
          agentId: 'agt_1',
          title: 'Check',
          mode: 'collaboration',
          template: COLLABORATION_TEMPLATE_THREE_RUNTIMES,
          prompt: 'Go',
          maxTurns: 3,
          status: 'running',
          createdAt: 100,
          updatedAt: 100,
        },
        receipt: {
          runId: 'run_1',
          promptSeq: 1,
        },
      }),
  });
  const runResult = await runProjectTask(
    'prj_1',
    'ptk_1',
    {
      requirementVersion: 2,
      prompt: ' Go ',
      template: COLLABORATION_TEMPLATE_THREE_RUNTIMES,
      maxTurns: 3,
      requestId: ' ptr_req_1 ',
      extra: 'drop-me',
    },
    controller.signal,
  );
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/tasks/ptk_1/runs');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    requirementVersion: 2,
    prompt: 'Go',
    template: COLLABORATION_TEMPLATE_THREE_RUNTIMES,
    maxTurns: 3,
    requestId: 'ptr_req_1',
  });
  assert.equal(runResult.run.id, 'run_1');
  assert.equal(runResult.run.template, COLLABORATION_TEMPLATE_THREE_RUNTIMES);
  assert.deepEqual(runResult.receipt, { runId: 'run_1', promptSeq: 1 });

  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        run: { id: 'run_1', agentId: 'agt_1', title: 'Check', status: 'running' },
      }),
  });
  const unkeyedRunResult = await runProjectTask(
    'prj_1',
    'ptk_1',
    {
      requirementVersion: 2,
      prompt: ' Recover native lane ',
      restartNativeTasks: [' codex ', 'review', 'codex', '  '],
      extra: 'drop-me',
    },
    controller.signal,
  );
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    requirementVersion: 2,
    prompt: 'Recover native lane',
    restartNativeTasks: ['codex', 'review'],
  });
  assert.equal('receipt' in unkeyedRunResult, false);

  // 3. listProjectDeliveries (with and without beforeId)
  const sampleDelivery = {
    id: 'pdl_1',
    taskId: 'ptk_1',
    runId: 'run_1',
    promptSeq: 4,
    requirementVersion: 2,
    evidenceSeq: 10,
    gitHead: 'a'.repeat(40),
    sourceDigest: 'b'.repeat(64),
    commands: [{ eventSeq: 9, command: 'go test ./...', exitCode: 0 }],
    createdAt: 200,
  };
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ deliveries: [sampleDelivery], nextBeforeId: 'pdl_1' }),
  });
  const delPage1 = await listProjectDeliveries('prj_1', 'ptk_1');
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/tasks/ptk_1/deliveries');
  assert.equal(delPage1.deliveries.length, 1);
  assert.equal(delPage1.nextBeforeId, 'pdl_1');

  await listProjectDeliveries('prj_1', 'ptk_1', 'pdl_1', controller.signal);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/tasks/ptk_1/deliveries?beforeId=pdl_1');
  assert.equal(calls.at(-1).init.signal, controller.signal);

  // 4. submitProjectDelivery
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ delivery: sampleDelivery }),
  });
  const submitted = await submitProjectDelivery('prj_1', 'ptk_1', {
    head: ` ${'A'.repeat(40)} `,
    requirementVersion: 2,
    bogus: 1,
  });
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/tasks/ptk_1/deliveries');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    head: 'a'.repeat(40),
    requirementVersion: 2,
  });
  assert.equal(submitted.id, 'pdl_1');

  // 5. acceptProjectDelivery (NO body, NO Content-Type header)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ delivery: { ...sampleDelivery, acceptedAt: 250 } }),
  });
  const accepted = await acceptProjectDelivery('prj_1', 'ptk_1', 'pdl/1', controller.signal);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/tasks/ptk_1/deliveries/pdl%2F1/accept');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.body, undefined);
  assert.equal(calls.at(-1).init.headers, undefined);
  assert.equal(accepted.acceptedAt, 250);

  // 6. getDefaultAssistant (null and bound Session)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ assistant: null }),
  });
  assert.equal(await getDefaultAssistant(controller.signal), null);
  assert.equal(calls.at(-1).url, '/api/assistant');
  assert.equal(calls.at(-1).init.method, 'GET');
  assert.equal(calls.at(-1).init.credentials, 'include');

  const assistantSession = {
    id: 'ses_assistant_1',
    agentId: 'agt_1',
    userId: 'usr_1',
    title: 'Assistant',
    runtime: 'antigravity',
    remoteThreadId: 'thr_9',
    createdAt: 300,
    updatedAt: 310,
  };
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ assistant: assistantSession }),
  });
  const loadedAssistant = await getDefaultAssistant();
  assert.deepEqual(loadedAssistant, assistantSession);

  // Strict explicit-null requirement: missing "assistant" key or invalid shape MUST throw, NEVER return null
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({}),
  });
  await assert.rejects(
    () => getDefaultAssistant(),
    (err) => err instanceof ProjectWorkApiError && err.status === 502 && err.code === 'OPERATION_FAILED',
  );

  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ assistant: { id: '   ' } }),
  });
  await assert.rejects(
    () => getDefaultAssistant(),
    (err) => err instanceof ProjectWorkApiError && err.status === 502 && err.code === 'OPERATION_FAILED',
  );

  // Assistant confirmation state machine transitions
  {
    assert.deepEqual(INITIAL_ASSISTANT_LOAD_SNAPSHOT, {
      loadState: 'unknown',
      assistant: null,
      unboundAfterDelete: false,
      loadError: '',
    });
    const failedInitial = resolveAssistantLoadTransition(INITIAL_ASSISTANT_LOAD_SNAPSHOT, {
      type: 'load_failed',
      error: 'store unavailable',
    });
    assert.equal(failedInitial.loadState, 'unknown');
    assert.equal(failedInitial.assistant, null);
    assert.equal(failedInitial.loadError, 'store unavailable');

    const confirmedUnbound = resolveAssistantLoadTransition(failedInitial, {
      type: 'load_succeeded',
      assistant: null,
    });
    assert.equal(confirmedUnbound.loadState, 'confirmed_unbound');
    assert.equal(confirmedUnbound.assistant, null);
    assert.equal(confirmedUnbound.loadError, '');
    assert.equal(confirmedUnbound.unboundAfterDelete, false);

    const confirmedBound = resolveAssistantLoadTransition(failedInitial, {
      type: 'load_succeeded',
      assistant: assistantSession,
    });
    assert.equal(confirmedBound.loadState, 'confirmed_bound');
    assert.deepEqual(confirmedBound.assistant, assistantSession);
    assert.equal(confirmedBound.loadError, '');

    const transientRefreshFail = resolveAssistantLoadTransition(confirmedBound, {
      type: 'load_failed',
      error: 'temporary outage',
    });
    assert.equal(transientRefreshFail.loadState, 'confirmed_bound');
    assert.deepEqual(transientRefreshFail.assistant, assistantSession);
    assert.equal(transientRefreshFail.loadError, 'temporary outage');

    const recoveredBound = resolveAssistantLoadTransition(transientRefreshFail, {
      type: 'load_succeeded',
      assistant: { ...assistantSession, remoteThreadId: 'thr_10' },
    });
    assert.equal(recoveredBound.loadState, 'confirmed_bound');
    assert.equal(recoveredBound.assistant?.remoteThreadId, 'thr_10');
    assert.equal(recoveredBound.loadError, '');

    const deletedToUnbound = resolveAssistantLoadTransition(recoveredBound, {
      type: 'load_succeeded',
      assistant: null,
    });
    assert.equal(deletedToUnbound.loadState, 'confirmed_unbound');
    assert.equal(deletedToUnbound.assistant, null);
    assert.equal(deletedToUnbound.unboundAfterDelete, true);

    const boundFromUnbound = resolveAssistantLoadTransition(deletedToUnbound, {
      type: 'bound',
      assistant: assistantSession,
    });
    assert.equal(boundFromUnbound.loadState, 'confirmed_bound');
    assert.deepEqual(boundFromUnbound.assistant, assistantSession);
    assert.equal(boundFromUnbound.unboundAfterDelete, false);
    assert.equal(boundFromUnbound.loadError, '');
  }

  // Chat explicit /?sid= deep-link pure helpers + i18n parity
  {
    assert.equal(isSessionDetailEndpointUnsupportedError({ status: 405 }), true);
    assert.equal(isSessionDetailEndpointUnsupportedError({ status: 501 }), true);
    assert.equal(isSessionDetailEndpointUnsupportedError({ status: 404 }), true);
    assert.equal(isSessionDetailEndpointUnsupportedError({ status: 404, code: '' }), true);
    assert.equal(isSessionDetailEndpointUnsupportedError({ status: 404, code: 'NOT_FOUND' }), false);
    assert.equal(isSessionDetailEndpointUnsupportedError({ status: 404, code: 'not_found' }), false);
    assert.equal(isSessionDetailEndpointUnsupportedError({ status: 503, code: 'STORE_ERROR' }), false);
    assert.equal(isSessionDetailEndpointUnsupportedError(new TypeError('Failed to fetch')), false);

    assert.equal(isSessionDetailNotFoundError({ status: 404, code: 'NOT_FOUND' }), true);
    assert.equal(isSessionDetailNotFoundError({ status: 404 }), false);
    assert.equal(isSessionDetailNotFoundError({ status: 500, code: 'NOT_FOUND' }), false);

    const sampleSession = {
      id: 'ses_offlist_105',
      agentId: 'agt_2',
      userId: 'usr_1',
      title: 'Off-list proof',
      remoteThreadId: 'thr_105',
      createdAt: 100,
      updatedAt: 200,
    };
    assert.deepEqual(parseSessionDetailResponse({ session: sampleSession }, 'ses_offlist_105'), sampleSession);
    assert.equal(parseSessionDetailResponse({ session: sampleSession }, 'ses_other'), null);
    assert.equal(parseSessionDetailResponse({}, 'ses_offlist_105'), null);
    assert.equal(parseSessionDetailResponse({ session: { id: 'ses_offlist_105' } }, 'ses_offlist_105'), null);

    const baseList = [
      { id: 'ses_1', agentId: 'agt_1', userId: 'usr_1', title: 'Recent', nativeResumeId: 'nat_1', createdAt: 300, updatedAt: 400 },
    ];
    const withOffList = upsertSessionInList(baseList, sampleSession);
    assert.equal(withOffList.length, 2);
    assert.equal(withOffList[1].id, 'ses_offlist_105');
    const updatedInPlace = upsertSessionInList(baseList, {
      id: 'ses_1',
      agentId: 'agt_1',
      userId: 'usr_1',
      title: 'Recent Updated',
      remoteThreadId: 'thr_new',
      createdAt: 300,
      updatedAt: 450,
    });
    assert.equal(updatedInPlace.length, 1);
    assert.equal(updatedInPlace[0].title, 'Recent Updated');
    assert.equal(updatedInPlace[0].remoteThreadId, 'thr_new');
    assert.equal(updatedInPlace[0].nativeResumeId, 'nat_1');

    assert.equal(stripSidFromSearch('?sid=ses_1'), '/');
    assert.equal(stripSidFromSearch('?foo=1&sid=ses_1&bar=2'), '/?foo=1&bar=2');
    assert.equal(stripSidFromSearch(''), '/');

    assert.deepEqual(classifySessionDetailError({ status: 405 }, 'fallback', 'missing'), { kind: 'unsupported' });
    assert.deepEqual(classifySessionDetailError({ status: 404 }, 'fallback', 'missing'), { kind: 'unsupported' });
    assert.deepEqual(classifySessionDetailError({ status: 404, code: 'NOT_FOUND', message: 'session not found' }, 'fallback', 'missing'), {
      kind: 'not_found',
      message: 'missing',
    });
    assert.deepEqual(classifySessionDetailError({ status: 503, message: 'db down' }, 'fallback', 'missing'), {
      kind: 'error',
      message: 'db down',
    });

    for (const key of [
      'linkedSessionLoadingTitle',
      'linkedSessionLoadingBody',
      'linkedSessionUnavailableTitle',
      'linkedSessionUnavailableBody',
      'linkedSessionLoadErrorTitle',
      'linkedSessionLoadErrorBody',
      'linkedSessionIdLabel',
      'linkedSessionClearLink',
      'linkedSessionSelectHint',
    ]) {
      assert.equal(typeof mainI18n.uiText.en[key], 'string', `en.${key} missing`);
      assert.equal(typeof mainI18n.uiText.zh[key], 'string', `zh.${key} missing`);
      assert.ok(mainI18n.uiText.en[key].trim().length > 0, `en.${key} empty`);
      assert.ok(mainI18n.uiText.zh[key].trim().length > 0, `zh.${key} empty`);
      assert.notEqual(mainI18n.uiText.en[key], mainI18n.uiText.zh[key], `${key} not localized`);
      assert.equal(/\bagent\b/i.test(mainI18n.uiText.en[key]), false, `en.${key} must not say "agent"`);
    }

    for (const key of [
      'assistantLoadFailedTitle',
      'assistantLoadFailedDescription',
      'assistantRetryLoadButton',
      'assistantRetryingLoad',
    ]) {
      assert.equal(typeof projectWorkExecutionText.en[key], 'string', `en.${key} missing`);
      assert.equal(typeof projectWorkExecutionText.zh[key], 'string', `zh.${key} missing`);
      assert.notEqual(projectWorkExecutionText.en[key], projectWorkExecutionText.zh[key], `${key} not localized`);
    }
  }

  // 7. createDefaultAssistant
  nextResponse = () => ({
    ok: true,
    status: 201,
    text: async () => JSON.stringify({ assistant: assistantSession }),
  });
  const createdAssistant = await createDefaultAssistant(
    { agentId: ' agt_1 ', runtime: 'antigravity', extra: 'drop' },
    controller.signal,
  );
  assert.equal(calls.at(-1).url, '/api/assistant');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    agentId: 'agt_1',
    runtime: 'antigravity',
  });
  assert.equal(createdAssistant.id, 'ses_assistant_1');

  // 8. listAssistantRoutes (with & without beforeId)
  const sampleRoute = {
    id: 'art_1',
    requestId: 'req_route_1',
    sessionId: 'ses_assistant_1',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    requirementVersion: 2,
    prompt: 'Review README',
    state: 'pending',
    createdAt: 400,
    updatedAt: 400,
  };
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ routes: [sampleRoute], nextBeforeId: 'art_1' }),
  });
  const routePage = await listAssistantRoutes();
  assert.equal(calls.at(-1).url, '/api/assistant/routes');
  assert.equal(routePage.routes.length, 1);
  assert.equal(routePage.nextBeforeId, 'art_1');

  await listAssistantRoutes('art_1', controller.signal);
  assert.equal(calls.at(-1).url, '/api/assistant/routes?beforeId=art_1');

  // 9. acceptAssistantRoute (NO body, NO Content-Type header)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        route: { ...sampleRoute, state: 'applied', runId: 'run_1', promptSeq: 5, updatedAt: 410 },
      }),
  });
  const appliedRoute = await acceptAssistantRoute('art/1', controller.signal);
  assert.equal(calls.at(-1).url, '/api/assistant/routes/art%2F1/accept');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.body, undefined);
  assert.equal(calls.at(-1).init.headers, undefined);
  assert.equal(appliedRoute.state, 'applied');
  assert.equal(appliedRoute.runId, 'run_1');
  assert.equal(appliedRoute.promptSeq, 5);

  // 10. rejectAssistantRoute (NO body, NO Content-Type header)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ route: { ...sampleRoute, state: 'rejected', updatedAt: 420 } }),
  });
  const rejectedRoute = await rejectAssistantRoute('art_1', controller.signal);
  assert.equal(calls.at(-1).url, '/api/assistant/routes/art_1/reject');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.body, undefined);
  assert.equal(calls.at(-1).init.headers, undefined);
  assert.equal(rejectedRoute.state, 'rejected');

  // Error extraction via ProjectWorkApiError
  nextResponse = () => ({
    ok: false,
    status: 409,
    text: async () =>
      JSON.stringify({
        code: 'PROJECT_TASK_REQUEST_CONFLICT',
        message: 'this request id already belongs to a different task instruction',
      }),
  });
  await assert.rejects(
    () => runProjectTask('prj_1', 'ptk_1', { requirementVersion: 1, requestId: 'ptr_dup' }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'PROJECT_TASK_REQUEST_CONFLICT');
      return true;
    },
  );
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Work execution, delivery, and default assistant contract checks passed.');
