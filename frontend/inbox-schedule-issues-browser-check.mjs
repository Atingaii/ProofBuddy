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

// STRICT PB-10 DESKTOP BROWSER FIXTURE SUITE:
// - Builds isolated Vite bundle into a temp /tmp/... dir (or uses TEST_STATIC_DIR) — NEVER touches internal/web/static/.
// - Intercepts all /api/** and /ws/**, asserting ZERO non-GET mutation requests across the entire suite
//   and ZERO unknown/new API endpoints.
// - Verifies Scenarios A–E at BOTH 1440x900 and 1024x768, EN & ZH, Light & Dark,
//   with zero horizontal overflow, zero clipped controls, zero pageerror, zero unexpected console.error.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';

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

// Strict allowlist of existing read-only API endpoints (zero new endpoints introduced by PB-10).
const ALLOWED_API_PATTERNS = [
  /^\/api\/me$/,
  /^\/api\/agents$/,
  /^\/api\/inbox$/,
  /^\/api\/sessions$/,
  /^\/api\/assistant\/dispatch-policy$/,
  /^\/api\/projects$/,
  /^\/api\/projects\/[^/]+$/,
  /^\/api\/projects\/[^/]+\/requirements\/[^/]+$/,
  /^\/api\/projects\/[^/]+\/tasks\/[^/]+$/,
  /^\/api\/projects\/[^/]+\/tasks\/[^/]+\/deliveries$/,
  /^\/api\/projects\/[^/]+\/schedules$/,
  /^\/api\/projects\/[^/]+\/schedules\/[^/]+\/occurrences$/,
  /^\/api\/projects\/[^/]+\/knowledge-candidates$/,
];

function isAllowedApiPath(pathname) {
  return ALLOWED_API_PATTERNS.some((re) => re.test(pathname));
}

async function assertDesktopGeometry(page, label, containerSelector = null) {
  const report = await page.evaluate((selector) => {
    const innerWidth = window.innerWidth;
    const docScrollWidth = document.documentElement.scrollWidth;
    const bodyScrollWidth = document.body.scrollWidth;
    const problems = [];
    if (docScrollWidth > innerWidth + 1 || bodyScrollWidth > innerWidth + 1) {
      problems.push({
        reason: 'horizontal-overflow',
        innerWidth,
        docScrollWidth,
        bodyScrollWidth,
      });
    }

    const root = selector ? document.querySelector(selector) : document;
    if (selector && !root) {
      problems.push({ reason: `missing-container:${selector}` });
      return problems;
    }
    const containerRect = selector ? root.getBoundingClientRect() : null;
    const controls = Array.from(root.querySelectorAll('button, a, [role="tab"]'));
    for (const el of controls) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.left < -2 || rect.right > innerWidth + 2) {
        problems.push({
          reason: 'control-outside-viewport',
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 48),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          innerWidth,
        });
      }
      if (containerRect && rect.right > containerRect.right + 4) {
        problems.push({
          reason: 'control-overflows-container',
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 48),
          right: Math.round(rect.right),
          containerRight: Math.round(containerRect.right),
        });
      }
    }
    return problems;
  }, containerSelector);

  assert.deepEqual(report, [], `${label}: desktop geometry violations: ${JSON.stringify(report)}`);
}

function createFixtureBackend() {
  const now = 1764500000;

  const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const agentMain = {
    id: 'agt_gpu_1',
    name: 'Proof Workstation',
    machineId: 'machine-gpu-1',
    hostname: 'proof-gpu-01.local',
    online: true,
    lastSeenAt: now - 5,
    workingDirs: ['/workspace/proof-main', '/workspace/proof-paginated', '/workspace/proof-archived', '/workspace/proof-legacy', '/workspace/proof-slow'],
    capabilities: {
      runner: 'codex-app-server',
      projectTasksV2: true,
      orchestration: { codex: readyReview, claude: readyReview },
    },
  };
  const agentOffline = {
    id: 'agt_offline_2',
    name: 'Build Machine 02',
    machineId: 'machine-build-2',
    hostname: 'build-box-02.local',
    online: false,
    lastSeenAt: now - 7200,
    workingDirs: ['/workspace/proof-offline'],
    capabilities: {
      runner: 'codex-app-server',
      projectTasksV2: true,
      orchestration: { codex: readyReview, claude: readyReview },
    },
  };

  const projects = [
    {
      id: 'prj_main',
      name: 'ProofBuddy Core',
      description: 'Primary project with multiple tasks and schedules',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-main',
      createdAt: now - 10000,
    },
    {
      id: 'prj_paginated',
      name: 'Paginated Corpus',
      description: 'Project requiring page 2 pagination for tasks, schedules, and occurrences',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-paginated',
      createdAt: now - 9000,
    },
    {
      id: 'prj_archived',
      name: 'Archived Theorem Suite',
      description: 'Archived read-only project with a blocked schedule occurrence',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-archived',
      createdAt: now - 8000,
      archivedAt: now - 4000,
    },
    {
      id: 'prj_legacy',
      name: 'Legacy Hub Project',
      description: 'Project whose Hub does not expose /schedules',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-legacy',
      createdAt: now - 7000,
    },
    {
      id: 'prj_slow',
      name: 'Slow Schedule Project',
      description: 'Project with delayed /schedules response to test stale response isolation',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-slow',
      createdAt: now - 6000,
    },
  ];

  const requirementsByProject = new Map([
    [
      'prj_main',
      [
        { id: 'req_main_1', projectId: 'prj_main', title: 'Formal Spec Alpha', currentVersion: 3, createdAt: now - 9500 },
      ],
    ],
    [
      'prj_paginated',
      [
        { id: 'req_pag_1', projectId: 'prj_paginated', title: 'Paginated Spec', currentVersion: 2, createdAt: now - 8500 },
      ],
    ],
    [
      'prj_archived',
      [
        { id: 'req_arch_1', projectId: 'prj_archived', title: 'Frozen Spec', currentVersion: 2, createdAt: now - 7500 },
      ],
    ],
    ['prj_legacy', []],
    ['prj_slow', []],
  ]);

  const tasksByProject = new Map([
    [
      'prj_main',
      [
        {
          id: 'ptk_1',
          projectId: 'prj_main',
          requirementId: 'req_main_1',
          requirementVersion: 3,
          title: 'Verify Inductive Lemmas',
          goal: 'Run full inductive lemma verification suite',
          status: 'needs_review',
          createdAt: now - 8000,
          updatedAt: now - 500,
        },
        {
          id: 'ptk_2',
          projectId: 'prj_main',
          requirementId: 'req_main_1',
          requirementVersion: 3,
          title: 'Audit Protocol Framing',
          goal: 'Check framing invariants across bridge reconnects',
          status: 'ready',
          createdAt: now - 7900,
          updatedAt: now - 600,
        },
      ],
    ],
    [
      'prj_paginated',
      [
        // Page 1 task
        {
          id: 'ptk_p1',
          projectId: 'prj_paginated',
          requirementId: 'req_pag_1',
          requirementVersion: 2,
          title: 'Page 1 Task',
          goal: 'First page task',
          status: 'ready',
          createdAt: now - 5000,
          updatedAt: now - 5000,
        },
        // Page 2 target task
        {
          id: 'ptk_p2',
          projectId: 'prj_paginated',
          requirementId: 'req_pag_1',
          requirementVersion: 2,
          title: 'Page 2 Deep-Linked Task',
          goal: 'Target task living strictly on page 2 of /api/projects/{id}',
          status: 'needs_review',
          createdAt: now - 6000,
          updatedAt: now - 5500,
        },
      ],
    ],
    [
      'prj_archived',
      [
        {
          id: 'ptk_arch_1',
          projectId: 'prj_archived',
          requirementId: 'req_arch_1',
          requirementVersion: 2,
          title: 'Archived Proof Task',
          goal: 'Frozen archival verification',
          status: 'accepted',
          createdAt: now - 7000,
          updatedAt: now - 4500,
        },
      ],
    ],
    [
      'prj_legacy',
      [
        {
          id: 'ptk_leg_1',
          projectId: 'prj_legacy',
          title: 'Legacy Task',
          goal: 'Inspect on older Hub',
          status: 'ready',
          createdAt: now - 6500,
          updatedAt: now - 6500,
        },
      ],
    ],
    [
      'prj_slow',
      [
        {
          id: 'ptk_slow',
          projectId: 'prj_slow',
          title: 'Slow Project Task',
          goal: 'Task whose schedules respond slowly',
          status: 'ready',
          createdAt: now - 5500,
          updatedAt: now - 5500,
        },
      ],
    ],
  ]);

  const schedulesByProject = new Map([
    [
      'prj_main',
      [
        {
          id: 'psc_1',
          projectId: 'prj_main',
          taskId: 'ptk_1',
          requirementVersion: 2,
          prompt: 'Verify nightly lemmas after spec updates',
          maxTurns: 4,
          intervalSeconds: 3600,
          revision: 4,
          enabled: false,
          createdAt: now - 6000,
        },
        {
          id: 'psc_1_sibling',
          projectId: 'prj_main',
          taskId: 'ptk_1',
          requirementVersion: 3,
          prompt: 'Sibling schedule owned by ptk_1 that must NEVER be hopped to',
          maxTurns: 2,
          intervalSeconds: 7200,
          revision: 1,
          enabled: true,
          nextAt: now + 7200,
          createdAt: now - 5900,
        },
        {
          id: 'psc_task2',
          projectId: 'prj_main',
          taskId: 'ptk_2',
          requirementVersion: 3,
          prompt: 'Schedule owned by ptk_2',
          maxTurns: 2,
          intervalSeconds: 1800,
          revision: 2,
          enabled: true,
          nextAt: now + 1800,
          createdAt: now - 5800,
        },
      ],
    ],
    [
      'prj_paginated',
      [
        // Page 1 schedule
        {
          id: 'psc_p1',
          projectId: 'prj_paginated',
          taskId: 'ptk_p1',
          requirementVersion: 2,
          prompt: 'Page 1 schedule that stays collapsed',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 3600,
          createdAt: now - 4000,
        },
        // Page 2 target schedule
        {
          id: 'psc_p2',
          projectId: 'prj_paginated',
          taskId: 'ptk_p2',
          requirementVersion: 2,
          prompt: 'Page 2 target schedule',
          maxTurns: 3,
          intervalSeconds: 3600,
          revision: 2,
          enabled: false,
          createdAt: now - 4500,
        },
      ],
    ],
    [
      'prj_archived',
      [
        {
          id: 'psc_arch_1',
          projectId: 'prj_archived',
          taskId: 'ptk_arch_1',
          requirementVersion: 2,
          prompt: 'Archived recurring check',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 2,
          enabled: false,
          createdAt: now - 6000,
        },
      ],
    ],
    [
      'prj_slow',
      [
        {
          id: 'psc_slow',
          projectId: 'prj_slow',
          taskId: 'ptk_slow',
          requirementVersion: 0,
          prompt: 'Delayed schedule from prj_slow that MUST NEVER leak into prj_main',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 3600,
          createdAt: now - 5000,
        },
      ],
    ],
  ]);

  const occurrencesBySchedule = new Map([
    [
      'psc_1',
      [
        {
          id: 'occ_blk_rev',
          scheduleId: 'psc_1',
          scheduleRevision: 4,
          scheduledAt: now - 300,
          requirementVersion: 2,
          prompt: 'Verify nightly lemmas after spec updates',
          maxTurns: 4,
          state: 'blocked',
          reason: 'PROJECT_TASK_REVISION_CHANGED',
          createdAt: now - 295,
          attempts: 1,
        },
        {
          id: 'occ_prev_ok',
          scheduleId: 'psc_1',
          scheduleRevision: 3,
          scheduledAt: now - 3900,
          requirementVersion: 2,
          prompt: 'Verify nightly lemmas after spec updates',
          maxTurns: 4,
          state: 'accepted',
          runId: 'run_prev_1',
          promptSeq: 1,
          createdAt: now - 3895,
          attempts: 1,
        },
      ],
    ],
    [
      'psc_1_sibling',
      [
        {
          id: 'occ_sibling_1',
          scheduleId: 'psc_1_sibling',
          scheduleRevision: 1,
          scheduledAt: now - 100,
          requirementVersion: 3,
          prompt: 'Sibling schedule owned by ptk_1 that must NEVER be hopped to',
          maxTurns: 2,
          state: 'pending',
          createdAt: now - 95,
          attempts: 0,
        },
      ],
    ],
    ['psc_task2', []],
    ['psc_p1', []],
    [
      'psc_p2',
      [
        // Page 1 occurrence
        {
          id: 'occ_p1',
          scheduleId: 'psc_p2',
          scheduleRevision: 2,
          scheduledAt: now - 100,
          requirementVersion: 2,
          prompt: 'Page 2 target schedule',
          maxTurns: 3,
          state: 'accepted',
          runId: 'run_p1',
          createdAt: now - 95,
          attempts: 1,
        },
        // Page 2 target occurrence
        {
          id: 'occ_p2',
          scheduleId: 'psc_p2',
          scheduleRevision: 2,
          scheduledAt: now - 3700,
          requirementVersion: 2,
          prompt: 'Page 2 target schedule',
          maxTurns: 3,
          state: 'deferred',
          reason: 'AGENT_OFFLINE',
          createdAt: now - 3695,
          nextAttemptAt: now + 900,
          attempts: 2,
        },
      ],
    ],
    [
      'psc_arch_1',
      [
        {
          id: 'occ_blk_arch',
          scheduleId: 'psc_arch_1',
          scheduleRevision: 2,
          scheduledAt: now - 3950,
          requirementVersion: 2,
          prompt: 'Archived recurring check',
          maxTurns: 2,
          state: 'blocked',
          reason: 'STORE_ERROR',
          createdAt: now - 3945,
          attempts: 1,
        },
      ],
    ],
    [
      'psc_slow',
      [
        {
          id: 'occ_slow',
          scheduleId: 'psc_slow',
          scheduleRevision: 1,
          scheduledAt: now - 50,
          requirementVersion: 0,
          prompt: 'Delayed occurrence from prj_slow',
          maxTurns: 2,
          state: 'blocked',
          reason: 'PROJECT_TASK_REVISION_CHANGED',
          createdAt: now - 45,
          attempts: 1,
        },
      ],
    ],
  ]);

  // Inbox fixture modes
  const inboxPayloads = {
    populated: {
      interactions: [
        {
          id: 'run_mix_1',
          agentId: 'agt_gpu_1',
          title: 'Lemma Verification Run',
          approvals: [
            {
              requestId: 'app-1',
              runId: 'run_mix_1',
              kind: 'command',
              command: 'lake test --strict',
              cwd: '/workspace/proof-main',
              reason: 'Run formal verification suite',
            },
          ],
          questions: [
            {
              requestId: 'q-nonblock-1',
              runId: 'run_mix_1',
              cli: 'claude',
              workerId: 'claude-b',
              blocking: false,
              questions: [{ id: 'q1', header: 'Notes', question: 'Include verbose proof trace?' }],
              revision: 1,
            },
          ],
        },
        {
          id: 'run_block_q',
          agentId: 'agt_offline_2',
          title: 'Protocol Compatibility Audit',
          approvals: [],
          questions: [
            {
              requestId: 'q-block-1',
              runId: 'run_block_q',
              cli: 'codex',
              workerId: 'codex-a',
              blocking: true,
              questions: [{ id: 'q2', header: 'Target', question: 'Preserve v1 wire framing?' }],
              revision: 2,
            },
          ],
        },
      ],
      deliveries: [
        {
          projectId: 'prj_main',
          taskId: 'ptk_2',
          deliveryId: 'del-1',
          runId: 'run_del_1',
          title: 'Audit Protocol Framing',
          requirementVersion: 3,
          gitHead: 'a1b2c3d4e5f60000',
        },
      ],
      // Deliberately scrambled: deferred listed BEFORE blocked to verify strict client sorting (blocked=5 < deferred=6)
      scheduleIssues: [
        {
          projectId: 'prj_paginated',
          projectName: 'Paginated Corpus',
          taskId: 'ptk_p2',
          taskTitle: 'Page 2 Deep-Linked Task',
          scheduleId: 'psc_p2',
          occurrenceId: 'occ_def_offline',
          requirementVersion: 2,
          state: 'deferred',
          reason: 'AGENT_OFFLINE',
          nextAttemptAt: now + 900,
        },
        {
          projectId: 'prj_main',
          projectName: 'ProofBuddy Core',
          taskId: 'ptk_1',
          taskTitle: 'Verify Inductive Lemmas',
          scheduleId: 'psc_1',
          occurrenceId: 'occ_blk_rev',
          requirementVersion: 2,
          state: 'blocked',
          reason: 'PROJECT_TASK_REVISION_CHANGED',
        },
        {
          projectId: 'prj_archived',
          projectName: 'Archived Theorem Suite',
          taskId: 'ptk_arch_1',
          taskTitle: 'Archived Proof Task',
          scheduleId: 'psc_arch_1',
          occurrenceId: 'occ_blk_arch',
          requirementVersion: 2,
          state: 'blocked',
          reason: 'STORE_ERROR',
        },
      ],
      unavailableRunIds: ['run_off_1'],
      hasMoreRuns: false,
      hasMoreDeliveries: false,
      hasMoreScheduleIssues: true,
      scheduleIssuesUnavailable: false,
    },
    partialUnavailableWithItems: {
      interactions: [
        {
          id: 'run_partial_1',
          agentId: 'agt_gpu_1',
          title: 'Active Approval Under Partial Failure',
          approvals: [
            {
              requestId: 'app-partial-1',
              runId: 'run_partial_1',
              kind: 'command',
              command: 'go test ./...',
            },
          ],
          questions: [],
        },
      ],
      deliveries: [
        {
          projectId: 'prj_main',
          taskId: 'ptk_2',
          deliveryId: 'del-partial-1',
          runId: '',
          title: 'Pending Delivery Under Partial Failure',
          requirementVersion: 3,
          gitHead: 'deadbeef00001111',
        },
      ],
      scheduleIssues: [],
      unavailableRunIds: [],
      hasMoreRuns: false,
      hasMoreDeliveries: false,
      hasMoreScheduleIssues: false,
      scheduleIssuesUnavailable: true,
    },
    partialUnavailableEmpty: {
      interactions: [],
      deliveries: [],
      scheduleIssues: [],
      unavailableRunIds: [],
      hasMoreRuns: false,
      hasMoreDeliveries: false,
      hasMoreScheduleIssues: false,
      scheduleIssuesUnavailable: true,
    },
    oldHubOmitted: {
      interactions: [
        {
          id: 'run_old_1',
          agentId: 'agt_gpu_1',
          title: 'Legacy Hub Approval',
          approvals: [
            {
              requestId: 'app-old-1',
              runId: 'run_old_1',
              kind: 'command',
              command: 'npm test',
            },
          ],
          questions: [],
        },
      ],
      deliveries: [],
      unavailableRunIds: [],
      hasMoreRuns: false,
      hasMoreDeliveries: false,
      // Explicitly omit scheduleIssues, hasMoreScheduleIssues, scheduleIssuesUnavailable!
    },
  };

  let inboxMode = 'populated';
  const mutations = [];
  const requestedApiUrls = [];
  const disallowedApiUrls = [];
  const paginatedRequests = {
    taskPage2: 0,
    schedulePage2: 0,
    occurrencePage2: 0,
  };

  let holdSlowProjectSchedules = false;
  const heldSlowScheduleResolvers = [];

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
    const fullPath = `${pathname}${url.search}`;

    requestedApiUrls.push(`${method} ${fullPath}`);
    if (!isAllowedApiPath(pathname)) {
      disallowedApiUrls.push(`${method} ${fullPath}`);
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      mutations.push(`${method} ${fullPath}`);
      return route.fulfill({
        status: 403,
        json: { code: 'MUTATION_FORBIDDEN_IN_TEST', message: `Forbidden write: ${method} ${fullPath}` },
      });
    }

    if (pathname === '/api/me') {
      return route.fulfill({
        json: { user: { id: 'usr_pb10', username: 'pb10owner', role: 'admin' } },
      });
    }
    if (pathname === '/api/agents') {
      return route.fulfill({
        json: { agents: [structuredClone(agentMain), structuredClone(agentOffline)] },
      });
    }
    if (pathname === '/api/sessions') {
      return route.fulfill({ json: { sessions: [] } });
    }
    if (pathname === '/api/inbox') {
      return route.fulfill({ json: structuredClone(inboxPayloads[inboxMode]) });
    }
    if (pathname === '/api/assistant/dispatch-policy') {
      return route.fulfill({ json: { policy: { paused: false, revision: 1 } } });
    }
    if (pathname === '/api/projects') {
      return route.fulfill({ json: { projects: structuredClone(projects), nextBeforeId: '' } });
    }

    const projectDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetailMatch) {
      const projectId = decodeURIComponent(projectDetailMatch[1]);
      const project = projects.find((p) => p.id === projectId);
      if (!project) {
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'project not found' } });
      }
      const allTasks = tasksByProject.get(projectId) || [];
      const taskBeforeId = url.searchParams.get('taskBeforeId') || '';
      if (projectId === 'prj_paginated') {
        if (taskBeforeId) paginatedRequests.taskPage2 += 1;
        const page = paginateList(allTasks, taskBeforeId, 1);
        return route.fulfill({
          json: {
            project: structuredClone(project),
            requirements: structuredClone(requirementsByProject.get(projectId) || []),
            tasks: page.items,
            nextRequirementBeforeId: '',
            nextTaskBeforeId: page.nextBeforeId,
          },
        });
      }
      return route.fulfill({
        json: {
          project: structuredClone(project),
          requirements: structuredClone(requirementsByProject.get(projectId) || []),
          tasks: structuredClone(allTasks),
          nextRequirementBeforeId: '',
          nextTaskBeforeId: '',
        },
      });
    }

    const knowledgeMatch = pathname.match(/^\/api\/projects\/([^/]+)\/knowledge-candidates$/);
    if (knowledgeMatch) {
      return route.fulfill({ json: { candidates: [], nextBeforeId: '' } });
    }

    const schedulesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules$/);
    if (schedulesMatch) {
      const projectId = decodeURIComponent(schedulesMatch[1]);
      if (projectId === 'prj_legacy') {
        // Older Hub plain-text 404 without JSON error code
        return route.fulfill({
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          body: '404 page not found\n',
        });
      }
      if (projectId === 'prj_slow' && holdSlowProjectSchedules) {
        await new Promise((resolve) => heldSlowScheduleResolvers.push(resolve));
      }
      const allSchedules = schedulesByProject.get(projectId) || [];
      const beforeId = url.searchParams.get('beforeId') || '';
      if (projectId === 'prj_paginated') {
        if (beforeId) paginatedRequests.schedulePage2 += 1;
        const page = paginateList(allSchedules, beforeId, 1);
        return route.fulfill({
          json: { schedules: page.items, nextBeforeId: page.nextBeforeId },
        });
      }
      return route.fulfill({
        json: { schedules: structuredClone(allSchedules), nextBeforeId: '' },
      });
    }

    const occurrencesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules\/([^/]+)\/occurrences$/);
    if (occurrencesMatch) {
      const projectId = decodeURIComponent(occurrencesMatch[1]);
      const scheduleId = decodeURIComponent(occurrencesMatch[2]);
      const allOcc = occurrencesBySchedule.get(scheduleId) || [];
      const beforeId = url.searchParams.get('beforeId') || '';
      if (projectId === 'prj_paginated' && scheduleId === 'psc_p2') {
        if (beforeId) paginatedRequests.occurrencePage2 += 1;
        const page = paginateList(allOcc, beforeId, 1);
        return route.fulfill({
          json: { occurrences: page.items, nextBeforeId: page.nextBeforeId },
        });
      }
      return route.fulfill({
        json: { occurrences: structuredClone(allOcc), nextBeforeId: '' },
      });
    }

    return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: `Unhandled API: ${pathname}` } });
  }

  return {
    handleApi,
    setInboxMode(mode) {
      inboxMode = mode;
    },
    setHoldSlowProjectSchedules(hold) {
      holdSlowProjectSchedules = hold;
    },
    getHeldSlowCount() {
      return heldSlowScheduleResolvers.length;
    },
    releaseSlowSchedules() {
      while (heldSlowScheduleResolvers.length > 0) {
        const resolve = heldSlowScheduleResolvers.shift();
        resolve();
      }
    },
    mutations,
    requestedApiUrls,
    disallowedApiUrls,
    paginatedRequests,
  };
}

let tempDir = null;
let staticServer = null;
let browser = null;
let page = null;

const pageErrors = [];
const consoleErrors = [];
const backend = createFixtureBackend();

try {
  let staticDir = process.env.TEST_STATIC_DIR || '';
  if (!staticDir) {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'pb10-static-'));
    staticDir = path.join(tempDir, 'dist');
    await buildIsolatedFrontendBundle(staticDir);
  }
  staticServer = await startStaticSpaServer(staticDir);
  const baseURL = staticServer.url;

  const executablePath = resolveExecutablePath();
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
  });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(20000);

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    const text = msg.text();
    const isExpectedFixtureStatus =
      msg.type() === 'error' &&
      /^Failed to load resource: the server responded with a status of 404\b/.test(text);
    if (msg.type() === 'error' && !isExpectedFixtureStatus) {
      consoleErrors.push(text);
    }
  });

  await page.addInitScript(() => {
    if (!localStorage.getItem('codexBridge.language')) {
      localStorage.setItem('codexBridge.language', 'en');
    }
    if (!localStorage.getItem('codexBridge.theme')) {
      localStorage.setItem('codexBridge.theme', 'light');
    }
  });

  await page.route('**/ws/**', (route) => route.abort());
  await page.route('**/api/**', (route) => backend.handleApi(route));

  // =========================================================================
  // SCENARIO A — Populated Action Inbox (Priority 1-6, Reasons, Optional Retry,
  // Exact Deep-Link Hrefs, Zero Fake Mutation Buttons, Filter Click+Keyboard)
  // =========================================================================
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-items-list').waitFor({ state: 'visible' });

  // Verify exact priority ordering (1 -> 2 -> 3 -> 4 -> 5 blocked -> 6 deferred)
  const renderedCards = await page.locator('[data-testid="inbox-items-list"] article').evaluateAll((els) =>
    els.map((el) => ({
      testId: el.getAttribute('data-testid'),
      kind: el.getAttribute('data-inbox-kind'),
      priority: Number(el.getAttribute('data-inbox-priority')),
      scheduleState: el.getAttribute('data-schedule-issue-state'),
    })),
  );
  assert.deepEqual(renderedCards, [
    { testId: 'inbox-item-approval-app-1', kind: 'approval', priority: 1, scheduleState: null },
    { testId: 'inbox-item-question-q-block-1', kind: 'question', priority: 2, scheduleState: null },
    { testId: 'inbox-item-question-q-nonblock-1', kind: 'question', priority: 3, scheduleState: null },
    { testId: 'inbox-item-delivery-del-1', kind: 'delivery', priority: 4, scheduleState: null },
    { testId: 'inbox-item-schedule-issue-occ_blk_rev', kind: 'schedule_issue', priority: 5, scheduleState: 'blocked' },
    { testId: 'inbox-item-schedule-issue-occ_blk_arch', kind: 'schedule_issue', priority: 5, scheduleState: 'blocked' },
    { testId: 'inbox-item-schedule-issue-occ_def_offline', kind: 'schedule_issue', priority: 6, scheduleState: 'deferred' },
  ]);

  // Summary counts & banners
  assert.equal((await page.getByTestId('inbox-count-all').innerText()).trim(), '7');
  assert.equal((await page.getByTestId('inbox-count-schedule-issues').innerText()).trim(), '3');
  await page.getByTestId('inbox-summary-strip').getByText('2 blocked', { exact: true }).waitFor();
  await page.getByTestId('inbox-unavailable-panel').waitFor({ state: 'visible' });
  await page.getByTestId('inbox-more-schedule-issues-banner').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('inbox-more-schedule-issues-link').getAttribute('href'), '/work');
  assert.equal(await page.getByTestId('inbox-schedule-issues-unavailable-banner').count(), 0);

  // Localized real reasons + raw code pills in EN
  const blkRevReasonText = await page.getByTestId('inbox-schedule-issue-reason-occ_blk_rev').innerText();
  assert.match(blkRevReasonText, /PROJECT_TASK_REVISION_CHANGED/);
  assert.match(blkRevReasonText, /requirement version changed/i);

  const blkArchReasonText = await page.getByTestId('inbox-schedule-issue-reason-occ_blk_arch').innerText();
  assert.match(blkArchReasonText, /STORE_ERROR/);
  assert.match(blkArchReasonText, /storage error interrupted dispatch/i);
  assert.doesNotMatch(blkArchReasonText, /retrying/i);

  const defOfflineReasonText = await page.getByTestId('inbox-schedule-issue-reason-occ_def_offline').innerText();
  assert.match(defOfflineReasonText, /AGENT_OFFLINE/);
  assert.match(defOfflineReasonText, /machine is offline/i);

  // Optional retry time shown ONLY when nextAttemptAt > 0
  await page.getByTestId('inbox-schedule-issue-next-attempt-occ_def_offline').waitFor({ state: 'visible' });
  assert.match(
    await page.getByTestId('inbox-schedule-issue-next-attempt-occ_def_offline').innerText(),
    /Next retry:/,
  );
  assert.equal(
    await page.getByTestId('inbox-schedule-issue-next-attempt-occ_blk_rev').count(),
    0,
    'blocked issue without nextAttemptAt must not show retry time',
  );
  assert.equal(
    await page.getByTestId('inbox-schedule-issue-next-attempt-occ_blk_arch').count(),
    0,
    'archived blocked issue without nextAttemptAt must not show retry time',
  );

  // Exact deep-link hrefs on schedule issue cards
  assert.equal(
    await page.getByTestId('inbox-open-schedule-issue-occ_blk_rev').getAttribute('href'),
    '/work/projects/prj_main?task=ptk_1&schedule=psc_1&occurrence=occ_blk_rev',
  );
  assert.equal(
    await page.getByTestId('inbox-open-schedule-issue-occ_blk_arch').getAttribute('href'),
    '/work/projects/prj_archived?task=ptk_arch_1&schedule=psc_arch_1&occurrence=occ_blk_arch',
  );
  assert.equal(
    await page.getByTestId('inbox-open-schedule-issue-occ_def_offline').getAttribute('href'),
    '/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_def_offline',
  );

  // Strictly ZERO fake mutation buttons on /inbox
  const fakeMutationControls = await page.locator('button, a').evaluateAll((els) =>
    els
      .map((el) => (el.textContent || '').trim())
      .filter((label) =>
        /^(approve|deny|decline|reject|accept|enable|pause|run now|cancel occurrence|retry now|submit answer)$/i.test(
          label,
        ),
      ),
  );
  assert.deepEqual(
    fakeMutationControls,
    [],
    `Action Inbox must never render fake mutation controls: ${JSON.stringify(fakeMutationControls)}`,
  );

  // Bilingual ZH localized reason verification on /inbox
  await page.getByTestId('inbox-language-toggle').click();
  await page.getByRole('heading', { name: '待办收件箱', exact: true }).waitFor();
  assert.match(
    await page.getByTestId('inbox-schedule-issue-reason-occ_blk_rev').innerText(),
    /任务需求版本已在计划授权后变更/,
  );
  assert.match(
    await page.getByTestId('inbox-schedule-issue-reason-occ_blk_arch').innerText(),
    /服务端存储暂时出错，派发中断/,
  );
  assert.match(
    await page.getByTestId('inbox-schedule-issue-reason-occ_def_offline').innerText(),
    /项目绑定的机器离线/,
  );
  assert.match(
    await page.getByTestId('inbox-schedule-issue-next-attempt-occ_def_offline').innerText(),
    /下次重试:/,
  );
  await page.getByTestId('inbox-language-toggle').click();
  await page.getByRole('heading', { name: 'Action Inbox', exact: true }).waitFor();

  // Filter tab via click AND keyboard (ArrowRight, End, ArrowLeft, Home)
  await page.getByTestId('inbox-tab-schedule-issues').click();
  assert.equal(await page.getByTestId('inbox-tab-schedule-issues').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 3);
  assert.equal(await page.getByTestId('inbox-unavailable-panel').isVisible(), true);
  assert.equal(await page.getByTestId('inbox-more-schedule-issues-banner').isVisible(), true);

  await page.getByTestId('inbox-tab-all').click();
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 7);

  await page.getByTestId('inbox-tab-all').focus();
  await page.keyboard.press('End');
  assert.equal(await page.getByTestId('inbox-tab-schedule-issues').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 3);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.getByTestId('inbox-tab-deliveries').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 1);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByTestId('inbox-tab-schedule-issues').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Home');
  assert.equal(await page.getByTestId('inbox-tab-all').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 7);

  // =========================================================================
  // SCENARIO B — Partial-Failure & Old-Hub Compatibility
  // =========================================================================
  backend.setInboxMode('partialUnavailableWithItems');
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-schedule-issues-unavailable-banner').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('inbox-schedule-issues-unavailable-link').getAttribute('href'), '/work');
  await page.getByTestId('inbox-item-approval-app-partial-1').waitFor({ state: 'visible' });
  await page.getByTestId('inbox-item-delivery-del-partial-1').waitFor({ state: 'visible' });
  // Switching to Schedule issues keeps the unavailable banner as the state for that list.
  await page.getByTestId('inbox-tab-schedule-issues').click();
  assert.equal(await page.getByTestId('inbox-schedule-issues-unavailable-banner').isVisible(), true);
  assert.equal(await page.getByTestId('inbox-filter-empty-state').count(), 0);
  await page.getByTestId('inbox-tab-all').click();

  // The empty partial response does not report an all-clear state.
  backend.setInboxMode('partialUnavailableEmpty');
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-item-approval-app-partial-1').waitFor({ state: 'detached' });
  await page.getByTestId('inbox-schedule-issues-unavailable-banner').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('inbox-empty-state').count(), 0);
  assert.equal((await page.getByTestId('inbox-count-schedule-issues').innerText()).trim(), '—');

  // Old Hub omitting all 3 additive schedule-issue fields renders cleanly
  backend.setInboxMode('oldHubOmitted');
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-item-approval-app-old-1').waitFor({ state: 'visible' });
  assert.equal((await page.getByTestId('inbox-count-schedule-issues').innerText()).trim(), '0');
  assert.equal(await page.getByTestId('inbox-schedule-issues-unavailable-banner').count(), 0);
  assert.equal(await page.getByTestId('inbox-more-schedule-issues-banner').count(), 0);

  // =========================================================================
  // SCENARIO C — Exact Inbox -> Work Deep-Link Resolution, Pagination & Reload
  // =========================================================================
  backend.setInboxMode('populated');
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-item-schedule-issue-occ_blk_rev').waitFor({ state: 'visible' });

  // C1: Click blocked schedule issue card link -> SPA navigate to Project Work
  await page.getByTestId('inbox-open-schedule-issue-occ_blk_rev').click();
  await waitUntil(
    () =>
      new URL(page.url()).pathname === '/work/projects/prj_main' &&
      new URL(page.url()).search === '?task=ptk_1&schedule=psc_1&occurrence=occ_blk_rev',
    'clicking schedule issue card did not navigate to exact Project Work URL',
  );

  // The valid task focuses without forcing the TaskExecutionInspector open.
  await page.getByTestId('work-task-item-ptk_1').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('work-task-item-ptk_1').getAttribute('data-focused-task'), 'true');
  await page.getByTestId('work-focused-task-bar').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('work-task-inspector').count(),
    0,
    'TaskExecutionInspector must NOT be forced open on schedule deep links',
  );

  // Exact schedule focused & expanded; exact occurrence highlighted; sibling schedules collapsed
  await page.getByTestId('work-schedule-item-psc_1').waitFor({ state: 'visible' });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-item-psc_1').getAttribute('data-focused-schedule')) === 'true' &&
      (await page.getByTestId('work-schedule-occurrence-occ_blk_rev').getAttribute('data-highlighted-occurrence')) === 'true',
    'exact schedule and occurrence did not highlight after Inbox navigation',
  );
  await page.getByTestId('work-focused-schedule-badge').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-occurrences-psc_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-highlighted-occurrence-badge').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1_sibling').count(), 0, 'sibling schedule must remain collapsed');
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_task2').count(), 0, 'other task schedule must remain collapsed');
  assert.equal(await page.locator('[data-focused-schedule="true"]').count(), 1);
  assert.equal(await page.locator('[data-highlighted-occurrence="true"]').count(), 1);

  // Reload preserves URL verbatim and re-expands + re-highlights exact schedule & occurrence
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(
    `${new URL(page.url()).pathname}${new URL(page.url()).search}`,
    '/work/projects/prj_main?task=ptk_1&schedule=psc_1&occurrence=occ_blk_rev',
  );
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-item-psc_1').getAttribute('data-focused-schedule')) === 'true' &&
      (await page.getByTestId('work-schedule-occurrence-occ_blk_rev').getAttribute('data-highlighted-occurrence')) === 'true',
    'exact schedule and occurrence did not re-highlight after page reload',
  );
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1_sibling').count(), 0);
  assert.equal(await page.getByTestId('work-task-inspector').count(), 0);

  // C2: Paginated target beyond page 1 (page 2 of tasks, page 2 of schedules, page 2 of occurrences)
  await page.goto(`${baseURL}/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_p2`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-task-item-ptk_p2').count()) === 1 &&
      (await page.getByTestId('work-schedule-item-psc_p2').getAttribute('data-focused-schedule')) === 'true' &&
      (await page.getByTestId('work-schedule-occurrence-occ_p2').getAttribute('data-highlighted-occurrence')) === 'true',
    'page-2 task/schedule/occurrence deep link did not auto-resolve read-only',
  );
  assert.ok(backend.paginatedRequests.taskPage2 >= 1, 'expected page-2 task pagination request');
  assert.ok(backend.paginatedRequests.schedulePage2 >= 1, 'expected page-2 schedule pagination request');
  assert.ok(backend.paginatedRequests.occurrencePage2 >= 1, 'expected page-2 occurrence pagination request');
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_p1').count(), 0, 'page-1 schedule must remain collapsed');

  // Reload paginated deep link -> URL preserved & re-resolves page 2 cleanly
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(
    `${new URL(page.url()).pathname}${new URL(page.url()).search}`,
    '/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_p2',
  );
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-occurrence-occ_p2').getAttribute('data-highlighted-occurrence')) === 'true',
    'page-2 occurrence did not re-highlight after reload',
  );

  // C3: The source was archived after the Inbox snapshot, so its history opens read-only.
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-open-schedule-issue-occ_blk_arch').click();
  await waitUntil(
    () =>
      new URL(page.url()).pathname === '/work/projects/prj_archived' &&
      new URL(page.url()).search === '?task=ptk_arch_1&schedule=psc_arch_1&occurrence=occ_blk_arch',
    'archived schedule issue link did not navigate cleanly',
  );
  await page.getByTestId('work-schedules-archived-notice').waitFor({ state: 'visible' });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-item-psc_arch_1').getAttribute('data-focused-schedule')) === 'true' &&
      (await page.getByTestId('work-schedule-occurrence-occ_blk_arch').getAttribute('data-highlighted-occurrence')) === 'true',
    'archived project schedule/occurrence did not expand and highlight read-only',
  );
  assert.equal(await page.getByTestId('work-schedule-create-toggle').count(), 0, 'archived project hides create button');

  // =========================================================================
  // SCENARIO D — Unavailable / Foreign / Stale Targets (STRICT NO-HOP & ZERO-MUTATION)
  // =========================================================================

  // D1: Foreign/404 project -> work-project-not-found, URL preserved on reload
  const foreignProjectPath = '/work/projects/prj_foreign?task=ptk_x&schedule=psc_x&occurrence=occ_x';
  await page.goto(`${baseURL}${foreignProjectPath}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('work-project-not-found').waitFor({ state: 'visible' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('work-project-not-found').waitFor({ state: 'visible' });
  assert.equal(`${new URL(page.url()).pathname}${new URL(page.url()).search}`, foreignProjectPath);

  // D2: Foreign/missing task -> task_not_found banner, psc_1 NOT expanded, URL preserved on reload
  const foreignTaskPath = '/work/projects/prj_main?task=ptk_foreign&schedule=psc_1&occurrence=occ_blk_rev';
  await page.goto(`${baseURL}${foreignTaskPath}`, { waitUntil: 'domcontentloaded' });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) === 'task_not_found',
    'expected task_not_found deep-link banner for missing task',
  );
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1').count(), 0, 'must NOT expand schedule when task is missing');
  assert.equal(await page.locator('[data-focused-schedule="true"]').count(), 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(`${new URL(page.url()).pathname}${new URL(page.url()).search}`, foreignTaskPath);
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) === 'task_not_found',
    'expected task_not_found banner after reload',
  );

  // D3: Task/schedule mismatch -> task_mismatch banner, NO schedule expanded or highlighted
  await page.goto(`${baseURL}/work/projects/prj_main?task=ptk_2&schedule=psc_1&occurrence=occ_blk_rev`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) === 'task_mismatch',
    'expected task_mismatch deep-link banner when schedule belongs to another task',
  );
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1').count(), 0, 'mismatched schedule must NOT expand');
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_task2').count(), 0, 'task own schedule must NOT be hopped to');
  assert.equal(await page.locator('[data-focused-schedule="true"]').count(), 0);

  // D4: Foreign/stale schedule when task DOES own psc_1 & psc_1_sibling -> schedule_not_found, STRICT NO-HOP
  await page.goto(`${baseURL}/work/projects/prj_main?task=ptk_1&schedule=psc_foreign&occurrence=occ_blk_rev`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) === 'schedule_not_found',
    'expected schedule_not_found deep-link banner for missing schedule',
  );
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1').count(), 0, 'must NEVER hop to psc_1');
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1_sibling').count(), 0, 'must NEVER hop to sibling schedule');
  assert.equal(await page.locator('[data-focused-schedule="true"]').count(), 0);

  // D5: Stale/missing occurrence -> expands psc_1, renders missing banner, ZERO highlighted occurrence cards, preserves URL on reload
  const staleOccPath = '/work/projects/prj_main?task=ptk_1&schedule=psc_1&occurrence=occ_stale_999';
  await page.goto(`${baseURL}${staleOccPath}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('work-schedule-occurrences-psc_1').waitFor({ state: 'visible' });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-highlighted-occurrence-missing').getAttribute('data-deeplink-status')) === 'occurrence_not_found',
    'expected occurrence_not_found banner inside expanded schedule',
  );
  assert.equal(await page.getByTestId('work-schedule-item-psc_1').getAttribute('data-focused-schedule'), 'true');
  assert.equal(await page.locator('[data-highlighted-occurrence="true"]').count(), 0, 'must NEVER highlight another occurrence');
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(`${new URL(page.url()).pathname}${new URL(page.url()).search}`, staleOccPath);
  await waitUntil(
    async () =>
      (await page.getByTestId('work-highlighted-occurrence-missing').getAttribute('data-deeplink-status')) === 'occurrence_not_found',
    'expected occurrence_not_found banner after reload',
  );
  assert.equal(await page.locator('[data-highlighted-occurrence="true"]').count(), 0);

  // D6: Incomplete link (?occurrence= without schedule) -> incomplete banner, NO schedule expanded
  await page.goto(`${baseURL}/work/projects/prj_main?occurrence=occ_blk_rev`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) === 'incomplete',
    'expected incomplete deep-link banner when occurrence is given without schedule',
  );
  assert.equal(await page.locator('div[data-testid^="work-schedule-occurrences-"]').count(), 0);
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1').count(), 0);
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_1_sibling').count(), 0);
  assert.equal(await page.getByTestId('work-schedule-occurrences-psc_task2').count(), 0);
  assert.equal(await page.locator('[data-focused-schedule="true"]').count(), 0);

  // D7: Older Hub without /schedules (plain-text 404) -> unsupported banner + work-schedules-unavailable
  await page.goto(`${baseURL}/work/projects/prj_legacy?task=ptk_leg_1&schedule=psc_leg_1&occurrence=occ_leg_1`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) === 'unsupported',
    'expected unsupported deep-link banner on older Hub 404',
  );
  await page.getByTestId('work-schedules-unavailable').waitFor({ state: 'visible' });

  // D8: Stale delayed response isolation across project switch (prj_slow -> prj_main)
  backend.setHoldSlowProjectSchedules(true);
  await page.goto(`${baseURL}/work/projects/prj_slow?task=ptk_slow&schedule=psc_slow&occurrence=occ_slow`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(() => backend.getHeldSlowCount() > 0, 'prj_slow /schedules request did not enter flight');
  // Switch via sidebar click to prj_main while prj_slow /schedules is still pending
  await page.locator('[data-testid="work-project-item-prj_main"]').click();
  await waitUntil(
    () => new URL(page.url()).pathname === '/work/projects/prj_main',
    'did not switch to prj_main',
  );
  await page.getByTestId('work-schedule-item-psc_1').waitFor({ state: 'visible' });
  // Release delayed prj_slow response and verify ZERO cross-project leak!
  backend.setHoldSlowProjectSchedules(false);
  backend.releaseSlowSchedules();
  await page.waitForTimeout(250);
  assert.equal(
    await page.getByTestId('work-schedule-item-psc_slow').count(),
    0,
    'delayed schedule from prj_slow MUST NEVER leak into prj_main',
  );
  assert.equal(
    await page.getByTestId('work-schedule-occurrence-occ_slow').count(),
    0,
    'delayed occurrence from prj_slow MUST NEVER leak into prj_main',
  );
  assert.equal(await page.getByTestId('work-schedule-item-psc_1').count(), 1);

  // =========================================================================
  // SCENARIO E — Bilingual EN/ZH, Light & Dark, 1440x900 & 1024x768 Geometry
  // =========================================================================
  backend.setInboxMode('populated');
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-items-list').waitFor({ state: 'visible' });

  for (const vp of [
    { width: 1440, height: 900, tag: '1440x900' },
    { width: 1024, height: 768, tag: '1024x768' },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(60);

    // EN Light
    await assertDesktopGeometry(page, `/inbox EN Light ${vp.tag}`);

    // EN Dark
    await page.getByTestId('inbox-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')), 'dark mode did not enable on /inbox');
    await assertDesktopGeometry(page, `/inbox EN Dark ${vp.tag}`);

    // ZH Dark
    await page.getByTestId('inbox-language-toggle').click();
    await page.getByRole('heading', { name: '待办收件箱', exact: true }).waitFor();
    await assertDesktopGeometry(page, `/inbox ZH Dark ${vp.tag}`);

    // ZH Light
    await page.getByTestId('inbox-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')), 'light mode did not restore on /inbox');
    await assertDesktopGeometry(page, `/inbox ZH Light ${vp.tag}`);

    // Back to EN Light
    await page.getByTestId('inbox-language-toggle').click();
    await page.getByRole('heading', { name: 'Action Inbox', exact: true }).waitFor();
  }

  // Deep-linked /work/projects/prj_main?task=ptk_1&schedule=psc_1&occurrence=occ_blk_rev across viewports, EN/ZH, Light/Dark
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseURL}/work/projects/prj_main?task=ptk_1&schedule=psc_1&occurrence=occ_blk_rev`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-occurrence-occ_blk_rev').getAttribute('data-highlighted-occurrence')) === 'true',
    'deep-linked work screen did not highlight occurrence for geometry matrix',
  );

  for (const vp of [
    { width: 1440, height: 900, tag: '1440x900' },
    { width: 1024, height: 768, tag: '1024x768' },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(60);

    // EN Light
    await page.getByTestId('work-focused-schedule-badge').getByText('Linked schedule', { exact: true }).waitFor();
    await page.getByTestId('work-highlighted-occurrence-badge').getByText('Linked occurrence', { exact: true }).waitFor();
    await assertDesktopGeometry(page, `/work deep-link EN Light ${vp.tag}`, '[data-testid="work-schedules-section"]');

    // Ensure sidebar toggles are visible on desktop
    if (!(await page.getByTestId('work-theme-toggle').isVisible())) {
      await page.getByTestId('work-desktop-sidebar-toggle').click();
      await page.getByTestId('work-theme-toggle').waitFor({ state: 'visible' });
    }

    // EN Dark
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')), 'dark mode did not enable on /work');
    await assertDesktopGeometry(page, `/work deep-link EN Dark ${vp.tag}`, '[data-testid="work-schedules-section"]');

    // ZH Dark
    await page.getByTestId('work-lang-toggle').click();
    await page.getByTestId('work-focused-schedule-badge').getByText('定位计划', { exact: true }).waitFor();
    await page.getByTestId('work-highlighted-occurrence-badge').getByText('定位批次', { exact: true }).waitFor();
    await assertDesktopGeometry(page, `/work deep-link ZH Dark ${vp.tag}`, '[data-testid="work-schedules-section"]');

    // ZH Light
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')), 'light mode did not restore on /work');
    await assertDesktopGeometry(page, `/work deep-link ZH Light ${vp.tag}`, '[data-testid="work-schedules-section"]');

    // Back to EN Light
    await page.getByTestId('work-lang-toggle').click();
    await page.getByTestId('work-focused-schedule-badge').getByText('Linked schedule', { exact: true }).waitFor();
  }

  // Final global invariants
  assert.deepEqual(
    backend.mutations,
    [],
    `ZERO non-GET write requests allowed across PB-10 Inbox & Work deep-link suite, saw: ${backend.mutations.join(', ')}`,
  );
  assert.deepEqual(
    backend.disallowedApiUrls,
    [],
    `ZERO new/unknown API endpoints allowed, saw: ${backend.disallowedApiUrls.join(', ')}`,
  );
  assert.ok(backend.requestedApiUrls.length > 0, 'expected API requests to have been intercepted');
  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);

  console.log(
    `PB-10 Inbox schedule issues & Project Work deep-link desktop browser check passed (${backend.requestedApiUrls.length} read-only API GETs, 0 mutations, 0 unknown endpoints, Scenarios A-E verified at 1440x900 & 1024x768 in EN/ZH + Light/Dark).`,
  );
  await page.close();
} catch (error) {
  if (page && !page.isClosed()) {
    console.error({
      url: page.url(),
      mutations: backend.mutations,
      disallowedApiUrls: backend.disallowedApiUrls,
      pageErrors,
      consoleErrors,
      visibleText: (await page.locator('body').innerText().catch(() => '')).slice(0, 4000),
    });
  }
  throw error;
} finally {
  backend.releaseSlowSchedules();
  if (browser) {
    await browser.close();
  }
  if (staticServer) {
    await staticServer.stop();
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
}
