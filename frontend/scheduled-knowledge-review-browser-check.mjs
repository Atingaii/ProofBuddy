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

// Deterministic browser fixture suite for Scheduled Knowledge Review
// (Settings -> Automation + Action Inbox + Rollout gating + Cross-account isolation + Geometry).
// Builds an isolated temp Vite bundle (NEVER touches internal/web/static/) and intercepts all /api/** and /ws/**.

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

async function waitUntil(predicate, message = 'condition did not converge', timeoutMs = 15000) {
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
    if (selector && root instanceof HTMLElement) {
      if (root.scrollWidth > root.clientWidth + 1) {
        problems.push({
          reason: 'container-horizontal-overflow',
          selector,
          scrollWidth: root.scrollWidth,
          clientWidth: root.clientWidth,
        });
      }
    }
    const containerRect = selector ? root.getBoundingClientRect() : null;
    const controls = Array.from(root.querySelectorAll('button, a, input, select, textarea, [role="tab"]'));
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
          tag: el.tagName.toLowerCase(),
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 48),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          innerWidth,
        });
      }
      if (containerRect && (rect.left < containerRect.left - 2 || rect.right > containerRect.right + 4)) {
        problems.push({
          reason: 'control-overflows-container',
          tag: el.tagName.toLowerCase(),
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 48),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          containerLeft: Math.round(containerRect.left),
          containerRight: Math.round(containerRect.right),
        });
      }
    }
    return problems;
  }, containerSelector);

  assert.deepEqual(report, [], `${label}: desktop geometry violations: ${JSON.stringify(report)}`);
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFixtureBackend() {
  const now = 1764547200; // 2025-12-01 00:00 UTC

  const agentMain = {
    id: 'agt_lab_1',
    name: 'Proof Workstation',
    machineId: 'machine-lab-1',
    hostname: 'proof-lab-01.local',
    online: true,
    lastSeenAt: now - 5,
    workingDirs: ['/workspace/alpha', '/workspace/beta', '/workspace/archived'],
    capabilities: {
      runner: 'codex-app-server',
      projectTasksV2: true,
      orchestration: {
        codex: { available: true, browserApproval: true, approvalMode: 'review-required' },
        claude: { available: true, browserApproval: true, approvalMode: 'review-required' },
      },
    },
  };

  const state = {
    activeAccount: 'a', // 'a' | 'b'
    loggedIn: true,
    rolloutMode: 'off_empty', // 'off_empty' | 'off_omitted' | 'on'
    inboxMode: 'normal', // 'normal' | 'unavailable_with_items' | 'unavailable_empty' | 'cross_account'
    settingsCrossAccountMode: false,

    // Policy mutation fault injectors
    policyPutConflictOnce: false,
    policyPut503Once: false,
    holdProjectAPolicyRefresh: null, // { entered: Deferred, gate: Deferred, responseBody }
    holdAccountASettingsPolicy: null,
    holdAccountAInboxDetail: null,

    // Settings policy/sweeps injectors
    policyGet503Once: false,
    sweepsGet503Once: false,

    // Inbox proposal decision injectors
    uncertainApproveFailedOnce: false,
    uncertainApproveMalformedOnce: false,
    archivedDetailStaleAfter409: false,
    decidedRefetchAuthoritative: false,

    // Request telemetry
    requests: [],
    policyPutPayloads: [],
    approvePayloads: [],
    rejectPayloads: [],
  };

  // Account A projects
  const projectsPage1A = [
    {
      id: 'prj_alpha',
      name: 'Alpha Proof Suite',
      description: 'Active project with sweeps and proposals',
      agentId: 'agt_lab_1',
      cwd: '/workspace/alpha',
      createdAt: now - 50000,
    },
    {
      id: 'prj_beta',
      name: 'Beta Verification',
      description: 'Secondary active project for switch race',
      agentId: 'agt_lab_1',
      cwd: '/workspace/beta',
      createdAt: now - 40000,
    },
  ];
  const projectsPage2A = [
    // Intentional overlap with page 1 to verify deduplication on Load more
    projectsPage1A[1],
    {
      id: 'prj_nonaligned',
      name: 'Non-Day Cadence Project',
      description: 'Uses 90000s (1d 1h) interval',
      agentId: 'agt_lab_1',
      cwd: '/workspace/alpha',
      createdAt: now - 30000,
    },
    {
      id: 'prj_archived',
      name: 'Archived Corpus',
      description: 'Archived read-only project',
      agentId: 'agt_lab_1',
      cwd: '/workspace/archived',
      createdAt: now - 20000,
      archivedAt: now - 1000,
    },
  ];

  // Policies per project (Account A)
  const policiesA = {
    prj_alpha: { enabled: false, revision: 1, intervalSeconds: 604800, nextAt: 0 },
    prj_beta: { enabled: true, revision: 9, intervalSeconds: 86400, nextAt: 1765324800 },
    prj_nonaligned: { enabled: true, revision: 4, intervalSeconds: 90000, nextAt: 1765065600 },
    prj_archived: { enabled: false, revision: 2, intervalSeconds: 604800, nextAt: 0 },
    prj_shared: { enabled: true, revision: 3, intervalSeconds: 86400, nextAt: 1765152000 },
  };
  const policiesB = {
    prj_shared: { enabled: false, revision: 1, intervalSeconds: 604800, nextAt: 0 },
  };

  // Sweeps per project
  const sweepsA = {
    prj_alpha: {
      page1: [
        {
          id: 'swp_1',
          policyRevision: 2,
          scheduledAt: now - 3600,
          startedAt: now - 3590,
          finishedAt: 0,
          scanned: 14,
          created: 2,
          state: 'scanning',
        },
        {
          id: 'swp_2',
          policyRevision: 2,
          scheduledAt: now - 86400,
          startedAt: now - 86390,
          finishedAt: now - 86300,
          scanned: 40,
          created: 3,
          state: 'completed',
        },
      ],
      page2: [
        // Overlap to verify dedupe
        {
          id: 'swp_2',
          policyRevision: 2,
          scheduledAt: now - 86400,
          startedAt: now - 86390,
          finishedAt: now - 86300,
          scanned: 40,
          created: 3,
          state: 'completed',
        },
        {
          id: 'swp_3',
          policyRevision: 1,
          scheduledAt: now - 172800,
          startedAt: now - 172790,
          finishedAt: now - 172780,
          scanned: 6,
          created: 0,
          state: 'canceled',
        },
      ],
    },
    prj_beta: {
      page1: [
        {
          id: 'swp_beta_1',
          policyRevision: 9,
          scheduledAt: now - 7200,
          startedAt: now - 7190,
          finishedAt: now - 7100,
          scanned: 10,
          created: 1,
          state: 'completed',
        },
      ],
      page2: [],
    },
    prj_nonaligned: { page1: [], page2: [] },
    prj_archived: {
      page1: [
        {
          id: 'swp_arch_1',
          policyRevision: 2,
          scheduledAt: now - 90000,
          startedAt: now - 89990,
          finishedAt: now - 89900,
          scanned: 18,
          created: 1,
          state: 'completed',
        },
      ],
      page2: [],
    },
    prj_shared: { page1: [], page2: [] },
  };

  // Proposal history per project (Settings -> Automation)
  const historyProposalsA = {
    prj_alpha: {
      page1: [
        {
          id: 'prp_hist_1',
          projectId: 'prj_alpha',
          projectName: 'Alpha Proof Suite',
          entryId: 'knw_h1',
          entryTitle: 'Current pending lemma',
          baseVersion: 2,
          requirementId: 'req_h1',
          sourceVersion: 1,
          targetVersion: 2,
          sweepId: 'swp_1',
          createdAt: now - 1000,
          current: true,
          state: 'pending',
          decidedAt: 0,
          appliedVersion: 0,
        },
        {
          id: 'prp_hist_2',
          projectId: 'prj_alpha',
          projectName: 'Alpha Proof Suite',
          entryId: 'knw_h2',
          entryTitle: 'Superseded baseline lemma',
          baseVersion: 1,
          requirementId: 'req_h2',
          sourceVersion: 1,
          targetVersion: 3,
          sweepId: 'swp_2',
          createdAt: now - 2000,
          current: false,
          state: 'pending',
          decidedAt: 0,
          appliedVersion: 0,
        },
      ],
      page2: [
        {
          id: 'prp_hist_3',
          projectId: 'prj_alpha',
          projectName: 'Alpha Proof Suite',
          entryId: 'knw_h3',
          entryTitle: 'Approved continuity invariant',
          baseVersion: 3,
          requirementId: 'req_h3',
          sourceVersion: 2,
          targetVersion: 4,
          sweepId: 'swp_2',
          createdAt: now - 3000,
          current: false,
          state: 'approved',
          decidedAt: now - 1500,
          appliedVersion: 4,
        },
        {
          id: 'prp_hist_4',
          projectId: 'prj_alpha',
          projectName: 'Alpha Proof Suite',
          entryId: 'knw_h4',
          entryTitle: 'Rejected draft drift',
          baseVersion: 1,
          requirementId: 'req_h4',
          sourceVersion: 1,
          targetVersion: 2,
          sweepId: 'swp_3',
          createdAt: now - 4000,
          current: false,
          state: 'rejected',
          decidedAt: now - 2500,
          appliedVersion: 0,
        },
      ],
    },
    prj_beta: {
      page1: [
        {
          id: 'prp_beta_1',
          projectId: 'prj_beta',
          projectName: 'Beta Verification',
          entryId: 'knw_b1',
          entryTitle: 'Beta stability theorem',
          baseVersion: 1,
          requirementId: 'req_b1',
          sourceVersion: 1,
          targetVersion: 2,
          sweepId: 'swp_beta_1',
          createdAt: now - 500,
          current: true,
          state: 'pending',
          decidedAt: 0,
          appliedVersion: 0,
        },
      ],
      page2: [],
    },
    prj_nonaligned: { page1: [], page2: [] },
    prj_archived: {
      page1: [
        {
          id: 'prp_arch_1',
          projectId: 'prj_archived',
          projectName: 'Archived Corpus',
          entryId: 'knw_arch_1',
          entryTitle: 'Archived historical lemma',
          baseVersion: 2,
          requirementId: 'req_arch_1',
          sourceVersion: 1,
          targetVersion: 2,
          sweepId: 'swp_arch_1',
          createdAt: now - 80000,
          current: false,
          state: 'approved',
          decidedAt: now - 50000,
          appliedVersion: 3,
        },
      ],
      page2: [],
    },
    prj_shared: { page1: [], page2: [] },
  };

  // Inbox knowledge review proposals (Account A)
  function makeInboxProposal(id, overrides = {}) {
    return {
      id,
      projectId: 'prj_alpha',
      projectName: 'Alpha Proof Suite',
      entryId: `knw_${id}`,
      entryTitle: `Knowledge entry for ${id}`,
      baseVersion: 2,
      requirementId: `req_${id}`,
      sourceVersion: 1,
      targetVersion: 3,
      sweepId: 'swp_1',
      createdAt: now - 600,
      current: true,
      state: 'pending',
      decidedAt: 0,
      appliedVersion: 0,
      ...overrides,
    };
  }

  let inboxProposalsA = [
    makeInboxProposal('prp_inbox_approve', {
      entryId: 'knw_mono',
      entryTitle: 'Monotonicity baseline lemma',
      requirementId: 'req_mono',
      baseVersion: 2,
      sourceVersion: 1,
      targetVersion: 3,
    }),
    makeInboxProposal('prp_inbox_reject', {
      entryId: 'knw_reject',
      entryTitle: 'Obsolete heuristic note',
      requirementId: 'req_reject',
    }),
    makeInboxProposal('prp_inbox_stale', {
      entryId: 'knw_stale',
      entryTitle: 'Stale concurrency invariant',
      requirementId: 'req_stale',
    }),
    makeInboxProposal('prp_inbox_decided', {
      entryId: 'knw_decided',
      entryTitle: 'Concurrently decided axiom',
      requirementId: 'req_decided',
      baseVersion: 4,
    }),
    makeInboxProposal('prp_inbox_archived', {
      projectId: 'prj_archived',
      projectName: 'Archived Corpus',
      entryId: 'knw_archived',
      entryTitle: 'Archived knowledge item',
      requirementId: 'req_archived',
    }),
    makeInboxProposal('prp_inbox_uncertain', {
      entryId: 'knw_uncertain',
      entryTitle: 'Retryable boundary lemma',
      requirementId: 'req_uncertain',
      baseVersion: 3,
    }),
    makeInboxProposal('prp_inbox_malformed', {
      entryId: 'knw_malformed',
      entryTitle: 'Ownership check target',
      requirementId: 'req_malformed',
    }),
  ];

  const sharedProposalA = makeInboxProposal('prp_shared', {
    projectId: 'prj_shared',
    projectName: 'Shared ID Project A',
    entryId: 'knw_shared',
    entryTitle: 'Account A Secret Knowledge',
    requirementId: 'req_shared',
  });
  const sharedProposalB = makeInboxProposal('prp_shared', {
    projectId: 'prj_shared',
    projectName: 'Shared ID Project B',
    entryId: 'knw_shared',
    entryTitle: 'Account B Clean Knowledge',
    requirementId: 'req_shared',
  });

  const existingInboxTiers = {
    interactions: [
      {
        id: 'run_inbox_1',
        agentId: 'agt_lab_1',
        title: 'Formal proof verification run',
        approvals: [
          {
            requestId: 'apr_1',
            kind: 'command',
            command: 'lake build ProofSuite',
            cwd: '/workspace/alpha',
            reason: 'Verify updated tactic proof',
          },
        ],
        questions: [
          {
            requestId: 'q_nonblock_1',
            runId: 'run_inbox_1',
            executionId: 'exec_1',
            cli: 'codex',
            workerId: 'codex',
            blocking: false,
            questions: [{ id: 'q1', header: 'Style', question: 'Prefer simp or aesop?' }],
            revision: 1,
          },
          {
            requestId: 'q_block_1',
            runId: 'run_inbox_1',
            executionId: 'exec_2',
            cli: 'claude',
            workerId: 'claude',
            blocking: true,
            questions: [{ id: 'q2', header: 'Boundary', question: 'Should zero be excluded?' }],
            revision: 1,
          },
        ],
      },
    ],
    deliveries: [
      {
        projectId: 'prj_alpha',
        taskId: 'tsk_1',
        deliveryId: 'del_1',
        runId: 'run_inbox_1',
        title: 'Prove lemma batch 1',
        requirementVersion: 2,
        gitHead: '1234567890abcdef',
      },
    ],
    scheduleIssues: [
      {
        projectId: 'prj_alpha',
        projectName: 'Alpha Proof Suite',
        taskId: 'tsk_1',
        taskTitle: 'Nightly build check',
        scheduleId: 'sch_1',
        occurrenceId: 'occ_def_1',
        requirementVersion: 2,
        state: 'deferred',
        reason: 'AGENT_OFFLINE',
        nextAttemptAt: now + 900,
      },
      {
        projectId: 'prj_alpha',
        projectName: 'Alpha Proof Suite',
        taskId: 'tsk_1',
        taskTitle: 'Nightly build check',
        scheduleId: 'sch_1',
        occurrenceId: 'occ_blk_1',
        requirementVersion: 2,
        state: 'blocked',
        reason: 'PROJECT_TASK_REVISION_CHANGED',
      },
    ],
  };

  function currentUserObject() {
    const base =
      state.activeAccount === 'a'
        ? { id: 'usr_account_a', username: 'owner-a', createdAt: now - 100000 }
        : { id: 'usr_account_b', username: 'owner-b', createdAt: now - 50000 };
    if (state.rolloutMode === 'off_omitted') {
      return base; // Legacy Hub omitting features field
    }
    if (state.rolloutMode === 'off_empty') {
      return { ...base, features: [] };
    }
    return { ...base, features: ['scheduled-knowledge-review'] };
  }

  function buildDetailsForProposal(proposal, overrides = {}) {
    return {
      proposal,
      knowledge: {
        entryId: proposal.entryId,
        version: proposal.baseVersion,
        title: proposal.entryTitle,
        body: `Approved baseline body for ${proposal.id} (v${proposal.baseVersion}).`,
        sourceRequirementId: proposal.requirementId,
        sourceVersion: proposal.sourceVersion,
        sourceStale: true,
        withdrawn: false,
        createdAt: now - 20000,
        approvedAt: now - 19000,
        ...(overrides.knowledge || {}),
      },
      sourceSpecification:
        overrides.sourceSpecification ??
        `Original source requirement v${proposal.sourceVersion} spec for ${proposal.requirementId}.`,
      targetSpecification:
        overrides.targetSpecification ??
        `Updated target requirement v${proposal.targetVersion} spec for ${proposal.requirementId}.`,
    };
  }

  async function handleApi(route) {
    const req = route.request();
    const parsed = new URL(req.url());
    const pathname = parsed.pathname;
    const method = req.method();
    state.requests.push({ method, pathname, search: parsed.search, account: state.activeAccount });

    // Auth endpoints
    if (pathname === '/api/auth/config') {
      return route.fulfill({ json: { registrationEnabled: false, turnstileSiteKey: '' } });
    }
    if (pathname === '/api/me') {
      if (!state.loggedIn) {
        return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED', message: 'Not logged in' } });
      }
      return route.fulfill({ json: { user: currentUserObject() } });
    }
    if (pathname === '/api/logout') {
      state.loggedIn = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (pathname === '/api/login') {
      const body = req.postDataJSON();
      state.activeAccount = body?.username === 'owner-b' ? 'b' : 'a';
      state.loggedIn = true;
      return route.fulfill({ json: { user: currentUserObject() } });
    }

    // Standard workspace / automation endpoints
    if (pathname === '/api/agents') {
      return route.fulfill({ json: { agents: [agentMain] } });
    }
    if (pathname === '/api/automation/access') {
      return route.fulfill({
        json: {
          token: 'pb_mcp_fixture_token',
          mcpUrl: 'https://proofbuddy.local/mcp',
          codexConfig: '[mcp_servers.proofbridge]\nurl = "https://proofbuddy.local/mcp"\n',
          claudeConfig: '{"mcpServers":{}}',
          skillInstallCommands: { codex: 'echo codex', claude: 'echo claude' },
          mailReady: true,
        },
      });
    }
    if (pathname === '/api/automation/preferences') {
      return route.fulfill({
        json: {
          scope: 'account',
          version: 1,
          data: {
            email: 'owner@example.test',
            completionEnabled: true,
            attentionEnabled: true,
            monitoringMode: 'interactive',
          },
        },
      });
    }

    // Action Inbox
    if (pathname === '/api/inbox') {
      if (state.inboxMode === 'cross_account') {
        const proposal = state.activeAccount === 'a' ? sharedProposalA : sharedProposalB;
        return route.fulfill({
          json: {
            interactions: [],
            deliveries: [],
            scheduleIssues: [],
            knowledgeReviews: [proposal],
            unavailableRunIds: [],
            hasMoreRuns: false,
            hasMoreDeliveries: false,
            hasMoreScheduleIssues: false,
            scheduleIssuesUnavailable: false,
            hasMoreKnowledgeReviews: false,
            knowledgeReviewsUnavailable: false,
          },
        });
      }
      if (state.inboxMode === 'unavailable_with_items') {
        return route.fulfill({
          json: {
            interactions: existingInboxTiers.interactions,
            deliveries: [],
            scheduleIssues: [],
            knowledgeReviews: [],
            unavailableRunIds: [],
            hasMoreRuns: false,
            hasMoreDeliveries: false,
            hasMoreScheduleIssues: false,
            scheduleIssuesUnavailable: false,
            hasMoreKnowledgeReviews: false,
            knowledgeReviewsUnavailable: true,
          },
        });
      }
      if (state.inboxMode === 'unavailable_empty') {
        return route.fulfill({
          json: {
            interactions: [],
            deliveries: [],
            scheduleIssues: [],
            knowledgeReviews: [],
            unavailableRunIds: [],
            hasMoreRuns: false,
            hasMoreDeliveries: false,
            hasMoreScheduleIssues: false,
            scheduleIssuesUnavailable: false,
            hasMoreKnowledgeReviews: false,
            knowledgeReviewsUnavailable: true,
          },
        });
      }
      return route.fulfill({
        json: {
          ...existingInboxTiers,
          knowledgeReviews: inboxProposalsA,
          unavailableRunIds: [],
          hasMoreRuns: false,
          hasMoreDeliveries: false,
          hasMoreScheduleIssues: false,
          scheduleIssuesUnavailable: false,
          hasMoreKnowledgeReviews: true,
          knowledgeReviewsUnavailable: false,
        },
      });
    }

    // Projects list (paginated)
    if (pathname === '/api/projects' && method === 'GET') {
      if (state.settingsCrossAccountMode) {
        const name = state.activeAccount === 'a' ? 'Shared Project (Account A)' : 'Shared Project (Account B)';
        return route.fulfill({
          json: {
            projects: [
              {
                id: 'prj_shared',
                name,
                description: 'Cross-account isolation project',
                agentId: 'agt_lab_1',
                cwd: '/workspace/alpha',
                createdAt: now - 10000,
              },
            ],
            nextBeforeId: '',
          },
        });
      }
      const beforeId = parsed.searchParams.get('beforeId') || '';
      if (!beforeId) {
        return route.fulfill({ json: { projects: projectsPage1A, nextBeforeId: 'prj_beta' } });
      }
      if (beforeId === 'prj_beta') {
        return route.fulfill({ json: { projects: projectsPage2A, nextBeforeId: '' } });
      }
      return route.fulfill({ json: { projects: [], nextBeforeId: '' } });
    }

    // Scheduled Knowledge Review endpoints
    const policyMatch = pathname.match(/^\/api\/projects\/([^/]+)\/knowledge-review\/policy$/);
    if (policyMatch) {
      const projectId = decodeURIComponent(policyMatch[1]);
      const policyMap = state.activeAccount === 'a' ? policiesA : policiesB;
      if (method === 'GET') {
        if (projectId === 'prj_alpha' && state.holdProjectAPolicyRefresh) {
          const holder = state.holdProjectAPolicyRefresh;
          state.holdProjectAPolicyRefresh = null;
          holder.entered.resolve();
          await holder.gate.promise;
          return route.fulfill({ json: { policy: holder.responseBody } }).catch(() => {});
        }
        if (
          state.activeAccount === 'a' &&
          projectId === 'prj_shared' &&
          state.holdAccountASettingsPolicy
        ) {
          const holder = state.holdAccountASettingsPolicy;
          state.holdAccountASettingsPolicy = null;
          holder.entered.resolve();
          await holder.gate.promise;
          return route.fulfill({ json: { policy: holder.responseBody } }).catch(() => {});
        }
        if (projectId === 'prj_alpha' && state.policyGet503Once) {
          state.policyGet503Once = false;
          return route.fulfill({
            status: 503,
            json: { message: 'Temporary policy reload error' },
          });
        }
        const pol = policyMap[projectId] || {
          enabled: false,
          revision: 1,
          intervalSeconds: 604800,
          nextAt: 0,
        };
        return route.fulfill({ json: { policy: pol } });
      }
      if (method === 'PUT') {
        const body = req.postDataJSON();
        state.policyPutPayloads.push({ projectId, body });
        if (state.policyPutConflictOnce) {
          state.policyPutConflictOnce = false;
          // Server policy moved ahead to revision + 1
          const cur = policyMap[projectId];
          policyMap[projectId] = {
            enabled: true,
            revision: cur.revision + 1,
            intervalSeconds: 604800,
            nextAt: 1765238400,
          };
          return route.fulfill({
            status: 409,
            json: { code: 'KNOWLEDGE_REVIEW_POLICY_CHANGED', message: 'Policy changed elsewhere' },
          });
        }
        if (state.policyPut503Once) {
          state.policyPut503Once = false;
          return route.fulfill({
            status: 503,
            json: { message: 'Temporary Hub overload' },
          });
        }
        const cur = policyMap[projectId];
        assert.equal(
          body.expectedRevision,
          cur.revision,
          `PUT policy expectedRevision ${body.expectedRevision} must match server revision ${cur.revision}`,
        );
        const nextPolicy = {
          enabled: Boolean(body.enabled),
          revision: cur.revision + 1,
          intervalSeconds: body.intervalSeconds,
          nextAt: body.enabled ? 1765152000 : 0,
        };
        policyMap[projectId] = nextPolicy;
        return route.fulfill({ json: { policy: nextPolicy } });
      }
    }

    const sweepsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/knowledge-review\/sweeps$/);
    if (sweepsMatch && method === 'GET') {
      const projectId = decodeURIComponent(sweepsMatch[1]);
      if (projectId === 'prj_alpha' && state.sweepsGet503Once) {
        state.sweepsGet503Once = false;
        return route.fulfill({ status: 503, json: { message: 'Sweeps temporarily unavailable' } });
      }
      if (state.activeAccount === 'b') {
        return route.fulfill({ json: { sweeps: [], nextBeforeId: '' } });
      }
      const beforeId = parsed.searchParams.get('beforeId') || '';
      const entry = sweepsA[projectId] || { page1: [], page2: [] };
      if (!beforeId) {
        const nextCursor = entry.page2.length > 0 ? entry.page1.at(-1).id : '';
        return route.fulfill({ json: { sweeps: entry.page1, nextBeforeId: nextCursor } });
      }
      return route.fulfill({ json: { sweeps: entry.page2, nextBeforeId: '' } });
    }

    const proposalsListMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/knowledge-review\/proposals$/,
    );
    if (proposalsListMatch && method === 'GET') {
      const projectId = decodeURIComponent(proposalsListMatch[1]);
      if (state.activeAccount === 'b') {
        return route.fulfill({ json: { proposals: [], nextBeforeId: '' } });
      }
      const beforeId = parsed.searchParams.get('beforeId') || '';
      const entry = historyProposalsA[projectId] || { page1: [], page2: [] };
      if (!beforeId) {
        const nextCursor = entry.page2.length > 0 ? entry.page1.at(-1).id : '';
        return route.fulfill({ json: { proposals: entry.page1, nextBeforeId: nextCursor } });
      }
      return route.fulfill({ json: { proposals: entry.page2, nextBeforeId: '' } });
    }

    const detailMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/knowledge-review\/proposals\/([^/]+)$/,
    );
    if (detailMatch && method === 'GET') {
      const projectId = decodeURIComponent(detailMatch[1]);
      const proposalId = decodeURIComponent(detailMatch[2]);

      if (proposalId === 'prp_shared') {
        if (state.activeAccount === 'a' && state.holdAccountAInboxDetail) {
          const holder = state.holdAccountAInboxDetail;
          state.holdAccountAInboxDetail = null;
          holder.entered.resolve();
          await holder.gate.promise;
          return route
            .fulfill({
              json: buildDetailsForProposal(sharedProposalA, {
                knowledge: {
                  title: 'Account A Secret Knowledge',
                  body: 'Account A Secret Body Content',
                },
              }),
            })
            .catch(() => {});
        }
        const target = state.activeAccount === 'a' ? sharedProposalA : sharedProposalB;
        return route.fulfill({
          json: buildDetailsForProposal(target, {
            knowledge: {
              title: target.entryTitle,
              body:
                state.activeAccount === 'a'
                  ? 'Account A Secret Body Content'
                  : 'Account B Clean Body Content',
            },
          }),
        });
      }

      if (proposalId === 'prp_inbox_malformed') {
        const base = inboxProposalsA.find((p) => p.id === proposalId);
        // Deliberate ownership mismatch: foreign projectId in 200 payload
        return route.fulfill({
          json: {
            ...buildDetailsForProposal(base, {
              knowledge: {
                title: 'SECRET FOREIGN TITLE',
                body: 'SECRET FOREIGN BODY NEVER RENDER',
              },
            }),
            proposal: { ...base, projectId: 'prj_foreign_leak' },
          },
        });
      }

      if (proposalId === 'prp_inbox_decided' && state.decidedRefetchAuthoritative) {
        const base = inboxProposalsA.find((p) => p.id === proposalId);
        const decided = {
          ...base,
          current: false,
          state: 'approved',
          decidedAt: now - 120,
          appliedVersion: 5,
        };
        return route.fulfill({ json: buildDetailsForProposal(decided) });
      }

      if (proposalId === 'prp_inbox_archived' && state.archivedDetailStaleAfter409) {
        const base = inboxProposalsA.find((p) => p.id === proposalId);
        // Go knowledgeReviewCurrent evaluates false when p.archived_at > 0, while state remains pending.
        return route.fulfill({
          json: buildDetailsForProposal({ ...base, current: false, state: 'pending' }),
        });
      }

      const found = inboxProposalsA.find((p) => p.id === proposalId && p.projectId === projectId);
      if (!found) {
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Not found' } });
      }
      return route.fulfill({ json: buildDetailsForProposal(found) });
    }

    const approveMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/knowledge-review\/proposals\/([^/]+)\/approve$/,
    );
    if (approveMatch && method === 'POST') {
      const projectId = decodeURIComponent(approveMatch[1]);
      const proposalId = decodeURIComponent(approveMatch[2]);
      const body = req.postDataJSON();
      state.approvePayloads.push({ projectId, proposalId, body });

      if (proposalId === 'prp_inbox_stale') {
        return route.fulfill({
          status: 409,
          json: { code: 'KNOWLEDGE_REVIEW_STALE', message: 'Proposal baseline is stale' },
        });
      }
      if (proposalId === 'prp_inbox_decided') {
        state.decidedRefetchAuthoritative = true;
        return route.fulfill({
          status: 409,
          json: { code: 'KNOWLEDGE_REVIEW_DECIDED', message: 'Proposal already decided' },
        });
      }
      if (proposalId === 'prp_inbox_archived') {
        state.archivedDetailStaleAfter409 = true;
        return route.fulfill({
          status: 409,
          json: { code: 'PROJECT_ARCHIVED', message: 'Project is archived' },
        });
      }
      if (proposalId === 'prp_inbox_uncertain' && !state.uncertainApproveFailedOnce) {
        state.uncertainApproveFailedOnce = true;
        return route.fulfill({
          status: 503,
          json: { message: 'Temporary Hub error' },
        });
      }
      if (proposalId === 'prp_inbox_uncertain' && state.uncertainApproveMalformedOnce) {
        state.uncertainApproveMalformedOnce = false;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ proposal: { broken: true } }),
        });
      }

      const target = inboxProposalsA.find((p) => p.id === proposalId);
      assert.ok(target, `missing proposal ${proposalId}`);
      const decided = {
        ...target,
        current: false,
        state: 'approved',
        decidedAt: now,
        appliedVersion: target.baseVersion + 1,
      };
      inboxProposalsA = inboxProposalsA.filter((p) => p.id !== proposalId);
      return route.fulfill({ json: { proposal: decided } });
    }

    const rejectMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/knowledge-review\/proposals\/([^/]+)\/reject$/,
    );
    if (rejectMatch && method === 'POST') {
      const projectId = decodeURIComponent(rejectMatch[1]);
      const proposalId = decodeURIComponent(rejectMatch[2]);
      const body = req.postDataJSON();
      state.rejectPayloads.push({ projectId, proposalId, body });

      const target = inboxProposalsA.find((p) => p.id === proposalId);
      assert.ok(target, `missing proposal ${proposalId}`);
      const decided = {
        ...target,
        // Go DecideKnowledgeReviewProposal keeps current=true when an active baseline is rejected.
        current: proposalId === 'prp_inbox_reject',
        state: 'rejected',
        decidedAt: now,
        appliedVersion: 0,
      };
      inboxProposalsA = inboxProposalsA.filter((p) => p.id !== proposalId);
      return route.fulfill({ json: { proposal: decided } });
    }

    // Fallbacks for standard workspace list endpoints on / and /orchestrate
    if (pathname.endsWith('/sessions')) {
      return route.fulfill({ json: { sessions: [] } });
    }
    if (pathname.endsWith('/presets')) {
      return route.fulfill({ json: { presets: [] } });
    }
    if (pathname.endsWith('/templates')) {
      return route.fulfill({ json: { templates: [] } });
    }
    return route.fulfill({ json: { runs: [], events: [], agents: [], sessions: [] } });
  }

  return { state, handleApi };
}

async function openSettingsAutomation(page, lang = 'en') {
  const settingsName = lang === 'zh' ? '设置' : 'Settings';
  const automationName = lang === 'zh' ? '终端与邮件' : 'Terminal & email';
  await page.getByRole('button', { name: settingsName, exact: true }).click();
  const card = page.getByTestId('automation-settings');
  await card.waitFor({ state: 'visible' });
  const toggleBtn = card.getByRole('button', { name: automationName, exact: true });
  const expanded = await toggleBtn.getAttribute('aria-expanded');
  if (expanded !== 'true') {
    await toggleBtn.click();
  }
  await card.getByTestId('automation-config-preview').waitFor({ state: 'visible' });
  return card;
}

let tempDir = null;
let staticServer = null;
let browser = null;

const pageErrors = [];
const consoleErrors = [];
const unexpectedExternalUrls = [];
let allowedConsoleStatuses = new Set();

try {
  let staticDir = process.env.TEST_STATIC_DIR || '';
  if (!staticDir) {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'pb-kr-static-'));
    staticDir = path.join(tempDir, 'dist');
    await buildIsolatedFrontendBundle(staticDir);
  }
  staticServer = await startStaticSpaServer(staticDir);
  const baseURL = staticServer.url;
  const localOrigin = new URL(baseURL).origin;

  const executablePath = resolveExecutablePath();
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
  });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const statusMatch = text.match(
      /^Failed to load resource: the server responded with a status of (\d{3})\b/,
    );
    if (statusMatch && allowedConsoleStatuses.has(Number(statusMatch[1]))) {
      return;
    }
    consoleErrors.push(text);
  });

  await page.addInitScript(() => {
    if (!localStorage.getItem('codexBridge.language')) {
      localStorage.setItem('codexBridge.language', 'en');
    }
    if (!localStorage.getItem('codexBridge.theme')) {
      localStorage.setItem('codexBridge.theme', 'light');
    }
  });

  const backend = createFixtureBackend();

  // Intercept WebSockets locally (never touch external network)
  await page.routeWebSocket('**/*', (ws) => {
    const wsUrl = new URL(ws.url());
    if (wsUrl.hostname !== '127.0.0.1' && wsUrl.hostname !== 'localhost') {
      unexpectedExternalUrls.push(ws.url());
      ws.close();
      return;
    }
    ws.onMessage(() => {});
  });

  // Intercept ALL HTTP requests: block/fail external URLs, route /api/** & /ws/** locally
  await page.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
      return route.continue();
    }
    const parsed = new URL(reqUrl);
    if (parsed.hostname === 'fonts.googleapis.com' || parsed.hostname === 'fonts.gstatic.com') {
      return route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' });
    }
    if (parsed.origin !== localOrigin) {
      unexpectedExternalUrls.push(reqUrl);
      return route.abort('blockedbyclient');
    }
    if (parsed.pathname.startsWith('/api/')) {
      return backend.handleApi(route);
    }
    if (parsed.pathname.startsWith('/ws/')) {
      return route.abort();
    }
    return route.continue();
  });

  // =========================================================================
  // SCENARIO A — Rollout OFF (`features: []`) & Legacy Hub (`features` omitted)
  // =========================================================================
  for (const rolloutMode of ['off_empty', 'off_omitted']) {
    backend.state.rolloutMode = rolloutMode;
    backend.state.requests.length = 0;

    await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
    await openSettingsAutomation(page, 'en');

    assert.equal(
      await page.getByTestId('scheduled-knowledge-review-settings').count(),
      0,
      `rollout=${rolloutMode}: Settings must NOT mount scheduled-knowledge-review-settings`,
    );
    assert.equal(
      await page.getByTestId('kr-settings-section').count(),
      0,
      `rollout=${rolloutMode}: Settings must NOT mount kr-settings-section`,
    );
    assert.equal(
      await page.getByTestId('kr-project-select').count(),
      0,
      `rollout=${rolloutMode}: Settings must NOT mount kr-project-select`,
    );
    const forbiddenSettingsReqs = backend.state.requests.filter(
      (r) =>
        r.pathname === '/api/projects' || r.pathname.includes('/knowledge-review/'),
    );
    assert.deepEqual(
      forbiddenSettingsReqs,
      [],
      `rollout=${rolloutMode}: ZERO /api/projects or knowledge-review calls allowed in Settings`,
    );

    // Inbox with rollout OFF
    backend.state.requests.length = 0;
    await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('inbox-items-list').waitFor({ state: 'visible' });

    assert.equal(await page.getByTestId('inbox-count-knowledge-reviews').count(), 0);
    assert.equal(await page.getByTestId('inbox-tab-knowledge-reviews').count(), 0);
    const tabs = page.locator('[data-testid="inbox-filter-tabs"] [role="tab"]');
    assert.equal(await tabs.count(), 5, `rollout=${rolloutMode}: must have exact 5 tabs`);

    // Keyboard End lands on inbox-tab-schedule-issues
    await page.getByTestId('inbox-tab-all').focus();
    await page.keyboard.press('End');
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
      'inbox-tab-schedule-issues',
      `rollout=${rolloutMode}: End key must land on inbox-tab-schedule-issues`,
    );
    await page.getByTestId('inbox-tab-all').click();

    // Existing tiers 1..6 intact, zero knowledge_review cards even though /api/inbox returned them
    const prioritiesOff = await page
      .locator('[data-testid="inbox-items-list"] article')
      .evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-inbox-priority'))));
    assert.deepEqual(prioritiesOff, [1, 2, 3, 4, 5, 6]);
    assert.equal(
      await page.locator('[data-inbox-kind="knowledge_review"]').count(),
      0,
      `rollout=${rolloutMode}: zero knowledge_review cards when rollout is off`,
    );

    const forbiddenInboxReqs = backend.state.requests.filter((r) =>
      r.pathname.includes('/knowledge-review/'),
    );
    assert.deepEqual(
      forbiddenInboxReqs,
      [],
      `rollout=${rolloutMode}: ZERO knowledge-review calls allowed in Inbox`,
    );
  }

  // =========================================================================
  // SCENARIO B — Settings -> Automation (Rollout ON)
  // =========================================================================
  backend.state.rolloutMode = 'on';
  backend.state.requests.length = 0;
  await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
  await openSettingsAutomation(page, 'en');

  const krSection = page.getByTestId('scheduled-knowledge-review-settings');
  await krSection.waitFor({ state: 'visible' });
  const projectSelect = krSection.getByTestId('kr-project-select');
  await projectSelect.waitFor({ state: 'visible' });

  // B1. Project selector pagination + dedupe
  assert.equal(await projectSelect.locator('option').count(), 2);
  await krSection.getByTestId('kr-projects-load-more').waitFor({ state: 'visible' });
  await krSection.getByTestId('kr-projects-load-more').click();
  await waitUntil(async () => (await projectSelect.locator('option').count()) === 4, 'page 2 projects did not load');
  assert.equal(await krSection.getByTestId('kr-projects-load-more').count(), 0);
  assert.ok(
    backend.state.requests.some(
      (r) => r.pathname === '/api/projects' && r.search === '?beforeId=prj_beta',
    ),
    'Load more projects must send beforeId=prj_beta',
  );

  // B2. Initial disabled policy -> enable & save exact 3-key PUT
  await krSection.getByTestId('kr-policy-revision').getByText('rev 1', { exact: true }).waitFor();
  assert.equal((await krSection.getByTestId('kr-policy-status').innerText()).trim(), 'Disabled');
  assert.equal(
    (await krSection.getByTestId('kr-policy-next-at').innerText()).trim(),
    'Not scheduled (disabled)',
  );
  assert.equal(await krSection.getByTestId('kr-policy-enabled').isChecked(), false);
  assert.equal(await krSection.getByTestId('kr-policy-interval-seconds').inputValue(), '604800');

  await krSection.getByTestId('kr-policy-enabled').check();
  await krSection.getByTestId('kr-interval-preset-3d').click();
  assert.equal(await krSection.getByTestId('kr-policy-interval-seconds').inputValue(), '259200');
  await krSection.getByTestId('kr-policy-save').click();

  await krSection.getByTestId('kr-policy-revision').getByText('rev 2', { exact: true }).waitFor();
  await krSection.getByTestId('kr-policy-saved-notice').waitFor({ state: 'visible' });
  const firstPut = backend.state.policyPutPayloads.at(-1);
  assert.equal(firstPut.projectId, 'prj_alpha');
  assert.deepEqual(Object.keys(firstPut.body).sort(), [
    'enabled',
    'expectedRevision',
    'intervalSeconds',
  ]);
  assert.deepEqual(firstPut.body, {
    enabled: true,
    expectedRevision: 1,
    intervalSeconds: 259200,
  });
  assert.equal((await krSection.getByTestId('kr-policy-status').innerText()).trim(), 'Enabled');
  assert.match(
    await krSection.getByTestId('kr-policy-saved-cadence').innerText(),
    /3 days \(259200 UTC seconds\)/,
  );
  assert.equal(
    (await krSection.getByTestId('kr-policy-next-at').innerText()).trim(),
    '2025-12-08 00:00 UTC',
  );

  // B3. Non-day-aligned server intervalSeconds (90000) renders accurately without mangling
  await projectSelect.selectOption('prj_nonaligned');
  await krSection.getByTestId('kr-policy-revision').getByText('rev 4', { exact: true }).waitFor();
  assert.equal(await krSection.getByTestId('kr-policy-interval-seconds').inputValue(), '90000');
  assert.match(
    await krSection.getByTestId('kr-policy-saved-cadence').innerText(),
    /1 day 1 hour \(90000 UTC seconds\)/,
  );
  for (const d of [1, 3, 7, 14, 30]) {
    assert.equal(
      await krSection.getByTestId(`kr-interval-preset-${d}d`).getAttribute('aria-pressed'),
      'false',
      `non-day-aligned 90000s must not highlight preset ${d}d`,
    );
  }

  // B4. 409 KNOWLEDGE_REVIEW_POLICY_CHANGED conflict
  await projectSelect.selectOption('prj_alpha');
  await krSection.getByTestId('kr-policy-revision').getByText('rev 2', { exact: true }).waitFor();
  await krSection.getByTestId('kr-policy-interval-seconds').fill('172800');
  backend.state.policyPutConflictOnce = true;
  allowedConsoleStatuses = new Set([409]);
  await krSection.getByTestId('kr-policy-save').click();

  await krSection.getByTestId('kr-policy-conflict').waitFor({ state: 'visible' });
  assert.equal(
    await krSection.getByTestId('kr-policy-interval-seconds').inputValue(),
    '172800',
    '409 conflict must preserve unsaved interval edit verbatim',
  );
  assert.equal(
    await krSection.getByTestId('kr-policy-save').isDisabled(),
    true,
    'Save must stay disabled until explicit Reload after 409 conflict',
  );
  allowedConsoleStatuses = new Set();

  // Header Refresh hitting transient 503 must preserve 409 conflict & unsaved interval edit
  backend.state.policyGet503Once = true;
  allowedConsoleStatuses = new Set([503]);
  await krSection.getByTestId('kr-refresh-btn').click();
  await krSection.getByTestId('kr-policy-conflict').getByText('Review policy changed and could not be reloaded', { exact: false }).waitFor();
  assert.equal(await krSection.getByTestId('kr-policy-interval-seconds').inputValue(), '172800');
  assert.equal(await krSection.getByTestId('kr-policy-save').isDisabled(), true);
  allowedConsoleStatuses = new Set();

  // Explicit Reload loads latest rev 3, clears conflict, then saving against rev 3 succeeds
  await krSection.getByTestId('kr-policy-reload').click();
  await krSection.getByTestId('kr-policy-revision').getByText('rev 3', { exact: true }).waitFor();
  assert.equal(await krSection.getByTestId('kr-policy-conflict').count(), 0);
  assert.equal(await krSection.getByTestId('kr-policy-save').isDisabled(), false);

  await krSection.getByTestId('kr-policy-interval-seconds').fill('172800');
  await krSection.getByTestId('kr-policy-save').click();
  await krSection.getByTestId('kr-policy-revision').getByText('rev 4', { exact: true }).waitFor();
  assert.deepEqual(backend.state.policyPutPayloads.at(-1).body, {
    enabled: true,
    expectedRevision: 3,
    intervalSeconds: 172800,
  });

  // B5. Transport 503 on policy save -> honest uncertain-outcome banner + exact retry
  await krSection.getByTestId('kr-policy-enabled').uncheck();
  backend.state.policyPut503Once = true;
  allowedConsoleStatuses = new Set([503]);
  await krSection.getByTestId('kr-policy-save').click();

  await krSection.getByTestId('kr-policy-uncertain').waitFor({ state: 'visible' });
  assert.equal(
    await krSection.getByTestId('kr-policy-save').isDisabled(),
    true,
    'Save button must stay disabled while uncertain policy update is pending recovery',
  );
  // Modifying interval while uncertain shows divergence hint, yet Retry replays exact captured payload
  await krSection.getByTestId('kr-policy-interval-seconds').fill('259200');
  await krSection.getByTestId('kr-policy-uncertain-diverged').waitFor({ state: 'visible' });
  allowedConsoleStatuses = new Set();
  await krSection.getByTestId('kr-policy-retry-update').click();
  await krSection.getByTestId('kr-policy-revision').getByText('rev 5', { exact: true }).waitFor();
  assert.equal(await krSection.getByTestId('kr-policy-uncertain').count(), 0);
  await krSection.getByTestId('kr-policy-saved-notice').waitFor({ state: 'visible' });
  assert.deepEqual(backend.state.policyPutPayloads.at(-1).body, {
    enabled: false,
    expectedRevision: 4,
    intervalSeconds: 172800,
  });

  // B6. Independent sweeps load error leaves policy usable, then retry + pagination works
  backend.state.sweepsGet503Once = true;
  allowedConsoleStatuses = new Set([503]);
  await krSection.getByTestId('kr-refresh-btn').click();
  await krSection.getByTestId('kr-sweeps-error').waitFor({ state: 'visible' });
  assert.equal((await krSection.getByTestId('kr-policy-revision').innerText()).trim(), 'rev 5');
  allowedConsoleStatuses = new Set();
  await krSection.getByTestId('kr-sweeps-error').getByRole('button', { name: 'Retry', exact: true }).click();

  // Paginated sweep receipts (scanning, completed, canceled) + Load more
  await krSection.getByTestId('kr-sweep-item-swp_1').waitFor({ state: 'visible' });
  assert.equal(
    await krSection.getByTestId('kr-sweep-item-swp_1').getAttribute('data-sweep-state'),
    'scanning',
  );
  assert.equal(
    await krSection.getByTestId('kr-sweep-item-swp_2').getAttribute('data-sweep-state'),
    'completed',
  );
  await krSection.getByTestId('kr-sweeps-load-more').click();
  await krSection.getByTestId('kr-sweep-item-swp_3').waitFor({ state: 'visible' });
  assert.equal(
    await krSection.getByTestId('kr-sweep-item-swp_3').getAttribute('data-sweep-state'),
    'canceled',
  );
  assert.equal(await krSection.locator('[data-testid^="kr-sweep-item-"]').count(), 3);
  assert.equal(await krSection.getByTestId('kr-sweeps-load-more').count(), 0);
  assert.ok(
    backend.state.requests.some(
      (r) =>
        r.pathname === '/api/projects/prj_alpha/knowledge-review/sweeps' &&
        r.search === '?beforeId=swp_2',
    ),
  );

  // B7. Paginated proposal/decision history (all 4 buckets + appliedVersion) + Load more
  await krSection.getByTestId('kr-proposal-item-prp_hist_1').waitFor({ state: 'visible' });
  assert.equal(
    await krSection.getByTestId('kr-proposal-item-prp_hist_1').getAttribute('data-proposal-bucket'),
    'pending_current',
  );
  assert.equal(
    await krSection.getByTestId('kr-proposal-item-prp_hist_2').getAttribute('data-proposal-bucket'),
    'pending_stale',
  );
  await krSection.getByTestId('kr-proposals-load-more').click();
  await krSection.getByTestId('kr-proposal-item-prp_hist_4').waitFor({ state: 'visible' });
  assert.equal(
    await krSection.getByTestId('kr-proposal-item-prp_hist_3').getAttribute('data-proposal-bucket'),
    'approved',
  );
  assert.match(await krSection.getByTestId('kr-proposal-item-prp_hist_3').innerText(), /v4/);
  assert.equal(
    await krSection.getByTestId('kr-proposal-item-prp_hist_4').getAttribute('data-proposal-bucket'),
    'rejected',
  );
  assert.equal(await krSection.getByTestId('kr-proposals-load-more').count(), 0);
  assert.ok(
    backend.state.requests.some(
      (r) =>
        r.pathname === '/api/projects/prj_alpha/knowledge-review/proposals' &&
        r.search === '?beforeId=prp_hist_2',
    ),
  );

  // B8. Archived project: read-only notice, save disabled, sweeps & proposals still readable
  await projectSelect.selectOption('prj_archived');
  await krSection.getByTestId('kr-archived-notice').waitFor({ state: 'visible' });
  assert.equal(await krSection.getByTestId('kr-policy-save').isDisabled(), true);
  assert.equal(await krSection.getByTestId('kr-policy-enabled').isDisabled(), true);
  assert.equal(await krSection.getByTestId('kr-policy-interval-seconds').isDisabled(), true);
  await krSection.getByTestId('kr-sweep-item-swp_arch_1').waitFor({ state: 'visible' });
  await krSection.getByTestId('kr-proposal-item-prp_arch_1').waitFor({ state: 'visible' });

  // B9. Project switch stale-response & draft-leak race
  await projectSelect.selectOption('prj_alpha');
  await krSection.getByTestId('kr-policy-revision').getByText('rev 5', { exact: true }).waitFor();
  await krSection.getByTestId('kr-policy-interval-seconds').fill('123456');

  const raceEntered = createDeferred();
  const raceGate = createDeferred();
  backend.state.holdProjectAPolicyRefresh = {
    entered: raceEntered,
    gate: raceGate,
    responseBody: { enabled: true, revision: 77, intervalSeconds: 2000000, nextAt: 1766000000 },
  };
  await krSection.getByTestId('kr-refresh-btn').click();
  await raceEntered.promise;

  // Switch to Project B while Project A's slow response is still in-flight
  await projectSelect.selectOption('prj_beta');
  await krSection.getByTestId('kr-policy-revision').getByText('rev 9', { exact: true }).waitFor();
  assert.equal(
    await krSection.getByTestId('kr-policy-interval-seconds').inputValue(),
    '86400',
    'Project A unsaved draft must NOT leak into Project B',
  );
  await krSection.getByTestId('kr-sweep-item-swp_beta_1').waitFor({ state: 'visible' });
  await krSection.getByTestId('kr-proposal-item-prp_beta_1').waitFor({ state: 'visible' });

  // Resolve Project A's delayed response -> Project B state must remain untouched
  raceGate.resolve();
  await page.waitForTimeout(250);
  assert.equal((await krSection.getByTestId('kr-policy-revision').innerText()).trim(), 'rev 9');
  assert.equal(await krSection.getByTestId('kr-policy-interval-seconds').inputValue(), '86400');
  assert.equal(await krSection.getByTestId('kr-sweep-item-swp_beta_1').count(), 1);

  // B10. Settings -> Automation Desktop Geometry across EN/ZH, Light/Dark, 1440x900 & 1024x768
  await projectSelect.selectOption('prj_alpha');
  await krSection.getByTestId('kr-policy-revision').getByText('rev 5', { exact: true }).waitFor();

  // 1440x900 EN Light
  await assertDesktopGeometry(page, 'Settings EN Light 1440x900', '[data-testid="scheduled-knowledge-review-settings"]');

  // 1024x768 EN Dark
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')), 'dark mode did not apply');
  await assertDesktopGeometry(page, 'Settings EN Dark 1024x768', '[data-testid="scheduled-knowledge-review-settings"]');

  // 1440x900 ZH Dark
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Chinese', exact: true }).click();
  await krSection.getByText('项目知识定时复核', { exact: true }).waitFor();
  await assertDesktopGeometry(page, 'Settings ZH Dark 1440x900', '[data-testid="scheduled-knowledge-review-settings"]');

  // 1024x768 ZH Light
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')), 'light mode did not apply');
  await assertDesktopGeometry(page, 'Settings ZH Light 1024x768', '[data-testid="scheduled-knowledge-review-settings"]');

  // Restore EN Light 1440x900
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await krSection.getByText('Scheduled Knowledge Review', { exact: true }).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });

  // =========================================================================
  // SCENARIO C — Action Inbox (Rollout ON)
  // =========================================================================
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-items-list').waitFor({ state: 'visible' });

  // C1. Strict priority order (1..6 ahead of 7), 6th summary card, 6th tab, keyboard End, truncation banner
  const renderedTiers = await page
    .locator('[data-testid="inbox-items-list"] article')
    .evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-inbox-priority'))));
  assert.deepEqual(
    renderedTiers,
    [1, 2, 3, 4, 5, 6, 7, 7, 7, 7, 7, 7, 7],
    'existing Inbox tiers (1..6) must stay strictly ahead of knowledge reviews (7)',
  );
  assert.equal((await page.getByTestId('inbox-count-knowledge-reviews').innerText()).trim(), '7');
  assert.equal(await page.locator('[data-testid="inbox-filter-tabs"] [role="tab"]').count(), 6);
  await page.getByTestId('inbox-more-knowledge-reviews-banner').waitFor({ state: 'visible' });

  await page.getByTestId('inbox-tab-all').focus();
  await page.keyboard.press('End');
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    'inbox-tab-knowledge-reviews',
    'End key must land on inbox-tab-knowledge-reviews when rollout is ON',
  );
  assert.equal(
    await page.getByTestId('inbox-tab-knowledge-reviews').getAttribute('aria-selected'),
    'true',
  );
  assert.equal(await page.locator('[data-testid="inbox-items-list"] article').count(), 7);
  await page.getByTestId('inbox-tab-all').click();

  // C2. knowledgeReviewsUnavailable: true (both WITH other items AND with ZERO items)
  backend.state.inboxMode = 'unavailable_with_items';
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-knowledge-reviews-unavailable-banner').waitFor({ state: 'visible' });
  assert.equal((await page.getByTestId('inbox-count-knowledge-reviews').innerText()).trim(), '—');
  assert.equal(await page.getByTestId('inbox-empty-state').count(), 0);

  backend.state.inboxMode = 'unavailable_empty';
  await page.getByTestId('inbox-refresh-btn').click();
  await waitUntil(async () => (await page.getByTestId('inbox-count-all').innerText()).trim() === '0');
  await page.getByTestId('inbox-knowledge-reviews-unavailable-banner').waitFor({ state: 'visible' });
  assert.equal((await page.getByTestId('inbox-count-knowledge-reviews').innerText()).trim(), '—');
  assert.equal(
    await page.getByTestId('inbox-empty-state').count(),
    0,
    'knowledgeReviewsUnavailable: true with 0 items must NEVER show false All clear empty state',
  );

  // Restore populated inbox
  backend.state.inboxMode = 'normal';
  await page.getByTestId('inbox-refresh-btn').click();
  await page.getByTestId('inbox-item-knowledge-review-prp_inbox_approve').waitFor({ state: 'visible' });

  // C3. Ownership-bound detail inspection + Geometry checks (EN & ZH, Light & Dark, 1440x900 & 1024x768)
  await page.getByTestId('inbox-open-knowledge-review-prp_inbox_approve').click();
  await page.getByTestId('kr-detail-old-knowledge-prp_inbox_approve').waitFor({ state: 'visible' });
  assert.ok(
    backend.state.requests.some(
      (r) =>
        r.method === 'GET' &&
        r.pathname === '/api/projects/prj_alpha/knowledge-review/proposals/prp_inbox_approve',
    ),
  );

  const oldKnowledgeText = await page.getByTestId('kr-detail-old-knowledge-prp_inbox_approve').innerText();
  assert.match(oldKnowledgeText, /Monotonicity baseline lemma/);
  assert.match(oldKnowledgeText, /Approved baseline body for prp_inbox_approve \(v2\)/);
  assert.match(oldKnowledgeText, /v2/);

  const sourceSpecText = await page.getByTestId('kr-detail-source-spec-prp_inbox_approve').innerText();
  assert.match(sourceSpecText, /v1/);
  assert.match(sourceSpecText, /Original source requirement v1 spec for req_mono/);

  const targetSpecText = await page.getByTestId('kr-detail-target-spec-prp_inbox_approve').innerText();
  assert.match(targetSpecText, /v3/);
  assert.match(targetSpecText, /Updated target requirement v3 spec for req_mono/);

  const citationsText = await page.getByTestId('kr-detail-citations-prp_inbox_approve').innerText();
  assert.match(citationsText, /knw_mono/);
  assert.match(citationsText, /req_mono/);
  assert.match(citationsText, /v1 → v3/);
  assert.match(citationsText, /swp_1/);

  // Desktop Geometry checks on Inbox with detail panel expanded (EN & ZH, Light & Dark, 1440x900 & 1024x768)
  await assertDesktopGeometry(page, 'Inbox Detail EN Light 1440x900', '[data-testid="kr-detail-panel-prp_inbox_approve"]');
  await assertDesktopGeometry(page, 'Inbox Page EN Light 1440x900');

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByTestId('inbox-theme-toggle').click();
  await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')));
  await assertDesktopGeometry(page, 'Inbox Detail EN Dark 1024x768', '[data-testid="kr-detail-panel-prp_inbox_approve"]');
  await assertDesktopGeometry(page, 'Inbox Page EN Dark 1024x768');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('inbox-language-toggle').click();
  await page.getByTestId('kr-approve-btn-prp_inbox_approve').getByText('批准更新后的知识').waitFor();
  await assertDesktopGeometry(page, 'Inbox Detail ZH Dark 1440x900', '[data-testid="kr-detail-panel-prp_inbox_approve"]');
  await assertDesktopGeometry(page, 'Inbox Page ZH Dark 1440x900');

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByTestId('inbox-theme-toggle').click();
  await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')));
  await assertDesktopGeometry(page, 'Inbox Detail ZH Light 1024x768', '[data-testid="kr-detail-panel-prp_inbox_approve"]');
  await assertDesktopGeometry(page, 'Inbox Page ZH Light 1024x768');

  // Restore EN Light 1440x900
  await page.getByTestId('inbox-language-toggle').click();
  await page.getByTestId('kr-approve-btn-prp_inbox_approve').getByText('Approve updated knowledge').waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });

  // C4. Client-side validation + Editable Approval
  const approvePostsBefore = backend.state.approvePayloads.length;
  await page.getByTestId('kr-approve-title-prp_inbox_approve').fill('   ');
  await page.getByTestId('kr-approve-btn-prp_inbox_approve').click();
  await page.getByTestId('kr-approve-validation-error-prp_inbox_approve').waitFor({ state: 'visible' });
  assert.equal(backend.state.approvePayloads.length, approvePostsBefore, 'empty title must be blocked client-side');

  await page.getByTestId('kr-approve-title-prp_inbox_approve').fill('知'.repeat(161));
  await page.getByTestId('kr-approve-btn-prp_inbox_approve').click();
  await page.getByTestId('kr-approve-validation-error-prp_inbox_approve').waitFor({ state: 'visible' });
  assert.equal(backend.state.approvePayloads.length, approvePostsBefore, 'over-480B CJK title must be blocked client-side');

  await page.getByTestId('kr-approve-title-prp_inbox_approve').fill('  Confirmed Monotonicity Lemma v3  ');
  await page.getByTestId('kr-approve-body-prp_inbox_approve').fill('   ');
  await page.getByTestId('kr-approve-btn-prp_inbox_approve').click();
  await page.getByTestId('kr-approve-validation-error-prp_inbox_approve').waitFor({ state: 'visible' });
  assert.equal(backend.state.approvePayloads.length, approvePostsBefore, 'empty body must be blocked client-side');

  await page.getByTestId('kr-approve-body-prp_inbox_approve').fill('b'.repeat(32769));
  await page.getByTestId('kr-approve-btn-prp_inbox_approve').click();
  await page.getByTestId('kr-approve-validation-error-prp_inbox_approve').waitFor({ state: 'visible' });
  assert.equal(backend.state.approvePayloads.length, approvePostsBefore, 'over-32768B body must be blocked client-side');

  await page.getByTestId('kr-approve-body-prp_inbox_approve').fill('  Updated knowledge aligned with v3 spec.  ');
  await page.getByTestId('kr-approve-btn-prp_inbox_approve').click();

  await page.getByTestId('inbox-kr-decision-notice').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('inbox-kr-decision-notice').getAttribute('data-decision-state'),
    'approved',
  );
  assert.match(await page.getByTestId('inbox-kr-decision-notice').innerText(), /v3/);
  const approvePayload = backend.state.approvePayloads.at(-1);
  assert.equal(approvePayload.proposalId, 'prp_inbox_approve');
  assert.deepEqual(Object.keys(approvePayload.body).sort(), ['body', 'title']);
  assert.deepEqual(approvePayload.body, {
    title: 'Confirmed Monotonicity Lemma v3',
    body: 'Updated knowledge aligned with v3 spec.',
  });
  await waitUntil(
    async () => (await page.getByTestId('inbox-item-knowledge-review-prp_inbox_approve').count()) === 0,
    'approved proposal must leave pending Inbox list after refresh',
  );

  // C5. Explicit Reject
  await page.getByTestId('inbox-open-knowledge-review-prp_inbox_reject').click();
  await page.getByTestId('kr-detail-old-knowledge-prp_inbox_reject').waitFor({ state: 'visible' });
  await page.getByTestId('kr-reject-btn-prp_inbox_reject').click();
  await waitUntil(
    async () =>
      (await page.getByTestId('inbox-kr-decision-notice').getAttribute('data-decision-state')) ===
      'rejected',
  );
  assert.deepEqual(backend.state.rejectPayloads.at(-1).body, {});
  await waitUntil(
    async () => (await page.getByTestId('inbox-item-knowledge-review-prp_inbox_reject').count()) === 0,
    'rejected proposal must leave pending Inbox list after refresh',
  );

  // C6. Honest Error Matrix in Inbox
  // C6a. 409 KNOWLEDGE_REVIEW_STALE: preserves dirty draft, disables Approve, allows Reject
  await page.getByTestId('inbox-open-knowledge-review-prp_inbox_stale').click();
  await page.getByTestId('kr-approve-title-prp_inbox_stale').waitFor({ state: 'visible' });
  await page.getByTestId('kr-approve-title-prp_inbox_stale').fill('Dirty Stale Draft Title');
  await page.getByTestId('kr-approve-body-prp_inbox_stale').fill('Dirty Stale Draft Body');
  allowedConsoleStatuses = new Set([409]);
  await page.getByTestId('kr-approve-btn-prp_inbox_stale').click();

  await page.getByTestId('kr-decision-error-prp_inbox_stale').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('kr-decision-error-prp_inbox_stale').getAttribute('data-decision-error-kind'),
    'stale',
  );
  assert.equal(await page.getByTestId('kr-approve-title-prp_inbox_stale').inputValue(), 'Dirty Stale Draft Title');
  assert.equal(await page.getByTestId('kr-approve-body-prp_inbox_stale').inputValue(), 'Dirty Stale Draft Body');
  assert.equal(await page.getByTestId('kr-approve-btn-prp_inbox_stale').isDisabled(), true);
  assert.equal(await page.getByTestId('kr-draft-reset-prp_inbox_stale').isDisabled(), true);
  assert.equal(await page.getByTestId('kr-reject-btn-prp_inbox_stale').isDisabled(), false);
  allowedConsoleStatuses = new Set();

  await page.getByTestId('kr-reject-btn-prp_inbox_stale').click();
  await waitUntil(
    async () => (await page.getByTestId('inbox-item-knowledge-review-prp_inbox_stale').count()) === 0,
    'explicit Reject of stale proposal must succeed and leave Inbox',
  );

  // C6b. 409 KNOWLEDGE_REVIEW_DECIDED: alert + refetches authoritative decided details + locks mutations
  await page.getByTestId('inbox-open-knowledge-review-prp_inbox_decided').click();
  await page.getByTestId('kr-approve-btn-prp_inbox_decided').waitFor({ state: 'visible' });
  allowedConsoleStatuses = new Set([409]);
  await page.getByTestId('kr-approve-btn-prp_inbox_decided').click();

  await page.getByTestId('kr-decision-error-prp_inbox_decided').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('kr-decision-error-prp_inbox_decided').getAttribute('data-decision-error-kind'),
    'decided',
  );
  await page.getByTestId('kr-detail-decided-state-prp_inbox_decided').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('kr-detail-decided-state-prp_inbox_decided').innerText(), /v5/);
  assert.equal(await page.getByTestId('kr-approve-btn-prp_inbox_decided').isDisabled(), true);
  assert.equal(await page.getByTestId('kr-reject-btn-prp_inbox_decided').isDisabled(), true);
  allowedConsoleStatuses = new Set();

  // C6c. 409 PROJECT_ARCHIVED: archived notice + locks mutations
  await page.getByTestId('inbox-open-knowledge-review-prp_inbox_archived').click();
  await page.getByTestId('kr-approve-btn-prp_inbox_archived').waitFor({ state: 'visible' });
  allowedConsoleStatuses = new Set([409]);
  await page.getByTestId('kr-approve-btn-prp_inbox_archived').click();

  await page.getByTestId('kr-decision-error-prp_inbox_archived').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('kr-decision-error-prp_inbox_archived').getAttribute('data-decision-error-kind'),
    'archived',
  );
  assert.equal(await page.getByTestId('kr-approve-btn-prp_inbox_archived').isDisabled(), true);
  assert.equal(await page.getByTestId('kr-reject-btn-prp_inbox_archived').isDisabled(), true);
  allowedConsoleStatuses = new Set();

  // Reloading details on an archived proposal must keep archived notice and NEVER falsely render stale/rejectable banner
  await page.getByTestId('kr-detail-reload-prp_inbox_archived').click();
  await page.getByTestId('kr-detail-archived-state-prp_inbox_archived').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('kr-detail-stale-state-prp_inbox_archived').count(), 0);
  assert.equal(await page.getByTestId('kr-approve-btn-prp_inbox_archived').isDisabled(), true);
  assert.equal(await page.getByTestId('kr-reject-btn-prp_inbox_archived').isDisabled(), true);

  // C6d. Transport 503 on Approve -> uncertain-outcome banner preserves exact submitted payload + Retry succeeds
  await page.getByTestId('inbox-open-knowledge-review-prp_inbox_uncertain').click();
  await page.getByTestId('kr-approve-title-prp_inbox_uncertain').waitFor({ state: 'visible' });
  await page.getByTestId('kr-approve-title-prp_inbox_uncertain').fill('Exact Captured Title');
  await page.getByTestId('kr-approve-body-prp_inbox_uncertain').fill('Exact Captured Body');
  allowedConsoleStatuses = new Set([503]);
  await page.getByTestId('kr-approve-btn-prp_inbox_uncertain').click();

  await page.getByTestId('kr-decision-uncertain-prp_inbox_uncertain').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('kr-approve-btn-prp_inbox_uncertain').isDisabled(),
    true,
    'main Approve button must stay disabled while uncertain decision recovery is active',
  );
  assert.equal(
    await page.getByTestId('kr-reject-btn-prp_inbox_uncertain').isDisabled(),
    true,
    'main Reject button must stay disabled while uncertain decision recovery is active',
  );
  allowedConsoleStatuses = new Set();

  // Edit draft after uncertain failure -> diverged notice appears; malformed 200 retry shows invalid-response copy, then next retry replays EXACT captured payload!
  await page.getByTestId('kr-approve-title-prp_inbox_uncertain').fill('Diverged Draft After 503');
  await page.getByTestId('kr-decision-uncertain-diverged-prp_inbox_uncertain').waitFor({ state: 'visible' });
  backend.state.uncertainApproveMalformedOnce = true;
  await page.getByTestId('kr-decision-retry-prp_inbox_uncertain').click();
  await page
    .getByTestId('kr-decision-uncertain-prp_inbox_uncertain')
    .getByText('Unexpected response from ProofBuddy Hub', { exact: false })
    .waitFor();
  await page.getByTestId('kr-decision-retry-prp_inbox_uncertain').click();

  await waitUntil(
    async () => (await page.getByTestId('inbox-item-knowledge-review-prp_inbox_uncertain').count()) === 0,
    'uncertain approval retry must succeed idempotently',
  );
  const retriedApprove = backend.state.approvePayloads.at(-1);
  assert.equal(retriedApprove.proposalId, 'prp_inbox_uncertain');
  assert.deepEqual(retriedApprove.body, {
    title: 'Exact Captured Title',
    body: 'Exact Captured Body',
  });
  assert.match(await page.getByTestId('inbox-kr-decision-notice').innerText(), /v4/);

  // C6e. Malformed 200 / ownership mismatch (projectId mismatch) -> honest error, ZERO foreign render
  await page.getByTestId('inbox-open-knowledge-review-prp_inbox_malformed').click();
  await page.getByTestId('kr-detail-error-prp_inbox_malformed').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('kr-detail-old-knowledge-prp_inbox_malformed').count(), 0);
  const pageTextAfterMalformed = await page.locator('body').innerText();
  assert.equal(
    pageTextAfterMalformed.includes('SECRET FOREIGN BODY NEVER RENDER'),
    false,
    'foreign ownership mismatch body must NEVER be rendered',
  );

  // =========================================================================
  // SCENARIO D — Cross-Account Isolation (Account A -> Account B)
  // =========================================================================
  backend.state.inboxMode = 'cross_account';
  backend.state.settingsCrossAccountMode = true;

  // Account A opens Inbox review detail + edits draft + holds a slow reload request
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-open-knowledge-review-prp_shared').click();
  await page.getByTestId('kr-approve-title-prp_shared').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('kr-approve-title-prp_shared').inputValue(),
    'Account A Secret Knowledge',
  );
  await page.getByTestId('kr-approve-title-prp_shared').fill('Account A Unsaved Draft Title');

  const acctAInboxEntered = createDeferred();
  const acctAInboxGate = createDeferred();
  backend.state.holdAccountAInboxDetail = {
    entered: acctAInboxEntered,
    gate: acctAInboxGate,
  };
  await page.getByTestId('kr-detail-reload-prp_shared').click();
  await acctAInboxEntered.promise;

  // Account A also opens Settings -> Automation, edits policy draft, and starts a slow policy refresh
  await page.getByTestId('inbox-nav-orchestration').click();
  await openSettingsAutomation(page, 'en');
  const krSettingsA = page.getByTestId('scheduled-knowledge-review-settings');
  await krSettingsA.getByTestId('kr-policy-revision').getByText('rev 3', { exact: true }).waitFor();
  await krSettingsA.getByTestId('kr-policy-interval-seconds').fill('222222');

  const acctASettingsEntered = createDeferred();
  const acctASettingsGate = createDeferred();
  backend.state.holdAccountASettingsPolicy = {
    entered: acctASettingsEntered,
    gate: acctASettingsGate,
    responseBody: { enabled: true, revision: 88, intervalSeconds: 1111111, nextAt: 1767000000 },
  };
  await krSettingsA.getByTestId('kr-refresh-btn').click();
  await acctASettingsEntered.promise;

  // Logout Account A and sign in as Account B
  await page.getByRole('button', { name: 'Logout', exact: true }).click();
  await page.locator('#username').waitFor({ state: 'visible' });
  await page.locator('#username').fill('owner-b');
  await page.locator('#password').fill('account-b-pass');
  await page.getByRole('button', { name: 'Connect to Workspace', exact: true }).click();

  // Verify Account B Settings -> Automation has ZERO Account A draft/policy leak
  await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
  await openSettingsAutomation(page, 'en');
  const krSettingsB = page.getByTestId('scheduled-knowledge-review-settings');
  await krSettingsB.getByTestId('kr-policy-revision').getByText('rev 1', { exact: true }).waitFor();
  assert.equal(await krSettingsB.getByTestId('kr-policy-interval-seconds').inputValue(), '604800');

  // Resolve Account A's delayed Settings response -> Account B must remain untouched
  acctASettingsGate.resolve();
  await page.waitForTimeout(200);
  assert.equal((await krSettingsB.getByTestId('kr-policy-revision').innerText()).trim(), 'rev 1');
  assert.equal(await krSettingsB.getByTestId('kr-policy-interval-seconds').inputValue(), '604800');

  // Verify Account B Action Inbox has ZERO Account A expanded state/draft/detail leak
  await page.goto(`${baseURL}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('inbox-item-knowledge-review-prp_shared').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('kr-detail-panel-prp_shared').count(),
    0,
    'Account A expanded state must NOT persist into Account B',
  );

  await page.getByTestId('inbox-open-knowledge-review-prp_shared').click();
  await page.getByTestId('kr-approve-title-prp_shared').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('kr-approve-title-prp_shared').inputValue(),
    'Account B Clean Knowledge',
    'Account A draft must NOT leak into Account B',
  );

  // Resolve Account A's delayed Inbox detail response -> Account B must remain completely clean
  acctAInboxGate.resolve();
  await page.waitForTimeout(200);
  assert.equal(
    await page.getByTestId('kr-approve-title-prp_shared').inputValue(),
    'Account B Clean Knowledge',
  );
  const bodyTextB = await page.locator('body').innerText();
  assert.equal(bodyTextB.includes('Account A Secret Knowledge'), false);
  assert.equal(bodyTextB.includes('Account A Secret Body Content'), false);
  assert.equal(bodyTextB.includes('Account A Unsaved Draft Title'), false);

  assert.deepEqual(unexpectedExternalUrls, [], `Unexpected external URLs requested: ${unexpectedExternalUrls.join(', ')}`);
  assert.deepEqual(pageErrors, [], `Unexpected pageerror events: ${pageErrors.join(' | ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console.error events: ${consoleErrors.join(' | ')}`);

  console.log('Scheduled knowledge review browser checks passed (Scenarios A–D across EN/ZH, Light/Dark, 1440x900 & 1024x768).');
} finally {
  if (browser) await browser.close().catch(() => {});
  if (staticServer) await staticServer.stop().catch(() => {});
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
}
