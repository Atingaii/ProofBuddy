import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

async function loadTS(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

const chatRuntime = await loadTS('./src/app/lib/chatRuntime.ts');
const chatDraftStore = await loadTS('./src/app/lib/chatDraftStore.ts');
const apiMod = await loadTS('./src/app/lib/api.ts');

// 1. Strict 3-gate Antigravity & OpenCode execution capability check
assert.equal(chatRuntime.CHAT_RUNTIME_ANTIGRAVITY, 'antigravity');
assert.equal(chatRuntime.CHAT_RUNTIME_OPENCODE, 'opencode');
assert.deepEqual([...chatRuntime.EXPLICIT_CHAT_RUNTIMES], ['antigravity', 'opencode']);

const fullCap = { available: true, browserApproval: true, approvalMode: 'review-required' };
const capableAgent = {
  id: 'agent-1',
  online: true,
  capabilities: { chat: { antigravity: fullCap } },
};
const opencodeAgent = {
  id: 'agent-oc',
  online: true,
  capabilities: { chat: { opencode: fullCap } },
};
const bothRuntimesAgent = {
  id: 'agent-both',
  online: true,
  capabilities: { chat: { opencode: fullCap, antigravity: fullCap } },
};
assert.equal(chatRuntime.isAntigravityChatAvailable(capableAgent), true);
assert.equal(chatRuntime.isOpenCodeChatAvailable(capableAgent), false);
assert.equal(chatRuntime.isOpenCodeChatAvailable(opencodeAgent), true);
assert.equal(chatRuntime.isAntigravityChatAvailable(opencodeAgent), false);
assert.equal(chatRuntime.isAntigravityChatAvailable(bothRuntimesAgent), true);
assert.equal(chatRuntime.isOpenCodeChatAvailable(bothRuntimesAgent), true);

assert.deepEqual(chatRuntime.availableExplicitChatRuntimes(null), []);
assert.deepEqual(chatRuntime.availableExplicitChatRuntimes(capableAgent), ['antigravity']);
assert.deepEqual(chatRuntime.availableExplicitChatRuntimes(opencodeAgent), ['opencode']);
assert.deepEqual(
  chatRuntime.availableExplicitChatRuntimes(bothRuntimesAgent),
  ['antigravity', 'opencode'],
  'availableExplicitChatRuntimes must return stable order [antigravity, opencode]',
);
assert.deepEqual(
  chatRuntime.availableExplicitChatRuntimes({ ...bothRuntimesAgent, online: false }),
  [],
);

// Offline machine fails even with all 3 capability flags set
assert.equal(chatRuntime.isAntigravityChatAvailable({ ...capableAgent, online: false }), false);
assert.equal(chatRuntime.isOpenCodeChatAvailable({ ...opencodeAgent, online: false }), false);

// Failing any single gate rejects availability
assert.equal(
  chatRuntime.isAntigravityChatAvailable({
    online: true,
    capabilities: { chat: { antigravity: { ...fullCap, available: false } } },
  }),
  false,
);
assert.equal(
  chatRuntime.isOpenCodeChatAvailable({
    online: true,
    capabilities: { chat: { opencode: { ...fullCap, available: false } } },
  }),
  false,
);
assert.equal(
  chatRuntime.isAntigravityChatAvailable({
    online: true,
    capabilities: { chat: { antigravity: { ...fullCap, browserApproval: false } } },
  }),
  false,
);
assert.equal(
  chatRuntime.isOpenCodeChatAvailable({
    online: true,
    capabilities: { chat: { opencode: { ...fullCap, browserApproval: false } } },
  }),
  false,
);
for (const badMode of ['auto-execute', 'strict-workspace', '', undefined]) {
  assert.equal(
    chatRuntime.isAntigravityChatAvailable({
      online: true,
      capabilities: { chat: { antigravity: { ...fullCap, approvalMode: badMode } } },
    }),
    false,
    `approvalMode=${String(badMode)} must be rejected`,
  );
  assert.equal(
    chatRuntime.isOpenCodeChatAvailable({
      online: true,
      capabilities: { chat: { opencode: { ...fullCap, approvalMode: badMode } } },
    }),
    false,
    `opencode approvalMode=${String(badMode)} must be rejected`,
  );
}

// Discovery-only MUST NEVER grant Antigravity or OpenCode execution capability
assert.equal(
  chatRuntime.isAntigravityChatAvailable({
    online: true,
    capabilities: {
      runtimeDiscovery: { version: 1, detected: ['antigravity', 'opencode'] },
    },
  }),
  false,
);
assert.equal(
  chatRuntime.isOpenCodeChatAvailable({
    online: true,
    capabilities: {
      runtimeDiscovery: { version: 1, detected: ['antigravity', 'opencode'] },
    },
  }),
  false,
);
assert.deepEqual(
  chatRuntime.availableExplicitChatRuntimes({
    online: true,
    capabilities: {
      runtimeDiscovery: { version: 1, detected: ['antigravity', 'opencode'] },
    },
  }),
  [],
);
assert.equal(chatRuntime.isAntigravityChatAvailable(null), false);
assert.equal(chatRuntime.isAntigravityChatAvailable(undefined), false);
assert.equal(chatRuntime.isAntigravityChatAvailable({ online: true }), false);
assert.equal(chatRuntime.isOpenCodeChatAvailable(null), false);
assert.equal(chatRuntime.isOpenCodeChatAvailable(undefined), false);
assert.equal(chatRuntime.isOpenCodeChatAvailable({ online: true }), false);

// 2. buildCreateSessionBody: omits runtime for default, sends runtime: 'antigravity' | 'opencode' when explicit
const defaultBody = chatRuntime.buildCreateSessionBody({ agentId: 'agent-1', title: 'Default chat' });
assert.deepEqual(defaultBody, { agentId: 'agent-1', title: 'Default chat' });
assert.equal('runtime' in defaultBody, false, 'default chat creation must omit runtime key');

for (const emptyRuntime of [undefined, null, '', '   ', 'unknown-runtime']) {
  const body = chatRuntime.buildCreateSessionBody({
    agentId: 'agent-1',
    title: 'Default',
    runtime: emptyRuntime,
  });
  assert.equal('runtime' in body, false, `runtime=${String(emptyRuntime)} must not be sent`);
}

const antigravityBody = chatRuntime.buildCreateSessionBody({
  agentId: 'agent-1',
  title: 'Native chat',
  runtime: 'antigravity',
});
assert.deepEqual(antigravityBody, {
  agentId: 'agent-1',
  title: 'Native chat',
  runtime: 'antigravity',
});

const opencodeBody = chatRuntime.buildCreateSessionBody({
  agentId: 'agent-oc',
  title: 'OpenCode chat',
  runtime: ' OpenCode ',
});
assert.deepEqual(opencodeBody, {
  agentId: 'agent-oc',
  title: 'OpenCode chat',
  runtime: 'opencode',
});

// 3. Immutable persisted runtime normalization
assert.equal(chatRuntime.normalizeSessionRuntime(undefined), '');
assert.equal(chatRuntime.normalizeSessionRuntime(null), '');
assert.equal(chatRuntime.normalizeSessionRuntime('  '), '');
assert.equal(chatRuntime.normalizeSessionRuntime('antigravity'), 'antigravity');
assert.equal(chatRuntime.normalizeSessionRuntime(' Antigravity '), 'antigravity');
assert.equal(chatRuntime.normalizeSessionRuntime('opencode'), 'opencode');
assert.equal(chatRuntime.normalizeSessionRuntime(' OpenCode '), 'opencode');
assert.equal(chatRuntime.normalizeSessionRuntime('OPENCODE'), 'opencode');
assert.equal(chatRuntime.normalizeSessionRuntime('future-acp'), 'future-acp');

// 4. CHAT_RUNTIME_UNAVAILABLE classification (HTTP ApiError + WS error payload + Envelope + raw code)
assert.equal(chatRuntime.isChatRuntimeUnavailableError('CHAT_RUNTIME_UNAVAILABLE'), true);
assert.equal(
  chatRuntime.isChatRuntimeUnavailableError(new apiMod.ApiError('unavailable', 409, 'CHAT_RUNTIME_UNAVAILABLE')),
  true,
);
assert.equal(
  chatRuntime.isChatRuntimeUnavailableError({ code: 'CHAT_RUNTIME_UNAVAILABLE', message: 'unavailable' }),
  true,
);
assert.equal(
  chatRuntime.isChatRuntimeUnavailableError({
    type: 'error',
    sid: 's1',
    payload: { code: 'CHAT_RUNTIME_UNAVAILABLE', message: 'unavailable' },
  }),
  true,
);
assert.equal(chatRuntime.isChatRuntimeUnavailableError(new apiMod.ApiError('offline', 409, 'AGENT_OFFLINE')), false);
assert.equal(chatRuntime.isChatRuntimeUnavailableError({ code: 'NOT_FOUND' }), false);
assert.equal(chatRuntime.isChatRuntimeUnavailableError(null), false);

// 5. Downgrade & offline detection for existing sessions
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: '' }, { online: false }),
  { unavailable: false, reason: 'ok', runtime: '' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: undefined }, null),
  { unavailable: false, reason: 'ok', runtime: '' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: 'antigravity' }, capableAgent),
  { unavailable: false, reason: 'ok', runtime: 'antigravity' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: 'antigravity' }, { ...capableAgent, online: false }),
  { unavailable: true, reason: 'offline', runtime: 'antigravity' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: 'antigravity' }, null),
  { unavailable: true, reason: 'offline', runtime: 'antigravity' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent(
    { runtime: 'antigravity' },
    { online: true, capabilities: { runtimeDiscovery: { version: 1, detected: ['antigravity'] } } },
  ),
  { unavailable: true, reason: 'runtime_disabled', runtime: 'antigravity' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent(
    { runtime: 'future-acp' },
    capableAgent,
  ),
  { unavailable: true, reason: 'runtime_disabled', runtime: 'future-acp' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: 'opencode' }, opencodeAgent),
  { unavailable: false, reason: 'ok', runtime: 'opencode' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: ' OpenCode ' }, { ...opencodeAgent, online: false }),
  { unavailable: true, reason: 'offline', runtime: 'opencode' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: 'opencode' }, null),
  { unavailable: true, reason: 'offline', runtime: 'opencode' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent(
    { runtime: 'opencode' },
    { online: true, capabilities: { runtimeDiscovery: { version: 1, detected: ['opencode'] } } },
  ),
  { unavailable: true, reason: 'runtime_disabled', runtime: 'opencode' },
);
assert.deepEqual(
  chatRuntime.isSessionRuntimeUnavailableOnAgent({ runtime: 'opencode' }, capableAgent),
  { unavailable: true, reason: 'runtime_disabled', runtime: 'opencode' },
);

// 6. Account- and target-isolated persistent chat drafts + storage-error fallback
assert.equal(chatDraftStore.chatDraftTarget('sid-123', 'agent-1'), 'session:sid-123');
assert.equal(chatDraftStore.chatDraftTarget('', 'agent-1'), 'new:agent-1');
assert.equal(chatDraftStore.chatDraftTarget(null, null), 'new:none');

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(index) { return [...map.keys()][index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    _map: map,
  };
}

const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
try {
  const storage = makeMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  chatDraftStore.resetChatDraftMemoryForTest();

  let notifications = 0;
  const unsub = chatDraftStore.subscribeChatDrafts(() => { notifications += 1; });

  chatDraftStore.writeChatDraft('user-a', chatDraftStore.chatDraftTarget('s1', 'a1'), 'draft for s1');
  chatDraftStore.writeChatDraft('user-a', chatDraftStore.chatDraftTarget('s2', 'a1'), 'draft for s2');
  chatDraftStore.writeChatDraft('user-a', chatDraftStore.chatDraftTarget('', 'a1'), 'draft for new');
  chatDraftStore.writeChatDraft('user-b', chatDraftStore.chatDraftTarget('s1', 'a1'), 'other user draft');

  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s1').text, 'draft for s1');
  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s1').persisted, true);
  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s2').text, 'draft for s2');
  assert.equal(chatDraftStore.readChatDraft('user-a', 'new:a1').text, 'draft for new');
  assert.equal(chatDraftStore.readChatDraft('user-b', 'session:s1').text, 'other user draft');
  assert.ok(notifications >= 4);

  // Re-reading from fresh memory map restores persisted localStorage values
  chatDraftStore.resetChatDraftMemoryForTest();
  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s1').text, 'draft for s1');

  // Clearing user-a leaves user-b untouched
  chatDraftStore.clearAccountChatDrafts('user-a');
  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s1').text, '');
  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s2').text, '');
  assert.equal(chatDraftStore.readChatDraft('user-a', 'new:a1').text, '');
  assert.equal(chatDraftStore.readChatDraft('user-b', 'session:s1').text, 'other user draft');
  assert.equal(storage._map.size, 1);

  // SecurityError fallback when localStorage throws
  unsub();
  chatDraftStore.resetChatDraftMemoryForTest();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      const err = new Error('Storage access denied');
      err.name = 'SecurityError';
      throw err;
    },
  });
  const initialBlocked = chatDraftStore.readChatDraft('user-c', 'session:s9');
  assert.deepEqual(initialBlocked, { text: '', persisted: false });
  const writtenBlocked = chatDraftStore.writeChatDraft('user-c', 'session:s9', 'in-memory fallback');
  assert.deepEqual(writtenBlocked, { text: 'in-memory fallback', persisted: false });
  assert.equal(chatDraftStore.readChatDraft('user-c', 'session:s9').text, 'in-memory fallback');
  chatDraftStore.clearAccountChatDrafts('user-c');
  assert.equal(chatDraftStore.readChatDraft('user-c', 'session:s9').text, '');

  // 6b. Cross-account reconciliation, foreign detection, memory cleanup & write fence
  const reconcileStorage = makeMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: reconcileStorage });
  chatDraftStore.resetChatDraftMemoryForTest();
  let reconcileNotifications = 0;
  const unsubReconcile = chatDraftStore.subscribeChatDrafts(() => { reconcileNotifications += 1; });

  chatDraftStore.writeChatDraft('user-a', 'session:s1', 'draft A1');
  chatDraftStore.writeChatDraft('user-b', 'session:s1', 'draft B1');
  assert.equal(chatDraftStore.hasForeignChatDrafts('user-a'), true);
  assert.equal(chatDraftStore.hasForeignChatDrafts('user-b'), true);
  assert.equal(chatDraftStore.hasForeignChatDrafts(null), true);

  const beforeSwitchNotify = reconcileNotifications;
  chatDraftStore.reconcileChatDraftsForAccount('user-b');
  assert.ok(reconcileNotifications > beforeSwitchNotify, 'reconcile must notify subscribers');
  assert.equal(chatDraftStore.hasForeignChatDrafts('user-b'), false);
  assert.equal(chatDraftStore.canPersistChatDraftAccount('user-b'), true);
  assert.equal(chatDraftStore.canPersistChatDraftAccount('user-a'), false);
  assert.equal(reconcileStorage.getItem(chatDraftStore.chatDraftKey('user-a', 'session:s1')), null);
  assert.equal(reconcileStorage.getItem(chatDraftStore.chatDraftKey('user-b', 'session:s1')), 'draft B1');
  assert.equal(chatDraftStore.readChatDraft('user-b', 'session:s1').text, 'draft B1');
  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s1').text, '');

  // Fenced writes for former account must be ignored without touching storage or memory
  const fencedWrite = chatDraftStore.writeChatDraft('user-a', 'session:s1', 'late resurrected draft');
  assert.deepEqual(fencedWrite, { text: '', persisted: false });
  assert.equal(reconcileStorage.getItem(chatDraftStore.chatDraftKey('user-a', 'session:s1')), null);
  assert.equal(chatDraftStore.readChatDraft('user-a', 'session:s1').text, '');

  // Active account writes remain allowed
  chatDraftStore.writeChatDraft('user-b', 'session:s2', 'draft B2');
  assert.equal(chatDraftStore.readChatDraft('user-b', 'session:s2').text, 'draft B2');

  // Unauthenticated reconcile (null) purges ALL accounts and fences all writes
  const beforeNullNotify = reconcileNotifications;
  chatDraftStore.reconcileChatDraftsForAccount(null);
  assert.ok(reconcileNotifications > beforeNullNotify);
  assert.equal(reconcileStorage._map.size, 0);
  assert.equal(chatDraftStore.canPersistChatDraftAccount('user-b'), false);
  assert.deepEqual(
    chatDraftStore.writeChatDraft('user-b', 'session:s2', 'blocked after logout'),
    { text: '', persisted: false },
  );
  assert.equal(reconcileStorage._map.size, 0);

  // removeItem failure tombstones in memory so re-login does not resurrect unremovable storage text
  const removeFailStorage = {
    ...makeMemoryStorage(),
    _map: new Map(),
    get length() { return this._map.size; },
    key(index) { return [...this._map.keys()][index] ?? null; },
    getItem(key) { return this._map.has(key) ? this._map.get(key) : null; },
    setItem(key, value) { this._map.set(key, String(value)); },
    removeItem() { throw new Error('SecurityError'); },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: removeFailStorage });
  chatDraftStore.resetChatDraftMemoryForTest();
  chatDraftStore.writeChatDraft('user-a', 'session:s1', 'stuck draft');
  chatDraftStore.reconcileChatDraftsForAccount(null);
  chatDraftStore.reconcileChatDraftsForAccount('user-a');
  assert.deepEqual(chatDraftStore.readChatDraft('user-a', 'session:s1'), { text: '', persisted: false });
  unsubReconcile();
  chatDraftStore.resetChatDraftMemoryForTest();
} finally {
  if (originalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalStorageDescriptor);
  } else {
    delete globalThis.localStorage;
  }
}

// 7. React hook wrapper uses useSyncExternalStore over chatDraftStore
const hookSource = readFileSync(new URL('./src/app/lib/chatDrafts.ts', import.meta.url), 'utf8');
assert.match(hookSource, /useSyncExternalStore\(subscribeChatDrafts, snapshot\)/);
assert.match(hookSource, /if \(readChatDraftByKey\(key\) !== draft\) return false;/);

console.log('Chat runtime & drafts: 3-gate capability check, discovery rejection, create payload, downgrade/offline detection, CHAT_RUNTIME_UNAVAILABLE and isolated draft store passed.');
