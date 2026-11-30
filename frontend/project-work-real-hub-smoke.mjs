import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

// Isolated end-to-end verification against a freshly compiled REAL Go Hub binary,
// temporary SQLite database, temporary YAML config, 2 fake reverse-WebSocket Bridges,
// and the local Vite frontend via an ephemeral reverse proxy.
// NEVER touches production data, online accounts, or shared worktree source files.

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHARED_GO_TREE = process.env.PROJECT_WORK_HUB_SOURCE_DIR || path.resolve(__dirname, '..');
const DEFAULT_CHROMIUM_PATH = '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';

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

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function isolatedHubEnv(configDir) {
  const env = { ...process.env };
  for (const key of [
    'CODEX_BRIDGE_ENV_FILE',
    'CODEX_BRIDGE_CONFIG_DIR',
    'APP_ENV',
    'APP_HOST',
    'APP_PORT',
    'HUB_DB_PATH',
    'HUB_COOKIE_SECURE',
    'JWT_SECRET',
    'HUB_USERNAME',
    'HUB_PASSWORD',
    'REGISTRATION_ENABLED',
  ]) {
    delete env[key];
  }
  env.CODEX_BRIDGE_CONFIG_DIR = configDir;
  env.APP_ENV = 'smoke';
  return env;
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

async function writeTempHubConfig(configDir, { hubPort, proxyPort, dbPath, jwtSecret }) {
  await mkdir(configDir, { recursive: true });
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
    '  allowed_origins:',
    `    - http://127.0.0.1:${proxyPort}`,
    `    - http://localhost:${proxyPort}`,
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

async function startViteDevServer() {
  const port = await findFreePort();
  const viteBin = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');
  const logs = [];
  const child = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: __dirname,
    env: { ...process.env, BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitUntil(async () => {
      if (child.exitCode !== null) {
        throw new Error(`Vite exited early (${child.exitCode}): ${logs.join('')}`);
      }
      try {
        const res = await fetch(url);
        return res.ok;
      } catch {
        return false;
      }
    }, `Vite dev server failed to start on ${url}`, 30000);
  } catch (err) {
    await stopChild(child);
    throw err;
  }
  return { port, url, logs, stop: () => stopChild(child) };
}

async function startReverseProxy(proxyPort, hubPort, vitePort) {
  const isHubPath = (urlPath = '/') => urlPath === '/health' || urlPath.startsWith('/api/') || urlPath.startsWith('/ws/');
  const activeSockets = new Set();

  const server = http.createServer((req, res) => {
    const targetPort = isHubPath(req.url) ? hubPort : vitePort;
    const headers = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: req.url,
        headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain' });
      }
      res.end(`proxy error: ${err.message}`);
    });
    req.pipe(proxyReq);
  });

  server.on('upgrade', (req, clientSocket, head) => {
    const targetPort = isHubPath(req.url) ? hubPort : vitePort;
    const upstream = net.connect(targetPort, '127.0.0.1', () => {
      const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        if (key.toLowerCase() === 'host') {
          headerLines.push(`Host: 127.0.0.1:${targetPort}`);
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
          // Ignore socket shutdown races.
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
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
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

async function registerFakeBridge(hubURL, hubPort, ownerCookie, { name, machineId, hostname, workingDirs, stayOnline }) {
  const tokenRes = await apiJson(hubURL, ownerCookie, '/api/bridge-tokens', {
    method: 'POST',
    body: { label: name, name },
  });
  assert.equal(tokenRes.status, 201, `mint bridge token failed: ${tokenRes.status} ${tokenRes.text}`);
  const enrollToken = tokenRes.json?.token;
  assert.ok(enrollToken, 'bridge token response missing token');

  const wsURL = `ws://127.0.0.1:${hubPort}/api/agents/connect?token=${encodeURIComponent(enrollToken)}`;
  const ws = new WebSocket(wsURL);

  const registered = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`fake bridge ${name} timed out waiting for registered`)), 15000);
    ws.addEventListener('error', (err) => {
      clearTimeout(timeout);
      reject(new Error(`fake bridge ${name} WebSocket error: ${err?.message || 'unknown'}`));
    });
    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          type: 'register',
          payload: {
            name,
            machineId,
            hostname,
            version: 'smoke-test-1',
            workingDirs,
          },
        }),
      );
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'registered') {
        clearTimeout(timeout);
        resolve(msg.payload);
      } else if (msg.type === 'error') {
        clearTimeout(timeout);
        reject(new Error(`fake bridge ${name} register rejected: ${JSON.stringify(msg.payload)}`));
      } else if (msg.type === 'heartbeat') {
        try {
          ws.send(JSON.stringify({ type: 'heartbeat', payload: { ts: Math.floor(Date.now() / 1000) } }));
        } catch {
          // Ignore if closing.
        }
      }
    });
  });

  const agentId = registered.agentId;
  assert.ok(agentId, `fake bridge ${name} did not receive agentId`);

  if (!stayOnline) {
    await new Promise((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      ws.addEventListener('close', () => resolve(), { once: true });
      ws.close();
    });
    await waitUntil(async () => {
      const agentsRes = await apiJson(hubURL, ownerCookie, '/api/agents');
      const found = (agentsRes.json?.agents || []).find((a) => a.id === agentId);
      return Boolean(found && found.online === false && Array.isArray(found.workingDirs) && found.workingDirs.length === workingDirs.length);
    }, `offline bridge ${name} did not transition to online:false in Hub`);
    return { agentId, close: async () => {} };
  }

  return {
    agentId,
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        ws.addEventListener('close', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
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
  return dims;
}

async function auditMobileTouchAndInputs(page, label) {
  const report = await page.evaluate(() => {
    const isVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const root = document.querySelector('[data-testid="work-workspace"]') || document.body;
    const smallButtons = [];
    let checkedButtons = 0;
    for (const el of root.querySelectorAll('button, [role="button"]')) {
      if (!isVisible(el)) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      checkedButtons += 1;
      const rect = el.getBoundingClientRect();
      if (rect.height < 47.5) {
        smallButtons.push({
          text: (el.textContent || el.getAttribute('aria-label') || el.getAttribute('data-testid') || '').trim().slice(0, 60),
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
        });
      }
    }
    const smallInputs = [];
    let checkedInputs = 0;
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (!isVisible(el)) continue;
      if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'hidden') continue;
      checkedInputs += 1;
      const fontSize = parseFloat(window.getComputedStyle(el).fontSize);
      if (fontSize < 15.9) {
        smallInputs.push({
          tag: el.tagName.toLowerCase(),
          name: el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.id || '',
          fontSize,
        });
      }
    }
    return { checkedButtons, smallButtons, checkedInputs, smallInputs };
  });
  assert.ok(report.checkedButtons > 0, `${label}: expected visible interactive buttons`);
  assert.deepEqual(report.smallButtons, [], `${label}: visible interactive buttons below 48px height: ${JSON.stringify(report.smallButtons)}`);
  assert.deepEqual(report.smallInputs, [], `${label}: visible text inputs/selects below 16px fontSize: ${JSON.stringify(report.smallInputs)}`);
  return report;
}

async function countVisibleDialogs(page) {
  return page.evaluate(() => {
    return Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    }).length;
  });
}

async function main() {
  const screenshotDir = process.env.PROJECT_WORK_SMOKE_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'proofbuddy-work-smoke-'));
  const binPath = path.join(tempDir, 'codex-bridge');
  const configDir = path.join(tempDir, 'configs');
  const dbPath = path.join(tempDir, 'smoke.db');
  const repoAlpha = path.join(tempDir, 'repo-alpha');
  const repoBeta = path.join(tempDir, 'repo-beta');
  const repoOffline = path.join(tempDir, 'repo-offline');
  const repoUnreported = path.join(tempDir, 'unreported');

  let hub = null;
  let vite = null;
  let proxy = null;
  let browser = null;
  const bridges = [];

  const pageErrors = [];
  const unexpectedConsoleErrors = [];
  let expectedStatuses = new Set();

  const withExpectedHttpStatuses = async (statuses, fn) => {
    const prev = expectedStatuses;
    expectedStatuses = new Set(statuses);
    try {
      return await fn();
    } finally {
      expectedStatuses = prev;
    }
  };

  const attachObservers = (page) => {
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const match = text.match(/Failed to load resource: the server responded with a status of (\d{3})\b/);
      if (match && expectedStatuses.has(Number(match[1]))) {
        return;
      }
      unexpectedConsoleErrors.push(text);
    });
  };

  const saveShot = async (page, filename) => {
    if (!screenshotDir) return;
    await page.screenshot({ path: path.join(screenshotDir, filename), fullPage: false });
  };

  let activePage = null;

  try {
    await Promise.all([
      mkdir(repoAlpha, { recursive: true }),
      mkdir(repoBeta, { recursive: true }),
      mkdir(repoOffline, { recursive: true }),
      mkdir(repoUnreported, { recursive: true }),
    ]);

    const hubPort = await findFreePort();
    const proxyPort = await findFreePort();
    const jwtSecret = crypto.randomBytes(32).toString('hex');

    await buildTempHubBinary(binPath);
    await writeTempHubConfig(configDir, { hubPort, proxyPort, dbPath, jwtSecret });
    const hubEnv = isolatedHubEnv(configDir);

    const ownerPass = 'SmokeOwnerPass!2026';
    const otherPass = 'SmokeOtherPass!2026';
    await seedHubUser(binPath, hubEnv, tempDir, 'workowner', ownerPass);
    await seedHubUser(binPath, hubEnv, tempDir, 'workother', otherPass);

    hub = await startRealHub(binPath, hubEnv, tempDir, hubPort);
    vite = await startViteDevServer();
    proxy = await startReverseProxy(proxyPort, hubPort, vite.port);

    const ownerAuth = await loginApi(hub.hubURL, 'workowner', ownerPass);
    const otherAuth = await loginApi(hub.hubURL, 'workother', otherPass);

    const bridgeOnline = await registerFakeBridge(hub.hubURL, hubPort, ownerAuth.cookie, {
      name: 'Smoke Online Machine',
      machineId: 'smoke-machine-online-1',
      hostname: 'smoke-online.local',
      workingDirs: [repoAlpha, repoBeta],
      stayOnline: true,
    });
    bridges.push(bridgeOnline);

    const bridgeOffline = await registerFakeBridge(hub.hubURL, hubPort, ownerAuth.cookie, {
      name: 'Smoke Offline Machine',
      machineId: 'smoke-machine-offline-2',
      hostname: 'smoke-offline.local',
      workingDirs: [repoOffline],
      stayOnline: false,
    });
    bridges.push(bridgeOffline);

    // 1. Verify real GET /api/agents lists both Bridge 1 (online) & Bridge 2 (offline) with exact temp dirs
    const agentsRes = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/agents');
    assert.equal(agentsRes.status, 200);
    const onlineAgent = agentsRes.json.agents.find((a) => a.id === bridgeOnline.agentId);
    const offlineAgent = agentsRes.json.agents.find((a) => a.id === bridgeOffline.agentId);
    assert.ok(onlineAgent && onlineAgent.online === true, 'online bridge should be listed as online');
    assert.deepEqual(onlineAgent.workingDirs, [repoAlpha, repoBeta]);
    assert.ok(offlineAgent && offlineAgent.online === false, 'offline bridge should be listed as offline');
    assert.deepEqual(offlineAgent.workingDirs, [repoOffline]);

    // 2. Direct API check: unreported absolute directory returns 400 PROJECT_DIRECTORY_UNAVAILABLE
    const badDirRes = await apiJson(hub.hubURL, ownerAuth.cookie, '/api/projects', {
      method: 'POST',
      body: {
        name: 'Forbidden Dir Project',
        description: 'Should fail',
        agentId: bridgeOnline.agentId,
        cwd: repoUnreported,
      },
    });
    assert.equal(badDirRes.status, 400, `expected 400 for unreported dir, got ${badDirRes.status}: ${badDirRes.text}`);
    assert.equal(badDirRes.json?.code, 'PROJECT_DIRECTORY_UNAVAILABLE');
    console.log('[pass] 1-2. Real Hub, 2 fake Bridges (online + offline), & 400 PROJECT_DIRECTORY_UNAVAILABLE');

    const executablePath = resolveExecutablePath();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
    });

    // --- WORKOWNER BROWSER CONTEXT ---
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ownerCtx.newPage();
    activePage = page;
    page.setDefaultTimeout(20000);
    attachObservers(page);

    await page.addInitScript(() => {
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });

    // 3. Unauthenticated /work -> LoginScreen -> login as workowner via real cookie auth
    await withExpectedHttpStatuses([401], async () => {
      await page.goto(`${proxy.url}/work`, { waitUntil: 'domcontentloaded' });
      await page.locator('#username').waitFor({ state: 'visible' });
    });
    await page.locator('#username').fill('workowner');
    await page.locator('#password').fill(ownerPass);
    await page.locator('button[type="submit"]').click();
    await page.getByTestId('work-workspace').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/work');
    console.log('[pass] 3. Real cookie login on /work as workowner');

    // 4. Create Project 1 on online Bridge 1 (repoAlpha) -> reload -> verify SQLite persistence
    await page.getByTestId('work-new-project-btn').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-project-machine').selectOption(bridgeOnline.agentId);
    await page.getByTestId('work-create-project-cwd').selectOption(repoAlpha);
    await page.getByTestId('work-create-project-name').fill('Real Hub Proof Alpha');
    await page.getByTestId('work-create-project-description').fill('Persisted in real isolated SQLite DB.');
    await page.getByTestId('work-create-project-submit').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-project-header').getByText('Real Hub Proof Alpha', { exact: true }).waitFor();
    const project1Id = new URL(page.url()).pathname.split('/')[3];
    assert.ok(project1Id.startsWith('prj_'), `expected real prj_ ID, got ${project1Id}`);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-project-header').getByText('Real Hub Proof Alpha', { exact: true }).waitFor();
    await page.getByTestId('work-project-cwd').getByText(repoAlpha, { exact: true }).waitFor();

    // 5. Create Project 2 on offline Bridge 2 (repoOffline) -> verify end-to-end offline machine support!
    await page.getByTestId('work-new-project-btn').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-project-machine').selectOption(bridgeOffline.agentId);
    await page.getByTestId('work-offline-machine-hint').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-create-project-cwd').inputValue(), repoOffline);
    await page.getByTestId('work-create-project-name').fill('Real Hub Offline Repo');
    await page.getByTestId('work-create-project-description').fill('Created while machine is offline using recorded directory.');
    await page.getByTestId('work-create-project-submit').click();
    await page.getByTestId('work-create-project-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-project-header').getByText('Real Hub Offline Repo', { exact: true }).waitFor();
    await page.getByTestId('work-project-machine-badge').getByText('· Offline', { exact: true }).waitFor();
    console.log('[pass] 4-5. Created Project 1 (online Bridge) + SQLite reload + Project 2 (offline Bridge)');

    // Return to Project 1
    await page.getByTestId(`work-project-item-${project1Id}`).click();
    await page.getByTestId('work-project-header').getByText('Real Hub Proof Alpha', { exact: true }).waitFor();

    // 6. Create Requirement v1, Task A (linked), Task B (linked), Task C (standalone)
    await page.getByTestId('work-create-requirement-btn').click();
    await page.getByTestId('work-create-requirement-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-create-requirement-title').fill('Consensus Safety Spec');
    await page.getByTestId('work-create-requirement-spec').fill('Real Hub v1 spec: Quorum intersection holds for all rounds.');
    await page.getByTestId('work-create-requirement-submit').click();
    await page.getByTestId('work-create-requirement-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    const reqId = new URL(page.url()).pathname.split('/')[5];
    assert.ok(reqId.startsWith('req_'), `expected real req_ ID, got ${reqId}`);

    const createTaskViaUI = async ({ requirementId, title, goal }) => {
      await page.getByTestId('work-create-task-btn').click();
      await page.getByTestId('work-create-task-dialog').waitFor({ state: 'visible' });
      await page.getByTestId('work-create-task-requirement').selectOption(requirementId);
      await page.getByTestId('work-create-task-title').fill(title);
      await page.getByTestId('work-create-task-goal').fill(goal);
      await page.getByTestId('work-create-task-submit').click();
      await page.getByTestId('work-create-task-dialog').waitFor({ state: 'detached' });
    };

    await createTaskViaUI({ requirementId: reqId, title: 'Task A: Quorum Lemma', goal: 'Prove quorum intersection lemma.' });
    await createTaskViaUI({ requirementId: reqId, title: 'Task B: Liveness Bound', goal: 'Prove bounded round liveness.' });
    await createTaskViaUI({ requirementId: '', title: 'Task C: CI Maintenance', goal: 'Standalone cache pruning task.' });

    const detailAfterCreate = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${project1Id}`);
    assert.equal(detailAfterCreate.status, 200);
    const taskA = detailAfterCreate.json.tasks.find((t) => t.title === 'Task A: Quorum Lemma');
    const taskB = detailAfterCreate.json.tasks.find((t) => t.title === 'Task B: Liveness Bound');
    const taskC = detailAfterCreate.json.tasks.find((t) => t.title === 'Task C: CI Maintenance');
    assert.ok(taskA && taskB && taskC, 'all 3 tasks must exist in real SQLite');
    assert.equal(taskA.requirementId, reqId);
    assert.equal(taskA.requirementVersion, 1);
    assert.equal(taskB.requirementId, reqId);
    assert.equal(taskB.requirementVersion, 1);
    assert.equal(taskC.requirementId || '', '');

    // 7. Revise Requirement v1 -> v2 selecting ONLY Task A -> reload -> verify SQLite + UI state
    await page.getByTestId('work-revision-spec-input').fill('Real Hub v2 spec: Tighten quorum intersection to Byzantine f < n/3.');
    await page.getByTestId('work-revision-reason-input').fill('Byzantine fault tolerance tightening');
    await page.getByTestId(`work-revision-task-checkbox-${taskA.id}`).check();
    await page.getByTestId('work-revision-submit-btn').click();
    await page.getByTestId('work-revision-card-v2').waitFor({ state: 'visible' });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-requirement-inspector').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`work-task-status-${taskA.id}`).getAttribute('data-task-status'), 'needs_review');
    await page.getByTestId(`work-task-version-${taskA.id}`).getByText('v2', { exact: true }).waitFor();
    assert.equal(await page.getByTestId(`work-task-status-${taskB.id}`).getAttribute('data-task-status'), 'ready');
    await page.getByTestId(`work-task-version-${taskB.id}`).getByText('v1', { exact: true }).waitFor();
    await page.getByTestId(`work-task-prior-version-${taskB.id}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`work-task-status-${taskC.id}`).getAttribute('data-task-status'), 'ready');
    await page.getByTestId(`work-task-standalone-${taskC.id}`).waitFor({ state: 'visible' });
    await page.getByTestId('work-revision-card-v2').getByText('Byzantine fault tolerance tightening').waitFor();
    await page.getByTestId('work-revision-card-v2').getByText('Task A: Quorum Lemma').waitFor();
    await page.getByTestId('work-revision-card-v1').getByText('Real Hub v1 spec: Quorum intersection holds for all rounds.').waitFor();
    await saveShot(page, 'real-hub-desktop-1440-v2.png');
    console.log('[pass] 6-7. Real SQLite req v1 -> v2 selective reopen (Task A needs_review@v2, Task B ready@v1, Task C standalone)');

    // 8. REAL 409 REVISION_CONFLICT: composer open on baseVersion 2 while API submits real v3!
    await page.getByTestId('work-revision-base-version').getByText('Based on v2').waitFor();
    await page.getByTestId('work-revision-spec-input').fill('Real Hub v4-draft: Local draft with BFT + liveness updates.');
    await page.getByTestId('work-revision-reason-input').fill('Local UI draft after concurrent v3');
    await page.getByTestId(`work-revision-task-checkbox-${taskB.id}`).check();

    // Submit real v3 directly to Hub via workowner's cookie (updating Task A from v2 -> v3!)
    const apiV3Res = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${project1Id}/requirements/${reqId}/revisions`, {
      method: 'POST',
      body: {
        baseVersion: 2,
        specification: 'Real Hub v3-api: Concurrent API revision committed before UI submit.',
        reason: 'Concurrent real API revision v3',
        affectedTaskIds: [taskA.id],
      },
    });
    assert.equal(apiV3Res.status, 201, `expected real API v3 revision to succeed, got ${apiV3Res.status}: ${apiV3Res.text}`);
    assert.equal(apiV3Res.json?.revision?.version, 3);

    // Now submit stale UI composer -> catches REAL 409 REVISION_CONFLICT!
    await withExpectedHttpStatuses([409], async () => {
      await page.getByTestId('work-revision-submit-btn').click();
      await page.getByTestId('work-revision-conflict-banner').waitFor({ state: 'visible' });
    });
    // Draft preserved!
    assert.equal(await page.getByTestId('work-revision-spec-input').inputValue(), 'Real Hub v4-draft: Local draft with BFT + liveness updates.');
    assert.equal(await page.getByTestId('work-revision-reason-input').inputValue(), 'Local UI draft after concurrent v3');
    assert.equal(await page.getByTestId(`work-revision-task-checkbox-${taskB.id}`).isChecked(), true);

    // Load latest -> sees real v3 AND refreshes Task A version v2 -> v3 -> rebase onto v3 -> submit -> creates REAL v4!
    await page.getByTestId('work-conflict-load-latest-btn').click();
    await page.getByTestId('work-conflict-latest-preview').waitFor({ state: 'visible' });
    await page.getByTestId('work-conflict-latest-preview').getByText('Concurrent real API revision v3').waitFor();
    await page.getByTestId(`work-task-version-${taskA.id}`).getByText('v3', { exact: true }).waitFor();
    await page.locator(`label:has([data-testid="work-revision-task-checkbox-${taskA.id}"])`).getByText('v3', { exact: true }).waitFor();
    await saveShot(page, 'real-hub-desktop-1440-conflict-rebase.png');
    await page.getByTestId('work-conflict-rebase-btn').click();
    await page.getByTestId('work-revision-base-version').getByText('Based on v3').waitFor();
    await page.getByTestId('work-revision-submit-btn').click();
    await page.getByTestId('work-revision-card-v4').waitFor({ state: 'visible' });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-revision-card-v4').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`work-task-status-${taskB.id}`).getAttribute('data-task-status'), 'needs_review');
    await page.getByTestId(`work-task-version-${taskB.id}`).getByText('v4', { exact: true }).waitFor();
    await page.getByTestId(`work-task-version-${taskA.id}`).getByText('v3', { exact: true }).waitFor();
    console.log('[pass] 8. Real 409 REVISION_CONFLICT caught, draft preserved, tasks refreshed, rebased onto v3, persisted v4');

    // 8b. Real Hub Delivery -> Project Task deep-link landing, highlight, hard reload & dismiss
    await page.goto(`${proxy.url}/work/projects/${project1Id}?task=${encodeURIComponent(taskB.id)}&delivery=dlv_smoke_7`, {
      waitUntil: 'domcontentloaded',
    });
    const smokeFocusedCard = page.getByTestId(`work-task-item-${taskB.id}`);
    await smokeFocusedCard.waitFor({ state: 'visible' });
    assert.equal(await smokeFocusedCard.getAttribute('data-focused-task'), 'true');
    await smokeFocusedCard.getByTestId('work-focused-delivery-pill').getByText('Delivery: dlv_smoke_7', { exact: true }).waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await smokeFocusedCard.waitFor({ state: 'visible' });
    assert.equal(await smokeFocusedCard.getAttribute('data-focused-task'), 'true');
    await smokeFocusedCard.getByTestId('work-focused-task-dismiss').click();
    await waitUntil(async () => new URL(page.url()).search === '', 'dismiss should clear deep-link query string');
    assert.equal(await smokeFocusedCard.getAttribute('data-focused-task'), null);
    // Reopen requirement inspector so step 10 checks archived inspector state cleanly
    await page.getByTestId(`work-requirement-item-${reqId}`).click();
    await page.getByTestId('work-revision-card-v4').waitFor({ state: 'visible' });
    console.log('[pass] 8b. Real Hub task/delivery deep link landing, hard reload & dismiss verified');

    // 9. SECOND isolated browser context as workother: account isolation + 404 checks
    const otherCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const otherPage = await otherCtx.newPage();
    activePage = otherPage;
    otherPage.setDefaultTimeout(20000);
    attachObservers(otherPage);
    await otherPage.addInitScript(() => {
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });

    await withExpectedHttpStatuses([401], async () => {
      await otherPage.goto(`${proxy.url}/work`, { waitUntil: 'domcontentloaded' });
      await otherPage.locator('#username').waitFor({ state: 'visible' });
    });
    await otherPage.locator('#username').fill('workother');
    await otherPage.locator('#password').fill(otherPass);
    await otherPage.locator('button[type="submit"]').click();
    await otherPage.getByTestId('work-workspace').waitFor({ state: 'visible' });
    await otherPage.getByTestId('work-empty-new-project-btn').waitFor({ state: 'visible' });
    assert.equal(await otherPage.locator('[data-testid="work-project-list"] [data-project-id]').count(), 0, 'workother must see 0 projects');

    // Direct navigation to workowner's project -> real Hub 404 -> clean UI Not Found state
    await withExpectedHttpStatuses([404], async () => {
      await otherPage.goto(`${proxy.url}/work/projects/${project1Id}`, { waitUntil: 'domcontentloaded' });
      await otherPage.getByTestId('work-project-not-found').waitFor({ state: 'visible' });
    });

    // Direct API verification: workother attempting POST /api/projects with workowner's agentId returns 404
    const crossUserRes = await apiJson(hub.hubURL, otherAuth.cookie, '/api/projects', {
      method: 'POST',
      body: {
        name: 'Cross User Hijack',
        description: '',
        agentId: bridgeOnline.agentId,
        cwd: repoAlpha,
      },
    });
    assert.equal(crossUserRes.status, 404, `expected 404 for cross-user agentId, got ${crossUserRes.status}: ${crossUserRes.text}`);
    await otherCtx.close();
    console.log('[pass] 9. Cross-account isolation verified (workother sees 0 projects, 404 UI & 404 API)');

    // 10. Back in workowner: Archive Project 1 via UI -> reload -> read-only UI + real 409 PROJECT_ARCHIVED API
    activePage = page;
    await page.getByTestId('work-archive-project-btn').click();
    await page.getByTestId('work-archive-project-dialog').waitFor({ state: 'visible' });
    await page.getByTestId('work-archive-confirm-btn').click();
    await page.getByTestId('work-archive-project-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('work-archived-banner').waitFor({ state: 'visible' });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-archived-banner').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('work-archive-project-btn').count(), 0);
    assert.equal(await page.getByTestId('work-create-requirement-btn').count(), 0);
    assert.equal(await page.getByTestId('work-create-task-btn').count(), 0);
    assert.equal(await page.getByTestId('work-revision-form').count(), 0);
    await page.getByTestId('work-revision-card-v4').waitFor({ state: 'visible' });
    await page.getByTestId('work-revision-card-v1').waitFor({ state: 'visible' });

    const archivedMutRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${project1Id}/tasks`, {
      method: 'POST',
      body: { title: 'Post-archive task', goal: 'Must fail with 409' },
    });
    assert.equal(archivedMutRes.status, 409, `expected 409 on archived mutation, got ${archivedMutRes.status}`);
    assert.equal(archivedMutRes.json?.code, 'PROJECT_ARCHIVED');

    const archivedReadRes = await apiJson(hub.hubURL, ownerAuth.cookie, `/api/projects/${project1Id}/requirements/${reqId}`);
    assert.equal(archivedReadRes.status, 200);
    assert.equal(archivedReadRes.json?.revisions?.length, 4);
    await saveShot(page, 'real-hub-desktop-1440-archived.png');
    console.log('[pass] 10. Real Archive persisted (read-only UI, 409 PROJECT_ARCHIVED on write, 200 on history read)');

    // 11. Phone viewports (390x844 and 390x400) against the REAL Hub
    const ownerCookies = await ownerCtx.cookies();
    await ownerCtx.close();

    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await mobileCtx.addCookies(ownerCookies);
    const mPage = await mobileCtx.newPage();
    activePage = mPage;
    mPage.setDefaultTimeout(20000);
    attachObservers(mPage);
    await mPage.addInitScript(() => {
      localStorage.setItem('codexBridge.language', 'en');
      localStorage.setItem('codexBridge.theme', 'light');
    });

    await mPage.goto(`${proxy.url}/work/projects/${project1Id}`, { waitUntil: 'domcontentloaded' });
    await mPage.getByTestId('work-project-header').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(mPage, 'real-hub phone 390x844 main');
    await auditMobileTouchAndInputs(mPage, 'real-hub phone 390x844 main');

    // Projects drawer -> role="dialog", Escape closes
    await mPage.getByTestId('work-mobile-menu-btn').click();
    await mPage.locator('#work-projects-drawer[role="dialog"]').waitFor({ state: 'visible' });
    assert.equal(await countVisibleDialogs(mPage), 1);
    await auditMobileTouchAndInputs(mPage, 'real-hub phone 390x844 drawer');
    await mPage.keyboard.press('Escape');
    await waitUntil(async () => (await countVisibleDialogs(mPage)) === 0, 'Escape must close mobile Projects drawer');

    // Requirement inspector -> role="dialog", Escape closes
    await mPage.getByTestId(`work-requirement-item-${reqId}`).click();
    await mPage.locator('#work-requirement-inspector-surface[role="dialog"]').waitFor({ state: 'visible' });
    assert.equal(await countVisibleDialogs(mPage), 1);
    await mPage.getByTestId('work-revision-card-v4').waitFor({ state: 'visible' });
    await auditMobileTouchAndInputs(mPage, 'real-hub phone 390x844 inspector');
    await saveShot(mPage, 'real-hub-phone-390x844-inspector.png');
    await mPage.keyboard.press('Escape');
    await waitUntil(async () => (await countVisibleDialogs(mPage)) === 0, 'Escape must close mobile Requirement inspector');

    // Phone IME compressed 390x400
    await mPage.setViewportSize({ width: 390, height: 400 });
    await assertNoHorizontalOverflow(mPage, 'real-hub phone 390x400');
    const imeMainHeight = await mPage.getByTestId('work-main-scroll').evaluate((el) => Math.round(el.getBoundingClientRect().height));
    assert.ok(imeMainHeight >= 120, `real-hub 390x400 main area must be >= 120px, got ${imeMainHeight}`);
    await mobileCtx.close();
    console.log(`[pass] 11. Real Hub mobile verification passed (390x844 & 390x400, imeMainHeight=${imeMainHeight}px)`);

    assert.deepEqual(pageErrors, [], `pageerror detected: ${JSON.stringify(pageErrors)}`);
    assert.deepEqual(unexpectedConsoleErrors, [], `unexpected console errors detected: ${JSON.stringify(unexpectedConsoleErrors)}`);
    console.log('PROJECT WORK REAL-HUB E2E SMOKE SUITE PASSED!');
  } catch (err) {
    if (activePage && !activePage.isClosed()) {
      const bodyText = await activePage.locator('body').innerText().catch(() => '');
      console.error('Real Hub smoke failure diagnostics:', {
        url: activePage.url(),
        pageErrors,
        unexpectedConsoleErrors,
        bodyText: bodyText.slice(0, 4000),
        hubLogs: hub ? hub.logs.join('').slice(-2000) : '',
      });
    }
    throw err;
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const b of bridges) await b.close().catch(() => {});
    if (proxy) await proxy.stop().catch(() => {});
    if (vite) await vite.stop().catch(() => {});
    if (hub) await hub.stop().catch(() => {});
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
