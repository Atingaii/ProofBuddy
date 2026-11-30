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

// FIXTURE SUITE — Comprehensive PB-11 KRV-025.2 Delivery Knowledge Candidates desktop browser verification:
// - Builds Vite production bundle into an isolated /tmp/.../dist (NEVER touches internal/web/static/)
//   or serves TEST_STATIC_DIR if explicitly provided.
// - Verifies:
//   1. Desktop layout 1440x900 & 1024x768 (sidebar + Requirement/Task inspectors), EN/ZH, Light/Dark,
//      zero horizontal overflow, zero clipped controls, Strict Honesty (zero "Agent"/"Agents", exact
//      top-level nav rail, zero Dreaming/auto-approve controls).
//   2. Ownership state UI, proposal-vs-approved knowledge distinction, immutable citations, factual
//      template seeding, client validation (required & >480B UTF-8), template reset, exact Approve
//      ({ title, body }) & Reject ("{}") wire payloads.
//   3. Immutable source citations & navigation (task + highlighted delivery, requirement history,
//      orchestration run SPA navigation without full reload + navigate back).
//   4. Rerender safety & draft preservation (dirty vs pristine across EN/ZH & Light/Dark, zero GETs).
//   5. Stale & conflict refresh (pre-loaded stale reject, runtime 409 KNOWLEDGE_CANDIDATE_STALE with
//      read-only preserved draft, 409 KNOWLEDGE_CANDIDATE_DECIDED, 409 PROJECT_ARCHIVED).
//   6. Idempotent retry across 503 + page reload for Approve (captured payload replay even after
//      editor modification) and Reject, with sessionStorage persistence and cleanup.
//   7. Pagination (beforeId / nextBeforeId), silent refresh pagination preservation, and status
//      filter pills (all / pending_current / pending_stale / approved / rejected) + counts.
//   8. Response cancellation / generation guards on rapid Project A -> Project B switches (initial
//      GET and slow Load more beforeId GET).
//   9. Archived project read-only mode (all states + citations + pagination readable, zero mutations)
//      and older-Hub plain-text 404 feature-unavailable vs current-Hub JSON 404 NOT_FOUND.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';
const PENDING_STORAGE_KEY = 'codexBridge.projectKnowledgeCandidatePending.v1:usr_qa';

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
    assert.ok(
      allowed.has(key),
      `${contextLabel}: unexpected JSON key "${key}" (Go DisallowUnknownFields)`,
    );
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

async function assertKnowledgeCandidatesInteractiveNotClipped(page, label) {
  const issues = await page.evaluate(() => {
    const section = document.querySelector('[data-testid="work-knowledge-candidates-section"]');
    if (!section) return [{ reason: 'missing work-knowledge-candidates-section' }];
    const secRect = section.getBoundingClientRect();
    const problems = [];
    const controls = Array.from(section.querySelectorAll('button, a, input, textarea'));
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

async function auditStrictHonesty(page, label) {
  const result = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="work-workspace"]') || document.body;
    const interactive = Array.from(
      root.querySelectorAll('button, a, [role="button"], [role="menuitem"], input[type="checkbox"]'),
    );
    const forbiddenPatterns = [
      {
        label: 'git-worktree',
        re: /\b(worktree|checkout branch|create branch|switch branch|git push|git merge|工作树|切换分支)\b/i,
      },
      {
        label: 'cross-machine',
        re: /\b(sync machine|cross-machine|migrate machine|跨机器|同步到其他机器)\b/i,
      },
      {
        label: 'unarchive',
        re: /\b(unarchive|restore project|取消归档|恢复项目)\b/i,
      },
      {
        label: 'delete-project-or-task',
        re: /\b(delete project|delete task|edit task|删除项目|删除任务|编辑任务)\b/i,
      },
      {
        label: 'dreaming-or-auto-approve',
        re: /\b(dream|dreaming|auto[- ]?approve|auto[- ]?promote|自动批准|自动写入知识|做梦)\b/i,
      },
    ];
    const violations = [];
    for (const el of interactive) {
      const text = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.trim();
      if (!text) continue;
      for (const { label: patternLabel, re } of forbiddenPatterns) {
        if (re.test(text)) {
          violations.push({ label: patternLabel, text });
        }
      }
    }
    const workspaceText = (root.innerText || '').trim();
    const leakedAgentWord = /\bAgents?\b/.test(workspaceText);
    const kcSection = document.querySelector('[data-testid="work-knowledge-candidates-section"]');
    const kcText = (kcSection?.innerText || '').trim();
    const leakedDreamingText = /\b(dreaming|auto[- ]?approve)\b/i.test(kcText);

    const navButtons = Array.from(document.querySelectorAll('.work-surface-switcher button')).map(
      (btn) => btn.getAttribute('data-testid') || '',
    );
    return { violations, leakedAgentWord, leakedDreamingText, navButtons };
  });

  assert.deepEqual(
    result.violations,
    [],
    `${label}: strict honesty violations found: ${JSON.stringify(result.violations)}`,
  );
  assert.equal(
    result.leakedAgentWord,
    false,
    `${label}: Work UI must use "Machine / 机器" terminology, never "Agent"/"Agents"`,
  );
  assert.equal(
    result.leakedDreamingText,
    false,
    `${label}: Knowledge Candidates panel must never expose Dreaming or auto-approve copy`,
  );
  if (result.navButtons.length > 0) {
    assert.deepEqual(
      result.navButtons,
      [
        'work-surface-assistant',
        'work-surface-chat',
        'work-surface-orchestration',
        'work-surface-work',
        'work-nav-inbox',
      ],
      `${label}: must NOT add any new top-level navigation item`,
    );
  }
}

async function safeFulfill(route, response) {
  try {
    await route.fulfill(response);
  } catch {
    // Request may already have been aborted by AbortController on navigation/switch.
  }
}

function createFixtureBackend() {
  const now = 1764600000;
  let seq = 100;

  const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const agentMain = {
    id: 'agt_v2',
    name: 'Proof Workstation',
    machineId: 'machine-v2',
    hostname: 'workstation.local',
    online: true,
    workingDirs: [
      '/workspace/proof-alpha',
      '/workspace/proof-slow',
      '/workspace/proof-fast',
      '/workspace/proof-archive',
      '/workspace/proof-legacy',
    ],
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
      name: 'Formal Proof Knowledge',
      description: 'Active project exercising delivery knowledge candidates.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 3600,
    },
    {
      id: 'prj_archive_conflict',
      name: 'Archive Conflict Project',
      description: 'Active project that becomes archived mid-decision to test 409 PROJECT_ARCHIVED.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 3800,
    },
    {
      id: 'prj_slow_a',
      name: 'Slow Candidates Project A',
      description: 'Used to verify stale GET /knowledge-candidates responses never leak into Project B.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-slow',
      createdAt: now - 4000,
    },
    {
      id: 'prj_fast_b',
      name: 'Fast Candidates Project B',
      description: 'Fast target project for generation-guard verification.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-fast',
      createdAt: now - 4200,
    },
    {
      id: 'prj_archived',
      name: 'Archived Proof Project',
      description: 'Read-only archived project with historical knowledge candidates.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-archive',
      createdAt: now - 5000,
      archivedAt: now - 1200,
    },
    {
      id: 'prj_legacy_hub',
      name: 'Legacy Hub Project',
      description: 'Simulates an older Hub returning plain-text 404 on /knowledge-candidates.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-legacy',
      createdAt: now - 6000,
    },
    {
      id: 'prj_404_domain',
      name: 'Domain 404 Project',
      description: 'Simulates a current Hub returning JSON 404 NOT_FOUND on /knowledge-candidates.',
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
          currentVersion: 2,
          createdAt: now - 3000,
        },
        {
          id: 'req_2',
          projectId: 'prj_main',
          title: 'Ledger Digest Specification',
          currentVersion: 1,
          createdAt: now - 2800,
        },
      ],
    ],
    [
      'prj_archive_conflict',
      [
        {
          id: 'req_ac_1',
          projectId: 'prj_archive_conflict',
          title: 'Pre-Archive Spec',
          currentVersion: 1,
          createdAt: now - 3500,
        },
      ],
    ],
    ['prj_slow_a', []],
    ['prj_fast_b', []],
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
          version: 2,
          specification: 'Tightened safety invariant requiring full witness verification under CI.',
          reason: 'Added witness digest constraint',
          affectedTaskIds: ['ptk_1'],
          createdAt: now - 2000,
        },
        {
          requirementId: 'req_1',
          version: 1,
          specification: 'Initial bounded safety invariant specification.',
          reason: '',
          affectedTaskIds: [],
          createdAt: now - 3000,
        },
      ],
    ],
    [
      'req_2',
      [
        {
          requirementId: 'req_2',
          version: 1,
          specification: 'Verify SHA-256 ledger digest monotonicity across commits.',
          reason: '',
          affectedTaskIds: [],
          createdAt: now - 2800,
        },
      ],
    ],
    [
      'req_ac_1',
      [
        {
          requirementId: 'req_ac_1',
          version: 1,
          specification: 'Spec before archive conflict.',
          reason: '',
          affectedTaskIds: [],
          createdAt: now - 3500,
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
          requirementVersion: 2,
          title: 'Verify Invariant Lemmas',
          goal: 'Check every invariant lemma and run verification tests.',
          status: 'accepted',
          createdAt: now - 2500,
          updatedAt: now - 1000,
        },
        {
          id: 'ptk_solo',
          projectId: 'prj_main',
          title: 'Nightly Dependency Hygiene',
          goal: 'Audit dependency checksums and workspace cleanliness.',
          status: 'accepted',
          createdAt: now - 2400,
          updatedAt: now - 1100,
        },
        {
          id: 'ptk_2',
          projectId: 'prj_main',
          requirementId: 'req_2',
          requirementVersion: 1,
          title: 'Verify Ledger Digest Checksums',
          goal: 'Confirm digest monotonicity in integration tests.',
          status: 'accepted',
          createdAt: now - 2300,
          updatedAt: now - 1200,
        },
      ],
    ],
    [
      'prj_archive_conflict',
      [
        {
          id: 'ptk_ac_1',
          projectId: 'prj_archive_conflict',
          requirementId: 'req_ac_1',
          requirementVersion: 1,
          title: 'Archive Conflict Task',
          goal: 'Task used to test 409 PROJECT_ARCHIVED recovery.',
          status: 'accepted',
          createdAt: now - 3400,
          updatedAt: now - 3200,
        },
      ],
    ],
    [
      'prj_slow_a',
      [
        {
          id: 'ptk_slow_a',
          projectId: 'prj_slow_a',
          title: 'Slow Project Task A',
          goal: 'Belongs only to Slow Project A.',
          status: 'accepted',
          createdAt: now - 3900,
          updatedAt: now - 3800,
        },
      ],
    ],
    [
      'prj_fast_b',
      [
        {
          id: 'ptk_fast_b',
          projectId: 'prj_fast_b',
          title: 'Fast Project Task B',
          goal: 'Belongs only to Fast Project B.',
          status: 'accepted',
          createdAt: now - 4100,
          updatedAt: now - 4000,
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
          goal: 'Tasks remain usable even without knowledge-candidate endpoints.',
          status: 'ready',
          createdAt: now - 5700,
          updatedAt: now - 5700,
        },
      ],
    ],
    ['prj_404_domain', []],
  ]);

  const SHA_APPROVE_1 = 'a1b2c3d4e5f6789012345678901234567890abcd';
  const DIGEST_APPROVE_1 = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f';

  const deliveriesByTask = new Map([
    [
      'ptk_1',
      [
        {
          id: 'dlv_approve_1',
          taskId: 'ptk_1',
          runId: 'run_kc_1',
          promptSeq: 3,
          requirementVersion: 2,
          evidenceSeq: 35,
          gitHead: SHA_APPROVE_1,
          sourceDigest: DIGEST_APPROVE_1,
          commands: [{ eventSeq: 34, command: 'go test ./internal/hub -count=1', exitCode: 0 }],
          createdAt: now - 520,
          acceptedAt: now - 500,
        },
        {
          id: 'dlv_stale_preloaded',
          taskId: 'ptk_1',
          runId: 'run_kc_1',
          promptSeq: 1,
          requirementVersion: 1,
          evidenceSeq: 9,
          gitHead: '1111111111111111111111111111111111111111',
          sourceDigest: '1'.repeat(64),
          commands: [{ eventSeq: 8, command: 'go test ./internal/store', exitCode: 0 }],
          createdAt: now - 1520,
          acceptedAt: now - 1500,
        },
      ],
    ],
    [
      'ptk_solo',
      [
        {
          id: 'dlv_reject_1',
          taskId: 'ptk_solo',
          runId: 'run_kc_solo',
          promptSeq: 2,
          requirementVersion: 0,
          evidenceSeq: 18,
          gitHead: 'b2c3d4e5f6789012345678901234567890abcde1',
          sourceDigest: '2'.repeat(64),
          commands: [{ eventSeq: 17, command: 'npm test', exitCode: 0 }],
          createdAt: now - 620,
          acceptedAt: now - 600,
        },
      ],
    ],
  ]);

  const candidatesByProject = new Map([
    [
      'prj_main',
      [
        // Page 1 (11 items covering all 4 buckets + dedicated scenario items)
        {
          deliveryId: 'dlv_approve_1',
          taskId: 'ptk_1',
          taskTitle: 'Verify Invariant Lemmas',
          runId: 'run_kc_1',
          promptSeq: 3,
          requirementId: 'req_1',
          requirementVersion: 2,
          gitHead: SHA_APPROVE_1,
          evidenceSeq: 35,
          sourceDigest: DIGEST_APPROVE_1,
          acceptedAt: now - 500,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_reject_1',
          taskId: 'ptk_solo',
          taskTitle: 'Nightly Dependency Hygiene',
          runId: 'run_kc_solo',
          promptSeq: 2,
          requirementVersion: 0,
          gitHead: 'b2c3d4e5f6789012345678901234567890abcde1',
          evidenceSeq: 18,
          sourceDigest: '2'.repeat(64),
          acceptedAt: now - 600,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_rerender_dirty',
          taskId: 'ptk_1',
          taskTitle: 'Verify Invariant Lemmas',
          runId: 'run_kc_1',
          promptSeq: 4,
          requirementId: 'req_1',
          requirementVersion: 2,
          gitHead: 'c3d4e5f6789012345678901234567890abcdef02',
          evidenceSeq: 40,
          sourceDigest: '3'.repeat(64),
          acceptedAt: now - 650,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_rerender_pristine',
          taskId: 'ptk_2',
          taskTitle: 'Verify Ledger Digest Checksums',
          runId: 'run_kc_2',
          promptSeq: 1,
          requirementId: 'req_2',
          requirementVersion: 1,
          gitHead: 'd4e5f6789012345678901234567890abcdef0103',
          evidenceSeq: 12,
          sourceDigest: '4'.repeat(64),
          acceptedAt: now - 700,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_stale_preloaded',
          taskId: 'ptk_1',
          taskTitle: 'Verify Invariant Lemmas',
          runId: 'run_kc_1',
          promptSeq: 1,
          requirementId: 'req_1',
          requirementVersion: 1,
          gitHead: '1111111111111111111111111111111111111111',
          evidenceSeq: 9,
          sourceDigest: '1'.repeat(64),
          acceptedAt: now - 1500,
          current: false,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_stale_runtime',
          taskId: 'ptk_1',
          taskTitle: 'Verify Invariant Lemmas',
          runId: 'run_kc_1',
          promptSeq: 5,
          requirementId: 'req_1',
          requirementVersion: 2,
          gitHead: 'e5f6789012345678901234567890abcdef012304',
          evidenceSeq: 44,
          sourceDigest: '5'.repeat(64),
          acceptedAt: now - 750,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_decided_runtime',
          taskId: 'ptk_2',
          taskTitle: 'Verify Ledger Digest Checksums',
          runId: 'run_kc_2',
          promptSeq: 2,
          requirementId: 'req_2',
          requirementVersion: 1,
          gitHead: 'f6789012345678901234567890abcdef01234505',
          evidenceSeq: 22,
          sourceDigest: '6'.repeat(64),
          acceptedAt: now - 800,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_retry_approve',
          taskId: 'ptk_1',
          taskTitle: 'Verify Invariant Lemmas',
          runId: 'run_kc_1',
          promptSeq: 6,
          requirementId: 'req_1',
          requirementVersion: 2,
          gitHead: '0123456789abcdef0123456789abcdef01234506',
          evidenceSeq: 51,
          sourceDigest: '7'.repeat(64),
          acceptedAt: now - 850,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_retry_reject',
          taskId: 'ptk_2',
          taskTitle: 'Verify Ledger Digest Checksums',
          runId: 'run_kc_2',
          promptSeq: 3,
          requirementId: 'req_2',
          requirementVersion: 1,
          gitHead: '123456789abcdef0123456789abcdef012345607',
          evidenceSeq: 28,
          sourceDigest: '8'.repeat(64),
          acceptedAt: now - 900,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_approved_preloaded',
          taskId: 'ptk_1',
          taskTitle: 'Verify Invariant Lemmas',
          runId: 'run_kc_1',
          promptSeq: 2,
          requirementId: 'req_1',
          requirementVersion: 2,
          gitHead: '23456789abcdef0123456789abcdef0123456708',
          evidenceSeq: 15,
          sourceDigest: '9'.repeat(64),
          acceptedAt: now - 950,
          current: true,
          state: 'approved',
          entryId: 'know_seed_100',
          decidedAt: now - 920,
        },
        {
          deliveryId: 'dlv_rejected_preloaded',
          taskId: 'ptk_1',
          taskTitle: 'Verify Invariant Lemmas',
          runId: 'run_kc_1',
          promptSeq: 1,
          requirementId: 'req_1',
          requirementVersion: 1,
          gitHead: '3456789abcdef0123456789abcdef01234567809',
          evidenceSeq: 7,
          sourceDigest: 'a'.repeat(64),
          acceptedAt: now - 1600,
          current: false,
          state: 'rejected',
          decidedAt: now - 1550,
        },
        // Page 2 items (served when beforeId === 'dlv_rejected_preloaded')
        {
          deliveryId: 'dlv_page2_approved',
          taskId: 'ptk_2',
          taskTitle: 'Verify Ledger Digest Checksums',
          runId: 'run_kc_2',
          promptSeq: 1,
          requirementId: 'req_2',
          requirementVersion: 1,
          gitHead: '456789abcdef0123456789abcdef012345678910',
          evidenceSeq: 6,
          sourceDigest: 'b'.repeat(64),
          acceptedAt: now - 2000,
          current: true,
          state: 'approved',
          entryId: 'know_page2_1',
          decidedAt: now - 1950,
        },
        {
          deliveryId: 'dlv_page2_stale',
          taskId: 'ptk_2',
          taskTitle: 'Verify Ledger Digest Checksums',
          runId: 'run_kc_2',
          promptSeq: 1,
          requirementId: 'req_2',
          requirementVersion: 1,
          gitHead: '56789abcdef0123456789abcdef0123456789a11',
          evidenceSeq: 4,
          sourceDigest: 'c'.repeat(64),
          acceptedAt: now - 2100,
          current: false,
          state: 'pending',
        },
      ],
    ],
    [
      'prj_archive_conflict',
      [
        {
          deliveryId: 'dlv_arch_conflict_1',
          taskId: 'ptk_ac_1',
          taskTitle: 'Archive Conflict Task',
          runId: 'run_kc_1',
          promptSeq: 1,
          requirementId: 'req_ac_1',
          requirementVersion: 1,
          gitHead: '6789abcdef0123456789abcdef0123456789ab12',
          evidenceSeq: 5,
          sourceDigest: 'd'.repeat(64),
          acceptedAt: now - 3100,
          current: true,
          state: 'pending',
        },
      ],
    ],
    [
      'prj_slow_a',
      [
        {
          deliveryId: 'dlv_slow_a_1',
          taskId: 'ptk_slow_a',
          taskTitle: 'Slow Project Task A',
          runId: 'run_kc_1',
          promptSeq: 1,
          requirementVersion: 0,
          gitHead: '789abcdef0123456789abcdef0123456789abc13',
          evidenceSeq: 11,
          sourceDigest: 'e'.repeat(64),
          acceptedAt: now - 3700,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_slow_a_2',
          taskId: 'ptk_slow_a',
          taskTitle: 'Slow Project Task A',
          runId: 'run_kc_1',
          promptSeq: 2,
          requirementVersion: 0,
          gitHead: '89abcdef0123456789abcdef0123456789abcd14',
          evidenceSeq: 12,
          sourceDigest: 'f'.repeat(64),
          acceptedAt: now - 3750,
          current: true,
          state: 'approved',
          entryId: 'know_slow_a_2',
          decidedAt: now - 3740,
        },
        // Page 2 item for slow load-more race test
        {
          deliveryId: 'dlv_slow_a_page2',
          taskId: 'ptk_slow_a',
          taskTitle: 'Slow Project Task A',
          runId: 'run_kc_1',
          promptSeq: 3,
          requirementVersion: 0,
          gitHead: '9abcdef0123456789abcdef0123456789abcde15',
          evidenceSeq: 13,
          sourceDigest: '0'.repeat(64),
          acceptedAt: now - 3800,
          current: false,
          state: 'rejected',
          decidedAt: now - 3790,
        },
      ],
    ],
    [
      'prj_fast_b',
      [
        {
          deliveryId: 'dlv_fast_b_1',
          taskId: 'ptk_fast_b',
          taskTitle: 'Fast Project Task B',
          runId: 'run_kc_2',
          promptSeq: 1,
          requirementVersion: 0,
          gitHead: 'abcdef0123456789abcdef0123456789abcdef16',
          evidenceSeq: 21,
          sourceDigest: '1'.repeat(64),
          acceptedAt: now - 3900,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_fast_b_2',
          taskId: 'ptk_fast_b',
          taskTitle: 'Fast Project Task B',
          runId: 'run_kc_2',
          promptSeq: 2,
          requirementVersion: 0,
          gitHead: 'bcdef0123456789abcdef0123456789abcdef017',
          evidenceSeq: 22,
          sourceDigest: '2'.repeat(64),
          acceptedAt: now - 3950,
          current: true,
          state: 'approved',
          entryId: 'know_fast_b_2',
          decidedAt: now - 3940,
        },
      ],
    ],
    [
      'prj_archived',
      [
        {
          deliveryId: 'dlv_arch_pending_cur',
          taskId: 'ptk_arch',
          taskTitle: 'Archived Proof Task',
          runId: 'run_kc_arch',
          promptSeq: 3,
          requirementId: 'req_arch',
          requirementVersion: 2,
          gitHead: 'cdef0123456789abcdef0123456789abcdef0118',
          evidenceSeq: 31,
          sourceDigest: '3'.repeat(64),
          acceptedAt: now - 4400,
          current: true,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_arch_pending_stale',
          taskId: 'ptk_arch',
          taskTitle: 'Archived Proof Task',
          runId: 'run_kc_arch',
          promptSeq: 2,
          requirementId: 'req_arch',
          requirementVersion: 1,
          gitHead: 'def0123456789abcdef0123456789abcdef01219',
          evidenceSeq: 21,
          sourceDigest: '4'.repeat(64),
          acceptedAt: now - 4450,
          current: false,
          state: 'pending',
        },
        {
          deliveryId: 'dlv_arch_approved',
          taskId: 'ptk_arch',
          taskTitle: 'Archived Proof Task',
          runId: 'run_kc_arch',
          promptSeq: 2,
          requirementId: 'req_arch',
          requirementVersion: 2,
          gitHead: 'ef0123456789abcdef0123456789abcdef012320',
          evidenceSeq: 25,
          sourceDigest: '5'.repeat(64),
          acceptedAt: now - 4500,
          current: true,
          state: 'approved',
          entryId: 'know_arch_1',
          decidedAt: now - 4480,
        },
        {
          deliveryId: 'dlv_arch_rejected',
          taskId: 'ptk_arch',
          taskTitle: 'Archived Proof Task',
          runId: 'run_kc_arch',
          promptSeq: 1,
          requirementId: 'req_arch',
          requirementVersion: 1,
          gitHead: 'f0123456789abcdef0123456789abcdef0123421',
          evidenceSeq: 10,
          sourceDigest: '6'.repeat(64),
          acceptedAt: now - 4550,
          current: false,
          state: 'rejected',
          decidedAt: now - 4520,
        },
        // Page 2 item on archived project
        {
          deliveryId: 'dlv_arch_page2',
          taskId: 'ptk_arch',
          taskTitle: 'Archived Proof Task',
          runId: 'run_kc_arch',
          promptSeq: 1,
          requirementId: 'req_arch',
          requirementVersion: 1,
          gitHead: '0123456789abcdef0123456789abcdef01234522',
          evidenceSeq: 5,
          sourceDigest: '7'.repeat(64),
          acceptedAt: now - 4600,
          current: false,
          state: 'approved',
          entryId: 'know_arch_2',
          decidedAt: now - 4580,
        },
      ],
    ],
  ]);

  const orchestrationRuns = new Map([
    [
      'run_kc_1',
      {
        id: 'run_kc_1',
        agentId: 'agt_v2',
        title: 'Verify Invariant Lemmas',
        cwd: '/workspace/proof-alpha',
        prompt: 'Check invariant lemmas',
        mode: 'collaboration',
        executionMode: 'bounded',
        status: 'completed',
        createdAt: now - 1000,
        updatedAt: now - 500,
      },
    ],
    [
      'run_kc_solo',
      {
        id: 'run_kc_solo',
        agentId: 'agt_v2',
        title: 'Nightly Dependency Hygiene',
        cwd: '/workspace/proof-alpha',
        prompt: 'Audit dependencies',
        mode: 'collaboration',
        executionMode: 'bounded',
        status: 'completed',
        createdAt: now - 1100,
        updatedAt: now - 600,
      },
    ],
    [
      'run_kc_2',
      {
        id: 'run_kc_2',
        agentId: 'agt_v2',
        title: 'Verify Ledger Digest Checksums',
        cwd: '/workspace/proof-alpha',
        prompt: 'Verify digest monotonicity',
        mode: 'collaboration',
        executionMode: 'bounded',
        status: 'completed',
        createdAt: now - 1200,
        updatedAt: now - 700,
      },
    ],
    [
      'run_kc_arch',
      {
        id: 'run_kc_arch',
        agentId: 'agt_v2',
        title: 'Archived Proof Task',
        cwd: '/workspace/proof-archive',
        prompt: 'Archived proof run',
        mode: 'collaboration',
        executionMode: 'bounded',
        status: 'completed',
        createdAt: now - 4600,
        updatedAt: now - 4400,
      },
    ],
  ]);

  // Idempotent decision records mirroring Go SQLite persistence
  const approvedDecisionTextByDelivery = new Map(); // deliveryId -> { title, body, entryId, decidedAt }

  const calls = {
    candidateListGets: [],
    approvePosts: [],
    rejectPosts: [],
  };

  const faults = {
    paginateMainAt: 11,
    paginateSlowAt: 2,
    paginateArchivedAt: 4,
    // Fault triggers by deliveryId:
    staleConflictDeliveries: new Set(['dlv_stale_runtime']),
    decidedConflictDeliveries: new Map([['dlv_decided_runtime', 'know_remote_1']]),
    archiveConflictDeliveries: new Set(['dlv_arch_conflict_1']),
    fail503ApproveOnce: new Map([
      // Simulates server accepting & committing on first attempt, then returning 503 STORE_ERROR
      // so replay must match the exact captured { title, body } to succeed idempotently!
      ['dlv_retry_approve', { commitBefore503: true, entryId: 'know_idemp_1' }],
    ]),
    fail503RejectOnce: new Set(['dlv_retry_reject']),
    holdListGetForProject: null,
    heldListGetResolvers: [],
    holdLoadMoreGetForProject: null,
    heldLoadMoreResolvers: [],
  };

  function findProject(projectId) {
    return projects.find((p) => p.id === projectId) || null;
  }

  function findCandidate(projectId, deliveryId) {
    const list = candidatesByProject.get(projectId) || [];
    return list.find((c) => c.deliveryId === deliveryId) || null;
  }

  function paginateCandidates(list, beforeId, pageSize) {
    let start = 0;
    if (beforeId) {
      const idx = list.findIndex((item) => item.deliveryId === beforeId);
      start = idx >= 0 ? idx + 1 : list.length;
    }
    const slice = list.slice(start, start + pageSize);
    const hasMore = start + pageSize < list.length;
    return {
      candidates: structuredClone(slice),
      nextBeforeId: hasMore && slice.length > 0 ? slice[slice.length - 1].deliveryId : '',
    };
  }

  async function handleApi(route) {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const rawBody = req.postData();
    const headers = req.headers();

    const errorJson = (status, code, message) =>
      safeFulfill(route, { status, json: { code, message } });

    if (pathname === '/api/me' && method === 'GET') {
      return safeFulfill(route, {
        json: { user: { id: 'usr_qa', username: 'qaowner', role: 'admin' } },
      });
    }
    if (pathname === '/api/logout' && method === 'POST') {
      return safeFulfill(route, { json: { ok: true } });
    }
    if (pathname === '/api/auth/config' && method === 'GET') {
      return safeFulfill(route, { json: { registrationEnabled: false, turnstileSiteKey: '' } });
    }
    if (
      method === 'GET' &&
      (pathname === '/api/tokens' ||
        pathname === '/api/bridge/releases' ||
        pathname === '/api/admin/users' ||
        pathname.startsWith('/api/automation') ||
        pathname.startsWith('/api/cli-config'))
    ) {
      return safeFulfill(route, { json: { tokens: [], users: [], releases: [], presets: [] } });
    }
    if (pathname === '/api/agents' && method === 'GET') {
      return safeFulfill(route, { json: { agents: [structuredClone(agentMain)] } });
    }
    if (pathname === '/api/sessions' && method === 'GET') {
      return safeFulfill(route, { json: { sessions: [] } });
    }
    if (pathname === '/api/inbox' && method === 'GET') {
      return safeFulfill(route, {
        json: { interactions: [], deliveries: [], unavailableRunIds: [], hasMoreRuns: false, hasMoreDeliveries: false },
      });
    }
    if (pathname === '/api/assistant' && method === 'GET') {
      return safeFulfill(route, { json: { assistant: null } });
    }
    if (pathname === '/api/assistant/dispatch-policy' && method === 'GET') {
      return safeFulfill(route, { json: { policy: { paused: false, revision: 1 } } });
    }
    if (pathname === '/api/assistant/routes' && method === 'GET') {
      return safeFulfill(route, { json: { routes: [], nextBeforeId: '' } });
    }
    if (pathname.endsWith('/presets') && method === 'GET') {
      return safeFulfill(route, { json: { presets: [] } });
    }
    if (/^\/api\/agents\/[^/]+\/cli-config\/official-models$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { models: [] } });
    }
    if (/^\/api\/agents\/[^/]+\/runtime-assets$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { assets: [] } });
    }

    // Orchestrations
    if (pathname === '/api/orchestrations' && method === 'GET') {
      return safeFulfill(route, {
        json: { runs: Array.from(orchestrationRuns.values()).map((r) => structuredClone(r)) },
      });
    }
    const orchRunMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)$/);
    if (orchRunMatch && method === 'GET') {
      const run = orchestrationRuns.get(decodeURIComponent(orchRunMatch[1]));
      if (!run) return errorJson(404, 'NOT_FOUND', 'run not found');
      return safeFulfill(route, { json: { run: structuredClone(run), events: [] } });
    }
    const orchSubMatch = pathname.match(
      /^\/api\/orchestrations\/([^/]+)\/(events|progress|interactions|approvals|user-inputs|prompts)$/,
    );
    if (orchSubMatch && method === 'GET') {
      return safeFulfill(route, {
        json: { events: [], requests: [], items: [], messages: [], planItems: [], tasks: [], rounds: [] },
      });
    }

    // Projects
    if (pathname === '/api/projects' && method === 'GET') {
      return safeFulfill(route, { json: { projects: structuredClone(projects), nextBeforeId: '' } });
    }

    const projectDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(projectDetailMatch[1]);
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      return safeFulfill(route, {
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
      return safeFulfill(route, {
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
      const deliveries = deliveriesByTask.get(taskId) || [];
      const firstDelivery = deliveries[0];
      return safeFulfill(route, {
        json: {
          task: {
            id: task.id,
            projectId: task.projectId,
            title: task.title,
            goal: task.goal,
            requirementId: task.requirementId || '',
            requirementVersion: task.requirementVersion || 0,
            archived: Boolean(project.archivedAt && project.archivedAt > 0),
            runId: firstDelivery?.runId || '',
            runRequirementVersion: task.requirementVersion || 0,
            lastPromptSeq: firstDelivery?.promptSeq || 0,
            ...(firstDelivery ? { runStatus: 'completed' } : {}),
            deliveryCandidate: null,
          },
        },
      });
    }

    const taskDeliveriesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries$/);
    if (taskDeliveriesMatch && method === 'GET') {
      const taskId = decodeURIComponent(taskDeliveriesMatch[2]);
      return safeFulfill(route, {
        json: { deliveries: structuredClone(deliveriesByTask.get(taskId) || []), nextBeforeId: '' },
      });
    }

    const schedulesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules$/);
    if (schedulesMatch && method === 'GET') {
      return safeFulfill(route, { json: { schedules: [], nextBeforeId: '' } });
    }

    // --- PB-11 KRV-025.2 Delivery Knowledge Candidates Endpoints ---
    const kcListMatch = pathname.match(/^\/api\/projects\/([^/]+)\/knowledge-candidates$/);
    if (kcListMatch && method === 'GET') {
      const projectId = decodeURIComponent(kcListMatch[1]);
      const beforeId = url.searchParams.get('beforeId') || '';
      calls.candidateListGets.push({ projectId, beforeId });

      if (projectId === 'prj_legacy_hub') {
        return safeFulfill(route, {
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          body: '404 page not found\n',
        });
      }
      if (projectId === 'prj_404_domain') {
        return errorJson(404, 'NOT_FOUND', 'project was not found');
      }

      if (!beforeId && faults.holdListGetForProject === projectId) {
        await new Promise((resolve) => faults.heldListGetResolvers.push(resolve));
      }
      if (beforeId && faults.holdLoadMoreGetForProject === projectId) {
        await new Promise((resolve) => faults.heldLoadMoreResolvers.push(resolve));
      }

      const list = candidatesByProject.get(projectId) || [];
      let pageSize = 50;
      if (projectId === 'prj_main' && faults.paginateMainAt > 0) {
        pageSize = faults.paginateMainAt;
      } else if (projectId === 'prj_slow_a' && faults.paginateSlowAt > 0) {
        pageSize = faults.paginateSlowAt;
      } else if (projectId === 'prj_archived' && faults.paginateArchivedAt > 0) {
        pageSize = faults.paginateArchivedAt;
      }
      const page = paginateCandidates(list, beforeId, pageSize);
      return safeFulfill(route, {
        status: 200,
        json: { candidates: page.candidates, nextBeforeId: page.nextBeforeId },
      });
    }

    const kcApproveMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/knowledge-candidates\/([^/]+)\/approve$/,
    );
    if (kcApproveMatch && method === 'POST') {
      const projectId = decodeURIComponent(kcApproveMatch[1]);
      const deliveryId = decodeURIComponent(kcApproveMatch[2]);
      const contentType = headers['content-type'] || '';
      assert.ok(
        contentType.toLowerCase().includes('application/json'),
        `POST ${pathname}: expected content-type application/json, got "${contentType}"`,
      );
      const body = req.postDataJSON();
      assertExactKeys(body, ['title', 'body'], `POST ${pathname}`);
      assert.equal(typeof body.title, 'string', `POST ${pathname}: title must be string`);
      assert.equal(typeof body.body, 'string', `POST ${pathname}: body must be string`);
      assert.equal(body.title, body.title.trim(), `POST ${pathname}: title must be trimmed`);
      assert.equal(body.body, body.body.trim(), `POST ${pathname}: body must be trimmed`);

      calls.approvePosts.push({
        projectId,
        deliveryId,
        rawBody,
        contentType,
        body: structuredClone(body),
      });

      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');

      if (faults.archiveConflictDeliveries.has(deliveryId)) {
        faults.archiveConflictDeliveries.delete(deliveryId);
        project.archivedAt = now - 5;
        return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      }

      if (project.archivedAt && project.archivedAt > 0) {
        return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      }

      const cand = findCandidate(projectId, deliveryId);
      if (!cand) return errorJson(404, 'NOT_FOUND', 'candidate not found');

      if (faults.staleConflictDeliveries.has(deliveryId)) {
        faults.staleConflictDeliveries.delete(deliveryId);
        cand.current = false;
        return errorJson(
          409,
          'KNOWLEDGE_CANDIDATE_STALE',
          'this delivery belongs to an earlier requirement version',
        );
      }

      if (faults.decidedConflictDeliveries.has(deliveryId)) {
        const remoteEntryId = faults.decidedConflictDeliveries.get(deliveryId);
        faults.decidedConflictDeliveries.delete(deliveryId);
        cand.state = 'approved';
        cand.entryId = remoteEntryId;
        cand.decidedAt = now + seq++;
        return errorJson(
          409,
          'KNOWLEDGE_CANDIDATE_DECIDED',
          'knowledge candidate already has a different decision',
        );
      }

      // Check idempotent replay against committed approval text
      const existingApproved = approvedDecisionTextByDelivery.get(deliveryId);
      if (existingApproved) {
        if (existingApproved.title === body.title && existingApproved.body === body.body) {
          cand.state = 'approved';
          cand.entryId = existingApproved.entryId;
          cand.decidedAt = existingApproved.decidedAt;
          return safeFulfill(route, { status: 200, json: { candidate: structuredClone(cand) } });
        }
        return errorJson(
          409,
          'KNOWLEDGE_CANDIDATE_DECIDED',
          'knowledge candidate already approved with different text',
        );
      }

      if (cand.state !== 'pending') {
        return errorJson(409, 'KNOWLEDGE_CANDIDATE_DECIDED', 'candidate already decided');
      }
      if (!cand.current) {
        return errorJson(409, 'KNOWLEDGE_CANDIDATE_STALE', 'candidate is stale');
      }

      const fail503 = faults.fail503ApproveOnce.get(deliveryId);
      if (fail503) {
        faults.fail503ApproveOnce.delete(deliveryId);
        if (fail503.commitBefore503) {
          const decidedAt = now + seq++;
          approvedDecisionTextByDelivery.set(deliveryId, {
            title: body.title,
            body: body.body,
            entryId: fail503.entryId,
            decidedAt,
          });
          if (fail503.mutateListBefore503) {
            cand.state = 'approved';
            cand.entryId = fail503.entryId;
            cand.decidedAt = decidedAt;
          }
        }
        return errorJson(503, 'STORE_ERROR', 'simulated transient 503 after commit');
      }

      const decidedAt = now + seq++;
      const entryId = `know_approved_${seq++}`;
      cand.state = 'approved';
      cand.entryId = entryId;
      cand.decidedAt = decidedAt;
      approvedDecisionTextByDelivery.set(deliveryId, {
        title: body.title,
        body: body.body,
        entryId,
        decidedAt,
      });
      return safeFulfill(route, { status: 200, json: { candidate: structuredClone(cand) } });
    }

    const kcRejectMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/knowledge-candidates\/([^/]+)\/reject$/,
    );
    if (kcRejectMatch && method === 'POST') {
      const projectId = decodeURIComponent(kcRejectMatch[1]);
      const deliveryId = decodeURIComponent(kcRejectMatch[2]);
      const contentType = headers['content-type'] || '';
      assert.ok(
        contentType.toLowerCase().includes('application/json'),
        `POST ${pathname}: expected content-type application/json, got "${contentType}"`,
      );
      assert.equal(rawBody, '{}', `POST ${pathname}: raw body must be exact "{}"`);
      assert.deepEqual(JSON.parse(rawBody), {}, `POST ${pathname}: parsed body must deepEqual {}`);

      calls.rejectPosts.push({ projectId, deliveryId, rawBody, contentType });

      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      if (faults.archiveConflictDeliveries.has(deliveryId)) {
        faults.archiveConflictDeliveries.delete(deliveryId);
        project.archivedAt = now - 5;
        return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      }
      if (project.archivedAt && project.archivedAt > 0) {
        return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      }

      const cand = findCandidate(projectId, deliveryId);
      if (!cand) return errorJson(404, 'NOT_FOUND', 'candidate not found');

      if (faults.decidedConflictDeliveries.has(deliveryId)) {
        const remoteEntryId = faults.decidedConflictDeliveries.get(deliveryId);
        faults.decidedConflictDeliveries.delete(deliveryId);
        cand.state = 'approved';
        cand.entryId = remoteEntryId;
        cand.decidedAt = now + seq++;
        return errorJson(
          409,
          'KNOWLEDGE_CANDIDATE_DECIDED',
          'knowledge candidate already has a different decision',
        );
      }

      if (faults.fail503RejectOnce.has(deliveryId)) {
        faults.fail503RejectOnce.delete(deliveryId);
        return errorJson(503, 'STORE_ERROR', 'simulated transient 503 on reject');
      }

      if (cand.state === 'approved') {
        return errorJson(409, 'KNOWLEDGE_CANDIDATE_DECIDED', 'candidate already approved');
      }

      cand.state = 'rejected';
      delete cand.entryId;
      cand.decidedAt = cand.decidedAt || now + seq++;
      return safeFulfill(route, { status: 200, json: { candidate: structuredClone(cand) } });
    }

    throw new Error(
      `Unhandled API request in project-knowledge-candidates fixture: ${method} ${pathname}${url.search}`,
    );
  }

  function handleWebSocket(ws) {
    ws.onMessage(() => {});
  }

  return {
    now,
    SHA_APPROVE_1,
    DIGEST_APPROVE_1,
    projects,
    candidatesByProject,
    calls,
    faults,
    handleApi,
    handleWebSocket,
  };
}

async function main() {
  console.log('[FIXTURE] Starting PB-11 KRV-025.2 Delivery Knowledge Candidates desktop browser suite...');
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'proofbuddy-kc-browser-'));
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
      const match = text.match(
        /Failed to load resource: the server responded with a status of (\d{3})\b/,
      );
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
    // 1. Desktop Layout (1440x900 & 1024x768), EN/ZH, Light/Dark & Strict Honesty
    // =========================================================================
    await page.goto(`${staticServer.url}/work/projects/prj_main`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-knowledge-candidates-section').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_approve_1').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_stale_preloaded').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_approved_preloaded').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_rejected_preloaded').waitFor({ state: 'visible' });

    await assertNoHorizontalOverflow(page, '1440x900 KC default');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1440x900 KC default');
    await auditStrictHonesty(page, '1440x900 EN Light');

    // Open Requirement inspector on right at 1440x900 & 1024x768
    await page.getByTestId('work-requirement-item-req_1').click();
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1440x900 with Requirement inspector open');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1440x900 with Requirement inspector open',
    );

    await page.setViewportSize({ width: 1024, height: 768 });
    await assertNoHorizontalOverflow(page, '1024x768 with Requirement inspector open');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1024x768 with Requirement inspector open',
    );

    // Open Task inspector on right at 1024x768 & 1440x900
    await page.getByTestId('work-task-inspect-ptk_1').click();
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1024x768 with Task inspector open');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1024x768 with Task inspector open');

    // Close inspector at 1024x768 and open sidebar to verify 1024x768 with sidebar open
    await page.getByTestId('work-task-inspector-close').click();
    if (!(await page.getByTestId('work-lang-toggle').isVisible())) {
      await page.getByTestId('work-desktop-sidebar-toggle').click();
      await page.getByTestId('work-lang-toggle').waitFor({ state: 'visible' });
    }
    await assertNoHorizontalOverflow(page, '1024x768 with sidebar open');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1024x768 with sidebar open');

    // Return to 1440x900 and verify EN -> ZH -> EN and Light -> Dark -> Light
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('work-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-knowledge-candidates-section').innerText()).includes(
        '交付知识候选',
      ),
    );
    await assertNoHorizontalOverflow(page, '1440x900 ZH Light');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1440x900 ZH Light');
    await auditStrictHonesty(page, '1440x900 ZH Light');

    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')));
    await assertNoHorizontalOverflow(page, '1440x900 ZH Dark');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1440x900 ZH Dark');

    await page.getByTestId('work-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-knowledge-candidates-section').innerText()).includes(
        'Delivery Knowledge Candidates',
      ),
    );
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')));
    console.log(
      '[pass][FIXTURE] 1. Desktop 1440x900 & 1024x768 layout (sidebar + Requirement/Task inspectors), EN/ZH, Light/Dark & Strict Honesty verified',
    );

    // =========================================================================
    // 2. Ownership State UI, Proposal vs Approved Knowledge & Exact Wire Payloads
    // =========================================================================
    // First pending_current card (dlv_approve_1) auto-opens its proposal editor!
    await page.getByTestId('work-kc-proposal-banner-dlv_approve_1').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-editor-dlv_approve_1').waitFor({ state: 'visible' });
    const proposalBannerText = await page
      .getByTestId('work-kc-proposal-banner-dlv_approve_1')
      .innerText();
    assert.ok(
      /not yet approved/i.test(proposalBannerText),
      `Proposal banner must explicitly state not yet approved: ${proposalBannerText}`,
    );

    // Immutable citations check on requirement-linked candidate (dlv_approve_1)
    assert.equal(
      (await page.getByTestId('work-kc-delivery-id-dlv_approve_1').innerText()).trim(),
      'dlv_approve_1',
    );
    assert.ok(
      (await page.getByTestId('work-kc-req-link-dlv_approve_1').innerText()).includes('v2'),
      'Requirement citation must show v2',
    );
    assert.equal(
      await page.getByTestId('work-kc-run-link-dlv_approve_1').getAttribute('href'),
      '/orchestrate/runs/run_kc_1',
    );
    assert.equal(
      (await page.getByTestId('work-kc-git-head-dlv_approve_1').innerText()).trim(),
      fixture.SHA_APPROVE_1,
    );
    assert.equal(
      (await page.getByTestId('work-kc-prompt-seq-dlv_approve_1').innerText()).trim(),
      '#3',
    );
    assert.equal(
      (await page.getByTestId('work-kc-evidence-seq-dlv_approve_1').innerText()).trim(),
      '#35',
    );
    assert.equal(
      (await page.getByTestId('work-kc-source-digest-dlv_approve_1').innerText()).trim(),
      fixture.DIGEST_APPROVE_1,
    );
    assert.ok(
      (await page.getByTestId('work-kc-card-dlv_approve_1').innerText()).includes('Accepted:'),
      'Card must display acceptedAt timestamp',
    );

    // Standalone v0 citation check on dlv_reject_1
    assert.equal(await page.getByTestId('work-kc-req-link-dlv_reject_1').count(), 0);
    assert.ok(
      (await page.getByTestId('work-kc-citations-dlv_reject_1').innerText()).includes(
        'Standalone task (v0)',
      ),
      'Standalone candidate must display Standalone task (v0)',
    );

    // Verify factual template seeds title & body with verified persisted facts
    const seededTitle = await page.getByTestId('work-kc-title-input-dlv_approve_1').inputValue();
    const seededBody = await page.getByTestId('work-kc-body-input-dlv_approve_1').inputValue();
    assert.ok(seededTitle.includes('Verify Invariant Lemmas'));
    for (const fact of [
      fixture.SHA_APPROVE_1,
      '#3',
      '#35',
      'run_kc_1',
      'dlv_approve_1',
      fixture.DIGEST_APPROVE_1,
    ]) {
      assert.ok(seededBody.includes(fact), `Seeded template body missing verified fact: ${fact}`);
    }
    // Reset button is disabled while pristine
    assert.equal(
      await page.getByTestId('work-kc-reset-template-dlv_approve_1').isDisabled(),
      true,
      'Reset to factual template must be disabled when pristine',
    );

    // Client-side validation: empty title, >480B UTF-8 title, empty body -> ZERO POSTs fired!
    const approvePostsBeforeVal = fixture.calls.approvePosts.length;
    await page.getByTestId('work-kc-title-input-dlv_approve_1').fill('   ');
    await page.getByTestId('work-kc-approve-btn-dlv_approve_1').click();
    await page.getByTestId('work-kc-validation-error-dlv_approve_1').waitFor({ state: 'visible' });
    assert.equal(
      await page
        .getByTestId('work-kc-validation-error-dlv_approve_1')
        .getAttribute('data-error-code'),
      'KNOWLEDGE_TITLE_REQUIRED',
    );
    assert.equal(fixture.calls.approvePosts.length, approvePostsBeforeVal);

    // 161 CJK characters = 483 UTF-8 bytes > 480 bytes!
    await page.getByTestId('work-kc-title-input-dlv_approve_1').fill('知'.repeat(161));
    await page.getByTestId('work-kc-approve-btn-dlv_approve_1').click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId('work-kc-validation-error-dlv_approve_1')
          .getAttribute('data-error-code')) === 'KNOWLEDGE_TITLE_TOO_LONG',
    );
    assert.equal(fixture.calls.approvePosts.length, approvePostsBeforeVal);

    // Empty body validation
    await page.getByTestId('work-kc-title-input-dlv_approve_1').fill('Valid Title');
    await page.getByTestId('work-kc-body-input-dlv_approve_1').fill('   ');
    await page.getByTestId('work-kc-approve-btn-dlv_approve_1').click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId('work-kc-validation-error-dlv_approve_1')
          .getAttribute('data-error-code')) === 'KNOWLEDGE_BODY_REQUIRED',
    );
    assert.equal(fixture.calls.approvePosts.length, approvePostsBeforeVal);

    // Reset to factual template restores exact seeded title & body and disables itself
    assert.equal(
      await page.getByTestId('work-kc-reset-template-dlv_approve_1').isDisabled(),
      false,
    );
    await page.getByTestId('work-kc-reset-template-dlv_approve_1').click();
    assert.equal(
      await page.getByTestId('work-kc-title-input-dlv_approve_1').inputValue(),
      seededTitle,
    );
    assert.equal(
      await page.getByTestId('work-kc-body-input-dlv_approve_1').inputValue(),
      seededBody,
    );
    assert.equal(
      await page.getByTestId('work-kc-reset-template-dlv_approve_1').isDisabled(),
      true,
      'Reset button must disable itself once pristine again',
    );
    assert.equal(await page.getByTestId('work-kc-validation-error-dlv_approve_1').count(), 0);

    // Edit title & body with padding whitespace -> Approve -> assert exact trimmed { title, body }
    await page
      .getByTestId('work-kc-title-input-dlv_approve_1')
      .fill('  Invariant Lemma Witness Constraint  ');
    await page
      .getByTestId('work-kc-body-input-dlv_approve_1')
      .fill('  Verified at commit a1b2c3d4: always validate full witness digest before merge.  ');
    await page.getByTestId('work-kc-approve-btn-dlv_approve_1').click();
    await page.getByTestId('work-kc-approved-banner-dlv_approve_1').waitFor({ state: 'visible' });

    const approveCall = fixture.calls.approvePosts.at(-1);
    assert.equal(approveCall.projectId, 'prj_main');
    assert.equal(approveCall.deliveryId, 'dlv_approve_1');
    assertExactKeys(approveCall.body, ['title', 'body'], 'Approve payload');
    assert.deepEqual(approveCall.body, {
      title: 'Invariant Lemma Witness Constraint',
      body: 'Verified at commit a1b2c3d4: always validate full witness digest before merge.',
    });

    assert.equal(
      await page.getByTestId('work-kc-card-dlv_approve_1').getAttribute('data-candidate-state'),
      'approved',
    );
    const createdEntryId = (
      await page.getByTestId('work-kc-entry-id-dlv_approve_1').innerText()
    ).trim();
    assert.ok(createdEntryId.startsWith('know_approved_'));
    await page.getByTestId('work-kc-decided-at-dlv_approve_1').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-editor-dlv_approve_1').count(), 0);
    assert.equal(await page.getByTestId('work-kc-proposal-banner-dlv_approve_1').count(), 0);

    // Reject standalone pending_current card (dlv_reject_1) -> assert exact "{}" + application/json
    await page.getByTestId('work-kc-reject-btn-dlv_reject_1').click();
    await page.getByTestId('work-kc-rejected-banner-dlv_reject_1').waitFor({ state: 'visible' });

    const rejectCall = fixture.calls.rejectPosts.at(-1);
    assert.equal(rejectCall.projectId, 'prj_main');
    assert.equal(rejectCall.deliveryId, 'dlv_reject_1');
    assert.equal(rejectCall.rawBody, '{}');
    assert.deepEqual(JSON.parse(rejectCall.rawBody), {});
    assert.ok(rejectCall.contentType.toLowerCase().includes('application/json'));

    assert.equal(
      await page.getByTestId('work-kc-card-dlv_reject_1').getAttribute('data-candidate-state'),
      'rejected',
    );
    await page.getByTestId('work-kc-decided-at-dlv_reject_1').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-entry-id-dlv_reject_1').count(), 0);
    assert.equal(await page.getByTestId('work-kc-editor-dlv_reject_1').count(), 0);
    console.log(
      '[pass][FIXTURE] 2. Proposal vs approved knowledge UI, citations (vN & standalone v0), client validation, template reset, & exact Approve/Reject payloads verified',
    );

    // =========================================================================
    // 3. Immutable Source Citations & Navigation (Task+Delivery, Requirement, Run SPA)
    // =========================================================================
    // Set an in-memory SPA sentinel on window to prove zero full-page reloads during SPA navigation!
    await page.evaluate(() => {
      window.__kcSpaSentinel = 'spa-alive-v1';
    });

    // Click task citation link on dlv_approve_1 -> navigates to /work/projects/prj_main/tasks/ptk_1?delivery=dlv_approve_1
    await page.getByTestId('work-kc-task-link-dlv_approve_1').click();
    await waitUntil(() => {
      const parsed = new URL(page.url());
      return (
        parsed.pathname === '/work/projects/prj_main/tasks/ptk_1' &&
        parsed.searchParams.get('delivery') === 'dlv_approve_1'
      );
    }, 'Task citation link did not navigate to exact task + delivery query');
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await page.getByTestId('work-delivery-item-dlv_approve_1').waitFor({ state: 'visible' });
    assert.equal(
      await page
        .getByTestId('work-delivery-item-dlv_approve_1')
        .getAttribute('data-highlighted-delivery'),
      'true',
      'TaskExecutionInspector must highlight the cited deliveryId',
    );
    await page.getByTestId('work-highlighted-delivery-badge').waitFor({ state: 'visible' });

    // Click requirement citation link on dlv_approve_1 -> opens Requirement history inspector for req_1
    await page.getByTestId('work-kc-req-link-dlv_approve_1').click();
    await waitUntil(
      () => new URL(page.url()).pathname === '/work/projects/prj_main/requirements/req_1',
      'Requirement citation link did not navigate to req_1',
    );
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    assert.ok(
      (await page.getByTestId('work-requirement-inspector').innerText()).includes(
        'Core Safety Invariant',
      ),
    );
    await page.getByTestId('work-close-inspector-btn').click();

    // Click run SPA link on dlv_approve_1 -> navigates to /orchestrate/runs/run_kc_1 WITHOUT full reload
    await page.getByTestId('work-kc-run-link-dlv_approve_1').click();
    await waitUntil(
      () => new URL(page.url()).pathname === '/orchestrate/runs/run_kc_1',
      'Run citation link did not SPA-navigate to /orchestrate/runs/run_kc_1',
    );
    assert.equal(
      await page.evaluate(() => window.__kcSpaSentinel),
      'spa-alive-v1',
      'Run citation link must navigate via SPA without full page reload',
    );

    // Navigate back to Project Work via browser history (still zero reload!)
    await page.goBack();
    await waitUntil(() => new URL(page.url()).pathname === '/work/projects/prj_main');
    await page.getByTestId('work-knowledge-candidates-section').waitFor({ state: 'visible' });
    assert.equal(
      await page.evaluate(() => window.__kcSpaSentinel),
      'spa-alive-v1',
      'Navigating back from orchestration run must stay within SPA',
    );
    console.log(
      '[pass][FIXTURE] 3. Immutable source citations & SPA navigation (task+highlighted delivery, requirement inspector, run SPA + back) verified',
    );

    // =========================================================================
    // 4. Rerender Safety & Draft Preservation (Dirty vs Pristine, Zero Redundant GETs)
    // =========================================================================
    // Ensure editors are open on BOTH dlv_rerender_dirty and dlv_rerender_pristine
    if ((await page.getByTestId('work-kc-editor-dlv_rerender_dirty').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_rerender_dirty').click();
      await page.getByTestId('work-kc-editor-dlv_rerender_dirty').waitFor({ state: 'visible' });
    }
    if ((await page.getByTestId('work-kc-editor-dlv_rerender_pristine').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_rerender_pristine').click();
      await page.getByTestId('work-kc-editor-dlv_rerender_pristine').waitFor({ state: 'visible' });
    }

    const customDirtyTitle = 'Owner Custom Dirty Draft Title';
    const customDirtyBody = 'Owner custom edited draft body — must never be clobbered by rerenders.';
    await page.getByTestId('work-kc-title-input-dlv_rerender_dirty').fill(customDirtyTitle);
    await page.getByTestId('work-kc-body-input-dlv_rerender_dirty').fill(customDirtyBody);

    const pristineEnTitle = await page
      .getByTestId('work-kc-title-input-dlv_rerender_pristine')
      .inputValue();
    assert.ok(pristineEnTitle.startsWith('Delivery note:'));

    const getsBeforeRerenders = fixture.calls.candidateListGets.length;

    // Switch EN -> ZH
    await page.getByTestId('work-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-kc-title-input-dlv_rerender_pristine').inputValue()).startsWith(
        '交付知识：',
      ),
    );
    assert.equal(
      await page.getByTestId('work-kc-title-input-dlv_rerender_dirty').inputValue(),
      customDirtyTitle,
      'Dirty title must survive EN -> ZH switch',
    );
    assert.equal(
      await page.getByTestId('work-kc-body-input-dlv_rerender_dirty').inputValue(),
      customDirtyBody,
      'Dirty body must survive EN -> ZH switch',
    );

    // Toggle Light -> Dark -> Light
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')));
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')));

    // Switch ZH -> EN
    await page.getByTestId('work-lang-toggle').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-kc-title-input-dlv_rerender_pristine').inputValue()) ===
        pristineEnTitle,
    );
    assert.equal(
      await page.getByTestId('work-kc-title-input-dlv_rerender_dirty').inputValue(),
      customDirtyTitle,
      'Dirty title must survive ZH -> EN switch',
    );
    assert.equal(
      await page.getByTestId('work-kc-body-input-dlv_rerender_dirty').inputValue(),
      customDirtyBody,
      'Dirty body must survive ZH -> EN switch',
    );

    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBeforeRerenders,
      'Language and theme rerenders must trigger ZERO redundant GET /knowledge-candidates requests',
    );
    console.log(
      '[pass][FIXTURE] 4. Rerender safety (zero redundant GETs) & draft preservation (dirty kept verbatim, pristine reseeded EN<->ZH) verified',
    );

    // =========================================================================
    // 5. Stale & Conflict Refresh (Preloaded Stale, 409 STALE, 409 DECIDED, 409 ARCHIVED)
    // =========================================================================
    // 5a. Pre-loaded stale candidate (dlv_stale_preloaded)
    await page.getByTestId('work-kc-stale-banner-dlv_stale_preloaded').waitFor({ state: 'visible' });
    assert.equal(
      await page
        .getByTestId('work-kc-card-dlv_stale_preloaded')
        .getAttribute('data-candidate-bucket'),
      'pending_stale',
    );
    assert.equal(
      await page.getByTestId('work-kc-approve-btn-dlv_stale_preloaded').isDisabled(),
      true,
      'Approve button must be disabled on stale candidate',
    );
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_stale_preloaded').count(), 0);
    assert.equal(
      await page.getByTestId('work-kc-reject-btn-dlv_stale_preloaded').isDisabled(),
      false,
      'Reject button must stay enabled on stale candidate',
    );

    await page.getByTestId('work-kc-reject-btn-dlv_stale_preloaded').click();
    await page
      .getByTestId('work-kc-rejected-banner-dlv_stale_preloaded')
      .waitFor({ state: 'visible' });
    assert.equal(fixture.calls.rejectPosts.at(-1).deliveryId, 'dlv_stale_preloaded');
    assert.equal(fixture.calls.rejectPosts.at(-1).rawBody, '{}');

    // 5b. Runtime 409 KNOWLEDGE_CANDIDATE_STALE with preserved read-only dirty draft
    if ((await page.getByTestId('work-kc-editor-dlv_stale_runtime').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_stale_runtime').click();
      await page.getByTestId('work-kc-editor-dlv_stale_runtime').waitFor({ state: 'visible' });
    }
    const stalePreservedTitle = 'Draft Title Preserved On Runtime Stale';
    const stalePreservedBody = 'Draft body text preserved read-only when task revision advances.';
    await page.getByTestId('work-kc-title-input-dlv_stale_runtime').fill(stalePreservedTitle);
    await page.getByTestId('work-kc-body-input-dlv_stale_runtime').fill(stalePreservedBody);

    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_stale_runtime').click();
      await page
        .getByTestId('work-kc-card-error-dlv_stale_runtime')
        .waitFor({ state: 'visible' });
    });
    assert.equal(
      await page
        .getByTestId('work-kc-card-error-dlv_stale_runtime')
        .getAttribute('data-error-code'),
      'KNOWLEDGE_CANDIDATE_STALE',
    );
    await page
      .getByTestId('work-kc-stale-banner-dlv_stale_runtime')
      .waitFor({ state: 'visible' });
    await page
      .getByTestId('work-kc-preserved-draft-dlv_stale_runtime')
      .waitFor({ state: 'visible' });
    const preservedDraftText = await page
      .getByTestId('work-kc-preserved-draft-dlv_stale_runtime')
      .innerText();
    assert.ok(preservedDraftText.includes(stalePreservedTitle));
    assert.ok(preservedDraftText.includes(stalePreservedBody));

    // 5c. Runtime 409 KNOWLEDGE_CANDIDATE_DECIDED -> auto-refreshes to authoritative approved state
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-reject-btn-dlv_decided_runtime').click();
      await page
        .getByTestId('work-kc-card-error-dlv_decided_runtime')
        .waitFor({ state: 'visible' });
    });
    assert.equal(
      await page
        .getByTestId('work-kc-card-error-dlv_decided_runtime')
        .getAttribute('data-error-code'),
      'KNOWLEDGE_CANDIDATE_DECIDED',
    );
    await page
      .getByTestId('work-kc-approved-banner-dlv_decided_runtime')
      .waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_decided_runtime').innerText()).trim(),
      'know_remote_1',
    );

    // 5d. Runtime 409 PROJECT_ARCHIVED on prj_archive_conflict -> surfaces error & reloads archived read-only
    await page.getByTestId('work-project-item-prj_archive_conflict').click();
    await page.getByTestId('work-kc-card-dlv_arch_conflict_1').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-editor-dlv_arch_conflict_1').waitFor({ state: 'visible' });
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_arch_conflict_1').click();
      await page.getByTestId('work-kc-archived-notice').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page
        .getByTestId('work-kc-card-error-dlv_arch_conflict_1')
        .getAttribute('data-error-code'),
      'PROJECT_ARCHIVED',
    );
    assert.equal(await page.locator('[data-testid^="work-kc-approve-btn-"]').count(), 0);
    assert.equal(await page.locator('[data-testid^="work-kc-reject-btn-"]').count(), 0);
    assert.equal(await page.locator('[data-testid^="work-kc-title-input-"]').count(), 0);
    console.log(
      '[pass][FIXTURE] 5. Stale & conflict recovery (preloaded stale reject, 409 STALE + preserved draft, 409 DECIDED refresh, 409 PROJECT_ARCHIVED read-only transition) verified',
    );

    // =========================================================================
    // 6. Idempotent Retry (Approve & Reject across 503 + Page Reload)
    // =========================================================================
    // Switch back to prj_main for idempotent retry tests
    await page.getByTestId('work-project-item-prj_main').click();
    await page.getByTestId('work-kc-card-dlv_retry_approve').waitFor({ state: 'visible' });

    if ((await page.getByTestId('work-kc-editor-dlv_retry_approve').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_retry_approve').click();
      await page.getByTestId('work-kc-editor-dlv_retry_approve').waitFor({ state: 'visible' });
    }
    const capturedApproveTitle = 'Captured Idempotent Knowledge Title';
    const capturedApproveBody = 'Captured idempotent approval body that survives 503 + reload.';
    await page
      .getByTestId('work-kc-title-input-dlv_retry_approve')
      .fill(`  ${capturedApproveTitle}  `);
    await page
      .getByTestId('work-kc-body-input-dlv_retry_approve')
      .fill(`  ${capturedApproveBody}  `);

    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_retry_approve').click();
      await page
        .getByTestId('work-kc-uncertain-banner-dlv_retry_approve')
        .waitFor({ state: 'visible' });
    });

    // Verify exact trimmed { title, body } persisted in sessionStorage
    const storedAfterApprove503 = await page.evaluate(
      (k) => JSON.parse(window.sessionStorage.getItem(k) || 'null'),
      PENDING_STORAGE_KEY,
    );
    assert.ok(Array.isArray(storedAfterApprove503));
    const storedApproveEntry = storedAfterApprove503.find(
      (item) => item.deliveryId === 'dlv_retry_approve',
    );
    assert.ok(storedApproveEntry, 'expected persisted pending approve entry in sessionStorage');
    assert.equal(storedApproveEntry.kind, 'approve');
    assert.deepEqual(storedApproveEntry.payload, {
      title: capturedApproveTitle,
      body: capturedApproveBody,
    });

    // Reload page -> editor auto-restores captured { title, body }, uncertain banner visible, ZERO auto-POST
    const approvePostsBeforeReload = fixture.calls.approvePosts.length;
    await page.reload({ waitUntil: 'networkidle' });
    await page
      .getByTestId('work-kc-uncertain-banner-dlv_retry_approve')
      .waitFor({ state: 'visible' });
    assert.equal(
      fixture.calls.approvePosts.length,
      approvePostsBeforeReload,
      'Page reload must NOT auto-POST approve retry',
    );
    assert.equal(
      await page.getByTestId('work-kc-title-input-dlv_retry_approve').inputValue(),
      capturedApproveTitle,
    );
    assert.equal(
      await page.getByTestId('work-kc-body-input-dlv_retry_approve').inputValue(),
      capturedApproveBody,
    );

    // Modify editor text slightly -> verify draft-changed warning appears inside uncertain banner
    await page
      .getByTestId('work-kc-title-input-dlv_retry_approve')
      .fill('Locally Modified Title After Reload');
    await waitUntil(async () =>
      (await page.getByTestId('work-kc-uncertain-banner-dlv_retry_approve').innerText()).includes(
        'differs from the captured approval attempt',
      ),
    );

    // Click Retry exact approval -> sends EXACT original captured { title, body } (NOT modified text!)
    await page.getByTestId('work-kc-retry-approve-dlv_retry_approve').click();
    await page
      .getByTestId('work-kc-approved-banner-dlv_retry_approve')
      .waitFor({ state: 'visible' });
    const replayedApproveCall = fixture.calls.approvePosts.at(-1);
    assert.equal(replayedApproveCall.deliveryId, 'dlv_retry_approve');
    assert.deepEqual(
      replayedApproveCall.body,
      { title: capturedApproveTitle, body: capturedApproveBody },
      'Retry exact approval MUST send original captured payload, not modified editor text',
    );
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_retry_approve').innerText()).trim(),
      'know_idemp_1',
    );
    assert.equal(await page.getByTestId('work-kc-uncertain-banner-dlv_retry_approve').count(), 0);
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY),
      null,
      'Successful idempotent approval replay must clear sessionStorage entry',
    );

    // Reject hitting 503 STORE_ERROR -> uncertain retry banner -> Retry rejection -> sends "{}" -> rejected & clears storage
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-kc-reject-btn-dlv_retry_reject').click();
      await page
        .getByTestId('work-kc-uncertain-banner-dlv_retry_reject')
        .waitFor({ state: 'visible' });
    });
    const storedAfterReject503 = await page.evaluate(
      (k) => JSON.parse(window.sessionStorage.getItem(k) || 'null'),
      PENDING_STORAGE_KEY,
    );
    assert.ok(
      Array.isArray(storedAfterReject503) &&
        storedAfterReject503.some(
          (item) => item.deliveryId === 'dlv_retry_reject' && item.kind === 'reject',
        ),
      'expected persisted pending reject entry in sessionStorage',
    );

    await page.getByTestId('work-kc-retry-reject-dlv_retry_reject').click();
    await page
      .getByTestId('work-kc-rejected-banner-dlv_retry_reject')
      .waitFor({ state: 'visible' });
    const replayedRejectCall = fixture.calls.rejectPosts.at(-1);
    assert.equal(replayedRejectCall.deliveryId, 'dlv_retry_reject');
    assert.equal(replayedRejectCall.rawBody, '{}');
    assert.equal(await page.getByTestId('work-kc-uncertain-banner-dlv_retry_reject').count(), 0);
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY),
      null,
      'Successful idempotent rejection retry must clear sessionStorage entry',
    );
    console.log(
      '[pass][FIXTURE] 6. Idempotent retry across 503 + reload (Approve captured payload replay after edit & Reject replay + sessionStorage cleanup) verified',
    );

    // =========================================================================
    // 7. Pagination (beforeId / nextBeforeId), Silent Refresh Preservation & Filtering
    // =========================================================================
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-card-dlv_page2_approved').count(), 0);

    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_page2_approved').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_page2_stale').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-load-more-knowledge-candidates-btn').count(),
      0,
      'Load more button must disappear when nextBeforeId is empty',
    );
    assert.ok(
      fixture.calls.candidateListGets.some(
        (c) => c.projectId === 'prj_main' && c.beforeId === 'dlv_rejected_preloaded',
      ),
      'Expected GET /knowledge-candidates?beforeId=dlv_rejected_preloaded',
    );

    // Verify zero duplicate cards across pages
    const loadedCardIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="work-kc-card-"]')).map((el) =>
        el.getAttribute('data-testid'),
      ),
    );
    assert.equal(
      new Set(loadedCardIds).size,
      loadedCardIds.length,
      `Duplicate candidate cards detected after pagination: ${JSON.stringify(loadedCardIds)}`,
    );
    assert.equal(loadedCardIds.length, 13);

    // Silent workspace refresh preserves already-loaded page 2 items!
    const getsBeforeWorkspaceRefresh = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-refresh-btn').click();
    await waitUntil(() => fixture.calls.candidateListGets.length > getsBeforeWorkspaceRefresh);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      await page.getByTestId('work-kc-card-dlv_page2_approved').count(),
      1,
      'Silent workspace refresh must preserve already-paginated page 2 candidates',
    );
    assert.equal(await page.getByTestId('work-kc-card-dlv_page2_stale').count(), 1);

    // Verify status filter pills (all, pending_current, pending_stale, approved, rejected) & exact counts
    // Expected counts across all 13 loaded candidates in prj_main:
    // - pending_current (2): dlv_rerender_dirty, dlv_rerender_pristine
    // - pending_stale (2): dlv_stale_runtime, dlv_page2_stale
    // - approved (5): dlv_approve_1, dlv_decided_runtime, dlv_retry_approve, dlv_approved_preloaded, dlv_page2_approved
    // - rejected (4): dlv_reject_1, dlv_stale_preloaded, dlv_retry_reject, dlv_rejected_preloaded
    const expectedCounts = {
      all: 13,
      pending_current: 2,
      pending_stale: 2,
      approved: 5,
      rejected: 4,
    };
    for (const [bucket, expectedCount] of Object.entries(expectedCounts)) {
      const pill = page.getByTestId(`work-kc-filter-${bucket}`);
      const pillText = (await pill.innerText()).trim();
      assert.ok(
        pillText.endsWith(String(expectedCount)),
        `Filter pill ${bucket} expected count ${expectedCount}, got "${pillText}"`,
      );
      await pill.click();
      const renderedCards = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid^="work-kc-card-"]')).map((el) => ({
          id: el.getAttribute('data-testid'),
          bucket: el.getAttribute('data-candidate-bucket'),
        })),
      );
      assert.equal(
        renderedCards.length,
        expectedCount,
        `Filter ${bucket} expected ${expectedCount} cards, got ${renderedCards.length}`,
      );
      if (bucket !== 'all') {
        for (const card of renderedCards) {
          assert.equal(card.bucket, bucket, `Card ${card.id} had wrong bucket under ${bucket}`);
        }
      }
    }
    await page.getByTestId('work-kc-filter-all').click();
    console.log(
      '[pass][FIXTURE] 7. Pagination (beforeId / nextBeforeId), silent refresh preservation & status filter pills + counts verified',
    );

    // =========================================================================
    // 8. Response Cancellation / Generation Guards on Rapid Project Switches
    // =========================================================================
    // 8a. Slow initial GET on prj_slow_a -> immediately switch to prj_fast_b -> release prj_slow_a
    fixture.faults.holdListGetForProject = 'prj_slow_a';
    await page.getByTestId('work-project-item-prj_slow_a').click();
    await waitUntil(
      () => fixture.faults.heldListGetResolvers.length > 0,
      'Expected slow GET for prj_slow_a to be held',
    );

    fixture.faults.holdListGetForProject = null;
    await page.getByTestId('work-project-item-prj_fast_b').click();
    await page.getByTestId('work-kc-card-dlv_fast_b_1').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_fast_b_2').waitFor({ state: 'visible' });

    // Release delayed prj_slow_a response
    for (const resolve of fixture.faults.heldListGetResolvers.splice(0)) resolve();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('work-kc-card-dlv_slow_a_1').count(), 0);
    assert.equal(await page.getByTestId('work-kc-card-dlv_slow_a_2').count(), 0);
    assert.equal(await page.getByTestId('work-kc-card-dlv_fast_b_1').count(), 1);
    assert.equal(await page.getByTestId('work-kc-card-dlv_fast_b_2').count(), 1);

    // 8b. Slow Load more (beforeId) on prj_slow_a -> switch immediately to prj_fast_b -> release page 2
    await page.getByTestId('work-project-item-prj_slow_a').click();
    await page.getByTestId('work-kc-card-dlv_slow_a_1').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    fixture.faults.holdLoadMoreGetForProject = 'prj_slow_a';
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await waitUntil(
      () => fixture.faults.heldLoadMoreResolvers.length > 0,
      'Expected slow beforeId GET for prj_slow_a to be held',
    );

    fixture.faults.holdLoadMoreGetForProject = null;
    await page.getByTestId('work-project-item-prj_fast_b').click();
    await page.getByTestId('work-kc-card-dlv_fast_b_1').waitFor({ state: 'visible' });

    // Release delayed page-2 response from prj_slow_a
    for (const resolve of fixture.faults.heldLoadMoreResolvers.splice(0)) resolve();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      await page.getByTestId('work-kc-card-dlv_slow_a_page2').count(),
      0,
      'Delayed page-2 response from Project A must NOT leak into Project B',
    );
    assert.equal(await page.getByTestId('work-kc-card-dlv_fast_b_1').count(), 1);
    assert.equal(await page.getByTestId('work-kc-card-dlv_fast_b_2').count(), 1);
    console.log(
      '[pass][FIXTURE] 8. Response cancellation & generation guards (slow initial GET & slow Load more beforeId across Project A -> Project B) verified',
    );

    // =========================================================================
    // 9. Archived Read-Only & Older-Hub Plain 404 vs Current-Hub Domain 404
    // =========================================================================
    // 9a. Archived project (read-only across all 4 buckets + citations + pagination)
    await page.getByTestId('work-project-filter-archived').click();
    await page.getByTestId('work-project-item-prj_archived').click();
    await page.getByTestId('work-kc-archived-notice').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_arch_pending_cur').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_arch_pending_stale').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_arch_approved').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_arch_rejected').waitFor({ state: 'visible' });

    // Citations remain readable on archived project
    await page.getByTestId('work-kc-citations-dlv_arch_approved').waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_arch_approved').innerText()).trim(),
      'know_arch_1',
    );

    // Pagination works on archived project
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_arch_page2').waitFor({ state: 'visible' });

    // ZERO mutation controls or proposal inputs rendered anywhere on archived project!
    assert.equal(await page.locator('[data-testid^="work-kc-approve-btn-"]').count(), 0);
    assert.equal(await page.locator('[data-testid^="work-kc-reject-btn-"]').count(), 0);
    assert.equal(await page.locator('[data-testid^="work-kc-title-input-"]').count(), 0);
    assert.equal(await page.locator('[data-testid^="work-kc-body-input-"]').count(), 0);
    assert.equal(await page.locator('[data-testid^="work-kc-editor-"]').count(), 0);

    // 9b. Older Hub returning plain-text 404 (no JSON code) -> graceful feature-unavailable banner
    await page.getByTestId('work-project-filter-active').click();
    await withExpectedHttpStatuses([404], async () => {
      await page.getByTestId('work-project-item-prj_legacy_hub').click();
      await page.getByTestId('work-kc-unavailable').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('work-kc-error').count(), 0);
    // Requirements & Tasks remain fully usable!
    await page.getByTestId('work-requirement-item-req_leg').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-item-ptk_leg').waitFor({ state: 'visible' });

    // 9c. Current Hub returning JSON 404 { code: 'NOT_FOUND' } -> domain error banner, NOT unavailable
    await withExpectedHttpStatuses([404], async () => {
      await page.getByTestId('work-project-item-prj_404_domain').click();
      await page.getByTestId('work-kc-error').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('work-kc-unavailable').count(), 0);
    assert.equal(
      await page.getByTestId('work-kc-error').getAttribute('data-error-code'),
      'NOT_FOUND',
    );
    console.log(
      '[pass][FIXTURE] 9. Archived read-only (all buckets + citations + pagination + zero mutations), older-Hub plain 404 unavailable vs domain 404 NOT_FOUND verified',
    );

    // =========================================================================
    // 10. Verifier Regressions: Page-2 Conflict Walk, Manual Refresh 503 Error Clear,
    //     Mobile 390x844/390x400 Zero-Clipping, & Logout sessionStorage Purge
    // =========================================================================
    // 10a. Page-2 409 KNOWLEDGE_CANDIDATE_DECIDED walks page 2 & updates the page-2 card
    const slowAList = fixture.candidatesByProject.get('prj_slow_a') || [];
    slowAList.push({
      deliveryId: 'dlv_slow_a_page2_decided',
      taskId: 'ptk_slow_a',
      taskTitle: 'Slow Project Task A',
      runId: 'run_kc_1',
      promptSeq: 4,
      requirementVersion: 0,
      gitHead: 'aaaa111122223333444455556666777788889999',
      evidenceSeq: 14,
      sourceDigest: '9'.repeat(64),
      acceptedAt: fixture.now - 3850,
      current: true,
      state: 'pending',
    });
    fixture.faults.decidedConflictDeliveries.set('dlv_slow_a_page2_decided', 'know_page2_remote');

    await page.getByTestId('work-project-item-prj_slow_a').click();
    await page.getByTestId('work-kc-card-dlv_slow_a_1').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_slow_a_page2_decided').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-toggle-editor-dlv_slow_a_page2_decided').click();
    await page.getByTestId('work-kc-editor-dlv_slow_a_page2_decided').waitFor({ state: 'visible' });

    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_slow_a_page2_decided').click();
      await page.getByTestId('work-kc-card-error-dlv_slow_a_page2_decided').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-kc-card-error-dlv_slow_a_page2_decided').getAttribute('data-error-code'),
      'KNOWLEDGE_CANDIDATE_DECIDED',
    );
    await waitUntil(
      async () =>
        (await page.getByTestId('work-kc-card-dlv_slow_a_page2_decided').getAttribute('data-candidate-state')) ===
        'approved',
      'Page-2 409 DECIDED auto-refresh should walk page 2 and transition card to approved',
    );
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_slow_a_page2_decided').innerText()).trim(),
      'know_page2_remote',
    );

    // 10b. Manual refresh after uncertain 503 commit clears stale red cardError + uncertain banner + editor
    fixture.faults.fail503ApproveOnce.set('dlv_fast_b_1', {
      commitBefore503: true,
      mutateListBefore503: true,
      entryId: 'know_fast_b_503_ok',
    });
    await page.getByTestId('work-project-item-prj_fast_b').click();
    await page.getByTestId('work-kc-editor-dlv_fast_b_1').waitFor({ state: 'visible' });
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_fast_b_1').click();
      await page.getByTestId('work-kc-uncertain-banner-dlv_fast_b_1').waitFor({ state: 'visible' });
      await page.getByTestId('work-kc-card-error-dlv_fast_b_1').waitFor({ state: 'visible' });
    });
    await page.getByTestId('work-kc-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-kc-card-dlv_fast_b_1').getAttribute('data-candidate-state')) ===
        'approved',
      'Manual refresh should resolve committed 503 candidate to approved',
    );
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_fast_b_1').innerText()).trim(),
      'know_fast_b_503_ok',
    );
    assert.equal(
      await page.getByTestId('work-kc-card-error-dlv_fast_b_1').count(),
      0,
      'Stale red 503 cardError alert must clear after manual refresh resolves the candidate',
    );
    assert.equal(await page.getByTestId('work-kc-uncertain-banner-dlv_fast_b_1').count(), 0);
    assert.equal(await page.getByTestId('work-kc-editor-dlv_fast_b_1').count(), 0);

    // 10c. Mobile 390x844 & 390x400 populated-card zero-clipping (proposal badge & 52-char deliveryId)
    const longMobileDeliveryId = 'pdl_mobile_long_identifier_1234567890abcdef12345678';
    const fastBList = fixture.candidatesByProject.get('prj_fast_b') || [];
    fastBList.unshift({
      deliveryId: longMobileDeliveryId,
      taskId: 'ptk_fast_b',
      taskTitle: 'Fast Project Task B Mobile Layout Check',
      runId: 'run_kc_2',
      promptSeq: 9,
      requirementVersion: 0,
      gitHead: 'bbbb111122223333444455556666777788889999',
      evidenceSeq: 29,
      sourceDigest: '8'.repeat(64),
      acceptedAt: fixture.now - 50,
      current: true,
      state: 'pending',
    });

    for (const mobileVp of [
      { width: 390, height: 844, label: 'mobile-390x844' },
      { width: 390, height: 400, label: 'mobile-390x400' },
    ]) {
      await page.setViewportSize({ width: mobileVp.width, height: mobileVp.height });
      await page.getByTestId('work-kc-refresh-btn').click();
      await page.getByTestId(`work-kc-card-${longMobileDeliveryId}`).waitFor({ state: 'visible' });
      await assertNoHorizontalOverflow(page, mobileVp.label);
      const mobileIssues = await page.evaluate((did) => {
        const sec = document.querySelector('[data-testid="work-knowledge-candidates-section"]');
        if (!sec) return [{ reason: 'missing section' }];
        const secRect = sec.getBoundingClientRect();
        const card = document.querySelector(`[data-testid="work-kc-card-${did}"]`);
        if (!card) return [{ reason: 'missing card' }];
        const violations = [];
        for (const el of card.querySelectorAll('.work-badge, button, a, .work-code-wrap')) {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (r.right > secRect.right + 1.5 || r.left < secRect.left - 1.5) {
            violations.push({
              testId: el.getAttribute('data-testid') || el.className,
              left: Math.round(r.left),
              right: Math.round(r.right),
              secLeft: Math.round(secRect.left),
              secRight: Math.round(secRect.right),
            });
          }
        }
        return violations;
      }, longMobileDeliveryId);
      assert.deepEqual(
        mobileIssues,
        [],
        `${mobileVp.label} clipped badges/controls inside knowledge candidate card: ${JSON.stringify(mobileIssues)}`,
      );
    }

    // 10d. Logout purges persisted pending knowledge candidate approval from sessionStorage
    await page.setViewportSize({ width: 1440, height: 900 });
    fixture.faults.fail503ApproveOnce.set(longMobileDeliveryId, {
      commitBefore503: false,
      entryId: 'know_unused',
    });
    await page.getByTestId(`work-kc-toggle-editor-${longMobileDeliveryId}`).click();
    await page.getByTestId(`work-kc-editor-${longMobileDeliveryId}`).waitFor({ state: 'visible' });
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId(`work-kc-approve-btn-${longMobileDeliveryId}`).click();
      await page.getByTestId(`work-kc-uncertain-banner-${longMobileDeliveryId}`).waitFor({ state: 'visible' });
    });
    const beforeLogoutRaw = await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY);
    assert.ok(beforeLogoutRaw && beforeLogoutRaw.includes(longMobileDeliveryId), 'Expected pending storage entry before logout');

    await page.getByTestId('work-surface-chat').click();
    await page.getByRole('button', { name: 'Settings' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Logout' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Logout' }).click();
    await waitUntil(
      async () =>
        (await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY)) === null,
      'Logout must clear codexBridge.projectKnowledgeCandidatePending.v1:usr_qa from sessionStorage',
    );
    console.log(
      '[pass][FIXTURE] 10. Verifier regressions (page-2 409 walk, manual refresh clears 503 alert, mobile 390x844/390x400 zero-clipping, logout sessionStorage purge) verified',
    );

    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `Unexpected console errors: ${JSON.stringify(unexpectedConsoleErrors)}`,
    );
    console.log(
      '[PASS] PB-11 KRV-025.2 Delivery Knowledge Candidates desktop browser suite passed completely.',
    );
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
