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

// LIVE REAL-HUB + SQLITE E2E SMOKE SUITE FOR PB-11 PROJECT SCHEDULING:
// - REAL: Freshly compiled Go Hub binary from the local Go source tree (compiled into /tmp)
// - REAL: Isolated temp SQLite database, temp YAML config, cookie auth, HTTP API, WS router,
//         real 1-second runProjectSchedules dispatch loop, schedule revision conflicts,
//         create & run-now requestId replay, requirement drift auto-pause, and archive read-only
// - FRONTEND:
//   * Default: Production frontend bundle (`vite build --outDir /tmp/.../dist`) served via ephemeral HTTP+WS proxy
//   * USE_EMBEDDED_STATIC=1: Served DIRECTLY from compiled real Go Hub's embedded `internal/web/static/` (zero proxy!)
// - MOCKED BRIDGE: 1 deterministic reverse-WebSocket PB-11 v2+ fixture Bridge (no real LLM/CLI calls)
// NEVER writes to production data, real user accounts, or repository source files.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHARED_GO_TREE = process.env.PROJECT_WORK_HUB_SOURCE_DIR || path.resolve(__dirname, '..');
const USE_EMBEDDED_STATIC = !['0', 'false'].includes(process.env.USE_EMBEDDED_STATIC);
const DEFAULT_CHROMIUM_PATH =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';

const VERIFIED_HEAD = 'd4'.repeat(20);
const VERIFIED_SOURCE_DIGEST = 'e5'.repeat(32);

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
    await new Promise((resolve) => setTimeout(resolve, 60));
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
  { name, machineId, hostname, workingDirs, capabilities },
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
  let holdOrchestrationCompletion = false;
  const heldCompletionCallbacks = [];

  const registered = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`fixture bridge ${name} timed out waiting for registered`)),
      15000,
    );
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
            version: 'qa-schedules-smoke-2',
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
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'orchestration_event', payload: eventPayload }));
          }
        };

        const finishNode = () => {
          const nativeBinding = {
            runtime: node.runtime || 'codex',
            slot: node.workerSlot || node.name,
            sessionId: `native-${node.name}`,
            cwd,
          };
          if (node.name === 'review' || node.role === 'reviewer') {
            const cmdId = `sched-verify-cmd-${payload.promptSeq || 1}`;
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
            const runEndData = {
              terminalReason: 'verified-early',
              verifierVerdict: { status: 'pass', reason: 'Scheduled check verified' },
              nativeBinding,
              ...(payload.projectTask
                ? {
                    projectVerification: {
                      task: payload.projectTask,
                      promptSeq: payload.promptSeq,
                      gitHead: VERIFIED_HEAD,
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
              content: `Verified scheduled run for prompt #${payload.promptSeq || 1}`,
              runEndData,
            });
          } else {
            sendEvent({
              runId: payload.runId,
              kind: 'run.end',
              task: ref,
              content: `Completed ${node.name} for prompt #${payload.promptSeq || 1}`,
              runEndData: { nativeBinding },
            });
          }
        };

        setTimeout(() => {
          sendEvent({ runId: payload.runId, kind: 'run.start', task: ref });
          if (holdOrchestrationCompletion) {
            heldCompletionCallbacks.push(finishNode);
          } else {
            finishNode();
          }
        }, 20);
      }
    });
  });

  const agentId = registered.agentId;
  assert.ok(agentId, `fixture bridge ${name} did not receive agentId`);

  return {
    agentId,
    dispatchedOrchestrations,
    setHoldOrchestration(hold) {
      holdOrchestrationCompletion = Boolean(hold);
    },
    getHeldCount() {
      return heldCompletionCallbacks.length;
    },
    releaseHeldOrchestrations() {
      holdOrchestrationCompletion = false;
      const pending = heldCompletionCallbacks.splice(0);
      for (const cb of pending) cb();
    },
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

async function main() {
  const frontendModeLabel = USE_EMBEDDED_STATIC
    ? 'REAL EMBEDDED STATIC (internal/web/static served directly by compiled Go Hub)'
    : 'TEMP VITE BUNDLE + PROXY';
  console.log(
    `[REAL HUB+SQLITE | SCHEDULES SMOKE] Starting isolated E2E smoke test (${frontendModeLabel})...`,
  );

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'proofbuddy-schedules-live-'));
  const binPath = path.join(tempDir, 'codex-bridge');
  const distDir = path.join(tempDir, 'dist');
  const configDir = path.join(tempDir, 'configs');
  const dbPath = path.join(tempDir, 'smoke.db');
  const repoA = path.join(tempDir, 'repo-schedules-alpha');

  let hub = null;
  let proxy = null;
  let browser = null;
  let bridge = null;

  const pageErrors = [];
  const unexpectedConsoleErrors = [];
  let expectedStatuses = new Set();

  const withExpectedHttpStatuses = async (statuses, fn) => {
    const prev = expectedStatuses;
    expectedStatuses = new Set(statuses);
    try {
      const result = await fn();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    } finally {
      expectedStatuses = prev;
    }
  };

  try {
    await mkdir(repoA, { recursive: true });
    const hubPort = await findFreePort();
    const proxyPort = USE_EMBEDDED_STATIC ? 0 : await findFreePort();
    const jwtSecret = crypto.randomBytes(32).toString('hex');

    if (USE_EMBEDDED_STATIC) {
      await buildTempHubBinary(binPath);
    } else {
      await Promise.all([buildTempHubBinary(binPath), buildFrontendBundle(distDir)]);
    }

    await writeTempHubConfig(configDir, { hubPort, proxyPort, dbPath, jwtSecret });
    const hubEnv = isolatedHubEnv(configDir);

    const ownerPass = 'SchedOwner!2026';
    const otherPass = 'SchedOther!2026';
    await seedHubUser(binPath, hubEnv, tempDir, 'schedowner', ownerPass);
    await seedHubUser(binPath, hubEnv, tempDir, 'schedother', otherPass);

    hub = await startRealHub(binPath, hubEnv, tempDir, hubPort);
    let baseURL = hub.hubURL;
    if (!USE_EMBEDDED_STATIC) {
      proxy = await startStaticAndHubProxy(proxyPort, hubPort, distDir);
      baseURL = proxy.url;
    }

    const ownerAuth = await loginApi(hub.hubURL, 'schedowner', ownerPass);
    const otherAuth = await loginApi(hub.hubURL, 'schedother', otherPass);

    const readyReview = { available: true, browserApproval: true, approvalMode: 'review-required' };
    bridge = await registerFixtureBridge(hub.hubURL, hubPort, ownerAuth.cookie, {
      name: 'Schedule Machine (PB-11 v2+)',
      machineId: 'live-sched-machine-v2',
      hostname: 'sched-machine.local',
      workingDirs: [repoA],
      capabilities: {
        durableTaskGraph: true,
        automationInteractions: 1,
        projectTasks: 2,
        collaborationTemplates: ['codex-claude-antigravity-v1'],
        orchestration: { codex: readyReview, claude: readyReview, antigravity: readyReview },
      },
    });
    console.log(
      `[pass][REAL HUB+SQLITE] 1. Compiled real Go Hub (${USE_EMBEDDED_STATIC ? 'direct embedded static' : 'temp Vite + proxy'}), seeded users, connected PB-11 v2+ fixture Bridge`,
    );

    // Seed Project, Requirement v1, and Task 1 in real SQLite
    const projRes = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/projects', {
      method: 'POST',
      body: {
        name: 'Scheduled Proof Project',
        description: 'Real Go Hub + SQLite project scheduling verification.',
        agentId: bridge.agentId,
        cwd: repoA,
      },
    });
    assert.equal(projRes.status, 201, `create project failed: ${projRes.status} ${projRes.text}`);
    const projectId = projRes.json.project.id;

    const reqRes = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/requirements`,
      {
        method: 'POST',
        body: {
          title: 'Bounded Scheduled Proof Contract',
          specification: 'v1: Verify lemmas cleanly within bounded turn limits.',
        },
      },
    );
    assert.equal(reqRes.status, 201, `create requirement failed: ${reqRes.status} ${reqRes.text}`);
    const reqId = reqRes.json.requirement.id;

    const taskRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectId}/tasks`, {
      method: 'POST',
      body: {
        title: 'Task 1: Periodic Safety Verification',
        goal: 'Run bounded safety verification checks.',
        requirementId: reqId,
      },
    });
    assert.equal(taskRes.status, 201, `create task failed: ${taskRes.status} ${taskRes.text}`);
    const task1 = taskRes.json.task;

    // Cross-user isolation check on real Hub
    const foreignGet = await apiJson(
      hub.hubURL,
      otherAuth.cookie,
      `/api/projects/${projectId}/schedules`,
    );
    assert.equal(foreignGet.status, 404, 'foreign user must receive 404 on schedules list');

    // Direct real-Hub HTTP contract checks:
    // create 201 -> paused run-now 409 -> exact create replay 200 -> conflict create 409
    const apiCreatePayload = {
      taskId: task1.id,
      requirementVersion: 1,
      prompt: 'Direct API contract schedule',
      maxTurns: 1,
      intervalSeconds: 3600,
      enabled: false,
      requestId: 'pscr_api_contract_1',
    };
    const apiCreated = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/schedules`,
      { method: 'POST', body: apiCreatePayload },
    );
    assert.equal(apiCreated.status, 201, `expected 201 create, got ${apiCreated.status} ${apiCreated.text}`);
    const apiSchedId = apiCreated.json.schedule.id;

    const pausedRunNow = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/schedules/${apiSchedId}/run-now`,
      { method: 'POST', body: { requestId: 'psrn_paused_reject', expectedRevision: 1 } },
    );
    assert.equal(pausedRunNow.status, 409);
    assert.equal(pausedRunNow.json?.code, 'PROJECT_SCHEDULE_PAUSED');

    const apiReplayed = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/schedules`,
      { method: 'POST', body: apiCreatePayload },
    );
    assert.equal(apiReplayed.status, 200, `expected 200 create replay, got ${apiReplayed.status}`);
    assert.equal(apiReplayed.json.schedule.id, apiSchedId);

    const apiConflict = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/schedules`,
      { method: 'POST', body: { ...apiCreatePayload, intervalSeconds: 1200 } },
    );
    assert.equal(apiConflict.status, 409);
    assert.equal(apiConflict.json?.code, 'PROJECT_SCHEDULE_REQUEST_CONFLICT');
    console.log(
      '[pass][REAL HUB+SQLITE] 2. Real Hub API contract verified (user isolation 404, create 201, paused run-now 409, create replay 200, create conflict 409)',
    );

    // Launch real Chromium browser
    const executablePath = resolveExecutablePath();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(25000);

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
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });

    // Real cookie login via UI
    await withExpectedHttpStatuses([401], async () => {
      await page.goto(`${baseURL}/work/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
      await page.locator('#username').waitFor({ state: 'visible' });
    });
    await page.locator('#username').fill('schedowner');
    await page.locator('#password').fill(ownerPass);
    await page.locator('button[type="submit"]').click();
    await page.getByTestId('work-schedules-section').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, 'Real Hub /work/projects/:id 1440x900');

    // 3. Browser UI Create (201) + Enable + Pause + Enable + Real 409 Edit Conflict Preserving Draft
    await page.getByTestId(`work-task-schedule-${task1.id}`).click();
    await page.getByTestId('work-schedule-create-form').waitFor({ state: 'visible' });
    await page.getByTestId('work-schedule-create-preset-1h').click();
    await page.getByTestId('work-schedule-create-max-turns').fill('1');
    await page.getByTestId('work-schedule-create-prompt').fill('Scheduled bounded check v1');
    assert.equal(await page.getByTestId('work-schedule-create-enabled').isChecked(), false);

    const createRespPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/projects/${projectId}/schedules`) && res.request().method() === 'POST',
    );
    await page.getByTestId('work-schedule-create-submit').click();
    const createResp = await createRespPromise;
    assert.equal(createResp.status(), 201, `expected real 201 create, got ${createResp.status()}`);
    const uiSchedule = (await createResp.json()).schedule;
    const schedId = uiSchedule.id;
    assert.equal(uiSchedule.revision, 1);
    assert.equal(uiSchedule.enabled, false);
    await page.getByTestId(`work-schedule-item-${schedId}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`work-schedule-run-now-${schedId}`).isDisabled(), true);

    // Enable (rev 1 -> 2), Pause (rev 2 -> 3), Enable (rev 3 -> 4)
    await page.getByTestId(`work-schedule-toggle-enabled-${schedId}`).click();
    await waitUntil(async () =>
      (await page.getByTestId(`work-schedule-revision-${schedId}`).innerText()).includes('rev 2'),
    );
    await page.getByTestId(`work-schedule-next-at-${schedId}`).waitFor({ state: 'visible' });

    await page.getByTestId(`work-schedule-toggle-enabled-${schedId}`).click();
    await waitUntil(async () =>
      (await page.getByTestId(`work-schedule-revision-${schedId}`).innerText()).includes('rev 3'),
    );
    assert.equal(await page.getByTestId(`work-schedule-run-now-${schedId}`).isDisabled(), true);

    await page.getByTestId(`work-schedule-toggle-enabled-${schedId}`).click();
    await waitUntil(async () =>
      (await page.getByTestId(`work-schedule-revision-${schedId}`).innerText()).includes('rev 4'),
    );

    // Real 409 PROJECT_SCHEDULE_REVISION_CHANGED edit conflict preserving draft
    await page.getByTestId(`work-schedule-edit-btn-${schedId}`).click();
    await page.getByTestId(`work-schedule-edit-prompt-${schedId}`).fill('Draft preserved across real 409');

    // Concurrent external edit on real SQLite advancing rev 4 -> rev 5
    const concurrentPatch = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/schedules/${schedId}`,
      { method: 'PATCH', body: { expectedRevision: 4, maxTurns: 2 } },
    );
    assert.equal(concurrentPatch.status, 200);
    assert.equal(concurrentPatch.json.schedule.revision, 5);

    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId(`work-schedule-edit-save-${schedId}`).click();
      await page.getByTestId(`work-schedule-edit-conflict-${schedId}`).waitFor({ state: 'visible' });
    });
    assert.equal(
      await page.getByTestId(`work-schedule-edit-prompt-${schedId}`).inputValue(),
      'Draft preserved across real 409',
    );
    await page.getByTestId(`work-schedule-edit-conflict-retry-${schedId}`).click();
    await page.getByTestId(`work-schedule-edit-form-${schedId}`).waitFor({ state: 'detached' });
    await waitUntil(async () =>
      (await page.getByTestId(`work-schedule-revision-${schedId}`).innerText()).includes('rev 6'),
    );
    console.log(
      `[pass][REAL HUB+SQLITE] 3. Browser UI create (201), enable/pause/enable, & real 409 edit conflict recovery (${schedId} -> rev 6) verified`,
    );

    const policyPath = '/api/assistant/dispatch-policy';
    await page.goto(`${baseURL}/workspace`, { waitUntil: 'domcontentloaded' });
    const policyControl = page.getByTestId('assistant-dispatch-policy-control');
    const policyToggle = policyControl.getByTestId('assistant-dispatch-policy-toggle-btn');
    await waitUntil(async () => (await policyControl.getAttribute('data-policy-revision')) === '1');
    await policyToggle.click();
    await waitUntil(async () => (await policyControl.getAttribute('data-policy-paused')) === 'true');
    assert.equal(await policyControl.getAttribute('data-policy-revision'), '2');
    const policyConflict = await apiJson(hub.hubURL, ownerAuth.cookie, policyPath, {
      method: 'PATCH', body: { paused: false, expectedRevision: 1 },
    });
    assert.equal(policyConflict.status, 409);
    assert.equal(policyConflict.json?.code, 'PROJECT_DISPATCH_POLICY_CHANGED');
    const policyReplay = await apiJson(hub.hubURL, ownerAuth.cookie, policyPath, {
      method: 'PATCH', body: { paused: true, expectedRevision: 2 },
    });
    assert.equal(policyReplay.status, 200);
    assert.deepEqual(policyReplay.json?.policy, { paused: true, revision: 2 });
    const otherPolicy = await apiJson(hub.hubURL, otherAuth.cookie, policyPath);
    assert.deepEqual(otherPolicy.json?.policy, { paused: false, revision: 1 });
    await page.goto(`${baseURL}/work/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-schedules-dispatch-paused-notice').waitFor({ state: 'visible' });
    const runNowButton = page.getByTestId(`work-schedule-run-now-${schedId}`);
    const dispatchError = page.getByTestId(`work-schedule-error-${schedId}`);
    await withExpectedHttpStatuses([409], async () => {
      await runNowButton.click();
      await dispatchError.waitFor({ state: 'visible' });
    });
    assert.equal(await dispatchError.getAttribute('data-error-code'), 'PROJECT_DISPATCH_PAUSED');
    await page.goto(`${baseURL}/workspace`, { waitUntil: 'domcontentloaded' });
    await waitUntil(async () => (await policyControl.getAttribute('data-policy-paused')) === 'true');
    await policyToggle.click();
    await waitUntil(async () => (await policyControl.getAttribute('data-policy-paused')) === 'false');
    assert.equal(await policyControl.getAttribute('data-policy-revision'), '3');
    const resumedPolicyFetch = page.waitForResponse(
      (res) => new URL(res.url()).pathname === policyPath && res.request().method() === 'GET',
    );
    await page.goto(`${baseURL}/work/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
    const resumedPolicyResponse = await resumedPolicyFetch;
    assert.equal(resumedPolicyResponse.status(), 200);
    assert.deepEqual((await resumedPolicyResponse.json()).policy, { paused: false, revision: 3 });
    await page.getByTestId('work-schedules-dispatch-paused-notice').waitFor({ state: 'hidden' });
    await waitUntil(() => runNowButton.isEnabled());
    console.log('[pass][REAL HUB+SQLITE] 3b. Assistant paused and resumed the account policy, server rejected fresh run-now while paused and another account was unaffected');

    // 4. Manual Run-Now (real 202 + simulated dropped 503 -> UI Retry -> real 200 idempotent replay)
    //    -> Real Hub scheduler dispatches through fixture Bridge -> accepted with originalRunId & #1
    //    -> Click run link in browser -> opens /orchestrate/runs/:originalRunId
    const runNowRoutePattern = `**/api/projects/${projectId}/schedules/${schedId}/run-now`;
    let droppedRunNowOnce = false;
    let firstRunNowOccId = '';
    await page.route(runNowRoutePattern, async (route) => {
      if (route.request().method() !== 'POST' || droppedRunNowOnce) {
        return route.continue();
      }
      droppedRunNowOnce = true;
      const realResp = await route.fetch();
      assert.equal(realResp.status(), 202, `expected real 202 on first run-now, got ${realResp.status()}`);
      const json = await realResp.json();
      firstRunNowOccId = json.occurrence.id;
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'STORE_ERROR', message: 'simulated dropped 202 response' }),
      });
    });

    await withExpectedHttpStatuses([503], async () => {
      await page.getByTestId(`work-schedule-run-now-${schedId}`).click();
      await page.getByTestId(`work-schedule-run-now-uncertain-${schedId}`).waitFor({ state: 'visible' });
    });
    await page.unroute(runNowRoutePattern);

    const replayRunNowRespPromise = page.waitForResponse(
      (res) =>
        res.url().endsWith(`/api/projects/${projectId}/schedules/${schedId}/run-now`) &&
        res.request().method() === 'POST',
    );
    await page.getByTestId(`work-schedule-run-now-retry-${schedId}`).click();
    const replayRunNowResp = await replayRunNowRespPromise;
    assert.equal(
      replayRunNowResp.status(),
      200,
      `expected real 200 replay on run-now retry, got ${replayRunNowResp.status()}`,
    );
    const replayedOcc = (await replayRunNowResp.json()).occurrence;
    assert.equal(replayedOcc.id, firstRunNowOccId, 'run-now replay must return identical occurrence id');
    await page.getByTestId(`work-schedule-run-now-result-${schedId}`).waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId(`work-schedule-run-now-result-${schedId}`).getAttribute('data-replayed'),
      'true',
    );

    // Wait for real Hub 1-second runProjectSchedules loop to dispatch through fixture Bridge -> accepted!
    const acceptedOcc1 = await waitUntil(async () => {
      const res = await apiJson(
        hub.hubURL,
        ownerAuth.cookie,
        `/api/projects/${projectId}/schedules/${schedId}/occurrences`,
      );
      if (res.status !== 200) return null;
      const found = (res.json.occurrences || []).find((o) => o.id === firstRunNowOccId);
      return found && found.state === 'accepted' && found.runId ? found : null;
    }, 'real Hub scheduler did not accept occurrence #1', 20000);
    const originalRunId = acceptedOcc1.runId;
    assert.equal(acceptedOcc1.promptSeq, 1);

    // Wait for fixture Bridge to complete the orchestration run
    await waitUntil(async () => {
      const tRes = await apiJson(
        hub.hubURL,
        ownerAuth.cookie,
        `/api/projects/${projectId}/tasks/${task1.id}`,
      );
      return tRes.status === 200 && tRes.json?.task?.runStatus === 'completed';
    }, `real Hub run ${originalRunId} did not finish`, 20000);

    // Refresh occurrences in UI -> verify accepted run link + #1 -> click SPA link -> /orchestrate/runs/:originalRunId
    await page.getByTestId(`work-schedule-occurrences-refresh-${schedId}`).click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId(`work-schedule-occurrence-state-${firstRunNowOccId}`)
          .getAttribute('data-occurrence-state')) === 'accepted',
    );
    assert.equal(
      await page
        .getByTestId(`work-schedule-occurrence-run-link-${firstRunNowOccId}`)
        .getAttribute('href'),
      `/orchestrate/runs/${originalRunId}`,
    );
    assert.equal(
      (
        await page.getByTestId(`work-schedule-occurrence-prompt-seq-${firstRunNowOccId}`).innerText()
      ).trim(),
      '#1',
    );

    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId(`work-schedule-occurrence-run-link-${firstRunNowOccId}`).click();
      await waitUntil(() => new URL(page.url()).pathname === `/orchestrate/runs/${originalRunId}`);
      await waitUntil(
        async () => (await page.locator('body').innerText()).includes('Task 1: Periodic Safety Verification'),
        'Orchestration page did not display bound scheduled task run',
      );
    });
    console.log(
      `[pass][REAL HUB+SQLITE] 4. Real run-now (202 + 200 replay) -> Hub 1s scheduler dispatched to Bridge -> accepted (${originalRunId} #1) & SPA run navigation verified`,
    );

    // 5. Busy (RUN_ACTIVE) deferred occurrence canceled via UI (POST .../cancel -> canceled)
    await page.goto(`${baseURL}/work/projects/${projectId}`, { waitUntil: 'networkidle' });
    await page.getByTestId(`work-schedule-item-${schedId}`).waitFor({ state: 'visible' });
    await page.getByTestId(`work-schedule-occurrences-toggle-${schedId}`).click();
    await page.getByTestId(`work-schedule-occurrences-${schedId}`).waitFor({ state: 'visible' });

    // Hold fixture Bridge on next run so originalRunId stays active (RUN_ACTIVE)
    bridge.setHoldOrchestration(true);
    const activeTriggerRes = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/schedules/${schedId}/run-now`,
      { method: 'POST', body: { requestId: 'psrn_hold_active_2', expectedRevision: 6 } },
    );
    assert.equal(activeTriggerRes.status, 202);
    await waitUntil(async () => {
      const tRes = await apiJson(
        hub.hubURL,
        ownerAuth.cookie,
        `/api/projects/${projectId}/tasks/${task1.id}`,
      );
      return tRes.status === 200 && tRes.json?.task?.runStatus === 'running' && bridge.getHeldCount() > 0;
    }, 'held run did not enter active running state', 20000);

    // Queue another run-now via UI while run is active -> Hub scheduler marks it deferred (RUN_ACTIVE)
    const deferredRunNowRespPromise = page.waitForResponse(
      (res) =>
        res.url().endsWith(`/api/projects/${projectId}/schedules/${schedId}/run-now`) &&
        res.request().method() === 'POST',
    );
    await page.getByTestId(`work-schedule-run-now-${schedId}`).click();
    const deferredRunNowResp = await deferredRunNowRespPromise;
    assert.equal(deferredRunNowResp.status(), 202);
    const deferredOccId = (await deferredRunNowResp.json()).occurrence.id;

    await waitUntil(async () => {
      const res = await apiJson(
        hub.hubURL,
        ownerAuth.cookie,
        `/api/projects/${projectId}/schedules/${schedId}/occurrences`,
      );
      const found = (res.json?.occurrences || []).find((o) => o.id === deferredOccId);
      return found && found.state === 'deferred' && found.reason === 'RUN_ACTIVE';
    }, `occurrence ${deferredOccId} did not become deferred (RUN_ACTIVE)`, 20000);

    await page.getByTestId(`work-schedule-occurrences-refresh-${schedId}`).click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId(`work-schedule-occurrence-state-${deferredOccId}`)
          .getAttribute('data-occurrence-state')) === 'deferred',
    );
    assert.ok(
      (await page.getByTestId(`work-schedule-occurrence-reason-${deferredOccId}`).innerText()).includes(
        'RUN_ACTIVE',
      ),
    );
    await page.getByTestId(`work-schedule-occurrence-cancel-${deferredOccId}`).click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId(`work-schedule-occurrence-state-${deferredOccId}`)
          .getAttribute('data-occurrence-state')) === 'canceled',
    );
    assert.ok(
      (await page.getByTestId(`work-schedule-occurrence-reason-${deferredOccId}`).innerText()).includes(
        'CANCELED_BY_OWNER',
      ),
    );

    // Release held Bridge run and wait for completion
    bridge.releaseHeldOrchestrations();
    await waitUntil(async () => {
      const tRes = await apiJson(
        hub.hubURL,
        ownerAuth.cookie,
        `/api/projects/${projectId}/tasks/${task1.id}`,
      );
      return tRes.status === 200 && tRes.json?.task?.runStatus === 'completed';
    }, 'released run did not finish completing', 20000);
    console.log(
      '[pass][REAL HUB+SQLITE] 5. Active-run deferred (RUN_ACTIVE) occurrence canceled via UI (POST .../cancel -> CANCELED_BY_OWNER) verified',
    );

    // 6. Revise Requirement v1 -> v2 -> next occurrence blocked (PROJECT_TASK_REVISION_CHANGED) & auto-paused
    //    -> UI displays drift + blocked reason -> explicitly adopt v2 & re-enable -> next occurrence accepted on SAME originalRunId with #3!
    const revV2Res = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/requirements/${reqId}/revisions`,
      {
        method: 'POST',
        body: {
          baseVersion: 1,
          specification: 'v2: Extended safety criteria requiring explicit re-authorization.',
          reason: 'Expand verification scope to v2',
          affectedTaskIds: [task1.id],
        },
      },
    );
    assert.equal(revV2Res.status, 201, `revise requirement failed: ${revV2Res.status} ${revV2Res.text}`);

    const staleTriggerRes = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/schedules/${schedId}/run-now`,
      { method: 'POST', body: { requestId: 'psrn_stale_v1_blocked', expectedRevision: 6 } },
    );
    assert.equal(staleTriggerRes.status, 202);
    const blockedOccId = staleTriggerRes.json.occurrence.id;

    // Wait for real Hub scheduler loop to block occurrence & auto-pause schedule (rev 6 -> rev 7, enabled=false)
    await waitUntil(async () => {
      const [occRes, schedListRes] = await Promise.all([
        apiJson(
          hub.hubURL,
          ownerAuth.cookie,
          `/api/projects/${projectId}/schedules/${schedId}/occurrences`,
        ),
        apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${projectId}/schedules`),
      ]);
      const occ = (occRes.json?.occurrences || []).find((o) => o.id === blockedOccId);
      const sched = (schedListRes.json?.schedules || []).find((s) => s.id === schedId);
      return (
        occ &&
        occ.state === 'blocked' &&
        occ.reason === 'PROJECT_TASK_REVISION_CHANGED' &&
        sched &&
        sched.enabled === false &&
        sched.revision === 7
      );
    }, 'real Hub scheduler did not block drifted occurrence and auto-pause schedule', 20000);

    const inboxWithIssue = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/inbox');
    assert.equal(inboxWithIssue.status, 200);
    assert.equal(inboxWithIssue.json.scheduleIssuesUnavailable, false);
    const issue = inboxWithIssue.json.scheduleIssues.find((item) => item.occurrenceId === blockedOccId);
    assert.ok(issue, 'real scheduler block was missing from the owner inbox');
    assert.equal(issue.projectId, projectId);
    assert.equal(issue.taskId, task1.id);
    assert.equal(issue.scheduleId, schedId);
    assert.equal(issue.requirementVersion, 1);
    assert.equal(issue.state, 'blocked');
    assert.equal(issue.reason, 'PROJECT_TASK_REVISION_CHANGED');
    const otherInbox = await apiJson(hub.hubURL, otherAuth.cookie, '/api/inbox');
    assert.equal(otherInbox.status, 200);
    assert.deepEqual(otherInbox.json.scheduleIssues, []);

    await page.getByTestId('shell-nav-inbox').click();
    const issueLink = page.getByTestId(`inbox-open-schedule-issue-${blockedOccId}`);
    await issueLink.waitFor({ state: 'visible' });
    await issueLink.click();
    const verifyIssueLink = async () => {
      const occurrence = page.getByTestId(`work-schedule-occurrence-${blockedOccId}`);
      await occurrence.getByTestId('work-highlighted-occurrence-badge').waitFor({ state: 'visible' });
      assert.equal(await occurrence.getAttribute('data-highlighted-occurrence'), 'true');
      const landed = new URL(page.url());
      assert.equal(landed.pathname, `/work/projects/${projectId}`);
      assert.equal(landed.searchParams.get('task'), task1.id);
      assert.equal(landed.searchParams.get('schedule'), schedId);
      assert.equal(landed.searchParams.get('occurrence'), blockedOccId);
    };
    await verifyIssueLink();
    await page.reload({ waitUntil: 'networkidle' });
    await verifyIssueLink();
    console.log('[pass][REAL HUB+SQLITE] 6a. Inbox opens the owned blocked batch and reload restores the exact project, task, plan, and occurrence');

    // Verify the plan authorization and original blocked receipt before re-enabling.
    await page.getByTestId(`work-schedule-drift-${schedId}`).waitFor({ state: 'visible' });
    assert.ok((await page.getByTestId(`work-schedule-drift-${schedId}`).innerText()).includes('v1 → v2'));
    assert.equal(
      await page.getByTestId(`work-schedule-status-${schedId}`).getAttribute('data-schedule-enabled'),
      'false',
    );
    assert.ok((await page.getByTestId(`work-schedule-revision-${schedId}`).innerText()).includes('rev 7'));

    await page.getByTestId(`work-schedule-occurrence-${blockedOccId}`).waitFor({ state: 'visible' });
    assert.equal(
      await page
        .getByTestId(`work-schedule-occurrence-state-${blockedOccId}`)
        .getAttribute('data-occurrence-state'),
      'blocked',
    );
    assert.ok(
      (await page.getByTestId(`work-schedule-occurrence-reason-${blockedOccId}`).innerText()).includes(
        'PROJECT_TASK_REVISION_CHANGED',
      ),
    );

    // Explicitly adopt v2 & re-enable in inline editor (rev 7 -> rev 8)
    await page.getByTestId(`work-schedule-edit-btn-${schedId}`).click();
    await page.getByTestId(`work-schedule-edit-adopt-version-${schedId}`).check();
    await page.getByTestId(`work-schedule-edit-enabled-${schedId}`).check();
    await page.getByTestId(`work-schedule-edit-save-${schedId}`).click();
    await page.getByTestId(`work-schedule-edit-form-${schedId}`).waitFor({ state: 'detached' });
    await waitUntil(async () =>
      (await page.getByTestId(`work-schedule-revision-${schedId}`).innerText()).includes('rev 8'),
    );
    assert.equal(await page.getByTestId(`work-schedule-drift-${schedId}`).count(), 0);
    assert.ok((await page.getByTestId(`work-schedule-auth-version-${schedId}`).innerText()).includes('v2'));
    const inboxAfterAdoption = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/inbox');
    assert.equal(inboxAfterAdoption.status, 200);
    assert.equal(inboxAfterAdoption.json.scheduleIssues.some((item) => item.scheduleId === schedId), false);

    // Trigger Run Now via UI -> next occurrence accepted on SAME originalRunId with promptSeq #3!
    const v2RunNowPromise = page.waitForResponse(
      (res) =>
        res.url().endsWith(`/api/projects/${projectId}/schedules/${schedId}/run-now`) &&
        res.request().method() === 'POST',
    );
    await page.getByTestId(`work-schedule-run-now-${schedId}`).click();
    const v2RunNowResp = await v2RunNowPromise;
    assert.equal(v2RunNowResp.status(), 202);
    const v2OccId = (await v2RunNowResp.json()).occurrence.id;

    const acceptedOccV2 = await waitUntil(async () => {
      const res = await apiJson(
        hub.hubURL,
        ownerAuth.cookie,
        `/api/projects/${projectId}/schedules/${schedId}/occurrences`,
      );
      const found = (res.json?.occurrences || []).find((o) => o.id === v2OccId);
      return found && found.state === 'accepted' && found.runId ? found : null;
    }, 'v2 re-authorized occurrence was not accepted by real Hub scheduler', 20000);
    assert.equal(
      acceptedOccV2.runId,
      originalRunId,
      're-authorized schedule MUST continue on the SAME originalRunId',
    );
    assert.ok(
      Number.isInteger(acceptedOccV2.promptSeq) && acceptedOccV2.promptSeq > acceptedOcc1.promptSeq,
      `expected strictly incremented promptSeq > ${acceptedOcc1.promptSeq}, got ${acceptedOccV2.promptSeq}`,
    );
    assert.equal(acceptedOccV2.requirementVersion, 2);

    await page.getByTestId(`work-schedule-occurrences-refresh-${schedId}`).click();
    await waitUntil(
      async () =>
        (await page
          .getByTestId(`work-schedule-occurrence-state-${v2OccId}`)
          .getAttribute('data-occurrence-state')) === 'accepted',
    );
    assert.equal(
      await page.getByTestId(`work-schedule-occurrence-run-link-${v2OccId}`).getAttribute('href'),
      `/orchestrate/runs/${originalRunId}`,
    );
    assert.equal(
      (await page.getByTestId(`work-schedule-occurrence-prompt-seq-${v2OccId}`).innerText()).trim(),
      `#${acceptedOccV2.promptSeq}`,
    );
    console.log(
      `[pass][REAL HUB+SQLITE] 6. Requirement v1->v2 blocked & auto-paused -> UI explicit v2 adopt + re-enable -> accepted on SAME originalRunId (${originalRunId} #${acceptedOccV2.promptSeq}) verified`,
    );

    // 7. Archive project -> UI switches to read-only schedules & occurrence history while keeping accepted run links readable
    const archiveRes = await apiJson(
      hub.hubURL,
      ownerAuth.cookie,
      `/api/projects/${projectId}/archive`,
      { method: 'POST' },
    );
    assert.equal(archiveRes.status, 200);

    await page.goto(`${baseURL}/work/projects/${projectId}`, { waitUntil: 'networkidle' });
    await page.getByTestId('work-schedules-archived-notice').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-schedule-create-toggle').count(), 0);
    assert.equal(await page.getByTestId(`work-schedule-toggle-enabled-${schedId}`).count(), 0);
    assert.equal(await page.getByTestId(`work-schedule-run-now-${schedId}`).count(), 0);
    assert.equal(await page.getByTestId(`work-schedule-edit-btn-${schedId}`).count(), 0);

    await page.getByTestId(`work-schedule-occurrences-toggle-${schedId}`).click();
    await page.getByTestId(`work-schedule-occurrence-${v2OccId}`).waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId(`work-schedule-occurrence-run-link-${v2OccId}`).getAttribute('href'),
      `/orchestrate/runs/${originalRunId}`,
    );
    console.log(
      '[pass][REAL HUB+SQLITE] 7. Archived project read-only schedules & readable accepted run links verified',
    );

    // Use a fresh project to observe the real scheduler through several paused ticks.
    const ownerRequest = (pathname, options) => apiJson(hub.hubURL, ownerAuth.cookie, pathname, options);
    const pausedPolicy = await ownerRequest(policyPath, {
      method: 'PATCH', body: { paused: true, expectedRevision: 3 },
    });
    assert.equal(pausedPolicy.status, 200);
    const catchUpProject = await ownerRequest('/api/projects', {
      method: 'POST', body: { name: 'Workspace pause clock fixture', agentId: bridge.agentId, cwd: repoA },
    });
    assert.equal(catchUpProject.status, 201);
    const catchUpPath = `/api/projects/${catchUpProject.json.project.id}`;
    const catchUpTask = await ownerRequest(`${catchUpPath}/tasks`, {
      method: 'POST', body: { title: 'Check coalesced slot', goal: 'Run one bounded fixture turn' },
    });
    assert.equal(catchUpTask.status, 201);
    const catchUpPlan = await ownerRequest(`${catchUpPath}/schedules`, {
      method: 'POST', body: { taskId: catchUpTask.json.task.id, requirementVersion: 0, maxTurns: 1,
        intervalSeconds: 3, enabled: true, requestId: 'pscr_workspace_pause_clock' },
    });
    assert.equal(catchUpPlan.status, 201);
    const { id: catchUpId, nextAt: firstDue } = catchUpPlan.json.schedule;
    const catchUpPlanPath = `${catchUpPath}/schedules/${catchUpId}`;
    await waitUntil(() => Date.now() >= (firstDue + 4) * 1000, 'did not reach the second due slot', 12000);
    const pausedOccurrences = await ownerRequest(`${catchUpPlanPath}/occurrences`);
    assert.equal(pausedOccurrences.status, 200);
    assert.deepEqual(pausedOccurrences.json.occurrences, []);
    const pausedPlanList = await ownerRequest(`${catchUpPath}/schedules`);
    assert.equal(pausedPlanList.json.schedules[0].nextAt, firstDue);
    const resumed = await ownerRequest(policyPath, { method: 'PATCH', body: { paused: false, expectedRevision: 4 } });
    assert.equal(resumed.status, 200);
    const occurrences = await waitUntil(async () => {
      const response = await ownerRequest(`${catchUpPlanPath}/occurrences`);
      return response.status === 200 && response.json.occurrences.length ? response.json.occurrences : null;
    }, 'the real scheduler did not register the resumed due slot');
    assert.ok(occurrences.every((item) => item.scheduledAt >= firstDue + 3), 'a previously missed older slot was queued');
    const stoppedCatchUpPlan = await ownerRequest(catchUpPlanPath, {
      method: 'PATCH', body: { enabled: false, expectedRevision: 1 },
    });
    assert.equal(stoppedCatchUpPlan.status, 200);
    console.log('[pass][REAL HUB+SQLITE] 8. Paused scheduler kept the clock and registered no occurrences over two due slots, then resumed at the coalesced slot');

    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `Unexpected console errors: ${JSON.stringify(unexpectedConsoleErrors)}`,
    );
    console.log(
      `[PASS] PB-11 Project Scheduling real-Hub + SQLite smoke suite passed (${USE_EMBEDDED_STATIC ? 'USE_EMBEDDED_STATIC=1' : 'temp Vite + proxy'}).`,
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (bridge) await bridge.close().catch(() => {});
    if (proxy) await proxy.stop().catch(() => {});
    if (hub) await hub.stop().catch(() => {});
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
