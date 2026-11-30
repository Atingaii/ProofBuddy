import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

async function importTS(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(transpiled).toString('base64')}`);
}

async function importOrchestrationGateSlice() {
  const utilsSource = readFileSync(new URL('./src/app/lib/utils.ts', import.meta.url), 'utf8');
  const start = utilsSource.indexOf('export function orchestrationApprovalMode(');
  const end = utilsSource.indexOf('export const activeSessionByAgentStorageKey');
  assert.ok(start > 0 && end > start, 'Expected orchestration gate slice in utils.ts');
  const slice = utilsSource.slice(start, end);
  const transpiled = ts.transpileModule(slice, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(transpiled).toString('base64')}`);
}

const discovery = await importTS('./src/app/lib/runtimeDiscovery.ts');
const { uiText } = await importTS('./src/app/lib/i18n.ts');
const utilsGates = await importOrchestrationGateSlice();

const {
  SUPPORTED_RUNTIME_DISCOVERY_VERSION,
  KNOWN_RUNTIME_PROVIDERS,
  isKnownRuntimeProvider,
  runtimeProviderDisplayName,
  resolveRuntimeApprovalMode,
  inspectRuntimeDiscovery,
  formatRuntimeDiscoverySummary,
  formatRuntimeDiscoveryUnsupportedVersion,
  formatRuntimeDiscoveryDetectedCount,
  formatRuntimeExecutableSurfaces,
} = discovery;

const {
  orchestrationApprovalMode,
  orchestrationCapabilityProblems,
} = utilsGates;

function makeAgent(overrides = {}) {
  return {
    id: 'agent-1',
    name: 'Test Workstation',
    machineId: 'machine-1',
    hostname: 'workstation.local',
    lastSeenAt: 1700000000,
    online: true,
    version: '0.9.0',
    ...overrides,
  };
}

assert.equal(SUPPORTED_RUNTIME_DISCOVERY_VERSION, 1);

// 1. Offline state (including null/undefined agent and stale capabilities attached to offline agent)
for (const offlineCase of [
  null,
  undefined,
  makeAgent({ online: false, capabilities: undefined }),
  makeAgent({
    online: false,
    capabilities: {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      chat: { codex: { available: true } },
      orchestration: { codex: { available: true }, claude: { available: true } },
      runtimeDiscovery: { version: 1, detected: ['codex', 'claude'] },
    },
  }),
]) {
  const inspected = inspectRuntimeDiscovery(offlineCase);
  assert.equal(inspected.status, 'offline');
  assert.equal(inspected.version, null);
  assert.equal(inspected.approvalMode, null);
  assert.deepEqual(inspected.providers, []);
}

// 2. Legacy Bridge state (online without capabilities, omitting runtimeDiscovery, or runtimeDiscovery: null)
{
  const noCaps = inspectRuntimeDiscovery(makeAgent({ online: true, capabilities: undefined }));
  assert.equal(noCaps.status, 'legacy');
  assert.equal(noCaps.version, null);
  assert.equal(noCaps.approvalMode, null);
  assert.deepEqual(noCaps.providers, []);

  const omittedField = inspectRuntimeDiscovery(
    makeAgent({
      online: true,
      capabilities: {
        runner: 'codex',
        chat: { codex: { available: true } },
      },
    }),
  );
  assert.equal(omittedField.status, 'legacy');
  assert.equal(omittedField.version, null);
  assert.equal(omittedField.approvalMode, 'review-required');
  assert.deepEqual(omittedField.providers, []);

  const nullField = inspectRuntimeDiscovery(
    makeAgent({
      online: true,
      capabilities: {
        runner: 'codex',
        runtimeDiscovery: null,
      },
    }),
  );
  assert.equal(nullField.status, 'legacy');
  assert.equal(nullField.version, null);
  assert.deepEqual(nullField.providers, []);
}

// 3. Unknown / unsupported discovery version
for (const version of [0, 2, 99, -1]) {
  const inspected = inspectRuntimeDiscovery(
    makeAgent({
      online: true,
      capabilities: {
        runtimeDiscovery: { version, detected: ['codex', 'claude'] },
      },
    }),
  );
  assert.equal(inspected.status, 'unsupported-version', `version ${version} must be unsupported-version`);
  assert.equal(inspected.version, version);
  assert.deepEqual(inspected.providers, []);
  for (const lang of ['en', 'zh']) {
    const t = uiText[lang];
    assert.ok(formatRuntimeDiscoveryUnsupportedVersion(version, t).includes(`v${version}`));
    assert.ok(formatRuntimeDiscoverySummary(inspected, t).includes(`v${version}`));
  }
}

// 4. Malformed payloads MUST never silently coerce to 'empty' or partial 'detected'
const malformedPayloads = [
  'bad',
  123,
  true,
  [],
  {},
  { version: '1', detected: [] },
  { version: 1.5, detected: [] },
  { version: Number.NaN, detected: [] },
  { version: Number.POSITIVE_INFINITY, detected: [] },
  { version: 1, detected: null },
  { version: 1, detected: 'codex' },
  { version: 1, detected: {} },
  { version: 1, detected: [123] },
  { version: 1, detected: [null] },
  { version: 1, detected: [''] },
  { version: 1, detected: ['   '] },
  { version: 1, detected: ['codex', '  '] },
  { version: 1, detected: ['codex', 42] },
  { version: 1, detected: ['codex', undefined] },
];

for (const payload of malformedPayloads) {
  const inspected = inspectRuntimeDiscovery(
    makeAgent({
      online: true,
      capabilities: {
        runtimeDiscovery: payload,
      },
    }),
  );
  assert.equal(inspected.status, 'malformed', `payload ${JSON.stringify(payload)} must be malformed`);
  assert.deepEqual(inspected.providers, []);
}

// 5. Probed empty array (distinct from legacy, offline, malformed)
{
  const empty = inspectRuntimeDiscovery(
    makeAgent({
      online: true,
      capabilities: {
        runtimeDiscovery: { version: 1, detected: [] },
      },
    }),
  );
  assert.equal(empty.status, 'empty');
  assert.equal(empty.version, 1);
  assert.deepEqual(empty.providers, []);

  // Verify all 5 non-detected summaries are strictly distinct in both EN and ZH
  const statesForSummary = [
    inspectRuntimeDiscovery(makeAgent({ online: false })),
    inspectRuntimeDiscovery(makeAgent({ online: true, capabilities: {} })),
    inspectRuntimeDiscovery(makeAgent({ online: true, capabilities: { runtimeDiscovery: { version: 2, detected: [] } } })),
    inspectRuntimeDiscovery(makeAgent({ online: true, capabilities: { runtimeDiscovery: { version: 1, detected: [123] } } })),
    empty,
  ];
  for (const lang of ['en', 'zh']) {
    const summaries = statesForSummary.map((s) => formatRuntimeDiscoverySummary(s, uiText[lang]));
    assert.equal(new Set(summaries).size, summaries.length, `${lang} summaries for non-detected states must all be distinct`);
  }
}

// 6. All 10 known providers, EN & ZH display names, deduplication, and unknown v1 provider
{
  const expectedProviders = {
    antigravity: 'Antigravity',
    claude: 'Claude Code',
    codebuddy: 'CodeBuddy',
    codex: 'Codex',
    copilot: 'GitHub Copilot',
    cursor: 'Cursor',
    gemini: 'Gemini CLI',
    grok: 'Grok',
    opencode: 'OpenCode',
    pi: 'Pi',
  };
  assert.deepEqual(Object.keys(KNOWN_RUNTIME_PROVIDERS).sort(), Object.keys(expectedProviders).sort());
  for (const [id, expectedName] of Object.entries(expectedProviders)) {
    assert.equal(isKnownRuntimeProvider(id), true);
    assert.equal(runtimeProviderDisplayName(id, 'en'), expectedName);
    assert.equal(runtimeProviderDisplayName(id, 'zh'), expectedName);
  }

  const allTenAgent = makeAgent({
    online: true,
    capabilities: {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      chat: { codex: { available: true } },
      orchestration: { codex: { available: true }, claude: { available: true } },
      runtimeDiscovery: {
        version: 1,
        detected: Object.keys(expectedProviders),
      },
    },
  });
  for (const lang of ['en', 'zh']) {
    const inspected = inspectRuntimeDiscovery(allTenAgent, lang);
    assert.equal(inspected.status, 'detected');
    assert.equal(inspected.version, 1);
    assert.equal(inspected.providers.length, 10);
    for (const provider of inspected.providers) {
      assert.equal(provider.knownProvider, true);
      assert.equal(provider.displayName, expectedProviders[provider.id]);
      if (provider.id === 'codex') {
        assert.equal(provider.executionState, 'executable');
        assert.deepEqual(provider.executableSurfaces, ['chat', 'orchestration']);
      } else if (provider.id === 'claude') {
        assert.equal(provider.executionState, 'executable');
        assert.deepEqual(provider.executableSurfaces, ['orchestration']);
      } else {
        assert.equal(provider.executionState, 'detected-only', `${provider.id} must stay detected-only`);
        assert.deepEqual(provider.executableSurfaces, []);
      }
    }
    const summary = formatRuntimeDiscoverySummary(inspected, uiText[lang]);
    assert.ok(summary.includes('10'), `${lang} summary should include total count 10`);
    assert.ok(summary.includes('+7'), `${lang} summary should include +7 overflow indicator`);
  }

  // Deduplication preserving order + unknown valid v1 provider + prototype key safety
  const dedupAgent = makeAgent({
    online: true,
    capabilities: {
      runtimeDiscovery: {
        version: 1,
        detected: ['  Codex ', 'aider', 'claude', 'codex', 'AIDER', 'toString', 'constructor', 'Claude'],
      },
    },
  });
  const dedupInspected = inspectRuntimeDiscovery(dedupAgent, 'en');
  assert.equal(dedupInspected.status, 'detected');
  assert.deepEqual(
    dedupInspected.providers.map((p) => p.id),
    ['codex', 'aider', 'claude', 'tostring', 'constructor'],
  );
  const aider = dedupInspected.providers.find((p) => p.id === 'aider');
  assert.equal(aider.knownProvider, false);
  assert.equal(aider.displayName, 'aider');
  assert.equal(aider.executionState, 'detected-only');
  assert.deepEqual(aider.executableSurfaces, []);
  const protoKey = dedupInspected.providers.find((p) => p.id === 'tostring');
  assert.equal(protoKey.knownProvider, false);
  assert.equal(protoKey.displayName, 'toString');
  assert.equal(protoKey.executionState, 'detected-only');
  const ctorKey = dedupInspected.providers.find((p) => p.id === 'constructor');
  assert.equal(ctorKey.knownProvider, false);
  assert.equal(ctorKey.executionState, 'detected-only');
}

// 7. Strict separation of detection vs known executable capabilities & approval modes
{
  // 7a. codex detected + chat & orchestration available under auto-execute (via approvalPolicy/sandbox)
  const autoExec = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        chat: { codex: { available: true } },
        orchestration: { codex: { available: true } },
        runtimeDiscovery: { version: 1, detected: ['codex'] },
      },
    }),
  );
  assert.equal(autoExec.approvalMode, 'auto-execute');
  assert.equal(autoExec.providers[0].executionState, 'executable');
  assert.deepEqual(autoExec.providers[0].executableSurfaces, ['chat', 'orchestration']);

  // 7b. codex detected + chat & orchestration available under review-required WITH browserApproval: true
  const reviewApproved = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
        chat: { codex: { available: true, browserApproval: true } },
        orchestration: { codex: { available: true, browserApproval: true } },
        runtimeDiscovery: { version: 1, detected: ['codex'] },
      },
    }),
  );
  assert.equal(reviewApproved.approvalMode, 'review-required');
  assert.equal(reviewApproved.providers[0].executionState, 'executable');
  assert.deepEqual(reviewApproved.providers[0].executableSurfaces, ['chat', 'orchestration']);

  // 7c. codex detected + chat.available: false + orchestration.available: true -> orchestration only
  const orchOnly = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        metadata: { approvalMode: 'auto-execute' },
        chat: { codex: { available: false } },
        orchestration: { codex: { available: true } },
        runtimeDiscovery: { version: 1, detected: ['codex'] },
      },
    }),
  );
  assert.equal(orchOnly.providers[0].executionState, 'executable');
  assert.deepEqual(orchOnly.providers[0].executableSurfaces, ['orchestration']);
  assert.equal(orchOnly.providers[0].chatReportedAvailable, false);
  assert.equal(orchOnly.providers[0].chatExecutable, false);
  assert.equal(orchOnly.providers[0].orchestrationExecutable, true);

  // 7d. claude detected + orchestration.claude.available: true (no chat entry) -> orchestration only
  const claudeOrch = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        orchestration: { claude: { available: true } },
        runtimeDiscovery: { version: 1, detected: ['claude'] },
      },
    }),
  );
  assert.equal(claudeOrch.providers[0].executionState, 'executable');
  assert.deepEqual(claudeOrch.providers[0].executableSurfaces, ['orchestration']);

  // 7e. Heartbeat detected codex/claude while capabilities report available: false -> detected-only
  const heartbeatOnly = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        chat: { codex: { available: false } },
        orchestration: { codex: { available: false }, claude: { available: false } },
        runtimeDiscovery: { version: 1, detected: ['codex', 'claude'] },
      },
    }),
  );
  assert.equal(heartbeatOnly.status, 'detected');
  for (const p of heartbeatOnly.providers) {
    assert.equal(p.executionState, 'detected-only');
    assert.deepEqual(p.executableSurfaces, []);
    assert.equal(p.approvalBlocked, false);
  }

  // 7f. codex/claude reported available under review-required with browserApproval: false -> blocked-by-approval
  const approvalBlocked = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
        chat: { codex: { available: true, browserApproval: false } },
        orchestration: {
          codex: { available: true, browserApproval: false },
          claude: { available: true, browserApproval: false },
        },
        runtimeDiscovery: { version: 1, detected: ['codex', 'claude'] },
      },
    }),
  );
  assert.equal(approvalBlocked.approvalMode, 'review-required');
  for (const p of approvalBlocked.providers) {
    assert.equal(p.executionState, 'blocked-by-approval');
    assert.equal(p.approvalBlocked, true);
    assert.equal(p.orchestrationApprovalBlocked, true);
    assert.deepEqual(p.executableSurfaces, []);
  }
  assert.equal(approvalBlocked.providers[0].chatApprovalBlocked, true);
  assert.equal(approvalBlocked.providers[1].chatApprovalBlocked, false);

  // 7g. Partial approval block: chat executable, orchestration blocked
  const partialBlock = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
        chat: { codex: { available: true, browserApproval: true } },
        orchestration: { codex: { available: true, browserApproval: false } },
        runtimeDiscovery: { version: 1, detected: ['codex'] },
      },
    }),
  );
  assert.equal(partialBlock.providers[0].executionState, 'executable');
  assert.deepEqual(partialBlock.providers[0].executableSurfaces, ['chat']);
  assert.equal(partialBlock.providers[0].orchestrationApprovalBlocked, true);
  assert.equal(partialBlock.providers[0].approvalBlocked, false);

  // 7h. strict-workspace mode allows executable without browserApproval flag
  const strictWorkspace = inspectRuntimeDiscovery(
    makeAgent({
      capabilities: {
        metadata: { approvalMode: 'strict-workspace' },
        chat: { codex: { available: true, browserApproval: false } },
        orchestration: { codex: { available: true, browserApproval: false }, claude: { available: true } },
        runtimeDiscovery: { version: 1, detected: ['codex', 'claude', 'gemini'] },
      },
    }),
  );
  assert.equal(strictWorkspace.approvalMode, 'strict-workspace');
  assert.equal(strictWorkspace.providers[0].executionState, 'executable');
  assert.deepEqual(strictWorkspace.providers[0].executableSurfaces, ['chat', 'orchestration']);
  assert.equal(strictWorkspace.providers[1].executionState, 'executable');
  assert.deepEqual(strictWorkspace.providers[1].executableSurfaces, ['orchestration']);
  assert.equal(strictWorkspace.providers[2].executionState, 'detected-only');

  // 7i. Verify existing utils.ts gates (orchestrationApprovalMode & orchestrationCapabilityProblems)
  // are completely unaffected by runtimeDiscovery
  const gatedAgent = makeAgent({
    online: true,
    version: '0.9.0',
    capabilities: {
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      orchestration: {
        claude: { available: true, browserApproval: false },
        codex: { available: true, browserApproval: false },
      },
      runtimeDiscovery: { version: 1, detected: ['claude', 'codex'] },
    },
  });
  assert.equal(orchestrationApprovalMode(gatedAgent), 'review-required');
  assert.equal(resolveRuntimeApprovalMode(gatedAgent.capabilities), 'review-required');
  assert.deepEqual(orchestrationCapabilityProblems(gatedAgent, uiText.en, 'claude-codex'), [
    uiText.en.claudeOrchestrationApprovalMissing,
    uiText.en.codexOrchestrationApprovalMissing,
  ]);
  assert.deepEqual(orchestrationCapabilityProblems(gatedAgent, uiText.en, 'codex-codex'), [
    uiText.en.codexOrchestrationApprovalMissing,
  ]);
  assert.deepEqual(orchestrationCapabilityProblems(gatedAgent, uiText.en, 'claude-claude'), [
    uiText.en.claudeOrchestrationApprovalMissing,
  ]);

  const offlineWithDiscovery = makeAgent({
    online: false,
    capabilities: {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      runtimeDiscovery: { version: 1, detected: ['claude', 'codex'] },
    },
  });
  assert.deepEqual(orchestrationCapabilityProblems(offlineWithDiscovery, uiText.en), [uiText.en.agentOffline]);

  const oldVersionWithDiscovery = makeAgent({
    online: true,
    version: '0.3.0',
    capabilities: {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      runtimeDiscovery: { version: 1, detected: ['claude', 'codex'] },
    },
  });
  assert.deepEqual(orchestrationCapabilityProblems(oldVersionWithDiscovery, uiText.en), [uiText.en.bridgeUpdateRequired]);

  const strictAgent = makeAgent({
    online: true,
    version: '0.9.0',
    capabilities: { metadata: { approvalMode: 'strict-workspace' } },
  });
  assert.equal(orchestrationApprovalMode(strictAgent), resolveRuntimeApprovalMode(strictAgent.capabilities));
  assert.deepEqual(orchestrationCapabilityProblems(strictAgent, uiText.en), []);
}

// 8. Bilingual formatting & copy honesty checks
{
  const requiredKeys = [
    'runtimeDiscoveryTitle',
    'runtimeDiscoveryListLabel',
    'runtimeDiscoveryDisclaimer',
    'runtimeDiscoveryOffline',
    'runtimeDiscoveryOfflineSummary',
    'runtimeDiscoveryLegacy',
    'runtimeDiscoveryLegacySummary',
    'runtimeDiscoveryUnsupportedVersion',
    'runtimeDiscoveryUnsupportedVersionSummary',
    'runtimeDiscoveryMalformed',
    'runtimeDiscoveryMalformedSummary',
    'runtimeDiscoveryEmpty',
    'runtimeDiscoveryEmptySummary',
    'runtimeDiscoveryDetectedCount',
    'runtimeDiscoveryDetectedPreview',
    'runtimeDiscoverySummaryTemplate',
    'runtimeDiscoveryListSeparator',
    'runtimeExecutionDetectedOnly',
    'runtimeExecutionChat',
    'runtimeExecutionOrchestration',
    'runtimeExecutionApprovalUnavailable',
    'runtimeExecutionReportedCapabilities',
    'runtimeExecutionApprovalBlockedDetail',
    'runtimeExecutionSurfaceBlocked',
  ];
  for (const lang of ['en', 'zh']) {
    const t = uiText[lang];
    for (const key of requiredKeys) {
      assert.equal(typeof t[key], 'string', `uiText.${lang}.${key} must be a string`);
      assert.ok(t[key].trim().length > 0, `uiText.${lang}.${key} must be non-empty`);
    }
    assert.doesNotMatch(t.runtimeExecutionDetectedOnly, /\bsupported\b|已支持/i);
    assert.doesNotMatch(t.runtimeExecutionReportedCapabilities, /\bsupported\b|已支持/i);
    assert.equal(formatRuntimeDiscoveryDetectedCount(10, t).includes('10'), true);
    assert.ok(formatRuntimeExecutableSurfaces(['chat', 'orchestration'], t).includes(t.runtimeExecutionChat));
    assert.ok(formatRuntimeExecutableSurfaces(['chat', 'orchestration'], t).includes(t.runtimeExecutionOrchestration));
  }
  assert.match(uiText.en.runtimeDiscoveryDisclaimer, /does not verify login/i);
  assert.match(uiText.zh.runtimeDiscoveryDisclaimer, /不验证登录/);
}

// 9. Static UI source contract checks on RuntimeDiscoveryCard.tsx and Settings.tsx
{
  const cardSource = readFileSync(new URL('./src/app/components/RuntimeDiscoveryCard.tsx', import.meta.url), 'utf8');
  const settingsSource = readFileSync(new URL('./src/app/components/Settings.tsx', import.meta.url), 'utf8');

  // No fake install/login/re-probe endpoints or fake buttons/badges
  for (const [name, src] of [
    ['RuntimeDiscoveryCard.tsx', cardSource],
    ['Settings.tsx', settingsSource],
  ]) {
    assert.doesNotMatch(src, /\/runtimes\/refresh|\/runtime-discovery|\/discover|\/reprobe/i, `${name} must not call fake discovery refresh endpoints`);
    assert.doesNotMatch(src, /\/api\/agents\/[^"'`]*\/install|\/api\/runtimes/i, `${name} must not call fake runtime install endpoints`);
  }
  assert.doesNotMatch(cardSource, /<button\b|<Button\b|<a\b/i, 'RuntimeDiscoveryCard must stay passive with no fake install/login/refresh buttons');
  assert.doesNotMatch(cardSource, />\s*Supported\s*<|已支持/i, 'RuntimeDiscoveryCard must not render a fake Supported badge');
  assert.doesNotMatch(cardSource, /animate-pulse|skeleton/i, 'RuntimeDiscoveryCard must not render placeholder skeletons');
  assert.match(cardSource, /data-testid="runtime-discovery-card"/);
  assert.match(cardSource, /data-discovery-state=\{inspection\.status\}/);
  assert.match(cardSource, /data-testid="runtime-discovery-disclaimer"/);
  assert.match(cardSource, /data-testid=\{`runtime-provider-\$\{provider\.id\}`\}/);
  assert.match(cardSource, /data-execution-state=\{provider\.executionState\}/);
  assert.match(cardSource, /<ul[\s\S]*aria-label=\{t\.runtimeDiscoveryListLabel\}/);

  // Settings.tsx uses real onAgentsChanged refresh, retains CapabilityMatrix, and includes accordion a11y
  assert.match(settingsSource, /const onAgentsChangedRef = useRef\(onAgentsChanged\)/);
  assert.match(settingsSource, /useEffect\(\(\) => \{[\s\S]*?onAgentsChangedRef\.current\(\)[\s\S]*?\}, \[\]\)/);
  assert.match(settingsSource, /aria-expanded=\{expanded\}/);
  assert.match(settingsSource, /aria-controls=\{`agent-details-\$\{agent\.id\}`\}/);
  assert.match(settingsSource, /id=\{`agent-details-\$\{agent\.id\}`\}/);
  assert.match(settingsSource, /<RuntimeDiscoveryCard agent=\{agent\} language=\{language\} t=\{t\} \/>/);
  assert.match(settingsSource, /\{agent\.capabilities && <CapabilityMatrix agent=\{agent\} t=\{t\} \/>\}/);
}

console.log('Runtime discovery check passed: all 6 states, malformed payloads, 10 providers, capability/approval separation, utils gates, bilingual copy, and UI contracts verified.');
