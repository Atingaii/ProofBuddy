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
const projectWorkUrl = dataURL(projectWorkCompiled);

const handoffCompiled = compile('./src/app/lib/projectHandoffPreflight.ts').replace(
  /['"]\.\/projectWork['"]/g,
  JSON.stringify(projectWorkUrl),
);
assert.equal(
  /\bfrom\s+['"]\./.test(handoffCompiled),
  false,
  'projectHandoffPreflight.ts must only emit runtime imports from ./projectWork',
);
const handoffUrl = dataURL(handoffCompiled);

const handoffI18nCompiled = compile('./src/app/lib/projectHandoffPreflightI18n.ts').replace(
  /['"]\.\/projectHandoffPreflight['"]/g,
  JSON.stringify(handoffUrl),
);
assert.equal(
  /\bfrom\s+['"]\./.test(handoffI18nCompiled),
  false,
  'projectHandoffPreflightI18n.ts must only emit runtime imports from ./projectHandoffPreflight',
);

const projectWork = await import(projectWorkUrl);
const handoff = await import(handoffUrl);
const handoffI18n = await import(dataURL(handoffI18nCompiled));

const { ProjectWorkApiError } = projectWork;
assert.equal(handoff.ProjectWorkApiError, ProjectWorkApiError);

const SHA1_COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA1_COMMIT_OTHER = '1111111111111111111111111111111111111111';
const SHA1_TREE = '0f1e2d3c4b5a69788796a5b4c3d2e1f098765432';
const SHA256_COMMIT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SHA256_TREE = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function assertInvalidHandoffResponse(fn, label) {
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
        'INVALID_HANDOFF_RESPONSE',
        `${label}: expected code INVALID_HANDOFF_RESPONSE, got ${err.code}`,
      );
      return true;
    },
    `${label}: expected parser to throw`,
  );
}

async function assertInvalidHandoffResponseAsync(promise, label) {
  await assert.rejects(promise, (err) => {
    assert.ok(
      err instanceof ProjectWorkApiError,
      `${label}: expected ProjectWorkApiError, got ${err?.constructor?.name}`,
    );
    assert.equal(err.status, 502, `${label}: expected status 502, got ${err.status}`);
    assert.equal(
      err.code,
      'INVALID_HANDOFF_RESPONSE',
      `${label}: expected code INVALID_HANDOFF_RESPONSE, got ${err.code}`,
    );
    return true;
  });
}

// ---------------------------------------------------------------------------
// 1. Constants, commit hash & canonical GitHub repo validators
// ---------------------------------------------------------------------------
assert.equal(handoff.PROJECT_HANDOFF_CHECK_CAPABILITY_VERSION, 1);
assert.equal(handoff.INVALID_HANDOFF_RESPONSE_CODE, 'INVALID_HANDOFF_RESPONSE');
assert.equal(handoff.PROJECT_HANDOFF_TARGET_ID_MAX_BYTES, 128);
assert.deepEqual(handoff.PROJECT_HANDOFF_SIDE_STATUSES, [
  'offline',
  'unsupported',
  'busy',
  'timed_out',
  'workspace_unavailable',
  'repository_unavailable',
  'commit_unavailable',
]);
assert.deepEqual(handoff.PROJECT_HANDOFF_MISMATCH_STATUSES, [
  'repository_mismatch',
  'tree_mismatch',
]);
assert.equal(handoff.PROJECT_HANDOFF_STATUSES.length, 10);

// Strict commit hash
assert.equal(handoff.isStrictGitCommitHash(SHA1_COMMIT), true);
assert.equal(handoff.isStrictGitCommitHash(SHA256_COMMIT), true);
for (const badHash of [
  '',
  ' ',
  SHA1_COMMIT.toUpperCase(),
  SHA256_COMMIT.toUpperCase(),
  ` ${SHA1_COMMIT}`,
  `${SHA1_COMMIT} `,
  SHA1_COMMIT.slice(0, 39),
  `${SHA1_COMMIT}a`,
  SHA256_COMMIT.slice(0, 63),
  `${SHA256_COMMIT}a`,
  'g'.repeat(40),
  'deadbeef',
  null,
  undefined,
  123,
  {},
]) {
  assert.equal(
    handoff.isStrictGitCommitHash(badHash),
    false,
    `expected invalid hash to be rejected: ${JSON.stringify(badHash)}`,
  );
}

// Canonical GitHub repository identity (mirror of internal/protocol/project_handoff.go:39-43)
for (const goodRepo of [
  'github.com/example/project',
  'github.com/org-1/repo_name.v2-test',
  `github.com/${'a'.repeat(39)}/${'b'.repeat(100)}`,
  'github.com/owner/.hidden',
  'github.com/owner/a..b',
]) {
  assert.equal(
    handoff.isCanonicalHandoffRepository(goodRepo),
    true,
    `expected canonical repo to be accepted: ${goodRepo}`,
  );
}
for (const badRepo of [
  '',
  'github.com/Example/project',
  'github.com/example/Project',
  'github.com/example/.',
  'github.com/example/..',
  'https://github.com/example/project',
  'https://user:secret@github.com/example/project',
  'user:secret@github.com/example/project',
  'git@github.com:example/project',
  'gitlab.com/example/project',
  'github.com/example/project/extra',
  'github.com/example',
  'github.com/example/',
  'github.com//project',
  'github.com/example/project?foo=1',
  'github.com/example/project#frag',
  ' github.com/example/project',
  'github.com/example/project ',
  `github.com/${'a'.repeat(40)}/repo`,
  `github.com/owner/${'b'.repeat(101)}`,
  'github.com/bad_owner/repo',
  null,
  undefined,
  42,
]) {
  assert.equal(
    handoff.isCanonicalHandoffRepository(badRepo),
    false,
    `expected non-canonical repo to be rejected: ${JSON.stringify(badRepo)}`,
  );
}

// ---------------------------------------------------------------------------
// 2. Delivery trigger visibility & scope key
// ---------------------------------------------------------------------------
// Active project + accepted delivery (both 40-char and 64-char)
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: 1700000100, gitHead: SHA1_COMMIT }, false),
  true,
);
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: 1, gitHead: SHA256_COMMIT }, false),
  true,
);
// Historical/superseded accepted delivery (still has acceptedAt > 0 on active project!)
assert.equal(
  handoff.canShowDeliveryHandoffPreflight(
    {
      id: 'pdl_historical',
      taskId: 'ptk_1',
      runId: 'run_old',
      promptSeq: 1,
      requirementVersion: 1,
      evidenceSeq: 10,
      gitHead: SHA1_COMMIT,
      sourceDigest: 'sha256:old',
      commands: [],
      createdAt: 1700000000,
      acceptedAt: 1700000050,
    },
    false,
  ),
  true,
);
// Archived project -> hidden even when accepted
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: 1700000100, gitHead: SHA1_COMMIT }, true),
  false,
);
// Unaccepted deliveries -> hidden
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: 0, gitHead: SHA1_COMMIT }, false),
  false,
);
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: undefined, gitHead: SHA1_COMMIT }, false),
  false,
);
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: -5, gitHead: SHA1_COMMIT }, false),
  false,
);
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: Number.NaN, gitHead: SHA1_COMMIT }, false),
  false,
);
// Invalid gitHead -> hidden
assert.equal(
  handoff.canShowDeliveryHandoffPreflight(
    { acceptedAt: 1700000100, gitHead: SHA1_COMMIT.toUpperCase() },
    false,
  ),
  false,
);
assert.equal(
  handoff.canShowDeliveryHandoffPreflight({ acceptedAt: 1700000100, gitHead: 'shortsha' }, false),
  false,
);
assert.equal(handoff.canShowDeliveryHandoffPreflight(null, false), false);
assert.equal(handoff.canShowDeliveryHandoffPreflight(undefined, false), false);

// Scope keys
assert.equal(
  handoff.projectHandoffScopeKey('usr_1', 'prj_1', 'ptk_1', 'pdl_1'),
  'usr_1::prj_1::ptk_1::pdl_1',
);
assert.equal(
  handoff.projectHandoffScopeKey(undefined, 'prj_1', 'ptk_1', 'pdl_1'),
  '::prj_1::ptk_1::pdl_1',
);
assert.notEqual(
  handoff.projectHandoffScopeKey('usr_1', 'prj_1', 'ptk_1', 'pdl_1'),
  handoff.projectHandoffScopeKey('usr_2', 'prj_1', 'ptk_1', 'pdl_1'),
);
assert.notEqual(
  handoff.projectHandoffScopeKey('usr_1', 'prj_1', 'ptk_1', 'pdl_1'),
  handoff.projectHandoffScopeKey('usr_1', 'prj_1', 'ptk_1', 'pdl_2'),
);

// ---------------------------------------------------------------------------
// 3. Legacy Bridge capability detection & cross-machine target filtering
// ---------------------------------------------------------------------------
assert.equal(
  handoff.isLegacyHandoffBridge({ online: true, capabilities: { projectHandoffCheck: 1 } }),
  false,
);
assert.equal(
  handoff.isLegacyHandoffBridge({ online: true, capabilities: { projectHandoffCheck: 2 } }),
  false,
);
assert.equal(
  handoff.isLegacyHandoffBridge({ online: true, capabilities: { projectHandoffCheck: 0 } }),
  true,
);
assert.equal(handoff.isLegacyHandoffBridge({ online: true, capabilities: {} }), true);
assert.equal(handoff.isLegacyHandoffBridge({ online: true }), true);
assert.equal(handoff.isLegacyHandoffBridge({ online: false }), false);
assert.equal(handoff.isLegacyHandoffBridge(null), false);

const machinesById = {
  agt_src: {
    id: 'agt_src',
    name: 'Source Box',
    machineId: 'mach_shared_1',
    hostname: 'src.local',
    lastSeenAt: 1700000000,
    online: true,
    capabilities: { projectHandoffCheck: 1 },
  },
  agt_src_alias: {
    id: 'agt_src_alias',
    name: 'Source Box Instance 2',
    machineId: 'mach_shared_1', // SAME physical machineId as agt_src!
    hostname: 'src.local',
    lastSeenAt: 1700000000,
    online: true,
    capabilities: { projectHandoffCheck: 1 },
  },
  agt_target_modern: {
    id: 'agt_target_modern',
    name: 'Target Box Modern',
    machineId: 'mach_target_2',
    hostname: 'tgt2.local',
    lastSeenAt: 1700000000,
    online: true,
    capabilities: { projectHandoffCheck: 1 },
  },
  agt_target_legacy: {
    id: 'agt_target_legacy',
    name: 'Target Box Legacy',
    machineId: 'mach_target_3',
    hostname: 'tgt3.local',
    lastSeenAt: 1700000000,
    online: true,
    capabilities: { projectTasks: 2 }, // no projectHandoffCheck
  },
  agt_target_offline: {
    id: 'agt_target_offline',
    name: 'Target Box Offline',
    machineId: 'mach_target_4',
    hostname: 'tgt4.local',
    lastSeenAt: 1700000000,
    online: false,
  },
  agt_target_no_mid: {
    id: 'agt_target_no_mid',
    name: 'Target Without MachineID',
    machineId: '',
    hostname: 'tgt5.local',
    lastSeenAt: 1700000000,
    online: true,
  },
};

const sourceProject = {
  id: 'prj_source',
  name: 'Source Repo',
  description: '',
  agentId: 'agt_src',
  cwd: '/repos/source',
  createdAt: 1700000000,
};

const sampleProjects = [
  sourceProject,
  {
    id: 'prj_same_agent',
    name: 'Same Agent Repo',
    description: '',
    agentId: 'agt_src',
    cwd: '/repos/other-dir',
    createdAt: 1700000001,
  },
  {
    id: 'prj_same_physical_machine',
    name: 'Same Physical Machine Repo',
    description: '',
    agentId: 'agt_src_alias', // different agentId, SAME machineId!
    cwd: '/repos/alias-dir',
    createdAt: 1700000002,
  },
  {
    id: 'prj_archived_other_machine',
    name: 'Archived Target Repo',
    description: '',
    agentId: 'agt_target_modern',
    cwd: '/repos/archived',
    createdAt: 1700000003,
    archivedAt: 1700000500,
  },
  {
    id: 'prj_target_modern',
    name: 'Modern Target',
    description: '',
    agentId: 'agt_target_modern',
    cwd: '/repos/target-modern',
    createdAt: 1700000004,
  },
  {
    id: 'prj_target_legacy',
    name: 'Legacy Target',
    description: '',
    agentId: 'agt_target_legacy',
    cwd: '/repos/target-legacy',
    createdAt: 1700000005,
  },
  {
    id: 'prj_target_offline',
    name: 'Offline Target',
    description: '',
    agentId: 'agt_target_offline',
    cwd: '/repos/target-offline',
    createdAt: 1700000006,
  },
  {
    id: 'prj_target_unknown_machine',
    name: 'Unknown Machine Target',
    description: '',
    agentId: 'agt_unlisted',
    cwd: '/repos/target-unknown',
    createdAt: 1700000007,
  },
  {
    id: 'prj_target_no_mid',
    name: 'No MachineID Target',
    description: '',
    agentId: 'agt_target_no_mid',
    cwd: '/repos/target-nomid',
    createdAt: 1700000008,
  },
  // Duplicate of prj_target_modern to verify deduplication
  {
    id: 'prj_target_modern',
    name: 'Modern Target Dup',
    description: '',
    agentId: 'agt_target_modern',
    cwd: '/repos/target-modern',
    createdAt: 1700000004,
  },
];

const eligible = handoff.filterEligibleHandoffTargetProjects(
  sampleProjects,
  sourceProject,
  machinesById,
);
assert.deepEqual(
  eligible.map((p) => p.id),
  [
    'prj_target_modern',
    'prj_target_legacy',
    'prj_target_offline',
    'prj_target_unknown_machine',
    'prj_target_no_mid',
  ],
);

// Archived source project yields zero eligible targets
assert.deepEqual(
  handoff.filterEligibleHandoffTargetProjects(
    sampleProjects,
    { ...sourceProject, archivedAt: 1700000900 },
    machinesById,
  ),
  [],
);
// Unknown source agentId yields zero eligible targets (cannot safely exclude same-machine)
assert.deepEqual(
  handoff.filterEligibleHandoffTargetProjects(
    sampleProjects,
    { id: 'prj_source', agentId: '' },
    machinesById,
  ),
  [],
);

const candidates = handoff.buildHandoffTargetCandidates(sampleProjects, sourceProject, machinesById);
assert.equal(candidates.length, 5);
assert.deepEqual(
  candidates.map((c) => ({
    id: c.project.id,
    machineKnown: c.machineKnown,
    machineOnline: c.machineOnline,
    legacyBridge: c.legacyBridge,
  })),
  [
    { id: 'prj_target_modern', machineKnown: true, machineOnline: true, legacyBridge: false },
    { id: 'prj_target_legacy', machineKnown: true, machineOnline: true, legacyBridge: true },
    { id: 'prj_target_offline', machineKnown: true, machineOnline: false, legacyBridge: false },
    { id: 'prj_target_unknown_machine', machineKnown: false, machineOnline: false, legacyBridge: false },
    { id: 'prj_target_no_mid', machineKnown: true, machineOnline: true, legacyBridge: true },
  ],
);

// ---------------------------------------------------------------------------
// 4. Strict GET /api/projects cursor pagination validation
// ---------------------------------------------------------------------------
const validPage1 = handoff.parseProjectHandoffCandidatePageStrict({
  projects: [
    {
      id: 'prj_1',
      name: 'One',
      description: 'Desc',
      agentId: 'agt_1',
      cwd: '/tmp/one',
      createdAt: 1700000000,
    },
  ],
  nextBeforeId: 'prj_1',
});
assert.equal(validPage1.projects.length, 1);
assert.equal(validPage1.nextBeforeId, 'prj_1');

const validEmptyEnd = handoff.parseProjectHandoffCandidatePageStrict({
  projects: [],
  nextBeforeId: '',
});
assert.deepEqual(validEmptyEnd, { projects: [], nextBeforeId: '' });

const validNoCursorField = handoff.parseProjectHandoffCandidatePageStrict({
  projects: [
    {
      id: 'prj_2',
      name: 'Two',
      agentId: 'agt_2',
      cwd: '/tmp/two',
    },
  ],
});
assert.equal(validNoCursorField.projects.length, 1);
assert.equal(validNoCursorField.nextBeforeId, '');

// Strict rejections for malformed candidate pages & cursors
assertInvalidHandoffResponse(
  () => handoff.parseProjectHandoffCandidatePageStrict(null),
  'candidate page null',
);
assertInvalidHandoffResponse(
  () => handoff.parseProjectHandoffCandidatePageStrict([]),
  'candidate page array',
);
assertInvalidHandoffResponse(
  () => handoff.parseProjectHandoffCandidatePageStrict({}),
  'candidate page empty object (HTML 200 fallback)',
);
assertInvalidHandoffResponse(
  () => handoff.parseProjectHandoffCandidatePageStrict({ projects: 'bad', nextBeforeId: '' }),
  'candidate page non-array projects',
);
assertInvalidHandoffResponse(
  () => handoff.parseProjectHandoffCandidatePageStrict({ projects: [], nextBeforeId: 'prj_cursor' }),
  'empty page with non-empty nextBeforeId',
);
assertInvalidHandoffResponse(
  () =>
    handoff.parseProjectHandoffCandidatePageStrict(
      {
        projects: [{ id: 'prj_2', name: 'Two', agentId: 'agt_2', cwd: '/tmp/two' }],
        nextBeforeId: 'prj_1',
      },
      { requestedBeforeId: 'prj_1' },
    ),
  'stalled beforeId cursor equal to requestedBeforeId',
);
assertInvalidHandoffResponse(
  () =>
    handoff.parseProjectHandoffCandidatePageStrict(
      {
        projects: [{ id: 'prj_3', name: 'Three', agentId: 'agt_2', cwd: '/tmp/three' }],
        nextBeforeId: 'prj_1',
      },
      { requestedBeforeId: 'prj_2', seenBeforeIds: new Set(['prj_1', 'prj_2']) },
    ),
  'repeated cyclic beforeId cursor in seenBeforeIds',
);
assertInvalidHandoffResponse(
  () =>
    handoff.parseProjectHandoffCandidatePageStrict({
      projects: [{ id: 'prj_1', name: 'One', agentId: 'agt_1', cwd: '/tmp/one' }],
      nextBeforeId: '   ',
    }),
  'whitespace-only nextBeforeId',
);
assertInvalidHandoffResponse(
  () =>
    handoff.parseProjectHandoffCandidatePageStrict({
      projects: [{ id: 'prj_1', name: 'One', agentId: 'agt_1', cwd: '/tmp/one' }],
      nextBeforeId: 123,
    }),
  'non-string nextBeforeId',
);
assertInvalidHandoffResponse(
  () =>
    handoff.parseProjectHandoffCandidatePageStrict({
      projects: [
        { id: 'prj_1', name: 'One', agentId: 'agt_1', cwd: '/tmp/one' },
        { id: 'prj_1', name: 'Dup', agentId: 'agt_2', cwd: '/tmp/dup' },
      ],
      nextBeforeId: '',
    }),
  'duplicate project id in page',
);
assertInvalidHandoffResponse(
  () =>
    handoff.parseProjectHandoffCandidatePageStrict({
      projects: [{ id: 'prj_1', name: '', agentId: 'agt_1', cwd: '/tmp/one' }],
      nextBeforeId: '',
    }),
  'incomplete project entry missing name',
);
assertInvalidHandoffResponse(
  () =>
    handoff.parseProjectHandoffCandidatePageStrict({
      projects: [{ id: 'prj_1', name: 'One', agentId: 'agt_1', cwd: '/tmp/one', archivedAt: -1 }],
      nextBeforeId: '',
    }),
  'negative archivedAt',
);

// ---------------------------------------------------------------------------
// 5. Exact 1-key payload builder
// ---------------------------------------------------------------------------
const payload = handoff.buildProjectHandoffCheckPayload('prj_target_99');
assert.deepEqual(payload, { targetProjectId: 'prj_target_99' });
assert.deepEqual(Object.keys(payload), ['targetProjectId']);

const trimmedPayload = handoff.buildProjectHandoffCheckPayload('  prj_target_trimmed  ');
assert.deepEqual(trimmedPayload, { targetProjectId: 'prj_target_trimmed' });
assert.deepEqual(Object.keys(trimmedPayload), ['targetProjectId']);

assert.equal(handoff.isValidProjectHandoffTargetId('prj_1'), true);
assert.equal(handoff.isValidProjectHandoffTargetId(' prj_1'), false);
assert.equal(handoff.isValidProjectHandoffTargetId(''), false);
assert.equal(handoff.isValidProjectHandoffTargetId('a'.repeat(128)), true);
assert.equal(handoff.isValidProjectHandoffTargetId('a'.repeat(129)), false);

for (const badId of ['', '   ', 'x'.repeat(129), null, undefined, 42]) {
  assert.throws(
    () => handoff.buildProjectHandoffCheckPayload(badId),
    (err) => err instanceof ProjectWorkApiError && err.status === 400 && err.code === 'BAD_TARGET_PROJECT',
    `expected BAD_TARGET_PROJECT for ${JSON.stringify(badId)}`,
  );
}

// ---------------------------------------------------------------------------
// 6. Strict 200 OK handoff-check response parser
// ---------------------------------------------------------------------------
// 6a. Valid ready responses (SHA-1 & SHA-256)
assert.deepEqual(
  handoff.parseProjectHandoffCheckResponseStrict(
    {
      status: 'ready',
      commit: SHA1_COMMIT,
      tree: SHA1_TREE,
      repository: 'github.com/example/project',
    },
    SHA1_COMMIT,
  ),
  {
    status: 'ready',
    commit: SHA1_COMMIT,
    tree: SHA1_TREE,
    repository: 'github.com/example/project',
  },
);
assert.deepEqual(
  handoff.parseProjectHandoffCheckResponseStrict(
    {
      status: 'ready',
      side: '',
      commit: SHA256_COMMIT,
      tree: SHA256_TREE,
      repository: 'github.com/my-org/proof_repo.v1',
    },
    SHA256_COMMIT,
  ),
  {
    status: 'ready',
    commit: SHA256_COMMIT,
    tree: SHA256_TREE,
    repository: 'github.com/my-org/proof_repo.v1',
  },
);

// 6b. Invalid / tampered ready responses (MUST reject as 502 INVALID_HANDOFF_RESPONSE)
const invalidReadyCases = [
  ['empty object (HTML 200)', {}, SHA1_COMMIT],
  ['null', null, SHA1_COMMIT],
  ['array', [], SHA1_COMMIT],
  ['unknown status', { status: 'verified' }, SHA1_COMMIT],
  [
    'ready with mismatched commit from another delivery',
    { status: 'ready', commit: SHA1_COMMIT_OTHER, tree: SHA1_TREE, repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with uppercase commit',
    { status: 'ready', commit: SHA1_COMMIT.toUpperCase(), tree: SHA1_TREE, repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with short commit',
    { status: 'ready', commit: SHA1_COMMIT.slice(0, 12), tree: SHA1_TREE, repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with missing tree',
    { status: 'ready', commit: SHA1_COMMIT, repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with wrong-length tree (SHA-1 commit + SHA-256 tree)',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA256_TREE, repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with wrong-length tree (SHA-256 commit + SHA-1 tree)',
    { status: 'ready', commit: SHA256_COMMIT, tree: SHA1_TREE, repository: 'github.com/example/project' },
    SHA256_COMMIT,
  ],
  [
    'ready with uppercase tree',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA1_TREE.toUpperCase(), repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with uppercase repository',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'github.com/Example/Project' },
    SHA1_COMMIT,
  ],
  [
    'ready with credentials in repository',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'https://tok:sec@github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with trailing /.',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'github.com/example/.' },
    SHA1_COMMIT,
  ],
  [
    'ready with trailing /..',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'github.com/example/..' },
    SHA1_COMMIT,
  ],
  [
    'ready with non-GitHub repository',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'gitlab.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with unexpected side',
    { status: 'ready', side: 'target', commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with null side',
    { status: 'ready', side: null, commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'github.com/example/project' },
    SHA1_COMMIT,
  ],
  [
    'ready with invalid expectedCommit',
    { status: 'ready', commit: SHA1_COMMIT, tree: SHA1_TREE, repository: 'github.com/example/project' },
    'invalid-commit',
  ],
];
for (const [label, raw, expected] of invalidReadyCases) {
  assertInvalidHandoffResponse(
    () => handoff.parseProjectHandoffCheckResponseStrict(raw, expected),
    label,
  );
}

// 6c. ALL 7 side-scoped statuses × BOTH sides (14 valid cases + invalid side/evidence rejections)
for (const status of handoff.PROJECT_HANDOFF_SIDE_STATUSES) {
  for (const side of ['source', 'target']) {
    assert.deepEqual(
      handoff.parseProjectHandoffCheckResponseStrict({ status, side }, SHA1_COMMIT),
      { status, side },
      `valid side status ${status} on ${side}`,
    );
    assert.deepEqual(
      handoff.parseProjectHandoffCheckResponseStrict(
        { status, side, commit: '', tree: '', repository: '' },
        SHA1_COMMIT,
      ),
      { status, side },
      `valid side status ${status} on ${side} with empty evidence strings`,
    );
  }
  // Missing / invalid side
  for (const badSide of [undefined, '', 'both', 'SOURCE', null, 1]) {
    assertInvalidHandoffResponse(
      () => handoff.parseProjectHandoffCheckResponseStrict({ status, side: badSide }, SHA1_COMMIT),
      `side status ${status} with bad side ${JSON.stringify(badSide)}`,
    );
  }
  // Leaked evidence on non-ready side status MUST be rejected
  assertInvalidHandoffResponse(
    () =>
      handoff.parseProjectHandoffCheckResponseStrict(
        { status, side: 'target', commit: SHA1_COMMIT },
        SHA1_COMMIT,
      ),
    `side status ${status} leaking commit`,
  );
  assertInvalidHandoffResponse(
    () =>
      handoff.parseProjectHandoffCheckResponseStrict(
        { status, side: 'target', tree: SHA1_TREE },
        SHA1_COMMIT,
      ),
    `side status ${status} leaking tree`,
  );
  assertInvalidHandoffResponse(
    () =>
      handoff.parseProjectHandoffCheckResponseStrict(
        { status, side: 'target', repository: 'github.com/example/project' },
        SHA1_COMMIT,
      ),
    `side status ${status} leaking repository`,
  );
}

// 6d. BOTH mismatch statuses (valid + rejecting side or evidence)
for (const status of handoff.PROJECT_HANDOFF_MISMATCH_STATUSES) {
  assert.deepEqual(
    handoff.parseProjectHandoffCheckResponseStrict({ status }, SHA1_COMMIT),
    { status },
    `valid mismatch status ${status}`,
  );
  assert.deepEqual(
    handoff.parseProjectHandoffCheckResponseStrict(
      { status, side: '', commit: '', tree: '', repository: '' },
      SHA1_COMMIT,
    ),
    { status },
    `valid mismatch status ${status} with empty optional fields`,
  );
  for (const badPayload of [
    { status, side: 'source' },
    { status, side: 'target' },
    { status, side: null },
    { status, commit: SHA1_COMMIT },
    { status, tree: SHA1_TREE },
    { status, repository: 'github.com/example/project' },
  ]) {
    assertInvalidHandoffResponse(
      () => handoff.parseProjectHandoffCheckResponseStrict(badPayload, SHA1_COMMIT),
      `mismatch status ${status} rejecting ${JSON.stringify(badPayload)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// 7. Older Hub vs Domain Error classification
// ---------------------------------------------------------------------------
for (const status of [404, 405, 501]) {
  const plainErr = new ProjectWorkApiError(`HTTP ${status}`, status);
  assert.equal(handoff.extractProjectHandoffErrorCode(plainErr), undefined);
  assert.equal(handoff.isProjectHandoffUnsupportedHubError(plainErr), true);
  assert.equal(handoff.classifyProjectHandoffError(plainErr), 'unsupported_hub');

  // Structured JSON error code on 404/405/501 MUST NOT be classified as older Hub!
  const codedErr = new ProjectWorkApiError('domain error', status, 'NOT_FOUND');
  assert.equal(handoff.extractProjectHandoffErrorCode(codedErr), 'NOT_FOUND');
  assert.equal(handoff.isProjectHandoffUnsupportedHubError(codedErr), false);
  assert.equal(handoff.classifyProjectHandoffError(codedErr), 'domain_error');
}

// Domain 409 / 400 / 404 errors
for (const [status, code] of [
  [404, 'NOT_FOUND'],
  [409, 'PROJECT_HANDOFF_SAME_MACHINE'],
  [409, 'PROJECT_HANDOFF_SCOPE_CHANGED'],
  [409, 'PROJECT_DIRECTORY_UNAVAILABLE'],
  [409, 'PROJECT_ARCHIVED'],
  [409, 'PROJECT_DELIVERY_UNVERIFIED'],
  [400, 'BAD_TARGET_PROJECT'],
  [400, 'BAD_REQUEST'],
]) {
  const err = new ProjectWorkApiError('msg', status, code);
  assert.equal(handoff.isProjectHandoffUnsupportedHubError(err), false);
  assert.equal(handoff.extractProjectHandoffErrorCode(err), code);
  assert.equal(handoff.classifyProjectHandoffError(err), 'domain_error');
}

// Invalid response, auth, network, plain 500
const invalidRespErr = new ProjectWorkApiError('bad', 502, 'INVALID_HANDOFF_RESPONSE');
assert.equal(handoff.isProjectHandoffUnsupportedHubError(invalidRespErr), false);
assert.equal(handoff.classifyProjectHandoffError(invalidRespErr), 'invalid_response');

assert.equal(
  handoff.classifyProjectHandoffError(new ProjectWorkApiError('unauth', 401)),
  'unauthorized',
);
assert.equal(
  handoff.classifyProjectHandoffError(new ProjectWorkApiError('unauth', 401, 'INVALID_TOKEN')),
  'unauthorized',
);
assert.equal(
  handoff.classifyProjectHandoffError(new TypeError('Failed to fetch')),
  'network',
);
assert.equal(
  handoff.isProjectHandoffUnsupportedHubError(new ProjectWorkApiError('HTTP 500', 500)),
  false,
);
assert.equal(
  handoff.classifyProjectHandoffError(new ProjectWorkApiError('HTTP 500', 500)),
  'unknown',
);

// ---------------------------------------------------------------------------
// 8. Wire API wrappers with mocked fetch (exact URL, body, abort signal, strict parsing)
// ---------------------------------------------------------------------------
const originalFetch = globalThis.fetch;
try {
  const recordedCalls = [];
  globalThis.fetch = async (url, init) => {
    recordedCalls.push({ url, init });
    if (String(url).startsWith('/api/projects?beforeId=')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            projects: [
              { id: 'prj_p2', name: 'Page 2', agentId: 'agt_2', cwd: '/repos/p2', createdAt: 2 },
            ],
            nextBeforeId: '',
          }),
      };
    }
    if (String(url) === '/api/projects') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            projects: [
              { id: 'prj_p1', name: 'Page 1', agentId: 'agt_1', cwd: '/repos/p1', createdAt: 1 },
            ],
            nextBeforeId: 'prj_p1',
          }),
      };
    }
    if (String(url).endsWith('/handoff-check')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status: 'ready',
            commit: SHA1_COMMIT,
            tree: SHA1_TREE,
            repository: 'github.com/example/project',
          }),
      };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const ac = new AbortController();
  const page1 = await handoff.listProjectHandoffTargetProjectsPage({ signal: ac.signal });
  assert.equal(page1.projects[0].id, 'prj_p1');
  assert.equal(page1.nextBeforeId, 'prj_p1');
  assert.equal(recordedCalls[0].url, '/api/projects');
  assert.equal(recordedCalls[0].init.signal, ac.signal);
  assert.equal(recordedCalls[0].init.credentials, 'include');

  const page2 = await handoff.listProjectHandoffTargetProjectsPage({
    beforeId: 'prj_p1',
    seenBeforeIds: new Set(['prj_p1']),
  });
  assert.equal(page2.projects[0].id, 'prj_p2');
  assert.equal(page2.nextBeforeId, '');
  assert.equal(recordedCalls[1].url, '/api/projects?beforeId=prj_p1');

  const readyRes = await handoff.checkProjectDeliveryHandoff({
    projectId: 'prj/src',
    taskId: 'ptk 1',
    deliveryId: 'pdl#1',
    targetProjectId: 'prj_target_2',
    expectedCommit: SHA1_COMMIT,
    signal: ac.signal,
  });
  assert.deepEqual(readyRes, {
    status: 'ready',
    commit: SHA1_COMMIT,
    tree: SHA1_TREE,
    repository: 'github.com/example/project',
  });
  const checkCall = recordedCalls[2];
  assert.equal(
    checkCall.url,
    '/api/projects/prj%2Fsrc/tasks/ptk%201/deliveries/pdl%231/handoff-check',
  );
  assert.equal(checkCall.init.method, 'POST');
  assert.equal(checkCall.init.credentials, 'include');
  assert.equal(checkCall.init.signal, ac.signal);
  const sentBody = JSON.parse(checkCall.init.body);
  assert.deepEqual(sentBody, { targetProjectId: 'prj_target_2' });
  assert.deepEqual(Object.keys(sentBody), ['targetProjectId']);

  // HTML 200 OK response MUST throw 502 INVALID_HANDOFF_RESPONSE
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => '<!doctype html><html><body>SPA fallback</body></html>',
  });
  await assertInvalidHandoffResponseAsync(
    handoff.checkProjectDeliveryHandoff({
      projectId: 'prj_1',
      taskId: 'ptk_1',
      deliveryId: 'pdl_1',
      targetProjectId: 'prj_2',
      expectedCommit: SHA1_COMMIT,
    }),
    'HTML 200 handoff-check response',
  );
  await assertInvalidHandoffResponseAsync(
    handoff.listProjectHandoffTargetProjectsPage(),
    'HTML 200 /api/projects response',
  );

  // Plain-text 404 vs JSON 404 NOT_FOUND
  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    text: async () => '404 page not found\n',
  });
  await assert.rejects(
    handoff.checkProjectDeliveryHandoff({
      projectId: 'prj_1',
      taskId: 'ptk_1',
      deliveryId: 'pdl_1',
      targetProjectId: 'prj_2',
      expectedCommit: SHA1_COMMIT,
    }),
    (err) => handoff.isProjectHandoffUnsupportedHubError(err) === true,
  );

  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    text: async () => JSON.stringify({ code: 'NOT_FOUND', message: 'not found' }),
  });
  await assert.rejects(
    handoff.checkProjectDeliveryHandoff({
      projectId: 'prj_1',
      taskId: 'ptk_1',
      deliveryId: 'pdl_1',
      targetProjectId: 'prj_2',
      expectedCommit: SHA1_COMMIT,
    }),
    (err) =>
      handoff.isProjectHandoffUnsupportedHubError(err) === false &&
      handoff.extractProjectHandoffErrorCode(err) === 'NOT_FOUND',
  );
} finally {
  globalThis.fetch = originalFetch;
}

// ---------------------------------------------------------------------------
// 9. EN & ZH i18n completeness + Strict Honesty (zero "Agent"/"Agents") + zero storage
// ---------------------------------------------------------------------------
function collectLeaves(obj, prefix = '') {
  const entries = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      entries.push([path, value]);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      entries.push(...collectLeaves(value, path));
    } else {
      throw new Error(`Unexpected i18n leaf at ${path}`);
    }
  }
  return entries;
}

const enLeaves = collectLeaves(handoffI18n.projectHandoffPreflightText.en);
const zhLeaves = collectLeaves(handoffI18n.projectHandoffPreflightText.zh);
assert.deepEqual(
  enLeaves.map(([k]) => k).sort(),
  zhLeaves.map(([k]) => k).sort(),
  'EN and ZH i18n trees must have identical keys',
);

for (const [lang, leaves] of [
  ['en', enLeaves],
  ['zh', zhLeaves],
]) {
  for (const [key, value] of leaves) {
    assert.ok(value.trim().length > 0, `${lang}.${key} must be non-empty`);
    assert.equal(
      /\bagents?\b/i.test(value),
      false,
      `Strict Honesty violation: ${lang}.${key} must not contain "Agent"/"Agents": ${value}`,
    );
  }
}

// Verify all 7 side statuses × 2 sides have distinct source vs target messages in both languages
for (const lang of ['en', 'zh']) {
  const copy = handoffI18n.projectHandoffPreflightText[lang];
  for (const status of handoff.PROJECT_HANDOFF_SIDE_STATUSES) {
    const srcText = handoffI18n.describeProjectHandoffSideDetail(status, 'source', copy);
    const tgtText = handoffI18n.describeProjectHandoffSideDetail(status, 'target', copy);
    assert.ok(srcText.length > 0);
    assert.ok(tgtText.length > 0);
    assert.notEqual(srcText, tgtText, `${lang}.${status} source vs target detail must be distinct`);
  }
  for (const status of handoff.PROJECT_HANDOFF_MISMATCH_STATUSES) {
    assert.ok(copy.mismatchStatuses[status].title.length > 0);
    assert.ok(copy.mismatchStatuses[status].detail.length > 0);
  }
  // Verify raw server error containing "Agent" is never surfaced verbatim
  const sanitized = handoffI18n.describeProjectHandoffError(
    new ProjectWorkApiError('Remote agent rejected request', 400),
    copy,
  );
  assert.equal(/\bagents?\b/i.test(sanitized), false);
  // Verify Object.prototype property names in error codes never resolve to functions
  for (const protoCode of ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty']) {
    const described = handoffI18n.describeProjectHandoffError(
      new ProjectWorkApiError('fallback text', 400, protoCode),
      copy,
    );
    assert.equal(typeof described, 'string');
    assert.equal(described, 'fallback text');
    const describedEmpty = handoffI18n.describeProjectHandoffError({ code: protoCode }, copy);
    assert.equal(typeof describedEmpty, 'string');
    assert.equal(describedEmpty, copy.errors.UNKNOWN_ERROR);
  }
  // Verify plain 404 maps to older Hub description while JSON 404 NOT_FOUND maps to NOT_FOUND
  assert.equal(
    handoffI18n.describeProjectHandoffError(new ProjectWorkApiError('HTTP 404', 404), copy),
    copy.unsupportedHubDescription,
  );
  assert.equal(
    handoffI18n.describeProjectHandoffError(
      new ProjectWorkApiError('missing', 404, 'NOT_FOUND'),
      copy,
    ),
    copy.errors.NOT_FOUND,
  );
}

// Verify zero browser storage persistence in preflight modules
for (const file of [
  './src/app/lib/projectHandoffPreflight.ts',
  './src/app/components/project-work/DeliveryHandoffPreflightPanel.tsx',
]) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  assert.equal(
    /\b(?:localStorage|sessionStorage)\b/.test(source),
    false,
    `${file} must never persist point-in-time preflight state to browser storage`,
  );
}

console.log('project-handoff-preflight-logic-check: ALL CHECKS PASSED');
