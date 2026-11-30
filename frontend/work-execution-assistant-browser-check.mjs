import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// FIXTURE SUITE — Deterministic desktop-first browser QA for ProofBuddy:
// - 5-surface navigation & layout (Assistant / Chat / Orchestration / Work / Action Inbox)
// - Work Task Execution & Delivery Inspector (/work/projects/:p/tasks/:t & ?task=&delivery= deep links)
// - Server-attested deliveryCandidate (valid / null / legacy-Hub omitted / 409 auto-reconciliation)
// - Keyed task-run submission (requestId + receipt, lost-response reload recovery via sessionStorage,
//   edited-prompt key rotation, 409 draft preservation + auto-refresh, late-response task isolation)
// - Action Inbox -> Work delivery -> TaskExecutionInspector joined flow & nested navigation
// - Default Assistant (/workspace), draft preservation on WS error, & Approved Structured Project Routes
// - R8 continuity (/?sid=..., /orchestrate/runs/:runId) & PB-11 v2+ vs v1 legacy honesty
// All /api/** and /ws/** traffic is intercepted locally; zero real Hub or model traffic occurs.
// Set TEST_STATIC_DIR=<path> (e.g. ../internal/web/static) to run directly against prebuilt static assets.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHROMIUM_PATH = '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';
const PAGE_SIZE = 50;
const PENDING_STORAGE_KEY = 'codexBridge.projectTaskRunPending.v1:usr_qa';

const SHA1_CURRENT = 'a'.repeat(40);
const SHA256_VALID = '0123456789abcdef'.repeat(4);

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

async function startStaticSpaServer(staticDir) {
  const staticRoot = path.resolve(staticDir);
  const indexHtmlPath = path.join(staticRoot, 'index.html');
  assert.ok(existsSync(indexHtmlPath), `TEST_STATIC_DIR missing index.html at ${indexHtmlPath}`);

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

  const url = `http://127.0.0.1:${port}`;
  console.log(`[FIXTURE] Serving prebuilt static assets from TEST_STATIC_DIR=${staticRoot} at ${url}`);
  return {
    url,
    mode: 'static',
    async stop() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function startViteDevServer() {
  const port = await findFreePort();
  const viteBin = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');
  const logs = [];
  const child = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: __dirname,
    env: { ...process.env, BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitUntil(async () => {
      if (child.exitCode !== null) {
        throw new Error(`Vite exited early (${child.exitCode}): ${logs.join('')}`);
      }
      try {
        const res = await fetch(url);
        return res.ok;
      } catch {
        return false;
      }
    }, `Vite dev server failed to start on ${url}`, 30000);
  } catch (err) {
    child.kill('SIGTERM');
    throw err;
  }
  return {
    url,
    mode: 'vite',
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already exited.
          }
          resolve();
        }, 4000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function startFrontendServer() {
  const staticDir = (process.env.TEST_STATIC_DIR || '').trim();
  if (staticDir) {
    return startStaticSpaServer(staticDir);
  }
  return startViteDevServer();
}

function assertAllowedKeys(payload, allowedKeys, contextLabel) {
  assert.ok(payload && typeof payload === 'object' && !Array.isArray(payload), `${contextLabel}: expected JSON object`);
  const allowed = new Set(allowedKeys);
  const actualKeys = Object.keys(payload);
  for (const key of actualKeys) {
    assert.ok(
      allowed.has(key),
      `${contextLabel}: unexpected unknown field "${key}" (Go DisallowUnknownFields would reject); got keys [${actualKeys.join(', ')}]`,
    );
  }
}

function paginateById(itemsNewestFirst, beforeId, limit = PAGE_SIZE) {
  let start = 0;
  if (beforeId) {
    const idx = itemsNewestFirst.findIndex((item) => item.id === beforeId);
    if (idx === -1) return { items: [], nextBeforeId: '' };
    start = idx + 1;
  }
  const slice = itemsNewestFirst.slice(start, start + limit);
  const hasMore = start + limit < itemsNewestFirst.length;
  return {
    items: structuredClone(slice),
    nextBeforeId: hasMore && slice.length > 0 ? slice[slice.length - 1].id : '',
  };
}

function createFixtureBackend() {
  const now = 1760000000;
  let seq = 1;

  const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const readyAuto = { available: true, browserApproval: false, approvalMode: 'auto-execute' };

  const agents = [
    {
      id: 'agent-v2-full',
      name: 'Workstation V2 Full',
      machineId: 'machine-v2-full',
      hostname: 'v2-full.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/main-v2', '/srv/repos/three-rt'],
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'workspace-write',
        durableTaskGraph: true,
        projectTasks: 2,
        collaborationTemplates: ['codex-claude-antigravity-v1'],
        orchestrationLiveInput: 1,
        orchestration: {
          codex: readyReview,
          claude: readyReview,
          antigravity: readyReview,
        },
        chat: {
          antigravity: readyReview,
          opencode: { available: false, browserApproval: false, approvalMode: 'review-required', reason: 'not installed' },
        },
      },
    },
    {
      id: 'agent-v2-no-ag',
      name: 'Workstation V2 Partial',
      machineId: 'machine-v2-partial',
      hostname: 'v2-partial.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/partial-v2'],
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'workspace-write',
        durableTaskGraph: true,
        projectTasks: 2,
        collaborationTemplates: ['codex-claude-antigravity-v1'],
        orchestration: {
          codex: readyReview,
          claude: readyReview,
          antigravity: { available: true, browserApproval: false, approvalMode: 'auto-execute' },
        },
        chat: {
          antigravity: { available: true, browserApproval: false, approvalMode: 'auto-execute' },
          opencode: { available: false },
        },
      },
    },
    {
      id: 'agent-v1-legacy',
      name: 'Legacy Bridge V1',
      machineId: 'machine-v1-legacy',
      hostname: 'v1-legacy.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/legacy-v1'],
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'workspace-write',
        durableTaskGraph: true,
        projectTasks: 1,
        orchestration: {
          codex: readyAuto,
          claude: readyAuto,
        },
      },
    },
    {
      id: 'agent-offline',
      name: 'Offline Vault Machine',
      machineId: 'machine-offline',
      hostname: 'offline.local',
      online: false,
      lastSeenAt: now - 3600,
      workingDirs: ['/srv/repos/offline-proj'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
  ];

  const projects = [
    {
      id: 'prj_main',
      name: 'Formal Execution Suite',
      description: 'Primary PB-11 v2+ project with full 3-runtime template.',
      agentId: 'agent-v2-full',
      cwd: '/srv/repos/main-v2',
      createdAt: now - 10,
    },
    {
      id: 'prj_partial',
      name: 'Two-Runtime Project',
      description: 'PB-11 v2+ project missing antigravity review-required approval.',
      agentId: 'agent-v2-no-ag',
      cwd: '/srv/repos/partial-v2',
      createdAt: now - 20,
    },
    {
      id: 'prj_legacy_v1',
      name: 'Legacy V1 Project',
      description: 'Bound to a PB-11 v1 Bridge (read-only for new task runs).',
      agentId: 'agent-v1-legacy',
      cwd: '/srv/repos/legacy-v1',
      createdAt: now - 30,
    },
    {
      id: 'prj_offline',
      name: 'Offline Machine Project',
      description: 'Bound to an offline machine.',
      agentId: 'agent-offline',
      cwd: '/srv/repos/offline-proj',
      createdAt: now - 40,
    },
    {
      id: 'prj_unadvertised',
      name: 'Missing Dir Project',
      description: 'Directory no longer reported by online machine.',
      agentId: 'agent-v2-full',
      cwd: '/srv/repos/no-longer-reported',
      createdAt: now - 50,
    },
    {
      id: 'prj_archived',
      name: 'Archived Audit Project',
      description: 'Archived read-only project with preserved run link and deliveries.',
      agentId: 'agent-v2-full',
      cwd: '/srv/repos/main-v2',
      createdAt: now - 60,
      archivedAt: now - 5,
    },
  ];

  const requirementsByProject = new Map([
    [
      'prj_main',
      [
        { id: 'req_main_1', projectId: 'prj_main', title: 'Core Proof Contract', currentVersion: 2, createdAt: now - 100 },
      ],
    ],
    [
      'prj_partial',
      [
        { id: 'req_partial_1', projectId: 'prj_partial', title: 'Partial Runtime Spec', currentVersion: 1, createdAt: now - 100 },
      ],
    ],
    [
      'prj_legacy_v1',
      [
        { id: 'req_legacy_1', projectId: 'prj_legacy_v1', title: 'Legacy Spec', currentVersion: 1, createdAt: now - 100 },
      ],
    ],
    ['prj_offline', [{ id: 'req_off_1', projectId: 'prj_offline', title: 'Offline Spec', currentVersion: 1, createdAt: now - 100 }]],
    ['prj_unadvertised', [{ id: 'req_unadv_1', projectId: 'prj_unadvertised', title: 'Dir Spec', currentVersion: 1, createdAt: now - 100 }]],
    ['prj_archived', [{ id: 'req_arch_1', projectId: 'prj_archived', title: 'Archived Spec', currentVersion: 1, createdAt: now - 100 }]],
  ]);

  const revisionsByRequirement = new Map([
    [
      'req_main_1',
      [
        { requirementId: 'req_main_1', version: 2, specification: 'Updated formal contract v2.', reason: 'Audit revision', affectedTaskIds: ['ptk_drift'], createdAt: now - 50 },
        { requirementId: 'req_main_1', version: 1, specification: 'Initial formal contract v1.', reason: '', affectedTaskIds: [], createdAt: now - 100 },
      ],
    ],
    ['req_partial_1', [{ requirementId: 'req_partial_1', version: 1, specification: 'Partial spec v1.', reason: '', affectedTaskIds: [], createdAt: now - 100 }]],
    ['req_legacy_1', [{ requirementId: 'req_legacy_1', version: 1, specification: 'Legacy spec v1.', reason: '', affectedTaskIds: [], createdAt: now - 100 }]],
    ['req_off_1', [{ requirementId: 'req_off_1', version: 1, specification: 'Offline spec v1.', reason: '', affectedTaskIds: [], createdAt: now - 100 }]],
    ['req_unadv_1', [{ requirementId: 'req_unadv_1', version: 1, specification: 'Unadvertised spec v1.', reason: '', affectedTaskIds: [], createdAt: now - 100 }]],
    ['req_arch_1', [{ requirementId: 'req_arch_1', version: 1, specification: 'Archived spec v1.', reason: '', affectedTaskIds: [], createdAt: now - 100 }]],
  ]);

  const tasksByProject = new Map([
    [
      'prj_main',
      [
        { id: 'ptk_fresh', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Fresh Start Task', goal: 'Start a fresh bounded run with optional 3-runtime template.', status: 'ready', createdAt: now - 90, updatedAt: now - 90 },
        { id: 'ptk_drift', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Drifted Task', goal: 'Adopt requirement v2 on the original bound run.', status: 'needs_review', createdAt: now - 85, updatedAt: now - 50 },
        { id: 'ptk_deliver', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Delivery Verification Task', goal: 'Submit and accept verified commit evidence.', status: 'ready', createdAt: now - 80, updatedAt: now - 60 },
        { id: 'ptk_no_candidate', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Completed Without Candidate Task', goal: 'Completed run with deliveryCandidate null.', status: 'ready', createdAt: now - 78, updatedAt: now - 78 },
        { id: 'ptk_legacy_hub', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Legacy Hub Omitted Candidate Task', goal: 'Legacy Hub omitting deliveryCandidate field.', status: 'ready', createdAt: now - 77, updatedAt: now - 77 },
        { id: 'ptk_recoverable', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Recoverable Empty Run Task', goal: 'Recover a bound run whose initial prompt has not committed yet.', status: 'ready', createdAt: now - 75, updatedAt: now - 75 },
        { id: 'ptk_missing', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Missing History Task', goal: 'Bound orchestration run history was removed.', status: 'ready', createdAt: now - 70, updatedAt: now - 70 },
        { id: 'ptk_conflicts', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Conflict Test Task', goal: 'Exercise backend conflict codes and refresh recovery.', status: 'ready', createdAt: now - 65, updatedAt: now - 65 },
        { id: 'ptk_retry_reload', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Retry Reload Recovery Task', goal: 'Exercise keyed uncertain retry across page reload.', status: 'ready', createdAt: now - 62, updatedAt: now - 62 },
        { id: 'ptk_late_flight', projectId: 'prj_main', requirementId: 'req_main_1', requirementVersion: 2, title: 'Late Flight Isolation Task', goal: 'Exercise late response isolation when switching tasks.', status: 'ready', createdAt: now - 60, updatedAt: now - 60 },
      ],
    ],
    [
      'prj_partial',
      [
        { id: 'ptk_partial', projectId: 'prj_partial', requirementId: 'req_partial_1', requirementVersion: 1, title: 'Partial Template Task', goal: 'Check honest 3-runtime template gating.', status: 'ready', createdAt: now - 90, updatedAt: now - 90 },
      ],
    ],
    [
      'prj_legacy_v1',
      [
        { id: 'ptk_legacy', projectId: 'prj_legacy_v1', requirementId: 'req_legacy_1', requirementVersion: 1, title: 'Legacy V1 Task', goal: 'Verify read-only fallback on v1 Bridge.', status: 'accepted', createdAt: now - 90, updatedAt: now - 90 },
      ],
    ],
    [
      'prj_offline',
      [
        { id: 'ptk_offline', projectId: 'prj_offline', requirementId: 'req_off_1', requirementVersion: 1, title: 'Offline Machine Task', goal: 'Verify honest offline gating.', status: 'ready', createdAt: now - 90, updatedAt: now - 90 },
      ],
    ],
    [
      'prj_unadvertised',
      [
        { id: 'ptk_unadvertised', projectId: 'prj_unadvertised', requirementId: 'req_unadv_1', requirementVersion: 1, title: 'Unadvertised Dir Task', goal: 'Verify honest directory unavailable gating.', status: 'ready', createdAt: now - 90, updatedAt: now - 90 },
      ],
    ],
    [
      'prj_archived',
      [
        { id: 'ptk_archived', projectId: 'prj_archived', requirementId: 'req_arch_1', requirementVersion: 1, title: 'Archived Verified Task', goal: 'History and run link stay readable when archived.', status: 'needs_review', createdAt: now - 90, updatedAt: now - 90 },
      ],
    ],
  ]);

  const taskExecutionById = new Map([
    ['ptk_fresh', { id: 'ptk_fresh', projectId: 'prj_main', title: 'Fresh Start Task', goal: 'Start a fresh bounded run with optional 3-runtime template.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: '', runRequirementVersion: 0, lastPromptSeq: 0, deliveryCandidate: null }],
    ['ptk_drift', { id: 'ptk_drift', projectId: 'prj_main', title: 'Drifted Task', goal: 'Adopt requirement v2 on the original bound run.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: 'run_drift_orig_1', runRequirementVersion: 1, lastPromptSeq: 1, runStatus: 'completed', deliveryCandidate: null }],
    [
      'ptk_deliver',
      {
        id: 'ptk_deliver',
        projectId: 'prj_main',
        title: 'Delivery Verification Task',
        goal: 'Submit and accept verified commit evidence.',
        requirementId: 'req_main_1',
        requirementVersion: 2,
        archived: false,
        runId: 'run_deliver_1',
        runRequirementVersion: 2,
        lastPromptSeq: 3,
        runStatus: 'completed',
        deliveryCandidate: {
          gitHead: SHA256_VALID,
          promptSeq: 3,
          requirementVersion: 2,
          evidenceSeq: 35,
        },
      },
    ],
    ['ptk_no_candidate', { id: 'ptk_no_candidate', projectId: 'prj_main', title: 'Completed Without Candidate Task', goal: 'Completed run with deliveryCandidate null.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: 'run_no_cand_1', runRequirementVersion: 2, lastPromptSeq: 1, runStatus: 'completed', deliveryCandidate: null }],
    // Intentionally OMITS deliveryCandidate key to emulate a legacy Hub response!
    ['ptk_legacy_hub', { id: 'ptk_legacy_hub', projectId: 'prj_main', title: 'Legacy Hub Omitted Candidate Task', goal: 'Legacy Hub omitting deliveryCandidate field.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: 'run_legacy_hub_1', runRequirementVersion: 2, lastPromptSeq: 1, runStatus: 'completed' }],
    ['ptk_recoverable', { id: 'ptk_recoverable', projectId: 'prj_main', title: 'Recoverable Empty Run Task', goal: 'Recover a bound run whose initial prompt has not committed yet.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: 'run_empty_queued_1', runRequirementVersion: 2, lastPromptSeq: 0, runStatus: 'queued', deliveryCandidate: null }],
    ['ptk_missing', { id: 'ptk_missing', projectId: 'prj_main', title: 'Missing History Task', goal: 'Bound orchestration run history was removed.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: 'run_deleted_999', runRequirementVersion: 2, lastPromptSeq: 1, runStatus: 'missing', deliveryCandidate: null }],
    [
      'ptk_conflicts',
      {
        id: 'ptk_conflicts',
        projectId: 'prj_main',
        title: 'Conflict Test Task',
        goal: 'Exercise backend conflict codes and refresh recovery.',
        requirementId: 'req_main_1',
        requirementVersion: 2,
        archived: false,
        runId: 'run_conflict_1',
        runRequirementVersion: 2,
        lastPromptSeq: 2,
        runStatus: 'completed',
        deliveryCandidate: {
          gitHead: SHA1_CURRENT,
          promptSeq: 2,
          requirementVersion: 2,
          evidenceSeq: 19,
        },
      },
    ],
    ['ptk_retry_reload', { id: 'ptk_retry_reload', projectId: 'prj_main', title: 'Retry Reload Recovery Task', goal: 'Exercise keyed uncertain retry across page reload.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: 'run_retry_1', runRequirementVersion: 2, lastPromptSeq: 1, runStatus: 'completed', deliveryCandidate: null }],
    ['ptk_late_flight', { id: 'ptk_late_flight', projectId: 'prj_main', title: 'Late Flight Isolation Task', goal: 'Exercise late response isolation when switching tasks.', requirementId: 'req_main_1', requirementVersion: 2, archived: false, runId: 'run_late_1', runRequirementVersion: 2, lastPromptSeq: 1, runStatus: 'completed', deliveryCandidate: null }],
    ['ptk_partial', { id: 'ptk_partial', projectId: 'prj_partial', title: 'Partial Template Task', goal: 'Check honest 3-runtime template gating.', requirementId: 'req_partial_1', requirementVersion: 1, archived: false, runId: '', runRequirementVersion: 0, lastPromptSeq: 0, deliveryCandidate: null }],
    ['ptk_legacy', { id: 'ptk_legacy', projectId: 'prj_legacy_v1', title: 'Legacy V1 Task', goal: 'Verify read-only fallback on v1 Bridge.', requirementId: 'req_legacy_1', requirementVersion: 1, archived: false, runId: 'run_legacy_hist_1', runRequirementVersion: 1, lastPromptSeq: 1, runStatus: 'completed', deliveryCandidate: null }],
    ['ptk_offline', { id: 'ptk_offline', projectId: 'prj_offline', title: 'Offline Machine Task', goal: 'Verify honest offline gating.', requirementId: 'req_off_1', requirementVersion: 1, archived: false, runId: '', runRequirementVersion: 0, lastPromptSeq: 0, deliveryCandidate: null }],
    ['ptk_unadvertised', { id: 'ptk_unadvertised', projectId: 'prj_unadvertised', title: 'Unadvertised Dir Task', goal: 'Verify honest directory unavailable gating.', requirementId: 'req_unadv_1', requirementVersion: 1, archived: false, runId: '', runRequirementVersion: 0, lastPromptSeq: 0, deliveryCandidate: null }],
    ['ptk_archived', { id: 'ptk_archived', projectId: 'prj_archived', title: 'Archived Verified Task', goal: 'History and run link stay readable when archived.', requirementId: 'req_arch_1', requirementVersion: 1, archived: true, runId: 'run_archived_1', runRequirementVersion: 1, lastPromptSeq: 1, runStatus: 'completed', deliveryCandidate: null }],
  ]);

  const orchestrationRuns = new Map([
    ['run_drift_orig_1', { id: 'run_drift_orig_1', agentId: 'agent-v2-full', title: 'Drifted Task', cwd: '/srv/repos/main-v2', prompt: 'Initial drift goal', mode: 'collaboration', status: 'completed', createdAt: now - 85, updatedAt: now - 80 }],
    ['run_deliver_1', { id: 'run_deliver_1', agentId: 'agent-v2-full', title: 'Delivery Verification Task', cwd: '/srv/repos/main-v2', prompt: 'Verify evidence', mode: 'collaboration', status: 'completed', createdAt: now - 80, updatedAt: now - 70 }],
    ['run_no_cand_1', { id: 'run_no_cand_1', agentId: 'agent-v2-full', title: 'Completed Without Candidate Task', cwd: '/srv/repos/main-v2', prompt: 'Completed without candidate', mode: 'collaboration', status: 'completed', createdAt: now - 78, updatedAt: now - 76 }],
    ['run_legacy_hub_1', { id: 'run_legacy_hub_1', agentId: 'agent-v2-full', title: 'Legacy Hub Omitted Candidate Task', cwd: '/srv/repos/main-v2', prompt: 'Legacy hub check', mode: 'collaboration', status: 'completed', createdAt: now - 77, updatedAt: now - 75 }],
    ['run_legacy_hist_1', { id: 'run_legacy_hist_1', agentId: 'agent-v1-legacy', title: 'Legacy V1 Task', cwd: '/srv/repos/legacy-v1', prompt: 'Legacy goal', mode: 'collaboration', status: 'completed', createdAt: now - 90, updatedAt: now - 88 }],
    ['run_archived_1', { id: 'run_archived_1', agentId: 'agent-v2-full', title: 'Archived Verified Task', cwd: '/srv/repos/main-v2', prompt: 'Archived goal', mode: 'collaboration', status: 'completed', createdAt: now - 90, updatedAt: now - 86 }],
    ['run_conflict_1', { id: 'run_conflict_1', agentId: 'agent-v2-full', title: 'Conflict Test Task', cwd: '/srv/repos/main-v2', prompt: 'Conflict test', mode: 'collaboration', status: 'completed', createdAt: now - 65, updatedAt: now - 60 }],
    ['run_retry_1', { id: 'run_retry_1', agentId: 'agent-v2-full', title: 'Retry Reload Recovery Task', cwd: '/srv/repos/main-v2', prompt: 'Retry reload test', mode: 'collaboration', status: 'completed', createdAt: now - 62, updatedAt: now - 60 }],
    ['run_late_1', { id: 'run_late_1', agentId: 'agent-v2-full', title: 'Late Flight Isolation Task', cwd: '/srv/repos/main-v2', prompt: 'Late flight test', mode: 'collaboration', status: 'completed', createdAt: now - 60, updatedAt: now - 58 }],
  ]);

  // Seed deliveries for ptk_deliver covering ALL stale-vs-current classifications + cursor pagination (>50 items).
  const deliverTaskDeliveries = [
    {
      id: 'dlv_current_ready',
      taskId: 'ptk_deliver',
      runId: 'run_deliver_1',
      promptSeq: 3,
      requirementVersion: 2,
      evidenceSeq: 31,
      gitHead: '1'.repeat(40),
      sourceDigest: 'e'.repeat(64),
      commands: [{ eventSeq: 30, command: 'go test ./internal/hub -count=1', exitCode: 0 }],
      createdAt: now - 10,
    },
    {
      id: 'dlv_stale_prompt',
      taskId: 'ptk_deliver',
      runId: 'run_deliver_1',
      promptSeq: 2,
      requirementVersion: 2,
      evidenceSeq: 21,
      gitHead: '2'.repeat(40),
      sourceDigest: 'd'.repeat(64),
      commands: [{ eventSeq: 20, command: 'npm test', exitCode: 0 }],
      createdAt: now - 20,
    },
    {
      id: 'dlv_stale_revision',
      taskId: 'ptk_deliver',
      runId: 'run_deliver_1',
      promptSeq: 1,
      requirementVersion: 1,
      evidenceSeq: 11,
      gitHead: '3'.repeat(40),
      sourceDigest: 'c'.repeat(64),
      commands: [{ eventSeq: 10, command: 'make test', exitCode: 0 }],
      createdAt: now - 30,
      acceptedAt: now - 28,
    },
    {
      id: 'dlv_stale_run',
      taskId: 'ptk_deliver',
      runId: 'run_other_prior',
      promptSeq: 3,
      requirementVersion: 2,
      evidenceSeq: 5,
      gitHead: '4'.repeat(40),
      sourceDigest: 'b'.repeat(64),
      commands: [{ eventSeq: 4, command: 'pytest -q', exitCode: 0 }],
      createdAt: now - 40,
    },
  ];
  // Add 50 older deliveries so total is 54 -> page 1 = 50, page 2 = 4.
  for (let i = 50; i >= 1; i -= 1) {
    deliverTaskDeliveries.push({
      id: `dlv_page_${String(i).padStart(3, '0')}`,
      taskId: 'ptk_deliver',
      runId: 'run_deliver_1',
      promptSeq: 1,
      requirementVersion: 1,
      evidenceSeq: i,
      gitHead: String(i % 10).repeat(40),
      sourceDigest: String((i + 1) % 10).repeat(64),
      commands: [{ eventSeq: i, command: `echo check-${i}`, exitCode: 0 }],
      createdAt: now - 100 - (51 - i),
    });
  }

  const deliveriesByTask = new Map([
    ['ptk_deliver', deliverTaskDeliveries],
    [
      'ptk_legacy',
      [
        {
          id: 'dlv_legacy_1',
          taskId: 'ptk_legacy',
          runId: 'run_legacy_hist_1',
          promptSeq: 1,
          requirementVersion: 1,
          evidenceSeq: 8,
          gitHead: '5'.repeat(40),
          sourceDigest: 'f'.repeat(64),
          commands: [{ eventSeq: 7, command: 'lake build', exitCode: 0 }],
          createdAt: now - 50,
          acceptedAt: now - 45,
        },
      ],
    ],
    [
      'ptk_archived',
      [
        {
          id: 'dlv_arch_1',
          taskId: 'ptk_archived',
          runId: 'run_archived_1',
          promptSeq: 1,
          requirementVersion: 1,
          evidenceSeq: 9,
          gitHead: '6'.repeat(40),
          sourceDigest: '9'.repeat(64),
          commands: [{ eventSeq: 8, command: 'cargo test', exitCode: 0 }],
          createdAt: now - 50,
        },
      ],
    ],
    [
      'ptk_conflicts',
      [
        {
          id: 'dlv_conflict_stale_accept',
          taskId: 'ptk_conflicts',
          runId: 'run_conflict_1',
          promptSeq: 2,
          requirementVersion: 2,
          evidenceSeq: 15,
          gitHead: '7'.repeat(40),
          sourceDigest: '8'.repeat(64),
          commands: [{ eventSeq: 14, command: 'go test ./...', exitCode: 0 }],
          createdAt: now - 40,
        },
      ],
    ],
  ]);

  const runReceiptsByKey = new Map();

  // Assistant + Chat sessions + Structured routes + Task run fault-injection state
  const state = {
    assistant: null, // starts unbound!
    forceBindConflictAssistant: null, // when set, POST /api/assistant returns 409 ASSISTANT_ALREADY_BOUND & sets assistant
    failNextChatPromptError: null, // when set, next WS prompt frame gets an error frame before acceptance
    nextRunConflictCode: null,
    nextRunFailure: null, // { status, code, recordReceiptFirst?, markCompleted?, advanceVersionTo? }
    holdNextRunTaskId: null, // holds POST /runs for this taskId until releaseHeldRun() is called
    heldRunReached: false,
    heldRunResolver: null,
    nextDeliverySubmitConflictCode: null,
    nextDeliveryAcceptConflictCode: null,
    routeApplyConflictById: new Map(),
    sessions: [
      {
        id: 'ses_ordinary_other',
        agentId: 'agent-v2-full',
        title: 'Unrelated Ordinary Chat',
        remoteThreadId: 'thr_other_1',
        createdAt: now - 500,
        updatedAt: now - 400,
      },
    ],
    // Owned sessions beyond the 100-item GET /api/sessions index (resolved via GET /api/sessions/{sid})
    offListSessions: [
      {
        id: 'ses_offlist_105',
        agentId: 'agent-v2-no-ag',
        title: 'Older Off-List Proof Session #105',
        remoteThreadId: 'thr_offlist_105',
        createdAt: now - 9000,
        updatedAt: now - 8500,
      },
    ],
    sessionDetailMode: 'normal', // 'normal' | 'legacy_405' | 'legacy_404' | 'error_503'
    holdSessionDetailSid: null,
    heldSessionDetailReached: false,
    heldSessionDetailResolver: null,
    assistantGetFailure: null, // { status, code, message } | { rawJson }
    messagesBySession: new Map([
      [
        'ses_ordinary_other',
        [{ id: 'msg_other_1', sessionId: 'ses_ordinary_other', role: 'assistant', content: 'Other session greeting', createdAt: now - 450 }],
      ],
      [
        'ses_offlist_105',
        [{ id: 'msg_offlist_105', sessionId: 'ses_offlist_105', role: 'assistant', content: 'Off-list history #105 survived top-100 cap.', createdAt: now - 8600 }],
      ],
    ]),
    routes: [], // starts empty to verify honest empty state first
  };

  function findOwnedSession(sid) {
    return state.sessions.find((s) => s.id === sid) || state.offListSessions.find((s) => s.id === sid) || null;
  }

  const requests = [];
  const mutations = [];
  const wsEvents = [];
  let activeChatWs = null;

  function findProject(projectId) {
    return projects.find((item) => item.id === projectId);
  }

  function runRequestDigest(body) {
    return JSON.stringify({
      requirementVersion: body.requirementVersion,
      prompt: body.prompt || '',
      template: body.template || '',
      maxTurns: body.maxTurns || 0,
      restartNativeTasks: body.restartNativeTasks || [],
      requestId: body.requestId || '',
    });
  }

  function buildInboxSnapshot() {
    const pendingDeliveries = [];
    const deliverDetail = taskExecutionById.get('ptk_deliver');
    const currentReady = (deliveriesByTask.get('ptk_deliver') || []).find((d) => d.id === 'dlv_current_ready');
    if (deliverDetail && currentReady && !currentReady.acceptedAt) {
      pendingDeliveries.push({
        projectId: 'prj_main',
        taskId: 'ptk_deliver',
        deliveryId: currentReady.id,
        runId: currentReady.runId,
        title: deliverDetail.title,
        requirementVersion: currentReady.requirementVersion,
        gitHead: currentReady.gitHead,
      });
    }
    return {
      interactions: [],
      deliveries: pendingDeliveries,
      unavailableRunIds: [],
      hasMoreRuns: false,
      hasMoreDeliveries: false,
    };
  }

  function seedRoutesForPanelTest() {
    const list = [
      {
        id: 'rt_pending_with_prior',
        requestId: 'req-prior-1',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_deliver',
        requirementVersion: 2,
        prompt: 'Continue verification on bound task run_deliver_1.',
        state: 'pending',
        createdAt: now - 10,
        updatedAt: now - 10,
      },
      {
        id: 'rt_pending_reject',
        requestId: 'req-reject-2',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_fresh',
        requirementVersion: 2,
        prompt: 'Alternative speculative step to reject.',
        state: 'pending',
        createdAt: now - 12,
        updatedAt: now - 12,
      },
      {
        id: 'rt_conflict_rev',
        requestId: 'req-conflict-rev',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_deliver',
        requirementVersion: 1,
        prompt: 'Stale v1 proposal.',
        state: 'pending',
        createdAt: now - 14,
        updatedAt: now - 14,
      },
      {
        id: 'rt_conflict_arch',
        requestId: 'req-conflict-arch',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_archived',
        taskId: 'ptk_archived',
        requirementVersion: 1,
        prompt: 'Proposal targeting archived project.',
        state: 'pending',
        createdAt: now - 15,
        updatedAt: now - 15,
      },
      {
        id: 'rt_conflict_runtime',
        requestId: 'req-conflict-rt',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_legacy_v1',
        taskId: 'ptk_legacy',
        requirementVersion: 1,
        prompt: 'Proposal targeting legacy v1 Bridge.',
        state: 'pending',
        createdAt: now - 16,
        updatedAt: now - 16,
      },
      {
        id: 'rt_conflict_closed',
        requestId: 'req-conflict-closed',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_fresh',
        requirementVersion: 2,
        prompt: 'Proposal closed elsewhere.',
        state: 'pending',
        createdAt: now - 17,
        updatedAt: now - 17,
      },
      {
        id: 'rt_conflict_active',
        requestId: 'req-conflict-active',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_deliver',
        requirementVersion: 2,
        prompt: 'Proposal while run is active.',
        state: 'pending',
        createdAt: now - 18,
        updatedAt: now - 18,
      },
      {
        id: 'rt_applied_existing',
        requestId: 'req-applied-1',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_deliver',
        requirementVersion: 2,
        prompt: 'Previously applied route instruction.',
        state: 'applied',
        runId: 'run_deliver_1',
        promptSeq: 3,
        createdAt: now - 25,
        updatedAt: now - 24,
      },
      {
        id: 'rt_rejected_existing',
        requestId: 'req-rejected-1',
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_fresh',
        requirementVersion: 2,
        prompt: 'Previously rejected route instruction.',
        state: 'rejected',
        createdAt: now - 30,
        updatedAt: now - 29,
      },
    ];
    // Add 45 more routes so total is 54 -> triggers cursor pagination (page 1 = 50, page 2 = 4).
    for (let i = 45; i >= 1; i -= 1) {
      list.push({
        id: `rt_paged_${String(i).padStart(3, '0')}`,
        requestId: `req-paged-${i}`,
        sessionId: state.assistant?.id || 'ses_asst_1',
        projectId: 'prj_main',
        taskId: 'ptk_fresh',
        requirementVersion: 2,
        prompt: `Historical paged route #${i}`,
        state: i % 2 === 0 ? 'applied' : 'rejected',
        ...(i % 2 === 0 ? { runId: 'run_deliver_1', promptSeq: 1 } : {}),
        createdAt: now - 100 - (46 - i),
        updatedAt: now - 100 - (46 - i),
      });
    }
    state.routes = list;
    state.routeApplyConflictById.set('rt_conflict_rev', 'PROJECT_TASK_REVISION_CHANGED');
    state.routeApplyConflictById.set('rt_conflict_arch', 'PROJECT_ARCHIVED');
    state.routeApplyConflictById.set('rt_conflict_runtime', 'PROJECT_TASK_RUNTIME_UNAVAILABLE');
    state.routeApplyConflictById.set('rt_conflict_closed', 'ASSISTANT_ROUTE_CLOSED');
    state.routeApplyConflictById.set('rt_conflict_active', 'RUN_ACTIVE');
  }

  async function handleRoute(route) {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();
    const rawBody = req.postData();
    requests.push({ method, pathname, search: url.search, rawBody });

    const errorJson = (status, code, message) => route.fulfill({ status, json: { error: message, code, message } });

    if (pathname === '/api/me' && method === 'GET') {
      return route.fulfill({
        json: {
          nativeUserInputProtocolVersion: 3,
          user: { id: 'usr_qa', username: 'qa_desktop', createdAt: now - 10000, features: [] },
        },
      });
    }
    if (pathname === '/api/auth/config' && method === 'GET') {
      return route.fulfill({ json: { registrationEnabled: false, turnstileSiteKey: '' } });
    }
    if (pathname === '/api/agents' && method === 'GET') {
      return route.fulfill({ json: { agents: structuredClone(agents) } });
    }
    if (pathname === '/api/inbox' && method === 'GET') {
      return route.fulfill({ json: buildInboxSnapshot() });
    }
    if (pathname === '/api/sessions' && method === 'GET') {
      return route.fulfill({ json: { sessions: structuredClone(state.sessions) } });
    }
    if (pathname === '/api/sessions' && method === 'POST') {
      mutations.push({ method, pathname, body: req.postDataJSON() });
      const created = {
        id: `ses_unexpected_${seq++}`,
        agentId: req.postDataJSON()?.agentId || 'agent-v2-full',
        title: 'Unexpected Session',
        createdAt: now + seq,
        updatedAt: now + seq,
      };
      state.sessions.unshift(created);
      state.messagesBySession.set(created.id, []);
      return route.fulfill({ status: 201, json: { session: structuredClone(created) } });
    }

    const sessionDetailMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionDetailMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionDetailMatch[1]);
      if (state.holdSessionDetailSid === sid) {
        state.holdSessionDetailSid = null;
        state.heldSessionDetailReached = true;
        await new Promise((resolve) => {
          state.heldSessionDetailResolver = resolve;
        });
        state.heldSessionDetailResolver = null;
      }
      if (state.sessionDetailMode === 'legacy_405') {
        return route.fulfill({ status: 405, contentType: 'text/plain', body: 'Method Not Allowed' });
      }
      if (state.sessionDetailMode === 'legacy_404') {
        return route.fulfill({ status: 404, contentType: 'text/plain', body: '404 page not found\n' });
      }
      if (state.sessionDetailMode === 'error_503') {
        return errorJson(503, 'STORE_ERROR', 'temporary session store outage');
      }
      const owned = findOwnedSession(sid);
      if (!owned) {
        return errorJson(404, 'NOT_FOUND', 'session not found');
      }
      return route.fulfill({ json: { session: structuredClone(owned) } });
    }

    const sessionMsgsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (sessionMsgsMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionMsgsMatch[1]);
      if (!findOwnedSession(sid)) {
        return errorJson(404, 'NOT_FOUND', 'session not found');
      }
      return route.fulfill({ json: { messages: structuredClone(state.messagesBySession.get(sid) || []) } });
    }

    const sessionRunsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/runs$/);
    if (sessionRunsMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionRunsMatch[1]);
      if (!findOwnedSession(sid)) {
        return errorJson(404, 'NOT_FOUND', 'session not found');
      }
      return route.fulfill({ json: { runs: [] } });
    }

    const sessionStatsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/stats$/);
    if (sessionStatsMatch && method === 'GET') {
      return route.fulfill({
        json: {
          turns: [],
          summary: {
            turnCount: 0,
            unknownTurnCount: 0,
            partialTurnCount: 0,
            knownTokens: {
              inputTokens: null,
              inputUncachedTokens: null,
              cacheReadTokens: null,
              cacheWriteTokens: null,
              outputTokens: null,
              reasoningTokens: null,
              totalTokens: null,
            },
          },
          nextCursor: '',
        },
      });
    }

    // Orchestration read endpoints
    if (pathname === '/api/orchestrations' && method === 'GET') {
      return route.fulfill({ json: { runs: structuredClone(Array.from(orchestrationRuns.values())), nextCursor: '' } });
    }
    const orchRunMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)$/);
    if (orchRunMatch && method === 'GET') {
      const runId = decodeURIComponent(orchRunMatch[1]);
      const run = orchestrationRuns.get(runId);
      if (!run) return errorJson(404, 'NOT_FOUND', 'run not found');
      return route.fulfill({ json: { run: structuredClone(run) } });
    }
    if (/^\/api\/orchestrations\/[^/]+\/events$/.test(pathname) && method === 'GET') {
      return route.fulfill({ json: { events: [], hasMoreBefore: false } });
    }
    if (/^\/api\/orchestrations\/[^/]+\/progress$/.test(pathname) && method === 'GET') {
      return route.fulfill({ json: { tasks: [], rounds: [], summary: '' } });
    }
    if (pathname.endsWith('/presets') && method === 'GET') {
      return route.fulfill({ json: { presets: [] } });
    }
    if (/^\/api\/agents\/[^/]+\/cli-config\/official-models$/.test(pathname) && method === 'GET') {
      return route.fulfill({ json: { models: [] } });
    }
    if (/^\/api\/agents\/[^/]+\/runtime-assets$/.test(pathname) && method === 'GET') {
      return route.fulfill({ json: { assets: [] } });
    }

    // --- Project Work endpoints ---
    if (pathname === '/api/projects' && method === 'GET') {
      const page = paginateById(projects, url.searchParams.get('beforeId') || '');
      return route.fulfill({ json: { projects: page.items, nextBeforeId: page.nextBeforeId } });
    }

    const projectDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(projectDetailMatch[1]);
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      const reqCursor = url.searchParams.get('requirementBeforeId') || url.searchParams.get('requirementsBeforeId') || '';
      const taskCursor = url.searchParams.get('taskBeforeId') || url.searchParams.get('tasksBeforeId') || '';
      const reqPage = paginateById(requirementsByProject.get(projectId) || [], reqCursor);
      const taskPage = paginateById(tasksByProject.get(projectId) || [], taskCursor);
      return route.fulfill({
        json: {
          project: structuredClone(project),
          requirements: reqPage.items,
          nextRequirementBeforeId: reqPage.nextBeforeId,
          tasks: taskPage.items,
          nextTaskBeforeId: taskPage.nextBeforeId,
        },
      });
    }

    const getReqMatch = pathname.match(/^\/api\/projects\/([^/]+)\/requirements\/([^/]+)$/);
    if (getReqMatch && method === 'GET') {
      const projectId = decodeURIComponent(getReqMatch[1]);
      const reqId = decodeURIComponent(getReqMatch[2]);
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

    // --- Task Execution & Delivery endpoints ---
    const getTaskExecMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
    if (getTaskExecMatch && method === 'GET') {
      const projectId = decodeURIComponent(getTaskExecMatch[1]);
      const taskId = decodeURIComponent(getTaskExecMatch[2]);
      const detail = taskExecutionById.get(taskId);
      if (!detail || detail.projectId !== projectId) return errorJson(404, 'NOT_FOUND', 'task not found');
      return route.fulfill({ json: { task: structuredClone(detail) } });
    }

    const runTaskMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/runs$/);
    if (runTaskMatch && method === 'POST') {
      const projectId = decodeURIComponent(runTaskMatch[1]);
      const taskId = decodeURIComponent(runTaskMatch[2]);
      const body = req.postDataJSON();
      assertAllowedKeys(
        body,
        ['requirementVersion', 'prompt', 'template', 'maxTurns', 'restartNativeTasks', 'requestId'],
        `POST ${pathname}`,
      );
      mutations.push({ method, pathname, body: structuredClone(body) });

      if (state.holdNextRunTaskId === taskId) {
        state.holdNextRunTaskId = null;
        state.heldRunReached = true;
        await new Promise((resolve) => {
          state.heldRunResolver = resolve;
        });
        state.heldRunResolver = null;
      }

      const detail = taskExecutionById.get(taskId);
      if (!detail || detail.projectId !== projectId) return errorJson(404, 'NOT_FOUND', 'task not found');

      const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
      if (body.requestId !== undefined && (!requestId || Buffer.byteLength(requestId, 'utf8') > 128)) {
        return errorJson(400, 'BAD_PROJECT_TASK_REQUEST_ID', 'request id must contain 1 to 128 bytes');
      }
      const receiptKey = requestId ? `${projectId}:${taskId}:${requestId}` : '';
      const digest = runRequestDigest(body);

      // Idempotent replay BEFORE validation/status checks (mirrors internal/hub/project_runs.go:70,94-114)
      if (receiptKey && runReceiptsByKey.has(receiptKey)) {
        const existing = runReceiptsByKey.get(receiptKey);
        if (existing.digest !== digest) {
          return errorJson(409, 'PROJECT_TASK_REQUEST_CONFLICT', 'this request id already belongs to a different task instruction');
        }
        const existingRun = orchestrationRuns.get(existing.runId) || { id: existing.runId, status: detail.runStatus || 'completed' };
        return route.fulfill({
          status: 200,
          json: {
            run: structuredClone(existingRun),
            receipt: { runId: existing.runId, promptSeq: existing.promptSeq },
          },
        });
      }

      if (state.nextRunFailure) {
        const failure = state.nextRunFailure;
        state.nextRunFailure = null;
        if (failure.recordReceiptFirst && receiptKey) {
          const runId = detail.runId || `run_started_${seq++}`;
          const nextSeq = detail.lastPromptSeq + 1;
          detail.runId = runId;
          detail.runRequirementVersion = body.requirementVersion;
          detail.lastPromptSeq = nextSeq;
          detail.runStatus = failure.markCompleted ? 'completed' : 'running';
          if (typeof failure.advanceVersionTo === 'number') {
            detail.requirementVersion = failure.advanceVersionTo;
            const summary = (tasksByProject.get(projectId) || []).find((t) => t.id === taskId);
            if (summary) summary.requirementVersion = failure.advanceVersionTo;
          }
          const project = findProject(projectId);
          orchestrationRuns.set(runId, {
            id: runId,
            agentId: project.agentId,
            title: detail.title,
            cwd: project.cwd,
            prompt: body.prompt || detail.goal,
            mode: 'collaboration',
            template: body.template || orchestrationRuns.get(runId)?.template || '',
            status: detail.runStatus,
            createdAt: orchestrationRuns.get(runId)?.createdAt || now + seq,
            updatedAt: now + seq,
          });
          runReceiptsByKey.set(receiptKey, { digest, runId, promptSeq: nextSeq });
        }
        return errorJson(failure.status, failure.code, `fixture failure: ${failure.code}`);
      }

      if (state.nextRunConflictCode) {
        const code = state.nextRunConflictCode;
        state.nextRunConflictCode = null;
        return errorJson(409, code, `fixture conflict: ${code}`);
      }

      if (detail.archived) return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      if (body.requirementVersion !== detail.requirementVersion) {
        return errorJson(409, 'PROJECT_TASK_REVISION_CHANGED', 'requirement version mismatch');
      }

      const isCreate = !detail.runId;
      const runId = isCreate ? `run_started_${seq++}` : detail.runId;
      if (!isCreate) {
        assert.equal(body.template, undefined, 'Continuing a task run must omit template');
      }
      const nextSeq = detail.lastPromptSeq + 1;
      detail.runId = runId;
      detail.runRequirementVersion = body.requirementVersion;
      detail.lastPromptSeq = nextSeq;
      detail.runStatus = 'running';

      const project = findProject(projectId);
      const runRecord = {
        id: runId,
        agentId: project.agentId,
        title: detail.title,
        cwd: project.cwd,
        prompt: body.prompt || detail.goal,
        mode: 'collaboration',
        template: body.template || orchestrationRuns.get(runId)?.template || '',
        status: 'running',
        createdAt: orchestrationRuns.get(runId)?.createdAt || now + seq,
        updatedAt: now + seq,
      };
      orchestrationRuns.set(runId, runRecord);
      const responseJson = { run: structuredClone(runRecord) };
      if (receiptKey) {
        runReceiptsByKey.set(receiptKey, { digest, runId, promptSeq: nextSeq });
        responseJson.receipt = { runId, promptSeq: nextSeq };
      }
      return route.fulfill({ status: isCreate ? 201 : 200, json: responseJson });
    }

    const deliveriesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries$/);
    if (deliveriesMatch && method === 'GET') {
      const taskId = decodeURIComponent(deliveriesMatch[2]);
      const list = deliveriesByTask.get(taskId) || [];
      const page = paginateById(list, url.searchParams.get('beforeId') || '');
      return route.fulfill({ json: { deliveries: page.items, nextBeforeId: page.nextBeforeId } });
    }

    if (deliveriesMatch && method === 'POST') {
      const projectId = decodeURIComponent(deliveriesMatch[1]);
      const taskId = decodeURIComponent(deliveriesMatch[2]);
      const body = req.postDataJSON();
      assertAllowedKeys(body, ['head', 'requirementVersion'], `POST ${pathname}`);
      mutations.push({ method, pathname, body: structuredClone(body) });

      if (state.nextDeliverySubmitConflictCode) {
        const code = state.nextDeliverySubmitConflictCode;
        state.nextDeliverySubmitConflictCode = null;
        return errorJson(409, code, `fixture delivery conflict: ${code}`);
      }

      const detail = taskExecutionById.get(taskId);
      if (!detail || detail.projectId !== projectId) return errorJson(404, 'NOT_FOUND', 'task not found');
      if (detail.archived) return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(body.head)) {
        return errorJson(400, 'BAD_DELIVERY', 'invalid commit SHA');
      }

      const delivery = {
        id: `dlv_created_${seq++}`,
        taskId,
        runId: detail.runId,
        promptSeq: detail.lastPromptSeq,
        requirementVersion: body.requirementVersion,
        evidenceSeq: detail.deliveryCandidate?.evidenceSeq || 100 + seq,
        gitHead: body.head,
        sourceDigest: 'f0'.repeat(32),
        commands: [
          { eventSeq: 98 + seq, command: 'go test ./internal/hub -run TestProject', exitCode: 0 },
        ],
        createdAt: now + seq,
      };
      const list = deliveriesByTask.get(taskId) || [];
      list.unshift(delivery);
      deliveriesByTask.set(taskId, list);
      const summary = (tasksByProject.get(projectId) || []).find((t) => t.id === taskId);
      if (summary) summary.status = 'needs_review';
      return route.fulfill({ status: 200, json: { delivery: structuredClone(delivery) } });
    }

    const acceptDeliveryMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries\/([^/]+)\/accept$/);
    if (acceptDeliveryMatch && method === 'POST') {
      assert.ok(!rawBody || rawBody.length === 0, `POST ${pathname} must send empty body`);
      const projectId = decodeURIComponent(acceptDeliveryMatch[1]);
      const taskId = decodeURIComponent(acceptDeliveryMatch[2]);
      const deliveryId = decodeURIComponent(acceptDeliveryMatch[3]);
      mutations.push({ method, pathname, body: null });

      if (state.nextDeliveryAcceptConflictCode) {
        const code = state.nextDeliveryAcceptConflictCode;
        state.nextDeliveryAcceptConflictCode = null;
        return errorJson(409, code, `fixture accept conflict: ${code}`);
      }

      const list = deliveriesByTask.get(taskId) || [];
      const delivery = list.find((d) => d.id === deliveryId);
      if (!delivery) return errorJson(404, 'NOT_FOUND', 'delivery not found');
      delivery.acceptedAt = now + seq++;
      const summary = (tasksByProject.get(projectId) || []).find((t) => t.id === taskId);
      if (summary) summary.status = 'accepted';
      return route.fulfill({ status: 200, json: { delivery: structuredClone(delivery) } });
    }

    const projectSchedulesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules$/);
    if (projectSchedulesMatch && method === 'GET') {
      return route.fulfill({ json: { schedules: [], nextBeforeId: '' } });
    }

    const projectKnowledgeCandidatesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/knowledge-candidates$/);
    if (projectKnowledgeCandidatesMatch && method === 'GET') {
      return route.fulfill({ json: { candidates: [], nextBeforeId: '' } });
    }

    // --- Default Assistant & Structured Routes endpoints ---
    if (pathname === '/api/assistant' && method === 'GET') {
      if (state.assistantGetFailure) {
        const failure = state.assistantGetFailure;
        if (Object.prototype.hasOwnProperty.call(failure, 'rawJson')) {
          return route.fulfill({ status: failure.status || 200, json: failure.rawJson });
        }
        return errorJson(failure.status || 503, failure.code || 'STORE_ERROR', failure.message || 'assistant unavailable');
      }
      return route.fulfill({ json: { assistant: structuredClone(state.assistant) } });
    }

    if (pathname === '/api/assistant' && method === 'POST') {
      const body = req.postDataJSON();
      assertAllowedKeys(body, ['agentId', 'runtime'], 'POST /api/assistant');
      mutations.push({ method, pathname, body: structuredClone(body) });

      if (state.forceBindConflictAssistant) {
        state.assistant = structuredClone(state.forceBindConflictAssistant);
        state.forceBindConflictAssistant = null;
        if (!state.sessions.some((s) => s.id === state.assistant.id)) {
          state.sessions.unshift(structuredClone(state.assistant));
          state.messagesBySession.set(state.assistant.id, []);
        }
        return errorJson(409, 'ASSISTANT_ALREADY_BOUND', 'the default assistant keeps its existing machine and native conversation');
      }

      if (state.assistant) {
        if (state.assistant.agentId !== body.agentId || (state.assistant.runtime || '') !== (body.runtime || '')) {
          return errorJson(409, 'ASSISTANT_ALREADY_BOUND', 'the default assistant keeps its existing machine and native conversation');
        }
        return route.fulfill({ status: 200, json: { assistant: structuredClone(state.assistant) } });
      }

      const created = {
        id: `ses_asst_${seq++}`,
        agentId: body.agentId,
        runtime: body.runtime || '',
        title: 'Default Assistant',
        remoteThreadId: '',
        createdAt: now + seq,
        updatedAt: now + seq,
      };
      state.assistant = created;
      state.sessions.unshift(structuredClone(created));
      state.messagesBySession.set(created.id, []);
      return route.fulfill({ status: 201, json: { assistant: structuredClone(created) } });
    }

    if (pathname === '/api/assistant/dispatch-policy' && method === 'GET') {
      return route.fulfill({ json: { policy: { paused: false, revision: 1 } } });
    }

    if (pathname === '/api/assistant/routes' && method === 'GET') {
      const page = paginateById(state.routes, url.searchParams.get('beforeId') || '');
      return route.fulfill({ json: { routes: page.items, nextBeforeId: page.nextBeforeId } });
    }

    const acceptRouteMatch = pathname.match(/^\/api\/assistant\/routes\/([^/]+)\/accept$/);
    if (acceptRouteMatch && method === 'POST') {
      assert.ok(!rawBody || rawBody.length === 0, `POST ${pathname} must send empty body`);
      const routeId = decodeURIComponent(acceptRouteMatch[1]);
      mutations.push({ method, pathname, body: null });
      const conflictCode = state.routeApplyConflictById.get(routeId);
      if (conflictCode) {
        return errorJson(409, conflictCode, `route apply conflict: ${conflictCode}`);
      }
      const item = state.routes.find((r) => r.id === routeId);
      if (!item) return errorJson(404, 'NOT_FOUND', 'route not found');
      const task = taskExecutionById.get(item.taskId);
      const runId = task?.runId || `run_route_${seq++}`;
      const nextPromptSeq = (task?.lastPromptSeq || 0) + 1;
      if (task) {
        task.runId = runId;
        task.lastPromptSeq = nextPromptSeq;
        task.runRequirementVersion = item.requirementVersion;
        task.runStatus = 'running';
      }
      item.state = 'applied';
      item.runId = runId;
      item.promptSeq = nextPromptSeq;
      item.updatedAt = now + seq++;
      return route.fulfill({ status: 200, json: { route: structuredClone(item) } });
    }

    const rejectRouteMatch = pathname.match(/^\/api\/assistant\/routes\/([^/]+)\/reject$/);
    if (rejectRouteMatch && method === 'POST') {
      assert.ok(!rawBody || rawBody.length === 0, `POST ${pathname} must send empty body`);
      const routeId = decodeURIComponent(rejectRouteMatch[1]);
      mutations.push({ method, pathname, body: null });
      const item = state.routes.find((r) => r.id === routeId);
      if (!item) return errorJson(404, 'NOT_FOUND', 'route not found');
      item.state = 'rejected';
      item.updatedAt = now + seq++;
      return route.fulfill({ status: 200, json: { route: structuredClone(item) } });
    }

    throw new Error(`Unhandled API request in fixture backend: ${method} ${pathname}${url.search}`);
  }

  function handleWebSocket(ws) {
    const url = new URL(ws.url());
    if (url.pathname === '/ws/orchestrations') {
      ws.onMessage(() => {});
      return;
    }
    if (url.pathname === '/ws/chat') {
      const sid = url.searchParams.get('sid') || '';
      activeChatWs = { ws, sid };
      wsEvents.push({ event: 'connect', sid });
      ws.send(JSON.stringify({ type: 'status', sid, payload: { status: 'opening' } }));
      ws.send(
        JSON.stringify({
          type: 'session_opened',
          sid,
          payload: {
            runner: 'codex',
            remoteThreadId:
              state.assistant?.id === sid
                ? state.assistant.remoteThreadId || 'thr_asst_bound_1'
                : findOwnedSession(sid)?.remoteThreadId || 'thr_other_1',
          },
        }),
      );
      if (state.assistant && state.assistant.id === sid && !state.assistant.remoteThreadId) {
        state.assistant.remoteThreadId = 'thr_asst_bound_1';
        const s = state.sessions.find((item) => item.id === sid);
        if (s) s.remoteThreadId = 'thr_asst_bound_1';
      }

      ws.onMessage((raw) => {
        const msg = JSON.parse(String(raw));
        wsEvents.push({ event: 'client_frame', sid, type: msg.type, payload: msg.payload });
        if (msg.type === 'heartbeat') {
          ws.send(JSON.stringify({ type: 'heartbeat', sid, payload: { ts: Math.floor(Date.now() / 1000) } }));
          return;
        }
        if (msg.type === 'prompt') {
          const content = String(msg.payload?.content || '');
          const promptId = msg.payload?.promptId || 'prm_1';

          if (state.failNextChatPromptError) {
            const errPayload = state.failNextChatPromptError;
            state.failNextChatPromptError = null;
            ws.send(
              JSON.stringify({
                type: 'error',
                sid,
                payload: {
                  code: errPayload.code,
                  message: errPayload.message,
                  promptId,
                },
              }),
            );
            return;
          }

          const runId = `crun_${seq++}`;
          const msgs = state.messagesBySession.get(sid) || [];
          msgs.push({ id: promptId, sessionId: sid, role: 'user', content, createdAt: now + seq });
          state.messagesBySession.set(sid, msgs);

          ws.send(JSON.stringify({ type: 'status', sid, payload: { status: 'running', runId, promptId } }));
          ws.send(JSON.stringify({ type: 'session_update', sid, payload: { delta: 'Checking project state... ', runId, promptId } }));
          ws.send(
            JSON.stringify({
              type: 'approval_request',
              sid,
              payload: {
                requestId: 'apr_fixture_1',
                kind: 'command',
                command: 'git status --short',
                cwd: '/srv/repos/main-v2',
                reason: 'Read repository status',
                runId,
                promptId,
              },
            }),
          );
          return;
        }
        if (msg.type === 'approval_response') {
          const finalText = 'Checking project state... Approved and ready to propose structured routes.';
          const msgs = state.messagesBySession.get(sid) || [];
          msgs.push({ id: `msg_asst_${seq++}`, sessionId: sid, role: 'assistant', content: finalText, createdAt: now + seq });
          state.messagesBySession.set(sid, msgs);
          ws.send(
            JSON.stringify({
              type: 'prompt_complete',
              sid,
              payload: {
                content: finalText,
                remoteThreadId: 'thr_asst_bound_1',
              },
            }),
          );
        }
      });
    }
  }

  return {
    state,
    requests,
    mutations,
    wsEvents,
    taskExecutionById,
    seedRoutesForPanelTest,
    handleRoute,
    handleWebSocket,
    releaseHeldRun() {
      if (state.heldRunResolver) {
        const resolve = state.heldRunResolver;
        state.heldRunResolver = null;
        resolve();
      }
    },
    releaseHeldSessionDetail() {
      if (state.heldSessionDetailResolver) {
        const resolve = state.heldSessionDetailResolver;
        state.heldSessionDetailResolver = null;
        resolve();
      }
    },
    triggerSessionDeleted() {
      const deletedSid = state.assistant?.id || '';
      state.assistant = null;
      state.sessions = state.sessions.filter((s) => s.id !== deletedSid);
      state.messagesBySession.delete(deletedSid);
      if (activeChatWs && activeChatWs.sid === deletedSid) {
        activeChatWs.ws.send(
          JSON.stringify({
            type: 'error',
            sid: deletedSid,
            payload: { code: 'SESSION_DELETED', message: 'session was deleted' },
          }),
        );
      }
      return deletedSid;
    },
  };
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

async function assertSurfaceButtonsNoTruncation(page, testIds, label) {
  const report = await page.evaluate((ids) => {
    return ids.map((id) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!el) return { id, missing: true };
      const rect = el.getBoundingClientRect();
      const span = el.querySelector('span');
      return {
        id,
        missing: false,
        visible: rect.width > 0 && rect.height > 0,
        btnScrollWidth: Math.ceil(el.scrollWidth),
        btnClientWidth: Math.ceil(el.clientWidth),
        spanScrollWidth: span ? Math.ceil(span.scrollWidth) : 0,
        spanClientWidth: span ? Math.ceil(span.clientWidth) : 0,
        text: (el.textContent || '').trim(),
      };
    });
  }, testIds);
  for (const item of report) {
    assert.ok(!item.missing && item.visible, `${label}: button ${item.id} missing or hidden: ${JSON.stringify(item)}`);
    assert.ok(
      item.btnScrollWidth <= item.btnClientWidth + 1 && item.spanScrollWidth <= item.spanClientWidth + 1,
      `${label}: label truncated on ${item.id}: ${JSON.stringify(item)}`,
    );
  }
}

async function auditHonestyAndScope(page, rootSelector, label) {
  const result = await page.evaluate((sel) => {
    const root = document.querySelector(sel) || document.body;
    const text = (root.innerText || '').trim();
    const hasAgentWord = /\bAgents?\b/.test(text);
    const forbiddenControls = [];
    const forbiddenPatterns = [
      /\bworktree\b/i,
      /\bproject sources?\b/i,
      /\bscheduler\b/i,
      /\bgit push\b/i,
      /\bgit merge\b/i,
      /\bcross[- ]machine sync\b/i,
      /\bunarchive\b/i,
      /\bcontext snapshot\b/i,
    ];
    for (const el of root.querySelectorAll('button, a, [role="tab"], [role="menuitem"], h1, h2, h3, label')) {
      const labelText = (el.textContent || el.getAttribute('aria-label') || '').trim();
      if (!labelText) continue;
      for (const pattern of forbiddenPatterns) {
        if (pattern.test(labelText)) {
          forbiddenControls.push({ text: labelText.slice(0, 80), pattern: pattern.source });
        }
      }
    }
    return { hasAgentWord, forbiddenControls };
  }, rootSelector);

  assert.equal(result.hasAgentWord, false, `${label}: visible copy contains forbidden English word "Agent(s)"`);
  assert.deepEqual(result.forbiddenControls, [], `${label}: out-of-scope controls detected: ${JSON.stringify(result.forbiddenControls)}`);
}

async function main() {
  console.log('[FIXTURE] Starting Work Execution, Delivery & Default Assistant desktop browser suite...');
  const screenshotDir = process.env.WORK_QA_FIXTURE_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  const server = await startFrontendServer();
  const executablePath = resolveExecutablePath();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  const pageErrors = [];
  const unexpectedConsoleErrors = [];
  let expectedStatuses = new Set();
  let expectedDeletedSessionURL = '';

  const withExpectedHttpStatuses = async (statuses, fn) => {
    const prev = expectedStatuses;
    expectedStatuses = new Set(statuses);
    try {
      const result = await fn();
      await new Promise((resolve) => setTimeout(resolve, 60));
      return result;
    } finally {
      expectedStatuses = prev;
    }
  };

  try {
    const fixture = createFixtureBackend();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const match = text.match(/Failed to load resource: the server responded with a status of (\d{3})\b/);
      if (match?.[1] === '404' && expectedDeletedSessionURL && expectedDeletedSessionURL === msg.location().url) {
        expectedDeletedSessionURL = '';
        return;
      }
      if (match && expectedStatuses.has(Number(match[1]))) return;
      unexpectedConsoleErrors.push(text);
    });

    await page.route('**/api/**', (route) => fixture.handleRoute(route));
    await page.routeWebSocket(/\/ws\/(chat|orchestrations)/, (ws) => fixture.handleWebSocket(ws));

    await page.addInitScript(() => {
      if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });

    // =========================================================================
    // 1. Desktop Navigation & 5-Surface Switcher (1440x900 & 1024x768, EN/ZH, Light/Dark)
    // =========================================================================
    await page.goto(`${server.url}/`, { waitUntil: 'networkidle' });
    await page.getByTestId('workspace-assistant-btn').waitFor({ state: 'visible' });
    await page.getByTestId('sidebar-assistant-btn').waitFor({ state: 'visible' });

    // Navigate / -> /workspace via header button
    await page.getByTestId('workspace-assistant-btn').click();
    await page.getByTestId('assistant-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/workspace');

    const assistantSurfaceIds = [
      'assistant-surface-assistant',
      'assistant-surface-chat',
      'assistant-surface-orchestration',
      'assistant-surface-work',
      'assistant-surface-inbox',
    ];
    const workSurfaceIds = [
      'work-surface-assistant',
      'work-surface-chat',
      'work-surface-orchestration',
      'work-surface-work',
      'work-nav-inbox',
    ];

    // Check /workspace in EN Light at 1440x900 and 1024x768 (all 5 surfaces!)
    await assertSurfaceButtonsNoTruncation(page, assistantSurfaceIds, '/workspace EN Light 1440x900');
    await assertNoHorizontalOverflow(page, '/workspace EN Light 1440x900');
    await auditHonestyAndScope(page, '[data-testid="assistant-workspace"]', '/workspace EN Light');

    // Toggle to ZH & Dark on /workspace
    await page.getByTestId('assistant-lang-btn').click();
    await page.getByTestId('assistant-theme-btn').click();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true);
    await assertSurfaceButtonsNoTruncation(page, assistantSurfaceIds, '/workspace ZH Dark 1440x900');
    await assertNoHorizontalOverflow(page, '/workspace ZH Dark 1440x900');
    await auditHonestyAndScope(page, '[data-testid="assistant-workspace"]', '/workspace ZH Dark');

    await page.setViewportSize({ width: 1024, height: 768 });
    await assertSurfaceButtonsNoTruncation(page, assistantSurfaceIds, '/workspace ZH Dark 1024x768');
    await assertNoHorizontalOverflow(page, '/workspace ZH Dark 1024x768');

    // Toggle back to EN Light on /workspace
    await page.getByTestId('assistant-lang-btn').click();
    await page.getByTestId('assistant-theme-btn').click();
    await assertSurfaceButtonsNoTruncation(page, assistantSurfaceIds, '/workspace EN Light 1024x768');
    await assertNoHorizontalOverflow(page, '/workspace EN Light 1024x768');

    // Verify /workspace -> /inbox -> /workspace navigation works cleanly
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('assistant-surface-inbox').click();
    await waitUntil(() => new URL(page.url()).pathname === '/inbox', 'did not navigate /workspace -> /inbox');
    await page.getByTestId('inbox-summary-strip').waitFor({ state: 'visible' });
    await page.getByTestId('inbox-nav-assistant').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '/inbox EN Light 1440x900');
    await page.getByTestId('inbox-nav-assistant').click();
    await page.getByTestId('assistant-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/workspace');

    // Navigate /workspace -> /work -> /orchestrate -> /workspace -> / -> /work
    await page.getByTestId('assistant-surface-work').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work');
    await assertSurfaceButtonsNoTruncation(page, workSurfaceIds, '/work EN Light 1440x900');
    await assertNoHorizontalOverflow(page, '/work EN Light 1440x900');
    await auditHonestyAndScope(page, '[data-testid="work-workspace"]', '/work EN Light');

    // Toggle ZH Dark on /work & verify all 5 switcher buttons have zero truncation
    await page.getByTestId('work-lang-toggle').click();
    await page.getByTestId('work-theme-toggle').click();
    await assertSurfaceButtonsNoTruncation(page, workSurfaceIds, '/work ZH Dark 1440x900');
    await auditHonestyAndScope(page, '[data-testid="work-workspace"]', '/work ZH Dark');
    // Toggle back to EN Light
    await page.getByTestId('work-lang-toggle').click();
    await page.getByTestId('work-theme-toggle').click();

    await page.getByTestId('work-surface-orchestration').click();
    await waitUntil(() => new URL(page.url()).pathname.startsWith('/orchestrate'), 'did not navigate to /orchestrate');
    await page.getByTestId('orchestration-assistant-btn').waitFor({ state: 'visible' });
    await page.getByTestId('orchestration-assistant-btn').click();
    await page.getByTestId('assistant-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/workspace');

    await page.getByTestId('assistant-surface-chat').click();
    await waitUntil(() => new URL(page.url()).pathname === '/', 'did not navigate to /');
    await page.getByTestId('sidebar-assistant-btn').click();
    await page.getByTestId('assistant-workspace').waitFor({ state: 'visible' });
    await page.getByTestId('assistant-surface-work').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    console.log('[pass][FIXTURE] 1. Desktop Navigation & 5-Surface Switcher (1440x900 & 1024x768, /workspace <-> /inbox, EN/ZH, Light/Dark, honesty/scope)');

    // =========================================================================
    // 2. Work Task Execution & Delivery Inspector (Fixtures)
    // =========================================================================
    await page.getByTestId('work-project-item-prj_main').click();
    await page.getByTestId('work-task-inspect-ptk_fresh').waitFor({ state: 'visible' });

    // Keyboard activation + URL routing + Escape close
    await page.getByTestId('work-task-inspect-ptk_fresh').focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work/projects/prj_main/tasks/ptk_fresh');
    await auditHonestyAndScope(page, '[data-testid="work-workspace"]', '/work Task Inspector open');

    // Compact desktop 1024x768 auto-yields sidebar cleanly
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitUntil(async () => {
      return page.evaluate(() => {
        const aside = document.querySelector('.work-sidebar');
        if (!aside) return true;
        return aside.getBoundingClientRect().width === 0;
      });
    }, 'compact desktop 1024x768 did not auto-yield sidebar when task inspector opened');
    await assertNoHorizontalOverflow(page, '/work Task Inspector 1024x768');

    // Escape closes inspector and restores /work/projects/prj_main
    await page.keyboard.press('Escape');
    await page.getByTestId('work-task-inspector').waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).pathname, '/work/projects/prj_main');
    await page.setViewportSize({ width: 1440, height: 900 });

    // 2a. PB-11 capability honesty + keyed start run (requestId + receipt)
    await page.getByTestId('work-task-inspect-ptk_fresh').click();
    await page.getByTestId('work-task-capability-panel').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-can-run'), 'true');
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-capability-reason'), 'ready');

    // Select 3-runtime template -> ready -> start run -> strict keyed payload + receipt verified
    await page.getByTestId('work-task-template-select').selectOption('codex-claude-antigravity-v1');
    assert.equal(await page.getByTestId('work-task-template-status').getAttribute('data-template-ready'), 'true');
    await page.getByTestId('work-task-run-prompt').fill('Execute three-runtime bounded audit');
    await page.getByTestId('work-task-max-turns').fill('3');
    await page.getByTestId('work-task-run-submit-btn').click();
    await page.getByTestId('work-task-run-success').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-run-receipt').waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId('work-task-run-receipt').innerText()).includes('#1'));

    const startMutation = fixture.mutations.find((m) => m.pathname === '/api/projects/prj_main/tasks/ptk_fresh/runs');
    assert.ok(startMutation, 'expected POST /runs mutation');
    assert.equal(typeof startMutation.body.requestId, 'string');
    assert.ok(startMutation.body.requestId.startsWith('ptr_'), `expected ptr_ requestId, got ${startMutation.body.requestId}`);
    assert.deepEqual(
      {
        requirementVersion: startMutation.body.requirementVersion,
        prompt: startMutation.body.prompt,
        template: startMutation.body.template,
        maxTurns: startMutation.body.maxTurns,
      },
      {
        requirementVersion: 2,
        prompt: 'Execute three-runtime bounded audit',
        template: 'codex-claude-antigravity-v1',
        maxTurns: 3,
      },
    );
    const freshRunId = await waitUntil(async () => {
      const txt = (await page.getByTestId('work-task-bound-run-id').innerText()).trim();
      return txt.startsWith('run_started_') ? txt : '';
    }, 'work-task-bound-run-id did not update to started runId');
    assert.equal(await page.getByTestId('work-task-open-orchestration-link').getAttribute('href'), `/orchestrate/runs/${freshRunId}`);

    // Reload restores runId and runStatus
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('work-task-bound-run-id').innerText()).trim(), freshRunId);
    assert.equal(await page.getByTestId('work-task-run-status').getAttribute('data-run-status'), 'running');
    await page.getByTestId('work-task-active-run-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), true);

    // Click orchestration link -> navigates to /orchestrate/runs/:runId
    await page.getByTestId('work-task-open-orchestration-link').click();
    await waitUntil(() => new URL(page.url()).pathname === `/orchestrate/runs/${freshRunId}`, 'did not open orchestration run link');

    // Return to /work for remaining capability & lifecycle tests
    await page.goto(`${server.url}/work/projects/prj_legacy_v1/tasks/ptk_legacy`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-capability-panel').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-can-run'), 'false');
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-capability-reason'), 'legacy_bridge_upgrade_required');
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), true);
    // History & deliveries remain readable on legacy v1 Bridge!
    assert.equal((await page.getByTestId('work-task-bound-run-id').innerText()).trim(), 'run_legacy_hist_1');
    await page.getByTestId('work-delivery-item-dlv_legacy_1').waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId('work-delivery-item-dlv_legacy_1').innerText()).includes('lake build'));

    // Offline machine capability gating
    await page.goto(`${server.url}/work/projects/prj_offline/tasks/ptk_offline`, { waitUntil: 'networkidle' });
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-capability-reason'), 'machine_offline');
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), true);

    // Unadvertised directory capability gating
    await page.goto(`${server.url}/work/projects/prj_unadvertised/tasks/ptk_unadvertised`, { waitUntil: 'networkidle' });
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-capability-reason'), 'directory_unavailable');
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), true);

    // 3-runtime template missing antigravity review-required gating
    await page.goto(`${server.url}/work/projects/prj_partial/tasks/ptk_partial`, { waitUntil: 'networkidle' });
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-can-run'), 'true');
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), false);
    await page.getByTestId('work-task-template-select').selectOption('codex-claude-antigravity-v1');
    assert.equal(await page.getByTestId('work-task-template-status').getAttribute('data-template-ready'), 'false');
    assert.ok((await page.getByTestId('work-task-template-status').innerText()).includes('antigravity'));
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), true);

    // 2b. Revision drift (v1 -> v2) & R8 continuation omitting template & preserving original runId
    await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_drift`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-revision-drift-banner').waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId('work-task-revision-drift-banner').innerText()).includes('v1 → v2'));
    await page.getByTestId('work-task-template-locked-note').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-template-select').count(), 0);
    await page.getByTestId('work-task-run-prompt').fill('Adopt requirement v2 on existing run');
    await page.getByTestId('work-task-run-submit-btn').click();
    await page.getByTestId('work-task-run-success').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-run-receipt').waitFor({ state: 'visible' });
    const driftMutation = fixture.mutations.find((m) => m.pathname === '/api/projects/prj_main/tasks/ptk_drift/runs');
    assert.ok(driftMutation);
    assert.equal(driftMutation.body.requirementVersion, 2);
    assert.ok(typeof driftMutation.body.requestId === 'string' && driftMutation.body.requestId.startsWith('ptr_'));
    assert.equal('template' in driftMutation.body, false, 'continue must omit template');
    assert.equal((await page.getByTestId('work-task-bound-run-id').innerText()).trim(), 'run_drift_orig_1');

    // 2c. Recoverable empty bound run & missing run history banners
    await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_recoverable`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-recoverable-run-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), false);

    await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_missing`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-missing-run-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-run-form').count(), 0);
    assert.equal(await page.getByTestId('work-task-open-orchestration-link').count(), 0);

    // 2d. Conflict codes (PROJECT_TASK_REQUEST_CONFLICT, PROJECT_TASK_REVISION_CHANGED, RUN_ACTIVE, PROJECT_ARCHIVED,
    //     PROJECT_DELIVERY_UNVERIFIED, PROJECT_DELIVERY_STALE) + draft preservation + auto-refresh + key rotation + EN/ZH
    await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_conflicts`, { waitUntil: 'networkidle' });
    const conflictDraft = 'Draft instruction preserved across 409 conflicts';
    await page.getByTestId('work-task-run-prompt').fill(conflictDraft);
    const seenConflictRequestIds = new Set();
    for (const code of [
      'PROJECT_TASK_REQUEST_CONFLICT',
      'PROJECT_TASK_REVISION_CHANGED',
      'RUN_ACTIVE',
      'PROJECT_ARCHIVED',
    ]) {
      fixture.state.nextRunConflictCode = code;
      const getTaskBefore = fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts').length;
      const getDelBefore = fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts/deliveries').length;
      await withExpectedHttpStatuses([409], async () => {
        await page.getByTestId('work-task-run-submit-btn').click();
        await page.getByTestId('work-task-run-error').waitFor({ state: 'visible' });
      });
      assert.equal(await page.getByTestId('work-task-run-error').getAttribute('data-error-code'), code);
      assert.ok((await page.getByTestId('work-task-run-error').innerText()).includes(code));
      // Draft preserved & uncertain banner NOT shown on definitive 409
      assert.equal(await page.getByTestId('work-task-run-prompt').inputValue(), conflictDraft);
      assert.equal(await page.getByTestId('work-task-run-uncertain-banner').count(), 0);
      // Key rotated on every 409 attempt
      const lastConflictPost = fixture.mutations.filter((m) => m.pathname === '/api/projects/prj_main/tasks/ptk_conflicts/runs').at(-1);
      assert.ok(lastConflictPost?.body?.requestId, `missing requestId on ${code}`);
      assert.equal(seenConflictRequestIds.has(lastConflictPost.body.requestId), false, `requestId was not rotated after 409 (${code})`);
      seenConflictRequestIds.add(lastConflictPost.body.requestId);
      // Automatic scope refresh on 409 without needing manual refresh click
      await waitUntil(
        () =>
          fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts').length > getTaskBefore &&
          fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts/deliveries').length > getDelBefore,
        `409 ${code} did not automatically refresh task & deliveries`,
      );
      // Test ZH bilingual message on PROJECT_TASK_REVISION_CHANGED
      if (code === 'PROJECT_TASK_REVISION_CHANGED') {
        await page.getByTestId('work-lang-toggle').click();
        const zhErr = await page.getByTestId('work-task-run-error').innerText();
        assert.ok(/版本/.test(zhErr), `expected Chinese revision error text, got: ${zhErr}`);
        await page.getByTestId('work-lang-toggle').click();
      }
    }

    // Delivery submit 409 PROJECT_DELIVERY_UNVERIFIED (uses server-attested candidate, auto-reconciles task & deliveries!)
    {
      const getTaskBefore = fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts').length;
      const getDelBefore = fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts/deliveries').length;
      fixture.state.nextDeliverySubmitConflictCode = 'PROJECT_DELIVERY_UNVERIFIED';
      await page.getByTestId('work-delivery-candidate-card').waitFor({ state: 'visible' });
      assert.equal((await page.getByTestId('work-delivery-candidate-sha').innerText()).trim(), SHA1_CURRENT);
      await withExpectedHttpStatuses([409], async () => {
        await page.getByTestId('work-delivery-submit-btn').click();
        await page.getByTestId('work-delivery-submit-error').waitFor({ state: 'visible' });
      });
      assert.equal(await page.getByTestId('work-delivery-submit-error').getAttribute('data-error-code'), 'PROJECT_DELIVERY_UNVERIFIED');
      await waitUntil(
        () =>
          fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts').length > getTaskBefore &&
          fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts/deliveries').length > getDelBefore,
        '409 PROJECT_DELIVERY_UNVERIFIED did not auto-reconcile task & deliveries',
      );
    }

    // Delivery accept 409 PROJECT_DELIVERY_STALE (auto-reconciles task & deliveries while keeping error banner!)
    {
      const getTaskBefore = fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts').length;
      const getDelBefore = fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts/deliveries').length;
      fixture.state.nextDeliveryAcceptConflictCode = 'PROJECT_DELIVERY_STALE';
      await withExpectedHttpStatuses([409], async () => {
        await page.getByTestId('work-delivery-accept-btn-dlv_conflict_stale_accept').click();
        await page.getByTestId('work-delivery-accept-error-dlv_conflict_stale_accept').waitFor({ state: 'visible' });
      });
      assert.equal(
        await page.getByTestId('work-delivery-accept-error-dlv_conflict_stale_accept').getAttribute('data-error-code'),
        'PROJECT_DELIVERY_STALE',
      );
      await waitUntil(
        () =>
          fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts').length > getTaskBefore &&
          fixture.requests.filter((r) => r.method === 'GET' && r.pathname === '/api/projects/prj_main/tasks/ptk_conflicts/deliveries').length > getDelBefore,
        '409 PROJECT_DELIVERY_STALE did not auto-reconcile task & deliveries',
      );
    }

    // 2e. Lost-response (503 after commit + completion + version drift) -> page.reload() -> NO auto-POST -> explicit retry recovers HTTP 200 receipt!
    //     + Edited prompt rotates requestId + Late-response isolation across task switch!
    {
      await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_retry_reload`, { waitUntil: 'networkidle' });
      const lostPrompt = 'Idempotent lost-response retry instruction';
      fixture.state.nextRunFailure = {
        status: 503,
        code: 'STORE_ERROR',
        recordReceiptFirst: true,
        markCompleted: true,
        advanceVersionTo: 3,
      };
      await page.getByTestId('work-task-run-prompt').fill(lostPrompt);
      await withExpectedHttpStatuses([503], async () => {
        await page.getByTestId('work-task-run-submit-btn').click();
        await page.getByTestId('work-task-run-uncertain-banner').waitFor({ state: 'visible' });
      });
      const pendingRequestId = (await page.getByTestId('work-task-run-pending-request-id').innerText()).trim();
      assert.ok(pendingRequestId.startsWith('ptr_'), `expected ptr_ pending requestId, got ${pendingRequestId}`);
      assert.equal(await page.getByTestId('work-task-run-prompt').inputValue(), lostPrompt);

      // Verify account-scoped sessionStorage persisted the pending request
      const storedBeforeReload = await page.evaluate((key) => sessionStorage.getItem(key), PENDING_STORAGE_KEY);
      assert.ok(storedBeforeReload && storedBeforeReload.includes(pendingRequestId), 'sessionStorage missing pending request before reload');

      const postsBeforeReload = fixture.mutations.filter((m) => m.pathname === '/api/projects/prj_main/tasks/ptk_retry_reload/runs').length;

      // Hard reload: MUST NOT auto-resubmit POST, MUST restore uncertain banner + requestId + draft + version drift note!
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('work-task-run-uncertain-banner').waitFor({ state: 'visible' });
      assert.equal(
        fixture.mutations.filter((m) => m.pathname === '/api/projects/prj_main/tasks/ptk_retry_reload/runs').length,
        postsBeforeReload,
        'reload MUST NOT automatically resubmit pending POST /runs',
      );
      assert.equal((await page.getByTestId('work-task-run-pending-request-id').innerText()).trim(), pendingRequestId);
      assert.equal(await page.getByTestId('work-task-run-prompt').inputValue(), lostPrompt);
      await page.getByTestId('work-task-run-uncertain-version-note').waitFor({ state: 'visible' });

      // Click explicit Retry same request -> sends EXACT SAME requestId -> recovers HTTP 200 receipt (#2) even after completion + v3 drift!
      await page.getByTestId('work-task-run-retry-same-btn').click();
      await page.getByTestId('work-task-run-success').waitFor({ state: 'visible' });
      await page.getByTestId('work-task-run-receipt').waitFor({ state: 'visible' });
      assert.ok((await page.getByTestId('work-task-run-receipt').innerText()).includes('#2'));
      assert.equal(await page.getByTestId('work-task-run-uncertain-banner').count(), 0);
      const retryPost = fixture.mutations.filter((m) => m.pathname === '/api/projects/prj_main/tasks/ptk_retry_reload/runs').at(-1);
      assert.equal(retryPost.body.requestId, pendingRequestId, 'retry did not send exact same requestId');
      assert.equal(retryPost.body.requirementVersion, 2, 'retry must replay exact captured requirementVersion');

      // Verify sessionStorage cleared after receipt recovery
      const storedAfterRecovery = await page.evaluate((key) => sessionStorage.getItem(key), PENDING_STORAGE_KEY);
      assert.equal(storedAfterRecovery, null, 'sessionStorage should be cleared after successful receipt recovery');

      // Uncertain 503 -> editing prompt clears pending banner & rotates to a NEW requestId on submit
      fixture.state.nextRunFailure = { status: 503, code: 'STORE_ERROR' };
      await page.getByTestId('work-task-run-prompt').fill('Attempt before edit');
      await withExpectedHttpStatuses([503], async () => {
        await page.getByTestId('work-task-run-submit-btn').click();
        await page.getByTestId('work-task-run-uncertain-banner').waitFor({ state: 'visible' });
      });
      const abandonedKey = (await page.getByTestId('work-task-run-pending-request-id').innerText()).trim();
      await page.getByTestId('work-task-run-prompt').fill('Edited instruction rotates requestId');
      await waitUntil(async () => (await page.getByTestId('work-task-run-uncertain-banner').count()) === 0);
      await page.getByTestId('work-task-run-submit-btn').click();
      await page.getByTestId('work-task-run-success').waitFor({ state: 'visible' });
      const editedPost = fixture.mutations.filter((m) => m.pathname === '/api/projects/prj_main/tasks/ptk_retry_reload/runs').at(-1);
      assert.notEqual(editedPost.body.requestId, abandonedKey, 'edited prompt must rotate requestId');
      assert.equal(editedPost.body.requirementVersion, 3);

      // Late-response isolation: switching tasks while POST is in-flight does NOT clobber the other task's draft!
      await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_late_flight`, { waitUntil: 'networkidle' });
      fixture.state.holdNextRunTaskId = 'ptk_late_flight';
      fixture.state.heldRunReached = false;
      await page.getByTestId('work-task-run-prompt').fill('Slow in-flight prompt on task A');
      await page.getByTestId('work-task-run-submit-btn').click();
      await waitUntil(() => fixture.state.heldRunReached, 'held POST for ptk_late_flight did not reach fixture');

      // Switch to ptk_recoverable while task A's POST is still in-flight and type a new draft
      await page.getByTestId('work-task-inspect-ptk_recoverable').click();
      await waitUntil(() => new URL(page.url()).pathname === '/work/projects/prj_main/tasks/ptk_recoverable');
      const taskBDraft = 'Active draft on task B must survive late task A response';
      await page.getByTestId('work-task-run-prompt').fill(taskBDraft);

      // Now complete the held POST for ptk_late_flight
      fixture.releaseHeldRun();
      await waitUntil(async () => {
        const stored = await page.evaluate((key) => sessionStorage.getItem(key), PENDING_STORAGE_KEY);
        return !stored || !stored.includes('ptk_late_flight');
      }, 'late completed POST did not clear its own sessionStorage entry');
      assert.equal(new URL(page.url()).pathname, '/work/projects/prj_main/tasks/ptk_recoverable');
      assert.equal(await page.getByTestId('work-task-run-prompt').inputValue(), taskBDraft);
      assert.equal(await page.getByTestId('work-task-run-success').count(), 0, 'late response from task A must not render success banner on task B');
      console.log('[pass][FIXTURE] 2e. Keyed task-run lifecycle: lost-response 503 + reload (no auto-POST) + HTTP 200 replay, edit key rotation, late-response isolation');
    }

    // 2f. Joined Action Inbox -> Work delivery -> TaskExecutionInspector flow (1440x900 & 1024x768, reload, nested navigation)
    {
      const assertInboxDeliveryDeepLinkState = async (label) => {
        const currentUrl = new URL(page.url());
        assert.equal(currentUrl.pathname, '/work/projects/prj_main', `${label}: pathname mismatch`);
        assert.equal(currentUrl.searchParams.get('task'), 'ptk_deliver', `${label}: task query mismatch`);
        assert.equal(currentUrl.searchParams.get('delivery'), 'dlv_current_ready', `${label}: delivery query mismatch`);

        await page.getByTestId('work-task-item-ptk_deliver').waitFor({ state: 'visible' });
        assert.equal(
          await page.getByTestId('work-task-item-ptk_deliver').getAttribute('data-focused-task'),
          'true',
          `${label}: focused task card missing data-focused-task="true"`,
        );
        await page.getByTestId('work-focused-delivery-pill').waitFor({ state: 'visible' });
        assert.ok(
          (await page.getByTestId('work-focused-delivery-pill').innerText()).includes('dlv_current_ready'),
          `${label}: focused delivery pill missing dlv_current_ready`,
        );

        await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
        const highlightedCard = page.getByTestId('work-delivery-item-dlv_current_ready');
        await highlightedCard.waitFor({ state: 'visible' });
        assert.equal(
          await highlightedCard.getAttribute('data-highlighted-delivery'),
          'true',
          `${label}: delivery card missing data-highlighted-delivery="true"`,
        );
        await highlightedCard.getByTestId('work-highlighted-delivery-badge').waitFor({ state: 'visible' });
      };

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${server.url}/inbox`, { waitUntil: 'networkidle' });
      await page.getByTestId('inbox-item-delivery-dlv_current_ready').waitFor({ state: 'visible' });
      await page.getByTestId('inbox-open-delivery-dlv_current_ready').click();

      await assertInboxDeliveryDeepLinkState('Inbox -> Work delivery 1440x900');
      await assertNoHorizontalOverflow(page, 'Inbox -> Work delivery 1440x900');

      // Hard reload preserves BOTH focused task card AND highlighted delivery in inspector
      await page.reload({ waitUntil: 'networkidle' });
      await assertInboxDeliveryDeepLinkState('Inbox -> Work delivery reload 1440x900');
      await assertNoHorizontalOverflow(page, 'Inbox -> Work delivery reload 1440x900');

      // 1024x768: zero horizontal overflow, sidebar auto-yields, inspector & highlighted delivery visible
      await page.setViewportSize({ width: 1024, height: 768 });
      await waitUntil(async () => {
        return page.evaluate(() => {
          const aside = document.querySelector('.work-sidebar');
          if (!aside) return true;
          return aside.getBoundingClientRect().width === 0;
        });
      }, 'Inbox -> Work delivery 1024x768 did not auto-yield sidebar');
      await assertInboxDeliveryDeepLinkState('Inbox -> Work delivery 1024x768');
      await assertNoHorizontalOverflow(page, 'Inbox -> Work delivery 1024x768');

      // Hard reload at 1024x768 also preserves auto-yield + focused task + highlighted delivery
      await page.reload({ waitUntil: 'networkidle' });
      await waitUntil(async () => {
        return page.evaluate(() => {
          const aside = document.querySelector('.work-sidebar');
          if (!aside) return true;
          return aside.getBoundingClientRect().width === 0;
        });
      }, 'Inbox -> Work delivery reload 1024x768 did not auto-yield sidebar');
      await assertInboxDeliveryDeepLinkState('Inbox -> Work delivery reload 1024x768');
      await assertNoHorizontalOverflow(page, 'Inbox -> Work delivery reload 1024x768');

      await page.setViewportSize({ width: 1440, height: 900 });

      // Nested navigation 1: linked requirement chip -> /work/projects/:p/requirements/:r (mutual exclusion) -> goBack()
      await page.getByTestId('work-task-linked-requirement-btn').click();
      await waitUntil(
        () => new URL(page.url()).pathname === '/work/projects/prj_main/requirements/req_main_1',
        'linked requirement chip did not navigate to /work/projects/prj_main/requirements/req_main_1',
      );
      await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId('work-task-inspector').count(), 0, 'task inspector must close when requirement inspector opens');

      await page.goBack();
      await waitUntil(
        () => {
          const u = new URL(page.url());
          return u.pathname === '/work/projects/prj_main' && u.searchParams.get('task') === 'ptk_deliver' && u.searchParams.get('delivery') === 'dlv_current_ready';
        },
        'goBack() from requirement inspector did not restore ?task=&delivery= URL',
      );
      assert.equal(await page.getByTestId('work-requirement-inspector').count(), 0, 'requirement inspector must close on goBack()');
      await assertInboxDeliveryDeepLinkState('goBack() from requirement inspector');

      // Nested navigation 2: delivery run link -> /orchestrate/runs/:runId (exact runId) -> goBack()
      assert.equal(
        await page.getByTestId('work-delivery-run-link-dlv_current_ready').getAttribute('href'),
        '/orchestrate/runs/run_deliver_1',
      );
      await page.getByTestId('work-delivery-run-link-dlv_current_ready').click();
      await waitUntil(
        () => new URL(page.url()).pathname === '/orchestrate/runs/run_deliver_1',
        'work-delivery-run-link did not navigate to exact /orchestrate/runs/run_deliver_1',
      );

      await page.goBack();
      await waitUntil(
        () => {
          const u = new URL(page.url());
          return u.pathname === '/work/projects/prj_main' && u.searchParams.get('task') === 'ptk_deliver' && u.searchParams.get('delivery') === 'dlv_current_ready';
        },
        'goBack() from /orchestrate/runs/run_deliver_1 did not restore ?task=&delivery= URL',
      );
      await assertInboxDeliveryDeepLinkState('goBack() from orchestration run');
      console.log('[pass][FIXTURE] 2f. Joined Inbox -> Work delivery -> TaskExecutionInspector flow (1440/1024, hard reload, nested req & run goBack)');
    }

    // 2g. Server-attested deliveryCandidate (attested SHA submit, null candidate, legacy Hub omitted field, pagination, stale-vs-current, accept)
    await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_deliver`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-delivery-readiness-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-ready'), 'true');
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-reason'), 'ready');
    // Strictly NO free-text SHA input!
    assert.equal(await page.getByTestId('work-delivery-head-input').count(), 0, 'free-text work-delivery-head-input must not exist');

    // Attested server candidate displayed with SHA, meta, and copy control
    await page.getByTestId('work-delivery-candidate-card').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('work-delivery-candidate-sha').innerText()).trim(), SHA256_VALID);
    const candMeta = await page.getByTestId('work-delivery-candidate-meta').innerText();
    assert.ok(candMeta.includes('v2') && candMeta.includes('#3') && candMeta.includes('#35'), `unexpected candidate meta: ${candMeta}`);
    await page.getByTestId('work-delivery-candidate-copy').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-submit-btn').isDisabled(), false);

    // Submit server-attested candidate -> renders frozen gitHead, sourceDigest, verified command, & already-submitted note
    await page.getByTestId('work-delivery-submit-btn').click();
    await waitUntil(
      () => fixture.mutations.some((m) => m.pathname.endsWith('/ptk_deliver/deliveries') && m.body?.head === SHA256_VALID && m.body?.requirementVersion === 2),
      'POST /deliveries did not submit exact server-attested candidate',
    );
    await waitUntil(async () => (await page.getByTestId('work-delivery-list').innerText()).includes(SHA256_VALID));
    await page.getByTestId('work-delivery-candidate-submitted-note').waitFor({ state: 'visible' });
    const listText = await page.getByTestId('work-delivery-list').innerText();
    assert.ok(listText.includes('f0'.repeat(32)), 'missing sourceDigest in delivery card');
    assert.ok(listText.includes('go test ./internal/hub -run TestProject'), 'missing verified command');

    // Stale-vs-current classification badges & Accept button gating
    assert.equal(await page.getByTestId('work-delivery-evidence-badge-dlv_current_ready').getAttribute('data-evidence-state'), 'current_ready');
    assert.equal(await page.getByTestId('work-delivery-evidence-badge-dlv_stale_prompt').getAttribute('data-evidence-state'), 'stale_prompt');
    assert.equal(await page.getByTestId('work-delivery-evidence-badge-dlv_stale_revision').getAttribute('data-evidence-state'), 'stale_revision');
    assert.equal(await page.getByTestId('work-delivery-evidence-badge-dlv_stale_run').getAttribute('data-evidence-state'), 'stale_run');

    assert.equal(await page.getByTestId('work-delivery-accept-btn-dlv_current_ready').count(), 1);
    assert.equal(await page.getByTestId('work-delivery-accept-btn-dlv_stale_prompt').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-accept-btn-dlv_stale_revision').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-accept-btn-dlv_stale_run').count(), 0);

    // Cursor pagination ("Load more deliveries")
    await page.getByTestId('work-load-more-deliveries-btn').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-deliveries-btn').click();
    await page.getByTestId('work-delivery-item-dlv_page_001').waitFor({ state: 'visible' });

    // Click Accept on current_ready -> transitions to current_accepted & task status badge becomes accepted!
    await page.getByTestId('work-delivery-accept-btn-dlv_current_ready').click();
    await waitUntil(async () => {
      return (await page.getByTestId('work-delivery-evidence-badge-dlv_current_ready').getAttribute('data-evidence-state')) === 'current_accepted';
    }, 'delivery did not transition to current_accepted');
    assert.equal(await page.getByTestId('work-delivery-accept-btn-dlv_current_ready').count(), 0);
    await waitUntil(async () => {
      return (await page.getByTestId('work-task-inspector-status').getAttribute('data-task-status')) === 'accepted';
    }, 'task inspector status badge did not update to accepted');
    assert.ok((await page.getByTestId('work-task-status-ptk_deliver').innerText()).toLowerCase().includes('accepted'));

    // New Hub returning deliveryCandidate: null -> renders work-delivery-no-candidate & disables submit
    await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_no_candidate`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-delivery-no-candidate').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-ready'), 'false');
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-reason'), 'no_verified_candidate');
    assert.equal(await page.getByTestId('work-delivery-candidate-card').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-submit-btn').isDisabled(), true);

    // Legacy Hub omitting deliveryCandidate -> renders work-delivery-evidence-unavailable & disables submit
    await page.goto(`${server.url}/work/projects/prj_main/tasks/ptk_legacy_hub`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-delivery-evidence-unavailable').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-ready'), 'false');
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-reason'), 'candidate_unsupported');
    assert.equal(await page.getByTestId('work-delivery-candidate-card').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-submit-btn').isDisabled(), true);

    // 2h. Archived project read-only state (write forms/accept hidden, runId link & delivery history readable)
    await page.goto(`${server.url}/work/projects/prj_archived/tasks/ptk_archived`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-archived-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-run-form').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-submit-form').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-accept-btn-dlv_arch_1').count(), 0);
    assert.equal(await page.getByTestId('work-task-open-orchestration-link').getAttribute('href'), '/orchestrate/runs/run_archived_1');
    await page.getByTestId('work-delivery-item-dlv_arch_1').waitFor({ state: 'visible' });
    console.log('[pass][FIXTURE] 2. Work Task Execution & Delivery Inspector (PB-11 v2+/v1, drift, conflicts+auto-refresh, keyed retry/reload, deliveryCandidate valid/null/legacy, Inbox deep link, pagination, accept, archived)');

    // =========================================================================
    // 3. Default Assistant /workspace & Approved Structured Routes (Fixtures)
    // =========================================================================
    const assistantReqsStart = fixture.requests.length;
    await page.goto(`${server.url}/workspace`, { waitUntil: 'networkidle' });
    await page.getByTestId('assistant-setup-card').waitFor({ state: 'visible' });
    await page.getByTestId('assistant-routes-empty').waitFor({ state: 'visible' });

    // Assert zero auto-bind & zero unsolicited execution on load
    const loadReqs = fixture.requests.slice(assistantReqsStart);
    assert.equal(loadReqs.filter((r) => r.method === 'POST' && r.pathname === '/api/assistant').length, 0, 'must not auto-bind on load');
    assert.equal(loadReqs.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length, 0, 'must not create chat session on load');
    assert.equal(loadReqs.filter((r) => r.pathname.includes('/routes/') && r.method === 'POST').length, 0, 'must not auto-apply routes');
    assert.ok(
      (await page.getByTestId('assistant-routes-empty').innerText()).includes('proofbridge_propose_project_route'),
      'empty routes state must explain MCP proofbridge_propose_project_route',
    );

    // Offline machine: default "" allowed with honest offline note; antigravity & opencode honestly gated
    await page.getByTestId('assistant-machine-select').selectOption('agent-offline');
    await page.getByTestId('assistant-runtime-select').selectOption('');
    assert.equal(await page.getByTestId('assistant-runtime-status').getAttribute('data-available'), 'true');
    assert.equal(await page.getByTestId('assistant-bind-submit-btn').isDisabled(), false);

    await page.getByTestId('assistant-runtime-select').selectOption('antigravity');
    assert.equal(await page.getByTestId('assistant-runtime-status').getAttribute('data-available'), 'false');
    assert.equal(await page.getByTestId('assistant-bind-submit-btn').isDisabled(), true);

    await page.getByTestId('assistant-machine-select').selectOption('agent-v2-full');
    await page.getByTestId('assistant-runtime-select').selectOption('opencode');
    assert.equal(await page.getByTestId('assistant-runtime-status').getAttribute('data-available'), 'false');
    assert.equal(await page.getByTestId('assistant-bind-submit-btn').isDisabled(), true);

    await page.getByTestId('assistant-runtime-select').selectOption('antigravity');
    assert.equal(await page.getByTestId('assistant-runtime-status').getAttribute('data-available'), 'true');
    assert.equal(await page.getByTestId('assistant-bind-submit-btn').isDisabled(), false);

    // 409 ASSISTANT_ALREADY_BOUND shows exact code & loads existing bound assistant
    fixture.state.forceBindConflictAssistant = {
      id: 'ses_asst_existing_409',
      agentId: 'agent-v2-full',
      runtime: '',
      title: 'Default Assistant',
      remoteThreadId: 'thr_existing_409',
      createdAt: 1759999950,
      updatedAt: 1759999950,
    };
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('assistant-bind-submit-btn').click();
      await page.getByTestId('assistant-identity-card').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('assistant-bind-error').getAttribute('data-error-code'), 'ASSISTANT_ALREADY_BOUND');
    assert.equal((await page.getByTestId('assistant-session-id').innerText()).trim(), 'ses_asst_existing_409');
    assert.equal((await page.getByTestId('assistant-remote-thread-id').innerText()).trim(), 'thr_existing_409');

    // Deterministic draft preservation on WS error before prompt acceptance, followed by 1-click retry
    await waitUntil(
      () => fixture.wsEvents.some((e) => e.event === 'connect' && e.sid === 'ses_asst_existing_409'),
      'assistant chat WS did not connect for ses_asst_existing_409',
    );
    const postSessionsBeforeChat = fixture.requests.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length;
    const draftPrompt = 'Check project status and prepare route';
    fixture.state.failNextChatPromptError = {
      code: 'AGENT_OFFLINE',
      message: 'machine temporarily offline before prompt acceptance',
    };
    await page.getByTestId('assistant-chat-input').fill(draftPrompt);
    await page.getByTestId('assistant-chat-send-btn').click();
    await waitUntil(async () => {
      const panelText = await page.getByTestId('assistant-chat-panel').innerText();
      const inputValue = await page.getByTestId('assistant-chat-input').inputValue();
      const sendDisabled = await page.getByTestId('assistant-chat-send-btn').isDisabled();
      return panelText.toLowerCase().includes('offline') && inputValue === draftPrompt && !sendDisabled;
    }, 'Assistant chat draft was not preserved in composer after pre-acceptance WS error');
    assert.equal(
      (await page.getByTestId('assistant-chat-panel').innerText()).includes(draftPrompt),
      false,
      'unaccepted optimistic user prompt should be removed when WS error restores draft',
    );

    // Retry directly using the preserved draft (without retyping) -> live WS streaming + approval card, ZERO POST /api/sessions
    await page.getByTestId('assistant-chat-send-btn').click();
    await waitUntil(async () => (await page.getByTestId('assistant-chat-panel').innerText()).includes('git status --short'), 'approval card did not appear');
    await page.getByRole('button', { name: /^Approve$/ }).click();
    await waitUntil(
      async () => (await page.getByTestId('assistant-chat-panel').innerText()).includes('Approved and ready to propose structured routes.'),
      'assistant final reply did not render after approval',
    );
    assert.equal(
      fixture.requests.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length,
      postSessionsBeforeChat,
      'assistant chat must NEVER call POST /api/sessions',
    );

    // "Open in Chat" (/?sid=<sid>) opens that EXACT sid in / Chat with ZERO POST /api/sessions (R8!)
    assert.equal(await page.getByTestId('assistant-open-in-chat-btn').getAttribute('href'), '/?sid=ses_asst_existing_409');
    await page.getByTestId('assistant-open-in-chat-btn').click();
    await waitUntil(() => {
      const u = new URL(page.url());
      return u.pathname === '/' && u.searchParams.get('sid') === 'ses_asst_existing_409';
    }, 'Open in Chat did not navigate to /?sid=ses_asst_existing_409');
    await waitUntil(
      async () => (await page.locator('main').innerText()).includes('Approved and ready to propose structured routes.'),
      'Chat surface did not load exact assistant session history',
    );
    assert.equal(
      fixture.requests.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length,
      postSessionsBeforeChat,
      'R8 violation: Open in Chat must NEVER call POST /api/sessions',
    );

    // Return to /workspace with populated structured routes
    fixture.seedRoutesForPanelTest();
    await page.getByTestId('workspace-assistant-btn').click();
    await page.getByTestId('assistant-routes-panel').waitFor({ state: 'visible' });
    await page.getByTestId('assistant-route-card-rt_pending_with_prior').waitFor({ state: 'visible' });

    // Verify prior runId shown on pending route, applied runId + #promptSeq on applied route, and task link
    await page.getByTestId('assistant-route-prior-run-rt_pending_with_prior').waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId('assistant-route-prior-run-rt_pending_with_prior').innerText()).includes('run_deliver_1'));
    assert.equal(
      await page.getByTestId('assistant-route-prior-run-rt_pending_with_prior').locator('a').getAttribute('href'),
      '/orchestrate/runs/run_deliver_1',
    );
    assert.equal(
      await page.getByTestId('assistant-route-task-link-rt_pending_with_prior').getAttribute('href'),
      '/work/projects/prj_main/tasks/ptk_deliver',
    );

    await page.getByTestId('assistant-route-applied-run-rt_applied_existing').waitFor({ state: 'visible' });
    const appliedRunText = await page.getByTestId('assistant-route-applied-run-rt_applied_existing').innerText();
    assert.ok(appliedRunText.includes('run_deliver_1') && appliedRunText.includes('#3'), `applied run badge mismatch: ${appliedRunText}`);

    // Filter tabs (All / Pending / Applied / Rejected) + cursor pagination (Load more)
    await page.getByTestId('assistant-routes-load-more').waitFor({ state: 'visible' });
    await page.getByTestId('assistant-routes-load-more').click();
    await page.getByTestId('assistant-route-card-rt_paged_001').waitFor({ state: 'visible' });

    await page.getByTestId('assistant-routes-filter-pending').click();
    assert.equal(await page.getByTestId('assistant-route-card-rt_applied_existing').count(), 0);
    assert.equal(await page.getByTestId('assistant-route-card-rt_pending_with_prior').count(), 1);
    await page.getByTestId('assistant-routes-filter-applied').click();
    assert.equal(await page.getByTestId('assistant-route-card-rt_applied_existing').count(), 1);
    assert.equal(await page.getByTestId('assistant-route-card-rt_pending_with_prior').count(), 0);
    await page.getByTestId('assistant-routes-filter-rejected').click();
    assert.equal(await page.getByTestId('assistant-route-card-rt_rejected_existing').count(), 1);
    await page.getByTestId('assistant-routes-filter-all').click();

    // Code-specific conflict banners on Apply for all 5 required backend error codes
    const conflictCases = [
      ['rt_conflict_rev', 'PROJECT_TASK_REVISION_CHANGED'],
      ['rt_conflict_arch', 'PROJECT_ARCHIVED'],
      ['rt_conflict_runtime', 'PROJECT_TASK_RUNTIME_UNAVAILABLE'],
      ['rt_conflict_closed', 'ASSISTANT_ROUTE_CLOSED'],
      ['rt_conflict_active', 'RUN_ACTIVE'],
    ];
    for (const [routeId, code] of conflictCases) {
      await withExpectedHttpStatuses([409], async () => {
        await page.getByTestId(`assistant-route-apply-${routeId}`).click();
        await page.getByTestId(`assistant-route-error-${routeId}`).waitFor({ state: 'visible' });
      });
      assert.equal(await page.getByTestId(`assistant-route-error-${routeId}`).getAttribute('data-error-code'), code);
      assert.ok((await page.getByTestId(`assistant-route-error-${routeId}`).innerText()).includes(code));
    }

    // Reject & Apply actions
    await page.getByTestId('assistant-route-reject-rt_pending_reject').click();
    await waitUntil(async () => (await page.getByTestId('assistant-route-card-rt_pending_reject').getAttribute('data-route-state')) === 'rejected');
    assert.equal(await page.getByTestId('assistant-route-apply-rt_pending_reject').count(), 0);

    await page.getByTestId('assistant-route-apply-rt_pending_with_prior').click();
    await waitUntil(async () => (await page.getByTestId('assistant-route-card-rt_pending_with_prior').getAttribute('data-route-state')) === 'applied');
    const newlyAppliedText = await page.getByTestId('assistant-route-applied-run-rt_pending_with_prior').innerText();
    assert.ok(newlyAppliedText.includes('run_deliver_1') && newlyAppliedText.includes('#4'), `applied route did not keep original runId: ${newlyAppliedText}`);

    // SESSION_DELETED WS error cleanly returns to unbound setup with notice
    const deletedSid = fixture.triggerSessionDeleted();
    // Chat recovery can verify this remembered SID once before forgetting it.
    expectedDeletedSessionURL = `${server.url}/api/sessions/${encodeURIComponent(deletedSid)}`;
    await page.getByTestId('assistant-setup-card').waitFor({ state: 'visible' });
    await page.getByTestId('assistant-deleted-notice').waitFor({ state: 'visible' });
    console.log('[pass][FIXTURE] 3. Default Assistant /workspace & Approved Structured Routes (unbound, gating, 409, draft preservation+retry, live WS+approval, Open in Chat R8, routes, conflicts, SESSION_DELETED)');

    // =========================================================================
    // 4. Continuity Regressions: Chat /?sid= Safety, Off-List SID, Older Server,
    //    Rapid Stale Lookup vs User Selection, & Assistant GET Failure/Recovery
    // =========================================================================
    {
      const nonHeartbeatWsEventsSince = (startIndex) =>
        fixture.wsEvents
          .slice(startIndex)
          .filter((e) => e.event === 'connect' || (e.event === 'client_frame' && e.type !== 'heartbeat'));

      // 4a. Missing/foreign SID (404 NOT_FOUND): preserves ?sid=, shows error/empty state,
      //     blocks composer, makes ZERO WS/prompt/POST to another session, exits via Clear link
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('about:blank');
      const wsBeforeMissing = fixture.wsEvents.length;
      const postSessionsBeforeMissing = fixture.requests.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length;

      await withExpectedHttpStatuses([404], async () => {
        await page.goto(`${server.url}/?sid=ses_foreign_missing_404`, { waitUntil: 'networkidle' });
        await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
      });

      assert.equal(new URL(page.url()).searchParams.get('sid'), 'ses_foreign_missing_404', 'unresolved ?sid= must be preserved in URL');
      assert.equal(await page.getByTestId('chat-deeplink-unresolved').getAttribute('data-deeplink-status'), 'not_found');
      assert.equal(await page.getByTestId('chat-deeplink-unresolved').getAttribute('data-requested-sid'), 'ses_foreign_missing_404');
      assert.equal((await page.getByTestId('chat-deeplink-sid').innerText()).trim(), 'ses_foreign_missing_404');
      assert.equal(await page.locator('textarea').first().isDisabled(), true, 'composer textarea must be disabled on unresolved ?sid=');
      assert.equal(await page.locator('form button[type="submit"]').first().isDisabled(), true, 'send button must be disabled on unresolved ?sid=');
      assert.deepEqual(nonHeartbeatWsEventsSince(wsBeforeMissing), [], 'unresolved ?sid= must open ZERO WebSockets or prompts to another session');
      assert.equal(
        fixture.requests.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length,
        postSessionsBeforeMissing,
        'unresolved ?sid= must NEVER create a session via POST /api/sessions',
      );
      await assertNoHorizontalOverflow(page, 'Unresolved /?sid= 1440x900');

      await page.setViewportSize({ width: 1024, height: 768 });
      await assertNoHorizontalOverflow(page, 'Unresolved /?sid= 1024x768');
      await page.setViewportSize({ width: 1440, height: 900 });

      // Retry keeps unresolved safe with zero WS/prompts
      await withExpectedHttpStatuses([404], async () => {
        await page.getByTestId('chat-deeplink-retry-btn').click();
        await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
      });
      assert.deepEqual(nonHeartbeatWsEventsSince(wsBeforeMissing), [], 'retry on missing ?sid= must open ZERO WebSockets or prompts');
      assert.equal(new URL(page.url()).searchParams.get('sid'), 'ses_foreign_missing_404');

      // Explicit Clear link exits unresolved state and activates normal workspace
      await page.getByTestId('chat-deeplink-clear-btn').click();
      await waitUntil(() => {
        const u = new URL(page.url());
        return u.pathname === '/' && !u.searchParams.has('sid');
      }, 'Clear link did not remove ?sid= from URL');
      await page.getByText('Other session greeting', { exact: true }).waitFor({ state: 'visible' });
      await waitUntil(
        () => fixture.wsEvents.slice(wsBeforeMissing).some((e) => e.event === 'connect' && e.sid === 'ses_ordinary_other'),
        'Clear link did not restore normal chat session',
      );

      // 4b. Explicit user selection from sidebar exits unresolved missing SID cleanly
      await page.goto('about:blank');
      const wsBeforeSidebarExit = fixture.wsEvents.length;
      await withExpectedHttpStatuses([404], async () => {
        await page.goto(`${server.url}/?sid=ses_foreign_missing_404`, { waitUntil: 'networkidle' });
        await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
      });
      assert.deepEqual(nonHeartbeatWsEventsSince(wsBeforeSidebarExit), [], 'second unresolved ?sid= load must open ZERO WebSockets or prompts');
      await page.locator('[data-session-id="ses_ordinary_other"] button').first().click();
      await waitUntil(() => {
        const u = new URL(page.url());
        return u.pathname === '/' && !u.searchParams.has('sid');
      }, 'explicit sidebar selection did not exit unresolved ?sid=');
      await page.getByText('Other session greeting', { exact: true }).waitFor({ state: 'visible' });
      await waitUntil(
        () => fixture.wsEvents.slice(wsBeforeSidebarExit).some((e) => e.event === 'connect' && e.sid === 'ses_ordinary_other'),
        'explicit sidebar selection did not open WS to chosen session',
      );
      assert.equal(
        fixture.wsEvents.slice(wsBeforeSidebarExit).some((e) => e.sid === 'ses_foreign_missing_404'),
        false,
        'WS must never target missing SID',
      );

      // 4c. Off-list owned SID (NOT in top-100 GET /api/sessions list): resolves via GET /api/sessions/{sid},
      //     switches machine, hydrates stored remoteThreadId & history, and survives Refresh!
      await page.goto('about:blank');
      const wsBeforeOffList = fixture.wsEvents.length;
      const postSessionsBeforeOffList = fixture.requests.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length;
      assert.equal(
        fixture.state.sessions.some((s) => s.id === 'ses_offlist_105'),
        false,
        'test precondition: ses_offlist_105 must be absent from GET /api/sessions list',
      );
      await page.goto(`${server.url}/?sid=ses_offlist_105`, { waitUntil: 'networkidle' });
      await page.getByText('Off-list history #105 survived top-100 cap.', { exact: true }).waitFor({ state: 'visible' });
      await page.getByText('Older Off-List Proof Session #105').first().waitFor({ state: 'visible' });
      await page.getByText('thr_offlist_105').waitFor({ state: 'visible' });
      assert.equal(new URL(page.url()).searchParams.get('sid'), 'ses_offlist_105');
      await waitUntil(
        () => fixture.wsEvents.slice(wsBeforeOffList).some((e) => e.event === 'connect' && e.sid === 'ses_offlist_105'),
        'off-list owned SID did not connect WS to exact sid',
      );
      assert.equal(
        fixture.wsEvents.slice(wsBeforeOffList).some((e) => e.event === 'connect' && e.sid !== 'ses_offlist_105'),
        false,
        'off-list owned SID must NEVER connect WS to another session',
      );
      assert.equal(
        fixture.requests.filter((r) => r.method === 'POST' && r.pathname === '/api/sessions').length,
        postSessionsBeforeOffList,
        'off-list owned SID must NEVER create a session',
      );

      // Manual Refresh while viewing off-list owned SID keeps it pinned & does not fall back to another session
      const wsBeforeOffListRefresh = fixture.wsEvents.length;
      await page.locator('header button[aria-label="Refresh"]').first().click();
      await page.waitForTimeout(150);
      await page.getByText('Off-list history #105 survived top-100 cap.', { exact: true }).waitFor({ state: 'visible' });
      await page.getByText('thr_offlist_105').waitFor({ state: 'visible' });
      assert.equal(
        fixture.wsEvents.slice(wsBeforeOffListRefresh).some((e) => e.event === 'connect' && e.sid !== 'ses_offlist_105'),
        false,
        'Refresh on off-list owned SID must never fall back to another session',
      );

      // 4d. Older servers without GET /api/sessions/{sid} (405 Method Not Allowed & plain 404 without NOT_FOUND):
      //     present session in list resolves cleanly; absent session stays safe unresolved with ZERO WS!
      for (const [legacyMode, expectedStatus] of [
        ['legacy_405', 405],
        ['legacy_404', 404],
      ]) {
        fixture.state.sessionDetailMode = legacyMode;
        await page.goto('about:blank');
        const wsStartPresent = fixture.wsEvents.length;
        await withExpectedHttpStatuses([expectedStatus], async () => {
          await page.goto(`${server.url}/?sid=ses_ordinary_other`, { waitUntil: 'networkidle' });
          await page.getByText('Other session greeting', { exact: true }).waitFor({ state: 'visible' });
        });
        await waitUntil(
          () => fixture.wsEvents.slice(wsStartPresent).some((e) => e.event === 'connect' && e.sid === 'ses_ordinary_other'),
          `${legacyMode}: exact present session from list did not connect WS`,
        );

        await page.goto('about:blank');
        const wsStartAbsent = fixture.wsEvents.length;
        await withExpectedHttpStatuses([expectedStatus], async () => {
          await page.goto(`${server.url}/?sid=ses_absent_${legacyMode}`, { waitUntil: 'networkidle' });
          await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
        });
        assert.equal(new URL(page.url()).searchParams.get('sid'), `ses_absent_${legacyMode}`);
        assert.deepEqual(nonHeartbeatWsEventsSince(wsStartAbsent), [], `${legacyMode}: absent SID must open ZERO WebSockets or prompts`);
      }
      fixture.state.sessionDetailMode = 'normal';

      // 4e. Rapid stale async lookup vs explicit user selection:
      //     (1) Delayed 200 found for ses_offlist_105 resolves AFTER user picks ses_ordinary_other -> MUST be ignored!
      //     (2) Delayed 404 NOT_FOUND for ses_slow_missing resolves AFTER user picks ses_ordinary_other -> MUST be ignored!
      // First seed localStorage selectedAgentId to agent-v2-full so sidebar shows ses_ordinary_other immediately on load
      await page.evaluate(() => localStorage.setItem('codexBridge.selectedAgentId', 'agent-v2-full'));

      {
        await page.goto('about:blank');
        const wsStart = fixture.wsEvents.length;
        fixture.state.holdSessionDetailSid = 'ses_offlist_105';
        fixture.state.heldSessionDetailReached = false;
        await page.goto(`${server.url}/?sid=ses_offlist_105`, { waitUntil: 'domcontentloaded' });
        await waitUntil(() => fixture.state.heldSessionDetailReached, 'held GET /api/sessions/ses_offlist_105 not reached');
        await page.getByTestId('chat-deeplink-loading').waitFor({ state: 'visible' });
        assert.deepEqual(nonHeartbeatWsEventsSince(wsStart), [], 'loading ?sid= must open ZERO WS while detail lookup is pending');
        assert.equal(await page.locator('textarea').first().isDisabled(), true, 'composer must stay disabled while ?sid= is resolving');

        // Sidebar already populated from GET /api/sessions; user explicitly picks ses_ordinary_other while lookup is in flight!
        await page.locator('[data-session-id="ses_ordinary_other"] button').first().waitFor({ state: 'visible' });
        await page.locator('[data-session-id="ses_ordinary_other"] button').first().click();
        await waitUntil(() => {
          const u = new URL(page.url());
          return u.pathname === '/' && !u.searchParams.has('sid');
        }, 'explicit user selection during pending lookup did not clear ?sid=');
        await page.getByText('Other session greeting', { exact: true }).waitFor({ state: 'visible' });
        await waitUntil(
          () => fixture.wsEvents.slice(wsStart).some((e) => e.event === 'connect' && e.sid === 'ses_ordinary_other'),
          'user-selected session did not connect WS during pending lookup',
        );

        // Release stale 200 lookup for ses_offlist_105 -> MUST NOT hijack active session or open WS to ses_offlist_105!
        fixture.releaseHeldSessionDetail();
        await page.waitForTimeout(180);
        assert.equal(new URL(page.url()).searchParams.has('sid'), false, 'stale lookup must not restore ?sid=');
        await page.getByText('Other session greeting', { exact: true }).waitFor({ state: 'visible' });
        assert.equal(await page.getByText('Off-list history #105 survived top-100 cap.').count(), 0, 'stale 200 lookup hijacked user selection');
        assert.equal(await page.getByTestId('chat-deeplink-unresolved').count(), 0);
        assert.equal(
          fixture.wsEvents.slice(wsStart).some((e) => e.sid === 'ses_offlist_105'),
          false,
          'stale 200 lookup must NEVER open WS to superseded sid',
        );
      }

      {
        await page.goto('about:blank');
        const wsStart = fixture.wsEvents.length;
        fixture.state.holdSessionDetailSid = 'ses_slow_missing';
        fixture.state.heldSessionDetailReached = false;
        await page.goto(`${server.url}/?sid=ses_slow_missing`, { waitUntil: 'domcontentloaded' });
        await waitUntil(() => fixture.state.heldSessionDetailReached, 'held GET /api/sessions/ses_slow_missing not reached');
        await page.getByTestId('chat-deeplink-loading').waitFor({ state: 'visible' });
        assert.deepEqual(nonHeartbeatWsEventsSince(wsStart), [], 'loading missing ?sid= must open ZERO WS while detail lookup is pending');

        await page.locator('[data-session-id="ses_ordinary_other"] button').first().waitFor({ state: 'visible' });
        await page.locator('[data-session-id="ses_ordinary_other"] button').first().click();
        await page.getByText('Other session greeting', { exact: true }).waitFor({ state: 'visible' });
        await waitUntil(
          () => fixture.wsEvents.slice(wsStart).some((e) => e.event === 'connect' && e.sid === 'ses_ordinary_other'),
          'user-selected session did not connect WS during pending missing lookup',
        );

        await withExpectedHttpStatuses([404], async () => {
          fixture.releaseHeldSessionDetail();
          await page.waitForTimeout(180);
        });
        await page.getByText('Other session greeting', { exact: true }).waitFor({ state: 'visible' });
        assert.equal(await page.getByTestId('chat-deeplink-unresolved').count(), 0, 'stale 404 lookup must not show unresolved banner over user selection');
        assert.equal(
          fixture.wsEvents.slice(wsStart).some((e) => e.sid === 'ses_slow_missing'),
          false,
          'stale 404 lookup must NEVER open WS to missing sid',
        );
      }

      // 4f. Default Assistant GET /api/assistant failure & recovery:
      //     (1) Initial 503 failure -> retry-only error card (ZERO onboarding setup card), 1440 & 1024 overflow + honesty checks
      //     (2) Malformed 200 `{}` (missing explicit assistant: null) -> stays retry-only (ZERO onboarding)
      //     (3) Retry after explicit null -> transitions cleanly to onboarding setup card
      //     (4) Initial 503 when already bound -> retry recovers directly to bound Assistant
      //     (5) Transient 503 on Refresh while confirmed bound -> keeps bound state & history, Retry clears refresh banner
      fixture.state.assistant = null;
      fixture.state.assistantGetFailure = { status: 503, code: 'STORE_ERROR', message: 'assistant store temporarily offline' };
      await page.setViewportSize({ width: 1440, height: 900 });
      await withExpectedHttpStatuses([503], async () => {
        await page.goto(`${server.url}/workspace`, { waitUntil: 'networkidle' });
        await page.getByTestId('assistant-load-error-state').waitFor({ state: 'visible' });
      });
      assert.equal(await page.getByTestId('assistant-setup-card').count(), 0, 'GET /api/assistant failure must NEVER show unbound setup card');
      assert.equal(await page.getByTestId('assistant-bind-submit-btn').count(), 0, 'GET /api/assistant failure must NEVER show bind submit button');
      assert.equal(await page.getByTestId('assistant-identity-card').count(), 0);
      await page.getByTestId('assistant-load-retry-btn').waitFor({ state: 'visible' });
      await assertNoHorizontalOverflow(page, 'Assistant retry-only error 1440x900');
      await auditHonestyAndScope(page, '[data-testid="assistant-workspace"]', 'Assistant retry-only error 1440x900');

      await page.setViewportSize({ width: 1024, height: 768 });
      await assertNoHorizontalOverflow(page, 'Assistant retry-only error 1024x768');
      await page.setViewportSize({ width: 1440, height: 900 });

      // Malformed 200 `{}` without explicit assistant: null must STILL stay retry-only!
      fixture.state.assistantGetFailure = { status: 200, rawJson: {} };
      await page.getByTestId('assistant-load-retry-btn').click();
      await page.waitForTimeout(120);
      await page.getByTestId('assistant-load-error-state').waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId('assistant-setup-card').count(), 0, 'missing assistant key must NEVER show unbound setup card');

      // Explicit { assistant: null } recovery -> NOW onboarding setup card appears!
      fixture.state.assistantGetFailure = null;
      await page.getByTestId('assistant-load-retry-btn').click();
      await page.getByTestId('assistant-setup-card').waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId('assistant-load-error-state').count(), 0);

      // Initial 503 when server actually has a bound Assistant -> retry recovers directly to bound Assistant
      const recoveredAssistant = {
        id: 'ses_asst_recovered',
        agentId: 'agent-v2-full',
        runtime: '',
        title: 'Default Assistant',
        remoteThreadId: 'thr_recovered_1',
        createdAt: 1759999960,
        updatedAt: 1759999960,
      };
      fixture.state.assistant = structuredClone(recoveredAssistant);
      fixture.state.sessions.unshift(structuredClone(recoveredAssistant));
      fixture.state.messagesBySession.set('ses_asst_recovered', [
        { id: 'msg_rec_1', sessionId: 'ses_asst_recovered', role: 'assistant', content: 'Recovered bound assistant transcript.', createdAt: 1759999961 },
      ]);
      fixture.state.assistantGetFailure = { status: 503, code: 'STORE_ERROR', message: 'initial assistant read failed' };
      await withExpectedHttpStatuses([503], async () => {
        await page.goto(`${server.url}/workspace`, { waitUntil: 'networkidle' });
        await page.getByTestId('assistant-load-error-state').waitFor({ state: 'visible' });
      });
      assert.equal(await page.getByTestId('assistant-setup-card').count(), 0);
      assert.equal(await page.getByTestId('assistant-identity-card').count(), 0);

      fixture.state.assistantGetFailure = null;
      await page.getByTestId('assistant-load-retry-btn').click();
      await page.getByTestId('assistant-identity-card').waitFor({ state: 'visible' });
      assert.equal((await page.getByTestId('assistant-session-id').innerText()).trim(), 'ses_asst_recovered');
      assert.equal((await page.getByTestId('assistant-remote-thread-id').innerText()).trim(), 'thr_recovered_1');
      await page.getByText('Recovered bound assistant transcript.', { exact: true }).waitFor({ state: 'visible' });

      // Transient refresh error while confirmed bound -> keeps bound identity + transcript + composer intact!
      const wsBeforeTransientRefresh = fixture.wsEvents.length;
      fixture.state.assistantGetFailure = { status: 503, code: 'STORE_ERROR', message: 'transient refresh failure' };
      await withExpectedHttpStatuses([503], async () => {
        await page.getByTestId('assistant-refresh-btn').click();
        await page.getByTestId('assistant-refresh-error-banner').waitFor({ state: 'visible' });
      });
      assert.equal(await page.getByTestId('assistant-identity-card').isVisible(), true, 'transient refresh error must preserve confirmed bound identity card');
      assert.equal((await page.getByTestId('assistant-session-id').innerText()).trim(), 'ses_asst_recovered');
      await page.getByText('Recovered bound assistant transcript.', { exact: true }).waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId('assistant-setup-card').count(), 0, 'transient refresh error must NEVER drop to setup card');
      assert.equal(await page.getByTestId('assistant-load-error-state').count(), 0, 'transient refresh error must NEVER replace bound view with retry-only view');
      assert.equal(
        fixture.wsEvents.slice(wsBeforeTransientRefresh).some((e) => e.event === 'connect'),
        false,
        'transient refresh error must not tear down and reconnect active assistant WS',
      );
      await assertNoHorizontalOverflow(page, 'Assistant confirmed bound + refresh error 1440x900');

      // Clicking banner Retry clears transient refresh error while keeping confirmed bound state
      fixture.state.assistantGetFailure = null;
      await page.getByTestId('assistant-refresh-retry-btn').click();
      await page.getByTestId('assistant-refresh-error-banner').waitFor({ state: 'detached' });
      assert.equal(await page.getByTestId('assistant-identity-card').isVisible(), true);
      assert.equal((await page.getByTestId('assistant-session-id').innerText()).trim(), 'ses_asst_recovered');

      console.log('[pass][FIXTURE] 4. Continuity regressions (missing/foreign & off-list /?sid=, legacy 405/404 fallback, rapid stale async lookup vs user selection, & Assistant GET failure/recovery at 1440/1024)');
    }

    assert.deepEqual(pageErrors, [], `unexpected pageerror(s): ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(unexpectedConsoleErrors, [], `unexpected console.error(s): ${JSON.stringify(unexpectedConsoleErrors)}`);

    console.log(
      'FIXTURE SUITE PASSED: work-execution-assistant-browser-check.mjs',
      JSON.stringify({
        mode: 'FIXTURE',
        frontendServerMode: server.mode,
        totalRequests: fixture.requests.length,
        totalMutations: fixture.mutations.length,
        wsFramesObserved: fixture.wsEvents.length,
      }),
    );
  } finally {
    await browser.close();
    await server.stop();
  }
}

main().catch((err) => {
  console.error('FIXTURE SUITE FAILED:', err);
  process.exit(1);
});
