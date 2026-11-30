import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const compile = (file) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

const dataURL = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

// Standalone transpile verification: projectScheduleDeepLink.ts, actionInbox.ts, actionInboxI18n.ts
// must have ZERO runtime relative imports.
const deepLinkCompiled = compile('./src/app/lib/projectScheduleDeepLink.ts');
assert.equal(
  /\bfrom\s+['"]\./.test(deepLinkCompiled),
  false,
  'projectScheduleDeepLink.ts must not emit runtime relative imports',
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

const projectWorkUrl = dataURL(compile('./src/app/lib/projectWork.ts'));
const projectWorkI18nCode = compile('./src/app/lib/projectWorkI18n.ts').replace(
  /['"]\.\/projectWork['"]/g,
  JSON.stringify(projectWorkUrl),
);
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

const deepLink = await import(dataURL(deepLinkCompiled));
const projectWork = await import(projectWorkUrl);
const projectSchedules = await import(projectSchedulesUrl);
const projectWorkI18n = await import(dataURL(projectWorkI18nCode));
const actionInbox = await import(dataURL(actionInboxCompiled));
const actionInboxI18n = await import(dataURL(actionInboxI18nCompiled));
const projectSchedulesI18n = await import(dataURL(projectSchedulesI18nCode));

const {
  PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES,
  hasScheduleDeepLinkTarget,
  buildScheduleDeepLinkScopeKey,
  resolveScheduleDeepLinkState,
  createDeepLinkScanBudget,
  syncDeepLinkScanBudget,
  remainingDeepLinkScanPages,
  canRequestNextDeepLinkPage,
  consumeDeepLinkScanPage,
  settleDeepLinkScanBudget,
} = deepLink;

// 1. Constants & pure helpers
assert.equal(PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES, 10);

assert.equal(hasScheduleDeepLinkTarget(undefined, undefined), false);
assert.equal(hasScheduleDeepLinkTarget('', '   '), false);
assert.equal(hasScheduleDeepLinkTarget('psc_1', ''), true);
assert.equal(hasScheduleDeepLinkTarget('', 'pso_1'), true);
assert.equal(hasScheduleDeepLinkTarget('psc_1', 'pso_1'), true);

const keyA = buildScheduleDeepLinkScopeKey(' usr_1 ', ' prj_1 ', ' ptk_1 ', ' psc_1 ', ' pso_1 ');
const keyB = buildScheduleDeepLinkScopeKey('usr_2', 'prj_1', 'ptk_1', 'psc_1', 'pso_1');
const keyC = buildScheduleDeepLinkScopeKey('usr_1', 'prj_2', 'ptk_1', 'psc_1', 'pso_1');
assert.equal(keyA, 'usr_1|prj_1|ptk_1|psc_1|pso_1');
assert.notEqual(keyA, keyB, 'scope key must isolate different user accounts');
assert.notEqual(keyA, keyC, 'scope key must isolate different projects');

// Fixtures for resolveScheduleDeepLinkState
const scheduleTask1 = {
  id: 'psc_task1',
  projectId: 'prj_main',
  taskId: 'ptk_1',
  requirementVersion: 2,
  prompt: 'Run nightly verification',
  maxTurns: 4,
  intervalSeconds: 3600,
  enabled: false,
  revision: 3,
  nextRunAt: 0,
  createdAt: 1764500000,
  updatedAt: 1764500100,
};

const scheduleTask1Other = {
  id: 'psc_task1_other',
  projectId: 'prj_main',
  taskId: 'ptk_1',
  requirementVersion: 2,
  prompt: 'Another schedule for the exact same task',
  maxTurns: 2,
  intervalSeconds: 1800,
  enabled: true,
  revision: 1,
  nextRunAt: 1764505000,
  createdAt: 1764500010,
  updatedAt: 1764500010,
};

const scheduleForeignProject = {
  id: 'psc_cross_project',
  projectId: 'prj_other',
  taskId: 'ptk_1',
  requirementVersion: 1,
  prompt: 'Belongs to another project',
  maxTurns: 2,
  intervalSeconds: 3600,
  enabled: true,
  revision: 1,
  nextRunAt: 1764506000,
  createdAt: 1764500020,
  updatedAt: 1764500020,
};

const occTarget = {
  id: 'pso_blocked_1',
  scheduleId: 'psc_task1',
  projectId: 'prj_main',
  taskId: 'ptk_1',
  scheduleRevision: 3,
  requirementVersion: 2,
  trigger: 'scheduled',
  state: 'blocked',
  reason: 'PROJECT_TASK_REVISION_CHANGED',
  scheduledAt: 1764500000,
  createdAt: 1764500005,
  updatedAt: 1764500006,
  attempts: 1,
  maxTurns: 4,
};

const occOther = {
  id: 'pso_accepted_0',
  scheduleId: 'psc_task1',
  projectId: 'prj_main',
  taskId: 'ptk_1',
  scheduleRevision: 2,
  requirementVersion: 2,
  trigger: 'scheduled',
  state: 'accepted',
  reason: '',
  scheduledAt: 1764496400,
  createdAt: 1764496405,
  updatedAt: 1764496410,
  attempts: 1,
  maxTurns: 4,
};

const occWrongSchedule = {
  id: 'pso_foreign_sched',
  scheduleId: 'psc_task1_other',
  projectId: 'prj_main',
  taskId: 'ptk_1',
  scheduleRevision: 1,
  requirementVersion: 2,
  trigger: 'manual',
  state: 'deferred',
  reason: 'AGENT_OFFLINE',
  scheduledAt: 1764500000,
  createdAt: 1764500005,
  updatedAt: 1764500006,
  attempts: 2,
  maxTurns: 2,
};

function makeInput(overrides = {}) {
  return {
    projectId: 'prj_main',
    taskId: 'ptk_1',
    scheduleId: 'psc_task1',
    occurrenceId: 'pso_blocked_1',
    taskResolutionState: 'found',
    schedules: [scheduleTask1, scheduleTask1Other],
    schedulesLoading: false,
    schedulesResolvingPages: false,
    schedulesHasMore: false,
    schedulesUnsupported: false,
    schedulesError: false,
    occurrencesByScheduleId: {
      psc_task1: {
        items: [occTarget, occOther],
        nextBeforeId: '',
        loading: false,
        loadingMore: false,
        loaded: true,
        error: false,
      },
    },
    occurrencesResolvingPages: false,
    ...overrides,
  };
}

const seenStatuses = new Set();
function checkStatus(res, expectedStatus) {
  assert.equal(res.status, expectedStatus);
  seenStatuses.add(res.status);
  return res;
}

// 2. Exhaustive verification of ALL 14 ScheduleDeepLinkStatus values

// Status 1: idle
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ scheduleId: '  ', occurrenceId: '' })),
    'idle',
  );
  assert.equal(res.active, false);
  assert.equal(res.matchedSchedule, null);
  assert.equal(res.matchedOccurrence, null);
  assert.equal(res.shouldHighlightSchedule, false);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 2: unsupported (older Hub without /schedules)
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ schedulesUnsupported: true })),
    'unsupported',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, null);
  assert.equal(res.matchedOccurrence, null);
  assert.equal(res.shouldHighlightSchedule, false);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 3: incomplete (occurrenceId without scheduleId)
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ scheduleId: '', occurrenceId: 'pso_blocked_1' })),
    'incomplete',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, null);
  assert.equal(res.matchedOccurrence, null);
  assert.equal(res.shouldHighlightSchedule, false);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 4: resolving (all resolving sub-paths)
{
  // 4a. taskResolutionState === 'loading'
  const rTask = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ taskResolutionState: 'loading' })),
    'resolving',
  );
  assert.equal(rTask.active, true);
  assert.equal(rTask.matchedSchedule, null);
  assert.equal(rTask.shouldHighlightSchedule, false);

  // 4b. schedulesLoading === true when target schedule not yet loaded
  const rSchedLoad = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ schedules: [], schedulesLoading: true })),
    'resolving',
  );
  assert.equal(rSchedLoad.matchedSchedule, null);
  assert.equal(rSchedLoad.shouldHighlightSchedule, false);

  // 4c. schedulesResolvingPages === true
  const rSchedPages = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({ schedules: [scheduleTask1Other], schedulesResolvingPages: true, schedulesHasMore: true }),
    ),
    'resolving',
  );
  assert.equal(rSchedPages.matchedSchedule, null);

  // 4d. exact schedule confirmed, occurrence not yet loaded (missing snapshot / loading / loadingMore / resolving pages)
  for (const occOverride of [
    { occurrencesByScheduleId: {} },
    {
      occurrencesByScheduleId: {
        psc_task1: { items: [], nextBeforeId: '', loading: true, loadingMore: false, loaded: false, error: false },
      },
    },
    {
      occurrencesByScheduleId: {
        psc_task1: { items: [occOther], nextBeforeId: 'cur_1', loading: false, loadingMore: true, loaded: true, error: false },
      },
    },
    {
      occurrencesByScheduleId: {
        psc_task1: { items: [occOther], nextBeforeId: 'cur_1', loading: false, loadingMore: false, loaded: true, error: false },
      },
      occurrencesResolvingPages: true,
    },
    {
      occurrencesByScheduleId: {
        psc_task1: { items: [], nextBeforeId: '', loading: false, loadingMore: false, loaded: false, error: false },
      },
    },
  ]) {
    const rOcc = checkStatus(resolveScheduleDeepLinkState(makeInput(occOverride)), 'resolving');
    assert.equal(rOcc.matchedSchedule, scheduleTask1);
    assert.equal(rOcc.shouldHighlightSchedule, true);
    assert.equal(rOcc.matchedOccurrence, null);
    assert.equal(rOcc.shouldHighlightOccurrence, false);
  }
}

// Status 5: task_not_found
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ taskResolutionState: 'not_found' })),
    'task_not_found',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, null, 'must never match schedule when linked task does not exist');
  assert.equal(res.shouldHighlightSchedule, false);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 6: task_not_loaded
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ taskResolutionState: 'not_loaded' })),
    'task_not_loaded',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, null, 'must never match schedule before task ownership is confirmed');
  assert.equal(res.shouldHighlightSchedule, false);
}

// Status 7: task_mismatch (CRITICAL: schedule belongs to a different task -> NEVER highlights!)
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        taskId: 'ptk_different_task',
        scheduleId: 'psc_task1',
        occurrenceId: 'pso_blocked_1',
        taskResolutionState: 'found',
      }),
    ),
    'task_mismatch',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, null);
  assert.equal(res.matchedOccurrence, null);
  assert.equal(res.shouldHighlightSchedule, false);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 8: schedule_not_found (CRITICAL: another schedule for the SAME task exists -> STILL null, NEVER hops!)
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        taskId: 'ptk_1',
        scheduleId: 'psc_missing_foreign',
        occurrenceId: 'pso_blocked_1',
        schedules: [scheduleTask1, scheduleTask1Other],
        schedulesHasMore: false,
      }),
    ),
    'schedule_not_found',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, null, 'must never hop to another schedule owned by the same task');
  assert.equal(res.matchedOccurrence, null);
  assert.equal(res.shouldHighlightSchedule, false);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 9: schedule_not_loaded
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        scheduleId: 'psc_page_15',
        schedules: [scheduleTask1, scheduleTask1Other],
        schedulesHasMore: true,
      }),
    ),
    'schedule_not_loaded',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, null);
  assert.equal(res.shouldHighlightSchedule, false);
}

// Status 10: schedule_error (both schedulesError AND taskResolutionState === 'error')
{
  const rSchedErr = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        schedules: [],
        schedulesError: true,
      }),
    ),
    'schedule_error',
  );
  assert.equal(rSchedErr.matchedSchedule, null);
  assert.equal(rSchedErr.shouldHighlightSchedule, false);

  const rTaskErr = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        taskResolutionState: 'error',
      }),
    ),
    'schedule_error',
  );
  assert.equal(rTaskErr.matchedSchedule, null);
  assert.equal(rTaskErr.shouldHighlightSchedule, false);
}

// Status 11: occurrence_not_found (CRITICAL: schedule has other occurrences -> matchedOccurrence: null, NEVER hops!)
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        occurrenceId: 'pso_stale_deleted',
        occurrencesByScheduleId: {
          psc_task1: {
            items: [occTarget, occOther],
            nextBeforeId: '',
            loading: false,
            loadingMore: false,
            loaded: true,
            error: false,
          },
        },
      }),
    ),
    'occurrence_not_found',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, scheduleTask1);
  assert.equal(res.shouldHighlightSchedule, true);
  assert.equal(res.matchedOccurrence, null, 'must never hop to another occurrence on the same schedule');
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 12: occurrence_not_loaded
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        occurrenceId: 'pso_page_15',
        occurrencesByScheduleId: {
          psc_task1: {
            items: [occOther],
            nextBeforeId: 'pso_cursor_10',
            loading: false,
            loadingMore: false,
            loaded: true,
            error: false,
          },
        },
      }),
    ),
    'occurrence_not_loaded',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, scheduleTask1);
  assert.equal(res.shouldHighlightSchedule, true);
  assert.equal(res.matchedOccurrence, null);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 13: occurrence_error
{
  const res = checkStatus(
    resolveScheduleDeepLinkState(
      makeInput({
        occurrenceId: 'pso_missing_on_err',
        occurrencesByScheduleId: {
          psc_task1: {
            items: [occOther],
            nextBeforeId: '',
            loading: false,
            loadingMore: false,
            loaded: false,
            error: true,
          },
        },
      }),
    ),
    'occurrence_error',
  );
  assert.equal(res.active, true);
  assert.equal(res.matchedSchedule, scheduleTask1);
  assert.equal(res.shouldHighlightSchedule, true);
  assert.equal(res.matchedOccurrence, null);
  assert.equal(res.shouldHighlightOccurrence, false);
}

// Status 14: resolved (with occurrenceId, without occurrenceId, and without taskId)
{
  const rFull = checkStatus(resolveScheduleDeepLinkState(makeInput()), 'resolved');
  assert.equal(rFull.active, true);
  assert.equal(rFull.matchedSchedule, scheduleTask1);
  assert.equal(rFull.matchedOccurrence, occTarget);
  assert.equal(rFull.shouldHighlightSchedule, true);
  assert.equal(rFull.shouldHighlightOccurrence, true);

  const rScheduleOnly = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ occurrenceId: '' })),
    'resolved',
  );
  assert.equal(rScheduleOnly.active, true);
  assert.equal(rScheduleOnly.matchedSchedule, scheduleTask1);
  assert.equal(rScheduleOnly.matchedOccurrence, null);
  assert.equal(rScheduleOnly.shouldHighlightSchedule, true);
  assert.equal(rScheduleOnly.shouldHighlightOccurrence, false);

  const rNoTask = checkStatus(
    resolveScheduleDeepLinkState(makeInput({ taskId: '', taskResolutionState: 'none' })),
    'resolved',
  );
  assert.equal(rNoTask.matchedSchedule, scheduleTask1);
  assert.equal(rNoTask.matchedOccurrence, occTarget);
  assert.equal(rNoTask.shouldHighlightSchedule, true);
  assert.equal(rNoTask.shouldHighlightOccurrence, true);
}

// Verify every single one of the 14 statuses was exercised!
assert.deepEqual(
  Array.from(seenStatuses).sort(),
  [
    'idle',
    'incomplete',
    'occurrence_error',
    'occurrence_not_found',
    'occurrence_not_loaded',
    'resolved',
    'resolving',
    'schedule_error',
    'schedule_not_found',
    'schedule_not_loaded',
    'task_mismatch',
    'task_not_found',
    'task_not_loaded',
    'unsupported',
  ],
  'all 14 ScheduleDeepLinkStatus values must be tested',
);

// 3. Cross-project schedule & cross-schedule occurrence rejection
{
  const crossProjectRes = resolveScheduleDeepLinkState(
    makeInput({
      projectId: 'prj_main',
      taskId: 'ptk_1',
      scheduleId: 'psc_cross_project',
      occurrenceId: 'pso_blocked_1',
      schedules: [scheduleForeignProject],
      schedulesHasMore: false,
    }),
  );
  assert.equal(crossProjectRes.status, 'schedule_not_found');
  assert.equal(crossProjectRes.matchedSchedule, null, 'must reject schedule owned by another project');
  assert.equal(crossProjectRes.shouldHighlightSchedule, false);

  const crossScheduleOccRes = resolveScheduleDeepLinkState(
    makeInput({
      scheduleId: 'psc_task1',
      occurrenceId: 'pso_foreign_sched',
      occurrencesByScheduleId: {
        psc_task1: {
          items: [occWrongSchedule, occOther],
          nextBeforeId: '',
          loading: false,
          loadingMore: false,
          loaded: true,
          error: false,
        },
      },
    }),
  );
  assert.equal(crossScheduleOccRes.status, 'occurrence_not_found');
  assert.equal(crossScheduleOccRes.matchedSchedule, scheduleTask1);
  assert.equal(crossScheduleOccRes.matchedOccurrence, null, 'must reject occurrence owned by another schedule');
  assert.equal(crossScheduleOccRes.shouldHighlightOccurrence, false);

  const noProjectOwner = resolveScheduleDeepLinkState(
    makeInput({ schedules: [{ ...scheduleTask1, projectId: '' }] }),
  );
  assert.equal(noProjectOwner.status, 'schedule_not_found');
  assert.equal(noProjectOwner.matchedSchedule, null);
  assert.equal(noProjectOwner.shouldHighlightSchedule, false);

  const noScheduleOwner = resolveScheduleDeepLinkState(
    makeInput({
      occurrencesByScheduleId: {
        psc_task1: {
          items: [{ ...occTarget, scheduleId: '' }],
          nextBeforeId: '',
          loading: false,
          loadingMore: false,
          loaded: true,
          error: false,
        },
      },
    }),
  );
  assert.equal(noScheduleOwner.status, 'occurrence_not_found');
  assert.equal(noScheduleOwner.matchedOccurrence, null);
  assert.equal(noScheduleOwner.shouldHighlightOccurrence, false);
}

// 4. End-to-end pure pipeline: Inbox snapshot -> Item targetPath -> parseProjectWorkPath -> resolveScheduleDeepLinkState
{
  const snap = actionInbox.normalizeActionInboxSnapshot({
    interactions: [],
    deliveries: [],
    scheduleIssues: [
      {
        projectId: 'prj_main',
        projectName: 'Core Proof',
        taskId: 'ptk_1',
        taskTitle: 'Verify lemmas',
        scheduleId: 'psc_task1',
        occurrenceId: 'pso_blocked_1',
        requirementVersion: 2,
        state: 'blocked',
        reason: 'PROJECT_TASK_REVISION_CHANGED',
      },
    ],
  });
  const inboxItems = actionInbox.buildActionInboxItems(snap);
  assert.equal(inboxItems.length, 1);
  assert.equal(inboxItems[0].kind, 'schedule_issue');
  assert.equal(inboxItems[0].priority, 5);
  assert.equal(
    inboxItems[0].targetPath,
    '/work/projects/prj_main?task=ptk_1&schedule=psc_task1&occurrence=pso_blocked_1',
  );

  const parsedRoute = projectWork.parseProjectWorkPath(inboxItems[0].targetPath);
  assert.deepEqual(parsedRoute, {
    kind: 'project',
    projectId: 'prj_main',
    taskId: 'ptk_1',
    scheduleId: 'psc_task1',
    occurrenceId: 'pso_blocked_1',
  });

  const resolved = resolveScheduleDeepLinkState(
    makeInput({
      projectId: parsedRoute.projectId,
      taskId: parsedRoute.taskId,
      scheduleId: parsedRoute.scheduleId,
      occurrenceId: parsedRoute.occurrenceId,
    }),
  );
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.matchedSchedule?.id, 'psc_task1');
  assert.equal(resolved.matchedOccurrence?.id, 'pso_blocked_1');
  assert.equal(resolved.shouldHighlightSchedule, true);
  assert.equal(resolved.shouldHighlightOccurrence, true);
}

// 5. Complete EN/ZH parity, placeholder parity, terminology & brand hygiene across all 3 i18n modules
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
  ['actionInboxI18n', actionInboxI18n.actionInboxText.en, actionInboxI18n.actionInboxText.zh],
  ['projectSchedulesI18n', projectSchedulesI18n.projectSchedulesText.en, projectSchedulesI18n.projectSchedulesText.zh],
  ['projectWorkI18n', projectWorkI18n.projectWorkText.en, projectWorkI18n.projectWorkText.zh],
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
        `${moduleName}.${lang}.${key} must NEVER call a machine "Agent": ${val}`,
      );
    }
  }
}

// Verify localized reason descriptions for schedule issue codes (EN + ZH)
for (const code of ['PROJECT_TASK_REVISION_CHANGED', 'PROJECT_ARCHIVED', 'AGENT_OFFLINE']) {
  const enDesc = projectSchedulesI18n.describeScheduleOccurrenceReason(
    code,
    projectSchedulesI18n.projectSchedulesText.en,
  );
  const zhDesc = projectSchedulesI18n.describeScheduleOccurrenceReason(
    code,
    projectSchedulesI18n.projectSchedulesText.zh,
  );
  assert.ok(enDesc.length > code.length && enDesc !== code, `EN reason must localize ${code}`);
  assert.ok(zhDesc.length > 0 && zhDesc !== code, `ZH reason must localize ${code}`);
}
assert.equal(
  projectSchedulesI18n.describeScheduleOccurrenceReason(
    'Custom upstream message',
    projectSchedulesI18n.projectSchedulesText.en,
  ),
  'Custom upstream message',
);
assert.equal(
  projectSchedulesI18n.describeScheduleOccurrenceReason('', projectSchedulesI18n.projectSchedulesText.en),
  '',
);

// 6. Deep-link 10-page scan budget state machine (abort/restart persistence, silent refresh stability, explicit retry & route/account reset)
{
  const scopeKey1 = `${buildScheduleDeepLinkScopeKey('usr_1', 'prj_1', 'ptk_1', 'psc_1', 'occ_15')}|r:0`;
  let budget = createDeepLinkScanBudget();
  assert.equal(canRequestNextDeepLinkPage(budget), false, 'empty budget key cannot request pages');

  budget = syncDeepLinkScanBudget(budget, scopeKey1);
  assert.equal(budget.pagesRequested, 0);
  assert.equal(remainingDeepLinkScanPages(budget), 10);
  assert.equal(canRequestNextDeepLinkPage(budget), true);

  // Consume 4 pages, then simulate abort & effect restart for the SAME deep-link address + account.
  for (let i = 0; i < 4; i += 1) {
    budget = consumeDeepLinkScanPage(budget);
  }
  assert.equal(budget.pagesRequested, 4);
  assert.equal(remainingDeepLinkScanPages(budget), 6);
  assert.equal(budget.settled, false);

  // Syncing with the identical budget key preserves consumed count (no budget reset on abort/restart or silent refresh).
  budget = syncDeepLinkScanBudget(budget, scopeKey1);
  assert.equal(budget.pagesRequested, 4);
  assert.equal(remainingDeepLinkScanPages(budget), 6);

  // Consume remaining 6 pages -> total strictly capped at 10 and automatically settled.
  for (let i = 0; i < 6; i += 1) {
    assert.equal(canRequestNextDeepLinkPage(budget), true);
    budget = consumeDeepLinkScanPage(budget);
  }
  assert.equal(budget.pagesRequested, 10);
  assert.equal(remainingDeepLinkScanPages(budget), 0);
  assert.equal(budget.settled, true);
  assert.equal(canRequestNextDeepLinkPage(budget), false);

  // Unrelated reads / silent refreshes keeping the same key cannot re-open the budget.
  budget = syncDeepLinkScanBudget(budget, scopeKey1);
  assert.equal(canRequestNextDeepLinkPage(budget), false);

  // Explicit retry bumps retry gen -> brand-new 10-page budget.
  const retryKey = `${buildScheduleDeepLinkScopeKey('usr_1', 'prj_1', 'ptk_1', 'psc_1', 'occ_15')}|r:1`;
  budget = syncDeepLinkScanBudget(budget, retryKey);
  assert.equal(budget.pagesRequested, 0);
  assert.equal(budget.settled, false);
  assert.equal(canRequestNextDeepLinkPage(budget), true);

  // Explicit settle stops further auto-scans until route/account/retry changes.
  budget = consumeDeepLinkScanPage(budget);
  budget = settleDeepLinkScanBudget(budget);
  assert.equal(budget.pagesRequested, 1);
  assert.equal(budget.settled, true);
  assert.equal(canRequestNextDeepLinkPage(budget), false);

  // Account change or route change starts a fresh budget.
  const otherAccountKey = `${buildScheduleDeepLinkScopeKey('usr_2', 'prj_1', 'ptk_1', 'psc_1', 'occ_15')}|r:1`;
  budget = syncDeepLinkScanBudget(budget, otherAccountKey);
  assert.equal(budget.pagesRequested, 0);
  assert.equal(canRequestNextDeepLinkPage(budget), true);
}

// 7. First-page refresh merge preserves visited pages & cursors (including exactly one full page loaded!)
{
  const merge = projectWork.mergeFirstPageRefresh;
  assert.equal(projectSchedules.mergeFirstPageRefresh, merge, 'projectSchedules must re-export mergeFirstPageRefresh');

  // 7a. Initial load from empty state
  assert.deepEqual(
    merge([], '', [{ id: 'a' }, { id: 'b' }], 'b'),
    { items: [{ id: 'a' }, { id: 'b' }], nextBeforeId: 'b' },
  );

  // 7b. Exactly one full page loaded (length 2 === fresh length 2) + new item prepended -> preserves visited tail AND cursor!
  assert.deepEqual(
    merge(
      [{ id: 'i1', v: 1 }, { id: 'i2', v: 1 }],
      'i2',
      [{ id: 'i0', v: 1 }, { id: 'i1', v: 2 }],
      'i1',
    ),
    {
      items: [{ id: 'i0', v: 1 }, { id: 'i1', v: 2 }, { id: 'i2', v: 1 }],
      nextBeforeId: 'i2',
    },
    'exactly one full page loaded must preserve shifted tail item and original cursor',
  );

  // 7c. Exactly one full page loaded & exhausted (prevCursor === '') + 1 new item prepended -> stays exhausted!
  assert.deepEqual(
    merge(
      [{ id: 'i1', v: 1 }, { id: 'i2', v: 1 }],
      '',
      [{ id: 'i0', v: 1 }, { id: 'i1', v: 2 }],
      'i1',
    ),
    {
      items: [{ id: 'i0', v: 1 }, { id: 'i1', v: 2 }, { id: 'i2', v: 1 }],
      nextBeforeId: '',
    },
    'exhausted single full page must not resurrect load-more cursor after 1 item prepends',
  );

  // 7d. Multi-page loaded with remaining cursor -> preserves page 2+ items and deeper cursor
  assert.deepEqual(
    merge(
      [{ id: 'i1', v: 1 }, { id: 'i2', v: 1 }, { id: 'i3', v: 1 }],
      'i3',
      [{ id: 'i1', v: 2 }],
      'i1',
    ),
    {
      items: [{ id: 'i1', v: 2 }, { id: 'i2', v: 1 }, { id: 'i3', v: 1 }],
      nextBeforeId: 'i3',
    },
  );

  // 7e. Multi-page loaded & exhausted (prevCursor === '') -> preserves exhausted cursor
  assert.deepEqual(
    merge(
      [{ id: 'i1', v: 1 }, { id: 'i2', v: 1 }],
      '',
      [{ id: 'i1', v: 2 }],
      'i1',
    ),
    {
      items: [{ id: 'i1', v: 2 }, { id: 'i2', v: 1 }],
      nextBeforeId: '',
    },
  );

  // 7f. Single page unchanged (remaining cursor stays intact; server-exhausted adopts empty cursor)
  assert.deepEqual(
    merge(
      [{ id: 'i1', v: 1 }],
      'i1',
      [{ id: 'i1', v: 2 }],
      'i1',
    ),
    {
      items: [{ id: 'i1', v: 2 }],
      nextBeforeId: 'i1',
    },
    '1-item full page unchanged refresh must preserve remaining cursor',
  );
  assert.deepEqual(
    merge(
      [{ id: 'i1', v: 1 }],
      'i1',
      [{ id: 'i1', v: 2 }],
      '',
    ),
    {
      items: [{ id: 'i1', v: 2 }],
      nextBeforeId: '',
    },
  );

  // 7g. Completely disjoint fresh first page (both remaining cursor and previously exhausted) ->
  //     keeps visited items while using freshNextBeforeId so gap items stay reachable
  assert.deepEqual(
    merge(
      [{ id: 'i2', v: 1 }],
      'i2',
      [{ id: 'i0', v: 1 }],
      'i0',
    ),
    {
      items: [{ id: 'i0', v: 1 }, { id: 'i2', v: 1 }],
      nextBeforeId: 'i0',
    },
  );
  assert.deepEqual(
    merge(
      [{ id: 'i1', v: 1 }],
      '',
      [{ id: 'i0', v: 1 }],
      'i0',
    ),
    {
      items: [{ id: 'i0', v: 1 }, { id: 'i1', v: 1 }],
      nextBeforeId: 'i0',
    },
    '1-item exhausted page + prepend must preserve visited item and expose fresh cursor for gap safety',
  );

  const { items, nextBeforeId } = merge(
    [{ id: 'old', v: 1 }, { id: 'older', v: 1 }],
    'older',
    [{ id: 'new', v: 1 }],
    'new',
  );
  assert.deepEqual(
    projectWork.mergePageAfterCursor(items, nextBeforeId, [{ id: 'gap', v: 1 }, { id: 'old', v: 2 }]),
    [{ id: 'new', v: 1 }, { id: 'gap', v: 1 }, { id: 'old', v: 2 }, { id: 'older', v: 1 }],
    'a gap page must appear before cached older rows and update overlapping rows in server order',
  );
}

console.log('PB-10 Inbox schedule issues & deep-link logic checks passed: all 14 resolution statuses, strict no-hop/cross-project/cross-schedule invariants, 10-page scan budget, first-page refresh preservation, scope isolation, end-to-end URL pipeline, and EN/ZH terminology hygiene.');
