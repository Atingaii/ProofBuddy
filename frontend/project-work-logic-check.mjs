import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const compile = (file) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;

const dataURL = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

const projectWorkUrl = dataURL(compile('./src/app/lib/projectWork.ts'));
const i18nCode = compile('./src/app/lib/projectWorkI18n.ts').replace(
  /['"]\.\/projectWork['"]/g,
  JSON.stringify(projectWorkUrl),
);

const pw = await import(projectWorkUrl);
const i18n = await import(dataURL(i18nCode));

const {
  PROJECT_WORK_LIMITS,
  ProjectWorkApiError,
  projectWorkFetch,
  listProjectMachines,
  listProjects,
  createProject,
  getProjectWork,
  archiveProject,
  createRequirement,
  getRequirementHistory,
  reviseRequirement,
  createProjectTask,
  utf8ByteLength,
  isCleanAbsolutePath,
  directoryBasename,
  machineReportedDirs,
  isProjectArchived,
  mergeById,
  prependOrReplaceById,
  mergeRevisionsByVersion,
  tasksForRequirement,
  standaloneTasks,
  sanitizeAffectedTaskIds,
  parseProjectWorkPath,
  buildProjectWorkPath,
  buildCreateProjectPayload,
  buildCreateRequirementPayload,
  buildReviseRequirementPayload,
  buildCreateTaskPayload,
  validateCreateProjectInput,
  validateCreateRequirementInput,
  validateReviseRequirementInput,
  validateCreateTaskInput,
  formatWorkTimestamp,
} = pw;

const { projectWorkText, describeProjectWorkError, describeProjectWorkValidation } = i18n;

// 1. Constants parity with Go backend (internal/hub/project_work.go & internal/store/project_work.go)
assert.deepEqual(PROJECT_WORK_LIMITS, {
  TITLE_MAX_BYTES: 480,
  TEXT_MAX_BYTES: 32 * 1024,
  REASON_MAX_BYTES: 2560,
  CWD_MAX_BYTES: 4096,
  AFFECTED_TASKS_MAX: 500,
  PAGE_SIZE: 50,
});

// 2. UTF-8 multi-byte length checks (ASCII, 2-byte, 3-byte CJK, 4-byte emoji)
assert.equal(utf8ByteLength(''), 0);
assert.equal(utf8ByteLength('abc'), 3);
assert.equal(utf8ByteLength('é'), 2);
assert.equal(utf8ByteLength('中'), 3);
assert.equal(utf8ByteLength('🚀'), 4);
assert.equal(utf8ByteLength('中'.repeat(160)), 480);
assert.equal(utf8ByteLength('中'.repeat(161)), 483);
assert.equal(utf8ByteLength('🚀'.repeat(120)), 480);
assert.equal(utf8ByteLength('🚀'.repeat(121)), 484);
assert.equal(utf8ByteLength('中'.repeat(853) + 'a'), 2560);
assert.equal(utf8ByteLength('中'.repeat(854)), 2562);
assert.equal(utf8ByteLength('🚀'.repeat(640)), 2560);
assert.equal(utf8ByteLength('🚀'.repeat(641)), 2564);
assert.equal(utf8ByteLength('🚀'.repeat(8192)), 32768);
assert.equal(utf8ByteLength('🚀'.repeat(8192) + 'a'), 32769);

// 3. isCleanAbsolutePath edge cases matching Go filepath.IsAbs && filepath.Clean == p
for (const validPath of [
  '/',
  '/workspace',
  '/workspace/proof-bridge',
  '/.git',
  '/a/..hidden',
  '/tmp/项目/repo',
  '/' + 'a'.repeat(4095), // exactly 4096 bytes
  '/' + '中'.repeat(1365), // 1 + 4095 = 4096 bytes
]) {
  assert.equal(isCleanAbsolutePath(validPath), true, `expected valid path: ${validPath.slice(0, 40)}`);
}
for (const invalidPath of [
  '',
  'relative/path',
  './relative',
  '../parent',
  ' /leading-space',
  '/trailing/',
  '//',
  '//double-leading',
  '/a//b',
  '/.',
  '/..',
  '/a/./b',
  '/a/../b',
  '/a/.',
  '/a/..',
  '/has\0null',
  '/' + 'a'.repeat(4096), // 4097 bytes
  '/' + '中'.repeat(1366), // 4099 bytes
]) {
  assert.equal(isCleanAbsolutePath(invalidPath), false, `expected invalid path: ${JSON.stringify(invalidPath.slice(0, 40))}`);
}

// 4. directoryBasename, machineReportedDirs, isProjectArchived, formatWorkTimestamp
assert.equal(directoryBasename('/workspace/proof-bridge'), 'proof-bridge');
assert.equal(directoryBasename('/workspace/proof-bridge/'), 'proof-bridge');
assert.equal(directoryBasename('/workspace/proof-bridge///'), 'proof-bridge');
assert.equal(directoryBasename('/'), '/');
assert.equal(directoryBasename('///'), '/');
assert.equal(directoryBasename('  '), '');
assert.equal(directoryBasename('repo'), 'repo');

assert.deepEqual(machineReportedDirs(null), []);
assert.deepEqual(machineReportedDirs(undefined), []);
assert.deepEqual(machineReportedDirs({ workingDirs: [] }), []);
assert.deepEqual(
  machineReportedDirs({
    workingDirs: [' /repo/a ', '/repo/b', '', '   ', '/repo/a', '/repo/c'],
  }),
  ['/repo/a', '/repo/b', '/repo/c'],
);

assert.equal(isProjectArchived(null), false);
assert.equal(isProjectArchived(undefined), false);
assert.equal(isProjectArchived({ archivedAt: undefined }), false);
assert.equal(isProjectArchived({ archivedAt: 0 }), false);
assert.equal(isProjectArchived({ archivedAt: -1 }), false);
assert.equal(isProjectArchived({ archivedAt: 1735689600 }), true);

assert.equal(formatWorkTimestamp(0, 'en'), '');
assert.equal(formatWorkTimestamp(-10, 'zh'), '');
assert.equal(formatWorkTimestamp(Number.NaN, 'en'), '');
assert.ok(formatWorkTimestamp(1735689600, 'en').length > 0);
assert.ok(formatWorkTimestamp(1735689600, 'zh').length > 0);

// 5. Strict payload builders (assert exact Object.keys for Go DisallowUnknownFields)
{
  const payload = buildCreateProjectPayload({
    name: '  ProofBuddy Core  ',
    description: '  Tracked repo  ',
    agentId: '  agt_1  ',
    cwd: '  /workspace/core  ',
    extraUnknownField: 'must-be-dropped',
  });
  assert.deepEqual(Object.keys(payload).sort(), ['agentId', 'cwd', 'description', 'name']);
  assert.deepEqual(payload, {
    name: 'ProofBuddy Core',
    description: 'Tracked repo',
    agentId: 'agt_1',
    cwd: '/workspace/core',
  });
}

{
  const payload = buildCreateRequirementPayload({
    title: '  Auth tokens  ',
    specification: '  Rotate every 24h  ',
    projectId: 'must-be-dropped',
  });
  assert.deepEqual(Object.keys(payload).sort(), ['specification', 'title']);
  assert.deepEqual(payload, {
    title: 'Auth tokens',
    specification: 'Rotate every 24h',
  });
}

{
  const emptyAffected = buildReviseRequirementPayload({
    baseVersion: 2,
    specification: '  Clarify timeout  ',
    reason: '  Audit update  ',
    affectedTaskIds: [],
    sneaky: true,
  });
  assert.deepEqual(Object.keys(emptyAffected).sort(), [
    'affectedTaskIds',
    'baseVersion',
    'reason',
    'specification',
  ]);
  assert.deepEqual(emptyAffected.affectedTaskIds, []);

  const deduped = buildReviseRequirementPayload({
    baseVersion: 2,
    specification: 'Spec',
    reason: 'Reason',
    affectedTaskIds: [' ptk_1 ', '', 'ptk_2', 'ptk_1'],
  });
  assert.deepEqual(deduped.affectedTaskIds, ['ptk_1', 'ptk_2']);

  // Defensive guarantee even if runtime caller passes null/undefined
  const coerced = buildReviseRequirementPayload({
    baseVersion: 1,
    specification: 'Spec',
    reason: 'Reason',
    affectedTaskIds: undefined,
  });
  assert.ok(Array.isArray(coerced.affectedTaskIds));
  assert.deepEqual(coerced.affectedTaskIds, []);
}

{
  const standalonePayload = buildCreateTaskPayload({
    title: '  Upgrade Go  ',
    goal: '  Bump toolchain  ',
    requirementId: '   ',
    status: 'must-be-dropped',
  });
  assert.deepEqual(Object.keys(standalonePayload).sort(), ['goal', 'title']);
  assert.equal('requirementId' in standalonePayload, false);

  const omittedPayload = buildCreateTaskPayload({
    title: 'Cleanup',
    goal: 'Remove stale logs',
  });
  assert.deepEqual(Object.keys(omittedPayload).sort(), ['goal', 'title']);

  const linkedPayload = buildCreateTaskPayload({
    title: '  Implement check  ',
    goal: '  Add tests  ',
    requirementId: '  req_9  ',
    extra: 123,
  });
  assert.deepEqual(Object.keys(linkedPayload).sort(), ['goal', 'requirementId', 'title']);
  assert.deepEqual(linkedPayload, {
    title: 'Implement check',
    goal: 'Add tests',
    requirementId: 'req_9',
  });
}

// 6. Validation helpers near exact UTF-8 byte limits & domain rules
{
  const dirs = ['/workspace/alpha', '/workspace/beta'];
  assert.equal(
    validateCreateProjectInput(
      { name: '中'.repeat(160), description: '', agentId: 'agt_1', cwd: '/workspace/alpha' },
      dirs,
    ),
    null,
  );
  assert.equal(
    validateCreateProjectInput(
      { name: '   ', description: '', agentId: 'agt_1', cwd: '/workspace/alpha' },
      dirs,
    ),
    'PROJECT_NAME_REQUIRED',
  );
  assert.equal(
    validateCreateProjectInput(
      { name: '中'.repeat(161), description: '', agentId: 'agt_1', cwd: '/workspace/alpha' },
      dirs,
    ),
    'PROJECT_NAME_TOO_LONG',
  );
  assert.equal(
    validateCreateProjectInput(
      { name: '🚀'.repeat(121), description: '', agentId: 'agt_1', cwd: '/workspace/alpha' },
      dirs,
    ),
    'PROJECT_NAME_TOO_LONG',
  );
  assert.equal(
    validateCreateProjectInput(
      { name: 'Ok', description: '🚀'.repeat(8192), agentId: 'agt_1', cwd: '/workspace/alpha' },
      dirs,
    ),
    null,
  );
  assert.equal(
    validateCreateProjectInput(
      { name: 'Ok', description: '🚀'.repeat(8192) + 'a', agentId: 'agt_1', cwd: '/workspace/alpha' },
      dirs,
    ),
    'PROJECT_DESCRIPTION_TOO_LONG',
  );
  assert.equal(
    validateCreateProjectInput(
      { name: 'Ok', description: '', agentId: ' ', cwd: '/workspace/alpha' },
      dirs,
    ),
    'PROJECT_MACHINE_REQUIRED',
  );
  assert.equal(
    validateCreateProjectInput(
      { name: 'Ok', description: '', agentId: 'agt_1', cwd: '' },
      dirs,
    ),
    'PROJECT_DIRECTORY_REQUIRED',
  );
  assert.equal(
    validateCreateProjectInput(
      { name: 'Ok', description: '', agentId: 'agt_1', cwd: '/workspace/../alpha' },
      dirs,
    ),
    'PROJECT_DIRECTORY_INVALID',
  );
  assert.equal(
    validateCreateProjectInput(
      { name: 'Ok', description: '', agentId: 'agt_1', cwd: '/workspace/unreported' },
      dirs,
    ),
    'PROJECT_DIRECTORY_UNAVAILABLE',
  );
}

{
  assert.equal(
    validateCreateRequirementInput({ title: '🚀'.repeat(120), specification: '中'.repeat(10922) + 'ab' }),
    null,
  );
  assert.equal(
    validateCreateRequirementInput({ title: '', specification: 'Spec' }),
    'REQUIREMENT_TITLE_REQUIRED',
  );
  assert.equal(
    validateCreateRequirementInput({ title: '🚀'.repeat(121), specification: 'Spec' }),
    'REQUIREMENT_TITLE_TOO_LONG',
  );
  assert.equal(
    validateCreateRequirementInput({ title: 'Title', specification: '  ' }),
    'REQUIREMENT_SPEC_REQUIRED',
  );
  assert.equal(
    validateCreateRequirementInput({ title: 'Title', specification: '中'.repeat(10923) }),
    'REQUIREMENT_SPEC_TOO_LONG',
  );
}

{
  const reqTasks = [
    { id: 'ptk_1', projectId: 'prj_1', requirementId: 'req_1', requirementVersion: 1, title: 'T1', goal: 'G1', status: 'ready', createdAt: 1, updatedAt: 1 },
    { id: 'ptk_2', projectId: 'prj_1', requirementId: 'req_1', requirementVersion: 1, title: 'T2', goal: 'G2', status: 'ready', createdAt: 2, updatedAt: 2 },
  ];
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: 'Updated', reason: '中'.repeat(853) + 'a', affectedTaskIds: [] },
      reqTasks,
    ),
    null,
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: 'Updated', reason: 'Reason', affectedTaskIds: ['ptk_1'] },
      reqTasks,
    ),
    null,
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 0, specification: 'Updated', reason: 'Reason', affectedTaskIds: [] },
      reqTasks,
    ),
    'REVISION_BASE_VERSION_INVALID',
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1.5, specification: 'Updated', reason: 'Reason', affectedTaskIds: [] },
      reqTasks,
    ),
    'REVISION_BASE_VERSION_INVALID',
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: '', reason: 'Reason', affectedTaskIds: [] },
      reqTasks,
    ),
    'REVISION_SPEC_REQUIRED',
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: '🚀'.repeat(8192) + 'x', reason: 'Reason', affectedTaskIds: [] },
      reqTasks,
    ),
    'REVISION_SPEC_TOO_LONG',
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: 'Updated', reason: '  ', affectedTaskIds: [] },
      reqTasks,
    ),
    'REVISION_REASON_REQUIRED',
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: 'Updated', reason: '中'.repeat(854), affectedTaskIds: [] },
      reqTasks,
    ),
    'REVISION_REASON_TOO_LONG',
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: 'Updated', reason: 'Reason', affectedTaskIds: ['ptk_1', 'ptk_1'] },
      reqTasks,
    ),
    'REVISION_AFFECTED_TASKS_DUPLICATE',
  );
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: 'Updated', reason: 'Reason', affectedTaskIds: ['ptk_standalone'] },
      reqTasks,
    ),
    'REVISION_AFFECTED_TASK_UNRELATED',
  );
  const manyIds = Array.from({ length: 501 }, (_, i) => `ptk_${i}`);
  assert.equal(
    validateReviseRequirementInput(
      { baseVersion: 1, specification: 'Updated', reason: 'Reason', affectedTaskIds: manyIds },
      reqTasks,
    ),
    'REVISION_AFFECTED_TASKS_TOO_MANY',
  );
}

{
  assert.equal(
    validateCreateTaskInput({ title: '中'.repeat(160), goal: '🚀'.repeat(8192) }),
    null,
  );
  assert.equal(validateCreateTaskInput({ title: '', goal: 'G' }), 'TASK_TITLE_REQUIRED');
  assert.equal(validateCreateTaskInput({ title: '中'.repeat(161), goal: 'G' }), 'TASK_TITLE_TOO_LONG');
  assert.equal(validateCreateTaskInput({ title: 'T', goal: '  ' }), 'TASK_GOAL_REQUIRED');
  assert.equal(validateCreateTaskInput({ title: 'T', goal: '🚀'.repeat(8192) + 'a' }), 'TASK_GOAL_TOO_LONG');
}

// 7. Pagination merge / dedup helpers
{
  const page1 = [
    { id: 'prj_3', name: 'Three' },
    { id: 'prj_2', name: 'Two old' },
  ];
  const page2 = [
    { id: 'prj_2', name: 'Two updated' },
    { id: 'prj_1', name: 'One' },
    { id: 'prj_1', name: 'One duplicate in page2' },
  ];
  assert.deepEqual(mergeById(page1, page2), [
    { id: 'prj_3', name: 'Three' },
    { id: 'prj_2', name: 'Two updated' },
    { id: 'prj_1', name: 'One duplicate in page2' },
  ]);

  assert.deepEqual(prependOrReplaceById(page1, { id: 'prj_4', name: 'Four' }), [
    { id: 'prj_4', name: 'Four' },
    { id: 'prj_3', name: 'Three' },
    { id: 'prj_2', name: 'Two old' },
  ]);
  assert.deepEqual(prependOrReplaceById(page1, { id: 'prj_2', name: 'Two archived' }), [
    { id: 'prj_3', name: 'Three' },
    { id: 'prj_2', name: 'Two archived' },
  ]);
}

{
  const rev = (version, spec) => ({
    requirementId: 'req_1',
    version,
    specification: spec,
    reason: version === 1 ? '' : `r${version}`,
    affectedTaskIds: [],
    createdAt: version * 10,
  });
  const merged = mergeRevisionsByVersion(
    [rev(3, 'v3-old'), rev(2, 'v2')],
    [rev(4, 'v4'), rev(3, 'v3-fresh'), rev(1, 'v1')],
  );
  assert.deepEqual(
    merged.map((r) => [r.version, r.specification]),
    [
      [4, 'v4'],
      [3, 'v3-fresh'],
      [2, 'v2'],
      [1, 'v1'],
    ],
  );
}

// 8. Task filtering & sanitizeAffectedTaskIds (reject standalone & foreign tasks, cap 500)
{
  const allTasks = [
    { id: 'ptk_a', projectId: 'prj_1', requirementId: 'req_1', requirementVersion: 1, title: 'A', goal: 'GA', status: 'ready', createdAt: 1, updatedAt: 1 },
    { id: 'ptk_b', projectId: 'prj_1', requirementId: 'req_1', requirementVersion: 2, title: 'B', goal: 'GB', status: 'needs_review', createdAt: 2, updatedAt: 2 },
    { id: 'ptk_foreign', projectId: 'prj_1', requirementId: 'req_2', requirementVersion: 1, title: 'F', goal: 'GF', status: 'ready', createdAt: 3, updatedAt: 3 },
    { id: 'ptk_solo', projectId: 'prj_1', title: 'S', goal: 'GS', status: 'ready', createdAt: 4, updatedAt: 4 },
  ];
  const req1Tasks = tasksForRequirement(allTasks, 'req_1');
  assert.deepEqual(req1Tasks.map((t) => t.id), ['ptk_a', 'ptk_b']);
  assert.deepEqual(tasksForRequirement(allTasks, '  '), []);
  assert.deepEqual(standaloneTasks(allTasks).map((t) => t.id), ['ptk_solo']);

  assert.deepEqual(
    sanitizeAffectedTaskIds(['ptk_b', 'ptk_solo', 'ptk_foreign', 'ptk_missing', 'ptk_a', 'ptk_b', ''], req1Tasks),
    ['ptk_b', 'ptk_a'],
  );

  // Cap at 500
  const hugeTasks = Array.from({ length: 520 }, (_, idx) => ({
    id: `ptk_${idx}`,
    projectId: 'prj_1',
    requirementId: 'req_1',
    requirementVersion: 1,
    title: `T${idx}`,
    goal: 'G',
    status: 'ready',
    createdAt: idx,
    updatedAt: idx,
  }));
  const capped = sanitizeAffectedTaskIds(
    hugeTasks.map((t) => t.id),
    hugeTasks,
  );
  assert.equal(capped.length, 500);
  assert.equal(capped[0], 'ptk_0');
  assert.equal(capped[499], 'ptk_499');
}

// 9. URL route parser/builder round-trips
assert.deepEqual(parseProjectWorkPath('/work'), { kind: 'index' });
assert.deepEqual(parseProjectWorkPath('/work/'), { kind: 'index' });
assert.deepEqual(parseProjectWorkPath('/work/unknown'), { kind: 'index' });
assert.deepEqual(parseProjectWorkPath('/'), { kind: 'index' });
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123'), {
  kind: 'project',
  projectId: 'prj_123',
});
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123/'), {
  kind: 'project',
  projectId: 'prj_123',
});
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123/requirements/req_456'), {
  kind: 'project',
  projectId: 'prj_123',
  requirementId: 'req_456',
});
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123/requirements/req_456/?tab=history#top'), {
  kind: 'project',
  projectId: 'prj_123',
  requirementId: 'req_456',
});
// Malformed percent encoding must not throw
assert.deepEqual(parseProjectWorkPath('/work/projects/%E0%A4%A'), {
  kind: 'project',
  projectId: '%E0%A4%A',
});
// Deep-link query params (?task=...&delivery=...) parsing & whitespace/empty filtering
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123?task=ptk_789&delivery=dlv_456'), {
  kind: 'project',
  projectId: 'prj_123',
  taskId: 'ptk_789',
  deliveryId: 'dlv_456',
});
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123?task=ptk_789'), {
  kind: 'project',
  projectId: 'prj_123',
  taskId: 'ptk_789',
});
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123?delivery=dlv_456'), {
  kind: 'project',
  projectId: 'prj_123',
  deliveryId: 'dlv_456',
});
assert.deepEqual(parseProjectWorkPath('/work/projects/prj_123?task=&delivery=%20%20'), {
  kind: 'project',
  projectId: 'prj_123',
});
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123/requirements/req_456?task=ptk_789&delivery=dlv_456#section'),
  {
    kind: 'project',
    projectId: 'prj_123',
    requirementId: 'req_456',
    taskId: 'ptk_789',
    deliveryId: 'dlv_456',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123?task=ptk%2F1%20%2B%20%232&delivery=dlv%2F3%20%26%204%3D5#top'),
  {
    kind: 'project',
    projectId: 'prj_123',
    taskId: 'ptk/1 + #2',
    deliveryId: 'dlv/3 & 4=5',
  },
);
assert.deepEqual(parseProjectWorkPath('/work?task=ptk_789&delivery=dlv_456'), { kind: 'index' });

assert.equal(buildProjectWorkPath(), '/work');
assert.equal(buildProjectWorkPath('  '), '/work');
assert.equal(buildProjectWorkPath('prj_123'), '/work/projects/prj_123');
assert.equal(buildProjectWorkPath('prj_123', 'req_456'), '/work/projects/prj_123/requirements/req_456');
assert.equal(
  buildProjectWorkPath('prj_123', undefined, { taskId: 'ptk_789', deliveryId: 'dlv_456' }),
  '/work/projects/prj_123?task=ptk_789&delivery=dlv_456',
);
assert.equal(
  buildProjectWorkPath('prj_123', undefined, { taskId: '  ', deliveryId: 'dlv_456' }),
  '/work/projects/prj_123?delivery=dlv_456',
);
assert.equal(
  buildProjectWorkPath('prj_123', undefined, { taskId: '  ', deliveryId: '' }),
  '/work/projects/prj_123',
);
assert.equal(
  buildProjectWorkPath('prj_123', 'req_456', { taskId: 'ptk_789', deliveryId: 'dlv_456' }),
  '/work/projects/prj_123/requirements/req_456?task=ptk_789&delivery=dlv_456',
);
for (const [p, r, opts] of [
  ['prj_1', undefined, undefined],
  ['prj_1', 'req_2', undefined],
  ['prj/with space', 'req#特殊', undefined],
  ['prj_1', undefined, { taskId: 'ptk_1', deliveryId: 'dlv_2' }],
  ['prj/with space', undefined, { taskId: 'ptk/1 + #2', deliveryId: 'dlv/3 & 4=5' }],
  ['prj_1', 'req_2', { taskId: 'ptk_9', deliveryId: 'dlv_8' }],
  ['prj_1', undefined, { taskId: 'ptk_only' }],
  ['prj_1', undefined, { deliveryId: 'dlv_only' }],
]) {
  const built = buildProjectWorkPath(p, r, opts);
  const parsed = parseProjectWorkPath(built);
  assert.deepEqual(parsed, {
    kind: 'project',
    projectId: p,
    ...(r ? { requirementId: r } : {}),
    ...(opts?.taskId ? { taskId: opts.taskId } : {}),
    ...(opts?.deliveryId ? { deliveryId: opts.deliveryId } : {}),
  });
}

// 9b. Schedule & occurrence deep-link query param parsing, building, round-trips, and Inbox URL compatibility
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123?task=ptk_789&schedule=psc_111&occurrence=pso_222'),
  {
    kind: 'project',
    projectId: 'prj_123',
    taskId: 'ptk_789',
    scheduleId: 'psc_111',
    occurrenceId: 'pso_222',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123?taskId=ptk_789&scheduleId=psc_111&occurrenceId=pso_222'),
  {
    kind: 'project',
    projectId: 'prj_123',
    taskId: 'ptk_789',
    scheduleId: 'psc_111',
    occurrenceId: 'pso_222',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123?schedule=psc_111'),
  {
    kind: 'project',
    projectId: 'prj_123',
    scheduleId: 'psc_111',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123?occurrence=pso_222'),
  {
    kind: 'project',
    projectId: 'prj_123',
    occurrenceId: 'pso_222',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123?task=ptk_1&schedule=%20%20&occurrence='),
  {
    kind: 'project',
    projectId: 'prj_123',
    taskId: 'ptk_1',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123/requirements/req_9?task=ptk_1&delivery=dlv_2&schedule=psc_3&occurrence=pso_4#occ'),
  {
    kind: 'project',
    projectId: 'prj_123',
    requirementId: 'req_9',
    taskId: 'ptk_1',
    deliveryId: 'dlv_2',
    scheduleId: 'psc_3',
    occurrenceId: 'pso_4',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work/projects/prj_123/tasks/ptk_path?schedule=psc_3&occurrence=pso_4'),
  {
    kind: 'project',
    projectId: 'prj_123',
    taskId: 'ptk_path',
    scheduleId: 'psc_3',
    occurrenceId: 'pso_4',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work?project=prj_q&task=ptk_q&schedule=psc_q&occurrence=pso_q'),
  {
    kind: 'project',
    projectId: 'prj_q',
    taskId: 'ptk_q',
    scheduleId: 'psc_q',
    occurrenceId: 'pso_q',
  },
);
assert.deepEqual(
  parseProjectWorkPath('/work?schedule=psc_111&occurrence=pso_222'),
  { kind: 'index' },
);

assert.equal(
  buildProjectWorkPath('prj_123', undefined, {
    taskId: 'ptk_789',
    scheduleId: 'psc_111',
    occurrenceId: 'pso_222',
  }),
  '/work/projects/prj_123?task=ptk_789&schedule=psc_111&occurrence=pso_222',
);
assert.equal(
  buildProjectWorkPath('prj_123', undefined, {
    taskId: 'ptk_789',
    deliveryId: 'dlv_456',
    scheduleId: 'psc_111',
    occurrenceId: 'pso_222',
  }),
  '/work/projects/prj_123?task=ptk_789&delivery=dlv_456&schedule=psc_111&occurrence=pso_222',
);
assert.equal(
  buildProjectWorkPath('prj_123', undefined, {
    taskId: '  ',
    scheduleId: '  psc_111  ',
    occurrenceId: '   ',
  }),
  '/work/projects/prj_123?schedule=psc_111',
);
assert.equal(
  buildProjectWorkPath('prj_123', undefined, {
    scheduleId: '  ',
    occurrenceId: '',
  }),
  '/work/projects/prj_123',
);

for (const [p, r, opts] of [
  ['prj_1', undefined, { taskId: 'ptk_1', scheduleId: 'psc_1', occurrenceId: 'pso_1' }],
  ['prj_1', undefined, { scheduleId: 'psc_only' }],
  ['prj_1', undefined, { occurrenceId: 'pso_only' }],
  [
    'prj/space #1',
    undefined,
    {
      taskId: 'ptk/1 & =2',
      scheduleId: 'psc/3 #4',
      occurrenceId: 'pso/5 &6=7',
    },
  ],
  [
    'prj_1',
    'req_2',
    {
      taskId: 'ptk_1',
      deliveryId: 'dlv_2',
      scheduleId: 'psc_3',
      occurrenceId: 'pso_4',
    },
  ],
]) {
  const built = buildProjectWorkPath(p, r, opts);
  const parsed = parseProjectWorkPath(built);
  assert.deepEqual(parsed, {
    kind: 'project',
    projectId: p,
    ...(r ? { requirementId: r } : {}),
    ...(opts?.taskId ? { taskId: opts.taskId } : {}),
    ...(opts?.deliveryId ? { deliveryId: opts.deliveryId } : {}),
    ...(opts?.scheduleId ? { scheduleId: opts.scheduleId } : {}),
    ...(opts?.occurrenceId ? { occurrenceId: opts.occurrenceId } : {}),
  });
}

// Verify exact compatibility with Action Inbox buildInboxScheduleIssueWorkPath
{
  const inboxMod = await import(dataURL(compile('./src/app/lib/actionInbox.ts')));
  for (const issue of [
    { projectId: 'prj_main', taskId: 'ptk_1', scheduleId: 'psc_1', occurrenceId: 'pso_1' },
    { projectId: 'prj/with space#1', taskId: 'ptk/2&a=b', scheduleId: 'psc/3 #c', occurrenceId: 'pso/4&d=e' },
  ]) {
    const inboxPath = inboxMod.buildInboxScheduleIssueWorkPath(issue);
    const workPath = buildProjectWorkPath(issue.projectId, undefined, {
      taskId: issue.taskId,
      scheduleId: issue.scheduleId,
      occurrenceId: issue.occurrenceId,
    });
    assert.equal(inboxPath, workPath, 'buildInboxScheduleIssueWorkPath must match buildProjectWorkPath verbatim');
    assert.deepEqual(parseProjectWorkPath(inboxPath), {
      kind: 'project',
      projectId: issue.projectId,
      taskId: issue.taskId,
      scheduleId: issue.scheduleId,
      occurrenceId: issue.occurrenceId,
    });
  }
}

// 10. Mock fetch contract tests for all 9 API functions & ProjectWorkApiError extraction
const originalFetch = globalThis.fetch;
try {
  const calls = [];
  let nextResponse = () => ({ ok: true, status: 200, text: async () => '{}' });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return nextResponse(url, init);
  };

  // listProjectMachines
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ agents: [{ id: 'agt_1', name: 'Workstation', workingDirs: ['/repo'], online: true, machineId: 'm1', hostname: 'h1', lastSeenAt: 10 }] }),
  });
  const machines = await listProjectMachines();
  assert.equal(machines.length, 1);
  assert.equal(calls.at(-1).url, '/api/agents');
  assert.equal(calls.at(-1).init.method, 'GET');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.body, undefined);

  // listProjects (with & without beforeId)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ projects: [], nextBeforeId: 'prj_50' }),
  });
  const page = await listProjects();
  assert.equal(calls.at(-1).url, '/api/projects');
  assert.equal(page.nextBeforeId, 'prj_50');

  await listProjects('prj_50');
  assert.equal(calls.at(-1).url, '/api/projects?beforeId=prj_50');

  // createProject (exact 4 keys, credentials include)
  nextResponse = () => ({
    ok: true,
    status: 201,
    text: async () => JSON.stringify({ project: { id: 'prj_1', name: 'Alpha', description: 'Desc', agentId: 'agt_1', cwd: '/repo', createdAt: 100 } }),
  });
  const createdProj = await createProject({
    name: ' Alpha ',
    description: ' Desc ',
    agentId: ' agt_1 ',
    cwd: ' /repo ',
    bogus: 'drop-me',
  });
  assert.equal(createdProj.id, 'prj_1');
  assert.equal(calls.at(-1).url, '/api/projects');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    name: 'Alpha',
    description: 'Desc',
    agentId: 'agt_1',
    cwd: '/repo',
  });

  // getProjectWork (with cursors)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        project: createdProj,
        requirements: [],
        tasks: [],
        nextRequirementBeforeId: 'req_10',
        nextTaskBeforeId: 'ptk_20',
      }),
  });
  const detail = await getProjectWork('prj_1', { requirementBeforeId: 'req_50', taskBeforeId: 'ptk_50' });
  assert.equal(calls.at(-1).url, '/api/projects/prj_1?requirementBeforeId=req_50&taskBeforeId=ptk_50');
  assert.equal(detail.nextRequirementBeforeId, 'req_10');
  assert.equal(detail.nextTaskBeforeId, 'ptk_20');

  // archiveProject MUST send NO body and NO Content-Type header!
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ project: { ...createdProj, archivedAt: 200 } }),
  });
  const archivedProj = await archiveProject('prj_1');
  assert.equal(archivedProj.archivedAt, 200);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/archive');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.equal(calls.at(-1).init.credentials, 'include');
  assert.equal(calls.at(-1).init.body, undefined, 'archiveProject must NOT send a request body');
  assert.equal(calls.at(-1).init.headers, undefined, 'archiveProject must NOT require Content-Type header');

  // createRequirement
  nextResponse = () => ({
    ok: true,
    status: 201,
    text: async () =>
      JSON.stringify({
        requirement: { id: 'req_1', projectId: 'prj_1', title: 'R1', currentVersion: 1, createdAt: 101 },
        revision: { requirementId: 'req_1', version: 1, specification: 'Spec 1', reason: '', affectedTaskIds: [], createdAt: 101 },
      }),
  });
  const createdReq = await createRequirement('prj_1', { title: ' R1 ', specification: ' Spec 1 ' });
  assert.equal(createdReq.requirement.currentVersion, 1);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/requirements');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { title: 'R1', specification: 'Spec 1' });

  // getRequirementHistory (beforeVersion cursor gating)
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        requirement: createdReq.requirement,
        revisions: [createdReq.revision],
        nextBeforeVersion: 0,
      }),
  });
  await getRequirementHistory('prj_1', 'req_1');
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/requirements/req_1');
  await getRequirementHistory('prj_1', 'req_1', 0);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/requirements/req_1', 'beforeVersion=0 must be omitted');
  await getRequirementHistory('prj_1', 'req_1', -3);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/requirements/req_1', 'negative beforeVersion must be omitted');
  await getRequirementHistory('prj_1', 'req_1', 2.5);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/requirements/req_1', 'non-integer beforeVersion must be omitted');
  await getRequirementHistory('prj_1', 'req_1', 5);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/requirements/req_1?beforeVersion=5');

  // reviseRequirement ALWAYS sends explicit affectedTaskIds array (even when empty [])
  nextResponse = () => ({
    ok: true,
    status: 201,
    text: async () =>
      JSON.stringify({
        revision: { requirementId: 'req_1', version: 2, specification: 'Spec 2', reason: 'Fix edge', affectedTaskIds: [], createdAt: 102 },
      }),
  });
  const rev2 = await reviseRequirement('prj_1', 'req_1', {
    baseVersion: 1,
    specification: ' Spec 2 ',
    reason: ' Fix edge ',
    affectedTaskIds: [],
  });
  assert.equal(rev2.version, 2);
  assert.equal(calls.at(-1).url, '/api/projects/prj_1/requirements/req_1/revisions');
  const rawRevBody = JSON.parse(calls.at(-1).init.body);
  assert.deepEqual(rawRevBody, {
    baseVersion: 1,
    specification: 'Spec 2',
    reason: 'Fix edge',
    affectedTaskIds: [],
  });
  assert.equal(Array.isArray(rawRevBody.affectedTaskIds), true);

  // createProjectTask (standalone omits requirementId; linked includes it)
  nextResponse = () => ({
    ok: true,
    status: 201,
    text: async () =>
      JSON.stringify({
        task: { id: 'ptk_1', projectId: 'prj_1', title: 'Maint', goal: 'Clean', status: 'ready', createdAt: 103, updatedAt: 103 },
      }),
  });
  await createProjectTask('prj_1', { title: ' Maint ', goal: ' Clean ' });
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { title: 'Maint', goal: 'Clean' });
  assert.equal('requirementId' in JSON.parse(calls.at(-1).init.body), false);

  await createProjectTask('prj_1', { title: ' Linked ', goal: ' Ship ', requirementId: ' req_1 ' });
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    title: 'Linked',
    goal: 'Ship',
    requirementId: 'req_1',
  });

  // AbortSignal forwarding & URL encoding of project/requirement IDs
  const controller = new AbortController();
  nextResponse = () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ requirement: createdReq.requirement, revisions: [], nextBeforeVersion: 0 }),
  });
  await getRequirementHistory('prj/1', 'req 2', 3, controller.signal);
  assert.equal(calls.at(-1).url, '/api/projects/prj%2F1/requirements/req%202?beforeVersion=3');
  assert.equal(calls.at(-1).init.signal, controller.signal);

  // ProjectWorkApiError extraction from JSON error (both text() and json()-only mocks)
  nextResponse = () => ({
    ok: false,
    status: 409,
    text: async () => JSON.stringify({ code: 'REVISION_CONFLICT', message: 'the requirement has a newer version' }),
  });
  await assert.rejects(
    () => projectWorkFetch('/api/projects/prj_1/requirements/req_1/revisions', { method: 'POST', body: {} }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'REVISION_CONFLICT');
      assert.equal(err.message, 'the requirement has a newer version');
      return true;
    },
  );

  nextResponse = () => ({
    ok: false,
    status: 400,
    json: async () => ({ code: 'PROJECT_DIRECTORY_UNAVAILABLE', message: 'directory was not reported' }),
  });
  await assert.rejects(
    () => projectWorkFetch('/api/projects', { method: 'POST', body: {} }),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 400);
      assert.equal(err.code, 'PROJECT_DIRECTORY_UNAVAILABLE');
      return true;
    },
  );

  // Non-JSON 502 error fallback
  nextResponse = () => ({
    ok: false,
    status: 502,
    text: async () => '<html>Bad Gateway</html>',
  });
  await assert.rejects(
    () => projectWorkFetch('/api/projects'),
    (err) => {
      assert.ok(err instanceof ProjectWorkApiError);
      assert.equal(err.status, 502);
      assert.equal(err.code, undefined);
      assert.equal(err.message, 'HTTP 502');
      return true;
    },
  );
} finally {
  globalThis.fetch = originalFetch;
}

// 11. Bilingual i18n parity, terminology guard, and describeProjectWorkError / Validation coverage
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
  const enLeaves = collectLeaves(projectWorkText.en);
  const zhLeaves = collectLeaves(projectWorkText.zh);
  assert.deepEqual(Object.keys(enLeaves).sort(), Object.keys(zhLeaves).sort(), 'en and zh keys must match verbatim');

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

  const allBackendCodes = [
    ['BAD_REQUEST', 400],
    ['BAD_PROJECT', 400],
    ['PROJECT_DIRECTORY_UNAVAILABLE', 400],
    ['BAD_REQUIREMENT', 400],
    ['BAD_CURSOR', 400],
    ['BAD_REVISION', 400],
    ['BAD_TASK', 400],
    ['NOT_FOUND', 404],
    ['PROJECT_ARCHIVED', 409],
    ['REVISION_CONFLICT', 409],
    ['STORE_ERROR', 500],
  ];

  for (const lang of ['en', 'zh']) {
    const wt = projectWorkText[lang];
    for (const [code, status] of allBackendCodes) {
      const err = new ProjectWorkApiError('raw backend message', status, code);
      const described = describeProjectWorkError(err, wt);
      assert.equal(described, wt.errors[code], `mismatch for ${lang} ${code}`);
    }
    // Auth & fallback status mapping
    assert.equal(describeProjectWorkError(new ProjectWorkApiError('nope', 401, 'INVALID_TOKEN'), wt), wt.errors.UNAUTHORIZED);
    assert.equal(describeProjectWorkError(new ProjectWorkApiError('gone', 404), wt), wt.errors.NOT_FOUND);
    assert.equal(describeProjectWorkError(new ProjectWorkApiError('boom', 503), wt), wt.errors.STORE_ERROR);
    assert.equal(describeProjectWorkError(new TypeError('Failed to fetch'), wt), wt.errors.NETWORK_ERROR);
    assert.equal(describeProjectWorkError(new Error('Custom failure'), wt), 'Custom failure');
    assert.equal(describeProjectWorkError(null, wt), wt.errors.UNKNOWN_ERROR);

    // Every validation code maps to a non-empty localized message
    for (const validationCode of Object.keys(wt.validation)) {
      const msg = describeProjectWorkValidation(validationCode, wt);
      assert.equal(msg, wt.validation[validationCode]);
    }
    assert.equal(describeProjectWorkValidation(null, wt), null);
  }
}

console.log('Project Work protocol, validation, state helpers, i18n, and API contract checks passed.');
