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

const sched = await import(projectSchedulesUrl);
const i18n = await import(dataURL(projectSchedulesI18nCode));

const {
  PROJECT_SCHEDULE_MAX_TURNS_MIN,
  PROJECT_SCHEDULE_MAX_TURNS_MAX,
  PROJECT_SCHEDULE_MAX_TURNS_DEFAULT,
  PROJECT_SCHEDULE_INTERVAL_SECONDS_MIN,
  PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX,
  PROJECT_SCHEDULE_INTERVAL_SECONDS_DEFAULT,
  PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES,
  PROJECT_SCHEDULE_PROMPT_MAX_BYTES,
  PROJECT_SCHEDULE_CREATE_REQUEST_ID_PREFIX,
  PROJECT_SCHEDULE_RUN_NOW_REQUEST_ID_PREFIX,
  PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX,
  PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX,
  PROJECT_SCHEDULE_OCCURRENCE_STATES,
  SCHEDULE_INTERVAL_UNITS,
  ProjectWorkApiError,
  orchestrationRunPath,
  projectScheduleFetch,
  isProjectSchedulesUnsupportedError,
  classifyScheduleMutationError,
  normalizeProjectSchedule,
  normalizeProjectScheduleOccurrence,
  buildCreateProjectSchedulePayload,
  buildUpdateProjectSchedulePayload,
  buildRunProjectScheduleNowPayload,
  hasSchedulePatchChanges,
  validateCreateProjectScheduleInput,
  validateUpdateProjectScheduleInput,
  validateRunProjectScheduleNowInput,
  validateScheduleEditDraft,
  listProjectSchedules,
  createProjectSchedule,
  updateProjectSchedule,
  listProjectScheduleOccurrences,
  runProjectScheduleNow,
  cancelProjectScheduleOccurrence,
  generateScheduleCreateRequestId,
  generateScheduleRunNowRequestId,
  scheduleCreateInputFingerprint,
  prepareScheduleCreateSubmission,
  prepareScheduleCreateReplay,
  loadPendingScheduleCreateStorage,
  savePendingScheduleCreateStorage,
  loadPendingScheduleCreateForProject,
  upsertPendingScheduleCreateForProject,
  removePendingScheduleCreateForProject,
  clearPendingScheduleCreateStorage,
  prepareScheduleRunNowSubmission,
  prepareScheduleRunNowReplay,
  loadPendingScheduleRunNowStorage,
  savePendingScheduleRunNowStorage,
  loadPendingScheduleRunNowMapForProject,
  loadPendingScheduleRunNowForSchedule,
  upsertPendingScheduleRunNowForSchedule,
  removePendingScheduleRunNowForSchedule,
  clearPendingScheduleRunNowStorage,
  clearPendingScheduleStorage,
  intervalToFriendlyParts,
  friendlyIntervalToSeconds,
  formatScheduleInterval,
  formatScheduleTimestamp,
  taskCurrentRequirementVersion,
  isScheduleRequirementDrifted,
  isOccurrenceCancelable,
  isManualOccurrence,
  createScheduleEditDraft,
  isScheduleEditDraftDirty,
  buildSchedulePatchFromDraft,
  resolveScheduleServerRefreshForEditor,
} = sched;

const {
  projectSchedulesText,
  describeProjectScheduleError,
  describeProjectScheduleValidation,
  describeScheduleOccurrenceReason,
  describeScheduleOccurrenceState,
} = i18n;

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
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

// 1. Constants & key prefix isolation
assert.equal(PROJECT_SCHEDULE_MAX_TURNS_MIN, 1);
assert.equal(PROJECT_SCHEDULE_MAX_TURNS_MAX, 12);
assert.equal(PROJECT_SCHEDULE_MAX_TURNS_DEFAULT, 2);
assert.equal(PROJECT_SCHEDULE_INTERVAL_SECONDS_MIN, 1);
assert.equal(PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX, 315_360_000);
assert.equal(PROJECT_SCHEDULE_INTERVAL_SECONDS_DEFAULT, 3600);
assert.equal(PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES, 128);
assert.equal(PROJECT_SCHEDULE_PROMPT_MAX_BYTES, 32768);
assert.equal(PROJECT_SCHEDULE_CREATE_REQUEST_ID_PREFIX, 'pscr_');
assert.equal(PROJECT_SCHEDULE_RUN_NOW_REQUEST_ID_PREFIX, 'psrn_');
assert.notEqual(PROJECT_SCHEDULE_CREATE_REQUEST_ID_PREFIX, PROJECT_SCHEDULE_RUN_NOW_REQUEST_ID_PREFIX);
assert.equal(
  PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX,
  'codexBridge.projectScheduleCreatePending.v1:',
);
assert.equal(
  PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX,
  'codexBridge.projectScheduleRunNowPending.v1:',
);
assert.deepEqual(PROJECT_SCHEDULE_OCCURRENCE_STATES, [
  'pending',
  'deferred',
  'accepted',
  'blocked',
  'canceled',
]);
assert.deepEqual(SCHEDULE_INTERVAL_UNITS, ['seconds', 'minutes', 'hours']);
assert.equal(orchestrationRunPath('run_42'), '/orchestrate/runs/run_42');

// Distinct generated request IDs within 128-byte limit
{
  const createKey1 = generateScheduleCreateRequestId();
  const createKey2 = generateScheduleCreateRequestId();
  const runNowKey1 = generateScheduleRunNowRequestId();
  const runNowKey2 = generateScheduleRunNowRequestId();
  assert.ok(createKey1.startsWith('pscr_'));
  assert.ok(createKey2.startsWith('pscr_'));
  assert.ok(runNowKey1.startsWith('psrn_'));
  assert.ok(runNowKey2.startsWith('psrn_'));
  assert.notEqual(createKey1, createKey2);
  assert.notEqual(runNowKey1, runNowKey2);
  assert.notEqual(createKey1, runNowKey1);
  for (const key of [createKey1, createKey2, runNowKey1, runNowKey2]) {
    assert.ok(Buffer.byteLength(key, 'utf8') > 8);
    assert.ok(Buffer.byteLength(key, 'utf8') <= 128);
  }
}

// 2. Strict payload builders (exact Go DisallowUnknownFields key sets)
{
  const createPayload = buildCreateProjectSchedulePayload({
    taskId: '  ptk_1  ',
    requirementVersion: 0,
    prompt: '   ',
    maxTurns: 2,
    intervalSeconds: 3600,
    enabled: false,
    requestId: '  pscr_abc123  ',
    extraUnknown: 'must-be-dropped',
    projectId: 'prj_must_drop',
  });
  assert.deepEqual(Object.keys(createPayload).sort(), [
    'enabled',
    'intervalSeconds',
    'maxTurns',
    'prompt',
    'requestId',
    'requirementVersion',
    'taskId',
  ]);
  assert.deepEqual(createPayload, {
    taskId: 'ptk_1',
    requirementVersion: 0,
    prompt: '',
    maxTurns: 2,
    intervalSeconds: 3600,
    enabled: false,
    requestId: 'pscr_abc123',
  });
}

{
  // Minimal PATCH omits undefined optional fields so Go pointer fields stay nil
  const pauseOnly = buildUpdateProjectSchedulePayload({
    expectedRevision: 3,
    enabled: false,
    unexpected: 'drop-me',
  });
  assert.deepEqual(Object.keys(pauseOnly).sort(), ['enabled', 'expectedRevision']);
  assert.deepEqual(pauseOnly, { expectedRevision: 3, enabled: false });
  assert.equal(hasSchedulePatchChanges(pauseOnly), true);

  // Explicit empty prompt "" MUST be preserved so user can clear a custom override back to task goal
  const clearPrompt = buildUpdateProjectSchedulePayload({
    expectedRevision: 4,
    prompt: '   ',
  });
  assert.deepEqual(Object.keys(clearPrompt).sort(), ['expectedRevision', 'prompt']);
  assert.deepEqual(clearPrompt, { expectedRevision: 4, prompt: '' });
  assert.equal(hasSchedulePatchChanges(clearPrompt), true);

  // Full explicit PATCH
  const fullPatch = buildUpdateProjectSchedulePayload({
    expectedRevision: 5,
    requirementVersion: 2,
    prompt: '  Audit proof  ',
    maxTurns: 6,
    intervalSeconds: 1800,
    enabled: true,
    bogus: 99,
  });
  assert.deepEqual(Object.keys(fullPatch).sort(), [
    'enabled',
    'expectedRevision',
    'intervalSeconds',
    'maxTurns',
    'prompt',
    'requirementVersion',
  ]);
  assert.deepEqual(fullPatch, {
    expectedRevision: 5,
    requirementVersion: 2,
    prompt: 'Audit proof',
    maxTurns: 6,
    intervalSeconds: 1800,
    enabled: true,
  });

  // No-op PATCH
  const noopPatch = buildUpdateProjectSchedulePayload({ expectedRevision: 1 });
  assert.deepEqual(Object.keys(noopPatch), ['expectedRevision']);
  assert.equal(hasSchedulePatchChanges(noopPatch), false);
}

{
  const runNowPayload = buildRunProjectScheduleNowPayload({
    requestId: '  psrn_999  ',
    expectedRevision: 2,
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(runNowPayload).sort(), ['expectedRevision', 'requestId']);
  assert.deepEqual(runNowPayload, { requestId: 'psrn_999', expectedRevision: 2 });
}

// 3. Validators (exact limits & UTF-8 multi-byte boundaries)
{
  const validCreate = {
    taskId: 'ptk_1',
    requirementVersion: 0,
    prompt: '',
    maxTurns: 2,
    intervalSeconds: 3600,
    enabled: false,
    requestId: 'pscr_valid',
  };
  assert.equal(validateCreateProjectScheduleInput(validCreate), null);
  assert.equal(validateCreateProjectScheduleInput({ ...validCreate, requestId: undefined }), null);
  assert.equal(
    validateCreateProjectScheduleInput(
      { ...validCreate, requestId: undefined },
      { requireRequestId: true },
    ),
    'SCHEDULE_REQUEST_ID_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, taskId: '   ' }),
    'SCHEDULE_TASK_REQUIRED',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, requirementVersion: -1 }),
    'SCHEDULE_REQUIREMENT_VERSION_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, requirementVersion: 1.5 }),
    'SCHEDULE_REQUIREMENT_VERSION_INVALID',
  );
  // Prompt: exact 32768 UTF-8 bytes allowed; 32769 rejected
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, prompt: '🚀'.repeat(8192) }),
    null,
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, prompt: '🚀'.repeat(8192) + 'a' }),
    'SCHEDULE_PROMPT_TOO_LONG',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, prompt: '中'.repeat(10922) + 'ab' }),
    null,
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, prompt: '中'.repeat(10923) }),
    'SCHEDULE_PROMPT_TOO_LONG',
  );
  // Max turns: 1..12 integer
  assert.equal(validateCreateProjectScheduleInput({ ...validCreate, maxTurns: 1 }), null);
  assert.equal(validateCreateProjectScheduleInput({ ...validCreate, maxTurns: 12 }), null);
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, maxTurns: 0 }),
    'SCHEDULE_MAX_TURNS_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, maxTurns: 13 }),
    'SCHEDULE_MAX_TURNS_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, maxTurns: 2.5 }),
    'SCHEDULE_MAX_TURNS_INVALID',
  );
  // Interval seconds: 1..315360000 integer
  assert.equal(validateCreateProjectScheduleInput({ ...validCreate, intervalSeconds: 1 }), null);
  assert.equal(
    validateCreateProjectScheduleInput({
      ...validCreate,
      intervalSeconds: PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX,
    }),
    null,
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, intervalSeconds: 0 }),
    'SCHEDULE_INTERVAL_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, intervalSeconds: -60 }),
    'SCHEDULE_INTERVAL_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, intervalSeconds: 10.5 }),
    'SCHEDULE_INTERVAL_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, intervalSeconds: Number.NaN }),
    'SCHEDULE_INTERVAL_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({
      ...validCreate,
      intervalSeconds: PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX + 1,
    }),
    'SCHEDULE_INTERVAL_TOO_LARGE',
  );
  // RequestId: nonempty <= 128 UTF-8 bytes
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, requestId: '   ' }),
    'SCHEDULE_REQUEST_ID_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, requestId: 'a'.repeat(128) }),
    null,
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, requestId: 'a'.repeat(129) }),
    'SCHEDULE_REQUEST_ID_INVALID',
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, requestId: '🚀'.repeat(32) }),
    null,
  );
  assert.equal(
    validateCreateProjectScheduleInput({ ...validCreate, requestId: '🚀'.repeat(32) + 'x' }),
    'SCHEDULE_REQUEST_ID_INVALID',
  );
}

{
  assert.equal(validateUpdateProjectScheduleInput({ expectedRevision: 1, enabled: true }), null);
  assert.equal(
    validateUpdateProjectScheduleInput({ expectedRevision: 0, enabled: true }),
    'SCHEDULE_EXPECTED_REVISION_INVALID',
  );
  assert.equal(
    validateUpdateProjectScheduleInput({ expectedRevision: 1.2, enabled: true }),
    'SCHEDULE_EXPECTED_REVISION_INVALID',
  );
  assert.equal(
    validateUpdateProjectScheduleInput({ expectedRevision: 1, requirementVersion: -1 }),
    'SCHEDULE_REQUIREMENT_VERSION_INVALID',
  );
  assert.equal(validateUpdateProjectScheduleInput({ expectedRevision: 1, prompt: '' }), null);
  assert.equal(
    validateUpdateProjectScheduleInput({ expectedRevision: 1, prompt: '🚀'.repeat(8192) + 'x' }),
    'SCHEDULE_PROMPT_TOO_LONG',
  );
  assert.equal(
    validateUpdateProjectScheduleInput({ expectedRevision: 1, maxTurns: 13 }),
    'SCHEDULE_MAX_TURNS_INVALID',
  );
  assert.equal(
    validateUpdateProjectScheduleInput({ expectedRevision: 1, intervalSeconds: 0 }),
    'SCHEDULE_INTERVAL_INVALID',
  );
  assert.equal(
    validateUpdateProjectScheduleInput({
      expectedRevision: 1,
      intervalSeconds: PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX + 1,
    }),
    'SCHEDULE_INTERVAL_TOO_LARGE',
  );
  assert.equal(
    validateUpdateProjectScheduleInput({ expectedRevision: 1 }, { requireChanges: true }),
    'SCHEDULE_NO_CHANGES',
  );
}

{
  assert.equal(
    validateRunProjectScheduleNowInput({ expectedRevision: 2, requestId: 'psrn_ok' }),
    null,
  );
  assert.equal(
    validateRunProjectScheduleNowInput({ expectedRevision: 0, requestId: 'psrn_ok' }),
    'SCHEDULE_EXPECTED_REVISION_INVALID',
  );
  assert.equal(
    validateRunProjectScheduleNowInput({ expectedRevision: 2, requestId: '' }),
    'SCHEDULE_REQUEST_ID_INVALID',
  );
  assert.equal(
    validateRunProjectScheduleNowInput({ expectedRevision: 2, requestId: '🚀'.repeat(33) }),
    'SCHEDULE_REQUEST_ID_INVALID',
  );
}

// 4. Interval conversion & formatting + timestamp formatting
{
  assert.deepEqual(intervalToFriendlyParts(3600), { value: 1, unit: 'hours' });
  assert.deepEqual(intervalToFriendlyParts(7200), { value: 2, unit: 'hours' });
  assert.deepEqual(intervalToFriendlyParts(86400), { value: 24, unit: 'hours' });
  assert.deepEqual(intervalToFriendlyParts(1800), { value: 30, unit: 'minutes' });
  assert.deepEqual(intervalToFriendlyParts(60), { value: 1, unit: 'minutes' });
  assert.deepEqual(intervalToFriendlyParts(3660), { value: 61, unit: 'minutes' });
  assert.deepEqual(intervalToFriendlyParts(90), { value: 90, unit: 'seconds' });
  assert.deepEqual(intervalToFriendlyParts(1), { value: 1, unit: 'seconds' });
  assert.deepEqual(intervalToFriendlyParts(0), { value: 0, unit: 'seconds' });
  assert.deepEqual(intervalToFriendlyParts(-10), { value: 0, unit: 'seconds' });
  assert.deepEqual(intervalToFriendlyParts(1.5), { value: 0, unit: 'seconds' });

  assert.equal(friendlyIntervalToSeconds(1, 'hours'), 3600);
  assert.equal(friendlyIntervalToSeconds('2', 'hours'), 7200);
  assert.equal(friendlyIntervalToSeconds(30, 'minutes'), 1800);
  assert.equal(friendlyIntervalToSeconds(' 45 ', 'seconds'), 45);
  assert.ok(Number.isNaN(friendlyIntervalToSeconds(0, 'seconds')));
  assert.ok(Number.isNaN(friendlyIntervalToSeconds(-5, 'minutes')));
  assert.ok(Number.isNaN(friendlyIntervalToSeconds(1.5, 'hours')));
  assert.ok(Number.isNaN(friendlyIntervalToSeconds('1.5', 'hours')));
  assert.ok(Number.isNaN(friendlyIntervalToSeconds('', 'minutes')));
  assert.ok(Number.isNaN(friendlyIntervalToSeconds('10m', 'minutes')));
  assert.ok(Number.isNaN(friendlyIntervalToSeconds(1, 'days')));

  // Round-trip check
  for (const seconds of [1, 45, 60, 90, 1800, 3600, 3660, 86400]) {
    const parts = intervalToFriendlyParts(seconds);
    assert.equal(friendlyIntervalToSeconds(parts.value, parts.unit), seconds);
  }

  // Formatting EN / ZH
  assert.equal(formatScheduleInterval(3600, 'en'), 'Every 1 hour (3,600s)');
  assert.equal(formatScheduleInterval(7200, 'en'), 'Every 2 hours (7,200s)');
  assert.equal(formatScheduleInterval(1800, 'en'), 'Every 30 minutes (1,800s)');
  assert.equal(formatScheduleInterval(60, 'en'), 'Every 1 minute (60s)');
  assert.equal(formatScheduleInterval(90, 'en'), 'Every 90 seconds');
  assert.equal(formatScheduleInterval(1, 'en'), 'Every 1 second');
  assert.equal(formatScheduleInterval(3600, 'zh'), '每 1 小时 (3600 秒)');
  assert.equal(formatScheduleInterval(1800, 'zh'), '每 30 分钟 (1800 秒)');
  assert.equal(formatScheduleInterval(90, 'zh'), '每 90 秒');
  assert.equal(formatScheduleInterval(0, 'en'), '');
  assert.equal(formatScheduleInterval(-5, 'zh'), '');

  // Timestamps
  assert.equal(formatScheduleTimestamp(undefined, 'en'), '');
  assert.equal(formatScheduleTimestamp(0, 'en'), '');
  assert.equal(formatScheduleTimestamp(-1, 'zh'), '');
  assert.equal(formatScheduleTimestamp(Number.NaN, 'en'), '');
  const enTs = formatScheduleTimestamp(1735689615, 'en');
  const zhTs = formatScheduleTimestamp(1735689615, 'zh');
  assert.ok(enTs.length > 0 && enTs.includes(':'), `expected formatted EN timestamp with seconds: ${enTs}`);
  assert.ok(zhTs.length > 0 && zhTs.includes(':'), `expected formatted ZH timestamp with seconds: ${zhTs}`);
}

// 5. Domain predicates, non-implicit requirementVersion adoption, and non-clobbering editor refresh
{
  assert.equal(taskCurrentRequirementVersion(null), 0);
  assert.equal(taskCurrentRequirementVersion(undefined), 0);
  assert.equal(taskCurrentRequirementVersion({ requirementVersion: undefined }), 0);
  assert.equal(taskCurrentRequirementVersion({ requirementVersion: 0 }), 0);
  assert.equal(taskCurrentRequirementVersion({ requirementVersion: 3 }), 3);
  assert.equal(taskCurrentRequirementVersion({ requirementVersion: -1 }), 0);
  assert.equal(taskCurrentRequirementVersion({ requirementVersion: 2.5 }), 0);

  const scheduleV1 = {
    id: 'psc_1',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    requirementVersion: 1,
    prompt: 'Check build',
    maxTurns: 2,
    intervalSeconds: 3600,
    revision: 2,
    enabled: true,
    nextAt: 1735693200,
    createdAt: 1735689600,
  };
  const taskV1 = { id: 'ptk_1', requirementVersion: 1 };
  const taskV2 = { id: 'ptk_1', requirementVersion: 2 };
  const standaloneTask = { id: 'ptk_2', requirementVersion: undefined };

  assert.equal(isScheduleRequirementDrifted(scheduleV1, taskV1), false);
  assert.equal(isScheduleRequirementDrifted(scheduleV1, taskV2), true);
  assert.equal(isScheduleRequirementDrifted({ requirementVersion: 0 }, standaloneTask), false);
  assert.equal(isScheduleRequirementDrifted(scheduleV1, null), false);

  assert.equal(isOccurrenceCancelable({ state: 'pending' }), true);
  assert.equal(isOccurrenceCancelable({ state: 'deferred' }), true);
  assert.equal(isOccurrenceCancelable({ state: 'accepted' }), false);
  assert.equal(isOccurrenceCancelable({ state: 'blocked' }), false);
  assert.equal(isOccurrenceCancelable({ state: 'canceled' }), false);
  assert.equal(isOccurrenceCancelable(null), false);

  assert.equal(isManualOccurrence({ scheduledAt: undefined }), true);
  assert.equal(isManualOccurrence({ scheduledAt: 0 }), true);
  assert.equal(isManualOccurrence({ scheduledAt: 1735693200 }), false);

  // Draft initialized against a drifted task MUST default adoptRequirementVersion = false
  const draft = createScheduleEditDraft(scheduleV1, taskV2);
  assert.deepEqual(draft, {
    prompt: 'Check build',
    maxTurns: 2,
    intervalValue: 1,
    intervalUnit: 'hours',
    enabled: true,
    adoptRequirementVersion: false,
    targetRequirementVersion: 2,
  });
  assert.equal(isScheduleEditDraftDirty(scheduleV1, draft), false);
  assert.equal(validateScheduleEditDraft(scheduleV1, draft), 'SCHEDULE_NO_CHANGES');

  // Editing prompt & interval while task is drifted MUST NOT implicitly adopt requirementVersion!
  const editedWithoutAdopt = {
    ...draft,
    prompt: '  Check nightly build  ',
    intervalValue: 30,
    intervalUnit: 'minutes',
  };
  assert.equal(isScheduleEditDraftDirty(scheduleV1, editedWithoutAdopt), true);
  const patchWithoutAdopt = buildSchedulePatchFromDraft(scheduleV1, editedWithoutAdopt);
  assert.deepEqual(Object.keys(patchWithoutAdopt).sort(), [
    'expectedRevision',
    'intervalSeconds',
    'prompt',
  ]);
  assert.equal('requirementVersion' in patchWithoutAdopt, false);
  assert.deepEqual(patchWithoutAdopt, {
    expectedRevision: 2,
    prompt: 'Check nightly build',
    intervalSeconds: 1800,
  });
  assert.equal(validateScheduleEditDraft(scheduleV1, editedWithoutAdopt), null);

  // Explicit opt-in with SAME version still omits requirementVersion
  const adoptSameVersion = {
    ...createScheduleEditDraft(scheduleV1, taskV1),
    adoptRequirementVersion: true,
  };
  assert.equal(isScheduleEditDraftDirty(scheduleV1, adoptSameVersion), false);
  const patchSameVersion = buildSchedulePatchFromDraft(scheduleV1, adoptSameVersion);
  assert.equal('requirementVersion' in patchSameVersion, false);

  // Explicit opt-in with DRIFTED version includes requirementVersion
  const adoptDriftedVersion = {
    ...draft,
    adoptRequirementVersion: true,
    enabled: true,
  };
  assert.equal(isScheduleEditDraftDirty(scheduleV1, adoptDriftedVersion), true);
  const patchWithAdopt = buildSchedulePatchFromDraft(scheduleV1, adoptDriftedVersion);
  assert.deepEqual(Object.keys(patchWithAdopt).sort(), ['expectedRevision', 'requirementVersion']);
  assert.deepEqual(patchWithAdopt, { expectedRevision: 2, requirementVersion: 2 });
  assert.equal(validateScheduleEditDraft(scheduleV1, adoptDriftedVersion), null);

  // Clearing custom prompt back to "" marks dirty and includes prompt: ""
  const clearedPromptDraft = { ...draft, prompt: '   ' };
  assert.equal(isScheduleEditDraftDirty(scheduleV1, clearedPromptDraft), true);
  assert.deepEqual(buildSchedulePatchFromDraft(scheduleV1, clearedPromptDraft), {
    expectedRevision: 2,
    prompt: '',
  });
  assert.equal(validateScheduleEditDraft(scheduleV1, clearedPromptDraft), null);

  // Invalid draft interval is treated as dirty and fails validation
  const badIntervalDraft = { ...draft, intervalValue: '' };
  assert.equal(isScheduleEditDraftDirty(scheduleV1, badIntervalDraft), true);
  assert.equal(validateScheduleEditDraft(scheduleV1, badIntervalDraft), 'SCHEDULE_INTERVAL_INVALID');

  // Non-clobbering editor background refresh resolution
  const scheduleV1NextTick = { ...scheduleV1, nextAt: 1735696800 };
  const scheduleServerPaused = {
    ...scheduleV1,
    revision: 3,
    enabled: false,
    nextAt: undefined,
  };

  // (a) Untouched editor syncs cleanly to latest server schedule
  const cleanRefresh = resolveScheduleServerRefreshForEditor(
    scheduleV1,
    scheduleServerPaused,
    draft,
    false,
    false,
    taskV2,
  );
  assert.equal(cleanRefresh.synced, true);
  assert.equal(cleanRefresh.dirty, false);
  assert.equal(cleanRefresh.conflict, false);
  assert.equal(cleanRefresh.serverChangedWhileEditing, false);
  assert.equal(cleanRefresh.schedule.revision, 3);
  assert.equal(cleanRefresh.draft.enabled, false);
  assert.equal(cleanRefresh.draft.adoptRequirementVersion, false);
  assert.equal(cleanRefresh.draft.targetRequirementVersion, 2);

  // (b) Dirty editor when only nextAt ticked (same revision): preserves draft, no conflict
  const dirtySameRevRefresh = resolveScheduleServerRefreshForEditor(
    scheduleV1,
    scheduleV1NextTick,
    editedWithoutAdopt,
    true,
    false,
    taskV2,
  );
  assert.equal(dirtySameRevRefresh.synced, false);
  assert.equal(dirtySameRevRefresh.dirty, true);
  assert.equal(dirtySameRevRefresh.conflict, false);
  assert.equal(dirtySameRevRefresh.serverChangedWhileEditing, false);
  assert.equal(dirtySameRevRefresh.draft, editedWithoutAdopt);
  assert.equal(dirtySameRevRefresh.schedule.nextAt, 1735696800);

  // (c) Dirty editor when server revision advanced (e.g. auto-pause): preserves draft, anchors old revision, raises conflict!
  const dirtyChangedRevRefresh = resolveScheduleServerRefreshForEditor(
    scheduleV1,
    scheduleServerPaused,
    editedWithoutAdopt,
    true,
    false,
    taskV2,
  );
  assert.equal(dirtyChangedRevRefresh.synced, false);
  assert.equal(dirtyChangedRevRefresh.dirty, true);
  assert.equal(dirtyChangedRevRefresh.conflict, true);
  assert.equal(dirtyChangedRevRefresh.serverChangedWhileEditing, true);
  assert.equal(dirtyChangedRevRefresh.draft, editedWithoutAdopt);
  assert.equal(
    dirtyChangedRevRefresh.schedule.revision,
    2,
    'must keep base revision 2 so Save cannot silently clobber rev 3',
  );
  assert.equal(dirtyChangedRevRefresh.latestServerSchedule.revision, 3);

  // (d) Conflicted editor (even if !dirty) MUST NOT silently clear conflict on background refresh
  const conflictPreserved = resolveScheduleServerRefreshForEditor(
    scheduleV1,
    scheduleServerPaused,
    draft,
    false,
    true,
    taskV2,
  );
  assert.equal(conflictPreserved.synced, false);
  assert.equal(conflictPreserved.conflict, true);
  assert.equal(conflictPreserved.draft, draft);
  assert.equal(conflictPreserved.schedule.revision, 2);
  assert.equal(conflictPreserved.latestServerSchedule.revision, 3);

  // (e) Missing schedule on refresh does not wipe a dirty draft
  const missingWhileDirty = resolveScheduleServerRefreshForEditor(
    scheduleV1,
    null,
    editedWithoutAdopt,
    true,
    false,
    taskV2,
  );
  assert.equal(missingWhileDirty.synced, false);
  assert.equal(missingWhileDirty.draft, editedWithoutAdopt);
  assert.equal(missingWhileDirty.schedule, scheduleV1);
}

// 6. Older-Hub feature-unavailable detection & mutation error classification
{
  assert.equal(isProjectSchedulesUnsupportedError(new ProjectWorkApiError('HTTP 404', 404)), true);
  assert.equal(isProjectSchedulesUnsupportedError(new ProjectWorkApiError('HTTP 405', 405)), true);
  assert.equal(isProjectSchedulesUnsupportedError(new ProjectWorkApiError('HTTP 501', 501)), true);
  assert.equal(
    isProjectSchedulesUnsupportedError(new ProjectWorkApiError('HTTP 404', 404, '   ')),
    true,
  );
  assert.equal(
    isProjectSchedulesUnsupportedError(new ProjectWorkApiError('not found', 404, 'NOT_FOUND')),
    false,
  );
  assert.equal(
    isProjectSchedulesUnsupportedError(
      new ProjectWorkApiError('method not allowed', 405, 'METHOD_NOT_ALLOWED'),
    ),
    false,
  );
  assert.equal(isProjectSchedulesUnsupportedError(new ProjectWorkApiError('conflict', 409)), false);
  assert.equal(isProjectSchedulesUnsupportedError(new ProjectWorkApiError('boom', 500)), false);
  assert.equal(isProjectSchedulesUnsupportedError(new ProjectWorkApiError('unauth', 401)), false);
  assert.equal(isProjectSchedulesUnsupportedError(new TypeError('Failed to fetch')), false);
  assert.equal(isProjectSchedulesUnsupportedError(null), false);
  assert.equal(isProjectSchedulesUnsupportedError(undefined), false);

  // classifyScheduleMutationError
  assert.equal(
    classifyScheduleMutationError(
      new ProjectWorkApiError('conflict', 409, 'PROJECT_SCHEDULE_REQUEST_CONFLICT'),
    ),
    'definitive_conflict',
  );
  assert.equal(
    classifyScheduleMutationError(new ProjectWorkApiError('bad', 400, 'BAD_PROJECT_SCHEDULE')),
    'definitive_rejection',
  );
  assert.equal(
    classifyScheduleMutationError(new ProjectWorkApiError('unauth', 401, 'UNAUTHORIZED')),
    'definitive_rejection',
  );
  assert.equal(
    classifyScheduleMutationError(new ProjectWorkApiError('not found', 404, 'NOT_FOUND')),
    'definitive_rejection',
  );
  assert.equal(classifyScheduleMutationError(new ProjectWorkApiError('timeout', 408)), 'uncertain');
  assert.equal(classifyScheduleMutationError(new ProjectWorkApiError('rate', 429)), 'uncertain');
  assert.equal(
    classifyScheduleMutationError(new ProjectWorkApiError('store', 500, 'STORE_ERROR')),
    'uncertain',
  );
  assert.equal(classifyScheduleMutationError(new ProjectWorkApiError('gw', 502)), 'uncertain');
  assert.equal(classifyScheduleMutationError(new ProjectWorkApiError('zero', 0)), 'uncertain');
  assert.equal(classifyScheduleMutationError(new TypeError('Failed to fetch')), 'uncertain');
}

// 7. Create & Run-Now idempotent retry helpers + account-scoped sessionStorage persistence
{
  const createBase = {
    taskId: 'ptk_1',
    requirementVersion: 1,
    prompt: 'Review new commits',
    maxTurns: 2,
    intervalSeconds: 3600,
    enabled: false,
  };
  const fp1 = scheduleCreateInputFingerprint(createBase);
  const fpTrimmed = scheduleCreateInputFingerprint({
    ...createBase,
    taskId: '  ptk_1  ',
    prompt: '  Review new commits  ',
  });
  assert.equal(fp1, fpTrimmed, 'fingerprint must normalize leading/trailing whitespace');
  assert.notEqual(fp1, scheduleCreateInputFingerprint({ ...createBase, intervalSeconds: 1800 }));
  assert.notEqual(fp1, scheduleCreateInputFingerprint({ ...createBase, enabled: true }));
  assert.notEqual(fp1, scheduleCreateInputFingerprint({ ...createBase, requirementVersion: 2 }));
  assert.notEqual(fp1, scheduleCreateInputFingerprint({ ...createBase, maxTurns: 3 }));
  assert.notEqual(fp1, scheduleCreateInputFingerprint({ ...createBase, taskId: 'ptk_2' }));

  let createCounter = 0;
  const createIdFactory = () => `pscr_fixed_${++createCounter}`;

  const firstCreate = prepareScheduleCreateSubmission(createBase, null, createIdFactory);
  assert.equal(firstCreate.requestId, 'pscr_fixed_1');
  assert.equal(firstCreate.payload.requestId, 'pscr_fixed_1');
  assert.equal(firstCreate.uncertain, false);

  // Same normalized values reuse the exact same requestId
  const retriedSame = prepareScheduleCreateSubmission(
    { ...createBase, prompt: '  Review new commits  ' },
    { ...firstCreate, uncertain: true },
    createIdFactory,
  );
  assert.equal(retriedSame.requestId, 'pscr_fixed_1');
  assert.equal(createCounter, 1);

  // Editing any field rotates to a fresh pscr_ key to avoid 409 PROJECT_SCHEDULE_REQUEST_CONFLICT
  const editedCreate = prepareScheduleCreateSubmission(
    { ...createBase, intervalSeconds: 1800 },
    { ...firstCreate, uncertain: true },
    createIdFactory,
  );
  assert.equal(editedCreate.requestId, 'pscr_fixed_2');
  assert.equal(editedCreate.payload.intervalSeconds, 1800);

  // Explicit replay helper reproduces exact captured payload & key
  const replayedCreate = prepareScheduleCreateReplay({ ...firstCreate, uncertain: true });
  assert.equal(replayedCreate.requestId, 'pscr_fixed_1');
  assert.deepEqual(replayedCreate.payload, firstCreate.payload);
  assert.equal(prepareScheduleCreateReplay(null), null);

  // Run-now submission & explicit replay
  let runNowCounter = 0;
  const runNowIdFactory = () => `psrn_fixed_${++runNowCounter}`;

  const firstRunNow = prepareScheduleRunNowSubmission(2, null, runNowIdFactory);
  assert.equal(firstRunNow.requestId, 'psrn_fixed_1');
  assert.equal(firstRunNow.expectedRevision, 2);
  assert.deepEqual(firstRunNow.payload, { requestId: 'psrn_fixed_1', expectedRevision: 2 });

  // Matching expectedRevision reuses exact requestId
  const retrySameRev = prepareScheduleRunNowSubmission(
    2,
    { ...firstRunNow, uncertain: true },
    runNowIdFactory,
  );
  assert.equal(retrySameRev.requestId, 'psrn_fixed_1');
  assert.equal(runNowCounter, 1);

  // Different expectedRevision rotates to fresh psrn_ key for a new manual run
  const newRevRunNow = prepareScheduleRunNowSubmission(
    3,
    { ...firstRunNow, uncertain: true },
    runNowIdFactory,
  );
  assert.equal(newRevRunNow.requestId, 'psrn_fixed_2');
  assert.equal(newRevRunNow.expectedRevision, 3);

  // Explicit replay helper keeps the exact captured (requestId, expectedRevision) tuple even after rev moved!
  const explicitReplayRunNow = prepareScheduleRunNowReplay({ ...firstRunNow, uncertain: true });
  assert.deepEqual(explicitReplayRunNow, {
    requestId: 'psrn_fixed_1',
    expectedRevision: 2,
    payload: { requestId: 'psrn_fixed_1', expectedRevision: 2 },
    uncertain: false,
  });
  assert.equal(prepareScheduleRunNowReplay(null), null);

  // Account-scoped sessionStorage persistence, reload, isolation, corruption defense & unified cleanup
  const storage = createMemoryStorage();
  upsertPendingScheduleCreateForProject(storage, 'usr_a', 'prj_1', firstCreate, 1000);
  upsertPendingScheduleCreateForProject(storage, 'usr_b', 'prj_1', editedCreate, 2000);
  upsertPendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_1', firstRunNow, 1500);
  upsertPendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_2', newRevRunNow, 1600);
  upsertPendingScheduleRunNowForSchedule(storage, 'usr_b', 'prj_1', 'psc_1', newRevRunNow, 2500);

  // Reload for usr_a sees only usr_a entries with uncertain: true
  const reloadedCreateA = loadPendingScheduleCreateForProject(storage, 'usr_a', 'prj_1');
  assert.equal(reloadedCreateA.requestId, 'pscr_fixed_1');
  assert.equal(reloadedCreateA.uncertain, true);
  assert.deepEqual(reloadedCreateA.payload, firstCreate.payload);

  const reloadedCreateB = loadPendingScheduleCreateForProject(storage, 'usr_b', 'prj_1');
  assert.equal(reloadedCreateB.requestId, 'pscr_fixed_2');
  assert.equal(loadPendingScheduleCreateForProject(storage, 'usr_a', 'prj_other'), null);

  const runNowMapA = loadPendingScheduleRunNowMapForProject(storage, 'usr_a', 'prj_1');
  assert.deepEqual(Object.keys(runNowMapA).sort(), ['psc_1', 'psc_2']);
  assert.equal(runNowMapA.psc_1.requestId, 'psrn_fixed_1');
  assert.equal(runNowMapA.psc_1.expectedRevision, 2);
  assert.equal(runNowMapA.psc_1.uncertain, true);
  assert.equal(runNowMapA.psc_2.requestId, 'psrn_fixed_2');

  const singleRunNowA = loadPendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_1');
  assert.equal(singleRunNowA.requestId, 'psrn_fixed_1');
  const singleRunNowB = loadPendingScheduleRunNowForSchedule(storage, 'usr_b', 'prj_1', 'psc_1');
  assert.equal(singleRunNowB.requestId, 'psrn_fixed_2');

  // Conditional removal ignores mismatched expectedRequestId
  removePendingScheduleCreateForProject(storage, 'usr_a', 'prj_1', 'pscr_wrong');
  assert.ok(loadPendingScheduleCreateForProject(storage, 'usr_a', 'prj_1'));
  removePendingScheduleCreateForProject(storage, 'usr_a', 'prj_1', 'pscr_fixed_1');
  assert.equal(loadPendingScheduleCreateForProject(storage, 'usr_a', 'prj_1'), null);

  removePendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_1', 'psrn_wrong');
  assert.ok(loadPendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_1'));
  removePendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_1', 'psrn_fixed_1');
  assert.equal(loadPendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_1'), null);
  assert.ok(loadPendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_2'));

  // Corrupt / tampered storage values are safely ignored
  storage.setItem(PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX + 'usr_bad', '{not-json');
  assert.deepEqual(loadPendingScheduleCreateStorage(storage, 'usr_bad'), []);
  storage.setItem(
    PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX + 'usr_tampered',
    JSON.stringify([
      {
        userId: 'usr_other',
        projectId: 'prj_1',
        requestId: 'pscr_x',
        fingerprint: '{}',
        createdAt: 1,
        payload: firstCreate.payload,
      },
      {
        userId: 'usr_tampered',
        projectId: 'prj_1',
        requestId: 'pscr_valid_clean',
        fingerprint: 'stale',
        createdAt: 2,
        payload: { ...firstCreate.payload, requestId: 'pscr_valid_clean', injected: 'strip-me' },
      },
    ]),
  );
  const sanitizedCreate = loadPendingScheduleCreateStorage(storage, 'usr_tampered');
  assert.equal(sanitizedCreate.length, 1);
  assert.equal('injected' in sanitizedCreate[0].payload, false);

  storage.setItem(
    PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX + 'usr_tampered',
    JSON.stringify([
      {
        userId: 'usr_tampered',
        projectId: 'prj_1',
        scheduleId: 'psc_1',
        requestId: 'psrn_mismatch',
        expectedRevision: 2,
        createdAt: 1,
        payload: { requestId: 'psrn_mismatch', expectedRevision: 99 },
      },
    ]),
  );
  assert.deepEqual(loadPendingScheduleRunNowStorage(storage, 'usr_tampered'), []);

  // Unified clearPendingScheduleStorage (single user vs all users)
  storage.setItem('unrelated.storage.key', 'keep-me');
  upsertPendingScheduleCreateForProject(storage, 'usr_a', 'prj_1', firstCreate, 3000);
  clearPendingScheduleStorage(storage, 'usr_a');
  assert.equal(loadPendingScheduleCreateForProject(storage, 'usr_a', 'prj_1'), null);
  assert.equal(loadPendingScheduleRunNowForSchedule(storage, 'usr_a', 'prj_1', 'psc_2'), null);
  // usr_b untouched when clearing usr_a
  assert.ok(loadPendingScheduleCreateForProject(storage, 'usr_b', 'prj_1'));
  assert.ok(loadPendingScheduleRunNowForSchedule(storage, 'usr_b', 'prj_1', 'psc_1'));
  // Global logout cleanup clears all users for BOTH prefixes, keeping unrelated keys
  clearPendingScheduleStorage(storage);
  assert.equal(loadPendingScheduleCreateForProject(storage, 'usr_b', 'prj_1'), null);
  assert.equal(loadPendingScheduleRunNowForSchedule(storage, 'usr_b', 'prj_1', 'psc_1'), null);
  assert.equal(storage.getItem('unrelated.storage.key'), 'keep-me');
}

// 8. Mock fetch contract tests for ALL 6 API endpoints + normalization + replay + error paths
const originalFetch = globalThis.fetch;
try {
  const calls = [];
  let nextResponse = () => ({ ok: true, status: 200, text: async () => '{}' });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return nextResponse(url, init);
  };

  // listProjectSchedules (with & without beforeId, normalization of omitted nextAt)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        schedules: [
          {
            id: 'psc_2',
            projectId: 'prj_1',
            taskId: 'ptk_1',
            requirementVersion: 1,
            prompt: '',
            maxTurns: 2,
            intervalSeconds: 3600,
            revision: 1,
            enabled: false,
            createdAt: 1735689600,
          },
          {
            id: 'psc_1',
            projectId: 'prj_1',
            taskId: 'ptk_2',
            requirementVersion: 0,
            prompt: 'Check',
            maxTurns: 3,
            intervalSeconds: 1800,
            revision: 4,
            enabled: true,
            nextAt: 1735691400,
            createdAt: 1735689000,
          },
        ],
        nextBeforeId: 'psc_1',
      }),
  });
  const schedPage = await listProjectSchedules('prj_1');
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/schedules');
  assert.equal(calls.at(-1).init.method, 'GET');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.body, undefined);
  assert.equal(schedPage.schedules.length, 2);
  assert.equal(schedPage.nextBeforeId, 'psc_1');
  assert.equal('nextAt' in schedPage.schedules[0], false);
  assert.equal(schedPage.schedules[1].nextAt, 1735691400);

  const controller = new AbortController();
  await listProjectSchedules('prj/1', ' psc_1 ', controller.signal);
  assert.equal(calls.at(-1).url, '/api/projects/prj%2F1/schedules?beforeId=psc_1');
  assert.equal(calls.at(-1).init.signal, controller.signal);

  // createProjectSchedule: 201 created vs 200 replay + 409 PROJECT_SCHEDULE_REQUEST_CONFLICT
  const sampleSchedule = {
    id: 'psc_new',
    projectId: 'prj_1',
    taskId: 'ptk_1',
    requirementVersion: 1,
    prompt: 'Review artifact',
    maxTurns: 2,
    intervalSeconds: 3600,
    revision: 1,
    enabled: false,
    createdAt: 1735689700,
  };
  nextResponse = () => ({
    ok: true,
    status: 201,
    text: async () => JSON.stringify({ schedule: sampleSchedule }),
  });
  const created = await createProjectSchedule('prj_1', {
    taskId: ' ptk_1 ',
    requirementVersion: 1,
    prompt: ' Review artifact ',
    maxTurns: 2,
    intervalSeconds: 3600,
    enabled: false,
    requestId: ' pscr_1 ',
    extraField: 'drop-me',
  });
  assert.equal(created.replayed, false);
  assert.equal(created.schedule.id, 'psc_new');
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/schedules');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    taskId: 'ptk_1',
    requirementVersion: 1,
    prompt: 'Review artifact',
    maxTurns: 2,
    intervalSeconds: 3600,
    enabled: false,
    requestId: 'pscr_1',
  });

  // Replay 200 (even when schedule revision was later incremented to 2)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ schedule: { ...sampleSchedule, revision: 2, enabled: true, nextAt: 1735693300 } }),
  });
  const replayed = await createProjectSchedule('prj_1', {
    taskId: 'ptk_1',
    requirementVersion: 1,
    prompt: 'Review artifact',
    maxTurns: 2,
    intervalSeconds: 3600,
    enabled: false,
    requestId: 'pscr_1',
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.schedule.id, 'psc_new');
  assert.equal(replayed.schedule.revision, 2);

  // 409 PROJECT_SCHEDULE_REQUEST_CONFLICT
  nextResponse = () => ({
    ok: false,
    status: 409,
    text: async () =>
      JSON.stringify({
        code: 'PROJECT_SCHEDULE_REQUEST_CONFLICT',
        message: 'the request id belongs to a different schedule',
      }),
  });
  await assert.rejects(
    () =>
      createProjectSchedule('prj_1', {
        taskId: 'ptk_1',
        requirementVersion: 1,
        prompt: 'Changed prompt',
        maxTurns: 2,
        intervalSeconds: 1200,
        enabled: false,
        requestId: 'pscr_1',
      }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'PROJECT_SCHEDULE_REQUEST_CONFLICT');
      assert.equal(classifyScheduleMutationError(err), 'definitive_conflict');
      return true;
    },
  );

  // updateProjectSchedule: NEVER implicitly includes requirementVersion
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        schedule: { ...sampleSchedule, revision: 2, enabled: true, nextAt: 1735693300 },
      }),
  });
  const updatedNoAdopt = await updateProjectSchedule('prj_1', 'psc_new', {
    expectedRevision: 1,
    enabled: true,
  });
  assert.equal(updatedNoAdopt.revision, 2);
  assert.equal(updatedNoAdopt.enabled, true);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/schedules/psc_new');
  assert.equal(calls.at(-1).init.method, 'PATCH');
  const sentUpdateNoAdopt = JSON.parse(calls.at(-1).init.body);
  assert.deepEqual(sentUpdateNoAdopt, { expectedRevision: 1, enabled: true });
  assert.equal('requirementVersion' in sentUpdateNoAdopt, false);

  // Explicit adoption via PATCH
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        schedule: {
          ...sampleSchedule,
          revision: 3,
          requirementVersion: 2,
          enabled: true,
          nextAt: 1735693300,
        },
      }),
  });
  const updatedWithAdopt = await updateProjectSchedule('prj_1', 'psc_new', {
    expectedRevision: 2,
    requirementVersion: 2,
    enabled: true,
  });
  assert.equal(updatedWithAdopt.requirementVersion, 2);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    expectedRevision: 2,
    requirementVersion: 2,
    enabled: true,
  });

  // listProjectScheduleOccurrences (pagination + normalization)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        occurrences: [
          {
            id: 'pso_2',
            scheduleId: 'psc_new',
            scheduleRevision: 3,
            requirementVersion: 2,
            prompt: 'Review artifact',
            maxTurns: 2,
            state: 'deferred',
            reason: 'RUN_ACTIVE',
            createdAt: 1735690100,
            nextAttemptAt: 1735690160,
            attempts: 0,
          },
          {
            id: 'pso_1',
            scheduleId: 'psc_new',
            scheduleRevision: 2,
            scheduledAt: 1735690000,
            requirementVersion: 1,
            prompt: 'Review artifact',
            maxTurns: 2,
            state: 'accepted',
            runId: 'run_88',
            promptSeq: 3,
            createdAt: 1735690000,
            attempts: 1,
          },
        ],
        nextBeforeId: 'pso_1',
      }),
  });
  const occPage = await listProjectScheduleOccurrences('prj_1', 'psc_new', ' pso_10 ');
  assert.equal(
    calls.at(-1).url,
    '/api/projects/prj_1/schedules/psc_new/occurrences?beforeId=pso_10',
  );
  assert.equal(occPage.nextBeforeId, 'pso_1');
  assert.equal(occPage.occurrences.length, 2);
  assert.equal(isManualOccurrence(occPage.occurrences[0]), true);
  assert.equal(occPage.occurrences[0].reason, 'RUN_ACTIVE');
  assert.equal(occPage.occurrences[0].nextAttemptAt, 1735690160);
  assert.equal('runId' in occPage.occurrences[0], false);
  assert.equal(isManualOccurrence(occPage.occurrences[1]), false);
  assert.equal(occPage.occurrences[1].runId, 'run_88');
  assert.equal(occPage.occurrences[1].promptSeq, 3);
  assert.equal('reason' in occPage.occurrences[1], false);

  // runProjectScheduleNow: 202 created vs 200 replay
  const sampleManualOcc = {
    id: 'pso_manual_1',
    scheduleId: 'psc_new',
    scheduleRevision: 3,
    requirementVersion: 2,
    prompt: 'Review artifact',
    maxTurns: 2,
    state: 'pending',
    createdAt: 1735690200,
    nextAttemptAt: 1735690200,
    attempts: 0,
  };
  nextResponse = () => ({
    ok: true,
    status: 202,
    text: async () => JSON.stringify({ occurrence: sampleManualOcc }),
  });
  const queued = await runProjectScheduleNow('prj_1', 'psc_new', {
    requestId: ' psrn_1 ',
    expectedRevision: 3,
  });
  assert.equal(queued.replayed, false);
  assert.equal(queued.occurrence.id, 'pso_manual_1');
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/schedules/psc_new/run-now');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    requestId: 'psrn_1',
    expectedRevision: 3,
  });

  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ occurrence: sampleManualOcc }),
  });
  const queuedReplay = await runProjectScheduleNow('prj_1', 'psc_new', {
    requestId: 'psrn_1',
    expectedRevision: 3,
  });
  assert.equal(queuedReplay.replayed, true);
  assert.equal(queuedReplay.occurrence.id, 'pso_manual_1');

  // cancelProjectScheduleOccurrence MUST send NO body and NO Content-Type header
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        occurrence: {
          ...sampleManualOcc,
          state: 'canceled',
          nextAttemptAt: 0,
          reason: 'CANCELED_BY_OWNER',
        },
      }),
  });
  const canceled = await cancelProjectScheduleOccurrence('prj_1', 'psc_new', 'pso_manual_1');
  assert.equal(canceled.state, 'canceled');
  assert.equal(canceled.reason, 'CANCELED_BY_OWNER');
  assert.equal('nextAttemptAt' in canceled, false);
  assert.equal(
    calls.at(-1).url,
    '/api/projects/prj_1/schedules/psc_new/occurrences/pso_manual_1/cancel',
  );
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.body, undefined);
  assert.equal(calls.at(-1).init.headers, undefined);

  // Older-Hub plain-text 404 vs modern-Hub JSON 404 { code: 'NOT_FOUND' }
  nextResponse = () => ({
    ok: false,
    status: 404,
    text: async () => '404 page not found\n',
  });
  await assert.rejects(
    () => listProjectSchedules('prj_1'),
    (err) => {
      assert.equal(isProjectSchedulesUnsupportedError(err), true);
      assert.equal(
        describeProjectScheduleError(err, projectSchedulesText.en),
        projectSchedulesText.en.unsupportedDescription,
      );
      assert.equal(
        describeProjectScheduleError(err, projectSchedulesText.zh),
        projectSchedulesText.zh.unsupportedDescription,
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
    () => listProjectSchedules('prj_missing'),
    (err) => {
      assert.equal(isProjectSchedulesUnsupportedError(err), false);
      assert.equal(
        describeProjectScheduleError(err, projectSchedulesText.en),
        projectSchedulesText.en.errors.NOT_FOUND,
      );
      return true;
    },
  );
} finally {
  globalThis.fetch = originalFetch;
}

// 9. Complete bilingual EN/ZH i18n parity, terminology guard, and exhaustive describers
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

  const enLeaves = collectLeaves(projectSchedulesText.en);
  const zhLeaves = collectLeaves(projectSchedulesText.zh);
  assert.deepEqual(
    Object.keys(enLeaves).sort(),
    Object.keys(zhLeaves).sort(),
    'en and zh keys must match verbatim',
  );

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
        `${lang}.${key} must NEVER call a machine "Agent": ${value}`,
      );
    }
  }

  const requiredReasonCodes = [
    'CANCELED_BY_OWNER',
    'PROJECT_SCHEDULE_REVISION_CHANGED',
    'PROJECT_TASK_REVISION_CHANGED',
    'PROJECT_ARCHIVED',
    'AGENT_OFFLINE',
    'RUN_ACTIVE',
    'PROJECT_DIRECTORY_UNAVAILABLE',
    'PROJECT_TASK_RUNTIME_UNAVAILABLE',
    'PROJECT_TASK_HISTORY_MISSING',
    'PROJECT_TASK_REQUEST_CONFLICT',
    'PROJECT_TASK_RECEIPT_UNCONFIRMED',
    'WORKSPACE_CONFLICT',
    'PROJECT_PARTICIPANT_CONFLICT',
    'ORCHESTRATION_CAPABILITY_UNAVAILABLE',
    'NOT_FOUND',
    'STORE_ERROR',
  ];

  const requiredErrorCodes = [
    'BAD_PROJECT_SCHEDULE',
    'PROJECT_SCHEDULE_REVISION_CHANGED',
    'PROJECT_SCHEDULE_PAUSED',
    'PROJECT_SCHEDULE_OCCURRENCE_CLOSED',
    'PROJECT_SCHEDULE_REQUEST_CONFLICT',
    'PROJECT_SCHEDULE_UNBOUNDED_RUN',
    'REVISION_CONFLICT',
    'PROJECT_ARCHIVED',
    'NOT_FOUND',
    'BAD_CURSOR',
    'BAD_REQUEST',
    'STORE_ERROR',
    'UNAUTHORIZED',
    'NETWORK_ERROR',
    'UNKNOWN_ERROR',
  ];

  for (const lang of ['en', 'zh']) {
    const copy = projectSchedulesText[lang];

    for (const state of PROJECT_SCHEDULE_OCCURRENCE_STATES) {
      assert.equal(describeScheduleOccurrenceState(state, copy), copy.occurrenceStates[state]);
    }
    assert.equal(describeScheduleOccurrenceState('custom_state', copy), 'custom_state');

    for (const unit of SCHEDULE_INTERVAL_UNITS) {
      assert.ok(copy.intervalUnits[unit].trim().length > 0);
    }

    for (const reason of requiredReasonCodes) {
      assert.equal(
        describeScheduleOccurrenceReason(reason, copy),
        copy.reasons[reason],
        `missing ${lang} reason mapping for ${reason}`,
      );
    }
    assert.equal(describeScheduleOccurrenceReason('', copy), '');
    assert.equal(describeScheduleOccurrenceReason(undefined, copy), '');
    assert.equal(describeScheduleOccurrenceReason('FUTURE_REASON_CODE', copy), 'FUTURE_REASON_CODE');

    for (const code of requiredErrorCodes) {
      const err = new ProjectWorkApiError('raw backend message', 409, code);
      assert.equal(
        describeProjectScheduleError(err, copy),
        copy.errors[code],
        `missing ${lang} error mapping for ${code}`,
      );
    }

    assert.equal(
      describeProjectScheduleError(new ProjectWorkApiError('nope', 401, 'INVALID_TOKEN'), copy),
      copy.errors.UNAUTHORIZED,
    );
    assert.equal(
      describeProjectScheduleError(new ProjectWorkApiError('HTTP 405', 405), copy),
      copy.unsupportedDescription,
    );
    assert.equal(
      describeProjectScheduleError(new ProjectWorkApiError('boom', 503), copy),
      copy.errors.STORE_ERROR,
    );
    assert.equal(
      describeProjectScheduleError(new TypeError('Failed to fetch'), copy),
      copy.errors.NETWORK_ERROR,
    );
    assert.equal(
      describeProjectScheduleError(new Error('Custom error'), copy),
      'Custom error',
    );
    assert.equal(describeProjectScheduleError(null, copy), copy.errors.UNKNOWN_ERROR);

    for (const validationCode of Object.keys(copy.validation)) {
      assert.equal(
        describeProjectScheduleValidation(validationCode, copy),
        copy.validation[validationCode],
      );
    }
    assert.equal(describeProjectScheduleValidation(null, copy), null);
  }
}

console.log(
  'Project Schedules protocol, validation, idempotency, persistence, refresh safety, i18n, and API contract checks passed.',
);
