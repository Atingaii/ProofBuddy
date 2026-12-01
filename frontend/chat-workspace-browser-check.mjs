import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// Deterministic browser fixture verification for 1:1 Chat Turn Usage & Explicit Antigravity Runtime.
// Every HTTP API and WebSocket frame is intercepted locally; zero real model calls or production data.
const baseURL = process.env.CHAT_WORKSPACE_TEST_URL || 'http://127.0.0.1:41792';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'fixture test requires a local origin');
const screenshotDir = process.env.CHAT_WORKSPACE_SCREENSHOT_DIR || '';
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

const waitUntil = async (predicate, message = 'fixture did not converge', timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const createGate = () => {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
});

const pageErrors = [];
const consoleWarnings = [];
let page;

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    const text = msg.text();
    const isExpectedHttpFixtureNoise =
      msg.type() === 'error' &&
      /^Failed to load resource: the server responded with a status of (404|409)\b/.test(text);
    if (
      (!isExpectedHttpFixtureNoise && msg.type() === 'error') ||
      /width\(0\)|height\(0\)|width\(-1\)|height\(-1\)|ResponsiveContainer/i.test(text)
    ) {
      consoleWarnings.push(`[${msg.type()}] ${text}`);
    }
  });

  // Deterministic clipboard capture + dark-mode/en language baseline.
  await page.addInitScript(() => {
    localStorage.setItem('codexBridge.language', 'en');
    localStorage.setItem('codexBridge.theme', 'dark');
    window.__copiedTexts = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedTexts.push(String(text));
        },
      },
    });
  });

  const fullAgyCap = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const makeAgent = (id, name, overrides = {}) => ({
    id,
    name,
    machineId: `machine-${id}`,
    hostname: `host-${id}`,
    online: true,
    lastSeenAt: 1700000900,
    workingDirs: ['/tmp/fixture-workspace'],
    capabilities: {
      runner: 'codex-app-server',
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
      chat: { antigravity: fullAgyCap },
    },
    ...overrides,
  });

  let agents = [
    makeAgent('agent-capable', 'Capable Workstation'),
    makeAgent('agent-discovery-only', 'Discovery Only Box', {
      capabilities: {
        runner: 'codex-app-server',
        runtimeDiscovery: { version: 1, detected: ['antigravity'] },
      },
    }),
    makeAgent('agent-bad-approval', 'Auto-Execute Box', {
      capabilities: {
        chat: { antigravity: { available: true, browserApproval: true, approvalMode: 'auto-execute' } },
      },
    }),
    makeAgent('agent-no-browser-approval', 'No Approval Box', {
      capabilities: {
        chat: { antigravity: { available: true, browserApproval: false, approvalMode: 'review-required' } },
      },
    }),
    makeAgent('agent-unavailable-flag', 'Disabled Flag Box', {
      capabilities: {
        chat: { antigravity: { available: false, browserApproval: true, approvalMode: 'review-required' } },
      },
    }),
    makeAgent('agent-offline', 'Offline Box', {
      online: false,
      capabilities: { chat: { antigravity: fullAgyCap } },
    }),
  ];

  const baseTurnsPage1 = [
    {
      runId: 'run-unavailable-canceled',
      promptId: 'p-6',
      status: 'canceled',
      createdAt: 1700000600,
      finishedAt: 1700000605,
      model: null,
      source: null,
      usageState: 'unavailable',
      tokens: {
        inputTokens: null,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        totalTokens: null,
      },
    },
    {
      runId: 'run-partial-output-zero',
      promptId: 'p-5',
      status: 'succeeded',
      createdAt: 1700000500,
      finishedAt: 1700000504,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'partial',
      tokens: {
        inputTokens: null,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: 0,
        reasoningTokens: null,
        totalTokens: null,
      },
    },
    {
      runId: 'run-partial-missing-cache',
      promptId: 'p-4',
      status: 'succeeded',
      createdAt: 1700000400,
      finishedAt: 1700000410,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'partial',
      tokens: {
        inputTokens: 100,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: 10,
        reasoningTokens: null,
        totalTokens: null,
      },
    },
    {
      runId: 'run-antigravity-recovery-partial',
      promptId: 'p-3',
      status: 'succeeded',
      createdAt: 1700000300,
      finishedAt: 1700000320,
      model: 'gemini-3-pro',
      source: 'antigravity-acp-turn',
      usageState: 'partial',
      tokens: {
        inputTokens: 11311,
        inputUncachedTokens: 2342,
        cacheReadTokens: 8969,
        cacheWriteTokens: 0,
        outputTokens: 46,
        reasoningTokens: 35,
        totalTokens: 11357,
      },
    },
    {
      runId: 'run-measured-zero',
      promptId: 'p-2',
      status: 'succeeded',
      createdAt: 1700000200,
      finishedAt: 1700000202,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'complete',
      tokens: {
        inputTokens: 0,
        inputUncachedTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      },
    },
    {
      runId: 'run-codex-complete',
      promptId: 'p-1',
      status: 'succeeded',
      createdAt: 1700000100,
      finishedAt: 1700000108,
      model: 'gpt-5.4',
      source: 'codex-app-server-turn',
      usageState: 'complete',
      tokens: {
        inputTokens: 100,
        inputUncachedTokens: 20,
        cacheReadTokens: 80,
        cacheWriteTokens: 5,
        outputTokens: 10,
        reasoningTokens: 2,
        totalTokens: 115,
      },
    },
  ];

  let sessUsagePage1 = {
    turns: structuredClone(baseTurnsPage1),
    summary: {
      turnCount: 6,
      unknownTurnCount: 1,
      partialTurnCount: 3,
      knownTokens: {
        inputTokens: 11511,
        inputUncachedTokens: 2362,
        cacheReadTokens: 9049,
        cacheWriteTokens: 5,
        outputTokens: 66,
        reasoningTokens: 37,
        totalTokens: 11472,
      },
    },
    nextCursor: 'cursor-page-2',
  };

  const sessUsagePage2 = {
    turns: [
      {
        runId: 'run-page2-complete',
        promptId: 'p-0',
        status: 'succeeded',
        createdAt: 1700000050,
        finishedAt: 1700000055,
        model: 'gpt-5.4',
        source: 'codex-app-server-turn',
        usageState: 'complete',
        tokens: {
          inputTokens: 400,
          inputUncachedTokens: 150,
          cacheReadTokens: 250,
          cacheWriteTokens: 0,
          outputTokens: 100,
          reasoningTokens: 25,
          totalTokens: 500,
        },
      },
    ],
    summary: {
      turnCount: 1,
      unknownTurnCount: 0,
      partialTurnCount: 0,
      knownTokens: {
        inputTokens: 400,
        inputUncachedTokens: 150,
        cacheReadTokens: 250,
        cacheWriteTokens: 0,
        outputTokens: 100,
        reasoningTokens: 25,
        totalTokens: 500,
      },
    },
    nextCursor: '',
  };

  const allUnknownPage = {
    turns: [structuredClone(baseTurnsPage1[0])],
    summary: {
      turnCount: 1,
      unknownTurnCount: 1,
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
  };

  let sessions = [
    {
      id: 'sess-usage',
      agentId: 'agent-capable',
      title: 'Token Usage Proof Session',
      remoteThreadId: 'thread-usage-001',
      createdAt: 1700000700,
      updatedAt: 1700000700,
    },
    {
      id: 'sess-agy',
      agentId: 'agent-capable',
      title: 'Native Antigravity Session',
      remoteThreadId: 'agy-thread-777',
      runtime: 'antigravity',
      createdAt: 1700000650,
      updatedAt: 1700000650,
    },
    {
      id: 'sess-legacy-404',
      agentId: 'agent-capable',
      title: 'Legacy Hub 404 Session',
      remoteThreadId: 'thread-legacy-404',
      createdAt: 1700000600,
      updatedAt: 1700000600,
    },
    {
      id: 'sess-all-unknown',
      agentId: 'agent-capable',
      title: 'All Unknown Usage Session',
      remoteThreadId: 'thread-unknown',
      createdAt: 1700000550,
      updatedAt: 1700000550,
    },
  ];

  const messagesBySession = {
    'sess-usage': [
      { id: 'm-1', sessionId: 'sess-usage', role: 'user', content: 'Verify lemma 1 in Lean.', createdAt: 1700000100 },
      { id: 'm-2', sessionId: 'sess-usage', role: 'assistant', content: 'Lemma 1 verified cleanly.', createdAt: 1700000108 },
    ],
    'sess-agy': [
      { id: 'm-agy-1', sessionId: 'sess-agy', role: 'user', content: 'Inspect proof obligations in ACP.', createdAt: 1700000640 },
      { id: 'm-agy-2', sessionId: 'sess-agy', role: 'assistant', content: 'Antigravity history remains readable even when downgraded.', createdAt: 1700000650 },
    ],
    'sess-legacy-404': [
      { id: 'm-leg-1', sessionId: 'sess-legacy-404', role: 'user', content: 'Old hub chat turn.', createdAt: 1700000600 },
    ],
    'sess-all-unknown': [
      { id: 'm-unk-1', sessionId: 'sess-all-unknown', role: 'user', content: 'Legacy turn without provenance.', createdAt: 1700000550 },
    ],
  };

  let activeRunsBySession = {};
  let failCreateAntigravity409 = false;
  let delaySessionsListMs = 0;
  let agentsGate = null;
  let agentsGateHits = 0;
  let sessionsGate = null;
  let sessionsGateHits = 0;
  const messagesGateQueueBySid = new Map();
  const runsGateQueueBySid = new Map();
  const messagesRequests = [];
  const runsRequests = [];
  const sentPrompts = [];
  let wsEmitRuntimeUnavailableFor = new Set();
  const createdSessionBodies = [];
  const statsRequests = [];
  const wsConnections = [];
  const socketsBySid = new Map();
  let createdSeq = 0;
  let authenticated = true;

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    if (path === '/api/me') {
      if (!authenticated) return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
      return route.fulfill({
        json: {
          user: { id: 'user-fixture-a', username: 'verifier', isAdmin: true, createdAt: 1, features: [] },
        },
      });
    }
    if (path === '/api/logout') {
      authenticated = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === '/api/agents') {
      if (agentsGate) {
        const held = agentsGate;
        agentsGate = null;
        agentsGateHits += 1;
        await held.promise;
      }
      return route.fulfill({ json: { agents } });
    }
    if (path === '/api/sessions' && method === 'GET') {
      if (sessionsGate) {
        const held = sessionsGate;
        sessionsGate = null;
        sessionsGateHits += 1;
        await held.promise;
      }
      if (delaySessionsListMs > 0) {
        await new Promise((r) => setTimeout(r, delaySessionsListMs));
      }
      return route.fulfill({ json: { sessions } });
    }
    if (path === '/api/sessions' && method === 'POST') {
      const body = req.postDataJSON();
      createdSessionBodies.push(body);
      if (body.runtime === 'antigravity' && failCreateAntigravity409) {
        return route.fulfill({
          status: 409,
          json: {
            code: 'CHAT_RUNTIME_UNAVAILABLE',
            message: 'antigravity runtime is not available on this endpoint',
          },
        });
      }
      const id = `sess-created-${++createdSeq}`;
      const session = {
        id,
        agentId: body.agentId,
        title: body.title || 'New chat',
        ...(body.runtime ? { runtime: body.runtime } : {}),
        createdAt: 1700001000 + createdSeq,
        updatedAt: 1700001000 + createdSeq,
      };
      sessions = [session, ...sessions];
      messagesBySession[id] = [];
      return route.fulfill({ status: 201, json: { session } });
    }
    if (path.endsWith('/messages')) {
      const sid = path.split('/')[3];
      messagesRequests.push({ sid, ts: Date.now() });
      const queue = messagesGateQueueBySid.get(sid);
      const entry = queue?.length ? queue.shift() : null;
      if (entry) {
        entry.onHit?.();
        if (entry.gate) await entry.gate.promise;
        return route.fulfill({ json: { messages: entry.messages ?? (messagesBySession[sid] || []) } });
      }
      return route.fulfill({ json: { messages: messagesBySession[sid] || [] } });
    }
    if (path.endsWith('/runs')) {
      const sid = path.split('/')[3];
      runsRequests.push({ sid, ts: Date.now() });
      const queue = runsGateQueueBySid.get(sid);
      const entry = queue?.length ? queue.shift() : null;
      if (entry) {
        entry.onHit?.();
        if (entry.gate) await entry.gate.promise;
        return route.fulfill({ json: { runs: entry.runs ?? (activeRunsBySession[sid] || []) } });
      }
      return route.fulfill({ json: { runs: activeRunsBySession[sid] || [] } });
    }
    if (path.endsWith('/stats') && path.startsWith('/api/sessions/')) {
      const sid = path.split('/')[3];
      const cursor = url.searchParams.get('cursor') || '';
      statsRequests.push({ sid, cursor, limit: url.searchParams.get('limit') });
      if (sid === 'sess-legacy-404') {
        // Go default http.NotFound plain-text response (status 404, no JSON code).
        return route.fulfill({ status: 404, contentType: 'text/plain', body: '404 page not found\n' });
      }
      if (sid === 'sess-all-unknown') {
        return route.fulfill({ json: allUnknownPage });
      }
      if (sid === 'sess-usage' || sid === 'sess-agy') {
        if (cursor === 'cursor-page-2') {
          return route.fulfill({ json: sessUsagePage2 });
        }
        return route.fulfill({ json: sessUsagePage1 });
      }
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
    if (path === '/api/orchestrations') {
      return route.fulfill({ json: { runs: [] } });
    }
    if (path.endsWith('/presets')) {
      return route.fulfill({ json: { presets: [] } });
    }
    if (path === '/api/orchestrations/cost-zero-unknown') {
      return route.fulfill({
        json: {
          run: {
            id: 'cost-zero-unknown',
            title: 'Zero Unknown Cost Fixture',
            agentId: 'agent-capable',
            mode: 'collaboration',
            workerPair: 'codex-codex',
            status: 'completed',
            prompt: 'fixture',
            createdAt: 1,
            updatedAt: 1,
          },
        },
      });
    }
    if (path === '/api/orchestrations/cost-zero-unknown/stats') {
      return route.fulfill({
        json: {
          stats: {
            runId: 'cost-zero-unknown',
            runtimeSeconds: 12,
            startedAt: 1,
            finishedAt: 13,
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
            cacheTokens: 0,
            callCount: 2,
            costKnown: false,
            estimatedCostUsd: 0,
            byCLI: [
              { cli: 'codex', inputTokens: 100, outputTokens: 50, totalTokens: 150, cacheTokens: 0, callCount: 2, costKnown: false, estimatedCostUsd: 0 },
            ],
            byWorker: [
              { workerId: 'codex-a', cli: 'codex', inputTokens: 60, outputTokens: 20, totalTokens: 80, cacheTokens: 0, callCount: 1, costKnown: false, estimatedCostUsd: 0 },
              { workerId: 'codex-b', cli: 'codex', inputTokens: 40, outputTokens: 30, totalTokens: 70, cacheTokens: 0, callCount: 1, costKnown: false, estimatedCostUsd: 0.4 },
            ],
            rounds: [
              {
                round: 1,
                cli: 'codex',
                workerId: 'codex-a',
                model: 'gpt-5.4-unpriced',
                inputTokens: 60,
                outputTokens: 20,
                cacheTokens: 0,
                totalTokens: 80,
                callCount: 1,
                costKnown: false,
                estimatedCostUsd: 0,
              },
              {
                round: 2,
                cli: 'codex',
                workerId: 'codex-b',
                model: 'gpt-5.4-partial',
                inputTokens: 40,
                outputTokens: 30,
                cacheTokens: 0,
                totalTokens: 70,
                callCount: 1,
                costKnown: false,
                estimatedCostUsd: 0.4,
              },
            ],
            tasks: [],
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.routeWebSocket('**/ws/**', (ws) => {
    const url = new URL(ws.url());
    const sid = url.searchParams.get('sid') || '';
    const conn = { path: url.pathname, sid, closed: false };
    wsConnections.push(conn);
    ws.onClose(() => {
      conn.closed = true;
    });
    if (sid) socketsBySid.set(sid, ws);

    if (url.pathname === '/ws/chat' && sid) {
      setTimeout(() => {
        if (conn.closed) return;
        if (wsEmitRuntimeUnavailableFor.has(sid)) {
          ws.send(
            JSON.stringify({
              type: 'error',
              sid,
              payload: {
                code: 'CHAT_RUNTIME_UNAVAILABLE',
                message: 'antigravity runtime is not available on this endpoint',
              },
            }),
          );
        } else {
          const session = sessions.find((item) => item.id === sid);
          ws.send(
            JSON.stringify({
              type: 'session_opened',
              sid,
              payload: {
                sid,
                runner: session?.runtime === 'antigravity' ? 'acp' : 'codex-app-server',
                remoteThreadId: session?.remoteThreadId || `remote-${sid}`,
              },
            }),
          );
        }
      }, 20);
    }

    ws.onMessage((raw) => {
      try {
        const frame = JSON.parse(raw);
        if (frame.type === 'heartbeat') {
          ws.send(JSON.stringify({ type: 'heartbeat', sid, payload: { ts: Date.now() } }));
        } else if (frame.type === 'prompt') {
          sentPrompts.push({
            sid,
            promptId: frame.payload?.promptId || 'p-live',
            content: frame.payload?.content || '',
          });
          ws.send(
            JSON.stringify({
              type: 'status',
              sid,
              payload: { status: 'running', runId: 'run-live-1', promptId: frame.payload?.promptId || 'p-live' },
            }),
          );
        }
      } catch {
        // ignore malformed
      }
    });
  });

  const fitsViewport = async (label) => {
    const dims = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.ok(
      dims.scrollWidth <= dims.innerWidth + 1,
      `horizontal overflow at ${label}: ${JSON.stringify(dims)}`,
    );
  };

  const snap = async (name) => {
    if (screenshotDir) {
      await page.screenshot({ path: `${screenshotDir}/${name}.png`, fullPage: false });
    }
  };

  // =========================================================================
  // 1. DESKTOP (1440x900) — Feature 1: Turn Usage Capsule, KPI, Charts, Table, Pagination, Export
  // =========================================================================
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('chat-usage-toggle').waitFor({ state: 'visible' });
  await waitUntil(async () => (await page.getByTestId('chat-usage-toggle').innerText()).includes('≥ 11.5K'), 'header capsule should display ≥ 11.5K');
  assert.equal(await page.getByTestId('chat-usage-toggle').getAttribute('aria-expanded'), 'false');
  await page.getByTestId('sidebar-work-btn').waitFor({ state: 'visible' });
  await page.getByTestId('sidebar-inbox-btn').waitFor({ state: 'visible' });
  await page.getByTestId('workspace-work-btn').waitFor({ state: 'visible' });
  await page.getByTestId('workspace-inbox-btn').waitFor({ state: 'visible' });
  await fitsViewport('desktop-1440-closed');
  const headerClosed1440 = await page.locator('main > header').evaluate((hdr) => {
    const r = hdr.getBoundingClientRect();
    const leftW = hdr.children[0]?.getBoundingClientRect().width || 0;
    const rightRight = hdr.children[1]?.getBoundingClientRect().right || 0;
    return { hdrWidth: r.width, hdrRight: r.right, hdrScrollWidth: hdr.scrollWidth, leftW, rightRight };
  });
  assert.ok(
    headerClosed1440.leftW >= 80 &&
      headerClosed1440.rightRight <= headerClosed1440.hdrRight + 1 &&
      headerClosed1440.hdrScrollWidth <= headerClosed1440.hdrWidth + 1,
    `desktop 1440px closed header clipped with Work+Inbox buttons: ${JSON.stringify(headerClosed1440)}`,
  );

  // Open docked Turn Usage Inspector
  await page.getByTestId('chat-usage-toggle').click();
  await page.getByTestId('chat-usage-panel').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-usage-toggle').getAttribute('aria-expanded'), 'true');
  await fitsViewport('desktop-1440-open');
  const headerOpenMetrics = await page.locator('main > header').evaluate((hdr) => {
    const r = hdr.getBoundingClientRect();
    const leftW = hdr.children[0]?.getBoundingClientRect().width || 0;
    const rightRight = hdr.children[1]?.getBoundingClientRect().right || 0;
    return { hdrWidth: r.width, hdrRight: r.right, hdrScrollWidth: hdr.scrollWidth, leftW, rightRight };
  });
  assert.ok(
    headerOpenMetrics.leftW >= 80,
    `desktop 1440px header title area crushed when usage drawer open: ${JSON.stringify(headerOpenMetrics)}`,
  );
  assert.ok(
    headerOpenMetrics.rightRight <= headerOpenMetrics.hdrRight + 1 &&
      headerOpenMetrics.hdrScrollWidth <= headerOpenMetrics.hdrWidth + 1,
    `desktop 1440px header actions clipped when usage drawer open: ${JSON.stringify(headerOpenMetrics)}`,
  );

  // Verify page-scoped KPI + lower-bound banner + partial-session note + NO fake cost/context fields
  const panelText = await page.getByTestId('chat-usage-panel').innerText();
  assert.match(panelText, /Page 1 · 6 finished turns/);
  assert.ok(await page.getByTestId('chat-usage-partial-scope-note').isVisible());
  assert.ok(await page.getByTestId('chat-usage-lower-bound-banner').isVisible());
  assert.match(await page.getByTestId('chat-usage-kpi-total').innerText(), /≥ 11,472/);
  assert.match(await page.getByTestId('chat-usage-kpi-input').innerText(), /≥ 2,362/);
  assert.match(await page.getByTestId('chat-usage-kpi-input').innerText(), /Total input:\s*≥ 11,511/);
  assert.match(await page.getByTestId('chat-usage-kpi-output').innerText(), /≥ 66/);
  assert.match(await page.getByTestId('chat-usage-kpi-output').innerText(), /incl\. reasoning:\s*≥ 37/);
  assert.doesNotMatch(panelText, /\$0\.00|context window|%/i, 'panel must never fabricate cost or context percentage');

  // Verify Bar Breakdown chart renders SVG, visible X-axis ticks (not clipped), measured zero bar, and hatched unavailable bar
  await page.getByTestId('chat-usage-bar-chart').waitFor({ state: 'visible' });
  const chartBox = await page.getByTestId('chat-usage-bar-chart').locator('svg').first().boundingBox();
  assert.ok(chartBox && chartBox.width >= 200 && chartBox.height >= 150, `chart SVG box invalid: ${JSON.stringify(chartBox)}`);
  const xAxisCheck = await page.getByTestId('chat-usage-bar-chart').evaluate((wrap) => {
    const wrapRect = wrap.getBoundingClientRect();
    const ticks = [...wrap.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick-value')].map((el) => ({
      text: el.textContent,
      bottom: el.getBoundingClientRect().bottom,
    }));
    return { wrapBottom: wrapRect.bottom, wrapHeight: wrapRect.height, ticks };
  });
  assert.ok(xAxisCheck.ticks.length >= 6, `expected >= 6 X-axis ticks: ${JSON.stringify(xAxisCheck)}`);
  for (const tick of xAxisCheck.ticks) {
    assert.ok(
      tick.bottom <= xAxisCheck.wrapBottom + 2,
      `X-axis tick ${tick.text} clipped below chart wrapper: ${JSON.stringify(xAxisCheck)}`,
    );
  }
  await page.getByTestId('chat-usage-zero-bar').waitFor({ state: 'visible' });
  await page.getByTestId('chat-usage-unavailable-bar').waitFor({ state: 'visible' });
  assert.equal(
    await page.getByTestId('chat-usage-unavailable-bar').getAttribute('fill'),
    'url(#chat-usage-unavailable-hatch)',
  );

  // Capture desktop 1440x900 dark theme screenshot showing Turn Usage Inspector + Sidebar Antigravity entry & badge
  await snap('desktop-1440-usage-and-antigravity');

  // Switch to Bar Total mode -> verify partial bar + zero bar + unavailable bar
  await page.getByTestId('chat-usage-series-total').click();
  assert.equal(await page.getByTestId('chat-usage-series-total').getAttribute('aria-pressed'), 'true');
  assert.ok((await page.getByTestId('chat-usage-partial-bar').count()) >= 2, 'partial turns should render dashed partial bars');
  await page.getByTestId('chat-usage-zero-bar').waitFor({ state: 'visible' });
  await page.getByTestId('chat-usage-unavailable-bar').waitFor({ state: 'visible' });

  // Switch to Line mode (Total & Breakdown) -> verify SVG lines with disconnected nulls
  await page.getByTestId('chat-usage-mode-line').click();
  await page.getByTestId('chat-usage-line-chart').waitFor({ state: 'visible' });
  assert.ok((await page.getByTestId('chat-usage-line-chart').locator('.recharts-line-curve').count()) >= 1);
  await page.getByTestId('chat-usage-series-breakdown').click();
  assert.ok((await page.getByTestId('chat-usage-line-chart').locator('.recharts-line-curve').count()) >= 4);
  // Switch back to Bar Breakdown
  await page.getByTestId('chat-usage-mode-bar').click();

  // Verify Desktop Table rows (exact values, reasoning included inside output, unavailable shows '—' not '0')
  const table = page.getByTestId('chat-usage-table');
  const unavailableRowText = await table.locator('tr[data-run-id="run-unavailable-canceled"]').innerText();
  assert.match(unavailableRowText, /Canceled/);
  assert.match(unavailableRowText, /Unreported/);
  assert.doesNotMatch(unavailableRowText, /\b0\b/, 'unavailable row must show —, never 0');

  const partialCacheRowText = await table.locator('tr[data-run-id="run-partial-missing-cache"]').innerText();
  assert.match(partialCacheRowText, /Total input 100/);
  assert.match(partialCacheRowText, /Partial/);

  const agyRowText = await table.locator('tr[data-run-id="run-antigravity-recovery-partial"]').innerText();
  assert.match(agyRowText, /Antigravity ACP/);
  assert.match(agyRowText, /2,342/);
  assert.match(agyRowText, /8,969/);
  assert.match(agyRowText, /incl\. reasoning 35/);
  assert.match(agyRowText, /11,357/);

  const codexRowText = await table.locator('tr[data-run-id="run-codex-complete"]').innerText();
  assert.match(codexRowText, /Codex app-server/);
  assert.match(codexRowText, /incl\. reasoning 2/);
  assert.match(codexRowText, /115/);

  // Copy CSV & Copy JSON (verify null/empty preservation & page scope metadata)
  await page.getByTestId('chat-usage-copy-csv').click();
  await waitUntil(async () => (await page.evaluate(() => window.__copiedTexts.length)) === 1, 'CSV copy not recorded');
  const csvOut = await page.evaluate(() => window.__copiedTexts[0]);
  const csvLines = csvOut.split('\n');
  assert.equal(csvLines.length, 7);
  assert.match(csvLines[1], /^1,partial-session-page,run-unavailable-canceled,.*,unavailable,,,,,,,$/);
  assert.match(csvLines[5], /run-measured-zero,.*,complete,0,0,0,0,0,0,0$/);

  await page.getByTestId('chat-usage-copy-json').click();
  await waitUntil(async () => (await page.evaluate(() => window.__copiedTexts.length)) === 2, 'JSON copy not recorded');
  const jsonOut = JSON.parse(await page.evaluate(() => window.__copiedTexts[1]));
  assert.equal(jsonOut.scope.partialSessionScope, true);
  assert.equal(jsonOut.scope.summaryIsLowerBound, true);
  assert.equal(jsonOut.turns[0].tokens.totalTokens, null);
  assert.equal(jsonOut.turns[4].tokens.totalTokens, 0);

  // Cursor pagination: Older -> Page 2 (complete, no lower-bound banner, still partial-session scope note) -> Newer -> Page 1
  await page.getByTestId('chat-usage-older-page').click();
  await waitUntil(async () => (await page.getByTestId('chat-usage-page-scope').innerText()).includes('Page 2 · 1 finished turns'), 'did not advance to page 2');
  assert.equal(await page.getByTestId('chat-usage-lower-bound-banner').count(), 0, 'page 2 is all complete so no lower-bound banner');
  assert.ok(await page.getByTestId('chat-usage-partial-scope-note').isVisible(), 'page 2 must still note partial-session scope');
  assert.equal((await page.getByTestId('chat-usage-kpi-total').innerText()).includes('500'), true);
  assert.equal((await page.getByTestId('chat-usage-kpi-total').innerText()).includes('≥'), false);
  assert.ok(statsRequests.some((r) => r.sid === 'sess-usage' && r.cursor === 'cursor-page-2' && r.limit === '100'));

  await page.getByTestId('chat-usage-newer-page').click();
  await waitUntil(async () => (await page.getByTestId('chat-usage-page-scope').innerText()).includes('Page 1 · 6 finished turns'), 'did not return to page 1');

  // Running turn live notice + automatic refresh on completion
  const statsBeforePrompt = statsRequests.filter((r) => r.sid === 'sess-usage').length;
  const chatInput = page.locator('textarea:visible').first();
  await chatInput.fill('Check running turn usage notice');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByTestId('chat-usage-running-dot').waitFor({ state: 'visible' });
  await page.getByTestId('chat-usage-running-banner').waitFor({ state: 'visible' });
  // Update server fixture page 1 to include newly finished turn, then emit prompt_complete
  sessUsagePage1 = {
    ...sessUsagePage1,
    summary: {
      ...sessUsagePage1.summary,
      turnCount: 7,
      knownTokens: { ...sessUsagePage1.summary.knownTokens, totalTokens: 12000 },
    },
    turns: [
      {
        runId: 'run-live-1',
        promptId: 'p-live',
        status: 'succeeded',
        createdAt: 1700000750,
        finishedAt: 1700000755,
        model: 'gpt-5.4',
        source: 'codex-app-server-turn',
        usageState: 'complete',
        tokens: { inputTokens: 400, inputUncachedTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 128, reasoningTokens: 0, totalTokens: 528 },
      },
      ...sessUsagePage1.turns,
    ],
  };
  socketsBySid.get('sess-usage').send(
    JSON.stringify({ type: 'prompt_complete', sid: 'sess-usage', payload: { runId: 'run-live-1', remoteThreadId: 'thread-usage-001' } }),
  );
  await waitUntil(
    () => statsRequests.filter((r) => r.sid === 'sess-usage').length > statsBeforePrompt,
    'prompt_complete must trigger automatic page-1 stats refresh',
  );
  await waitUntil(async () => (await page.getByTestId('chat-usage-kpi-total').innerText()).includes('12,000'), 'KPI did not refresh to 12,000');

  // Compact Desktop (1024x768): zero header overflow with Work + Inbox buttons, and opening usage inspector auto-collapses sidebar
  await page.getByTestId('chat-usage-close').click();
  await page.setViewportSize({ width: 1024, height: 768 });
  await fitsViewport('desktop-1024-closed');
  await page.getByTestId('workspace-work-btn').waitFor({ state: 'visible' });
  await page.getByTestId('workspace-inbox-btn').waitFor({ state: 'visible' });
  const headerClosed1024 = await page.locator('main > header').evaluate((hdr) => {
    const r = hdr.getBoundingClientRect();
    const leftW = hdr.children[0]?.getBoundingClientRect().width || 0;
    const rightRight = hdr.children[1]?.getBoundingClientRect().right || 0;
    return { hdrWidth: r.width, hdrRight: r.right, hdrScrollWidth: hdr.scrollWidth, leftW, rightRight };
  });
  assert.ok(
    headerClosed1024.leftW >= 80 &&
      headerClosed1024.rightRight <= headerClosed1024.hdrRight + 1 &&
      headerClosed1024.hdrScrollWidth <= headerClosed1024.hdrWidth + 1,
    `compact desktop 1024px closed header overflow/clipping: ${JSON.stringify(headerClosed1024)}`,
  );
  assert.ok(await page.getByTestId('new-default-session-btn').isVisible(), 'sidebar should be visible before opening usage at 1024');
  await page.getByTestId('chat-usage-toggle').click();
  await page.getByTestId('chat-usage-panel').waitFor({ state: 'visible' });
  await waitUntil(
    async () => (await page.locator('.mobile-surface').first().evaluate((el) => el.getBoundingClientRect().width)) <= 1,
    'opening usage inspector at 1024px must auto-collapse left sidebar',
  );
  const mainWidth1024 = await page.locator('main').evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(mainWidth1024 >= 550, `compact desktop reading area too narrow: ${mainWidth1024}`);
  await fitsViewport('desktop-1024-open');
  const headerOpen1024 = await page.locator('main > header').evaluate((hdr) => {
    const r = hdr.getBoundingClientRect();
    const leftW = hdr.children[0]?.getBoundingClientRect().width || 0;
    const rightRight = hdr.children[1]?.getBoundingClientRect().right || 0;
    return { hdrWidth: r.width, hdrRight: r.right, hdrScrollWidth: hdr.scrollWidth, leftW, rightRight };
  });
  assert.ok(
    headerOpen1024.leftW >= 60 &&
      headerOpen1024.rightRight <= headerOpen1024.hdrRight + 1 &&
      headerOpen1024.hdrScrollWidth <= headerOpen1024.hdrWidth + 1,
    `compact desktop 1024px open header overflow/clipping: ${JSON.stringify(headerOpen1024)}`,
  );
  await page.getByTestId('chat-usage-close').click();
  await page.setViewportSize({ width: 1440, height: 900 });
  // Re-open left sidebar for desktop session checks
  await page.locator('header button.phone-desktop-only').first().click();

  // Legacy Hub 404 smooth degradation (zero red alert, zero polling loop)
  await page.locator('[data-session-id="sess-legacy-404"] button').first().click();
  await waitUntil(() => statsRequests.some((r) => r.sid === 'sess-legacy-404'), 'legacy 404 stats request missing');
  await waitUntil(async () => (await page.getByTestId('chat-usage-toggle').innerText()).trim() === '—', 'legacy 404 usage toggle did not settle to —');
  await page.getByTestId('chat-usage-toggle').click();
  await page.getByTestId('chat-usage-unsupported').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-usage-error').count(), 0, 'legacy 404 must not show error alert');
  await page.waitForTimeout(300);
  assert.equal(statsRequests.filter((r) => r.sid === 'sess-legacy-404').length, 1, 'legacy 404 must not trigger polling loop');

  // All-unknown page notice
  await page.locator('[data-session-id="sess-all-unknown"] button').first().click();
  await page.getByTestId('chat-usage-all-unknown-banner').waitFor({ state: 'visible' });
  assert.equal((await page.getByTestId('chat-usage-toggle').innerText()).trim(), '—');
  await page.getByTestId('chat-usage-close').click();

  // =========================================================================
  // 2. Feature 2 — Antigravity 3-Gate Matrix, Creation Payloads, Immutable Badge, Recovery & Continuity
  // =========================================================================
  // Check persisted runtime pill in sidebar & immutable badge in header
  const agyRow = page.locator('[data-session-id="sess-agy"]');
  await agyRow.getByTestId('session-runtime-pill').waitFor({ state: 'visible' });
  assert.equal((await agyRow.getByTestId('session-runtime-pill').innerText()).trim(), 'Antigravity');
  await agyRow.locator('button').first().click();
  await page.getByTestId('chat-session-runtime-badge').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-session-runtime-badge').evaluate((el) => el.tagName), 'SPAN', 'runtime badge must be read-only immutable span');

  // Capable machine: both + New Session (default) and + New Antigravity are visible
  await page.getByTestId('new-default-session-btn').waitFor({ state: 'visible' });
  await page.getByTestId('new-antigravity-session-btn').waitFor({ state: 'visible' });

  // Default chat omits runtime completely
  await page.getByTestId('new-default-session-btn').click();
  await waitUntil(() => createdSessionBodies.length === 1);
  assert.equal('runtime' in createdSessionBodies[0], false, 'default chat creation must omit runtime');

  // Explicit Antigravity button sends runtime: 'antigravity'
  await page.getByTestId('new-antigravity-session-btn').click();
  await waitUntil(() => createdSessionBodies.length === 2);
  assert.equal(createdSessionBodies[1].runtime, 'antigravity');

  // Test 3-gate rejection on every failing machine (discovery-only, wrong approvalMode, missing browserApproval, available=false, offline)
  const agentSelect = page.locator('header select').first();
  for (const agentId of [
    'agent-discovery-only',
    'agent-bad-approval',
    'agent-no-browser-approval',
    'agent-unavailable-flag',
    'agent-offline',
  ]) {
    await agentSelect.selectOption(agentId);
    await waitUntil(async () => (await page.getByTestId('new-antigravity-session-btn').count()) === 0, `${agentId} must hide sidebar Antigravity action`);
    assert.equal(await page.getByTestId('chat-runtime-picker').count(), 0, `${agentId} must hide empty-state Antigravity picker`);
  }

  // Empty-state ChatRuntimePicker on a capable machine with 0 sessions -> 409 CHAT_RUNTIME_UNAVAILABLE keeps draft & does NOT fallback
  const capableEmpty = makeAgent('agent-capable-empty', 'Capable Empty Box');
  agents = [...agents, capableEmpty];
  // Trigger refreshAll via header refresh button so agent list includes agent-capable-empty
  await page.locator('header button[aria-label="Refresh"]').first().click();
  await waitUntil(async () => (await agentSelect.locator('option[value="agent-capable-empty"]').count()) === 1);
  await agentSelect.selectOption('agent-capable-empty');
  await page.getByTestId('chat-runtime-picker').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-runtime-option-default').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByTestId('chat-runtime-option-antigravity').getAttribute('aria-pressed'), 'false');
  await page.getByTestId('chat-runtime-option-antigravity').click();
  assert.equal(await page.getByTestId('chat-runtime-option-antigravity').getAttribute('aria-pressed'), 'true');
  await chatInput.fill('Preserve my Antigravity draft on 409');
  failCreateAntigravity409 = true;
  const before409Count = createdSessionBodies.length;
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByTestId('chat-runtime-create-error').waitFor({ state: 'visible' });
  assert.equal(createdSessionBodies.length, before409Count + 1, 'must NOT fallback to creating a default session after 409');
  assert.equal(createdSessionBodies.at(-1).runtime, 'antigravity');
  assert.equal(await chatInput.inputValue(), 'Preserve my Antigravity draft on 409', 'draft must survive 409 error');
  failCreateAntigravity409 = false;

  // Switch back to agent-capable -> test CHAT_RUNTIME_UNAVAILABLE recovery on existing sess-agy
  await agentSelect.selectOption('agent-capable');
  // Downgrade agent-capable capabilities & emit WS CHAT_RUNTIME_UNAVAILABLE for sess-agy
  agents = agents.map((a) =>
    a.id === 'agent-capable'
      ? { ...a, capabilities: { runner: 'codex-app-server', runtimeDiscovery: { version: 1, detected: ['antigravity'] } } }
      : a,
  );
  wsEmitRuntimeUnavailableFor.add('sess-agy');
  const beforeAgyOpenCreates = createdSessionBodies.length;
  await page.locator('[data-session-id="sess-agy"] button').first().click();
  await page.getByTestId('chat-runtime-unavailable-banner').waitFor({ state: 'visible' });
  // History and usage stats MUST stay 100% readable!
  await page.getByText('Antigravity history remains readable even when downgraded.', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true, 'Send must be disabled while runtime unavailable');
  assert.equal(createdSessionBodies.length, beforeAgyOpenCreates, 'downgrade must NEVER auto-create a replacement session');
  // Open usage inspector while runtime is unavailable -> stats still load cleanly!
  await page.getByTestId('chat-usage-toggle').click();
  await page.getByTestId('chat-usage-panel').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('chat-usage-kpi-total').innerText(), /≥ 12,000/);
  await page.getByTestId('chat-usage-close').click();

  // Restore Bridge capability and click Refresh & Reconnect -> reconnects SAME sid, clears banner!
  agents = agents.map((a) =>
    a.id === 'agent-capable' ? makeAgent('agent-capable', 'Capable Workstation') : a,
  );
  wsEmitRuntimeUnavailableFor.delete('sess-agy');
  const wsBeforeReconnect = wsConnections.filter((c) => c.sid === 'sess-agy').length;
  await page.getByTestId('chat-runtime-reconnect-btn').click();
  await waitUntil(() => wsConnections.filter((c) => c.sid === 'sess-agy').length > wsBeforeReconnect, 'reconnect did not dial same sid');
  await waitUntil(async () => (await page.getByTestId('chat-runtime-unavailable-banner').count()) === 0, 'banner did not clear after restoring runtime');
  assert.equal(createdSessionBodies.length, beforeAgyOpenCreates, 'recovery must keep exact same sid');

  // =========================================================================
  // 3. Continuity: Session Switch + /orchestrate <-> / + Draft Isolation + Logout Cleanup
  // =========================================================================
  await chatInput.fill('Draft inside Antigravity session');
  await page.locator('[data-session-id="sess-usage"] button').first().click();
  await waitUntil(async () => (await chatInput.inputValue()) === '');
  await chatInput.fill('Draft inside Usage session');
  await page.locator('[data-session-id="sess-agy"] button').first().click();
  await waitUntil(async () => (await chatInput.inputValue()) === 'Draft inside Antigravity session');

  // Navigate / -> /orchestrate -> / and verify sid, remoteThreadId, runtime badge & draft survive!
  await page.getByRole('button', { name: 'Orchestrate', exact: true }).click();
  await waitUntil(() => new URL(page.url()).pathname === '/orchestrate');
  await page.evaluate(() => {
    history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.getByTestId('chat-session-runtime-badge').waitFor({ state: 'visible' });
  await waitUntil(async () => (await chatInput.inputValue()) === 'Draft inside Antigravity session', 'cross-page navigation lost chat draft');
  await page.getByText('agy-thread-777').waitFor({ state: 'visible' });

  // =========================================================================
  // 3B. Deterministic Delayed-Response Regression for Workspace Resume / Reload Timing Flake
  // =========================================================================
  const enqueueMessageGate = (sid, entry) => {
    const queue = messagesGateQueueBySid.get(sid) || [];
    queue.push(entry);
    messagesGateQueueBySid.set(sid, queue);
  };
  const enqueueRunsGate = (sid, entry) => {
    const queue = runsGateQueueBySid.get(sid) || [];
    queue.push(entry);
    runsGateQueueBySid.set(sid, queue);
  };

  // (a) Reload with /api/sessions gated behind /api/agents:
  //     must preserve remembered sess-agy & agy-thread-777 with exactly 1 WS and 1 messages/runs fetch.
  {
    const wsStart = wsConnections.length;
    const msgStart = messagesRequests.length;
    const runStart = runsRequests.length;
    const hitsBefore = sessionsGateHits;
    const gate = createGate();
    sessionsGate = gate;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitUntil(() => sessionsGateHits === hitsBefore + 1, '(a) /api/sessions gate was not hit');
    await page.waitForTimeout(80);
    assert.equal(wsConnections.length, wsStart, '(a) WS must not open before /api/sessions resolves');
    const rememberedDuringDelay = await page.evaluate(() => JSON.parse(localStorage.getItem('codexBridge.activeSessionByAgent') || '{}')['agent-capable']);
    assert.equal(rememberedDuringDelay, 'sess-agy', '(a) delayed /api/sessions must never forget remembered sid');
    gate.release();
    await page.getByText('Antigravity history remains readable even when downgraded.', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('agy-thread-777').waitFor({ state: 'visible' });
    await waitUntil(() => wsConnections.slice(wsStart).some((c) => c.sid === 'sess-agy'), '(a) WS did not open for sess-agy');
    await page.waitForTimeout(150);
    const opened = wsConnections.slice(wsStart);
    assert.equal(opened.length, 1, `(a) expected single clean WS on reload, got ${JSON.stringify(opened)}`);
    assert.equal(opened[0].sid, 'sess-agy');
    assert.equal(opened[0].closed, false, '(a) single WS must remain open without teardown churn');
    assert.equal(messagesRequests.slice(msgStart).filter((r) => r.sid === 'sess-agy').length, 1, '(a) expected exactly 1 /messages fetch');
    assert.equal(runsRequests.slice(runStart).filter((r) => r.sid === 'sess-agy').length, 1, '(a) expected exactly 1 /runs fetch');
  }

  // (b) Reload with /api/agents gated behind /api/sessions:
  //     sync useEffect must NOT call clearActiveChat() or spawn duplicate switchAgentSession().
  {
    const wsStart = wsConnections.length;
    const msgStart = messagesRequests.length;
    const runStart = runsRequests.length;
    const hitsBefore = agentsGateHits;
    const gate = createGate();
    agentsGate = gate;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitUntil(() => agentsGateHits === hitsBefore + 1, '(b) /api/agents gate was not hit');
    await page.waitForTimeout(80);
    assert.equal(wsConnections.length, wsStart, '(b) WS must not open before /api/agents resolves');
    const rememberedDuringDelay = await page.evaluate(() => JSON.parse(localStorage.getItem('codexBridge.activeSessionByAgent') || '{}')['agent-capable']);
    assert.equal(rememberedDuringDelay, 'sess-agy', '(b) delayed /api/agents must preserve remembered sid');
    gate.release();
    await page.getByText('Antigravity history remains readable even when downgraded.', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('agy-thread-777').waitFor({ state: 'visible' });
    await waitUntil(() => wsConnections.slice(wsStart).some((c) => c.sid === 'sess-agy'), '(b) WS did not open for sess-agy');
    await page.waitForTimeout(150);
    const opened = wsConnections.slice(wsStart);
    assert.equal(opened.length, 1, `(b) expected single clean WS on reload, got ${JSON.stringify(opened)}`);
    assert.equal(opened[0].sid, 'sess-agy');
    assert.equal(opened[0].closed, false, '(b) single WS must remain open without teardown churn');
    assert.equal(messagesRequests.slice(msgStart).filter((r) => r.sid === 'sess-agy').length, 1, '(b) expected exactly 1 /messages fetch');
    assert.equal(runsRequests.slice(runStart).filter((r) => r.sid === 'sess-agy').length, 1, '(b) expected exactly 1 /runs fetch');
  }

  // (c) Delayed /messages & /runs during reload + rapid sess-A -> sess-B -> sess-A switch + concurrent Refresh:
  //     stale seq-1 A and seq-2 B responses resolving AFTER fresh seq-3 A must NEVER overwrite items/runs or open/tear down WS!
  {
    const wsStart = wsConnections.length;
    let msgA1Hit = false;
    let runA1Hit = false;
    let msgB1Hit = false;
    let runB1Hit = false;
    const msgA1Gate = createGate();
    const runA1Gate = createGate();
    const msgB1Gate = createGate();
    const runB1Gate = createGate();

    enqueueMessageGate('sess-agy', {
      gate: msgA1Gate,
      onHit: () => { msgA1Hit = true; },
      messages: [
        { id: 'stale-a1', sessionId: 'sess-agy', role: 'assistant', content: 'STALE_RELOAD_A1_MUST_NOT_OVERWRITE', createdAt: 1700000001 },
      ],
    });
    enqueueRunsGate('sess-agy', {
      gate: runA1Gate,
      onHit: () => { runA1Hit = true; },
      runs: [{ id: 'stale-run-a1', promptId: 'p-stale', status: 'running' }],
    });
    enqueueMessageGate('sess-usage', {
      gate: msgB1Gate,
      onHit: () => { msgB1Hit = true; },
      messages: [
        { id: 'stale-b1', sessionId: 'sess-usage', role: 'assistant', content: 'STALE_SWITCH_B1_MUST_NOT_APPEAR', createdAt: 1700000002 },
      ],
    });
    enqueueRunsGate('sess-usage', {
      gate: runB1Gate,
      onHit: () => { runB1Hit = true; },
      runs: [{ id: 'stale-run-b1', promptId: 'p-stale-b', status: 'running' }],
    });
    enqueueMessageGate('sess-agy', {
      messages: [
        { id: 'fresh-a2', sessionId: 'sess-agy', role: 'assistant', content: 'FRESH_A2_AFTER_RAPID_SWITCH', createdAt: 1700000660 },
      ],
    });
    enqueueRunsGate('sess-agy', { runs: [] });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitUntil(() => msgA1Hit && runA1Hit, '(c) initial delayed A1 reload requests not hit');
    assert.equal(wsConnections.length, wsStart, '(c) A1 must not open WS while /messages & /runs are pending');

    // Rapid switch A -> B while A1 is still pending
    await page.locator('[data-session-id="sess-usage"] button').first().click();
    await waitUntil(() => msgB1Hit && runB1Hit, '(c) delayed B1 switch requests not hit');
    assert.equal(wsConnections.length, wsStart, '(c) B1 must not open WS while /messages & /runs are pending');

    // Rapid switch B -> A (seq 3, resolves immediately with FRESH_A2_AFTER_RAPID_SWITCH)
    await page.locator('[data-session-id="sess-agy"] button').first().click();
    await page.getByText('FRESH_A2_AFTER_RAPID_SWITCH', { exact: true }).waitFor({ state: 'visible' });
    await waitUntil(() => wsConnections.slice(wsStart).length === 1, '(c) fresh A2 did not open WS');

    // Start a concurrent manual Refresh while releasing all stale delayed A1 & B1 responses out of order
    const refreshHitsBefore = sessionsGateHits;
    const refreshGate = createGate();
    sessionsGate = refreshGate;
    await page.locator('header button[aria-label="Refresh"]').first().click();
    await waitUntil(() => sessionsGateHits === refreshHitsBefore + 1, '(c) concurrent refresh /api/sessions gate not hit');
    msgA1Gate.release();
    runA1Gate.release();
    msgB1Gate.release();
    runB1Gate.release();
    await page.waitForTimeout(80);
    refreshGate.release();
    await page.waitForTimeout(150);

    await page.getByText('FRESH_A2_AFTER_RAPID_SWITCH', { exact: true }).waitFor({ state: 'visible' });
    assert.equal(await page.getByText('STALE_RELOAD_A1_MUST_NOT_OVERWRITE').count(), 0, '(c) stale A1 overwrote fresh A2');
    assert.equal(await page.getByText('STALE_SWITCH_B1_MUST_NOT_APPEAR').count(), 0, '(c) stale B1 leaked into A2');
    assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 0, '(c) stale running run clobbered idle state');
    await page.getByText('agy-thread-777').waitFor({ state: 'visible' });
    await waitUntil(async () => (await page.getByTestId('chat-usage-toggle').innerText()).includes('≥ 12K'), '(c) rapid A->B->A switch lost usage stats for sess-agy');
    const opened = wsConnections.slice(wsStart);
    assert.equal(opened.length, 1, `(c) expected exactly 1 clean WS across A->B->A + refresh, got ${JSON.stringify(opened)}`);
    assert.equal(opened[0].sid, 'sess-agy');
    assert.equal(opened[0].closed, false, '(c) clean A2 WS was torn down by stale response or refresh');
  }

  // (d) Restore the current SID and draft only after the initial reads finish.
  //     Then send on that SID using its single hydrated socket.
  {
    await page.locator('[data-session-id="sess-usage"] button').first().click();
    await page.getByText('Lemma 1 verified cleanly.', { exact: true }).waitFor({ state: 'visible' });

    const wsStart = wsConnections.length;
    const promptsStart = sentPrompts.length;
    let slowMsgHit = false;
    let slowRunHit = false;
    const slowMsgGate = createGate();
    const slowRunGate = createGate();
    enqueueMessageGate('sess-usage', {
      gate: slowMsgGate,
      onHit: () => { slowMsgHit = true; },
      messages: [
        { id: 'before-live-send', sessionId: 'sess-usage', role: 'user', content: 'HISTORY_BEFORE_LIVE_SEND', createdAt: 1700000100 },
      ],
    });
    enqueueRunsGate('sess-usage', {
      gate: slowRunGate,
      onHit: () => { slowRunHit = true; },
      runs: [],
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitUntil(() => slowMsgHit && slowRunHit, '(d) slow reload /messages & /runs gates not hit');

    const reloadChatInput = page.locator('textarea:visible').first();
    assert.equal(await reloadChatInput.isDisabled(), true, '(d) delayed reload must block composing');
    assert.equal(await reloadChatInput.inputValue(), '', '(d) stored draft must wait for history');
    assert.equal(wsConnections.length, wsStart, '(d) reload must not open a socket while both reads are pending');

    slowMsgGate.release();
    slowRunGate.release();
    await page.getByText('HISTORY_BEFORE_LIVE_SEND', { exact: true }).waitFor({ state: 'visible' });
    await waitUntil(() => wsConnections.length > wsStart, '(d) reload did not connect the verified SID');
    await reloadChatInput.fill('Live prompt sent after delayed reload');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByText('Live prompt sent after delayed reload', { exact: true }).waitFor({ state: 'visible' });
    await waitUntil(() => sentPrompts.length > promptsStart, '(d) live prompt frame was not sent over WS');
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'visible' });
    const opened = wsConnections.slice(wsStart);
    assert.equal(opened.length, 1, `(d) reload and send must share one socket: ${JSON.stringify(opened)}`);
    assert.equal(opened[0].sid, 'sess-usage');
    assert.equal(opened[0].closed, false, '(d) the active Chat socket must stay open during the turn');

    // Finish the live turn cleanly and restore remembered sess-agy for section 4
    socketsBySid.get('sess-usage').send(
      JSON.stringify({ type: 'prompt_complete', sid: 'sess-usage', payload: { runId: 'run-live-1', remoteThreadId: 'thread-usage-001', content: 'Live turn completed cleanly.' } }),
    );
    await page.getByText('Live turn completed cleanly.', { exact: true }).waitFor({ state: 'visible' });
    await page.locator('[data-session-id="sess-agy"] button').first().click();
    await page.getByText('Antigravity history remains readable even when downgraded.', { exact: true }).waitFor({ state: 'visible' });
  }

  // =========================================================================
  // 4. Phone Viewports (390x844 & 390x400) — MobileSurface Drawer, Tap Targets, Escape, Reading Height
  // =========================================================================
  // Re-trigger downgraded banner on sess-agy for phone screenshot & 390x400 reading height test
  agents = agents.map((a) =>
    a.id === 'agent-capable' ? { ...a, capabilities: { runner: 'codex-app-server' } } : a,
  );
  wsEmitRuntimeUnavailableFor.add('sess-agy');
  // Stress-test continuity race: /api/agents resolves 80ms BEFORE /api/sessions on reload — remembered sid MUST survive!
  delaySessionsListMs = 80;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  delaySessionsListMs = 0;
  await page.getByTestId('chat-runtime-unavailable-banner').waitFor({ state: 'visible' });
  await fitsViewport('phone-390x844-banner');

  // Verify header Turn Usage capsule is directly reachable & meets >= 48px mobile tap target
  const toggleBounds = await page.getByTestId('chat-usage-toggle').boundingBox();
  assert.ok(toggleBounds && toggleBounds.width >= 48 && toggleBounds.height >= 48, `mobile chat-usage-toggle target too small: ${JSON.stringify(toggleBounds)}`);
  await snap('phone-390x844-runtime-recovery');

  // Open mobile Turn Usage drawer (MobileSurface role=dialog)
  await page.getByTestId('chat-usage-toggle').click();
  const mobileDialog = page.locator('#chat-usage-inspector[role="dialog"]');
  await mobileDialog.waitFor({ state: 'visible' });
  await fitsViewport('phone-390x844-usage-drawer');

  // Verify mobile tap targets >= 48px inside drawer & expandable cards work
  for (const testId of [
    'chat-usage-mode-bar',
    'chat-usage-mode-line',
    'chat-usage-series-breakdown',
    'chat-usage-series-total',
    'chat-usage-older-page',
    'chat-usage-copy-csv',
    'chat-usage-copy-json',
  ]) {
    const box = await page.getByTestId(testId).boundingBox();
    assert.ok(box && box.height >= 48, `mobile drawer button ${testId} height < 48px: ${JSON.stringify(box)}`);
  }
  const mobileCards = page.getByTestId('chat-usage-mobile-cards');
  await mobileCards.waitFor({ state: 'visible' });
  const agyCardBtn = mobileCards.locator('article[data-run-id="run-antigravity-recovery-partial"] button').first();
  await agyCardBtn.click();
  await waitUntil(async () => (await agyCardBtn.getAttribute('aria-expanded')) === 'true');
  assert.match(await mobileCards.locator('article[data-run-id="run-antigravity-recovery-partial"]').innerText(), /incl\. reasoning 35/);
  await snap('phone-390x844-usage-drawer');

  // Escape closes mobile usage drawer
  await page.keyboard.press('Escape');
  await waitUntil(async () => (await mobileDialog.count()) === 0, 'Escape did not close mobile usage drawer');

  // Short viewport 390x400: zero horizontal overflow AND transcript height >= 120px even with recovery banner visible!
  await page.setViewportSize({ width: 390, height: 400 });
  await fitsViewport('phone-390x400');
  const transcriptHeight = await page
    .locator('main > div.relative.flex-1.min-h-0')
    .evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(transcriptHeight >= 120, `390x400 main transcript height < 120px: measured ${transcriptHeight}`);

  // =========================================================================
  // 5. $0.00* Fix Verification on OrchestrationStatsPage
  // =========================================================================
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseURL}/orchestrate/stats?run=cost-zero-unknown`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Zero Unknown Cost Fixture', { exact: true }).waitFor({ state: 'visible' });
  const statsBody = await page.locator('main').innerText();
  assert.doesNotMatch(statsBody, /\$0\.00\*/, 'OrchestrationStatsPage must NEVER show $0.00* for unknown zero cost');
  assert.match(statsBody, /\$0\.400000\*/, 'partial positive cost must preserve $0.400000*');

  // =========================================================================
  // 6. Full Private Storage Cleanup on Logout (Zero Cross-Account Retention)
  // =========================================================================
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('chat-usage-toggle').waitFor({ state: 'visible' });
  await page.evaluate(() => {
    localStorage.setItem('codexBridge.chatDraft.v1:user-other:session:s1', 'foreign user draft');
    localStorage.setItem('codexBridge.navContinuity.v1:user-other:chat', '{"version":1,"mode":"session","sessionId":"s1"}');
    sessionStorage.setItem('codexBridge.nativeInputPending.v3:user-other', '[]');
  });
  await page.locator('aside button[aria-label="Settings"], aside button:has-text("Settings")').first().click();
  await page.getByRole('button', { name: 'Logout', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).waitFor({ state: 'visible' });
  const storageAfterLogout = await page.evaluate(() => ({
    drafts: Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith('codexBridge.chatDraft.v1:'))),
    continuity: Object.fromEntries(
      Object.entries(localStorage).filter(
        ([k]) =>
          k.startsWith('codexBridge.navContinuity.v1:') ||
          k === 'codexBridge.selectedAgentId' ||
          k === 'codexBridge.activeSessionByAgent' ||
          k === 'codexBridge.activeOrchestrationRunId' ||
          k === 'codexBridge.activeOrchestrationRunByAgent',
      ),
    ),
    pendingSession: Object.fromEntries(
      Object.entries(sessionStorage).filter(([k]) => k.startsWith('codexBridge.nativeInputPending.v3:')),
    ),
    language: localStorage.getItem('codexBridge.language'),
    theme: localStorage.getItem('codexBridge.theme'),
  }));
  assert.deepEqual(
    storageAfterLogout.drafts,
    {},
    `logout must clear ALL accounts' chat drafts: ${JSON.stringify(storageAfterLogout.drafts)}`,
  );
  assert.deepEqual(
    storageAfterLogout.continuity,
    {},
    `logout must clear ALL accounts' continuity and legacy keys: ${JSON.stringify(storageAfterLogout.continuity)}`,
  );
  assert.deepEqual(
    storageAfterLogout.pendingSession,
    {},
    `logout must clear ALL accounts' pending sessionStorage keys: ${JSON.stringify(storageAfterLogout.pendingSession)}`,
  );
  assert.equal(storageAfterLogout.language, 'en', 'logout must preserve language preference');
  assert.equal(storageAfterLogout.theme, 'dark', 'logout must preserve theme preference');

  assert.deepEqual(pageErrors, [], `unexpected pageerrors: ${pageErrors.join('\n')}`);
  assert.deepEqual(consoleWarnings, [], `unexpected console errors / Recharts warnings: ${consoleWarnings.join('\n')}`);
  console.log(
    'chat-workspace-browser-check PASS: turn usage readings/bar+line charts/measured-0/partial/unavailable/reasoning/pagination/CSV+JSON/live-refresh/legacy-404; Antigravity 3-gate/default-vs-explicit/409-draft-preservation/immutable-badge/downgrade-recovery; deterministic delayed-response reload/A->B->A/live-sendPrompt flake regression; cross-page continuity/draft-logout-cleanup; desktop 1440+1024 (with Work+Inbox) & phone 390x844+390x400 layouts; $0.00* fix.',
  );
} catch (error) {
  if (page && !page.isClosed()) {
    console.error('chat-workspace-browser-check FAILURE:', {
      url: page.url(),
      pageErrors,
      consoleWarnings,
      body: (await page.locator('body').innerText().catch(() => '')).slice(0, 6000),
    });
  }
  throw error;
} finally {
  await browser.close();
}
