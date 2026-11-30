import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { isolatedHubEnv } from './scripts/isolated-hub-env.mjs';

// LIVE REAL-HUB + SQLITE E2E SMOKE SUITE (with MOCKED reverse-WS Fixture Bridges):
// - REAL: Freshly compiled Go Hub binary from the local Go source tree (compiled into /tmp)
// - REAL: Isolated temp SQLite database, temp YAML config, cookie auth, HTTP API, WS router,
//         Action Inbox, server-attested deliveryCandidate, keyed requestId + SQLite receipt replay
// - FRONTEND:
//   * Default: Production frontend bundle (`vite build --outDir /tmp/.../dist`) served via ephemeral HTTP+WS proxy
//   * USE_EMBEDDED_STATIC=1: Served DIRECTLY from compiled real Go Hub's embedded `internal/web/static/` (zero proxy!)
// - MOCKED BRIDGES: 2 deterministic reverse-WebSocket fixture Bridges (no real LLM/CLI calls):
//   * Machine A: PB-11 v2+ Bridge (`durableTaskGraph: true`, `projectTasks: 2`, 3-runtime template, orchestration + chat + inbox sync handlers)
//   * Machine B: PB-11 legacy v1 Bridge (`durableTaskGraph: true`, `projectTasks: 1`)
// NEVER writes to production data, real user accounts, or repository source files.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHARED_GO_TREE = process.env.PROJECT_WORK_HUB_SOURCE_DIR || path.resolve(__dirname, '..');
const USE_EMBEDDED_STATIC = !['0', 'false'].includes(process.env.USE_EMBEDDED_STATIC);
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';

const VERIFIED_HEAD_V1 = 'a1'.repeat(20);
const WRONG_HEAD_UNVERIFIED = 'c3'.repeat(20);
const VERIFIED_SOURCE_DIGEST = 'b2'.repeat(32);

function resolveGoBin() {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    process.env.PROJECT_WORK_GO_BIN,
    '/usr/local/go/bin/go',
    '/tmp/proofbuddy-tools.yBQahrFc/golang.org/toolchain@v0.0.1-go1.25.7.linux-arm64/bin/go',
    ...pathDirs.map((dir) => path.join(dir, 'go')),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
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
      } catch {
        // Already exited.
      }
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}


async function buildTempHubBinary(binPath) {
  const goBin = resolveGoBin();
  if (goBin !== 'go') {
    assert.ok(existsSync(goBin), `Go toolchain binary not found at ${goBin}`);
  }
  assert.ok(existsSync(path.join(SHARED_GO_TREE, 'go.mod')), `Shared Go tree not found at ${SHARED_GO_TREE}`);
  await execFileAsync(goBin, ['build', '-o', binPath, '.'], {
    cwd: SHARED_GO_TREE,
    env: { ...process.env, CGO_ENABLED: '0' },
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function buildFrontendBundle(distDir) {
  const viteBin = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');
  await execFileAsync(process.execPath, [viteBin, 'build', '--outDir', distDir, '--emptyOutDir'], {
    cwd: __dirname,
    env: { ...process.env, BROWSER: 'none' },
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function writeTempHubConfig(configDir, { hubPort, proxyPort, dbPath, jwtSecret }) {
  await mkdir(configDir, { recursive: true });
  const allowedOrigins = [
    `    - http://127.0.0.1:${hubPort}`,
    `    - http://localhost:${hubPort}`,
  ];
  if (proxyPort) {
    allowedOrigins.push(`    - http://127.0.0.1:${proxyPort}`);
    allowedOrigins.push(`    - http://localhost:${proxyPort}`);
  }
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
    '    orchestration-plan-workspace: "off"',
    '  allowed_origins:',
    ...allowedOrigins,
    'auth:',
    `  jwt_secret: ${JSON.stringify(jwtSecret)}`,
    '  access_token_ttl: 24h',
    '  registration:',
    '    enabled: false',
    '    require_turnstile: true',
    'observability:',
    '  log_level: warn',
    '  log_format: console',
    'automation:',
    '  enabled: false',
    '',
  ].join('\n');
  await writeFile(path.join(configDir, 'smoke.yaml'), yaml, 'utf8');
}

async function seedHubUser(binPath, env, tempDir, username, password) {
  await execFileAsync(binPath, ['user', '--username', username, '--password', password], {
    cwd: tempDir,
    env,
    maxBuffer: 4 * 1024 * 1024,
  });
}

async function startRealHub(binPath, env, tempDir, hubPort) {
  const logs = [];
  const child = spawn(binPath, ['hub'], {
    cwd: tempDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  const hubURL = `http://127.0.0.1:${hubPort}`;
  try {
    await waitUntil(async () => {
      if (child.exitCode !== null) {
        throw new Error(`Hub exited early (${child.exitCode}): ${logs.join('')}`);
      }
      try {
        const res = await fetch(`${hubURL}/health`);
        return res.ok;
      } catch {
        return false;
      }
    }, `Real Hub failed to become healthy on ${hubURL}`, 30000);
  } catch (err) {
    await stopChild(child);
    throw err;
  }
  return {
    hubURL,
    logs,
    stop: () => stopChild(child),
  };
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

async function startStaticAndHubProxy(proxyPort, hubPort, distDir) {
  const isHubPath = (urlPath = '/') =>
    urlPath === '/health' || urlPath.startsWith('/api/') || urlPath.startsWith('/ws/');
  const activeSockets = new Set();
  const distRoot = path.resolve(distDir);
  const indexHtmlPath = path.join(distRoot, 'index.html');

  const server = http.createServer(async (req, res) => {
    const reqUrl = req.url || '/';
    if (isHubPath(reqUrl)) {
      const headers = { ...req.headers, host: `127.0.0.1:${hubPort}` };
      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: hubPort,
          method: req.method,
          path: reqUrl,
          headers,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
        },
      );
      proxyReq.on('error', (err) => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
        res.end(`proxy error: ${err.message}`);
      });
      req.pipe(proxyReq);
      return;
    }

    try {
      const parsed = new URL(reqUrl, `http://127.0.0.1:${proxyPort}`);
      const rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
      const candidate = path.resolve(distRoot, rel || 'index.html');
      let target = indexHtmlPath;
      if (candidate === distRoot || candidate.startsWith(`${distRoot}${path.sep}`)) {
        try {
          const st = await stat(candidate);
          if (st.isFile()) target = candidate;
        } catch {
          // SPA fallback to index.html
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

  server.on('upgrade', (req, clientSocket, head) => {
    const upstream = net.connect(hubPort, '127.0.0.1', () => {
      const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        if (key.toLowerCase() === 'host') {
          headerLines.push(`Host: 127.0.0.1:${hubPort}`);
        } else {
          headerLines.push(`${key}: ${value}`);
        }
      }
      upstream.write(`${headerLines.join('\r\n')}\r\n\r\n`);
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    activeSockets.add(clientSocket);
    activeSockets.add(upstream);
    const cleanup = () => {
      activeSockets.delete(clientSocket);
      activeSockets.delete(upstream);
      clientSocket.destroy();
      upstream.destroy();
    };
    upstream.on('error', cleanup);
    clientSocket.on('error', cleanup);
    upstream.on('close', () => activeSockets.delete(upstream));
    clientSocket.on('close', () => activeSockets.delete(clientSocket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(proxyPort, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${proxyPort}`,
    async stop() {
      for (const sock of activeSockets) {
        try {
          sock.destroy();
        } catch {
          // Ignore shutdown races.
        }
      }
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function loginApi(baseURL, username, password) {
  const res = await fetch(`${baseURL}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `login failed for ${username}: ${res.status} ${text}`);
  const cookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
  const accessCookie = cookies
    .map((entry) => entry.split(';')[0])
    .find((pair) => pair.startsWith('cb_access='));
  assert.ok(accessCookie, `missing cb_access cookie in login response for ${username}`);
  return { cookie: accessCookie, body: JSON.parse(text) };
}

async function apiJson(baseURL, cookie, pathname, options = {}) {
  const headers = {
    ...(cookie ? { cookie } : {}),
    ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${baseURL}${pathname}`, {
    method: options.method || 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function registerFixtureBridge(
  hubURL,
  hubPort,
  ownerCookie,
  { name, machineId, hostname, workingDirs, capabilities, getVerifiedHead },
) {
  const tokenRes = await apiJson(hubURL, ownerCookie, '/api/bridge-tokens', {
    method: 'POST',
    body: { label: name, name },
  });
  assert.equal(tokenRes.status, 201, `mint bridge token failed: ${tokenRes.status} ${tokenRes.text}`);
  const enrollToken = tokenRes.json?.token;
  assert.ok(enrollToken, 'bridge token response missing token');

  const wsURL = `ws://127.0.0.1:${hubPort}/api/agents/connect?token=${encodeURIComponent(enrollToken)}`;
  const ws = new WebSocket(wsURL);

  const dispatchedOrchestrations = [];
  const receivedChatPrompts = [];

  const registered = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`fixture bridge ${name} timed out waiting for registered`)), 15000);
    ws.addEventListener('error', (err) => {
      clearTimeout(timeout);
      reject(new Error(`fixture bridge ${name} WebSocket error: ${err?.message || 'unknown'}`));
    });
    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          type: 'register',
          payload: {
            name,
            machineId,
            hostname,
            version: 'qa-smoke-2',
            workingDirs,
            capabilities,
          },
        }),
      );
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'registered') {
        clearTimeout(timeout);
        resolve(msg.payload);
        return;
      }
      if (msg.type === 'error') {
        clearTimeout(timeout);
        reject(new Error(`fixture bridge ${name} register rejected: ${JSON.stringify(msg.payload)}`));
        return;
      }
      if (msg.type === 'heartbeat') {
        try {
          ws.send(JSON.stringify({ type: 'heartbeat', payload: { ts: Math.floor(Date.now() / 1000) } }));
        } catch {
          // Ignore closing race.
        }
        return;
      }

      // Answer Action Inbox / automation interaction sync probes immediately so GET /api/inbox never stalls on active runs
      if (msg.type === 'approval_sync') {
        const payload = msg.payload || {};
        ws.send(
          JSON.stringify({
            type: 'approval_snapshot',
            payload: {
              runId: payload.runId || '',
              syncId: payload.syncId || '',
              instanceId: payload.instanceId || machineId,
              requests: [],
              receipts: [],
            },
          }),
        );
        return;
      }

      if (msg.type === 'user_input_sync') {
        const payload = msg.payload || {};
        ws.send(
          JSON.stringify({
            type: 'user_input_snapshot',
            payload: {
              runId: payload.runId || '',
              syncId: payload.syncId || '',
              instanceId: payload.instanceId || machineId,
              revision: 0,
              requests: [],
            },
          }),
        );
        return;
      }

      // Real durable task graph orchestration handler (mirrors internal/hub/project_work_test.go:154-262)
      if (msg.type === 'orchestration_start') {
        const payload = msg.payload || {};
        dispatchedOrchestrations.push(payload);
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
        const cwd = payload.cwd || workingDirs[0];
        const sendEvent = (eventPayload) => {
          ws.send(JSON.stringify({ type: 'orchestration_event', payload: eventPayload }));
        };

        // Emit run.start -> optional reviewer command.end -> run.end cleanly on short async delay
        setTimeout(() => {
          sendEvent({ runId: payload.runId, kind: 'run.start', task: ref });
          const nativeBinding = {
            runtime: node.runtime || 'codex',
            slot: node.workerSlot || node.name,
            sessionId: `native-${node.name}-${payload.promptSeq || 1}`,
            cwd,
          };
          if (node.name === 'review' || node.role === 'reviewer') {
            const cmdId = `qa-verify-cmd-${payload.promptSeq || 1}`;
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
            const verifiedHead = typeof getVerifiedHead === 'function' ? getVerifiedHead(payload) : VERIFIED_HEAD_V1;
            const runEndData = {
              terminalReason: 'verified-early',
              verifierVerdict: { status: 'pass', reason: 'Independent reviewer checks passed' },
              nativeBinding,
              ...(payload.projectTask
                ? {
                    projectVerification: {
                      task: payload.projectTask,
                      promptSeq: payload.promptSeq,
                      gitHead: verifiedHead,
                      sourceDigest: VERIFIED_SOURCE_DIGEST,
                      reviewerCommandIds: [cmdId],
                    },
                  }
                : {}),
            };
            sendEvent({
              runId: payload.runId,
              kind: 'run.end',
              task: ref,
              content: `Verified reviewer handoff for prompt #${payload.promptSeq || 1}`,
              runEndData,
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
        return;
      }

      // Real ordinary chat session handler for Default Assistant / Chat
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
        receivedChatPrompts.push({ sid, payload });
        const remoteThreadId = 'native-asst-live-thread-1';
        setTimeout(() => {
          ws.send(
            JSON.stringify({
              type: 'session_opened',
              sid,
              payload: { runner: 'codex', remoteThreadId },
            }),
          );
          ws.send(
            JSON.stringify({
              type: 'session_update',
              sid,
              payload: {
                delta: 'Live assistant verified: ',
                runId: payload.runId,
                promptId: payload.promptId,
              },
            }),
          );
          ws.send(
            JSON.stringify({
              type: 'prompt_complete',
              sid,
              payload: {
                content: `Live assistant verified: ${payload.content}`,
                remoteThreadId,
                runId: payload.runId,
                promptId: payload.promptId,
              },
            }),
          );
        }, 30);
      }
    });
  });

  const agentId = registered.agentId;
  assert.ok(agentId, `fixture bridge ${name} did not receive agentId`);

  return {
    agentId,
    dispatchedOrchestrations,
    receivedChatPrompts,
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        ws.addEventListener(
          'close',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
        try {
          ws.close();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    },
  };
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

async function assertSurfaceButtonsVisibleNoTruncation(page, testIds, label) {
  const report = await page.evaluate((ids) => {
    return ids.map((id) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!el) return { id, missing: true };
      const rect = el.getBoundingClientRect();
      const span = el.querySelector('span');
      return {
        id,
        missing: false,
        visible: rect.width > 0 && rect.height > 0,
        btnScrollWidth: Math.ceil(el.scrollWidth),
        btnClientWidth: Math.ceil(el.clientWidth),
        spanScrollWidth: span ? Math.ceil(span.scrollWidth) : 0,
        spanClientWidth: span ? Math.ceil(span.clientWidth) : 0,
      };
    });
  }, testIds);
  for (const item of report) {
    assert.ok(!item.missing && item.visible, `${label}: surface control ${item.id} missing/hidden: ${JSON.stringify(item)}`);
    assert.ok(
      item.btnScrollWidth <= item.btnClientWidth + 1 && item.spanScrollWidth <= item.spanClientWidth + 1,
      `${label}: surface control ${item.id} truncated: ${JSON.stringify(item)}`,
    );
  }
}

async function main() {
  const frontendModeLabel = USE_EMBEDDED_STATIC
    ? 'REAL EMBEDDED STATIC (internal/web/static served directly by compiled Go Hub)'
    : 'TEMP VITE BUNDLE + PROXY';
  console.log(
    `[REAL HUB+SQLITE | MOCKED BRIDGES] Starting isolated E2E smoke test (${frontendModeLabel})...`,
  );
  const screenshotDir = process.env.WORK_QA_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'proofbuddy-exec-asst-live-'));
  const binPath = path.join(tempDir, 'codex-bridge');
  const distDir = path.join(tempDir, 'dist');
  const configDir = path.join(tempDir, 'configs');
  const dbPath = path.join(tempDir, 'smoke.db');
  const repoA = path.join(tempDir, 'repo-v2-alpha');
  const repoB = path.join(tempDir, 'repo-v1-legacy');

  let hub = null;
  let proxy = null;
  let browser = null;
  const bridges = [];

  const pageErrors = [];
  const unexpectedConsoleErrors = [];
  const observedNonOkResponses = [];
  let expectedStatuses = new Set();

  const withExpectedHttpStatuses = async (statuses, fn) => {
    const prev = expectedStatuses;
    expectedStatuses = new Set(statuses);
    try {
      const result = await fn();
      // Allow Chromium to flush async network console error logs before restoring filter.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    } finally {
      expectedStatuses = prev;
    }
  };

  const saveShot = async (page, filename) => {
    if (!screenshotDir) return;
    const outPath = path.join(screenshotDir, filename);
    await page.screenshot({ path: outPath, fullPage: false });
    console.log(`[REAL HUB+SQLITE] Saved screenshot: ${outPath}`);
  };

  try {
    await Promise.all([mkdir(repoA, { recursive: true }), mkdir(repoB, { recursive: true })]);

    const hubPort = await findFreePort();
    const proxyPort = USE_EMBEDDED_STATIC ? 0 : await findFreePort();
    const jwtSecret = crypto.randomBytes(32).toString('hex');

    if (USE_EMBEDDED_STATIC) {
      console.log(
        '[REAL HUB+SQLITE] Compiling real Go Hub binary (with embedded internal/web/static) into temp dir...',
      );
      await buildTempHubBinary(binPath);
    } else {
      console.log(
        '[REAL HUB+SQLITE] Compiling real Go Hub binary into temp dir & building temp Vite frontend bundle...',
      );
      await Promise.all([buildTempHubBinary(binPath), buildFrontendBundle(distDir)]);
    }

    await writeTempHubConfig(configDir, { hubPort, proxyPort, dbPath, jwtSecret });
    const hubEnv = isolatedHubEnv(configDir);

    const ownerPass = 'QaLiveOwner!2026';
    const otherPass = 'QaLiveOther!2026';
    await seedHubUser(binPath, hubEnv, tempDir, 'qaowner', ownerPass);
    await seedHubUser(binPath, hubEnv, tempDir, 'qaother', otherPass);

    hub = await startRealHub(binPath, hubEnv, tempDir, hubPort);
    let baseURL = hub.hubURL;
    if (!USE_EMBEDDED_STATIC) {
      proxy = await startStaticAndHubProxy(proxyPort, hubPort, distDir);
      baseURL = proxy.url;
    }

    const ownerAuth = await loginApi(hub.hubURL, 'qaowner', ownerPass);
    const otherAuth = await loginApi(hub.hubURL, 'qaother', otherPass);

    const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };
    const bridgeA = await registerFixtureBridge(hub.hubURL, hubPort, ownerAuth.cookie, {
      name: 'Live Machine A (PB-11 v2+)',
      machineId: 'live-machine-a-v2',
      hostname: 'machine-a.local',
      workingDirs: [repoA],
      capabilities: {
        durableTaskGraph: true,
        automationInteractions: 1,
        projectTasks: 2,
        collaborationTemplates: ['codex-claude-antigravity-v1'],
        orchestration: { codex: readyReview, claude: readyReview, antigravity: readyReview },
        chat: { antigravity: readyReview },
        nativeUserInput: {
          codex: { version: 3, available: true },
          claude: { version: 3, available: true },
        },
      },
      getVerifiedHead: () => VERIFIED_HEAD_V1,
    });
    bridges.push(bridgeA);

    const bridgeB = await registerFixtureBridge(hub.hubURL, hubPort, ownerAuth.cookie, {
      name: 'Live Machine B (Legacy v1)',
      machineId: 'live-machine-b-v1',
      hostname: 'machine-b.local',
      workingDirs: [repoB],
      capabilities: {
        durableTaskGraph: true,
        projectTasks: 1,
        orchestration: { codex: readyReview, claude: readyReview },
      },
    });
    bridges.push(bridgeB);
    console.log(
      `[pass][REAL HUB+SQLITE | MOCKED BRIDGES] 1. Compiled real Go Hub (${USE_EMBEDDED_STATIC ? 'direct embedded static at ' + baseURL : 'temp Vite + proxy at ' + baseURL}), connected mocked Bridge A (v2+) & Bridge B (legacy v1)`,
    );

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
    page.on('response', (res) => {
      if (res.status() >= 400) {
        observedNonOkResponses.push({
          status: res.status(),
          method: res.request().method(),
          pathname: new URL(res.url()).pathname,
        });
      }
    });
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const match = text.match(/Failed to load resource: the server responded with a status of (\d{3})\b/);
      if (match && expectedStatuses.has(Number(match[1]))) return;
      unexpectedConsoleErrors.push(text);
    });

    await page.addInitScript(() => {
      if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });

    // 2. Real cookie login via LoginScreen + verify all 5 Work sidebar surfaces
    await withExpectedHttpStatuses([401], async () => {
      await page.goto(`${baseURL}/work`, { waitUntil: 'domcontentloaded' });
      await page.locator('#username').waitFor({ state: 'visible' });
    });
    await page.locator('#username').fill('qaowner');
    await page.locator('#password').fill(ownerPass);
    await page.locator('button[type="submit"]').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    await assertSurfaceButtonsVisibleNoTruncation(
      page,
      ['work-surface-assistant', 'work-surface-chat', 'work-surface-orchestration', 'work-surface-work', 'work-nav-inbox'],
      'Real Hub /work 5-surface sidebar',
    );
    console.log('[pass][REAL HUB+SQLITE] 2. Real cookie login (/api/login) succeeded on /work & all 5 surface controls verified');

    // 3. Create Project A (Machine A), Requirement v1, Task 1 -> keyed start run (requestId + receipt) -> mocked Bridge A completes -> verify deliveryCandidate & /orchestrate/runs/:runId
    await page.getByTestId('work-new-project-btn').click();
    await page.getByTestId('work-create-project-machine').selectOption(bridgeA.agentId);
    await page.getByTestId('work-create-project-cwd').selectOption(repoA);
    await page.getByTestId('work-create-project-name').fill('Live Proof Project A');
    await page.getByTestId('work-create-project-description').fill('Real Hub + SQLite durable task execution verification.');
    await page.getByTestId('work-create-project-submit').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-project-header').getByText('Live Proof Project A', { exact: true }).waitFor();
    const projectAId = new URL(page.url()).pathname.split('/')[3];
    assert.ok(projectAId.startsWith('prj_'));

    await page.getByTestId('work-create-requirement-btn').click();
    await page.getByTestId('work-create-requirement-title').fill('Theorem Verification Contract');
    await page.getByTestId('work-create-requirement-spec').fill('Requirement v1: Prove core safety invariant and run hub verification tests.');
    await page.getByTestId('work-create-requirement-submit').click();
    await page.getByTestId('work-create-requirement-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    const reqAId = new URL(page.url()).pathname.split('/')[5];
    assert.ok(reqAId.startsWith('req_'));

    await page.getByTestId('work-create-task-btn').click();
    await page.getByTestId('work-create-task-requirement').selectOption(reqAId);
    await page.getByTestId('work-create-task-title').fill('Task 1: Safety Invariant');
    await page.getByTestId('work-create-task-goal').fill('Implement and independently verify the safety invariant.');
    await page.getByTestId('work-create-task-submit').click();
    await page.getByTestId('work-create-task-dialog').waitFor({ state: 'detached' });

    const projDetailA = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}`);
    assert.equal(projDetailA.status, 200);
    const task1 = projDetailA.json.tasks.find((t) => t.title === 'Task 1: Safety Invariant');
    assert.ok(task1, 'Task 1 not found in real SQLite');

    // Open Task 1 Inspector (before start: deliveryCandidate is null -> work-delivery-no-candidate + disabled submit)
    await page.getByTestId(`work-task-inspect-${task1.id}`).click();
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, `/work/projects/${projectAId}/tasks/${task1.id}`);
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-can-run'), 'true');
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-capability-reason'), 'ready');
    await page.getByTestId('work-delivery-no-candidate').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-submit-btn').isDisabled(), true);

    // Start run (POST /runs -> real 201 with keyed requestId + receipt!)
    const runStartRespPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/projects/${projectAId}/tasks/${task1.id}/runs`) && res.request().method() === 'POST',
    );
    await page.getByTestId('work-task-run-prompt').fill('Execute round 1 bounded verification');
    await page.getByTestId('work-task-max-turns').fill('1');
    await page.getByTestId('work-task-run-submit-btn').click();
    const runStartResp = await runStartRespPromise;
    assert.equal(runStartResp.status(), 201, `expected real 201 from POST /runs, got ${runStartResp.status()}`);
    const runStartReqBody = runStartResp.request().postDataJSON();
    assert.ok(
      typeof runStartReqBody?.requestId === 'string' && runStartReqBody.requestId.startsWith('ptr_'),
      `expected keyed requestId on start POST /runs, got ${JSON.stringify(runStartReqBody)}`,
    );
    const runStartJson = await runStartResp.json();
    const originalRunId = runStartJson.run?.id;
    assert.ok(originalRunId, 'real POST /runs did not return run.id');
    assert.equal(runStartJson.receipt?.runId, originalRunId, 'real POST /runs missing receipt.runId');
    assert.equal(runStartJson.receipt?.promptSeq, 1, 'real POST /runs missing receipt.promptSeq === 1');
    await page.getByTestId('work-task-run-receipt').waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId('work-task-run-receipt').innerText()).includes('#1'));

    // Wait for mocked Bridge A to complete all graph nodes and real Hub to mark run completed + populate deliveryCandidate
    await waitUntil(async () => {
      const taskRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}`);
      return (
        taskRes.status === 200 &&
        taskRes.json?.task?.runId === originalRunId &&
        taskRes.json?.task?.runStatus === 'completed' &&
        taskRes.json?.task?.lastPromptSeq > 0 &&
        taskRes.json?.task?.deliveryCandidate?.gitHead === VERIFIED_HEAD_V1
      );
    }, `real Hub run ${originalRunId} did not reach completed state with deliveryCandidate`, 25000);

    // Reload Task 1 Inspector and verify exact original runId, completed status, and /orchestrate/runs/:runId link
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('work-task-bound-run-id').innerText()).trim(), originalRunId);
    assert.equal(await page.getByTestId('work-task-run-status').getAttribute('data-run-status'), 'completed');
    assert.equal(await page.getByTestId('work-task-open-orchestration-link').getAttribute('href'), `/orchestrate/runs/${originalRunId}`);

    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-task-open-orchestration-link').click();
      await waitUntil(() => new URL(page.url()).pathname === `/orchestrate/runs/${originalRunId}`);
      await waitUntil(
        async () => (await page.locator('body').innerText()).includes('Task 1: Safety Invariant'),
        'OrchestrationWorkspace did not load the exact bound task run',
      );
    });
    console.log(`[pass][REAL HUB+SQLITE | MOCKED BRIDGE A] 3. Task 1 keyed start (201, receipt #1) -> Bridge graph complete -> deliveryCandidate attested & /orchestrate/runs/${originalRunId} verified`);

    // 4. Server-attested deliveryCandidate -> Real Action Inbox (/inbox) -> View Run & Deep-Link back to Work Inspector (1440/1024 + reload) -> Explicit Accept -> Cleared from /inbox
    await page.goto(`${baseURL}/work/projects/${projectAId}/tasks/${task1.id}`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-delivery-readiness-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-ready'), 'true');
    assert.equal(await page.getByTestId('work-delivery-readiness-banner').getAttribute('data-delivery-reason'), 'ready');
    // Strictly NO free-text SHA input in UI
    assert.equal(await page.getByTestId('work-delivery-head-input').count(), 0);

    // Wrong gitHead via real Hub API -> real 409 PROJECT_DELIVERY_UNVERIFIED
    const unverifiedRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}/deliveries`, {
      method: 'POST',
      body: { head: WRONG_HEAD_UNVERIFIED, requirementVersion: 1 },
    });
    assert.equal(unverifiedRes.status, 409, `expected real 409 for unverified head, got ${unverifiedRes.status}`);
    assert.equal(unverifiedRes.json?.code, 'PROJECT_DELIVERY_UNVERIFIED');

    // UI renders exact server-attested candidate SHA & submits it directly on click
    await page.getByTestId('work-delivery-candidate-card').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('work-delivery-candidate-sha').innerText()).trim(), VERIFIED_HEAD_V1);
    const candMeta = await page.getByTestId('work-delivery-candidate-meta').innerText();
    assert.ok(candMeta.includes('v1') && candMeta.includes('#1'), `unexpected deliveryCandidate meta: ${candMeta}`);
    assert.equal(await page.getByTestId('work-delivery-submit-btn').isDisabled(), false);

    const submitDeliveryPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/projects/${projectAId}/tasks/${task1.id}/deliveries`) && res.request().method() === 'POST',
    );
    await page.getByTestId('work-delivery-submit-btn').click();
    const submitDeliveryRes = await submitDeliveryPromise;
    assert.equal(submitDeliveryRes.status(), 200, `expected 200 on verified delivery, got ${submitDeliveryRes.status()}`);
    assert.deepEqual(submitDeliveryRes.request().postDataJSON(), {
      head: VERIFIED_HEAD_V1,
      requirementVersion: 1,
    });
    const deliveryId = (await submitDeliveryRes.json()).delivery?.id;
    assert.ok(deliveryId, 'real delivery submit did not return delivery.id');

    await page.getByTestId(`work-delivery-item-${deliveryId}`).waitFor({ state: 'visible' });
    await page.getByTestId('work-delivery-candidate-submitted-note').waitFor({ state: 'visible' });
    const dlvCardText = await page.getByTestId(`work-delivery-item-${deliveryId}`).innerText();
    assert.ok(dlvCardText.includes(VERIFIED_HEAD_V1), 'verified gitHead missing in card');
    assert.ok(dlvCardText.includes(VERIFIED_SOURCE_DIGEST), 'sourceDigest missing in card');
    assert.ok(dlvCardText.includes('go test ./internal/hub -count=1'), 'verified reviewer command missing in card');
    assert.equal(await page.getByTestId(`work-delivery-evidence-badge-${deliveryId}`).getAttribute('data-evidence-state'), 'current_ready');

    // 4a. BEFORE accepting: visit real Action Inbox (/inbox) via Work 5-surface sidebar
    await page.getByTestId('work-nav-inbox').click();
    await waitUntil(() => new URL(page.url()).pathname === '/inbox', 'work-nav-inbox did not navigate to /inbox');
    await page.getByTestId('inbox-summary-strip').waitFor({ state: 'visible' });
    await assertSurfaceButtonsVisibleNoTruncation(
      page,
      ['inbox-nav-chat', 'inbox-nav-orchestration', 'inbox-nav-work', 'inbox-nav-assistant'],
      'Real Hub /inbox header navigation',
    );
    await assertNoHorizontalOverflow(page, 'Real Hub /inbox 1440x900');

    // Verify real pending delivery appears in Action Inbox from real SQLite
    await page.getByTestId(`inbox-item-delivery-${deliveryId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`inbox-open-delivery-run-${deliveryId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`inbox-open-delivery-${deliveryId}`).waitFor({ state: 'visible' });

    // Click "View run" from Inbox -> navigates to exact bound /orchestrate/runs/:originalRunId
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId(`inbox-open-delivery-run-${deliveryId}`).click();
      await waitUntil(
        () => new URL(page.url()).pathname === `/orchestrate/runs/${originalRunId}`,
        'Inbox View run did not navigate to exact bound orchestration run',
      );
      await waitUntil(
        async () => (await page.locator('body').innerText()).includes('Task 1: Safety Invariant'),
        'OrchestrationWorkspace did not load exact bound task run from Inbox',
      );
    });

    // Return to /inbox -> click Open delivery -> lands on /work/projects/:p?task=:t&delivery=:d with focused task + highlighted inspector delivery
    await page.goto(`${baseURL}/inbox`, { waitUntil: 'networkidle' });
    await page.getByTestId(`inbox-open-delivery-${deliveryId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`inbox-open-delivery-${deliveryId}`).click();

    const assertLiveInboxDeepLink = async (label) => {
      await waitUntil(() => {
        const u = new URL(page.url());
        return (
          u.pathname === `/work/projects/${projectAId}` &&
          u.searchParams.get('task') === task1.id &&
          u.searchParams.get('delivery') === deliveryId
        );
      }, `${label}: URL did not match /work/projects/${projectAId}?task=${task1.id}&delivery=${deliveryId}`);

      await page.getByTestId(`work-task-item-${task1.id}`).waitFor({ state: 'visible' });
      assert.equal(
        await page.getByTestId(`work-task-item-${task1.id}`).getAttribute('data-focused-task'),
        'true',
        `${label}: focused task card missing data-focused-task="true"`,
      );
      await page.getByTestId('work-focused-delivery-pill').waitFor({ state: 'visible' });
      assert.ok(
        (await page.getByTestId('work-focused-delivery-pill').innerText()).includes(deliveryId),
        `${label}: focused delivery pill missing ${deliveryId}`,
      );

      await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });
      const highlightedDelivery = page.getByTestId(`work-delivery-item-${deliveryId}`);
      await highlightedDelivery.waitFor({ state: 'visible' });
      assert.equal(
        await highlightedDelivery.getAttribute('data-highlighted-delivery'),
        'true',
        `${label}: delivery card missing data-highlighted-delivery="true"`,
      );
      await highlightedDelivery.getByTestId('work-highlighted-delivery-badge').waitFor({ state: 'visible' });
    };

    await assertLiveInboxDeepLink('Real Hub Inbox -> Work delivery 1440x900');
    await assertNoHorizontalOverflow(page, 'Real Hub Inbox -> Work delivery 1440x900');

    // Hard reload at 1440x900
    await page.reload({ waitUntil: 'networkidle' });
    await assertLiveInboxDeepLink('Real Hub Inbox -> Work delivery reload 1440x900');
    await assertNoHorizontalOverflow(page, 'Real Hub Inbox -> Work delivery reload 1440x900');

    // Verify at 1024x768 + auto-yield + hard reload
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitUntil(async () => {
      return page.evaluate(() => {
        const aside = document.querySelector('.work-sidebar');
        if (!aside) return true;
        return aside.getBoundingClientRect().width === 0;
      });
    }, 'Real Hub Inbox -> Work delivery 1024x768 did not auto-yield sidebar');
    await assertLiveInboxDeepLink('Real Hub Inbox -> Work delivery 1024x768');
    await assertNoHorizontalOverflow(page, 'Real Hub Inbox -> Work delivery 1024x768');

    await page.reload({ waitUntil: 'networkidle' });
    await waitUntil(async () => {
      return page.evaluate(() => {
        const aside = document.querySelector('.work-sidebar');
        if (!aside) return true;
        return aside.getBoundingClientRect().width === 0;
      });
    }, 'Real Hub Inbox -> Work delivery reload 1024x768 did not auto-yield sidebar');
    await assertLiveInboxDeepLink('Real Hub Inbox -> Work delivery reload 1024x768');
    await assertNoHorizontalOverflow(page, 'Real Hub Inbox -> Work delivery reload 1024x768');

    // Restore 1440x900 and accept delivery right from that Inbox-deep-linked inspector!
    await page.setViewportSize({ width: 1440, height: 900 });
    const acceptRespPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/deliveries/${deliveryId}/accept`) && res.request().method() === 'POST',
    );
    await page.getByTestId(`work-delivery-accept-btn-${deliveryId}`).click();
    const acceptResp = await acceptRespPromise;
    assert.equal(acceptResp.status(), 200);
    assert.ok((await acceptResp.json()).delivery?.acceptedAt > 0, 'acceptedAt not persisted by real Hub');

    await waitUntil(async () => {
      return (await page.getByTestId(`work-delivery-evidence-badge-${deliveryId}`).getAttribute('data-evidence-state')) === 'current_accepted';
    });
    await waitUntil(async () => {
      return (await page.getByTestId('work-task-inspector-status').getAttribute('data-task-status')) === 'accepted';
    });
    assert.equal(await page.getByTestId(`work-task-status-${task1.id}`).getAttribute('data-task-status'), 'accepted');

    // Hard reload verifies accepted state persisted in real SQLite, then /inbox no longer lists accepted delivery!
    await page.reload({ waitUntil: 'networkidle' });
    await assertLiveInboxDeepLink('Real Hub post-accept reload 1440x900');
    assert.equal(
      await page.getByTestId(`work-delivery-evidence-badge-${deliveryId}`).getAttribute('data-evidence-state'),
      'current_accepted',
    );
    assert.equal(await page.getByTestId(`work-delivery-accept-btn-${deliveryId}`).count(), 0);
    await saveShot(page, 'qa-1-work-task-verified-delivery.png');

    await page.getByTestId('work-nav-inbox').click();
    await waitUntil(() => new URL(page.url()).pathname === '/inbox');
    await page.getByTestId('inbox-summary-strip').waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId(`inbox-item-delivery-${deliveryId}`).count(),
      0,
      'accepted delivery must no longer appear in real Action Inbox',
    );
    const inboxAfterAccept = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/inbox');
    assert.equal(inboxAfterAccept.status, 200);
    assert.equal(
      (inboxAfterAccept.json?.deliveries || []).some((d) => d.deliveryId === deliveryId),
      false,
      'real SQLite GET /api/inbox still listed accepted delivery',
    );
    console.log('[pass][REAL HUB+SQLITE] 4. Real 409 PROJECT_DELIVERY_UNVERIFIED, server-attested deliveryCandidate submit (200), real /inbox View Run & deep-link (1440/1024 + reload), explicit Accept, & cleared from /inbox');

    await page.goto(`${baseURL}/work/projects/${projectAId}/tasks/${task1.id}`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-inspector').waitFor({ state: 'visible' });

    const candidatePath = `/api/projects/${projectAId}/knowledge-candidates`;
    const candidateCard = page.getByTestId(`work-kc-card-${deliveryId}`);
    await candidateCard.waitFor({ state: 'visible' });
    assert.equal(await candidateCard.getByTestId(`work-kc-git-head-${deliveryId}`).innerText(), VERIFIED_HEAD_V1);
    await candidateCard.getByTestId(`work-kc-editor-${deliveryId}`).waitFor({ state: 'visible' });
    const knowledge = {
      title: 'Verified quorum delivery',
      body: 'Use the reviewer attestation to trace the verified quorum change.',
    };
    await candidateCard.getByTestId(`work-kc-title-input-${deliveryId}`).fill(knowledge.title);
    await candidateCard.getByTestId(`work-kc-body-input-${deliveryId}`).fill(knowledge.body);
    const approvePath = `${candidatePath}/${deliveryId}/approve`;
    const approvedResponse = page.waitForResponse(
      (res) => new URL(res.url()).pathname === approvePath && res.request().method() === 'POST',
    );
    await candidateCard.getByTestId(`work-kc-approve-btn-${deliveryId}`).click();
    const approval = await approvedResponse;
    assert.equal(approval.status(), 200);
    const { candidate: approved } = await approval.json();
    assert.equal(approved.state, 'approved');
    assert.ok(approved.entryId);
    const replay = await apiJson(hub.hubURL, ownerAuth.cookie, approvePath, { method: 'POST', body: knowledge });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.json.candidate, approved);
    const changedReplay = await apiJson(hub.hubURL, ownerAuth.cookie, approvePath, {
      method: 'POST', body: { ...knowledge, body: 'Different decision payload' },
    });
    assert.equal(changedReplay.status, 409);
    assert.equal(changedReplay.json?.code, 'KNOWLEDGE_CANDIDATE_DECIDED');
    assert.deepEqual(changedReplay.json.candidate, approved);
    const knowledgePath = `/api/projects/${projectAId}/knowledge/${approved.entryId}`;
    const versions = await apiJson(hub.hubURL, ownerAuth.cookie,
      `${knowledgePath}/versions`);
    assert.equal(versions.status, 200);
    assert.equal(versions.json.versions.length, 1);
    assert.equal(versions.json.versions[0].body, knowledge.body);
    assert.ok(versions.json.versions[0].approvedAt > 0);
    await page.reload({ waitUntil: 'networkidle' });
    await candidateCard.getByTestId(`work-kc-approved-banner-${deliveryId}`).waitFor({ state: 'visible' });
    assert.equal(await candidateCard.getByTestId(`work-kc-entry-id-${deliveryId}`).innerText(), approved.entryId);
    console.log('[pass][REAL HUB+SQLITE] 4b. Accepted delivery produced a cited candidate, browser approval created one knowledge version, replay and reload preserved its identity');

    // 5. Revise Requirement v1 -> v2 affecting Task 1 -> drift banner + null candidate + stale delivery
    //    -> Real Hub keyed continuation with simulated dropped 503 after commit + reload + HTTP 200 receipt replay (ZERO duplicate Bridge dispatch!)
    const revV2 = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/requirements/${reqAId}/revisions`, {
      method: 'POST',
      body: {
        baseVersion: 1,
        specification: 'Requirement v2: Extend invariant to Byzantine fault tolerance.',
        reason: 'Tighten safety scope for v2',
        affectedTaskIds: [task1.id],
      },
    });
    assert.equal(revV2.status, 201, `revise v1->v2 failed: ${revV2.status} ${revV2.text}`);

    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-task-revision-drift-banner').waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId('work-task-revision-drift-banner').innerText()).includes('v1 → v2'));
    assert.equal(await page.getByTestId(`work-delivery-evidence-badge-${deliveryId}`).getAttribute('data-evidence-state'), 'stale_revision');
    assert.equal(await page.getByTestId(`work-delivery-accept-btn-${deliveryId}`).count(), 0);
    await page.getByTestId('work-delivery-no-candidate').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-submit-btn').isDisabled(), true);
    await saveShot(page, 'qa-2-work-task-revision-drift.png');

    // Simulate a dropped HTTP 503 AFTER the real Go Hub commits the keyed continuation & mocked Bridge A finishes!
    const continueRoutePattern = `**/api/projects/${projectAId}/tasks/${task1.id}/runs`;
    let capturedContinueBody = null;
    let capturedContinueReceiptSeq = 0;
    let interceptedOnce = false;
    await page.route(continueRoutePattern, async (route) => {
      if (route.request().method() !== 'POST' || interceptedOnce) {
        return route.continue();
      }
      interceptedOnce = true;
      capturedContinueBody = route.request().postDataJSON();
      const realResp = await route.fetch();
      assert.equal(realResp.status(), 200, `expected real 200 OK on continue, got ${realResp.status()}`);
      const realJson = await realResp.json();
      assert.equal(realJson.run?.id, originalRunId, 'R8 VIOLATION: continuation created a new runId!');
      assert.equal(realJson.receipt?.runId, originalRunId, 'real Hub missing receipt.runId on keyed continuation');
      capturedContinueReceiptSeq = realJson.receipt?.promptSeq || 0;
      assert.ok(capturedContinueReceiptSeq >= 2, `expected promptSeq >= 2, got ${capturedContinueReceiptSeq}`);

      // Wait for real Hub + mocked Bridge A to complete the v2 run BEFORE returning synthetic 503 to browser
      await waitUntil(async () => {
        const taskRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}`);
        return (
          taskRes.status === 200 &&
          taskRes.json?.task?.runId === originalRunId &&
          taskRes.json?.task?.runRequirementVersion === 2 &&
          taskRes.json?.task?.runStatus === 'completed' &&
          taskRes.json?.task?.lastPromptSeq >= capturedContinueReceiptSeq
        );
      }, 'continued v2 run did not finish on original runId before simulated 503', 25000);

      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'STORE_ERROR',
          message: 'simulated dropped response after real hub commit',
        }),
      });
    });

    const continuePromptText = 'Continue on requirement v2 with Byzantine audit';
    await page.getByTestId('work-task-run-prompt').fill(continuePromptText);
    await page.getByTestId('work-task-max-turns').fill('1');
    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId('work-task-run-submit-btn').click();
      await page.getByTestId('work-task-run-uncertain-banner').waitFor({ state: 'visible' });
    });
    await page.unroute(continueRoutePattern);

    assert.ok(capturedContinueBody?.requestId?.startsWith('ptr_'), 'missing captured requestId on continuation');
    assert.equal((await page.getByTestId('work-task-run-pending-request-id').innerText()).trim(), capturedContinueBody.requestId);
    assert.equal(await page.getByTestId('work-task-run-prompt').inputValue(), continuePromptText);
    const dispatchesAfterV2Commit = bridgeA.dispatchedOrchestrations.length;

    // Reload: MUST NOT auto-resubmit, MUST restore uncertain banner + exact requestId + draft from sessionStorage!
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('work-task-run-uncertain-banner').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('work-task-run-pending-request-id').innerText()).trim(), capturedContinueBody.requestId);
    assert.equal(await page.getByTestId('work-task-run-prompt').inputValue(), continuePromptText);
    assert.equal(bridgeA.dispatchedOrchestrations.length, dispatchesAfterV2Commit, 'reload auto-dispatched a duplicate run!');

    // Explicit Retry same request hits REAL Go Hub directly -> HTTP 200 receipt replay with ZERO duplicate Bridge dispatch!
    const replayRespPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/projects/${projectAId}/tasks/${task1.id}/runs`) && res.request().method() === 'POST',
    );
    await page.getByTestId('work-task-run-retry-same-btn').click();
    const replayResp = await replayRespPromise;
    assert.equal(replayResp.status(), 200, `expected real 200 OK replay, got ${replayResp.status()}`);
    assert.equal(replayResp.request().postDataJSON()?.requestId, capturedContinueBody.requestId);
    const replayJson = await replayResp.json();
    assert.equal(replayJson.run?.id, originalRunId);
    assert.deepEqual(replayJson.receipt, { runId: originalRunId, promptSeq: capturedContinueReceiptSeq });
    assert.equal(bridgeA.dispatchedOrchestrations.length, dispatchesAfterV2Commit, 'idempotent replay dispatched duplicate work to Bridge!');

    const contextPath = `/api/projects/${projectAId}/tasks/${task1.id}/context`;
    const contextBeforeWithdrawal = await apiJson(hub.hubURL, ownerAuth.cookie, `${contextPath}?promptSeq=${capturedContinueReceiptSeq}`);
    assert.equal(contextBeforeWithdrawal.status, 200);
    const savedContext = contextBeforeWithdrawal.json.snapshot;
    assert.equal(savedContext.runId, originalRunId);
    const source = savedContext.content.knowledge.find((item) => item.entryId === approved.entryId);
    assert.equal(source?.body, knowledge.body);
    assert.equal(source?.sourceStale, true);
    const withdrawal = await apiJson(hub.hubURL, ownerAuth.cookie, `${knowledgePath}/versions`, {
      method: 'POST', body: { title: knowledge.title, expectedVersion: 1, withdrawn: true },
    });
    assert.equal(withdrawal.status, 201);
    const withdrawApproval = await apiJson(hub.hubURL, ownerAuth.cookie, `${knowledgePath}/approve`, {
      method: 'POST', body: { version: 2 },
    });
    assert.equal(withdrawApproval.status, 200);

    await page.getByTestId('work-task-run-success').waitFor({ state: 'visible' });
    await page.getByTestId('work-task-run-receipt').waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId('work-task-run-receipt').innerText()).includes(`#${capturedContinueReceiptSeq}`));
    assert.equal(await page.getByTestId('work-task-run-uncertain-banner').count(), 0);
    assert.equal((await page.getByTestId('work-task-bound-run-id').innerText()).trim(), originalRunId);
    assert.equal(await page.getByTestId('work-task-revision-drift-banner').count(), 0);

    // Real Go Hub 409 PROJECT_TASK_REQUEST_CONFLICT & 400 BAD_PROJECT_TASK_REQUEST_ID checks
    const conflictKeyRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}/runs`, {
      method: 'POST',
      body: {
        ...capturedContinueBody,
        prompt: 'Different instruction reusing the same requestId',
      },
    });
    assert.equal(conflictKeyRes.status, 409, `expected real 409 PROJECT_TASK_REQUEST_CONFLICT, got ${conflictKeyRes.status}`);
    assert.equal(conflictKeyRes.json?.code, 'PROJECT_TASK_REQUEST_CONFLICT');

    const badKeyRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}/runs`, {
      method: 'POST',
      body: { requirementVersion: 2, prompt: 'Invalid long key', requestId: 'x'.repeat(129) },
    });
    assert.equal(badKeyRes.status, 400, `expected real 400 BAD_PROJECT_TASK_REQUEST_ID, got ${badKeyRes.status}`);
    assert.equal(badKeyRes.json?.code, 'BAD_PROJECT_TASK_REQUEST_ID');
    assert.equal(bridgeA.dispatchedOrchestrations.length, dispatchesAfterV2Commit, '409/400 key errors must not dispatch to Bridge');

    console.log(`[pass][REAL HUB+SQLITE | MOCKED BRIDGE A] 5. Req v1->v2 drift + lost-response 503 + reload + HTTP 200 receipt replay (0 duplicate dispatch) + 409 PROJECT_TASK_REQUEST_CONFLICT & 400 BAD_PROJECT_TASK_REQUEST_ID verified on runId=${originalRunId}`);

    // 6. Machine B (PB-11 Legacy v1 mocked Bridge): create Project B + Task B -> verify legacy read-only notice & disabled run/delivery buttons
    const projBRes = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/projects', {
      method: 'POST',
      body: { name: 'Legacy V1 Project B', description: 'Bound to Bridge v1', agentId: bridgeB.agentId, cwd: repoB },
    });
    assert.equal(projBRes.status, 201);
    const projectBId = projBRes.json.project.id;
    const taskBRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectBId}/tasks`, {
      method: 'POST',
      body: { title: 'Task B: Legacy Bridge Check', goal: 'Verify PB-11 v1 read-only fallback.' },
    });
    assert.equal(taskBRes.status, 201);
    const taskBId = taskBRes.json.task.id;

    await page.goto(`${baseURL}/work/projects/${projectBId}/tasks/${taskBId}`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-capability-panel').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-capability-panel').getAttribute('data-can-run'), 'false');
    assert.equal(
      await page.getByTestId('work-task-capability-panel').getAttribute('data-capability-reason'),
      'legacy_bridge_upgrade_required',
    );
    assert.equal(await page.getByTestId('work-task-run-submit-btn').isDisabled(), true);
    await page.getByTestId('work-delivery-no-candidate').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-delivery-submit-btn').isDisabled(), true);
    await saveShot(page, 'qa-3-work-task-pb11-v1-legacy.png');
    console.log('[pass][REAL HUB+SQLITE | MOCKED BRIDGE B] 6. Machine B (PB-11 v1 legacy Bridge) honestly gated read-only with upgrade notice');

    // 7. Default Assistant /workspace live flow (all 5 surfaces -> unbound -> bind 201 -> reload -> live chat + remoteThreadId -> Open in Chat R8!)
    let postSessionRequests = 0;
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/sessions') {
        postSessionRequests += 1;
      }
    });

    await page.getByTestId('work-surface-assistant').click();
    await page.getByTestId('assistant-setup-card').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/workspace');
    await assertSurfaceButtonsVisibleNoTruncation(
      page,
      ['assistant-surface-assistant', 'assistant-surface-chat', 'assistant-surface-orchestration', 'assistant-surface-work', 'assistant-surface-inbox'],
      'Real Hub /workspace 5-surface topbar',
    );

    const bindRespPromise = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/assistant' && res.request().method() === 'POST',
    );
    await page.getByTestId('assistant-machine-select').selectOption(bridgeA.agentId);
    await page.getByTestId('assistant-runtime-select').selectOption('');
    await page.getByTestId('assistant-bind-submit-btn').click();
    const bindResp = await bindRespPromise;
    assert.equal(bindResp.status(), 201, `expected real 201 from POST /api/assistant, got ${bindResp.status()}`);
    const assistantSid = (await bindResp.json()).assistant?.id;
    assert.ok(assistantSid, 'POST /api/assistant missing session id');

    await page.getByTestId('assistant-identity-card').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('assistant-session-id').innerText()).trim(), assistantSid);

    // Reload /workspace -> exact stable sid persists
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('assistant-identity-card').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('assistant-session-id').innerText()).trim(), assistantSid);

    // Live chat message on /workspace -> mocked Bridge A replies & real Hub persists remoteThreadId
    await page.getByTestId('assistant-chat-input').fill('Summarize Live Proof Project A status');
    await page.getByTestId('assistant-chat-send-btn').click();
    await waitUntil(
      async () => (await page.getByTestId('assistant-chat-panel').innerText()).includes('Live assistant verified: Summarize Live Proof Project A status'),
      'live assistant reply did not render',
    );
    await waitUntil(
      async () => (await page.getByTestId('assistant-remote-thread-id').innerText()).trim() === 'native-asst-live-thread-1',
      'remoteThreadId did not persist on assistant identity card',
    );
    assert.equal(postSessionRequests, 0, 'assistant chat must NEVER call POST /api/sessions');

    // Open in Chat (/?sid=<sid>) -> opens THAT EXACT sid with real SQLite history & ZERO POST /api/sessions!
    await page.getByTestId('assistant-open-in-chat-btn').click();
    await waitUntil(() => {
      const u = new URL(page.url());
      return u.pathname === '/' && u.searchParams.get('sid') === assistantSid;
    });
    await waitUntil(
      async () => (await page.locator('main').innerText()).includes('Live assistant verified: Summarize Live Proof Project A status'),
      'Chat surface did not load exact assistant session history from SQLite',
    );
    assert.equal(postSessionRequests, 0, 'R8 VIOLATION: Open in Chat created a new session via POST /api/sessions');
    console.log(`[pass][REAL HUB+SQLITE | MOCKED BRIDGE A] 7. Default Assistant bound (201, sid=${assistantSid}), 5 surfaces verified, live chat + remoteThreadId persisted, Open in Chat R8 verified (0 POST /api/sessions)`);

    // 8. Real Structured Project Routes (zero unsolicited Bridge dispatch, stale 409 + Reject, post-v3 receipt replay still 200, current prior runId + Apply on exact same runId!)
    const dispatchesBeforeRoutes = bridgeA.dispatchedOrchestrations.length;

    // Propose Stale Route on current v2 -> verify ZERO Bridge dispatch
    const staleRouteRes = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/assistant/routes', {
      method: 'POST',
      body: {
        requestId: 'qa-live-route-stale-v2',
        projectId: projectAId,
        taskId: task1.id,
        requirementVersion: 2,
        prompt: 'Outdated v2 route proposal',
      },
    });
    assert.equal(staleRouteRes.status, 201, `propose stale route failed: ${staleRouteRes.status} ${staleRouteRes.text}`);
    const staleRouteId = staleRouteRes.json.route.id;
    assert.equal(bridgeA.dispatchedOrchestrations.length, dispatchesBeforeRoutes, 'unsolicited Bridge dispatch on route proposal!');

    // Revise Requirement v2 -> v3 affecting Task 1 (making staleRouteId stale!)
    const revV3 = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/requirements/${reqAId}/revisions`, {
      method: 'POST',
      body: {
        baseVersion: 2,
        specification: 'Requirement v3: Add formal liveness bound alongside safety.',
        reason: 'Expand to v3 liveness check',
        affectedTaskIds: [task1.id],
      },
    });
    assert.equal(revV3.status, 201);

    // Verify keyed v2 receipt replay STILL succeeds with HTTP 200 & zero Bridge dispatch even AFTER Requirement v2 -> v3!
    const postRevisionReplay = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}/runs`, {
      method: 'POST',
      body: capturedContinueBody,
    });
    assert.equal(postRevisionReplay.status, 200, `expected 200 receipt replay after v2->v3, got ${postRevisionReplay.status}`);
    assert.deepEqual(postRevisionReplay.json?.receipt, { runId: originalRunId, promptSeq: capturedContinueReceiptSeq });
    assert.equal(bridgeA.dispatchedOrchestrations.length, dispatchesBeforeRoutes, 'post-revision receipt replay must not dispatch to Bridge');

    // Propose Current Route on v3 for Task 1 (which already has originalRunId!) -> verify ZERO Bridge dispatch
    const currentRouteRes = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/assistant/routes', {
      method: 'POST',
      body: {
        requestId: 'qa-live-route-current-v3',
        projectId: projectAId,
        taskId: task1.id,
        requirementVersion: 3,
        prompt: 'Adopt v3 liveness bound on existing run',
      },
    });
    assert.equal(currentRouteRes.status, 201, `propose current route failed: ${currentRouteRes.status} ${currentRouteRes.text}`);
    const currentRouteId = currentRouteRes.json.route.id;
    assert.equal(bridgeA.dispatchedOrchestrations.length, dispatchesBeforeRoutes, 'unsolicited Bridge dispatch on current route proposal!');

    // Return to /workspace and inspect both routes
    await page.getByTestId('workspace-assistant-btn').click();
    await page.getByTestId(`assistant-route-card-${staleRouteId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`assistant-route-card-${currentRouteId}`).waitFor({ state: 'visible' });

    // Current route card MUST show exact prior originalRunId BEFORE clicking Apply!
    await page.getByTestId(`assistant-route-prior-run-${currentRouteId}`).waitFor({ state: 'visible' });
    assert.ok(
      (await page.getByTestId(`assistant-route-prior-run-${currentRouteId}`).innerText()).includes(originalRunId),
      'pending route card did not display exact prior bound runId before Apply',
    );
    await saveShot(page, 'qa-4-assistant-bound-chat-routes.png');

    // Click Apply on Stale Route -> real Hub 409 PROJECT_TASK_REVISION_CHANGED & ZERO Bridge dispatch!
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId(`assistant-route-apply-${staleRouteId}`).click();
      await page.getByTestId(`assistant-route-error-${staleRouteId}`).waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId(`assistant-route-error-${staleRouteId}`).getAttribute('data-error-code'),
      'PROJECT_TASK_REVISION_CHANGED',
    );
    assert.equal(bridgeA.dispatchedOrchestrations.length, dispatchesBeforeRoutes, 'stale route apply dispatched to Bridge!');

    // Click Reject on Stale Route -> real Hub 200 OK rejected
    await page.getByTestId(`assistant-route-reject-${staleRouteId}`).click();
    await waitUntil(async () => {
      return (await page.getByTestId(`assistant-route-card-${staleRouteId}`).getAttribute('data-route-state')) === 'rejected';
    });

    // Click Apply on Current Route -> real Hub 200 OK dispatches on EXACT SAME originalRunId!
    const applyCurrentPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/assistant/routes/${currentRouteId}/accept`) && res.request().method() === 'POST',
    );
    await page.getByTestId(`assistant-route-apply-${currentRouteId}`).click();
    const applyCurrentRes = await applyCurrentPromise;
    assert.equal(applyCurrentRes.status(), 200, `expected 200 OK applying current route, got ${applyCurrentRes.status()}`);
    const appliedRouteJson = (await applyCurrentRes.json()).route;
    assert.equal(appliedRouteJson.state, 'applied');
    assert.equal(appliedRouteJson.runId, originalRunId, 'R8 VIOLATION: applying route created a new runId!');
    assert.ok(appliedRouteJson.promptSeq >= 3, `expected promptSeq >= 3, got ${appliedRouteJson.promptSeq}`);

    await page.getByTestId(`assistant-route-applied-run-${currentRouteId}`).waitFor({ state: 'visible' });
    const appliedBadgeText = await page.getByTestId(`assistant-route-applied-run-${currentRouteId}`).innerText();
    assert.ok(
      appliedBadgeText.includes(originalRunId) && appliedBadgeText.includes(`#${appliedRouteJson.promptSeq}`),
      `applied route card missing runId or promptSeq: ${appliedBadgeText}`,
    );

    // Wait for mocked Bridge A to finish the dispatched round on originalRunId & open run link
    await waitUntil(async () => {
      const taskRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}`);
      return (
        taskRes.status === 200 &&
        taskRes.json?.task?.runId === originalRunId &&
        taskRes.json?.task?.runRequirementVersion === 3 &&
        taskRes.json?.task?.runStatus === 'completed'
      );
    }, 'applied route round did not finish on original runId', 25000);

    const nextContext = await apiJson(hub.hubURL, ownerAuth.cookie, `${contextPath}?promptSeq=${appliedRouteJson.promptSeq}`);
    assert.equal(nextContext.status, 200);
    assert.equal(nextContext.json.snapshot.content.knowledge.some((item) => item.entryId === approved.entryId), false);
    const originalContext = await apiJson(hub.hubURL, ownerAuth.cookie, `${contextPath}?promptSeq=${capturedContinueReceiptSeq}`);
    assert.equal(originalContext.status, 200);
    assert.deepEqual(originalContext.json.snapshot, savedContext);

    await page.getByTestId(`assistant-route-applied-run-${currentRouteId}`).locator('a').click();
    await waitUntil(() => new URL(page.url()).pathname === `/orchestrate/runs/${originalRunId}`);
    console.log(`[pass][REAL HUB+SQLITE | MOCKED BRIDGE A] 8. Structured routes + post-revision receipt replay: 0 unsolicited dispatches, stale 409 + Reject, current Apply reused runId=${originalRunId} (#${appliedRouteJson.promptSeq})`);

    // 9. Archive Project A -> verify archived read-only state on Task 1 Inspector while runId link & delivery history stay readable
    const archRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectAId}/archive`, { method: 'POST' });
    assert.equal(archRes.status, 200);
    await page.goto(`${baseURL}/work/projects/${projectAId}/tasks/${task1.id}`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-task-archived-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-task-run-form').count(), 0);
    assert.equal(await page.getByTestId('work-delivery-submit-form').count(), 0);
    assert.equal(await page.getByTestId('work-task-open-orchestration-link').getAttribute('href'), `/orchestrate/runs/${originalRunId}`);
    await page.getByTestId(`work-delivery-item-${deliveryId}`).waitFor({ state: 'visible' });
    await page.getByTestId('work-kc-archived-notice').waitFor({ state: 'visible' });
    assert.equal(await candidateCard.getByTestId(`work-kc-entry-id-${deliveryId}`).innerText(), approved.entryId);
    assert.equal(await candidateCard.getByTestId(`work-kc-reject-btn-${deliveryId}`).count(), 0);
    console.log('[pass][REAL HUB+SQLITE] 9. Archived Project A read-only state verified (forms hidden, runId link & delivery history readable)');

    // 10. Delete Assistant ordinary session (DELETE /api/sessions/:sid) -> reload /workspace -> clean return to unbound setup
    const delRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/sessions/${encodeURIComponent(assistantSid)}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200, `DELETE /api/sessions/${assistantSid} failed: ${delRes.status} ${delRes.text}`);
    await page.goto(`${baseURL}/workspace`, { waitUntil: 'networkidle' });
    await page.getByTestId('assistant-setup-card').waitFor({ state: 'visible' });
    console.log('[pass][REAL HUB+SQLITE] 10. Deleting assistant ordinary session cleanly returned /workspace to unbound setup');

    // 10b. Real Go Hub GET /api/sessions/{sid} continuity:
    //      (a) Missing / deleted SID (/?sid=<deleted assistantSid>) -> real 404 NOT_FOUND -> safe unresolved state (0 WS, Clear link exits)
    //      (b) Owned off-list SID pushed past the 100-session GET /api/sessions cap -> resolves via GET /api/sessions/{sid} with stored remoteThreadId & survives Refresh!
    const olderOffListCreate = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/sessions', {
      method: 'POST',
      body: { agentId: bridgeA.agentId, title: 'Real Off-List Proof #101' },
    });
    assert.equal(olderOffListCreate.status, 201, `create older off-list session failed: ${olderOffListCreate.status} ${olderOffListCreate.text}`);
    const olderOffListSid = olderOffListCreate.json.session.id;

    // Send one live turn on olderOffListSid so real SQLite persists a stored remoteThreadId & transcript on it
    await page.goto(`${baseURL}/?sid=${encodeURIComponent(olderOffListSid)}`, { waitUntil: 'networkidle' });
    await page.getByText('Real Off-List Proof #101').first().waitFor({ state: 'visible' });
    await page.locator('textarea:visible').first().fill('Persist remote thread on off-list proof session');
    await page.locator('form button[type="submit"]').first().click();
    await waitUntil(
      async () => (await page.locator('main').innerText()).includes('Live assistant verified: Persist remote thread on off-list proof session'),
      'older off-list session did not complete live turn',
    );
    await waitUntil(async () => {
      const detail = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/sessions/${encodeURIComponent(olderOffListSid)}`);
      return detail.status === 200 && detail.json?.session?.remoteThreadId === 'native-asst-live-thread-1';
    }, 'real Hub GET /api/sessions/{sid} did not persist remoteThreadId');

    const addNewerSessions = async (group) => {
      // The session index sorts by Unix seconds. Ensure the new sessions sort after the active chat.
      await new Promise((resolve) => setTimeout(resolve, 1100));
      for (let i = 1; i <= 100; i += 1) {
        const filler = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/sessions', {
          method: 'POST',
          body: { agentId: bridgeA.agentId, title: `Filler Chat ${group}-${i}` },
        });
        assert.equal(filler.status, 201, `filler session ${i} failed: ${filler.status}`);
      }
    };
    await addNewerSessions('link');
    const list100 = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/sessions');
    assert.equal(list100.status, 200);
    assert.equal(list100.json.sessions.length, 100, `expected 100 capped sessions, got ${list100.json.sessions.length}`);
    assert.equal(
      list100.json.sessions.some((s) => s.id === olderOffListSid),
      false,
      'olderOffListSid should be pushed out of the top-100 GET /api/sessions index',
    );

    // Open missing/deleted SID against real compiled Hub -> 404 NOT_FOUND -> safe unresolved state, ZERO WS opened!
    await page.goto('about:blank');
    const chatWsUrlsDuringMissing = [];
    const recordWs = (ws) => {
      if (ws.url().includes('/ws/chat')) chatWsUrlsDuringMissing.push(ws.url());
    };
    page.on('websocket', recordWs);
    await withExpectedHttpStatuses([404], async () => {
      await page.goto(`${baseURL}/?sid=${encodeURIComponent(assistantSid)}`, { waitUntil: 'networkidle' });
      await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
    });
    assert.equal(new URL(page.url()).searchParams.get('sid'), assistantSid);
    assert.equal((await page.getByTestId('chat-deeplink-sid').innerText()).trim(), assistantSid);
    assert.equal(await page.locator('textarea').first().isDisabled(), true);
    assert.deepEqual(chatWsUrlsDuringMissing, [], `unresolved missing ?sid= opened unexpected WS: ${JSON.stringify(chatWsUrlsDuringMissing)}`);
    page.off('websocket', recordWs);

    // Clear link exits cleanly and settles normal chat session before starting the isolated off-list WS probe
    const clearLinkWsPromise = page.waitForEvent('websocket', (ws) => ws.url().includes('/ws/chat'));
    await page.getByTestId('chat-deeplink-clear-btn').click();
    await waitUntil(() => {
      const u = new URL(page.url());
      return u.pathname === '/' && !u.searchParams.has('sid');
    }, 'Real Hub Clear link did not remove ?sid=');
    await clearLinkWsPromise;

    // Open off-list owned SID (>100 cap) against real compiled Hub -> resolves via GET /api/sessions/{sid} with stored remoteThreadId & transcript!
    await page.goto('about:blank');
    const chatWsUrlsOffList = [];
    const recordOffListWs = (ws) => {
      if (ws.url().includes('/ws/chat')) chatWsUrlsOffList.push(ws.url());
    };
    page.on('websocket', recordOffListWs);
    await page.goto(`${baseURL}/?sid=${encodeURIComponent(olderOffListSid)}`, { waitUntil: 'networkidle' });
    await page.getByText('Real Off-List Proof #101').first().waitFor({ state: 'visible' });
    await page.getByText('native-asst-live-thread-1').waitFor({ state: 'visible' });
    await page.getByText('Live assistant verified: Persist remote thread on off-list proof session').waitFor({ state: 'visible' });
    await waitUntil(
      () => chatWsUrlsOffList.some((u) => u.includes(`sid=${encodeURIComponent(olderOffListSid)}`)),
      'Real Hub off-list SID did not connect WS to exact sid',
    );
    assert.equal(
      chatWsUrlsOffList.some((u) => !u.includes(`sid=${encodeURIComponent(olderOffListSid)}`)),
      false,
      `Real Hub off-list SID opened WS to wrong session: ${JSON.stringify(chatWsUrlsOffList)}`,
    );
    page.off('websocket', recordOffListWs);
    console.log(`[pass][REAL HUB+SQLITE] 10b. Real GET /api/sessions/{sid} continuity: missing SID stayed safe unresolved (0 WS + Clear link), off-list owned SID beyond top-100 cap (${olderOffListSid}) resolved with stored remoteThreadId & history`);

    const expectChatReconnect = async (action, expectedSid, reason) => {
      const opened = [];
      const record = (ws) => {
        if (ws.url().includes('/ws/chat')) opened.push(new URL(ws.url()).searchParams.get('sid'));
      };
      page.on('websocket', record);
      try {
        await action();
        await waitUntil(() => opened.length > 0, `${reason} did not reconnect`);
        assert.ok(opened.every((sid) => sid === expectedSid), `${reason} opened a different session: ${opened.join(', ')}`);
        if (expectedSid === olderOffListSid) {
          await page.getByText('Live assistant verified: Persist remote thread on off-list proof session').waitFor({ state: 'visible' });
        }
      } finally {
        page.off('websocket', record);
      }
    };

    await page.goto(`${baseURL}/work`, { waitUntil: 'networkidle' });
    await addNewerSessions('return');
    const beforeReturn = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/sessions');
    assert.equal(beforeReturn.json.sessions.some((session) => session.id === olderOffListSid), false);
    const returnToChat = () => page.getByTestId('work-surface-chat').click();
    await expectChatReconnect(returnToChat, olderOffListSid, 'returning to Chat with an off-list session');
    console.log('[pass][REAL HUB+SQLITE] 10c. Returning from Work restored the same off-list chat and transcript');

    const secondMachineSession = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/sessions', {
      method: 'POST',
      body: { agentId: bridgeB.agentId, title: 'Continuity on the second machine' },
    });
    assert.equal(secondMachineSession.status, 201);
    const secondMachineSid = secondMachineSession.json.session.id;
    await expectChatReconnect(
      () => page.goto(`${baseURL}/?sid=${encodeURIComponent(secondMachineSid)}`),
      secondMachineSid,
      'opening the second machine chat',
    );
    await page.goto(`${baseURL}/work`, { waitUntil: 'networkidle' });
    await addNewerSessions('switch');
    await expectChatReconnect(returnToChat, secondMachineSid, 'returning to the second machine chat');
    const machinePicker = page.locator('select:visible').filter({
      has: page.locator(`option[value="${bridgeA.agentId}"]`),
    }).first();
    await expectChatReconnect(() => machinePicker.selectOption(bridgeA.agentId), olderOffListSid, 'switching to the first machine');

    await page.goto(`${baseURL}/work`, { waitUntil: 'networkidle' });
    await addNewerSessions('clear');
    await withExpectedHttpStatuses([404], async () => {
      await page.goto(`${baseURL}/?sid=${encodeURIComponent(assistantSid)}`);
      await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
    });
    await expectChatReconnect(
      () => page.getByTestId('chat-deeplink-clear-btn').click(),
      olderOffListSid,
      'clearing a deleted link while the saved chat is off-list',
    );
    assert.equal(new URL(page.url()).searchParams.has('sid'), false);
    console.log('[pass][REAL HUB+SQLITE] 10d. Switching machines and clearing an invalid link recovered the exact remembered chat outside the list cap');

    await page.goto(`${baseURL}/work`, { waitUntil: 'networkidle' });
    await addNewerSessions('retry');
    const savedDetailRoute = `**/api/sessions/${encodeURIComponent(olderOffListSid)}`;
    await page.route(savedDetailRoute, (route) => route.fulfill({
      status: 503,
      json: { code: 'STORE_ERROR', message: 'Temporary session detail failure' },
    }));
    await withExpectedHttpStatuses([503], async () => {
      await returnToChat();
      await page.getByTestId('chat-deeplink-unresolved').waitFor({ state: 'visible' });
    });
    assert.equal(new URL(page.url()).searchParams.get('sid'), olderOffListSid);
    assert.equal(await page.locator('textarea:visible').first().isDisabled(), true);
    await expectChatReconnect(
      () => page.getByTestId('chat-deeplink-clear-btn').click(),
      secondMachineSid,
      'explicitly leaving an unavailable remembered chat',
    );
    assert.equal(new URL(page.url()).searchParams.has('sid'), false);
    await page.unroute(savedDetailRoute);
    console.log('[pass][REAL HUB+SQLITE] 10e. An unavailable remembered SID blocks composing and can be explicitly cleared');

    // 11. Cross-account isolation check (qaother gets 404/empty on qaowner's sessions, assistant, routes, tasks, deliveries)
    const otherSessionDetail = await apiJson(hub.hubURL, otherAuth.cookie, `/api/sessions/${encodeURIComponent(olderOffListSid)}`);
    assert.equal(otherSessionDetail.status, 404, `expected 404 for foreign GET /api/sessions/{sid}, got ${otherSessionDetail.status}`);
    assert.equal(otherSessionDetail.json?.code, 'NOT_FOUND');

    const otherAsst = await apiJson(hub.hubURL, otherAuth.cookie, '/api/assistant');
    assert.equal(otherAsst.status, 200);
    assert.equal(otherAsst.json.assistant, null);

    const otherRoutes = await apiJson(hub.hubURL, otherAuth.cookie, '/api/assistant/routes');
    assert.equal(otherRoutes.status, 200);
    assert.deepEqual(otherRoutes.json.routes, []);

    const otherTask = await apiJson(hub.hubURL, otherAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}`);
    assert.equal(otherTask.status, 404);

    const otherDeliveries = await apiJson(hub.hubURL, otherAuth.cookie, `/api/projects/${projectAId}/tasks/${task1.id}/deliveries`);
    assert.equal(otherDeliveries.status, 404);

    const otherCandidates = await apiJson(hub.hubURL, otherAuth.cookie, candidatePath);
    assert.equal(otherCandidates.status, 404);
    const rejectPath = `${candidatePath}/${deliveryId}/reject`;
    const foreignDecision = await apiJson(hub.hubURL, otherAuth.cookie, rejectPath, { method: 'POST', body: {} });
    assert.equal(foreignDecision.status, 404);
    const archivedDecision = await apiJson(hub.hubURL, ownerAuth.cookie, rejectPath, { method: 'POST', body: {} });
    assert.equal(archivedDecision.status, 409);
    assert.equal(archivedDecision.json?.code, 'PROJECT_ARCHIVED');

    const otherRouteAccept = await apiJson(hub.hubURL, otherAuth.cookie, `/api/assistant/routes/${currentRouteId}/accept`, {
      method: 'POST',
    });
    assert.equal(otherRouteAccept.status, 404);
    console.log('[pass][REAL HUB+SQLITE] 11. Cross-account isolation verified (qaother gets null/empty/404 on qaowner resources)');

    const ownerRunPath = `/orchestrate/runs/${originalRunId}`;
    await withExpectedHttpStatuses([409], async () => {
      await page.goto(`${baseURL}${ownerRunPath}`);
      await page.locator('#orchestration-history button', { hasText: 'Settings' }).click();
      await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Logout' }).click();
      await page.locator('#password').waitFor();
    });
    assert.equal(page.url(), `${baseURL}/`);
    const postLogoutRequests = [];
    page.on('request', (request) => postLogoutRequests.push(new URL(request.url()).pathname));
    await page.locator('#username').fill('qaother');
    await page.locator('#password').fill(otherPass);
    await page.locator('form button[type="submit"]').click();
    await page.locator('main form textarea').waitFor();
    assert.equal(page.url(), `${baseURL}/`);
    assert.ok(!postLogoutRequests.some((pathname) => pathname.startsWith(`/api/orchestrations/${originalRunId}`)));
    console.log('[pass][REAL HUB+SQLITE] 12. Signing into a second account after logout opens Chat without reading the previous run');

    const unexpectedHttp = observedNonOkResponses.filter((item) => {
      if (item.status === 401 && item.method === 'GET' && item.pathname === '/api/me') return false;
      if (item.status === 409 && item.method === 'GET' && /\/cli-config\/presets$/.test(item.pathname)) return false;
      if (item.status === 503 && item.method === 'POST' && item.pathname === `/api/projects/${projectAId}/tasks/${task1.id}/runs`) return false;
      if (item.status === 503 && item.method === 'GET' && item.pathname === `/api/sessions/${olderOffListSid}`) return false;
      if (item.status === 409 && item.method === 'POST' && item.pathname === `/api/assistant/routes/${staleRouteId}/accept`) return false;
      if (item.status === 404 && item.method === 'GET' && item.pathname === `/api/sessions/${assistantSid}`) return false;
      return true;
    });
    assert.deepEqual(unexpectedHttp, [], `unexpected browser 4xx/5xx responses: ${JSON.stringify(unexpectedHttp)}`);
    assert.deepEqual(pageErrors, [], `unexpected pageerror(s): ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(unexpectedConsoleErrors, [], `unexpected console.error(s): ${JSON.stringify(unexpectedConsoleErrors)}`);

    console.log(
      'LIVE REAL-HUB+SQLITE E2E SMOKE SUITE PASSED: work-execution-assistant-real-hub-smoke.mjs',
      JSON.stringify({
        coverage: {
          hubAndSqlite: 'REAL_COMPILED_GO_HUB_AND_SQLITE',
          frontendAssets: USE_EMBEDDED_STATIC ? 'REAL_EMBEDDED_STATIC' : 'TEMP_VITE_BUNDLE_AND_PROXY',
          bridges: 'MOCKED_REVERSE_WS_FIXTURE_BRIDGES',
        },
        projectAId,
        task1Id: task1.id,
        originalRunId,
        deliveryId,
        assistantSid,
        bridgeADispatches: bridgeA.dispatchedOrchestrations.length,
        bridgeAChatPrompts: bridgeA.receivedChatPrompts.length,
        expectedNonOkResponses: observedNonOkResponses,
      }),
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const bridge of bridges) await bridge.close().catch(() => {});
    if (proxy) await proxy.stop().catch(() => {});
    if (hub) await hub.stop().catch(() => {});
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('LIVE REAL-HUB+SQLITE E2E SMOKE SUITE FAILED:', err);
  process.exit(1);
});
