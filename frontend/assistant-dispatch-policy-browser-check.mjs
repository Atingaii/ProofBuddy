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

// FIXTURE SUITE — Comprehensive PB-10 Supervisor Project-Dispatch Policy browser QA:
// - Builds Vite production bundle into an isolated os.tmpdir() directory (NEVER touches internal/web/static/)
//   or serves TEST_STATIC_DIR if explicitly provided.
// - Covers all 8 verification groups:
//   1. Desktop layout & bilingual (EN/ZH) + theme (Light/Dark) checks at 1440x900 & 1024x768,
//      exact 5-surface topbar nav (.asst-surface-switcher), zero overflow, zero clipped controls.
//   2. Independence from Assistant binding (unbound assistant null + failed GET /api/assistant 500).
//   3. Pause/Resume, strict 2-key PATCH payload { paused, expectedRevision } (Go DisallowUnknownFields),
//      Go 400 BAD_PROJECT_DISPATCH_POLICY & strict { code, message } errors, same-state no-bump 200,
//      distinct policy rev vs schedule rev, CAS 409 conflict (auto-refetch success with zero auto-retry PATCH +
//      auto-refetch 503 failure & recovery).
//   4. Transport retry (503 dropped before server + same-state no-bump, and 503 after server commit
//      reconciling cleanly via 409 PROJECT_DISPATCH_POLICY_CHANGED + auto-refetch).
//   5. Stale GET response protection on both AssistantDispatchPolicyControl and ProjectSchedulesPanel.
//   6. Guarded unknown / malformed 200 {} / 500 / refresh-failure after ready / older-Hub plain 404/405/501
//      unavailable vs domain JSON 404 { code: 'NOT_FOUND' }.
//   7. Project Schedules pause notice + Go 409 run-now precedence (stale revision / disabled schedule /
//      archived project before PROJECT_DISPATCH_PAUSED) + interrupted run-now retry +
//      plan history (accepted run link + #promptSeq, deferred reason, cancel pending) + schedule editing +
//      manual task run + normal Assistant chat over WS while paused + Resume + Account-switch isolation.
//   8. Phone & short-height compose viewport regressions (390x844, 390x400, 844x390) verifying composer
//      reachability within viewport, >= 48px touch targets on 390x844, policy alert & unbound behavior, and
//      zero horizontal overflow.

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

async function safeFulfill(route, response) {
  try {
    await route.fulfill(response);
  } catch (err) {
    const msg = String(err?.message || err);
    if (
      /Target page, context or browser has been closed|Route is already handled|already handled|aborted|Request failed/i.test(
        msg,
      )
    ) {
      return;
    }
    throw err;
  }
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

async function assertContainerControlsNotClipped(page, selector, label) {
  const issues = await page.evaluate((sel) => {
    const container = document.querySelector(sel);
    if (!container) return [{ reason: `missing container ${sel}` }];
    const boxRect = container.getBoundingClientRect();
    const problems = [];
    const controls = Array.from(container.querySelectorAll('button, a'));
    for (const el of controls) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > window.innerWidth + 2 || rect.left < -2) {
        problems.push({
          reason: 'outside-viewport',
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 48),
          rect: { left: Math.round(rect.left), right: Math.round(rect.right) },
          viewport: window.innerWidth,
        });
      }
      if (rect.right > boxRect.right + 4 || rect.left < boxRect.left - 4) {
        problems.push({
          reason: 'overflows-container',
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 48),
          rect: { left: Math.round(rect.left), right: Math.round(rect.right) },
          container: { left: Math.round(boxRect.left), right: Math.round(boxRect.right) },
        });
      }
      if (Math.ceil(el.scrollWidth) > Math.ceil(el.clientWidth) + 2) {
        problems.push({
          reason: 'clipped-control-text',
          testId: el.getAttribute('data-testid') || '',
          text: (el.textContent || '').trim().slice(0, 48),
          scrollWidth: Math.ceil(el.scrollWidth),
          clientWidth: Math.ceil(el.clientWidth),
        });
      }
    }
    return problems;
  }, selector);
  assert.deepEqual(issues, [], `${label}: clipped/overflowing controls: ${JSON.stringify(issues)}`);
}

async function assertFiveTopLevelNavButtons(page, label) {
  const navReport = await page.evaluate(() => {
    const nav = document.querySelector('.asst-surface-switcher');
    if (!nav) return { missing: true, count: 0, ids: [], clipped: [] };
    const buttons = Array.from(nav.querySelectorAll('button'));
    const clipped = [];
    for (const btn of buttons) {
      const rect = btn.getBoundingClientRect();
      if (
        rect.width === 0 ||
        rect.height === 0 ||
        rect.right > window.innerWidth + 2 ||
        Math.ceil(btn.scrollWidth) > Math.ceil(btn.clientWidth) + 1
      ) {
        clipped.push({
          id: btn.getAttribute('data-testid') || '',
          text: (btn.textContent || '').trim(),
          scrollWidth: Math.ceil(btn.scrollWidth),
          clientWidth: Math.ceil(btn.clientWidth),
          right: Math.round(rect.right),
          viewport: window.innerWidth,
        });
      }
    }
    return {
      missing: false,
      count: buttons.length,
      ids: buttons.map((b) => b.getAttribute('data-testid') || ''),
      clipped,
    };
  });
  assert.equal(navReport.missing, false, `${label}: missing .asst-surface-switcher`);
  assert.equal(
    navReport.count,
    5,
    `${label}: expected exact 5 surface buttons, got ${navReport.count}: ${JSON.stringify(navReport.ids)}`,
  );
  assert.deepEqual(
    navReport.ids,
    [
      'assistant-surface-assistant',
      'assistant-surface-chat',
      'assistant-surface-orchestration',
      'assistant-surface-work',
      'assistant-surface-inbox',
    ],
    `${label}: unexpected top-level nav button list`,
  );
  assert.deepEqual(navReport.clipped, [], `${label}: clipped topbar surface buttons`);
}

async function assertNoForbiddenAgentWord(page, selector, label) {
  const hasAgent = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    return /\bAgents?\b/.test(el.innerText || '');
  }, selector);
  assert.equal(hasAgent, false, `${label}: visible copy inside ${selector} contains forbidden word "Agent"`);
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
    workingDirs: ['/workspace/proof-alpha'],
    lastSeenAt: now,
    capabilities: {
      approvalPolicy: 'never',
      sandbox: 'workspace-write',
      durableTaskGraph: true,
      projectTasks: 2,
      collaborationTemplates: ['codex-claude-antigravity-v1'],
      orchestration: { codex: readyReview, claude: readyReview, antigravity: readyReview },
    },
  };

  function buildBoundAssistant(id, title) {
    return {
      id,
      agentId: 'agt_v2',
      runtime: '',
      title,
      remoteThreadId: `thr_${id}`,
      createdAt: now - 5000,
      updatedAt: now - 100,
    };
  }

  function makeAccountState(user, initialPolicy, assistantSessionId, projectId, projectName) {
    const assistant = buildBoundAssistant(assistantSessionId, `${user.username} Assistant`);
    const req1 = {
      id: `req_${user.id}_1`,
      projectId,
      title: 'Verify Inductive Invariants',
      body: 'Confirm inductive step invariants for PB-10 dispatch scheduling.',
      version: 2,
      createdAt: now - 3000,
      updatedAt: now - 1000,
    };
    const task1 = {
      id: 'ptk_1',
      projectId,
      requirementId: req1.id,
      requirementVersion: 2,
      title: 'Check Invariant Lemmas',
      goal: 'Run automated proof verification for invariant lemmas.',
      status: 'open',
      archived: false,
      runId: '',
      runRequirementVersion: 0,
      lastPromptSeq: 0,
      runStatus: '',
      deliveryCandidate: null,
      createdAt: now - 2500,
      updatedAt: now - 900,
    };
    const scheduleMain = {
      id: 'psc_main',
      projectId,
      taskId: 'ptk_1',
      requirementVersion: 2,
      prompt: 'Audit invariant lemmas on cadence',
      maxTurns: 4,
      intervalSeconds: 3600,
      revision: 2,
      enabled: true,
      nextAt: now + 3600,
      createdAt: now - 2000,
    };
    const scheduleRetry = {
      id: 'psc_retry',
      projectId,
      taskId: 'ptk_1',
      requirementVersion: 2,
      prompt: 'Interrupted run-now recovery plan',
      maxTurns: 3,
      intervalSeconds: 1800,
      revision: 2,
      enabled: true,
      nextAt: now + 1800,
      createdAt: now - 2100,
    };

    const project = {
      id: projectId,
      name: projectName,
      description: 'Active formal proof project for PB-10 dispatch policy verification.',
      agentId: 'agt_v2',
      cwd: '/workspace/proof-alpha',
      createdAt: now - 4000,
    };

    return {
      user,
      policy: { ...initialPolicy },
      assistant,
      savedAssistant: structuredClone(assistant),
      sessions: [structuredClone(assistant)],
      messagesBySession: new Map([[assistant.id, []]]),
      routes: [],
      projects: [project],
      requirementsByProject: new Map([[projectId, [req1]]]),
      revisionsByRequirement: new Map([
        [
          req1.id,
          [
            { version: 2, body: req1.body, createdAt: now - 1000 },
            { version: 1, body: 'Initial invariant draft.', createdAt: now - 3000 },
          ],
        ],
      ]),
      tasksByProject: new Map([[projectId, [task1]]]),
      schedulesByProject: new Map([[projectId, [scheduleMain, scheduleRetry]]]),
      occurrencesBySchedule: new Map([
        [
          'psc_main',
          [
            {
              id: 'pso_pending_1',
              scheduleId: 'psc_main',
              scheduleRevision: 2,
              scheduledAt: now + 120,
              requirementVersion: 2,
              prompt: 'Audit invariant lemmas on cadence',
              maxTurns: 4,
              state: 'pending',
              createdAt: now - 30,
              nextAttemptAt: now + 120,
              attempts: 0,
            },
            {
              id: 'pso_deferred_paused',
              scheduleId: 'psc_main',
              scheduleRevision: 2,
              scheduledAt: now - 150,
              requirementVersion: 2,
              prompt: 'Audit invariant lemmas on cadence',
              maxTurns: 4,
              state: 'deferred',
              reason: 'PROJECT_DISPATCH_PAUSED',
              createdAt: now - 150,
              nextAttemptAt: now + 300,
              attempts: 1,
            },
            {
              id: 'pso_accepted_1',
              scheduleId: 'psc_main',
              scheduleRevision: 2,
              scheduledAt: now - 900,
              requirementVersion: 2,
              prompt: 'Audit invariant lemmas on cadence',
              maxTurns: 4,
              state: 'accepted',
              runId: 'run_acc_1',
              promptSeq: 3,
              createdAt: now - 900,
              attempts: 1,
            },
          ],
        ],
        ['psc_retry', []],
      ]),
      runNowRequestRegistry: new Map(), // `${scheduleId}:${requestId}` -> { expectedRevision, occurrence }
      orchestrationRuns: new Map([
        [
          'run_acc_1',
          {
            id: 'run_acc_1',
            agentId: 'agt_v2',
            title: 'Check Invariant Lemmas',
            cwd: '/workspace/proof-alpha',
            prompt: 'Audit invariant lemmas on cadence',
            mode: 'collaboration',
            executionMode: 'bounded',
            status: 'completed',
            createdAt: now - 900,
            updatedAt: now - 800,
          },
        ],
      ]),
    };
  }

  const accounts = new Map([
    [
      'usr_a',
      makeAccountState(
        { id: 'usr_a', username: 'user_a', createdAt: now - 10000, features: [] },
        { paused: false, revision: 1 },
        'ses_asst_a',
        'prj_main',
        'Formal Proof Alpha',
      ),
    ],
    [
      'usr_b',
      makeAccountState(
        { id: 'usr_b', username: 'user_b', createdAt: now - 9000, features: [] },
        { paused: false, revision: 1 },
        'ses_asst_b',
        'prj_main',
        'Formal Proof Beta',
      ),
    ],
  ]);

  let currentUserId = 'usr_a';

  function currentAccount() {
    return currentUserId ? accounts.get(currentUserId) || null : null;
  }

  const calls = {
    policyGets: [],
    policyPatches: [],
    sessionCreates: [],
    schedulePatches: [],
    runNowPosts: [],
    cancelPosts: [],
    taskRunPosts: [],
    wsPrompts: [],
  };

  // Fault injection controls
  const faults = {
    assistantGetMode: 'normal', // 'normal' | '500'
    policyGetMode: 'normal', // 'normal' | 'legacy_404' | 'legacy_405' | 'legacy_501' | 'domain_404'
    policyGetQueue: [], // one-shot handlers: { type: 'hold' | 'malformed_200' | '500' | '503', snapshot? }
    policyPatchQueue: [], // one-shot handlers: { type: '503_before_commit' | '503_after_commit' | 'bad_policy_400' }
    heldPolicyGets: [], // Array<{ release: () => void, userId: string }>
    runNowDropAfterCommitOnce: false,
  };

  async function handleApi(route) {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const rawBody = req.postData();

    // Strict Go serverutil.WriteError JSON shape: { code, message } (never includes extra "error" key).
    const errorJson = (status, code, message) =>
      route.fulfill({ status, json: { code, message } });

    if (pathname === '/api/auth/config' && method === 'GET') {
      return route.fulfill({ json: { registrationEnabled: false, turnstileSiteKey: '' } });
    }
    if (pathname === '/api/logout' && method === 'POST') {
      currentUserId = null;
      return route.fulfill({ json: { ok: true } });
    }
    if (pathname === '/api/login' && method === 'POST') {
      const body = req.postDataJSON();
      const target = Array.from(accounts.values()).find((a) => a.user.username === body.username);
      if (!target) return errorJson(401, 'UNAUTHORIZED', 'invalid credentials');
      currentUserId = target.user.id;
      return route.fulfill({ json: { user: structuredClone(target.user) } });
    }
    if (pathname === '/api/me' && method === 'GET') {
      const acct = currentAccount();
      if (!acct) return errorJson(401, 'UNAUTHORIZED', 'not signed in');
      return route.fulfill({
        json: {
          nativeUserInputProtocolVersion: 3,
          user: structuredClone(acct.user),
        },
      });
    }

    const acct = currentAccount();
    if (!acct) return errorJson(401, 'UNAUTHORIZED', 'not signed in');

    // --- PB-10 Assistant Dispatch Policy Endpoints ---
    if (pathname === '/api/assistant/dispatch-policy' && method === 'GET') {
      const reqUserId = acct.user.id;
      calls.policyGets.push({ userId: reqUserId, mode: faults.policyGetMode });

      if (faults.policyGetQueue.length > 0) {
        const next = faults.policyGetQueue.shift();
        if (next.type === 'hold') {
          const snapshot = next.snapshot ? structuredClone(next.snapshot) : structuredClone(acct.policy);
          await new Promise((resolve) => {
            faults.heldPolicyGets.push({ release: resolve, userId: reqUserId });
          });
          return safeFulfill(route, { status: 200, json: { policy: snapshot } });
        }
        if (next.type === 'malformed_200') {
          return route.fulfill({ status: 200, json: {} });
        }
        if (next.type === '500') {
          return errorJson(500, 'STORE_ERROR', 'simulated 500 policy store error');
        }
        if (next.type === '503') {
          return errorJson(503, 'STORE_ERROR', 'simulated 503 policy store unavailable');
        }
      }

      if (faults.policyGetMode === 'legacy_404') {
        return route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: '404 page not found\n' });
      }
      if (faults.policyGetMode === 'legacy_405') {
        return route.fulfill({ status: 405, contentType: 'text/plain; charset=utf-8', body: 'Method Not Allowed\n' });
      }
      if (faults.policyGetMode === 'legacy_501') {
        return route.fulfill({ status: 501, contentType: 'text/plain; charset=utf-8', body: 'Not Implemented\n' });
      }
      if (faults.policyGetMode === 'domain_404') {
        return errorJson(404, 'NOT_FOUND', 'policy resource not found');
      }

      return route.fulfill({ status: 200, json: { policy: structuredClone(acct.policy) } });
    }

    if (pathname === '/api/assistant/dispatch-policy' && method === 'PATCH') {
      let body;
      try {
        body = req.postDataJSON();
      } catch {
        return errorJson(400, 'BAD_REQUEST', 'invalid project payload');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return errorJson(400, 'BAD_REQUEST', 'invalid project payload');
      }
      const allowedKeys = new Set(['paused', 'expectedRevision']);
      for (const key of Object.keys(body)) {
        if (!allowedKeys.has(key)) {
          return errorJson(400, 'BAD_REQUEST', 'invalid project payload');
        }
      }
      // Strict Go JSON decode check (internal/hub/project_work.go:184-192):
      // wrong JSON field types fail json.Decoder.Decode -> 400 BAD_REQUEST before semantic validation.
      if (
        (body.paused !== undefined && body.paused !== null && typeof body.paused !== 'boolean') ||
        (body.expectedRevision !== undefined &&
          body.expectedRevision !== null &&
          (typeof body.expectedRevision !== 'number' || !Number.isSafeInteger(body.expectedRevision)))
      ) {
        return errorJson(400, 'BAD_REQUEST', 'invalid project payload');
      }
      calls.policyPatches.push({ userId: acct.user.id, body: structuredClone(body) });

      // Strict Go semantic validation (internal/hub/project_dispatch_policy.go:28-31):
      // input.Paused == nil || input.ExpectedRevision < 1 -> 400 BAD_PROJECT_DISPATCH_POLICY.
      const decodedExpectedRevision =
        body.expectedRevision === undefined || body.expectedRevision === null
          ? 0
          : body.expectedRevision;
      if (body.paused === undefined || body.paused === null || decodedExpectedRevision < 1) {
        return errorJson(
          400,
          'BAD_PROJECT_DISPATCH_POLICY',
          'supply paused and the current revision',
        );
      }

      if (faults.policyPatchQueue.length > 0) {
        const next = faults.policyPatchQueue.shift();
        if (next.type === 'bad_policy_400') {
          return errorJson(
            400,
            'BAD_PROJECT_DISPATCH_POLICY',
            'supply paused and the current revision',
          );
        }
        if (next.type === '503_before_commit') {
          return errorJson(503, 'STORE_ERROR', 'simulated 503 before commit');
        }
        if (next.type === '503_after_commit') {
          if (acct.policy.revision === body.expectedRevision && acct.policy.paused !== body.paused) {
            acct.policy = { paused: body.paused, revision: acct.policy.revision + 1 };
          }
          return errorJson(503, 'STORE_ERROR', 'simulated 503 after server commit');
        }
      }

      if (body.expectedRevision !== acct.policy.revision) {
        return errorJson(
          409,
          'PROJECT_DISPATCH_POLICY_CHANGED',
          'reload the dispatch policy before changing it',
        );
      }

      // Go SetProjectDispatchPolicy: no-bump 200 ONLY when paused already matches current state.
      if (acct.policy.paused === body.paused) {
        return route.fulfill({ status: 200, json: { policy: structuredClone(acct.policy) } });
      }

      // State change always increments revision by 1.
      acct.policy = {
        paused: body.paused,
        revision: acct.policy.revision + 1,
      };
      return route.fulfill({ status: 200, json: { policy: structuredClone(acct.policy) } });
    }

    // --- Default Assistant & Routes ---
    if (pathname === '/api/assistant' && method === 'GET') {
      if (faults.assistantGetMode === '500') {
        return errorJson(500, 'STORE_ERROR', 'simulated assistant load failure');
      }
      return route.fulfill({ json: { assistant: structuredClone(acct.assistant) } });
    }
    if (pathname === '/api/assistant/routes' && method === 'GET') {
      return route.fulfill({ json: { routes: structuredClone(acct.routes), nextBeforeId: '' } });
    }

    // --- Common Workspace / Settings / Chat endpoints ---
    if (pathname === '/api/agents' && method === 'GET') {
      return route.fulfill({ json: { agents: [structuredClone(agentMain)] } });
    }
    if (pathname === '/api/inbox' && method === 'GET') {
      return route.fulfill({
        json: { approvals: [], inputs: [], deliveries: [], routes: [], runs: [] },
      });
    }
    if (pathname === '/api/sessions' && method === 'GET') {
      return route.fulfill({ json: { sessions: structuredClone(acct.sessions) } });
    }
    if (pathname === '/api/sessions' && method === 'POST') {
      calls.sessionCreates.push(req.postDataJSON());
      return errorJson(500, 'UNEXPECTED_SESSION_CREATE', 'Assistant chat must reuse bound sid');
    }
    const sessionDetailMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionDetailMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionDetailMatch[1]);
      const found = acct.sessions.find((s) => s.id === sid);
      if (!found) return errorJson(404, 'NOT_FOUND', 'session not found');
      return route.fulfill({ json: { session: structuredClone(found) } });
    }
    const sessionMsgsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (sessionMsgsMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionMsgsMatch[1]);
      return route.fulfill({ json: { messages: structuredClone(acct.messagesBySession.get(sid) || []) } });
    }
    const sessionRunsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/runs$/);
    if (sessionRunsMatch && method === 'GET') {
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
    if (pathname === '/api/automation/access' && method === 'GET') {
      return route.fulfill({ json: { enabled: false, hasToken: false } });
    }
    if (pathname === '/api/automation/preferences' && method === 'GET') {
      return route.fulfill({ json: { scope: 'account', data: {} } });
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

    // --- Orchestrations ---
    if (pathname === '/api/orchestrations' && method === 'GET') {
      return route.fulfill({
        json: { runs: Array.from(acct.orchestrationRuns.values()).map((r) => structuredClone(r)), nextCursor: '' },
      });
    }
    const orchRunMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)$/);
    if (orchRunMatch && method === 'GET') {
      const run = acct.orchestrationRuns.get(decodeURIComponent(orchRunMatch[1]));
      if (!run) return errorJson(404, 'NOT_FOUND', 'run not found');
      return route.fulfill({ json: { run: structuredClone(run), events: [] } });
    }
    if (/^\/api\/orchestrations\/[^/]+\/(events|progress|interactions|approvals|user-inputs)$/.test(pathname) && method === 'GET') {
      return route.fulfill({ json: { events: [], requests: [], items: [], tasks: [], rounds: [], summary: '' } });
    }

    // --- Projects, Tasks, Schedules ---
    if (pathname === '/api/projects' && method === 'GET') {
      return route.fulfill({ json: { projects: structuredClone(acct.projects), nextBeforeId: '' } });
    }
    const projectDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(projectDetailMatch[1]);
      const project = acct.projects.find((p) => p.id === projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      return route.fulfill({
        json: {
          project: structuredClone(project),
          requirements: structuredClone(acct.requirementsByProject.get(projectId) || []),
          tasks: structuredClone(acct.tasksByProject.get(projectId) || []),
          nextRequirementBeforeId: '',
          nextTaskBeforeId: '',
        },
      });
    }
    const reqDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)\/requirements\/([^/]+)$/);
    if (reqDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(reqDetailMatch[1]);
      const reqId = decodeURIComponent(reqDetailMatch[2]);
      const reqItem = (acct.requirementsByProject.get(projectId) || []).find((r) => r.id === reqId);
      if (!reqItem) return errorJson(404, 'NOT_FOUND', 'requirement not found');
      return route.fulfill({
        json: {
          requirement: structuredClone(reqItem),
          revisions: structuredClone(acct.revisionsByRequirement.get(reqId) || []),
          nextBeforeVersion: 0,
        },
      });
    }
    const taskDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
    if (taskDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(taskDetailMatch[1]);
      const taskId = decodeURIComponent(taskDetailMatch[2]);
      const task = (acct.tasksByProject.get(projectId) || []).find((t) => t.id === taskId);
      if (!task) return errorJson(404, 'NOT_FOUND', 'task not found');
      return route.fulfill({ json: { task: structuredClone(task) } });
    }
    const taskDeliveriesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/deliveries$/);
    if (taskDeliveriesMatch && method === 'GET') {
      return route.fulfill({ json: { deliveries: [], nextBeforeId: '' } });
    }
    const taskRunMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/runs$/);
    if (taskRunMatch && method === 'POST') {
      const projectId = decodeURIComponent(taskRunMatch[1]);
      const taskId = decodeURIComponent(taskRunMatch[2]);
      const body = req.postDataJSON();
      assertAllowedKeys(
        body,
        ['requirementVersion', 'prompt', 'template', 'maxTurns', 'restartNativeTasks', 'requestId'],
        `POST ${pathname}`,
      );
      calls.taskRunPosts.push({ userId: acct.user.id, projectId, taskId, body: structuredClone(body) });
      const task = (acct.tasksByProject.get(projectId) || []).find((t) => t.id === taskId);
      if (!task) return errorJson(404, 'NOT_FOUND', 'task not found');
      // Manual task runs remain usable even when workspace dispatch policy is paused!
      const isCreate = !task.runId;
      const runId = isCreate ? `run_manual_${seq++}` : task.runId;
      const nextSeq = (task.lastPromptSeq || 0) + 1;
      task.runId = runId;
      task.runRequirementVersion = body.requirementVersion;
      task.lastPromptSeq = nextSeq;
      task.runStatus = 'running';
      const runRecord = {
        id: runId,
        agentId: 'agt_v2',
        title: task.title,
        cwd: '/workspace/proof-alpha',
        prompt: body.prompt || task.goal,
        mode: 'collaboration',
        status: 'running',
        createdAt: now + seq,
        updatedAt: now + seq,
      };
      acct.orchestrationRuns.set(runId, runRecord);
      return route.fulfill({
        status: isCreate ? 201 : 200,
        json: {
          run: structuredClone(runRecord),
          receipt: { runId, promptSeq: nextSeq },
        },
      });
    }

    if (/^\/api\/projects\/[^/]+\/knowledge-candidates$/.test(pathname) && method === 'GET') {
      return route.fulfill({ json: { candidates: [], nextBeforeId: '' } });
    }

    const schedulesListMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules$/);
    if (schedulesListMatch && method === 'GET') {
      const projectId = decodeURIComponent(schedulesListMatch[1]);
      return route.fulfill({
        json: {
          schedules: structuredClone(acct.schedulesByProject.get(projectId) || []),
          nextBeforeId: '',
        },
      });
    }
    const schedulePatchMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules\/([^/]+)$/);
    if (schedulePatchMatch && method === 'PATCH') {
      const projectId = decodeURIComponent(schedulePatchMatch[1]);
      const scheduleId = decodeURIComponent(schedulePatchMatch[2]);
      const body = req.postDataJSON();
      assertAllowedKeys(
        body,
        ['expectedRevision', 'requirementVersion', 'prompt', 'maxTurns', 'intervalSeconds', 'enabled'],
        `PATCH ${pathname}`,
      );
      calls.schedulePatches.push({ userId: acct.user.id, projectId, scheduleId, body: structuredClone(body) });
      const list = acct.schedulesByProject.get(projectId) || [];
      const idx = list.findIndex((s) => s.id === scheduleId);
      if (idx === -1) return errorJson(404, 'NOT_FOUND', 'schedule not found');
      const sched = list[idx];
      if (body.expectedRevision !== sched.revision) {
        return errorJson(409, 'PROJECT_SCHEDULE_REVISION_CHANGED', 'the schedule has changed');
      }
      const next = structuredClone(sched);
      if (body.prompt !== undefined) next.prompt = String(body.prompt).trim();
      if (body.maxTurns !== undefined) next.maxTurns = body.maxTurns;
      if (body.intervalSeconds !== undefined) next.intervalSeconds = body.intervalSeconds;
      if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
      if (body.requirementVersion !== undefined) next.requirementVersion = body.requirementVersion;
      next.revision = sched.revision + 1;
      list[idx] = next;
      return route.fulfill({ status: 200, json: { schedule: structuredClone(next) } });
    }
    const occListMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules\/([^/]+)\/occurrences$/);
    if (occListMatch && method === 'GET') {
      const scheduleId = decodeURIComponent(occListMatch[2]);
      return route.fulfill({
        json: {
          occurrences: structuredClone(acct.occurrencesBySchedule.get(scheduleId) || []),
          nextBeforeId: '',
        },
      });
    }
    const runNowMatch = pathname.match(/^\/api\/projects\/([^/]+)\/schedules\/([^/]+)\/run-now$/);
    if (runNowMatch && method === 'POST') {
      const projectId = decodeURIComponent(runNowMatch[1]);
      const scheduleId = decodeURIComponent(runNowMatch[2]);
      const body = req.postDataJSON();
      assertExactKeys(body, ['requestId', 'expectedRevision'], `POST ${pathname}`);
      calls.runNowPosts.push({ userId: acct.user.id, projectId, scheduleId, body: structuredClone(body) });

      const project = acct.projects.find((p) => p.id === projectId);
      const sched = (acct.schedulesByProject.get(projectId) || []).find((s) => s.id === scheduleId);
      if (!project || !sched) {
        return errorJson(404, 'NOT_FOUND', 'project, requirement, task or machine was not found');
      }

      // Strict Go precedence (internal/store/project_schedules.go:343-377):
      // 1) Existing manual_request_id lookup -> revision mismatch 409 or idempotent 200 { occurrence }
      const regKey = `${scheduleId}:${body.requestId}`;
      const existing = acct.runNowRequestRegistry.get(regKey);
      if (existing) {
        if (existing.occurrence.scheduleRevision !== body.expectedRevision) {
          return errorJson(409, 'PROJECT_SCHEDULE_REVISION_CHANGED', 'the schedule has changed');
        }
        return route.fulfill({
          status: 200,
          json: { occurrence: structuredClone(existing.occurrence) },
        });
      }

      // 2) Schedule revision check
      if (sched.revision !== body.expectedRevision) {
        return errorJson(409, 'PROJECT_SCHEDULE_REVISION_CHANGED', 'the schedule has changed');
      }

      // 3) Schedule enabled check
      if (!sched.enabled) {
        return errorJson(409, 'PROJECT_SCHEDULE_PAUSED', 'the schedule is paused');
      }

      // 4) Project archived check
      if (project.archivedAt && project.archivedAt > 0) {
        return errorJson(409, 'PROJECT_ARCHIVED', 'project is archived');
      }

      // 5) Workspace project dispatch policy paused check
      if (acct.policy.paused) {
        return errorJson(
          409,
          'PROJECT_DISPATCH_PAUSED',
          'workspace project dispatch is paused',
        );
      }

      const occ = {
        id: `pso_runnow_${seq++}`,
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
      const occList = acct.occurrencesBySchedule.get(scheduleId) || [];
      occList.unshift(occ);
      acct.occurrencesBySchedule.set(scheduleId, occList);
      acct.runNowRequestRegistry.set(regKey, { expectedRevision: body.expectedRevision, occurrence: occ });

      if (faults.runNowDropAfterCommitOnce) {
        faults.runNowDropAfterCommitOnce = false;
        return errorJson(503, 'STORE_ERROR', 'simulated dropped response after run-now commit');
      }

      return route.fulfill({ status: 202, json: { occurrence: structuredClone(occ) } });
    }
    const cancelMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/schedules\/([^/]+)\/occurrences\/([^/]+)\/cancel$/,
    );
    if (cancelMatch && method === 'POST') {
      assert.ok(!rawBody || rawBody.length === 0, `POST ${pathname} must send empty body`);
      const scheduleId = decodeURIComponent(cancelMatch[2]);
      const occurrenceId = decodeURIComponent(cancelMatch[3]);
      calls.cancelPosts.push({ userId: acct.user.id, scheduleId, occurrenceId });
      const occList = acct.occurrencesBySchedule.get(scheduleId) || [];
      const occ = occList.find((o) => o.id === occurrenceId);
      if (!occ) return errorJson(404, 'NOT_FOUND', 'occurrence not found');
      occ.state = 'canceled';
      occ.reason = 'CANCELED_BY_OWNER';
      delete occ.nextAttemptAt;
      return route.fulfill({ status: 200, json: { occurrence: structuredClone(occ) } });
    }

    throw new Error(
      `Unhandled API request in assistant-dispatch-policy fixture: ${method} ${pathname}${url.search}`,
    );
  }

  function handleWebSocket(ws) {
    const url = new URL(ws.url());
    if (url.pathname === '/ws/orchestrations') {
      ws.onMessage(() => {});
      return;
    }
    if (url.pathname === '/ws/chat') {
      const sid = url.searchParams.get('sid') || '';
      const acct = currentAccount();
      ws.send(JSON.stringify({ type: 'status', sid, payload: { status: 'opening' } }));
      ws.send(
        JSON.stringify({
          type: 'session_opened',
          sid,
          payload: {
            runner: 'codex',
            remoteThreadId: acct?.assistant?.remoteThreadId || `thr_${sid}`,
          },
        }),
      );
      ws.onMessage((raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'heartbeat') {
          ws.send(JSON.stringify({ type: 'heartbeat', sid, payload: { ts: Math.floor(Date.now() / 1000) } }));
          return;
        }
        if (msg.type === 'prompt') {
          const content = String(msg.payload?.content || '');
          const promptId = msg.payload?.promptId || `prm_${seq++}`;
          const runId = `crun_${seq++}`;
          calls.wsPrompts.push({ sid, content, promptId });
          const activeAcct = currentAccount();
          const msgs = activeAcct?.messagesBySession.get(sid) || [];
          const replyText = `Assistant streaming reply for: ${content}`;
          msgs.push({ id: promptId, sessionId: sid, role: 'user', content, createdAt: now + seq });
          msgs.push({ id: `msg_asst_${seq++}`, sessionId: sid, role: 'assistant', content: replyText, createdAt: now + seq });
          if (activeAcct) activeAcct.messagesBySession.set(sid, msgs);

          ws.send(JSON.stringify({ type: 'status', sid, payload: { status: 'running', runId, promptId } }));
          ws.send(
            JSON.stringify({
              type: 'session_update',
              sid,
              payload: { delta: 'Assistant streaming reply ', runId, promptId },
            }),
          );
          ws.send(
            JSON.stringify({
              type: 'prompt_complete',
              sid,
              payload: {
                content: replyText,
                remoteThreadId: activeAcct?.assistant?.remoteThreadId || `thr_${sid}`,
              },
            }),
          );
        }
      });
    }
  }

  return {
    accounts,
    calls,
    faults,
    get currentUserId() {
      return currentUserId;
    },
    set currentUserId(val) {
      currentUserId = val;
    },
    currentAccount,
    handleApi,
    handleWebSocket,
  };
}

async function main() {
  console.log('[FIXTURE] Starting PB-10 Assistant Project-Dispatch Policy desktop browser suite...');
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'proofbuddy-dispatch-policy-browser-'));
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
      await new Promise((resolve) => setTimeout(resolve, 90));
      return result;
    } finally {
      expectedStatuses = prev;
    }
  };

  const assertCleanRuntime = (phase) => {
    assert.deepEqual(pageErrors, [], `${phase}: uncaught pageerror(s): ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `${phase}: unexpected console error(s): ${JSON.stringify(unexpectedConsoleErrors)}`,
    );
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
    const acctA = fixture.accounts.get('usr_a');
    const acctB = fixture.accounts.get('usr_b');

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
    // 1. Desktop layout, exact 5-surface nav, EN/ZH & Light/Dark at 1440x900 & 1024x768
    // =========================================================================
    await page.goto(`${staticServer.url}/workspace`, { waitUntil: 'networkidle' });
    await page.getByTestId('assistant-dispatch-policy-control').waitFor({ state: 'visible' });
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready',
      'policy control did not reach ready state',
    );
    await assertFiveTopLevelNavButtons(page, '1440x900 EN Light');

    const layoutMatrix = [
      { lang: 'en', theme: 'light', revText: 'policy rev 1' },
      { lang: 'en', theme: 'dark', revText: 'policy rev 1' },
      { lang: 'zh', theme: 'dark', revText: '策略修订 1' },
      { lang: 'zh', theme: 'light', revText: '策略修订 1' },
    ];

    for (const { width, height } of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize({ width, height });
      for (const combo of layoutMatrix) {
        const curLang = await page.evaluate(() => localStorage.getItem('codexBridge.language') || 'en');
        if (curLang !== combo.lang) {
          await page.getByTestId('assistant-lang-btn').click();
        }
        const curDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
        if (curDark !== (combo.theme === 'dark')) {
          await page.getByTestId('assistant-theme-btn').click();
        }
        await waitUntil(
          async () =>
            (await page.getByTestId('assistant-dispatch-policy-revision').innerText()).trim() === combo.revText,
          `revision label did not update to ${combo.revText}`,
        );
        const label = `/workspace ${width}x${height} ${combo.lang.toUpperCase()} ${combo.theme}`;
        await assertFiveTopLevelNavButtons(page, label);
        await assertNoHorizontalOverflow(page, label);
        await assertContainerControlsNotClipped(page, '[data-testid="assistant-dispatch-policy-control"]', label);
        await assertNoForbiddenAgentWord(page, '[data-testid="assistant-dispatch-policy-control"]', label);
        await page.getByTestId('assistant-dispatch-policy-scope').waitFor({ state: 'visible' });

        // Ensure Assistant chat composer stays visible inside viewport height even at 1024x768.
        const composerInView = await page.evaluate(() => {
          const el = document.querySelector('[data-testid="assistant-chat-input"]');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.height >= 40 && r.bottom <= window.innerHeight + 2;
        });
        assert.equal(composerInView, true, `${label}: assistant chat composer clipped or pushed out of viewport`);
      }
    }
    // Restore EN Light @ 1440x900
    await page.getByTestId('assistant-lang-btn').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    assertCleanRuntime('Group 1');
    console.log('[pass][FIXTURE] 1. Desktop layout (1440x900 & 1024x768), exact 5-surface nav, EN/ZH & Light/Dark verified');

    // =========================================================================
    // 2. Independent of Assistant binding (unbound null & GET /api/assistant 500)
    // =========================================================================
    // 2a. Unbound assistant
    acctA.assistant = null;
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('assistant-setup-card').waitFor({ state: 'visible' });
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready',
      'policy control did not load when assistant is unbound',
    );
    await page.getByTestId('assistant-dispatch-policy-scope').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused'), 'false');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '1');

    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '2',
      'pause failed on unbound assistant',
    );
    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '3',
      'resume failed on unbound assistant',
    );

    // 2b. Failed GET /api/assistant -> 500
    fixture.faults.assistantGetMode = '500';
    await withExpectedHttpStatuses([500], async () => {
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('assistant-load-error-state').waitFor({ state: 'visible' });
      await waitUntil(
        async () =>
          (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready',
        'policy control did not load independently when GET /api/assistant returned 500',
      );
      assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '3');

      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
          (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '4',
        'pause failed when GET /api/assistant had failed with 500',
      );
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
          (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '5',
        'resume failed when GET /api/assistant had failed with 500',
      );
    });

    // Restore bound assistant & reset policy to false/rev 1
    fixture.faults.assistantGetMode = 'normal';
    acctA.assistant = structuredClone(acctA.savedAssistant);
    acctA.policy = { paused: false, revision: 1 };
    assertCleanRuntime('Group 2');
    console.log('[pass][FIXTURE] 2. Independence from Assistant binding (unbound + GET /api/assistant 500) verified');

    // =========================================================================
    // 3. Pause / Resume / strict 2-key payload / no-bump / CAS 409 (refetch ok & refetch 503)
    // =========================================================================
    await page.reload({ waitUntil: 'networkidle' });
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '1',
      'policy did not reset to rev 1',
    );

    const patchBaseCount = fixture.calls.policyPatches.length;

    // 3a. Pause false/rev1 -> true/rev2
    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '2',
      'Pause false/1 -> true/2 failed',
    );
    assert.deepEqual(fixture.calls.policyPatches[patchBaseCount].body, {
      paused: true,
      expectedRevision: 1,
    });
    assert.equal((await page.getByTestId('assistant-dispatch-policy-revision').innerText()).trim(), 'policy rev 2');

    // Check ZH policy rev prefix is distinct from schedule rev
    await page.getByTestId('assistant-lang-btn').click();
    assert.equal((await page.getByTestId('assistant-dispatch-policy-revision').innerText()).trim(), '策略修订 2');
    await page.getByTestId('assistant-lang-btn').click();

    // Resume true/rev2 -> false/rev3
    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '3',
      'Resume true/2 -> false/3 failed',
    );
    assert.deepEqual(fixture.calls.policyPatches[patchBaseCount + 1].body, {
      paused: false,
      expectedRevision: 2,
    });

    // 3b. Strict Go 400 BAD_PROJECT_DISPATCH_POLICY, { code, message } shape, & same-state no-bump 200
    await withExpectedHttpStatuses([400], async () => {
      const badChecks = await page.evaluate(async () => {
        const send = async (payload) => {
          const res = await fetch('/api/assistant/dispatch-policy', {
            method: 'PATCH',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          return { status: res.status, body: await res.json() };
        };
        return {
          missingPaused: await send({ expectedRevision: 3 }),
          nullPaused: await send({ paused: null, expectedRevision: 3 }),
          zeroRevision: await send({ paused: true, expectedRevision: 0 }),
          missingRevision: await send({ paused: true }),
          stringPaused: await send({ paused: 'true', expectedRevision: 3 }),
          floatRevision: await send({ paused: true, expectedRevision: 1.5 }),
          unknownField: await send({ paused: true, expectedRevision: 3, extra: true }),
        };
      });
      for (const [name, res] of [
        ['missingPaused', badChecks.missingPaused],
        ['nullPaused', badChecks.nullPaused],
        ['zeroRevision', badChecks.zeroRevision],
        ['missingRevision', badChecks.missingRevision],
      ]) {
        assert.equal(res.status, 400, `${name}: expected HTTP 400`);
        assertExactKeys(res.body, ['code', 'message'], `400 ${name} error shape`);
        assert.deepEqual(res.body, {
          code: 'BAD_PROJECT_DISPATCH_POLICY',
          message: 'supply paused and the current revision',
        });
      }
      for (const [name, res] of [
        ['stringPaused', badChecks.stringPaused],
        ['floatRevision', badChecks.floatRevision],
        ['unknownField', badChecks.unknownField],
      ]) {
        assert.equal(res.status, 400, `${name}: expected HTTP 400`);
        assertExactKeys(res.body, ['code', 'message'], `400 ${name} error shape`);
        assert.deepEqual(res.body, {
          code: 'BAD_REQUEST',
          message: 'invalid project payload',
        });
      }

      // UI handling of 400 BAD_PROJECT_DISPATCH_POLICY (one-shot fault) -> rejected alert, policy intact & recoverable
      fixture.faults.policyPatchQueue.push({ type: 'bad_policy_400' });
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await page.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-error').getAttribute('data-error-code'),
      'BAD_PROJECT_DISPATCH_POLICY',
    );
    assert.ok(
      /Invalid dispatch policy request/i.test(
        await page.getByTestId('assistant-dispatch-policy-error').innerText(),
      ),
      'expected localized BAD_PROJECT_DISPATCH_POLICY copy',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused'), 'false');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '3');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').isEnabled(), true);

    // Go same-state PATCH (paused: false when already false @ rev 3) returns 200 with NO revision bump
    const sameStateFalse = await page.evaluate(async () => {
      const res = await fetch('/api/assistant/dispatch-policy', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: false, expectedRevision: 3 }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(sameStateFalse.status, 200);
    assert.deepEqual(sameStateFalse.body, { policy: { paused: false, revision: 3 } });

    // Real state change false/rev3 -> true/rev4 bumps revision and clears prior 400 error
    const patchBeforeStateChange = fixture.calls.policyPatches.length;
    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '4' &&
        (await page.getByTestId('assistant-dispatch-policy-toggle-btn').isEnabled()),
      'Pause false/3 -> true/4 after 400 error failed',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-error').count(), 0);
    assertExactKeys(
      fixture.calls.policyPatches[patchBeforeStateChange].body,
      ['paused', 'expectedRevision'],
      'UI PATCH false/3 -> true/4',
    );
    assert.deepEqual(fixture.calls.policyPatches[patchBeforeStateChange].body, {
      paused: true,
      expectedRevision: 3,
    });

    // Go same-state PATCH (paused: true when already true @ rev 4) returns 200 with NO revision bump
    const sameStateTrue = await page.evaluate(async () => {
      const res = await fetch('/api/assistant/dispatch-policy', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: true, expectedRevision: 4 }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(sameStateTrue.status, 200);
    assert.deepEqual(sameStateTrue.body, { policy: { paused: true, revision: 4 } });

    // Resume true/rev4 -> false/rev5
    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '5',
      'Resume true/4 -> false/5 failed',
    );

    // 3c. CAS conflict (auto-refetch succeeds, ZERO auto-retry PATCH)
    acctA.policy = { paused: true, revision: 7 };
    const patchCountBeforeCas = fixture.calls.policyPatches.length;
    await withExpectedHttpStatuses([409], async () => {
      // Verify strict Go 409 error shape { code, message } directly before UI toggle
      const directCas = await page.evaluate(async () => {
        const res = await fetch('/api/assistant/dispatch-policy', {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: true, expectedRevision: 5 }),
        });
        return { status: res.status, body: await res.json() };
      });
      assert.equal(directCas.status, 409);
      assertExactKeys(directCas.body, ['code', 'message'], '409 policy conflict error shape');
      assert.deepEqual(directCas.body, {
        code: 'PROJECT_DISPATCH_POLICY_CHANGED',
        message: 'reload the dispatch policy before changing it',
      });

      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await page.getByTestId('assistant-dispatch-policy-conflict').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-conflict').getAttribute('data-error-code'),
      'PROJECT_DISPATCH_POLICY_CHANGED',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused'), 'true');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '7');
    assert.ok(
      (await page.getByTestId('assistant-dispatch-policy-conflict').innerText()).includes('policy rev 7'),
      'conflict banner should display reconciled policy rev 7',
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      fixture.calls.policyPatches.length,
      patchCountBeforeCas + 2,
      '409 CAS conflict must NEVER auto-retry PATCH',
    );
    assert.deepEqual(fixture.calls.policyPatches[patchCountBeforeCas + 1].body, {
      paused: true,
      expectedRevision: 5,
    });

    // Dismiss conflict notice, then explicit user click sends PATCH with new expectedRevision=7 and succeeds
    await page.getByTestId('assistant-dispatch-policy-conflict-dismiss').click();
    await page.getByTestId('assistant-dispatch-policy-conflict').waitFor({ state: 'hidden' });
    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '8',
      'explicit post-conflict Resume failed',
    );
    assert.deepEqual(fixture.calls.policyPatches[patchCountBeforeCas + 2].body, {
      paused: false,
      expectedRevision: 7,
    });

    // 3d. CAS conflict (auto-refetch fails with 503) -> clears stale policy, hides toggle, recovers on Refresh
    acctA.policy = { paused: true, revision: 10 };
    fixture.faults.policyGetQueue.push({ type: '503' });
    await withExpectedHttpStatuses([409, 503], async () => {
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await page.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'), 'error');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-needs-refresh'), 'true');
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-error').getAttribute('data-error-code'),
      'PROJECT_DISPATCH_POLICY_CHANGED',
    );
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(),
      0,
      'stale policy toggle button must be hidden when 409 auto-refetch fails',
    );

    // Explicit Refresh recovers cleanly to paused: true, rev 10
    await page.getByTestId('assistant-dispatch-policy-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '10',
      'explicit Refresh did not recover after 409+503 refetch failure',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-error').count(), 0);
    assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').isEnabled(), true);
    assertCleanRuntime('Group 3');
    console.log('[pass][FIXTURE] 3. Pause/Resume, strict 2-key payload, no-bump, CAS 409 (refetch ok & 503 failure) verified');

    // =========================================================================
    // 4. Transport retry (Outcome A: dropped before server + no-bump; Outcome B: applied before drop)
    // =========================================================================
    acctA.policy = { paused: false, revision: 1 };
    await page.getByTestId('assistant-dispatch-policy-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '1',
      'failed to refresh to false/1 for transport retry tests',
    );

    // 4a. Outcome A: 503 dropped before reaching server -> Retry replays exact { paused, expectedRevision } -> succeeds
    fixture.faults.policyPatchQueue.push({ type: '503_before_commit' });
    const patchBeforeRetryA = fixture.calls.policyPatches.length;
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await page.getByTestId('assistant-dispatch-policy-uncertain').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').isDisabled(),
      true,
      'toggle button must be disabled while uncertain mutation awaits retry/refresh',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-retry-btn').isEnabled(), true);
    await assertContainerControlsNotClipped(
      page,
      '[data-testid="assistant-dispatch-policy-control"]',
      '1440x900 uncertain retry banner',
    );

    await page.getByTestId('assistant-dispatch-policy-retry-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '2',
      'transport retry Outcome A did not succeed',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-uncertain').count(), 0);
    assert.deepEqual(fixture.calls.policyPatches[patchBeforeRetryA].body, {
      paused: true,
      expectedRevision: 1,
    });
    assert.deepEqual(fixture.calls.policyPatches[patchBeforeRetryA + 1].body, {
      paused: true,
      expectedRevision: 1,
    });

    // Resume true/2 -> false/3 after 503 dropped before server: retry replays exact payload & bumps rev 2 -> 3
    fixture.faults.policyPatchQueue.push({ type: '503_before_commit' });
    const patchBeforeResumeRetry = fixture.calls.policyPatches.length;
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await page.getByTestId('assistant-dispatch-policy-uncertain').waitFor({ state: 'visible' });
    });
    await page.getByTestId('assistant-dispatch-policy-retry-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '3' &&
        (await page.getByTestId('assistant-dispatch-policy-uncertain').count()) === 0,
      'transport retry Resume true/2 -> false/3 did not settle cleanly',
    );
    assert.deepEqual(fixture.calls.policyPatches[patchBeforeResumeRetry].body, {
      paused: false,
      expectedRevision: 2,
    });
    assert.deepEqual(fixture.calls.policyPatches[patchBeforeResumeRetry + 1].body, {
      paused: false,
      expectedRevision: 2,
    });

    // Same-state PATCH after rev 3 confirms no-bump 200 strictly on same-state
    const sameStateAfterRetry = await page.evaluate(async () => {
      const res = await fetch('/api/assistant/dispatch-policy', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: false, expectedRevision: 3 }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(sameStateAfterRetry.status, 200);
    assert.deepEqual(sameStateAfterRetry.body, { policy: { paused: false, revision: 3 } });

    // 4b. Outcome B: server applied first PATCH (rev 3 -> 4) BEFORE response dropped with 503
    // Retry replays exact { paused: true, expectedRevision: 3 } -> receives 409 -> auto-refetches -> reconciles to true/4!
    fixture.faults.policyPatchQueue.push({ type: '503_after_commit' });
    const patchBeforeRetryB = fixture.calls.policyPatches.length;
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
      await page.getByTestId('assistant-dispatch-policy-uncertain').waitFor({ state: 'visible' });
    });
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('assistant-dispatch-policy-retry-btn').click();
      await page.getByTestId('assistant-dispatch-policy-conflict').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('assistant-dispatch-policy-uncertain').count(), 0);
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'), 'ready');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused'), 'true');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '4');
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-conflict').getAttribute('data-error-code'),
      'PROJECT_DISPATCH_POLICY_CHANGED',
    );
    assert.deepEqual(fixture.calls.policyPatches[patchBeforeRetryB].body, {
      paused: true,
      expectedRevision: 3,
    });
    assert.deepEqual(fixture.calls.policyPatches[patchBeforeRetryB + 1].body, {
      paused: true,
      expectedRevision: 3,
    });
    assert.equal(fixture.calls.policyPatches.length, patchBeforeRetryB + 2, 'must not auto-retry after 409 reconciliation');
    assertCleanRuntime('Group 4');
    console.log('[pass][FIXTURE] 4. Transport retry Outcome A (dropped + same-state no-bump) & Outcome B (committed before 503 -> 409 reconcile) verified');

    // =========================================================================
    // 5. Stale response protection (AssistantDispatchPolicyControl & ProjectSchedulesPanel)
    //    + Group 6a initial held GET -> unknown guard
    // =========================================================================
    // 5a. AssistantDispatchPolicyControl: hold slow GET #1 (false, rev 1), trigger Refresh (GET #2 -> true, rev 4), release GET #1
    acctA.policy = { paused: false, revision: 1 };
    fixture.faults.policyGetQueue.push({
      type: 'hold',
      snapshot: { paused: false, revision: 1 },
    });
    await page.goto(`${staticServer.url}/workspace`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('assistant-dispatch-policy-control').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.faults.heldPolicyGets.length >= 1, 'slow policy GET #1 was not intercepted');

    // Verify Group 6a while initial GET is held: unknown status & zero toggle buttons
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'), 'unknown');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '');
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(),
      0,
      'toggle button must not render while initial policy GET is still unknown',
    );

    // Wait for workspace topbar Refresh button to be enabled, update server policy to true/rev4, trigger Refresh (GET #2)
    await waitUntil(async () => page.getByTestId('assistant-refresh-btn').isEnabled(), 'workspace refresh btn not enabled');
    acctA.policy = { paused: true, revision: 4 };
    await page.getByTestId('assistant-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '4',
      'GET #2 did not settle policy to paused: true, rev 4',
    );

    // Release slow GET #1 (paused: false, rev 1) -> UI MUST keep paused: true, rev 4!
    for (const item of fixture.faults.heldPolicyGets.splice(0)) item.release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused'), 'true');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '4');

    // 5b. ProjectSchedulesPanel stale policy response protection (both directions!)
    // Direction 1: slow GET #1 (false, rev 1) overtaken by GET #2 (true, rev 4) -> keeps paused notice rev 4
    fixture.faults.policyGetQueue.push({
      type: 'hold',
      snapshot: { paused: false, revision: 1 },
    });
    await page.goto(`${staticServer.url}/work/projects/prj_main`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-schedule-item-psc_main').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.faults.heldPolicyGets.length >= 1, 'slow schedules policy GET #1 not intercepted');
    await waitUntil(async () => page.getByTestId('work-schedules-refresh-btn').isEnabled(), 'schedules refresh btn not enabled');
    acctA.policy = { paused: true, revision: 4 };
    await page.getByTestId('work-schedules-refresh-btn').click();
    await page.getByTestId('work-schedules-dispatch-paused-notice').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-paused-notice').getAttribute('data-policy-revision'),
      '4',
    );
    for (const item of fixture.faults.heldPolicyGets.splice(0)) item.release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await page.getByTestId('work-schedules-dispatch-paused-notice').count(), 1);
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-paused-notice').getAttribute('data-policy-revision'),
      '4',
    );

    // Direction 2: slow GET #1 (true, rev 5) overtaken by GET #2 (false, rev 6) -> stale paused notice NEVER reappears
    fixture.faults.policyGetQueue.push({
      type: 'hold',
      snapshot: { paused: true, revision: 5 },
    });
    await page.getByTestId('work-schedules-refresh-btn').click();
    await waitUntil(() => fixture.faults.heldPolicyGets.length >= 1, 'slow schedules policy GET (dir 2) not intercepted');
    await waitUntil(async () => page.getByTestId('work-schedules-refresh-btn').isEnabled(), 'schedules refresh btn not enabled');
    acctA.policy = { paused: false, revision: 6 };
    await page.getByTestId('work-schedules-refresh-btn').click();
    await page.getByTestId('work-schedules-dispatch-paused-notice').waitFor({ state: 'hidden' });
    for (const item of fixture.faults.heldPolicyGets.splice(0)) item.release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-paused-notice').count(),
      0,
      'stale paused policy GET must not resurrect pause notice in ProjectSchedulesPanel',
    );
    assertCleanRuntime('Group 5');
    console.log('[pass][FIXTURE] 5. Stale response protection (AssistantDispatchPolicyControl & ProjectSchedulesPanel) verified');

    // =========================================================================
    // 6. Guarded unknown / malformed 200 {} / 500 / refresh failure / legacy 404/405/501 vs domain 404
    // =========================================================================
    acctA.policy = { paused: false, revision: 1 };

    // 6b-i. Initial GET returns malformed 200 {}
    fixture.faults.policyGetQueue.push({ type: 'malformed_200' });
    await page.goto(`${staticServer.url}/workspace`, { waitUntil: 'networkidle' });
    await page.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'), 'error');
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-error').getAttribute('data-error-code'),
      'INVALID_POLICY_RESPONSE',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(), 0);
    // Refresh recovers cleanly
    await page.getByTestId('assistant-dispatch-policy-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready' &&
        (await page.getByTestId('assistant-dispatch-policy-toggle-btn').isEnabled()),
      'Refresh did not recover from malformed 200 {}',
    );

    // 6b-ii. Initial GET returns 500
    fixture.faults.policyGetQueue.push({ type: '500' });
    await withExpectedHttpStatuses([500], async () => {
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'), 'error');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(), 0);
    await page.getByTestId('assistant-dispatch-policy-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready',
      'Refresh did not recover from initial 500',
    );

    // 6c. Refresh failure after ready -> needsRefresh="true", toggle disabled, error alert visible -> Refresh recovers
    fixture.faults.policyGetQueue.push({ type: '503' });
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('assistant-dispatch-policy-refresh-btn').click();
      await page.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
    });
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-needs-refresh'), 'true');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(), 1);
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-toggle-btn').isDisabled(),
      true,
      'toggle must be disabled when refresh fails after ready',
    );
    await page.getByTestId('assistant-dispatch-policy-refresh-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-needs-refresh')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-toggle-btn').isEnabled()),
      'Refresh did not recover from post-ready refresh failure',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-error').count(), 0);

    // 6d. Older Hub plain 404 / 405 / 501 (no JSON code) -> unavailable, no toggle, chat + schedules still work
    for (const status of [404, 405, 501]) {
      fixture.faults.policyGetMode = `legacy_${status}`;
      await withExpectedHttpStatuses([status], async () => {
        await page.reload({ waitUntil: 'networkidle' });
        await page.getByTestId('assistant-dispatch-policy-unavailable').waitFor({ state: 'visible' });
      });
      assert.equal(
        await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'),
        'unavailable',
        `plain HTTP ${status} should map to unavailable`,
      );
      assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(), 0);
      assert.equal(await page.getByTestId('assistant-dispatch-policy-error').count(), 0);
    }

    // While on older Hub plain 404: verify normal Assistant chat AND Project Schedules still work cleanly!
    fixture.faults.policyGetMode = 'legacy_404';
    await withExpectedHttpStatuses([404], async () => {
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('assistant-dispatch-policy-unavailable').waitFor({ state: 'visible' });
      await page.getByTestId('assistant-chat-input').fill('Ping on older Hub');
      await page.getByTestId('assistant-chat-send-btn').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('assistant-chat-panel').innerText()).includes(
            'Assistant streaming reply for: Ping on older Hub',
          ),
        'Assistant chat did not work on older Hub (404 dispatch-policy)',
      );

      // Navigate to Project Schedules -> loads cleanly with NO false paused banner!
      await page.getByTestId('assistant-surface-work').click();
      await page.getByTestId('work-project-item-prj_main').click();
      await page.getByTestId('work-schedule-item-psc_main').waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId('work-schedules-dispatch-paused-notice').count(),
        0,
        'older Hub 404 must NOT render a false paused notice in Project Schedules',
      );
    });

    // 6e. Domain JSON 404 { code: 'NOT_FOUND' } -> error (NOT unavailable!)
    fixture.faults.policyGetMode = 'domain_404';
    await withExpectedHttpStatuses([404], async () => {
      await page.goto(`${staticServer.url}/workspace`, { waitUntil: 'networkidle' });
      await page.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'),
      'error',
      'domain JSON 404 { code: NOT_FOUND } must be error, NOT unavailable',
    );
    assert.equal(await page.getByTestId('assistant-dispatch-policy-error').getAttribute('data-error-code'), 'NOT_FOUND');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-unavailable').count(), 0);
    assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(), 0);

    fixture.faults.policyGetMode = 'normal';
    assertCleanRuntime('Group 6');
    console.log('[pass][FIXTURE] 6. Guarded unknown, malformed 200 {}, 500, post-ready refresh failure, legacy 404/405/501 vs domain JSON 404 verified');

    // =========================================================================
    // 7. Project Schedules notice + 409 PROJECT_DISPATCH_PAUSED + interrupted run-now retry +
    //    plan history + editing + manual task run + normal Assistant chat + Resume + Account switch
    // =========================================================================
    // Step 7a: Organically create an interrupted old run-now on psc_retry BEFORE pausing so it is
    // committed on server & persisted in sessionStorage with a real psrn_ requestId!
    acctA.policy = { paused: false, revision: 4 };
    await page.goto(`${staticServer.url}/work/projects/prj_main`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-schedule-item-psc_retry').waitFor({ state: 'visible' });
    fixture.faults.runNowDropAfterCommitOnce = true;
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-schedule-run-now-psc_retry').click();
      await page.getByTestId('work-schedule-run-now-uncertain-psc_retry').waitFor({ state: 'visible' });
    });
    const interruptedRequestId = (
      await page.getByTestId('work-schedule-run-now-key-psc_retry').innerText()
    ).trim();
    assert.ok(interruptedRequestId.startsWith('psrn_'), `expected psrn_ key, got ${interruptedRequestId}`);

    // Step 7b: Pause workspace policy -> paused: true, revision: 5, and reload /work/projects/prj_main
    acctA.policy = { paused: true, revision: 5 };
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-schedules-dispatch-paused-notice').waitFor({ state: 'visible' });

    // Verify notice attributes, distinct policy rev 5 vs schedule rev 2, and /workspace link
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-paused-notice').getAttribute('data-policy-revision'),
      '5',
    );
    assert.equal(
      (await page.getByTestId('work-schedules-dispatch-policy-rev').innerText()).trim(),
      'policy rev 5',
    );
    assert.equal(
      (await page.getByTestId('work-schedule-revision-psc_main').innerText()).trim(),
      'rev 2',
    );
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-manage-link').getAttribute('href'),
      '/workspace',
    );
    await assertNoForbiddenAgentWord(
      page,
      '[data-testid="work-schedules-dispatch-paused-notice"]',
      'Schedules pause notice EN',
    );

    // Verify 1440x900 & 1024x768 layout (EN & ZH, Light & Dark) with paused notice visible
    for (const { width, height } of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize({ width, height });
      // EN Light
      await assertNoHorizontalOverflow(page, `/work paused notice ${width}x${height} EN Light`);
      await assertContainerControlsNotClipped(
        page,
        '[data-testid="work-schedules-dispatch-paused-notice"]',
        `/work paused notice ${width}x${height} EN Light`,
      );
      await assertContainerControlsNotClipped(
        page,
        '[data-testid="work-schedules-section"]',
        `/work schedules section ${width}x${height} EN Light`,
      );
      // Switch to ZH Dark
      await page.getByTestId('work-lang-toggle').click();
      await page.getByTestId('work-theme-toggle').click();
      await waitUntil(
        async () =>
          (await page.getByTestId('work-schedules-dispatch-policy-rev').innerText()).trim() === '策略修订 5',
        'paused notice did not localize to 策略修订 5',
      );
      await assertNoHorizontalOverflow(page, `/work paused notice ${width}x${height} ZH Dark`);
      await assertContainerControlsNotClipped(
        page,
        '[data-testid="work-schedules-dispatch-paused-notice"]',
        `/work paused notice ${width}x${height} ZH Dark`,
      );
      await assertContainerControlsNotClipped(
        page,
        '[data-testid="work-schedules-section"]',
        `/work schedules section ${width}x${height} ZH Dark`,
      );
      // Switch back to EN Light
      await page.getByTestId('work-lang-toggle').click();
      await page.getByTestId('work-theme-toggle').click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Step 7c: Verify strict Go 409 precedence on run-now while dispatch is paused
    // (stale revision > disabled schedule > archived project > PROJECT_DISPATCH_PAUSED)
    // followed by UI click on enabled psc_main -> 409 PROJECT_DISPATCH_PAUSED
    await withExpectedHttpStatuses([409], async () => {
      const postRunNow = (scheduleId, requestId, expectedRevision) =>
        page.evaluate(
          async ({ sid, rid, rev }) => {
            const res = await fetch(`/api/projects/prj_main/schedules/${sid}/run-now`, {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ requestId: rid, expectedRevision: rev }),
            });
            return { status: res.status, body: await res.json() };
          },
          { sid: scheduleId, rid: requestId, rev: expectedRevision },
        );

      const mainSched = (acctA.schedulesByProject.get('prj_main') || []).find((s) => s.id === 'psc_main');
      const retrySched = (acctA.schedulesByProject.get('prj_main') || []).find((s) => s.id === 'psc_retry');
      const mainProj = acctA.projects.find((p) => p.id === 'prj_main');
      assert.ok(mainSched && retrySched && mainProj);

      // 0) Existing requestId replay check runs FIRST (even when disabled + archived + dispatch paused):
      //    mismatched expectedRevision -> 409 PROJECT_SCHEDULE_REVISION_CHANGED; exact match -> 200 replay!
      retrySched.enabled = false;
      mainProj.archivedAt = 1764599990;
      try {
        const replayMismatchRes = await postRunNow(
          'psc_retry',
          interruptedRequestId,
          retrySched.revision - 1,
        );
        assert.equal(replayMismatchRes.status, 409);
        assertExactKeys(
          replayMismatchRes.body,
          ['code', 'message'],
          'run-now replay revision mismatch 409 shape',
        );
        assert.deepEqual(replayMismatchRes.body, {
          code: 'PROJECT_SCHEDULE_REVISION_CHANGED',
          message: 'the schedule has changed',
        });

        const replayMatchRes = await postRunNow(
          'psc_retry',
          interruptedRequestId,
          retrySched.revision,
        );
        assert.equal(replayMatchRes.status, 200);
        assert.equal(replayMatchRes.body.occurrence.scheduleId, 'psc_retry');
      } finally {
        retrySched.enabled = true;
        delete mainProj.archivedAt;
      }

      // 1) Stale revision takes precedence over stacked disabled + archived + PROJECT_DISPATCH_PAUSED
      mainSched.enabled = false;
      mainProj.archivedAt = 1764599990;
      try {
        const staleRes = await postRunNow('psc_main', 'psrn_prec_stale', mainSched.revision - 1);
        assert.equal(staleRes.status, 409);
        assertExactKeys(staleRes.body, ['code', 'message'], 'run-now stale revision 409 shape');
        assert.deepEqual(staleRes.body, {
          code: 'PROJECT_SCHEDULE_REVISION_CHANGED',
          message: 'the schedule has changed',
        });

        // 2) Disabled schedule takes precedence over stacked archived + PROJECT_DISPATCH_PAUSED
        const disabledRes = await postRunNow('psc_main', 'psrn_prec_disabled', mainSched.revision);
        assert.equal(disabledRes.status, 409);
        assertExactKeys(disabledRes.body, ['code', 'message'], 'run-now disabled schedule 409 shape');
        assert.deepEqual(disabledRes.body, {
          code: 'PROJECT_SCHEDULE_PAUSED',
          message: 'the schedule is paused',
        });

        // 3) Archived project takes precedence over PROJECT_DISPATCH_PAUSED (once enabled + revision match)
        mainSched.enabled = true;
        const archivedRes = await postRunNow('psc_main', 'psrn_prec_archived', mainSched.revision);
        assert.equal(archivedRes.status, 409);
        assertExactKeys(archivedRes.body, ['code', 'message'], 'run-now archived project 409 shape');
        assert.deepEqual(archivedRes.body, {
          code: 'PROJECT_ARCHIVED',
          message: 'project is archived',
        });
      } finally {
        mainSched.enabled = true;
        delete mainProj.archivedAt;
      }

      // 4) Enabled schedule + current revision + non-archived project -> 409 PROJECT_DISPATCH_PAUSED
      const pausedRes = await postRunNow('psc_main', 'psrn_prec_dispatch_paused', mainSched.revision);
      assert.equal(pausedRes.status, 409);
      assertExactKeys(pausedRes.body, ['code', 'message'], 'run-now dispatch paused 409 shape');
      assert.deepEqual(pausedRes.body, {
        code: 'PROJECT_DISPATCH_PAUSED',
        message: 'workspace project dispatch is paused',
      });

      await page.getByTestId('work-schedule-run-now-psc_main').click();
      await page.getByTestId('work-schedule-error-psc_main').waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId('work-schedule-error-psc_main').getAttribute('data-error-code'),
      'PROJECT_DISPATCH_PAUSED',
    );
    const runNowErrText = await page.getByTestId('work-schedule-error-psc_main').innerText();
    assert.ok(
      /Global project dispatch is paused in Assistant/i.test(runNowErrText),
      `expected localized PROJECT_DISPATCH_PAUSED copy, got: ${runNowErrText}`,
    );

    // Step 7d: Retry interrupted old run-now on psc_retry WHILE PAUSED -> 200 replay succeeds & appears in plan history!
    await page.getByTestId('work-schedule-run-now-uncertain-psc_retry').waitFor({ state: 'visible' });
    const runNowPostsBeforeRetry = fixture.calls.runNowPosts.length;
    await page.getByTestId('work-schedule-run-now-retry-psc_retry').click();
    await page.getByTestId('work-schedule-run-now-result-psc_retry').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-run-now-result-psc_retry').getAttribute('data-replayed'),
      'true',
    );
    assert.equal(
      fixture.calls.runNowPosts[runNowPostsBeforeRetry].body.requestId,
      interruptedRequestId,
      'retry must replay exact persisted requestId while paused',
    );
    // Verify recovered occurrence appears inside psc_retry plan history!
    const retryOccs = acctA.occurrencesBySchedule.get('psc_retry') || [];
    assert.ok(retryOccs.length > 0, 'expected replayed occurrence on psc_retry');
    await page.getByTestId(`work-schedule-occurrence-${retryOccs[0].id}`).waitFor({ state: 'visible' });

    // Step 7e: Plan history (expand occurrences, inspect accepted run link + #promptSeq, deferred pause reason, cancel pending) while PAUSED
    await page.getByTestId('work-schedule-occurrences-toggle-psc_main').click();
    await page.getByTestId('work-schedule-occurrences-psc_main').waitFor({ state: 'visible' });
    await page.getByTestId('work-schedule-occurrence-pso_accepted_1').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-occurrence-run-link-pso_accepted_1').getAttribute('href'),
      '/orchestrate/runs/run_acc_1',
    );
    assert.ok(
      (await page.getByTestId('work-schedule-occurrence-prompt-seq-pso_accepted_1').innerText()).includes('#3'),
      'accepted occurrence should display #3 promptSeq',
    );
    // Check deferred PROJECT_DISPATCH_PAUSED reason renders cleanly
    const deferredReasonText = await page
      .getByTestId('work-schedule-occurrence-reason-pso_deferred_paused')
      .innerText();
    assert.ok(
      /global project dispatch is currently paused/i.test(deferredReasonText),
      `expected localized PROJECT_DISPATCH_PAUSED reason, got: ${deferredReasonText}`,
    );
    // Cancel pending occurrence while paused
    await page.getByTestId('work-schedule-occurrence-cancel-pso_pending_1').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('work-schedule-occurrence-state-pso_pending_1').getAttribute('data-occurrence-state')) ===
        'canceled',
      'canceling pending occurrence while paused failed',
    );

    // Step 7f: Schedule editing (PATCH /schedules/:id with its OWN numeric expectedRevision=2) while PAUSED
    await page.getByTestId('work-schedule-edit-btn-psc_main').click();
    await page.getByTestId('work-schedule-edit-form-psc_main').waitFor({ state: 'visible' });
    await page.getByTestId('work-schedule-edit-prompt-psc_main').fill('Updated prompt while workspace paused');
    const schedPatchCountBefore = fixture.calls.schedulePatches.length;
    await page.getByTestId('work-schedule-edit-save-psc_main').click();
    await page.getByTestId('work-schedule-edit-form-psc_main').waitFor({ state: 'hidden' });
    assert.equal(
      fixture.calls.schedulePatches[schedPatchCountBefore].body.expectedRevision,
      2,
      'schedule PATCH must send schedule numeric expectedRevision=2, NOT policy rev 5',
    );
    assert.equal((await page.getByTestId('work-schedule-revision-psc_main').innerText()).trim(), 'rev 3');
    assert.equal(
      (await page.getByTestId('work-schedules-dispatch-policy-rev').innerText()).trim(),
      'policy rev 5',
      'workspace policy revision must remain 5 independently of schedule rev bump',
    );

    // Step 7g: Manual task run via TaskExecutionInspector while PAUSED
    await page.getByTestId('work-task-inspect-ptk_1').click();
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-run-prompt').fill('Manual proof check while dispatch paused');
    const taskRunsBefore = fixture.calls.taskRunPosts.length;
    await page.getByTestId('work-task-run-submit-btn').click();
    await page.getByTestId('work-task-run-success').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-run-receipt').waitFor({ state: 'visible' });
    assert.equal(fixture.calls.taskRunPosts.length, taskRunsBefore + 1);
    await page.keyboard.press('Escape');
    await page.getByTestId('work-task-inspector').waitFor({ state: 'hidden' });

    // Step 7h: Click Manage in Assistant link -> arrives at /workspace -> normal Assistant chat works while PAUSED!
    await page.getByTestId('work-schedules-dispatch-manage-link').click();
    await page.getByTestId('assistant-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/workspace');
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '5',
      'Assistant workspace did not show paused rev 5 after clicking Manage link',
    );

    const wsPromptsBefore = fixture.calls.wsPrompts.length;
    await page.getByTestId('assistant-chat-input').fill('Normal assistant prompt while paused');
    await page.getByTestId('assistant-chat-send-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-chat-panel').innerText()).includes(
          'Assistant streaming reply for: Normal assistant prompt while paused',
        ),
      'Assistant chat reply did not stream while policy is paused',
    );
    assert.equal(fixture.calls.wsPrompts.length, wsPromptsBefore + 1);
    assert.equal(
      fixture.calls.wsPrompts[wsPromptsBefore].sid,
      'ses_asst_a',
      'Assistant chat must reuse bound sid ses_asst_a',
    );
    assert.equal(fixture.calls.sessionCreates.length, 0, 'Assistant chat must NEVER POST /api/sessions');

    // Step 7i: Click Resume in Assistant (paused: false, revision: 6) -> return to /work/projects/prj_main ->
    //          paused notice GONE -> new Run now SUCCEEDS!
    await page.getByTestId('assistant-dispatch-policy-toggle-btn').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '6',
      'Resume in Assistant failed',
    );
    await page.getByTestId('assistant-surface-work').click();
    await page.getByTestId('work-project-item-prj_main').click();
    await page.getByTestId('work-schedule-item-psc_main').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-paused-notice').count(),
      0,
      'paused notice must disappear after resuming in Assistant',
    );
    await page.getByTestId('work-schedule-run-now-psc_main').click();
    await page.getByTestId('work-schedule-run-now-result-psc_main').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedule-run-now-result-psc_main').getAttribute('data-replayed'),
      'false',
    );

    // Step 7j: Account-switch guard (usr_a paused rev 7 -> Logout -> Login usr_b active rev 1)
    // Pause usr_a so both /workspace and /work/projects/prj_main show paused rev 7
    acctA.policy = { paused: true, revision: 7 };
    await page.getByTestId('work-schedules-refresh-btn').click();
    await page.getByTestId('work-schedules-dispatch-paused-notice').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-paused-notice').getAttribute('data-policy-revision'),
      '7',
    );
    await page.getByTestId('work-schedules-dispatch-manage-link').click();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'true' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '7',
      'usr_a did not display paused rev 7 before logout',
    );

    // Logout via Chat Workspace Settings -> Logout
    await page.getByTestId('assistant-surface-chat').click();
    await waitUntil(() => new URL(page.url()).pathname === '/', 'did not navigate to / for logout');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'visible' });
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Logout' }).click();
    await page.locator('#username').waitFor({ state: 'visible' });

    // Hold usr_b's initial policy GET on /workspace so we verify ZERO leaked paused state before usr_b loads!
    acctB.policy = { paused: false, revision: 1 };
    fixture.faults.policyGetQueue.push({
      type: 'hold',
      snapshot: { paused: false, revision: 1 },
    });

    await page.locator('#username').fill('user_b');
    await page.locator('#password').fill('password1234');
    await page.locator('button[type="submit"]').click();
    await page.getByTestId('workspace-assistant-btn').waitFor({ state: 'visible' });

    // Visit /workspace as usr_b: while GET is held, usr_a's paused rev 7 MUST NOT appear!
    await page.getByTestId('workspace-assistant-btn').click();
    await page.getByTestId('assistant-dispatch-policy-control').waitFor({ state: 'visible' });
    await waitUntil(() => fixture.faults.heldPolicyGets.length >= 1, 'usr_b initial policy GET not intercepted');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status'), 'unknown');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused'), '');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision'), '');
    assert.equal(await page.getByTestId('assistant-dispatch-policy-toggle-btn').count(), 0);

    // Release usr_b's GET -> settles to active rev 1
    for (const item of fixture.faults.heldPolicyGets.splice(0)) item.release();
    await waitUntil(
      async () =>
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-paused')) === 'false' &&
        (await page.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-revision')) === '1',
      'usr_b policy did not settle to paused: false, rev 1',
    );

    // Visit /work/projects/prj_main as usr_b -> zero leaked paused notice from usr_a!
    await page.getByTestId('assistant-surface-work').click();
    await page.getByTestId('work-project-item-prj_main').click();
    await page.getByTestId('work-schedule-item-psc_main').waitFor({ state: 'visible' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(
      await page.getByTestId('work-schedules-dispatch-paused-notice').count(),
      0,
      'usr_a paused notice leaked into usr_b Project Schedules',
    );

    assertCleanRuntime('Group 7');
    console.log(
      '[pass][FIXTURE] 7. Project Schedules notice, Go 409 precedence, interrupted run-now retry, plan history, editing, manual task run, Assistant chat, Resume & account-switch isolation verified',
    );

    // =========================================================================
    // 8. Phone & short-height compose viewport regressions (390x844, 390x400, 844x390)
    // =========================================================================
    fixture.currentUserId = 'usr_a';
    acctA.policy = { paused: false, revision: 1 };
    acctA.assistant = structuredClone(acctA.savedAssistant);
    fixture.faults.assistantGetMode = 'normal';
    fixture.faults.policyGetMode = 'normal';
    fixture.faults.policyGetQueue.length = 0;
    fixture.faults.policyPatchQueue.length = 0;

    const createViewportPage = async ({ width, height, isMobile, hasTouch }) => {
      const vpContext = await browser.newContext({
        viewport: { width, height },
        isMobile,
        hasTouch,
      });
      const vpPage = await vpContext.newPage();
      vpPage.setDefaultTimeout(20000);
      vpPage.on('pageerror', (err) => pageErrors.push(`[${width}x${height}] ${err.message}`));
      vpPage.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        const text = msg.text();
        const match = text.match(/Failed to load resource: the server responded with a status of (\d{3})\b/);
        if (match && expectedStatuses.has(Number(match[1]))) return;
        unexpectedConsoleErrors.push(`[${width}x${height}] ${text}`);
      });
      await vpPage.addInitScript(() => {
        if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
        localStorage.setItem('codexBridge.language', 'en');
        localStorage.setItem('codexBridge.theme', 'light');
      });
      await vpPage.route('**/api/**', (route) => fixture.handleApi(route));
      await vpPage.routeWebSocket('**/ws/**', (ws) => fixture.handleWebSocket(ws));
      return { vpContext, vpPage };
    };

    const assertComposerInViewport = async (vpPage, label) => {
      await assertNoHorizontalOverflow(vpPage, label);
      const report = await vpPage.evaluate(() => {
        const readRect = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = window.getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return { hidden: true };
          const r = el.getBoundingClientRect();
          return {
            top: Math.round(r.top),
            bottom: Math.round(r.bottom),
            left: Math.round(r.left),
            right: Math.round(r.right),
            width: Math.round(r.width),
            height: Math.round(r.height),
          };
        };
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          policy: readRect('.assistant-dispatch-policy'),
          policyScope: readRect('.assistant-dispatch-policy-scope'),
          policyRefreshBtn: readRect('[data-testid="assistant-dispatch-policy-refresh-btn"]'),
          policyToggleBtn: readRect('[data-testid="assistant-dispatch-policy-toggle-btn"]'),
          identity: readRect('.assistant-identity-strip'),
          messagesWrap: readRect('[data-testid="assistant-chat-panel"] > div:first-child'),
          textarea: readRect('[data-testid="assistant-chat-input"]'),
          sendBtn: readRect('[data-testid="assistant-chat-send-btn"]'),
        };
      });

      assert.ok(report.textarea && !report.textarea.hidden, `${label}: assistant-chat-input not visible`);
      assert.ok(report.sendBtn && !report.sendBtn.hidden, `${label}: assistant-chat-send-btn not visible`);
      assert.ok(
        report.textarea.top >= 0 && report.textarea.bottom <= report.innerHeight + 1,
        `${label}: assistant-chat-input outside viewport 0..${report.innerHeight}: ${JSON.stringify(report.textarea)}`,
      );
      assert.ok(
        report.sendBtn.top >= 0 && report.sendBtn.bottom <= report.innerHeight + 1,
        `${label}: assistant-chat-send-btn outside viewport 0..${report.innerHeight}: ${JSON.stringify(report.sendBtn)}`,
      );
      assert.ok(
        report.messagesWrap && !report.messagesWrap.hidden && report.messagesWrap.height >= 64,
        `${label}: chat messages wrap compressed below 64px: ${JSON.stringify(report.messagesWrap)}`,
      );
      return report;
    };

    // 8a. 390x844 phone portrait (mobile=true): compact policy strip (scope hidden), >= 48px touch targets,
    //     composer completely inside viewport in both ready and alert states
    {
      const { vpContext, vpPage } = await createViewportPage({
        width: 390,
        height: 844,
        isMobile: true,
        hasTouch: true,
      });
      try {
        await vpPage.goto(`${staticServer.url}/workspace`, { waitUntil: 'networkidle' });
        await vpPage.getByTestId('assistant-chat-input').waitFor({ state: 'visible' });
        await waitUntil(
          async () =>
            (await vpPage.getByTestId('assistant-dispatch-policy-control').getAttribute('data-policy-status')) === 'ready',
          '390x844 policy did not reach ready state',
        );
        const readyMetrics = await assertComposerInViewport(vpPage, '390x844 mobile=true ready');
        assert.deepEqual(readyMetrics.policyScope, { hidden: true }, '390x844 should hide policy scope prose');
        assert.ok(readyMetrics.policy && !readyMetrics.policy.hidden, '390x844 should keep policy strip visible');
        assert.ok(
          readyMetrics.policyRefreshBtn.height >= 48 && readyMetrics.policyToggleBtn.height >= 48,
          `390x844 policy buttons must keep >= 48px touch targets: ${JSON.stringify({
            refresh: readyMetrics.policyRefreshBtn,
            toggle: readyMetrics.policyToggleBtn,
          })}`,
        );
        await assertContainerControlsNotClipped(
          vpPage,
          '[data-testid="assistant-dispatch-policy-control"]',
          '390x844 mobile=true policy strip',
        );

        // Policy alert on 390x844 must not push composer off bottom
        fixture.faults.policyGetQueue.push({ type: '500' });
        await withExpectedHttpStatuses([500], async () => {
          await vpPage.reload({ waitUntil: 'networkidle' });
          await vpPage.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
        });
        await assertComposerInViewport(vpPage, '390x844 mobile=true policy alert');
      } finally {
        await vpContext.close();
      }
    }

    // 8b. 390x400 short phone compose (both mobile=true and mobile=false) + alert + unbound screen
    for (const isMobile of [true, false]) {
      const { vpContext, vpPage } = await createViewportPage({
        width: 390,
        height: 400,
        isMobile,
        hasTouch: isMobile,
      });
      try {
        await vpPage.goto(`${staticServer.url}/workspace`, { waitUntil: 'networkidle' });
        await vpPage.getByTestId('assistant-chat-input').waitFor({ state: 'visible' });
        const label = `390x400 mobile=${isMobile} ready`;
        const metrics = await assertComposerInViewport(vpPage, label);
        assert.deepEqual(metrics.policy, { hidden: true }, `${label}: policy strip should hide during short compose`);
        assert.deepEqual(metrics.identity, { hidden: true }, `${label}: identity strip should hide during short compose`);

        if (isMobile) {
          // Alert state: policy strip stays visible (role="alert") AND composer stays inside 0..400
          fixture.faults.policyGetQueue.push({ type: '500' });
          await withExpectedHttpStatuses([500], async () => {
            await vpPage.reload({ waitUntil: 'networkidle' });
            await vpPage.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
          });
          const alertMetrics = await assertComposerInViewport(vpPage, '390x400 mobile=true policy alert');
          assert.ok(alertMetrics.policy && !alertMetrics.policy.hidden, '390x400 alert must keep policy alert visible');

          // Unbound screen (no assistant-chat-panel): policy strip remains visible
          acctA.assistant = null;
          try {
            await vpPage.reload({ waitUntil: 'networkidle' });
            await vpPage.getByTestId('assistant-setup-card').waitFor({ state: 'visible' });
            await vpPage.getByTestId('assistant-dispatch-policy-toggle-btn').waitFor({ state: 'visible' });
            await assertNoHorizontalOverflow(vpPage, '390x400 mobile=true unbound');
          } finally {
            acctA.assistant = structuredClone(acctA.savedAssistant);
          }
        }
      } finally {
        await vpContext.close();
      }
    }

    // 8c. 844x390 landscape phone compose (both mobile=true and mobile=false) + alert
    for (const isMobile of [true, false]) {
      const { vpContext, vpPage } = await createViewportPage({
        width: 844,
        height: 390,
        isMobile,
        hasTouch: isMobile,
      });
      try {
        await vpPage.goto(`${staticServer.url}/workspace`, { waitUntil: 'networkidle' });
        await vpPage.getByTestId('assistant-chat-input').waitFor({ state: 'visible' });
        const label = `844x390 mobile=${isMobile} ready`;
        const metrics = await assertComposerInViewport(vpPage, label);
        assert.deepEqual(metrics.policy, { hidden: true }, `${label}: policy strip should hide during short landscape compose`);
        assert.deepEqual(metrics.identity, { hidden: true }, `${label}: identity strip should hide during short landscape compose`);

        if (isMobile) {
          fixture.faults.policyGetQueue.push({ type: '500' });
          await withExpectedHttpStatuses([500], async () => {
            await vpPage.reload({ waitUntil: 'networkidle' });
            await vpPage.getByTestId('assistant-dispatch-policy-error').waitFor({ state: 'visible' });
          });
          const alertMetrics = await assertComposerInViewport(vpPage, '844x390 mobile=true policy alert');
          assert.ok(alertMetrics.policy && !alertMetrics.policy.hidden, '844x390 alert must keep policy alert visible');
        }
      } finally {
        await vpContext.close();
      }
    }

    assertCleanRuntime('Group 8');
    console.log(
      '[pass][FIXTURE] 8. Phone & short-height compose regressions (390x844, 390x400, 844x390; ready, alert, unbound, >=48px targets, zero overflow) verified',
    );

    assertCleanRuntime('Final');
    await context.close();
    console.log('[PASS] PB-10 Assistant Project-Dispatch Policy browser suite passed (8/8 groups, 0 pageerrors, 0 unexpected console errors).');
  } finally {
    if (browser) await browser.close();
    if (staticServer) await staticServer.stop();
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[FAIL] PB-10 Assistant Project-Dispatch Policy desktop browser suite failed:', err);
  process.exit(1);
});
