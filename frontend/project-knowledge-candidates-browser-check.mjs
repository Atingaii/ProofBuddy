import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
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
//  10-15. Verifier regressions, authoritative 409 consumption, strict 200 guards (including
//      empty-page-with-nonempty-cursor rejection), exact 50-item boundary, deep 13-page conflicts,
//      and concurrent silent refresh + Load more.
//  16. P1-5 concurrent non-overlapping >= 50 item silent refresh + Load more in BOTH arrival orders
//      (real 50-item page size, 100 -> 160 items, 1440x900 & 1024x768, canonical detached placement).
//  17. P2-6 collapsed-card in-flight Reject preservation across non-overlapping silent refresh &
//      manual refresh, canonical placement (never index 0), & refreshCandidateAcrossPages cursor
//      advancement (3-page walk without duplicate Page-2 refetch & final-page Load more removal).
//  18. P1-2 same-account in-flight retry preservation (Work->Chat, project switch, reload) and
//      delayed uncertain mutation (503 & malformed 200 {} / HTML) non-resurrection after Logout
//      at both 1440x900 and 1024x768.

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

async function getRenderedCandidateIds(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('article[data-testid^="work-kc-card-"]')).map((el) =>
      (el.getAttribute('data-testid') || '').replace(/^work-kc-card-/, ''),
    ),
  );
}

async function ensureWorkSidebarOpen(page) {
  const surfaceChat = page.getByTestId('work-surface-chat');
  if (!(await surfaceChat.isVisible())) {
    await page.getByTestId('work-desktop-sidebar-toggle').click();
    await surfaceChat.waitFor({ state: 'visible' });
  }
}

async function selectWorkProject(page, projectId) {
  await ensureWorkSidebarOpen(page);
  await page.getByTestId(`work-project-item-${projectId}`).click();
}

async function getAllSessionStorageSnapshot(page) {
  return page.evaluate(() => {
    const entries = {};
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key !== null) {
        entries[key] = window.sessionStorage.getItem(key);
      }
    }
    return entries;
  });
}

async function loginViaUi(page, username = 'qaowner', password = 'qa-test-password') {
  await page.locator('#username').waitFor({ state: 'visible' });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('form button[type="submit"]').click();
  await page.getByTestId('sidebar-work-btn').waitFor({ state: 'visible' });
}

async function logoutViaChatSettingsUi(page) {
  await ensureWorkSidebarOpen(page);
  await page.getByTestId('work-surface-chat').click();
  await page.getByRole('button', { name: 'Settings' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Logout' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Logout' }).click();
  await page.locator('#username').waitFor({ state: 'visible' });
}

function createFixtureBackend() {
  const now = 1764600000;
  let seq = 100;
  let loggedIn = true;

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
    {
      id: 'prj_conflicts',
      name: 'Conflict & Legacy Compatibility Project',
      description: 'Exercises Go 409 authoritative candidate consumption, dirty/pristine stale drafts, and legacy 409 lock.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 7200,
    },
    {
      id: 'prj_strict200',
      name: 'Strict 200 Guard Project',
      description: 'Exercises malformed 200 responses on approve, reject, list refresh, and Load more.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 7400,
    },
    {
      id: 'prj_boundary_50',
      name: 'Exact 50 Boundary Project',
      description: '50 total candidates + 1 newly arrived delivery on silent refresh.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 7600,
    },
    {
      id: 'prj_boundary_60',
      name: 'Exact 60 Boundary Project',
      description: '60 total candidates (50 loaded, cursor = #50) + 1 newly arrived delivery.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 7800,
    },
    {
      id: 'prj_deep_pages',
      name: 'Deep 13-Page Conflict Project',
      description: 'Loads 13 pages and triggers Go 409 STALE & DECIDED on pages 12 & 13 with 0 page-walk GETs.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 8000,
    },
    {
      id: 'prj_concurrent_a',
      name: 'Concurrent Refresh + Load More A',
      description: 'Silent refresh completes while Load more is held.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 8200,
    },
    {
      id: 'prj_concurrent_b',
      name: 'Concurrent Refresh + Load More B',
      description: 'Load more completes while silent refresh with 1 new delivery is held.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 8400,
    },
    {
      id: 'prj_p15_order1',
      name: 'Non-Overlapping Pagination Order 1',
      description: 'Real 50-item page size: 100 initial + 60 new deliveries with silent refresh completing before held Load more.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 8600,
    },
    {
      id: 'prj_p15_order2',
      name: 'Non-Overlapping Pagination Order 2',
      description: 'Real 50-item page size: 100 initial + 60 new deliveries with Load more completing before held silent refresh.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 8800,
    },
    {
      id: 'prj_p26_inflight',
      name: 'Collapsed In-Flight Reject Project',
      description: 'Preserves collapsed Page-2 in-flight reject across non-overlapping silent refresh and manual refresh.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 9000,
    },
    {
      id: 'prj_p26_walk',
      name: 'Page Walk Cursor Project',
      description: 'Verifies refreshCandidateAcrossPages advances nextBeforeId cleanly across 3 pages without duplicate fetches.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 9200,
    },
    {
      id: 'prj_p26_walk_end',
      name: 'Page Walk Final Page Project',
      description: 'Verifies refreshCandidateAcrossPages clears Load more immediately when walking reaches the final page.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 9400,
    },
    {
      id: 'prj_p12_auth',
      name: 'Auth Retry Isolation Project',
      description: 'Exercises same-account in-flight preservation and post-logout non-resurrection of private approval drafts.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 9600,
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

  function makeCandidate(deliveryId, index, overrides = {}) {
    const hex = index.toString(16).padStart(4, '0');
    return {
      deliveryId,
      taskId: overrides.taskId || `ptk_gen_${hex}`,
      taskTitle: overrides.taskTitle || `Generated Task ${deliveryId}`,
      runId: overrides.runId || 'run_kc_1',
      promptSeq: overrides.promptSeq ?? index,
      requirementVersion: overrides.requirementVersion ?? 0,
      gitHead: overrides.gitHead || `${hex.repeat(10)}`.slice(0, 40),
      evidenceSeq: overrides.evidenceSeq ?? index + 10,
      sourceDigest: overrides.sourceDigest || `${hex.repeat(16)}`.slice(0, 64),
      acceptedAt: overrides.acceptedAt ?? now - index * 10,
      current: overrides.current ?? true,
      state: overrides.state ?? 'pending',
      ...(overrides.requirementId ? { requirementId: overrides.requirementId } : {}),
      ...(overrides.entryId ? { entryId: overrides.entryId } : {}),
      ...(overrides.decidedAt ? { decidedAt: overrides.decidedAt } : {}),
    };
  }

  candidatesByProject.set('prj_conflicts', [
    makeCandidate('dlv_c_stale_pristine', 1, { taskTitle: 'Stale Pristine Draft Task' }),
    makeCandidate('dlv_c_stale_dirty', 2, { taskTitle: 'Stale Dirty Draft Task' }),
    makeCandidate('dlv_c_refresh_dirty', 3, { taskTitle: 'Silent Refresh Stale Dirty Task' }),
    makeCandidate('dlv_c_refresh_pristine', 4, { taskTitle: 'Silent Refresh Stale Pristine Task' }),
    makeCandidate('dlv_c_decided_go', 5, { taskTitle: 'Go 409 Decided Authoritative Task' }),
    makeCandidate('dlv_c_decided_legacy_held', 6, { taskTitle: 'Legacy 409 Decided Held Fallback Task' }),
    makeCandidate('dlv_c_decided_legacy_503', 7, { taskTitle: 'Legacy 409 Decided 503 Fallback Task' }),
  ]);

  candidatesByProject.set('prj_strict200', [
    makeCandidate('dlv_s200_app_html', 1, { taskTitle: 'Strict 200 Approve HTML Task' }),
    makeCandidate('dlv_s200_app_empty', 2, { taskTitle: 'Strict 200 Approve Empty Task' }),
    makeCandidate('dlv_s200_app_wrong_id', 3, { taskTitle: 'Strict 200 Approve Wrong ID Task' }),
    makeCandidate('dlv_s200_app_wrong_state', 4, { taskTitle: 'Strict 200 Approve Wrong State Task' }),
    makeCandidate('dlv_s200_rej_wrong_state', 5, { taskTitle: 'Strict 200 Reject Wrong State Task' }),
    makeCandidate('dlv_s200_rej_html', 6, { taskTitle: 'Strict 200 Reject HTML Task' }),
    makeCandidate('dlv_s200_keep_storage', 7, { taskTitle: 'Strict 200 Keep Storage Task' }),
    // Page 2 items (pageSize = 7)
    makeCandidate('dlv_s200_page2_a', 8, { taskTitle: 'Strict 200 Page 2 Item A' }),
    makeCandidate('dlv_s200_page2_b', 9, { taskTitle: 'Strict 200 Page 2 Item B' }),
  ]);

  candidatesByProject.set(
    'prj_boundary_50',
    Array.from({ length: 50 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      return makeCandidate(`dlv_b50_${num}`, idx + 1, {
        taskTitle: `Boundary 50 Item #${num}`,
      });
    }),
  );

  candidatesByProject.set(
    'prj_boundary_60',
    Array.from({ length: 60 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      return makeCandidate(`dlv_b60_${num}`, idx + 1, {
        taskTitle: `Boundary 60 Item #${num}`,
      });
    }),
  );

  candidatesByProject.set(
    'prj_deep_pages',
    Array.from({ length: 39 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      return makeCandidate(`dlv_deep_${num}`, idx + 1, {
        taskTitle: `Deep Page Item #${num}`,
      });
    }),
  );

  candidatesByProject.set(
    'prj_concurrent_a',
    Array.from({ length: 8 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      return makeCandidate(`dlv_conca_${num}`, idx + 1, {
        taskTitle: `Concurrent A Item #${num}`,
      });
    }),
  );

  candidatesByProject.set(
    'prj_concurrent_b',
    Array.from({ length: 8 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      return makeCandidate(`dlv_concb_${num}`, idx + 1, {
        taskTitle: `Concurrent B Item #${num}`,
      });
    }),
  );

  function makeDescendingRange(prefix, highNum, lowNum, padWidth = 3, titlePrefix = 'Item', perItemOverride = null) {
    const items = [];
    for (let num = highNum; num >= lowNum; num -= 1) {
      const label = String(num).padStart(padWidth, '0');
      const deliveryId = `${prefix}${label}`;
      const extra = perItemOverride ? perItemOverride(num, deliveryId) || {} : {};
      items.push(
        makeCandidate(deliveryId, num, {
          taskTitle: `${titlePrefix} #${label}`,
          acceptedAt: now - (500 - num) * 10,
          ...extra,
        }),
      );
    }
    return items;
  }

  candidatesByProject.set(
    'prj_p15_order1',
    makeDescendingRange('dlv_p15a_', 100, 1, 3, 'P1-5 Order 1 Delivery'),
  );

  candidatesByProject.set(
    'prj_p15_order2',
    makeDescendingRange('dlv_p15b_', 100, 1, 3, 'P1-5 Order 2 Delivery'),
  );

  candidatesByProject.set(
    'prj_p26_inflight',
    makeDescendingRange('dlv_p26c_', 20, 1, 3, 'P2-6 In-Flight Delivery'),
  );

  candidatesByProject.set(
    'prj_p26_walk',
    makeDescendingRange('dlv_p26w_', 8, 1, 2, 'P2-6 Walk Delivery'),
  );

  candidatesByProject.set(
    'prj_p26_walk_end',
    makeDescendingRange('dlv_p26e_', 6, 1, 2, 'P2-6 Walk End Delivery', (num) =>
      num === 3 ? { current: false } : {},
    ),
  );

  candidatesByProject.set('prj_p12_auth', [
    makeCandidate('dlv_p12_same_acct', 1, {
      taskTitle: 'P1-2 Same-Account Retry Preservation Task',
      acceptedAt: now - 100,
    }),
    makeCandidate('dlv_p12_logout_503', 2, {
      taskTitle: 'P1-2 Post-Logout 503 Non-Resurrection Task',
      acceptedAt: now - 200,
    }),
    makeCandidate('dlv_p12_logout_malformed', 3, {
      taskTitle: 'P1-2 Post-Logout Malformed 200 JSON Task',
      acceptedAt: now - 300,
    }),
    makeCandidate('dlv_p12_logout_html', 4, {
      taskTitle: 'P1-2 Post-Logout Malformed 200 HTML Task',
      acceptedAt: now - 400,
    }),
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
    pageSizeByProject: new Map([
      ['prj_main', 11],
      ['prj_slow_a', 2],
      ['prj_archived', 4],
      ['prj_strict200', 7],
      ['prj_boundary_50', 50],
      ['prj_boundary_60', 50],
      ['prj_deep_pages', 3],
      ['prj_concurrent_a', 4],
      ['prj_concurrent_b', 4],
      ['prj_p15_order1', 50],
      ['prj_p15_order2', 50],
      ['prj_p26_inflight', 10],
      ['prj_p26_walk', 4],
      ['prj_p26_walk_end', 4],
      ['prj_p12_auth', 50],
    ]),
    // Fault triggers by deliveryId:
    staleConflictDeliveries: new Set([
      'dlv_stale_runtime',
      'dlv_c_stale_pristine',
      'dlv_c_stale_dirty',
      'dlv_deep_34',
    ]),
    decidedConflictDeliveries: new Map([
      ['dlv_decided_runtime', 'know_remote_1'],
      ['dlv_c_decided_go', 'know_go_409_auth'],
      ['dlv_c_decided_legacy_held', 'know_legacy_held_ok'],
      ['dlv_c_decided_legacy_503', 'know_legacy_503_ok'],
      ['dlv_deep_39', 'know_deep_p13_remote'],
    ]),
    // Explicit opt-in ONLY for legacy missing-candidate 409 compatibility tests:
    omitConflictCandidateDeliveries: new Set(),
    archiveConflictDeliveries: new Set(['dlv_arch_conflict_1']),
    fail503ApproveOnce: new Map([
      // Simulates server accepting & committing on first attempt, then returning 503 STORE_ERROR
      // so replay must match the exact captured { title, body } to succeed idempotently!
      ['dlv_retry_approve', { commitBefore503: true, entryId: 'know_idemp_1' }],
    ]),
    fail503RejectOnce: new Set(['dlv_retry_reject']),
    fail503ListOnce: new Set(),
    malformed200ApproveOnce: new Map(),
    malformed200RejectOnce: new Map(),
    malformed200ListOnce: new Map(),
    holdListGetForProject: null,
    heldListGetResolvers: [],
    holdLoadMoreGetForProject: null,
    heldLoadMoreResolvers: [],
    holdApproveDeliveries: new Set(),
    heldApproveResolvers: new Map(),
    holdRejectDeliveries: new Set(),
    heldRejectResolvers: new Map(),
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
      if (!loggedIn) {
        return errorJson(401, 'UNAUTHORIZED', 'authentication required');
      }
      return safeFulfill(route, {
        json: { user: { id: 'usr_qa', username: 'qaowner', role: 'admin' } },
      });
    }
    if (pathname === '/api/login' && method === 'POST') {
      const body = req.postDataJSON();
      assert.ok(
        body && typeof body.username === 'string' && body.username.trim().length > 0,
        'POST /api/login: expected non-empty username',
      );
      assert.ok(
        typeof body.password === 'string' && body.password.length > 0,
        'POST /api/login: expected non-empty password',
      );
      loggedIn = true;
      return safeFulfill(route, {
        json: { user: { id: 'usr_qa', username: 'qaowner', role: 'admin' } },
      });
    }
    if (pathname === '/api/logout' && method === 'POST') {
      loggedIn = false;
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
    // Strict Go wire conformance matching internal/hub/project_knowledge_candidates.go
    // and internal/store/project_knowledge_candidates.go.
    const conflictJson = (deliveryId, code, message, cand) => {
      const payload = { code, message };
      if (!faults.omitConflictCandidateDeliveries.has(deliveryId)) {
        payload.candidate = structuredClone(cand);
      }
      return safeFulfill(route, { status: 409, json: payload });
    };

    const fulfillMalformed200 = (fault, baseCand) => {
      if (fault.kind === 'html') {
        return safeFulfill(route, {
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><body>Proxy Login Required</body></html>',
        });
      }
      if (fault.kind === 'empty') {
        return safeFulfill(route, { status: 200, json: {} });
      }
      if (fault.kind === 'badCandidate') {
        return safeFulfill(route, {
          status: 200,
          json: { candidates: [{ deliveryId: '', taskId: '' }], nextBeforeId: '' },
        });
      }
      if (fault.kind === 'emptyWithCursor') {
        return safeFulfill(route, {
          status: 200,
          json: { candidates: [], nextBeforeId: fault.cursor || 'dlv_bogus_cursor' },
        });
      }
      if (fault.kind === 'wrongDeliveryId') {
        const phantom = {
          ...structuredClone(baseCand),
          deliveryId: fault.phantomDeliveryId || 'dlv_phantom_wrong_id',
          state: fault.phantomState || 'approved',
          ...(fault.phantomState === 'rejected' ? {} : { entryId: 'know_phantom_1' }),
          decidedAt: now + seq++,
        };
        return safeFulfill(route, { status: 200, json: { candidate: phantom } });
      }
      if (fault.kind === 'wrongState') {
        const wrong = {
          ...structuredClone(baseCand),
          state: fault.wrongState || 'rejected',
          decidedAt: now + seq++,
        };
        if (wrong.state === 'approved') {
          wrong.entryId = 'know_wrong_state_1';
        } else {
          delete wrong.entryId;
        }
        return safeFulfill(route, { status: 200, json: { candidate: wrong } });
      }
      return safeFulfill(route, { status: 200, json: {} });
    };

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

      if (faults.fail503ListOnce.has(projectId)) {
        faults.fail503ListOnce.delete(projectId);
        return errorJson(503, 'STORE_ERROR', 'simulated transient 503 on candidate list');
      }

      const listMalformed = faults.malformed200ListOnce.get(projectId);
      if (
        listMalformed &&
        (!listMalformed.onlyLoadMore || Boolean(beforeId)) &&
        (!listMalformed.onlyPage1 || !beforeId)
      ) {
        faults.malformed200ListOnce.delete(projectId);
        return fulfillMalformed200(listMalformed, null);
      }

      const list = candidatesByProject.get(projectId) || [];
      const pageSize = faults.pageSizeByProject.get(projectId) || 50;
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

      // Precedence step 1 (Go handleApproveProjectKnowledgeCandidate): BAD_KNOWLEDGE validation
      const titleBytes = Buffer.byteLength(body.title, 'utf8');
      const bodyBytes = Buffer.byteLength(body.body, 'utf8');
      if (!body.title || titleBytes > 480 || !body.body || bodyBytes > 32768) {
        return errorJson(400, 'BAD_KNOWLEDGE', 'supply a valid title and knowledge body');
      }

      // Precedence step 2 (Go activeProject): project 404 / archived 409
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

      // Precedence step 3 (Go scanProjectKnowledgeCandidate): candidate 404
      const cand = findCandidate(projectId, deliveryId);
      if (!cand) return errorJson(404, 'NOT_FOUND', 'candidate not found');

      if (faults.holdApproveDeliveries.has(deliveryId)) {
        faults.holdApproveDeliveries.delete(deliveryId);
        await new Promise((resolve) => {
          const list = faults.heldApproveResolvers.get(deliveryId) || [];
          list.push(resolve);
          faults.heldApproveResolvers.set(deliveryId, list);
        });
      }

      const malformedApprove = faults.malformed200ApproveOnce.get(deliveryId);
      if (malformedApprove) {
        faults.malformed200ApproveOnce.delete(deliveryId);
        return fulfillMalformed200(malformedApprove, cand);
      }

      // Simulate concurrent remote mutations before applying Go DecideProjectKnowledgeCandidate precedence
      if (faults.decidedConflictDeliveries.has(deliveryId)) {
        const remoteEntryId = faults.decidedConflictDeliveries.get(deliveryId);
        faults.decidedConflictDeliveries.delete(deliveryId);
        cand.state = 'approved';
        cand.entryId = remoteEntryId;
        cand.decidedAt = now + seq++;
      }
      if (faults.staleConflictDeliveries.has(deliveryId)) {
        faults.staleConflictDeliveries.delete(deliveryId);
        cand.current = false;
      }

      // Precedence step 4 (Go DecideProjectKnowledgeCandidate): state !== 'pending' idempotent/decided BEFORE !current stale
      const existingApproved = approvedDecisionTextByDelivery.get(deliveryId);
      if (cand.state !== 'pending') {
        if (cand.state !== 'approved') {
          return conflictJson(
            deliveryId,
            'KNOWLEDGE_CANDIDATE_DECIDED',
            'this knowledge candidate already has a different decision',
            cand,
          );
        }
        if (
          existingApproved &&
          existingApproved.title === body.title &&
          existingApproved.body === body.body
        ) {
          return safeFulfill(route, { status: 200, json: { candidate: structuredClone(cand) } });
        }
        return conflictJson(
          deliveryId,
          'KNOWLEDGE_CANDIDATE_DECIDED',
          'this knowledge candidate already has a different decision',
          cand,
        );
      }
      // Simulated pre-503 committed approval (test 6 reload scenario where list stayed pending until replay)
      if (existingApproved) {
        cand.state = 'approved';
        cand.entryId = existingApproved.entryId;
        cand.decidedAt = existingApproved.decidedAt;
        if (existingApproved.title === body.title && existingApproved.body === body.body) {
          return safeFulfill(route, { status: 200, json: { candidate: structuredClone(cand) } });
        }
        return conflictJson(
          deliveryId,
          'KNOWLEDGE_CANDIDATE_DECIDED',
          'this knowledge candidate already has a different decision',
          cand,
        );
      }

      // Precedence step 5 (Go DecideProjectKnowledgeCandidate): !current stale check
      if (!cand.current) {
        return conflictJson(
          deliveryId,
          'KNOWLEDGE_CANDIDATE_STALE',
          'this delivery belongs to an earlier task requirement version',
          cand,
        );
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

      // Precedence step 6: commit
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

      // Precedence step 1 (Go handleRejectProjectKnowledgeCandidate): exact `{}` validation
      if (rawBody !== '{}') {
        return errorJson(400, 'BAD_REQUEST', 'send an empty JSON object');
      }

      // Precedence step 2 (Go activeProject): project 404 / archived 409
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

      // Precedence step 3 (Go scanProjectKnowledgeCandidate): candidate 404
      const cand = findCandidate(projectId, deliveryId);
      if (!cand) return errorJson(404, 'NOT_FOUND', 'candidate not found');

      if (faults.holdRejectDeliveries.has(deliveryId)) {
        faults.holdRejectDeliveries.delete(deliveryId);
        await new Promise((resolve) => {
          const list = faults.heldRejectResolvers.get(deliveryId) || [];
          list.push(resolve);
          faults.heldRejectResolvers.set(deliveryId, list);
        });
      }

      const malformedReject = faults.malformed200RejectOnce.get(deliveryId);
      if (malformedReject) {
        faults.malformed200RejectOnce.delete(deliveryId);
        return fulfillMalformed200(malformedReject, cand);
      }

      // Simulate concurrent remote decision before Go precedence check
      if (faults.decidedConflictDeliveries.has(deliveryId)) {
        const remoteEntryId = faults.decidedConflictDeliveries.get(deliveryId);
        faults.decidedConflictDeliveries.delete(deliveryId);
        cand.state = 'approved';
        cand.entryId = remoteEntryId;
        cand.decidedAt = now + seq++;
      }

      // Precedence step 4 (Go DecideProjectKnowledgeCandidate): state !== 'pending' idempotent/decided
      if (cand.state !== 'pending') {
        if (cand.state !== 'rejected') {
          return conflictJson(
            deliveryId,
            'KNOWLEDGE_CANDIDATE_DECIDED',
            'this knowledge candidate already has a different decision',
            cand,
          );
        }
        return safeFulfill(route, { status: 200, json: { candidate: structuredClone(cand) } });
      }

      if (faults.fail503RejectOnce.has(deliveryId)) {
        faults.fail503RejectOnce.delete(deliveryId);
        return errorJson(503, 'STORE_ERROR', 'simulated transient 503 on reject');
      }

      // Precedence step 5: commit (rejecting !current stale candidates is explicitly permitted by Go)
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
    makeCandidate,
    makeDescendingRange,
    calls,
    faults,
    isLoggedIn: () => loggedIn,
    handleApi,
    handleWebSocket,
  };
}

async function assertScratchBundleIsolation(serveDir) {
  const indexHtml = await readFile(path.join(serveDir, 'index.html'), 'utf8');
  const htmlEntryFiles = Array.from(
    indexHtml.matchAll(/\/assets\/(index-[^"']+\.js)/g),
    (match) => match[1],
  );
  const assetsDir = path.join(serveDir, 'assets');
  const entries = await readdir(assetsDir);
  const entryJsFiles = htmlEntryFiles.length > 0
    ? htmlEntryFiles
    : entries.filter((name) => /^index-.*\.js$/.test(name));
  assert.ok(
    entryJsFiles.length > 0,
    `Expected at least one entry chunk index-*.js under ${assetsDir}, found: ${JSON.stringify(entries)}`,
  );

  for (const fileName of entryJsFiles) {
    const content = await readFile(path.join(assetsDir, fileName), 'utf8');
    for (const forbidden of [
      'buildKnowledgeCandidateProposalTemplate',
      'parseProjectKnowledgeCandidateListResponse',
      'Invalid knowledge candidate response',
      'Proposal draft (not yet approved project knowledge',
      'INVALID_CANDIDATE_RESPONSE',
    ]) {
      assert.equal(
        content.includes(forbidden),
        false,
        `Entry chunk ${fileName} must NOT bundle projectKnowledgeCandidates symbol/string "${forbidden}"`,
      );
    }
  }

  // Non-vacuous check: verify a lazy chunk (not the entry chunk) actually contains the built KC module.
  const entrySet = new Set(entryJsFiles);
  const lazyJsFiles = entries.filter((name) => name.endsWith('.js') && !entrySet.has(name));
  let foundLazyKcChunk = false;
  for (const fileName of lazyJsFiles) {
    const content = await readFile(path.join(assetsDir, fileName), 'utf8');
    if (
      content.includes('Invalid knowledge candidate response') &&
      content.includes('Proposal draft (not yet approved project knowledge')
    ) {
      foundLazyKcChunk = true;
      break;
    }
  }
  assert.equal(
    foundLazyKcChunk,
    true,
    `Expected a lazy chunk (not entry chunk ${entryJsFiles.join(', ')}) under ${assetsDir} to contain the Knowledge Candidates module`,
  );
  console.log(
    `[pass][FIXTURE] 0. Scratch production bundle isolation verified (entry ${entryJsFiles.join(', ')} excludes Knowledge Candidates module; lazy chunk present)`,
  );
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
    await assertScratchBundleIsolation(serveDir);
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

    // 5b. Runtime Go 409 KNOWLEDGE_CANDIDATE_STALE with authoritative candidate & preserved dirty draft (0 GETs)
    if ((await page.getByTestId('work-kc-editor-dlv_stale_runtime').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_stale_runtime').click();
      await page.getByTestId('work-kc-editor-dlv_stale_runtime').waitFor({ state: 'visible' });
    }
    const stalePreservedTitle = 'Draft Title Preserved On Runtime Stale';
    const stalePreservedBody = 'Draft body text preserved read-only when task revision advances.';
    await page.getByTestId('work-kc-title-input-dlv_stale_runtime').fill(stalePreservedTitle);
    await page.getByTestId('work-kc-body-input-dlv_stale_runtime').fill(stalePreservedBody);

    const getsBefore5bStale = fixture.calls.candidateListGets.length;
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
    assert.equal(await page.getByTestId('work-kc-editor-dlv_stale_runtime').count(), 0);
    await page
      .getByTestId('work-kc-preserved-draft-dlv_stale_runtime')
      .waitFor({ state: 'visible' });
    const preservedDraftText = await page
      .getByTestId('work-kc-preserved-draft-dlv_stale_runtime')
      .innerText();
    assert.ok(preservedDraftText.includes(stalePreservedTitle));
    assert.ok(preservedDraftText.includes(stalePreservedBody));
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBefore5bStale,
      'Go 409 KNOWLEDGE_CANDIDATE_STALE with authoritative candidate must issue 0 GET /knowledge-candidates requests',
    );

    // 5c. Runtime Go 409 KNOWLEDGE_CANDIDATE_DECIDED -> consumes authoritative approved candidate in place (0 GETs)
    const getsBefore5cDecided = fixture.calls.candidateListGets.length;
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
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBefore5cDecided,
      'Go 409 KNOWLEDGE_CANDIDATE_DECIDED with authoritative candidate must issue 0 GET /knowledge-candidates requests',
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
      Array.from(document.querySelectorAll('article[data-testid^="work-kc-card-"]')).map((el) =>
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
        Array.from(document.querySelectorAll('article[data-testid^="work-kc-card-"]')).map((el) => ({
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
    // 11. Go 409 Authoritative Consumption, Pristine vs Dirty Stale Draft Scoping,
    //     & Legacy Missing-Candidate 409 DECIDED Immediate Active-Control Lockdown
    // =========================================================================
    await page.getByTestId('work-project-item-prj_conflicts').click();
    await page.getByTestId('work-kc-card-dlv_c_stale_pristine').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_c_decided_legacy_503').waitFor({ state: 'visible' });

    // 11a. Pristine draft + Go 409 STALE -> 0 GETs, editor closes, NO preserved-draft block rendered
    if ((await page.getByTestId('work-kc-editor-dlv_c_stale_pristine').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_c_stale_pristine').click();
      await page.getByTestId('work-kc-editor-dlv_c_stale_pristine').waitFor({ state: 'visible' });
    }
    const getsBeforePristineStale = fixture.calls.candidateListGets.length;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_c_stale_pristine').click();
      await page.getByTestId('work-kc-card-error-dlv_c_stale_pristine').waitFor({ state: 'visible' });
    });
    await page.getByTestId('work-kc-stale-banner-dlv_c_stale_pristine').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-editor-dlv_c_stale_pristine').count(), 0);
    assert.equal(
      await page.getByTestId('work-kc-preserved-draft-dlv_c_stale_pristine').count(),
      0,
      'Pristine draft must NOT be rendered as a preserved stale draft after 409 STALE',
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBeforePristineStale,
      'Go 409 STALE with authoritative candidate must issue 0 GET /knowledge-candidates requests',
    );

    // 11b. Dirty draft + Go 409 STALE -> 0 GETs, dirty draft preserved read-only
    await page.getByTestId('work-kc-toggle-editor-dlv_c_stale_dirty').click();
    await page.getByTestId('work-kc-editor-dlv_c_stale_dirty').waitFor({ state: 'visible' });
    const scopedDirtyTitle = 'Scoped Dirty Stale Title';
    const scopedDirtyBody = 'Scoped dirty stale body that must NOT leak across project switches.';
    await page.getByTestId('work-kc-title-input-dlv_c_stale_dirty').fill(scopedDirtyTitle);
    await page.getByTestId('work-kc-body-input-dlv_c_stale_dirty').fill(scopedDirtyBody);

    const getsBeforeDirtyStale = fixture.calls.candidateListGets.length;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_c_stale_dirty').click();
      await page.getByTestId('work-kc-card-error-dlv_c_stale_dirty').waitFor({ state: 'visible' });
    });
    await page.getByTestId('work-kc-stale-banner-dlv_c_stale_dirty').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-preserved-draft-dlv_c_stale_dirty').waitFor({ state: 'visible' });
    const dirtyPreserved11 = await page
      .getByTestId('work-kc-preserved-draft-dlv_c_stale_dirty')
      .innerText();
    assert.ok(dirtyPreserved11.includes(scopedDirtyTitle));
    assert.ok(dirtyPreserved11.includes(scopedDirtyBody));
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(fixture.calls.candidateListGets.length, getsBeforeDirtyStale);

    // 11c. Silent refresh transitioning pending_current -> pending_stale closes editors,
    //      preserves dirty draft, and drops pristine draft
    await page.getByTestId('work-kc-toggle-editor-dlv_c_refresh_dirty').click();
    await page.getByTestId('work-kc-editor-dlv_c_refresh_dirty').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-title-input-dlv_c_refresh_dirty').fill('Refresh Dirty Stale Title');
    await page.getByTestId('work-kc-toggle-editor-dlv_c_refresh_pristine').click();
    await page.getByTestId('work-kc-editor-dlv_c_refresh_pristine').waitFor({ state: 'visible' });

    const conflictsList = fixture.candidatesByProject.get('prj_conflicts') || [];
    conflictsList.find((c) => c.deliveryId === 'dlv_c_refresh_dirty').current = false;
    conflictsList.find((c) => c.deliveryId === 'dlv_c_refresh_pristine').current = false;
    await page.getByTestId('work-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId('work-kc-card-dlv_c_refresh_dirty')
          .getAttribute('data-candidate-bucket')) === 'pending_stale' &&
        (await page
          .getByTestId('work-kc-card-dlv_c_refresh_pristine')
          .getAttribute('data-candidate-bucket')) === 'pending_stale',
      'Silent refresh should transition both candidates to pending_stale',
    );
    assert.equal(await page.getByTestId('work-kc-editor-dlv_c_refresh_dirty').count(), 0);
    assert.equal(await page.getByTestId('work-kc-editor-dlv_c_refresh_pristine').count(), 0);
    await page.getByTestId('work-kc-preserved-draft-dlv_c_refresh_dirty').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-kc-preserved-draft-dlv_c_refresh_pristine').count(),
      0,
      'Pristine draft transitioning to pending_stale on silent refresh must NOT render preserved draft',
    );

    // 11d. Dirty stale draft scoping: cleared on project switch and never bleeds into another project
    await page.getByTestId('work-project-item-prj_fast_b').click();
    await page.getByTestId('work-kc-card-dlv_fast_b_1').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-preserved-draft-dlv_c_stale_dirty').count(), 0);
    assert.equal(await page.getByTestId('work-kc-card-dlv_c_stale_dirty').count(), 0);

    await page.getByTestId('work-project-item-prj_conflicts').click();
    await page.getByTestId('work-kc-card-dlv_c_stale_dirty').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-kc-preserved-draft-dlv_c_stale_dirty').count(),
      0,
      'Dirty stale draft must be cleared after switching away and back to the project',
    );

    // 11e. Go 409 DECIDED consumes authoritative candidate in place with 0 GETs
    if ((await page.getByTestId('work-kc-editor-dlv_c_decided_go').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_c_decided_go').click();
      await page.getByTestId('work-kc-editor-dlv_c_decided_go').waitFor({ state: 'visible' });
    }
    await page.getByTestId('work-kc-title-input-dlv_c_decided_go').fill('Conflicting Local Title');
    const getsBeforeGoDecided = fixture.calls.candidateListGets.length;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_c_decided_go').click();
      await page.getByTestId('work-kc-card-error-dlv_c_decided_go').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-kc-card-error-dlv_c_decided_go').getAttribute('data-error-code'),
      'KNOWLEDGE_CANDIDATE_DECIDED',
    );
    await page.getByTestId('work-kc-approved-banner-dlv_c_decided_go').waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_c_decided_go').innerText()).trim(),
      'know_go_409_auth',
    );
    assert.equal(await page.getByTestId('work-kc-approve-btn-dlv_c_decided_go').count(), 0);
    assert.equal(await page.getByTestId('work-kc-reject-btn-dlv_c_decided_go').count(), 0);
    assert.equal(await page.getByTestId('work-kc-editor-dlv_c_decided_go').count(), 0);
    assert.equal(await page.getByTestId('work-kc-proposal-banner-dlv_c_decided_go').count(), 0);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBeforeGoDecided,
      'Go 409 DECIDED with authoritative candidate must issue 0 GET /knowledge-candidates requests',
    );

    // 11f. Legacy missing-candidate 409 DECIDED stops active controls IMMEDIATELY while fallback GET is held
    fixture.faults.omitConflictCandidateDeliveries.add('dlv_c_decided_legacy_held');
    fixture.faults.holdListGetForProject = 'prj_conflicts';
    if ((await page.getByTestId('work-kc-editor-dlv_c_decided_legacy_held').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_c_decided_legacy_held').click();
      await page.getByTestId('work-kc-editor-dlv_c_decided_legacy_held').waitFor({ state: 'visible' });
    }
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_c_decided_legacy_held').click();
      await page
        .getByTestId('work-kc-card-error-dlv_c_decided_legacy_held')
        .waitFor({ state: 'visible' });
      await waitUntil(
        () => fixture.faults.heldListGetResolvers.length > 0,
        'Expected fallback GET for legacy missing-candidate 409 DECIDED to be held',
      );
    });
    // While fallback GET is STILL held, active controls MUST already be stopped!
    assert.equal(await page.getByTestId('work-kc-approve-btn-dlv_c_decided_legacy_held').count(), 0);
    assert.equal(await page.getByTestId('work-kc-reject-btn-dlv_c_decided_legacy_held').count(), 0);
    assert.equal(await page.getByTestId('work-kc-proposal-banner-dlv_c_decided_legacy_held').count(), 0);
    assert.equal(await page.getByTestId('work-kc-editor-dlv_c_decided_legacy_held').count(), 0);
    assert.equal(await page.getByTestId('work-kc-uncertain-banner-dlv_c_decided_legacy_held').count(), 0);
    assert.equal(await page.getByTestId('work-kc-proposal-badge-dlv_c_decided_legacy_held').count(), 0);

    fixture.faults.holdListGetForProject = null;
    for (const resolve of fixture.faults.heldListGetResolvers.splice(0)) resolve();
    await waitUntil(
      async () =>
        (await page
          .getByTestId('work-kc-card-dlv_c_decided_legacy_held')
          .getAttribute('data-candidate-state')) === 'approved',
      'Legacy 409 DECIDED should reconcile to approved once fallback GET finishes',
    );
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_c_decided_legacy_held').innerText()).trim(),
      'know_legacy_held_ok',
    );

    // 11g. Legacy missing-candidate 409 DECIDED keeps active controls stopped even when fallback GET returns 503,
    //      and reconciles cleanly when user clicks conflict Refresh!
    fixture.faults.omitConflictCandidateDeliveries.add('dlv_c_decided_legacy_503');
    fixture.faults.fail503ListOnce.add('prj_conflicts');
    await withExpectedHttpStatuses([409, 503], async () => {
      await page.getByTestId('work-kc-reject-btn-dlv_c_decided_legacy_503').click();
      await page
        .getByTestId('work-kc-card-error-dlv_c_decided_legacy_503')
        .waitFor({ state: 'visible' });
      await page.getByTestId('work-kc-error').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('work-kc-approve-btn-dlv_c_decided_legacy_503').count(), 0);
    assert.equal(await page.getByTestId('work-kc-reject-btn-dlv_c_decided_legacy_503').count(), 0);
    assert.equal(await page.getByTestId('work-kc-proposal-banner-dlv_c_decided_legacy_503').count(), 0);
    assert.equal(await page.getByTestId('work-kc-editor-dlv_c_decided_legacy_503').count(), 0);

    await page.getByTestId('work-kc-card-error-retry-dlv_c_decided_legacy_503').click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId('work-kc-card-dlv_c_decided_legacy_503')
          .getAttribute('data-candidate-state')) === 'approved',
      'Legacy 409 DECIDED should reconcile after retrying failed 503 fallback',
    );
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_c_decided_legacy_503').innerText()).trim(),
      'know_legacy_503_ok',
    );
    console.log(
      '[pass][FIXTURE] 11. Go 409 authoritative consumption (0 GETs), pristine vs dirty stale draft scoping, & legacy missing-candidate 409 DECIDED lockdown (held + 503 fallback) verified',
    );

    // =========================================================================
    // 12. Strict 200 Malformed Responses (HTML, {}, Wrong deliveryId, Wrong state)
    //     on Approve, Reject, List Refresh, & Load More
    // =========================================================================
    await page.getByTestId('work-project-item-prj_strict200').click();
    await page.getByTestId('work-kc-card-dlv_s200_app_html').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    const approveMalformedCases = [
      { id: 'dlv_s200_app_html', fault: { kind: 'html' } },
      { id: 'dlv_s200_app_empty', fault: { kind: 'empty' } },
      {
        id: 'dlv_s200_app_wrong_id',
        fault: { kind: 'wrongDeliveryId', phantomDeliveryId: 'dlv_phantom_wrong_id' },
      },
      { id: 'dlv_s200_app_wrong_state', fault: { kind: 'wrongState', wrongState: 'rejected' } },
    ];
    for (const tc of approveMalformedCases) {
      fixture.faults.malformed200ApproveOnce.set(tc.id, tc.fault);
      if ((await page.getByTestId(`work-kc-editor-${tc.id}`).count()) === 0) {
        await page.getByTestId(`work-kc-toggle-editor-${tc.id}`).click();
        await page.getByTestId(`work-kc-editor-${tc.id}`).waitFor({ state: 'visible' });
      }
      const expectedTitle = `Strict 200 Title ${tc.id}`;
      const expectedBody = `Strict 200 verified body for ${tc.id}.`;
      await page.getByTestId(`work-kc-title-input-${tc.id}`).fill(expectedTitle);
      await page.getByTestId(`work-kc-body-input-${tc.id}`).fill(expectedBody);

      await page.getByTestId(`work-kc-approve-btn-${tc.id}`).click();
      await page.getByTestId(`work-kc-card-error-${tc.id}`).waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId(`work-kc-card-error-${tc.id}`).getAttribute('data-error-code'),
        'INVALID_CANDIDATE_RESPONSE',
        `Approve malformed (${tc.fault.kind}) must surface INVALID_CANDIDATE_RESPONSE`,
      );
      await page.getByTestId(`work-kc-uncertain-banner-${tc.id}`).waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId(`work-kc-card-${tc.id}`).getAttribute('data-candidate-state'),
        'pending',
      );
      assert.equal(await page.getByTestId(`work-kc-editor-${tc.id}`).count(), 1);
      assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 7);
      assert.equal(await page.getByTestId('work-kc-card-dlv_phantom_wrong_id').count(), 0);

      const stored = await page.evaluate(
        (k) => JSON.parse(window.sessionStorage.getItem(k) || 'null'),
        PENDING_STORAGE_KEY,
      );
      assert.ok(
        Array.isArray(stored) &&
          stored.some(
            (entry) =>
              entry.deliveryId === tc.id &&
              entry.kind === 'approve' &&
              entry.payload?.title === expectedTitle &&
              entry.payload?.body === expectedBody,
          ),
        `Malformed 200 approve (${tc.fault.kind}) must retain sessionStorage retry entry`,
      );

      // Subsequent retry recovers cleanly
      await page.getByTestId(`work-kc-retry-approve-${tc.id}`).click();
      await page.getByTestId(`work-kc-approved-banner-${tc.id}`).waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId(`work-kc-uncertain-banner-${tc.id}`).count(), 0);
      assert.equal(await page.getByTestId(`work-kc-card-error-${tc.id}`).count(), 0);
    }

    // Reject malformed 200 (wrong state & proxy HTML) -> INVALID_CANDIDATE_RESPONSE, storage retained, retry recovers
    for (const tc of [
      { id: 'dlv_s200_rej_wrong_state', fault: { kind: 'wrongState', wrongState: 'approved' } },
      { id: 'dlv_s200_rej_html', fault: { kind: 'html' } },
    ]) {
      fixture.faults.malformed200RejectOnce.set(tc.id, tc.fault);
      await page.getByTestId(`work-kc-reject-btn-${tc.id}`).click();
      await page.getByTestId(`work-kc-card-error-${tc.id}`).waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId(`work-kc-card-error-${tc.id}`).getAttribute('data-error-code'),
        'INVALID_CANDIDATE_RESPONSE',
      );
      await page.getByTestId(`work-kc-uncertain-banner-${tc.id}`).waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId(`work-kc-card-${tc.id}`).getAttribute('data-candidate-state'),
        'pending',
      );
      assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 7);
      const stored = await page.evaluate(
        (k) => JSON.parse(window.sessionStorage.getItem(k) || 'null'),
        PENDING_STORAGE_KEY,
      );
      assert.ok(
        Array.isArray(stored) &&
          stored.some((entry) => entry.deliveryId === tc.id && entry.kind === 'reject'),
        `Malformed 200 reject (${tc.fault.kind}) must retain sessionStorage retry entry`,
      );
      await page.getByTestId(`work-kc-retry-reject-${tc.id}`).click();
      await page.getByTestId(`work-kc-rejected-banner-${tc.id}`).waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId(`work-kc-uncertain-banner-${tc.id}`).count(), 0);
    }

    // Seed a pending reject in sessionStorage on dlv_s200_keep_storage so we prove list/Load more malformed 200s
    // preserve BOTH the rendered list AND sessionStorage!
    fixture.faults.fail503RejectOnce.add('dlv_s200_keep_storage');
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-kc-reject-btn-dlv_s200_keep_storage').click();
      await page.getByTestId('work-kc-uncertain-banner-dlv_s200_keep_storage').waitFor({ state: 'visible' });
    });

    // Silent list refresh returning 200 {} -> INVALID_CANDIDATE_RESPONSE, list NOT wiped, storage intact
    fixture.faults.malformed200ListOnce.set('prj_strict200', { kind: 'empty', onlyPage1: true });
    await page.getByTestId('work-refresh-btn').click();
    await page.getByTestId('work-kc-error').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-kc-error').getAttribute('data-error-code'),
      'INVALID_CANDIDATE_RESPONSE',
    );
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 7);
    assert.ok(
      (await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY))?.includes(
        'dlv_s200_keep_storage',
      ),
    );

    // Manual list refresh returning 200 HTML -> INVALID_CANDIDATE_RESPONSE, list NOT wiped, storage intact
    fixture.faults.malformed200ListOnce.set('prj_strict200', { kind: 'html', onlyPage1: true });
    await page.getByTestId('work-kc-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-kc-error').getAttribute('data-error-code')) ===
        'INVALID_CANDIDATE_RESPONSE',
    );
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 7);
    assert.ok(
      (await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY))?.includes(
        'dlv_s200_keep_storage',
      ),
    );

    // Load more returning 200 malformed candidate -> INVALID_CANDIDATE_RESPONSE, list NOT wiped, cursor kept, retry loads page 2
    fixture.faults.malformed200ListOnce.set('prj_strict200', {
      kind: 'badCandidate',
      onlyLoadMore: true,
    });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-error').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-kc-error').getAttribute('data-error-code'),
      'INVALID_CANDIDATE_RESPONSE',
    );
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 7);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 1);
    assert.ok(
      (await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY))?.includes(
        'dlv_s200_keep_storage',
      ),
    );

    // Narrow empty-page-with-nonempty-cursor rejection: { candidates: [], nextBeforeId: 'dlv_bogus_cursor' }
    // on list refresh (1440x900) AND Load more (1024x768) -> INVALID_CANDIDATE_RESPONSE, list NOT wiped,
    // cursor preserved, sessionStorage pending retry intact!
    fixture.faults.malformed200ListOnce.set('prj_strict200', {
      kind: 'emptyWithCursor',
      cursor: 'dlv_bogus_cursor',
      onlyPage1: true,
    });
    const getsBeforeEmptyCursorRefresh = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-refresh-btn').click();
    await waitUntil(() => fixture.calls.candidateListGets.length > getsBeforeEmptyCursorRefresh);
    await page.getByTestId('work-kc-error').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-kc-error').getAttribute('data-error-code'),
      'INVALID_CANDIDATE_RESPONSE',
      'Empty page with non-empty nextBeforeId on list refresh must raise INVALID_CANDIDATE_RESPONSE',
    );
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 7);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 1);
    assert.ok(
      (await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY))?.includes(
        'dlv_s200_keep_storage',
      ),
      'Empty page with non-empty cursor on list refresh must preserve sessionStorage pending retry',
    );
    await assertNoHorizontalOverflow(page, '1440x900 empty-page-with-cursor refresh');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1440x900 empty-page-with-cursor refresh',
    );

    await page.setViewportSize({ width: 1024, height: 768 });
    fixture.faults.malformed200ListOnce.set('prj_strict200', {
      kind: 'emptyWithCursor',
      cursor: 'dlv_bogus_cursor',
      onlyLoadMore: true,
    });
    const getsBeforeEmptyCursorLoadMore = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await waitUntil(() => fixture.calls.candidateListGets.length > getsBeforeEmptyCursorLoadMore);
    await page.getByTestId('work-kc-error').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-kc-error').getAttribute('data-error-code'),
      'INVALID_CANDIDATE_RESPONSE',
      'Empty page with non-empty nextBeforeId on Load more must raise INVALID_CANDIDATE_RESPONSE',
    );
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 7);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 1);
    assert.ok(
      (await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY))?.includes(
        'dlv_s200_keep_storage',
      ),
      'Empty page with non-empty cursor on Load more must preserve sessionStorage pending retry',
    );
    await assertNoHorizontalOverflow(page, '1024x768 empty-page-with-cursor Load more');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1024x768 empty-page-with-cursor Load more',
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await ensureWorkSidebarOpen(page);

    // Retry Load more -> clean 200 appends page 2 cleanly and clears listError
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_s200_page2_b').waitFor({ state: 'visible' });
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 9);
    assert.equal(await page.getByTestId('work-kc-error').count(), 0);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);

    // Cleanly complete pending reject so sessionStorage is empty again
    await page.getByTestId('work-kc-retry-reject-dlv_s200_keep_storage').click();
    await page.getByTestId('work-kc-rejected-banner-dlv_s200_keep_storage').waitFor({ state: 'visible' });
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY),
      null,
    );
    console.log(
      '[pass][FIXTURE] 12. Strict 200 malformed responses (HTML, {}, wrong deliveryId, wrong state, empty-page-with-cursor) on approve, reject, list refresh, & Load more verified',
    );

    // =========================================================================
    // 13. Page-Boundary Silent Refresh with EXACTLY 50 Loaded Candidates
    // =========================================================================
    // 13a. 50 total + 1 newly arrived delivery -> preserves open/dirty card #50, 51 loaded, nextBeforeId === ''
    await page.getByTestId('work-project-item-prj_boundary_50').click();
    await page.getByTestId('work-kc-card-dlv_b50_50').waitFor({ state: 'visible' });
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 50);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);

    await page.getByTestId('work-kc-toggle-editor-dlv_b50_50').click();
    await page.getByTestId('work-kc-editor-dlv_b50_50').waitFor({ state: 'visible' });
    const b50DirtyTitle = 'Boundary 50 Card #50 Dirty Title';
    const b50DirtyBody = 'Boundary 50 card #50 dirty draft preserved across 50+1 silent refresh.';
    await page.getByTestId('work-kc-title-input-dlv_b50_50').fill(b50DirtyTitle);
    await page.getByTestId('work-kc-body-input-dlv_b50_50').fill(b50DirtyBody);

    fixture.candidatesByProject.get('prj_boundary_50').unshift(
      fixture.makeCandidate('dlv_b50_new_00', 0, {
        taskTitle: 'Newly Arrived Boundary 50 Delivery',
        acceptedAt: fixture.now + 50,
      }),
    );
    await page.getByTestId('work-refresh-btn').click();
    await page.getByTestId('work-kc-card-dlv_b50_new_00').waitFor({ state: 'visible' });

    const b50Ids = await page.evaluate(() =>
      Array.from(document.querySelectorAll('article[data-testid^="work-kc-card-"]')).map((el) =>
        el.getAttribute('data-testid'),
      ),
    );
    assert.equal(b50Ids.length, 51, '50 total + 1 new must preserve all 51 cards');
    assert.equal(new Set(b50Ids).size, 51, '50 total + 1 new must have 0 duplicate cards');
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_b50_50').inputValue(), b50DirtyTitle);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_b50_50').inputValue(), b50DirtyBody);
    assert.equal(
      await page.getByTestId('work-load-more-knowledge-candidates-btn').count(),
      0,
      '50 total + 1 new must keep nextBeforeId === "" (no bogus Load more button)',
    );

    // 13b. 60 total (50 loaded, cursor = card #50) + 1 newly arrived delivery -> preserves card #50,
    //      51 loaded, Load more sends OBSERVED GET ?beforeId=dlv_b60_50, loads remaining 10 (61 total, 0 dups)
    await page.getByTestId('work-project-item-prj_boundary_60').click();
    await page.getByTestId('work-kc-card-dlv_b60_50').waitFor({ state: 'visible' });
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 50);
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    await page.getByTestId('work-kc-toggle-editor-dlv_b60_50').click();
    await page.getByTestId('work-kc-editor-dlv_b60_50').waitFor({ state: 'visible' });
    const b60DirtyTitle = 'Boundary 60 Card #50 Dirty Title';
    const b60DirtyBody = 'Boundary 60 card #50 dirty draft preserved across 60+1 refresh & Load more.';
    await page.getByTestId('work-kc-title-input-dlv_b60_50').fill(b60DirtyTitle);
    await page.getByTestId('work-kc-body-input-dlv_b60_50').fill(b60DirtyBody);

    fixture.candidatesByProject.get('prj_boundary_60').unshift(
      fixture.makeCandidate('dlv_b60_new_00', 0, {
        taskTitle: 'Newly Arrived Boundary 60 Delivery',
        acceptedAt: fixture.now + 60,
      }),
    );
    await page.getByTestId('work-refresh-btn').click();
    await page.getByTestId('work-kc-card-dlv_b60_new_00').waitFor({ state: 'visible' });
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 51);
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_b60_50').inputValue(), b60DirtyTitle);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_b60_50').inputValue(), b60DirtyBody);
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    const getsBeforeB60LoadMore = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_b60_60').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeB60LoadMore)
        .some((c) => c.projectId === 'prj_boundary_60' && c.beforeId === 'dlv_b60_50'),
      'Expected observed GET ?beforeId=dlv_b60_50 after 60+1 silent refresh',
    );
    const b60Ids = await page.evaluate(() =>
      Array.from(document.querySelectorAll('article[data-testid^="work-kc-card-"]')).map((el) =>
        el.getAttribute('data-testid'),
      ),
    );
    assert.equal(b60Ids.length, 61, 'Expected all 61 candidates after loading remaining 10 items');
    assert.equal(new Set(b60Ids).size, 61, 'Expected 0 duplicate cards across 61 items');
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_b60_50').inputValue(), b60DirtyTitle);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);
    console.log(
      '[pass][FIXTURE] 13. Exact 50-item boundary silent refreshes (50+1 no bogus Load more & 60+1 observed ?beforeId=card_50 -> 61 total) verified',
    );

    // =========================================================================
    // 14. Page 12+ Conflicts (13 Pages Loaded, Every beforeId Observed,
    //     Go 409 STALE & DECIDED on Page 12/13 with 0 GETs)
    // =========================================================================
    await page.getByTestId('work-project-item-prj_deep_pages').click();
    await page.getByTestId('work-kc-card-dlv_deep_03').waitFor({ state: 'visible' });
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 3);

    for (let pageNum = 2; pageNum <= 13; pageNum += 1) {
      const expectedBeforeId = `dlv_deep_${String((pageNum - 1) * 3).padStart(2, '0')}`;
      const expectedLastOnPage = `dlv_deep_${String(pageNum * 3).padStart(2, '0')}`;
      const getsBeforePage = fixture.calls.candidateListGets.length;
      await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
      await page.getByTestId(`work-kc-card-${expectedLastOnPage}`).waitFor({ state: 'visible' });
      assert.ok(
        fixture.calls.candidateListGets
          .slice(getsBeforePage)
          .some((c) => c.projectId === 'prj_deep_pages' && c.beforeId === expectedBeforeId),
        `Expected observed Load more GET ?beforeId=${expectedBeforeId} for page ${pageNum}`,
      );
      assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), pageNum * 3);
    }
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);

    // Page 12 (dlv_deep_34): dirty draft + Go 409 STALE -> immediate in-place update, preserved dirty draft, 0 GETs
    await page.getByTestId('work-kc-toggle-editor-dlv_deep_34').click();
    await page.getByTestId('work-kc-editor-dlv_deep_34').waitFor({ state: 'visible' });
    const deepStaleTitle = 'Page 12 Dirty Draft Preserved';
    const deepStaleBody = 'Page 12 dirty body preserved immediately without any page walk.';
    await page.getByTestId('work-kc-title-input-dlv_deep_34').fill(deepStaleTitle);
    await page.getByTestId('work-kc-body-input-dlv_deep_34').fill(deepStaleBody);

    const getsBeforeDeepStale = fixture.calls.candidateListGets.length;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_deep_34').click();
      await page.getByTestId('work-kc-card-error-dlv_deep_34').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-kc-card-dlv_deep_34').getAttribute('data-candidate-bucket'),
      'pending_stale',
    );
    assert.equal(await page.getByTestId('work-kc-editor-dlv_deep_34').count(), 0);
    await page.getByTestId('work-kc-preserved-draft-dlv_deep_34').waitFor({ state: 'visible' });
    const deepPreservedText = await page.getByTestId('work-kc-preserved-draft-dlv_deep_34').innerText();
    assert.ok(deepPreservedText.includes(deepStaleTitle));
    assert.ok(deepPreservedText.includes(deepStaleBody));
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBeforeDeepStale,
      'Page-12 Go 409 STALE must trigger 0 GET /knowledge-candidates requests',
    );

    // Page 13 (dlv_deep_39): Go 409 DECIDED -> immediate in-place approved state, stopped controls, 0 GETs
    const getsBeforeDeepDecided = fixture.calls.candidateListGets.length;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-reject-btn-dlv_deep_39').click();
      await page.getByTestId('work-kc-card-error-dlv_deep_39').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-kc-card-dlv_deep_39').getAttribute('data-candidate-state'),
      'approved',
    );
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_deep_39').innerText()).trim(),
      'know_deep_p13_remote',
    );
    assert.equal(await page.getByTestId('work-kc-approve-btn-dlv_deep_39').count(), 0);
    assert.equal(await page.getByTestId('work-kc-reject-btn-dlv_deep_39').count(), 0);
    assert.equal(await page.getByTestId('work-kc-proposal-banner-dlv_deep_39').count(), 0);
    assert.equal(await page.getByTestId('work-kc-editor-dlv_deep_39').count(), 0);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBeforeDeepDecided,
      'Page-13 Go 409 DECIDED must trigger 0 GET /knowledge-candidates requests',
    );
    console.log(
      '[pass][FIXTURE] 14. Deep 13-page load (12 observed beforeId requests) + page 12/13 Go 409 STALE & DECIDED (0 GETs) verified',
    );

    // =========================================================================
    // 15. Concurrent Silent Refresh + Load More in BOTH Completion Orders
    // =========================================================================
    // 15a. Order 1: Silent refresh finishes WHILE Load more is held -> Load more still renders cleanly!
    await page.getByTestId('work-project-item-prj_concurrent_a').click();
    await page.getByTestId('work-kc-card-dlv_conca_04').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    fixture.faults.holdLoadMoreGetForProject = 'prj_concurrent_a';
    const getsBeforeConcALoadMore = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await waitUntil(
      () => fixture.faults.heldLoadMoreResolvers.length > 0,
      'Expected Load more GET for prj_concurrent_a to be held',
    );
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeConcALoadMore)
        .some((c) => c.projectId === 'prj_concurrent_a' && c.beforeId === 'dlv_conca_04'),
      'Expected observed GET ?beforeId=dlv_conca_04 for prj_concurrent_a',
    );

    // Prepend 1 new delivery & run silent refresh while Load more is STILL held
    fixture.candidatesByProject.get('prj_concurrent_a').unshift(
      fixture.makeCandidate('dlv_conca_new', 0, {
        taskTitle: 'Concurrent A New Delivery',
        acceptedAt: fixture.now + 70,
      }),
    );
    await page.getByTestId('work-refresh-btn').click();
    await page.getByTestId('work-kc-card-dlv_conca_new').waitFor({ state: 'visible' });
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 5);

    // Now release held Load more -> page 2 MUST NOT be dropped!
    fixture.faults.holdLoadMoreGetForProject = null;
    for (const resolve of fixture.faults.heldLoadMoreResolvers.splice(0)) resolve();
    await page.getByTestId('work-kc-card-dlv_conca_08').waitFor({ state: 'visible' });
    const concAIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('article[data-testid^="work-kc-card-"]')).map((el) =>
        el.getAttribute('data-testid'),
      ),
    );
    assert.equal(concAIds.length, 9, 'Order 1: expected 9 cards (1 new + 4 page1 + 4 page2)');
    assert.equal(new Set(concAIds).size, 9, 'Order 1: expected 0 duplicates');
    assert.equal(await page.getByTestId('work-kc-card-dlv_conca_new').count(), 1);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);

    // 15b. Order 2: Load more finishes WHILE silent refresh (with 1 new delivery) is held!
    await page.getByTestId('work-project-item-prj_concurrent_b').click();
    await page.getByTestId('work-kc-card-dlv_concb_04').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    fixture.candidatesByProject.get('prj_concurrent_b').unshift(
      fixture.makeCandidate('dlv_concb_new', 0, {
        taskTitle: 'Concurrent B New Delivery',
        acceptedAt: fixture.now + 80,
      }),
    );
    fixture.faults.holdListGetForProject = 'prj_concurrent_b';
    await page.getByTestId('work-refresh-btn').click();
    await waitUntil(
      () => fixture.faults.heldListGetResolvers.length > 0,
      'Expected silent refresh GET for prj_concurrent_b to be held',
    );
    fixture.faults.holdListGetForProject = null;

    // While silent refresh is held, click Load more -> completes FIRST!
    const getsBeforeConcBLoadMore = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_concb_08').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeConcBLoadMore)
        .some((c) => c.projectId === 'prj_concurrent_b' && c.beforeId === 'dlv_concb_04'),
      'Expected observed GET ?beforeId=dlv_concb_04 for prj_concurrent_b',
    );
    assert.equal(await page.locator('article[data-testid^="work-kc-card-"]').count(), 8);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);

    // Now release held silent refresh -> new item arrives AND page 2 stays intact with nextBeforeId === ''!
    for (const resolve of fixture.faults.heldListGetResolvers.splice(0)) resolve();
    await page.getByTestId('work-kc-card-dlv_concb_new').waitFor({ state: 'visible' });
    const concBIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('article[data-testid^="work-kc-card-"]')).map((el) =>
        el.getAttribute('data-testid'),
      ),
    );
    assert.equal(concBIds.length, 9, 'Order 2: expected 9 cards (1 new + 4 page1 + 4 page2)');
    assert.equal(new Set(concBIds).size, 9, 'Order 2: expected 0 duplicates');
    assert.equal(await page.getByTestId('work-kc-card-dlv_concb_08').count(), 1);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);
    console.log(
      '[pass][FIXTURE] 15. Concurrent silent refresh + Load more verified in BOTH completion orders (0 dropped pages, 0 duplicates, exact cursor)',
    );

    // =========================================================================
    // 16. P1-5: Concurrent Non-Overlapping >= 50 Item Silent Refresh + Load More
    //     in BOTH Arrival Orders (Real 50-Item Page Size, 100 -> 160 Items,
    //     1440x900 & 1024x768, Canonical Detached Placement & Re-Integration)
    // =========================================================================
    const expectedRangeIds = (prefix, high, low, pad = 3) => {
      const ids = [];
      for (let num = high; num >= low; num -= 1) {
        ids.push(`${prefix}${String(num).padStart(pad, '0')}`);
      }
      return ids;
    };

    // 16a. Order 1 (1440x900): Silent Page-1 refresh (60 new items) completes BEFORE held old-cursor Load more
    await page.setViewportSize({ width: 1440, height: 900 });
    await selectWorkProject(page, 'prj_p15_order1');
    await page.getByTestId('work-kc-card-dlv_p15a_051').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });
    assert.deepEqual(await getRenderedCandidateIds(page), expectedRangeIds('dlv_p15a_', 100, 51));

    // Close auto-opened pristine editor on #100 so ONLY #055 has a dirty/open draft
    if ((await page.getByTestId('work-kc-editor-dlv_p15a_100').count()) > 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_p15a_100').click();
      await waitUntil(async () => (await page.getByTestId('work-kc-editor-dlv_p15a_100').count()) === 0);
    }

    await page.getByTestId('work-kc-toggle-editor-dlv_p15a_055').click();
    await page.getByTestId('work-kc-editor-dlv_p15a_055').waitFor({ state: 'visible' });
    const p15aDirtyTitle = 'P1-5 Order 1 Dirty Draft #055 Title';
    const p15aDirtyBody = 'P1-5 Order 1 dirty draft body preserved across 60-item non-overlapping refresh.';
    await page.getByTestId('work-kc-title-input-dlv_p15a_055').fill(p15aDirtyTitle);
    await page.getByTestId('work-kc-body-input-dlv_p15a_055').fill(p15aDirtyBody);
    await assertNoHorizontalOverflow(page, '1440x900 P1-5 Order 1 before refresh');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1440x900 P1-5 Order 1 before refresh');

    // Hold old-cursor Load more (?beforeId=dlv_p15a_051)
    fixture.faults.holdLoadMoreGetForProject = 'prj_p15_order1';
    const getsBeforeP15aHold = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await waitUntil(
      () => fixture.faults.heldLoadMoreResolvers.length > 0,
      'Expected P1-5 Order 1 Load more (?beforeId=dlv_p15a_051) to be held',
    );
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeP15aHold)
        .some((c) => c.projectId === 'prj_p15_order1' && c.beforeId === 'dlv_p15a_051'),
      'Expected held Load more request to observe ?beforeId=dlv_p15a_051',
    );

    // Insert 60 new deliveries (160..101) -> total 160 -> silent refresh completes FIRST!
    fixture.candidatesByProject
      .get('prj_p15_order1')
      .unshift(...fixture.makeDescendingRange('dlv_p15a_', 160, 101, 3, 'P1-5 Order 1 Delivery'));
    await page.getByTestId('work-refresh-btn').click();
    await page.getByTestId('work-kc-card-dlv_p15a_160').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_p15a_111').waitFor({ state: 'visible' });

    // Release delayed old-cursor Load more response (050..001, nextBeforeId: '')
    fixture.faults.holdLoadMoreGetForProject = null;
    for (const resolve of fixture.faults.heldLoadMoreResolvers.splice(0)) resolve();
    await new Promise((resolve) => setTimeout(resolve, 180));

    assert.equal(
      await page.getByTestId('work-kc-card-dlv_p15a_050').count(),
      0,
      'Delayed old-cursor Load more (050..001) must NOT overwrite the refreshed tail',
    );
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-load-more-knowledge-candidates-btn').isDisabled(),
      false,
      'Load more button must stay enabled after obsolete old-cursor Load more is cancelled/ignored',
    );
    assert.deepEqual(
      await getRenderedCandidateIds(page),
      [...expectedRangeIds('dlv_p15a_', 160, 111), 'dlv_p15a_055'],
      'After non-overlapping refresh, dlv_p15a_055 must stay AFTER dlv_p15a_111 in exact descending order',
    );
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15a_055').inputValue(), p15aDirtyTitle);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p15a_055').inputValue(), p15aDirtyBody);

    // Walk Load more across 3 remaining pages: ?beforeId=111 -> ?beforeId=061 -> ?beforeId=011
    // Page 2 (110..061): dlv_p15a_055 stays AFTER dlv_p15a_061 (proves P2-6b: NOT stuck at index 50!)
    const getsBeforeP15aP2 = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_p15a_061').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeP15aP2)
        .some((c) => c.projectId === 'prj_p15_order1' && c.beforeId === 'dlv_p15a_111'),
      'Expected observed ?beforeId=dlv_p15a_111 for Page 2',
    );
    const p15aAfterP2 = await getRenderedCandidateIds(page);
    assert.equal(p15aAfterP2.length, 101);
    assert.deepEqual(
      p15aAfterP2,
      [...expectedRangeIds('dlv_p15a_', 160, 61), 'dlv_p15a_055'],
      'After Page 2 (110..061), detached dlv_p15a_055 must sit AFTER dlv_p15a_061 at index 100',
    );
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15a_055').inputValue(), p15aDirtyTitle);

    // Page 3 (060..011): 150 cards, 0 duplicates, dlv_p15a_055 re-integrated at exact index 105!
    const getsBeforeP15aP3 = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_p15a_011').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeP15aP3)
        .some((c) => c.projectId === 'prj_p15_order1' && c.beforeId === 'dlv_p15a_061'),
      'Expected observed ?beforeId=dlv_p15a_061 for Page 3',
    );
    const p15aAfterP3 = await getRenderedCandidateIds(page);
    assert.equal(p15aAfterP3.length, 150);
    assert.equal(new Set(p15aAfterP3).size, 150);
    assert.equal(p15aAfterP3[105], 'dlv_p15a_055', 'dlv_p15a_055 must re-integrate at exact index 105');
    assert.deepEqual(p15aAfterP3, expectedRangeIds('dlv_p15a_', 160, 11));
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15a_055').inputValue(), p15aDirtyTitle);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p15a_055').inputValue(), p15aDirtyBody);

    // Page 4 (010..001): ALL 160 cards in exact descending order 160..001, 0 gaps, 0 duplicates, Load more gone
    const getsBeforeP15aP4 = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_p15a_001').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeP15aP4)
        .some((c) => c.projectId === 'prj_p15_order1' && c.beforeId === 'dlv_p15a_011'),
      'Expected observed ?beforeId=dlv_p15a_011 for Page 4',
    );
    const p15aFinal = await getRenderedCandidateIds(page);
    assert.equal(p15aFinal.length, 160);
    assert.equal(new Set(p15aFinal).size, 160);
    assert.deepEqual(p15aFinal, expectedRangeIds('dlv_p15a_', 160, 1));
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15a_055').inputValue(), p15aDirtyTitle);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p15a_055').inputValue(), p15aDirtyBody);
    await assertNoHorizontalOverflow(page, '1440x900 P1-5 Order 1 final 160 cards');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1440x900 P1-5 Order 1 final 160 cards',
    );

    // 16b. Order 2 (1024x768): Load more completes FIRST while 60-item silent Page-1 refresh is held,
    //      with dirty drafts on BOTH Page-1 (#055) and Page-2 (#020)
    await page.setViewportSize({ width: 1024, height: 768 });
    await selectWorkProject(page, 'prj_p15_order2');
    await page.getByTestId('work-kc-card-dlv_p15b_051').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });
    assert.deepEqual(await getRenderedCandidateIds(page), expectedRangeIds('dlv_p15b_', 100, 51));

    if ((await page.getByTestId('work-kc-editor-dlv_p15b_100').count()) > 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_p15b_100').click();
      await waitUntil(async () => (await page.getByTestId('work-kc-editor-dlv_p15b_100').count()) === 0);
    }

    await page.getByTestId('work-kc-toggle-editor-dlv_p15b_055').click();
    await page.getByTestId('work-kc-editor-dlv_p15b_055').waitFor({ state: 'visible' });
    const p15b055Title = 'P1-5 Order 2 Dirty Draft #055 Title';
    const p15b055Body = 'P1-5 Order 2 Page-1 dirty draft #055 body.';
    await page.getByTestId('work-kc-title-input-dlv_p15b_055').fill(p15b055Title);
    await page.getByTestId('work-kc-body-input-dlv_p15b_055').fill(p15b055Body);
    await assertNoHorizontalOverflow(page, '1024x768 P1-5 Order 2 before refresh');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1024x768 P1-5 Order 2 before refresh');

    // Insert 60 new deliveries (160..101), hold silent Page-1 refresh
    fixture.candidatesByProject
      .get('prj_p15_order2')
      .unshift(...fixture.makeDescendingRange('dlv_p15b_', 160, 101, 3, 'P1-5 Order 2 Delivery'));
    fixture.faults.holdListGetForProject = 'prj_p15_order2';
    await page.getByTestId('work-refresh-btn').click();
    await waitUntil(
      () => fixture.faults.heldListGetResolvers.length > 0,
      'Expected P1-5 Order 2 silent Page-1 refresh to be held',
    );
    fixture.faults.holdListGetForProject = null;

    // While silent Page-1 refresh is held, click Load more (?beforeId=dlv_p15b_051) -> completes FIRST!
    const getsBeforeP15bOldLM = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_p15b_001').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeP15bOldLM)
        .some((c) => c.projectId === 'prj_p15_order2' && c.beforeId === 'dlv_p15b_051'),
      'Expected observed ?beforeId=dlv_p15b_051 while silent Page-1 refresh is held',
    );
    assert.equal((await getRenderedCandidateIds(page)).length, 100);
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);

    // Open & edit dirty draft on Page-2 card dlv_p15b_020 BEFORE releasing silent Page-1 refresh!
    await page.getByTestId('work-kc-toggle-editor-dlv_p15b_020').click();
    await page.getByTestId('work-kc-editor-dlv_p15b_020').waitFor({ state: 'visible' });
    const p15b020Title = 'P1-5 Order 2 Dirty Draft #020 Title';
    const p15b020Body = 'P1-5 Order 2 Page-2 dirty draft #020 body.';
    await page.getByTestId('work-kc-title-input-dlv_p15b_020').fill(p15b020Title);
    await page.getByTestId('work-kc-body-input-dlv_p15b_020').fill(p15b020Body);

    // Release held silent Page-1 refresh (160..111, nextBeforeId: 'dlv_p15b_111') -> completes SECOND!
    for (const resolve of fixture.faults.heldListGetResolvers.splice(0)) resolve();
    await page.getByTestId('work-kc-card-dlv_p15b_160').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    assert.deepEqual(
      await getRenderedCandidateIds(page),
      [...expectedRangeIds('dlv_p15b_', 160, 111), 'dlv_p15b_055', 'dlv_p15b_020'],
      'After delayed silent Page-1 refresh, both dirty drafts #055 and #020 must sit in descending order after #111',
    );
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15b_055').inputValue(), p15b055Title);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p15b_055').inputValue(), p15b055Body);
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15b_020').inputValue(), p15b020Title);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p15b_020').inputValue(), p15b020Body);

    // Load more across ?beforeId=111 -> ?beforeId=061 -> ?beforeId=011
    for (const step of [
      {
        beforeId: 'dlv_p15b_111',
        waitId: 'dlv_p15b_061',
        expectedIds: [...expectedRangeIds('dlv_p15b_', 160, 61), 'dlv_p15b_055', 'dlv_p15b_020'],
      },
      {
        beforeId: 'dlv_p15b_061',
        waitId: 'dlv_p15b_011',
        expectedIds: expectedRangeIds('dlv_p15b_', 160, 11),
      },
      {
        beforeId: 'dlv_p15b_011',
        waitId: 'dlv_p15b_001',
        expectedIds: expectedRangeIds('dlv_p15b_', 160, 1),
      },
    ]) {
      const getsBefore = fixture.calls.candidateListGets.length;
      await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
      await page.getByTestId(`work-kc-card-${step.waitId}`).waitFor({ state: 'visible' });
      assert.ok(
        fixture.calls.candidateListGets
          .slice(getsBefore)
          .some((c) => c.projectId === 'prj_p15_order2' && c.beforeId === step.beforeId),
        `Order 2 expected observed ?beforeId=${step.beforeId}`,
      );
      const ids = await getRenderedCandidateIds(page);
      assert.equal(new Set(ids).size, ids.length, `Order 2 duplicate cards after ${step.beforeId}`);
      assert.deepEqual(ids, step.expectedIds);
    }

    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15b_055').inputValue(), p15b055Title);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p15b_055').inputValue(), p15b055Body);
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p15b_020').inputValue(), p15b020Title);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p15b_020').inputValue(), p15b020Body);
    await assertNoHorizontalOverflow(page, '1024x768 P1-5 Order 2 final 160 cards');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1024x768 P1-5 Order 2 final 160 cards',
    );
    console.log(
      '[pass][FIXTURE] 16. P1-5 non-overlapping 60-item silent refresh + Load more (real 50-item page size, 100->160, Order 1 @ 1440x900 & Order 2 @ 1024x768) verified',
    );

    // =========================================================================
    // 17. P2-6: Collapsed In-Flight Reject Preservation (Silent & Manual Refresh),
    //     Canonical Placement (Never Index 0), & refreshCandidateAcrossPages Cursor
    // =========================================================================
    // 17a. P2-6(c): Collapsed Page-2 in-flight Reject survives BOTH non-overlapping silent refresh
    //      (1440x900) AND manual Refresh (1024x768), settles in exact descending order, & re-integrates!
    await page.setViewportSize({ width: 1440, height: 900 });
    await selectWorkProject(page, 'prj_p26_inflight');
    await page.getByTestId('work-kc-card-dlv_p26c_011').waitFor({ state: 'visible' });
    if ((await page.getByTestId('work-kc-editor-dlv_p26c_020').count()) > 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_p26c_020').click();
      await waitUntil(async () => (await page.getByTestId('work-kc-editor-dlv_p26c_020').count()) === 0);
    }

    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_p26c_001').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-editor-dlv_p26c_005').count(), 0);

    // Hold POST .../reject on collapsed Page-2 card dlv_p26c_005 (editor NEVER opened!)
    fixture.faults.holdRejectDeliveries.add('dlv_p26c_005');
    await page.getByTestId('work-kc-reject-btn-dlv_p26c_005').click();
    await waitUntil(
      () => (fixture.faults.heldRejectResolvers.get('dlv_p26c_005') || []).length > 0,
      'Expected POST .../reject for collapsed Page-2 card dlv_p26c_005 to be held',
    );
    assert.equal(await page.getByTestId('work-kc-reject-btn-dlv_p26c_005').isDisabled(), true);

    // Non-overlapping silent refresh (15 new items > pageSize 10) at 1440x900
    fixture.candidatesByProject
      .get('prj_p26_inflight')
      .unshift(...fixture.makeDescendingRange('dlv_p26c_', 35, 21, 3, 'P2-6 In-Flight Delivery'));
    await page.getByTestId('work-refresh-btn').click();
    await page.getByTestId('work-kc-card-dlv_p26c_035').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_p26c_026').waitFor({ state: 'visible' });
    assert.deepEqual(
      await getRenderedCandidateIds(page),
      [...expectedRangeIds('dlv_p26c_', 35, 26), 'dlv_p26c_005'],
      'Collapsed in-flight Page-2 card must NOT be dropped on non-overlapping silent refresh and must sit after #026',
    );
    assert.equal(await page.getByTestId('work-kc-editor-dlv_p26c_005').count(), 0);
    await assertNoHorizontalOverflow(page, '1440x900 P2-6c collapsed in-flight silent refresh');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1440x900 P2-6c collapsed in-flight silent refresh',
    );

    // Manual Refresh (work-kc-refresh-btn) at 1024x768 while collapsed Reject is STILL in flight!
    await page.setViewportSize({ width: 1024, height: 768 });
    fixture.candidatesByProject
      .get('prj_p26_inflight')
      .unshift(...fixture.makeDescendingRange('dlv_p26c_', 36, 36, 3, 'P2-6 In-Flight Delivery'));
    await page.getByTestId('work-kc-refresh-btn').click();
    await page.getByTestId('work-kc-card-dlv_p26c_036').waitFor({ state: 'visible' });
    assert.deepEqual(
      await getRenderedCandidateIds(page),
      [...expectedRangeIds('dlv_p26c_', 36, 27), 'dlv_p26c_005'],
      'Collapsed in-flight Page-2 card must NOT be dropped on manual Refresh and must sit after #027',
    );
    await assertNoHorizontalOverflow(page, '1024x768 P2-6c collapsed in-flight manual refresh');
    await assertKnowledgeCandidatesInteractiveNotClipped(
      page,
      '1024x768 P2-6c collapsed in-flight manual refresh',
    );

    // Complete held POST .../reject with 200 -> stays in exact descending order (NEVER prepended to index 0!)
    for (const resolve of (fixture.faults.heldRejectResolvers.get('dlv_p26c_005') || []).splice(0)) {
      resolve();
    }
    await page.getByTestId('work-kc-rejected-banner-dlv_p26c_005').waitFor({ state: 'visible' });
    const p26cAfterReject = await getRenderedCandidateIds(page);
    assert.equal(
      p26cAfterReject[0],
      'dlv_p26c_036',
      'Completed older Page-2 reject must NEVER be prepended to index 0',
    );
    assert.deepEqual(
      p26cAfterReject,
      [...expectedRangeIds('dlv_p26c_', 36, 27), 'dlv_p26c_005'],
      'Completed older Page-2 reject must remain in exact descending order after #027',
    );

    // Load remaining pages -> dlv_p26c_005 re-integrates seamlessly at exact index 31 with state=rejected & 0 duplicates
    for (const step of [
      { beforeId: 'dlv_p26c_027', waitId: 'dlv_p26c_017' },
      { beforeId: 'dlv_p26c_017', waitId: 'dlv_p26c_007' },
      { beforeId: 'dlv_p26c_007', waitId: 'dlv_p26c_001' },
    ]) {
      const getsBefore = fixture.calls.candidateListGets.length;
      await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
      await page.getByTestId(`work-kc-card-${step.waitId}`).waitFor({ state: 'visible' });
      assert.ok(
        fixture.calls.candidateListGets
          .slice(getsBefore)
          .some((c) => c.projectId === 'prj_p26_inflight' && c.beforeId === step.beforeId),
        `Expected observed ?beforeId=${step.beforeId} while re-integrating rejected card`,
      );
    }
    const p26cFinal = await getRenderedCandidateIds(page);
    assert.deepEqual(p26cFinal, expectedRangeIds('dlv_p26c_', 36, 1));
    assert.equal(p26cFinal[31], 'dlv_p26c_005');
    assert.equal(
      await page.getByTestId('work-kc-card-dlv_p26c_005').getAttribute('data-candidate-state'),
      'rejected',
    );
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);

    // 17b. P2-6(a): refreshCandidateAcrossPages cursor advancement on 3-page project (1440x900) ->
    //      walking Page 2 advances nextBeforeId cleanly (ZERO duplicate Page-2 refetch on Load more!)
    await page.setViewportSize({ width: 1440, height: 900 });
    await selectWorkProject(page, 'prj_p26_walk');
    await page.getByTestId('work-kc-card-dlv_p26w_05').waitFor({ state: 'visible' });
    if ((await page.getByTestId('work-kc-editor-dlv_p26w_08').count()) > 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_p26w_08').click();
      await waitUntil(async () => (await page.getByTestId('work-kc-editor-dlv_p26w_08').count()) === 0);
    }
    await page.getByTestId('work-kc-toggle-editor-dlv_p26w_05').click();
    await page.getByTestId('work-kc-editor-dlv_p26w_05').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-title-input-dlv_p26w_05').fill('P2-6a Detached Page-2 Conflict Title');
    await page.getByTestId('work-kc-body-input-dlv_p26w_05').fill('P2-6a detached body triggering legacy 409 page walk.');

    // Push 4 new items (12..09) so #05 is pushed onto Page 2 while staying detached after #09
    fixture.candidatesByProject
      .get('prj_p26_walk')
      .unshift(...fixture.makeDescendingRange('dlv_p26w_', 12, 9, 2, 'P2-6 Walk Delivery'));
    await page.getByTestId('work-refresh-btn').click();
    await page.getByTestId('work-kc-card-dlv_p26w_12').waitFor({ state: 'visible' });
    assert.deepEqual(
      await getRenderedCandidateIds(page),
      [...expectedRangeIds('dlv_p26w_', 12, 9, 2), 'dlv_p26w_05'],
    );

    // Trigger legacy missing-candidate 409 DECIDED on #05 -> refreshCandidateAcrossPages walks Page 2 (?beforeId=dlv_p26w_09)
    fixture.faults.omitConflictCandidateDeliveries.add('dlv_p26w_05');
    fixture.faults.decidedConflictDeliveries.set('dlv_p26w_05', 'know_p26w_05_remote');
    const getsBeforeP26Walk = fixture.calls.candidateListGets.length;
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-kc-approve-btn-dlv_p26w_05').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('work-kc-card-dlv_p26w_05').getAttribute('data-candidate-state')) ===
          'approved',
        'Legacy 409 DECIDED walk should reconcile Page-2 card dlv_p26w_05 to approved',
      );
    });
    await page.getByTestId('work-kc-card-dlv_p26w_06').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeP26Walk)
        .some((c) => c.projectId === 'prj_p26_walk' && c.beforeId === 'dlv_p26w_09'),
      'Expected legacy 409 walk to fetch Page 2 with ?beforeId=dlv_p26w_09',
    );
    assert.deepEqual(
      await getRenderedCandidateIds(page),
      expectedRangeIds('dlv_p26w_', 12, 5, 2),
      'After walking Page 2, rendered cards must be exact 12..05 with 0 duplicates',
    );
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });

    // Next Load more click MUST use advanced cursor ?beforeId=dlv_p26w_05 (NEVER re-fetching ?beforeId=dlv_p26w_09!)
    const getsBeforeP26wLoadMore = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-load-more-knowledge-candidates-btn').click();
    await page.getByTestId('work-kc-card-dlv_p26w_01').waitFor({ state: 'visible' });
    const p26wLoadMoreCalls = fixture.calls.candidateListGets
      .slice(getsBeforeP26wLoadMore)
      .filter((c) => c.projectId === 'prj_p26_walk');
    assert.deepEqual(
      p26wLoadMoreCalls.map((c) => c.beforeId),
      ['dlv_p26w_05'],
      'Load more after Page-2 walk must request ONLY ?beforeId=dlv_p26w_05 (zero duplicate Page-2 fetch)',
    );
    assert.deepEqual(await getRenderedCandidateIds(page), expectedRangeIds('dlv_p26w_', 12, 1, 2));
    assert.equal(await page.getByTestId('work-load-more-knowledge-candidates-btn').count(), 0);
    await assertNoHorizontalOverflow(page, '1440x900 P2-6a 3-page walk');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1440x900 P2-6a 3-page walk');

    // 17c. P2-6(a): Stale refresh walk reaching the FINAL page at 1024x768 clears Load more immediately!
    await page.setViewportSize({ width: 1024, height: 768 });
    await selectWorkProject(page, 'prj_p26_walk_end');
    await page.getByTestId('work-kc-card-dlv_p26e_03').waitFor({ state: 'visible' });
    await page.getByTestId('work-load-more-knowledge-candidates-btn').waitFor({ state: 'visible' });
    assert.deepEqual(await getRenderedCandidateIds(page), expectedRangeIds('dlv_p26e_', 6, 3, 2));

    // Prepend 2 new items (08, 07) -> clicking stale Refresh on #03 walks Page 2 (04..01, nextBeforeId: '')
    fixture.candidatesByProject
      .get('prj_p26_walk_end')
      .unshift(...fixture.makeDescendingRange('dlv_p26e_', 8, 7, 2, 'P2-6 Walk End Delivery'));
    const getsBeforeP26eWalk = fixture.calls.candidateListGets.length;
    await page.getByTestId('work-kc-stale-refresh-dlv_p26e_03').click();
    await page.getByTestId('work-kc-card-dlv_p26e_01').waitFor({ state: 'visible' });
    assert.ok(
      fixture.calls.candidateListGets
        .slice(getsBeforeP26eWalk)
        .some((c) => c.projectId === 'prj_p26_walk_end' && c.beforeId === 'dlv_p26e_05'),
      'Expected stale refresh walk to fetch final page via ?beforeId=dlv_p26e_05',
    );
    assert.deepEqual(await getRenderedCandidateIds(page), expectedRangeIds('dlv_p26e_', 8, 1, 2));
    assert.equal(
      await page.getByTestId('work-load-more-knowledge-candidates-btn').count(),
      0,
      'Load more button must disappear immediately when refreshCandidateAcrossPages walks to the final page',
    );
    await assertNoHorizontalOverflow(page, '1024x768 P2-6a walk to final page');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1024x768 P2-6a walk to final page');

    // Restore 1440x900 + sidebar open before existing Section 10
    await page.setViewportSize({ width: 1440, height: 900 });
    await ensureWorkSidebarOpen(page);
    console.log(
      '[pass][FIXTURE] 17. P2-6 collapsed in-flight Reject preservation (silent @ 1440x900 & manual @ 1024x768, canonical placement) & refreshCandidateAcrossPages cursor advancement verified',
    );

    // =========================================================================
    // 10. Verifier Regressions: Page-2 Go 409 In-Place Update (0 GETs), Manual Refresh 503 Error Clear,
    //     Mobile 390x844/390x400 Zero-Clipping, & Logout sessionStorage Purge
    // =========================================================================
    // 10a. Page-2 Go 409 KNOWLEDGE_CANDIDATE_DECIDED updates the page-2 card in place with 0 GETs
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

    const getsBefore10aDecided = fixture.calls.candidateListGets.length;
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
      'Page-2 Go 409 DECIDED should immediately update page-2 card to approved',
    );
    assert.equal(
      (await page.getByTestId('work-kc-entry-id-dlv_slow_a_page2_decided').innerText()).trim(),
      'know_page2_remote',
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      fixture.calls.candidateListGets.length,
      getsBefore10aDecided,
      'Page-2 Go 409 DECIDED with authoritative candidate must issue 0 GET /knowledge-candidates requests',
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

    // =========================================================================
    // 18. P1-2: Same-Account In-Flight Preservation (Work->Chat, Project Switch,
    //     Reload) & Post-Logout Non-Resurrection of Delayed Uncertain Mutations
    //     (503 @ 1440x900 & Malformed 200 {} / HTML @ 1024x768)
    // =========================================================================
    // Section 10d just logged out: confirm logged-out state and re-login cleanly via real Login UI!
    assert.equal(fixture.isLoggedIn(), false, 'Expected fixture backend to be logged out after Section 10d');
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaUi(page);
    assert.equal(fixture.isLoggedIn(), true, 'Expected POST /api/login to authenticate fixture backend');

    await page.getByTestId('sidebar-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    await selectWorkProject(page, 'prj_p12_auth');
    await page.getByTestId('work-kc-card-dlv_p12_same_acct').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1440x900 P1-2 auth project');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1440x900 P1-2 auth project');

    // 18a. Same-account preservation: hold POST .../approve (will fail 503), navigate Work -> Chat while
    //      in-flight, let 503 settle while unmounted, return -> preserved across Work->Chat, project switch, & reload!
    if ((await page.getByTestId('work-kc-editor-dlv_p12_same_acct').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_p12_same_acct').click();
      await page.getByTestId('work-kc-editor-dlv_p12_same_acct').waitFor({ state: 'visible' });
    }
    const sameAcctTitle = 'SAME_ACCOUNT_PRIVATE_RETRY_TITLE';
    const sameAcctBody = 'SAME_ACCOUNT_PRIVATE_RETRY_BODY_MUST_SURVIVE_NAV_AND_RELOAD';
    await page.getByTestId('work-kc-title-input-dlv_p12_same_acct').fill(sameAcctTitle);
    await page.getByTestId('work-kc-body-input-dlv_p12_same_acct').fill(sameAcctBody);

    fixture.faults.holdApproveDeliveries.add('dlv_p12_same_acct');
    fixture.faults.fail503ApproveOnce.set('dlv_p12_same_acct', {
      commitBefore503: false,
      entryId: 'know_unused',
    });
    await page.getByTestId('work-kc-approve-btn-dlv_p12_same_acct').click();
    await waitUntil(
      () => (fixture.faults.heldApproveResolvers.get('dlv_p12_same_acct') || []).length > 0,
      'Expected same-account POST .../approve to be held',
    );
    const storedBeforeSameAcctNav = await page.evaluate(
      (k) => window.sessionStorage.getItem(k),
      PENDING_STORAGE_KEY,
    );
    assert.ok(
      storedBeforeSameAcctNav &&
        storedBeforeSameAcctNav.includes(sameAcctTitle) &&
        storedBeforeSameAcctNav.includes(sameAcctBody),
      'Expected sessionStorage to persist same-account pending approval before navigation',
    );

    // Navigate Work -> Chat (unmounts ProjectKnowledgeCandidatesPanel) while POST is still in flight
    await page.getByTestId('work-surface-chat').click();
    await page.getByTestId('sidebar-work-btn').waitFor({ state: 'visible' });

    // Settle held POST with 503 while on Chat (same account!)
    await withExpectedHttpStatuses([503], async () => {
      for (const resolve of (fixture.faults.heldApproveResolvers.get('dlv_p12_same_acct') || []).splice(0)) {
        resolve();
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    // Navigate back Chat -> Work -> prj_p12_auth -> pending retry + private title/body MUST be restored!
    await page.getByTestId('sidebar-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    await selectWorkProject(page, 'prj_p12_auth');
    await page.getByTestId('work-kc-uncertain-banner-dlv_p12_same_acct').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p12_same_acct').inputValue(), sameAcctTitle);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p12_same_acct').inputValue(), sameAcctBody);

    // Same-account project switch (prj_p12_auth -> prj_fast_b -> prj_p12_auth) preserves valid retry
    await selectWorkProject(page, 'prj_fast_b');
    await page.getByTestId('work-kc-card-dlv_fast_b_1').waitFor({ state: 'visible' });
    await selectWorkProject(page, 'prj_p12_auth');
    await page.getByTestId('work-kc-uncertain-banner-dlv_p12_same_acct').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p12_same_acct').inputValue(), sameAcctTitle);

    // Full page.reload() preserves valid retry under the same account
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-kc-uncertain-banner-dlv_p12_same_acct').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-kc-title-input-dlv_p12_same_acct').inputValue(), sameAcctTitle);
    assert.equal(await page.getByTestId('work-kc-body-input-dlv_p12_same_acct').inputValue(), sameAcctBody);

    // Cleanly dismiss before testing post-logout isolation
    await page.getByTestId('work-kc-dismiss-pending-dlv_p12_same_acct').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-kc-uncertain-banner-dlv_p12_same_acct').count()) === 0 &&
        (await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY)) === null,
      'Dismissing same-account pending action must clear sessionStorage cleanly',
    );

    // 18b. P1-2 (1440x900): Delayed 503 settlement after real UI Logout MUST NEVER resurrect private title/body
    if ((await page.getByTestId('work-kc-editor-dlv_p12_logout_503').count()) === 0) {
      await page.getByTestId('work-kc-toggle-editor-dlv_p12_logout_503').click();
      await page.getByTestId('work-kc-editor-dlv_p12_logout_503').waitFor({ state: 'visible' });
    }
    const secret503Title = 'PRIVATE_SECRET_AFTER_LOGOUT_TITLE_503';
    const secret503Body = 'PRIVATE_SECRET_AFTER_LOGOUT_BODY_503_CONFIDENTIAL';
    await page.getByTestId('work-kc-title-input-dlv_p12_logout_503').fill(secret503Title);
    await page.getByTestId('work-kc-body-input-dlv_p12_logout_503').fill(secret503Body);

    fixture.faults.holdApproveDeliveries.add('dlv_p12_logout_503');
    fixture.faults.fail503ApproveOnce.set('dlv_p12_logout_503', {
      commitBefore503: false,
      entryId: 'know_unused',
    });
    await page.getByTestId('work-kc-approve-btn-dlv_p12_logout_503').click();
    await waitUntil(
      () => (fixture.faults.heldApproveResolvers.get('dlv_p12_logout_503') || []).length > 0,
      'Expected POST .../approve for dlv_p12_logout_503 to be held before logout',
    );
    const beforeLogout503Raw = await page.evaluate(
      (k) => window.sessionStorage.getItem(k),
      PENDING_STORAGE_KEY,
    );
    assert.ok(
      beforeLogout503Raw &&
        beforeLogout503Raw.includes(secret503Title) &&
        beforeLogout503Raw.includes(secret503Body),
      'Expected pending private draft to be stored in sessionStorage before logout (503 pass)',
    );

    // Real UI Logout: Work -> Chat -> Settings -> Logout
    await logoutViaChatSettingsUi(page);
    assert.equal(fixture.isLoggedIn(), false);
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY),
      null,
      'PENDING_STORAGE_KEY must be null immediately after logout (503 pass)',
    );

    // Release delayed 503 AFTER logout -> wait >= 300ms -> assert ZERO resurrection anywhere in sessionStorage!
    await withExpectedHttpStatuses([503], async () => {
      for (const resolve of (fixture.faults.heldApproveResolvers.get('dlv_p12_logout_503') || []).splice(0)) {
        resolve();
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY),
      null,
      'Delayed 503 after logout must NEVER resurrect PENDING_STORAGE_KEY',
    );
    const storageAfter503Logout = JSON.stringify(await getAllSessionStorageSnapshot(page));
    assert.equal(
      storageAfter503Logout.includes(secret503Title),
      false,
      `Found leaked private title in sessionStorage after delayed 503 post-logout: ${storageAfter503Logout}`,
    );
    assert.equal(
      storageAfter503Logout.includes(secret503Body),
      false,
      `Found leaked private body in sessionStorage after delayed 503 post-logout: ${storageAfter503Logout}`,
    );
    assert.equal(
      storageAfter503Logout.includes('dlv_p12_logout_503'),
      false,
      `Found leaked deliveryId in sessionStorage after delayed 503 post-logout: ${storageAfter503Logout}`,
    );

    // 18c. P1-2 (1024x768): Re-login via real Login UI, repeat with BOTH malformed 200 {} AND
    //      malformed 200 HTML settling AFTER real UI Logout -> ZERO resurrection in sessionStorage!
    await page.setViewportSize({ width: 1024, height: 768 });
    await loginViaUi(page);
    assert.equal(fixture.isLoggedIn(), true);

    await page.getByTestId('sidebar-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    await selectWorkProject(page, 'prj_p12_auth');
    await page.getByTestId('work-kc-card-dlv_p12_logout_malformed').waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-card-dlv_p12_logout_html').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1024x768 P1-2 auth project');
    await assertKnowledgeCandidatesInteractiveNotClipped(page, '1024x768 P1-2 auth project');

    const malformedLogoutCases = [
      {
        id: 'dlv_p12_logout_malformed',
        fault: { kind: 'empty' },
        title: 'PRIVATE_SECRET_AFTER_LOGOUT_TITLE_200_EMPTY',
        body: 'PRIVATE_SECRET_AFTER_LOGOUT_BODY_200_EMPTY_CONFIDENTIAL',
      },
      {
        id: 'dlv_p12_logout_html',
        fault: { kind: 'html' },
        title: 'PRIVATE_SECRET_AFTER_LOGOUT_TITLE_200_HTML',
        body: 'PRIVATE_SECRET_AFTER_LOGOUT_BODY_200_HTML_CONFIDENTIAL',
      },
    ];
    for (const tc of malformedLogoutCases) {
      if ((await page.getByTestId(`work-kc-editor-${tc.id}`).count()) === 0) {
        await page.getByTestId(`work-kc-toggle-editor-${tc.id}`).click();
        await page.getByTestId(`work-kc-editor-${tc.id}`).waitFor({ state: 'visible' });
      }
      await page.getByTestId(`work-kc-title-input-${tc.id}`).fill(tc.title);
      await page.getByTestId(`work-kc-body-input-${tc.id}`).fill(tc.body);
      fixture.faults.holdApproveDeliveries.add(tc.id);
      fixture.faults.malformed200ApproveOnce.set(tc.id, tc.fault);
      await page.getByTestId(`work-kc-approve-btn-${tc.id}`).click();
      await waitUntil(
        () => (fixture.faults.heldApproveResolvers.get(tc.id) || []).length > 0,
        `Expected POST .../approve for ${tc.id} to be held before logout`,
      );
    }

    const beforeLogoutMalformedRaw = await page.evaluate(
      (k) => window.sessionStorage.getItem(k),
      PENDING_STORAGE_KEY,
    );
    for (const tc of malformedLogoutCases) {
      assert.ok(
        beforeLogoutMalformedRaw &&
          beforeLogoutMalformedRaw.includes(tc.title) &&
          beforeLogoutMalformedRaw.includes(tc.body),
        `Expected sessionStorage to hold ${tc.id} private draft before logout`,
      );
    }

    // Real UI Logout at 1024x768
    await logoutViaChatSettingsUi(page);
    assert.equal(fixture.isLoggedIn(), false);
    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY),
      null,
      'PENDING_STORAGE_KEY must be null immediately after logout (malformed 200 pass)',
    );

    // Release BOTH delayed malformed 200 responses ({} and HTML) AFTER logout
    for (const tc of malformedLogoutCases) {
      for (const resolve of (fixture.faults.heldApproveResolvers.get(tc.id) || []).splice(0)) {
        resolve();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 350));

    assert.equal(
      await page.evaluate((k) => window.sessionStorage.getItem(k), PENDING_STORAGE_KEY),
      null,
      'Delayed malformed 200 ({} / HTML) after logout must NEVER resurrect PENDING_STORAGE_KEY',
    );
    const storageAfterMalformedLogout = JSON.stringify(await getAllSessionStorageSnapshot(page));
    for (const tc of malformedLogoutCases) {
      assert.equal(
        storageAfterMalformedLogout.includes(tc.title),
        false,
        `Leaked ${tc.title} in sessionStorage after malformed 200 post-logout: ${storageAfterMalformedLogout}`,
      );
      assert.equal(
        storageAfterMalformedLogout.includes(tc.body),
        false,
        `Leaked ${tc.body} in sessionStorage after malformed 200 post-logout: ${storageAfterMalformedLogout}`,
      );
      assert.equal(
        storageAfterMalformedLogout.includes(tc.id),
        false,
        `Leaked ${tc.id} in sessionStorage after malformed 200 post-logout: ${storageAfterMalformedLogout}`,
      );
    }
    console.log(
      '[pass][FIXTURE] 18. P1-2 same-account retry preservation (Work->Chat, project switch, reload) & post-logout non-resurrection (503 @ 1440x900, malformed 200 {} & HTML @ 1024x768) verified',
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
