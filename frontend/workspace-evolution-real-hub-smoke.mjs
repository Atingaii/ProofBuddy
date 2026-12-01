import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { isolatedHubEnv } from './scripts/isolated-hub-env.mjs';

// LIVE REAL-HUB + SQLITE + EMBEDDED-UI E2E SUITE (with DETERMINISTIC reverse-WS Fixture Bridge):
// - REAL: Compiled Go Hub binary built from local source tree into os.tmpdir()
// - REAL: Isolated temp SQLite database, cookie auth, HTTP API, WS router, Action Inbox, embedded internal/web/static/
// - DETERMINISTIC FIXTURE BRIDGE (distinct from native CLI runtime runs):
//   Answers chat prompts, completes project-task runs with verified Git HEAD evidence, and holds one live
//   orchestration run with a real approval request + blocking native question so GET /api/inbox serves live triage items.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.PROJECT_WORK_HUB_SOURCE_DIR || path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.EVIDENCE_SCREENSHOT_DIR || '';
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';

const VERIFIED_HEAD_V1 = 'e4'.repeat(20);
const VERIFIED_SOURCE_DIGEST = 'd7'.repeat(32);

function resolveGoBin() {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    process.env.PROJECT_WORK_GO_BIN,
    '/usr/local/go/bin/go',
    '/tmp/proofbuddy-tools.yBQahrFc/golang.org/toolchain@v0.0.1-go1.25.7.linux-arm64/bin/go',
    ...pathDirs.map((dir) => path.join(dir, 'go')),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'go';
}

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

async function waitUntil(predicate, message = 'condition did not converge', timeoutMs = 25000) {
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

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function assertNoHorizontalOverflow(page, label) {
  const dims = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(
    dims.docScrollWidth <= dims.innerWidth + 1 && dims.bodyScrollWidth <= dims.innerWidth + 1,
    `${label}: horizontal overflow detected ${JSON.stringify(dims)}`,
  );
}

async function capture(page, filename) {
  if (!SCREENSHOT_DIR) return;
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename) });
}

async function apiLoginCookie(hubURL, username, password) {
  const res = await fetch(`${hubURL}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login failed for ${username}`);
  const cookie = res.headers.get('set-cookie')?.split(';', 1)[0] || '';
  assert.ok(cookie.startsWith('cb_access='), 'missing cb_access cookie');
  return cookie;
}

async function connectDeterministicBridge({ hubURL, cookie, name, machineId, workingDirs }) {
  const tokenRes = await fetch(`${hubURL}/api/bridge-tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      label: name,
      name,
    }),
  });
  assert.equal(tokenRes.status, 201, `bridge token creation failed (${tokenRes.status})`);
  const tokenBody = await tokenRes.json();
  const token = tokenBody.token;
  assert.ok(token, 'missing enroll token');

  const wsURL = `${hubURL.replace(/^http/, 'ws')}/api/agents/connect?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(wsURL);
  const liveApprovalsByRun = new Map();
  const liveQuestionsByRun = new Map();
  const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };

  const registered = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture bridge register timeout')), 10000);
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`fixture bridge ws error: ${err?.message || 'unknown'}`));
    });
    ws.addEventListener('close', (ev) => {
      clearTimeout(timer);
      reject(new Error(`fixture bridge ws closed early: code=${ev.code} reason=${ev.reason}`));
    });
    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          type: 'register',
          payload: {
            machineId,
            hostname: 'fixture-arm64',
            name,
            version: '0.9.0-fixture',
            workingDirs,
            capabilities: {
              durableTaskGraph: true,
              automationInteractions: 1,
              projectTasks: 2,
              collaborationTemplates: ['codex-claude-antigravity-v1'],
              chat: {
                codex: readyReview,
                claude: readyReview,
              },
              orchestration: {
                claude: readyReview,
                codex: readyReview,
              },
              nativeUserInput: {
                claude: { version: 3, available: true },
                codex: { version: 3, available: true },
              },
            },
          },
        }),
      );
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'registered') {
        clearTimeout(timer);
        resolve(msg.payload);
        return;
      }
      if (msg.type === 'error') {
        clearTimeout(timer);
        reject(new Error(`fixture bridge register rejected: ${JSON.stringify(msg.payload)}`));
        return;
      }
      if (msg.type === 'heartbeat') {
        try {
          ws.send(JSON.stringify({ type: 'heartbeat', payload: { ts: Math.floor(Date.now() / 1000), workingDirs } }));
        } catch {}
        return;
      }
      if (msg.type === 'approval_sync') {
        const payload = msg.payload || {};
        const runId = payload.runId || '';
        ws.send(
          JSON.stringify({
            type: 'approval_snapshot',
            payload: {
              runId,
              syncId: payload.syncId || '',
              instanceId: machineId,
              requests: liveApprovalsByRun.get(runId) || [],
              receipts: [],
            },
          }),
        );
        return;
      }
      if (msg.type === 'user_input_sync') {
        const payload = msg.payload || {};
        const runId = payload.runId || '';
        ws.send(
          JSON.stringify({
            type: 'user_input_snapshot',
            payload: {
              runId,
              syncId: payload.syncId || '',
              instanceId: machineId,
              revision: 1,
              requests: liveQuestionsByRun.get(runId) || [],
            },
          }),
        );
        return;
      }
      if (msg.type === 'open_session') {
        const sid = msg.sid || msg.payload?.sid || '';
        const threadId = msg.payload?.remoteThreadId || '';
        ws.send(
          JSON.stringify({
            type: 'session_opened',
            sid,
            payload: {
              runner: 'codex',
              ...(threadId ? { remoteThreadId: threadId } : {}),
            },
          }),
        );
        return;
      }
      if (msg.type === 'prompt') {
        const sid = msg.sid || '';
        const payload = msg.payload || {};
        const remoteThreadId = 'fixture-chat-thread-01';
        setTimeout(() => {
          ws.send(JSON.stringify({ type: 'session_opened', sid, payload: { runner: 'codex', remoteThreadId } }));
          ws.send(
            JSON.stringify({
              type: 'session_update',
              sid,
              payload: { delta: 'Verified fixture reply: ', runId: payload.runId, promptId: payload.promptId },
            }),
          );
          ws.send(
            JSON.stringify({
              type: 'prompt_complete',
              sid,
              payload: {
                content: `Verified fixture reply: ${payload.content}`,
                remoteThreadId,
                runId: payload.runId,
                promptId: payload.promptId,
              },
            }),
          );
        }, 30);
        return;
      }
      if (msg.type === 'orchestration_start') {
        const payload = msg.payload || {};
        const cwd = payload.cwd || workingDirs[0];
        const sendEvent = (eventPayload) => {
          ws.send(JSON.stringify({ type: 'orchestration_event', payload: eventPayload }));
        };

        // Hold non-project orchestration runs open with live approval + blocking question for Action Inbox E2E
        if (!payload.projectTask) {
          setTimeout(() => {
            sendEvent({ runId: payload.runId, kind: 'run.start' });
            liveApprovalsByRun.set(payload.runId, [
              {
                requestId: 'apr-live-verify-1',
                executionId: 'fixture-approval-exec-1',
                runId: payload.runId,
                instanceId: machineId,
                kind: 'command_execution',
                command: 'go test ./internal/hub -run TestSafetyInvariant -count=1',
                cwd,
                reason: 'Run workspace verification test command before committing proof artifact.',
              },
            ]);
            liveQuestionsByRun.set(payload.runId, [
              {
                requestId: 'q-live-strategy-1',
                runId: payload.runId,
                executionId: 'fixture-exec-1',
                instanceId: machineId,
                cli: 'codex',
                workerId: 'codex-a',
                blocking: true,
                revision: 1,
                questions: [
                  {
                    id: 'strategy',
                    header: 'Verification Strategy',
                    question: 'Should the reviewer verify against the strict Landlock profile or standard workspace check?',
                    selectionMode: 'single',
                    options: [
                      { id: 'strict', label: 'Strict Landlock profile' },
                      { id: 'standard', label: 'Standard workspace check' },
                    ],
                  },
                ],
              },
            ]);
          }, 25);
          return;
        }

        const tasks = payload.taskGraph?.tasks || [];
        if (tasks.length === 0) return;
        const node = tasks[0];
        const ref = {
          graphId: payload.taskGraph.id,
          taskId: node.id,
          attemptId: node.attemptId,
          name: node.name,
          role: node.role,
          workerSlot: node.workerSlot,
          runtime: node.runtime,
          payloadDigest: node.payloadDigest,
        };

        // Complete project-task runs cleanly with verified Git HEAD delivery candidate
        setTimeout(() => {
          sendEvent({ runId: payload.runId, kind: 'run.start', task: ref });
          const nativeBinding = {
            runtime: node.runtime || 'codex',
            slot: node.workerSlot || node.name,
            sessionId: `fixture-${node.name}-${payload.promptSeq || 1}`,
            cwd,
          };
          if (node.name === 'review' || node.role === 'reviewer') {
            const cmdId = `fixture-verify-cmd-${payload.promptSeq || 1}`;
            sendEvent({
              runId: payload.runId,
              kind: 'command.end',
              task: ref,
              commandData: {
                id: cmdId,
                command: 'go test ./internal/hub -count=1',
                status: 'completed',
                exitCode: 0,
              },
            });
            sendEvent({
              runId: payload.runId,
              kind: 'run.end',
              task: ref,
              content: `Verified reviewer handoff for prompt #${payload.promptSeq || 1}`,
              runEndData: {
                terminalReason: 'verified-early',
                verifierVerdict: { status: 'pass', reason: 'Deterministic fixture reviewer checks passed' },
                nativeBinding,
                projectVerification: {
                  task: payload.projectTask,
                  promptSeq: payload.promptSeq,
                  gitHead: VERIFIED_HEAD_V1,
                  sourceDigest: VERIFIED_SOURCE_DIGEST,
                  reviewerCommandIds: [cmdId],
                },
              },
            });
          } else {
            sendEvent({
              runId: payload.runId,
              kind: 'run.end',
              task: ref,
              content: `Completed ${node.name} handoff for prompt #${payload.promptSeq || 1}`,
              runEndData: { nativeBinding },
            });
          }
        }, 25);
      }
    });
  });

  return {
    agentId: registered.agentId,
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      ws.close();
      await new Promise((resolve) => setTimeout(resolve, 100));
    },
  };
}

async function main() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'pb-evolution-e2e-'));
  const binPath = path.join(tempDir, 'codex-bridge');
  const configDir = path.join(tempDir, 'configs');
  const dbPath = path.join(tempDir, 'hub.db');
  const repoDir = path.join(tempDir, 'proof-repo');
  await mkdir(configDir, { recursive: true });
  await mkdir(repoDir, { recursive: true });

  const hubPort = await findFreePort();
  const jwtSecret = crypto.randomBytes(24).toString('hex');
  const yaml = [
    'app:',
    '  name: codex-bridge',
    '  env: smoke',
    '  debug: true',
    'gateway:',
    '  host: 127.0.0.1',
    `  port: ${hubPort}`,
    '  read_timeout: 15s',
    '  write_timeout: 0s',
    'hub:',
    `  db_path: ${JSON.stringify(dbPath)}`,
    '  cookie_secure: false',
    '  heartbeat_interval: 15s',
    '  bridge_read_timeout: 90s',
    '  feature_rollouts:',
    '    native-user-input: "on"',
    '  allowed_origins:',
    `    - http://127.0.0.1:${hubPort}`,
    `    - http://localhost:${hubPort}`,
    'auth:',
    `  jwt_secret: ${JSON.stringify(jwtSecret)}`,
    '  access_token_ttl: 24h',
    '  admin_usernames:',
    '    - owner',
    '  registration:',
    '    enabled: false',
    'observability:',
    '  log_level: warn',
    '  log_format: console',
    'automation:',
    '  enabled: false',
    '',
  ].join('\n');
  await writeFile(path.join(configDir, 'smoke.yaml'), yaml, 'utf8');

  let hubProc;
  let bridge;
  let browser;
  const pageErrors = [];

  try {
    const goBin = resolveGoBin();
    await execFileAsync(goBin, ['build', '-o', binPath, '.'], {
      cwd: REPO_ROOT,
      env: { ...process.env, CGO_ENABLED: '0' },
      maxBuffer: 16 * 1024 * 1024,
    });

    const hubEnv = isolatedHubEnv(configDir);
    await execFileAsync(binPath, ['user', '--username', 'owner', '--password', 'OwnerPass123!'], {
      cwd: tempDir,
      env: hubEnv,
    });
    await execFileAsync(binPath, ['user', '--username', 'viewer', '--password', 'ViewerPass123!'], {
      cwd: tempDir,
      env: hubEnv,
    });

    const hubLogs = [];
    hubProc = spawn(binPath, ['hub'], { cwd: tempDir, env: hubEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    hubProc.stdout.on('data', (c) => hubLogs.push(String(c)));
    hubProc.stderr.on('data', (c) => hubLogs.push(String(c)));

    const hubURL = `http://127.0.0.1:${hubPort}`;
    await waitUntil(async () => {
      if (hubProc.exitCode !== null) {
        throw new Error(`Hub exited early (${hubProc.exitCode}): ${hubLogs.join('')}`);
      }
      const res = await fetch(`${hubURL}/health`);
      return res.ok;
    }, 'Real Go Hub failed to become healthy');

    const ownerCookie = await apiLoginCookie(hubURL, 'owner', 'OwnerPass123!');
    bridge = await connectDeterministicBridge({
      hubURL,
      cookie: ownerCookie,
      name: 'Machine Alpha',
      machineId: 'machine-alpha-evolution-1',
      workingDirs: [repoDir],
    });

    // Seed real Work project + requirement + task + verified run + submitted delivery + live orchestration run via real Go Hub APIs
    const projRes = await fetch(`${hubURL}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        agentId: bridge.agentId,
        cwd: repoDir,
        name: 'Lemma Kernel Verification',
        description: 'Verify core safety invariant against pinned Git HEAD.',
      }),
    });
    assert.equal(projRes.status, 201);
    const { project } = await projRes.json();

    const reqRes = await fetch(`${hubURL}/api/projects/${encodeURIComponent(project.id)}/requirements`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        title: 'Safety Invariant Spec',
        specification: 'Prove state transition safety and verify with hub integration suite.',
      }),
    });
    assert.equal(reqRes.status, 201, `create requirement failed: ${await reqRes.clone().text()}`);
    const { requirement } = await reqRes.json();

    const taskRes = await fetch(`${hubURL}/api/projects/${encodeURIComponent(project.id)}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        requirementId: requirement.id,
        title: 'Task 1: Invariant Proof & Audit',
        goal: 'Execute bounded multi-agent review and submit verified commit.',
      }),
    });
    assert.equal(taskRes.status, 201, `create task failed: ${await taskRes.clone().text()}`);
    const { task } = await taskRes.json();

    const taskRunRes = await fetch(
      `${hubURL}/api/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(task.id)}/runs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          requirementVersion: 1,
          requestId: crypto.randomUUID(),
          prompt: 'Verify safety invariant and capture Git HEAD',
          maxTurns: 1,
        }),
      },
    );
    assert.equal(taskRunRes.status, 201, `start task run failed: ${await taskRunRes.clone().text()}`);

    await waitUntil(async () => {
      const detailRes = await fetch(
        `${hubURL}/api/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(task.id)}`,
        { headers: { cookie: ownerCookie } },
      );
      if (!detailRes.ok) return false;
      const body = await detailRes.json();
      return body.task?.deliveryCandidate?.gitHead === VERIFIED_HEAD_V1;
    }, 'Project task deliveryCandidate did not become ready');

    const delRes = await fetch(
      `${hubURL}/api/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(task.id)}/deliveries`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          head: VERIFIED_HEAD_V1,
          requirementVersion: 1,
        }),
      },
    );
    assert.ok(
      delRes.status === 200 || delRes.status === 201,
      `submit delivery failed (${delRes.status}): ${await delRes.clone().text()}`,
    );
    const { delivery } = await delRes.json();

    // Launch one live orchestration run so fixture Bridge serves live approval + blocking native question in GET /api/inbox
    const orchRes = await fetch(`${hubURL}/api/orchestrations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({
        agentId: bridge.agentId,
        cwd: repoDir,
        mode: 'collaboration',
        workerPair: 'claude-codex',
        firstCli: 'claude',
        maxTurns: 2,
        nativeUserInputClientVersion: 3,
        prompt: 'Audit Landlock workspace rules and request approval before running tests.',
      }),
    });
    assert.ok(
      orchRes.status === 200 || orchRes.status === 201,
      `start orchestration failed (${orchRes.status}): ${await orchRes.clone().text()}`,
    );
    const { run: liveRun } = await orchRes.json();

    // Confirm real GET /api/inbox returns all 3 live items before browser verification
    let lastInboxSnap = null;
    await waitUntil(async () => {
      const inboxRes = await fetch(`${hubURL}/api/inbox`, { headers: { cookie: ownerCookie } });
      if (!inboxRes.ok) return false;
      const snap = await inboxRes.json();
      lastInboxSnap = snap;
      const hasApproval = (snap.interactions || []).some((r) => (r.approvals || []).length > 0);
      const hasQuestion = (snap.interactions || []).some((r) => (r.questions || []).length > 0);
      const hasDelivery = (snap.deliveries || []).some((d) => d.deliveryId === delivery.id);
      return hasApproval && hasQuestion && hasDelivery;
    }, 'Real GET /api/inbox did not report live approval + question + delivery').catch((err) => {
      throw new Error(`${err.message} | lastSnap=${JSON.stringify(lastInboxSnap)}`);
    });

    browser = await chromium.launch({ headless: true, executablePath: resolveExecutablePath() });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    // 1. Login: error state (401) + real login success
    await page.goto(hubURL, { waitUntil: 'networkidle' });
    await page.locator('#username').waitFor({ state: 'visible' });
    await capture(page, '01-login-dark.png');

    await page.fill('#username', 'owner');
    await page.fill('#password', 'WrongPass999!');
    await page.click('button[type="submit"]');
    await page.getByTestId('login-error-alert').waitFor({ state: 'visible' });

    await page.fill('#password', 'OwnerPass123!');
    await page.click('button[type="submit"]');
    await page.getByTestId('workspace-shell-rail').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('shell-nav-admin').count(), 1, 'Admin nav should appear for owner');

    // 2. Chat happy path: create session + real /ws/chat prompt + SQLite persistence
    await page.getByTestId('new-default-session-btn').click();
    await waitUntil(async () => (await page.locator('[data-session-id]').count()) > 0, 'Session not created');
    const createdSessionId = await page.locator('[data-session-id]').first().getAttribute('data-session-id');
    assert.ok(createdSessionId, 'created session ID missing');
    const chatComposer = page.locator('main form textarea');
    await chatComposer.fill('Confirm SQLite chat persistence on Slice 1');
    await page.locator('main form button[type="submit"]').click();
    await page.getByText('Verified fixture reply: Confirm SQLite chat persistence on Slice 1').waitFor({
      state: 'visible',
      timeout: 15000,
    });
    await assertNoHorizontalOverflow(page, 'Desktop Chat dark');
    await capture(page, '02-chat-dark.png');

    // Switch to light mode (Mineral Paper) via canonical shell toggle
    await page.getByTestId('shell-theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), false);
    await capture(page, '03-chat-light.png');
    await page.getByTestId('shell-theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true);

    // 3. Persistent shell navigation + Global Settings opened directly from Work
    await page.getByTestId('shell-nav-work').click();
    await waitUntil(() => new URL(page.url()).pathname === '/work', 'shell-nav-work failed');
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('shell-nav-work').getAttribute('aria-current'), 'page');

    await page.getByTestId('shell-settings-btn').click();
    const settingsDialog = page.locator('[role="dialog"][aria-label="Settings"]');
    await settingsDialog.waitFor({ state: 'visible' });
    await settingsDialog.getByText('Machine Alpha').first().waitFor({ state: 'visible' });
    await settingsDialog.locator('button[aria-label="Cancel"]').click();
    await settingsDialog.waitFor({ state: 'detached' });

    // Language switch (EN -> ZH -> EN) from persistent shell
    await page.getByTestId('shell-lang-toggle').click();
    assert.equal((await page.getByTestId('shell-nav-work').innerText()).trim(), '工作');
    await page.getByTestId('shell-lang-toggle').click();
    assert.equal((await page.getByTestId('shell-nav-work').innerText()).trim(), 'Work');

    // 4. Redesigned Split-Pane Action Inbox: badge sync, split inspector, keyboard J/K, search, error/retry, deep links
    await page.getByTestId('shell-nav-inbox').click();
    await waitUntil(() => new URL(page.url()).pathname === '/inbox', 'shell-nav-inbox failed');
    await page.getByTestId('inbox-split-layout').waitFor({ state: 'visible' });
    await page.getByTestId('inbox-detail-inspector').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('inbox-count-all').innerText()).trim(), '3');
    assert.equal((await page.getByTestId('shell-inbox-badge').innerText()).trim(), '3');
    await assertNoHorizontalOverflow(page, 'Desktop Inbox split dark');
    await capture(page, '04-inbox-split-dark.png');

    // Capture Light mode split-pane Action Inbox too
    await page.getByTestId('shell-theme-toggle').click();
    await capture(page, '05-inbox-split-light.png');
    await page.getByTestId('shell-theme-toggle').click();

    // Keyboard J moves selection to Blocking Question and updates right Evidence Inspector
    await page.keyboard.press('j');
    await page.getByTestId('inbox-detail-inspector').getByText('Verification Strategy').waitFor({ state: 'visible' });

    // Search filter + empty match state + clear recovery
    await page.getByTestId('inbox-search-input').fill('zzz-no-match-999');
    await page.getByTestId('inbox-filter-empty-state').waitFor({ state: 'visible' });
    await page.getByTestId('inbox-search-input').fill('');
    await page.getByTestId('inbox-items-list').waitFor({ state: 'visible' });

    // Simulated transient 503 on ONE refresh verifies Inbox error state + Retry recovery
    let failOnce = true;
    await page.route('**/api/inbox', async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporary hub outage' }) });
        return;
      }
      await route.continue();
    });
    await page.getByTestId('inbox-refresh-btn').click();
    await page.getByTestId('inbox-error-state').waitFor({ state: 'visible' });
    await page.getByTestId('inbox-retry-btn').click();
    await page.getByTestId('inbox-split-layout').waitFor({ state: 'visible' });
    await page.unroute('**/api/inbox');

    // Deep-link from Action Inbox delivery -> Work project task inspector
    await page.getByTestId(`inbox-open-delivery-${delivery.id}`).click();
    await waitUntil(() => new URL(page.url()).pathname === `/work/projects/${project.id}`, 'Delivery deep-link failed');
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    await capture(page, '06-work-delivery-deeplink.png');

    // Deep-link from Action Inbox approval -> Orchestration exact live run (zero duplicate run creation)
    await page.getByTestId('shell-nav-inbox').click();
    await page.getByTestId('inbox-open-approval-apr-live-verify-1').click();
    await waitUntil(
      () => new URL(page.url()).pathname === `/orchestrate/runs/${liveRun.id}`,
      'Approval deep-link failed to open exact orchestration run',
    );
    await page.locator('#orchestration-history').waitFor({ state: 'visible' });
    await capture(page, '07-orchestration-run-deeplink.png');

    // 5. Global Ctrl+K Command Palette: live data, tabs, empty state, direct session jump
    await page.keyboard.press('Control+k');
    await page.getByTestId('command-palette-dialog').waitFor({ state: 'visible' });
    await page.getByTestId(`command-palette-item-project:${project.id}`).waitFor({ state: 'visible' });
    await capture(page, '08-command-palette.png');

    await page.getByTestId('command-palette-input').fill('zzz-palette-empty-000');
    await page.getByTestId('command-palette-empty').waitFor({ state: 'visible' });
    await page.getByTestId('command-palette-input').fill('');
    await page.getByTestId('command-palette-tab-sessions').click();
    await page.getByTestId(`command-palette-item-session:${createdSessionId}`).click();
    await waitUntil(
      () => new URL(page.url()).searchParams.get('sid') === createdSessionId,
      'Command palette failed to deep-link to existing session',
    );
    await page.getByText('Verified fixture reply: Confirm SQLite chat persistence on Slice 1').waitFor({
      state: 'visible',
      timeout: 15000,
    });

    // 6. Unresolved deep-link error states & recovery
    await page.goto(`${hubURL}/?sid=missing-session-404`, { waitUntil: 'networkidle' });
    await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
    await page.getByTestId('chat-deeplink-clear-btn').click();
    await waitUntil(() => !new URL(page.url()).searchParams.has('sid'), 'Failed to clear unresolved chat deep link');

    await page.goto(`${hubURL}/work/projects/missing-project-404`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-project-not-found').waitFor({ state: 'visible' });
    await page.getByTestId('work-back-to-work-btn').click();
    await waitUntil(() => new URL(page.url()).pathname === '/work', 'Failed to recover from 404 project');

    // 7. Account isolation & empty states on clean second user (`viewer`, non-admin)
    await page.getByTestId('shell-settings-btn').click();
    await settingsDialog.waitFor({ state: 'visible' });
    await settingsDialog.getByRole('button', { name: 'Logout' }).click();
    await page.locator('#username').waitFor({ state: 'visible' });

    await page.fill('#username', 'viewer');
    await page.fill('#password', 'ViewerPass123!');
    await page.click('button[type="submit"]');
    await page.getByTestId('workspace-shell-rail').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('shell-nav-admin').count(), 0, 'Non-admin viewer must not see Admin nav');
    assert.equal(await page.getByTestId('shell-inbox-badge').count(), 0, 'Inbox badge must not leak from owner');

    await page.getByTestId('shell-nav-inbox').click();
    await page.getByTestId('inbox-empty-state').waitFor({ state: 'visible' });
    await capture(page, '09-inbox-empty-second-user.png');

    await page.getByTestId('shell-nav-work').click();
    await page.getByText('No projects yet').first().waitFor({ state: 'visible' });

    // Switch back to owner for responsive viewport verification
    await page.getByTestId('shell-settings-btn').click();
    await settingsDialog.waitFor({ state: 'visible' });
    await settingsDialog.getByRole('button', { name: 'Logout' }).click();
    await page.locator('#username').waitFor({ state: 'visible' });
    await page.fill('#username', 'owner');
    await page.fill('#password', 'OwnerPass123!');
    await page.click('button[type="submit"]');
    await page.getByTestId('workspace-shell-rail').waitFor({ state: 'visible' });

    // 8. Cross-device viewports: Compact Desktop 1024x768, Mobile Portrait 390x844, Short Landscape 844x390
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.getByTestId('shell-nav-inbox').click();
    await page.getByTestId('inbox-items-list').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, 'Compact desktop 1024x768 Inbox');
    await capture(page, '10-compact-1024.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('workspace-shell-mobile-nav').waitFor({ state: 'visible' });
    const mobileTabBox = await page.getByTestId('shell-mobile-nav-inbox').boundingBox();
    assert.ok(mobileTabBox && mobileTabBox.height >= 48 && mobileTabBox.width >= 48, `Phone tab too small: ${JSON.stringify(mobileTabBox)}`);
    await assertNoHorizontalOverflow(page, 'Mobile portrait 390x844 Inbox');
    await capture(page, '11-mobile-inbox-390.png');

    await page.getByTestId('shell-mobile-more-btn').click();
    await page.getByTestId('shell-mobile-utilities-sheet').waitFor({ state: 'visible' });
    await capture(page, '12-mobile-utilities-390.png');
    await page.keyboard.press('Escape');
    await page.getByTestId('shell-mobile-utilities-sheet').waitFor({ state: 'hidden' });
    await page.getByTestId('shell-mobile-nav-chat').click();
    await waitUntil(() => new URL(page.url()).pathname === '/', 'Mobile tab navigation to Chat failed');

    await page.setViewportSize({ width: 844, height: 390 });
    await assertNoHorizontalOverflow(page, 'Short landscape 844x390 Chat');
    const transcriptBox = await page.locator('main .overflow-y-auto').first().boundingBox();
    assert.ok(
      transcriptBox && transcriptBox.height >= 120,
      `Short landscape transcript reading height < 120px: ${JSON.stringify(transcriptBox)}`,
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`);
    console.log(
      `PASS: workspace-evolution-real-hub-smoke verified (real Go Hub + SQLite + embedded static + deterministic fixture Bridge; session=${createdSessionId}, project=${project.id}, delivery=${delivery.id}, liveRun=${liveRun.id})`,
    );
  } finally {
    if (browser) await browser.close();
    if (bridge) await bridge.close();
    if (hubProc) await stopChild(hubProc);
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
