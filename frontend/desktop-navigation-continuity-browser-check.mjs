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

// FIXTURE SUITE — PB-09 Desktop Navigation Continuity Browser QA:
// - Builds an isolated Vite bundle into os.tmpdir() (NEVER touches internal/web/static/)
//   or serves TEST_STATIC_DIR if explicitly provided.
// - Intercepts ALL /api/** and **/ws/** traffic deterministically (zero real models/Hub).
// - Runs full verification at 1440x900 AND compact desktop verification at 1024x768:
//   1. Two distinct targets per surface (Chat: sess-a1/sess-a2, Orchestration: run-a1/run-a2)
//      with drafts + meaningful scroll position (follow-latest vs anchored non-bottom).
//   2. Bidirectional navigation across ALL workbench entries (Chat <-> Settings, Work, Inbox,
//      Assistant, Orchestration), new messages/events appended while away, explicit New Run
//      continuity, zero unwanted mutations, zero prompt WS frames, max 1 open WS & zero
//      background WS on Work/Inbox/Assistant.
//   3. Explicit deep-link priority (?sid= and /orchestrate/runs/:id) + safe unresolved
//      handling (404 NOT_FOUND + 200 foreign userId) + recovery via clear button.
//   4. Owner-scoped hydration verification (gated GET /api/orchestrations/run-a2) &
//      stale deleted-target pruning + fallback for both Orchestration and Chat.
//   5. Reload (page.reload()) & Browser Back (page.goBack() no-trap + run-to-run back).
//   6. Account isolation: account switch without logout + explicit logout from Chat and
//      Orchestration (verifying unmount never resurrects scroll and user-b keys stay intact).
//   7. Compact desktop 1024x768 pass with zero horizontal overflow & zero pageerrors.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';

const NAV_CONTINUITY_NAMESPACE = 'codexBridge.navContinuity.v1:';
const NAV_CONTINUITY_LEGACY_OWNER_KEY = 'codexBridge.navContinuity.v1:legacyOwner';
const CHAT_DRAFT_NAMESPACE = 'codexBridge.chatDraft.v1:';
const ORCH_DRAFT_NAMESPACE = 'codexBridge.orchestrationDraft.v1:';
const LEGACY_KEYS = [
  'codexBridge.selectedAgentId',
  'codexBridge.activeSessionByAgent',
  'codexBridge.activeOrchestrationRunId',
  'codexBridge.activeOrchestrationRunByAgent',
];
const PRIVATE_SESSION_PREFIXES = [
  'codexBridge.nativeInputPending.v3:',
  'codexBridge.projectTaskRunPending.v1:',
  'codexBridge.projectScheduleCreatePending.v1:',
  'codexBridge.projectScheduleRunNowPending.v1:',
  'codexBridge.projectKnowledgeCandidatePending.v1:',
];

function resolveExecutablePath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  return existsSync(DEFAULT_CHROMIUM_PATH) ? DEFAULT_CHROMIUM_PATH : undefined;
}

function createGate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function pause(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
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
    await pause(35);
  }
  const resolvedMessage = typeof message === 'function' ? message() : message;
  throw new Error(
    lastError ? `${resolvedMessage} (last error: ${lastError.message})` : resolvedMessage,
  );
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

function makeChatMessages(sessionId, count, baseTs = 1764600000) {
  const messages = [];
  for (let i = 1; i <= count; i += 1) {
    const role = i % 2 === 1 ? 'user' : 'assistant';
    messages.push({
      id: `msg-${sessionId}-${String(i).padStart(2, '0')}`,
      sessionId,
      role,
      content:
        `[${sessionId}] Message #${i} (${role})\n\n` +
        `Detailed transcript paragraph A for ${sessionId} step ${i}: verifying deterministic scroll anchor fidelity across desktop surfaces.\n\n` +
        `Detailed transcript paragraph B for ${sessionId} step ${i}: ensuring container height comfortably exceeds desktop viewport height.`,
      createdAt: baseTs + i * 10,
    });
  }
  return messages;
}

function makeOrchestrationEvents(runId, turnsCount, baseTs = 1764601000) {
  const events = [];
  let seq = 1;
  for (let turn = 1; turn <= turnsCount; turn += 1) {
    const userSeq = seq++;
    events.push({
      id: `evt-${runId}-${userSeq}`,
      runId,
      seq: userSeq,
      kind: 'user.message',
      content:
        `[${runId}] Prompt round ${turn}: inspect proof obligation ${turn} and summarize verification criteria across lemmas.`,
      createdAt: baseTs + userSeq * 10,
    });

    const cli = turn % 2 === 1 ? 'claude' : 'codex';
    const role = turn % 2 === 1 ? 'prover' : 'reviewer';
    const turnId = `${runId}-turn-${String(turn).padStart(2, '0')}`;
    const startSeq = seq++;
    events.push({
      id: `evt-${runId}-${startSeq}`,
      runId,
      seq: startSeq,
      kind: 'turn.start',
      turnId,
      source: 'cli',
      cli,
      role,
      turnStartData: { round: turn, promptText: `Round ${turn} prompt for ${runId}` },
      createdAt: baseTs + startSeq * 10,
    });

    const deltaSeq = seq++;
    events.push({
      id: `evt-${runId}-${deltaSeq}`,
      runId,
      seq: deltaSeq,
      kind: 'turn.delta',
      turnId,
      source: 'cli',
      cli,
      role,
      content:
        `[${runId}] Turn ${turn} (${cli} / ${role}) analysis block:\n\n` +
        `Checked lemma invariant ${turn}.1 and confirmed witness monotonicity across state transitions.\n\n` +
        `Secondary proof note ${turn}.2 for ${runId} keeping timeline item height substantial and reliably scrollable.`,
      createdAt: baseTs + deltaSeq * 10,
    });

    const endSeq = seq++;
    events.push({
      id: `evt-${runId}-${endSeq}`,
      runId,
      seq: endSeq,
      kind: 'turn.end',
      turnId,
      source: 'cli',
      cli,
      role,
      status: 'completed',
      createdAt: baseTs + endSeq * 10,
    });
  }
  return events;
}

function createFixtureBackend() {
  const now = 1764600000;
  const readyCap = { available: true, browserApproval: true, approvalMode: 'review-required' };

  function makeAgent(id, userId, name, cwd) {
    return {
      id,
      userId,
      name,
      machineId: `machine-${id}`,
      hostname: `${id}.local`,
      online: true,
      workingDirs: [cwd],
      lastSeenAt: now,
      capabilities: {
        approvalPolicy: 'never',
        sandbox: 'workspace-write',
        durableTaskGraph: true,
        projectTasks: 2,
        orchestrationLiveInput: 1,
        orchestration: { codex: readyCap, claude: readyCap },
      },
    };
  }

  function makeSession(id, userId, agentId, title, updatedAt) {
    return {
      id,
      userId,
      agentId,
      runtime: '',
      title,
      remoteThreadId: `thr-${id}`,
      createdAt: updatedAt - 1000,
      updatedAt,
    };
  }

  function makeRun(id, userId, agentId, title, cwd, updatedAt, status = 'completed') {
    return {
      id,
      userId,
      agentId,
      title,
      cwd,
      prompt: `Initial orchestration prompt for ${title}`,
      mode: 'collaboration',
      workerPair: 'claude-codex',
      firstCli: 'claude',
      executionMode: 'bounded',
      maxTurns: 4,
      status,
      createdAt: updatedAt - 1000,
      updatedAt,
    };
  }

  const userAAgent = makeAgent('agent-a', 'user-a', 'Alice Workstation', '/workspace/alice');
  const userBAgent = makeAgent('agent-b', 'user-b', 'Bob Workstation', '/workspace/bob');

  const sessA1 = makeSession('sess-a1', 'user-a', 'agent-a', 'Alpha Chat One', now - 200);
  const sessA2 = makeSession('sess-a2', 'user-a', 'agent-a', 'Alpha Chat Two', now - 100);
  const sessB1 = makeSession('sess-b1', 'user-b', 'agent-b', 'Beta Chat One', now - 150);
  const sessForeign = makeSession('sess-foreign', 'user-b', 'agent-b', 'Foreign Secret Session', now - 50);

  const runA1 = makeRun('run-a1', 'user-a', 'agent-a', 'Alpha Run One', '/workspace/alice', now - 200);
  const runA2 = makeRun('run-a2', 'user-a', 'agent-a', 'Alpha Run Two', '/workspace/alice', now - 100);
  const runB1 = makeRun('run-b1', 'user-b', 'agent-b', 'Beta Run One', '/workspace/bob', now - 150);
  const runForeign = makeRun('run-foreign', 'user-b', 'agent-b', 'Foreign Secret Run', '/workspace/bob', now - 50);

  const accounts = new Map([
    [
      'user-a',
      {
        user: { id: 'user-a', username: 'alice', createdAt: now - 10000, features: [] },
        agents: [userAAgent],
        sessions: [sessA1, sessA2],
        runs: [runA1, runA2],
        projects: [
          {
            id: 'prj-a1',
            name: 'Alice Proof Project',
            description: 'Project surface fixture for PB-09 navigation continuity.',
            agentId: 'agent-a',
            cwd: '/workspace/alice',
            createdAt: now - 5000,
          },
        ],
      },
    ],
    [
      'user-b',
      {
        user: { id: 'user-b', username: 'bob', createdAt: now - 9000, features: [] },
        agents: [userBAgent],
        sessions: [sessB1, sessForeign],
        runs: [runB1, runForeign],
        projects: [
          {
            id: 'prj-b1',
            name: 'Bob Proof Project',
            description: 'Account-isolated project surface fixture.',
            agentId: 'agent-b',
            cwd: '/workspace/bob',
            createdAt: now - 4000,
          },
        ],
      },
    ],
  ]);

  const messagesBySession = new Map([
    ['sess-a1', makeChatMessages('sess-a1', 32, now - 5000)],
    ['sess-a2', makeChatMessages('sess-a2', 34, now - 5000)],
    ['sess-b1', makeChatMessages('sess-b1', 30, now - 5000)],
    ['sess-foreign', makeChatMessages('sess-foreign', 6, now - 5000)],
  ]);

  // 14 turns -> 56 raw events (28 visible items: 14 user.message + 14 grouped replies)
  // 15 turns -> 60 raw events (30 visible items: 15 user.message + 15 grouped replies)
  const eventsByRun = new Map([
    ['run-a1', makeOrchestrationEvents('run-a1', 14, now - 4000)],
    ['run-a2', makeOrchestrationEvents('run-a2', 15, now - 4000)],
    ['run-b1', makeOrchestrationEvents('run-b1', 13, now - 4000)],
    ['run-foreign', makeOrchestrationEvents('run-foreign', 3, now - 4000)],
  ]);

  let currentUserId = 'user-a';
  let wsSeq = 0;

  // Tracking & assertions
  const httpRequests = [];
  const forbiddenMutations = [];
  const wsConnections = [];
  const promptWsFrames = [];
  let maxConcurrentWs = 0;

  // Gates & dynamic fault controls
  const runDetailGates = new Map(); // runId -> { gate, hitGate }
  const deletedSessions = new Set();
  const deletedRuns = new Set();
  let logoutStatus = 200;
  let nextMeGate = null; // { hitGate, releaseGate, force401 }

  function activeAccount() {
    return currentUserId ? accounts.get(currentUserId) || null : null;
  }

  function findGlobalSession(sid) {
    if (deletedSessions.has(sid)) return null;
    for (const acct of accounts.values()) {
      const found = acct.sessions.find((s) => s.id === sid);
      if (found) return found;
    }
    return null;
  }

  function findGlobalRun(runId) {
    if (deletedRuns.has(runId)) return null;
    for (const acct of accounts.values()) {
      const found = acct.runs.find((r) => r.id === runId);
      if (found) return found;
    }
    return null;
  }

  function openWsCount() {
    return wsConnections.filter((conn) => conn.open).length;
  }

  function openWsList() {
    return wsConnections.filter((conn) => conn.open);
  }

  function appendChatMessage(sessionId, text) {
    const list = messagesBySession.get(sessionId) || [];
    const nextIndex = list.length + 1;
    const msg = {
      id: `msg-${sessionId}-new-${nextIndex}`,
      sessionId,
      role: 'assistant',
      content:
        `${text}\n\n` +
        `Appended live update #${nextIndex} for ${sessionId} while user navigated across other workbench entries.`,
      createdAt: now + nextIndex * 10,
    };
    list.push(msg);
    messagesBySession.set(sessionId, list);
    return msg;
  }

  function appendOrchestrationTurn(runId, text) {
    const list = eventsByRun.get(runId) || [];
    const lastSeq = list.reduce((max, item) => Math.max(max, item.seq || 0), 0);
    const nextUserSeq = lastSeq + 1;
    const turnNum = Math.floor(lastSeq / 4) + 1;
    const turnId = `${runId}-turn-new-${turnNum}`;
    const userEvt = {
      id: `evt-${runId}-${nextUserSeq}`,
      runId,
      seq: nextUserSeq,
      kind: 'user.message',
      content: `${text} (Prompt #${turnNum})`,
      createdAt: now + nextUserSeq * 10,
    };
    const startSeq = nextUserSeq + 1;
    const deltaSeq = nextUserSeq + 2;
    const endSeq = nextUserSeq + 3;
    const deltaEvt = {
      id: `evt-${runId}-${deltaSeq}`,
      runId,
      seq: deltaSeq,
      kind: 'turn.delta',
      turnId,
      source: 'cli',
      cli: 'codex',
      role: 'reviewer',
      content:
        `${text} — Appended orchestration turn ${turnNum} response for ${runId}.\n\n` +
        `Additional verification lines ensuring scrollHeight visibly grows after returning to Orchestration.`,
      createdAt: now + deltaSeq * 10,
    };
    list.push(
      userEvt,
      {
        id: `evt-${runId}-${startSeq}`,
        runId,
        seq: startSeq,
        kind: 'turn.start',
        turnId,
        source: 'cli',
        cli: 'codex',
        role: 'reviewer',
        turnStartData: { round: turnNum, promptText: text },
        createdAt: now + startSeq * 10,
      },
      deltaEvt,
      {
        id: `evt-${runId}-${endSeq}`,
        runId,
        seq: endSeq,
        kind: 'turn.end',
        turnId,
        source: 'cli',
        cli: 'codex',
        role: 'reviewer',
        status: 'completed',
        createdAt: now + endSeq * 10,
      },
    );
    eventsByRun.set(runId, list);
    return { userEvt, deltaEvt };
  }

  async function handleApi(route) {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const reqUserId = currentUserId;

    httpRequests.push({
      method,
      pathname,
      search: url.search,
      userId: reqUserId,
      ts: Date.now(),
    });

    const isAllowedMutation =
      (method === 'POST' && pathname === '/api/logout') ||
      (method === 'POST' && pathname === '/api/login');
    if (method !== 'GET' && !isAllowedMutation) {
      forbiddenMutations.push({
        method,
        pathname,
        search: url.search,
        userId: reqUserId,
        body: req.postData() || '',
      });
    }

    const errorJson = (status, code, message) =>
      safeFulfill(route, { status, json: { error: message, code, message } });

    if (pathname === '/api/auth/config' && method === 'GET') {
      return safeFulfill(route, { json: { registrationEnabled: false, turnstileSiteKey: '' } });
    }
    if (pathname === '/api/logout' && method === 'POST') {
      currentUserId = null;
      if (logoutStatus === 401) {
        return errorJson(401, 'UNAUTHORIZED', 'session already expired');
      }
      return safeFulfill(route, { json: { ok: true } });
    }
    if (pathname === '/api/login' && method === 'POST') {
      const body = req.postDataJSON() || {};
      const found = Array.from(accounts.values()).find((a) => a.user.username === body.username);
      if (!found) return errorJson(401, 'UNAUTHORIZED', 'invalid credentials');
      currentUserId = found.user.id;
      return safeFulfill(route, { json: { user: structuredClone(found.user) } });
    }
    if (pathname === '/api/me' && method === 'GET') {
      if (nextMeGate) {
        const held = nextMeGate;
        nextMeGate = null;
        held.hitGate.release();
        await held.releaseGate.promise;
        if (held.force401) {
          currentUserId = null;
          return errorJson(401, 'UNAUTHORIZED', 'session expired');
        }
      }
      const acct = activeAccount();
      if (!acct) return errorJson(401, 'UNAUTHORIZED', 'not signed in');
      return safeFulfill(route, {
        json: {
          nativeUserInputProtocolVersion: 3,
          user: structuredClone(acct.user),
        },
      });
    }

    const acct = activeAccount();
    if (!acct) return errorJson(401, 'UNAUTHORIZED', 'not signed in');

    if (pathname === '/api/agents' && method === 'GET') {
      return safeFulfill(route, { json: { agents: structuredClone(acct.agents) } });
    }
    if (/^\/api\/agents\/[^/]+\/cli-config\/presets$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, {
        json: {
          presets: [
            { id: 'preset-claude', cli: 'claude', name: 'Fixture Claude', model: 'claude-fixture' },
            { id: 'preset-codex', cli: 'codex', name: 'Fixture Codex', model: 'codex-fixture' },
          ],
        },
      });
    }
    if (/^\/api\/agents\/[^/]+\/cli-config\/official-models$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { models: [] } });
    }
    if (/^\/api\/agents\/[^/]+\/runtime-assets$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { assets: [] } });
    }

    // --- Chat Sessions ---
    if (pathname === '/api/sessions' && method === 'GET') {
      const visible = acct.sessions.filter((s) => !deletedSessions.has(s.id));
      return safeFulfill(route, { json: { sessions: structuredClone(visible) } });
    }
    if (pathname === '/api/sessions' && method === 'POST') {
      return errorJson(500, 'UNEXPECTED_SESSION_CREATE', 'Navigation must never auto-create sessions');
    }
    const sessionDetailMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionDetailMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionDetailMatch[1]);
      // Intentionally resolve globally so sess-foreign returns 200 with userId: 'user-b'
      // to test client-side owner-scoped verification!
      const found = findGlobalSession(sid);
      if (!found) return errorJson(404, 'NOT_FOUND', 'session not found');
      return safeFulfill(route, { json: { session: structuredClone(found) } });
    }
    const sessionMessagesMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (sessionMessagesMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionMessagesMatch[1]);
      const found = findGlobalSession(sid);
      if (!found) return errorJson(404, 'NOT_FOUND', 'session not found');
      return safeFulfill(route, {
        json: { messages: structuredClone(messagesBySession.get(sid) || []) },
      });
    }
    const sessionRunsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/runs$/);
    if (sessionRunsMatch && method === 'GET') {
      const sid = decodeURIComponent(sessionRunsMatch[1]);
      const found = findGlobalSession(sid);
      if (!found) return errorJson(404, 'NOT_FOUND', 'session not found');
      return safeFulfill(route, { json: { runs: [] } });
    }
    const sessionStatsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/stats$/);
    if (sessionStatsMatch && method === 'GET') {
      return safeFulfill(route, {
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

    // --- Orchestrations ---
    if (pathname === '/api/orchestrations' && method === 'GET') {
      const agentId = url.searchParams.get('agentId') || '';
      const visible = acct.runs
        .filter((r) => !deletedRuns.has(r.id))
        .filter((r) => !agentId || r.agentId === agentId)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return safeFulfill(route, { json: { runs: structuredClone(visible), nextCursor: '' } });
    }
    if (pathname === '/api/orchestrations' && method === 'POST') {
      return errorJson(500, 'UNEXPECTED_RUN_CREATE', 'Navigation must never auto-create runs');
    }
    const orchPromptsMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)\/prompts$/);
    if (orchPromptsMatch && method === 'GET') {
      return safeFulfill(route, { json: { messages: [] } });
    }
    if (orchPromptsMatch && method === 'POST') {
      return errorJson(500, 'UNEXPECTED_PROMPT_POST', 'Navigation must never send orchestration prompts');
    }
    const orchEventsMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)\/events$/);
    if (orchEventsMatch && method === 'GET') {
      const runId = decodeURIComponent(orchEventsMatch[1]);
      const found = findGlobalRun(runId);
      if (!found) return errorJson(404, 'NOT_FOUND', 'run not found');
      const allEvents = eventsByRun.get(runId) || [];
      if (url.searchParams.has('afterSeq')) {
        const afterSeq = Number(url.searchParams.get('afterSeq') || '0');
        const newer = allEvents.filter((ev) => (ev.seq || 0) > afterSeq);
        return safeFulfill(route, {
          json: { events: structuredClone(newer), hasMoreAfter: false },
        });
      }
      return safeFulfill(route, {
        json: {
          events: structuredClone(allEvents),
          hasMoreBefore: false,
          hasMoreAfter: false,
          startsInsideReply: false,
          replyPrefixIncluded: true,
        },
      });
    }
    const orchSubMatch = pathname.match(
      /^\/api\/orchestrations\/([^/]+)\/(progress|interactions|approvals|user-inputs)$/,
    );
    if (orchSubMatch && method === 'GET') {
      return safeFulfill(route, {
        json: {
          graph: null,
          graphs: [],
          tasks: [],
          planItems: [],
          plan: null,
          events: [],
          requests: [],
          items: [],
        },
      });
    }
    const orchDetailMatch = pathname.match(/^\/api\/orchestrations\/([^/]+)$/);
    if (orchDetailMatch && method === 'GET') {
      const runId = decodeURIComponent(orchDetailMatch[1]);
      const pendingGate = runDetailGates.get(runId);
      if (pendingGate) {
        pendingGate.hitGate.release();
        await pendingGate.releaseGate.promise;
      }
      // Intentionally resolve globally so run-foreign returns 200 with userId: 'user-b'
      // to verify client-side owner-scoped check!
      const found = findGlobalRun(runId);
      if (!found) return errorJson(404, 'NOT_FOUND', 'run not found');
      return safeFulfill(route, { json: { run: structuredClone(found) } });
    }

    // --- Work / Projects / Schedules / Knowledge Candidates ---
    if (pathname === '/api/projects' && method === 'GET') {
      return safeFulfill(route, {
        json: { projects: structuredClone(acct.projects), nextBeforeId: '' },
      });
    }
    const projectDetailMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetailMatch && method === 'GET') {
      const projectId = decodeURIComponent(projectDetailMatch[1]);
      const project = acct.projects.find((p) => p.id === projectId);
      if (!project) return errorJson(404, 'NOT_FOUND', 'project not found');
      return safeFulfill(route, {
        json: {
          project: structuredClone(project),
          requirements: [],
          tasks: [],
          nextRequirementBeforeId: '',
          nextTaskBeforeId: '',
        },
      });
    }
    if (/^\/api\/projects\/[^/]+\/schedules$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { schedules: [], nextBeforeId: '' } });
    }
    if (/^\/api\/projects\/[^/]+\/knowledge-candidates$/.test(pathname) && method === 'GET') {
      return safeFulfill(route, { json: { candidates: [], nextBeforeId: '' } });
    }

    // --- Inbox ---
    if (pathname === '/api/inbox' && method === 'GET') {
      return safeFulfill(route, {
        json: { approvals: [], inputs: [], deliveries: [], routes: [], runs: [] },
      });
    }

    // --- Assistant ---
    if (pathname === '/api/assistant' && method === 'GET') {
      // Unbound assistant renders cleanly with zero background Chat WS subscriptions.
      return safeFulfill(route, { json: { assistant: null } });
    }
    if (pathname === '/api/assistant/routes' && method === 'GET') {
      return safeFulfill(route, { json: { routes: [], nextBeforeId: '' } });
    }
    if (pathname === '/api/assistant/dispatch-policy' && method === 'GET') {
      return safeFulfill(route, { json: { policy: { paused: false, revision: 1 } } });
    }

    // --- Settings / Automation ---
    if (pathname === '/api/automation/access' && method === 'GET') {
      return safeFulfill(route, { json: { enabled: false, hasToken: false } });
    }
    if (pathname === '/api/automation/preferences' && method === 'GET') {
      return safeFulfill(route, { json: { scope: 'account', data: {} } });
    }

    return safeFulfill(route, { json: {} });
  }

  function handleWebSocket(ws) {
    const parsed = new URL(ws.url());
    const sid = parsed.searchParams.get('sid') || '';
    const runId = parsed.searchParams.get('runId') || '';
    const conn = {
      id: ++wsSeq,
      pathname: parsed.pathname,
      sid,
      runId,
      userId: currentUserId,
      open: true,
      openedAt: Date.now(),
      closedAt: 0,
      outboundFrames: [],
    };
    wsConnections.push(conn);
    const currentOpen = openWsCount();
    if (currentOpen > maxConcurrentWs) {
      maxConcurrentWs = currentOpen;
    }

    ws.onClose(() => {
      conn.open = false;
      conn.closedAt = Date.now();
    });

    if (parsed.pathname === '/ws/chat' && sid) {
      setTimeout(() => {
        if (!conn.open) return;
        const found = findGlobalSession(sid);
        try {
          ws.send(
            JSON.stringify({
              type: 'session_opened',
              sid,
              payload: {
                sid,
                runner: 'codex-app-server',
                remoteThreadId: found?.remoteThreadId || `thr-${sid}`,
              },
            }),
          );
        } catch {
          // Socket may already be closing.
        }
      }, 15);
    }

    ws.onMessage((raw) => {
      try {
        const frame = JSON.parse(String(raw));
        conn.outboundFrames.push(frame);
        if (frame.type === 'prompt') {
          promptWsFrames.push({ connId: conn.id, sid, runId, frame });
        } else if (frame.type === 'heartbeat') {
          ws.send(JSON.stringify({ type: 'heartbeat', sid: sid || undefined, payload: { ts: Date.now() } }));
        } else if (frame.type === 'user_input_sync' && parsed.pathname === '/ws/orchestrations') {
          const payload = frame.payload || {};
          ws.send(
            JSON.stringify({
              type: 'user_input_snapshot',
              payload: {
                runId: payload.runId || runId,
                syncId: payload.syncId || '',
                instanceId: payload.instanceId || 'inst-fixture',
                revision: 1,
                requests: [],
                terminal: [],
                reconcileError: '',
              },
            }),
          );
        }
      } catch {
        // Ignore non-JSON frames.
      }
    });
  }

  return {
    getCurrentUserId: () => currentUserId,
    setCurrentUserId: (id) => {
      currentUserId = id;
    },
    httpRequests,
    forbiddenMutations,
    wsConnections,
    promptWsFrames,
    getMaxConcurrentWs: () => maxConcurrentWs,
    resetMaxConcurrentWs: () => {
      maxConcurrentWs = openWsCount();
    },
    openWsCount,
    openWsList,
    appendChatMessage,
    appendOrchestrationTurn,
    deleteSession: (sid) => deletedSessions.add(sid),
    restoreSession: (sid) => deletedSessions.delete(sid),
    deleteRun: (runId) => deletedRuns.add(runId),
    restoreRun: (runId) => deletedRuns.delete(runId),
    setLogoutStatus: (status) => {
      logoutStatus = status;
    },
    gateNextMe: (force401 = false) => {
      const hitGate = createGate();
      const releaseGate = createGate();
      nextMeGate = { hitGate, releaseGate, force401 };
      return {
        waitUntilHit: () => hitGate.promise,
        release: () => releaseGate.release(),
      };
    },
    gateRunDetail: (runId) => {
      const hitGate = createGate();
      const releaseGate = createGate();
      runDetailGates.set(runId, { hitGate, releaseGate });
      return {
        waitUntilHit: () => hitGate.promise,
        release: () => {
          runDetailGates.delete(runId);
          releaseGate.release();
        },
      };
    },
    handleApi,
    handleWebSocket,
  };
}

// --- DOM / Scroll Helpers ---

const CHAT_SCROLL_SELECTOR = 'main div.overflow-y-auto.scroll-smooth';
const ORCH_SCROLL_SELECTOR = '.phone-transcript';

async function readScrollMetrics(page, containerSelector, specificAnchorId = '') {
  return page.evaluate(
    ({ sel, targetAnchor }) => {
      const container = document.querySelector(sel);
      if (!container) return null;
      const containerRect = container.getBoundingClientRect();
      const scrollTop = Math.round(container.scrollTop);
      const scrollHeight = Math.round(container.scrollHeight);
      const clientHeight = Math.round(container.clientHeight);
      const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
      const distanceFromBottom = Math.max(0, scrollHeight - scrollTop - clientHeight);

      const anchors = Array.from(container.querySelectorAll('[data-transcript-anchor-id]'));
      let topAnchorId = '';
      let topAnchorOffset = 0;
      for (const el of anchors) {
        const id = (el.getAttribute('data-transcript-anchor-id') || '').trim();
        if (!id) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height <= 0) continue;
        if (rect.bottom > containerRect.top + 4) {
          topAnchorId = id;
          topAnchorOffset = Math.round(rect.top - containerRect.top);
          break;
        }
      }

      let targetAnchorOffset = null;
      if (targetAnchor) {
        for (const el of anchors) {
          if ((el.getAttribute('data-transcript-anchor-id') || '').trim() === targetAnchor) {
            targetAnchorOffset = Math.round(el.getBoundingClientRect().top - containerRect.top);
            break;
          }
        }
      }

      return {
        scrollTop,
        scrollHeight,
        clientHeight,
        maxScrollTop,
        distanceFromBottom,
        anchorCount: anchors.length,
        topAnchorId,
        topAnchorOffset,
        targetAnchorOffset,
      };
    },
    { sel: containerSelector, targetAnchor: specificAnchorId },
  );
}

async function scrollContainerToAnchorIndex(page, containerSelector, anchorIndex, extraOffsetPx = 18) {
  const result = await page.evaluate(
    ({ sel, idx, offset }) => {
      const container = document.querySelector(sel);
      if (!container) throw new Error(`Missing scroll container: ${sel}`);
      const anchors = Array.from(container.querySelectorAll('[data-transcript-anchor-id]'));
      if (anchors.length <= idx) {
        throw new Error(`Expected > ${idx} anchors in ${sel}, found ${anchors.length}`);
      }
      const target = anchors[idx];
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = Math.max(0, Math.round(container.scrollTop + (targetRect.top - containerRect.top) + offset));
      const prevBehavior = container.style.scrollBehavior;
      container.style.scrollBehavior = 'auto';
      try {
        container.scrollTop = nextTop;
      } finally {
        container.style.scrollBehavior = prevBehavior;
      }
      container.dispatchEvent(new Event('scroll'));
      return {
        chosenAnchorId: (target.getAttribute('data-transcript-anchor-id') || '').trim(),
        scrollTop: Math.round(container.scrollTop),
      };
    },
    { sel: containerSelector, idx: anchorIndex, offset: extraOffsetPx },
  );
  // Wait for leading/trailing throttle (100ms) + rAF to settle cleanly.
  await pause(180);
  return result;
}

async function assertAnchoredScrollPreserved(page, containerSelector, recorded, label, minExpectedScrollHeight = 0) {
  let latest;
  await waitUntil(async () => {
    const m = await readScrollMetrics(page, containerSelector, recorded.topAnchorId);
    latest = m;
    if (!m) return false;
    if (minExpectedScrollHeight > 0 && m.scrollHeight < minExpectedScrollHeight) return false;
    if (m.targetAnchorOffset === null) return false;
    const anchorClose = Math.abs(m.targetAnchorOffset - recorded.topAnchorOffset) <= 12;
    const scrollClose = Math.abs(m.scrollTop - recorded.scrollTop) <= 12;
    return anchorClose && scrollClose && m.distanceFromBottom > 180;
  }, () => `${label}: anchored scroll did not preserve (expected anchor=${recorded.topAnchorId} offset=${recorded.topAnchorOffset} scrollTop=${recorded.scrollTop}, got ${JSON.stringify(latest)})`);

  await waitUntil(
    async () => page.locator('button.phone-jump-latest').isVisible(),
    `${label}: Jump-to-Latest button must remain visible when restored at non-bottom anchor`,
  );
  return latest;
}

async function assertFollowLatestAtBottom(page, containerSelector, expectedText, label) {
  if (expectedText) {
    await page.getByText(expectedText, { exact: false }).first().waitFor({ state: 'visible' });
  }
  let latest;
  await waitUntil(async () => {
    const m = await readScrollMetrics(page, containerSelector);
    latest = m;
    return Boolean(m && m.maxScrollTop > 200 && m.distanceFromBottom <= 60);
  }, () => `${label}: follow-latest transcript not scrolled to bottom (got ${JSON.stringify(latest)})`);

  await waitUntil(
    async () => (await page.locator('button.phone-jump-latest').count()) === 0,
    `${label}: Jump-to-Latest button must be hidden when at bottom`,
  );
  return latest;
}

// --- Surface & Navigation Helpers ---

async function ensureOrchHistoryVisible(page) {
  await page.locator('.orchestration-workspace[data-desktop-layout="true"]').waitFor({ state: 'visible' });
  const historySidebar = page.locator('#orchestration-history');
  if (!(await historySidebar.isVisible())) {
    const toggle = page.locator('button[aria-controls="orchestration-history"]:visible').first();
    await toggle.click();
    await historySidebar.waitFor({ state: 'visible' });
  }
}

async function ensureOrchConfigVisible(page) {
  await page.locator('.orchestration-workspace[data-desktop-layout="true"]').waitFor({ state: 'visible' });
  const configSidebar = page.locator('#orchestration-configuration');
  if (!(await configSidebar.isVisible())) {
    const toggle = page.locator('button[aria-controls="orchestration-configuration"]:visible').first();
    await toggle.click();
    await configSidebar.waitFor({ state: 'visible' });
  }
}

async function waitForTwoFrames(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => resolve());
        });
      }),
  );
}

async function waitForChatReady(page, sid, expectedDraft) {
  await waitUntil(
    async () =>
      (await page.locator(`[data-session-id="${sid}"] button[aria-current="page"]`).count()) > 0,
    `Chat session ${sid} did not become active`,
  );
  await waitUntil(async () => {
    const m = await readScrollMetrics(page, CHAT_SCROLL_SELECTOR);
    return Boolean(m && m.anchorCount >= 10 && m.scrollHeight > m.clientHeight + 200);
  }, `Chat session ${sid} messages did not finish rendering`);
  // Wait for connectWS -> session_opened ("Status: Ready"), which only occurs strictly
  // AFTER Promise.all([loadMessages, loadRuns]) and scrollHydrationTick have completed.
  await page.locator('.phone-status').getByText('Status: Ready', { exact: false }).waitFor({ state: 'visible' });
  await waitForTwoFrames(page);
  if (expectedDraft !== undefined) {
    const composer = page.locator('main form textarea');
    await waitUntil(
      async () => (await composer.inputValue()) === expectedDraft,
      `Chat session ${sid} draft mismatch (expected ${JSON.stringify(expectedDraft)})`,
    );
  }
}

async function waitForOrchRunReady(page, runId, expectedTitle, expectedDraft) {
  await waitUntil(
    async () => new URL(page.url()).pathname === `/orchestrate/runs/${runId}`,
    `Orchestration URL did not resolve to /orchestrate/runs/${runId} (got ${page.url()})`,
  );
  await waitUntil(async () => {
    const m = await readScrollMetrics(page, ORCH_SCROLL_SELECTOR);
    return Boolean(m && m.anchorCount >= 10 && m.scrollHeight > m.clientHeight + 200);
  }, `Orchestration run ${runId} timeline did not finish rendering`);
  await waitForTwoFrames(page);
  if (expectedTitle) {
    await page.locator('header').getByText(expectedTitle, { exact: true }).waitFor({ state: 'visible' });
  }
  if (expectedDraft !== undefined) {
    await ensureOrchConfigVisible(page);
    const composer = page.locator('#orchestration-configuration textarea, #orchestration-live-input').first();
    await waitUntil(
      async () => (await composer.inputValue()) === expectedDraft,
      `Orchestration run ${runId} draft mismatch (expected ${JSON.stringify(expectedDraft)})`,
    );
  }
}

async function selectChatSession(page, sid) {
  const rowBtn = page.locator(`[data-session-id="${sid}"] button`).first();
  await rowBtn.waitFor({ state: 'visible' });
  await rowBtn.click();
  await waitForChatReady(page, sid);
}

async function selectOrchRun(page, runId, title) {
  await ensureOrchHistoryVisible(page);
  const rowBtn = page.locator(`#orchestration-history [data-run-id="${runId}"] button`).first();
  await rowBtn.waitFor({ state: 'visible' });
  await rowBtn.click();
  await waitForOrchRunReady(page, runId, title);
}

async function fillChatDraft(page, text) {
  const composer = page.locator('main form textarea');
  await composer.waitFor({ state: 'visible' });
  await composer.fill(text);
  assert.equal(await composer.inputValue(), text);
}

async function fillOrchDraft(page, text) {
  await ensureOrchConfigVisible(page);
  const composer = page.locator('#orchestration-configuration textarea, #orchestration-live-input').first();
  await composer.waitFor({ state: 'visible' });
  await composer.fill(text);
  assert.equal(await composer.inputValue(), text);
}

async function openAndCloseSettings(page, fromSurface) {
  if (fromSurface === 'orchestration') {
    await ensureOrchHistoryVisible(page);
    await page.locator('#orchestration-history button', { hasText: 'Settings' }).click();
  } else {
    await page.locator('button', { hasText: 'Settings' }).first().click();
  }
  const dialog = page.locator('[role="dialog"][aria-label="Settings"]');
  await dialog.waitFor({ state: 'visible' });
  await assertNoHorizontalOverflow(page, `Settings modal on ${fromSurface}`);
  await dialog.locator('button[aria-label="Cancel"]').click();
  await dialog.waitFor({ state: 'hidden' });
}

async function assertZeroBackgroundWsOnOtherSurface(fixture, label) {
  await waitUntil(
    async () => fixture.openWsCount() === 0,
    `${label}: expected 0 open WS while on non-Chat/Orchestration surface, got ${JSON.stringify(fixture.openWsList())}`,
  );
}

async function assertZeroMutationsAndPromptFrames(fixture, label) {
  assert.deepEqual(
    fixture.forbiddenMutations,
    [],
    `${label}: unexpected HTTP mutations detected: ${JSON.stringify(fixture.forbiddenMutations)}`,
  );
  assert.deepEqual(
    fixture.promptWsFrames,
    [],
    `${label}: unexpected outbound WS prompt frames detected: ${JSON.stringify(fixture.promptWsFrames)}`,
  );
  assert.ok(
    fixture.getMaxConcurrentWs() <= 1,
    `${label}: expected maxConcurrentWs <= 1, got ${fixture.getMaxConcurrentWs()}`,
  );
}

async function readLocalStorageSnapshot(page) {
  return page.evaluate(() => {
    const entries = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k) entries[k] = localStorage.getItem(k);
    }
    return entries;
  });
}

async function readSessionStorageSnapshot(page) {
  return page.evaluate(() => {
    const entries = {};
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k) entries[k] = sessionStorage.getItem(k);
    }
    return entries;
  });
}

function listPrivateLocalKeys(snapshot) {
  return Object.keys(snapshot).filter(
    (k) =>
      k.startsWith(NAV_CONTINUITY_NAMESPACE) ||
      k.startsWith(CHAT_DRAFT_NAMESPACE) ||
      k.startsWith(ORCH_DRAFT_NAMESPACE) ||
      LEGACY_KEYS.includes(k),
  );
}

function listPrivateSessionKeys(snapshot) {
  return Object.keys(snapshot).filter((k) =>
    PRIVATE_SESSION_PREFIXES.some((prefix) => k.startsWith(prefix)),
  );
}

// ============================================================================
// Suite A: Full Desktop Suite at 1440x900
// ============================================================================
async function runFullDesktopSuite(browser, baseURL) {
  console.log('\n[Suite A] Running full PB-09 desktop navigation continuity suite at 1440x900...');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(25000);

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // Intentional 401/404 responses are tested explicitly for auth expiry and missing/deleted targets.
    if (/Failed to load resource: the server responded with a status of (401|404)\b/i.test(text)) return;
    consoleErrors.push(text);
  });

  const fixture = createFixtureBackend();
  await page.addInitScript(() => {
    if (!localStorage.getItem('codexBridge.language')) {
      localStorage.setItem('codexBridge.language', 'en');
    }
  });
  await page.route('**/api/**', (route) => fixture.handleApi(route));
  await page.routeWebSocket('**/ws/**', (ws) => fixture.handleWebSocket(ws));

  try {
    // ------------------------------------------------------------------------
    // 1. Two distinct targets per surface + Drafts + Meaningful Scroll Position
    // ------------------------------------------------------------------------
    console.log('  [1/6] Setting up two targets per surface with drafts and distinct scroll modes...');
    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a1');
    await assertNoHorizontalOverflow(page, '1440x900 Chat initial');

    // sess-a1: leave at bottom (follow-latest) + draft
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, '[sess-a1] Message #32', 'Chat sess-a1 initial');
    await fillChatDraft(page, 'Chat draft A1');

    // Switch to sess-a2: scroll to middle anchor (around message #12), verify Jump-to-Latest visible, type draft
    await selectChatSession(page, 'sess-a2');
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, '[sess-a2] Message #34', 'Chat sess-a2 before scroll');
    await scrollContainerToAnchorIndex(page, CHAT_SCROLL_SELECTOR, 11, 20);
    await waitUntil(() => page.locator('button.phone-jump-latest').isVisible(), 'Chat sess-a2 Jump-to-Latest should appear');
    const chatA2Scroll = await readScrollMetrics(page, CHAT_SCROLL_SELECTOR);
    assert.ok(chatA2Scroll.topAnchorId, 'Chat sess-a2 must capture a non-empty topAnchorId');
    assert.ok(
      chatA2Scroll.distanceFromBottom > 250,
      `Chat sess-a2 must be clearly above bottom, got ${JSON.stringify(chatA2Scroll)}`,
    );
    await fillChatDraft(page, 'Chat draft A2');

    // Navigate to Orchestration via real sidebar button
    await page.locator('button', { hasText: 'Orchestration' }).first().click();
    await page.locator('#orchestration-history [data-run-id="run-a1"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1440x900 Orchestration initial');

    // run-a1: follow-latest + draft
    await selectOrchRun(page, 'run-a1', 'Alpha Run One');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, '[run-a1] Turn 14', 'Orch run-a1 initial');
    await fillOrchDraft(page, 'Orch draft A1');

    // run-a2: scroll to middle timeline anchor, verify Jump-to-Latest visible, type draft
    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, '[run-a2] Turn 15', 'Orch run-a2 initial');
    await scrollContainerToAnchorIndex(page, ORCH_SCROLL_SELECTOR, 12, 22);
    await waitUntil(() => page.locator('button.phone-jump-latest').isVisible(), 'Orch run-a2 Jump-to-Latest should appear');
    const orchA2Scroll = await readScrollMetrics(page, ORCH_SCROLL_SELECTOR);
    assert.ok(orchA2Scroll.topAnchorId, 'Orch run-a2 must capture a non-empty topAnchorId');
    assert.ok(
      orchA2Scroll.distanceFromBottom > 250,
      `Orch run-a2 must be clearly above bottom, got ${JSON.stringify(orchA2Scroll)}`,
    );
    await fillOrchDraft(page, 'Orch draft A2');

    // ------------------------------------------------------------------------
    // 2. Bidirectional navigation across ALL workbench entries + new data + New Run
    // ------------------------------------------------------------------------
    console.log('  [2/6] Verifying bidirectional navigation across Chat/Settings/Work/Inbox/Assistant/Orchestration...');
    // Orchestration (run-a2) -> Chat (/)
    await page.locator('#orchestration-history button', { hasText: 'ProofBuddy' }).click();
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, 'Orch -> Chat sess-a2');

    // Chat (sess-a2) -> Settings open & close -> preserves sess-a2, draft, scroll
    await openAndCloseSettings(page, 'chat');
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, 'Chat Settings close sess-a2');

    // Chat (sess-a2) -> Work -> Inbox -> Assistant
    await page.locator('[data-testid="sidebar-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1440x900 Work');
    await assertZeroBackgroundWsOnOtherSurface(fixture, 'Chat -> Work');

    await page.locator('[data-testid="work-nav-inbox"]').click();
    await page.locator('[data-testid="inbox-nav-assistant"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1440x900 Inbox');
    await assertZeroBackgroundWsOnOtherSurface(fixture, 'Work -> Inbox');

    await page.locator('[data-testid="inbox-nav-assistant"]').click();
    await page.locator('[data-testid="assistant-surface-chat"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1440x900 Assistant');
    await assertZeroBackgroundWsOnOtherSurface(fixture, 'Inbox -> Assistant');

    // While away from Chat, append NEW messages to BOTH sess-a1 and sess-a2!
    fixture.appendChatMessage('sess-a1', 'CHAT_A1_NEW_TAIL_MARKER');
    fixture.appendChatMessage('sess-a2', 'CHAT_A2_NEW_TAIL_MARKER');

    // Assistant -> Chat (/)
    await page.locator('[data-testid="assistant-surface-chat"]').click();
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await page.getByText('CHAT_A2_NEW_TAIL_MARKER', { exact: false }).first().waitFor({ state: 'attached' });
    const afterGrowthChatA2 = await assertAnchoredScrollPreserved(
      page,
      CHAT_SCROLL_SELECTOR,
      chatA2Scroll,
      'Assistant -> Chat sess-a2 with appended message',
      chatA2Scroll.scrollHeight + 40,
    );
    assert.ok(
      afterGrowthChatA2.scrollHeight > chatA2Scroll.scrollHeight,
      'sess-a2 scrollHeight must grow after appending new message',
    );

    // Switch to sess-a1: draft recovered AND scrolled to bottom showing newly appended message!
    await selectChatSession(page, 'sess-a1');
    await waitForChatReady(page, 'sess-a1', 'Chat draft A1');
    await assertFollowLatestAtBottom(
      page,
      CHAT_SCROLL_SELECTOR,
      'CHAT_A1_NEW_TAIL_MARKER',
      'Chat sess-a1 follow-latest with appended message',
    );

    // Switch back to sess-a2: draft and middle anchor preserved!
    await selectChatSession(page, 'sess-a2');
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, 'Switch back to sess-a2');

    // Chat (sess-a2) -> Orchestration (/orchestrate -> /orchestrate/runs/run-a2)
    await page.locator('button', { hasText: 'Orchestration' }).first().click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, 'Chat -> Orchestration run-a2');

    // Open & close Settings while on Orchestration run-a2
    await openAndCloseSettings(page, 'orchestration');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, 'Orch Settings close run-a2');

    // Orchestration (run-a2) -> Work -> Inbox -> Assistant -> Chat -> Orchestration
    await page.locator('[data-testid="orchestration-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await assertZeroBackgroundWsOnOtherSurface(fixture, 'Orch -> Work');

    await page.locator('[data-testid="work-nav-inbox"]').click();
    await page.locator('[data-testid="inbox-nav-assistant"]').waitFor({ state: 'visible' });
    await assertZeroBackgroundWsOnOtherSurface(fixture, 'Orch -> Work -> Inbox');

    await page.locator('[data-testid="inbox-nav-assistant"]').click();
    await page.locator('[data-testid="assistant-surface-chat"]').waitFor({ state: 'visible' });
    await assertZeroBackgroundWsOnOtherSurface(fixture, 'Orch -> Work -> Inbox -> Assistant');

    // While away from Orchestration, append NEW events to BOTH run-a1 and run-a2!
    fixture.appendOrchestrationTurn('run-a1', 'ORCH_A1_NEW_TURN_MARKER');
    fixture.appendOrchestrationTurn('run-a2', 'ORCH_A2_NEW_TURN_MARKER');

    // Assistant -> Chat (/) -> verify sess-a2 still intact
    await page.locator('[data-testid="assistant-surface-chat"]').click();
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, 'Full loop Chat sess-a2');

    // Chat -> Orchestration (/orchestrate)
    await page.locator('button', { hasText: 'Orchestration' }).first().click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await page.getByText('ORCH_A2_NEW_TURN_MARKER', { exact: false }).first().waitFor({ state: 'attached' });
    const afterGrowthOrchA2 = await assertAnchoredScrollPreserved(
      page,
      ORCH_SCROLL_SELECTOR,
      orchA2Scroll,
      'Full loop -> Orchestration run-a2 with appended events',
      orchA2Scroll.scrollHeight + 40,
    );
    assert.ok(
      afterGrowthOrchA2.scrollHeight > orchA2Scroll.scrollHeight,
      'run-a2 scrollHeight must grow after appending new events',
    );

    // Switch to run-a1: draft recovered AND scrolled to bottom showing newly appended event!
    await selectOrchRun(page, 'run-a1', 'Alpha Run One');
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One', 'Orch draft A1');
    await assertFollowLatestAtBottom(
      page,
      ORCH_SCROLL_SELECTOR,
      'ORCH_A1_NEW_TURN_MARKER',
      'Orch run-a1 follow-latest with appended events',
    );

    // Switch back to run-a2: draft + middle anchor preserved!
    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, 'Switch back to run-a2');

    // Return to Chat (/) from Orchestration -> STILL restores sess-a2 + draft + scroll!
    await page.locator('#orchestration-history button', { hasText: 'ProofBuddy' }).click();
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, 'Orch -> Chat return check');

    // Explicit New Run continuity: New Run -> draft -> /work -> /orchestrate -> reload /orchestrate
    await page.locator('button', { hasText: 'Orchestration' }).first().click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await page.locator('#orchestration-history button', { hasText: 'New Run' }).click();
    await waitUntil(async () => new URL(page.url()).pathname === '/orchestrate', 'New Run must navigate to /orchestrate');
    await fillOrchDraft(page, 'Fresh new run draft');

    await page.locator('[data-testid="orchestration-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="work-surface-orchestration"]').click();
    await page.locator('#orchestration-history [data-run-id="run-a2"]').waitFor({ state: 'visible' });
    await pause(250);
    assert.equal(new URL(page.url()).pathname, '/orchestrate', 'Returning to /orchestrate must preserve explicit New Run');
    await waitUntil(
      async () => (await page.locator('#orchestration-configuration textarea').inputValue()) === 'Fresh new run draft',
      'Returning from Work must preserve explicit New Run draft',
    );

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#orchestration-history [data-run-id="run-a2"]').waitFor({ state: 'visible' });
    await pause(250);
    assert.equal(new URL(page.url()).pathname, '/orchestrate', 'Reloading /orchestrate must preserve explicit New Run');
    await waitUntil(
      async () => (await page.locator('#orchestration-configuration textarea').inputValue()) === 'Fresh new run draft',
      'Reloading /orchestrate must preserve explicit New Run draft',
    );

    // Re-select run-a1 then run-a2 so recentRunIds = ['run-a2', 'run-a1'] for checks 3-6
    await selectOrchRun(page, 'run-a1', 'Alpha Run One');
    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, 'Re-selected run-a2 anchor');

    await assertZeroMutationsAndPromptFrames(fixture, 'After Checks 1-2');

    // ------------------------------------------------------------------------
    // 3. Explicit Deep-Link Priority (?sid= & /orchestrate/runs/:id) & Safe Unresolved Handling
    // ------------------------------------------------------------------------
    console.log('  [3/6] Verifying explicit deep-link priority and safe unresolved handling (404 + foreign)...');
    // Chat: remembered sess-a2, explicit /?sid=sess-a1 wins!
    await page.goto(`${baseURL}/?sid=sess-a1`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a1', 'Chat draft A1');

    // Restore sess-a2 as remembered (with recentSessionIds = ['sess-a2', 'sess-a1'])
    await selectChatSession(page, 'sess-a2');
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, 'Restored sess-a2 before deep-link tests');

    for (const badSid of ['sess-missing', 'sess-foreign']) {
      const wsBefore = fixture.wsConnections.length;
      await page.goto(`${baseURL}/?sid=${badSid}`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('[data-testid="chat-deeplink-unresolved"]');
      await card.waitFor({ state: 'visible' });
      assert.equal(await card.getAttribute('data-requested-sid'), badSid);
      assert.equal(await page.locator('main form textarea').isDisabled(), true, `Composer must be disabled for ${badSid}`);
      const openedForBad = fixture.wsConnections.slice(wsBefore).filter((c) => c.sid === badSid);
      assert.equal(openedForBad.length, 0, `Zero WS must open for unresolved ${badSid}`);
      assert.equal(fixture.openWsCount(), 0, `Zero open WS while viewing unresolved ${badSid}`);

      await page.locator('[data-testid="chat-deeplink-clear-btn"]').click();
      await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
      await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, `Clear unresolved ${badSid} -> sess-a2`);
    }

    // Orchestration: remembered run-a2, explicit /orchestrate/runs/run-a1 wins!
    await page.goto(`${baseURL}/orchestrate/runs/run-a1`, { waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One', 'Orch draft A1');

    // Restore run-a2 as remembered (recentRunIds = ['run-a2', 'run-a1'])
    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, 'Restored run-a2 before deep-link tests');

    for (const badRunId of ['run-missing', 'run-foreign']) {
      const wsBefore = fixture.wsConnections.length;
      await page.goto(`${baseURL}/orchestrate/runs/${badRunId}`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('[data-testid="orchestration-deeplink-unresolved"]');
      await card.waitFor({ state: 'visible' });
      assert.equal(await card.getAttribute('data-requested-run-id'), badRunId);
      assert.equal(
        await page.locator('#orchestration-configuration textarea:visible, #orchestration-live-input:visible').count(),
        0,
        `Composer must be blocked while ${badRunId} is unresolved`,
      );
      const openedForBad = fixture.wsConnections.slice(wsBefore).filter((c) => c.runId === badRunId);
      assert.equal(openedForBad.length, 0, `Zero WS must open for unresolved ${badRunId}`);
      assert.equal(fixture.openWsCount(), 0, `Zero open WS while viewing unresolved ${badRunId}`);

      await page.locator('[data-testid="orchestration-deeplink-clear-btn"]').click();
      await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
      await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, `Clear unresolved ${badRunId} -> run-a2`);
    }

    await assertZeroMutationsAndPromptFrames(fixture, 'After Check 3');

    // ------------------------------------------------------------------------
    // 4. Owner-Scoped Hydration Verification & Stale Target Pruning
    // ------------------------------------------------------------------------
    console.log('  [4/6] Verifying gated hydration and stale deleted-target pruning + fallback...');
    // Gate GET /api/orchestrations/run-a2 during /work -> /orchestrate
    await page.locator('[data-testid="orchestration-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });

    const wsBeforeGated = fixture.wsConnections.length;
    const runGate = fixture.gateRunDetail('run-a2');
    await page.locator('[data-testid="work-surface-orchestration"]').click();
    await runGate.waitUntilHit();
    await pause(120);

    // BEFORE releasing gate: URL must STILL be /orchestrate, draft/UI NOT applied, zero WS opened!
    assert.equal(
      new URL(page.url()).pathname,
      '/orchestrate',
      'URL must NOT prematurely flip to /orchestrate/runs/run-a2 before hydration verifies ownership',
    );
    assert.equal(
      await page.locator('#orchestration-configuration textarea:visible, #orchestration-live-input:visible').count(),
      0,
      'run-a2 draft composer must NOT be exposed before hydration succeeds',
    );
    assert.equal(
      fixture.wsConnections.slice(wsBeforeGated).length,
      0,
      'Zero WS connections may open before remembered run hydration verifies ownership',
    );

    runGate.release();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, 'Post-gate run-a2 hydration');

    // Stale deleted Orchestration target pruning: delete run-a2 while away -> /orchestrate falls back to run-a1
    await page.locator('[data-testid="orchestration-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    fixture.deleteRun('run-a2');

    await page.locator('[data-testid="work-surface-orchestration"]').click();
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One', 'Orch draft A1');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, 'ORCH_A1_NEW_TURN_MARKER', 'Pruned run-a2 fallback -> run-a1');
    const storageAfterOrchPrune = await readLocalStorageSnapshot(page);
    const orchRecordAfterPrune = JSON.parse(storageAfterOrchPrune[`${NAV_CONTINUITY_NAMESPACE}user-a:orchestration`] || '{}');
    assert.equal(orchRecordAfterPrune.runId, 'run-a1');
    assert.ok(!orchRecordAfterPrune.recentRunIds?.includes('run-a2'), 'Pruned run-a2 must be removed from recentRunIds');
    const scrollAfterOrchPrune = JSON.parse(storageAfterOrchPrune[`${NAV_CONTINUITY_NAMESPACE}user-a:scroll`] || '{}');
    assert.equal(scrollAfterOrchPrune['orch:run:run-a2'], undefined, 'Pruned run-a2 scroll snapshot must be removed');

    // Restore run-a2 and re-anchor it for Check 5
    fixture.restoreRun('run-a2');
    await page.locator('[data-testid="orchestration-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="work-surface-orchestration"]').click();
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One');
    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, 'ORCH_A2_NEW_TURN_MARKER', 'Restored run-a2 before re-anchor');
    await scrollContainerToAnchorIndex(page, ORCH_SCROLL_SELECTOR, 12, 22);
    await waitUntil(() => page.locator('button.phone-jump-latest').isVisible(), 'Restored run-a2 Jump-to-Latest should appear');
    const orchA2ScrollRestored = await readScrollMetrics(page, ORCH_SCROLL_SELECTOR);

    // Stale deleted Chat target pruning: delete sess-a2 while away -> / falls back to sess-a1
    await page.locator('[data-testid="orchestration-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    fixture.deleteSession('sess-a2');

    await page.locator('[data-testid="work-surface-chat"]').click();
    await waitForChatReady(page, 'sess-a1', 'Chat draft A1');
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, 'CHAT_A1_NEW_TAIL_MARKER', 'Pruned sess-a2 fallback -> sess-a1');
    const storageAfterChatPrune = await readLocalStorageSnapshot(page);
    const chatRecordAfterPrune = JSON.parse(storageAfterChatPrune[`${NAV_CONTINUITY_NAMESPACE}user-a:chat`] || '{}');
    assert.equal(chatRecordAfterPrune.sessionId, 'sess-a1');
    assert.ok(!chatRecordAfterPrune.recentSessionIds?.includes('sess-a2'), 'Pruned sess-a2 must be removed from recentSessionIds');
    const scrollAfterChatPrune = JSON.parse(storageAfterChatPrune[`${NAV_CONTINUITY_NAMESPACE}user-a:scroll`] || '{}');
    assert.equal(scrollAfterChatPrune['chat:session:sess-a2'], undefined, 'Pruned sess-a2 scroll snapshot must be removed');

    // Restore sess-a2 and re-anchor it for Check 5
    fixture.restoreSession('sess-a2');
    await page.locator('[data-testid="sidebar-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="work-surface-chat"]').click();
    await waitForChatReady(page, 'sess-a1');
    await selectChatSession(page, 'sess-a2');
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, 'CHAT_A2_NEW_TAIL_MARKER', 'Restored sess-a2 before re-anchor');
    await scrollContainerToAnchorIndex(page, CHAT_SCROLL_SELECTOR, 11, 20);
    await waitUntil(() => page.locator('button.phone-jump-latest').isVisible(), 'Restored sess-a2 Jump-to-Latest should appear');
    const chatA2ScrollRestored = await readScrollMetrics(page, CHAT_SCROLL_SELECTOR);

    await assertZeroMutationsAndPromptFrames(fixture, 'After Check 4');

    // ------------------------------------------------------------------------
    // 5. Reload & Browser Back (page.reload(), page.goBack())
    // ------------------------------------------------------------------------
    console.log('  [5/6] Verifying reload and browser Back/Forward (including no-trap check)...');
    // Reload / -> restores sess-a2, draft, scroll
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2ScrollRestored, 'Reload / -> sess-a2');

    // Reload /orchestrate/runs/run-a2 -> restores run-a2, draft, scroll
    await page.goto(`${baseURL}/orchestrate/runs/run-a2`, { waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2ScrollRestored, 'Goto /orchestrate/runs/run-a2');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2ScrollRestored, 'Reload /orchestrate/runs/run-a2');

    // Navigate & reload /orchestrate -> resolves to run-a2, draft, scroll
    await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2ScrollRestored, 'Goto /orchestrate -> run-a2');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2ScrollRestored, 'Reload /orchestrate -> run-a2');

    // Browser Back no-trap test: Chat (sess-a2) -> Work (/work) -> Orchestration (/orchestrate -> replaced to /orchestrate/runs/run-a2)
    // -> goBack() MUST return to /work (NOT loop back!) -> goBack() returns to / restoring sess-a2 + draft + scroll!
    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2ScrollRestored, 'Back-test start on /');

    await page.locator('[data-testid="sidebar-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work');

    await page.locator('[data-testid="work-surface-orchestration"]').click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2ScrollRestored, 'Back-test arrived at run-a2');

    await page.goBack();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await pause(300);
    assert.equal(
      new URL(page.url()).pathname,
      '/work',
      'First goBack() from replaced /orchestrate/runs/run-a2 must stay cleanly on /work without redirect trap',
    );

    await page.goBack();
    await waitForChatReady(page, 'sess-a2', 'Chat draft A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2ScrollRestored, 'Second goBack() -> / sess-a2');

    // Browser Back between two runs: /orchestrate/runs/run-a1 -> select run-a2 -> goBack() -> restores run-a1 + draft + scroll!
    await page.goto(`${baseURL}/orchestrate/runs/run-a1`, { waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One', 'Orch draft A1');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, 'ORCH_A1_NEW_TURN_MARKER', 'Run-to-run back start run-a1');

    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2ScrollRestored, 'Run-to-run selected run-a2');

    await page.goBack();
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One', 'Orch draft A1');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, 'ORCH_A1_NEW_TURN_MARKER', 'Run-to-run goBack -> run-a1');

    await page.goForward();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Orch draft A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2ScrollRestored, 'Run-to-run goForward -> run-a2');

    await assertZeroMutationsAndPromptFrames(fixture, 'After Check 5');

    // ------------------------------------------------------------------------
    // 6. Account Isolation, Non-Retention, Initial 401, Logout 401 & Authenticated 401 Unmount Non-Resurrection
    // ------------------------------------------------------------------------
    console.log('  [6/6] Verifying non-retaining account switch, logout/401 purge, and authenticated 401 unmount non-resurrection...');
    // Seed user-a sessionStorage pending entries before switching accounts to confirm sessionStorage purge too.
    await page.evaluate(() => {
      sessionStorage.setItem('codexBridge.nativeInputPending.v3:user-a', '[]');
      sessionStorage.setItem('codexBridge.projectTaskRunPending.v1:user-a', '[]');
      sessionStorage.setItem('codexBridge.projectScheduleCreatePending.v1:user-a', '[]');
      sessionStorage.setItem('codexBridge.projectScheduleRunNowPending.v1:user-a', '[]');
      sessionStorage.setItem('codexBridge.projectKnowledgeCandidatePending.v1:user-a', '[]');
    });

    // Switch /api/me to user-b WITHOUT clicking logout -> MUST purge ALL user-a storage immediately!
    fixture.setCurrentUserId('user-b');
    const reqIndexBeforeUserB = fixture.httpRequests.length;
    const wsIndexBeforeUserB = fixture.wsConnections.length;

    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-b1', '');
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, '[sess-b1] Message #30', 'User B initial Chat sess-b1');

    const localAfterSwitchToB = await readLocalStorageSnapshot(page);
    const leakedUserALocal = Object.keys(localAfterSwitchToB).filter(
      (k) =>
        k.startsWith(`${NAV_CONTINUITY_NAMESPACE}user-a:`) ||
        k.startsWith(`${CHAT_DRAFT_NAMESPACE}user-a:`) ||
        k.startsWith(`${ORCH_DRAFT_NAMESPACE}user-a:`),
    );
    assert.deepEqual(
      leakedUserALocal,
      [],
      `Switching to user-b must immediately purge ALL user-a localStorage keys: ${JSON.stringify(leakedUserALocal)}`,
    );
    const sessionAfterSwitchToB = await readSessionStorageSnapshot(page);
    assert.deepEqual(
      listPrivateSessionKeys(sessionAfterSwitchToB),
      [],
      `Switching to user-b must purge user-a sessionStorage pending keys: ${JSON.stringify(sessionAfterSwitchToB)}`,
    );

    // Populate user-b's own draft and anchored scroll on sess-b1
    await scrollContainerToAnchorIndex(page, CHAT_SCROLL_SELECTOR, 9, 16);
    const chatB1Scroll = await readScrollMetrics(page, CHAT_SCROLL_SELECTOR);
    await fillChatDraft(page, 'Chat draft B1');

    // Navigate to /orchestrate as user-b: MUST NOT fetch user-a's run-a2 or see user-a's draft!
    await page.locator('button', { hasText: 'Orchestration' }).first().click();
    await page.locator('#orchestration-history [data-run-id="run-b1"]').waitFor({ state: 'visible' });
    await pause(250);
    assert.equal(
      new URL(page.url()).pathname,
      '/orchestrate',
      'User B landing on /orchestrate must NOT inherit user-a remembered run-a2',
    );
    assert.equal(
      await page.locator('#orchestration-configuration textarea').inputValue(),
      '',
      'User B must NOT see user-a orchestration draft',
    );

    // Assert zero cross-account fetches or WS connections for user-a's targets while signed in as user-b!
    const userBRequests = fixture.httpRequests.slice(reqIndexBeforeUserB);
    const leakedRequests = userBRequests.filter((r) => /sess-a1|sess-a2|run-a1|run-a2/.test(r.pathname));
    assert.deepEqual(leakedRequests, [], `User B leaked HTTP requests to user-a targets: ${JSON.stringify(leakedRequests)}`);
    const userBWs = fixture.wsConnections.slice(wsIndexBeforeUserB);
    const leakedWs = userBWs.filter((c) => /sess-a1|sess-a2|run-a1|run-a2/.test(`${c.sid} ${c.runId}`));
    assert.deepEqual(leakedWs, [], `User B leaked WS connections to user-a targets: ${JSON.stringify(leakedWs)}`);

    // Establish user-b's own orchestration continuity + draft + scroll on run-b1
    await selectOrchRun(page, 'run-b1', 'Beta Run One');
    await scrollContainerToAnchorIndex(page, ORCH_SCROLL_SELECTOR, 8, 16);
    const orchB1Scroll = await readScrollMetrics(page, ORCH_SCROLL_SELECTOR);
    await fillOrchDraft(page, 'Orch draft B1');

    // Same-account reload as user-b preserves user-b's own run-b1 + draft + scroll AND Chat draft/scroll
    await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-b1', 'Beta Run One', 'Orch draft B1');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchB1Scroll, 'User B reload /orchestrate -> run-b1');
    await page.locator('#orchestration-history button', { hasText: 'ProofBuddy' }).click();
    await waitForChatReady(page, 'sess-b1', 'Chat draft B1');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatB1Scroll, 'User B Chat preserved across same-account nav');

    // Switch back to user-a WITHOUT logout -> purges ALL user-b data (and user-a's pre-switch data was already purged!)
    fixture.setCurrentUserId('user-a');
    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a1', '');
    const localAfterSwitchToA = await readLocalStorageSnapshot(page);
    const leakedUserBLocal = Object.keys(localAfterSwitchToA).filter(
      (k) =>
        k.startsWith(`${NAV_CONTINUITY_NAMESPACE}user-b:`) ||
        k.startsWith(`${CHAT_DRAFT_NAMESPACE}user-b:`) ||
        k.startsWith(`${ORCH_DRAFT_NAMESPACE}user-b:`),
    );
    assert.deepEqual(
      leakedUserBLocal,
      [],
      `Switching back to user-a must purge ALL user-b localStorage keys: ${JSON.stringify(leakedUserBLocal)}`,
    );
    assert.equal(localAfterSwitchToA['codexBridge.language'], 'en', 'account switch must preserve language preference');

    // Explicit Logout from Chat as user-a (with stray foreign keys + pending scroll throttle timer)
    await selectChatSession(page, 'sess-a2');
    await waitForChatReady(page, 'sess-a2', '');
    await fillChatDraft(page, 'Pre-logout chat draft A2');
    await page.evaluate(() => {
      localStorage.setItem('codexBridge.chatDraft.v1:user-other:session:s1', 'foreign chat draft');
      localStorage.setItem('codexBridge.orchestrationDraft.v1:user-other:run:r1', 'foreign orch draft');
      localStorage.setItem('codexBridge.navContinuity.v1:user-other:chat', '{"version":1,"mode":"session","sessionId":"s1"}');
      sessionStorage.setItem('codexBridge.nativeInputPending.v3:user-other', '[]');
    });
    // Trigger a fresh scroll save right before logout to test pending throttle timer cancellation too!
    await scrollContainerToAnchorIndex(page, CHAT_SCROLL_SELECTOR, 10, 12);
    await page.locator('button', { hasText: 'Settings' }).first().click();
    const chatSettingsDialog = page.locator('[role="dialog"][aria-label="Settings"]');
    await chatSettingsDialog.waitFor({ state: 'visible' });
    await chatSettingsDialog.locator('button', { hasText: 'Logout' }).click();
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });
    await pause(300);

    const storageAfterChatLogout = await readLocalStorageSnapshot(page);
    assert.deepEqual(
      listPrivateLocalKeys(storageAfterChatLogout),
      [],
      `Explicit logout from Chat must purge ALL accounts' continuity/scroll/draft/legacy keys (no unmount resurrection!): ${JSON.stringify(listPrivateLocalKeys(storageAfterChatLogout))}`,
    );
    assert.deepEqual(
      listPrivateSessionKeys(await readSessionStorageSnapshot(page)),
      [],
      'Explicit logout from Chat must purge ALL accounts sessionStorage pending keys',
    );
    assert.equal(storageAfterChatLogout['codexBridge.language'], 'en', 'Chat logout must preserve language preference');

    // Explicit Logout from Orchestration when POST /api/logout returns 401 (already expired on Hub)
    fixture.setCurrentUserId('user-a');
    await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await fillOrchDraft(page, 'Orch logout 401 test draft');
    await scrollContainerToAnchorIndex(page, ORCH_SCROLL_SELECTOR, 12, 20);
    await page.evaluate(() => {
      localStorage.setItem('codexBridge.orchestrationDraft.v1:user-other:run:r1', 'foreign orch draft');
      sessionStorage.setItem('codexBridge.projectTaskRunPending.v1:user-a', '[]');
    });
    const preOrchLogoutStorage = await readLocalStorageSnapshot(page);
    assert.ok(preOrchLogoutStorage[`${NAV_CONTINUITY_NAMESPACE}user-a:orchestration`]);
    assert.ok(preOrchLogoutStorage[`${NAV_CONTINUITY_NAMESPACE}user-a:scroll`]);

    fixture.setLogoutStatus(401);
    await page.locator('#orchestration-history button', { hasText: 'Settings' }).click();
    const orchSettingsDialog = page.locator('[role="dialog"][aria-label="Settings"]');
    await orchSettingsDialog.waitFor({ state: 'visible' });
    await orchSettingsDialog.locator('button', { hasText: 'Logout' }).click();
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });
    fixture.setLogoutStatus(200);
    await pause(300);

    assert.equal(new URL(page.url()).pathname, '/', '401 logout from Orchestration must reset private route to /');
    const storageAfterOrchLogout = await readLocalStorageSnapshot(page);
    assert.deepEqual(
      listPrivateLocalKeys(storageAfterOrchLogout),
      [],
      `401 logout from Orchestration must purge ALL continuity/scroll/draft/legacy keys (no unmount resurrection!): ${JSON.stringify(listPrivateLocalKeys(storageAfterOrchLogout))}`,
    );
    assert.deepEqual(
      listPrivateSessionKeys(await readSessionStorageSnapshot(page)),
      [],
      '401 logout from Orchestration must purge ALL sessionStorage pending keys',
    );
    assert.equal(storageAfterOrchLogout['codexBridge.language'], 'en', 'Orch logout must preserve language preference');

    // Initial /api/me -> 401 preserves requested URL while purging prior-account storage
    await page.evaluate(() => {
      localStorage.setItem('codexBridge.chatDraft.v1:user-a:session:sess-a2', 'stale draft before 401');
      localStorage.setItem('codexBridge.orchestrationDraft.v1:user-b:run:run-b1', 'stale orch draft before 401');
      localStorage.setItem('codexBridge.navContinuity.v1:user-a:chat', '{"version":1,"mode":"session","sessionId":"sess-a2"}');
      localStorage.setItem('codexBridge.navContinuity.v1:legacyOwner', 'user-a');
      localStorage.setItem('codexBridge.selectedAgentId', 'agent-a');
      sessionStorage.setItem('codexBridge.projectScheduleCreatePending.v1:user-a', '[]');
    });
    fixture.setCurrentUserId(null);
    await page.goto(`${baseURL}/?sid=sess-a2`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });
    assert.equal(page.url(), `${baseURL}/?sid=sess-a2`, 'initial 401 must preserve requested deep-link URL');
    const storageAfterInitial401 = await readLocalStorageSnapshot(page);
    assert.deepEqual(
      listPrivateLocalKeys(storageAfterInitial401),
      [],
      `initial 401 must purge ALL private localStorage keys: ${JSON.stringify(listPrivateLocalKeys(storageAfterInitial401))}`,
    );
    assert.deepEqual(
      listPrivateSessionKeys(await readSessionStorageSnapshot(page)),
      [],
      'initial 401 must purge ALL private sessionStorage keys',
    );

    // Authenticated 401 & delayed unmount non-resurrection on Chat Workspace:
    // Login succeeds -> follow-up GET /api/me is gated until Workspace mounts, writes draft & scrolls ->
    // follow-up GET /api/me returns 401 -> Workspace unmounts WITHOUT resurrecting scroll snapshot!
    const chatAuth401Gate = fixture.gateNextMe(true);
    await page.locator('#username').fill('alice');
    await page.locator('#password').fill('fixture-password');
    await page.locator('form button[type="submit"]').click();
    await chatAuth401Gate.waitUntilHit();
    await waitForChatReady(page, 'sess-a2');
    await fillChatDraft(page, 'Chat draft before auth 401');
    await scrollContainerToAnchorIndex(page, CHAT_SCROLL_SELECTOR, 10, 18);
    // Trigger an additional un-throttled scroll right before releasing 401 so a pending throttle timer exists!
    await page.evaluate((sel) => {
      const container = document.querySelector(sel);
      if (container) {
        container.scrollTop += 25;
        container.dispatchEvent(new Event('scroll'));
      }
    }, CHAT_SCROLL_SELECTOR);
    chatAuth401Gate.release();
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });
    await pause(300);

    assert.equal(page.url(), `${baseURL}/`, 'authenticated 401 on Chat must clear private route to /');
    const storageAfterChatAuth401 = await readLocalStorageSnapshot(page);
    assert.deepEqual(
      listPrivateLocalKeys(storageAfterChatAuth401),
      [],
      `authenticated 401 on Chat must leave ZERO private keys after unmount & timer window: ${JSON.stringify(listPrivateLocalKeys(storageAfterChatAuth401))}`,
    );

    // Authenticated 401 & delayed unmount non-resurrection on OrchestrationWorkspace:
    fixture.setCurrentUserId(null);
    await page.goto(`${baseURL}/orchestrate/runs/run-a2`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });
    const orchAuth401Gate = fixture.gateNextMe(true);
    await page.locator('#username').fill('alice');
    await page.locator('#password').fill('fixture-password');
    await page.locator('form button[type="submit"]').click();
    await orchAuth401Gate.waitUntilHit();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two');
    await fillOrchDraft(page, 'Orch draft before auth 401');
    await scrollContainerToAnchorIndex(page, ORCH_SCROLL_SELECTOR, 10, 18);
    await page.evaluate((sel) => {
      const container = document.querySelector(sel);
      if (container) {
        container.scrollTop += 25;
        container.dispatchEvent(new Event('scroll'));
      }
    }, ORCH_SCROLL_SELECTOR);
    orchAuth401Gate.release();
    await page.locator('input[type="password"]').waitFor({ state: 'visible' });
    await pause(300);

    assert.equal(page.url(), `${baseURL}/`, 'authenticated 401 on Orchestration must clear private route to /');
    const storageAfterOrchAuth401 = await readLocalStorageSnapshot(page);
    assert.deepEqual(
      listPrivateLocalKeys(storageAfterOrchAuth401),
      [],
      `authenticated 401 on Orchestration must leave ZERO private keys after unmount & timer window: ${JSON.stringify(listPrivateLocalKeys(storageAfterOrchAuth401))}`,
    );

    await assertZeroMutationsAndPromptFrames(fixture, 'End of Suite A (1440x900)');
    assert.deepEqual(pageErrors, [], `1440x900 pageerrors detected: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(consoleErrors, [], `1440x900 unexpected console errors detected: ${JSON.stringify(consoleErrors)}`);
    console.log('  [Suite A] 1440x900 PASS (all 6 validation groups, zero pageerrors, zero console errors, zero mutations, maxConcurrentWs=' + fixture.getMaxConcurrentWs() + ')');
  } finally {
    await context.close();
  }
}

// ============================================================================
// Suite B: Compact Desktop Pass at 1024x768
// ============================================================================
async function runCompactDesktopSuite(browser, baseURL) {
  console.log('\n[Suite B] Running PB-09 compact desktop pass at 1024x768...');
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await context.newPage();
  page.setDefaultTimeout(25000);

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // Intentional 401/404 responses are tested explicitly for auth expiry and missing/deleted targets.
    if (/Failed to load resource: the server responded with a status of (401|404)\b/i.test(text)) return;
    consoleErrors.push(text);
  });

  const fixture = createFixtureBackend();
  await page.addInitScript(() => {
    if (!localStorage.getItem('codexBridge.language')) {
      localStorage.setItem('codexBridge.language', 'en');
    }
  });
  await page.route('**/api/**', (route) => fixture.handleApi(route));
  await page.routeWebSocket('**/ws/**', (ws) => fixture.handleWebSocket(ws));

  try {
    // 1. Two targets per surface + drafts + scroll modes at 1024x768
    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a1');
    await assertNoHorizontalOverflow(page, '1024x768 Chat initial');
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, '[sess-a1] Message #32', '1024x768 Chat sess-a1');
    await fillChatDraft(page, 'Compact Chat A1');

    await selectChatSession(page, 'sess-a2');
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, '[sess-a2] Message #34', '1024x768 Chat sess-a2 before scroll');
    await scrollContainerToAnchorIndex(page, CHAT_SCROLL_SELECTOR, 11, 18);
    await waitUntil(() => page.locator('button.phone-jump-latest').isVisible(), '1024x768 Chat sess-a2 Jump-to-Latest should appear');
    const chatA2Scroll = await readScrollMetrics(page, CHAT_SCROLL_SELECTOR);
    assert.ok(chatA2Scroll.topAnchorId && chatA2Scroll.distanceFromBottom > 250);
    await fillChatDraft(page, 'Compact Chat A2');

    // Settings open & close on Chat at 1024x768
    await openAndCloseSettings(page, 'chat');
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, '1024x768 Chat Settings close');

    // Chat -> Orchestration -> two runs
    await page.locator('button', { hasText: 'Orchestration' }).first().click();
    await ensureOrchHistoryVisible(page);
    await page.locator('#orchestration-history [data-run-id="run-a1"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1024x768 Orchestration initial');

    await selectOrchRun(page, 'run-a1', 'Alpha Run One');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, '[run-a1] Turn 14', '1024x768 Orch run-a1');
    await fillOrchDraft(page, 'Compact Orch A1');

    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, '[run-a2] Turn 15', '1024x768 Orch run-a2 before scroll');
    await scrollContainerToAnchorIndex(page, ORCH_SCROLL_SELECTOR, 12, 20);
    await waitUntil(() => page.locator('button.phone-jump-latest').isVisible(), '1024x768 Orch run-a2 Jump-to-Latest should appear');
    const orchA2Scroll = await readScrollMetrics(page, ORCH_SCROLL_SELECTOR);
    assert.ok(orchA2Scroll.topAnchorId && orchA2Scroll.distanceFromBottom > 250);
    await fillOrchDraft(page, 'Compact Orch A2');
    await assertNoHorizontalOverflow(page, '1024x768 Orchestration run-a2');

    // Settings open & close on Orchestration at 1024x768
    await openAndCloseSettings(page, 'orchestration');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Compact Orch A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, '1024x768 Orch Settings close');

    // Bidirectional navigation across Work, Inbox, Assistant with new messages & events appended while away
    await ensureOrchHistoryVisible(page);
    await page.locator('[data-testid="orchestration-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1024x768 Work');
    await assertZeroBackgroundWsOnOtherSurface(fixture, '1024x768 Work');

    await page.locator('[data-testid="work-nav-inbox"]').click();
    await page.locator('[data-testid="inbox-nav-assistant"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1024x768 Inbox');
    await assertZeroBackgroundWsOnOtherSurface(fixture, '1024x768 Inbox');

    await page.locator('[data-testid="inbox-nav-assistant"]').click();
    await page.locator('[data-testid="assistant-surface-chat"]').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, '1024x768 Assistant');
    await assertZeroBackgroundWsOnOtherSurface(fixture, '1024x768 Assistant');

    fixture.appendChatMessage('sess-a1', 'COMPACT_CHAT_A1_NEW');
    fixture.appendChatMessage('sess-a2', 'COMPACT_CHAT_A2_NEW');
    fixture.appendOrchestrationTurn('run-a1', 'COMPACT_ORCH_A1_NEW');
    fixture.appendOrchestrationTurn('run-a2', 'COMPACT_ORCH_A2_NEW');

    // Assistant -> Chat (/) -> check anchored sess-a2 + follow-latest sess-a1 + back to sess-a2
    await page.locator('[data-testid="assistant-surface-chat"]').click();
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');
    await assertNoHorizontalOverflow(page, '1024x768 Chat returned');
    await assertAnchoredScrollPreserved(
      page,
      CHAT_SCROLL_SELECTOR,
      chatA2Scroll,
      '1024x768 Assistant -> Chat sess-a2',
      chatA2Scroll.scrollHeight + 40,
    );

    await selectChatSession(page, 'sess-a1');
    await waitForChatReady(page, 'sess-a1', 'Compact Chat A1');
    await assertFollowLatestAtBottom(page, CHAT_SCROLL_SELECTOR, 'COMPACT_CHAT_A1_NEW', '1024x768 Chat sess-a1 follow-latest');

    await selectChatSession(page, 'sess-a2');
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, '1024x768 Chat back to sess-a2');

    // Chat -> Orchestration -> check anchored run-a2 + follow-latest run-a1 + back to run-a2
    await page.locator('button', { hasText: 'Orchestration' }).first().click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Compact Orch A2');
    await assertNoHorizontalOverflow(page, '1024x768 Orch returned');
    await assertAnchoredScrollPreserved(
      page,
      ORCH_SCROLL_SELECTOR,
      orchA2Scroll,
      '1024x768 Chat -> Orch run-a2',
      orchA2Scroll.scrollHeight + 40,
    );

    await selectOrchRun(page, 'run-a1', 'Alpha Run One');
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One', 'Compact Orch A1');
    await assertFollowLatestAtBottom(page, ORCH_SCROLL_SELECTOR, 'COMPACT_ORCH_A1_NEW', '1024x768 Orch run-a1 follow-latest');

    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Compact Orch A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, '1024x768 Orch back to run-a2');

    // Explicit deep-link priority at 1024x768 (Chat & Orchestration)
    await page.goto(`${baseURL}/?sid=sess-a1`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a1', 'Compact Chat A1');
    await selectChatSession(page, 'sess-a2');
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');

    await page.goto(`${baseURL}/?sid=sess-missing`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="chat-deeplink-unresolved"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="chat-deeplink-clear-btn"]').click();
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, '1024x768 clear unresolved Chat');

    await page.goto(`${baseURL}/orchestrate/runs/run-a1`, { waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a1', 'Alpha Run One', 'Compact Orch A1');
    await selectOrchRun(page, 'run-a2', 'Alpha Run Two');
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Compact Orch A2');

    await page.goto(`${baseURL}/orchestrate/runs/run-missing`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="orchestration-deeplink-unresolved"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="orchestration-deeplink-clear-btn"]').click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Compact Orch A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, '1024x768 clear unresolved Orch');

    // Reload & Browser Back no-trap at 1024x768
    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, '1024x768 reload /');

    await page.locator('[data-testid="sidebar-work-btn"]').click();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="work-surface-orchestration"]').click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Compact Orch A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, '1024x768 Work -> Orch run-a2');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two', 'Compact Orch A2');
    await assertAnchoredScrollPreserved(page, ORCH_SCROLL_SELECTOR, orchA2Scroll, '1024x768 reload Orch run-a2');

    await page.goBack();
    await page.locator('[data-testid="work-workspace"]').waitFor({ state: 'visible' });
    await pause(300);
    assert.equal(new URL(page.url()).pathname, '/work', '1024x768 goBack() must land on /work without trap');

    await page.goBack();
    await waitForChatReady(page, 'sess-a2', 'Compact Chat A2');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, chatA2Scroll, '1024x768 second goBack() -> / sess-a2');

    await assertZeroMutationsAndPromptFrames(fixture, 'End of Suite B (1024x768)');
    assert.deepEqual(pageErrors, [], `1024x768 pageerrors detected: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(consoleErrors, [], `1024x768 unexpected console errors detected: ${JSON.stringify(consoleErrors)}`);
    console.log('  [Suite B] 1024x768 PASS (zero overflow, zero pageerrors, zero console errors, zero mutations, maxConcurrentWs=' + fixture.getMaxConcurrentWs() + ')');
  } finally {
    await context.close();
  }
}

async function runRecoveryRegression(browser, baseURL, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const fixture = createFixtureBackend();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.addInitScript(() => localStorage.setItem('codexBridge.language', 'en'));
  await page.route('**/api/**', (route) => fixture.handleApi(route));
  await page.routeWebSocket('**/ws/**', (socket) => fixture.handleWebSocket(socket));

  const work = page.getByTestId('work-workspace');
  const login = async (username) => {
    await page.locator('#username').fill(username);
    await page.locator('#password').fill('fixture-password');
    await page.locator('form button[type="submit"]').click();
  };
  const logout = async (settingsButton) => {
    await settingsButton.click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Logout' }).click();
    await page.locator('#password').waitFor();
    assert.equal(page.url(), `${baseURL}/`, 'logout must clear private route state');
  };

  try {
    await page.goto(`${baseURL}/?sid=sess-a2`);
    await waitForChatReady(page, 'sess-a2');
    await fillChatDraft(page, 'Restored only after Chat history');
    await scrollContainerToAnchorIndex(page, CHAT_SCROLL_SELECTOR, 7, 14);
    const before = await readScrollMetrics(page, CHAT_SCROLL_SELECTOR);
    await page.getByTestId('sidebar-work-btn').click();
    await work.waitFor();
    const listStarted = createGate();
    const releaseList = createGate();
    await page.route('**/api/sessions', async (route) => {
      listStarted.release();
      await releaseList.promise;
      await route.fallback();
    }, { times: 1 });
    const socketCount = fixture.wsConnections.length;
    await page.getByTestId('work-surface-chat').click();
    await listStarted.promise;
    await page.getByTestId('sidebar-work-btn').click();
    await work.waitFor();
    const completedListRead = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/sessions');
    releaseList.release();
    await completedListRead;
    await waitForTwoFrames(page);
    assert.equal(new URL(page.url()).pathname, '/work', 'a departed Chat must not change the current route');
    assert.equal(fixture.wsConnections.length, socketCount, 'a departed Chat must not connect a socket');
    const historyStarted = createGate();
    const releaseHistory = createGate();
    await page.route('**/api/sessions/sess-a2/messages', async (route) => {
      historyStarted.release();
      await releaseHistory.promise;
      await route.fallback();
    }, { times: 1 });
    await page.getByTestId('work-surface-chat').click();
    await historyStarted.promise;
    const composer = page.locator('main form textarea');
    assert.equal(await composer.isDisabled(), true);
    assert.equal(await composer.inputValue(), '');
    releaseHistory.release();
    await waitForChatReady(page, 'sess-a2', 'Restored only after Chat history');
    await assertAnchoredScrollPreserved(page, CHAT_SCROLL_SELECTOR, before, 'leaving during refresh preserves the saved chat');

    // A legacy Hub may omit the remembered session from both supported reads.
    await page.getByTestId('sidebar-work-btn').click();
    await work.waitFor();
    fixture.deleteSession('sess-a2');
    await page.route('**/api/sessions/sess-a2', (route) => route.fulfill({ status: 405 }));
    await page.getByTestId('work-surface-chat').click();
    await waitForChatReady(page, 'sess-a1');
    assert.equal(page.url(), `${baseURL}/`, 'legacy lookup must retain normal Chat navigation');
    await page.unroute('**/api/sessions/sess-a2');
    fixture.restoreSession('sess-a2');

    await page.goto(`${baseURL}/orchestrate/runs/run-a2`);
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two');
    await page.getByTestId('orchestration-work-btn').click();
    await work.waitFor();
    await page.route('**/api/orchestrations/run-a2', (route) => route.fulfill({ status: 503, json: { message: 'Unavailable' } }), { times: 1 });
    await page.getByTestId('work-surface-orchestration').click();
    const unresolved = page.getByTestId('orchestration-deeplink-unresolved');
    await unresolved.waitFor();
    assert.equal(await unresolved.getAttribute('data-requested-run-id'), 'run-a2');
    assert.equal(await page.locator('#orchestration-configuration textarea:visible').count(), 0);
    await page.getByTestId('orchestration-deeplink-retry-btn').click();
    await waitForOrchRunReady(page, 'run-a2', 'Alpha Run Two');

    await logout(page.locator('#orchestration-history button', { hasText: 'Settings' }));
    await login('bob');
    await waitForChatReady(page, 'sess-b1');
    assert.ok(!fixture.httpRequests.some((request) => request.userId === 'user-b' && request.pathname.startsWith('/api/orchestrations/run-a2')));

    await page.goto(`${baseURL}/?sid=sess-b1`);
    await waitForChatReady(page, 'sess-b1');
    await logout(page.locator('button', { hasText: 'Settings' }).first());
    await login('alice');
    await waitForChatReady(page, 'sess-a1');
    assert.ok(!fixture.httpRequests.some((request) => request.userId === 'user-a' && request.pathname.startsWith('/api/sessions/sess-b1')));
    await assertZeroMutationsAndPromptFrames(fixture, `Recovery regressions at ${viewport.width}x${viewport.height}`);
    assert.deepEqual(pageErrors, []);
    console.log(`  [Recovery] ${viewport.width}x${viewport.height} PASS (late reads, legacy Hub, retry and logout routes)`);
  } finally {
    await context.close();
  }
}

async function main() {
  let tempDir = '';
  let server;
  let browser;
  try {
    let staticDir = process.env.TEST_STATIC_DIR;
    if (!staticDir) {
      tempDir = await mkdtemp(path.join(os.tmpdir(), 'pb09-nav-continuity-'));
      const distDir = path.join(tempDir, 'dist');
      console.log(`Building isolated frontend bundle into ${distDir} ...`);
      await buildIsolatedFrontendBundle(distDir);
      staticDir = distDir;
    }

    server = await startStaticSpaServer(staticDir);
    const executablePath = resolveExecutablePath();
    browser = await chromium.launch({
      headless: true,
      executablePath,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    await runRecoveryRegression(browser, server.url, { width: 1440, height: 900 });
    await runRecoveryRegression(browser, server.url, { width: 1024, height: 768 });
    await runFullDesktopSuite(browser, server.url);
    await runCompactDesktopSuite(browser, server.url);

    console.log(
      '\ndesktop-navigation-continuity-browser-check passed: 1440x900 full suite + 1024x768 compact desktop pass (bidirectional Chat/Settings/Work/Inbox/Assistant/Orchestration continuity, two targets + drafts + anchored vs follow-latest scroll under growth, explicit New Run, deep-link priority & safe unresolved 404/foreign recovery, gated owner-scoped hydration & stale target pruning, reload & no-trap Browser Back, account-switch & explicit logout isolation, zero mutations/prompt frames/background WS/overflow/pageerrors)',
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.stop().catch(() => {});
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('desktop-navigation-continuity-browser-check FAILED:', err);
  process.exit(1);
});
