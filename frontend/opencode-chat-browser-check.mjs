import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Deterministic browser fixture verification for Slice 1:
// OpenCode 4th Chat Runtime (chat.opencode) + opencode-acp-turn Turn Usage Accounting.
// Every HTTP API and WebSocket frame is intercepted locally; zero real model calls.
const __dirname = dirname(fileURLToPath(import.meta.url));
const externalURL = process.env.OPENCODE_CHAT_TEST_URL || '';
async function findFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => (err ? rejectPort(err) : resolvePort(addr.port)));
    });
  });
}
const defaultPort = Number(process.env.OPENCODE_CHAT_TEST_PORT || (externalURL ? 41793 : await findFreePort()));
const baseURL = externalURL || `http://127.0.0.1:${defaultPort}`;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'fixture test requires a local origin');

const screenshotDir = process.env.OPENCODE_CHAT_SCREENSHOT_DIR || '';
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

const defaultChromePath =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (existsSync(defaultChromePath) ? defaultChromePath : undefined);

const waitUntil = async (predicate, message = 'fixture did not converge', timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((r) => setTimeout(r, 25));
  }
};

let viteProc = null;
async function ensureViteServer() {
  if (externalURL) return;
  const viteBin = resolve(__dirname, 'node_modules/.bin/vite');
  viteProc = spawn(
    viteBin,
    ['--host', '127.0.0.1', '--port', String(defaultPort), '--strictPort'],
    { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  viteProc.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  await waitUntil(async () => {
    if (viteProc.exitCode !== null) {
      throw new Error(`Vite exited early (${viteProc.exitCode}): ${stderr}`);
    }
    try {
      const res = await fetch(baseURL);
      return res.ok;
    } catch {
      return false;
    }
  }, `Vite dev server did not start on ${baseURL}: ${stderr}`, 20000);
}

async function stopViteServer() {
  if (!viteProc || viteProc.exitCode !== null) return;
  viteProc.kill('SIGTERM');
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      if (viteProc && viteProc.exitCode === null) viteProc.kill('SIGKILL');
      resolveExit();
    }, 3000);
    viteProc.once('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
  });
}

await ensureViteServer();

const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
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

  const fullCap = { available: true, browserApproval: true, approvalMode: 'review-required' };
  const makeAgent = (id, name, overrides = {}) => ({
    id,
    name,
    machineId: `machine-${id}`,
    hostname: `host-${id}`,
    online: true,
    lastSeenAt: 1700001000,
    workingDirs: ['/tmp/opencode-workspace'],
    capabilities: {
      runner: 'codex-app-server',
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
      chat: { antigravity: fullCap, opencode: fullCap },
    },
    ...overrides,
  });

  let agents = [
    makeAgent('agent-both', 'Dual ACP Workstation'),
    makeAgent('agent-opencode-only', 'OpenCode Only Box', {
      capabilities: {
        runner: 'codex-app-server',
        chat: { opencode: fullCap },
      },
    }),
    makeAgent('agent-discovery-only', 'Discovery Only Box', {
      capabilities: {
        runner: 'codex-app-server',
        runtimeDiscovery: { version: 1, detected: ['opencode', 'antigravity'] },
      },
    }),
    makeAgent('agent-bad-approval', 'Auto-Execute OpenCode Box', {
      capabilities: {
        chat: { opencode: { available: true, browserApproval: true, approvalMode: 'auto-execute' } },
      },
    }),
    makeAgent('agent-no-browser-approval', 'No Browser Approval Box', {
      capabilities: {
        chat: { opencode: { available: true, browserApproval: false, approvalMode: 'review-required' } },
      },
    }),
    makeAgent('agent-disabled-flag', 'Disabled OpenCode Box', {
      capabilities: {
        chat: { opencode: { available: false, browserApproval: true, approvalMode: 'review-required' } },
      },
    }),
    makeAgent('agent-offline', 'Offline OpenCode Box', {
      online: false,
      capabilities: {
        chat: { opencode: fullCap },
      },
    }),
  ];

  const openCodeTurn1 = {
    runId: 'run-oc-1',
    promptId: 'p-oc-1',
    status: 'succeeded',
    createdAt: 1700001000,
    finishedAt: 1700001005,
    model: null,
    source: 'opencode-acp-turn',
    usageState: 'partial',
    tokens: {
      inputTokens: 11,
      inputUncachedTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      outputTokens: 5,
      reasoningTokens: null,
      totalTokens: 16,
    },
  };

  const openCodeTurn2 = {
    runId: 'run-oc-2',
    promptId: 'p-oc-2',
    status: 'succeeded',
    createdAt: 1700001100,
    finishedAt: 1700001106,
    model: 'claude-sonnet-4',
    source: 'opencode-acp-turn',
    usageState: 'partial',
    tokens: {
      inputTokens: 29,
      inputUncachedTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      outputTokens: 13,
      reasoningTokens: null,
      totalTokens: 42,
    },
  };

  const codexCompleteTurn = {
    runId: 'run-codex-1',
    promptId: 'p-cx-1',
    status: 'succeeded',
    createdAt: 1700000900,
    finishedAt: 1700000905,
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
  };

  const unavailableTurn = {
    runId: 'run-unavailable-1',
    promptId: 'p-un-1',
    status: 'canceled',
    createdAt: 1700001200,
    finishedAt: 1700001202,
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
  };

  let openCodeStatsPage = {
    turns: [openCodeTurn2, openCodeTurn1],
    summary: {
      turnCount: 2,
      unknownTurnCount: 0,
      partialTurnCount: 2,
      knownTokens: {
        inputTokens: 40,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: 18,
        reasoningTokens: null,
        totalTokens: 58,
      },
    },
    nextCursor: '',
  };

  const mixedCompleteOpenCodePage = {
    turns: [openCodeTurn1, codexCompleteTurn],
    summary: {
      turnCount: 2,
      unknownTurnCount: 0,
      partialTurnCount: 1,
      knownTokens: {
        inputTokens: 111,
        inputUncachedTokens: 20,
        cacheReadTokens: 80,
        cacheWriteTokens: 5,
        outputTokens: 15,
        reasoningTokens: 2,
        totalTokens: 131,
      },
    },
    nextCursor: '',
  };

  const openCodeBreakdownReasoningTurn = {
    runId: 'run-oc-bd-reasoning',
    promptId: 'p-oc-bd-1',
    status: 'succeeded',
    createdAt: 1700001400,
    finishedAt: 1700001405,
    model: 'gpt-6.1-terra',
    source: 'opencode-acp-turn',
    usageState: 'complete',
    tokens: {
      inputTokens: 5148,
      inputUncachedTokens: 5148,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 49,
      reasoningTokens: 32,
      totalTokens: 5197,
    },
  };

  const openCodeBreakdownCacheTurn = {
    runId: 'run-oc-bd-cache',
    promptId: 'p-oc-bd-2',
    status: 'succeeded',
    createdAt: 1700001500,
    finishedAt: 1700001505,
    model: 'gpt-6.1-terra',
    source: 'opencode-acp-turn',
    usageState: 'complete',
    tokens: {
      inputTokens: 60,
      inputUncachedTokens: 20,
      cacheReadTokens: 40,
      cacheWriteTokens: 5,
      outputTokens: 3,
      reasoningTokens: 0,
      totalTokens: 68,
    },
  };

  const openCodeBreakdownUnexplainedTurn = {
    runId: 'run-oc-bd-unexplained',
    promptId: 'p-oc-bd-3',
    status: 'succeeded',
    createdAt: 1700001600,
    finishedAt: 1700001604,
    model: 'gpt-6.1-terra',
    source: 'opencode-acp-turn',
    usageState: 'partial',
    tokens: {
      inputTokens: null,
      inputUncachedTokens: 20,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      totalTokens: 28,
    },
  };

  const openCodeOldUnreconciledTurn = {
    runId: 'run-oc-old-28',
    promptId: 'p-oc-old-28',
    status: 'succeeded',
    createdAt: 1700001700,
    finishedAt: 1700001704,
    model: null,
    source: 'opencode-acp-turn',
    usageState: 'partial',
    tokens: {
      inputTokens: 20,
      inputUncachedTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      outputTokens: 3,
      reasoningTokens: null,
      totalTokens: 28,
    },
  };

  const openCodeBreakdownCompletePage = {
    turns: [openCodeBreakdownCacheTurn, openCodeBreakdownReasoningTurn],
    summary: {
      turnCount: 2,
      unknownTurnCount: 0,
      partialTurnCount: 0,
      knownTokens: {
        inputTokens: 5208,
        inputUncachedTokens: 5168,
        cacheReadTokens: 40,
        cacheWriteTokens: 5,
        outputTokens: 52,
        reasoningTokens: 32,
        totalTokens: 5265,
      },
    },
    nextCursor: '',
  };

  const openCodeBreakdownMixedPage = {
    turns: [
      openCodeOldUnreconciledTurn,
      openCodeBreakdownUnexplainedTurn,
      openCodeBreakdownCacheTurn,
      openCodeBreakdownReasoningTurn,
    ],
    summary: {
      turnCount: 4,
      unknownTurnCount: 0,
      partialTurnCount: 2,
      knownTokens: {
        inputTokens: 5228,
        inputUncachedTokens: 5188,
        cacheReadTokens: 40,
        cacheWriteTokens: 5,
        outputTokens: 55,
        reasoningTokens: 32,
        totalTokens: 5321,
      },
    },
    nextCursor: '',
  };

  const mixedUnavailableOpenCodePage = {
    turns: [unavailableTurn, openCodeTurn1],
    summary: {
      turnCount: 2,
      unknownTurnCount: 1,
      partialTurnCount: 1,
      knownTokens: {
        inputTokens: 11,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: 5,
        reasoningTokens: null,
        totalTokens: 16,
      },
    },
    nextCursor: '',
  };

  let sessions = [
    {
      id: 'sess-opencode',
      agentId: 'agent-both',
      title: 'OpenCode Proof Chat',
      runtime: 'opencode',
      remoteThreadId: 'opencode-thread-901',
      createdAt: 1700001100,
      updatedAt: 1700001100,
    },
    {
      id: 'sess-mixed-complete',
      agentId: 'agent-both',
      title: 'Codex + OpenCode Exact Totals',
      createdAt: 1700001050,
      updatedAt: 1700001050,
    },
    {
      id: 'sess-mixed-unavailable',
      agentId: 'agent-both',
      title: 'OpenCode + Unavailable Turn',
      runtime: 'opencode',
      remoteThreadId: 'opencode-thread-902',
      createdAt: 1700001000,
      updatedAt: 1700001000,
    },
    {
      id: 'sess-oc-bd-complete',
      agentId: 'agent-both',
      title: 'OpenCode Breakdown Complete',
      runtime: 'opencode',
      remoteThreadId: 'opencode-thread-903',
      createdAt: 1700000950,
      updatedAt: 1700000950,
    },
    {
      id: 'sess-oc-bd-mixed',
      agentId: 'agent-both',
      title: 'OpenCode New + Old Mixed',
      runtime: 'opencode',
      remoteThreadId: 'opencode-thread-904',
      createdAt: 1700000900,
      updatedAt: 1700000900,
    },
  ];

  const messagesBySession = {
    'sess-opencode': [
      { id: 'm-oc-1', sessionId: 'sess-opencode', role: 'user', content: 'Check Lean build targets with OpenCode.', createdAt: 1700001000 },
      { id: 'm-oc-2', sessionId: 'sess-opencode', role: 'assistant', content: 'OpenCode history remains readable even when runtime is downgraded.', createdAt: 1700001005 },
    ],
    'sess-mixed-complete': [
      { id: 'm-mc-1', sessionId: 'sess-mixed-complete', role: 'user', content: 'Compare turn totals.', createdAt: 1700001050 },
    ],
    'sess-mixed-unavailable': [
      { id: 'm-mu-1', sessionId: 'sess-mixed-unavailable', role: 'user', content: 'Canceled turn check.', createdAt: 1700001000 },
    ],
    'sess-oc-bd-complete': [
      { id: 'm-bd-1', sessionId: 'sess-oc-bd-complete', role: 'user', content: 'Verify new Bridge OpenCode breakdown marker.', createdAt: 1700000950 },
    ],
    'sess-oc-bd-mixed': [
      { id: 'm-bd-2', sessionId: 'sess-oc-bd-mixed', role: 'user', content: 'Compare new breakdown vs old Bridge OpenCode records.', createdAt: 1700000900 },
    ],
  };

  let failCreateOpenCode409 = false;
  const wsEmitRuntimeUnavailableFor = new Set();
  const createdSessionBodies = [];
  const wsConnections = [];
  const wsSentPrompts = [];
  const statsRequests = [];
  const socketsBySid = new Map();
  let createdSeq = 0;

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    if (path === '/api/me') {
      return route.fulfill({
        json: {
          user: { id: 'user-opencode-a', username: 'verifier', isAdmin: false, createdAt: 1, features: [] },
        },
      });
    }
    if (path === '/api/agents') {
      return route.fulfill({ json: { agents } });
    }
    if (path === '/api/sessions' && method === 'GET') {
      return route.fulfill({ json: { sessions } });
    }
    if (path === '/api/sessions' && method === 'POST') {
      const body = req.postDataJSON();
      createdSessionBodies.push(body);
      if (body.runtime === 'opencode' && failCreateOpenCode409) {
        return route.fulfill({
          status: 409,
          json: {
            code: 'CHAT_RUNTIME_UNAVAILABLE',
            message: 'opencode runtime is not available on this endpoint',
          },
        });
      }
      const id = `sess-created-${++createdSeq}`;
      const session = {
        id,
        agentId: body.agentId,
        title: body.title || 'New chat',
        ...(body.runtime ? { runtime: body.runtime } : {}),
        createdAt: 1700002000 + createdSeq,
        updatedAt: 1700002000 + createdSeq,
      };
      sessions = [session, ...sessions];
      messagesBySession[id] = [];
      return route.fulfill({ status: 201, json: { session } });
    }
    if (path.startsWith('/api/sessions/') && method === 'PATCH') {
      const sid = path.split('/')[3];
      const body = req.postDataJSON() || {};
      const existing = sessions.find((s) => s.id === sid);
      if (!existing) {
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'session not found' } });
      }
      const updated = { ...existing, title: body.title || existing.title, updatedAt: Math.floor(Date.now() / 1000) };
      sessions = sessions.map((s) => (s.id === sid ? updated : s));
      return route.fulfill({ json: { session: updated } });
    }
    if (path.endsWith('/messages')) {
      const sid = path.split('/')[3];
      return route.fulfill({ json: { messages: messagesBySession[sid] || [] } });
    }
    if (path.endsWith('/runs')) {
      return route.fulfill({ json: { runs: [] } });
    }
    if (path.endsWith('/stats') && path.startsWith('/api/sessions/')) {
      const sid = path.split('/')[3];
      statsRequests.push({ sid, cursor: url.searchParams.get('cursor') || '' });
      if (sid === 'sess-opencode') return route.fulfill({ json: openCodeStatsPage });
      if (sid === 'sess-mixed-complete') return route.fulfill({ json: mixedCompleteOpenCodePage });
      if (sid === 'sess-mixed-unavailable') return route.fulfill({ json: mixedUnavailableOpenCodePage });
      if (sid === 'sess-oc-bd-complete') return route.fulfill({ json: openCodeBreakdownCompletePage });
      if (sid === 'sess-oc-bd-mixed') return route.fulfill({ json: openCodeBreakdownMixedPage });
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
                message: 'opencode runtime is not available on this endpoint',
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
                runner: session?.runtime === 'opencode' || session?.runtime === 'antigravity' ? 'acp' : 'codex-app-server',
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
          wsSentPrompts.push({ sid: frame.sid, content: frame.payload?.content || '' });
          ws.send(
            JSON.stringify({
              type: 'status',
              sid,
              payload: { status: 'running', runId: 'run-oc-followup', promptId: frame.payload?.promptId || 'p-oc-fu' },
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
  // 1. DESKTOP (1440x900) — OpenCode badges, exact opencode-acp-turn accounting
  // =========================================================================
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('new-opencode-session-btn').waitFor({ state: 'visible' });
  await page.getByTestId('new-antigravity-session-btn').waitFor({ state: 'visible' });

  // Sidebar OpenCode badge + Header immutable badge + Status bar bound badge
  const ocRow = page.locator('[data-session-id="sess-opencode"]');
  await ocRow.getByTestId('session-runtime-pill').waitFor({ state: 'visible' });
  assert.equal((await ocRow.getByTestId('session-runtime-pill').innerText()).trim(), 'OpenCode');
  await page.getByTestId('chat-session-runtime-badge').waitFor({ state: 'visible' });
  assert.equal((await page.getByTestId('chat-session-runtime-badge').innerText()).trim(), 'OpenCode');
  assert.equal(await page.getByTestId('chat-session-runtime-badge').evaluate((el) => el.tagName), 'SPAN');
  await page.getByText('Runtime: OpenCode', { exact: true }).waitFor({ state: 'visible' });

  // Header capsule shows exact 58 (NO bogus ≥!)
  await waitUntil(async () => (await page.getByTestId('chat-usage-toggle').innerText()).trim() === '58', 'header capsule should display exact 58 for succeeded OpenCode turns');
  await fitsViewport('desktop-1440-closed');

  // Open Turn Usage Inspector
  await page.getByTestId('chat-usage-toggle').click();
  await page.getByTestId('chat-usage-panel').waitFor({ state: 'visible' });
  await fitsViewport('desktop-1440-open');

  // Partial-breakdown info banner (NOT lower-bound amber banner!)
  await page.getByTestId('chat-usage-partial-breakdown-banner').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-usage-lower-bound-banner').count(), 0, 'exact OpenCode totals must NOT show lower-bound banner');

  // KPIs: exact Total (58), prominent Total input (40) + Uncached input: —, Output (18) + incl. reasoning: —, Cache: —
  const kpiTotal = await page.getByTestId('chat-usage-kpi-total').innerText();
  assert.match(kpiTotal, /\b58\b/);
  assert.doesNotMatch(kpiTotal, /≥/, 'KPI Total for succeeded OpenCode turns must not have ≥');

  const kpiInput = await page.getByTestId('chat-usage-kpi-input').innerText();
  assert.match(kpiInput, /Total input/);
  assert.match(kpiInput, /\b40\b/);
  assert.doesNotMatch(kpiInput, /≥/, 'KPI Total input for succeeded OpenCode turns must not have ≥');
  assert.match(kpiInput, /Uncached input:\s*—/);

  const kpiOutput = await page.getByTestId('chat-usage-kpi-output').innerText();
  assert.match(kpiOutput, /\b18\b/);
  assert.doesNotMatch(kpiOutput, /≥/, 'KPI Output for succeeded OpenCode turns must not have ≥');
  assert.match(kpiOutput, /incl\. reasoning:\s*—/);

  const kpiCache = await page.getByTestId('chat-usage-kpi-cache').innerText();
  assert.match(kpiCache, /Cache read\s*—/);
  assert.match(kpiCache, /Cache write\s*—/);
  assert.doesNotMatch(kpiCache, /\b0\b/, 'KPI Cache must show —, NEVER 0 when null');

  // Desktop Table rows: OpenCode ACP, Partial, exact Total (16 & 42), Total input (11 & 29), Uncached/Cache/Reasoning = —
  const table = page.getByTestId('chat-usage-table');
  const ocRow1Text = await table.locator('tr[data-run-id="run-oc-1"]').innerText();
  assert.match(ocRow1Text, /OpenCode ACP/);
  assert.match(ocRow1Text, /Partial/);
  assert.match(ocRow1Text, /Total input 11/);
  assert.match(ocRow1Text, /\b5\b/);
  assert.match(ocRow1Text, /incl\. reasoning —/);
  assert.match(ocRow1Text, /\b16\b/);
  assert.doesNotMatch(ocRow1Text, /\b0\b/, 'OpenCode row must never fabricate 0 for null cache/reasoning');

  const ocRow2Text = await table.locator('tr[data-run-id="run-oc-2"]').innerText();
  assert.match(ocRow2Text, /OpenCode ACP/);
  assert.match(ocRow2Text, /claude-sonnet-4/);
  assert.match(ocRow2Text, /Total input 29/);
  assert.match(ocRow2Text, /\b42\b/);

  // Charts: Bar Breakdown (unclassified 11 + output 5 = 16; 29 + 13 = 42), Bar Total (solid bars, 0 dashed partial bars), Line Total
  await page.getByTestId('chat-usage-bar-chart').waitFor({ state: 'visible' });
  const barBox = await page.getByTestId('chat-usage-bar-chart').locator('svg').first().boundingBox();
  assert.ok(barBox && barBox.width >= 200 && barBox.height >= 150);
  assert.equal(await page.getByTestId('chat-usage-unavailable-bar').count(), 0);

  // Trigger chart tooltip on first OpenCode bar and verify exact 16 (no ≥) + missing breakdown fields
  const barChartRect = await page.getByTestId('chat-usage-bar-chart').locator('.recharts-surface').first().boundingBox();
  assert.ok(barChartRect);
  await page.mouse.move(barChartRect.x + barChartRect.width * 0.35, barChartRect.y + barChartRect.height * 0.5);
  await page.getByTestId('chat-usage-tooltip').waitFor({ state: 'visible' });
  const tooltipText = await page.getByTestId('chat-usage-tooltip').innerText();
  assert.match(tooltipText, /OpenCode ACP/);
  assert.match(tooltipText, /Total\s*16/);
  assert.doesNotMatch(tooltipText, /≥\s*16/, 'tooltip must display exact 16 without ≥ for succeeded OpenCode turn');
  assert.match(tooltipText, /Total input\s*11/);
  assert.match(tooltipText, /Uncached input\s*—/);
  assert.match(tooltipText, /Cache read\s*—/);
  assert.match(tooltipText, /Cache write\s*—/);
  assert.match(tooltipText, /Output\s*5/);
  assert.match(tooltipText, /Missing counters:.*Uncached input.*Cache read.*Cache write.*Reasoning/);

  await snap('desktop-1440-opencode-usage');

  // Bar Total mode -> exact total bars (ZERO dashed partial bars!)
  await page.getByTestId('chat-usage-series-total').click();
  assert.equal(await page.getByTestId('chat-usage-partial-bar').count(), 0, 'exact OpenCode totals should render solid Total bars, not dashed partial bars');

  // Line Total mode -> solid line curve renders cleanly
  await page.getByTestId('chat-usage-mode-line').click();
  await page.getByTestId('chat-usage-line-chart').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-usage-line-chart').locator('.recharts-line-curve').count(), 1);
  // Switch back to Bar Breakdown
  await page.getByTestId('chat-usage-mode-bar').click();
  await page.getByTestId('chat-usage-series-breakdown').click();

  // Copy CSV & JSON exports preserve null/"" for unreported fields and exact integers for reported fields
  await page.getByTestId('chat-usage-copy-csv').click();
  await waitUntil(async () => (await page.evaluate(() => window.__copiedTexts.length)) === 1);
  const csvOut = await page.evaluate(() => window.__copiedTexts[0]);
  const csvLines = csvOut.split('\n');
  assert.equal(csvLines.length, 3);
  assert.match(csvLines[2], /,opencode-acp-turn,,partial,11,,,,5,,16$/);

  await page.getByTestId('chat-usage-copy-json').click();
  await waitUntil(async () => (await page.evaluate(() => window.__copiedTexts.length)) === 2);
  const jsonOut = JSON.parse(await page.evaluate(() => window.__copiedTexts[1]));
  assert.equal(jsonOut.turns[1].source, 'opencode-acp-turn');
  assert.equal(jsonOut.turns[1].tokens.inputTokens, 11);
  assert.equal(jsonOut.turns[1].tokens.inputUncachedTokens, null);
  assert.equal(jsonOut.turns[1].tokens.cacheReadTokens, null);
  assert.equal(jsonOut.turns[1].tokens.cacheWriteTokens, null);
  assert.equal(jsonOut.turns[1].tokens.outputTokens, 5);
  assert.equal(jsonOut.turns[1].tokens.reasoningTokens, null);
  assert.equal(jsonOut.turns[1].tokens.totalTokens, 16);

  // Mixed Codex complete + OpenCode succeeded -> exact Total 131 (no ≥), breakdown-only partial banner
  await page.locator('[data-session-id="sess-mixed-complete"] button').first().click();
  await waitUntil(async () => (await page.getByTestId('chat-usage-kpi-total').innerText()).includes('131'));
  assert.doesNotMatch(await page.getByTestId('chat-usage-kpi-total').innerText(), /≥/);
  await page.getByTestId('chat-usage-partial-breakdown-banner').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('chat-usage-kpi-input').innerText(), /Total input:\s*111/);
  assert.match(await page.getByTestId('chat-usage-kpi-output').innerText(), /\b15\b/);
  assert.doesNotMatch(await page.getByTestId('chat-usage-kpi-output').innerText(), /≥\s*15/);

  // Mixed OpenCode succeeded + unavailable canceled -> lower-bound Total ≥ 16 and lower-bound banner!
  await page.locator('[data-session-id="sess-mixed-unavailable"] button').first().click();
  await waitUntil(async () => (await page.getByTestId('chat-usage-kpi-total').innerText()).includes('≥ 16'));
  await page.getByTestId('chat-usage-lower-bound-banner').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-usage-partial-breakdown-banner').count(), 0);
  assert.equal((await page.getByTestId('chat-usage-toggle').innerText()).trim(), '≥ 16');

  // New Bridge breakdown=true complete OpenCode session: real 0s + positive cache/reasoning, Complete state, NO partial banner!
  await page.locator('[data-session-id="sess-oc-bd-complete"] button').first().click();
  await waitUntil(async () => (await page.getByTestId('chat-usage-kpi-total').innerText()).includes('5,265'));
  assert.doesNotMatch(await page.getByTestId('chat-usage-kpi-total').innerText(), /≥/);
  assert.equal(await page.getByTestId('chat-usage-partial-breakdown-banner').count(), 0);
  assert.equal(await page.getByTestId('chat-usage-lower-bound-banner').count(), 0);
  const bdCompleteCacheText = await page.getByTestId('chat-usage-kpi-cache').innerText();
  assert.match(bdCompleteCacheText, /Cache read\s*40/);
  assert.match(bdCompleteCacheText, /Cache write\s*5/);
  assert.doesNotMatch(bdCompleteCacheText, /≥/);
  const bdCompleteOutputText = await page.getByTestId('chat-usage-kpi-output').innerText();
  assert.match(bdCompleteOutputText, /\b52\b/);
  assert.match(bdCompleteOutputText, /incl\. reasoning:\s*32/);
  assert.doesNotMatch(bdCompleteOutputText, /≥/);
  const bdReasoningRowText = await page.locator('[data-testid="chat-usage-table"] tr[data-run-id="run-oc-bd-reasoning"]').innerText();
  assert.match(bdReasoningRowText, /Complete/);
  assert.match(bdReasoningRowText, /5,148\s+0\s+0\s+49/);
  assert.match(bdReasoningRowText, /incl\. reasoning 32/);
  const bdCacheRowText = await page.locator('[data-testid="chat-usage-table"] tr[data-run-id="run-oc-bd-cache"]').innerText();
  assert.match(bdCacheRowText, /Complete/);
  assert.match(bdCacheRowText, /20\s+40\s+5\s+3/);
  assert.match(bdCacheRowText, /incl\. reasoning 0/);

  // Compact desktop 1024x768 check with complete OpenCode breakdown inspector open
  await page.setViewportSize({ width: 1024, height: 768 });
  await fitsViewport('desktop-1024x768-opencode-breakdown');
  await page.setViewportSize({ width: 1440, height: 900 });

  // Mixed New Bridge breakdown complete + unexplained balance + Old Bridge 20/3/28 partial:
  // exact Total 5,321 (no ≥), partial breakdown banner, lower-bound ≥ on input/output/cache/reasoning KPIs!
  await page.locator('[data-session-id="sess-oc-bd-mixed"] button').first().click();
  await waitUntil(async () => (await page.getByTestId('chat-usage-kpi-total').innerText()).includes('5,321'));
  assert.doesNotMatch(await page.getByTestId('chat-usage-kpi-total').innerText(), /≥/);
  await page.getByTestId('chat-usage-partial-breakdown-banner').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('chat-usage-kpi-input').innerText(), /Total input:\s*≥ 5,228/);
  assert.match(await page.getByTestId('chat-usage-kpi-output').innerText(), /≥ 55/);
  assert.match(await page.getByTestId('chat-usage-kpi-cache').innerText(), /Cache read\s*≥ 40/);
  const oldRowText = await page.locator('[data-testid="chat-usage-table"] tr[data-run-id="run-oc-old-28"]').innerText();
  assert.match(oldRowText, /Partial/);
  assert.match(oldRowText, /Total input 20/);
  assert.match(oldRowText, /\b28\b/);
  const unexplainedRowText = await page.locator('[data-testid="chat-usage-table"] tr[data-run-id="run-oc-bd-unexplained"]').innerText();
  assert.match(unexplainedRowText, /Partial/);
  assert.match(unexplainedRowText, /\b20\b/);
  assert.match(unexplainedRowText, /\b28\b/);

  await page.getByTestId('chat-usage-close').click();

  // =========================================================================
  // 2. R8 Continuity on OpenCode Follow-up + Explicit Creation
  // =========================================================================
  await page.locator('[data-session-id="sess-opencode"] button').first().click();
  await waitUntil(async () => (await page.getByText('opencode-thread-901').isVisible()));
  const createsBeforeFollowup = createdSessionBodies.length;
  const statsBeforeFollowup = statsRequests.filter((r) => r.sid === 'sess-opencode').length;
  const chatInput = page.locator('textarea:visible').first();
  await chatInput.fill('Follow up on existing OpenCode thread');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await waitUntil(() => wsSentPrompts.length === 1, 'follow-up prompt not sent over WS');
  assert.equal(wsSentPrompts[0].sid, 'sess-opencode', 'follow-up MUST reuse exact existing OpenCode sid');
  assert.equal(createdSessionBodies.length, createsBeforeFollowup, 'follow-up MUST NEVER auto-create a new session');

  // Complete follow-up turn -> remoteThreadId preserved + usage auto-refreshes
  openCodeStatsPage = {
    ...openCodeStatsPage,
    turns: [
      {
        runId: 'run-oc-3',
        promptId: 'p-oc-fu',
        status: 'succeeded',
        createdAt: 1700001300,
        finishedAt: 1700001304,
        model: 'claude-sonnet-4',
        source: 'opencode-acp-turn',
        usageState: 'partial',
        tokens: {
          inputTokens: 15,
          inputUncachedTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          outputTokens: 7,
          reasoningTokens: null,
          totalTokens: 22,
        },
      },
      ...openCodeStatsPage.turns,
    ],
    summary: {
      turnCount: 3,
      unknownTurnCount: 0,
      partialTurnCount: 3,
      knownTokens: {
        inputTokens: 55,
        inputUncachedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: 25,
        reasoningTokens: null,
        totalTokens: 80,
      },
    },
  };
  socketsBySid.get('sess-opencode').send(
    JSON.stringify({
      type: 'prompt_complete',
      sid: 'sess-opencode',
      payload: { runId: 'run-oc-3', remoteThreadId: 'opencode-thread-901', content: 'Follow-up complete.' },
    }),
  );
  await waitUntil(() => statsRequests.filter((r) => r.sid === 'sess-opencode').length > statsBeforeFollowup);
  await waitUntil(async () => (await page.getByTestId('chat-usage-toggle').innerText()).trim() === '80');
  await page.getByText('opencode-thread-901').waitFor({ state: 'visible' });

  // Explicit + New OpenCode sends runtime: 'opencode'; + New Session omits runtime
  await page.getByTestId('new-opencode-session-btn').click();
  await waitUntil(() => createdSessionBodies.length === 1);
  assert.equal(createdSessionBodies[0].runtime, 'opencode');
  assert.equal((await page.getByTestId('chat-session-runtime-badge').innerText()).trim(), 'OpenCode');

  await page.getByTestId('new-default-session-btn').click();
  await waitUntil(() => createdSessionBodies.length === 2);
  assert.equal('runtime' in createdSessionBodies[1], false, 'default chat creation must omit runtime');

  // =========================================================================
  // 3. 3-Gate Rejection Matrix, Empty-State Picker, Keyboard Nav & 409 Handling
  // =========================================================================
  const agentSelect = page.locator('header select').first();
  for (const agentId of [
    'agent-discovery-only',
    'agent-bad-approval',
    'agent-no-browser-approval',
    'agent-disabled-flag',
    'agent-offline',
  ]) {
    await agentSelect.selectOption(agentId);
    await waitUntil(async () => (await page.getByTestId('new-opencode-session-btn').count()) === 0, `${agentId} must hide + New OpenCode`);
    assert.equal(await page.getByTestId('chat-runtime-picker').count(), 0, `${agentId} must hide empty-state runtime picker`);
  }

  // OpenCode-only empty machine -> ChatRuntimePicker shows Default + OpenCode (NOT Antigravity!)
  await agentSelect.selectOption('agent-opencode-only');
  await page.getByTestId('chat-runtime-picker').waitFor({ state: 'visible' });
  await page.getByTestId('chat-runtime-option-default').waitFor({ state: 'visible' });
  await page.getByTestId('chat-runtime-option-opencode').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('chat-runtime-option-antigravity').count(), 0);
  assert.equal(await page.getByTestId('new-antigravity-session-btn').count(), 0);
  await page.getByTestId('new-opencode-session-btn').waitFor({ state: 'visible' });

  // Keyboard navigation across ChatRuntimePicker options
  await page.getByTestId('chat-runtime-option-default').focus();
  await page.keyboard.press('Tab');
  const focusedTestId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  assert.equal(focusedTestId, 'chat-runtime-option-opencode', 'Tab should move keyboard focus to OpenCode option');
  await page.keyboard.press('Space');
  assert.equal(await page.getByTestId('chat-runtime-option-opencode').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByTestId('chat-runtime-option-default').getAttribute('aria-pressed'), 'false');

  // 409 CHAT_RUNTIME_UNAVAILABLE on OpenCode create -> OpenCode-accurate error, draft preserved, NO fallback
  await chatInput.fill('Preserve my OpenCode draft on 409');
  failCreateOpenCode409 = true;
  const before409Creates = createdSessionBodies.length;
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByTestId('chat-runtime-create-error').waitFor({ state: 'visible' });
  const createErrText = await page.getByTestId('chat-runtime-create-error').innerText();
  assert.match(createErrText, /OpenCode/, '409 create error must mention OpenCode');
  assert.doesNotMatch(createErrText, /Antigravity/, '409 create error must NEVER mislabel OpenCode as Antigravity');
  assert.equal(createdSessionBodies.length, before409Creates + 1, '409 must NOT fallback to default session creation');
  assert.equal(createdSessionBodies.at(-1).runtime, 'opencode');
  assert.equal(await chatInput.inputValue(), 'Preserve my OpenCode draft on 409', 'draft must survive 409');
  failCreateOpenCode409 = false;

  // Capability disappears while OpenCode is selected -> pendingRuntime resets cleanly to default
  agents = agents.map((a) =>
    a.id === 'agent-opencode-only' ? { ...a, capabilities: { runner: 'codex-app-server' } } : a,
  );
  await page.locator('header button[aria-label="Refresh"]').first().click();
  await waitUntil(async () => (await page.getByTestId('chat-runtime-picker').count()) === 0, 'picker should hide after OpenCode cap drops');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await waitUntil(() => createdSessionBodies.length === before409Creates + 2);
  assert.equal('runtime' in createdSessionBodies.at(-1), false, 'reset pendingRuntime must omit runtime on subsequent default send');

  // =========================================================================
  // 4. Downgrade & Offline Recovery on Existing OpenCode Session
  // =========================================================================
  await agentSelect.selectOption('agent-both');
  // Downgrade agent-both to discovery-only + WS CHAT_RUNTIME_UNAVAILABLE on sess-opencode
  agents = agents.map((a) =>
    a.id === 'agent-both'
      ? { ...a, capabilities: { runner: 'codex-app-server', runtimeDiscovery: { version: 1, detected: ['opencode'] } } }
      : a,
  );
  wsEmitRuntimeUnavailableFor.add('sess-opencode');
  const beforeDowngradeCreates = createdSessionBodies.length;
  await page.locator('[data-session-id="sess-opencode"] button').first().click();
  await page.getByTestId('chat-runtime-unavailable-banner').waitFor({ state: 'visible' });
  const bannerText = await page.getByTestId('chat-runtime-unavailable-banner').innerText();
  assert.match(bannerText, /OpenCode/, 'downgrade banner must name OpenCode');
  assert.doesNotMatch(bannerText, /Antigravity/, 'downgrade banner must NEVER mislabel OpenCode as Antigravity');
  await page.getByText('OpenCode history remains readable even when runtime is downgraded.', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true, 'Send must be disabled while OpenCode unavailable');
  assert.equal(createdSessionBodies.length, beforeDowngradeCreates, 'downgrade must never auto-create replacement session');

  // Usage inspector stays readable during downgrade
  await page.getByTestId('chat-usage-toggle').click();
  await page.getByTestId('chat-usage-panel').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('chat-usage-kpi-total').innerText(), /\b80\b/);
  await page.getByTestId('chat-usage-close').click();

  // Offline agent on OpenCode session -> OpenCode title + offline body (still NEVER Antigravity)
  wsEmitRuntimeUnavailableFor.delete('sess-opencode');
  agents = agents.map((a) =>
    a.id === 'agent-both' ? makeAgent('agent-both', 'Dual ACP Workstation', { online: false }) : a,
  );
  await page.getByTestId('chat-runtime-reconnect-btn').click();
  await waitUntil(async () => (await page.getByTestId('chat-runtime-unavailable-banner').innerText()).includes('currently offline'));
  const offlineBannerText = await page.getByTestId('chat-runtime-unavailable-banner').innerText();
  assert.match(offlineBannerText, /OpenCode/);
  assert.doesNotMatch(offlineBannerText, /Antigravity/);

  // Restore online + OpenCode capability -> Refresh & reconnect restores exact same sid!
  agents = agents.map((a) =>
    a.id === 'agent-both' ? makeAgent('agent-both', 'Dual ACP Workstation') : a,
  );
  const wsBeforeRestore = wsConnections.filter((c) => c.sid === 'sess-opencode').length;
  await page.getByTestId('chat-runtime-reconnect-btn').click();
  await waitUntil(() => wsConnections.filter((c) => c.sid === 'sess-opencode').length > wsBeforeRestore);
  await waitUntil(async () => (await page.getByTestId('chat-runtime-unavailable-banner').count()) === 0, 'banner should clear after OpenCode capability restores');
  assert.equal(createdSessionBodies.length, beforeDowngradeCreates);

  // =========================================================================
  // 5. Mobile Viewports (390x844 & 390x400) — Drawer, Expandable OpenCode Cards, Overflow
  // =========================================================================
  await page.setViewportSize({ width: 390, height: 844 });
  await fitsViewport('mobile-390x844-closed');
  const toggleBox = await page.getByTestId('chat-usage-toggle').boundingBox();
  assert.ok(toggleBox && toggleBox.width >= 48 && toggleBox.height >= 48, `mobile toggle target < 48px: ${JSON.stringify(toggleBox)}`);
  assert.equal((await page.getByTestId('chat-usage-toggle').innerText()).trim(), '80');

  // Open mobile Turn Usage drawer
  await page.getByTestId('chat-usage-toggle').click();
  const mobileDialog = page.locator('#chat-usage-inspector[role="dialog"]');
  await mobileDialog.waitFor({ state: 'visible' });
  await fitsViewport('mobile-390x844-drawer');
  await page.getByTestId('chat-usage-partial-breakdown-banner').waitFor({ state: 'visible' });

  // Expand OpenCode turn #1 mobile card and verify exact totals + honest — for null breakdown fields
  const mobileCards = page.getByTestId('chat-usage-mobile-cards');
  await mobileCards.waitFor({ state: 'visible' });
  const ocCard = mobileCards.locator('article[data-run-id="run-oc-1"]');
  const ocCardBtn = ocCard.locator('button').first();
  await ocCardBtn.click();
  await waitUntil(async () => (await ocCardBtn.getAttribute('aria-expanded')) === 'true');
  const ocCardText = await ocCard.innerText();
  assert.match(ocCardText, /OpenCode ACP/);
  assert.match(ocCardText, /Partial/);
  assert.match(ocCardText, /Total input\s*11/);
  assert.match(ocCardText, /Uncached input:\s*—/);
  assert.match(ocCardText, /Output\s*5/);
  assert.match(ocCardText, /incl\. reasoning —/);
  assert.match(ocCardText, /Cache read\s*—/);
  assert.match(ocCardText, /Cache write\s*—/);
  assert.match(ocCardText, /\b16\b/);
  assert.doesNotMatch(ocCardText, /\b0\b/, 'mobile OpenCode card must show —, never 0 for null counters');

  await ocCard.scrollIntoViewIfNeeded();
  await snap('mobile-390-opencode-usage');

  // Escape closes mobile drawer
  await page.keyboard.press('Escape');
  await waitUntil(async () => (await mobileDialog.count()) === 0, 'Escape did not close mobile drawer');

  // Short viewport 390x400 with downgrade banner -> zero overflow and >= 120px transcript height
  agents = agents.map((a) =>
    a.id === 'agent-both' ? { ...a, capabilities: { runner: 'codex-app-server' } } : a,
  );
  wsEmitRuntimeUnavailableFor.add('sess-opencode');
  await page.setViewportSize({ width: 390, height: 400 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('chat-runtime-unavailable-banner').waitFor({ state: 'visible' });
  await fitsViewport('mobile-390x400-banner');
  const transcriptHeight = await page
    .locator('main > div.relative.flex-1.min-h-0')
    .evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(transcriptHeight >= 120, `390x400 transcript height < 120px: ${transcriptHeight}`);

  assert.deepEqual(pageErrors, [], `unexpected pageerrors: ${pageErrors.join('\n')}`);
  assert.deepEqual(consoleWarnings, [], `unexpected console errors / Recharts warnings: ${consoleWarnings.join('\n')}`);
  console.log(
    'opencode-chat-browser-check PASS: OpenCode 3-gate capability & discovery rejection, sidebar/picker/keyboard nav, 409 OpenCode copy & draft survival, R8 follow-up continuity, downgrade/offline recovery, opencode-acp-turn exact totals & honest null cache/reasoning across KPIs/table/mobile cards/charts/tooltip/CSV+JSON, desktop 1440 & mobile 390x844+390x400.',
  );
} catch (error) {
  if (page && !page.isClosed()) {
    console.error('opencode-chat-browser-check FAILURE:', {
      url: page.url(),
      pageErrors,
      consoleWarnings,
      body: (await page.locator('body').innerText().catch(() => '')).slice(0, 6000),
    });
  }
  throw error;
} finally {
  await browser.close();
  await stopViteServer();
}
