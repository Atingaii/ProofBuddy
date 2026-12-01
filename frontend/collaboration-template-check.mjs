import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);

async function loadTS(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

function loadTSXCommonJS(relativePath, dependencies = {}) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const context = {
    exports: {},
    require: (name) => dependencies[name] || require(name),
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}

const tpl = await loadTS('./src/app/lib/collaborationTemplate.ts');
const i18n = await loadTS('./src/app/lib/i18n.ts');

const TEMPLATE = 'codex-claude-antigravity-v1';
assert.equal(tpl.COLLABORATION_TEMPLATE_THREE_RUNTIMES, TEMPLATE);
assert.equal(tpl.ANTIGRAVITY_WORKER_SLOT, 'antigravity');
assert.equal(tpl.isThreeRuntimeTemplate(TEMPLATE), true);
assert.equal(tpl.isThreeRuntimeTemplate(' codex-claude-antigravity-v1 '), true);
assert.equal(tpl.isThreeRuntimeTemplate(''), false);
assert.equal(tpl.isThreeRuntimeTemplate(null), false);
assert.equal(tpl.isThreeRuntimeTemplate('other-template'), false);

// 1. Capability gates matching Go internal/hub/pool.go:collaborationTemplateAvailable
const readyRuntime = { available: true, browserApproval: true, approvalMode: 'review-required' };
const makeCapableAgent = (overrides = {}) => ({
  id: 'agent-1',
  online: true,
  capabilities: {
    durableTaskGraph: true,
    collaborationTemplates: [TEMPLATE],
    orchestration: {
      codex: { ...readyRuntime },
      claude: { ...readyRuntime },
      antigravity: { ...readyRuntime },
    },
    ...(overrides.capabilities || {}),
  },
  ...('online' in overrides ? { online: overrides.online } : {}),
});

assert.deepEqual(tpl.collaborationTemplateCapability(makeCapableAgent()), {
  available: true,
  reason: 'ok',
  missingRuntimes: [],
  template: TEMPLATE,
});

// Offline or missing agent
for (const offlineAgent of [null, undefined, makeCapableAgent({ online: false })]) {
  const state = tpl.collaborationTemplateCapability(offlineAgent);
  assert.equal(state.available, false);
  assert.equal(state.reason, 'offline');
}

// Missing durableTaskGraph
assert.deepEqual(
  tpl.collaborationTemplateCapability(makeCapableAgent({ capabilities: { durableTaskGraph: false } })),
  { available: false, reason: 'durable_task_graph_missing', missingRuntimes: [], template: TEMPLATE },
);
assert.deepEqual(
  tpl.collaborationTemplateCapability(makeCapableAgent({ capabilities: { durableTaskGraph: undefined } })),
  { available: false, reason: 'durable_task_graph_missing', missingRuntimes: [], template: TEMPLATE },
);

// Missing collaborationTemplates or unknown template id
assert.equal(
  tpl.collaborationTemplateCapability(makeCapableAgent({ capabilities: { collaborationTemplates: [] } })).available,
  false,
);
assert.equal(
  tpl.collaborationTemplateCapability(makeCapableAgent({ capabilities: { collaborationTemplates: undefined } })).reason,
  'unsupported_template',
);
assert.equal(
  tpl.collaborationTemplateCapability(makeCapableAgent(), 'unknown-template').available,
  false,
);

// Missing any single runtime, missing browserApproval, or wrong approvalMode
for (const runtime of ['codex', 'claude', 'antigravity']) {
  const missingRuntime = makeCapableAgent();
  delete missingRuntime.capabilities.orchestration[runtime];
  const resMissing = tpl.collaborationTemplateCapability(missingRuntime);
  assert.equal(resMissing.available, false, `missing ${runtime} must fail`);
  assert.equal(resMissing.reason, 'runtime_unavailable');
  assert.deepEqual(resMissing.missingRuntimes, [runtime]);

  const unavailableRuntime = makeCapableAgent();
  unavailableRuntime.capabilities.orchestration[runtime] = { ...readyRuntime, available: false };
  const resUnavail = tpl.collaborationTemplateCapability(unavailableRuntime);
  assert.equal(resUnavail.available, false, `${runtime}.available=false must fail`);
  assert.equal(resUnavail.reason, 'runtime_unavailable');
  assert.deepEqual(resUnavail.missingRuntimes, [runtime]);

  const noApproval = makeCapableAgent();
  noApproval.capabilities.orchestration[runtime] = { ...readyRuntime, browserApproval: false };
  const resNoApproval = tpl.collaborationTemplateCapability(noApproval);
  assert.equal(resNoApproval.available, false, `${runtime}.browserApproval=false must fail`);
  assert.equal(resNoApproval.reason, 'browser_approval_missing');
  assert.deepEqual(resNoApproval.missingRuntimes, [runtime]);

  for (const badMode of ['auto-execute', 'strict-workspace', '', undefined]) {
    const wrongMode = makeCapableAgent();
    wrongMode.capabilities.orchestration[runtime] = { ...readyRuntime, approvalMode: badMode };
    const resMode = tpl.collaborationTemplateCapability(wrongMode);
    assert.equal(resMode.available, false, `${runtime}.approvalMode=${String(badMode)} must fail`);
    assert.equal(resMode.reason, 'approval_mode_mismatch');
    assert.deepEqual(resMode.missingRuntimes, [runtime]);
  }
}

// Passive runtimeDiscovery.detected MUST NEVER enable the template
const discoveryOnlyAgent = {
  id: 'agent-discovery',
  online: true,
  capabilities: {
    durableTaskGraph: true,
    collaborationTemplates: [TEMPLATE],
    runtimeDiscovery: { version: 1, detected: ['codex', 'claude', 'antigravity'] },
    orchestration: {
      codex: { ...readyRuntime },
      claude: { ...readyRuntime },
    },
  },
};
assert.equal(tpl.collaborationTemplateCapability(discoveryOnlyAgent).available, false);
assert.deepEqual(tpl.collaborationTemplateCapability(discoveryOnlyAgent).missingRuntimes, ['antigravity']);

// Run degradation detection
assert.equal(tpl.collaborationTemplateRunDegradation({ template: '' }, { online: false }).degraded, false);
assert.equal(tpl.collaborationTemplateRunDegradation({ template: TEMPLATE }, makeCapableAgent()).degraded, false);
assert.equal(tpl.collaborationTemplateRunDegradation({ template: TEMPLATE }, makeCapableAgent({ online: false })).reason, 'offline');
assert.equal(tpl.collaborationTemplateRunDegradation({ template: TEMPLATE }, makeCapableAgent({ online: false })).degraded, true);
assert.equal(tpl.collaborationTemplateRunDegradation({ template: TEMPLATE }, discoveryOnlyAgent).reason, 'capability_unavailable');
assert.equal(tpl.collaborationTemplateRunDegradation({ template: TEMPLATE }, discoveryOnlyAgent).degraded, true);

// 2. Fixed participants definition
const participants = tpl.collaborationTemplateParticipants(TEMPLATE);
assert.deepEqual(participants, [
  { slot: 'claude', runtime: 'claude', role: 'candidate-a-integrator', configurableOnCreate: true, fixedNative: false },
  { slot: 'codex', runtime: 'codex', role: 'candidate-b', configurableOnCreate: true, fixedNative: false },
  { slot: 'antigravity', runtime: 'antigravity', role: 'independent-reviewer', configurableOnCreate: false, fixedNative: true },
]);
assert.deepEqual(tpl.collaborationTemplateParticipants(''), []);

// 3. Create payloads: standard dual-runtime omits template; template create locks policy & strips antigravity profiles
const standardCreate = tpl.buildOrchestrationSubmitBody({
  activeRun: null,
  template: '',
  agentId: 'agent-1',
  mode: 'debate',
  workerPair: 'codex-codex',
  firstCli: 'codex',
  profile: 'formal-proof',
  verificationMode: 'agent',
  nativeContextCompaction: 'after-turn',
  prompt: 'Standard task',
  title: 'Standard task',
  cwd: '/repo',
  dynamicExecution: true,
  maxTurns: 2,
  files: [],
  workerProfilesTouched: true,
  workerProfilePresetIds: { 'codex-a': 'p1', 'codex-b': 'p2' },
  workerProfileEfforts: { 'codex-a': 'high' },
  workerProfileModels: { 'codex-b': 'gpt-5.4' },
});
assert.equal(standardCreate.endpoint, '/api/orchestrations');
assert.equal('template' in standardCreate.body, false, 'standard create must omit template');
assert.equal(standardCreate.body.mode, 'debate');
assert.equal(standardCreate.body.workerPair, 'codex-codex');
assert.equal(standardCreate.body.executionMode, 'dynamic');
assert.deepEqual(standardCreate.body.workerProfilePresetIds, { 'codex-a': 'p1', 'codex-b': 'p2' });
assert.deepEqual(standardCreate.body.workerProfileModels, { 'codex-b': 'gpt-5.4' });

const templateCreate = tpl.buildOrchestrationSubmitBody({
  activeRun: null,
  template: TEMPLATE,
  agentId: 'agent-1',
  mode: 'debate', // must be forced to collaboration
  workerPair: 'codex-codex', // must be forced to claude-codex
  firstCli: 'codex', // must be forced to claude
  profile: 'formal-proof', // must be forced to default
  verificationMode: 'agent',
  nativeContextCompaction: 'off',
  prompt: 'Build and independently review',
  title: 'Build and independently review',
  cwd: '/repo/project',
  dynamicExecution: true, // must be forced to bounded
  maxTurns: 3,
  files: [{ name: 'spec.md', mimeType: 'text/markdown', size: 12, data: 'YWJj' }],
  workerProfilesTouched: true,
  workerProfilePresetIds: { claude: 'preset-c', codex: '__official__', antigravity: 'must-be-dropped' },
  workerProfileEfforts: { claude: 'high', codex: 'medium', antigravity: 'high' },
  workerProfileModels: { codex: 'gpt-5.4', claude: 'ignored', antigravity: 'must-be-dropped' },
});
assert.equal(templateCreate.endpoint, '/api/orchestrations');
assert.equal(templateCreate.body.template, TEMPLATE);
assert.equal(templateCreate.body.mode, 'collaboration');
assert.equal(templateCreate.body.profile, 'default');
assert.equal(templateCreate.body.workerPair, 'claude-codex');
assert.equal(templateCreate.body.firstCli, 'claude');
assert.equal(templateCreate.body.executionMode, 'bounded');
assert.equal(templateCreate.body.maxTurns, 3);
assert.equal(templateCreate.body.verificationMode, 'agent');
assert.equal(templateCreate.body.cwd, '/repo/project');
assert.deepEqual(templateCreate.body.workerProfilePresetIds, { claude: 'preset-c', codex: '__official__' });
assert.deepEqual(templateCreate.body.workerProfileEfforts, { claude: 'high', codex: 'medium' });
assert.deepEqual(templateCreate.body.workerProfileModels, { codex: 'gpt-5.4' });
assert.equal('antigravity' in templateCreate.body.workerProfilePresetIds, false);
assert.equal('antigravity' in templateCreate.body.workerProfileEfforts, false);
assert.equal('antigravity' in templateCreate.body.workerProfileModels, false);

// 4. Follow-up payloads: retains runID & template, omits cwd and workerProfile*
const templateFollowUp = tpl.buildOrchestrationSubmitBody({
  activeRun: { id: 'run-tpl-42', agentId: 'agent-orig', template: TEMPLATE, maxTurns: 4 },
  template: TEMPLATE,
  agentId: 'agent-different', // must use activeRun.agentId
  mode: 'debate',
  workerPair: 'codex-codex',
  firstCli: 'codex',
  profile: 'formal-proof',
  verificationMode: 'agent',
  nativeContextCompaction: 'after-turn',
  prompt: 'Follow up with review feedback',
  title: 'Follow up with review feedback',
  cwd: '/repo/different-dir', // MUST BE OMITTED
  dynamicExecution: true,
  maxTurns: 4,
  files: [],
  workerProfilesTouched: true,
  workerProfilePresetIds: { claude: 'preset-c', codex: 'preset-x' },
  workerProfileEfforts: { claude: 'high' },
  workerProfileModels: { codex: 'gpt-5.4' },
});
assert.equal(templateFollowUp.endpoint, '/api/orchestrations/run-tpl-42/prompts');
assert.equal(templateFollowUp.body.template, TEMPLATE);
assert.equal(templateFollowUp.body.agentId, 'agent-orig');
assert.equal(templateFollowUp.body.mode, 'collaboration');
assert.equal(templateFollowUp.body.workerPair, 'claude-codex');
assert.equal(templateFollowUp.body.firstCli, 'claude');
assert.equal(templateFollowUp.body.profile, 'default');
assert.equal(templateFollowUp.body.verificationMode, 'agent');
assert.equal(templateFollowUp.body.executionMode, 'bounded');
assert.equal(templateFollowUp.body.maxTurns, 4);
assert.equal(templateFollowUp.body.nativeUserInputClientVersion, 3);
assert.equal('cwd' in templateFollowUp.body, false, 'template follow-up must omit cwd');
assert.equal('workerProfilePresetIds' in templateFollowUp.body, false, 'template follow-up must omit workerProfilePresetIds');
assert.equal('workerProfileEfforts' in templateFollowUp.body, false, 'template follow-up must omit workerProfileEfforts');
assert.equal('workerProfileModels' in templateFollowUp.body, false, 'template follow-up must omit workerProfileModels');

// Legacy follow-up never upgrades to a template even if a stale template string is passed
const legacyFollowUp = tpl.buildOrchestrationSubmitBody({
  activeRun: { id: 'run-legacy-1', agentId: 'agent-1', template: '', maxTurns: 2 },
  template: TEMPLATE,
  agentId: 'agent-1',
  mode: 'collaboration',
  workerPair: 'claude-codex',
  firstCli: 'claude',
  profile: 'default',
  verificationMode: 'agent',
  nativeContextCompaction: 'off',
  prompt: 'Continue legacy run',
  title: 'Continue legacy run',
  cwd: '/repo',
  dynamicExecution: false,
  maxTurns: 2,
  files: [],
  workerProfilesTouched: false,
});
assert.equal(legacyFollowUp.endpoint, '/api/orchestrations/run-legacy-1/prompts');
assert.equal('template' in legacyFollowUp.body, false, 'legacy follow-up must never attach a template');
assert.equal('workerProfilePresetIds' in legacyFollowUp.body, false, 'untouched legacy follow-up omits profile overrides');

// 5. Task runtime resolution & zero nativeBinding leakage
assert.equal(tpl.collaborationTaskRuntime({ name: 'review', role: 'reviewer' }, TEMPLATE), 'antigravity');
assert.equal(tpl.collaborationTaskRuntime({ name: 'review', workerSlot: 'antigravity' }, ''), 'antigravity');
assert.equal(tpl.collaborationTaskRuntime({ name: 'verify', workerSlot: 'verifier:antigravity' }, ''), 'antigravity');
assert.equal(tpl.collaborationTaskRuntime({ name: 'review', runtime: 'antigravity' }, ''), 'antigravity');
assert.equal(tpl.collaborationTaskRuntime({ name: 'candidate-a', workerSlot: 'claude' }, TEMPLATE), 'claude');
assert.equal(tpl.collaborationTaskRuntime({ name: 'candidate-b', workerSlot: 'codex' }, TEMPLATE), 'codex');
assert.equal(tpl.collaborationTaskRuntime({ name: 'candidate-b', workerSlot: 'codex-b' }, ''), 'codex');
assert.equal(tpl.collaborationTaskRuntime({ name: 'review', workerSlot: 'claude' }, ''), 'claude');

const rawTaskWithPrivateReceipt = {
  id: 'task-review',
  graphId: 'graph-1',
  name: 'review',
  role: 'reviewer',
  status: 'running',
  position: 4,
  dependencies: ['task-integrate'],
  createdAt: 1,
  updatedAt: 2,
  nativeBinding: { runtime: 'antigravity', slot: 'antigravity', sessionId: 'secret-acp-session', cwd: '/private/path' },
};
const projected = tpl.projectOrchestrationProgressTask(rawTaskWithPrivateReceipt, TEMPLATE);
assert.equal(projected.workerSlot, 'antigravity');
assert.equal(projected.runtime, 'antigravity');
assert.equal('nativeBinding' in projected, false, 'projected task must never expose private nativeBinding');
assert.equal(JSON.stringify(projected).includes('secret-acp-session'), false);

// 6. ExecutionConfigurationCard renders fixed 3 slots including antigravity without exposing nativeBinding
const { ExecutionConfigurationCard } = loadTSXCommonJS('./src/app/components/ExecutionConfigurationCard.tsx', {
  '../lib/i18n': i18n,
  '../lib/collaborationTemplate': tpl,
});
const configHtml = renderToStaticMarkup(React.createElement(ExecutionConfigurationCard, {
  run: {
    id: 'run-tpl-1',
    agentId: 'agent-1',
    title: '3-Runtime Run',
    mode: 'collaboration',
    workerPair: 'claude-codex',
    firstCli: 'claude',
    profile: 'default',
    template: TEMPLATE,
    prompt: 'Review',
    cwd: '/workspace/app',
    maxTurns: 2,
    status: 'completed',
    createdAt: 1,
    updatedAt: 2,
  },
  configuration: {
    template: TEMPLATE,
    workerPair: 'claude-codex',
    firstCli: 'claude',
    profile: 'default',
    cwd: '/workspace/app',
    workers: {
      claude: { cli: 'claude', name: 'Claude Preset', model: 'claude-sonnet-4-5', reasoningEffort: 'high' },
      codex: { cli: 'codex', officialLogin: true, model: 'gpt-5.4', reasoningEffort: 'medium' },
      antigravity: { cli: 'antigravity', nativeDefault: true },
    },
  },
  language: 'en',
}));
assert.match(configHtml, /data-run-template="codex-claude-antigravity-v1"/);
assert.match(configHtml, /data-worker-slot="claude"/);
assert.match(configHtml, /data-worker-slot="codex"/);
assert.match(configHtml, /data-worker-slot="antigravity"/);
assert.match(configHtml, /Native Antigravity ACP \(fixed\)/);
assert.doesNotMatch(configHtml, /nativeBinding/);

// 7. Source-level guard: UI files must never render nativeBinding and must expose required workspace hooks
const uiFiles = [
  './src/app/components/ExecutionConfigurationCard.tsx',
  './src/app/components/OrchestrationComponents.tsx',
  './src/app/components/OrchestrationProgressMap.tsx',
  './src/app/pages/OrchestrationWorkspace.tsx',
  './src/app/pages/PublicSharePage.tsx',
];
for (const filePath of uiFiles) {
  const src = readFileSync(new URL(filePath, import.meta.url), 'utf8');
  assert.doesNotMatch(src, /nativeBinding/, `${filePath} must never expose private nativeBinding`);
}
const workspaceSrc = readFileSync(new URL('./src/app/pages/OrchestrationWorkspace.tsx', import.meta.url), 'utf8');
assert.match(workspaceSrc, /data-testid="collaboration-template-selector"/);
assert.match(workspaceSrc, /data-testid="template-degraded-banner"/);
assert.match(workspaceSrc, /data-run-template=/);
assert.match(workspaceSrc, /compactDesktopQuery/);
assert.match(workspaceSrc, /shortMobileQuery/);

console.log('Collaboration template: all capability gates, discovery rejection, create/follow-up payloads, task runtime resolution, config card, and nativeBinding isolation passed.');
