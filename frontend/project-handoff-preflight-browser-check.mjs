import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

// FIXTURE SUITE — Comprehensive PB-12 Cross-Machine Delivery Preflight desktop browser verification:
// - Builds Vite production bundle into an isolated /tmp/.../dist (NEVER touches internal/web/static/)
//   or serves TEST_STATIC_DIR if explicitly provided.
// - All /api/** and /ws/** traffic is intercepted locally; zero real Hub, Bridge, or Git traffic occurs.
// - Covers:
//   1. Desktop layout & viewports: 1440x900 & 1024x768, EN & ZH, Light & Dark, zero horizontal overflow,
//      inspector/panel container overflow checks, zero clipped controls/evidence, exact 5 top-level nav
//      rail buttons, and Strict Honesty (zero "Agent"/"Agents" in visible text, zero fake git/sync UI).
//   2. Visibility & zero auto-requests: zero extra GET /api/projects or POST .../handoff-check before
//      explicit panel open; shown on active project's current AND historical/superseded accepted
//      deliveries; hidden on unaccepted deliveries and archived projects.
//   3. Target candidate loading, machine reuse (zero duplicate GET /api/agents), filtering (excludes
//      archived, source project, same agentId, AND distinct agentId sharing same machineId), cursor
//      pagination (beforeId) from page-1 empty-eligible -> Load more -> page 2 (1 eligible target,
//      unselected dropdown, disabled Run button) -> page 3 (legacy Bridge & offline hints still runnable),
//      no auto-probe on select, safe empty state on exhausted pages, candidate load error + retry,
//      and malformed candidate page rejection.
//   4. Exact wire request (POST .../handoff-check, exact 1-key body {"targetProjectId":"..."}, zero
//      run creation/continuation or Git calls), positive `ready` for BOTH 40-char SHA-1 AND 64-char
//      SHA-256 deliveries, copy buttons, local-only notice, Check again, zero storage persistence, and
//      strict rejection of 12 tampered/malformed 200 OK payloads as INVALID_HANDOFF_RESPONSE.
//   5. All 7 side-scoped statuses across BOTH source & target (14 cases) + BOTH mismatch statuses
//      (repository_mismatch, tree_mismatch), clear source/target/mismatch distinction, ZERO leaked
//      repo/commit/tree evidence, and working Retry.
//   6. Older Hub plain-text 404/405/501 (no JSON code) -> distinct unsupported-Hub notice while
//      preserving existing project/delivery flows vs structured JSON 404 NOT_FOUND & all 409 domain
//      errors (PROJECT_HANDOFF_SAME_MACHINE, PROJECT_HANDOFF_SCOPE_CHANGED,
//      PROJECT_DIRECTORY_UNAVAILABLE, PROJECT_ARCHIVED, PROJECT_DELIVERY_UNVERIFIED).
//   7. Concurrency & cancellation races with held/deferred responses: target switch mid-flight,
//      delivery switch mid-flight, task switch mid-flight, project switch mid-flight, route leave
//      mid-flight, project archive mid-flight, account logout/switch mid-flight, and candidate
//      Load-more vs Refresh / Close races.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';

const SHA1_CURRENT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA1_TREE = '908f7e6d5c4b3a291807f6e5d4c3b2a1deadbeef';
const SHA1_OTHER_COMMIT = 'ffffffffffffffffffffffffffffffffffffffff';
const SHA1_TASK2 = '11223344556677889900aabbccddeeff00112233';
const SHA1_ARCHIVED = 'abcdef0123456789abcdef0123456789abcdef01';
const SHA1_UNACCEPTED = '0102030405060708090a0b0c0d0e0f1011121314';

const SHA256_HIST = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SHA256_TREE = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

const CANONICAL_REPO = 'github.com/proof-org/formal-suite';
const SECRET_ACCOUNT_A_REPO = 'github.com/account-a/private-secret-repo';

const SIDE_STATUSES = [
  'offline',
  'unsupported',
  'busy',
  'timed_out',
  'workspace_unavailable',
  'repository_unavailable',
  'commit_unavailable',
];

const MISMATCH_STATUSES = ['repository_mismatch', 'tree_mismatch'];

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

async function safeFulfill(route, response) {
  try {
    await route.fulfill(response);
  } catch {
    // Request may already have been aborted by AbortController on navigation/switch.
  }
}

async function ensureWorkSidebarOpen(page) {
  const surfaceChat = page.getByTestId('work-surface-chat');
  if (!(await surfaceChat.isVisible())) {
    await page.getByTestId('work-desktop-sidebar-toggle').click();
    await surfaceChat.waitFor({ state: 'visible' });
  }
}

async function assertNoHorizontalOverflow(page, label) {
  const dims = await page.evaluate(() => {
    const inspector = document.querySelector('#work-task-inspector-surface');
    const panel = document.querySelector('[data-testid="work-handoff-panel"]');
    return {
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      inspectorScrollWidth: inspector ? inspector.scrollWidth : null,
      inspectorClientWidth: inspector ? inspector.clientWidth : null,
      panelScrollWidth: panel ? panel.scrollWidth : null,
      panelClientWidth: panel ? panel.clientWidth : null,
    };
  });
  assert.ok(
    dims.docScrollWidth <= dims.innerWidth + 1 && dims.bodyScrollWidth <= dims.innerWidth + 1,
    `${label}: document horizontal overflow detected: ${JSON.stringify(dims)}`,
  );
  if (dims.inspectorScrollWidth !== null && dims.inspectorClientWidth !== null) {
    assert.ok(
      dims.inspectorScrollWidth <= dims.inspectorClientWidth + 2,
      `${label}: task inspector container horizontal overflow detected: ${JSON.stringify(dims)}`,
    );
  }
  if (dims.panelScrollWidth !== null && dims.panelClientWidth !== null) {
    assert.ok(
      dims.panelScrollWidth <= dims.panelClientWidth + 2,
      `${label}: handoff preflight panel horizontal overflow detected: ${JSON.stringify(dims)}`,
    );
  }
}

async function assertHandoffGeometryNotClipped(page, label) {
  const issues = await page.evaluate(() => {
    const inspector = document.querySelector('#work-task-inspector-surface');
    if (!inspector) return [{ reason: 'missing #work-task-inspector-surface' }];
    const inspRect = inspector.getBoundingClientRect();
    const panel = document.querySelector('[data-testid="work-handoff-panel"]');
    const panelRect = panel ? panel.getBoundingClientRect() : null;
    const problems = [];

    const scope = panel || inspector;
    const elements = Array.from(scope.querySelectorAll('button, select, a, code, .work-badge'));
    for (const el of elements) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.right > window.innerWidth + 2 || rect.left < -2) {
        problems.push({
          reason: 'outside-viewport',
          testId: el.getAttribute('data-testid') || el.tagName,
          text: (el.textContent || '').trim().slice(0, 50),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          viewport: window.innerWidth,
        });
      }
      if (rect.right > inspRect.right + 4 || rect.left < inspRect.left - 4) {
        problems.push({
          reason: 'clipped-by-inspector',
          testId: el.getAttribute('data-testid') || el.tagName,
          text: (el.textContent || '').trim().slice(0, 50),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          inspLeft: Math.round(inspRect.left),
          inspRight: Math.round(inspRect.right),
        });
      }
      if (panelRect && (rect.right > panelRect.right + 4 || rect.left < panelRect.left - 4)) {
        problems.push({
          reason: 'clipped-by-panel',
          testId: el.getAttribute('data-testid') || el.tagName,
          text: (el.textContent || '').trim().slice(0, 50),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          panelLeft: Math.round(panelRect.left),
          panelRight: Math.round(panelRect.right),
        });
      }
    }
    return problems;
  });
  assert.deepEqual(issues, [], `${label}: clipped/overflowing controls or evidence: ${JSON.stringify(issues)}`);
}

async function auditStrictHonestyAndNav(page, label) {
  const report = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="work-workspace"]') || document.body;
    const interactive = Array.from(
      root.querySelectorAll('button, a, [role="button"], [role="menuitem"], select'),
    );
    const forbiddenControlPatterns = [
      {
        label: 'git-mutation-or-network',
        re: /\b(worktree|git fetch|git pull|git push|git merge|checkout branch|create branch|switch branch|工作树|切换分支|拉取提交)\b/i,
      },
      {
        label: 'fake-cross-machine-sync-or-dispatch',
        re: /\b(sync machine|migrate machine|transfer files|dispatch cross-machine|start remote run|同步到其他机器|迁移机器|跨机派发|传输文件)\b/i,
      },
      {
        label: 'unarchive',
        re: /\b(unarchive|restore project|取消归档|恢复项目)\b/i,
      },
    ];
    const violations = [];
    for (const el of interactive) {
      const text = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.trim();
      if (!text) continue;
      for (const { label: patternLabel, re } of forbiddenControlPatterns) {
        if (re.test(text)) {
          violations.push({ label: patternLabel, text: text.slice(0, 80) });
        }
      }
    }
    const visibleText = (root.innerText || '').trim();
    const leakedAgentWord = /\bAgents?\b/.test(visibleText);
    const panel = document.querySelector('[data-testid="work-handoff-panel"]');
    const panelText = (panel?.innerText || '').trim();
    const leakedAgentInPanel = /\bagents?\b/i.test(panelText);
    const navButtons = Array.from(document.querySelectorAll('.work-surface-switcher button')).map(
      (btn) => btn.getAttribute('data-testid') || '',
    );
    return { violations, leakedAgentWord, leakedAgentInPanel, navButtons };
  });

  assert.deepEqual(
    report.violations,
    [],
    `${label}: strict honesty control violations: ${JSON.stringify(report.violations)}`,
  );
  assert.equal(
    report.leakedAgentWord,
    false,
    `${label}: visible workspace text must NEVER contain "Agent"/"Agents"`,
  );
  assert.equal(
    report.leakedAgentInPanel,
    false,
    `${label}: handoff preflight panel must NEVER contain "Agent"/"Agents"`,
  );
  if (report.navButtons.length > 0) {
    assert.deepEqual(
      report.navButtons,
      [
        'work-surface-assistant',
        'work-surface-chat',
        'work-surface-orchestration',
        'work-surface-work',
        'work-nav-inbox',
      ],
      `${label}: exact 5 top-level nav rail buttons required (zero new top-level entry)`,
    );
  }
}

async function getStorageSnapshot(page) {
  return page.evaluate(() => {
    const readAll = (storage) => {
      const out = {};
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k !== null) out[k] = storage.getItem(k);
      }
      return out;
    };
    return {
      localStorage: readAll(window.localStorage),
      sessionStorage: readAll(window.sessionStorage),
    };
  });
}

async function saveScreenshotIfConfigured(page, filename) {
  const dir = (process.env.HANDOFF_SCREENSHOT_DIR || '').trim();
  if (!dir) return null;
  await mkdir(dir, { recursive: true });
  const outPath = path.join(dir, filename);
  await page.screenshot({ path: outPath, fullPage: false });
  return outPath;
}

async function loginViaUi(page, username, password = 'qa-test-password') {
  await page.locator('#username').waitFor({ state: 'visible' });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('form button[type="submit"]').click();
  await page.getByTestId('sidebar-work-btn').waitFor({ state: 'visible' });
}

async function logoutViaChatSettingsUi(page) {
  await ensureWorkSidebarOpen(page);
  await page.getByTestId('work-surface-chat').click();
  await page.getByRole('button', { name: /Settings|设置/ }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /Settings|设置/ }).click();
  await page.getByRole('button', { name: /Logout|退出登录/ }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /Logout|退出登录/ }).click();
  await page.locator('#username').waitFor({ state: 'visible' });
}

function createFixtureBackend() {
  const now = 1765000000;
  let loggedIn = true;
  let activeAccount = 'account_a'; // 'account_a' | 'account_b'

  const accounts = {
    account_a: { id: 'usr_qa_a', username: 'alice', role: 'admin' },
    account_b: { id: 'usr_qa_b', username: 'bob', role: 'user' },
  };

  const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };

  const agentsA = [
    {
      id: 'agt_src_primary',
      name: 'Source Workstation Alpha',
      machineId: 'machine-src-01',
      hostname: 'alpha-src.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/formal-suite', '/srv/repos/same-agent-other'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        projectHandoffCheck: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
    {
      // Distinct agentId on the EXACT SAME physical machineId as agt_src_primary!
      id: 'agt_src_alias',
      name: 'Source Secondary Enrollment',
      machineId: 'machine-src-01',
      hostname: 'alpha-src.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/same-machine-diff-agent'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        projectHandoffCheck: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
    {
      id: 'agt_tgt_ready',
      name: 'Target Cluster Beta',
      machineId: 'machine-tgt-02',
      hostname: 'beta-tgt.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/formal-suite-beta', '/srv/repos/archived-beta'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        projectHandoffCheck: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
    {
      id: 'agt_tgt_b',
      name: 'Target Node Gamma',
      machineId: 'machine-tgt-03',
      hostname: 'gamma-tgt.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/formal-suite-gamma'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        projectHandoffCheck: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
    {
      id: 'agt_tgt_legacy',
      name: 'Legacy Bridge Delta',
      machineId: 'machine-tgt-04',
      hostname: 'delta-legacy.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/repos/legacy-delta'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        // Intentionally omits projectHandoffCheck to represent an older Bridge!
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
    {
      id: 'agt_tgt_offline',
      name: 'Offline Vault Epsilon',
      machineId: 'machine-tgt-05',
      hostname: 'epsilon-offline.local',
      online: false,
      lastSeenAt: now - 3600,
      workingDirs: ['/srv/repos/offline-epsilon'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        projectHandoffCheck: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
  ];

  const agentsB = [
    {
      id: 'agt_bob_src',
      name: 'Bob Primary Machine',
      machineId: 'machine-bob-01',
      hostname: 'bob-primary.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/bob/formal-suite'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        projectHandoffCheck: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
    {
      id: 'agt_bob_tgt',
      name: 'Bob Secondary Machine',
      machineId: 'machine-bob-02',
      hostname: 'bob-secondary.local',
      online: true,
      lastSeenAt: now,
      workingDirs: ['/srv/bob/formal-suite-mirror'],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 2,
        projectHandoffCheck: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    },
  ];

  // Page 1 contains ONLY ineligible projects for prj_src (source, same agentId, same machineId, archived)
  // with nextBeforeId = 'prj_archived' -> proves cursor pagination & filtering!
  const projectsPage1A = [
    {
      id: 'prj_src',
      name: 'Formal Proof Suite (Alpha)',
      description: 'Active source project on Alpha with current + historical accepted deliveries.',
      agentId: 'agt_src_primary',
      cwd: '/srv/repos/formal-suite',
      createdAt: now - 100,
    },
    {
      id: 'prj_same_agent',
      name: 'Same-Enrollment Sibling Project',
      description: 'Active project bound to the exact same primary machine enrollment as prj_src (must be excluded).',
      agentId: 'agt_src_primary',
      cwd: '/srv/repos/same-agent-other',
      createdAt: now - 110,
    },
    {
      id: 'prj_same_machine_diff_agent',
      name: 'Same-Machine Alias Project',
      description: 'Second enrollment sharing machine-src-01 with prj_src (must be excluded).',
      agentId: 'agt_src_alias',
      cwd: '/srv/repos/same-machine-diff-agent',
      createdAt: now - 120,
    },
    {
      id: 'prj_archived',
      name: 'Archived Cross-Machine Project',
      description: 'Archived project on Beta (must be excluded from targets & hide trigger).',
      agentId: 'agt_tgt_ready',
      cwd: '/srv/repos/archived-beta',
      createdAt: now - 130,
      archivedAt: now - 40,
    },
  ];

  // Page 2 has ONLY ONE eligible cross-machine active project -> verifies zero auto-selection even with 1 candidate!
  const projectsPage2A = [
    {
      id: 'prj_tgt_ready',
      name: 'Formal Suite Mirror (Beta)',
      description: 'Active cross-machine target project on Beta.',
      agentId: 'agt_tgt_ready',
      cwd: '/srv/repos/formal-suite-beta',
      createdAt: now - 200,
    },
  ];

  // Page 3 has additional cross-machine targets (Gamma ready, Delta legacy Bridge, Epsilon offline).
  const projectsPage3A = [
    {
      id: 'prj_tgt_b',
      name: 'Formal Suite Runner (Gamma)',
      description: 'Second ready cross-machine target project on Gamma.',
      agentId: 'agt_tgt_b',
      cwd: '/srv/repos/formal-suite-gamma',
      createdAt: now - 250,
    },
    {
      id: 'prj_tgt_legacy',
      name: 'Legacy Bridge Target (Delta)',
      description: 'Online cross-machine target with older Bridge lacking projectHandoffCheck.',
      agentId: 'agt_tgt_legacy',
      cwd: '/srv/repos/legacy-delta',
      createdAt: now - 260,
    },
    {
      id: 'prj_tgt_offline',
      name: 'Offline Vault Target (Epsilon)',
      description: 'Offline cross-machine target project.',
      agentId: 'agt_tgt_offline',
      cwd: '/srv/repos/offline-epsilon',
      createdAt: now - 270,
    },
  ];

  // Separate active project for project-switch & archive-mid-flight race tests
  const projectsExtraArchiveA = [
    {
      id: 'prj_archive_live',
      name: 'Live Archive Target Project',
      description: 'Active project archived mid-flight during preflight check.',
      agentId: 'agt_src_primary',
      cwd: '/srv/repos/formal-suite',
      createdAt: now - 105,
    },
  ];

  const projectsB = [
    {
      // Intentionally reuses the same projectId/taskId/deliveryId under Account B to prove userId isolation!
      id: 'prj_src',
      name: 'Bob Isolated Project',
      description: 'Belongs exclusively to Account B.',
      agentId: 'agt_bob_src',
      cwd: '/srv/bob/formal-suite',
      createdAt: now - 50,
    },
    {
      id: 'prj_bob_tgt',
      name: 'Bob Secondary Project',
      description: 'Active target project under Account B.',
      agentId: 'agt_bob_tgt',
      cwd: '/srv/bob/formal-suite-mirror',
      createdAt: now - 60,
    },
  ];

  const allProjectsA = () => [
    ...projectsPage1A,
    ...projectsExtraArchiveA,
    ...projectsPage2A,
    ...projectsPage3A,
  ];

  const requirementsByProjectA = new Map([
    [
      'prj_src',
      [
        {
          id: 'req_formal_1',
          projectId: 'prj_src',
          title: 'Formal Verification Spec',
          currentVersion: 2,
          createdAt: now - 500,
        },
      ],
    ],
    [
      'prj_same_agent',
      [
        {
          id: 'req_sibling_1',
          projectId: 'prj_same_agent',
          title: 'Sibling Spec',
          currentVersion: 1,
          createdAt: now - 500,
        },
      ],
    ],
    [
      'prj_archive_live',
      [
        {
          id: 'req_arch_live',
          projectId: 'prj_archive_live',
          title: 'Live Archive Spec',
          currentVersion: 1,
          createdAt: now - 500,
        },
      ],
    ],
    [
      'prj_archived',
      [
        {
          id: 'req_arch_1',
          projectId: 'prj_archived',
          title: 'Frozen Archived Spec',
          currentVersion: 1,
          createdAt: now - 600,
        },
      ],
    ],
  ]);

  const tasksByProjectA = new Map([
    [
      'prj_src',
      [
        {
          id: 'ptk_main',
          projectId: 'prj_src',
          requirementId: 'req_formal_1',
          requirementVersion: 2,
          title: 'Prove Invariant Delivery',
          goal: 'Verify accepted deliveries across machines.',
          status: 'accepted',
          createdAt: now - 400,
          updatedAt: now - 20,
        },
        {
          id: 'ptk_second',
          projectId: 'prj_src',
          requirementId: 'req_formal_1',
          requirementVersion: 2,
          title: 'Secondary Task For Race Check',
          goal: 'Ensure mid-flight preflight aborts on task switch.',
          status: 'accepted',
          createdAt: now - 380,
          updatedAt: now - 30,
        },
      ],
    ],
    [
      'prj_same_agent',
      [
        {
          id: 'ptk_sibling',
          projectId: 'prj_same_agent',
          requirementId: 'req_sibling_1',
          requirementVersion: 1,
          title: 'Sibling Project Task',
          goal: 'Verify project switch aborts preflight.',
          status: 'ready',
          createdAt: now - 350,
          updatedAt: now - 350,
        },
      ],
    ],
    [
      'prj_archive_live',
      [
        {
          id: 'ptk_arch_live',
          projectId: 'prj_archive_live',
          requirementId: 'req_arch_live',
          requirementVersion: 1,
          title: 'Live Archive Race Task',
          goal: 'Verify archiving project aborts mid-flight preflight.',
          status: 'accepted',
          createdAt: now - 340,
          updatedAt: now - 30,
        },
      ],
    ],
    [
      'prj_archived',
      [
        {
          id: 'ptk_arch',
          projectId: 'prj_archived',
          requirementId: 'req_arch_1',
          requirementVersion: 1,
          title: 'Archived Accepted Task',
          goal: 'Accepted delivery under archived project must hide preflight button.',
          status: 'accepted',
          createdAt: now - 550,
          updatedAt: now - 50,
        },
      ],
    ],
  ]);

  const deliveriesByTaskA = new Map([
    [
      'ptk_main',
      [
        {
          id: 'dlv_unaccepted',
          taskId: 'ptk_main',
          runId: 'run_main_1',
          promptSeq: 3,
          requirementVersion: 2,
          evidenceSeq: 35,
          gitHead: SHA1_UNACCEPTED,
          sourceDigest: 'e'.repeat(64),
          commands: [{ eventSeq: 34, command: 'go test ./...', exitCode: 0 }],
          createdAt: now - 15,
          // NO acceptedAt -> unaccepted!
        },
        {
          id: 'dlv_accepted_sha1',
          taskId: 'ptk_main',
          runId: 'run_main_1',
          promptSeq: 3,
          requirementVersion: 2,
          evidenceSeq: 31,
          gitHead: SHA1_CURRENT,
          sourceDigest: 'd'.repeat(64),
          commands: [{ eventSeq: 30, command: 'go test ./internal/hub -count=1', exitCode: 0 }],
          createdAt: now - 30,
          acceptedAt: now - 25,
        },
        {
          id: 'dlv_accepted_hist_sha256',
          taskId: 'ptk_main',
          runId: 'run_main_1',
          promptSeq: 1,
          requirementVersion: 1, // Historical / superseded requirement version!
          evidenceSeq: 12,
          gitHead: SHA256_HIST,
          sourceDigest: 'c'.repeat(64),
          commands: [{ eventSeq: 11, command: 'lake build', exitCode: 0 }],
          createdAt: now - 200,
          acceptedAt: now - 190,
        },
      ],
    ],
    [
      'ptk_second',
      [
        {
          id: 'dlv_task2_accepted',
          taskId: 'ptk_second',
          runId: 'run_second_1',
          promptSeq: 1,
          requirementVersion: 2,
          evidenceSeq: 8,
          gitHead: SHA1_TASK2,
          sourceDigest: 'b'.repeat(64),
          commands: [{ eventSeq: 7, command: 'npm test', exitCode: 0 }],
          createdAt: now - 60,
          acceptedAt: now - 55,
        },
      ],
    ],
    [
      'ptk_arch_live',
      [
        {
          id: 'dlv_arch_live_accepted',
          taskId: 'ptk_arch_live',
          runId: 'run_arch_live_1',
          promptSeq: 1,
          requirementVersion: 1,
          evidenceSeq: 5,
          gitHead: SHA1_CURRENT,
          sourceDigest: 'a'.repeat(64),
          commands: [{ eventSeq: 4, command: 'go test ./...', exitCode: 0 }],
          createdAt: now - 40,
          acceptedAt: now - 35,
        },
      ],
    ],
    [
      'ptk_arch',
      [
        {
          id: 'dlv_arch_accepted',
          taskId: 'ptk_arch',
          runId: 'run_arch_1',
          promptSeq: 1,
          requirementVersion: 1,
          evidenceSeq: 9,
          gitHead: SHA1_ARCHIVED,
          sourceDigest: '9'.repeat(64),
          commands: [{ eventSeq: 8, command: 'cargo test', exitCode: 0 }],
          createdAt: now - 500,
          acceptedAt: now - 480,
        },
      ],
    ],
  ]);

  const tasksByProjectB = new Map([
    [
      'prj_src',
      [
        {
          id: 'ptk_main',
          projectId: 'prj_src',
          title: 'Bob Main Task',
          goal: 'Account B task.',
          status: 'accepted',
          createdAt: now - 30,
          updatedAt: now - 10,
        },
      ],
    ],
  ]);

  const deliveriesByTaskB = new Map([
    [
      'ptk_main',
      [
        {
          id: 'dlv_accepted_sha1',
          taskId: 'ptk_main',
          runId: 'run_bob_1',
          promptSeq: 1,
          requirementVersion: 0,
          evidenceSeq: 2,
          gitHead: SHA1_CURRENT,
          sourceDigest: 'f'.repeat(64),
          commands: [{ eventSeq: 1, command: 'pytest', exitCode: 0 }],
          createdAt: now - 20,
          acceptedAt: now - 15,
        },
      ],
    ],
  ]);

  const calls = {
    all: [],
    projectLists: [],
    agentLists: [],
    handoffChecks: [],
    forbiddenMutations: [],
  };

  const state = {
    candidateListMode: 'paginated_3', // 'paginated_3' | 'empty_only_ineligible' | 'fail_500_once' | 'malformed_empty_with_cursor_once' | 'refresh_single_fresh'
    holdLoadMoreOnce: false,
    heldLoadMoreResolvers: [],
    loadMoreSentinelProject: {
      id: 'prj_stale_page2_sentinel',
      name: 'STALE PAGE 2 SENTINEL PROJECT',
      description: 'Must NEVER appear after Refresh or Close race.',
      agentId: 'agt_tgt_b',
      cwd: '/srv/repos/stale-sentinel',
      createdAt: now - 999,
    },
    // Programmatic handoff check response override: null -> default valid `ready`
    nextHandoffResponse: null,
    // Held handoff check support for concurrency & cancellation race tests
    holdHandoffPredicate: null, // (reqInfo) => boolean
    heldHandoffChecks: [], // [{ info, release: () => void }]
    includeArchiveLiveInPage1: false,
  };

  function currentUser() {
    return accounts[activeAccount];
  }

  function findProject(projectId) {
    if (activeAccount === 'account_b') {
      return projectsB.find((p) => p.id === projectId) || null;
    }
    return allProjectsA().find((p) => p.id === projectId) || null;
  }

  function findTasks(projectId) {
    if (activeAccount === 'account_b') {
      return tasksByProjectB.get(projectId) || [];
    }
    return tasksByProjectA.get(projectId) || [];
  }

  function findDeliveries(taskId) {
    if (activeAccount === 'account_b') {
      return deliveriesByTaskB.get(taskId) || [];
    }
    return deliveriesByTaskA.get(taskId) || [];
  }

  async function handleApi(route) {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();
    const rawBody = req.postData();
    calls.all.push({ method, pathname, search: url.search });

    const errorJson = (status, code, message) =>
      safeFulfill(route, { status, json: { error: message, code, message } });

    // Guard against forbidden run creation/continuation or delivery mutation during preflight
    if (
      method === 'POST' &&
      (/^\/api\/projects\/[^/]+\/tasks\/[^/]+\/runs$/.test(pathname) ||
        /^\/api\/orchestrations\/[^/]+\/prompts$/.test(pathname) ||
        /^\/api\/orchestrations$/.test(pathname))
    ) {
      calls.forbiddenMutations.push({ method, pathname, rawBody });
      return errorJson(500, 'FORBIDDEN_IN_PREFLIGHT_TEST', 'Preflight must never start/continue runs');
    }

    if (pathname === '/api/me' && method === 'GET') {
      if (!loggedIn) {
        return errorJson(401, 'UNAUTHORIZED', 'authentication required');
      }
      return safeFulfill(route, {
        json: { nativeUserInputProtocolVersion: 3, user: structuredClone(currentUser()) },
      });
    }

    if (pathname === '/api/login' && method === 'POST') {
      const body = req.postDataJSON();
      assert.ok(body && typeof body.username === 'string', 'POST /api/login: expected username');
      activeAccount = body.username === 'bob' ? 'account_b' : 'account_a';
      loggedIn = true;
      return safeFulfill(route, {
        json: { user: structuredClone(currentUser()) },
      });
    }

    if (pathname === '/api/logout' && method === 'POST') {
      loggedIn = false;
      return safeFulfill(route, { json: { ok: true } });
    }

    if (pathname === '/api/auth/config' && method === 'GET') {
      return safeFulfill(route, { json: { registrationEnabled: false, turnstileSiteKey: '' } });
    }

    if (!loggedIn) {
      return errorJson(401, 'UNAUTHORIZED', 'authentication required');
    }

    if (pathname === '/api/agents' && method === 'GET') {
      calls.agentLists.push({ account: activeAccount });
      const list = activeAccount === 'account_b' ? agentsB : agentsA;
      return safeFulfill(route, { json: { agents: structuredClone(list) } });
    }

    if (pathname === '/api/sessions' && method === 'GET') {
      return safeFulfill(route, { json: { sessions: [] } });
    }
    if (pathname === '/api/orchestrations' && method === 'GET') {
      return safeFulfill(route, { json: { runs: [] } });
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
    if (pathname === '/api/inbox' && method === 'GET') {
      return safeFulfill(route, {
        json: {
          interactions: [],
          deliveries: [],
          unavailableRunIds: [],
          hasMoreRuns: false,
          hasMoreDeliveries: false,
        },
      });
    }
    if (
      method === 'GET' &&
      (pathname.endsWith('/presets') ||
        pathname === '/api/tokens' ||
        pathname === '/api/bridge/releases' ||
        pathname === '/api/admin/users' ||
        pathname.startsWith('/api/automation') ||
        pathname.startsWith('/api/cli-config'))
    ) {
      return safeFulfill(route, { json: { presets: [], tokens: [], releases: [], users: [] } });
    }

    // --- GET /api/projects (cursor-paginated candidate loading) ---
    if (pathname === '/api/projects' && method === 'GET') {
      const beforeId = url.searchParams.get('beforeId') || '';
      calls.projectLists.push({ account: activeAccount, beforeId });

      if (activeAccount === 'account_b') {
        return safeFulfill(route, {
          json: { projects: structuredClone(projectsB), nextBeforeId: '' },
        });
      }

      if (state.candidateListMode === 'fail_500_once') {
        state.candidateListMode = 'paginated_3';
        return errorJson(500, 'STORE_ERROR', 'project work could not be saved or read');
      }

      if (state.candidateListMode === 'fail_bad_cursor_once') {
        state.candidateListMode = 'paginated_3';
        return errorJson(400, 'BAD_CURSOR', 'invalid pagination cursor');
      }

      if (state.candidateListMode === 'malformed_empty_with_cursor_once') {
        state.candidateListMode = 'paginated_3';
        return safeFulfill(route, {
          status: 200,
          json: { projects: [], nextBeforeId: 'prj_phantom_cursor' },
        });
      }

      if (state.candidateListMode === 'empty_only_ineligible') {
        return safeFulfill(route, {
          json: { projects: structuredClone(projectsPage1A), nextBeforeId: '' },
        });
      }

      if (state.candidateListMode === 'refresh_single_fresh' && !beforeId) {
        return safeFulfill(route, {
          json: {
            projects: [
              structuredClone(projectsPage1A[0]),
              {
                id: 'prj_fresh_after_refresh',
                name: 'Fresh Target After Refresh',
                description: 'Loaded cleanly by Refresh.',
                agentId: 'agt_tgt_ready',
                cwd: '/srv/repos/fresh-after-refresh',
                createdAt: now - 10,
              },
            ],
            nextBeforeId: '',
          },
        });
      }

      if (!beforeId) {
        const p1 = state.includeArchiveLiveInPage1
          ? [...projectsPage1A, ...projectsExtraArchiveA]
          : projectsPage1A;
        return safeFulfill(route, {
          json: {
            projects: structuredClone(p1),
            nextBeforeId: 'prj_archived',
          },
        });
      }

      if (beforeId === 'prj_archived') {
        if (state.holdLoadMoreOnce) {
          state.holdLoadMoreOnce = false;
          let releaseFn;
          const gate = new Promise((resolve) => {
            releaseFn = resolve;
          });
          state.heldLoadMoreResolvers.push(releaseFn);
          await gate;
          return safeFulfill(route, {
            json: {
              projects: [structuredClone(state.loadMoreSentinelProject)],
              nextBeforeId: '',
            },
          });
        }
        return safeFulfill(route, {
          json: {
            projects: structuredClone(projectsPage2A),
            nextBeforeId: 'prj_tgt_ready',
          },
        });
      }

      if (beforeId === 'prj_tgt_ready') {
        if (state.candidateListMode === 'cyclic_page3_once') {
          state.candidateListMode = 'paginated_3';
          return safeFulfill(route, {
            json: {
              projects: structuredClone(projectsPage3A),
              nextBeforeId: 'prj_archived', // repeats page-1 cursor!
            },
          });
        }
        return safeFulfill(route, {
          json: {
            projects: structuredClone(projectsPage3A),
            nextBeforeId: '',
          },
        });
      }

      return safeFulfill(route, { json: { projects: [], nextBeforeId: '' } });
    }

    // --- POST /api/projects/{projectID}/archive ---
    const archiveMatch = pathname.match(/^\/api\/projects\/([^/]+)\/archive$/);
    if (archiveMatch && method === 'POST') {
      const projectId = decodeURIComponent(archiveMatch[1]);
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      project.archivedAt = now;
      return safeFulfill(route, { json: { project: structuredClone(project) } });
    }

    // --- GET /api/projects/{projectID} ---
    const getProjectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (getProjectMatch && method === 'GET') {
      const projectId = decodeURIComponent(getProjectMatch[1]);
      const project = findProject(projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      const reqs = activeAccount === 'account_b' ? [] : requirementsByProjectA.get(projectId) || [];
      return safeFulfill(route, {
        json: {
          project: structuredClone(project),
          requirements: structuredClone(reqs),
          tasks: structuredClone(findTasks(projectId)),
          nextRequirementBeforeId: '',
          nextTaskBeforeId: '',
        },
      });
    }

    // --- GET /api/projects/{projectID}/knowledge-candidates & /schedules ---
    if (/^\/api\/projects\/[^/]+\/knowledge-candidates$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { candidates: [], nextBeforeId: '' } });
    }
    if (/^\/api\/projects\/[^/]+\/schedules$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { schedules: [] } });
    }

    // --- GET /api/projects/{projectID}/tasks/{taskID} ---
    const getTaskMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
    if (getTaskMatch && method === 'GET') {
      const projectId = decodeURIComponent(getTaskMatch[1]);
      const taskId = decodeURIComponent(getTaskMatch[2]);
      const project = findProject(projectId);
      const task = findTasks(projectId).find((t) => t.id === taskId);
      if (!project || !task) return errorJson(404, 'NOT_FOUND', 'task not found');
      const deliveries = findDeliveries(taskId);
      const latest = deliveries[0];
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
            runId: latest?.runId || '',
            runRequirementVersion: task.requirementVersion || 0,
            lastPromptSeq: latest?.promptSeq || 0,
            ...(latest ? { runStatus: 'completed' } : {}),
            deliveryCandidate: null,
          },
        },
      });
    }

    // --- GET /api/projects/{projectID}/tasks/{taskID}/deliveries ---
    const listDeliveriesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries$/);
    if (listDeliveriesMatch && method === 'GET') {
      const taskId = decodeURIComponent(listDeliveriesMatch[2]);
      return safeFulfill(route, {
        json: {
          deliveries: structuredClone(findDeliveries(taskId)),
          nextBeforeId: '',
        },
      });
    }

    // --- POST /api/projects/{projectID}/tasks/{taskID}/deliveries/{deliveryID}/handoff-check ---
    const handoffMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries\/([^/]+)\/handoff-check$/,
    );
    if (handoffMatch && method === 'POST') {
      const projectId = decodeURIComponent(handoffMatch[1]);
      const taskId = decodeURIComponent(handoffMatch[2]);
      const deliveryId = decodeURIComponent(handoffMatch[3]);
      const body = req.postDataJSON();
      assert.ok(
        body && typeof body === 'object' && !Array.isArray(body),
        'POST .../handoff-check: expected JSON object body',
      );
      assert.deepEqual(
        Object.keys(body),
        ['targetProjectId'],
        `POST .../handoff-check: body keys must strictly be ['targetProjectId'], got ${JSON.stringify(Object.keys(body))}`,
      );
      assert.ok(
        typeof body.targetProjectId === 'string' && body.targetProjectId.length > 0,
        'POST .../handoff-check: targetProjectId must be a non-empty string',
      );

      const info = {
        account: activeAccount,
        projectId,
        taskId,
        deliveryId,
        targetProjectId: body.targetProjectId,
        body: structuredClone(body),
        pathname,
      };
      calls.handoffChecks.push(info);

      if (state.holdHandoffPredicate && state.holdHandoffPredicate(info)) {
        let releaseFn;
        const gate = new Promise((resolve) => {
          releaseFn = resolve;
        });
        state.heldHandoffChecks.push({ info, release: releaseFn });
        await gate;
      }

      const override = state.nextHandoffResponse;
      if (typeof override === 'function') {
        const res = override(info);
        if (res) return safeFulfill(route, res);
      } else if (override) {
        return safeFulfill(route, override);
      }

      // Default positive `ready` matching the exact delivery's commit hash (SHA-1 or SHA-256)
      const delivery = findDeliveries(taskId).find((d) => d.id === deliveryId);
      const commit = delivery?.gitHead || SHA1_CURRENT;
      const tree = commit.length === 64 ? SHA256_TREE : SHA1_TREE;
      return safeFulfill(route, {
        status: 200,
        json: {
          status: 'ready',
          commit,
          tree,
          repository: CANONICAL_REPO,
        },
      });
    }

    assert.equal(method, 'GET', `Unexpected unmocked mutation: ${method} ${pathname}`);
    return safeFulfill(route, { json: {} });
  }

  return {
    calls,
    state,
    handleApi,
    isLoggedIn: () => loggedIn,
    getActiveAccount: () => activeAccount,
  };
}

async function main() {
  console.log('[FIXTURE] Starting PB-12 Cross-Machine Delivery Preflight desktop browser suite...');
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'proofbuddy-handoff-browser-'));
  const distDir = path.join(tempDir, 'dist');
  let staticServer = null;
  let browser = null;

  const pageErrors = [];
  const unexpectedConsoleErrors = [];
  const abortedUrls = [];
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
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('requestfailed', (req) => {
      const errText = req.failure()?.errorText || '';
      if (errText.includes('ERR_ABORTED')) {
        abortedUrls.push({ method: req.method(), url: req.url() });
      }
    });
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
    await page.routeWebSocket('**/ws/**', (ws) => ws.onMessage(() => {}));

    // =========================================================================
    // 1. Visibility & Zero Auto-Requests (Active vs Archived, Current & Historical Accepted vs Unaccepted)
    // =========================================================================
    await page.goto(`${staticServer.url}/work/projects/prj_src`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-project-header').waitFor({ state: 'visible' });
    await auditStrictHonestyAndNav(page, '1440x900 Work initial');

    const projectListsAfterMount = fixture.calls.projectLists.length;
    assert.ok(projectListsAfterMount >= 1, 'Expected initial sidebar GET /api/projects on Work mount');

    // Open ptk_main inspector — MUST NOT trigger extra GET /api/projects or any POST .../handoff-check!
    await page.getByTestId('work-task-inspect-ptk_main').click();
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await page.getByTestId('work-delivery-item-dlv_accepted_sha1').waitFor({ state: 'visible' });
    await page.getByTestId('work-delivery-item-dlv_accepted_hist_sha256').waitFor({ state: 'visible' });
    await page.getByTestId('work-delivery-item-dlv_unaccepted').waitFor({ state: 'visible' });
    await new Promise((resolve) => setTimeout(resolve, 150));

    assert.equal(
      fixture.calls.projectLists.length,
      projectListsAfterMount,
      'Before clicking preflight toggle, must issue ZERO extra GET /api/projects requests',
    );
    assert.equal(
      fixture.calls.handoffChecks.length,
      0,
      'Before clicking Run preflight, must issue ZERO POST .../handoff-check requests',
    );

    // Visibility rules on active project:
    assert.equal(
      await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').isVisible(),
      true,
      'Current accepted delivery on active project must show preflight toggle',
    );
    assert.equal(
      await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_hist_sha256').isVisible(),
      true,
      'Historical/superseded accepted delivery on active project must ALSO show preflight toggle',
    );
    assert.equal(
      await page.getByTestId('work-delivery-handoff-toggle-dlv_unaccepted').count(),
      0,
      'Unaccepted delivery must NOT show preflight toggle',
    );
    assert.equal(
      await page.getByTestId('work-handoff-panel').count(),
      0,
      'Preflight panel must stay closed until explicitly clicked',
    );

    // Archived project visibility rule: accepted delivery on archived project MUST NOT show preflight toggle
    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-project-filter-archived').click();
    await page.getByTestId('work-project-item-prj_archived').click();
    await page.getByTestId('work-archived-banner').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-inspect-ptk_arch').click();
    await page.getByTestId('work-delivery-item-dlv_arch_accepted').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-delivery-handoff-toggle-dlv_arch_accepted').count(),
      0,
      'Accepted delivery on archived project must NOT show preflight toggle',
    );
    assert.equal(fixture.calls.handoffChecks.length, 0);

    // Return to active project prj_src -> ptk_main
    await page.getByTestId('work-project-filter-active').click();
    await page.getByTestId('work-project-item-prj_src').click();
    await page.getByTestId('work-task-inspect-ptk_main').click();
    await page.getByTestId('work-delivery-item-dlv_accepted_sha1').waitFor({ state: 'visible' });
    console.log('[pass] 1. Visibility & zero auto-requests (active current/historical accepted vs unaccepted vs archived) verified');

    // =========================================================================
    // 2. Target Candidate Loading, Machine Reuse, Filtering, Cursor Pagination & No Auto-Selection
    // =========================================================================
    const agentListsBeforeOpen = fixture.calls.agentLists.length;
    const projectListsBeforeOpen = fixture.calls.projectLists.length;

    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await page.getByTestId('work-handoff-panel').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-handoff-panel').getAttribute('data-delivery-id'),
      'dlv_accepted_sha1',
    );

    // Page 1 has ONLY source, same agentId, same machineId (diff agentId), and archived + nextBeforeId!
    await page.getByTestId('work-handoff-empty-more-pages').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-load-more-targets').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-handoff-target-select').count(),
      0,
      'Dropdown must not show ineligible page-1 projects (source, same agentId, same machineId, archived)',
    );
    assert.equal(
      await page.getByTestId('work-handoff-run-btn').isDisabled(),
      true,
      'Run button must be disabled when no target project is selected',
    );
    assert.equal(
      fixture.calls.projectLists.length,
      projectListsBeforeOpen + 1,
      'Opening panel must fetch exactly 1 GET /api/projects page 1',
    );
    assert.equal(
      fixture.calls.agentLists.length,
      agentListsBeforeOpen,
      'Opening panel must reuse already-loaded machines (ZERO extra GET /api/agents calls)',
    );
    assert.equal(fixture.calls.handoffChecks.length, 0);

    // Source summary must show project name, machine name/hostname, and cwd
    const sourceSummaryText = await page.getByTestId('work-handoff-source-summary').innerText();
    assert.ok(sourceSummaryText.includes('Formal Proof Suite (Alpha)'), 'Source summary missing project name');
    assert.ok(sourceSummaryText.includes('Source Workstation Alpha'), 'Source summary missing machine name');
    assert.ok(sourceSummaryText.includes('/srv/repos/formal-suite'), 'Source summary missing cwd');

    // Click Load more -> Page 2 loads ONLY 1 eligible cross-machine active project (prj_tgt_ready)
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    assert.equal(
      fixture.calls.projectLists[fixture.calls.projectLists.length - 1].beforeId,
      'prj_archived',
      'Load more must pass exact beforeId cursor from page 1',
    );

    const page2Options = await page
      .getByTestId('work-handoff-target-select')
      .locator('option')
      .evaluateAll((opts) => opts.map((o) => o.value));
    assert.deepEqual(
      page2Options,
      ['', 'prj_tgt_ready'],
      'Page 2 must exclude all ineligible page-1 projects and include ONLY prj_tgt_ready plus empty placeholder',
    );
    assert.equal(
      await page.getByTestId('work-handoff-target-select').inputValue(),
      '',
      'Even with exactly 1 eligible target, dropdown MUST start unselected (value === "")',
    );
    assert.equal(
      await page.getByTestId('work-handoff-run-btn').isDisabled(),
      true,
      'Run button MUST remain disabled while dropdown is unselected',
    );
    assert.equal(fixture.calls.handoffChecks.length, 0);

    // Click Load more again -> Page 3 loads prj_tgt_b, prj_tgt_legacy, prj_tgt_offline & exhausts cursor
    await page.getByTestId('work-handoff-load-more-targets').click();
    await waitUntil(async () => (await page.getByTestId('work-handoff-load-more-targets').count()) === 0);
    assert.equal(
      fixture.calls.projectLists[fixture.calls.projectLists.length - 1].beforeId,
      'prj_tgt_ready',
      'Page 3 Load more must pass exact beforeId cursor from page 2',
    );
    const page3Options = await page
      .getByTestId('work-handoff-target-select')
      .locator('option')
      .evaluateAll((opts) => opts.map((o) => o.value));
    assert.deepEqual(page3Options, ['', 'prj_tgt_ready', 'prj_tgt_b', 'prj_tgt_legacy', 'prj_tgt_offline']);
    assert.equal(await page.getByTestId('work-handoff-target-select').inputValue(), '');

    // Select prj_tgt_ready -> shows explicit target project + machine name + status + cwd, does NOT auto-probe!
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    await page.getByTestId('work-handoff-target-summary').waitFor({ state: 'visible' });
    const readyTargetText = await page.getByTestId('work-handoff-target-summary').innerText();
    assert.ok(readyTargetText.includes('Formal Suite Mirror (Beta)'), 'Target summary missing project name');
    assert.ok(readyTargetText.includes('Target Cluster Beta'), 'Target summary missing machine name');
    assert.ok(readyTargetText.includes('beta-tgt.local'), 'Target summary missing hostname');
    assert.ok(readyTargetText.includes('/srv/repos/formal-suite-beta'), 'Target summary missing cwd');
    assert.equal(
      await page.getByTestId('work-handoff-target-machine-status').getAttribute('data-machine-online'),
      'true',
    );
    assert.equal(
      await page.getByTestId('work-handoff-target-machine-status').getAttribute('data-legacy-bridge'),
      'false',
    );
    assert.equal(await page.getByTestId('work-handoff-run-btn').isDisabled(), false);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      fixture.calls.handoffChecks.length,
      0,
      'Selecting a target project MUST NOT fire POST .../handoff-check automatically',
    );

    // Select legacy Bridge target -> shows legacy hint AND stays runnable for authoritative live Hub/Bridge status
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_legacy');
    await page.getByTestId('work-handoff-target-legacy-hint').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-handoff-target-machine-status').getAttribute('data-legacy-bridge'),
      'true',
    );
    assert.equal(await page.getByTestId('work-handoff-run-btn').isDisabled(), false);

    // Select offline target -> shows offline hint AND stays runnable for authoritative live Hub status
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_offline');
    await page.getByTestId('work-handoff-target-offline-hint').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-handoff-target-machine-status').getAttribute('data-machine-online'),
      'false',
    );
    assert.equal(await page.getByTestId('work-handoff-run-btn').isDisabled(), false);
    assert.equal(fixture.calls.handoffChecks.length, 0);

    // Safe empty state when all pages exhausted with 0 eligible targets
    fixture.state.candidateListMode = 'empty_only_ineligible';
    await page.getByTestId('work-handoff-refresh-candidates').click();
    await page.getByTestId('work-handoff-empty').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-handoff-load-more-targets').count(), 0);
    assert.equal(await page.getByTestId('work-handoff-run-btn').isDisabled(), true);

    // Candidate load failure (500 STORE_ERROR) + malformed candidate page (empty page with cursor) + retry
    fixture.state.candidateListMode = 'fail_500_once';
    await withExpectedHttpStatuses([500], async () => {
      await page.getByTestId('work-handoff-empty-refresh').click();
      await page.getByTestId('work-handoff-candidates-error').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-handoff-candidates-error').getAttribute('data-error-code'),
      'STORE_ERROR',
    );

    // Malformed candidate page (empty projects + non-empty nextBeforeId) -> INVALID_HANDOFF_RESPONSE
    fixture.state.candidateListMode = 'malformed_empty_with_cursor_once';
    await page.getByTestId('work-handoff-candidates-retry').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-handoff-candidates-error').getAttribute('data-error-code')) ===
        'INVALID_HANDOFF_RESPONSE',
      'Empty project page with non-empty nextBeforeId must fail with INVALID_HANDOFF_RESPONSE',
    );

    // Retry recovers cleanly into paginated 3-page flow
    await page.getByTestId('work-handoff-candidates-retry').click();
    await page.getByTestId('work-handoff-empty-more-pages').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });

    // 2b. Reviewer regression checks on failed Refresh with non-empty nextBeforeId & BAD_CURSOR retry:
    // Currently page 1 + page 2 are loaded, seenCursors has 'prj_archived', and nextBeforeId === 'prj_tgt_ready'.
    // (a) Failed Refresh MUST preserve cursor history (cyclic cursor 'prj_archived' on subsequent Load more is still rejected!)
    fixture.state.candidateListMode = 'fail_500_once';
    await withExpectedHttpStatuses([500], async () => {
      await page.getByTestId('work-handoff-refresh-candidates').click();
      await page.getByTestId('work-handoff-candidates-error').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-handoff-candidates-error').getAttribute('data-error-code'),
      'STORE_ERROR',
    );
    fixture.state.candidateListMode = 'cyclic_page3_once';
    await page.getByTestId('work-handoff-load-more-targets').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-handoff-candidates-error').getAttribute('data-error-code')) ===
        'INVALID_HANDOFF_RESPONSE',
      'Failed Refresh must NOT wipe cursor history; subsequent cyclic cursor must still fail as INVALID_HANDOFF_RESPONSE',
    );

    // (b) Failed Refresh followed by clicking Retry MUST re-request page 1 (beforeId === ''), NOT Load more!
    fixture.state.candidateListMode = 'fail_500_once';
    await withExpectedHttpStatuses([500], async () => {
      await page.getByTestId('work-handoff-refresh-candidates').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('work-handoff-candidates-error').getAttribute('data-error-code')) ===
          'STORE_ERROR',
      );
    });
    const listsBeforeRefreshRetry = fixture.calls.projectLists.length;
    await page.getByTestId('work-handoff-candidates-retry').click();
    await page.getByTestId('work-handoff-empty-more-pages').waitFor({ state: 'visible' });
    const refreshRetryCall = fixture.calls.projectLists[listsBeforeRefreshRetry];
    assert.ok(refreshRetryCall, 'Expected Retry after failed Refresh to issue GET /api/projects');
    assert.equal(
      refreshRetryCall.beforeId,
      '',
      `Retry after failed Refresh (with non-empty nextBeforeId) must request page 1 (beforeId === ""), got "${refreshRetryCall.beforeId}"`,
    );

    // (c) BAD_CURSOR on Load more -> clicking Retry MUST fall back to Refresh (beforeId === ''), NOT repeat broken cursor!
    fixture.state.candidateListMode = 'fail_bad_cursor_once';
    await withExpectedHttpStatuses([400], async () => {
      await page.getByTestId('work-handoff-load-more-targets').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('work-handoff-candidates-error').getAttribute('data-error-code')) ===
          'BAD_CURSOR',
      );
    });
    const listsBeforeBadCursorRetry = fixture.calls.projectLists.length;
    await page.getByTestId('work-handoff-candidates-retry').click();
    await page.getByTestId('work-handoff-empty-more-pages').waitFor({ state: 'visible' });
    const badCursorRetryCall = fixture.calls.projectLists[listsBeforeBadCursorRetry];
    assert.ok(badCursorRetryCall, 'Expected Retry after BAD_CURSOR to issue GET /api/projects');
    assert.equal(
      badCursorRetryCall.beforeId,
      '',
      `Retry after BAD_CURSOR must fall back to page 1 refresh (beforeId === ""), got "${badCursorRetryCall.beforeId}"`,
    );

    // Complete pagination to load all 3 pages for subsequent test sections
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-load-more-targets').click();
    await waitUntil(async () => (await page.getByTestId('work-handoff-load-more-targets').count()) === 0);
    console.log('[pass] 2. Target candidate loading, machine reuse, filtering, cursor pagination, no auto-selection, safe empty, error retry & cursor-history preservation verified');

    // =========================================================================
    // 3. Exact Request, Positive `ready` (SHA-1 & SHA-256), Copy, Layout/Theme/i18n & Tampered 200 Rejections
    // =========================================================================
    const storageBeforeCheck = await getStorageSnapshot(page);
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-ready-evidence').waitFor({ state: 'visible' });

    assert.equal(fixture.calls.handoffChecks.length, 1);
    const firstCheck = fixture.calls.handoffChecks[0];
    assert.equal(
      firstCheck.pathname,
      '/api/projects/prj_src/tasks/ptk_main/deliveries/dlv_accepted_sha1/handoff-check',
    );
    assert.deepEqual(firstCheck.body, { targetProjectId: 'prj_tgt_ready' });
    assert.deepEqual(Object.keys(firstCheck.body), ['targetProjectId']);
    assert.equal(fixture.calls.forbiddenMutations.length, 0);

    assert.equal(await page.getByTestId('work-handoff-result').getAttribute('data-handoff-status'), 'ready');
    assert.equal(await page.getByTestId('work-handoff-result').getAttribute('data-handoff-side'), '');
    assert.equal((await page.getByTestId('work-handoff-ready-repository').innerText()).trim(), CANONICAL_REPO);
    assert.equal((await page.getByTestId('work-handoff-ready-commit').innerText()).trim(), SHA1_CURRENT);
    assert.equal((await page.getByTestId('work-handoff-ready-tree').innerText()).trim(), SHA1_TREE);
    await page.getByTestId('work-handoff-local-only-notice').waitFor({ state: 'visible' });
    const noticeText = await page.getByTestId('work-handoff-local-only-notice').innerText();
    assert.ok(/local/i.test(noticeText) && /fetch/i.test(noticeText), `Expected local-only notice, got: ${noticeText}`);

    // Verify all 3 copy buttons work
    for (const field of ['repository', 'commit', 'tree']) {
      const btn = page.getByTestId(`work-handoff-copy-${field}`);
      await btn.click();
      await waitUntil(
        async () => (await btn.getAttribute('aria-label')) === 'Copied',
        `Expected copy button for ${field} to enter Copied feedback state`,
      );
    }

    // Verify Check again button triggers a fresh check
    await page.getByTestId('work-handoff-retry-btn').click();
    await waitUntil(() => fixture.calls.handoffChecks.length === 2, 'Expected Check again to fire second POST');
    await page.getByTestId('work-handoff-ready-evidence').waitFor({ state: 'visible' });

    // Assert ZERO preflight data persisted in localStorage or sessionStorage
    const storageAfterCheck = await getStorageSnapshot(page);
    assert.deepEqual(
      storageAfterCheck,
      storageBeforeCheck,
      'Preflight results must NEVER be persisted to localStorage or sessionStorage',
    );

    // Desktop geometry, EN/ZH, Light/Dark at BOTH 1440x900 AND 1024x768 with verified `ready` panel open!
    await assertNoHorizontalOverflow(page, '1440x900 EN Light ready');
    await assertHandoffGeometryNotClipped(page, '1440x900 EN Light ready');
    await auditStrictHonestyAndNav(page, '1440x900 EN Light ready');

    // Check 1024x768 EN Light ready (compact desktop: sidebar collapses while inspector stays open)
    await page.setViewportSize({ width: 1024, height: 768 });
    await assertNoHorizontalOverflow(page, '1024x768 EN Light ready');
    await assertHandoffGeometryNotClipped(page, '1024x768 EN Light ready');
    await auditStrictHonestyAndNav(page, '1024x768 EN Light ready');

    // Return to 1440x900, switch to Dark theme -> capture Screenshot #1 (verified ready, dark theme)
    await page.setViewportSize({ width: 1440, height: 900 });
    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')));
    await assertNoHorizontalOverflow(page, '1440x900 EN Dark ready');
    await assertHandoffGeometryNotClipped(page, '1440x900 EN Dark ready');
    await auditStrictHonestyAndNav(page, '1440x900 EN Dark ready');
    await page.getByTestId('work-handoff-panel').scrollIntoViewIfNeeded();
    const shot1 = await saveScreenshotIfConfigured(page, 'pb12-1440x900-dark-ready.png');

    // Switch to ZH Dark @ 1440x900
    await page.getByTestId('work-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-handoff-panel').innerText()).includes('跨机器交付预检'),
    );
    await assertNoHorizontalOverflow(page, '1440x900 ZH Dark ready');
    await assertHandoffGeometryNotClipped(page, '1440x900 ZH Dark ready');
    await auditStrictHonestyAndNav(page, '1440x900 ZH Dark ready');

    // Check 1024x768 ZH Dark ready
    await page.setViewportSize({ width: 1024, height: 768 });
    await assertNoHorizontalOverflow(page, '1024x768 ZH Dark ready');
    await assertHandoffGeometryNotClipped(page, '1024x768 ZH Dark ready');
    await auditStrictHonestyAndNav(page, '1024x768 ZH Dark ready');

    // Return to 1440x900, switch back to EN Light
    await page.setViewportSize({ width: 1440, height: 900 });
    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')));
    await page.getByTestId('work-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-handoff-panel').innerText()).includes('Cross-machine delivery preflight'),
    );
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_hist_sha256').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-handoff-panel').getAttribute('data-delivery-id')) ===
        'dlv_accepted_hist_sha256',
      'Opening historical delivery preflight must switch panel to dlv_accepted_hist_sha256',
    );
    assert.equal(
      await page.getByTestId('work-handoff-panel').count(),
      1,
      'At most ONE preflight panel may be open at a time',
    );
    assert.equal(
      await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').getAttribute('data-handoff-open'),
      'false',
    );
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-ready-evidence').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('work-handoff-ready-commit').innerText()).trim(), SHA256_HIST);
    assert.equal((await page.getByTestId('work-handoff-ready-tree').innerText()).trim(), SHA256_TREE);
    await assertNoHorizontalOverflow(page, '1440x900 SHA-256 ready');
    await assertHandoffGeometryNotClipped(page, '1440x900 SHA-256 ready');

    // Switch back to dlv_accepted_sha1 for tampered 200 OK validation tests
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-handoff-panel').getAttribute('data-delivery-id')) ===
        'dlv_accepted_sha1',
    );
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-load-more-targets').click();
    await waitUntil(async () => (await page.getByTestId('work-handoff-load-more-targets').count()) === 0);
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');

    const tampered200Cases = [
      {
        label: 'commit mismatch from another delivery',
        response: { status: 200, json: { status: 'ready', commit: SHA1_OTHER_COMMIT, tree: SHA1_TREE, repository: CANONICAL_REPO } },
      },
      {
        label: 'short commit hash',
        response: { status: 200, json: { status: 'ready', commit: 'a1b2c3d', tree: SHA1_TREE, repository: CANONICAL_REPO } },
      },
      {
        label: 'missing tree',
        response: { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: '', repository: CANONICAL_REPO } },
      },
      {
        label: 'wrong-length tree (64-char for 40-char commit)',
        response: { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: SHA256_TREE, repository: CANONICAL_REPO } },
      },
      {
        label: 'non-canonical repo uppercase',
        response: { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: SHA1_TREE, repository: 'github.com/Proof-Org/Formal-Suite' } },
      },
      {
        label: 'non-canonical repo with credentials',
        response: { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: SHA1_TREE, repository: 'https://tok@github.com/proof-org/formal-suite' } },
      },
      {
        label: 'non-canonical non-GitHub repo',
        response: { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: SHA1_TREE, repository: 'gitlab.com/proof-org/formal-suite' } },
      },
      {
        label: 'non-canonical dot-dot repo',
        response: { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: SHA1_TREE, repository: 'github.com/proof-org/..' } },
      },
      {
        label: 'empty JSON 200 {}',
        response: { status: 200, json: {} },
      },
      {
        label: 'HTML 200 proxy page',
        response: { status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><html><body>proxy</body></html>' },
      },
      {
        label: 'side-scoped status leaking evidence',
        response: { status: 200, json: { status: 'offline', side: 'target', repository: CANONICAL_REPO } },
      },
      {
        label: 'mismatch status with unexpected side',
        response: { status: 200, json: { status: 'tree_mismatch', side: 'source' } },
      },
    ];

    for (const tc of tampered200Cases) {
      fixture.state.nextHandoffResponse = tc.response;
      const beforeCount = fixture.calls.handoffChecks.length;
      await page.getByTestId('work-handoff-run-btn').click();
      await waitUntil(() => fixture.calls.handoffChecks.length === beforeCount + 1, `Expected POST for ${tc.label}`);
      await page.getByTestId('work-handoff-error').waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId('work-handoff-error').getAttribute('data-error-code'),
        'INVALID_HANDOFF_RESPONSE',
        `Tampered 200 (${tc.label}) must surface INVALID_HANDOFF_RESPONSE`,
      );
      assert.equal(
        await page.getByTestId('work-handoff-error').getAttribute('data-error-kind'),
        'invalid_response',
        `Tampered 200 (${tc.label}) must have data-error-kind="invalid_response"`,
      );
      assert.equal(
        await page.getByTestId('work-handoff-result').count(),
        0,
        `Tampered 200 (${tc.label}) must NEVER render work-handoff-result`,
      );
      assert.equal(
        await page.getByTestId('work-handoff-ready-evidence').count(),
        0,
        `Tampered 200 (${tc.label}) must NEVER render ready evidence`,
      );
    }
    fixture.state.nextHandoffResponse = null;
    console.log('[pass] 3. Exact request, ready (SHA-1 & SHA-256), copy, 1440/1024 EN/ZH Light/Dark layout, & 12 tampered 200 rejections verified');

    // =========================================================================
    // 4. All 7 Side-Scoped Statuses (source & target = 14) + Both Mismatch Statuses + Retry
    // =========================================================================
    for (const status of SIDE_STATUSES) {
      let sourceDetailText = '';
      let targetDetailText = '';
      for (const side of ['source', 'target']) {
        fixture.state.nextHandoffResponse = { status: 200, json: { status, side } };
        const beforeCount = fixture.calls.handoffChecks.length;
        await page.getByTestId('work-handoff-run-btn').click();
        await waitUntil(
          () => fixture.calls.handoffChecks.length === beforeCount + 1,
          `Expected POST for ${status}/${side}`,
        );
        await waitUntil(
          async () =>
            (await page.getByTestId('work-handoff-result').getAttribute('data-handoff-status')) === status &&
            (await page.getByTestId('work-handoff-result').getAttribute('data-handoff-side')) === side,
          `Expected status=${status}, side=${side}`,
        );
        assert.equal(
          await page.getByTestId('work-handoff-result-side').getAttribute('data-side'),
          side,
        );
        assert.equal(await page.getByTestId('work-handoff-ready-evidence').count(), 0);
        assert.equal(await page.getByTestId('work-handoff-result-mismatch').count(), 0);
        const resultText = await page.getByTestId('work-handoff-result').innerText();
        assert.equal(resultText.includes(CANONICAL_REPO), false, `${status}/${side} leaked repository`);
        assert.equal(resultText.includes(SHA1_CURRENT), false, `${status}/${side} leaked commit`);
        assert.equal(resultText.includes(SHA1_TREE), false, `${status}/${side} leaked tree`);
        if (side === 'source') sourceDetailText = resultText;
        if (side === 'target') targetDetailText = resultText;
      }
      assert.notEqual(
        sourceDetailText,
        targetDetailText,
        `Status ${status} must clearly distinguish source vs target copy`,
      );
    }

    // Capture Screenshot #2 at 1024x768 light theme on commit_unavailable (target)
    await page.setViewportSize({ width: 1024, height: 768 });
    if (await page.getByTestId('work-surface-chat').isVisible()) {
      await page.getByTestId('work-desktop-sidebar-toggle').click();
    }
    await assertNoHorizontalOverflow(page, '1024x768 EN Light commit_unavailable target');
    await assertHandoffGeometryNotClipped(page, '1024x768 EN Light commit_unavailable target');
    await page.getByTestId('work-handoff-panel').scrollIntoViewIfNeeded();
    const shot2 = await saveScreenshotIfConfigured(page, 'pb12-1024x768-light-side-status.png');

    // Both mismatch statuses: repository_mismatch & tree_mismatch
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const status of MISMATCH_STATUSES) {
      fixture.state.nextHandoffResponse = { status: 200, json: { status } };
      const beforeCount = fixture.calls.handoffChecks.length;
      await page.getByTestId('work-handoff-run-btn').click();
      await waitUntil(() => fixture.calls.handoffChecks.length === beforeCount + 1);
      await waitUntil(
        async () =>
          (await page.getByTestId('work-handoff-result').getAttribute('data-handoff-status')) === status,
      );
      assert.equal(await page.getByTestId('work-handoff-result').getAttribute('data-handoff-side'), '');
      assert.equal(await page.getByTestId('work-handoff-result-mismatch').isVisible(), true);
      assert.equal(await page.getByTestId('work-handoff-result-side').count(), 0);
      assert.equal(await page.getByTestId('work-handoff-ready-evidence').count(), 0);
      const mismatchText = await page.getByTestId('work-handoff-result').innerText();
      assert.equal(mismatchText.includes(CANONICAL_REPO), false, `${status} leaked repository`);
      assert.equal(mismatchText.includes(SHA1_CURRENT), false, `${status} leaked commit`);
      assert.equal(mismatchText.includes(SHA1_TREE), false, `${status} leaked tree`);
    }

    // Capture Screenshot #3 at 1440x900 ZH Dark theme showing repository_mismatch (zero leaked evidence)
    fixture.state.nextHandoffResponse = { status: 200, json: { status: 'repository_mismatch' } };
    await page.getByTestId('work-handoff-retry-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-handoff-result').getAttribute('data-handoff-status')) ===
        'repository_mismatch',
    );
    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => document.documentElement.classList.contains('dark')));
    await page.getByTestId('work-lang-toggle').click();
    await waitUntil(async () =>
      (await page.getByTestId('work-handoff-result').innerText()).includes('双端不一致'),
    );
    await assertNoHorizontalOverflow(page, '1440x900 ZH Dark repository_mismatch');
    await assertHandoffGeometryNotClipped(page, '1440x900 ZH Dark repository_mismatch');
    await auditStrictHonestyAndNav(page, '1440x900 ZH Dark repository_mismatch');
    await page.getByTestId('work-handoff-panel').scrollIntoViewIfNeeded();
    const shot3 = await saveScreenshotIfConfigured(page, 'pb12-1440x900-zh-dark-mismatch.png');

    // Switch back to EN Light and verify Retry button recovers from non-ready -> ready
    await page.getByTestId('work-lang-toggle').click();
    await page.getByTestId('work-theme-toggle').click();
    await waitUntil(() => page.evaluate(() => !document.documentElement.classList.contains('dark')));

    fixture.state.nextHandoffResponse = null; // back to `ready`
    await page.getByTestId('work-handoff-retry-btn').click();
    await page.getByTestId('work-handoff-ready-evidence').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-handoff-result').getAttribute('data-handoff-status'), 'ready');
    console.log('[pass] 4. All 7 side-scoped statuses (source & target) + 2 mismatch statuses + zero leaked evidence + Retry verified');

    // =========================================================================
    // 5. Older Hub (Plain-Text 404/405/501) vs Structured JSON Domain Errors (404 NOT_FOUND & 409 codes)
    // =========================================================================
    for (const httpStatus of [404, 405, 501]) {
      fixture.state.nextHandoffResponse = {
        status: httpStatus,
        contentType: 'text/plain; charset=utf-8',
        body: `older hub HTTP ${httpStatus}`,
      };
      await withExpectedHttpStatuses([httpStatus], async () => {
        await page.getByTestId('work-handoff-run-btn').click();
        await page.getByTestId('work-handoff-unsupported-hub').waitFor({ state: 'visible' });
      });
      assert.equal(
        await page.getByTestId('work-handoff-error').count(),
        0,
        `Plain-text ${httpStatus} must render unsupported-hub notice, NOT generic error`,
      );
      assert.equal(await page.getByTestId('work-handoff-result').count(), 0);
      // Confirm existing project/delivery flows remain visible and usable
      assert.equal(await page.getByTestId('work-delivery-item-dlv_accepted_sha1').isVisible(), true);
      assert.equal(await page.getByTestId('work-delivery-item-dlv_unaccepted').isVisible(), true);
    }

    const domainErrorCases = [
      { status: 404, code: 'NOT_FOUND', message: 'project, requirement, task or machine was not found' },
      { status: 409, code: 'PROJECT_HANDOFF_SAME_MACHINE', message: 'the target project must be on a different machine' },
      { status: 409, code: 'PROJECT_HANDOFF_SCOPE_CHANGED', message: 'the project handoff changed during the check' },
      { status: 409, code: 'PROJECT_DIRECTORY_UNAVAILABLE', message: 'directory was not reported by the machine' },
      { status: 409, code: 'PROJECT_ARCHIVED', message: 'project is archived' },
      { status: 409, code: 'PROJECT_DELIVERY_UNVERIFIED', message: 'delivery is not accepted or commit is invalid' },
    ];

    for (const tc of domainErrorCases) {
      fixture.state.nextHandoffResponse = {
        status: tc.status,
        json: { error: tc.message, code: tc.code, message: tc.message },
      };
      await withExpectedHttpStatuses([tc.status], async () => {
        await page.getByTestId('work-handoff-run-btn').click();
        await waitUntil(
          async () =>
            (await page.getByTestId('work-handoff-error').count()) === 1 &&
            (await page.getByTestId('work-handoff-error').getAttribute('data-error-code')) === tc.code,
          `Expected domain error banner with data-error-code="${tc.code}"`,
        );
      });
      assert.equal(
        await page.getByTestId('work-handoff-unsupported-hub').count(),
        0,
        `Structured JSON ${tc.status} ${tc.code} must NEVER be misclassified as older Hub`,
      );
      assert.equal(
        await page.getByTestId('work-handoff-error').getAttribute('data-error-kind'),
        'domain_error',
      );
    }
    fixture.state.nextHandoffResponse = null;
    console.log('[pass] 5. Older Hub plain-text 404/405/501 vs JSON 404 NOT_FOUND & all 5 409 domain errors verified');

    // =========================================================================
    // 6. Concurrency & Cancellation Races (Held/Deferred Responses)
    // =========================================================================
    const releaseAllHeldChecks = () => {
      for (const item of fixture.state.heldHandoffChecks.splice(0)) {
        item.release();
      }
    };

    // 6a. Target switch mid-flight: Target A held -> switch to Target B -> release Target A late -> never shown on Target B
    fixture.state.holdHandoffPredicate = (info) => info.targetProjectId === 'prj_tgt_ready';
    fixture.state.nextHandoffResponse = (info) =>
      info.targetProjectId === 'prj_tgt_ready'
        ? { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: SHA1_TREE, repository: 'github.com/stale-target-a/leaked' } }
        : { status: 200, json: { status: 'ready', commit: SHA1_CURRENT, tree: SHA1_TREE, repository: 'github.com/target-b/clean' } };

    const abortsBeforeTargetSwitch = abortedUrls.length;
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-checking').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.state.heldHandoffChecks.length === 1, 'Expected Target A check to be held');

    // Switch to Target B while Target A is in flight
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_b');
    await waitUntil(async () => (await page.getByTestId('work-handoff-checking').count()) === 0);
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeTargetSwitch).some((u) => u.url.includes('/handoff-check')),
      'Target switch mid-flight must abort in-flight handoff-check request',
    );
    releaseAllHeldChecks();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('work-handoff-result').count(), 0, 'Target A late result must NEVER appear on Target B');

    // Now run Target B cleanly
    fixture.state.holdHandoffPredicate = null;
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-ready-evidence').waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByTestId('work-handoff-ready-repository').innerText()).trim(),
      'github.com/target-b/clean',
    );

    // 6b. Delivery switch mid-flight: Delivery 1 held -> open Delivery 2 -> release Delivery 1 late -> never shown on Delivery 2
    fixture.state.holdHandoffPredicate = (info) => info.deliveryId === 'dlv_accepted_sha1';
    fixture.state.nextHandoffResponse = null;
    const abortsBeforeDeliverySwitch = abortedUrls.length;
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-checking').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.state.heldHandoffChecks.length === 1);

    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_hist_sha256').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-handoff-panel').getAttribute('data-delivery-id')) ===
        'dlv_accepted_hist_sha256',
    );
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeDeliverySwitch).some((u) => u.url.includes('/dlv_accepted_sha1/handoff-check')),
      'Delivery switch mid-flight must abort Delivery 1 check',
    );
    releaseAllHeldChecks();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('work-handoff-result').count(), 0, 'Delivery 1 late result must NEVER appear on Delivery 2');

    // 6c. Task switch mid-flight: Task 1 held -> switch to Task 2 -> release Task 1 late -> never shown
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    fixture.state.holdHandoffPredicate = (info) => info.taskId === 'ptk_main';
    const abortsBeforeTaskSwitch = abortedUrls.length;
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-checking').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.state.heldHandoffChecks.length === 1);

    await page.getByTestId('work-task-inspect-ptk_second').click();
    await page.getByTestId('work-delivery-item-dlv_task2_accepted').waitFor({ state: 'visible' });
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeTaskSwitch).some((u) => u.url.includes('/ptk_main/deliveries/')),
      'Task switch mid-flight must abort Task 1 check',
    );
    releaseAllHeldChecks();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('work-handoff-panel').count(), 0, 'Task switch must close previous preflight panel');
    await page.getByTestId('work-delivery-handoff-toggle-dlv_task2_accepted').click();
    await page.getByTestId('work-handoff-panel').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-handoff-result').count(), 0, 'Task 1 result must NEVER leak into Task 2');

    // 6d. Project switch mid-flight: Project prj_src held -> switch to prj_same_agent -> aborted & never shown
    await page.getByTestId('work-task-inspect-ptk_main').click();
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    fixture.state.holdHandoffPredicate = (info) => info.projectId === 'prj_src';
    const abortsBeforeProjectSwitch = abortedUrls.length;
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-checking').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.state.heldHandoffChecks.length === 1);

    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-project-item-prj_same_agent').click();
    await page.getByTestId('work-task-item-ptk_sibling').waitFor({ state: 'visible' });
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeProjectSwitch).some((u) => u.url.includes('/prj_src/tasks/')),
      'Project switch mid-flight must abort previous project preflight check',
    );
    releaseAllHeldChecks();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('work-handoff-panel').count(), 0);

    // 6e. Route leave mid-flight: Work -> Chat -> release late -> back to Work -> aborted & never shown
    await page.getByTestId('work-project-item-prj_src').click();
    await page.getByTestId('work-task-inspect-ptk_main').click();
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    fixture.state.holdHandoffPredicate = (info) => info.projectId === 'prj_src';
    const abortsBeforeRouteLeave = abortedUrls.length;
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-checking').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.state.heldHandoffChecks.length === 1);

    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-surface-chat').click();
    await page.getByTestId('sidebar-work-btn').waitFor({ state: 'visible' });
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeRouteLeave).some((u) => u.url.includes('/handoff-check')),
      'Route leave (Work -> Chat) mid-flight must abort in-flight preflight check',
    );
    releaseAllHeldChecks();
    await new Promise((resolve) => setTimeout(resolve, 150));

    await page.getByTestId('sidebar-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-project-item-prj_src').click();
    await page.getByTestId('work-task-inspect-ptk_main').click();
    await page.getByTestId('work-delivery-item-dlv_accepted_sha1').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-handoff-panel').count(), 0);

    // 6f. Project archived mid-flight -> aborts check, unmounts panel, hides preflight toggle
    fixture.state.includeArchiveLiveInPage1 = true;
    await page.getByTestId('work-sidebar-refresh-btn').click();
    await page.getByTestId('work-project-item-prj_archive_live').waitFor({ state: 'visible' });
    await page.getByTestId('work-project-item-prj_archive_live').click();
    await page.getByTestId('work-task-inspect-ptk_arch_live').click();
    await page.getByTestId('work-delivery-handoff-toggle-dlv_arch_live_accepted').click();
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    fixture.state.holdHandoffPredicate = (info) => info.projectId === 'prj_archive_live';
    const abortsBeforeArchive = abortedUrls.length;
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-checking').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.state.heldHandoffChecks.length === 1);

    await page.getByTestId('work-archive-project-btn').click();
    await page.getByTestId('work-archive-project-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-archive-confirm-btn').click();
    await page.getByTestId('work-archived-banner').waitFor({ state: 'visible' });
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeArchive).some((u) => u.url.includes('/prj_archive_live/tasks/')),
      'Archiving project mid-flight must abort in-flight preflight check',
    );
    releaseAllHeldChecks();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('work-handoff-panel').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-handoff-toggle-dlv_arch_live_accepted').count(), 0);
    fixture.state.includeArchiveLiveInPage1 = false;

    // 6g. Candidate Load-more races (Refresh during held Load more & Close during held Load more)
    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-project-item-prj_src').click();
    await page.getByTestId('work-task-inspect-ptk_main').click();
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await page.getByTestId('work-handoff-empty-more-pages').waitFor({ state: 'visible' });

    // Race 1: Hold Load more -> click Refresh -> stale page-2 sentinel NEVER appended!
    fixture.state.holdLoadMoreOnce = true;
    const abortsBeforeLoadMoreRefresh = abortedUrls.length;
    await page.getByTestId('work-handoff-load-more-targets').click();
    await waitUntil(() => fixture.state.heldLoadMoreResolvers.length === 1, 'Expected Load more GET to be held');

    fixture.state.candidateListMode = 'refresh_single_fresh';
    await page.getByTestId('work-handoff-refresh-candidates').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeLoadMoreRefresh).some((u) => u.url.includes('beforeId=prj_archived')),
      'Clicking Refresh during held Load more must abort stale Load-more request',
    );
    for (const r of fixture.state.heldLoadMoreResolvers.splice(0)) r();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const afterRefreshOpts = await page
      .getByTestId('work-handoff-target-select')
      .locator('option')
      .evaluateAll((opts) => opts.map((o) => o.value));
    assert.deepEqual(
      afterRefreshOpts,
      ['', 'prj_fresh_after_refresh'],
      'Stale Load-more page must NEVER be appended after Refresh',
    );

    // Race 2: Hold Load more -> click Close -> stale page-2 sentinel NEVER leaks on reopen!
    fixture.state.candidateListMode = 'paginated_3';
    await page.getByTestId('work-handoff-refresh-candidates').click();
    await page.getByTestId('work-handoff-empty-more-pages').waitFor({ state: 'visible' });
    fixture.state.holdLoadMoreOnce = true;
    const abortsBeforeLoadMoreClose = abortedUrls.length;
    await page.getByTestId('work-handoff-load-more-targets').click();
    await waitUntil(() => fixture.state.heldLoadMoreResolvers.length === 1);

    await page.getByTestId('work-handoff-close').click();
    await waitUntil(async () => (await page.getByTestId('work-handoff-panel').count()) === 0);
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeLoadMoreClose).some((u) => u.url.includes('beforeId=prj_archived')),
      'Closing panel during held Load more must abort stale Load-more request',
    );
    for (const r of fixture.state.heldLoadMoreResolvers.splice(0)) r();
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Reopen and verify clean page 1 (zero stale sentinel)
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await page.getByTestId('work-handoff-empty-more-pages').waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByTestId('work-handoff-panel').innerText()).includes('STALE PAGE 2 SENTINEL'),
      false,
    );

    // 6h. Account logout/switch mid-flight: Account A held check -> Logout -> release late -> sign in Account B -> never leaks
    await page.getByTestId('work-handoff-load-more-targets').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    await page.getByTestId('work-handoff-target-select').selectOption('prj_tgt_ready');
    fixture.state.holdHandoffPredicate = (info) => info.account === 'account_a';
    fixture.state.nextHandoffResponse = {
      status: 200,
      json: {
        status: 'ready',
        commit: SHA1_CURRENT,
        tree: SHA1_TREE,
        repository: SECRET_ACCOUNT_A_REPO,
      },
    };
    const abortsBeforeLogout = abortedUrls.length;
    await page.getByTestId('work-handoff-run-btn').click();
    await page.getByTestId('work-handoff-checking').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.state.heldHandoffChecks.length === 1);

    await logoutViaChatSettingsUi(page);
    assert.equal(fixture.isLoggedIn(), false);
    await waitUntil(
      () => abortedUrls.slice(abortsBeforeLogout).some((u) => u.url.includes('/handoff-check')),
      'Account logout mid-flight must abort in-flight preflight check',
    );
    releaseAllHeldChecks();
    await new Promise((resolve) => setTimeout(resolve, 200));

    // Sign in as Account B (same prj_src/ptk_main/dlv_accepted_sha1 IDs, different userId!)
    fixture.state.holdHandoffPredicate = null;
    fixture.state.nextHandoffResponse = null;
    await loginViaUi(page, 'bob');
    assert.equal(fixture.getActiveAccount(), 'account_b');
    await page.getByTestId('sidebar-work-btn').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    await ensureWorkSidebarOpen(page);
    await page.getByTestId('work-project-item-prj_src').click();
    await page.getByTestId('work-task-inspect-ptk_main').click();
    await page.getByTestId('work-delivery-handoff-toggle-dlv_accepted_sha1').click();
    await page.getByTestId('work-handoff-target-select').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-handoff-panel').getAttribute('data-scope-key'),
      'usr_qa_b::prj_src::ptk_main::dlv_accepted_sha1',
      'Account B scope key must include usr_qa_b',
    );
    assert.equal(await page.getByTestId('work-handoff-result').count(), 0);
    const bodyTextAccountB = await page.locator('body').innerText();
    assert.equal(
      bodyTextAccountB.includes(SECRET_ACCOUNT_A_REPO),
      false,
      'Account A preflight repository MUST NEVER leak into Account B UI',
    );
    const storageAccountB = JSON.stringify(await getStorageSnapshot(page));
    assert.equal(
      storageAccountB.includes(SECRET_ACCOUNT_A_REPO),
      false,
      'Account A preflight repository MUST NEVER leak into Account B storage',
    );

    console.log(
      '[pass] 6. All concurrency & cancellation races (target, delivery, task, project, route leave, archive, Load-more vs Refresh/Close, account logout/switch) verified',
    );

    assert.equal(fixture.calls.forbiddenMutations.length, 0, 'Zero run start/continue requests allowed');
    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `Unexpected console errors: ${JSON.stringify(unexpectedConsoleErrors)}`,
    );

    console.log(
      '[PASS] PB-12 Cross-Machine Delivery Preflight desktop browser suite passed completely.',
      JSON.stringify({
        totalHandoffChecks: fixture.calls.handoffChecks.length,
        screenshots: [shot1, shot2, shot3].filter(Boolean),
      }),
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
