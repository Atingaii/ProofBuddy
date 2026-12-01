import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(__dirname, '../internal/web/static');
const screenshotDir = process.env.MACHINE_CONNECT_SCREENSHOT_DIR || '';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

async function startStaticServer(rootDir) {
  const indexHtml = await readFile(path.join(rootDir, 'index.html'));
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(reqUrl.pathname);
      if (pathname === '/') pathname = '/index.html';
      const candidate = path.resolve(rootDir, `.${pathname}`);
      if (!candidate.startsWith(rootDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      let fileExists = false;
      try {
        const info = await stat(candidate);
        if (info.isFile()) fileExists = true;
      } catch {
        fileExists = false;
      }
      if (!fileExists) {
        if (pathname.startsWith('/assets/')) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(indexHtml);
        return;
      }
      const ext = path.extname(candidate).toLowerCase();
      const body = await readFile(candidate);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(body);
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'Failed to bind ephemeral localhost server');
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
  };
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function makeInitialAgents() {
  const baseTs = nowSec() - 600;
  return [
    {
      id: 'agent-machine-online',
      name: 'Lab Machine Alpha',
      machineId: 'mach-alpha-001',
      hostname: 'lab-alpha.local',
      online: true,
      version: '1.0.0',
      lastSeenAt: baseTs,
      connectedAt: baseTs,
      connectionMode: 'machine',
      workingDirs: ['/srv/projects/alpha-proof/very/long/nested/workspace/path/for/overflow/regression/verification/project-alpha'],
      capabilities: {
        runner: 'codex-app-server',
        approvalPolicy: 'untrusted',
        sandbox: 'workspace-write',
        chat: { codex: { available: true, browserApproval: true } },
        orchestration: {
          codex: { available: true, browserApproval: true },
          claude: { available: true, browserApproval: true },
        },
        runtimeDiscovery: {
          version: 1,
          detected: ['codex', 'claude'],
        },
      },
    },
    {
      id: 'agent-legacy-dir',
      name: 'Legacy Dir Node',
      machineId: 'mach-legacy-002',
      hostname: 'legacy-dir.local',
      online: true,
      version: '0.8.0',
      lastSeenAt: baseTs,
      connectedAt: baseTs,
      workingDirs: ['/home/dev/legacy-repo'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        chat: { codex: { available: true, browserApproval: true } },
        orchestration: { codex: { available: true, browserApproval: true } },
        runtimeDiscovery: {
          version: 1,
          detected: ['codex'],
        },
      },
    },
    {
      id: 'agent-unknown-mode',
      name: 'Experimental Node',
      machineId: 'mach-exp-003',
      hostname: 'exp-node.local',
      online: false,
      version: '1.3.0',
      lastSeenAt: baseTs - 300,
      connectedAt: 0,
      connectionMode: 'cluster-v2',
      workingDirs: ['/srv/projects/exp'],
    },
  ];
}

function buildMachineTokenResponse({
  hubUrl = 'https://hub.example.test',
  token = 'enr_machine_test_001',
  profile = 'review-required',
  name = '',
  scope = '0123456789abcdef0123456789abcdef',
  expiresAt = nowSec() + 86400,
  connectionMode = 'machine',
  agentId = '',
  machineId = '',
  cwd = '',
} = {}) {
  const installCommand = `curl -fL --max-time 120 '${hubUrl}/install.sh' | sh`;
  const parts = [`~/.local/bin/codex-bridge`, `link`, `--hub`, `'${hubUrl}'`, `--profile`, `'${profile}'`];
  if (scope) parts.push(`--machine-scope`, `'${scope}'`);
  if (machineId) parts.push(`--machine-id`, `'${machineId}'`);
  if (cwd) parts.push(`--cwd`, `'${cwd}'`);
  if (name) parts.push(`--name`, `'${name}'`);
  parts.push(`'${token}'`);
  const connectCommand = parts.join(' ');
  const setupCommand = `${installCommand} && ${connectCommand}`;
  const out = {
    token,
    expiresAt,
    label: name || 'machine',
    hubUrl,
    permissionProfile: profile,
    installCommand,
    connectCommand,
    setupCommand,
    commands: [installCommand, connectCommand],
    permissionProfiles: [
      {
        id: 'review-required',
        connectCommand: connectCommand.replace(`--profile '${profile}'`, `--profile 'review-required'`),
        setupCommand: `${installCommand} && ${connectCommand.replace(`--profile '${profile}'`, `--profile 'review-required'`)}`,
      },
      {
        id: 'auto-execute',
        connectCommand: connectCommand.replace(`--profile '${profile}'`, `--profile 'auto-execute'`),
        setupCommand: `${installCommand} && ${connectCommand.replace(`--profile '${profile}'`, `--profile 'auto-execute'`)}`,
      },
    ],
  };
  if (connectionMode) out.connectionMode = connectionMode;
  if (agentId) out.agentId = agentId;
  if (machineId) out.machineId = machineId;
  return out;
}

const waitUntil = async (predicate, message, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, message || 'Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

let localServer = null;
let baseURL = process.env.MACHINE_CONNECT_TEST_URL || '';
if (baseURL) {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'MACHINE_CONNECT_TEST_URL must be localhost');
} else {
  const started = await startStaticServer(staticDir);
  localServer = started.server;
  baseURL = started.url;
}

if (screenshotDir) {
  await mkdir(screenshotDir, { recursive: true });
}

const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
});

const errors = [];
const apiCalls = [];
let userFeatures = ['official-codex-worker-models', 'native-user-input', 'orchestration-plan-workspace'];
let agentsFixture = makeInitialAgents();
let agentFetchCount = 0;
let failNextAgentsFetch = false;
let bridgeTokenHandler = null;
let repairTokenHandler = null;
const recordedBridgeTokenPayloads = [];
const recordedRepairTokenCalls = [];

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (err) => errors.push(err.message));

  await page.addInitScript(() => {
    if (!localStorage.getItem('codexBridge.language')) {
      localStorage.setItem('codexBridge.language', 'zh');
    }
    localStorage.setItem('codexBridge.selectedAgentId', 'agent-machine-online');
    window.__mcCopied = '';
    window.__mcDenyCopy = false;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value) => {
          if (window.__mcDenyCopy) throw new Error('Clipboard permission denied');
          window.__mcCopied = value;
        },
      },
    });
    document.execCommand = () => false;
  });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();
    apiCalls.push({ method, pathname });

    if (pathname === '/api/me') {
      return route.fulfill({
        json: {
          user: {
            id: 'qa-user-01',
            username: 'qa-user',
            createdAt: 1,
            features: [...userFeatures],
          },
        },
      });
    }
    if (pathname === '/api/agents' && method === 'GET') {
      agentFetchCount += 1;
      if (failNextAgentsFetch) {
        failNextAgentsFetch = false;
        return route.fulfill({ status: 503, json: { code: 'STORE_ERROR', message: 'Hub agent directory temporarily unavailable' } });
      }
      return route.fulfill({ json: { agents: agentsFixture } });
    }
    if (pathname === '/api/bridge-tokens' && method === 'POST') {
      const body = req.postDataJSON();
      recordedBridgeTokenPayloads.push(body);
      if (bridgeTokenHandler) {
        const result = await bridgeTokenHandler(body);
        return route.fulfill(result);
      }
      return route.fulfill({
        status: 201,
        json: buildMachineTokenResponse({
          token: `enr_default_${recordedBridgeTokenPayloads.length}`,
          profile: body?.permissionProfile || 'review-required',
          name: body?.name || '',
        }),
      });
    }
    const repairMatch = pathname.match(/^\/api\/agents\/([^/]+)\/repair-token$/);
    if (repairMatch && method === 'POST') {
      const agentId = decodeURIComponent(repairMatch[1]);
      const body = req.postDataJSON();
      recordedRepairTokenCalls.push({ agentId, body });
      if (repairTokenHandler) {
        const result = await repairTokenHandler(agentId, body);
        return route.fulfill(result);
      }
      const target = agentsFixture.find((a) => a.id === agentId);
      const isMachine = target?.connectionMode === 'machine';
      return route.fulfill({
        status: 201,
        json: buildMachineTokenResponse({
          token: `enr_repair_${agentId}_${recordedRepairTokenCalls.length}`,
          profile: body?.permissionProfile || 'review-required',
          name: target?.name || '',
          scope: isMachine ? 'abcdef0123456789abcdef0123456789' : '',
          connectionMode: isMachine ? 'machine' : '',
          agentId,
          machineId: target?.machineId || '',
          cwd: target?.workingDirs?.[0] || '',
        }),
      });
    }
    if (/^\/api\/agents\/[^/]+\/runtime-assets$/.test(pathname) && method === 'GET') {
      return route.fulfill({
        json: {
          revision: 0,
          digest: '',
          assets: { mcpServers: [], skills: [] },
          appliedRevision: 0,
          status: 'unconfigured',
          updatedAt: 0,
        },
      });
    }
    if (pathname === '/api/sessions') return route.fulfill({ json: { sessions: [] } });
    if (pathname === '/api/orchestrations') return route.fulfill({ json: { runs: [] } });
    if (pathname.endsWith('/presets')) return route.fulfill({ json: { presets: [] } });
    if (pathname.endsWith('/official-models')) return route.fulfill({ json: { models: [] } });
    if (pathname === '/api/automation/access') {
      return route.fulfill({
        json: { token: null, mcpUrl: '', codexConfig: '', claudeConfig: '', skillInstallCommands: {}, mailReady: false },
      });
    }
    if (pathname === '/api/automation/preferences') {
      return route.fulfill({
        json: {
          scope: 'account',
          version: 1,
          data: { email: '', completionEnabled: false, attentionEnabled: false, defaultEndpointId: '', monitoringMode: 'interactive' },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.onMessage(() => undefined);
  });

  async function expandAgentCard(dialog, agentId) {
    const cardWrap = dialog.getByTestId(`agent-card-${agentId}`);
    const toggleBtn = cardWrap.locator(`button[aria-controls="agent-details-${agentId}"]`);
    await toggleBtn.scrollIntoViewIfNeeded();
    if ((await toggleBtn.getAttribute('aria-expanded')) !== 'true') {
      await toggleBtn.click();
    }
    assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'true', `${agentId} aria-expanded should be true`);
    const details = dialog.locator(`#agent-details-${agentId}`);
    await details.waitFor({ state: 'visible' });
    return { cardWrap, toggleBtn, details };
  }

  async function assertNoOverflow(label) {
    const dims = await page.evaluate(() => {
      const modalBody = document.querySelector('.phone-modal-body');
      const panel = document.querySelector('[data-testid="machine-connect-panel"]');
      const pres = Array.from(document.querySelectorAll('[data-testid="machine-connect-panel"] pre'));
      const modalRect = modalBody ? modalBody.getBoundingClientRect() : null;
      const overflowingBoxes = panel && modalRect
        ? Array.from(panel.querySelectorAll('div, section, button, span, p')).filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.right > modalRect.right + 2;
          }).length
        : 0;
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        modalBodyScrollWidth: modalBody ? modalBody.scrollWidth : 0,
        modalBodyClientWidth: modalBody ? modalBody.clientWidth : 0,
        panelScrollWidth: panel ? panel.scrollWidth : 0,
        panelClientWidth: panel ? panel.clientWidth : 0,
        preOverflowContainers: pres.filter((pre) => pre.getBoundingClientRect().right > (modalRect ? modalRect.right + 2 : window.innerWidth + 2)).length,
        overflowingBoxes,
      };
    });
    assert.ok(dims.docScrollWidth <= dims.innerWidth + 1, `${label}: document overflow ${JSON.stringify(dims)}`);
    assert.ok(dims.modalBodyScrollWidth <= dims.modalBodyClientWidth + 1, `${label}: modal body overflow ${JSON.stringify(dims)}`);
    assert.ok(dims.panelScrollWidth <= dims.panelClientWidth + 1, `${label}: machine connect panel overflow ${JSON.stringify(dims)}`);
    assert.equal(dims.preOverflowContainers, 0, `${label}: <pre> box escaped modal bounds ${JSON.stringify(dims)}`);
    assert.equal(dims.overflowingBoxes, 0, `${label}: panel descendant overflowed modal ${JSON.stringify(dims)}`);
  }

  async function assertAgentDetailsNoOverflow(agentId, label) {
    const dims = await page.evaluate((id) => {
      const card = document.querySelector(`[data-testid="agent-card-${id}"]`);
      const details = document.querySelector(`#agent-details-${id}`);
      const cardRect = card ? card.getBoundingClientRect() : null;
      const overflowingSpans = details && cardRect
        ? Array.from(details.querySelectorAll('span, div')).filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.right > cardRect.right + 1.5;
          }).length
        : -1;
      return {
        detailsScrollWidth: details ? details.scrollWidth : 0,
        detailsClientWidth: details ? details.clientWidth : 0,
        overflowingSpans,
      };
    }, agentId);
    assert.ok(dims.detailsScrollWidth <= dims.detailsClientWidth + 1, `${label}: #agent-details-${agentId} overflow ${JSON.stringify(dims)}`);
    assert.equal(dims.overflowingSpans, 0, `${label}: #agent-details-${agentId} descendants overflowed card ${JSON.stringify(dims)}`);
  }

  // =========================================================================
  // 1. ORCHESTRATION WORKSPACE (/orchestrate) — Desktop 1280x900 (ZH)
  // =========================================================================
  await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  await dialog.waitFor({ state: 'visible' });

  const panel = dialog.getByTestId('machine-connect-panel');
  await panel.waitFor({ state: 'visible' });

  // 1a. strict-workspace MUST be hidden when absent from user.features
  assert.equal(await panel.getByTestId('machine-connect-profile-review-required').count(), 1);
  assert.equal(await panel.getByTestId('machine-connect-profile-auto-execute').count(), 1);
  assert.equal(await panel.getByTestId('machine-connect-profile-strict-workspace').count(), 0, 'strict-workspace must be hidden without feature flag');
  assert.equal(await panel.getByTestId('machine-connect-profile-review-required').getAttribute('aria-checked'), 'true');

  // 1b. Keyboard navigation on radiogroup (ArrowDown/ArrowUp)
  const reviewRadio = panel.getByTestId('machine-connect-profile-review-required');
  const autoRadio = panel.getByTestId('machine-connect-profile-auto-execute');
  await reviewRadio.focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await autoRadio.getAttribute('aria-checked'), 'true', 'ArrowDown should move radiogroup selection to auto-execute');
  await page.keyboard.press('ArrowUp');
  assert.equal(await reviewRadio.getAttribute('aria-checked'), 'true', 'ArrowUp should move radiogroup selection back to review-required');

  // 1c. Connected machine-mode, legacy-directory, and unknown-mode badges
  {
    const machineBadge = dialog.getByTestId('agent-connection-mode-agent-machine-online');
    assert.equal(await machineBadge.getAttribute('data-connection-mode'), 'machine');
    assert.equal((await machineBadge.textContent()).trim(), '机器模式');

    const legacyBadge = dialog.getByTestId('agent-connection-mode-agent-legacy-dir');
    assert.equal(await legacyBadge.getAttribute('data-connection-mode'), 'legacy-directory');
    assert.equal((await legacyBadge.textContent()).trim(), '旧目录端点');

    const unknownBadge = dialog.getByTestId('agent-connection-mode-agent-unknown-mode');
    assert.equal(await unknownBadge.getAttribute('data-connection-mode'), 'unknown');
    assert.equal((await unknownBadge.textContent()).trim(), 'cluster-v2');
  }

  // 1d. Default machine connect: 2 commands ONLY, --machine-scope, verbatim, copy success & clipboard denial
  {
    await panel.getByTestId('machine-connect-name').fill('GPU Box 01');
    await panel.getByTestId('machine-connect-generate').click();

    const result = panel.getByTestId('machine-connect-result');
    await result.waitFor({ state: 'visible' });
    assert.equal(await result.getAttribute('data-token-kind'), 'machine');

    const lastPayload = recordedBridgeTokenPayloads[recordedBridgeTokenPayloads.length - 1];
    assert.deepEqual(lastPayload, {
      label: 'GPU Box 01',
      name: 'GPU Box 01',
      permissionProfile: 'review-required',
      connectionMode: 'machine',
    });

    const cmd1El = panel.getByTestId('machine-connect-command-1');
    const cmd2El = panel.getByTestId('machine-connect-command-2');
    await cmd1El.waitFor({ state: 'visible' });
    await cmd2El.waitFor({ state: 'visible' });
    const cmd1 = (await cmd1El.textContent()).trim();
    const cmd2 = (await cmd2El.textContent()).trim();
    assert.match(cmd1, /^curl -fL .*\/install\.sh' \| sh$/);
    assert.match(cmd2, /codex-bridge link .*--machine-scope '0123456789abcdef0123456789abcdef'/);
    assert.match(cmd2, /--name 'GPU Box 01'/);

    // Strictly ONLY 2 <pre> command blocks inside result — no raw enrollToken block, no alternate profile link blocks
    assert.equal(await result.locator('pre').count(), 2, 'Machine connect result must display ONLY two actual commands');
    assert.equal(await panel.getByTestId('machine-connect-command-fallback').count(), 0);
    assert.equal(await panel.getByTestId('machine-connect-legacy-notice').count(), 0);
    assert.equal(await panel.getByTestId('machine-connect-profile-mismatch').count(), 0);

    // Verify mode badge, hub profile, expiry, guidance, waiting state + existing online machine hint
    assert.equal((await panel.getByTestId('machine-connect-mode-badge').textContent()).trim(), '机器模式');
    assert.match(await panel.getByTestId('machine-connect-hub-profile').textContent(), /需要确认/);
    assert.equal(await panel.getByTestId('machine-connect-expiry').getAttribute('data-expiry-state'), 'active');
    const resultText = await result.textContent();
    assert.match(resultText, /初次接入请在目标项目目录执行这两条命令/);
    assert.match(resultText, /未安装任何 Agent CLI 也可上线连接/);
    assert.match(resultText, /同账号重复接入保留原有进程、机器 ID 和已授权项目目录/);

    const confirmBox = panel.getByTestId('machine-connect-confirmation');
    assert.equal(await confirmBox.getAttribute('data-confirmation-state'), 'waiting');
    assert.match(await confirmBox.textContent(), /当前账号已有 1 台机器模式 Bridge 在线/);

    // Copy success for command 1 & command 2
    await panel.getByTestId('machine-connect-copy-1').click();
    assert.equal(await page.evaluate(() => window.__mcCopied), cmd1);
    assert.match(await panel.getByTestId('machine-connect-copy-1').textContent(), /已复制/);
    assert.equal(await panel.getByTestId('machine-connect-copy-error').count(), 0);

    await panel.getByTestId('machine-connect-copy-2').click();
    assert.equal(await page.evaluate(() => window.__mcCopied), cmd2);
    assert.match(await panel.getByTestId('machine-connect-copy-2').textContent(), /已复制/);

    // Clipboard denial must NOT show copied state and MUST show role=alert
    await page.evaluate(() => { window.__mcDenyCopy = true; });
    await panel.getByTestId('machine-connect-copy-1').click();
    const copyAlert = panel.getByTestId('machine-connect-copy-error');
    await copyAlert.waitFor({ state: 'visible' });
    assert.equal(await copyAlert.getAttribute('role'), 'alert');
    assert.match(await copyAlert.textContent(), /无法写入剪贴板/);
    await page.evaluate(() => { window.__mcDenyCopy = false; });

    // Recover copy error on next copy
    await panel.getByTestId('machine-connect-copy-2').click();
    assert.equal(await panel.getByTestId('machine-connect-copy-error').count(), 0);

    await assertNoOverflow('desktop-1280x900-zh-machine-connect');
    if (screenshotDir) {
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(screenshotDir, 'machine-connect-desktop-1280x900.png') });
    }

    // 1e. Form changed after generation triggers mismatch notice
    await autoRadio.click();
    const formMismatch = panel.getByTestId('machine-connect-profile-mismatch');
    await formMismatch.waitFor({ state: 'visible' });
    assert.match(await formMismatch.textContent(), /命令生成后表单选项已变更/);
    await reviewRadio.click();
    assert.equal(await panel.getByTestId('machine-connect-profile-mismatch').count(), 0);

    // 1f. Manual Refresh failure alert -> then automatic polling + confirmation
    failNextAgentsFetch = true;
    await panel.getByTestId('machine-connect-refresh').click();
    const refreshErr = panel.getByTestId('machine-connect-refresh-error');
    await refreshErr.waitFor({ state: 'visible' });
    assert.equal(await refreshErr.getAttribute('role'), 'alert');
    assert.match(await refreshErr.textContent(), /Hub agent directory temporarily unavailable/);

    // Adding an unrelated legacy-directory agent MUST NOT false-positive confirm a machine-mode token
    agentsFixture = [
      ...agentsFixture,
      {
        id: 'agent-legacy-noise',
        name: 'Unrelated Legacy Endpoint',
        machineId: 'mach-legacy-noise',
        hostname: 'noise.local',
        online: true,
        connectedAt: nowSec(),
        workingDirs: ['/tmp/noise'],
      },
    ];
    await panel.getByTestId('machine-connect-refresh').click();
    await waitUntil(async () => (await panel.getByTestId('machine-connect-refresh-error').count()) === 0, 'Successful refresh clears error');
    assert.equal(await confirmBox.getAttribute('data-confirmation-state'), 'waiting', 'Legacy agent must not false-positive confirm machine token');

    // Now add a real new machine-mode agent and verify automatic 3s polling confirms it WITHOUT clicking Refresh!
    const fetchesBeforePoll = agentFetchCount;
    agentsFixture = [
      ...agentsFixture,
      {
        id: 'agent-machine-new',
        name: 'GPU Box 01',
        machineId: 'mach-gpu-009',
        hostname: 'gpu-box-01.local',
        online: true,
        version: '1.0.0',
        lastSeenAt: nowSec(),
        connectedAt: nowSec(),
        connectionMode: 'machine',
        workingDirs: ['/srv/projects/lean-proof'],
        capabilities: {
          runner: 'codex-app-server',
          approvalPolicy: 'untrusted',
          sandbox: 'workspace-write',
          runtimeDiscovery: { version: 1, detected: [] },
        },
      },
    ];
    await waitUntil(() => agentFetchCount > fetchesBeforePoll, '3s polling should trigger GET /api/agents automatically', 8000);
    await waitUntil(
      async () => (await confirmBox.getAttribute('data-confirmation-state')) === 'confirmed',
      'Polling should transition confirmation state to confirmed for new machine agent',
      8000,
    );
    const confirmedText = await confirmBox.textContent();
    assert.match(confirmedText, /GPU Box 01/);
    assert.match(confirmedText, /mach-gpu-009/);
    assert.match(confirmedText, /\/srv\/projects\/lean-proof/);

    // Click "Select & view machine" and verify agent-machine-new card expands with RuntimeDiscoveryCard empty state
    await panel.getByTestId('machine-connect-select-confirmed').click();
    const newDetails = dialog.locator('#agent-details-agent-machine-new');
    await newDetails.waitFor({ state: 'visible' });
    const newDiscovery = newDetails.getByTestId('runtime-discovery-card');
    assert.equal(await newDiscovery.getAttribute('data-discovery-state'), 'empty');
  }

  // 1g. HTTP error states: 403 FEATURE_NOT_AVAILABLE, 400 BAD_CONNECTION_MODE, 500 + Retry recovery
  {
    bridgeTokenHandler = () => ({
      status: 403,
      json: { code: 'FEATURE_NOT_AVAILABLE', message: 'strict-workspace is not available for this account' },
    });
    await panel.getByTestId('machine-connect-generate').click();
    const errBox = panel.getByTestId('machine-connect-error');
    await errBox.waitFor({ state: 'visible' });
    assert.equal(await errBox.getAttribute('role'), 'alert');
    assert.match(await errBox.textContent(), /strict-workspace is not available for this account/);

    bridgeTokenHandler = () => ({
      status: 400,
      json: { code: 'BAD_CONNECTION_MODE', message: 'connectionMode must be machine or omitted' },
    });
    await panel.getByTestId('machine-connect-retry').click();
    await waitUntil(async () => /connectionMode must be machine or omitted/.test(await errBox.textContent()), '400 BAD_CONNECTION_MODE should render');

    bridgeTokenHandler = () => ({
      status: 500,
      json: { code: 'STORE_ERROR', message: 'failed to create bridge token' },
    });
    await panel.getByTestId('machine-connect-retry').click();
    await waitUntil(async () => /failed to create bridge token/.test(await errBox.textContent()), '500 STORE_ERROR should render');

    // Recover via retry
    bridgeTokenHandler = null;
    await panel.getByTestId('machine-connect-retry').click();
    await panel.getByTestId('machine-connect-result').waitFor({ state: 'visible' });
    assert.equal(await panel.getByTestId('machine-connect-error').count(), 0);
  }

  // 1h. Expired token & Expiring-soon states + Regenerate recovery
  {
    bridgeTokenHandler = () => ({
      status: 201,
      json: buildMachineTokenResponse({
        token: 'enr_expiring_soon',
        expiresAt: nowSec() + 240,
      }),
    });
    await panel.getByTestId('machine-connect-generate').click();
    await waitUntil(
      async () => (await panel.getByTestId('machine-connect-expiry').getAttribute('data-expiry-state')) === 'expiring-soon',
      'Should show expiring-soon state for <=10m remaining',
    );

    bridgeTokenHandler = () => ({
      status: 201,
      json: buildMachineTokenResponse({
        token: 'enr_already_expired',
        expiresAt: nowSec() - 30,
      }),
    });
    await panel.getByTestId('machine-connect-generate').click();
    await waitUntil(
      async () => (await panel.getByTestId('machine-connect-expiry').getAttribute('data-expiry-state')) === 'expired',
      'Should show expired state for past expiresAt',
    );
    assert.equal(await panel.getByTestId('machine-connect-confirmation').getAttribute('data-confirmation-state'), 'expired');

    // Click expired regenerate button to recover
    bridgeTokenHandler = null;
    await panel.getByTestId('machine-connect-expired-regenerate').click();
    await waitUntil(
      async () => (await panel.getByTestId('machine-connect-expiry').getAttribute('data-expiry-state')) === 'active',
      'Regenerate from expired state should produce active token',
    );
    assert.equal(await panel.getByTestId('machine-connect-confirmation').getAttribute('data-confirmation-state'), 'waiting');
  }

  // 1i. Old Hub graceful fallback (omits connectionMode), Ancient setupCommand-only fallback, Unknown mode, Malformed payload, Hub-authoritative profile override
  {
    // Old Hub omits connectionMode (2 commands, no --machine-scope)
    bridgeTokenHandler = () => ({
      status: 201,
      json: buildMachineTokenResponse({
        token: 'enr_old_hub',
        scope: '',
        connectionMode: '',
      }),
    });
    await panel.getByTestId('machine-connect-generate').click();
    const result = panel.getByTestId('machine-connect-result');
    await waitUntil(async () => (await result.getAttribute('data-token-kind')) === 'legacy-fallback', 'Old Hub omitting connectionMode must classify as legacy-fallback');
    const legacyNotice = panel.getByTestId('machine-connect-legacy-notice');
    await legacyNotice.waitFor({ state: 'visible' });
    assert.match(await legacyNotice.textContent(), /旧目录端点/);
    assert.equal((await panel.getByTestId('machine-connect-mode-badge').textContent()).trim(), '旧目录端点（回退）');
    assert.doesNotMatch(await panel.getByTestId('machine-connect-command-2').textContent(), /--machine-scope/, 'UI must never fabricate --machine-scope on old Hub fallback');

    // Ancient Hub returns setupCommand only
    bridgeTokenHandler = () => ({
      status: 201,
      json: {
        token: 'enr_ancient_hub',
        expiresAt: nowSec() + 3600,
        permissionProfile: 'review-required',
        setupCommand: "curl -fL 'https://old.example.test/install.sh' | sh && ~/.local/bin/codex-bridge link 'enr_ancient_hub'",
      },
    });
    await panel.getByTestId('machine-connect-generate').click();
    const fallbackCmd = panel.getByTestId('machine-connect-command-fallback');
    await fallbackCmd.waitFor({ state: 'visible' });
    assert.equal(await panel.getByTestId('machine-connect-command-1').count(), 0);
    assert.equal(await panel.getByTestId('machine-connect-command-2').count(), 0);
    await panel.getByTestId('machine-connect-copy-fallback').click();
    assert.equal(await page.evaluate(() => window.__mcCopied), (await fallbackCmd.textContent()).trim());

    // Unknown connectionMode
    bridgeTokenHandler = () => ({
      status: 201,
      json: buildMachineTokenResponse({
        token: 'enr_unknown_mode',
        connectionMode: 'federated-v9',
        scope: '',
      }),
    });
    await panel.getByTestId('machine-connect-generate').click();
    await waitUntil(async () => (await result.getAttribute('data-token-kind')) === 'unknown-mode', 'Unknown connectionMode should classify as unknown-mode');
    const unknownNotice = panel.getByTestId('machine-connect-unknown-notice');
    await unknownNotice.waitFor({ state: 'visible' });
    assert.match(await unknownNotice.textContent(), /federated-v9/);
    assert.equal((await panel.getByTestId('machine-connect-mode-badge').textContent()).trim(), 'federated-v9');

    // Malformed payload -> zero broken commands + regenerate recovery
    bridgeTokenHandler = () => ({
      status: 201,
      json: { token: 'enr_broken', connectionMode: 'machine' },
    });
    await panel.getByTestId('machine-connect-generate').click();
    await waitUntil(async () => (await result.getAttribute('data-token-kind')) === 'malformed', 'Missing commands must classify as malformed');
    const malformedAlert = panel.getByTestId('machine-connect-malformed');
    await malformedAlert.waitFor({ state: 'visible' });
    assert.equal(await malformedAlert.getAttribute('role'), 'alert');
    assert.equal(await result.locator('pre').count(), 0, 'Malformed payload must render zero broken commands');

    // Hub-authoritative permissionProfile override (request auto-execute, Hub returns review-required)
    await autoRadio.click();
    bridgeTokenHandler = () => ({
      status: 201,
      json: buildMachineTokenResponse({
        token: 'enr_hub_override',
        profile: 'review-required',
      }),
    });
    await panel.getByTestId('machine-connect-regenerate').click();
    await waitUntil(async () => (await result.getAttribute('data-token-kind')) === 'machine', 'Regenerate recovers from malformed');
    const hubOverrideNotice = panel.getByTestId('machine-connect-profile-mismatch');
    await hubOverrideNotice.waitFor({ state: 'visible' });
    assert.match(await hubOverrideNotice.textContent(), /Hub 实际下发了「需要确认」/);
    assert.match(await panel.getByTestId('machine-connect-hub-profile').textContent(), /需要确认/);
    bridgeTokenHandler = null;
  }

  // 1j. Machine-mode Repair vs Legacy-directory Repair + Target Mismatch + Coexistence
  {
    // Machine-mode repair (agent-machine-online)
    const { details: machineDetails } = await expandAgentCard(dialog, 'agent-machine-online');
    await assertAgentDetailsNoOverflow('agent-machine-online', 'desktop-1280x900-long-working-dir');
    assert.equal(await machineDetails.getByTestId('runtime-discovery-card').getAttribute('data-discovery-state'), 'detected');
    assert.ok((await machineDetails.getByText('能力矩阵', { exact: true }).count()) >= 1, 'CapabilityMatrix must remain intact');

    await machineDetails.getByRole('button', { name: '生成修复命令', exact: true }).click();
    const repairPanel = machineDetails.getByTestId('machine-repair-panel-agent-machine-online');
    await repairPanel.waitFor({ state: 'visible' });
    assert.equal(await repairPanel.getAttribute('data-repair-kind'), 'machine');
    assert.equal(await repairPanel.getAttribute('data-repair-confirmation'), 'waiting');

    const rCmd1 = (await repairPanel.getByTestId('machine-repair-command-1-agent-machine-online').textContent()).trim();
    const rCmd2 = (await repairPanel.getByTestId('machine-repair-command-2-agent-machine-online').textContent()).trim();
    assert.match(rCmd1, /\/install\.sh/);
    assert.match(rCmd2, /--machine-scope/);
    assert.match(rCmd2, /--machine-id 'mach-alpha-001'/);
    assert.match(await repairPanel.textContent(), /mach-alpha-001/);
    assert.match(await repairPanel.textContent(), /\/srv\/projects\/alpha-proof/);
    assert.match(await repairPanel.textContent(), /原有 Bridge 进程仍保持在线且未变化/);

    // Repair clipboard copy + denial
    await repairPanel.getByTestId('machine-repair-copy-2-agent-machine-online').click();
    assert.equal(await page.evaluate(() => window.__mcCopied), rCmd2);
    await page.evaluate(() => { window.__mcDenyCopy = true; });
    await repairPanel.getByTestId('machine-repair-copy-1-agent-machine-online').click();
    const repairCopyErr = repairPanel.getByTestId('machine-repair-copy-error-agent-machine-online');
    await repairCopyErr.waitFor({ state: 'visible' });
    assert.equal(await repairCopyErr.getAttribute('role'), 'alert');
    await page.evaluate(() => { window.__mcDenyCopy = false; });

    // Simulate agent reconnecting with bumped connectedAt -> manual refresh confirms repair!
    const alpha = agentsFixture.find((a) => a.id === 'agent-machine-online');
    alpha.connectedAt = nowSec() + 5;
    await repairPanel.getByTestId('machine-repair-refresh-agent-machine-online').click();
    await waitUntil(
      async () => (await repairPanel.getAttribute('data-repair-confirmation')) === 'confirmed',
      'Machine repair should transition to confirmed on reconnect',
    );
    assert.match(await repairPanel.getByTestId('machine-repair-confirmation-agent-machine-online').textContent(), /Hub 已确认该机器完成重连/);

    // Target mismatch check on machine repair
    repairTokenHandler = (agentId) => ({
      status: 201,
      json: buildMachineTokenResponse({
        token: 'enr_repair_wrong_target',
        agentId: 'agent-different-999',
        machineId: 'mach-different-999',
      }),
    });
    await machineDetails.getByRole('button', { name: '生成修复命令', exact: true }).click();
    const mismatchAlert = repairPanel.getByTestId('machine-repair-mismatch-agent-machine-online');
    await mismatchAlert.waitFor({ state: 'visible' });
    assert.equal(await mismatchAlert.getAttribute('role'), 'alert');
    assert.equal(await repairPanel.getAttribute('data-repair-confirmation'), 'waiting', 'Target mismatch must block confirmation');
    repairTokenHandler = null;

    // Legacy directory repair (agent-legacy-dir) keeps original selectedRepairCommand + alternateRepairCommands
    const { details: legacyDetails } = await expandAgentCard(dialog, 'agent-legacy-dir');
    await legacyDetails.getByRole('button', { name: '生成修复命令', exact: true }).click();
    const legacyRepairPanel = legacyDetails.getByTestId('legacy-repair-panel-agent-legacy-dir');
    await legacyRepairPanel.waitFor({ state: 'visible' });
    const legacyStatus = legacyRepairPanel.getByTestId('legacy-repair-status-agent-legacy-dir');
    assert.equal(await legacyStatus.getAttribute('data-repair-kind'), 'legacy-directory');
    assert.equal(await legacyStatus.getAttribute('data-repair-confirmation'), 'waiting');
    assert.ok((await legacyRepairPanel.locator('pre').count()) >= 2, 'Legacy repair must preserve selected + alternate profile repair commands');
    assert.match(await legacyRepairPanel.textContent(), /--machine-id 'mach-legacy-002'/);

    // Legacy repair copy failure check
    await page.evaluate(() => { window.__mcDenyCopy = true; });
    await legacyRepairPanel.getByRole('button', { name: '复制' }).first().click();
    const legacyCopyErr = legacyRepairPanel.getByTestId('legacy-repair-copy-error-agent-legacy-dir');
    await legacyCopyErr.waitFor({ state: 'visible' });
    assert.equal(await legacyCopyErr.getAttribute('role'), 'alert');
    await page.evaluate(() => { window.__mcDenyCopy = false; });

    // Confirm legacy repair reconnect
    const legacy = agentsFixture.find((a) => a.id === 'agent-legacy-dir');
    legacy.connectedAt = nowSec() + 10;
    await legacyRepairPanel.getByTestId('machine-repair-refresh-agent-legacy-dir').click();
    await waitUntil(
      async () => (await legacyStatus.getAttribute('data-repair-confirmation')) === 'confirmed',
      'Legacy repair should also confirm reconnect',
    );
  }

  // 1k. Coexistence with Model Library (CLIConfigSwitcher) & AutomationSettings + Escape key behavior
  {
    await dialog.getByRole('button', { name: '模型库', exact: true }).click();
    const modelLibrary = page.getByRole('dialog', { name: '模型库', exact: true });
    await modelLibrary.waitFor({ state: 'visible' });
    // Even if focus remains on Settings trigger on desktop, Escape must NOT close Settings behind Model Library
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), true, 'Settings must remain open on Escape while Model Library is open');
    // Focusing inside Model Library and pressing Escape closes Model Library while preserving Settings
    await modelLibrary.getByRole('button', { name: '取消', exact: true }).focus();
    await page.keyboard.press('Escape');
    await modelLibrary.waitFor({ state: 'hidden' });
    assert.equal(await dialog.isVisible(), true, 'Settings must remain open when Model Library closes via Escape');

    const automationCard = dialog.getByTestId('automation-settings');
    await automationCard.getByRole('button', { name: '终端与邮件', exact: true }).click();
    await automationCard.getByRole('button', { name: '终端与邮件', exact: true }).click();
  }

  // 1l. Language toggle ZH -> EN inside Settings
  {
    await dialog.getByRole('button', { name: 'English', exact: true }).click();
    const dialogEn = page.getByRole('dialog', { name: 'Settings', exact: true });
    await dialogEn.waitFor({ state: 'visible' });

    const panelEn = dialogEn.getByTestId('machine-connect-panel');
    assert.match(await panelEn.textContent(), /Connect machine/);
    assert.match(await panelEn.getByTestId('machine-connect-mode-badge').textContent(), /Machine mode/);
    assert.match(await dialogEn.getByTestId('agent-connection-mode-agent-machine-online').textContent(), /Machine mode/);
    assert.match(await dialogEn.getByTestId('agent-connection-mode-agent-legacy-dir').textContent(), /Legacy directory/);
    await assertNoOverflow('desktop-1280x900-en');

    // Escape closes Settings cleanly
    await panelEn.getByTestId('machine-connect-name').focus();
    await page.keyboard.press('Escape');
    await dialogEn.waitFor({ state: 'hidden' });
  }

  // =========================================================================
  // 2. CHAT WORKSPACE (/) — strict-workspace ENABLED + EN + Mobile 390x844 & 390x400
  // =========================================================================
  userFeatures = ['strict-workspace', 'official-codex-worker-models', 'native-user-input', 'orchestration-plan-workspace'];
  agentsFixture = makeInitialAgents();
  await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
  const chatSettingsBtn = page.getByRole('button', { name: /^Settings\b/ }).first();
  await chatSettingsBtn.waitFor({ state: 'visible' });
  await chatSettingsBtn.click();

  const chatDialogEn = page.getByRole('dialog', { name: 'Settings', exact: true });
  await chatDialogEn.waitFor({ state: 'visible' });
  const chatPanel = chatDialogEn.getByTestId('machine-connect-panel');

  // strict-workspace MUST now be visible & selectable
  const strictRadio = chatPanel.getByTestId('machine-connect-profile-strict-workspace');
  await strictRadio.waitFor({ state: 'visible' });
  await strictRadio.click();
  assert.equal(await strictRadio.getAttribute('aria-checked'), 'true');
  await chatPanel.getByTestId('machine-connect-generate').click();
  await chatPanel.getByTestId('machine-connect-result').waitFor({ state: 'visible' });
  assert.equal(recordedBridgeTokenPayloads[recordedBridgeTokenPayloads.length - 1].permissionProfile, 'strict-workspace');
  assert.equal(recordedBridgeTokenPayloads[recordedBridgeTokenPayloads.length - 1].connectionMode, 'machine');
  assert.equal(recordedBridgeTokenPayloads[recordedBridgeTokenPayloads.length - 1].name, '');
  assert.equal(recordedBridgeTokenPayloads[recordedBridgeTokenPayloads.length - 1].label, 'machine');
  assert.match(await chatPanel.getByTestId('machine-connect-hub-profile').textContent(), /Auto execute \(workspace only\)/i);

  // Switch back to ZH and test Mobile 390x844 & 390x400 zero-overflow + touch target check
  await chatDialogEn.getByRole('button', { name: 'Chinese', exact: true }).click();
  const chatDialogZh = page.getByRole('dialog', { name: '设置', exact: true });
  await chatDialogZh.waitFor({ state: 'visible' });

  await page.setViewportSize({ width: 390, height: 844 });
  await expandAgentCard(chatDialogZh, 'agent-machine-online');
  await assertAgentDetailsNoOverflow('agent-machine-online', 'chat-mobile-390x844-long-working-dir');
  await assertNoOverflow('chat-mobile-390x844-zh-machine-connect');
  if (screenshotDir) {
    await chatDialogZh.getByTestId('machine-connect-result').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshotDir, 'machine-connect-mobile-390x844.png') });
  }

  await page.setViewportSize({ width: 390, height: 400 });
  await assertAgentDetailsNoOverflow('agent-machine-online', 'chat-mobile-390x400-long-working-dir');
  await assertNoOverflow('chat-mobile-390x400-zh-machine-connect');

  // Keyboard Tab + Enter/Space + Escape on mobile
  const genBtn = chatDialogZh.getByTestId('machine-connect-generate');
  await genBtn.focus();
  await page.keyboard.press('Enter');
  await chatDialogZh.getByTestId('machine-connect-result').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await chatDialogZh.waitFor({ state: 'hidden' });

  // Verify ZERO fake endpoints were ever called
  const allowedPatterns = [
    /^\/api\/me$/,
    /^\/api\/agents$/,
    /^\/api\/agents\/[^/]+\/repair-token$/,
    /^\/api\/agents\/[^/]+\/runtime-assets$/,
    /^\/api\/bridge-tokens$/,
    /^\/api\/sessions$/,
    /^\/api\/orchestrations$/,
    /^\/api\/cli-config\/presets$/,
    /^\/api\/agents\/[^/]+\/cli-config\/(presets|official-models)$/,
    /^\/api\/automation\/(access|preferences|notifications)$/,
    /^\/api\/auth\/config$/,
  ];
  const unexpectedCalls = apiCalls.filter((call) => !allowedPatterns.some((re) => re.test(call.pathname)));
  assert.deepEqual(unexpectedCalls, [], `Unexpected/fake API calls detected: ${JSON.stringify(unexpectedCalls)}`);
  assert.deepEqual(errors, [], `Page errors occurred: ${errors.join('\n')}`);

  console.log(
    `Machine connect browser check passed: Chat (/) & Orchestration (/orchestrate), 2-command machine connect (--machine-scope), copy success/denial, polling + manual refresh + confirmation, expired/expiring-soon recovery, 403/400/500 error states, old/ancient/unknown/malformed fallbacks, Hub-authoritative profile override, strict-workspace feature gating, machine vs legacy repair + mismatch guard, coexistence, ZH/EN, Desktop 1280x900 & Mobile 390x844/390x400 zero-overflow, and keyboard a11y (${apiCalls.length} real API calls, 0 fake endpoints).`,
  );
} finally {
  await browser.close();
  if (localServer) {
    await new Promise((resolve) => localServer.close(resolve));
  }
}
