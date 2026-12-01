import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function compileTS(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
}

function toDataURL(code) {
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
}

const nav = await import(toDataURL(compileTS('./src/app/lib/navigationContinuity.ts')));
const scroll = await import(toDataURL(compileTS('./src/app/lib/transcriptScroll.ts')));
const apiMod = await import(toDataURL(compileTS('./src/app/lib/api.ts')));
const userInputMod = await import(toDataURL(compileTS('./src/app/lib/userInput.ts')));
const knowledgeStorageMod = await import(
  toDataURL(compileTS('./src/app/lib/projectKnowledgeCandidateStorage.ts')),
);

function createMockStorage(options = {}) {
  const store = new Map();
  return {
    _store: store,
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key) {
      if (options.throwOnGet?.(key)) {
        throw new Error('SecurityError');
      }
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      if (options.throwOnSet?.(key, value)) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      store.set(key, String(value));
    },
    removeItem(key) {
      if (options.throwOnRemove?.(key)) {
        throw new Error('SecurityError');
      }
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

function installStorage(storage) {
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  nav.resetNavigationContinuityMemoryForTest();
}

function installThrowingStorageGetter() {
  Object.defineProperty(globalThis, 'localStorage', {
    get() {
      const err = new Error('SecurityError: storage denied');
      err.name = 'SecurityError';
      throw err;
    },
    configurable: true,
  });
  nav.resetNavigationContinuityMemoryForTest();
}

function createMockContainer({
  scrollTop = 0,
  scrollHeight = 2000,
  clientHeight = 600,
  containerTop = 100,
  scrollBehavior = 'smooth',
  anchors = [],
}) {
  const styleLog = [];
  let currentBehavior = scrollBehavior;
  let currentScrollTop = scrollTop;
  const container = {
    get scrollTop() {
      return currentScrollTop;
    },
    set scrollTop(value) {
      styleLog.push({ behaviorDuringWrite: currentBehavior, writtenScrollTop: value });
      currentScrollTop = value;
    },
    scrollHeight,
    clientHeight,
    style: {
      get scrollBehavior() {
        return currentBehavior;
      },
      set scrollBehavior(value) {
        currentBehavior = value;
      },
    },
    getBoundingClientRect() {
      return {
        top: containerTop,
        bottom: containerTop + clientHeight,
        height: clientHeight,
      };
    },
    querySelectorAll(selector) {
      assert.equal(selector, `[${scroll.TRANSCRIPT_ANCHOR_ATTR}]`);
      return anchors.map((item) => ({
        getAttribute(attr) {
          return attr === scroll.TRANSCRIPT_ANCHOR_ATTR ? item.id : null;
        },
        getBoundingClientRect() {
          const top = containerTop + (item.offsetTop - currentScrollTop);
          return {
            top,
            bottom: top + item.height,
            height: item.height,
          };
        },
      }));
    },
    _styleLog: styleLog,
  };
  return container;
}

// ---------------------------------------------------------------------------
// 1. Constants & scroll target key helpers
// ---------------------------------------------------------------------------
{
  assert.equal(nav.NAV_CONTINUITY_NAMESPACE, 'codexBridge.navContinuity.v1:');
  assert.equal(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY, 'codexBridge.navContinuity.v1:legacyOwner');
  assert.equal(scroll.TRANSCRIPT_ANCHOR_ATTR, 'data-transcript-anchor-id');
  assert.equal(scroll.NEAR_BOTTOM_THRESHOLD_PX, 120);

  assert.equal(nav.chatScrollTargetKey('sess-1'), 'chat:session:sess-1');
  assert.equal(nav.chatScrollTargetKey('  sess/a:b  '), 'chat:session:sess%2Fa%3Ab');
  assert.equal(nav.chatScrollTargetKey('   '), '');
  assert.equal(nav.orchestrationScrollTargetKey('run-42'), 'orch:run:run-42');
  assert.equal(nav.orchestrationScrollTargetKey(' run/x:1 '), 'orch:run:run%2Fx%3A1');
  assert.equal(nav.orchestrationScrollTargetKey(''), '');
}

// ---------------------------------------------------------------------------
// 2. Account-scoped Chat & Orchestration continuity (two users, two targets each)
// ---------------------------------------------------------------------------
{
  const storage = createMockStorage();
  installStorage(storage);

  // User A remembers two chat targets across two agents
  const aChat1 = nav.rememberChatSession('user-a', 'agent-a1', 'sess-a1');
  assert.equal(aChat1.version, 1);
  assert.equal(aChat1.mode, 'session');
  assert.equal(aChat1.sessionId, 'sess-a1');
  assert.equal(aChat1.agentId, 'agent-a1');
  assert.deepEqual(aChat1.sessionByAgent, { 'agent-a1': 'sess-a1' });
  assert.deepEqual(aChat1.recentSessionIds, ['sess-a1']);

  const aChat2 = nav.rememberChatSession('user-a', 'agent-a2', 'sess-a2');
  assert.equal(aChat2.sessionId, 'sess-a2');
  assert.equal(aChat2.agentId, 'agent-a2');
  assert.deepEqual(aChat2.sessionByAgent, { 'agent-a1': 'sess-a1', 'agent-a2': 'sess-a2' });
  assert.deepEqual(aChat2.recentSessionIds, ['sess-a2', 'sess-a1']);
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-a');
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), 'agent-a2');
  assert.deepEqual(JSON.parse(storage.getItem('codexBridge.activeSessionByAgent')), {
    'agent-a1': 'sess-a1',
    'agent-a2': 'sess-a2',
  });

  // User A remembers two orchestration runs across two agents
  const aOrch1 = nav.rememberOrchestrationRun('user-a', 'agent-a1', 'run-a1');
  assert.equal(aOrch1.mode, 'run');
  assert.equal(aOrch1.runId, 'run-a1');
  const aOrch2 = nav.rememberOrchestrationRun('user-a', 'agent-a2', 'run-a2');
  assert.equal(aOrch2.runId, 'run-a2');
  assert.deepEqual(aOrch2.runByAgent, { 'agent-a1': 'run-a1', 'agent-a2': 'run-a2' });
  assert.deepEqual(aOrch2.recentRunIds, ['run-a2', 'run-a1']);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), 'run-a2');
  assert.deepEqual(JSON.parse(storage.getItem('codexBridge.activeOrchestrationRunByAgent')), {
    'agent-a1': 'run-a1',
    'agent-a2': 'run-a2',
  });

  // Before User B writes anything, User B MUST NOT read User A's legacy keys
  assert.equal(nav.canReadLegacyContinuity('user-a'), true);
  assert.equal(nav.canReadLegacyContinuity('user-b'), false);
  assert.equal(nav.canReadLegacyContinuity(''), false);
  assert.equal(nav.readChatContinuity('user-b').sessionId, '');
  assert.equal(nav.readChatContinuity('user-b').mode, 'new');
  assert.equal(nav.readInitialChatAgentId('user-b'), '');
  assert.equal(nav.readOrchestrationContinuity('user-b').runId, '');
  assert.equal(nav.readInitialOrchestrationAgentId('user-b'), '');
  assert.equal(nav.readRememberedOrchestrationRunId('user-b'), '');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-b'), []);

  // User B remembers two chat sessions -> resets legacy keys from User A first!
  nav.rememberChatSession('user-b', 'agent-b1', 'sess-b1');
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-b');
  assert.deepEqual(JSON.parse(storage.getItem('codexBridge.activeSessionByAgent')), {
    'agent-b1': 'sess-b1',
  });
  // Crucially, User A's legacy orchestration keys were cleared when legacy ownership switched to User B!
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunByAgent'), null);
  // So User B opening Orchestration for the first time will NEVER inherit User A's run!
  assert.equal(nav.readRememberedOrchestrationRunId('user-b'), '');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-b'), []);

  nav.rememberChatSession('user-b', 'agent-b2', 'sess-b2');
  nav.rememberOrchestrationRun('user-b', 'agent-b1', 'run-b1');
  nav.rememberOrchestrationRun('user-b', 'agent-b2', 'run-b2');

  // Verify User A's scoped continuity is completely untouched
  assert.equal(nav.readChatContinuity('user-a').sessionId, 'sess-a2');
  assert.deepEqual(nav.readChatContinuity('user-a').recentSessionIds, ['sess-a2', 'sess-a1']);
  assert.equal(nav.readOrchestrationContinuity('user-a').runId, 'run-a2');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-a'), ['run-a2', 'run-a1']);

  // Verify User B's scoped continuity
  assert.equal(nav.readChatContinuity('user-b').sessionId, 'sess-b2');
  assert.deepEqual(nav.readChatContinuity('user-b').recentSessionIds, ['sess-b2', 'sess-b1']);
  assert.equal(nav.readOrchestrationContinuity('user-b').runId, 'run-b2');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-b'), ['run-b2', 'run-b1']);

  // Recent IDs cap at 12 and dedupe with newest first
  for (let i = 1; i <= 15; i += 1) {
    nav.rememberChatSession('user-a', 'agent-a1', `sess-cap-${i}`);
  }
  nav.rememberChatSession('user-a', 'agent-a1', 'sess-cap-5');
  const capped = nav.readChatContinuity('user-a');
  assert.equal(capped.recentSessionIds.length, 12);
  assert.equal(capped.recentSessionIds[0], 'sess-cap-5');
  assert.equal(capped.recentSessionIds[1], 'sess-cap-15');
  assert.equal(new Set(capped.recentSessionIds).size, 12);
}

// ---------------------------------------------------------------------------
// 3. Legacy key fallback when legacyOwner is empty vs matching vs foreign
// ---------------------------------------------------------------------------
{
  const storage = createMockStorage();
  installStorage(storage);

  // Seed legacy keys with NO legacyOwner (pre-existing browser / legacy test fixture)
  storage.setItem('codexBridge.selectedAgentId', 'agent-legacy');
  storage.setItem(
    'codexBridge.activeSessionByAgent',
    JSON.stringify({ 'agent-legacy': 'sess-legacy' }),
  );
  storage.setItem('codexBridge.activeOrchestrationRunId', 'run-legacy');
  storage.setItem(
    'codexBridge.activeOrchestrationRunByAgent',
    JSON.stringify({ 'agent-legacy': 'run-legacy', 'agent-other': 'run-other' }),
  );

  assert.equal(nav.canReadLegacyContinuity('user-a'), true);
  const legacyChat = nav.readChatContinuity('user-a');
  assert.equal(legacyChat.mode, 'session');
  assert.equal(legacyChat.agentId, 'agent-legacy');
  assert.equal(legacyChat.sessionId, 'sess-legacy');
  assert.deepEqual(legacyChat.recentSessionIds, ['sess-legacy']);
  assert.equal(nav.readInitialChatAgentId('user-a'), 'agent-legacy');

  const legacyOrch = nav.readOrchestrationContinuity('user-a');
  assert.equal(legacyOrch.mode, 'run');
  assert.equal(legacyOrch.agentId, 'agent-legacy');
  assert.equal(legacyOrch.runId, 'run-legacy');
  assert.deepEqual(legacyOrch.recentRunIds, ['run-legacy', 'run-other']);
  assert.equal(nav.readInitialOrchestrationAgentId('user-a'), 'agent-legacy');
  assert.equal(nav.readRememberedOrchestrationRunId('user-a'), 'run-legacy');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-a'), ['run-legacy', 'run-other']);

  // Once legacyOwner is set to user-a, user-a can still read legacy, but user-b is strictly blocked
  storage.setItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY, 'user-a');
  assert.equal(nav.canReadLegacyContinuity('user-a'), true);
  assert.equal(nav.canReadLegacyContinuity('user-b'), false);
  assert.equal(nav.readChatContinuity('user-b').sessionId, '');
  assert.equal(nav.readInitialChatAgentId('user-b'), '');
  assert.equal(nav.readOrchestrationContinuity('user-b').runId, '');
  assert.equal(nav.readInitialOrchestrationAgentId('user-b'), '');
  assert.equal(nav.readRememberedOrchestrationRunId('user-b'), '');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-b'), []);
}

// ---------------------------------------------------------------------------
// 4. clearAccountNavigationContinuity isolation & legacy cleanup
// ---------------------------------------------------------------------------
{
  const storage = createMockStorage();
  installStorage(storage);

  storage.setItem('codexBridge.theme', 'dark');
  nav.rememberChatSession('user-b', 'agent-b', 'sess-b1');
  nav.rememberOrchestrationRun('user-b', 'agent-b', 'run-b1');
  nav.writeTranscriptScroll('user-b', nav.chatScrollTargetKey('sess-b1'), {
    mode: 'position',
    scrollTop: 420,
    scrollHeight: 2000,
    clientHeight: 600,
    updatedAt: 1000,
  });

  // Also test prefix-similar account names don't collide with user-a
  nav.rememberChatSession('user-a-2', 'agent-a2', 'sess-a2');
  nav.rememberChatSession('user-a:extra', 'agent-ax', 'sess-ax');

  // Now User A writes last so User A owns legacy
  nav.rememberChatSession('user-a', 'agent-a', 'sess-a1');
  nav.rememberOrchestrationRun('user-a', 'agent-a', 'run-a1');
  nav.writeTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1'), {
    mode: 'position',
    scrollTop: 250,
    scrollHeight: 1800,
    clientHeight: 600,
    updatedAt: 2000,
  });
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-a');

  nav.clearAccountNavigationContinuity('user-a');

  // User A scoped & owned legacy keys are gone
  assert.equal(nav.readChatContinuity('user-a').sessionId, '');
  assert.equal(nav.readOrchestrationContinuity('user-a').runId, '');
  assert.equal(nav.readTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1')), null);
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), null);
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), null);
  assert.equal(storage.getItem('codexBridge.activeSessionByAgent'), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunByAgent'), null);

  // User B, prefix-similar users, and non-continuity preferences remain intact
  assert.equal(storage.getItem('codexBridge.theme'), 'dark');
  assert.equal(nav.readChatContinuity('user-b').sessionId, 'sess-b1');
  assert.equal(nav.readOrchestrationContinuity('user-b').runId, 'run-b1');
  assert.equal(nav.readTranscriptScroll('user-b', nav.chatScrollTargetKey('sess-b1'))?.scrollTop, 420);
  assert.equal(nav.readChatContinuity('user-a-2').sessionId, 'sess-a2');
  assert.equal(nav.readChatContinuity('user-a:extra').sessionId, 'sess-ax');

  // When User B owns legacy, clearing User A must NOT delete User B's legacy keys
  nav.rememberChatSession('user-a', 'agent-a', 'sess-a-temp');
  nav.rememberChatSession('user-b', 'agent-b', 'sess-b2');
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-b');

  nav.clearAccountNavigationContinuity('user-a');
  assert.equal(nav.readChatContinuity('user-a').sessionId, '');
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-b');
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), 'agent-b');
  assert.equal(nav.readChatContinuity('user-b').sessionId, 'sess-b2');
}

{
  const storage = createMockStorage();
  installStorage(storage);
  storage.setItem('codexBridge.selectedAgentId', 'agent-a');
  storage.setItem('codexBridge.activeSessionByAgent', JSON.stringify({ 'agent-a': 'sess-a1' }));
  storage.setItem('codexBridge.activeOrchestrationRunId', 'run-a1');

  nav.clearAccountNavigationContinuity('user-a');
  assert.equal(nav.readChatContinuity('user-b').sessionId, '');
  assert.equal(nav.readOrchestrationContinuity('user-b').runId, '');
}

// ---------------------------------------------------------------------------
// 5. Storage unavailable / SecurityError / QuotaExceededError in-memory fallback
// ---------------------------------------------------------------------------
{
  // 5a. localStorage undefined
  installStorage(undefined);
  nav.rememberChatSession('user-mem', 'agent-m1', 'sess-m1');
  assert.equal(nav.readChatContinuity('user-mem').sessionId, 'sess-m1');
  assert.equal(nav.canReadLegacyContinuity('user-mem'), true);
  assert.equal(nav.canReadLegacyContinuity('user-other'), false);
  nav.rememberOrchestrationRun('user-mem', 'agent-m1', 'run-m1');
  assert.equal(nav.readRememberedOrchestrationRunId('user-mem'), 'run-m1');
  nav.writeTranscriptScroll('user-mem', nav.chatScrollTargetKey('sess-m1'), {
    mode: 'position',
    scrollTop: 310,
    scrollHeight: 1500,
    clientHeight: 500,
    updatedAt: 5000,
  });
  assert.equal(nav.readTranscriptScroll('user-mem', nav.chatScrollTargetKey('sess-m1'))?.scrollTop, 310);
  nav.clearAccountNavigationContinuity('user-mem');
  assert.equal(nav.readChatContinuity('user-mem').sessionId, '');
  assert.equal(nav.readRememberedOrchestrationRunId('user-mem'), '');
  assert.equal(nav.readTranscriptScroll('user-mem', nav.chatScrollTargetKey('sess-m1')), null);

  // 5b. localStorage getter throws SecurityError
  installThrowingStorageGetter();
  nav.rememberChatSession('user-sec', 'agent-s1', 'sess-s1');
  assert.equal(nav.readChatContinuity('user-sec').sessionId, 'sess-s1');
  nav.clearAccountNavigationContinuity('user-sec');
  assert.equal(nav.readChatContinuity('user-sec').sessionId, '');

  // 5c. localStorage.setItem throws QuotaExceededError while getItem returns older data
  let failSet = false;
  const quotaStorage = createMockStorage({
    throwOnSet: () => failSet,
  });
  installStorage(quotaStorage);

  nav.rememberChatSession('user-q', 'agent-q1', 'sess-old');
  assert.equal(nav.readChatContinuity('user-q').sessionId, 'sess-old');

  failSet = true;
  nav.rememberChatSession('user-q', 'agent-q2', 'sess-new-in-mem');
  // Must read the newer in-memory value, NOT stale 'sess-old' from localStorage!
  assert.equal(nav.readChatContinuity('user-q').sessionId, 'sess-new-in-mem');
  assert.equal(nav.readChatContinuity('user-q').agentId, 'agent-q2');

  nav.rememberOrchestrationRun('user-q2', 'agent-q2', 'run-q2');
  // In-memory legacyOwner updated to 'user-q2', blocking 'user-q3' from reading legacy!
  assert.equal(nav.canReadLegacyContinuity('user-q2'), true);
  assert.equal(nav.canReadLegacyContinuity('user-q3'), false);

  nav.writeTranscriptScroll('user-q', nav.chatScrollTargetKey('sess-new-in-mem'), {
    mode: 'position',
    scrollTop: 180,
    scrollHeight: 1600,
    clientHeight: 500,
    updatedAt: 9999,
  });
  assert.equal(
    nav.readTranscriptScroll('user-q', nav.chatScrollTargetKey('sess-new-in-mem'))?.scrollTop,
    180,
  );

  nav.clearAccountNavigationContinuity('user-q');
  assert.equal(nav.readChatContinuity('user-q').sessionId, '');
}

// ---------------------------------------------------------------------------
// 6. isOwnedByAccount & pickRecoveredChatSession & forgetChatSession
// ---------------------------------------------------------------------------
{
  const storage = createMockStorage();
  installStorage(storage);

  // isOwnedByAccount checks
  assert.equal(nav.isOwnedByAccount(null, 'user-a'), false);
  assert.equal(nav.isOwnedByAccount(undefined, 'user-a'), false);
  assert.equal(nav.isOwnedByAccount({ userId: 'user-a' }, ''), false);
  assert.equal(nav.isOwnedByAccount({ userId: 'user-a' }, 'user-a'), true);
  assert.equal(nav.isOwnedByAccount({ userId: ' user-a ' }, 'user-a'), true);
  assert.equal(nav.isOwnedByAccount({ userId: undefined }, 'user-a'), true);
  assert.equal(nav.isOwnedByAccount({ userId: '' }, 'user-a'), true);
  assert.equal(nav.isOwnedByAccount({ userId: null }, 'user-a'), true);
  assert.equal(nav.isOwnedByAccount({ userId: 'user-b' }, 'user-a'), false);

  // Seed continuity: recent order [sess-deleted-1, sess-foreign, sess-valid-2, sess-deleted-3]
  nav.rememberChatSession('user-a', 'agent-1', 'sess-deleted-3');
  nav.rememberChatSession('user-a', 'agent-2', 'sess-valid-2');
  nav.rememberChatSession('user-a', 'agent-1', 'sess-foreign');
  nav.rememberChatSession('user-a', 'agent-1', 'sess-deleted-1');

  const agents = [
    { id: 'agent-1', userId: 'user-a' },
    { id: 'agent-2', userId: 'user-a' },
    { id: 'agent-b', userId: 'user-b' },
  ];
  const sessions = [
    { id: 'sess-foreign', agentId: 'agent-1', userId: 'user-b' },
    { id: 'sess-valid-2', agentId: 'agent-2', userId: 'user-a' },
    { id: 'sess-agent1-other', agentId: 'agent-1', userId: 'user-a' },
  ];

  const recovered = nav.pickRecoveredChatSession('user-a', sessions, agents);
  assert.equal(recovered.session?.id, 'sess-valid-2');
  assert.equal(recovered.agentId, 'agent-2');

  // Session whose agent is missing from owned agents is skipped
  const recoveredMissingAgent = nav.pickRecoveredChatSession(
    'user-a',
    sessions,
    [{ id: 'agent-1', userId: 'user-a' }],
  );
  assert.equal(recoveredMissingAgent.session?.id, 'sess-agent1-other');
  assert.equal(recoveredMissingAgent.agentId, 'agent-1');

  // Fallback to per-agent remembered session when mode === 'new'
  nav.rememberChatSession('user-a', 'agent-1', 'sess-agent1-remembered');
  nav.rememberChatSession('user-a', 'agent-2', 'sess-valid-2');
  const clearedToNew = nav.rememberChatAgentSelection('user-a', 'agent-1', {
    clearActiveSession: true,
  });
  assert.equal(clearedToNew.mode, 'new');
  assert.equal(clearedToNew.sessionId, '');
  assert.equal(clearedToNew.agentId, 'agent-1');
  assert.equal(clearedToNew.sessionByAgent['agent-1'], 'sess-agent1-remembered');
  assert.deepEqual(clearedToNew.recentSessionIds, [
    'sess-valid-2',
    'sess-agent1-remembered',
    'sess-deleted-1',
    'sess-foreign',
    'sess-deleted-3',
  ]);

  const fallbackSessions = [
    { id: 'sess-agent1-first', agentId: 'agent-1', userId: 'user-a' },
    { id: 'sess-agent1-remembered', agentId: 'agent-1', userId: 'user-a' },
    { id: 'sess-valid-2', agentId: 'agent-2', userId: 'user-a' },
  ];
  const recoveredPerAgent = nav.pickRecoveredChatSession('user-a', fallbackSessions, agents);
  assert.equal(recoveredPerAgent.agentId, 'agent-1');
  assert.equal(recoveredPerAgent.session?.id, 'sess-agent1-remembered');

  // Preferred agent overrides continuity.agentId when mode !== 'session'
  const recoveredPreferred = nav.pickRecoveredChatSession(
    'user-a',
    fallbackSessions,
    agents,
    'agent-2',
  );
  assert.equal(recoveredPreferred.agentId, 'agent-2');
  assert.equal(recoveredPreferred.session?.id, 'sess-valid-2');

  // When agents list only contains foreign agents, returns null / ''
  const noOwnedAgents = nav.pickRecoveredChatSession(
    'user-a',
    fallbackSessions,
    [{ id: 'agent-b', userId: 'user-b' }],
  );
  assert.equal(noOwnedAgents.session, null);
  assert.equal(noOwnedAgents.agentId, '');

  // forgetChatSession cleans sessionId, recentSessionIds, matching sessionByAgent, legacy, AND scroll snapshot
  nav.rememberChatSession('user-a', 'agent-1', 'sess-1');
  nav.rememberChatSession('user-a', 'agent-2', 'sess-2');
  nav.writeTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-2'), {
    mode: 'position',
    scrollTop: 222,
    scrollHeight: 1500,
    clientHeight: 500,
    updatedAt: 1000,
  });
  const afterForget2 = nav.forgetChatSession('user-a', 'sess-2', 'agent-2');
  assert.equal(afterForget2.mode, 'session');
  assert.equal(afterForget2.sessionId, 'sess-1');
  assert.equal(afterForget2.agentId, 'agent-1');
  assert.equal(afterForget2.sessionByAgent['agent-2'], undefined);
  assert.equal(afterForget2.sessionByAgent['agent-1'], 'sess-1');
  assert.ok(!afterForget2.recentSessionIds.includes('sess-2'));
  assert.equal(nav.readTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-2')), null);
  assert.equal(
    JSON.parse(storage.getItem('codexBridge.activeSessionByAgent'))['agent-2'],
    undefined,
  );
  // Forgetting an unrelated sessionId with agent-1 must NOT delete agent-1's active 'sess-1'
  const afterForgetOther = nav.forgetChatSession('user-a', 'sess-nonexistent', 'agent-1');
  assert.equal(afterForgetOther.sessionByAgent['agent-1'], 'sess-1');
}

// ---------------------------------------------------------------------------
// 7. Orchestration candidates, rememberOrchestrationNewDraft, forgetOrchestrationRun
// ---------------------------------------------------------------------------
{
  const storage = createMockStorage();
  installStorage(storage);

  nav.rememberOrchestrationRun('user-o', 'agent-1', 'run-1');
  nav.rememberOrchestrationRun('user-o', 'agent-2', 'run-2');
  nav.rememberOrchestrationRun('user-o', 'agent-2', 'run-3');
  nav.writeTranscriptScroll('user-o', nav.orchestrationScrollTargetKey('run-3'), {
    mode: 'position',
    scrollTop: 640,
    scrollHeight: 2400,
    clientHeight: 600,
    updatedAt: 2000,
  });

  assert.equal(nav.readRememberedOrchestrationRunId('user-o'), 'run-3');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-o'), ['run-3', 'run-2', 'run-1']);

  // forgetOrchestrationRun on active run promotes next valid candidate ('run-2') & deletes scroll
  const afterForget3 = nav.forgetOrchestrationRun('user-o', 'run-3', 'agent-2');
  assert.equal(afterForget3.mode, 'run');
  assert.equal(afterForget3.runId, 'run-2');
  assert.deepEqual(afterForget3.recentRunIds, ['run-2', 'run-1']);
  assert.equal(afterForget3.runByAgent['agent-2'], undefined);
  assert.equal(afterForget3.runByAgent['agent-1'], 'run-1');
  assert.equal(nav.readTranscriptScroll('user-o', nav.orchestrationScrollTargetKey('run-3')), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), 'run-2');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-o'), ['run-2', 'run-1']);

  // forgetOrchestrationRun on 'run-2' promotes 'run-1' and switches agentId to 'agent-1'
  const afterForget2 = nav.forgetOrchestrationRun('user-o', 'run-2');
  assert.equal(afterForget2.mode, 'run');
  assert.equal(afterForget2.runId, 'run-1');
  assert.equal(afterForget2.agentId, 'agent-1');
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), 'run-1');

  // forgetOrchestrationRun on last remaining run clears to mode: 'new' & removes legacy runId
  const afterForget1 = nav.forgetOrchestrationRun('user-o', 'run-1');
  assert.equal(afterForget1.mode, 'new');
  assert.equal(afterForget1.runId, '');
  assert.deepEqual(afterForget1.recentRunIds, []);
  assert.equal(nav.readRememberedOrchestrationRunId('user-o'), '');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-o'), []);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), null);

  // rememberOrchestrationNewDraft suppresses recovery candidates while keeping agent
  nav.rememberOrchestrationRun('user-o', 'agent-1', 'run-10');
  assert.equal(nav.readRememberedOrchestrationRunId('user-o'), 'run-10');
  const draftRecord = nav.rememberOrchestrationNewDraft('user-o', 'agent-2');
  assert.equal(draftRecord.mode, 'new');
  assert.equal(draftRecord.runId, '');
  assert.equal(draftRecord.agentId, 'agent-2');
  assert.equal(nav.readRememberedOrchestrationRunId('user-o'), '');
  assert.deepEqual(nav.listOrchestrationRecoveryCandidates('user-o'), []);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), null);
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), 'agent-2');

  // Empty agentId in rememberOrchestrationNewDraft does not overwrite selectedAgentId
  nav.rememberOrchestrationNewDraft('user-o', '');
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), 'agent-2');
}

// ---------------------------------------------------------------------------
// 8. isDefinitiveInvalidationError
// ---------------------------------------------------------------------------
{
  assert.equal(nav.isDefinitiveInvalidationError(new apiMod.ApiError('Forbidden', 403)), true);
  assert.equal(nav.isDefinitiveInvalidationError(new apiMod.ApiError('Not Found', 404)), true);
  assert.equal(nav.isDefinitiveInvalidationError(new apiMod.ApiError('Gone', 410)), true);
  assert.equal(nav.isDefinitiveInvalidationError({ status: 403 }), true);
  assert.equal(nav.isDefinitiveInvalidationError({ status: 404 }), true);
  assert.equal(nav.isDefinitiveInvalidationError({ status: 410 }), true);

  for (const transient of [
    new apiMod.ApiError('Unauthorized', 401),
    new apiMod.ApiError('Timeout', 408),
    new apiMod.ApiError('Too Many Requests', 429),
    new apiMod.ApiError('Internal Error', 500),
    new apiMod.ApiError('Bad Gateway', 502),
    new apiMod.ApiError('Service Unavailable', 503),
    new apiMod.ApiError('Gateway Timeout', 504),
    new TypeError('Failed to fetch'),
    new Error('Network offline'),
    { status: 0 },
    { status: '404' },
    null,
    undefined,
    '404',
  ]) {
    assert.equal(
      nav.isDefinitiveInvalidationError(transient),
      false,
      `transient error should not invalidate continuity: ${String(transient)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// 9. computeRestoredScrollTop & DOM capture/apply scroll helpers
// ---------------------------------------------------------------------------
{
  // 9a. Follow-latest (mode: 'bottom') tracks appended content
  const bottomSnap = {
    mode: 'bottom',
    scrollTop: 1400,
    scrollHeight: 2000,
    clientHeight: 600,
    updatedAt: 1000,
  };
  assert.deepEqual(
    scroll.computeRestoredScrollTop({
      snapshot: bottomSnap,
      scrollHeight: 3600, // new messages appended!
      clientHeight: 600,
    }),
    { scrollTop: 3000, stickToBottom: true, showScrollBottom: false },
  );

  // 9b. Anchored position preserved when content is APPENDED
  const anchoredSnap = {
    mode: 'position',
    scrollTop: 600,
    scrollHeight: 2000,
    clientHeight: 600,
    anchorId: 'msg-5',
    anchorOffset: 24,
    updatedAt: 1000,
  };
  assert.deepEqual(
    scroll.computeRestoredScrollTop({
      snapshot: anchoredSnap,
      scrollHeight: 4200, // 2200px appended below
      clientHeight: 600,
      currentScrollTop: 0,
      anchorDeltaFromContainerTop: 624, // still at offset 624 from top
    }),
    { scrollTop: 600, stickToBottom: false, showScrollBottom: true },
  );

  // 9c. Anchored position preserved when content is PREPENDED (+450px inserted above anchor)
  assert.deepEqual(
    scroll.computeRestoredScrollTop({
      snapshot: anchoredSnap,
      scrollHeight: 2450,
      clientHeight: 600,
      currentScrollTop: 0,
      anchorDeltaFromContainerTop: 1074, // 624 + 450
    }),
    { scrollTop: 1050, stickToBottom: false, showScrollBottom: true },
  );

  // 9d. Anchored position works with non-zero currentScrollTop and negative anchorOffset
  const partialAnchorSnap = {
    mode: 'position',
    scrollTop: 600,
    scrollHeight: 2000,
    clientHeight: 600,
    anchorId: 'msg-tall',
    anchorOffset: -45,
    updatedAt: 1000,
  };
  assert.deepEqual(
    scroll.computeRestoredScrollTop({
      snapshot: partialAnchorSnap,
      scrollHeight: 2600,
      clientHeight: 600,
      currentScrollTop: 200,
      anchorDeltaFromContainerTop: 355, // element at 555px -> 555 - 200 = 355
    }),
    { scrollTop: 600, stickToBottom: false, showScrollBottom: true },
  );

  // 9e. Content shrank moderately -> clamps safely to maxScrollTop, keeps stickToBottom: false
  assert.deepEqual(
    scroll.computeRestoredScrollTop({
      snapshot: {
        mode: 'position',
        scrollTop: 1800,
        scrollHeight: 2600,
        clientHeight: 600,
        updatedAt: 1000,
      },
      scrollHeight: 1400, // maxScrollTop = 800
      clientHeight: 600,
      anchorDeltaFromContainerTop: null,
    }),
    { scrollTop: 800, stickToBottom: false, showScrollBottom: false },
  );

  // 9f. Content shrank so no overflow remains (maxScrollTop === 0)
  assert.deepEqual(
    scroll.computeRestoredScrollTop({
      snapshot: anchoredSnap,
      scrollHeight: 480,
      clientHeight: 600,
      anchorDeltaFromContainerTop: null,
    }),
    { scrollTop: 0, stickToBottom: true, showScrollBottom: false },
  );

  // 9g. scrollTop === 0 on tall transcript must stay at top (0) and showScrollBottom: true
  assert.deepEqual(
    scroll.computeRestoredScrollTop({
      snapshot: {
        mode: 'position',
        scrollTop: 0,
        scrollHeight: 3000,
        clientHeight: 600,
        updatedAt: 1000,
      },
      scrollHeight: 3000,
      clientHeight: 600,
      anchorDeltaFromContainerTop: null,
    }),
    { scrollTop: 0, stickToBottom: false, showScrollBottom: true },
  );

  // 9h. DOM captureTranscriptScrollSnapshot & applyTranscriptScrollSnapshot
  // Hidden/unlaid-out container returns null (never overwrites saved scroll)
  const hiddenContainer = createMockContainer({ scrollTop: 0, scrollHeight: 0, clientHeight: 0 });
  assert.equal(scroll.captureTranscriptScrollSnapshot(hiddenContainer), null);

  // Near-bottom container captures mode: 'bottom'
  const nearBottomContainer = createMockContainer({
    scrollTop: 1320, // 2000 - 1320 - 600 = 80 <= 120
    scrollHeight: 2000,
    clientHeight: 600,
  });
  const nearBottomSnap = scroll.captureTranscriptScrollSnapshot(nearBottomContainer);
  assert.equal(nearBottomSnap?.mode, 'bottom');
  assert.equal(nearBottomSnap?.scrollTop, 1320);

  // Scrolled-up container picks first visible non-zero-height anchor with special characters in ID
  const trickyId = 'turn:run-1:"quoted"[0]\\step';
  const scrolledUpContainer = createMockContainer({
    scrollTop: 600,
    scrollHeight: 2400,
    clientHeight: 600,
    anchors: [
      { id: 'above-viewport', offsetTop: 100, height: 150 },
      { id: 'barely-clipped', offsetTop: 500, height: 102 }, // bottom = containerTop + 2 <= top + 4
      { id: 'zero-height', offsetTop: 610, height: 0 },
      { id: trickyId, offsetTop: 624, height: 180 },
      { id: 'below-first', offsetTop: 820, height: 180 },
    ],
  });
  const capturedPosition = scroll.captureTranscriptScrollSnapshot(scrolledUpContainer);
  assert.equal(capturedPosition?.mode, 'position');
  assert.equal(capturedPosition?.scrollTop, 600);
  assert.equal(capturedPosition?.anchorId, trickyId);
  assert.equal(capturedPosition?.anchorOffset, 24);

  // Apply captured position onto remounted container where 300px was prepended & 800px appended
  const remountedContainer = createMockContainer({
    scrollTop: 0,
    scrollHeight: 3500,
    clientHeight: 600,
    scrollBehavior: 'smooth',
    anchors: [
      { id: 'prepended-old', offsetTop: 0, height: 300 },
      { id: trickyId, offsetTop: 924, height: 180 }, // shifted +300px
    ],
  });
  const applied = scroll.applyTranscriptScrollSnapshot(remountedContainer, capturedPosition, true);
  assert.deepEqual(applied, { stickToBottom: false, showScrollBottom: true });
  assert.equal(remountedContainer.scrollTop, 900); // 924 - 24 = 900
  assert.equal(remountedContainer.style.scrollBehavior, 'smooth');
  assert.equal(remountedContainer._styleLog.at(-1)?.behaviorDuringWrite, 'auto');

  // hasItems: false suppresses showScrollBottom
  const appliedEmpty = scroll.applyTranscriptScrollSnapshot(
    remountedContainer,
    capturedPosition,
    false,
  );
  assert.deepEqual(appliedEmpty, { stickToBottom: false, showScrollBottom: false });

  // Null snapshot scrolls immediately to bottom and restores smooth behavior
  const bottomApply = scroll.applyTranscriptScrollSnapshot(remountedContainer, null, true);
  assert.deepEqual(bottomApply, { stickToBottom: true, showScrollBottom: false });
  assert.equal(remountedContainer.scrollTop, 3500);
  assert.equal(remountedContainer.style.scrollBehavior, 'smooth');
  assert.equal(remountedContainer._styleLog.at(-1)?.behaviorDuringWrite, 'auto');
}

// ---------------------------------------------------------------------------
// 10. Scroll snapshot LRU eviction bound (max 60 entries)
// ---------------------------------------------------------------------------
{
  const storage = createMockStorage();
  installStorage(storage);

  // Write 75 entries with ascending timestamps -> oldest 15 must be evicted
  for (let i = 1; i <= 75; i += 1) {
    nav.writeTranscriptScroll('user-lru', nav.chatScrollTargetKey(`sess-${i}`), {
      mode: 'position',
      scrollTop: i * 10,
      scrollHeight: 3000,
      clientHeight: 600,
      updatedAt: 1000 + i,
    });
  }

  const rawMap = JSON.parse(storage.getItem('codexBridge.navContinuity.v1:user-lru:scroll'));
  assert.equal(Object.keys(rawMap).length, nav.NAV_CONTINUITY_MAX_SCROLL_SNAPSHOTS);
  assert.equal(nav.NAV_CONTINUITY_MAX_SCROLL_SNAPSHOTS, 60);

  for (let i = 1; i <= 15; i += 1) {
    assert.equal(
      nav.readTranscriptScroll('user-lru', nav.chatScrollTargetKey(`sess-${i}`)),
      null,
      `oldest entry sess-${i} should be evicted`,
    );
  }
  for (let i = 16; i <= 75; i += 1) {
    assert.equal(
      nav.readTranscriptScroll('user-lru', nav.chatScrollTargetKey(`sess-${i}`))?.scrollTop,
      i * 10,
      `recent entry sess-${i} should be preserved`,
    );
  }

  // Refreshing sess-16 with newer timestamp keeps it while evicting sess-17 when sess-76 arrives
  nav.writeTranscriptScroll('user-lru', nav.chatScrollTargetKey('sess-16'), {
    mode: 'position',
    scrollTop: 999,
    scrollHeight: 3000,
    clientHeight: 600,
    updatedAt: 99999,
  });
  nav.writeTranscriptScroll('user-lru', nav.chatScrollTargetKey('sess-76'), {
    mode: 'position',
    scrollTop: 760,
    scrollHeight: 3000,
    clientHeight: 600,
    updatedAt: 1076,
  });
  assert.equal(nav.readTranscriptScroll('user-lru', nav.chatScrollTargetKey('sess-16'))?.scrollTop, 999);
  assert.equal(nav.readTranscriptScroll('user-lru', nav.chatScrollTargetKey('sess-17')), null);
  assert.equal(nav.readTranscriptScroll('user-lru', nav.chatScrollTargetKey('sess-76'))?.scrollTop, 760);

  // Equal-timestamp tie-breaking keeps the most recently inserted 60 entries
  nav.clearAccountNavigationContinuity('user-lru');
  for (let i = 1; i <= 65; i += 1) {
    nav.writeTranscriptScroll('user-lru', nav.orchestrationScrollTargetKey(`run-${i}`), {
      mode: 'position',
      scrollTop: i * 5,
      scrollHeight: 2500,
      clientHeight: 600,
      updatedAt: 5000,
    });
  }
  assert.equal(nav.readTranscriptScroll('user-lru', nav.orchestrationScrollTargetKey('run-1')), null);
  assert.equal(nav.readTranscriptScroll('user-lru', nav.orchestrationScrollTargetKey('run-5')), null);
  assert.equal(nav.readTranscriptScroll('user-lru', nav.orchestrationScrollTargetKey('run-6'))?.scrollTop, 30);
  assert.equal(nav.readTranscriptScroll('user-lru', nav.orchestrationScrollTargetKey('run-65'))?.scrollTop, 325);
}

// ---------------------------------------------------------------------------
// 11. Cross-account reconciliation, tainted legacy purge & active-account write fence
// ---------------------------------------------------------------------------
{
  // 11a. Unauthenticated / 401 reconciliation clears ALL accounts + legacy, keeps prefs, and fences writes
  const storage = createMockStorage();
  installStorage(storage);

  storage.setItem('codexBridge.theme', 'dark');
  storage.setItem('codexBridge.language', 'en');
  nav.rememberChatSession('user-a', 'agent-a', 'sess-a1');
  nav.rememberOrchestrationRun('user-a', 'agent-a', 'run-a1');
  nav.writeTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1'), {
    mode: 'position',
    scrollTop: 300,
    scrollHeight: 2000,
    clientHeight: 600,
    updatedAt: 1000,
  });
  nav.rememberChatSession('user-b', 'agent-b', 'sess-b1');
  nav.rememberOrchestrationRun('user-b', 'agent-b', 'run-b1');
  nav.writeTranscriptScroll('user-b', nav.orchestrationScrollTargetKey('run-b1'), {
    mode: 'position',
    scrollTop: 450,
    scrollHeight: 2400,
    clientHeight: 600,
    updatedAt: 2000,
  });

  nav.reconcileNavigationContinuityForAccount(null);

  assert.equal(nav.canPersistNavigationContinuity('user-a'), false);
  assert.equal(nav.canPersistNavigationContinuity('user-b'), false);
  assert.equal(nav.canReadLegacyContinuity('user-a'), false);
  assert.equal(nav.readChatContinuity('user-a').sessionId, '');
  assert.equal(nav.readChatContinuity('user-b').sessionId, '');
  assert.equal(nav.readOrchestrationContinuity('user-a').runId, '');
  assert.equal(nav.readOrchestrationContinuity('user-b').runId, '');
  assert.equal(nav.readTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1')), null);
  assert.equal(nav.readTranscriptScroll('user-b', nav.orchestrationScrollTargetKey('run-b1')), null);
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), null);
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), null);
  assert.equal(storage.getItem('codexBridge.activeSessionByAgent'), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunByAgent'), null);
  assert.equal(storage.getItem('codexBridge.theme'), 'dark');
  assert.equal(storage.getItem('codexBridge.language'), 'en');

  // Delayed/unmount writes after unauthenticated fence MUST NOT resurrect any keys
  nav.writeTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1'), {
    mode: 'position',
    scrollTop: 999,
    scrollHeight: 2000,
    clientHeight: 600,
    updatedAt: 3000,
  });
  nav.rememberChatSession('user-a', 'agent-a', 'sess-resurrected');
  nav.rememberChatAgentSelection('user-a', 'agent-a', { clearActiveSession: true });
  nav.forgetChatSession('user-a', 'sess-a1');
  nav.rememberOrchestrationRun('user-a', 'agent-a', 'run-resurrected');
  nav.rememberOrchestrationNewDraft('user-a', 'agent-a');
  nav.forgetOrchestrationRun('user-a', 'run-a1');
  nav.deleteTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1'));

  assert.deepEqual(Array.from(storage._store.keys()).sort(), [
    'codexBridge.language',
    'codexBridge.theme',
  ]);
}

{
  // 11b. Switching active account purges previous account + legacy, keeps own data, and fences former account
  const storage = createMockStorage();
  installStorage(storage);

  nav.rememberChatSession('user-b', 'agent-b', 'sess-b1');
  nav.writeTranscriptScroll('user-b', nav.chatScrollTargetKey('sess-b1'), {
    mode: 'position',
    scrollTop: 510,
    scrollHeight: 2200,
    clientHeight: 600,
    updatedAt: 1000,
  });
  nav.rememberChatSession('user-a', 'agent-a', 'sess-a1');
  nav.rememberOrchestrationRun('user-a', 'agent-a', 'run-a1');
  nav.writeTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1'), {
    mode: 'position',
    scrollTop: 240,
    scrollHeight: 1800,
    clientHeight: 600,
    updatedAt: 1500,
  });
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-a');

  nav.reconcileNavigationContinuityForAccount('user-b', { previousUserId: 'user-a' });

  assert.equal(nav.canPersistNavigationContinuity('user-b'), true);
  assert.equal(nav.canPersistNavigationContinuity('user-a'), false);
  assert.equal(nav.readChatContinuity('user-a').sessionId, '');
  assert.equal(nav.readOrchestrationContinuity('user-a').runId, '');
  assert.equal(nav.readTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1')), null);
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), null);
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), null);
  assert.equal(storage.getItem('codexBridge.activeSessionByAgent'), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunId'), null);
  assert.equal(storage.getItem('codexBridge.activeOrchestrationRunByAgent'), null);

  // user-b's own continuity and scroll survive
  assert.equal(nav.readChatContinuity('user-b').sessionId, 'sess-b1');
  assert.equal(nav.readTranscriptScroll('user-b', nav.chatScrollTargetKey('sess-b1'))?.scrollTop, 510);

  // Former account writes are fenced while active account writes work normally
  nav.writeTranscriptScroll('user-a', nav.chatScrollTargetKey('sess-a1'), {
    mode: 'position',
    scrollTop: 777,
    scrollHeight: 2000,
    clientHeight: 600,
    updatedAt: 2000,
  });
  nav.rememberChatSession('user-a', 'agent-a', 'sess-a-late');
  nav.rememberOrchestrationRun('user-a', 'agent-a', 'run-a-late');
  assert.equal(storage.getItem('codexBridge.navContinuity.v1:user-a:scroll'), null);
  assert.equal(storage.getItem('codexBridge.navContinuity.v1:user-a:chat'), null);
  assert.equal(storage.getItem('codexBridge.navContinuity.v1:user-a:orchestration'), null);

  nav.rememberChatSession('user-b', 'agent-b', 'sess-b2');
  assert.equal(nav.readChatContinuity('user-b').sessionId, 'sess-b2');
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-b');

  // Same-account reload reconciliation keeps user-b's data and owned legacy keys intact
  nav.reconcileNavigationContinuityForAccount('user-b');
  assert.equal(nav.readChatContinuity('user-b').sessionId, 'sess-b2');
  assert.equal(storage.getItem(nav.NAV_CONTINUITY_LEGACY_OWNER_KEY), 'user-b');
  assert.equal(storage.getItem('codexBridge.selectedAgentId'), 'agent-b');
}

{
  // 11c. Pure legacy browser vs tainted unowned legacy keys
  const storage = createMockStorage();
  installStorage(storage);
  storage.setItem('codexBridge.selectedAgentId', 'agent-legacy');
  storage.setItem('codexBridge.activeSessionByAgent', JSON.stringify({ 'agent-legacy': 'sess-legacy' }));
  storage.setItem('codexBridge.activeOrchestrationRunId', 'run-legacy');
  storage.setItem('codexBridge.activeOrchestrationRunByAgent', JSON.stringify({ 'agent-legacy': 'run-legacy' }));

  nav.reconcileNavigationContinuityForAccount('user-a', { hasForeignDrafts: false });
  assert.equal(nav.canReadLegacyContinuity('user-a'), true);
  assert.equal(nav.readChatContinuity('user-a').sessionId, 'sess-legacy');
  assert.equal(nav.readOrchestrationContinuity('user-a').runId, 'run-legacy');

  // Tainted by foreign drafts while legacyOwner is empty -> purge ALL legacy keys
  const taintedByDrafts = createMockStorage();
  installStorage(taintedByDrafts);
  taintedByDrafts.setItem('codexBridge.selectedAgentId', 'agent-old');
  taintedByDrafts.setItem('codexBridge.activeSessionByAgent', JSON.stringify({ 'agent-old': 'sess-old' }));
  taintedByDrafts.setItem('codexBridge.activeOrchestrationRunId', 'run-old');
  taintedByDrafts.setItem('codexBridge.activeOrchestrationRunByAgent', JSON.stringify({ 'agent-old': 'run-old' }));

  nav.reconcileNavigationContinuityForAccount('user-b', { hasForeignDrafts: true });
  assert.equal(taintedByDrafts.getItem('codexBridge.selectedAgentId'), null);
  assert.equal(taintedByDrafts.getItem('codexBridge.activeSessionByAgent'), null);
  assert.equal(taintedByDrafts.getItem('codexBridge.activeOrchestrationRunId'), null);
  assert.equal(taintedByDrafts.getItem('codexBridge.activeOrchestrationRunByAgent'), null);
  assert.equal(nav.readChatContinuity('user-b').sessionId, '');
  assert.equal(nav.readOrchestrationContinuity('user-b').runId, '');

  // Tainted by foreign scoped continuity while legacyOwner is empty -> purge foreign + ALL legacy keys
  const taintedByScoped = createMockStorage();
  installStorage(taintedByScoped);
  taintedByScoped.setItem('codexBridge.selectedAgentId', 'agent-old');
  taintedByScoped.setItem('codexBridge.activeSessionByAgent', JSON.stringify({ 'agent-old': 'sess-old' }));
  taintedByScoped.setItem(
    'codexBridge.navContinuity.v1:user-a:chat',
    JSON.stringify({ version: 1, mode: 'session', sessionId: 'sess-old', agentId: 'agent-old', sessionByAgent: {}, recentSessionIds: ['sess-old'], updatedAt: 1 }),
  );

  nav.reconcileNavigationContinuityForAccount('user-b');
  assert.equal(taintedByScoped.getItem('codexBridge.navContinuity.v1:user-a:chat'), null);
  assert.equal(taintedByScoped.getItem('codexBridge.selectedAgentId'), null);
  assert.equal(taintedByScoped.getItem('codexBridge.activeSessionByAgent'), null);

  // Tainted by previousUserId !== activeUserId while legacyOwner is empty -> purge ALL legacy keys
  const taintedBySwitch = createMockStorage();
  installStorage(taintedBySwitch);
  taintedBySwitch.setItem('codexBridge.selectedAgentId', 'agent-old');
  taintedBySwitch.setItem('codexBridge.activeOrchestrationRunId', 'run-old');

  nav.reconcileNavigationContinuityForAccount('user-b', { previousUserId: 'user-a' });
  assert.equal(taintedBySwitch.getItem('codexBridge.selectedAgentId'), null);
  assert.equal(taintedBySwitch.getItem('codexBridge.activeOrchestrationRunId'), null);

  // RemoveItem failure tombstones memory cleanly
  const removeFailStorage = createMockStorage({ throwOnRemove: () => true });
  installStorage(removeFailStorage);
  nav.rememberChatSession('user-a', 'agent-a', 'sess-stuck');
  nav.reconcileNavigationContinuityForAccount(null);
  assert.equal(nav.readChatContinuity('user-a').sessionId, '');
  assert.equal(nav.canPersistNavigationContinuity('user-a'), false);

  // resetNavigationContinuityMemoryForTest restores unset fence for standalone tests
  nav.resetNavigationContinuityMemoryForTest();
  assert.equal(nav.canPersistNavigationContinuity('user-a'), true);
}

// ---------------------------------------------------------------------------
// 12. sessionStorage Except helpers & knowledge-candidate generation isolation
// ---------------------------------------------------------------------------
{
  const sessStorage = createMockStorage();
  sessStorage.setItem('codexBridge.nativeInputPending.v3:user-a', '[]');
  sessStorage.setItem('codexBridge.nativeInputPending.v3:user-b', '[]');
  sessStorage.setItem('unrelated.key', 'keep');
  assert.equal(userInputMod.clearUserInputStorageExcept(sessStorage, 'user-b'), true);
  assert.equal(sessStorage.getItem('codexBridge.nativeInputPending.v3:user-a'), null);
  assert.equal(sessStorage.getItem('codexBridge.nativeInputPending.v3:user-b'), '[]');
  assert.equal(sessStorage.getItem('unrelated.key'), 'keep');
  assert.equal(userInputMod.clearUserInputStorageExcept(sessStorage, 'user-b'), false);
  assert.equal(userInputMod.clearUserInputStorageExcept(sessStorage, null), true);
  assert.equal(sessStorage.getItem('codexBridge.nativeInputPending.v3:user-b'), null);
  assert.equal(sessStorage.getItem('unrelated.key'), 'keep');

  const knStorage = createMockStorage();
  knStorage.setItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-a`, '[]');
  knStorage.setItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-b`, '[]');
  const genABefore = knowledgeStorageMod.getPendingKnowledgeCandidateStorageGeneration(knStorage, 'user-a');
  const genBBefore = knowledgeStorageMod.getPendingKnowledgeCandidateStorageGeneration(knStorage, 'user-b');
  knowledgeStorageMod.clearPendingKnowledgeCandidateStorage(knStorage, {
    exceptUserId: 'user-b',
    previousUserId: 'user-a',
  });
  assert.equal(
    knStorage.getItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-a`),
    null,
  );
  assert.equal(
    knStorage.getItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-b`),
    '[]',
  );
  assert.ok(
    knowledgeStorageMod.getPendingKnowledgeCandidateStorageGeneration(knStorage, 'user-a') > genABefore,
    'previous/purged user generation must increment',
  );
  assert.equal(
    knowledgeStorageMod.getPendingKnowledgeCandidateStorageGeneration(knStorage, 'user-b'),
    genBBefore,
    'kept active user generation must remain unchanged',
  );
  knowledgeStorageMod.clearPendingKnowledgeCandidateStorage(knStorage, { exceptUserId: null });
  assert.equal(
    knStorage.getItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-b`),
    null,
  );
  assert.ok(
    knowledgeStorageMod.getPendingKnowledgeCandidateStorageGeneration(knStorage, 'user-b') > genBBefore,
    'null exceptUserId must bump global generation and clear all users',
  );

  // Per-key removeItem failure must still remove subsequent foreign keys and report foreign presence.
  const partialThrowSession = createMockStorage({
    throwOnRemove: (key) => key.endsWith(':user-a1'),
  });
  partialThrowSession.setItem('codexBridge.nativeInputPending.v3:user-a1', '[]');
  partialThrowSession.setItem('codexBridge.nativeInputPending.v3:user-a2', '[]');
  partialThrowSession.setItem('codexBridge.nativeInputPending.v3:user-b', '[]');
  assert.equal(userInputMod.clearUserInputStorageExcept(partialThrowSession, 'user-b'), true);
  assert.equal(partialThrowSession.getItem('codexBridge.nativeInputPending.v3:user-a2'), null);
  assert.equal(partialThrowSession.getItem('codexBridge.nativeInputPending.v3:user-b'), '[]');

  let foreignKnNotified = false;
  const partialThrowKn = createMockStorage({
    throwOnRemove: (key) => key.endsWith(':user-a1'),
  });
  partialThrowKn.setItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-a1`, '[]');
  partialThrowKn.setItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-a2`, '[]');
  partialThrowKn.setItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-b`, '[]');
  knowledgeStorageMod.clearPendingKnowledgeCandidateStorage(partialThrowKn, {
    exceptUserId: 'user-b',
    onForeignRemoved: () => {
      foreignKnNotified = true;
    },
  });
  assert.equal(foreignKnNotified, true);
  assert.equal(
    partialThrowKn.getItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-a2`),
    null,
  );
  assert.equal(
    partialThrowKn.getItem(`${knowledgeStorageMod.PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX}user-b`),
    '[]',
  );
}

console.log(
  'desktop-navigation-continuity-logic-check passed: account-scoped chat/orchestration continuity, legacy isolation, scoped clear, quota/security memory fallback, owner-scoped recovery & pruning, invalidation status classification, anchored scroll math & DOM capture/apply, 60-entry LRU bound, cross-account reconciliation, tainted legacy purge, write fence, and sessionStorage except helpers',
);
