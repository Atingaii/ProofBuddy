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
      return route.fulfill({ json: { agents } });
    }
    if (path === '/api/sessions' && method === 'GET') {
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
      return route.fulfill({ json: { messages: messagesBySession[sid] || [] } });
    }
    if (path.endsWith('/runs')) {
      const sid = path.split('/')[3];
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
    wsConnections.push({ path: url.pathname, sid });
    if (sid) socketsBySid.set(sid, ws);

    if (url.pathname === '/ws/chat' && sid) {
      setTimeout(() => {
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
  await fitsViewport('desktop-1440-closed');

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

  // Compact Desktop (1024x768): opening usage inspector auto-collapses sidebar so reading area stays wide
  await page.getByTestId('chat-usage-close').click();
  await page.setViewportSize({ width: 1024, height: 768 });
  await fitsViewport('desktop-1024-closed');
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
  // 6. Account-scoped Chat Draft Cleanup on Logout
  // =========================================================================
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('chat-usage-toggle').waitFor({ state: 'visible' });
  await page.evaluate(() => {
    localStorage.setItem('codexBridge.chatDraft.v1:user-other:session:s1', 'keep other user draft');
  });
  await page.locator('aside button[aria-label="Settings"], aside button:has-text("Settings")').first().click();
  await page.getByRole('button', { name: 'Logout', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).waitFor({ state: 'visible' });
  const remainingDrafts = await page.evaluate(() =>
    Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith('codexBridge.chatDraft.v1:'))),
  );
  assert.ok(
    Object.keys(remainingDrafts).every((k) => !k.startsWith('codexBridge.chatDraft.v1:user-fixture-a:')),
    `logout did not clear user-fixture-a chat drafts: ${JSON.stringify(remainingDrafts)}`,
  );
  assert.equal(remainingDrafts['codexBridge.chatDraft.v1:user-other:session:s1'], 'keep other user draft');

  assert.deepEqual(pageErrors, [], `unexpected pageerrors: ${pageErrors.join('\n')}`);
  assert.deepEqual(consoleWarnings, [], `unexpected console errors / Recharts warnings: ${consoleWarnings.join('\n')}`);
  console.log(
    'chat-workspace-browser-check PASS: turn usage readings/bar+line charts/measured-0/partial/unavailable/reasoning/pagination/CSV+JSON/live-refresh/legacy-404; Antigravity 3-gate/default-vs-explicit/409-draft-preservation/immutable-badge/downgrade-recovery; cross-page continuity/draft-logout-cleanup; desktop 1440+1024 & phone 390x844+390x400 layouts; $0.00* fix.',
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
