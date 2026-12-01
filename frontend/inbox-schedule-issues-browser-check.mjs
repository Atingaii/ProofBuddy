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
    {
      id: 'prj_slow_work',
      name: 'Delayed Project Detail & Load-More',
      description: 'Project for deterministic delayed GET /projects/{id} and load-more isolation',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-slow',
      createdAt: now - 5900,
    },
    {
      id: 'prj_cap',
      name: 'Deep Pagination Cap Project',
      description: 'Project with 13+ paginated tasks, schedules, and occurrences to prove exact 10-page cap',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-paginated',
      createdAt: now - 5800,
    },
    {
      id: 'prj_fullpage',
      name: 'Single Full Page Refresh Project',
      description: 'Project with 2-item page size to prove first-page refresh preserves visited tail & cursor',
      agentId: 'agt_gpu_1',
      cwd: '/workspace/proof-main',
      createdAt: now - 5700,
    },
  ];

  const capTasks = Array.from({ length: 13 }, (_, idx) => {
    const n = idx + 1;
    return {
      id: `ptk_cap_${n}`,
      projectId: 'prj_cap',
      title: `Cap Task ${n}`,
      goal: `Task page ${n} for 10-page auto-scan cap proof`,
      status: 'ready',
      createdAt: now - 5000 - n * 10,
      updatedAt: now - 5000 - n * 10,
    };
  });

  const capSchedules = [
    {
      id: 'psc_cap_1',
      projectId: 'prj_cap',
      taskId: 'ptk_cap_1',
      requirementVersion: 0,
      prompt: 'Target cap schedule on page 1',
      maxTurns: 2,
      intervalSeconds: 3600,
      revision: 1,
      enabled: true,
      nextAt: now + 3600,
      createdAt: now - 4000,
    },
    {
      id: 'psc_cap_unrelated',
      projectId: 'prj_cap',
      taskId: 'ptk_cap_1',
      requirementVersion: 0,
      prompt: 'Unrelated schedule on page 1 used to trigger unrelated occurrence reads',
      maxTurns: 2,
      intervalSeconds: 3600,
      revision: 1,
      enabled: true,
      nextAt: now + 7200,
      createdAt: now - 4005,
    },
    ...Array.from({ length: 12 }, (_, idx) => {
      const n = idx + 2;
      return {
        id: `psc_cap_${n}`,
        projectId: 'prj_cap',
        taskId: 'ptk_cap_1',
        requirementVersion: 0,
        prompt: `Paginated cap schedule ${n}`,
        maxTurns: 2,
        intervalSeconds: 3600,
        revision: 1,
        enabled: true,
        nextAt: now + 3600 + n * 60,
        createdAt: now - 4000 - n * 10,
      };
    }),
  ];

  const capOccurrencesTarget = Array.from({ length: 13 }, (_, idx) => {
    const n = idx + 1;
    return {
      id: `occ_cap_${n}`,
      scheduleId: 'psc_cap_1',
      scheduleRevision: 1,
      scheduledAt: now - n * 60,
      requirementVersion: 0,
      prompt: `Target occurrence page ${n}`,
      maxTurns: 2,
      state: n === 13 ? 'blocked' : 'accepted',
      ...(n === 13 ? { reason: 'PROJECT_TASK_REVISION_CHANGED' } : { runId: `run_cap_${n}` }),
      createdAt: now - n * 60,
      attempts: 1,
    };
  });

  const capOccurrencesUnrelated = Array.from({ length: 3 }, (_, idx) => {
    const n = idx + 1;
    return {
      id: `occ_unrel_${n}`,
      scheduleId: 'psc_cap_unrelated',
      scheduleRevision: 1,
      scheduledAt: now - n * 60,
      requirementVersion: 0,
      prompt: `Unrelated occurrence page ${n}`,
      maxTurns: 2,
      state: 'accepted',
      runId: `run_unrel_${n}`,
      createdAt: now - n * 60,
      attempts: 1,
    };
  });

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
    [
      'prj_slow_work',
      [
        { id: 'req_slow_1', projectId: 'prj_slow_work', title: 'Slow Work Spec 1', currentVersion: 1, createdAt: now - 5500 },
        { id: 'req_slow_2', projectId: 'prj_slow_work', title: 'Slow Work Spec 2', currentVersion: 1, createdAt: now - 5600 },
      ],
    ],
    ['prj_cap', []],
    [
      'prj_fullpage',
      [
        { id: 'req_fp_1', projectId: 'prj_fullpage', title: 'Fullpage Spec 1', currentVersion: 1, createdAt: now - 5100 },
        { id: 'req_fp_2', projectId: 'prj_fullpage', title: 'Fullpage Spec 2', currentVersion: 1, createdAt: now - 5200 },
        { id: 'req_fp_3', projectId: 'prj_fullpage', title: 'Fullpage Spec 3', currentVersion: 1, createdAt: now - 5300 },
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
    [
      'prj_slow_work',
      [
        {
          id: 'ptk_slow_w1',
          projectId: 'prj_slow_work',
          title: 'Slow Work Task Page 1',
          goal: 'Delayed project task page 1',
          status: 'ready',
          createdAt: now - 5400,
          updatedAt: now - 5400,
        },
        {
          id: 'ptk_slow_w2',
          projectId: 'prj_slow_work',
          title: 'Slow Work Task Page 2',
          goal: 'Delayed project task page 2 that MUST NEVER leak',
          status: 'ready',
          createdAt: now - 5450,
          updatedAt: now - 5450,
        },
      ],
    ],
    ['prj_cap', capTasks],
    [
      'prj_fullpage',
      [
        {
          id: 'ptk_fp_1',
          projectId: 'prj_fullpage',
          title: 'Fullpage Task 1',
          goal: 'First item on full page 1',
          status: 'ready',
          createdAt: now - 5100,
          updatedAt: now - 5100,
        },
        {
          id: 'ptk_fp_2',
          projectId: 'prj_fullpage',
          title: 'Fullpage Task 2',
          goal: 'Tail item on full page 1 that must survive prepend refresh',
          status: 'ready',
          createdAt: now - 5200,
          updatedAt: now - 5200,
        },
        {
          id: 'ptk_fp_3',
          projectId: 'prj_fullpage',
          title: 'Fullpage Task 3',
          goal: 'Page 2 item reachable via preserved cursor ptk_fp_2',
          status: 'ready',
          createdAt: now - 5300,
          updatedAt: now - 5300,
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
    [
      'prj_slow_work',
      [
        {
          id: 'psc_slow_w1',
          projectId: 'prj_slow_work',
          taskId: 'ptk_slow_w1',
          requirementVersion: 0,
          prompt: 'Slow Work Schedule Page 1',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 3600,
          createdAt: now - 4900,
        },
        {
          id: 'psc_slow_w2',
          projectId: 'prj_slow_work',
          taskId: 'ptk_slow_w1',
          requirementVersion: 0,
          prompt: 'Slow Work Schedule Page 2 that MUST NEVER leak',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 7200,
          createdAt: now - 4950,
        },
      ],
    ],
    ['prj_cap', capSchedules],
    [
      'prj_fullpage',
      [
        {
          id: 'psc_fp_1',
          projectId: 'prj_fullpage',
          taskId: 'ptk_fp_1',
          requirementVersion: 0,
          prompt: 'Fullpage Schedule 1',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 3600,
          createdAt: now - 4100,
        },
        {
          id: 'psc_fp_2',
          projectId: 'prj_fullpage',
          taskId: 'ptk_fp_2',
          requirementVersion: 0,
          prompt: 'Fullpage Schedule 2 (tail of full page 1)',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 7200,
          createdAt: now - 4200,
        },
        {
          id: 'psc_fp_3',
          projectId: 'prj_fullpage',
          taskId: 'ptk_fp_3',
          requirementVersion: 0,
          prompt: 'Fullpage Schedule 3 (page 2 item)',
          maxTurns: 2,
          intervalSeconds: 3600,
          revision: 1,
          enabled: true,
          nextAt: now + 10800,
          createdAt: now - 4300,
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
    [
      'psc_slow_w1',
      [
        {
          id: 'occ_slow_w1',
          scheduleId: 'psc_slow_w1',
          scheduleRevision: 1,
          scheduledAt: now - 50,
          requirementVersion: 0,
          prompt: 'Slow work occurrence page 1',
          maxTurns: 2,
          state: 'accepted',
          runId: 'run_slow_w1',
          createdAt: now - 45,
          attempts: 1,
        },
        {
          id: 'occ_slow_w2',
          scheduleId: 'psc_slow_w1',
          scheduleRevision: 1,
          scheduledAt: now - 150,
          requirementVersion: 0,
          prompt: 'Slow work occurrence page 2',
          maxTurns: 2,
          state: 'accepted',
          runId: 'run_slow_w2',
          createdAt: now - 145,
          attempts: 1,
        },
      ],
    ],
    ['psc_cap_1', capOccurrencesTarget],
    ['psc_cap_unrelated', capOccurrencesUnrelated],
    [
      'psc_fp_1',
      [
        {
          id: 'occ_fp_1',
          scheduleId: 'psc_fp_1',
          scheduleRevision: 1,
          scheduledAt: now - 100,
          requirementVersion: 0,
          prompt: 'Fullpage Occurrence 1',
          maxTurns: 2,
          state: 'accepted',
          runId: 'run_fp_1',
          createdAt: now - 95,
          attempts: 1,
        },
        {
          id: 'occ_fp_2',
          scheduleId: 'psc_fp_1',
          scheduleRevision: 1,
          scheduledAt: now - 200,
          requirementVersion: 0,
          prompt: 'Fullpage Occurrence 2 (tail of full page 1)',
          maxTurns: 2,
          state: 'accepted',
          runId: 'run_fp_2',
          createdAt: now - 195,
          attempts: 1,
        },
        {
          id: 'occ_fp_3',
          scheduleId: 'psc_fp_1',
          scheduleRevision: 1,
          scheduledAt: now - 300,
          requirementVersion: 0,
          prompt: 'Fullpage Occurrence 3 (page 2 item)',
          maxTurns: 2,
          state: 'accepted',
          runId: 'run_fp_3',
          createdAt: now - 295,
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
  let holdSlowWorkDetail = false;
  const heldSlowWorkDetailResolvers = [];
  let holdSlowWorkLoadMore = false;
  const heldSlowWorkLoadMoreResolvers = {
    req: [],
    task: [],
    schedule: [],
    occurrence: [],
  };
  let holdPaginatedSchedulePage2 = false;
  const heldPaginatedSchedulePage2Resolvers = [];
  let failPaginatedSchedulePage2Once = false;
  const failingPaginatedLists = new Set();
  let holdCapOccAtPage = 0;
  const heldCapOccResolvers = [];

  const capStats = {
    taskFirstPages: 0,
    taskCursors: [],
    scheduleFirstPages: 0,
    scheduleCursors: [],
    occTargetFirstPages: 0,
    occTargetCursors: [],
    occUnrelatedGets: 0,
  };
  const fullPageStats = {
    reqCursors: [],
    taskCursors: [],
    scheduleCursors: [],
    occCursors: [],
  };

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
      const allReqs = requirementsByProject.get(projectId) || [];
      const allTasks = tasksByProject.get(projectId) || [];
      const requirementBeforeId = url.searchParams.get('requirementBeforeId') || '';
      const taskBeforeId = url.searchParams.get('taskBeforeId') || '';

      if (projectId === 'prj_slow_work') {
        if (!requirementBeforeId && !taskBeforeId && holdSlowWorkDetail) {
          await new Promise((resolve) => heldSlowWorkDetailResolvers.push(resolve));
        }
        if (requirementBeforeId && holdSlowWorkLoadMore) {
          await new Promise((resolve) => heldSlowWorkLoadMoreResolvers.req.push(resolve));
        }
        if (taskBeforeId && holdSlowWorkLoadMore) {
          await new Promise((resolve) => heldSlowWorkLoadMoreResolvers.task.push(resolve));
        }
        const reqPage = paginateList(allReqs, requirementBeforeId, 1);
        const taskPage = paginateList(allTasks, taskBeforeId, 1);
        return route.fulfill({
          json: {
            project: structuredClone(project),
            requirements: reqPage.items,
            tasks: taskPage.items,
            nextRequirementBeforeId: reqPage.nextBeforeId,
            nextTaskBeforeId: taskPage.nextBeforeId,
          },
        });
      }

      if (projectId === 'prj_cap') {
        if (taskBeforeId) {
          capStats.taskCursors.push(taskBeforeId);
        } else if (!requirementBeforeId) {
          capStats.taskFirstPages += 1;
        }
        const taskPage = paginateList(allTasks, taskBeforeId, 1);
        return route.fulfill({
          json: {
            project: structuredClone(project),
            requirements: structuredClone(allReqs),
            tasks: taskPage.items,
            nextRequirementBeforeId: '',
            nextTaskBeforeId: taskPage.nextBeforeId,
          },
        });
      }

      if (projectId === 'prj_fullpage') {
        if (requirementBeforeId) fullPageStats.reqCursors.push(requirementBeforeId);
        if (taskBeforeId) fullPageStats.taskCursors.push(taskBeforeId);
        const reqPage = paginateList(allReqs, requirementBeforeId, 2);
        const taskPage = paginateList(allTasks, taskBeforeId, 2);
        return route.fulfill({
          json: {
            project: structuredClone(project),
            requirements: reqPage.items,
            tasks: taskPage.items,
            nextRequirementBeforeId: reqPage.nextBeforeId,
            nextTaskBeforeId: taskPage.nextBeforeId,
          },
        });
      }

      if (projectId === 'prj_paginated') {
        if (taskBeforeId) paginatedRequests.taskPage2 += 1;
        if (taskBeforeId && failingPaginatedLists.delete('tasks')) {
          return route.fulfill({ status: 500, json: { code: 'STORE_ERROR' } });
        }
        const page = paginateList(allTasks, taskBeforeId, 1);
        return route.fulfill({
          json: {
            project: structuredClone(project),
            requirements: structuredClone(allReqs),
            tasks: page.items,
            nextRequirementBeforeId: '',
            nextTaskBeforeId: page.nextBeforeId,
          },
        });
      }
      return route.fulfill({
        json: {
          project: structuredClone(project),
          requirements: structuredClone(allReqs),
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

      if (projectId === 'prj_slow_work') {
        if (beforeId && holdSlowWorkLoadMore) {
          await new Promise((resolve) => heldSlowWorkLoadMoreResolvers.schedule.push(resolve));
        }
        const page = paginateList(allSchedules, beforeId, 1);
        return route.fulfill({
          json: { schedules: page.items, nextBeforeId: page.nextBeforeId },
        });
      }

      if (projectId === 'prj_cap') {
        if (beforeId) {
          capStats.scheduleCursors.push(beforeId);
        } else {
          capStats.scheduleFirstPages += 1;
        }
        const pageSize = beforeId ? 1 : 2;
        const page = paginateList(allSchedules, beforeId, pageSize);
        return route.fulfill({
          json: { schedules: page.items, nextBeforeId: page.nextBeforeId },
        });
      }

      if (projectId === 'prj_fullpage') {
        if (beforeId) fullPageStats.scheduleCursors.push(beforeId);
        const page = paginateList(allSchedules, beforeId, 2);
        return route.fulfill({
          json: { schedules: page.items, nextBeforeId: page.nextBeforeId },
        });
      }

      if (projectId === 'prj_paginated') {
        if (beforeId) {
          paginatedRequests.schedulePage2 += 1;
          if (failPaginatedSchedulePage2Once) {
            failPaginatedSchedulePage2Once = false;
            return route.fulfill({
              status: 500,
              json: { code: 'STORE_ERROR', message: 'transient schedule page failure' },
            });
          }
          if (holdPaginatedSchedulePage2) {
            await new Promise((resolve) => heldPaginatedSchedulePage2Resolvers.push(resolve));
          }
        }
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

      if (projectId === 'prj_slow_work' && scheduleId === 'psc_slow_w1') {
        if (beforeId && holdSlowWorkLoadMore) {
          await new Promise((resolve) => heldSlowWorkLoadMoreResolvers.occurrence.push(resolve));
        }
        const page = paginateList(allOcc, beforeId, 1);
        return route.fulfill({
          json: { occurrences: page.items, nextBeforeId: page.nextBeforeId },
        });
      }

      if (projectId === 'prj_cap') {
        if (scheduleId === 'psc_cap_1') {
          if (beforeId) {
            capStats.occTargetCursors.push(beforeId);
            if (holdCapOccAtPage > 0 && capStats.occTargetCursors.length === holdCapOccAtPage) {
              await new Promise((resolve) => heldCapOccResolvers.push(resolve));
            }
          } else {
            capStats.occTargetFirstPages += 1;
          }
        } else if (scheduleId === 'psc_cap_unrelated') {
          capStats.occUnrelatedGets += 1;
        }
        const page = paginateList(allOcc, beforeId, 1);
        return route.fulfill({
          json: { occurrences: page.items, nextBeforeId: page.nextBeforeId },
        });
      }

      if (projectId === 'prj_fullpage' && scheduleId === 'psc_fp_1') {
        if (beforeId) fullPageStats.occCursors.push(beforeId);
        const page = paginateList(allOcc, beforeId, 2);
        return route.fulfill({
          json: { occurrences: page.items, nextBeforeId: page.nextBeforeId },
        });
      }

      if (projectId === 'prj_paginated' && scheduleId === 'psc_p2') {
        if (beforeId) paginatedRequests.occurrencePage2 += 1;
        if (beforeId && failingPaginatedLists.delete('occurrences')) {
          return route.fulfill({ status: 500, json: { code: 'STORE_ERROR' } });
        }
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
    setHoldSlowWorkDetail(hold) {
      holdSlowWorkDetail = hold;
    },
    getHeldSlowWorkDetailCount() {
      return heldSlowWorkDetailResolvers.length;
    },
    releaseSlowWorkDetail() {
      while (heldSlowWorkDetailResolvers.length > 0) {
        heldSlowWorkDetailResolvers.shift()();
      }
    },
    setHoldSlowWorkLoadMore(hold) {
      holdSlowWorkLoadMore = hold;
    },
    getHeldSlowWorkLoadMoreCounts() {
      return {
        req: heldSlowWorkLoadMoreResolvers.req.length,
        task: heldSlowWorkLoadMoreResolvers.task.length,
        schedule: heldSlowWorkLoadMoreResolvers.schedule.length,
        occurrence: heldSlowWorkLoadMoreResolvers.occurrence.length,
      };
    },
    releaseSlowWorkLoadMore() {
      for (const queue of Object.values(heldSlowWorkLoadMoreResolvers)) {
        while (queue.length > 0) {
          queue.shift()();
        }
      }
    },
    setFailPaginatedSchedulePage2Once(val) {
      failPaginatedSchedulePage2Once = val;
    },
    failNextPaginatedRead(list) {
      failingPaginatedLists.add(list);
    },
    setHoldPaginatedSchedulePage2(hold) {
      holdPaginatedSchedulePage2 = hold;
    },
    getHeldPaginatedSchedulePage2Count() {
      return heldPaginatedSchedulePage2Resolvers.length;
    },
    releasePaginatedSchedulePage2() {
      while (heldPaginatedSchedulePage2Resolvers.length > 0) {
        heldPaginatedSchedulePage2Resolvers.shift()();
      }
    },
    setHoldCapOccAtPage(pageNum) {
      holdCapOccAtPage = pageNum;
    },
    getHeldCapOccCount() {
      return heldCapOccResolvers.length;
    },
    releaseCapOcc() {
      while (heldCapOccResolvers.length > 0) {
        heldCapOccResolvers.shift()();
      }
    },
    releaseAllHeld() {
      this.releaseSlowSchedules();
      this.releaseSlowWorkDetail();
      this.releaseSlowWorkLoadMore();
      this.releasePaginatedSchedulePage2();
      this.releaseCapOcc();
    },
    resetCapStats() {
      capStats.taskFirstPages = 0;
      capStats.taskCursors.length = 0;
      capStats.scheduleFirstPages = 0;
      capStats.scheduleCursors.length = 0;
      capStats.occTargetFirstPages = 0;
      capStats.occTargetCursors.length = 0;
      capStats.occUnrelatedGets = 0;
    },
    prependFullPageItems(suffix = '0') {
      requirementsByProject.get('prj_fullpage').unshift({
        id: `req_fp_${suffix}`,
        projectId: 'prj_fullpage',
        title: `Fullpage Spec ${suffix} (Prepended)`,
        currentVersion: 1,
        createdAt: now - 5000,
      });
      tasksByProject.get('prj_fullpage').unshift({
        id: `ptk_fp_${suffix}`,
        projectId: 'prj_fullpage',
        title: `Fullpage Task ${suffix} (Prepended)`,
        goal: 'Prepended item that shifts ptk_fp_2 past full page 1',
        status: 'ready',
        createdAt: now - 5000,
        updatedAt: now - 5000,
      });
      schedulesByProject.get('prj_fullpage').unshift({
        id: `psc_fp_${suffix}`,
        projectId: 'prj_fullpage',
        taskId: `ptk_fp_${suffix}`,
        requirementVersion: 0,
        prompt: `Fullpage Schedule ${suffix} (Prepended)`,
        maxTurns: 2,
        intervalSeconds: 3600,
        revision: 1,
        enabled: true,
        nextAt: now + 1800,
        createdAt: now - 4000,
      });
      occurrencesBySchedule.get('psc_fp_1').unshift({
        id: `occ_fp_${suffix}`,
        scheduleId: 'psc_fp_1',
        scheduleRevision: 1,
        scheduledAt: now - 10,
        requirementVersion: 0,
        prompt: `Fullpage Occurrence ${suffix} (Prepended)`,
        maxTurns: 2,
        state: 'accepted',
        runId: `run_fp_${suffix}`,
        createdAt: now - 5,
        attempts: 1,
      });
    },
    capStats,
    fullPageStats,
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
let allowExpected500 = false;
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
      (/^Failed to load resource: the server responded with a status of 404\b/.test(text) ||
        (allowExpected500 &&
          /^Failed to load resource: the server responded with a status of 500\b/.test(text)));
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
  assert.match(await page.getByTestId('inbox-tab-schedule-issues').innerText(), /—\s*$/);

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

  // =========================================================================
  // SCENARIO F — PB-10 Pagination Cap, Concurrency & Delayed Old Project Proofs
  // =========================================================================
  await page.setViewportSize({ width: 1440, height: 900 });

  // F1a: Delayed old project GET /api/projects/{old} response (both initial loadProjectDetail AND
  //      reconcileFreshProjectWork) must NEVER overwrite newly selected project
  backend.setHoldSlowWorkDetail(true);
  await page.goto(`${baseURL}/work/projects/prj_slow_work`, { waitUntil: 'domcontentloaded' });
  await waitUntil(
    () => backend.getHeldSlowWorkDetailCount() > 0,
    'delayed GET /api/projects/prj_slow_work did not enter flight',
  );
  await page.getByTestId('work-project-item-prj_main').waitFor({ state: 'visible' });
  await page.getByTestId('work-project-item-prj_main').click();
  await waitUntil(
    () => new URL(page.url()).pathname === '/work/projects/prj_main',
    'did not switch from prj_slow_work to prj_main',
  );
  await page.getByTestId('work-task-item-ptk_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-item-psc_1').waitFor({ state: 'visible' });
  backend.setHoldSlowWorkDetail(false);
  backend.releaseSlowWorkDetail();
  await page.waitForTimeout(250);
  assert.equal(await page.getByTestId('work-task-item-ptk_slow_w1').count(), 0, 'delayed old project task leaked');
  assert.equal(await page.getByTestId('work-requirement-item-req_slow_1').count(), 0, 'delayed old project requirement leaked');
  assert.equal(await page.getByTestId('work-task-item-ptk_1').count(), 1);
  assert.match(await page.getByTestId('work-project-header').innerText(), /ProofBuddy Core/);

  // Delayed reconcileFreshProjectWork (triggered by work-refresh-btn on an already-loaded project)
  await page.getByTestId('work-project-item-prj_slow_work').click();
  await page.getByTestId('work-requirement-item-req_slow_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-task-item-ptk_slow_w1').waitFor({ state: 'visible' });
  backend.setHoldSlowWorkDetail(true);
  await page.getByTestId('work-refresh-btn').click();
  await waitUntil(
    () => backend.getHeldSlowWorkDetailCount() > 0,
    'delayed reconcileFreshProjectWork GET /api/projects/prj_slow_work did not enter flight',
  );
  await page.getByTestId('work-project-item-prj_main').click();
  await waitUntil(
    () => new URL(page.url()).pathname === '/work/projects/prj_main',
    'did not switch from prj_slow_work to prj_main while reconcileFreshProjectWork was pending',
  );
  await page.getByTestId('work-task-item-ptk_1').waitFor({ state: 'visible' });
  backend.setHoldSlowWorkDetail(false);
  backend.releaseSlowWorkDetail();
  await page.waitForTimeout(250);
  assert.equal(
    await page.getByTestId('work-task-item-ptk_slow_w1').count(),
    0,
    'delayed reconcileFreshProjectWork task leaked into newly selected project',
  );
  assert.equal(
    await page.getByTestId('work-requirement-item-req_slow_1').count(),
    0,
    'delayed reconcileFreshProjectWork requirement leaked into newly selected project',
  );
  assert.equal(await page.getByTestId('work-task-item-ptk_1').count(), 1);
  assert.match(await page.getByTestId('work-project-header').innerText(), /ProofBuddy Core/);

  // F1b: Delayed manual requirement/task/schedule/occurrence load-more resets loading state on scope change
  //      and never leaks or clobbers the newly selected project when released later
  await page.getByTestId('work-project-item-prj_slow_work').click();
  await page.getByTestId('work-requirement-item-req_slow_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-task-item-ptk_slow_w1').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-item-psc_slow_w1').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-occurrences-toggle-psc_slow_w1').click();
  await page.getByTestId('work-schedule-occurrences-load-more-psc_slow_w1').waitFor({ state: 'visible' });

  backend.setHoldSlowWorkLoadMore(true);
  await page.getByTestId('work-load-more-requirements-btn').click();
  await page.getByTestId('work-load-more-tasks-btn').click();
  await page.getByTestId('work-load-more-schedules-btn').click();
  await page.getByTestId('work-schedule-occurrences-load-more-psc_slow_w1').click();
  await waitUntil(() => {
    const counts = backend.getHeldSlowWorkLoadMoreCounts();
    return counts.req > 0 && counts.task > 0 && counts.schedule > 0 && counts.occurrence > 0;
  }, 'expected all 4 manual load-more requests on prj_slow_work to enter flight');

  assert.equal(await page.getByTestId('work-load-more-requirements-btn').isDisabled(), true);
  assert.equal(await page.getByTestId('work-load-more-tasks-btn').isDisabled(), true);
  assert.equal(await page.getByTestId('work-load-more-schedules-btn').isDisabled(), true);
  assert.equal(await page.getByTestId('work-schedule-occurrences-load-more-psc_slow_w1').isDisabled(), true);

  // Switch projects while all 4 old load-more requests are still pending
  await page.getByTestId('work-project-item-prj_fullpage').click();
  await page.getByTestId('work-requirement-item-req_fp_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-task-item-ptk_fp_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-item-psc_fp_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-occurrences-toggle-psc_fp_1').click();
  await page.getByTestId('work-schedule-occurrences-load-more-psc_fp_1').waitFor({ state: 'visible' });

  // Loading states MUST reset on scope change across ALL FOUR lists (including occurrences)!
  assert.equal(await page.getByTestId('work-load-more-requirements-btn').isEnabled(), true);
  assert.equal(await page.getByTestId('work-load-more-tasks-btn').isEnabled(), true);
  assert.equal(await page.getByTestId('work-load-more-schedules-btn').isEnabled(), true);
  assert.equal(await page.getByTestId('work-schedule-occurrences-load-more-psc_fp_1').isEnabled(), true);

  // Release delayed old load-more responses and verify ZERO leakage
  backend.setHoldSlowWorkLoadMore(false);
  backend.releaseSlowWorkLoadMore();
  await page.waitForTimeout(250);
  assert.equal(await page.getByTestId('work-requirement-item-req_slow_2').count(), 0);
  assert.equal(await page.getByTestId('work-task-item-ptk_slow_w2').count(), 0);
  assert.equal(await page.getByTestId('work-schedule-item-psc_slow_w2').count(), 0);
  assert.equal(await page.getByTestId('work-schedule-occurrence-occ_slow_w2').count(), 0);

  // F3: Preserve visited tail & cursor when refreshing first page with EXACTLY ONE FULL PAGE loaded
  //     (currently on /work/projects/prj_fullpage with 2-item full page 1 loaded: [1, 2], cursor = 2
  //      across requirements, tasks, schedules, AND occurrences)
  await page.getByTestId('work-requirement-item-req_fp_2').waitFor({ state: 'visible' });
  await page.getByTestId('work-task-item-ptk_fp_2').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-item-psc_fp_2').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-occurrence-occ_fp_2').waitFor({ state: 'visible' });
  backend.prependFullPageItems();
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_fullpage' &&
        !new URL(res.url()).search,
    ),
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_fullpage/schedules' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-refresh-btn').click(),
  ]);
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_fullpage/schedules/psc_fp_1/occurrences' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedule-occurrences-refresh-psc_fp_1').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-refresh-btn').isEnabled());
  await waitUntil(() => page.getByTestId('work-schedule-occurrences-refresh-psc_fp_1').isEnabled());
  await page.getByTestId('work-requirement-item-req_fp_0').waitFor({ state: 'visible' });
  await page.getByTestId('work-task-item-ptk_fp_0').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-item-psc_fp_0').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-occurrence-occ_fp_0').waitFor({ state: 'visible' });
  // Tail item #2 from the single full page MUST stay visible (not dropped)
  assert.equal(await page.getByTestId('work-requirement-item-req_fp_2').count(), 1, 'req_fp_2 dropped after single-full-page refresh');
  assert.equal(await page.getByTestId('work-task-item-ptk_fp_2').count(), 1, 'ptk_fp_2 dropped after single-full-page refresh');
  assert.equal(await page.getByTestId('work-schedule-item-psc_fp_2').count(), 1, 'psc_fp_2 dropped after single-full-page refresh');
  assert.equal(await page.getByTestId('work-schedule-occurrence-occ_fp_2').count(), 1, 'occ_fp_2 dropped after single-full-page refresh');
  // Load-more MUST continue from preserved cursor *_2 (NOT rewound to *_1) and load *_3!
  await page.getByTestId('work-load-more-requirements-btn').click();
  await page.getByTestId('work-requirement-item-req_fp_3').waitFor({ state: 'visible' });
  await page.getByTestId('work-load-more-tasks-btn').click();
  await page.getByTestId('work-task-item-ptk_fp_3').waitFor({ state: 'visible' });
  await page.getByTestId('work-load-more-schedules-btn').click();
  await page.getByTestId('work-schedule-item-psc_fp_3').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-occurrences-load-more-psc_fp_1').click();
  await page.getByTestId('work-schedule-occurrence-occ_fp_3').waitFor({ state: 'visible' });
  assert.deepEqual(backend.fullPageStats.reqCursors, ['req_fp_2']);
  assert.deepEqual(backend.fullPageStats.taskCursors, ['ptk_fp_2']);
  assert.deepEqual(backend.fullPageStats.scheduleCursors, ['psc_fp_2']);
  assert.deepEqual(backend.fullPageStats.occCursors, ['occ_fp_2']);

  // Exhausted lists (nextBeforeId === '') MUST stay exhausted after first-page refreshes (never resurrect Load more)
  assert.equal(await page.getByTestId('work-load-more-requirements-btn').count(), 0);
  assert.equal(await page.getByTestId('work-load-more-tasks-btn').count(), 0);
  assert.equal(await page.getByTestId('work-load-more-schedules-btn').count(), 0);
  assert.equal(await page.getByTestId('work-schedule-occurrences-load-more-psc_fp_1').count(), 0);
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_fullpage' &&
        !new URL(res.url()).search,
    ),
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_fullpage/schedules' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-refresh-btn').click(),
  ]);
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_fullpage/schedules/psc_fp_1/occurrences' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedule-occurrences-refresh-psc_fp_1').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-refresh-btn').isEnabled());
  await waitUntil(() => page.getByTestId('work-schedule-occurrences-refresh-psc_fp_1').isEnabled());
  await page.waitForTimeout(150);
  assert.equal(await page.getByTestId('work-load-more-requirements-btn').count(), 0, 'exhausted requirements resurrected cursor on refresh');
  assert.equal(await page.getByTestId('work-load-more-tasks-btn').count(), 0, 'exhausted tasks resurrected cursor on refresh');
  assert.equal(await page.getByTestId('work-load-more-schedules-btn').count(), 0, 'exhausted schedules resurrected cursor on refresh');
  assert.equal(await page.getByTestId('work-schedule-occurrences-load-more-psc_fp_1').count(), 0, 'exhausted occurrences resurrected cursor on refresh');
  assert.equal(await page.getByTestId('work-requirement-item-req_fp_3').count(), 1);
  assert.equal(await page.getByTestId('work-task-item-ptk_fp_3').count(), 1);
  assert.equal(await page.getByTestId('work-schedule-item-psc_fp_3').count(), 1);
  assert.equal(await page.getByTestId('work-schedule-occurrence-occ_fp_3').count(), 1);

  // F3b: A wholly new first page leaves a gap before the retained rows.
  backend.prependFullPageItems('middle');
  backend.prependFullPageItems('alpha');
  backend.prependFullPageItems('zeta');
  await page.getByTestId('work-refresh-btn').click();
  await page.getByTestId('work-schedule-occurrences-refresh-psc_fp_1').click();
  for (const [rowPrefix, loadMore, cursors, middleCursor] of [
    [
      'work-requirement-item-req_fp_', 'work-load-more-requirements-btn',
      backend.fullPageStats.reqCursors, 'req_fp_alpha',
    ],
    [
      'work-task-item-ptk_fp_', 'work-load-more-tasks-btn',
      backend.fullPageStats.taskCursors, 'ptk_fp_alpha',
    ],
    [
      'work-schedule-item-psc_fp_', 'work-load-more-schedules-btn',
      backend.fullPageStats.scheduleCursors, 'psc_fp_alpha',
    ],
    [
      'work-schedule-occurrence-occ_fp_', 'work-schedule-occurrences-load-more-psc_fp_1',
      backend.fullPageStats.occCursors, 'occ_fp_alpha',
    ],
  ]) {
    await page.getByTestId(`${rowPrefix}zeta`).waitFor({ state: 'visible' });
    await page.getByTestId(`${rowPrefix}3`).waitFor({ state: 'visible' });
    await page.getByTestId(loadMore).click();
    await page.getByTestId(`${rowPrefix}middle`).waitFor({ state: 'visible' });
    assert.equal(cursors.at(-1), middleCursor);
    const ids = await page.getByTestId(new RegExp(`^${rowPrefix}`)).evaluateAll(
      (rows) => rows.map((row) => row.getAttribute('data-testid')),
    );
    assert.deepEqual(
      ids,
      ['zeta', 'alpha', 'middle', '0', '1', '2', '3'].map((suffix) => rowPrefix + suffix),
      `${rowPrefix} should keep server order when a later page fills the gap`,
    );
  }

  // F2a: Exact 10-page OCCURRENCE auto-scan cap through unrelated occurrence reads & first-page refreshes
  backend.resetCapStats();
  await page.goto(`${baseURL}/work/projects/prj_cap?task=ptk_cap_1&schedule=psc_cap_1&occurrence=occ_cap_13`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-highlighted-occurrence-missing').getAttribute('data-deeplink-status')) ===
      'occurrence_not_loaded',
    'expected occurrence_not_loaded after hitting 10-page occurrence auto-scan cap',
  );
  assert.equal(
    backend.capStats.occTargetCursors.length,
    10,
    `expected EXACTLY 10 occurrence auto-page requests, got ${backend.capStats.occTargetCursors.length}`,
  );
  await page.getByTestId('work-schedule-occurrence-occ_cap_11').waitFor({ state: 'visible' });

  // Unrelated occurrence read + paginate + refresh on psc_cap_unrelated must NOT trigger extra psc_cap_1 auto-pages!
  await page.getByTestId('work-schedule-occurrences-toggle-psc_cap_unrelated').click();
  await page.getByTestId('work-schedule-occurrence-occ_unrel_1').waitFor({ state: 'visible' });
  await page.getByTestId('work-schedule-occurrences-load-more-psc_cap_unrelated').click();
  await page.getByTestId('work-schedule-occurrence-occ_unrel_2').waitFor({ state: 'visible' });
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules/psc_cap_unrelated/occurrences' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedule-occurrences-refresh-psc_cap_unrelated').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-schedule-occurrences-refresh-psc_cap_unrelated').isEnabled());
  await page.waitForTimeout(200);
  assert.equal(
    await page.getByTestId('work-schedule-occurrence-occ_unrel_2').count(),
    1,
    'unrelated occurrence first-page refresh must preserve visited page 2',
  );
  assert.equal(
    backend.capStats.occTargetCursors.length,
    10,
    'unrelated occurrence reads MUST NOT exceed 10-page occurrence auto-scan cap',
  );

  // First-page refresh of psc_cap_1 AND silent workspace refresh must preserve visited pages & NOT exceed 10 auto-pages!
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules/psc_cap_1/occurrences' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedule-occurrences-refresh-psc_cap_1').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-schedule-occurrences-refresh-psc_cap_1').isEnabled());
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap' &&
        !new URL(res.url()).search,
    ),
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-refresh-btn').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-refresh-btn').isEnabled());
  await page.waitForTimeout(200);
  assert.equal(
    backend.capStats.occTargetCursors.length,
    10,
    'first-page & workspace refresh MUST NOT exceed 10-page occurrence auto-scan cap',
  );
  assert.equal(
    await page.getByTestId('work-schedule-occurrence-occ_cap_11').count(),
    1,
    'visited page 11 occurrence must survive first-page refresh',
  );

  // Manual load-more continues from exact preserved cursor occ_cap_11 -> occ_cap_12 -> resolves occ_cap_13!
  await page.getByTestId('work-highlighted-occurrence-load-more').click();
  await page.getByTestId('work-schedule-occurrence-occ_cap_12').waitFor({ state: 'visible' });
  await page.getByTestId('work-highlighted-occurrence-load-more').click();
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-occurrence-occ_cap_13').getAttribute('data-highlighted-occurrence')) ===
      'true',
    'manual load-more after 10-page cap did not resolve occ_cap_13',
  );
  assert.deepEqual(backend.capStats.occTargetCursors.slice(10), ['occ_cap_11', 'occ_cap_12']);

  // F2b: Exact 10-page SCHEDULE auto-scan cap through silent first-page refresh & unrelated occurrence read
  backend.resetCapStats();
  await page.goto(`${baseURL}/work/projects/prj_cap?task=ptk_cap_1&schedule=psc_cap_13&occurrence=occ_cap_13`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) ===
      'schedule_not_loaded',
    'expected schedule_not_loaded after hitting 10-page schedule auto-scan cap',
  );
  assert.equal(
    backend.capStats.scheduleCursors.length,
    10,
    `expected EXACTLY 10 schedule auto-page requests, got ${backend.capStats.scheduleCursors.length}`,
  );
  await page.getByTestId('work-schedule-item-psc_cap_11').waitFor({ state: 'visible' });

  // Silent workspace refresh + schedules refresh + unrelated occurrence read MUST NOT exceed 10 schedule auto-pages!
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap' &&
        !new URL(res.url()).search,
    ),
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-refresh-btn').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-refresh-btn').isEnabled());
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedules-refresh-btn').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-schedules-refresh-btn').isEnabled());
  await page.getByTestId('work-schedule-occurrences-toggle-psc_cap_unrelated').click();
  await page.getByTestId('work-schedule-occurrence-occ_unrel_1').waitFor({ state: 'visible' });
  await page.waitForTimeout(200);
  assert.equal(
    backend.capStats.scheduleCursors.length,
    10,
    'refreshes and unrelated occurrence reads MUST NOT exceed 10-page schedule auto-scan cap',
  );
  assert.equal(
    await page.getByTestId('work-schedule-item-psc_cap_11').count(),
    1,
    'visited page 11 schedule must survive first-page refreshes',
  );
  await page.getByTestId('work-schedule-deeplink-load-more-schedules').click();
  await page.getByTestId('work-schedule-item-psc_cap_12').waitFor({ state: 'visible' });
  assert.equal(backend.capStats.scheduleCursors[10], 'psc_cap_11');

  // F2c: Exact 10-page TASK auto-scan cap through silent first-page refresh (reconcileFreshProjectWork)
  backend.resetCapStats();
  await page.goto(`${baseURL}/work/projects/prj_cap?task=ptk_cap_13&schedule=psc_cap_1&occurrence=occ_cap_1`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) ===
      'task_not_loaded',
    'expected task_not_loaded after hitting 10-page task auto-scan cap',
  );
  assert.equal(
    backend.capStats.taskCursors.length,
    10,
    `expected EXACTLY 10 task auto-page requests, got ${backend.capStats.taskCursors.length}`,
  );
  await page.getByTestId('work-task-item-ptk_cap_11').waitFor({ state: 'visible' });

  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap' &&
        !new URL(res.url()).search,
    ),
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-refresh-btn').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-refresh-btn').isEnabled());
  await page.waitForTimeout(200);
  assert.equal(
    backend.capStats.taskCursors.length,
    10,
    'silent first-page refresh MUST NOT exceed 10-page task auto-scan cap',
  );
  assert.equal(
    await page.getByTestId('work-task-item-ptk_cap_11').count(),
    1,
    'visited page 11 task must survive silent first-page refresh',
  );
  await page.getByTestId('work-schedule-deeplink-load-more-tasks').click();
  await page.getByTestId('work-task-item-ptk_cap_12').waitFor({ state: 'visible' });
  assert.equal(backend.capStats.taskCursors[10], 'ptk_cap_11');

  // F2d-1: Mid-scan abort + restart (hold page 4/10, click occurrence refresh to abort & restart)
  //        MUST count aborted page toward the exact 10-page cap (total === 10, NOT 14)
  backend.resetCapStats();
  backend.setHoldCapOccAtPage(4);
  await page.goto(`${baseURL}/work/projects/prj_cap?task=ptk_cap_1&schedule=psc_cap_1&occurrence=occ_cap_13`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    () => backend.getHeldCapOccCount() > 0,
    'expected occurrence auto-scan page 4 to enter flight and pause',
  );
  assert.equal(backend.capStats.occTargetCursors.length, 4);
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules/psc_cap_1/occurrences' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedule-occurrences-refresh-psc_cap_1').click(),
  ]);
  await waitUntil(
    async () =>
      (await page.getByTestId('work-highlighted-occurrence-missing').getAttribute('data-deeplink-status')) ===
      'occurrence_not_loaded',
    'expected occurrence_not_loaded after mid-scan abort/restart exhausted remaining 6 pages',
  );
  backend.setHoldCapOccAtPage(0);
  backend.releaseCapOcc();
  await page.waitForTimeout(200);
  assert.equal(
    backend.capStats.occTargetCursors.length,
    10,
    `mid-scan abort+restart exceeded 10-page cap: got ${backend.capStats.occTargetCursors.length}`,
  );
  assert.equal(
    backend.capStats.occTargetCursors.filter((cursor) => cursor === 'occ_cap_4').length,
    2,
    `expected occ_cap_4 to be requested once before abort and once on restart, saw ${JSON.stringify(backend.capStats.occTargetCursors)}`,
  );
  await page.getByTestId('work-schedule-occurrence-occ_cap_10').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('work-schedule-occurrence-occ_cap_11').count(), 0);

  // F2d-2: Abort on page 10/10 MUST NOT issue an 11th request AND MUST settle (never stick in resolving)
  backend.resetCapStats();
  backend.setHoldCapOccAtPage(10);
  await page.goto(`${baseURL}/work/projects/prj_cap?task=ptk_cap_1&schedule=psc_cap_1&occurrence=occ_cap_13`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    () => backend.getHeldCapOccCount() > 0,
    'expected occurrence auto-scan page 10 to enter flight and pause',
  );
  assert.equal(backend.capStats.occTargetCursors.length, 10);
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_cap/schedules/psc_cap_1/occurrences' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedule-occurrences-refresh-psc_cap_1').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-schedule-occurrences-refresh-psc_cap_1').isEnabled());
  await waitUntil(
    async () =>
      (await page.getByTestId('work-highlighted-occurrence-missing').getAttribute('data-deeplink-status')) ===
      'occurrence_not_loaded',
    'aborting page 10 must settle banner to occurrence_not_loaded rather than sticking in resolving',
  );
  backend.setHoldCapOccAtPage(0);
  backend.releaseCapOcc();
  await page.waitForTimeout(200);
  assert.equal(
    backend.capStats.occTargetCursors.length,
    10,
    `aborting page 10 issued extra requests beyond 10-page cap: got ${backend.capStats.occTargetCursors.length}`,
  );
  await page.getByTestId('work-schedule-occurrence-occ_cap_10').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('work-schedule-occurrence-occ_cap_11').count(), 0);

  // Leaving only the occurrence address allows a later visit to resume from the kept cursor.
  await page.evaluate(() => {
    window.history.pushState({}, '', '/work/projects/prj_cap?task=ptk_cap_1&schedule=psc_cap_1');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.getByTestId('work-highlighted-occurrence-missing').waitFor({ state: 'hidden' });
  assert.equal(backend.capStats.occTargetCursors.length, 10);
  await page.evaluate(() => {
    window.history.pushState({}, '', '/work/projects/prj_cap?task=ptk_cap_1&schedule=psc_cap_1&occurrence=occ_cap_13');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitUntil(
    async () => (await page.getByTestId('work-schedule-occurrence-occ_cap_13').getAttribute('data-highlighted-occurrence')) === 'true',
    'returning from the same schedule without an occurrence must start a fresh occurrence scan budget',
  );
  assert.deepEqual(backend.capStats.occTargetCursors.slice(10), ['occ_cap_10', 'occ_cap_11', 'occ_cap_12']);

  // F2e: Project-switch-and-return resets task scan budget, and Dismiss-and-return resets schedule/occurrence scan budgets
  backend.resetCapStats();
  await page.goto(`${baseURL}/work/projects/prj_cap?task=ptk_cap_11&schedule=psc_cap_1&occurrence=occ_cap_1`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-task-item-ptk_cap_11').getAttribute('data-focused-task')) === 'true' &&
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) ===
        'task_mismatch',
    'initial deep-link to page-11 task ptk_cap_11 did not resolve',
  );
  assert.equal(backend.capStats.taskCursors.length, 10);
  // Switch away to prj_main via sidebar (ProjectWorkWorkspace stays mounted under same user.id!)
  await page.getByTestId('work-project-item-prj_main').click();
  await waitUntil(() => new URL(page.url()).pathname === '/work/projects/prj_main');
  await page.getByTestId('work-task-item-ptk_1').waitFor({ state: 'visible' });
  // Return to the exact same deep-link via SPA navigation — task scan budget MUST have reset on project switch!
  await page.evaluate(() => {
    window.history.pushState({}, '', '/work/projects/prj_cap?task=ptk_cap_11&schedule=psc_cap_1&occurrence=occ_cap_1');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-task-item-ptk_cap_11').getAttribute('data-focused-task')) === 'true' &&
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) ===
        'task_mismatch',
    'returning to deep-linked page-11 task after switching projects did not re-scan and resolve ptk_cap_11',
  );
  assert.equal(backend.capStats.taskCursors.length, 20);

  // F4: Explicit retry AND Dismiss-and-return start a fresh budget & resolve after transient 500 error
  allowExpected500 = true;
  backend.setFailPaginatedSchedulePage2Once(true);
  await page.goto(`${baseURL}/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_p2`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) ===
      'schedule_error',
    'expected schedule_error banner after transient 500 on schedule page 2',
  );
  allowExpected500 = false;
  // First verify Dismiss -> refresh schedules -> re-open exact same deep link clears settled budget and resolves!
  await page.getByTestId('work-schedule-deeplink-dismiss').click();
  await waitUntil(
    () => new URL(page.url()).pathname === '/work/projects/prj_paginated' && new URL(page.url()).search === '',
    'dismiss did not clear deep-link query params',
  );
  await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/projects/prj_paginated/schedules' &&
        !new URL(res.url()).search,
    ),
    page.getByTestId('work-schedules-refresh-btn').click(),
  ]);
  await waitUntil(() => page.getByTestId('work-schedules-refresh-btn').isEnabled());
  await page.evaluate(() => {
    window.history.pushState({}, '', '/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_p2');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-item-psc_p2').getAttribute('data-focused-schedule')) === 'true' &&
      (await page.getByTestId('work-schedule-occurrence-occ_p2').getAttribute('data-highlighted-occurrence')) === 'true',
    'dismissing a failed deep link and re-opening it did not start a fresh scan budget and resolve psc_p2 / occ_p2',
  );

  // Now verify explicit Retry button starts a fresh budget & resolves after transient 500 error
  allowExpected500 = true;
  backend.setFailPaginatedSchedulePage2Once(true);
  await page.goto(`${baseURL}/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_p2`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-deeplink-banner').getAttribute('data-deeplink-status')) ===
      'schedule_error',
    'expected schedule_error banner after transient 500 on schedule page 2 before explicit retry',
  );
  allowExpected500 = false;
  await page.getByTestId('work-schedule-deeplink-retry').click();
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-item-psc_p2').getAttribute('data-focused-schedule')) === 'true' &&
      (await page.getByTestId('work-schedule-occurrence-occ_p2').getAttribute('data-highlighted-occurrence')) === 'true',
    'explicit retry did not start a fresh budget and resolve psc_p2 / occ_p2',
  );

  // The toolbar refresh recovers the same linked item after a transient page read.
  const paginatedBatchLink = '/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_p2';
  for (const [failure, refreshButton, banner, label] of [
    ['schedules', 'work-schedules-refresh-btn', 'work-schedule-deeplink-banner', 'schedule_error'],
    ['tasks', 'work-refresh-btn', 'work-schedule-deeplink-banner', 'task_error'],
    [
      'occurrences', 'work-schedule-occurrences-refresh-psc_p2',
      'work-highlighted-occurrence-missing', 'occurrence_error',
    ],
  ]) {
    if (failure === 'schedules') {
      backend.setFailPaginatedSchedulePage2Once(true);
    } else {
      backend.failNextPaginatedRead(failure);
    }
    allowExpected500 = true;
    await page.goto(`${baseURL}${paginatedBatchLink}`, { waitUntil: 'domcontentloaded' });
    const errorBanner = page.getByTestId(banner);
    await waitUntil(() => errorBanner.getAttribute('data-deeplink-status').then((status) => status === label));
    if (failure === 'tasks') {
      assert.match(await errorBanner.innerText(), /Could not load linked task/);
    }
    allowExpected500 = false;
    await page.getByTestId(refreshButton).click();
    await waitUntil(
      () => page.getByTestId('work-schedule-occurrence-occ_p2').getAttribute('data-highlighted-occurrence')
        .then((highlighted) => highlighted === 'true'),
      `refresh after a failed ${failure} page must find the original batch`,
    );
  }

  // A different address starts a new scan even if its own target cannot be resolved.
  for (const { link, intermediate, firstStatus, intermediateStatus, row, attr, nextCursors, expected } of [
    {
      link: 'task=ptk_cap_1&schedule=psc_cap_1&occurrence=occ_cap_13',
      intermediate: 'task=ptk_cap_2&schedule=psc_cap_1&occurrence=occ_cap_13',
      firstStatus: 'occurrence_not_loaded',
      intermediateStatus: 'task_mismatch',
      row: 'work-schedule-occurrence-occ_cap_13',
      attr: 'data-highlighted-occurrence',
      nextCursors: backend.capStats.occTargetCursors,
      expected: ['occ_cap_11', 'occ_cap_12'],
    },
    {
      link: 'task=ptk_cap_1&schedule=psc_cap_13',
      intermediate: 'task=ptk_missing&schedule=psc_cap_1',
      firstStatus: 'schedule_not_loaded',
      intermediateStatus: 'task_not_loaded',
      row: 'work-schedule-item-psc_cap_13',
      attr: 'data-focused-schedule',
      nextCursors: backend.capStats.scheduleCursors,
      expected: ['psc_cap_11', 'psc_cap_12'],
    },
  ]) {
    backend.resetCapStats();
    const address = '/work/projects/prj_cap?';
    await page.goto(`${baseURL}${address}${link}`, { waitUntil: 'domcontentloaded' });
    await page.locator(`[data-deeplink-status="${firstStatus}"]`).waitFor();
    assert.equal(nextCursors.length, 10);
    const navigate = (search) => page.evaluate((path) => {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, address + search);
    await navigate(intermediate);
    await page.locator(`[data-deeplink-status="${intermediateStatus}"]`).waitFor();
    await navigate(link);
    await waitUntil(async () => (await page.getByTestId(row).getAttribute(attr)) === 'true');
    assert.deepEqual(nextCursors.slice(10), expected);
  }

  // F5: Manual schedule load-more disabled during auto-scan & exact route change supersedes delayed scan
  backend.setHoldPaginatedSchedulePage2(true);
  await page.goto(`${baseURL}/work/projects/prj_paginated?task=ptk_p2&schedule=psc_p2&occurrence=occ_p2`, {
    waitUntil: 'domcontentloaded',
  });
  await waitUntil(
    () => backend.getHeldPaginatedSchedulePage2Count() > 0,
    'expected schedule auto-scan page 2 on prj_paginated to enter flight',
  );
  await page.getByTestId('work-load-more-schedules-btn').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('work-load-more-schedules-btn').isDisabled(),
    true,
    'manual Load more schedules button must be disabled while schedule auto-scan is in flight',
  );
  // Change exact deep-link route within the same project while page-2 scan is still pending
  await page.evaluate(() => {
    window.history.pushState({}, '', '/work/projects/prj_paginated?task=ptk_p1&schedule=psc_p1');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitUntil(
    async () =>
      (await page.getByTestId('work-schedule-item-psc_p1').getAttribute('data-focused-schedule')) === 'true',
    'route change to psc_p1 did not immediately supersede pending psc_p2 scan',
  );
  backend.setHoldPaginatedSchedulePage2(false);
  backend.releasePaginatedSchedulePage2();
  await page.waitForTimeout(200);
  assert.equal(await page.getByTestId('work-schedule-item-psc_p1').getAttribute('data-focused-schedule'), 'true');
  assert.equal(await page.getByTestId('work-schedule-item-psc_p2').count(), 0, 'superseded page-2 scan response leaked into route');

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
    `PB-10 Inbox schedule issues & Project Work deep-link desktop browser check passed (${backend.requestedApiUrls.length} read-only API GETs, 0 mutations, 0 unknown endpoints, Scenarios A-F verified at 1440x900 & 1024x768 in EN/ZH + Light/Dark).`,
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
  backend.releaseAllHeld();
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
