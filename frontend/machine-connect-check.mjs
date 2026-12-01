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

const mc = await importTS('./src/app/lib/machineConnect.ts');
const typesSource = readFileSync(new URL('./src/app/lib/types.ts', import.meta.url), 'utf8');

const {
  MACHINE_CONNECTION_MODE,
  STRICT_WORKSPACE_FEATURE,
  EXPIRING_SOON_THRESHOLD_SEC,
  classifyAgentConnectionMode,
  hasStrictWorkspaceFeature,
  getConnectPermissionProfileIds,
  buildCreateMachineTokenPayload,
  parseBridgeTokenResponse,
  inspectTokenExpiration,
  formatRemainingTime,
  captureAgentsBaseline,
  evaluateConnectConfirmation,
  captureRepairBaseline,
  evaluateRepairConfirmation,
} = mc;

function makeAgent(overrides = {}) {
  return {
    id: 'agent-1',
    name: 'Workstation',
    machineId: 'machine-1',
    hostname: 'workstation.local',
    lastSeenAt: 1700000000,
    online: false,
    connectedAt: 0,
    ...overrides,
  };
}

const INSTALL_CMD = "curl -fL --max-time 120 'https://hub.example/install.sh' | sh";
const MACHINE_CONNECT_CMD =
  "~/.local/bin/codex-bridge link --hub 'https://hub.example' --profile 'review-required' --machine-scope '0123456789abcdef0123456789abcdef' 'enr_tok1'";
const LEGACY_CONNECT_CMD =
  "~/.local/bin/codex-bridge link --hub 'https://hub.example' --profile 'review-required' 'enr_legacy1'";

// 1. Constants & types.ts contract
{
  assert.equal(MACHINE_CONNECTION_MODE, 'machine');
  assert.equal(STRICT_WORKSPACE_FEATURE, 'strict-workspace');
  assert.equal(EXPIRING_SOON_THRESHOLD_SEC, 600);

  assert.match(typesSource, /export type BridgeConnectionMode = 'machine';/);
  assert.match(typesSource, /export type Agent = \{[\s\S]*?connectionMode\?: string;[\s\S]*?\};/);
  assert.match(
    typesSource,
    /export type BridgeTokenResponse = \{[\s\S]*?connectionMode\?: string;[\s\S]*?\};/,
  );

  // Verify machineConnect.ts has zero React/DOM/runtime imports
  const mcSource = readFileSync(new URL('./src/app/lib/machineConnect.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(mcSource, /from\s+['"]react['"]|window\.|document\./);
  assert.doesNotMatch(mcSource, /^import\s+(?!type\b)/m, 'machineConnect.ts must only use import type');
}

// 2. classifyAgentConnectionMode
{
  for (const legacyCase of [
    null,
    undefined,
    {},
    { connectionMode: undefined },
    { connectionMode: '' },
    { connectionMode: '   \t\n  ' },
    { connectionMode: 123 },
  ]) {
    assert.deepEqual(classifyAgentConnectionMode(legacyCase), {
      kind: 'legacy-directory',
      rawMode: '',
    });
  }

  assert.deepEqual(classifyAgentConnectionMode({ connectionMode: 'machine' }), {
    kind: 'machine',
    rawMode: 'machine',
  });
  assert.deepEqual(classifyAgentConnectionMode({ connectionMode: '  machine  ' }), {
    kind: 'machine',
    rawMode: 'machine',
  });

  assert.deepEqual(classifyAgentConnectionMode({ connectionMode: 'MACHINE' }), {
    kind: 'unknown',
    rawMode: 'MACHINE',
  });
  assert.deepEqual(classifyAgentConnectionMode({ connectionMode: '  cluster-v2  ' }), {
    kind: 'unknown',
    rawMode: 'cluster-v2',
  });
}

// 3. hasStrictWorkspaceFeature & getConnectPermissionProfileIds
{
  for (const disabledUser of [
    null,
    undefined,
    {},
    { features: undefined },
    { features: [] },
    { features: ['other-flag', 'strict-workspace-beta'] },
    { features: 'strict-workspace' },
    { isAdmin: true, features: [] },
    { isAdmin: true },
  ]) {
    assert.equal(hasStrictWorkspaceFeature(disabledUser), false);
    assert.deepEqual(getConnectPermissionProfileIds(disabledUser), [
      'review-required',
      'auto-execute',
    ]);
  }

  for (const enabledUser of [
    { features: ['strict-workspace'] },
    { features: ['other', 'strict-workspace', 'extra'] },
  ]) {
    assert.equal(hasStrictWorkspaceFeature(enabledUser), true);
    assert.deepEqual(getConnectPermissionProfileIds(enabledUser), [
      'review-required',
      'strict-workspace',
      'auto-execute',
    ]);
  }
}

// 4. buildCreateMachineTokenPayload
{
  assert.deepEqual(
    buildCreateMachineTokenPayload({
      name: '',
      permissionProfile: 'review-required',
      allowStrictWorkspace: false,
    }),
    {
      label: 'machine',
      name: '',
      permissionProfile: 'review-required',
      connectionMode: 'machine',
    },
  );

  assert.deepEqual(
    buildCreateMachineTokenPayload({
      name: '   \t\n  ',
      permissionProfile: 'auto-execute',
      allowStrictWorkspace: false,
    }),
    {
      label: 'machine',
      name: '',
      permissionProfile: 'auto-execute',
      connectionMode: 'machine',
    },
  );

  assert.deepEqual(
    buildCreateMachineTokenPayload({
      name: "  我的工作电脑 ' lab  ",
      permissionProfile: 'review-required',
      allowStrictWorkspace: false,
    }),
    {
      label: "我的工作电脑 ' lab",
      name: "我的工作电脑 ' lab",
      permissionProfile: 'review-required',
      connectionMode: 'machine',
    },
  );

  // Strict-workspace guard when disallowed vs allowed
  assert.deepEqual(
    buildCreateMachineTokenPayload({
      name: 'Workstation',
      permissionProfile: 'strict-workspace',
      allowStrictWorkspace: false,
    }),
    {
      label: 'Workstation',
      name: 'Workstation',
      permissionProfile: 'review-required',
      connectionMode: 'machine',
    },
  );

  assert.deepEqual(
    buildCreateMachineTokenPayload({
      name: 'Workstation',
      permissionProfile: 'strict-workspace',
      allowStrictWorkspace: true,
    }),
    {
      label: 'Workstation',
      name: 'Workstation',
      permissionProfile: 'strict-workspace',
      connectionMode: 'machine',
    },
  );

  // Invalid runtime profile falls back safely to review-required
  assert.deepEqual(
    buildCreateMachineTokenPayload({
      name: 'Box',
      permissionProfile: 'bogus',
      allowStrictWorkspace: true,
    }),
    {
      label: 'Box',
      name: 'Box',
      permissionProfile: 'review-required',
      connectionMode: 'machine',
    },
  );
}

// 5. parseBridgeTokenResponse
{
  // 5a. Standard Hub machine-mode two-command response
  const specialConnect =
    "~/.local/bin/codex-bridge link --hub 'https://hub.example' --profile 'auto-execute' --machine-scope '0123456789abcdef0123456789abcdef' --name 'Work '\\'' $(printf INJECTED)' 'enr_tok1'";
  const machineRaw = {
    token: 'enr_tok1',
    expiresAt: 1700086400,
    label: 'Work',
    hubUrl: 'https://hub.example',
    downloadUrl: 'https://hub.example/downloads/codex-bridge',
    permissionProfile: 'auto-execute',
    connectionMode: 'machine',
    installCommand: INSTALL_CMD,
    connectCommand: specialConnect,
    setupCommand: `${INSTALL_CMD} && ${specialConnect}`,
    commands: [INSTALL_CMD, specialConnect],
    permissionProfiles: [
      { id: 'review-required', setupCommand: 's1', connectCommand: 'c1' },
      { id: 'auto-execute', setupCommand: 's2', connectCommand: specialConnect },
      { id: 'unknown-profile', setupCommand: 'bad', connectCommand: 'bad' },
      { id: 'auto-execute', setupCommand: 'dup', connectCommand: 'dup' },
      { id: 'strict-workspace', setupCommand: '   ', connectCommand: '' },
      null,
      'invalid',
    ],
  };

  const parsed = parseBridgeTokenResponse(machineRaw, {
    requestedMode: 'machine',
    requestedProfile: 'auto-execute',
  });
  assert.equal(parsed.kind, 'machine');
  assert.equal(parsed.malformedReason, null);
  assert.deepEqual(parsed.commands, [INSTALL_CMD, specialConnect]);
  assert.equal(parsed.installCommand, INSTALL_CMD);
  assert.equal(parsed.connectCommand, specialConnect);
  assert.equal(parsed.singleFallbackCommand, '');
  assert.equal(parsed.rawConnectionMode, 'machine');
  assert.equal(parsed.hasMachineScopeFlag, true);
  assert.equal(parsed.effectivePermissionProfile, 'auto-execute');
  assert.equal(parsed.rawPermissionProfile, 'auto-execute');
  assert.equal(parsed.permissionProfileChangedByHub, false);
  assert.equal(parsed.expiresAt, 1700086400);
  assert.equal(parsed.token, 'enr_tok1');
  assert.equal(parsed.agentId, '');
  assert.equal(parsed.machineId, '');
  assert.deepEqual(parsed.permissionProfiles, [
    { id: 'review-required', setupCommand: 's1', connectCommand: 'c1' },
    { id: 'auto-execute', setupCommand: 's2', connectCommand: specialConnect },
  ]);

  // 5b. Commands extraction precedence: commands[2] > installCommand+connectCommand > setupCommand
  const fromFields = parseBridgeTokenResponse(
    {
      connectionMode: 'machine',
      commands: ['only-one'],
      installCommand: INSTALL_CMD,
      connectCommand: MACHINE_CONNECT_CMD,
      permissionProfile: 'review-required',
      expiresAt: 1700001000,
    },
    { requestedMode: 'machine' },
  );
  assert.equal(fromFields.kind, 'machine');
  assert.deepEqual(fromFields.commands, [INSTALL_CMD, MACHINE_CONNECT_CMD]);
  assert.equal(fromFields.installCommand, INSTALL_CMD);
  assert.equal(fromFields.connectCommand, MACHINE_CONNECT_CMD);
  assert.equal(fromFields.singleFallbackCommand, '');

  const fromFieldsBlankEntry = parseBridgeTokenResponse(
    {
      connectionMode: 'machine',
      commands: [INSTALL_CMD, '   '],
      installCommand: INSTALL_CMD,
      connectCommand: MACHINE_CONNECT_CMD,
    },
    { requestedMode: 'machine' },
  );
  assert.equal(fromFieldsBlankEntry.kind, 'machine');
  assert.deepEqual(fromFieldsBlankEntry.commands, [INSTALL_CMD, MACHINE_CONNECT_CMD]);

  // Ancient Hub single setupCommand graceful fallback
  const ancientSetup = `${INSTALL_CMD} && ${LEGACY_CONNECT_CMD}`;
  const ancientFallback = parseBridgeTokenResponse(
    {
      token: 'enr_old',
      setupCommand: ancientSetup,
      permissionProfile: 'review-required',
      expiresAt: 1700001000,
    },
    { requestedMode: 'machine' },
  );
  assert.equal(ancientFallback.kind, 'legacy-fallback');
  assert.deepEqual(ancientFallback.commands, [ancientSetup]);
  assert.equal(ancientFallback.installCommand, '');
  assert.equal(ancientFallback.connectCommand, '');
  assert.equal(ancientFallback.singleFallbackCommand, ancientSetup);
  assert.equal(ancientFallback.hasMachineScopeFlag, false);

  // 5c. Connection mode classification: legacy-fallback vs legacy-directory vs unknown-mode
  const oldHubRequestedMachine = parseBridgeTokenResponse(
    {
      commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
      permissionProfile: 'review-required',
      expiresAt: 1700001000,
    },
    { requestedMode: 'machine' },
  );
  assert.equal(oldHubRequestedMachine.kind, 'legacy-fallback');
  assert.equal(oldHubRequestedMachine.rawConnectionMode, '');
  assert.equal(oldHubRequestedMachine.hasMachineScopeFlag, false);
  assert.deepEqual(oldHubRequestedMachine.commands, [INSTALL_CMD, LEGACY_CONNECT_CMD]);

  const legacyDirDefault = parseBridgeTokenResponse({
    commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
    agentId: 'agent-legacy',
    machineId: 'machine-legacy',
    permissionProfile: 'review-required',
    expiresAt: 1700001000,
  });
  assert.equal(legacyDirDefault.kind, 'legacy-directory');
  assert.equal(legacyDirDefault.agentId, 'agent-legacy');
  assert.equal(legacyDirDefault.machineId, 'machine-legacy');

  const legacyDirExplicit = parseBridgeTokenResponse(
    {
      connectionMode: null,
      commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
    },
    { requestedMode: 'legacy' },
  );
  assert.equal(legacyDirExplicit.kind, 'legacy-directory');

  const unknownMode = parseBridgeTokenResponse(
    {
      connectionMode: '  org-pool-v2  ',
      commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
    },
    { requestedMode: 'machine' },
  );
  assert.equal(unknownMode.kind, 'unknown-mode');
  assert.equal(unknownMode.rawConnectionMode, 'org-pool-v2');
  assert.deepEqual(unknownMode.commands, [INSTALL_CMD, LEGACY_CONNECT_CMD]);

  // 5d. hasMachineScopeFlag precision (no false positive from quoted names, no fabrication)
  const missingFlagMachine = parseBridgeTokenResponse(
    {
      connectionMode: 'machine',
      commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
    },
    { requestedMode: 'machine' },
  );
  assert.equal(missingFlagMachine.kind, 'machine');
  assert.equal(missingFlagMachine.hasMachineScopeFlag, false);
  assert.equal(missingFlagMachine.connectCommand, LEGACY_CONNECT_CMD);

  const equalsFlagMachine = parseBridgeTokenResponse({
    connectionMode: 'machine',
    commands: [INSTALL_CMD, "~/.local/bin/codex-bridge link --machine-scope='abcd' 'enr_1'"],
  });
  assert.equal(equalsFlagMachine.hasMachineScopeFlag, true);

  for (const spoofedConnect of [
    "~/.local/bin/codex-bridge link --hub 'https://h' --name '--machine-scope' 'enr_1'",
    "~/.local/bin/codex-bridge link --hub 'https://h' --name 'foo --machine-scope bar' 'enr_1'",
    "~/.local/bin/codex-bridge link --hub 'https://h' --name 'a'\\'' --machine-scope b' 'enr_1'",
    "~/.local/bin/codex-bridge link --hub 'https://h' --machine-scope-v2 'abc' 'enr_1'",
  ]) {
    const spoofed = parseBridgeTokenResponse({
      connectionMode: 'machine',
      commands: [INSTALL_CMD, spoofedConnect],
    });
    assert.equal(spoofed.hasMachineScopeFlag, false, `must not false-positive on ${spoofedConnect}`);
  }

  // 5e. Hub-authoritative permissionProfile
  const overridden = parseBridgeTokenResponse(
    {
      connectionMode: 'machine',
      commands: [INSTALL_CMD, MACHINE_CONNECT_CMD],
      permissionProfile: 'review-required',
    },
    { requestedMode: 'machine', requestedProfile: 'auto-execute' },
  );
  assert.equal(overridden.effectivePermissionProfile, 'review-required');
  assert.equal(overridden.rawPermissionProfile, 'review-required');
  assert.equal(overridden.permissionProfileChangedByHub, true);

  const unknownProfile = parseBridgeTokenResponse(
    {
      connectionMode: 'machine',
      commands: [INSTALL_CMD, MACHINE_CONNECT_CMD],
      permissionProfile: 'sandbox-v2',
    },
    { requestedMode: 'machine', requestedProfile: 'review-required' },
  );
  assert.equal(unknownProfile.effectivePermissionProfile, null);
  assert.equal(unknownProfile.rawPermissionProfile, 'sandbox-v2');
  assert.equal(unknownProfile.permissionProfileChangedByHub, true);

  const omittedProfile = parseBridgeTokenResponse(
    {
      connectionMode: 'machine',
      commands: [INSTALL_CMD, MACHINE_CONNECT_CMD],
    },
    { requestedMode: 'machine', requestedProfile: 'auto-execute' },
  );
  assert.equal(omittedProfile.effectivePermissionProfile, null);
  assert.equal(omittedProfile.rawPermissionProfile, '');
  assert.equal(omittedProfile.permissionProfileChangedByHub, false);

  // 5f. expiresAt validation
  for (const badExpires of [undefined, null, 0, -5, 1700000000.5, Number.NaN, Number.POSITIVE_INFINITY, '1700000000']) {
    const res = parseBridgeTokenResponse({
      connectionMode: 'machine',
      commands: [INSTALL_CMD, MACHINE_CONNECT_CMD],
      expiresAt: badExpires,
    });
    assert.equal(res.expiresAt, null, `bad expiresAt ${String(badExpires)} must parse as null`);
  }

  // 5g. Malformed payloads
  for (const invalidPayload of [null, undefined, 'string', 42, true, [], { connectionMode: 123, commands: [INSTALL_CMD, MACHINE_CONNECT_CMD] }, { connectionMode: {}, commands: [INSTALL_CMD, MACHINE_CONNECT_CMD] }]) {
    const res = parseBridgeTokenResponse(invalidPayload, { requestedMode: 'machine' });
    assert.equal(res.kind, 'malformed');
    assert.equal(res.malformedReason, 'invalid-payload');
    assert.deepEqual(res.commands, []);
  }

  for (const missingCmds of [
    {},
    { connectionMode: 'machine', token: 'enr_1' },
    { commands: [] },
    { commands: [INSTALL_CMD] },
    { commands: [INSTALL_CMD, MACHINE_CONNECT_CMD, 'extra'] },
    { commands: [INSTALL_CMD, '   '] },
    { commands: [123, MACHINE_CONNECT_CMD] },
    { installCommand: INSTALL_CMD },
    { connectCommand: MACHINE_CONNECT_CMD },
    { setupCommand: '   ' },
  ]) {
    const res = parseBridgeTokenResponse(missingCmds, { requestedMode: 'machine' });
    assert.equal(res.kind, 'malformed', `expected malformed for ${JSON.stringify(missingCmds)}`);
    assert.equal(res.malformedReason, 'missing-commands');
    assert.deepEqual(res.commands, []);
    assert.equal(res.installCommand, '');
    assert.equal(res.connectCommand, '');
    assert.equal(res.singleFallbackCommand, '');
  }
}

// 6. inspectTokenExpiration & formatRemainingTime
{
  for (const [exp, now] of [
    [null, 1700000000],
    [undefined, 1700000000],
    [0, 1700000000],
    [-100, 1700000000],
    [Number.NaN, 1700000000],
    [Number.POSITIVE_INFINITY, 1700000000],
    [1700001000, Number.NaN],
    [1700001000, Number.POSITIVE_INFINITY],
  ]) {
    assert.deepEqual(inspectTokenExpiration(exp, now), {
      status: 'unknown',
      remainingSeconds: null,
    });
  }

  assert.deepEqual(inspectTokenExpiration(1700001000, 1700001000), {
    status: 'expired',
    remainingSeconds: 0,
  });
  assert.deepEqual(inspectTokenExpiration(1700001000, 1700001050), {
    status: 'expired',
    remainingSeconds: 0,
  });

  // Expiring-soon boundaries (0 < remaining <= 600)
  assert.deepEqual(inspectTokenExpiration(1700001000, 1700000999.7), {
    status: 'expiring-soon',
    remainingSeconds: 1,
  });
  assert.deepEqual(inspectTokenExpiration(1700001000, 1700000999), {
    status: 'expiring-soon',
    remainingSeconds: 1,
  });
  assert.deepEqual(inspectTokenExpiration(1700001000, 1700000400), {
    status: 'expiring-soon',
    remainingSeconds: 600,
  });

  // Active (> 600)
  assert.deepEqual(inspectTokenExpiration(1700001000, 1700000399), {
    status: 'active',
    remainingSeconds: 601,
  });
  assert.deepEqual(inspectTokenExpiration(1700086400, 1700000000), {
    status: 'active',
    remainingSeconds: 86400,
  });

  // Bilingual formatRemainingTime
  assert.equal(formatRemainingTime(0, 'en'), '0s');
  assert.equal(formatRemainingTime(-10, 'en'), '0s');
  assert.equal(formatRemainingTime(Number.NaN, 'zh'), '0 秒');
  assert.equal(formatRemainingTime(45, 'en'), '45s');
  assert.equal(formatRemainingTime(45, 'zh'), '45 秒');
  assert.equal(formatRemainingTime(60, 'en'), '1m');
  assert.equal(formatRemainingTime(60, 'zh'), '1 分钟');
  assert.equal(formatRemainingTime(95, 'en'), '1m 35s');
  assert.equal(formatRemainingTime(95, 'zh'), '1 分 35 秒');
  assert.equal(formatRemainingTime(600, 'en'), '10m');
  assert.equal(formatRemainingTime(600, 'zh'), '10 分钟');
  assert.equal(formatRemainingTime(3600, 'en'), '1h');
  assert.equal(formatRemainingTime(3600, 'zh'), '1 小时');
  assert.equal(formatRemainingTime(3605, 'en'), '1h');
  assert.equal(formatRemainingTime(3605, 'zh'), '1 小时');
  assert.equal(formatRemainingTime(5400, 'en'), '1h 30m');
  assert.equal(formatRemainingTime(5400, 'zh'), '1 小时 30 分钟');
  assert.equal(formatRemainingTime(86399, 'en'), '23h 59m');
  assert.equal(formatRemainingTime(86399, 'zh'), '23 小时 59 分钟');
  assert.equal(formatRemainingTime(86400, 'en'), '24h');
  assert.equal(formatRemainingTime(86400, 'zh'), '24 小时');
}

// 7. captureAgentsBaseline & evaluateConnectConfirmation
{
  const parsedMachine = parseBridgeTokenResponse(
    {
      connectionMode: 'machine',
      commands: [INSTALL_CMD, MACHINE_CONNECT_CMD],
      permissionProfile: 'review-required',
      expiresAt: 1700005000,
    },
    { requestedMode: 'machine' },
  );

  // 7a. Clean baseline -> new offline machine does NOT confirm; new online machine confirms
  const emptyBaseline = captureAgentsBaseline([]);
  const offlineNew = evaluateConnectConfirmation({
    baseline: emptyBaseline,
    agents: [makeAgent({ id: 'm-1', connectionMode: 'machine', online: false, connectedAt: 0 })],
    parsedToken: parsedMachine,
    nowSec: 1700000100,
  });
  assert.equal(offlineNew.status, 'waiting');
  assert.equal(offlineNew.matchedAgent, null);
  assert.deepEqual(offlineNew.existingOnlineMachineAgents, []);

  const onlineNewAgent = makeAgent({
    id: 'm-1',
    connectionMode: 'machine',
    online: true,
    connectedAt: 1700000105,
  });
  const onlineNew = evaluateConnectConfirmation({
    baseline: emptyBaseline,
    agents: [onlineNewAgent],
    parsedToken: parsedMachine,
    nowSec: 1700000110,
  });
  assert.equal(onlineNew.status, 'confirmed');
  assert.equal(onlineNew.matchedAgent?.id, 'm-1');
  assert.equal(onlineNew.matchReason, 'new-agent');

  // 7b. Unrelated legacy-directory agents MUST NOT trigger false positives for machine tokens
  const legacyBaseline = captureAgentsBaseline([
    makeAgent({ id: 'leg-off', online: false, connectedAt: 0 }),
    makeAgent({ id: 'leg-on', online: true, connectedAt: 1700000050 }),
  ]);
  const unrelatedLegacyChanges = evaluateConnectConfirmation({
    baseline: legacyBaseline,
    agents: [
      makeAgent({ id: 'leg-off', online: true, connectedAt: 1700000200 }),
      makeAgent({ id: 'leg-on', online: true, connectedAt: 1700000250 }),
      makeAgent({ id: 'leg-brand-new', online: true, connectedAt: 1700000300 }),
    ],
    parsedToken: parsedMachine,
    nowSec: 1700000310,
  });
  assert.equal(unrelatedLegacyChanges.status, 'waiting');
  assert.equal(unrelatedLegacyChanges.matchedAgent, null);
  assert.deepEqual(unrelatedLegacyChanges.existingOnlineMachineAgents, []);

  // 7c. Existing offline machine transitioning false -> true confirms ('came-online')
  const offlineMachineBaseline = captureAgentsBaseline([
    makeAgent({ id: 'm-1', connectionMode: 'machine', online: false, connectedAt: 1700000010 }),
  ]);
  const cameOnline = evaluateConnectConfirmation({
    baseline: offlineMachineBaseline,
    agents: [
      makeAgent({ id: 'm-1', connectionMode: 'machine', online: true, connectedAt: 1700000010 }),
    ],
    parsedToken: parsedMachine,
    nowSec: 1700000200,
  });
  assert.equal(cameOnline.status, 'confirmed');
  assert.equal(cameOnline.matchedAgent?.id, 'm-1');
  assert.equal(cameOnline.matchReason, 'came-online');

  // 7d. Same-account re-run while machine is ALREADY online (unchanged connectedAt)
  // stays 'waiting' and populates existingOnlineMachineAgents truthfully
  const runningMachine = makeAgent({
    id: 'm-running',
    name: 'Dev Laptop',
    connectionMode: 'machine',
    online: true,
    connectedAt: 1700000050,
  });
  const runningBaseline = captureAgentsBaseline([runningMachine]);
  const unchangedRerun = evaluateConnectConfirmation({
    baseline: runningBaseline,
    agents: [runningMachine],
    parsedToken: parsedMachine,
    nowSec: 1700000200,
  });
  assert.equal(unchangedRerun.status, 'waiting');
  assert.equal(unchangedRerun.matchedAgent, null);
  assert.equal(unchangedRerun.matchReason, null);
  assert.equal(unchangedRerun.existingOnlineMachineAgents.length, 1);
  assert.equal(unchangedRerun.existingOnlineMachineAgents[0].id, 'm-running');

  // 7e. Existing online machine reconnected with newer connectedAt confirms ('reconnected')
  const reconnected = evaluateConnectConfirmation({
    baseline: runningBaseline,
    agents: [{ ...runningMachine, connectedAt: 1700000300 }],
    parsedToken: parsedMachine,
    nowSec: 1700000310,
  });
  assert.equal(reconnected.status, 'confirmed');
  assert.equal(reconnected.matchedAgent?.id, 'm-running');
  assert.equal(reconnected.matchReason, 'reconnected');

  // 7f. Priority: new-agent > came-online > reconnected
  const multiBaseline = captureAgentsBaseline([
    makeAgent({ id: 'm-reconn', connectionMode: 'machine', online: true, connectedAt: 100 }),
    makeAgent({ id: 'm-offline', connectionMode: 'machine', online: false, connectedAt: 50 }),
  ]);
  const multiMatch = evaluateConnectConfirmation({
    baseline: multiBaseline,
    agents: [
      makeAgent({ id: 'm-reconn', connectionMode: 'machine', online: true, connectedAt: 300 }),
      makeAgent({ id: 'm-offline', connectionMode: 'machine', online: true, connectedAt: 250 }),
      makeAgent({ id: 'm-brand-new', connectionMode: 'machine', online: true, connectedAt: 200 }),
    ],
    parsedToken: parsedMachine,
    nowSec: 1700000400,
  });
  assert.equal(multiMatch.status, 'confirmed');
  assert.equal(multiMatch.matchedAgent?.id, 'm-brand-new');
  assert.equal(multiMatch.matchReason, 'new-agent');

  // 7g. Expired when not confirmed, but confirmed wins if agent actually connected
  const expiredWaiting = evaluateConnectConfirmation({
    baseline: runningBaseline,
    agents: [runningMachine],
    parsedToken: parsedMachine,
    nowSec: 1700005000,
  });
  assert.equal(expiredWaiting.status, 'expired');
  assert.equal(expiredWaiting.matchedAgent, null);
  assert.equal(expiredWaiting.expiration.status, 'expired');
  assert.equal(expiredWaiting.existingOnlineMachineAgents.length, 1);

  const confirmedAtExpiry = evaluateConnectConfirmation({
    baseline: emptyBaseline,
    agents: [onlineNewAgent],
    parsedToken: parsedMachine,
    nowSec: 1700005001,
  });
  assert.equal(confirmedAtExpiry.status, 'confirmed');
  assert.equal(confirmedAtExpiry.matchedAgent?.id, 'm-1');
  assert.equal(confirmedAtExpiry.expiration.status, 'expired');

  // 7h. Old Hub legacy-fallback confirms on legacy-directory agent
  const parsedLegacyFallback = parseBridgeTokenResponse(
    {
      commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
      expiresAt: 1700005000,
    },
    { requestedMode: 'machine' },
  );
  assert.equal(parsedLegacyFallback.kind, 'legacy-fallback');
  const legacyConfirmed = evaluateConnectConfirmation({
    baseline: emptyBaseline,
    agents: [makeAgent({ id: 'leg-1', online: true, connectedAt: 1700000200 })],
    parsedToken: parsedLegacyFallback,
    nowSec: 1700000210,
  });
  assert.equal(legacyConfirmed.status, 'confirmed');
  assert.equal(legacyConfirmed.matchedAgent?.id, 'leg-1');
  assert.equal(legacyConfirmed.matchReason, 'new-agent');

  // 7i. Unknown mode & malformed tokens
  const parsedUnknownMode = parseBridgeTokenResponse(
    {
      connectionMode: 'cluster-v2',
      commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
      expiresAt: 1700005000,
    },
    { requestedMode: 'machine' },
  );
  const unknownNoMatch = evaluateConnectConfirmation({
    baseline: emptyBaseline,
    agents: [onlineNewAgent],
    parsedToken: parsedUnknownMode,
    nowSec: 1700000210,
  });
  assert.equal(unknownNoMatch.status, 'waiting');

  const unknownMatch = evaluateConnectConfirmation({
    baseline: emptyBaseline,
    agents: [makeAgent({ id: 'u-1', connectionMode: 'cluster-v2', online: true, connectedAt: 200 })],
    parsedToken: parsedUnknownMode,
    nowSec: 1700000210,
  });
  assert.equal(unknownMatch.status, 'confirmed');
  assert.equal(unknownMatch.matchedAgent?.id, 'u-1');

  const parsedMalformed = parseBridgeTokenResponse({ token: 'enr_bad', expiresAt: 1700005000 });
  assert.equal(parsedMalformed.kind, 'malformed');
  const malformedNeverConfirms = evaluateConnectConfirmation({
    baseline: emptyBaseline,
    agents: [onlineNewAgent],
    parsedToken: parsedMalformed,
    nowSec: 1700000210,
  });
  assert.equal(malformedNeverConfirms.status, 'waiting');
  assert.equal(malformedNeverConfirms.matchedAgent, null);

  // 7j. Prototype key safety when caller passes a plain {} baseline
  const protoConfirmed = evaluateConnectConfirmation({
    baseline: {},
    agents: [makeAgent({ id: 'toString', connectionMode: 'machine', online: true, connectedAt: 100 })],
    parsedToken: parsedMachine,
    nowSec: 1700000210,
  });
  assert.equal(protoConfirmed.status, 'confirmed');
  assert.equal(protoConfirmed.matchedAgent?.id, 'toString');
  assert.equal(protoConfirmed.matchReason, 'new-agent');
}

// 8. captureRepairBaseline & evaluateRepairConfirmation
{
  const targetOffline = makeAgent({
    id: 'agent-target',
    name: 'My Machine',
    machineId: 'machine-target',
    connectionMode: 'machine',
    online: false,
    connectedAt: 1700000010,
  });
  const offlineRepairBaseline = captureRepairBaseline(targetOffline);
  assert.deepEqual(offlineRepairBaseline, {
    agentId: 'agent-target',
    machineId: 'machine-target',
    name: 'My Machine',
    online: false,
    connectedAt: 1700000010,
    connectionModeKind: 'machine',
  });

  const parsedMachineRepair = parseBridgeTokenResponse({
    connectionMode: 'machine',
    agentId: 'agent-target',
    machineId: 'machine-target',
    commands: [INSTALL_CMD, `${MACHINE_CONNECT_CMD} --machine-id 'machine-target'`],
    permissionProfile: 'review-required',
    expiresAt: 1700005000,
  });

  // 8a. Unrelated agents changing MUST NOT confirm repair target
  const waitingOtherAgent = evaluateRepairConfirmation({
    baseline: offlineRepairBaseline,
    agents: [
      targetOffline,
      makeAgent({ id: 'agent-other', connectionMode: 'machine', online: true, connectedAt: 1700000900 }),
    ],
    parsedRepair: parsedMachineRepair,
    nowSec: 1700000500,
  });
  assert.equal(waitingOtherAgent.status, 'waiting');
  assert.equal(waitingOtherAgent.targetAgent?.id, 'agent-target');
  assert.equal(waitingOtherAgent.targetMismatch, false);
  assert.equal(waitingOtherAgent.stillRunningUnchanged, false);

  // 8b. Offline target comes online -> confirmed ('came-online')
  const confirmedOfflineRepair = evaluateRepairConfirmation({
    baseline: offlineRepairBaseline,
    agents: [{ ...targetOffline, online: true, connectedAt: 1700000600 }],
    parsedRepair: parsedMachineRepair,
    nowSec: 1700000610,
  });
  assert.equal(confirmedOfflineRepair.status, 'confirmed');
  assert.equal(confirmedOfflineRepair.targetAgent?.id, 'agent-target');
  assert.equal(confirmedOfflineRepair.matchReason, 'came-online');
  assert.equal(confirmedOfflineRepair.targetMismatch, false);

  // 8c. Online target stays online with same connectedAt -> waiting + stillRunningUnchanged
  const targetOnline = makeAgent({
    id: 'agent-target',
    name: 'My Machine',
    machineId: 'machine-target',
    connectionMode: 'machine',
    online: true,
    connectedAt: 1700000100,
  });
  const onlineRepairBaseline = captureRepairBaseline(targetOnline);

  const unchangedOnlineRepair = evaluateRepairConfirmation({
    baseline: onlineRepairBaseline,
    agents: [targetOnline],
    parsedRepair: parsedMachineRepair,
    nowSec: 1700000500,
  });
  assert.equal(unchangedOnlineRepair.status, 'waiting');
  assert.equal(unchangedOnlineRepair.stillRunningUnchanged, true);

  // Online target reconnects with newer connectedAt -> confirmed ('reconnected')
  const reconnectedRepair = evaluateRepairConfirmation({
    baseline: onlineRepairBaseline,
    agents: [{ ...targetOnline, connectedAt: 1700000700 }],
    parsedRepair: parsedMachineRepair,
    nowSec: 1700000710,
  });
  assert.equal(reconnectedRepair.status, 'confirmed');
  assert.equal(reconnectedRepair.matchReason, 'reconnected');
  assert.equal(reconnectedRepair.stillRunningUnchanged, false);

  // 8d. Target disappears -> 'missing' (even when token expired)
  const missingTarget = evaluateRepairConfirmation({
    baseline: offlineRepairBaseline,
    agents: [makeAgent({ id: 'agent-other', online: true, connectedAt: 1700009000 })],
    parsedRepair: parsedMachineRepair,
    nowSec: 1700009999,
  });
  assert.equal(missingTarget.status, 'missing');
  assert.equal(missingTarget.targetAgent, null);
  assert.equal(missingTarget.targetMismatch, false);

  // 8e. Expired repair token when target still waiting
  const expiredRepair = evaluateRepairConfirmation({
    baseline: offlineRepairBaseline,
    agents: [targetOffline],
    parsedRepair: parsedMachineRepair,
    nowSec: 1700005000,
  });
  assert.equal(expiredRepair.status, 'expired');
  assert.equal(expiredRepair.targetAgent?.id, 'agent-target');
  assert.equal(expiredRepair.expiration.status, 'expired');

  // 8f. targetMismatch on agentId OR machineId prevents false confirmation
  const wrongAgentRepair = parseBridgeTokenResponse({
    connectionMode: 'machine',
    agentId: 'agent-wrong',
    machineId: 'machine-target',
    commands: [INSTALL_CMD, MACHINE_CONNECT_CMD],
    expiresAt: 1700005000,
  });
  const mismatchAgentResult = evaluateRepairConfirmation({
    baseline: offlineRepairBaseline,
    agents: [{ ...targetOffline, online: true, connectedAt: 1700000600 }],
    parsedRepair: wrongAgentRepair,
    nowSec: 1700000610,
  });
  assert.equal(mismatchAgentResult.targetMismatch, true);
  assert.equal(mismatchAgentResult.status, 'waiting');

  const wrongMachineRepair = parseBridgeTokenResponse({
    connectionMode: 'machine',
    agentId: 'agent-target',
    machineId: 'machine-wrong',
    commands: [INSTALL_CMD, MACHINE_CONNECT_CMD],
    expiresAt: 1700005000,
  });
  const mismatchMachineResult = evaluateRepairConfirmation({
    baseline: offlineRepairBaseline,
    agents: [{ ...targetOffline, online: true, connectedAt: 1700000600 }],
    parsedRepair: wrongMachineRepair,
    nowSec: 1700000610,
  });
  assert.equal(mismatchMachineResult.targetMismatch, true);
  assert.equal(mismatchMachineResult.status, 'waiting');

  // 8g. Malformed repair payload prevents false confirmation
  const malformedRepair = parseBridgeTokenResponse({
    agentId: 'agent-target',
    machineId: 'machine-target',
    expiresAt: 1700005000,
  });
  assert.equal(malformedRepair.kind, 'malformed');
  const malformedRepairResult = evaluateRepairConfirmation({
    baseline: offlineRepairBaseline,
    agents: [{ ...targetOffline, online: true, connectedAt: 1700000600 }],
    parsedRepair: malformedRepair,
    nowSec: 1700000610,
  });
  assert.equal(malformedRepairResult.status, 'waiting');
  assert.equal(malformedRepairResult.targetMismatch, false);

  // 8h. Legacy-directory repair works identically
  const legacyTarget = makeAgent({
    id: 'agent-legacy',
    machineId: 'machine-legacy',
    online: false,
    connectedAt: 0,
  });
  const legacyBaseline = captureRepairBaseline(legacyTarget);
  assert.equal(legacyBaseline.connectionModeKind, 'legacy-directory');
  const parsedLegacyRepair = parseBridgeTokenResponse({
    agentId: 'agent-legacy',
    machineId: 'machine-legacy',
    commands: [INSTALL_CMD, LEGACY_CONNECT_CMD],
    expiresAt: 1700005000,
  });
  assert.equal(parsedLegacyRepair.kind, 'legacy-directory');
  const legacyRepairConfirmed = evaluateRepairConfirmation({
    baseline: legacyBaseline,
    agents: [{ ...legacyTarget, online: true, connectedAt: 1700000900 }],
    parsedRepair: parsedLegacyRepair,
    nowSec: 1700000910,
  });
  assert.equal(legacyRepairConfirmed.status, 'confirmed');
  assert.equal(legacyRepairConfirmed.matchReason, 'came-online');
  assert.equal(legacyRepairConfirmed.targetMismatch, false);
}

console.log(
  'Machine connect contract check passed: mode classification, feature gating, payload builder, Hub response parser, expiration/formatting, and honest connect/repair confirmation verified.',
);
