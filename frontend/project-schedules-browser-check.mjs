import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

// FIXTURE SUITE — Comprehensive PB-11 Project Scheduling desktop browser verification:
// - Builds Vite production bundle into an isolated /tmp/.../dist (NEVER touches internal/web/static/)
//   or serves TEST_STATIC_DIR if explicitly provided.
// - Verifies 1440x900 & 1024x768 (sidebar open + Requirement/Task inspector open), EN/ZH & Light/Dark,
//   zero horizontal overflow, zero clipped buttons, strict Go DisallowUnknownFields payload shapes,
//   create & run-now idempotency across 503 + page reload via sessionStorage, key rotation on edit,
//   409 PROJECT_SCHEDULE_REQUEST_CONFLICT / REVISION_CONFLICT / PROJECT_SCHEDULE_REVISION_CHANGED /
//   PROJECT_SCHEDULE_PAUSED / PROJECT_SCHEDULE_OCCURRENCE_CLOSED, non-implicit requirementVersion adoption,
//   occurrence history (all 5 states, reasons, timestamps, run links + #promptSeq, cancel, pagination),
//   stale-response protection, archived read-only mode, and older-Hub 404 feature-unavailable vs domain 404.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';
const CREATE_PENDING_STORAGE_KEY = 'codexBridge.projectScheduleCreatePending.v1:usr_qa';
const RUN_NOW_PENDING_STORAGE_KEY = 'codexBridge.projectScheduleRunNowPending.v1:usr_qa';

function resolveExecutablePath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  return existsSync(DEFAULT_CHROMIUM_PATH) ? DEFAULT_CHROMIUM_PATH : undefined;
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      server.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

async function waitUntil(predicate, message = 'condition did not converge', timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(lastError ? `${message} (last error: ${lastError.message})` : message);
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    default:
      return 'application/octet-stream';
  }
}

async function buildIsolatedFrontendBundle(distDir) {
  const viteBin = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');
  await execFileAsync(process.execPath, [viteBin, 'build', '--outDir', distDir, '--emptyOutDir'], {
    cwd: __dirname,
    env: { ...process.env, BROWSER: 'none' },
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function startStaticSpaServer(staticDir) {
  const staticRoot = path.resolve(staticDir);
  const indexHtmlPath = path.join(staticRoot, 'index.html');
  assert.ok(existsSync(indexHtmlPath), `Missing built index.html at ${indexHtmlPath}`);

  const port = await findFreePort();
  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
      const candidate = path.resolve(staticRoot, rel || 'index.html');
      let target = indexHtmlPath;
      if (candidate === staticRoot || candidate.startsWith(`${staticRoot}${path.sep}`)) {
        try {
          const st = await stat(candidate);
          if (st.isFile()) target = candidate;
        } catch {
          // SPA fallback to index.html.
        }
      }
      const data = await readFile(target);
      res.writeHead(200, { 'content-type': contentTypeFor(target) });
      res.end(data);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(`static serve error: ${err.message}`);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${port}`,
    async stop() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function assertAllowedKeys(payload, allowedKeys, contextLabel) {
  assert.ok(
    payload && typeof payload === 'object' && !Array.isArray(payload),
    `${contextLabel}: expected JSON object`,
  );
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(payload)) {
    assert.ok(allowed.has(key), `${contextLabel}: unexpected JSON key "${key}" (Go DisallowUnknownFields)`);
  }
}

function assertExactKeys(payload, expectedKeys, contextLabel) {
  assertAllowedKeys(payload, expectedKeys, contextLabel);
  assert.deepEqual(
    Object.keys(payload).sort(),
    [...expectedKeys].sort(),
    `${contextLabel}: key set mismatch`,
  );
}

async function assertNoHorizontalOverflow(page, label) {
  const dims = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(
    dims.docScrollWidth <= dims.innerWidth + 1 && dims.bodyScrollWidth <= dims.innerWidth + 1,
    `${label}: horizontal overflow detected: ${JSON.stringify(dims)}`,
  );
}

async function assertSchedulesInteractiveNotClipped(page, label) {
  const issues = await page.evaluate(() => {
    const section = document.querySelector('[data-testid="work-schedules-section"]');
    if (!section) return [{ reason: 'missing work-schedules-section' }];
    const secRect = section.getBoundingClientRect();
    const problems = [];
    const controls = Array.from(section.querySelectorAll('button, a'));
    for (const el of controls) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > window.innerWidth + 2 || rect.left < -2) {
        problems.push({
          reason: 'outside-viewport',
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 40),
          rect: { left: Math.round(rect.left), right: Math.round(rect.right) },
          viewport: window.innerWidth,
        });
      }
      if (rect.right > secRect.right + 4) {
        problems.push({
          reason: 'overflows-section',
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 40),
          right: Math.round(rect.right),
          secRight: Math.round(secRect.right),
        });
      }
    }
    return problems;
  });
  assert.deepEqual(issues, [], `${label}: clipped/overflowing controls: ${JSON.stringify(issues)}`);
}

function createFixtureBackend() {
  const now = 1764500000;
  let seq = 10;

  const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const agentMain = {
    id: 'agt_v2',
    name: 'Proof Workstation',
    machineId: 'machine-v2',
    hostname: 'workstation.local',
    online: true,
    workingDirs: ['/workspace/proof-alpha', '/workspace/proof-archive', '/workspace/proof-legacy'],
    lastSeenAt: now,
    capabilities: {
      durableTaskGraph: true,
      projectTasks: 2,
      collaborationTemplates: ['codex-claude-antigravity-v1'],
      orchestration: { codex: readyReview, claude: readyReview, antigravity: readyReview },
    },
  };

  const projects = [
    {
      id: 'prj_main',
      name: 'Formal Proof Schedules',
      description: 'Active project for scheduling verification.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 3600,
    },
    {
      id: 'prj_slow_a',
      name: 'Slow Schedule Project A',
      description: 'Used to verify stale GET /schedules responses never overwrite another project.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 4000,
    },
    {
      id: 'prj_archived',
      name: 'Archived Proof Project',
      description: 'Read-only archived project.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-archive',
      createdAt: now - 5000,
      archivedAt: now - 1200,
    },
    {
      id: 'prj_legacy_hub',
      name: 'Legacy Hub Project',
      description: 'Simulates an older Hub returning plain-text 404 on /schedules.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-legacy',
      createdAt: now - 6000,
    },
    {
      id: 'prj_404_domain',
      name: 'Domain 404 Project',
      description: 'Simulates a current Hub returning JSON 404 NOT_FOUND on /schedules.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-legacy',
      createdAt: now - 7000,
    },
  ];

  const requirementsByProject = new Map([
    [
      'prj_main',
      [
        {
          id: 'req_1',
          projectId: 'prj_main',
          title: 'Core Safety Invariant',
          currentVersion: 1,
          createdAt: now - 3000,
        },
      ],
    ],
    ['prj_slow_a', []],
    [
      'prj_archived',
      [
        {
          id: 'req_arch',
          projectId: 'prj_archived',
          title: 'Frozen Spec',
          currentVersion: 2,
          createdAt: now - 4800,
        },
      ],
    ],
    [
      'prj_legacy_hub',
      [
        {
          id: 'req_leg',
          projectId: 'prj_legacy_hub',
          title: 'Legacy Requirement Still Working',
          currentVersion: 1,
          createdAt: now - 5800,
        },
      ],
    ],
    ['prj_404_domain', []],
  ]);

  const revisionsByRequirement = new Map([
    [
      'req_1',
      [
        {
          requirementId: 'req_1',
          version: 1,
          specification: 'Verify all bounded safety proofs pass under CI.',
          reason: '',
          affectedTaskIds: [],
          createdAt: now - 3000,
        },
      ],
    ],
    [
      'req_arch',
      [
        {
          requirementId: 'req_arch',
          version: 2,
          specification: 'Final archived specification.',
          reason: 'Freeze',
          affectedTaskIds: ['ptk_arch'],
          createdAt: now - 4500,
        },
      ],
    ],
    [
      'req_leg',
      [
        {
          requirementId: 'req_leg',
          version: 1,
          specification: 'Requirements remain functional on older Hubs.',
          reason: '',
          affectedTaskIds: [],
          createdAt: now - 5800,
        },
      ],
    ],
  ]);

  const tasksByProject = new Map([
    [
      'prj_main',
      [
        {
          id: 'ptk_1',
          projectId: 'prj_main',
          requirementId: 'req_1',
          requirementVersion: 1,
          title: 'Verify Invariant Lemmas',
          goal: 'Check every invariant lemma and run verification tests.',
          status: 'ready',
          createdAt: now - 2500,
          updatedAt: now - 2500,
        },
        {
          id: 'ptk_solo',
          projectId: 'prj_main',
          title: 'Nightly Dependency Hygiene',
          goal: 'Audit dependency checksums and workspace cleanliness.',
          status: 'ready',
          createdAt: now - 2400,
          updatedAt: now - 2400,
        },
      ],
    ],
    [
      'prj_slow_a',
      [
        {
          id: 'ptk_slow_a',
          projectId: 'prj_slow_a',
          title: 'Slow Project Task',
          goal: 'Task belonging only to Slow Project A.',
          status: 'ready',
          createdAt: now - 3900,
          updatedAt: now - 3900,
        },
      ],
    ],
    [
      'prj_archived',
      [
        {
          id: 'ptk_arch',
          projectId: 'prj_archived',
          requirementId: 'req_arch',
          requirementVersion: 2,
          title: 'Archived Proof Task',
          goal: 'Frozen task goal.',
          status: 'accepted',
          createdAt: now - 4700,
          updatedAt: now - 4500,
        },
      ],
    ],
    [
      'prj_legacy_hub',
      [
        {
          id: 'ptk_leg',
          projectId: 'prj_legacy_hub',
          requirementId: 'req_leg',
          requirementVersion: 1,
          title: 'Legacy Hub Task',
          goal: 'Tasks remain usable even without scheduling endpoints.',
          status: 'ready',
          createdAt: now - 5700,
          updatedAt: now - 5700,
        },
      ],
    ],
    ['prj_404_domain', []],
  ]);

  const schedulesByProject = new Map([
    [
      'prj_main',
      [
        {
          id: 'psc_main',
          projectId: 'prj_main',
          taskId: 'ptk_1',
          requirementVersion: 1,
          prompt: 'Verify core safety proofs',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: false,
          createdAt: now - 2000,
        },
        {
          id: 'psc_paused',
          projectId: 'prj_main',
          taskId: 'ptk_solo',
          requirementVersion: 0,
          prompt: '',
          maxTurns: 3,
          intervalSeconds: 1800,
          revision: 1,
          enabled: false,
          createdAt: now - 2100,
        },
        {
          id: 'psc_occ_all',
          projectId: 'prj_main',
          taskId: 'ptk_1',
          requirementVersion: 1,
          prompt: 'Run occurrence audit suite',
          maxTurns: 4,
          intervalSeconds: 7200,
          revision: 3,
          enabled: true,
          nextAt: now + 7200,
          createdAt: now - 2200,
        },
        // Extra older schedule served on page 2 when pagination cursor is exercised
        {
          id: 'psc_older_page2',
          projectId: 'prj_main',
          taskId: 'ptk_solo',
          requirementVersion: 0,
          prompt: 'Older paginated schedule',
          maxTurns: 2,
          intervalSeconds: 86400,
          revision: 1,
          enabled: false,
          createdAt: now - 9000,
        },
      ],
    ],
    [
      'prj_slow_a',
      [
        {
          id: 'psc_slow_only',
          projectId: 'prj_slow_a',
          taskId: 'ptk_slow_a',
          requirementVersion: 0,
          prompt: 'Stale schedule from Project A that must never appear in Project B',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 3600,
          createdAt: now - 3500,
        },
      ],
    ],
    [
      'prj_archived',
      [
        {
          id: 'psc_arch_1',
          projectId: 'prj_archived',
          taskId: 'ptk_arch',
          requirementVersion: 2,
          prompt: 'Archived recurring check',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 2,
          enabled: false,
          createdAt: now - 4600,
        },
      ],
    ],
  ]);

  const occurrencesBySchedule = new Map([
    ['psc_main', []],
    ['psc_paused', []],
    [
      'psc_occ_all',
      [
        {
          id: 'pso_pending',
          scheduleId: 'psc_occ_all',
          scheduleRevision: 3,
          scheduledAt: now + 60,
          requirementVersion: 1,
          prompt: 'Run occurrence audit suite',
          maxTurns: 4,
          state: 'pending',
          createdAt: now - 30,
          nextAttemptAt: now + 60,
          attempts: 0,
        },
        {
          id: 'pso_deferred',
          scheduleId: 'psc_occ_all',
          scheduleRevision: 3,
          requirementVersion: 1,
          prompt: 'Run occurrence audit suite',
          maxTurns: 4,
          state: 'deferred',
          reason: 'RUN_ACTIVE',
          createdAt: now - 120,
          nextAttemptAt: now + 45,
          attempts: 1,
        },
        {
          id: 'pso_deferred_offline',
          scheduleId: 'psc_occ_all',
          scheduleRevision: 3,
          scheduledAt: now - 300,
          requirementVersion: 1,
          prompt: 'Run occurrence audit suite',
          maxTurns: 4,
          state: 'deferred',
          reason: 'AGENT_OFFLINE',
          createdAt: now - 300,
          nextAttemptAt: now + 90,
          attempts: 2,
        },
        {
          id: 'pso_accepted',
          scheduleId: 'psc_occ_all',
          scheduleRevision: 2,
          scheduledAt: now - 1000,
          requirementVersion: 1,
          prompt: 'Run occurrence audit suite',
          maxTurns: 4,
          state: 'accepted',
          runId: 'run_acc_1',
          promptSeq: 2,
          createdAt: now - 1000,
          attempts: 1,
        },
        {
          id: 'pso_blocked',
          scheduleId: 'psc_occ_all',
          scheduleRevision: 2,
          scheduledAt: now - 2000,
          requirementVersion: 1,
          prompt: 'Run occurrence audit suite',
          maxTurns: 4,
          state: 'blocked',
          reason: 'PROJECT_TASK_REVISION_CHANGED',
          createdAt: now - 2000,
          attempts: 1,
        },
        {
          id: 'pso_canceled',
          scheduleId: 'psc_occ_all',
          scheduleRevision: 1,
          requirementVersion: 1,
          prompt: '',
          maxTurns: 4,
          state: 'canceled',
          reason: 'CANCELED_BY_OWNER',
          createdAt: now - 3000,
          attempts: 0,
        },
        // Page 2 occurrence served when beforeId is requested
        {
          id: 'pso_older_page2',
          scheduleId: 'psc_occ_all',
          scheduleRevision: 1,
          scheduledAt: now - 5000,
          requirementVersion: 1,
          prompt: 'Older paginated occurrence',
          maxTurns: 4,
          state: 'accepted',
          runId: 'run_acc_1',
          promptSeq: 1,
          createdAt: now - 5000,
          attempts: 1,
        },
      ],
    ],
    [
      'psc_arch_1',
      [
        {
          id: 'pso_arch_pending',
          scheduleId: 'psc_arch_1',
          scheduleRevision: 2,
          scheduledAt: now - 4300,
          requirementVersion: 2,
          prompt: 'Archived pending slot',
          maxTurns: 2,
          state: 'pending',
          createdAt: now - 4300,
          nextAttemptAt: now - 4200,
          attempts: 0,
        },
        {
          id: 'pso_arch_accepted',
          scheduleId: 'psc_arch_1',
          scheduleRevision: 2,
          scheduledAt: now - 4500,
          requirementVersion: 2,
          prompt: 'Archived accepted run',
          maxTurns: 2,
          state: 'accepted',
          runId: 'run_arch_1',
          promptSeq: 5,
          createdAt: now - 4500,
          attempts: 1,
        },
      ],
    ],
  ]);

  const orchestrationRuns = new Map([
    [
      'run_acc_1',
      {
        id: 'run_acc_1',
        agentId: 'agt_v2',
        title: 'Verify Invariant Lemmas',
        cwd: '/workspace/proof-alpha',
        prompt: 'Run occurrence audit suite',
        mode: 'collaboration',
        executionMode: 'bounded',
        status: 'completed',
        createdAt: now - 1000,
        updatedAt: now - 900,
      },
    ],
    [
      'run_race_settled',
      {
        id: 'run_race_settled',
        agentId: 'agt_v2',
        title: 'Verify Invariant Lemmas',
        cwd: '/workspace/proof-alpha',
        prompt: 'Run occurrence audit suite',
        mode: 'collaboration',
        executionMode: 'bounded',
        status: 'running',
        createdAt: now - 10,
        updatedAt: now - 5,
      },
    ],
    [
      'run_arch_1',
      {
        id: 'run_arch_1',
        agentId: 'agt_v2',
        title: 'Archived Proof Task',
        cwd: '/workspace/proof-archive',
        prompt: 'Archived accepted run',
        mode: 'collaboration',
        executionMode: 'bounded',
        status: 'completed',
        createdAt: now - 4500,
        updatedAt: now - 4400,
      },
    ],
  ]);

  // Idempotency registries mirroring Go SQLite UNIQUE constraints
  const createRequestRegistry = new Map(); // `${projectId}:${requestId}` -> { digest, scheduleId }
  const runNowRequestRegistry = new Map(); // `${scheduleId}:${requestId}` -> { expectedRevision, occurrence }

  const calls = {
    scheduleListGets: [],
    occurrenceListGets: [],
    createPosts: [],
    patchCalls: [],
    runNowPosts: [],
    cancelPosts: [],
  };

  // Fault injection controls
  const faults = {
    createDropAfterCommitOnce: false,
    createFail503WithoutCommitOnce: false,
    createNextConflictCode: null,
    runNowDropAfterCommitOnce: false,
    runNowNextConflictCode: null,
    runNowSettleImmediatelyToAcceptedOnce: null,
    cancelNextClosedToRunId: null,
    holdProjectSchedulesGetFor: null,
    heldProjectSchedulesResolvers: [],
    holdOccurrencesGetForSchedule: null,
    heldOccurrencesResolvers: [],
    paginateSchedulesAt: 3, // prj_main returns page of 3 + cursor when > 3
    paginateOccurrencesAt: 6, // psc_occ_all returns page of 6 + cursor when > 6
  };

  function findProject(projectId) {
    return projects.find((p) => p.id === projectId) || null;
  }

  function findSchedule(projectId, scheduleId) {
    const list = schedulesByProject.get(projectId) || [];
    return list.find((s) => s.id === scheduleId) || null;
  }

  function paginateList(list, beforeId, pageSize) {
    let start = 0;
    if (beforeId) {
      const idx = list.findIndex((item) => item.id === beforeId);
      start = idx >= 0 ? idx + 1 : list.length;
    }
    const slice = list.slice(start, start + pageSize);
    const hasMore = start + pageSize < list.length;
    return {
      items: structuredClone(slice),
      nextBeforeId: hasMore && slice.length > 0 ? slice[slice.length - 1].id : '',
    };
  }

  async function handleApi(route) {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const rawBody = req.postData();

    const errorJson = (status, code, message) =>
      route.fulfill({ status, json: { code, message } });

    if (pathname === '/api/me' && method === 'GET') {
      return route.fulfill({
        json: { user: { id: 'usr_qa', username: 'qaowner', role: 'admin' } },
      });
    }
    if (pathname === '/api/agents' && method === 'GET') {
      return route.fulfill({ json: { agents: [structuredClone(agentMain)] } });
    }
    if (pathname === '/api/sessions' && method === 'GET') {
      return route.fulfill({ json: { sessions: [] } });
    }
    if (pathname === '/api/inbox' && method === 'GET') {
      return route.fulfill({ json: { approvals: [], inputs: [], deliveries: [], routes: [] } });
    }
    if (pathname === '/api/assistant/dispatch-policy' && method === 'GET') {
      return route.fulfill({ json: { policy: { paused: false, revision: 1 } } });
    }
    if (pathname === '/api/orchestrations' && method === 'GET') {
      return route.fulfill({
        json: { runs: Array.from(orchestrationRuns.values()).map((r) => structuredClone(r)) },
      });
    }
    const orchRunMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)$/);
    if (orchRunMatch && method === 'GET') {
      const run = orchestrationRuns.get(decodeURIComponent(orchRunMatch[1]));
      if (!run) return errorJson(404, 'NOT_FOUND', 'run not found');
      return route.fulfill({ json: { run: structuredClone(run), events: [] } });
    }
    const orchEventsMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)\/(events|progress|interactions|approvals|user-inputs)$/);
    if (orchEventsMatch && method === 'GET') {
      return route.fulfill({ json: { events: [], requests: [], items: [] } });
    }

    // Projects
    if (pathname === '/api/projects' && method === 'GET') {
      return route.fulfill({ json: { projects: structuredClone(projects), nextBeforeId: '' } });
    }

    const projectDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(projectDetailMatch[1]);
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      return route.fulfill({
        json: {
          project: structuredClone(project),
          requirements: structuredClone(requirementsByProject.get(projectId) || []),
          tasks: structuredClone(tasksByProject.get(projectId) || []),
          nextRequirementBeforeId: '',
          nextTaskBeforeId: '',
        },
      });
    }

    const reqHistoryMatch = pathname.match(/^\/api\/projects\/([^/]+)\/requirements\/([^/]+)$/);
    if (reqHistoryMatch && method === 'GET') {
      const projectId = decodeURIComponent(reqHistoryMatch[1]);
      const reqId = decodeURIComponent(reqHistoryMatch[2]);
      const reqItem = (requirementsByProject.get(projectId) || []).find((r) => r.id === reqId);
      if (!reqItem) return errorJson(404, 'NOT_FOUND', 'requirement not found');
      return route.fulfill({
        json: {
          requirement: structuredClone(reqItem),
          revisions: structuredClone(revisionsByRequirement.get(reqId) || []),
          nextBeforeVersion: 0,
        },
      });
    }

    const taskDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
    if (taskDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(taskDetailMatch[1]);
      const taskId = decodeURIComponent(taskDetailMatch[2]);
      const project = findProject(projectId);
      const task = (tasksByProject.get(projectId) || []).find((t) => t.id === taskId);
      if (!project || !task) return errorJson(404, 'NOT_FOUND', 'task not found');
      return route.fulfill({
        json: {
          task: {
            id: task.id,
            projectId: task.projectId,
            title: task.title,
            goal: task.goal,
            requirementId: task.requirementId || '',
            requirementVersion: task.requirementVersion || 0,
            archived: Boolean(project.archivedAt && project.archivedAt > 0),
            runId: '',
            runRequirementVersion: 0,
            lastPromptSeq: 0,
            deliveryCandidate: null,
          },
        },
      });
    }

    const taskDeliveriesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries$/);
    if (taskDeliveriesMatch && method === 'GET') {
      return route.fulfill({ json: { deliveries: [], nextBeforeId: '' } });
    }

    const knowledgeCandidatesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/knowledge-candidates$/);
    if (knowledgeCandidatesMatch && method === 'GET') {
      return route.fulfill({ json: { candidates: [], nextBeforeId: '' } });
    }

    // --- PB-11 Project Schedules Endpoints ---
    const schedulesListMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules$/);
    if (schedulesListMatch && method === 'GET') {
      const projectId = decodeURIComponent(schedulesListMatch[1]);
      const beforeId = url.searchParams.get('beforeId') || '';
      calls.scheduleListGets.push({ projectId, beforeId });

      if (projectId === 'prj_legacy_hub') {
        return route.fulfill({
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          body: '404 page not found\n',
        });
      }
      if (projectId === 'prj_404_domain') {
        return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      }

      if (faults.holdProjectSchedulesGetFor === projectId) {
        await new Promise((resolve) => faults.heldProjectSchedulesResolvers.push(resolve));
      }

      const list = schedulesByProject.get(projectId) || [];
      const pageSize =
        projectId === 'prj_main' && faults.paginateSchedulesAt > 0
          ? faults.paginateSchedulesAt
          : 50;
      const page = paginateList(list, beforeId, pageSize);
      return route.fulfill({
        status: 200,
        json: { schedules: page.items, nextBeforeId: page.nextBeforeId },
      });
    }

    if (schedulesListMatch && method === 'POST') {
      const projectId = decodeURIComponent(schedulesListMatch[1]);
      const body = req.postDataJSON();
      assertExactKeys(
        body,
        [
          'taskId',
          'requirementVersion',
          'prompt',
          'maxTurns',
          'intervalSeconds',
          'enabled',
          'requestId',
        ],
        `POST ${pathname}`,
      );
      assert.equal(typeof body.requestId, 'string');
      assert.ok(
        body.requestId.startsWith('pscr_') && Buffer.byteLength(body.requestId, 'utf8') <= 128,
        `create requestId must start with pscr_ and be <= 128 bytes: ${body.requestId}`,
      );
      assert.equal(typeof body.requirementVersion, 'number');
      assert.ok(Number.isInteger(body.requirementVersion) && body.requirementVersion >= 0);
      assert.ok(Number.isInteger(body.maxTurns) && body.maxTurns >= 1 && body.maxTurns <= 12);
      assert.ok(Number.isInteger(body.intervalSeconds) && body.intervalSeconds >= 1);
      assert.equal(typeof body.enabled, 'boolean');
      calls.createPosts.push({ projectId, body: structuredClone(body) });

      if (faults.createFail503WithoutCommitOnce) {
        faults.createFail503WithoutCommitOnce = false;
        return errorJson(503, 'STORE_ERROR', 'simulated transient 503 before commit');
      }

      if (faults.createNextConflictCode) {
        const code = faults.createNextConflictCode;
        faults.createNextConflictCode = null;
        return errorJson(409, code, `simulated create conflict: ${code}`);
      }

      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      if (project.archivedAt && project.archivedAt > 0) {
        return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      }

      const task = (tasksByProject.get(projectId) || []).find((t) => t.id === body.taskId);
      if (!task) return errorJson(404, 'NOT_FOUND', 'task not found');

      const regKey = `${projectId}:${body.requestId}`;
      const digest = JSON.stringify({
        taskId: body.taskId,
        requirementVersion: body.requirementVersion,
        prompt: String(body.prompt).trim(),
        maxTurns: body.maxTurns,
        intervalSeconds: body.intervalSeconds,
        enabled: body.enabled,
      });

      const existingReg = createRequestRegistry.get(regKey);
      if (existingReg) {
        if (existingReg.digest !== digest) {
          return errorJson(
            409,
            'PROJECT_SCHEDULE_REQUEST_CONFLICT',
            'the request id belongs to a different schedule',
          );
        }
        const existingSched = findSchedule(projectId, existingReg.scheduleId);
        return route.fulfill({ status: 200, json: { schedule: structuredClone(existingSched) } });
      }

      const taskVersion = typeof task.requirementVersion === 'number' ? task.requirementVersion : 0;
      if (taskVersion !== body.requirementVersion) {
        return errorJson(409, 'REVISION_CONFLICT', 'the requirement has a newer version');
      }

      const createdAt = now + seq++;
      const created = {
        id: `psc_created_${seq}`,
        projectId,
        taskId: body.taskId,
        requirementVersion: body.requirementVersion,
        prompt: String(body.prompt).trim(),
        maxTurns: body.maxTurns,
        intervalSeconds: body.intervalSeconds,
        revision: 1,
        enabled: body.enabled,
        ...(body.enabled ? { nextAt: createdAt + body.intervalSeconds } : {}),
        createdAt,
      };
      const list = schedulesByProject.get(projectId) || [];
      list.unshift(created);
      schedulesByProject.set(projectId, list);
      occurrencesBySchedule.set(created.id, []);
      createRequestRegistry.set(regKey, { digest, scheduleId: created.id });

      if (faults.createDropAfterCommitOnce) {
        faults.createDropAfterCommitOnce = false;
        return errorJson(503, 'STORE_ERROR', 'simulated dropped response after commit');
      }

      return route.fulfill({ status: 201, json: { schedule: structuredClone(created) } });
    }

    const scheduleItemMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules\/([^/]+)$/);
    if (scheduleItemMatch && method === 'PATCH') {
      const projectId = decodeURIComponent(scheduleItemMatch[1]);
      const scheduleId = decodeURIComponent(scheduleItemMatch[2]);
      const body = req.postDataJSON();
      assertAllowedKeys(
        body,
        [
          'expectedRevision',
          'requirementVersion',
          'prompt',
          'maxTurns',
          'intervalSeconds',
          'enabled',
        ],
        `PATCH ${pathname}`,
      );
      assert.ok(
        Number.isInteger(body.expectedRevision) && body.expectedRevision >= 1,
        `PATCH ${pathname}: expectedRevision must be >= 1`,
      );
      calls.patchCalls.push({ projectId, scheduleId, body: structuredClone(body) });

      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      if (project.archivedAt && project.archivedAt > 0) {
        return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      }
      const sched = findSchedule(projectId, scheduleId);
      if (!sched) return errorJson(404, 'NOT_FOUND', 'schedule not found');
      if (body.expectedRevision !== sched.revision) {
        return errorJson(409, 'PROJECT_SCHEDULE_REVISION_CHANGED', 'the schedule has changed');
      }

      const next = structuredClone(sched);
      if (body.requirementVersion !== undefined) next.requirementVersion = body.requirementVersion;
      if (body.prompt !== undefined) next.prompt = String(body.prompt).trim();
      if (body.maxTurns !== undefined) next.maxTurns = body.maxTurns;
      if (body.intervalSeconds !== undefined) next.intervalSeconds = body.intervalSeconds;
      if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);

      next.revision = sched.revision + 1;
      if (!next.enabled) {
        delete next.nextAt;
      } else if (!sched.enabled || next.intervalSeconds !== sched.intervalSeconds) {
        next.nextAt = now + seq++ + next.intervalSeconds;
      }

      const list = schedulesByProject.get(projectId) || [];
      const idx = list.findIndex((s) => s.id === scheduleId);
      list[idx] = next;
      return route.fulfill({ status: 200, json: { schedule: structuredClone(next) } });
    }

    const occListMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/schedules\/([^/]+)\/occurrences$/,
    );
    if (occListMatch && method === 'GET') {
      const projectId = decodeURIComponent(occListMatch[1]);
      const scheduleId = decodeURIComponent(occListMatch[2]);
      const beforeId = url.searchParams.get('beforeId') || '';
      calls.occurrenceListGets.push({ projectId, scheduleId, beforeId });

      if (faults.holdOccurrencesGetForSchedule === scheduleId) {
        faults.holdOccurrencesGetForSchedule = null;
        const staleSnapshot = structuredClone(occurrencesBySchedule.get(scheduleId) || []);
        await new Promise((resolve) => faults.heldOccurrencesResolvers.push(resolve));
        return route.fulfill({
          status: 200,
          json: { occurrences: staleSnapshot, nextBeforeId: '' },
        });
      }

      const list = occurrencesBySchedule.get(scheduleId) || [];
      const pageSize =
        scheduleId === 'psc_occ_all' && faults.paginateOccurrencesAt > 0
          ? faults.paginateOccurrencesAt
          : 50;
      const page = paginateList(list, beforeId, pageSize);
      return route.fulfill({
        status: 200,
        json: { occurrences: page.items, nextBeforeId: page.nextBeforeId },
      });
    }

    const runNowMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules\/([^/]+)\/run-now$/);
    if (runNowMatch && method === 'POST') {
      const projectId = decodeURIComponent(runNowMatch[1]);
      const scheduleId = decodeURIComponent(runNowMatch[2]);
      const body = req.postDataJSON();
      assertExactKeys(body, ['requestId', 'expectedRevision'], `POST ${pathname}`);
      assert.ok(
        typeof body.requestId === 'string' &&
          body.requestId.startsWith('psrn_') &&
          Buffer.byteLength(body.requestId, 'utf8') <= 128,
        `run-now requestId must start with psrn_ and be <= 128 bytes: ${body.requestId}`,
      );
      calls.runNowPosts.push({ projectId, scheduleId, body: structuredClone(body) });

      if (faults.runNowNextConflictCode) {
        const code = faults.runNowNextConflictCode;
        faults.runNowNextConflictCode = null;
        return errorJson(409, code, `simulated run-now conflict: ${code}`);
      }

      const sched = findSchedule(projectId, scheduleId);
      if (!sched) return errorJson(404, 'NOT_FOUND', 'schedule not found');

      const regKey = `${scheduleId}:${body.requestId}`;
      const existing = runNowRequestRegistry.get(regKey);
      if (existing) {
        if (existing.expectedRevision !== body.expectedRevision) {
          return errorJson(409, 'PROJECT_SCHEDULE_REVISION_CHANGED', 'the schedule has changed');
        }
        return route.fulfill({
          status: 200,
          json: { occurrence: structuredClone(existing.occurrence) },
        });
      }

      if (sched.revision !== body.expectedRevision) {
        return errorJson(409, 'PROJECT_SCHEDULE_REVISION_CHANGED', 'the schedule has changed');
      }
      if (!sched.enabled) {
        return errorJson(409, 'PROJECT_SCHEDULE_PAUSED', 'the schedule is paused');
      }

      const occ = {
        id: `pso_manual_${seq++}`,
        scheduleId,
        scheduleRevision: sched.revision,
        requirementVersion: sched.requirementVersion,
        prompt: sched.prompt,
        maxTurns: sched.maxTurns,
        state: 'pending',
        createdAt: now + seq,
        nextAttemptAt: now + seq,
        attempts: 0,
      };
      const pendingResponseOcc = structuredClone(occ);
      const fastAccept = faults.runNowSettleImmediatelyToAcceptedOnce;
      if (fastAccept) {
        faults.runNowSettleImmediatelyToAcceptedOnce = null;
        occ.state = 'accepted';
        occ.runId = fastAccept.runId;
        occ.promptSeq = fastAccept.promptSeq;
        occ.attempts = 1;
        delete occ.nextAttemptAt;
      }
      const occList = occurrencesBySchedule.get(scheduleId) || [];
      occList.unshift(occ);
      occurrencesBySchedule.set(scheduleId, occList);
      runNowRequestRegistry.set(regKey, { expectedRevision: body.expectedRevision, occurrence: occ });

      if (faults.runNowDropAfterCommitOnce) {
        faults.runNowDropAfterCommitOnce = false;
        return errorJson(503, 'STORE_ERROR', 'simulated dropped response after run-now commit');
      }

      return route.fulfill({ status: 202, json: { occurrence: pendingResponseOcc } });
    }

    const cancelMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/schedules\/([^/]+)\/occurrences\/([^/]+)\/cancel$/,
    );
    if (cancelMatch && method === 'POST') {
      assert.ok(!rawBody || rawBody.length === 0, `POST ${pathname} must send an empty body`);
      const projectId = decodeURIComponent(cancelMatch[1]);
      const scheduleId = decodeURIComponent(cancelMatch[2]);
      const occurrenceId = decodeURIComponent(cancelMatch[3]);
      calls.cancelPosts.push({ projectId, scheduleId, occurrenceId });

      const occList = occurrencesBySchedule.get(scheduleId) || [];
      const occ = occList.find((o) => o.id === occurrenceId);
      if (!occ) return errorJson(404, 'NOT_FOUND', 'occurrence not found');

      if (faults.cancelNextClosedToRunId) {
        const settledRunId = faults.cancelNextClosedToRunId;
        faults.cancelNextClosedToRunId = null;
        occ.state = 'accepted';
        occ.runId = settledRunId;
        occ.promptSeq = 4;
        delete occ.reason;
        delete occ.nextAttemptAt;
        return errorJson(
          409,
          'PROJECT_SCHEDULE_OCCURRENCE_CLOSED',
          'the occurrence is no longer waiting for dispatch',
        );
      }

      if (occ.state !== 'pending' && occ.state !== 'deferred' && occ.state !== 'canceled') {
        return errorJson(
          409,
          'PROJECT_SCHEDULE_OCCURRENCE_CLOSED',
          'the occurrence is no longer waiting for dispatch',
        );
      }
      occ.state = 'canceled';
      occ.reason = 'CANCELED_BY_OWNER';
      delete occ.nextAttemptAt;
      return route.fulfill({ status: 200, json: { occurrence: structuredClone(occ) } });
    }

    throw new Error(`Unhandled API request in project-schedules fixture: ${method} ${pathname}${url.search}`);
  }

  function handleWebSocket(ws) {
    ws.onMessage(() => {});
  }

  return {
    now,
    projects,
    requirementsByProject,
    tasksByProject,
    schedulesByProject,
    occurrencesBySchedule,
    calls,
    faults,
    findSchedule,
    handleApi,
    handleWebSocket,
  };
}

async function main() {
  console.log('[FIXTURE] Starting PB-11 Project Scheduling desktop browser suite...');
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'proofbuddy-schedules-browser-'));
  const distDir = path.join(tempDir, 'dist');
  let staticServer = null;
  let browser = null;

  const pageErrors = [];
  const unexpectedConsoleErrors = [];
  let expectedStatuses = new Set();

  const withExpectedHttpStatuses = async (statuses, fn) => {
    const prev = expectedStatuses;
    expectedStatuses = new Set(statuses);
    try {
      const result = await fn();
      await new Promise((resolve) => setTimeout(resolve, 80));
      return result;
    } finally {
      expectedStatuses = prev;
    }
  };

  try {
    const serveDir = (process.env.TEST_STATIC_DIR || '').trim() || distDir;
    if (!process.env.TEST_STATIC_DIR) {
      await buildIsolatedFrontendBundle(distDir);
    }
    staticServer = await startStaticSpaServer(serveDir);

    const executablePath = resolveExecutablePath();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
    });

    const fixture = createFixtureBackend();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const match = text.match(/Failed to load resource: the server responded with a status of (\d{3})\b/);
      if (match && expectedStatuses.has(Number(match[1]))) return;
      unexpectedConsoleErrors.push(text);
    });

    await page.addInitScript(() => {
      if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
      if (!localStorage.getItem('codexBridge.language')) {
        localStorage.setItem('codexBridge.language', 'en');
      }
      if (!localStorage.getItem('codexBridge.theme')) {
        localStorage.setItem('codexBridge.theme', 'light');
      }
    });

    await page.route('**/api/**', (route) => fixture.handleApi(route));
    await page.routeWebSocket('**/ws/**', (ws) => fixture.handleWebSocket(ws));

    // =========================================================================
    // 1. Desktop Layout (1440x900 & 1024x768), Inspectors, Filters, EN/ZH & Light/Dark
    // =========================================================================
    await page.goto(`${staticServer.url}/work/projects/prj_main`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-schedules-section').waitFor({ state: 'visible' });
    await page.getByTestId('work-requirements-section').waitFor({ state: 'visible' });
    await page.getByTestId('work-tasks-section').waitFor({ state: 'visible' });
    await page.getByTestId('work-schedule-item-psc_main').waitFor({ state: 'visible' });

    await assertNoHorizontalOverflow(page, '1440x900 Schedules default');
    await assertSchedulesInteractiveNotClipped(page, '1440x900 Schedules default');

    // Open Requirement inspector on the right at 1440x900 & 1024x768
    await page.getByTestId('work-requirement-item-req_1').click();
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1440x900 with Requirement inspector open');
    await assertSchedulesInteractiveNotClipped(page, '1440x900 with Requirement inspector open');

    // Contextual Selected Requirement filter pill
    await page.getByTestId('work-schedule-filter-selected-req').click();
    assert.equal(await page.getByTestId('work-schedule-item-psc_main').count(), 1);
    assert.equal(await page.getByTestId('work-schedule-item-psc_paused').count(), 0);
    await page.getByTestId('work-schedule-filter-selected-req').click();
    assert.equal(await page.getByTestId('work-schedule-item-psc_paused').count(), 1);

    await page.setViewportSize({ width: 1024, height: 768 });
    await assertNoHorizontalOverflow(page, '1024x768 with Requirement inspector open');
    await assertSchedulesInteractiveNotClipped(page, '1024x768 with Requirement inspector open');

    // Open Task Execution inspector on the right at 1024x768 & 1440x900 + Selected Task filter pill
    await page.getByTestId('work-task-inspect-ptk_1').click();
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1024x768 with Task inspector open');
    await assertSchedulesInteractiveNotClipped(page, '1024x768 with Task inspector open');

    await page.getByTestId('work-schedule-filter-selected-task').click();
    assert.equal(await page.getByTestId('work-schedule-item-psc_main').count(), 1);
    assert.equal(await page.getByTestId('work-schedule-item-psc_paused').count(), 0);
    await page.getByTestId('work-schedule-filter-selected-task').click();

    // Status filter pills (Enabled / Paused / All)
    await page.getByTestId('work-schedule-filter-enabled').click();
    assert.equal(await page.getByTestId('work-schedule-item-psc_occ_all').count(), 1);
    assert.equal(await page.getByTestId('work-schedule-item-psc_main').count(), 0);
    await page.getByTestId('work-schedule-filter-paused').click();
    assert.equal(await page.getByTestId('work-schedule-item-psc_main').count(), 1);
    assert.equal(await page.getByTestId('work-schedule-item-psc_occ_all').count(), 0);
    await page.getByTestId('work-schedule-filter-all').click();

    await page.setViewportSize({ width: 1440, height: 900 });
    await assertNoHorizontalOverflow(page, '1440x900 with Task inspector open');

    // Close inspector & reopen sidebar if auto-yielded at 1024x768, then verify EN/ZH + Light/Dark zero-refetch
    await page.getByTestId('work-task-inspector-close').click();
    if (!(await page.getByTestId('shell-lang-toggle').isVisible())) {
      await page.getByTestId('work-desktop-sidebar-toggle').click();
      await page.getByTestId('shell-lang-toggle').waitFor({ state: 'visible' });
    }
    const getsBeforeToggle = fixture.calls.scheduleListGets.length;
    await page.getByTestId('shell-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-schedules-section').innerText()).includes('项目定时计划'),
    );
    await assertNoHorizontalOverflow(page, '1440x900 ZH Light');
    await page.getByTestId('shell-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')));
    await assertNoHorizontalOverflow(page, '1440x900 ZH Dark');
    await page.getByTestId('shell-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-schedules-section').innerText()).includes('Project Schedules'),
    );
    await page.getByTestId('shell-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')));
    assert.equal(
      fixture.calls.scheduleListGets.length,
      getsBeforeToggle,
      'language/theme switching must NOT trigger schedule refetches',
    );
    console.log(
      '[pass][FIXTURE] 1. Desktop 1440x900 & 1024x768 layout (with Requirement/Task inspectors), filter pills, EN/ZH & Light/Dark zero-refetch verified',
    );

    // =========================================================================
    // 2. Create Schedule Flow, Validation, Idempotent 503 + Reload Replay,
    //    Key Rotation on Edit, 409 REQUEST_CONFLICT & 409 REVISION_CONFLICT
    // =========================================================================
    await page.getByTestId('work-task-schedule-ptk_1').click();
    await page.getByTestId('work-schedule-create-form').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-schedule-create-task').inputValue(), 'ptk_1');
    assert.equal(
      await page.getByTestId('work-schedule-create-req-version').getAttribute('data-version'),
      '1',
    );
    assert.equal(await page.getByTestId('work-schedule-create-enabled').isChecked(), false);

    // Friendly interval presets & custom units + exact seconds summary
    await page.getByTestId('work-schedule-create-preset-15m').click();
    assert.ok(
      (await page.getByTestId('work-schedule-create-interval-summary').innerText()).includes(
        'Every 15 minutes (900s)',
      ),
    );
    await page.getByTestId('work-schedule-create-preset-6h').click();
    assert.ok(
      (await page.getByTestId('work-schedule-create-interval-summary').innerText()).includes(
        'Every 6 hours (21,600s)',
      ),
    );
    await page.getByTestId('work-schedule-create-interval-unit').selectOption('seconds');
    await page.getByTestId('work-schedule-create-interval-value').fill('90');
    assert.ok(
      (await page.getByTestId('work-schedule-create-interval-summary').innerText()).includes(
        'Every 90 seconds',
      ),
    );

    // Bounded maxTurns 1..12 validation rejects 0 and 13 (zero POST sent!)
    const postsBeforeInvalid = fixture.calls.createPosts.length;
    await page.getByTestId('work-schedule-create-max-turns').fill('0');
    await page.getByTestId('work-schedule-create-submit').click();
    assert.equal(fixture.calls.createPosts.length, postsBeforeInvalid, 'maxTurns=0 must not POST');
    assert.equal(
      await page.getByTestId('work-schedule-create-max-turns').evaluate((el) => el.checkValidity()),
      false,
    );

    await page.getByTestId('work-schedule-create-max-turns').fill('13');
    await page.getByTestId('work-schedule-create-submit').click();
    assert.equal(fixture.calls.createPosts.length, postsBeforeInvalid, 'maxTurns=13 must not POST');
    assert.equal(
      await page.getByTestId('work-schedule-create-max-turns').evaluate((el) => el.checkValidity()),
      false,
    );

    // Standalone v0 task creation with blank prompt (uses task goal) & default enabled=false
    await page.getByTestId('work-schedule-create-task').selectOption('ptk_solo');
    assert.equal(
      await page.getByTestId('work-schedule-create-req-version').getAttribute('data-version'),
      '0',
    );
    await page.getByTestId('work-schedule-create-preset-15m').click();
    await page.getByTestId('work-schedule-create-max-turns').fill('2');
    await page.getByTestId('work-schedule-create-prompt').fill('   ');
    await page.getByTestId('work-schedule-create-submit').click();
    await page.getByTestId('work-schedule-create-result').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-create-result').getAttribute('data-replayed'),
      'false',
    );
    const soloCreateCall = fixture.calls.createPosts.at(-1);
    assert.equal(soloCreateCall.body.taskId, 'ptk_solo');
    assert.equal(soloCreateCall.body.requirementVersion, 0);
    assert.equal(soloCreateCall.body.prompt, '');
    assert.equal(soloCreateCall.body.intervalSeconds, 900);
    assert.equal(soloCreateCall.body.maxTurns, 2);
    assert.equal(soloCreateCall.body.enabled, false);
    assert.ok(soloCreateCall.body.requestId.startsWith('pscr_'));

    // Create idempotency & reload recovery: drop 503 AFTER server commits
    fixture.faults.createDropAfterCommitOnce = true;
    await page.getByTestId('work-schedule-create-toggle').click();
    await page.getByTestId('work-schedule-create-task').selectOption('ptk_1');
    await page.getByTestId('work-schedule-create-preset-1h').click();
    await page.getByTestId('work-schedule-create-max-turns').fill('4');
    await page.getByTestId('work-schedule-create-prompt').fill('Idempotent create check');
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-schedule-create-submit').click();
      await page.getByTestId('work-schedule-create-uncertain-banner').waitFor({ state: 'visible' });
    });
    const preservedCreateKey = (
      await page.getByTestId('work-schedule-create-pending-request-id').innerText()
    ).trim();
    assert.ok(preservedCreateKey.startsWith('pscr_'));
    const storedCreateRaw = await page.evaluate(
      (k) => window.sessionStorage.getItem(k),
      CREATE_PENDING_STORAGE_KEY,
    );
    assert.ok(storedCreateRaw && storedCreateRaw.includes(preservedCreateKey));

    // Reload page: pending key restored from sessionStorage with ZERO auto-POST
    const postsBeforeReload = fixture.calls.createPosts.length;
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-schedule-create-uncertain-banner').waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByTestId('work-schedule-create-pending-request-id').innerText()).trim(),
      preservedCreateKey,
    );
    assert.equal(fixture.calls.createPosts.length, postsBeforeReload, 'reload must not auto-POST');

    // Click Retry Same Create Request -> replays EXACT same requestId -> 200 replay & clears storage
    await page.getByTestId('work-schedule-create-retry-same-btn').click();
    await page.getByTestId('work-schedule-create-result').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-create-result').getAttribute('data-replayed'),
      'true',
    );
    const replayCreateCall = fixture.calls.createPosts.at(-1);
    assert.equal(replayCreateCall.body.requestId, preservedCreateKey);
    assert.equal(replayCreateCall.body.prompt, 'Idempotent create check');
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), CREATE_PENDING_STORAGE_KEY),
      null,
      'successful replay must clear pending create storage',
    );

    // Editing form after uncertain failure generates a FRESH requestId
    fixture.faults.createFail503WithoutCommitOnce = true;
    await page.getByTestId('work-schedule-create-toggle').click();
    await page.getByTestId('work-schedule-create-task').selectOption('ptk_1');
    await page.getByTestId('work-schedule-create-prompt').fill('First draft before edit');
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-schedule-create-submit').click();
      await page.getByTestId('work-schedule-create-uncertain-banner').waitFor({ state: 'visible' });
    });
    const firstKey = (
      await page.getByTestId('work-schedule-create-pending-request-id').innerText()
    ).trim();
    await page.getByTestId('work-schedule-create-prompt').fill('Edited draft rotates key');
    await page.getByTestId('work-schedule-create-submit').click();
    await page.getByTestId('work-schedule-create-result').waitFor({ state: 'visible' });
    const rotatedCreateCall = fixture.calls.createPosts.at(-1);
    assert.notEqual(rotatedCreateCall.body.requestId, firstKey);
    assert.ok(rotatedCreateCall.body.requestId.startsWith('pscr_'));

    // 409 PROJECT_SCHEDULE_REQUEST_CONFLICT preserves draft & clears pending key
    fixture.faults.createNextConflictCode = 'PROJECT_SCHEDULE_REQUEST_CONFLICT';
    await page.getByTestId('work-schedule-create-toggle').click();
    await page.getByTestId('work-schedule-create-task').selectOption('ptk_1');
    await page.getByTestId('work-schedule-create-prompt').fill('Draft kept on conflict');
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-schedule-create-submit').click();
      await page.getByTestId('work-schedule-create-error').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-schedule-create-error').getAttribute('data-error-code'),
      'PROJECT_SCHEDULE_REQUEST_CONFLICT',
    );
    assert.equal(
      await page.getByTestId('work-schedule-create-prompt').inputValue(),
      'Draft kept on conflict',
    );
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), CREATE_PENDING_STORAGE_KEY),
      null,
    );

    // 409 REVISION_CONFLICT on create: server bumps ptk_1 to v2 -> UI refreshes tasks, keeps v1 pinned, requires explicit Adopt v2!
    const ptk1 = fixture.tasksByProject.get('prj_main').find((t) => t.id === 'ptk_1');
    ptk1.requirementVersion = 2;
    fixture.requirementsByProject.get('prj_main')[0].currentVersion = 2;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-schedule-create-submit').click();
      await page.getByTestId('work-schedule-create-adopt-version-btn').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-schedule-create-req-version').getAttribute('data-version'),
      '1',
      'create form must NOT silently adopt v2 on 409 REVISION_CONFLICT',
    );
    assert.equal(
      await page.getByTestId('work-schedule-create-prompt').inputValue(),
      'Draft kept on conflict',
    );
    await page.getByTestId('work-schedule-create-adopt-version-btn').click();
    assert.equal(
      await page.getByTestId('work-schedule-create-req-version').getAttribute('data-version'),
      '2',
    );
    await page.getByTestId('work-schedule-create-submit').click();
    await page.getByTestId('work-schedule-create-result').waitFor({ state: 'visible' });
    assert.equal(fixture.calls.createPosts.at(-1).body.requirementVersion, 2);
    console.log(
      '[pass][FIXTURE] 2. Create flow (v0/vN, interval UI, maxTurns validation, 503+reload replay, key rotation, 409 REQUEST_CONFLICT & explicit REVISION_CONFLICT adopt) verified',
    );

    // =========================================================================
    // 3. Per-Schedule Display, Drift Guard, Quick Toggle, Inline Edit,
    //    Dirty Refresh Safety & 409 PROJECT_SCHEDULE_REVISION_CHANGED Recovery
    // =========================================================================
    // ptk_1 is now v2 while psc_main authorizes v1 -> drift warning must appear!
    // Load all schedules so psc_main is visible even after creations
    fixture.faults.paginateSchedulesAt = 50;
    await page.getByTestId('work-schedules-refresh-btn').click();
    await page.getByTestId('work-schedule-item-psc_main').waitFor({ state: 'visible' });
    await page.getByTestId('work-schedule-drift-psc_main').waitFor({ state: 'visible' });
    assert.ok(
      (await page.getByTestId('work-schedule-drift-psc_main').innerText()).includes('v1 → v2'),
    );

    // Quick Enable MUST NOT implicitly adopt requirementVersion: 2
    await page.getByTestId('work-schedule-toggle-enabled-psc_main').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-schedule-status-psc_main').getAttribute('data-schedule-enabled')) ===
      'true',
    );
    const enablePatch = fixture.calls.patchCalls.at(-1);
    assert.deepEqual(enablePatch.body, { expectedRevision: 1, enabled: true });
    assert.equal('requirementVersion' in enablePatch.body, false);
    await page.getByTestId('work-schedule-next-at-psc_main').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-schedule-drift-psc_main').count(), 1);

    // Inline Edit WITHOUT checking adopt checkbox keeps requirementVersion omitted
    await page.getByTestId('work-schedule-edit-btn-psc_main').click();
    await page.getByTestId('work-schedule-edit-form-psc_main').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-edit-adopt-version-psc_main').isChecked(),
      false,
    );
    await page.getByTestId('work-schedule-edit-interval-value-psc_main').fill('30');
    await page.getByTestId('work-schedule-edit-interval-unit-psc_main').selectOption('minutes');
    await page.getByTestId('work-schedule-edit-prompt-psc_main').fill('Updated without adopting v2');
    await page.getByTestId('work-schedule-edit-save-psc_main').click();
    await page.getByTestId('work-schedule-edit-form-psc_main').waitFor({ state: 'detached' });
    const editNoAdoptPatch = fixture.calls.patchCalls.at(-1);
    assert.deepEqual(editNoAdoptPatch.body, {
      expectedRevision: 2,
      intervalSeconds: 1800,
      prompt: 'Updated without adopting v2',
    });
    assert.equal('requirementVersion' in editNoAdoptPatch.body, false);
    assert.ok((await page.getByTestId('work-schedule-revision-psc_main').innerText()).includes('rev 3'));

    // Dirty edit survives background refresh & 409 PROJECT_SCHEDULE_REVISION_CHANGED conflict recovery
    await page.getByTestId('work-schedule-edit-btn-psc_main').click();
    await page.getByTestId('work-schedule-edit-prompt-psc_main').fill('Draft that survives conflict');
    await page.getByTestId('work-schedule-edit-max-turns-psc_main').fill('5');

    // Background refresh with same revision (nextAt ticked) MUST NOT clobber dirty draft
    const mainSchedObj = fixture.findSchedule('prj_main', 'psc_main');
    mainSchedObj.nextAt = (mainSchedObj.nextAt || fixture.now) + 120;
    await page.getByTestId('work-refresh-btn').click();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      await page.getByTestId('work-schedule-edit-prompt-psc_main').inputValue(),
      'Draft that survives conflict',
    );
    assert.equal(await page.getByTestId('work-schedule-edit-max-turns-psc_main').inputValue(), '5');

    // Concurrent server edit moves psc_main to rev 4 (auto-paused) -> Save triggers 409 conflict banner
    mainSchedObj.revision = 4;
    mainSchedObj.enabled = false;
    delete mainSchedObj.nextAt;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-schedule-edit-save-psc_main').click();
      await page.getByTestId('work-schedule-edit-conflict-psc_main').waitFor({ state: 'visible' });
    });
    // Draft preserved verbatim!
    assert.equal(
      await page.getByTestId('work-schedule-edit-prompt-psc_main').inputValue(),
      'Draft that survives conflict',
    );
    assert.equal(await page.getByTestId('work-schedule-edit-max-turns-psc_main').inputValue(), '5');
    assert.ok(
      (await page.getByTestId('work-schedule-edit-conflict-retry-psc_main').innerText()).includes(
        'rev 4',
      ),
    );
    // Retry my draft on rev 4 -> succeeds on rev 4 -> rev 5, STILL without implicitly adopting v2!
    await page.getByTestId('work-schedule-edit-conflict-retry-psc_main').click();
    await page.getByTestId('work-schedule-edit-form-psc_main').waitFor({ state: 'detached' });
    const rebasedPatch = fixture.calls.patchCalls.at(-1);
    assert.equal(rebasedPatch.body.expectedRevision, 4);
    assert.equal(rebasedPatch.body.prompt, 'Draft that survives conflict');
    assert.equal(rebasedPatch.body.maxTurns, 5);
    assert.equal('requirementVersion' in rebasedPatch.body, false);
    assert.ok((await page.getByTestId('work-schedule-revision-psc_main').innerText()).includes('rev 5'));

    // Test "Load server version" resets cleanly after another 409 conflict
    await page.getByTestId('work-schedule-edit-btn-psc_main').click();
    await page.getByTestId('work-schedule-edit-prompt-psc_main').fill('Discardable local edit');
    const mainSchedRev5 = fixture.findSchedule('prj_main', 'psc_main');
    mainSchedRev5.revision = 6;
    mainSchedRev5.prompt = 'Server prompt at rev 6';
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-schedule-edit-save-psc_main').click();
      await page.getByTestId('work-schedule-edit-conflict-psc_main').waitFor({ state: 'visible' });
    });
    await page.getByTestId('work-schedule-edit-conflict-reload-psc_main').click();
    await page.getByTestId('work-schedule-edit-conflict-psc_main').waitFor({ state: 'detached' });
    assert.equal(
      await page.getByTestId('work-schedule-edit-prompt-psc_main').inputValue(),
      'Server prompt at rev 6',
    );

    // Regression (Defect 2): Checking adopt for v2 MUST automatically reset to unchecked when
    // a background workspace refresh advances the task from v2 -> v3, so saving other edits
    // never silently adopts v3 without explicit user re-confirmation!
    await page.getByTestId('work-schedule-edit-adopt-version-psc_main').check();
    assert.equal(
      await page.getByTestId('work-schedule-edit-adopt-version-psc_main').isChecked(),
      true,
    );
    ptk1.requirementVersion = 3;
    fixture.requirementsByProject.get('prj_main')[0].currentVersion = 3;
    await page.getByTestId('work-refresh-btn').click();
    await waitUntil(async () => {
      const checked = await page
        .getByTestId('work-schedule-edit-adopt-version-psc_main')
        .isChecked();
      const formText = await page.getByTestId('work-schedule-edit-form-psc_main').innerText();
      return checked === false && formText.includes('(v3)');
    }, 'adopt checkbox did not reset to unchecked and update to (v3) on background task bump');

    // Saving another edit now MUST NOT silently send requirementVersion: 3
    await page
      .getByTestId('work-schedule-edit-prompt-psc_main')
      .fill('Saved after v3 bump without re-checking adopt');
    await page.getByTestId('work-schedule-edit-save-psc_main').click();
    await page.getByTestId('work-schedule-edit-form-psc_main').waitFor({ state: 'detached' });
    const postBumpPatch = fixture.calls.patchCalls.at(-1);
    assert.deepEqual(postBumpPatch.body, {
      expectedRevision: 6,
      prompt: 'Saved after v3 bump without re-checking adopt',
    });
    assert.equal('requirementVersion' in postBumpPatch.body, false);
    assert.ok((await page.getByTestId('work-schedule-drift-psc_main').innerText()).includes('v1 → v3'));

    // Explicit re-check of adopt checkbox adopts v3 and clears drift!
    await page.getByTestId('work-schedule-edit-btn-psc_main').click();
    await page.getByTestId('work-schedule-edit-adopt-version-psc_main').check();
    await page.getByTestId('work-schedule-edit-save-psc_main').click();
    await page.getByTestId('work-schedule-edit-form-psc_main').waitFor({ state: 'detached' });
    const adoptPatch = fixture.calls.patchCalls.at(-1);
    assert.deepEqual(adoptPatch.body, { expectedRevision: 7, requirementVersion: 3 });
    assert.equal(await page.getByTestId('work-schedule-drift-psc_main').count(), 0);
    assert.ok((await page.getByTestId('work-schedule-auth-version-psc_main').innerText()).includes('v3'));
    console.log(
      '[pass][FIXTURE] 3. Per-schedule edit, non-implicit drift guard, v2->v3 adopt checkbox reset, dirty-refresh safety, 409 conflict retry/reload & explicit v3 adoption verified',
    );

    // =========================================================================
    // 4. Manual Run-Now Flow (paused disabled, psrn_ prefix, 503 + reload replay,
    //    409 REVISION_CHANGED & 409 PAUSED, & unexpanded fast-accepted regression)
    // =========================================================================
    assert.equal(await page.getByTestId('work-schedule-run-now-psc_paused').isDisabled(), true);
    assert.ok(
      (await page.getByTestId('work-schedule-run-now-psc_paused').getAttribute('title'))?.length > 0,
    );

    // Run-now on enabled psc_main (currently rev 8, enabled: true) with dropped 503 AFTER commit
    fixture.faults.runNowDropAfterCommitOnce = true;
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-schedule-run-now-psc_main').click();
      await page.getByTestId('work-schedule-run-now-uncertain-psc_main').waitFor({ state: 'visible' });
    });
    const preservedRunNowKey = (
      await page.getByTestId('work-schedule-run-now-key-psc_main').innerText()
    ).trim();
    assert.ok(preservedRunNowKey.startsWith('psrn_'));
    const storedRunNowRaw = await page.evaluate(
      (k) => window.sessionStorage.getItem(k),
      RUN_NOW_PENDING_STORAGE_KEY,
    );
    assert.ok(storedRunNowRaw && storedRunNowRaw.includes(preservedRunNowKey));

    // Reload page -> uncertain run-now banner restored from sessionStorage with ZERO auto-POST
    const runNowPostsBeforeReload = fixture.calls.runNowPosts.length;
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-schedule-run-now-uncertain-psc_main').waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByTestId('work-schedule-run-now-key-psc_main').innerText()).trim(),
      preservedRunNowKey,
    );
    assert.equal(fixture.calls.runNowPosts.length, runNowPostsBeforeReload);

    // Click Retry -> replays exact (requestId, expectedRevision) -> 200 replay, clears storage, updates occurrences
    await page.getByTestId('work-schedule-run-now-retry-psc_main').click();
    await page.getByTestId('work-schedule-run-now-result-psc_main').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-run-now-result-psc_main').getAttribute('data-replayed'),
      'true',
    );
    assert.equal(fixture.calls.runNowPosts.at(-1).body.requestId, preservedRunNowKey);
    assert.equal(fixture.calls.runNowPosts.at(-1).body.expectedRevision, 8);
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), RUN_NOW_PENDING_STORAGE_KEY),
      null,
    );
    await page.getByTestId('work-schedule-occurrences-psc_main').waitFor({ state: 'visible' });

    // 409 PROJECT_SCHEDULE_REVISION_CHANGED & 409 PROJECT_SCHEDULE_PAUSED clear pending key & refresh
    fixture.faults.runNowNextConflictCode = 'PROJECT_SCHEDULE_REVISION_CHANGED';
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-schedule-run-now-psc_main').click();
      await page.getByTestId('work-schedule-error-psc_main').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-schedule-error-psc_main').getAttribute('data-error-code'),
      'PROJECT_SCHEDULE_REVISION_CHANGED',
    );
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), RUN_NOW_PENDING_STORAGE_KEY),
      null,
    );

    fixture.faults.runNowNextConflictCode = 'PROJECT_SCHEDULE_PAUSED';
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-schedule-run-now-psc_main').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('work-schedule-error-psc_main').getAttribute('data-error-code')) ===
          'PROJECT_SCHEDULE_PAUSED',
      );
    });
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), RUN_NOW_PENDING_STORAGE_KEY),
      null,
    );

    // Regression (Defect 1): On a schedule whose occurrences have NOT been expanded/loaded yet,
    // trigger run-now returning 202 pending while the immediate GET /occurrences returns the SAME
    // occurrence ID already transitioned to accepted (with runId & promptSeq). Verify the fresher
    // accepted state is NOT clobbered back to pending and NO stale Cancel button renders!
    await page.getByTestId('work-schedule-toggle-enabled-psc_paused').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-schedule-status-psc_paused').getAttribute('data-schedule-enabled')) ===
      'true',
    );
    assert.equal(
      await page.getByTestId('work-schedule-occurrences-psc_paused').count(),
      0,
      'psc_paused occurrences must start unexpanded/unloaded for Regression 1',
    );
    fixture.faults.runNowSettleImmediatelyToAcceptedOnce = {
      runId: 'run_acc_1',
      promptSeq: 7,
    };
    const fastAcceptRespPromise = page.waitForResponse(
      (res) =>
        res.url().endsWith('/api/projects/prj_main/schedules/psc_paused/run-now') &&
        res.request().method() === 'POST',
    );
    await page.getByTestId('work-schedule-run-now-psc_paused').click();
    const fastAcceptResp = await fastAcceptRespPromise;
    assert.equal(fastAcceptResp.status(), 202);
    const fastAcceptInitialOcc = (await fastAcceptResp.json()).occurrence;
    assert.equal(fastAcceptInitialOcc.state, 'pending');
    const fastAcceptOccId = fastAcceptInitialOcc.id;

    await page.getByTestId('work-schedule-occurrences-psc_paused').waitFor({ state: 'visible' });
    await waitUntil(
      async () =>
        (await page
          .getByTestId(`work-schedule-occurrence-state-${fastAcceptOccId}`)
          .getAttribute('data-occurrence-state')) === 'accepted',
      'fresher server accepted occurrence was clobbered back to pending',
    );
    assert.equal(
      await page
        .getByTestId(`work-schedule-occurrence-run-link-${fastAcceptOccId}`)
        .getAttribute('href'),
      '/orchestrate/runs/run_acc_1',
    );
    assert.equal(
      (
        await page.getByTestId(`work-schedule-occurrence-prompt-seq-${fastAcceptOccId}`).innerText()
      ).trim(),
      '#7',
    );
    assert.equal(
      await page.getByTestId(`work-schedule-occurrence-cancel-${fastAcceptOccId}`).count(),
      0,
      'accepted occurrence must NOT show a stale Cancel button',
    );
    console.log(
      '[pass][FIXTURE] 4. Manual run-now (paused disabled, psrn_ key, 503+reload replay, 409 REVISION_CHANGED & PAUSED, & unexpanded 202-pending->GET-accepted regression) verified',
    );

    // =========================================================================
    // 5. Occurrence History (All 5 States, Reasons, Cancel, 409 CLOSED Race,
    //    Accepted Run Link + #promptSeq SPA Nav, Occurrences & Schedules Pagination)
    // =========================================================================
    await page.getByTestId('work-schedule-occurrences-toggle-psc_occ_all').click();
    await page.getByTestId('work-schedule-occurrences-psc_occ_all').waitFor({ state: 'visible' });

    for (const [occId, state] of [
      ['pso_pending', 'pending'],
      ['pso_deferred', 'deferred'],
      ['pso_deferred_offline', 'deferred'],
      ['pso_accepted', 'accepted'],
      ['pso_blocked', 'blocked'],
      ['pso_canceled', 'canceled'],
    ]) {
      assert.equal(
        await page
          .getByTestId(`work-schedule-occurrence-state-${occId}`)
          .getAttribute('data-occurrence-state'),
        state,
        `expected ${occId} state=${state}`,
      );
    }

    // Check localized reasons & raw code pills
    assert.ok((await page.getByTestId('work-schedule-occurrence-reason-pso_deferred').innerText()).includes('RUN_ACTIVE'));
    assert.ok((await page.getByTestId('work-schedule-occurrence-reason-pso_deferred_offline').innerText()).includes('AGENT_OFFLINE'));
    assert.ok((await page.getByTestId('work-schedule-occurrence-reason-pso_blocked').innerText()).includes('PROJECT_TASK_REVISION_CHANGED'));
    assert.ok((await page.getByTestId('work-schedule-occurrence-reason-pso_canceled').innerText()).includes('CANCELED_BY_OWNER'));

    // Cancel button ONLY on pending & deferred
    assert.equal(await page.getByTestId('work-schedule-occurrence-cancel-pso_pending').count(), 1);
    assert.equal(await page.getByTestId('work-schedule-occurrence-cancel-pso_deferred').count(), 1);
    assert.equal(await page.getByTestId('work-schedule-occurrence-cancel-pso_accepted').count(), 0);
    assert.equal(await page.getByTestId('work-schedule-occurrence-cancel-pso_blocked').count(), 0);
    assert.equal(await page.getByTestId('work-schedule-occurrence-cancel-pso_canceled').count(), 0);

    // Cancel pending -> updates to canceled
    await page.getByTestId('work-schedule-occurrence-cancel-pso_pending').click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId('work-schedule-occurrence-state-pso_pending')
          .getAttribute('data-occurrence-state')) === 'canceled',
    );
    assert.ok(
      (await page.getByTestId('work-schedule-occurrence-reason-pso_pending').innerText()).includes(
        'CANCELED_BY_OWNER',
      ),
    );

    // Cancel race returning 409 PROJECT_SCHEDULE_OCCURRENCE_CLOSED -> refreshes to show settled accepted occurrence!
    fixture.faults.cancelNextClosedToRunId = 'run_race_settled';
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-schedule-occurrence-cancel-pso_deferred').click();
      await page.getByTestId('work-schedule-occurrence-error-pso_deferred').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page
        .getByTestId('work-schedule-occurrence-error-pso_deferred')
        .getAttribute('data-error-code'),
      'PROJECT_SCHEDULE_OCCURRENCE_CLOSED',
    );
    await waitUntil(
      async () =>
        (await page
          .getByTestId('work-schedule-occurrence-state-pso_deferred')
          .getAttribute('data-occurrence-state')) === 'accepted',
    );
    assert.equal(
      await page.getByTestId('work-schedule-occurrence-run-link-pso_deferred').getAttribute('href'),
      '/orchestrate/runs/run_race_settled',
    );
    assert.equal(
      (await page.getByTestId('work-schedule-occurrence-prompt-seq-pso_deferred').innerText()).trim(),
      '#4',
    );

    // Occurrence pagination (beforeId)
    await page.getByTestId('work-schedule-occurrences-load-more-psc_occ_all').click();
    await page.getByTestId('work-schedule-occurrence-pso_older_page2').waitFor({ state: 'visible' });

    // Accepted run link + #promptSeq SPA navigation
    assert.equal(
      await page.getByTestId('work-schedule-occurrence-run-link-pso_accepted').getAttribute('href'),
      '/orchestrate/runs/run_acc_1',
    );
    assert.equal(
      (await page.getByTestId('work-schedule-occurrence-prompt-seq-pso_accepted').innerText()).trim(),
      '#2',
    );
    await page.getByTestId('work-schedule-occurrence-run-link-pso_accepted').click();
    await waitUntil(() => new URL(page.url()).pathname === '/orchestrate/runs/run_acc_1');

    // Return to /work/projects/prj_main and verify schedules pagination (beforeId)
    fixture.faults.paginateSchedulesAt = Math.max(
      1,
      (fixture.schedulesByProject.get('prj_main') || []).length - 1,
    );
    await page.goto(`${staticServer.url}/work/projects/prj_main`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-load-more-schedules-btn').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-schedules-btn').click();
    await page.getByTestId('work-schedule-item-psc_older_page2').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.scheduleListGets.some((c) => c.projectId === 'prj_main' && c.beforeId),
      'expected beforeId cursor query on schedule pagination',
    );
    fixture.faults.paginateSchedulesAt = 50;
    console.log(
      '[pass][FIXTURE] 5. Occurrence history (all 5 states, reasons, cancel, 409 CLOSED race refresh, SPA run link + #promptSeq, occurrences & schedules pagination) verified',
    );

    // =========================================================================
    // 6. Stale Response Protection (Project A -> Project B & Slow Occurrences)
    // =========================================================================
    fixture.faults.holdProjectSchedulesGetFor = 'prj_slow_a';
    await page.getByTestId('work-project-item-prj_slow_a').click();
    await waitUntil(() => fixture.faults.heldProjectSchedulesResolvers.length > 0);
    // Switch immediately to prj_main BEFORE slow response returns
    fixture.faults.holdProjectSchedulesGetFor = null;
    await page.getByTestId('work-project-item-prj_main').click();
    await page.getByTestId('work-schedule-item-psc_main').waitFor({ state: 'visible' });
    // Release stale Project A schedules response
    for (const resolve of fixture.faults.heldProjectSchedulesResolvers.splice(0)) resolve();
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(await page.getByTestId('work-schedule-item-psc_slow_only').count(), 0);
    assert.equal(await page.getByTestId('work-schedule-item-psc_main').count(), 1);

    // Stale occurrence response protection on same schedule:
    // Hold initial GET /occurrences (stale snapshot without pso_fresh_winner), then trigger run-now
    // while the slow GET is still in flight so a newer GET /occurrences overtakes it.
    fixture.faults.holdOccurrencesGetForSchedule = 'psc_main';
    await page.getByTestId('work-schedule-occurrences-toggle-psc_main').click();
    await waitUntil(() => fixture.faults.heldOccurrencesResolvers.length > 0);
    // Add a newer occurrence on server and trigger run-now (whose follow-up GET /occurrences finishes fast)
    fixture.occurrencesBySchedule.get('psc_main').unshift({
      id: 'pso_fresh_winner',
      scheduleId: 'psc_main',
      scheduleRevision: 7,
      requirementVersion: 2,
      prompt: 'Fresh winner occurrence',
      maxTurns: 2,
      state: 'accepted',
      runId: 'run_acc_1',
      promptSeq: 9,
      createdAt: fixture.now + 999,
      attempts: 1,
    });
    await page.getByTestId('work-schedule-run-now-psc_main').click();
    await page.getByTestId('work-schedule-occurrence-pso_fresh_winner').waitFor({ state: 'visible' });
    // Release stale first GET /occurrences (which did NOT have pso_fresh_winner)
    for (const resolve of fixture.faults.heldOccurrencesResolvers.splice(0)) resolve();
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      await page.getByTestId('work-schedule-occurrence-pso_fresh_winner').count(),
      1,
      'stale occurrence GET must not overwrite newer occurrence list',
    );
    console.log('[pass][FIXTURE] 6. Stale-response protection (Project A->B schedules & slow occurrences) verified');

    // =========================================================================
    // 7. Archived Project (Read-Only Schedules & Occurrence History)
    // =========================================================================
    await page.getByTestId('work-project-filter-archived').click();
    await page.getByTestId('work-project-item-prj_archived').click();
    await page.getByTestId('work-schedules-archived-notice').waitFor({ state: 'visible' });
    await page.getByTestId('work-schedule-item-psc_arch_1').waitFor({ state: 'visible' });

    // Zero mutation buttons on archived project
    assert.equal(await page.getByTestId('work-schedule-create-toggle').count(), 0);
    assert.equal(await page.getByTestId('work-schedule-toggle-enabled-psc_arch_1').count(), 0);
    assert.equal(await page.getByTestId('work-schedule-run-now-psc_arch_1').count(), 0);
    assert.equal(await page.getByTestId('work-schedule-edit-btn-psc_arch_1').count(), 0);
    assert.equal(await page.getByTestId('work-task-schedule-ptk_arch').count(), 0);

    // Occurrence history & accepted run link remain readable, and Cancel is hidden even on pending!
    await page.getByTestId('work-schedule-occurrences-toggle-psc_arch_1').click();
    await page.getByTestId('work-schedule-occurrence-pso_arch_pending').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-occurrence-cancel-pso_arch_pending').count(),
      0,
    );
    assert.equal(
      await page
        .getByTestId('work-schedule-occurrence-run-link-pso_arch_accepted')
        .getAttribute('href'),
      '/orchestrate/runs/run_arch_1',
    );
    assert.equal(
      (
        await page.getByTestId('work-schedule-occurrence-prompt-seq-pso_arch_accepted').innerText()
      ).trim(),
      '#5',
    );
    console.log('[pass][FIXTURE] 7. Archived project read-only schedules & occurrence history verified');

    // =========================================================================
    // 8. Older Hub Feature-Unavailable (plain 404) vs Current Hub Domain 404
    // =========================================================================
    await page.getByTestId('work-project-filter-active').click();
    await withExpectedHttpStatuses([404], async () => {
      await page.getByTestId('work-project-item-prj_legacy_hub').click();
      await page.getByTestId('work-schedules-unavailable').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('work-schedules-error').count(), 0);
    assert.equal(await page.getByTestId('work-schedule-create-toggle').count(), 0);
    // Requirements & Tasks remain 100% functional!
    await page.getByTestId('work-requirement-item-req_leg').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-item-ptk_leg').waitFor({ state: 'visible' });

    // Contrast with real Hub 404 { code: 'NOT_FOUND' } -> error banner, NOT unavailable
    await withExpectedHttpStatuses([404], async () => {
      await page.getByTestId('work-project-item-prj_404_domain').click();
      await page.getByTestId('work-schedules-error').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('work-schedules-unavailable').count(), 0);
    assert.equal(
      await page.getByTestId('work-schedules-error').getAttribute('data-error-code'),
      'NOT_FOUND',
    );
    console.log(
      '[pass][FIXTURE] 8. Older Hub plain-text 404 feature-unavailable vs domain 404 NOT_FOUND verified',
    );

    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `Unexpected console errors: ${JSON.stringify(unexpectedConsoleErrors)}`,
    );
    console.log('[PASS] PB-11 Project Scheduling desktop browser suite passed completely.');
  } finally {
    if (browser) await browser.close();
    if (staticServer) await staticServer.stop();
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
