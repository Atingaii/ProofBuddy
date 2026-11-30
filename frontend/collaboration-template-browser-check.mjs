import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Deterministic browser fixture verification for the 3-runtime collaboration template
// (`codex-claude-antigravity-v1`), Antigravity review/stats charts, R8 continuity,
// degradation guards, and responsive desktop/mobile canvases.
// Every HTTP API and WebSocket frame is intercepted locally; zero real model calls.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultStaticRoot = path.resolve(__dirname, '../internal/web/static');
const screenshotDir = process.env.COLLABORATION_TEMPLATE_SCREENSHOT_DIR || '';
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

const TEMPLATE_ID = 'codex-claude-antigravity-v1';
const SECRET_NATIVE_BINDING = 'SECRET_NATIVE_BINDING_ACP_777';

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

async function startStaticServer(rootDir) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let reqPath = decodeURIComponent(reqUrl.pathname);
    if (reqPath === '/') reqPath = '/index.html';
    const candidate = path.normalize(path.join(rootDir, reqPath));
    let target = candidate;
    if (!candidate.startsWith(rootDir) || !fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
      if (reqPath.startsWith('/assets/')) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      target = path.join(rootDir, 'index.html');
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': mimeTypes[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(target).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}` };
}

const waitUntil = async (predicate, message = 'fixture did not converge', timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const readyCap = () => ({ available: true, browserApproval: true, approvalMode: 'review-required' });

function makeAgent(id, name, overrides = {}) {
  const baseCaps = {
    approvalPolicy: 'never',
    sandbox: 'danger-full-access',
    durableTaskGraph: true,
    orchestrationLiveInput: 1,
    collaborationTemplates: [TEMPLATE_ID],
    orchestration: {
      codex: readyCap(),
      claude: readyCap(),
      antigravity: readyCap(),
    },
    nativeUserInput: {
      codex: { available: true, version: 3 },
      claude: { available: true, version: 3 },
    },
    configSwitcher: {
      version: 3,
      clis: ['claude', 'codex'],
      keyId: 'fixture-key',
      publicKey: 'fixture-pub',
    },
  };
  return {
    id,
    name,
    hostname: `${id}.local`,
    machineId: `machine-${id}`,
    online: true,
    lastSeenAt: 1700000100,
    connectedAt: 1700000000,
    version: 'v0.9.9-fixture',
    workingDirs: ['/workspace/proofbridge', '/workspace/secondary'],
    capabilities: { ...baseCaps, ...(overrides.capabilities || {}) },
    ...overrides,
    ...(overrides.capabilities ? { capabilities: { ...baseCaps, ...overrides.capabilities } } : {}),
  };
}

let ownedServer = null;
let baseURL = process.env.COLLABORATION_TEMPLATE_TEST_URL || process.env.BASE_URL || '';
if (!baseURL) {
  ownedServer = await startStaticServer(defaultStaticRoot);
  baseURL = ownedServer.url;
}
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'fixture test requires a local origin');

const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
});

const pageErrors = [];
const consoleErrors = [];

const attachErrorListeners = (page) => {
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
};

const assertZeroNativeBindingLeak = async (page, label) => {
  const leak = await page.evaluate((secret) => {
    const html = document.documentElement?.innerHTML || '';
    const text = document.body?.innerText || '';
    return html.includes('nativeBinding') || text.includes('nativeBinding') || html.includes(secret) || text.includes(secret);
  }, SECRET_NATIVE_BINDING);
  assert.equal(leak, false, `${label}: private nativeBinding must never appear in DOM or text`);
};

const assertNoHorizontalOverflow = async (page, label) => {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label}: horizontal overflow detected (${metrics.scrollWidth} > ${metrics.clientWidth})`,
  );
};

// Shared mutable fixture state
let capableAgentMode = 'capable'; // 'capable' | 'degraded' | 'offline'

function currentAgents() {
  const capable = makeAgent('agent-capable', 'Lab Workstation (3-Runtime)', {
    online: capableAgentMode !== 'offline',
    capabilities: capableAgentMode === 'degraded'
      ? {
          durableTaskGraph: true,
          collaborationTemplates: [TEMPLATE_ID],
          orchestration: {
            codex: readyCap(),
            claude: readyCap(),
            antigravity: { available: true, browserApproval: false, approvalMode: 'review-required' },
          },
        }
      : {},
  });
  return [
    capable,
    makeAgent('agent-no-graph', 'No Durable Graph', {
      capabilities: { durableTaskGraph: false },
    }),
    makeAgent('agent-no-template', 'No Template Advertised', {
      capabilities: { collaborationTemplates: [] },
    }),
    makeAgent('agent-codex-no-browser', 'Codex Missing Browser Approval', {
      capabilities: {
        orchestration: {
          codex: { available: true, browserApproval: false, approvalMode: 'review-required' },
          claude: readyCap(),
          antigravity: readyCap(),
        },
      },
    }),
    makeAgent('agent-claude-wrong-mode', 'Claude Auto Mode', {
      capabilities: {
        orchestration: {
          codex: readyCap(),
          claude: { available: true, browserApproval: true, approvalMode: 'auto' },
          antigravity: readyCap(),
        },
      },
    }),
    makeAgent('agent-ag-unavailable', 'Antigravity Unavailable', {
      capabilities: {
        orchestration: {
          codex: readyCap(),
          claude: readyCap(),
          antigravity: { available: false, browserApproval: true, approvalMode: 'review-required' },
        },
      },
    }),
    makeAgent('agent-discovery-only', 'Antigravity Passive Discovery Only', {
      capabilities: {
        orchestration: {
          codex: readyCap(),
          claude: readyCap(),
        },
        runtimeDiscovery: {
          version: 1,
          detected: ['codex', 'claude', 'antigravity'],
        },
      },
    }),
  ];
}

const presets = [
  { id: 'preset-claude-1', cli: 'claude', name: 'Claude Sonnet Preset', model: 'claude-sonnet-4-5', reasoningLevels: ['medium', 'high'], reasoningDefault: 'medium' },
  { id: 'preset-codex-1', cli: 'codex', name: 'Codex Primary Preset', model: 'gpt-5.4', reasoningLevels: ['medium', 'high'], reasoningDefault: 'high' },
];

const runs = [
  {
    id: 'template-run-1',
    agentId: 'agent-capable',
    title: '3-Runtime Template Review Run',
    prompt: 'Implement feature and verify independently with Antigravity',
    template: TEMPLATE_ID,
    mode: 'collaboration',
    workerPair: 'claude-codex',
    firstCli: 'claude',
    profile: 'default',
    verificationMode: 'agent',
    executionMode: 'bounded',
    cwd: '/workspace/proofbridge',
    maxTurns: 2,
    status: 'completed',
    createdAt: 1700000100,
    updatedAt: 1700000200,
  },
  {
    id: 'legacy-dual-run',
    agentId: 'agent-capable',
    title: 'Legacy Dual-Runtime Run',
    prompt: 'Legacy dual worker task',
    mode: 'collaboration',
    workerPair: 'claude-codex',
    firstCli: 'claude',
    profile: 'default',
    verificationMode: 'agent',
    executionMode: 'bounded',
    cwd: '/workspace/proofbridge',
    maxTurns: 2,
    status: 'completed',
    createdAt: 1700000050,
    updatedAt: 1700000090,
  },
];

const runConfigs = {
  'template-run-1': {
    schemaVersion: 2,
    template: TEMPLATE_ID,
    mode: 'collaboration',
    workerPair: 'claude-codex',
    firstCli: 'claude',
    profile: 'default',
    verificationMode: 'agent',
    cwd: '/workspace/proofbridge',
    maxTurns: 2,
    workers: {
      claude: { cli: 'claude', presetId: 'preset-claude-1', name: 'Claude Sonnet Preset', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' },
      codex: { cli: 'codex', presetId: 'preset-codex-1', name: 'Codex Primary Preset', model: 'gpt-5.4', reasoningEffort: 'high' },
      antigravity: { cli: 'antigravity', nativeDefault: true },
    },
  },
  'legacy-dual-run': {
    schemaVersion: 2,
    mode: 'collaboration',
    workerPair: 'claude-codex',
    firstCli: 'claude',
    profile: 'default',
    verificationMode: 'agent',
    cwd: '/workspace/proofbridge',
    maxTurns: 2,
    workers: {
      claude: { cli: 'claude', nativeDefault: true },
      codex: { cli: 'codex', nativeDefault: true },
    },
  },
};

const eventsByRun = {
  'template-run-1': [
    {
      id: 'ev-1',
      runId: 'template-run-1',
      seq: 1,
      kind: 'user.message',
      role: 'user',
      content: 'Implement feature and verify independently with Antigravity',
      createdAt: 1700000101,
    },
    {
      id: 'ev-2a',
      runId: 'template-run-1',
      seq: 2,
      kind: 'turn.start',
      source: 'cli',
      cli: 'claude',
      workerSlot: 'claude',
      turnId: 'turn-claude-1',
      role: 'agent',
      turnStartData: { cli: 'claude', workerSlot: 'claude', model: 'claude-sonnet-4-5', round: 1, maxRounds: 2 },
      createdAt: 1700000105,
    },
    {
      id: 'ev-2',
      runId: 'template-run-1',
      seq: 3,
      kind: 'turn.delta',
      source: 'cli',
      cli: 'claude',
      workerSlot: 'claude',
      turnId: 'turn-claude-1',
      role: 'agent',
      content: 'Claude candidate A implemented the state transition and unit assertions.',
      createdAt: 1700000110,
    },
    {
      id: 'ev-2b',
      runId: 'template-run-1',
      seq: 4,
      kind: 'turn.end',
      source: 'cli',
      cli: 'claude',
      workerSlot: 'claude',
      turnId: 'turn-claude-1',
      role: 'agent',
      turnEndData: { startedAt: 1700000105, completedAt: 1700000112, durationMs: 7000 },
      createdAt: 1700000112,
    },
    {
      id: 'ev-3a',
      runId: 'template-run-1',
      seq: 5,
      kind: 'turn.start',
      source: 'cli',
      cli: 'codex',
      workerSlot: 'codex',
      turnId: 'turn-codex-1',
      role: 'agent',
      turnStartData: { cli: 'codex', workerSlot: 'codex', model: 'gpt-5.4', round: 1, maxRounds: 2 },
      createdAt: 1700000115,
    },
    {
      id: 'ev-3',
      runId: 'template-run-1',
      seq: 6,
      kind: 'turn.delta',
      source: 'cli',
      cli: 'codex',
      workerSlot: 'codex',
      turnId: 'turn-codex-1',
      role: 'agent',
      content: 'Codex candidate B tightened validation and integrated workspace patches.',
      createdAt: 1700000120,
    },
    {
      id: 'ev-3b',
      runId: 'template-run-1',
      seq: 7,
      kind: 'turn.end',
      source: 'cli',
      cli: 'codex',
      workerSlot: 'codex',
      turnId: 'turn-codex-1',
      role: 'agent',
      turnEndData: { startedAt: 1700000115, completedAt: 1700000122, durationMs: 7000 },
      createdAt: 1700000122,
    },
    {
      id: 'ev-4a',
      runId: 'template-run-1',
      seq: 8,
      kind: 'turn.start',
      source: 'cli',
      cli: 'antigravity',
      workerSlot: 'antigravity',
      turnId: 'turn-ag-review-1',
      role: 'reviewer',
      turnStartData: { cli: 'antigravity', workerSlot: 'antigravity', round: 1, maxRounds: 2 },
      task: {
        graphId: 'graph-3rt-1',
        taskId: 'task-review',
        attemptId: 'att-review-1',
        name: 'review',
        role: 'reviewer',
        workerSlot: 'antigravity',
        runtime: 'antigravity',
        round: 1,
        maxRounds: 2,
      },
      createdAt: 1700000125,
    },
    {
      id: 'ev-4',
      runId: 'template-run-1',
      seq: 9,
      kind: 'turn.delta',
      source: 'cli',
      cli: 'antigravity',
      workerSlot: 'antigravity',
      turnId: 'turn-ag-review-1',
      role: 'reviewer',
      content: 'Antigravity independent review verdict: verified acceptance tests and found zero regressions.',
      task: {
        graphId: 'graph-3rt-1',
        taskId: 'task-review',
        attemptId: 'att-review-1',
        name: 'review',
        role: 'reviewer',
        workerSlot: 'antigravity',
        runtime: 'antigravity',
        round: 1,
        maxRounds: 2,
      },
      data: {
        nativeBinding: { runtime: 'antigravity', slot: 'antigravity', sessionId: SECRET_NATIVE_BINDING },
      },
      createdAt: 1700000130,
    },
    {
      id: 'ev-4b',
      runId: 'template-run-1',
      seq: 10,
      kind: 'turn.end',
      source: 'cli',
      cli: 'antigravity',
      workerSlot: 'antigravity',
      turnId: 'turn-ag-review-1',
      role: 'reviewer',
      turnEndData: { startedAt: 1700000125, completedAt: 1700000134, durationMs: 9000 },
      task: {
        graphId: 'graph-3rt-1',
        taskId: 'task-review',
        attemptId: 'att-review-1',
        name: 'review',
        role: 'reviewer',
        workerSlot: 'antigravity',
        runtime: 'antigravity',
        round: 1,
        maxRounds: 2,
      },
      createdAt: 1700000134,
    },
    {
      id: 'ev-5',
      runId: 'template-run-1',
      seq: 11,
      kind: 'run.conclusion',
      role: 'system',
      content: 'Accepted by independent Antigravity ACP reviewer.',
      runConclusion: {
        outcome: 'completed',
        verificationStatus: 'pass',
        summary: 'Accepted by independent Antigravity ACP reviewer.',
      },
      createdAt: 1700000140,
    },
  ],
  'legacy-dual-run': [
    {
      id: 'ev-leg-1',
      runId: 'legacy-dual-run',
      seq: 1,
      kind: 'user.message',
      role: 'user',
      content: 'Legacy dual worker task',
      createdAt: 1700000051,
    },
    {
      id: 'ev-leg-2',
      runId: 'legacy-dual-run',
      seq: 2,
      kind: 'turn.delta',
      source: 'cli',
      cli: 'codex',
      workerSlot: 'codex',
      turnId: 'turn-leg-1',
      role: 'agent',
      content: 'Legacy dual-runtime run output.',
      createdAt: 1700000060,
    },
  ],
};

function progressForRun(runId) {
  if (runId !== 'template-run-1') {
    return { graph: null, planItems: [], plan: null, tasks: [] };
  }
  const graph = {
    id: 'graph-3rt-1',
    runId,
    generation: 1,
    round: 1,
    maxRounds: 2,
    status: 'completed',
    parallelLimit: 1,
    payloadDigest: 'digest-1',
    createdAt: 1700000101,
    updatedAt: 1700000140,
    tasks: [
      { id: 'task-cand-a', name: 'candidate-a', role: 'worker', workerSlot: 'claude', runtime: 'claude', status: 'succeeded', position: 1, dependencies: [], createdAt: 1700000101, updatedAt: 1700000110 },
      { id: 'task-cand-b', name: 'candidate-b', role: 'worker', workerSlot: 'codex', runtime: 'codex', status: 'succeeded', position: 2, dependencies: ['task-cand-a'], createdAt: 1700000110, updatedAt: 1700000120 },
      { id: 'task-integrate', name: 'integrate', role: 'integrator', workerSlot: 'claude', runtime: 'claude', status: 'succeeded', position: 3, dependencies: ['task-cand-a', 'task-cand-b'], createdAt: 1700000120, updatedAt: 1700000125 },
      {
        id: 'task-review',
        name: 'review',
        role: 'reviewer',
        workerSlot: 'antigravity',
        runtime: 'antigravity',
        status: 'succeeded',
        position: 4,
        dependencies: ['task-integrate'],
        nativeBinding: { runtime: 'antigravity', slot: 'antigravity', sessionId: SECRET_NATIVE_BINDING },
        createdAt: 1700000125,
        updatedAt: 1700000140,
      },
    ],
  };
  const planItems = [
    { id: 'P1', title: 'Implement & integrate workspace patch', status: 'completed', kind: 'implementation', priority: 1, dependsOn: [] },
    { id: 'P2', title: 'Independent Antigravity ACP verification', status: 'completed', kind: 'verification', priority: 2, dependsOn: ['P1'] },
  ];
  const plan = { items: planItems, total: 2, completed: 2, percent: 100, currentFocus: 'P2' };
  return {
    graph,
    planItems,
    plan,
    tasks: [{ taskNumber: 1, prompt: 'Implement feature and verify independently with Antigravity', graphs: [graph], graph, planItems, plan, status: 'completed', createdAt: 1700000101, updatedAt: 1700000140, finishedAt: 1700000140 }],
  };
}

const statsByRun = {
  'template-run-1': {
    runId: 'template-run-1',
    startedAt: 1700000101,
    finishedAt: 1700000140,
    runtimeSeconds: 39,
    inputTokens: 5800,
    outputTokens: 1320,
    cacheReadTokens: 1200,
    cacheWriteTokens: 0,
    cacheTokens: 1200,
    reasoningTokens: 260,
    totalTokens: 8320,
    callCount: 3,
    native: true,
    estimated: true,
    costKnown: false,
    costSource: 'mixed',
    estimatedCostUsd: 0.073,
    accountingSource: 'local-cli-ledger',
    accountingStatus: 'partial',
    byCli: [
      { cli: 'claude', model: 'claude-sonnet-4-5', inputTokens: 2200, outputTokens: 500, cacheReadTokens: 800, cacheWriteTokens: 0, estimatedCostUsd: 0.042, estimated: false, native: true, costKnown: true, costSource: 'models.dev', callCount: 1 },
      { cli: 'codex', model: 'gpt-5.4', inputTokens: 1800, outputTokens: 400, cacheReadTokens: 400, cacheWriteTokens: 0, reasoningTokens: 120, estimatedCostUsd: 0.031, estimated: false, native: true, costKnown: true, costSource: 'models.dev', callCount: 1 },
      { cli: 'antigravity', model: '', inputTokens: 1800, outputTokens: 420, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 140, estimatedCostUsd: 0, estimated: true, native: true, costKnown: false, costSource: 'unavailable', callCount: 1 },
    ],
    byWorker: [
      { workerSlot: 'claude', cli: 'claude', model: 'claude-sonnet-4-5', inputTokens: 2200, outputTokens: 500, cacheReadTokens: 800, cacheWriteTokens: 0, estimatedCostUsd: 0.042, estimated: false, native: true, costKnown: true, costSource: 'models.dev', callCount: 1 },
      { workerSlot: 'codex', cli: 'codex', model: 'gpt-5.4', inputTokens: 1800, outputTokens: 400, cacheReadTokens: 400, cacheWriteTokens: 0, reasoningTokens: 120, estimatedCostUsd: 0.031, estimated: false, native: true, costKnown: true, costSource: 'models.dev', callCount: 1 },
      { workerSlot: 'antigravity', cli: 'antigravity', model: '', inputTokens: 1800, outputTokens: 420, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 140, estimatedCostUsd: 0, estimated: true, native: true, costKnown: false, costSource: 'unavailable', callCount: 1 },
    ],
    rounds: [
      {
        round: 1,
        inputTokens: 5800,
        outputTokens: 1320,
        cacheTokens: 1200,
        totalTokens: 8320,
        estimatedCostUsd: 0.073,
        callCount: 3,
        byWorker: [
          { workerSlot: 'claude', cli: 'claude', model: 'claude-sonnet-4-5', inputTokens: 2200, outputTokens: 500, cacheReadTokens: 800, cacheWriteTokens: 0, estimatedCostUsd: 0.042, estimated: false, native: true, costKnown: true, costSource: 'models.dev', callCount: 1 },
          { workerSlot: 'codex', cli: 'codex', model: 'gpt-5.4', inputTokens: 1800, outputTokens: 400, cacheReadTokens: 400, cacheWriteTokens: 0, reasoningTokens: 120, estimatedCostUsd: 0.031, estimated: false, native: true, costKnown: true, costSource: 'models.dev', callCount: 1 },
          { workerSlot: 'antigravity', cli: 'antigravity', model: '', inputTokens: 1800, outputTokens: 420, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 140, estimatedCostUsd: 0, estimated: true, native: true, costKnown: false, costSource: 'unavailable', callCount: 1 },
        ],
      },
    ],
    tasks: [],
  },
  'template-run-zero': {
    runId: 'template-run-zero',
    startedAt: 1700000300,
    finishedAt: 1700000310,
    runtimeSeconds: 10,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheTokens: 0,
    totalTokens: 0,
    callCount: 1,
    native: true,
    estimated: false,
    costKnown: false,
    costSource: 'unavailable',
    estimatedCostUsd: 0,
    accountingSource: 'local-cli-ledger',
    accountingStatus: 'complete',
    byCli: [
      { cli: 'antigravity', model: '', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0, estimated: false, native: true, costKnown: false, costSource: 'unavailable', callCount: 1 },
    ],
    byWorker: [
      { workerSlot: 'antigravity', cli: 'antigravity', model: '', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0, estimated: false, native: true, costKnown: false, costSource: 'unavailable', callCount: 1 },
    ],
    rounds: [
      {
        round: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        callCount: 1,
        byWorker: [
          { workerSlot: 'antigravity', cli: 'antigravity', model: '', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0, estimated: false, native: true, costKnown: false, costSource: 'unavailable', callCount: 1 },
        ],
      },
    ],
    tasks: [],
  },
  'template-run-unreported': {
    runId: 'template-run-unreported',
    startedAt: 1700000400,
    finishedAt: 1700000412,
    runtimeSeconds: 12,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheTokens: 0,
    totalTokens: 0,
    callCount: 0,
    native: false,
    estimated: false,
    costKnown: false,
    costSource: 'unavailable',
    estimatedCostUsd: 0,
    byCli: [
      { cli: 'antigravity', model: '', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0, estimated: false, native: false, costKnown: false, costSource: 'unavailable', callCount: 0 },
    ],
    byWorker: [
      { workerSlot: 'antigravity', cli: 'antigravity', model: '', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0, estimated: false, native: false, costKnown: false, costSource: 'unavailable', callCount: 0 },
    ],
    rounds: [
      {
        round: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        callCount: 0,
        byWorker: [
          { workerSlot: 'antigravity', cli: 'antigravity', model: '', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0, estimated: false, native: false, costKnown: false, costSource: 'unavailable', callCount: 0 },
        ],
      },
    ],
    tasks: [],
  },
};

const postCreates = [];
const postFollowUps = [];
const wsSockets = new Map();
const wsFrames = [];

async function attachRoutes(page) {
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();

    if (pathname === '/api/me') {
      return route.fulfill({ json: { nativeUserInputProtocolVersion: 3, user: { id: 'verifier-u1', username: 'verifier', isAdmin: false, features: ['orchestration-plan-workspace', 'native-user-input'] } } });
    }
    if (pathname === '/api/agents') {
      return route.fulfill({ json: { agents: currentAgents() } });
    }
    if (pathname.endsWith('/cli-config/presets')) {
      return route.fulfill({ json: { presets } });
    }
    if (pathname === '/api/orchestrations' && method === 'GET') {
      return route.fulfill({ json: { runs, hasMore: false, nextCursor: '' } });
    }
    if (pathname === '/api/orchestrations' && method === 'POST') {
      const body = req.postDataJSON();
      postCreates.push(body);
      const id = `created-run-${postCreates.length}`;
      const created = {
        id,
        agentId: body.agentId,
        title: body.title || body.prompt.slice(0, 40),
        prompt: body.prompt,
        ...(body.template ? { template: body.template } : {}),
        mode: body.mode || 'collaboration',
        workerPair: body.workerPair || 'claude-codex',
        firstCli: body.firstCli || 'claude',
        profile: body.profile || 'default',
        verificationMode: body.verificationMode || 'agent',
        executionMode: body.executionMode || 'bounded',
        cwd: body.cwd || '/workspace/proofbridge',
        maxTurns: body.maxTurns || 2,
        status: 'completed',
        createdAt: 1700000500 + postCreates.length,
        updatedAt: 1700000500 + postCreates.length,
      };
      runs.unshift(created);
      eventsByRun[id] = [
        { id: `${id}-u1`, runId: id, seq: 1, kind: 'user.message', role: 'user', content: body.prompt, createdAt: created.createdAt },
      ];
      return route.fulfill({ status: 201, json: { run: created } });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+\/prompts$/) && method === 'GET') {
      return route.fulfill({ json: { messages: [] } });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+\/prompts$/) && method === 'POST') {
      const runId = decodeURIComponent(pathname.split('/')[3]);
      const body = req.postDataJSON();
      postFollowUps.push({ runId, body });
      const target = runs.find((r) => r.id === runId) || runs[0];
      return route.fulfill({ status: 200, json: { run: target } });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+\/stats$/)) {
      const runId = decodeURIComponent(pathname.split('/')[3]);
      return route.fulfill({ json: { stats: statsByRun[runId] || statsByRun['template-run-1'] } });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+\/events$/)) {
      const runId = decodeURIComponent(pathname.split('/')[3]);
      return route.fulfill({
        json: {
          events: url.searchParams.has('afterSeq') ? [] : (eventsByRun[runId] || []),
          hasMoreBefore: false,
          hasMoreAfter: false,
        },
      });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+\/progress$/)) {
      const runId = decodeURIComponent(pathname.split('/')[3]);
      return route.fulfill({ json: progressForRun(runId) });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+\/live-inputs$/)) {
      return route.fulfill({ json: { inputs: [] } });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+\/user-inputs$/)) {
      return route.fulfill({ json: { requests: [], statuses: [] } });
    }
    if (pathname.match(/^\/api\/orchestrations\/[^/]+$/) && method === 'GET') {
      const runId = decodeURIComponent(pathname.split('/')[3]);
      const extraRun = {
        'template-run-zero': { ...runs.find((r) => r.id === 'template-run-1'), id: 'template-run-zero', title: 'Measured Zero Antigravity Run' },
        'template-run-unreported': { ...runs.find((r) => r.id === 'template-run-1'), id: 'template-run-unreported', title: 'Unreported Antigravity Run' },
      }[runId];
      const run = runs.find((r) => r.id === runId) || extraRun || runs[0];
      return route.fulfill({ json: { run, ...(runConfigs[runId] ? { executionConfiguration: runConfigs[runId] } : {}) } });
    }
    if (pathname === '/api/usage/overview') {
      return route.fulfill({
        json: {
          overview: {
            days: Number(url.searchParams.get('days') || 30),
            machines: 1,
            runs: 2,
            totalTokens: 8320,
            inputTokens: 5800,
            outputTokens: 1320,
            cacheTokens: 1200,
            callCount: 4,
            costKnown: false,
            estimatedCostUsd: 0,
            trend: [
              { date: '2026-11-30', inputTokens: 5800, outputTokens: 1320, cacheTokens: 1200, totalTokens: 8320, callCount: 4, costKnown: false, estimatedCostUsd: 0 },
            ],
            items: [
              {
                runId: 'template-run-1',
                title: '3-Runtime Template Review Run',
                machineId: 'machine-agent-capable',
                machineName: 'Lab Workstation (3-Runtime)',
                hostname: 'agent-capable.local',
                status: 'completed',
                createdAt: 1700000100,
                inputTokens: 5800,
                outputTokens: 1320,
                cacheTokens: 1200,
                totalTokens: 8320,
                callCount: 3,
                costKnown: false,
                estimatedCostUsd: 0,
                byCli: statsByRun['template-run-1'].byCli,
              },
            ],
          },
          page: {
            scannedRuns: 2,
            hasMore: false,
            nextCursor: '',
          },
        },
      });
    }
    if (pathname === '/api/public/shares/share-3runtime') {
      return route.fulfill({
        json: {
          share: { id: 'share-3runtime', kind: 'orchestration', title: '3-Runtime Template Public Share', updatedAt: 1700000200 },
          run: runs.find((r) => r.id === 'template-run-1'),
          events: eventsByRun['template-run-1'],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.routeWebSocket('**/ws/**', (ws) => {
    const url = new URL(ws.url());
    const runId = url.searchParams.get('runId') || 'default';
    wsSockets.set(runId, ws);
    ws.onMessage((raw) => {
      try {
        wsFrames.push({ runId, ...JSON.parse(String(raw)) });
      } catch {
        // Ignore non-JSON frames
      }
    });
  });
}

try {
  // =========================================================================
  // PHASE A–F: Desktop 1440x900
  // =========================================================================
  const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await desktopContext.newPage();
  page.setDefaultTimeout(15000);
  attachErrorListeners(page);
  await page.addInitScript(() => { if (!localStorage.getItem('codexBridge.language')) localStorage.setItem('codexBridge.language', 'en'); });
  await attachRoutes(page);

  await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'networkidle' });
  const selector = page.getByTestId('collaboration-template-selector');
  await selector.waitFor();
  const standardBtn = selector.locator('[data-template-option=""]');
  const templateBtn = selector.locator(`[data-template-option="${TEMPLATE_ID}"]`);
  const agentSelect = page.locator('select[aria-label="Select endpoint"]').first();

  // Phase A: Every negative capability gate MUST disable the 3-runtime template.
  for (const agentId of [
    'agent-no-graph',
    'agent-no-template',
    'agent-codex-no-browser',
    'agent-claude-wrong-mode',
    'agent-ag-unavailable',
    'agent-discovery-only',
  ]) {
    await agentSelect.selectOption(agentId);
    await waitUntil(async () => await templateBtn.isDisabled(), `template must be disabled for ${agentId}`);
    assert.equal(await standardBtn.getAttribute('aria-pressed'), 'true', `standard remains active for ${agentId}`);
  }

  // Capable machine enables template; switching away to discovery-only resets back to standard.
  await agentSelect.selectOption('agent-capable');
  await waitUntil(async () => !(await templateBtn.isDisabled()), 'template must be enabled for capable agent');
  await templateBtn.click();
  await waitUntil(async () => (await templateBtn.getAttribute('aria-pressed')) === 'true');
  await page.getByTestId('template-fixed-participants').waitFor();
  await agentSelect.selectOption('agent-discovery-only');
  await waitUntil(async () => (await standardBtn.getAttribute('aria-pressed')) === 'true', 'switching to incapable machine must reset template to standard');
  await assertNoHorizontalOverflow(page, 'desktop-1440-gating');

  // Phase B1: Default new run omits `template`.
  await agentSelect.selectOption('agent-capable');
  await waitUntil(async () => !(await templateBtn.isDisabled()));
  const claudePresetSelect = page.locator('select[aria-label="Claude Worker model profiles"]');
  const codexPresetSelect = page.locator('select[aria-label="Codex Worker model profiles"]');
  await claudePresetSelect.selectOption('preset-claude-1');
  await codexPresetSelect.selectOption('preset-codex-1');
  const draftTextarea = page.locator('textarea').first();
  await draftTextarea.fill('Default standard dual-runtime task');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await waitUntil(() => postCreates.length === 1, 'default POST /api/orchestrations did not fire');
  assert.equal('template' in postCreates[0], false, 'default new run must omit template field');

  // Phase B2: Explicit New Run + 3-runtime template create payload.
  await page.getByRole('button', { name: 'New Run', exact: true }).click();
  await waitUntil(async () => (await standardBtn.getAttribute('aria-pressed')) === 'true', 'New Run resets to standard dual-runtime');
  await templateBtn.click();
  await waitUntil(async () => (await templateBtn.getAttribute('aria-pressed')) === 'true');
  // Verify fixed participants strip & no antigravity profile selector
  const fixedParticipants = page.getByTestId('template-fixed-participants');
  await fixedParticipants.locator('[data-worker-slot="claude"]').waitFor();
  await fixedParticipants.locator('[data-worker-slot="codex"]').waitFor();
  await fixedParticipants.locator('[data-worker-slot="antigravity"]').waitFor();
  assert.equal(await page.locator('select[aria-label*="Antigravity"]').count(), 0, 'antigravity must never have a profile override select');
  // Verify mode/profile/firstCli locked on template draft
  assert.equal(await page.getByRole('button', { name: 'Debate', exact: true }).isDisabled(), true, 'debate mode locked for template');
  assert.equal(await page.getByRole('button', { name: 'Formal proof', exact: true }).isDisabled(), true, 'formal-proof profile locked for template');
  await claudePresetSelect.selectOption('preset-claude-1');
  await codexPresetSelect.selectOption('preset-codex-1');
  await draftTextarea.fill('Three runtime collaboration template task');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await waitUntil(() => postCreates.length === 2, 'template create POST did not fire');
  const tplCreate = postCreates[1];
  assert.equal(tplCreate.template, TEMPLATE_ID);
  assert.equal(tplCreate.mode, 'collaboration');
  assert.equal(tplCreate.profile, 'default');
  assert.equal(tplCreate.workerPair, 'claude-codex');
  assert.equal(tplCreate.firstCli, 'claude');
  assert.equal(tplCreate.executionMode, 'bounded');
  assert.equal(tplCreate.workerProfilePresetIds?.claude, 'preset-claude-1');
  assert.equal(tplCreate.workerProfilePresetIds?.codex, 'preset-codex-1');
  assert.equal(tplCreate.workerProfilePresetIds?.antigravity, undefined, 'never send antigravity preset override');
  assert.equal(tplCreate.workerProfileEfforts?.antigravity, undefined, 'never send antigravity effort override');
  assert.equal(tplCreate.workerProfileModels?.antigravity, undefined, 'never send antigravity model override');

  // Phase C: History badges, legacy run lock, template run selection, config card, progress map, timeline, follow-up, nativeBinding isolation.
  const historyList = page.locator('[aria-label="Run history"]');
  await historyList.locator(`[data-run-id="template-run-1"][data-run-template="${TEMPLATE_ID}"]`).waitFor();
  const legacyRow = historyList.locator('[data-run-id="legacy-dual-run"]');
  await legacyRow.waitFor();
  assert.equal(await legacyRow.getAttribute('data-run-template'), null, 'legacy run row must not carry template attribute');

  // Select legacy run -> non-template & locked
  await legacyRow.getByRole('button', { name: 'Legacy Dual-Runtime Run', exact: true }).click();
  await page.getByText('Legacy dual-runtime run output.', { exact: true }).waitFor();
  assert.equal(await standardBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await standardBtn.isDisabled(), true, 'legacy run locks standard option');
  assert.equal(await templateBtn.isDisabled(), true, 'legacy run cannot be switched to template');

  // Select template run -> locked template/policy/cwd/profiles + Antigravity turn + ExecutionConfigurationCard + ProgressMap
  const templateRow = historyList.locator('[data-run-id="template-run-1"]');
  await templateRow.getByRole('button', { name: '3-Runtime Template Review Run', exact: true }).click();
  await page.getByText('Antigravity independent review verdict: verified acceptance tests and found zero regressions.').waitFor();
  await page.getByTestId('active-run-template-badge').waitFor();
  assert.equal(await templateBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await standardBtn.isDisabled(), true, 'template run locks template selector');
  assert.equal(await templateBtn.isDisabled(), true, 'template run locks template selector');
  assert.equal(await page.locator('select[aria-label="Working directory"]').isDisabled(), true, 'template run locks cwd');
  assert.equal(await claudePresetSelect.isDisabled(), true, 'template run locks claude profile');
  assert.equal(await codexPresetSelect.isDisabled(), true, 'template run locks codex profile');

  // ExecutionConfigurationCard shows fixed 3 participants including data-worker-slot="antigravity"
  const configCard = page.getByRole('region', { name: 'Accepted run configuration', exact: true });
  await configCard.locator('[data-worker-slot="claude"]').waitFor();
  await configCard.locator('[data-worker-slot="codex"]').waitFor();
  const agSlot = configCard.locator('[data-worker-slot="antigravity"]');
  await agSlot.waitFor();
  assert.match(await agSlot.innerText(), /Antigravity/);
  assert.match(await agSlot.innerText(), /Native Antigravity ACP/);

  // Timeline renders Antigravity review turn
  const agTimeline = page.locator('[data-worker-slot="antigravity"], [data-cli="antigravity"]').first();
  await agTimeline.waitFor();
  await assertZeroNativeBindingLeak(page, 'desktop-1440-template-workspace');

  // Screenshot #1: Desktop 1440x900 3-runtime template orchestration workspace
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, '01-desktop-template-workspace.png') });
  }

  // Open Planning workspace & verify durable task map `review` node has workerSlot="antigravity" and runtime="antigravity"
  await page.getByRole('button', { name: /Open planning progress/i }).click();
  const planningDialog = page.getByRole('dialog');
  const reviewNode = planningDialog.locator('[data-worker-slot="antigravity"][data-runtime="antigravity"]').first();
  await reviewNode.waitFor();
  assert.match(await reviewNode.innerText(), /Antigravity/);
  await assertZeroNativeBindingLeak(page, 'desktop-1440-planning-progress-map');
  await page.keyboard.press('Escape');
  await planningDialog.waitFor({ state: 'hidden' });

  // Template follow-up posts to /api/orchestrations/template-run-1/prompts with same runID, NO cwd, NO workerProfile*
  const liveInput = page.locator('#orchestration-live-input');
  await liveInput.fill('Follow-up prompt on same template run');
  await page.getByRole('button', { name: 'Continue run', exact: true }).click();
  await waitUntil(() => postFollowUps.length === 1, 'template follow-up POST did not fire');
  assert.equal(postCreates.length, 2, 'follow-up must NEVER create a new run');
  assert.equal(postFollowUps[0].runId, 'template-run-1', 'follow-up must preserve exact runID');
  assert.equal(postFollowUps[0].body.template, TEMPLATE_ID);
  assert.equal('cwd' in postFollowUps[0].body, false, 'template follow-up must omit cwd');
  assert.equal('workerProfilePresetIds' in postFollowUps[0].body, false, 'template follow-up must omit workerProfilePresetIds');
  assert.equal('workerProfileEfforts' in postFollowUps[0].body, false, 'template follow-up must omit workerProfileEfforts');
  assert.equal('workerProfileModels' in postFollowUps[0].body, false, 'template follow-up must omit workerProfileModels');

  // Phase D: Degraded template run (capability removed, then machine offline)
  const createsBeforeDegraded = postCreates.length;
  const followUpsBeforeDegraded = postFollowUps.length;
  capableAgentMode = 'degraded';
  await page.goto(`${baseURL}/orchestrate/runs/template-run-1`, { waitUntil: 'networkidle' });
  const degradedBanner = page.getByTestId('template-degraded-banner');
  await degradedBanner.waitFor();
  await page.getByText('Antigravity independent review verdict: verified acceptance tests and found zero regressions.').waitFor();
  await liveInput.fill('Blocked while degraded');
  assert.equal(await page.getByRole('button', { name: 'Continue run', exact: true }).isDisabled(), true, 'submit must be disabled when template capability removed');
  assert.equal(postCreates.length, createsBeforeDegraded, 'zero new-run POST while degraded');
  assert.equal(postFollowUps.length, followUpsBeforeDegraded, 'zero follow-up POST while degraded');

  // Machine offline degradation
  capableAgentMode = 'offline';
  await degradedBanner.getByRole('button', { name: 'Refresh', exact: true }).click();
  await waitUntil(async () => (await degradedBanner.innerText()).toLowerCase().includes('offline'), 'degraded banner should reflect offline machine');
  assert.equal(await page.getByRole('button', { name: 'Continue run', exact: true }).isDisabled(), true, 'submit must remain disabled when machine offline');
  assert.equal(postCreates.length, createsBeforeDegraded);
  assert.equal(postFollowUps.length, followUpsBeforeDegraded);
  capableAgentMode = 'capable';

  // Phase E: PublicSharePage shows template badge & zero nativeBinding
  await page.goto(`${baseURL}/share/share-3runtime`, { waitUntil: 'networkidle' });
  const shareBadge = page.getByTestId('public-share-template-badge');
  await shareBadge.waitFor();
  assert.equal(await shareBadge.getAttribute('data-run-template'), TEMPLATE_ID);
  await page.getByText('Antigravity independent review verdict: verified acceptance tests and found zero regressions.').waitFor();
  await assertZeroNativeBindingLeak(page, 'public-share-page');

  // Phase F: Orchestration Stats (EN & ZH) + Usage Overview
  // F1: Partial + reasoning + unknown model/cost (EN)
  await page.goto(`${baseURL}/orchestrate/stats?run=template-run-1`, { waitUntil: 'networkidle' });
  await page.getByTestId('run-template-badge').waitFor();
  const participantTable = page.getByTestId('participant-usage-table');
  await participantTable.waitFor();
  const statsTextEn = await page.locator('main').innerText();
  assert.ok(statsTextEn.includes('≥ 8,320'), 'partial total tokens must display ≥ lower bound');
  assert.ok(statsTextEn.includes('≥ 2,220'), 'partial Antigravity row must display ≥ lower bound');
  assert.ok(statsTextEn.includes('Reasoning tokens are included inside output tokens'), 'reasoning subset note must be shown');
  assert.ok(statsTextEn.includes('Unknown model'), 'EN participant table must display Unknown model');
  assert.ok(!statsTextEn.includes('$0.00*'), 'unknown cost must NEVER render $0.00*');
  for (const name of ['Claude', 'Codex', 'Antigravity']) {
    assert.ok((await participantTable.innerText()).includes(name), `participant table must include ${name}`);
  }
  const agTableRow = participantTable.locator('tbody tr').filter({ hasText: 'Antigravity' }).first();
  assert.ok((await agTableRow.innerText()).includes('—'), 'unknown Antigravity cost must render —');
  assert.ok((await agTableRow.innerText()).includes('Partial (≥)'), 'partial Antigravity row must show Partial (≥) badge');

  // Participant round bar & line charts
  const roundParticipant = page.getByTestId('round-participant-usage');
  await roundParticipant.waitFor();
  await roundParticipant.getByTestId('round-participant-bars').waitFor();
  await roundParticipant.getByRole('button', { name: 'Line chart', exact: true }).click();
  await roundParticipant.getByTestId('round-participant-lines').waitFor();
  await roundParticipant.getByRole('button', { name: 'Bar chart', exact: true }).click();
  await roundParticipant.getByTestId('round-participant-bars').waitFor();
  await assertNoHorizontalOverflow(page, 'desktop-1440-stats');

  // Screenshot #2: Desktop 1440x900 orchestration stats page
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, '02-desktop-template-stats.png'), fullPage: true });
  }

  // Verify ZH unknown model (`未知模型`) too
  await page.evaluate(() => localStorage.setItem('codexBridge.language', 'zh'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('participant-usage-table').waitFor();
  const statsTextZh = await page.locator('main').innerText();
  assert.ok(statsTextZh.includes('未知模型'), 'ZH participant table must display 未知模型');
  assert.ok(!statsTextZh.includes('$0.00*'), 'ZH stats must never display $0.00*');
  await page.evaluate(() => localStorage.setItem('codexBridge.language', 'en'));

  // F2: Measured zero Antigravity run (`0`, NOT `—`)
  await page.goto(`${baseURL}/orchestrate/stats?run=template-run-zero`, { waitUntil: 'networkidle' });
  await page.getByTestId('participant-usage-table').waitFor();
  const zeroRowText = await page.getByTestId('participant-usage-table').locator('tbody tr').first().innerText();
  assert.ok(zeroRowText.includes('Measured'), `measured zero row must show Measured badge: ${zeroRowText}`);
  assert.ok(zeroRowText.includes('\t0\t') || /\b0\b/.test(zeroRowText), `measured zero must display 0, not —: ${zeroRowText}`);
  assert.ok(zeroRowText.includes('—'), 'measured zero with unknown cost must still display — for cost');
  assert.ok(!(await page.locator('main').innerText()).includes('$0.00*'), 'measured zero must never render $0.00*');

  // F3: Unreported Antigravity run (`—`, NOT `0`)
  await page.goto(`${baseURL}/orchestrate/stats?run=template-run-unreported`, { waitUntil: 'networkidle' });
  await page.getByTestId('participant-usage-table').waitFor();
  const unreportedRowCells = await page.getByTestId('participant-usage-table').locator('tbody tr').first().locator('td').allInnerTexts();
  assert.equal(unreportedRowCells[3].trim(), '—', 'unreported input tokens must render —');
  assert.equal(unreportedRowCells[4].trim(), '—', 'unreported cache tokens must render —');
  assert.equal(unreportedRowCells[5].trim(), '—', 'unreported output tokens must render —');
  assert.equal(unreportedRowCells[6].trim(), '—', 'unreported total tokens must render —');
  assert.equal(unreportedRowCells[7].trim(), '—', 'unreported cost must render —');
  assert.ok(unreportedRowCells[8].includes('Unreported'), `unreported badge mismatch: ${unreportedRowCells[8]}`);
  assert.ok(!(await page.locator('main').innerText()).includes('$0.00*'), 'unreported stats must never render $0.00*');

  // F4: Usage Overview (`/orchestrate/usage`)
  await page.goto(`${baseURL}/orchestrate/usage`, { waitUntil: 'networkidle' });
  await page.getByText('3-Runtime Template Review Run', { exact: true }).waitFor();
  const overviewText = await page.locator('main').innerText();
  for (const runtime of ['Claude', 'Codex', 'Antigravity']) {
    assert.ok(overviewText.includes(runtime), `usage overview must show runtime badge ${runtime}`);
  }
  assert.ok(!overviewText.includes('$0.00*'), 'usage overview must never render $0.00*');
  assert.ok(overviewText.includes('—'), 'usage overview unknown cost must render —');

  // =========================================================================
  // PHASE G: Desktop Compact 1100x900 opposite-rail auto-collapse
  // =========================================================================
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(`${baseURL}/orchestrate/runs/template-run-1`, { waitUntil: 'networkidle' });
  const workspaceRoot = page.locator('.orchestration-workspace');
  await waitUntil(async () => (await workspaceRoot.getAttribute('data-compact-desktop')) === 'true', '1100x900 must set data-compact-desktop="true"');
  const historyToggle = page.locator('button[aria-controls="orchestration-history"][aria-expanded]').first();
  const configToggle = page.locator('button[aria-controls="orchestration-configuration"][aria-expanded]').first();
  await historyToggle.waitFor({ state: 'visible' });
  await configToggle.waitFor({ state: 'visible' });
  // Ensure history is open and config is collapsed first, then open config -> history must auto-collapse
  if ((await configToggle.getAttribute('aria-expanded')) === 'true') {
    await configToggle.click();
    await waitUntil(async () => (await configToggle.getAttribute('aria-expanded')) === 'false');
  }
  if ((await historyToggle.getAttribute('aria-expanded')) === 'false') {
    await historyToggle.click();
    await waitUntil(async () => (await historyToggle.getAttribute('aria-expanded')) === 'true');
  }
  await configToggle.click();
  await waitUntil(async () => (await configToggle.getAttribute('aria-expanded')) === 'true' && (await historyToggle.getAttribute('aria-expanded')) === 'false', 'opening config at 1100px must auto-collapse history rail');
  assert.equal(await workspaceRoot.getAttribute('data-both-sidebars-open'), null);
  // Now open history -> config must auto-collapse
  await historyToggle.click();
  await waitUntil(async () => (await historyToggle.getAttribute('aria-expanded')) === 'true' && (await configToggle.getAttribute('aria-expanded')) === 'false', 'opening history at 1100px must auto-collapse config rail');
  assert.equal(await workspaceRoot.getAttribute('data-both-sidebars-open'), null);
  await assertNoHorizontalOverflow(page, 'desktop-1100-compact');
  await desktopContext.close();

  // =========================================================================
  // PHASE H: Mobile Portrait 390x844, IME-compressed 390x400, Landscape 844x390
  // =========================================================================
  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mobilePage = await mobileContext.newPage();
  mobilePage.setDefaultTimeout(15000);
  attachErrorListeners(mobilePage);
  await mobilePage.addInitScript(() => localStorage.setItem('codexBridge.language', 'en'));
  await attachRoutes(mobilePage);

  // H1: Mobile portrait 390x844
  await mobilePage.goto(`${baseURL}/orchestrate/runs/template-run-1`, { waitUntil: 'networkidle' });
  await mobilePage.getByText('Antigravity independent review verdict: verified acceptance tests and found zero regressions.').waitFor();
  await assertNoHorizontalOverflow(mobilePage, 'mobile-390x844');
  const portraitTranscriptBox = await mobilePage.locator('.phone-transcript').boundingBox();
  assert.ok(portraitTranscriptBox && portraitTranscriptBox.height >= 250, `390x844 transcript too short: ${JSON.stringify(portraitTranscriptBox)}`);
  const navBtnBox = await mobilePage.locator('.phone-run-navigation button').first().boundingBox();
  assert.ok(navBtnBox && navBtnBox.height >= 48, `390x844 touch target < 48px: ${JSON.stringify(navBtnBox)}`);
  await assertZeroNativeBindingLeak(mobilePage, 'mobile-390x844');

  // Screenshot #3: Mobile 390x844 orchestration canvas
  if (screenshotDir) {
    await mobilePage.screenshot({ path: path.join(screenshotDir, '03-mobile-390x844-template-workspace.png') });
  }

  // Switch template-run-1 to active running status so native user input WebSocket handshake is active
  const activeRunRef = runs.find((r) => r.id === 'template-run-1');
  activeRunRef.status = 'running';

  const pendingInputRequest = {
    requestId: 'req-short-mobile-1',
    runId: 'template-run-1',
    executionId: 'exec-short-mobile-1',
    instanceId: 'inst-short-mobile-1',
    cli: 'codex',
    workerId: 'codex',
    blocking: true,
    revision: 1,
    questions: [
      {
        id: 'q1',
        header: 'Verification scope',
        question: 'Approve running full integration acceptance suite?',
        selectionMode: 'single',
        allowCustom: true,
        options: [
          { id: 'opt-full', label: 'Approve full suite', description: 'Run all tests' },
          { id: 'opt-focused', label: 'Focused checks only', description: 'Run targeted checks' },
        ],
      },
    ],
  };

  // H2: Mobile IME-compressed 390x400
  wsFrames.length = 0;
  await mobilePage.setViewportSize({ width: 390, height: 400 });
  await mobilePage.goto(`${baseURL}/orchestrate/runs/template-run-1`, { waitUntil: 'networkidle' });
  await waitUntil(() => wsSockets.has('template-run-1'), 'mobile websocket did not connect for template-run-1');
  await waitUntil(() => wsFrames.some((frame) => frame.type === 'user_input_sync' && frame.runId === 'template-run-1'), 'mobile user_input_sync handshake did not arrive');
  wsSockets.get('template-run-1').send(JSON.stringify({ type: 'user_input_request', payload: pendingInputRequest }));
  const capsuleBtn = mobilePage.locator('#native-user-input-entry');
  const inputPanel = mobilePage.locator('#native-user-input-panel');
  await capsuleBtn.waitFor({ state: 'visible' });
  await waitUntil(async () => await inputPanel.isHidden(), '390x400 short mobile must keep question panel collapsed into single-slot capsule');
  const capsuleBox390 = await capsuleBtn.boundingBox();
  assert.ok(capsuleBox390 && capsuleBox390.height >= 48, `390x400 capsule height < 48px: ${JSON.stringify(capsuleBox390)}`);
  const transcriptBox390 = await mobilePage.locator('.phone-transcript').boundingBox();
  assert.ok(transcriptBox390 && transcriptBox390.height >= 120, `390x400 transcript height < 120px: ${JSON.stringify(transcriptBox390)}`);
  await assertNoHorizontalOverflow(mobilePage, 'mobile-390x400');

  // Screenshot #4: Mobile 390x400 IME-compressed canvas
  if (screenshotDir) {
    await mobilePage.screenshot({ path: path.join(screenshotDir, '04-mobile-390x400-short-canvas.png') });
  }

  // Tap capsule -> opens full-height role="dialog", Escape closes it
  await capsuleBtn.click();
  await inputPanel.waitFor({ state: 'visible' });
  assert.equal(await inputPanel.getAttribute('role'), 'dialog', '390x400 opened input panel must use role="dialog"');
  await mobilePage.keyboard.press('Escape');
  await inputPanel.waitFor({ state: 'hidden' });

  // H3: Mobile landscape 844x390
  await mobilePage.setViewportSize({ width: 844, height: 390 });
  await waitUntil(async () => {
    const box = await mobilePage.locator('.phone-transcript').boundingBox();
    return Boolean(box && box.height >= 120);
  }, '844x390 landscape transcript height must stay >= 120px');
  const capsuleBox844 = await capsuleBtn.boundingBox();
  assert.ok(capsuleBox844 && capsuleBox844.height >= 48, `844x390 capsule height < 48px: ${JSON.stringify(capsuleBox844)}`);
  await assertNoHorizontalOverflow(mobilePage, 'mobile-844x390');
  await capsuleBtn.click();
  await inputPanel.waitFor({ state: 'visible' });
  assert.equal(await inputPanel.getAttribute('role'), 'dialog', '844x390 opened input panel must use role="dialog"');
  await mobilePage.keyboard.press('Escape');
  await inputPanel.waitFor({ state: 'hidden' });

  await mobileContext.close();

  assert.equal(pageErrors.length, 0, `Page errors encountered: ${pageErrors.join(' | ')}`);
  assert.equal(consoleErrors.length, 0, `Console errors encountered: ${consoleErrors.join(' | ')}`);

  console.log(
    'collaboration-template-browser-check PASS: all 6 capability gates + passive discovery rejection; '
    + 'default omits template; template create fixed policy + Claude/Codex presets + zero antigravity profile; '
    + 'history badge + legacy/template locks + same-runID follow-up omitting cwd/profiles; '
    + 'degraded capability/offline banners blocking submit with zero fallback; '
    + 'durable review progress node + timeline + ExecutionConfigurationCard + PublicSharePage + zero nativeBinding; '
    + 'stats measured/partial(>=)/measured-0/unreported(—) + reasoning subset + Unknown model/未知模型 + — cost (0 $0.00*) + participant bar/line charts + overview badges; '
    + 'desktop 1100px opposite-rail auto-collapse; mobile 390x844/390x400/844x390 >=120px transcript & >=48px targets; 0 console/page errors.',
  );
} finally {
  await browser.close();
  if (ownedServer) {
    await new Promise((resolve) => ownedServer.server.close(resolve));
  }
}
