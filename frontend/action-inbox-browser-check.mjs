import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';

// Deterministic browser fixture verification for Slice 3: Action Inbox (/inbox).
// All HTTP API and WebSocket traffic is intercepted locally; zero real model calls or mutations.
const PORT = 41795;
const defaultBaseURL = `http://127.0.0.1:${PORT}`;
let baseURL = process.env.ACTION_INBOX_TEST_URL || defaultBaseURL;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'fixture test requires a local origin');

const screenshotDir = process.env.ACTION_INBOX_SCREENSHOT_DIR || '';
if (screenshotDir) {
  await mkdir(screenshotDir, { recursive: true });
}

const PREFERRED_CHROMIUM = '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';
const frontendDir = path.dirname(fileURLToPath(import.meta.url));

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

async function startStaticServer(staticDir) {
  const rootDir = path.resolve(staticDir);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  const indexHtmlPath = path.join(rootDir, 'index.html');
  assert.ok(existsSync(indexHtmlPath), `TEST_STATIC_DIR missing index.html: ${indexHtmlPath}`);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
      let filePath = path.resolve(rootDir, relPath);
      if (filePath !== rootDir && !filePath.startsWith(rootPrefix)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let useFallback = false;
      try {
        const info = await stat(filePath);
        if (info.isDirectory()) useFallback = true;
      } catch {
        useFallback = true;
      }

      if (useFallback) {
        if (reqUrl.pathname.startsWith('/assets/') || reqUrl.pathname.startsWith('/api/')) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        filePath = indexHtmlPath;
      }

      const ext = path.extname(filePath).toLowerCase();
      const body = await readFile(filePath);
      res.writeHead(200, { 'Content-Type': STATIC_MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err instanceof Error ? err.message : String(err));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    async stop() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Vite dev server did not become ready at ${url}`);
}

let viteProcess = null;
let staticServer = null;
if (!process.env.ACTION_INBOX_TEST_URL) {
  if (process.env.TEST_STATIC_DIR) {
    staticServer = await startStaticServer(process.env.TEST_STATIC_DIR);
    baseURL = staticServer.url;
  } else {
    viteProcess = spawn(
      process.execPath,
      [path.join(frontendDir, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
      {
        cwd: frontendDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NO_PROXY: '127.0.0.1,localhost' },
      },
    );
    viteProcess.stderr.on('data', () => {});
    viteProcess.stdout.on('data', () => {});
    await waitForServer(baseURL);
  }
}

const waitUntil = async (predicate, message = 'fixture did not converge', timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const launchOptions = {
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
};
if (existsSync(PREFERRED_CHROMIUM)) {
  launchOptions.executablePath = PREFERRED_CHROMIUM;
}

const browser = await chromium.launch(launchOptions);
const pageErrors = [];
const consoleErrors = [];
const mutations = [];
let page;

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(20000);

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    const text = msg.text();
    const isExpectedHttpFixtureNoise =
      msg.type() === 'error' &&
      /^Failed to load resource: the server responded with a status of (404|500)\b/.test(text);
    if (msg.type() === 'error' && !isExpectedHttpFixtureNoise) {
      consoleErrors.push(text);
    }
  });

  await page.addInitScript(() => {
    localStorage.setItem('codexBridge.language', 'en');
    localStorage.setItem('codexBridge.theme', 'dark');
  });

  const fixtureAgents = [
    {
      id: 'agent-gpu-1',
      name: 'lab-gpu-01',
      machineId: 'machine-gpu-1',
      hostname: 'lab-gpu-01.local',
      online: true,
      lastSeenAt: 1700001000,
      workingDirs: ['/repo/lean-proof'],
      capabilities: {
        runner: 'codex-app-server',
        orchestration: { codex: { available: true }, claude: { available: true } },
      },
    },
    {
      id: 'agent-build-2',
      name: 'build-box-02',
      machineId: 'machine-build-2',
      hostname: 'build-box-02.local',
      online: false,
      lastSeenAt: 1700000500,
      workingDirs: ['/repo/service'],
      capabilities: {
        runner: 'codex-app-server',
        orchestration: { codex: { available: true }, claude: { available: true } },
      },
    },
  ];

  const fixtureRuns = [
    {
      id: 'run-question-nonblock',
      agentId: 'agent-gpu-1',
      title: 'Lean Proof Theorem #4',
      prompt: 'Prove theorem #4',
      mode: 'collaboration',
      workerPair: 'claude-codex',
      executionMode: 'dynamic',
      maxTurns: 0,
      status: 'running',
      createdAt: 1700000900,
      updatedAt: 1700000950,
    },
    {
      id: 'run-question-block',
      agentId: 'agent-build-2',
      title: 'Auth Middleware Refactor',
      prompt: 'Refactor auth middleware',
      mode: 'collaboration',
      workerPair: 'codex-codex',
      executionMode: 'dynamic',
      maxTurns: 0,
      status: 'running',
      createdAt: 1700000800,
      updatedAt: 1700000850,
    },
    {
      id: 'run-del-1',
      agentId: 'agent-gpu-1',
      title: 'Action Inbox Delivery Run',
      prompt: 'Deliver Action Inbox',
      mode: 'collaboration',
      workerPair: 'claude-codex',
      executionMode: 'dynamic',
      maxTurns: 0,
      status: 'completed',
      createdAt: 1700000700,
      updatedAt: 1700000750,
    },
    {
      id: 'run-offline-1',
      agentId: 'agent-build-2',
      title: 'Offline Snapshot Run',
      prompt: 'Run on offline box',
      mode: 'collaboration',
      workerPair: 'codex-codex',
      executionMode: 'dynamic',
      maxTurns: 0,
      status: 'running',
      createdAt: 1700000600,
      updatedAt: 1700000650,
    },
    {
      id: 'run-partial-overlap',
      agentId: 'agent-gpu-1',
      title: 'Partial Snapshot Coverage Run',
      prompt: 'Approvals ok while native question channel timed out',
      mode: 'collaboration',
      workerPair: 'claude-codex',
      executionMode: 'dynamic',
      maxTurns: 0,
      status: 'running',
      createdAt: 1700000620,
      updatedAt: 1700000670,
    },
    {
      id: 'run-partial-q-overlap',
      agentId: 'agent-gpu-1',
      title: 'Partial Question Coverage Run',
      prompt: 'Questions ok while approval channel timed out',
      mode: 'collaboration',
      workerPair: 'claude-codex',
      executionMode: 'dynamic',
      maxTurns: 0,
      status: 'running',
      createdAt: 1700000610,
      updatedAt: 1700000660,
    },
  ];

  // Deliberately unsorted order in API payload so UI sorting is genuinely verified.
  const populatedInbox = {
    interactions: [
      {
        id: 'run-question-nonblock',
        agentId: 'agent-gpu-1',
        title: 'Lean Proof Theorem #4',
        approvals: [
          {
            requestId: 'app-1',
            runId: 'run-question-nonblock',
            executionId: 'exec-1',
            instanceId: 'inst-1',
            kind: 'command',
            command: 'lake build Proof.Main && go test ./internal/hub/...',
            cwd: '/repo/lean-proof',
            reason: 'Verify formal proof compilation and hub tests before concluding',
          },
        ],
        questions: [
          {
            requestId: 'q-nonblock',
            runId: 'run-question-nonblock',
            executionId: 'exec-1',
            workerId: 'claude-a',
            cli: 'claude',
            blocking: false,
            revision: 2,
            questions: [
              {
                id: 'style',
                header: 'Formatting preference',
                question: 'Should we include intermediate lemma comments in the final Lean proof?',
                selectionMode: 'single',
              },
              {
                id: 'notes',
                question: 'Should we also update the proof ledger notes?',
                selectionMode: 'single',
              },
            ],
          },
        ],
      },
      {
        id: 'run-question-block',
        agentId: 'agent-build-2',
        title: 'Auth Middleware Refactor',
        approvals: [],
        questions: [
          {
            requestId: 'q-block',
            runId: 'run-question-block',
            executionId: 'exec-2',
            workerId: 'codex-a',
            cli: 'codex',
            blocking: true,
            revision: 4,
            questions: [
              {
                id: 'scope',
                header: 'Compatibility gate',
                question: 'Which legacy bearer token fallback should remain active during migration?',
                selectionMode: 'single',
              },
            ],
          },
        ],
      },
      // Partial coverage overlap #1 (approvals-only): approval succeeded while expected question channel was unavailable
      {
        id: 'run-partial-overlap',
        agentId: 'agent-gpu-1',
        title: 'Partial Snapshot Coverage Run',
        approvals: [
          {
            requestId: 'app-partial',
            runId: 'run-partial-overlap',
            executionId: 'exec-partial',
            instanceId: 'inst-partial',
            kind: 'command',
            command: 'go test ./internal/hub -run TestInbox',
            cwd: '/repo/lean-proof',
            reason: 'Known approval remains actionable even when question channel is unavailable',
          },
        ],
        questions: [],
      },
      // Partial coverage overlap #2 (questions-only): question succeeded while expected approval channel was unavailable
      {
        id: 'run-partial-q-overlap',
        agentId: 'agent-gpu-1',
        title: 'Partial Question Coverage Run',
        approvals: [],
        questions: [
          {
            requestId: 'q-partial',
            runId: 'run-partial-q-overlap',
            executionId: 'exec-partial-q',
            workerId: 'codex-b',
            cli: 'codex',
            blocking: true,
            revision: 1,
            questions: [
              {
                id: 'partial-q',
                header: 'Partial channel check',
                question: 'Known question remains actionable even when approval channel is unavailable?',
                selectionMode: 'single',
              },
            ],
          },
        ],
      },
    ],
    deliveries: [
      {
        projectId: 'proj-alpha',
        taskId: 'task-42',
        deliveryId: 'del-1',
        runId: 'run-del-1',
        title: 'Add read-only Action Inbox triage queue',
        requirementVersion: 3,
        gitHead: 'a1b2c3d4e5f67890abcdef1234567890',
      },
      {
        projectId: 'proj-beta',
        taskId: 'task-99',
        deliveryId: 'del-2',
        runId: '',
        title: 'Audit permission boundaries in docs',
        requirementVersion: 1,
        gitHead: '99887766554433221100ffeeddccbbaa',
      },
    ],
    unavailableRunIds: ['run-partial-overlap', 'run-partial-q-overlap', 'run-offline-1', 'run-timeout-2'],
    hasMoreRuns: true,
    hasMoreDeliveries: true,
  };

  const fixtureProjects = [
    {
      id: 'proj-alpha',
      name: 'Alpha Proof Workspace',
      description: 'Formal verification and Action Inbox integration',
      agentId: 'agent-gpu-1',
      cwd: '/repo/lean-proof',
      createdAt: 1700000100,
    },
    {
      id: 'proj-beta',
      name: 'Beta Security Audit',
      description: 'Permission boundary verification',
      agentId: 'agent-build-2',
      cwd: '/repo/service',
      createdAt: 1700000050,
    },
  ];

  const fixtureProjectDetailById = {
    'proj-alpha': {
      project: fixtureProjects[0],
      requirements: [
        {
          id: 'req-inbox',
          projectId: 'proj-alpha',
          title: 'Read-only Action Inbox queue',
          currentVersion: 3,
          createdAt: 1700000200,
        },
      ],
      tasks: [
        {
          id: 'task-42',
          projectId: 'proj-alpha',
          requirementId: 'req-inbox',
          requirementVersion: 3,
          title: 'Add read-only Action Inbox triage queue',
          goal: 'Surface live approvals, native questions, and pending deliveries without mutations.',
          status: 'needs_review',
          createdAt: 1700000300,
          updatedAt: 1700000750,
        },
      ],
      nextRequirementBeforeId: '',
      nextTaskBeforeId: '',
    },
    'proj-beta': {
      project: fixtureProjects[1],
      requirements: [],
      tasks: [
        {
          id: 'task-99',
          projectId: 'proj-beta',
          title: 'Audit permission boundaries in docs',
          goal: 'Verify zero-mutation guarantees.',
          status: 'needs_review',
          createdAt: 1700000250,
          updatedAt: 1700000700,
        },
      ],
      nextRequirementBeforeId: '',
      nextTaskBeforeId: '',
    },
  };

  let inboxMode = 'populated'; // 'populated' | 'empty' | 'error500' | 'legacy404'
  let inboxFetchCount = 0;
  const requestedOrchestrationRunIds = [];

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    if (method !== 'GET') {
      mutations.push(`${method} ${url.pathname}`);
      return route.fulfill({ status: 405, json: { code: 'METHOD_NOT_ALLOWED', message: 'Mutations forbidden in Action Inbox test' } });
    }

    if (url.pathname === '/api/me') {
      return route.fulfill({
        json: {
          user: { id: 'user-inbox-1', username: 'alice', createdAt: 1700000000, features: [] },
          nativeUserInputProtocolVersion: 3,
        },
      });
    }
    if (url.pathname === '/api/agents') {
      return route.fulfill({ json: { agents: fixtureAgents } });
    }
    if (url.pathname === '/api/sessions') {
      return route.fulfill({ json: { sessions: [] } });
    }
    if (url.pathname === '/api/projects') {
      return route.fulfill({ json: { projects: fixtureProjects, nextBeforeId: '' } });
    }
    const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
    if (projectMatch) {
      const projectId = decodeURIComponent(projectMatch[1]);
      const detail = fixtureProjectDetailById[projectId];
      if (!detail) {
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'project not found' } });
      }
      return route.fulfill({ json: detail });
    }
    const reqHistoryMatch = /^\/api\/projects\/([^/]+)\/requirements\/([^/]+)$/.exec(url.pathname);
    if (reqHistoryMatch) {
      const projectId = decodeURIComponent(reqHistoryMatch[1]);
      const reqId = decodeURIComponent(reqHistoryMatch[2]);
      const detail = fixtureProjectDetailById[projectId];
      const requirement = detail?.requirements.find((r) => r.id === reqId);
      if (!requirement) {
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'requirement not found' } });
      }
      return route.fulfill({
        json: {
          requirement,
          revisions: [
            {
              requirementId: requirement.id,
              version: requirement.currentVersion,
              specification: 'Read-only inbox triage specification.',
              reason: 'Initial specification',
              affectedTaskIds: ['task-42'],
              createdAt: 1700000200,
            },
          ],
          nextBeforeVersion: 0,
        },
      });
    }
    if (url.pathname === '/api/assistant') {
      return route.fulfill({ json: { assistant: null } });
    }
    if (url.pathname === '/api/assistant/dispatch-policy' && method === 'GET') {
      return route.fulfill({ json: { policy: { paused: false, revision: 1 } } });
    }
    if (url.pathname === '/api/assistant/routes') {
      return route.fulfill({ json: { routes: [], nextBeforeId: '' } });
    }
    const taskDetailMatch = /^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/.exec(url.pathname);
    if (taskDetailMatch) {
      const projectId = decodeURIComponent(taskDetailMatch[1]);
      const taskId = decodeURIComponent(taskDetailMatch[2]);
      const detail = fixtureProjectDetailById[projectId];
      const task = detail?.tasks.find((t) => t.id === taskId);
      if (!detail || !task) {
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'task not found' } });
      }
      const delivery = populatedInbox.deliveries.find(
        (d) => d.projectId === projectId && d.taskId === taskId,
      );
      const runId = delivery?.runId || '';
      return route.fulfill({
        json: {
          task: {
            id: task.id,
            projectId: task.projectId,
            title: task.title,
            goal: task.goal,
            requirementId: task.requirementId || '',
            requirementVersion: task.requirementVersion ?? 0,
            archived: Boolean(detail.project.archivedAt),
            runId,
            runRequirementVersion: task.requirementVersion ?? 0,
            lastPromptSeq: runId ? 1 : 0,
            deliveryCandidate: delivery
              ? {
                  gitHead: delivery.gitHead,
                  promptSeq: 1,
                  requirementVersion: task.requirementVersion ?? 0,
                  evidenceSeq: 5,
                }
              : null,
            ...(runId ? { runStatus: 'completed' } : {}),
          },
        },
      });
    }
    const taskDeliveriesMatch = /^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries$/.exec(url.pathname);
    if (taskDeliveriesMatch) {
      const projectId = decodeURIComponent(taskDeliveriesMatch[1]);
      const taskId = decodeURIComponent(taskDeliveriesMatch[2]);
      const detail = fixtureProjectDetailById[projectId];
      const task = detail?.tasks.find((t) => t.id === taskId);
      if (!detail || !task) {
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'task not found' } });
      }
      if (projectId === 'proj-alpha' && taskId === 'task-42') {
        return route.fulfill({
          json: {
            deliveries: [
              {
                id: 'del-1',
                taskId: 'task-42',
                runId: 'run-del-1',
                promptSeq: 1,
                requirementVersion: 3,
                evidenceSeq: 5,
                gitHead: 'a1b2c3d4e5f67890abcdef1234567890abcdef12',
                sourceDigest: 'b'.repeat(64),
                commands: [{ eventSeq: 4, command: 'go test ./...', exitCode: 0 }],
                createdAt: 1700000740,
              },
            ],
            nextBeforeId: '',
          },
        });
      }
      return route.fulfill({ json: { deliveries: [], nextBeforeId: '' } });
    }
    const knowledgeCandidatesMatch = /^\/api\/projects\/([^/]+)\/knowledge-candidates$/.exec(url.pathname);
    if (knowledgeCandidatesMatch) {
      return route.fulfill({ json: { candidates: [], nextBeforeId: '' } });
    }
    if (url.pathname === '/api/inbox') {
      inboxFetchCount += 1;
      if (inboxMode === 'legacy404') {
        return route.fulfill({ status: 404, contentType: 'text/plain', body: '404 page not found\n' });
      }
      if (inboxMode === 'error500') {
        return route.fulfill({ status: 500, json: { code: 'STORE_ERROR', message: 'pending runs could not be listed' } });
      }
      if (inboxMode === 'empty') {
        return route.fulfill({
          json: {
            interactions: [],
            deliveries: [],
            unavailableRunIds: [],
            hasMoreRuns: false,
            hasMoreDeliveries: false,
          },
        });
      }
      return route.fulfill({ json: populatedInbox });
    }
    if (url.pathname === '/api/orchestrations') {
      return route.fulfill({ json: { runs: fixtureRuns } });
    }
    if (/^\/api\/orchestrations\/[^/]+$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split('/')[3]);
      requestedOrchestrationRunIds.push(id);
      const run = fixtureRuns.find((item) => item.id === id) || fixtureRuns[0];
      return route.fulfill({ json: { run } });
    }
    if (url.pathname.endsWith('/events')) {
      return route.fulfill({ json: { events: [], hasMoreBefore: false } });
    }
    if (url.pathname.endsWith('/prompts')) {
      return route.fulfill({ json: { messages: [] } });
    }
    if (url.pathname.endsWith('/progress')) {
      return route.fulfill({ json: { planItems: [] } });
    }
    if (url.pathname.includes('/presets')) {
      return route.fulfill({ json: { presets: [] } });
    }
    return route.fulfill({ json: {} });
  });

  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.onMessage(() => {});
  });

  // 1. Entry from Chat (/) via sidebar button & header button
  await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('sidebar-inbox-btn').waitFor();
  await page.getByTestId('sidebar-inbox-btn').click();
  await page.getByTestId('inbox-items-list').waitFor();
  assert.equal(new URL(page.url()).pathname, '/inbox');

  await page.getByTestId('inbox-nav-chat').click();
  await page.getByTestId('workspace-inbox-btn').waitFor();
  await page.getByTestId('workspace-inbox-btn').click();
  await page.getByTestId('inbox-items-list').waitFor();
  assert.equal(new URL(page.url()).pathname, '/inbox');

  // 2. Entry from Orchestration (/orchestrate), Project Work (/work), AND Default Assistant (/workspace) across all 5 desktop surfaces
  await page.getByTestId('inbox-nav-orchestration').click();
  await page.getByTestId('orchestration-inbox-btn').waitFor();
  assert.equal(new URL(page.url()).pathname, '/orchestrate');
  await page.getByTestId('orchestration-inbox-btn').click();
  await page.getByTestId('inbox-items-list').waitFor();
  assert.equal(new URL(page.url()).pathname, '/inbox');

  await page.getByTestId('inbox-nav-work').waitFor();
  assert.equal((await page.getByTestId('inbox-nav-work').innerText()).trim(), 'Work');
  await page.getByTestId('inbox-nav-work').click();
  await waitUntil(() => new URL(page.url()).pathname === '/work', 'inbox-nav-work did not navigate to /work');
  await page.getByTestId('work-nav-inbox').waitFor();
  await page.getByTestId('work-nav-inbox').click();
  await page.getByTestId('inbox-items-list').waitFor();
  assert.equal(new URL(page.url()).pathname, '/inbox');

  await page.getByTestId('inbox-nav-assistant').waitFor();
  assert.equal((await page.getByTestId('inbox-nav-assistant').innerText()).trim(), 'Assistant');
  await page.getByTestId('inbox-nav-assistant').click();
  await waitUntil(() => new URL(page.url()).pathname === '/workspace', 'inbox-nav-assistant did not navigate to /workspace');
  await page.getByTestId('assistant-workspace').waitFor({ state: 'visible' });
  await page.getByTestId('assistant-surface-inbox').waitFor({ state: 'visible' });
  await page.getByTestId('assistant-surface-inbox').click();
  await page.getByTestId('inbox-items-list').waitFor();
  assert.equal(new URL(page.url()).pathname, '/inbox');

  const checkDesktopGeometry = async (label) => {
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const header = document.querySelector('header');
      const headerOverflow = header ? header.scrollWidth - header.clientWidth : 999;
      const navIds = ['inbox-nav-chat', 'inbox-nav-orchestration', 'inbox-nav-work', 'inbox-nav-assistant', 'inbox-refresh-btn'];
      const navRects = navIds.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        const rect = el?.getBoundingClientRect();
        return {
          id,
          visible: Boolean(rect && rect.width > 0 && rect.height > 0),
          right: rect ? Math.round(rect.right) : 0,
        };
      });
      return { overflow, headerOverflow, innerWidth: window.innerWidth, navRects };
    });
    assert.ok(metrics.overflow <= 0, `${label}: horizontal overflow ${metrics.overflow}px`);
    assert.ok(metrics.headerOverflow <= 0, `${label}: header horizontal overflow ${metrics.headerOverflow}px`);
    for (const nav of metrics.navRects) {
      assert.equal(nav.visible, true, `${label}: ${nav.id} must be visible`);
      assert.ok(nav.right <= metrics.innerWidth + 1, `${label}: ${nav.id} clipped past right edge`);
    }
  };
  await checkDesktopGeometry('desktop 1440x900');

  // 3. Verify priority ordering, metadata, zero fake mutation buttons, degraded & truncation panels
  const orderedIds = await page.locator('[data-testid="inbox-items-list"] article').evaluateAll((nodes) =>
    nodes.map((node) => ({
      testId: node.getAttribute('data-testid'),
      kind: node.getAttribute('data-inbox-kind'),
      priority: node.getAttribute('data-inbox-priority'),
    })),
  );
  assert.deepEqual(orderedIds, [
    { testId: 'inbox-item-approval-app-1', kind: 'approval', priority: '1' },
    { testId: 'inbox-item-approval-app-partial', kind: 'approval', priority: '1' },
    { testId: 'inbox-item-question-q-block', kind: 'question', priority: '2' },
    { testId: 'inbox-item-question-q-partial', kind: 'question', priority: '2' },
    { testId: 'inbox-item-question-q-nonblock', kind: 'question', priority: '3' },
    { testId: 'inbox-item-delivery-del-1', kind: 'delivery', priority: '4' },
    { testId: 'inbox-item-delivery-del-2', kind: 'delivery', priority: '4' },
  ]);

  assert.equal(await page.getByTestId('inbox-count-all').innerText(), '7');
  assert.equal(await page.getByTestId('inbox-count-approvals').innerText(), '2');
  assert.equal(await page.getByTestId('inbox-count-questions').innerText(), '3');
  assert.equal(await page.getByTestId('inbox-count-deliveries').innerText(), '2');

  const approvalCard = page.getByTestId('inbox-item-approval-app-1');
  await approvalCard.getByText('lab-gpu-01', { exact: true }).waitFor();
  await approvalCard.getByText('Online', { exact: true }).waitFor();
  await approvalCard.getByText('lake build Proof.Main && go test ./internal/hub/...', { exact: true }).waitFor();
  await approvalCard.getByText('/repo/lean-proof', { exact: true }).waitFor();
  await approvalCard.getByText(/Verify formal proof compilation/).waitFor();
  await approvalCard.getByText(/app-1/).waitFor();

  const blockingQuestionCard = page.getByTestId('inbox-item-question-q-block');
  await blockingQuestionCard.getByText('build-box-02', { exact: true }).waitFor();
  await blockingQuestionCard.getByText('Offline', { exact: true }).waitFor();
  await blockingQuestionCard.getByText('Blocking', { exact: true }).waitFor();
  await blockingQuestionCard.getByText('Codex A', { exact: true }).waitFor();
  await blockingQuestionCard.getByText(/Which legacy bearer token fallback/).waitFor();

  const nonBlockingQuestionCard = page.getByTestId('inbox-item-question-q-nonblock');
  await nonBlockingQuestionCard.getByText('Non-blocking', { exact: true }).waitFor();
  await nonBlockingQuestionCard.getByText('Claude A', { exact: true }).waitFor();
  await nonBlockingQuestionCard.getByText('2 questions', { exact: true }).waitFor();
  await nonBlockingQuestionCard.getByText('+1 more', { exact: true }).waitFor();

  const deliveryCard1 = page.getByTestId('inbox-item-delivery-del-1');
  await deliveryCard1.getByText('v3', { exact: true }).waitFor();
  await deliveryCard1.getByText('a1b2c3d4', { exact: true }).waitFor();
  await deliveryCard1.getByText(/proj-alpha/).waitFor();
  await deliveryCard1.getByText(/task-42/).waitFor();
  assert.equal(await page.getByTestId('inbox-open-delivery-run-del-1').count(), 1);
  assert.equal(await page.getByTestId('inbox-open-delivery-run-del-2').count(), 0, 'delivery with empty runId has no View run button');

  // Strictly zero fake mutation buttons on the Action Inbox page
  const forbiddenButtons = await page.locator('button').evaluateAll((buttons) =>
    buttons
      .map((btn) => btn.textContent?.trim() || '')
      .filter((label) => /^(approve|deny|decline|reject|accept|submit answer)$/i.test(label)),
  );
  assert.deepEqual(forbiddenButtons, [], 'Action Inbox must never render fake mutation buttons');

  await page.getByTestId('inbox-readonly-note').waitFor();
  await page.getByTestId('inbox-unavailable-panel').waitFor();
  // Partial coverage overlap: both approvals-only and questions-only partial runs remain visible in BOTH cards AND unavailable warning panel
  await page.getByTestId('inbox-item-approval-app-partial').waitFor();
  await page.getByTestId('inbox-unavailable-run-run-partial-overlap').waitFor();
  await page.getByTestId('inbox-item-question-q-partial').waitFor();
  await page.getByTestId('inbox-unavailable-run-run-partial-q-overlap').waitFor();
  await page.getByTestId('inbox-unavailable-run-run-offline-1').waitFor();
  await page.getByTestId('inbox-unavailable-run-run-timeout-2').waitFor();
  await page.getByTestId('inbox-more-runs-banner').waitFor();
  await page.getByTestId('inbox-more-deliveries-banner').waitFor();

  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, 'action-inbox-desktop.png'), fullPage: true });
  }

  // Bilingual zh toggle and theme toggle (including Work / 工作 & Assistant / 助手 nav labels)
  await page.getByTestId('inbox-language-toggle').click();
  await page.getByRole('heading', { name: '待办收件箱', exact: true }).waitFor();
  assert.equal((await page.getByTestId('inbox-nav-work').innerText()).trim(), '工作');
  assert.equal((await page.getByTestId('inbox-nav-assistant').innerText()).trim(), '助手');
  await page.getByTestId('inbox-item-approval-app-1').getByText('打开运行以审批', { exact: true }).waitFor();
  await page.getByTestId('inbox-language-toggle').click();
  await page.getByRole('heading', { name: 'Action Inbox', exact: true }).waitFor();
  assert.equal((await page.getByTestId('inbox-nav-work').innerText()).trim(), 'Work');
  assert.equal((await page.getByTestId('inbox-nav-assistant').innerText()).trim(), 'Assistant');

  await page.getByTestId('inbox-theme-toggle').click();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), false);
  await page.getByTestId('inbox-theme-toggle').click();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true);

  // 4. Filter tabs via click AND keyboard (ArrowRight, Tab + Space/Enter, End, Home)
  await page.getByTestId('inbox-tab-approvals').click();
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 2);
  assert.equal(await page.getByTestId('inbox-unavailable-panel').isVisible(), true, 'unavailable warning stays visible while viewing approvals');
  await page.getByTestId('inbox-tab-questions').click();
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 3);
  await page.getByTestId('inbox-tab-deliveries').click();
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 2);
  await page.getByTestId('inbox-tab-all').click();
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 7);

  await page.getByTestId('inbox-tab-all').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByTestId('inbox-tab-approvals').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 2);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'inbox-tab-questions');
  await page.keyboard.press('Space');
  assert.equal(await page.getByTestId('inbox-tab-questions').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 3);
  await page.keyboard.press('End');
  assert.equal(await page.getByTestId('inbox-tab-schedule-issues').getAttribute('aria-selected'), 'true');
  await page.getByTestId('inbox-filter-empty-state').waitFor();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.getByTestId('inbox-tab-deliveries').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 2);
  await page.keyboard.press('Home');
  assert.equal(await page.getByTestId('inbox-tab-all').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 7);

  // Compact desktop 1024x768 geometry + keyboard navigation
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(80);
  await checkDesktopGeometry('compact desktop 1024x768');
  await page.getByTestId('inbox-tab-all').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByTestId('inbox-tab-approvals').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Home');
  assert.equal(await page.getByTestId('inbox-tab-all').getAttribute('aria-selected'), 'true');

  // Keyboard Enter on inbox-nav-work navigates to /work cleanly at compact desktop 1024x768
  await page.getByTestId('inbox-nav-work').focus();
  await page.keyboard.press('Enter');
  await waitUntil(() => new URL(page.url()).pathname === '/work', 'keyboard Enter on inbox-nav-work failed');
  await page.getByTestId('work-nav-inbox').waitFor();
  await page.getByTestId('work-nav-inbox').click();
  await page.getByTestId('inbox-items-list').waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(80);

  // 5. Exact deep-link navigation
  // Approval -> /orchestrate/runs/:id (original run preserved)
  await page.getByTestId('inbox-open-approval-app-1').click();
  await waitUntil(() => new URL(page.url()).pathname === '/orchestrate/runs/run-question-nonblock', 'approval deep link failed');
  await waitUntil(
    () => requestedOrchestrationRunIds.includes('run-question-nonblock'),
    'approval deep link did not load original orchestration run',
  );

  // Question -> /orchestrate/runs/:id (original run preserved)
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-open-question-q-block').click();
  await waitUntil(() => new URL(page.url()).pathname === '/orchestrate/runs/run-question-block', 'question deep link failed');
  await waitUntil(
    () => requestedOrchestrationRunIds.includes('run-question-block'),
    'question deep link did not load original orchestration run',
  );

  // Delivery -> /work/projects/:projectId?task=:taskId&delivery=:deliveryId (keyboard Enter + Project Work focus + TaskExecutionInspector highlight)
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-open-delivery-del-1').focus();
  await page.keyboard.press('Enter');
  await waitUntil(() => {
    const u = new URL(page.url());
    return u.pathname === '/work/projects/proj-alpha' && u.search === '?task=task-42&delivery=del-1';
  }, 'delivery work deep link failed');
  const focusedTask = page.locator('[data-focused-task="true"]');
  await focusedTask.waitFor();
  await page.getByTestId('work-focused-delivery-pill').waitFor();
  assert.match(await page.getByTestId('work-focused-delivery-pill').innerText(), /del-1/);
  await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
  const highlightedDelivery = page.getByTestId('work-delivery-item-del-1');
  await highlightedDelivery.waitFor({ state: 'visible' });
  assert.equal(await highlightedDelivery.getAttribute('data-highlighted-delivery'), 'true');
  await highlightedDelivery.getByTestId('work-highlighted-delivery-badge').waitFor({ state: 'visible' });

  // Delivery View run -> /orchestrate/runs/:runId (original run preserved)
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-open-delivery-run-del-1').click();
  await waitUntil(() => new URL(page.url()).pathname === '/orchestrate/runs/run-del-1', 'delivery run deep link failed');
  await waitUntil(
    () => requestedOrchestrationRunIds.includes('run-del-1'),
    'delivery run deep link did not load original orchestration run',
  );

  // Partial-coverage overlap #1 (approvals-only) -> /orchestrate/runs/run-partial-overlap (original run preserved)
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-open-approval-app-partial').click();
  await waitUntil(() => new URL(page.url()).pathname === '/orchestrate/runs/run-partial-overlap', 'partial-overlap approval deep link failed');
  await waitUntil(
    () => requestedOrchestrationRunIds.includes('run-partial-overlap'),
    'partial-overlap approval deep link did not load original orchestration run',
  );

  // Partial-coverage overlap #2 (questions-only) -> /orchestrate/runs/run-partial-q-overlap (original run preserved)
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-open-question-q-partial').click();
  await waitUntil(() => new URL(page.url()).pathname === '/orchestrate/runs/run-partial-q-overlap', 'partial-overlap question deep link failed');
  await waitUntil(
    () => requestedOrchestrationRunIds.includes('run-partial-q-overlap'),
    'partial-overlap question deep link did not load original orchestration run',
  );

  // Unavailable run -> /orchestrate/runs/:runId (original run preserved)
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-unavailable-run-run-offline-1').click();
  await waitUntil(() => new URL(page.url()).pathname === '/orchestrate/runs/run-offline-1', 'unavailable run deep link failed');
  await waitUntil(
    () => requestedOrchestrationRunIds.includes('run-offline-1'),
    'unavailable run deep link did not load original orchestration run',
  );

  // Truncation banners deep links
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-more-deliveries-link').click();
  await waitUntil(() => new URL(page.url()).pathname === '/work', 'more deliveries link failed');

  // 6. Empty state, 500 error + Retry recovery, and Legacy Hub 404 state
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-items-list').waitFor();

  inboxMode = 'empty';
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-empty-state').waitFor();
  await page.getByText('All clear', { exact: true }).waitFor();

  inboxMode = 'error500';
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-error-state').waitFor();
  assert.equal(await page.getByTestId('inbox-error-state').getAttribute('role'), 'alert');
  await page.getByText('pending runs could not be listed', { exact: true }).waitFor();

  inboxMode = 'populated';
  const beforeRetryFetches = inboxFetchCount;
  await page.getByTestId('inbox-retry-btn').click();
  await page.getByTestId('inbox-items-list').waitFor();
  assert.ok(inboxFetchCount > beforeRetryFetches);
  assert.equal(await page.getByTestId('inbox-error-state').count(), 0);

  inboxMode = 'legacy404';
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-unsupported-state').waitFor();
  assert.equal(await page.getByTestId('inbox-error-state').count(), 0);

  // 7. Mobile viewports: 390x844 and short 390x400 (zero horizontal overflow & >= 44px tap targets)
  inboxMode = 'populated';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-items-list').waitFor();

  const checkMobileGeometry = async (label) => {
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const smallControls = [];
      for (const el of document.querySelectorAll('button, [role="tab"]')) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.height < 44) {
          smallControls.push({
            testId: el.getAttribute('data-testid') || el.textContent?.trim(),
            height: Math.round(rect.height),
          });
        }
      }
      return { overflow, smallControls };
    });
    assert.ok(metrics.overflow <= 0, `${label}: horizontal overflow ${metrics.overflow}px`);
    assert.deepEqual(metrics.smallControls, [], `${label}: controls smaller than 44px: ${JSON.stringify(metrics.smallControls)}`);
  };

  await checkMobileGeometry('mobile 390x844');
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, 'action-inbox-mobile.png'), fullPage: true });
  }

  await page.setViewportSize({ width: 390, height: 400 });
  await page.waitForTimeout(100);
  await checkMobileGeometry('mobile 390x400');

  assert.deepEqual(mutations, [], `zero mutation requests allowed, saw: ${mutations.join(', ')}`);
  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);

  console.log('Action Inbox browser check passed: desktop 1440x900, compact desktop 1024x768, mobile 390x844 & 390x400, 5-surface nav including Work & Assistant, priority ordering, click+keyboard tabs, delivery->project task+inspector & original-run deep links, empty/error/retry/legacy404 states, and strictly zero mutations.');
  await page.close();
} catch (error) {
  if (page && !page.isClosed()) {
    console.error({
      url: page.url(),
      mutations,
      pageErrors,
      consoleErrors,
      visibleText: (await page.locator('body').innerText().catch(() => '')).slice(0, 4000),
    });
  }
  throw error;
} finally {
  await browser.close();
  if (viteProcess) {
    viteProcess.kill('SIGTERM');
  }
  if (staticServer) {
    await staticServer.stop();
  }
}
