import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(__dirname, '../internal/web/static');
const screenshotDir = process.env.RUNTIME_DISCOVERY_SCREENSHOT_DIR || '';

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
      let target = candidate;
      let fileExists = false;
      try {
        const info = await stat(target);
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
      const ext = path.extname(target).toLowerCase();
      const body = await readFile(target);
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

function makeFixtures() {
  const allTenIds = [
    'antigravity',
    'claude',
    'codebuddy',
    'codex',
    'copilot',
    'cursor',
    'gemini',
    'grok',
    'opencode',
    'pi',
  ];

  return [
    {
      id: 'agent-mixed',
      name: 'Lab Mixed Workstation',
      machineId: 'machine-mixed-01',
      hostname: 'lab-mixed.local',
      online: true,
      version: '0.9.0',
      lastSeenAt: 1700000100,
      workingDirs: ['/srv/workspace/proofbuddy'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        chat: {
          codex: { available: true, browserApproval: true },
        },
        orchestration: {
          codex: { available: true, browserApproval: true },
          claude: { available: true, browserApproval: true },
        },
        runtimeDiscovery: {
          version: 1,
          detected: [...allTenIds],
        },
      },
    },
    {
      id: 'agent-heartbeat-only',
      name: 'Heartbeat Install Node',
      machineId: 'machine-heartbeat-02',
      hostname: 'heartbeat-node.local',
      online: true,
      version: '0.9.0',
      lastSeenAt: 1700000101,
      workingDirs: ['/home/dev/project'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        chat: {
          codex: { available: false },
        },
        orchestration: {
          codex: { available: false },
        },
        runtimeDiscovery: {
          version: 1,
          detected: ['codex'],
        },
      },
    },
    {
      id: 'agent-approval-blocked',
      name: 'Review-Required Node',
      machineId: 'machine-review-03',
      hostname: 'review-node.local',
      online: true,
      version: '0.9.0',
      lastSeenAt: 1700000102,
      workingDirs: ['/home/dev/review'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
        orchestration: {
          claude: { available: true, browserApproval: false },
        },
        runtimeDiscovery: {
          version: 1,
          detected: ['claude'],
        },
      },
    },
    {
      id: 'agent-empty',
      name: 'Clean Probed Node',
      machineId: 'machine-empty-04',
      hostname: 'clean-node.local',
      online: true,
      version: '0.9.0',
      lastSeenAt: 1700000103,
      workingDirs: ['/home/dev/clean'],
      capabilities: {
        runner: 'echo',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        runtimeDiscovery: {
          version: 1,
          detected: [],
        },
      },
    },
    {
      id: 'agent-legacy',
      name: 'Legacy Bridge Node',
      machineId: 'machine-legacy-05',
      hostname: 'legacy-node.local',
      online: true,
      version: '0.5.0',
      lastSeenAt: 1700000104,
      workingDirs: ['/home/dev/legacy'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        chat: { codex: { available: true } },
      },
    },
    {
      id: 'agent-unsupported',
      name: 'Future Protocol Node',
      machineId: 'machine-v2-06',
      hostname: 'future-node.local',
      online: true,
      version: '1.2.0',
      lastSeenAt: 1700000105,
      workingDirs: ['/home/dev/future'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        runtimeDiscovery: {
          version: 2,
          detected: ['codex'],
        },
      },
    },
    {
      id: 'agent-malformed',
      name: 'Malformed Payload Node',
      machineId: 'machine-malformed-07',
      hostname: 'malformed-node.local',
      online: true,
      version: '0.9.0',
      lastSeenAt: 1700000106,
      workingDirs: ['/home/dev/malformed'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        runtimeDiscovery: {
          version: 1,
          detected: [123],
        },
      },
    },
    {
      id: 'agent-offline',
      name: 'Offline Standby Node',
      machineId: 'machine-offline-08',
      hostname: 'offline-node.local',
      online: false,
      version: '0.9.0',
      lastSeenAt: 1699999000,
      workingDirs: ['/home/dev/offline'],
      capabilities: {
        runner: 'codex',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        runtimeDiscovery: {
          version: 1,
          detected: ['codex', 'claude'],
        },
      },
    },
  ];
}

const EXPECTED_PROVIDER_NAMES = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codebuddy: 'CodeBuddy',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  cursor: 'Cursor',
  gemini: 'Gemini CLI',
  grok: 'Grok',
  opencode: 'OpenCode',
  pi: 'Pi',
};

const waitUntil = async (predicate, message, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, message || 'Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
};

let localServer = null;
let baseURL = process.env.RUNTIME_DISCOVERY_TEST_URL || '';
if (baseURL) {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname), 'RUNTIME_DISCOVERY_TEST_URL must be localhost');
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
let agentsFixture = makeFixtures();
let agentFetchCount = 0;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (err) => errors.push(err.message));

  await page.addInitScript(() => {
    if (!localStorage.getItem('codexBridge.language')) {
      localStorage.setItem('codexBridge.language', 'zh');
    }
    localStorage.setItem('codexBridge.selectedAgentId', 'agent-mixed');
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
            id: 'discovery-tester',
            username: 'discovery-tester',
            createdAt: 1,
            features: ['official-codex-worker-models', 'native-user-input', 'orchestration-plan-workspace'],
          },
        },
      });
    }
    if (pathname === '/api/agents') {
      agentFetchCount += 1;
      return route.fulfill({ json: { agents: agentsFixture } });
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
    const expanded = await toggleBtn.getAttribute('aria-expanded');
    if (expanded !== 'true') {
      await toggleBtn.click();
    }
    assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'true', `${agentId} aria-expanded should be true`);
    const details = dialog.locator(`#agent-details-${agentId}`);
    await details.waitFor({ state: 'visible' });
    return { cardWrap, toggleBtn, details, discoveryCard: details.getByTestId('runtime-discovery-card') };
  }

  async function assertNoOverflow(dialog, label) {
    const dims = await page.evaluate(() => {
      const modalBody = document.querySelector('.phone-modal-body');
      const card = document.querySelector('[data-testid="runtime-discovery-card"]');
      const cardRect = card ? card.getBoundingClientRect() : null;
      const itemOverflows = card
        ? Array.from(card.querySelectorAll('li')).filter((li) => li.getBoundingClientRect().right > cardRect.right + 1.5).length
        : 0;
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        modalBodyScrollWidth: modalBody ? modalBody.scrollWidth : 0,
        modalBodyClientWidth: modalBody ? modalBody.clientWidth : 0,
        cardScrollWidth: card ? card.scrollWidth : 0,
        cardClientWidth: card ? card.clientWidth : 0,
        itemOverflows,
      };
    });
    assert.ok(dims.docScrollWidth <= dims.innerWidth + 1, `${label}: document overflow ${JSON.stringify(dims)}`);
    assert.ok(dims.modalBodyScrollWidth <= dims.modalBodyClientWidth + 1, `${label}: modal body overflow ${JSON.stringify(dims)}`);
    assert.ok(dims.cardScrollWidth <= dims.cardClientWidth + 1, `${label}: discovery card overflow ${JSON.stringify(dims)}`);
    assert.equal(dims.itemOverflows, 0, `${label}: provider list items overflowed card ${JSON.stringify(dims)}`);
  }

  async function assertNoFakeControlsOrBadges(discoveryCard, label) {
    assert.equal(await discoveryCard.locator('button, a').count(), 0, `${label}: discovery card must have zero fake buttons or links`);
    const text = (await discoveryCard.textContent()) || '';
    assert.doesNotMatch(text, /\bSupported\b|已支持|一键安装|立即登录|手动刷新|重新扫描/i, `${label}: discovery card must not claim fake support/install/login/refresh`);
  }

  // =========================================================================
  // 1. ORCHESTRATION WORKSPACE (/orchestrate) - Desktop 1280x900 (ZH -> EN)
  // =========================================================================
  await page.goto(`${baseURL}/orchestrate`, { waitUntil: 'domcontentloaded' });
  const settingsBtnZh = page.getByRole('button', { name: '设置', exact: true });
  await settingsBtnZh.waitFor({ state: 'visible' });

  const fetchesBeforeOpen = agentFetchCount;
  await settingsBtnZh.click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  await dialog.waitFor({ state: 'visible' });
  await waitUntil(() => agentFetchCount > fetchesBeforeOpen, 'Opening Settings should trigger a quiet GET /api/agents refresh');

  // 1a. Verify mixed-runtime machine (all 10 providers) in ZH
  {
    const { details, discoveryCard } = await expandAgentCard(dialog, 'agent-mixed');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'detected');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-mixed');

    const disclaimer = discoveryCard.getByTestId('runtime-discovery-disclaimer');
    await disclaimer.waitFor({ state: 'visible' });
    assert.match((await disclaimer.textContent()) || '', /不验证登录/);
    assert.match((await discoveryCard.textContent()) || '', /已发现 10 个/);

    for (const [id, name] of Object.entries(EXPECTED_PROVIDER_NAMES)) {
      const row = discoveryCard.getByTestId(`runtime-provider-${id}`);
      await row.waitFor({ state: 'visible' });
      const rowText = (await row.textContent()) || '';
      assert.ok(rowText.includes(name), `ZH mixed row ${id} should show ${name}`);
      if (id === 'codex') {
        assert.equal(await row.getAttribute('data-execution-state'), 'executable');
        assert.match(rowText, /已上报可执行：聊天 · 编排/);
      } else if (id === 'claude') {
        assert.equal(await row.getAttribute('data-execution-state'), 'executable');
        assert.match(rowText, /已上报可执行：编排/);
        assert.doesNotMatch(rowText, /聊天/);
      } else {
        assert.equal(await row.getAttribute('data-execution-state'), 'detected-only');
        assert.match(rowText, /仅检测到/);
        assert.doesNotMatch(rowText, /已上报可执行/);
      }
    }

    // Existing CapabilityMatrix must still be visible inside machine details
    assert.ok((await details.getByText('能力矩阵', { exact: true }).count()) >= 1, 'CapabilityMatrix must remain intact');
    await assertNoOverflow(dialog, 'orch-desktop-1280x900-mixed');

    if (screenshotDir) {
      await discoveryCard.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(screenshotDir, 'runtime-discovery-desktop-1280x900.png') });
    }
  }

  // 1b. Heartbeat-detected codex with available=false -> strictly detected-only (NOT executable)
  {
    const { discoveryCard } = await expandAgentCard(dialog, 'agent-heartbeat-only');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'detected');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-heartbeat');
    const codexRow = discoveryCard.getByTestId('runtime-provider-codex');
    assert.equal(await codexRow.getAttribute('data-execution-state'), 'detected-only');
    assert.match((await codexRow.textContent()) || '', /仅检测到/);
    assert.doesNotMatch((await codexRow.textContent()) || '', /已上报可执行/);
  }

  // 1c. Review-required with browserApproval=false -> blocked-by-approval (NOT executable)
  {
    const { discoveryCard } = await expandAgentCard(dialog, 'agent-approval-blocked');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'detected');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-approval-blocked');
    const claudeRow = discoveryCard.getByTestId('runtime-provider-claude');
    assert.equal(await claudeRow.getAttribute('data-execution-state'), 'blocked-by-approval');
    const text = (await claudeRow.textContent()) || '';
    assert.match(text, /网页审批不可用/);
    assert.match(text, /当前权限策略下网页审批不可用/);
    assert.doesNotMatch(text, /已上报可执行/);
  }

  // 1d. Probed empty machine -> distinct empty state
  {
    const { discoveryCard } = await expandAgentCard(dialog, 'agent-empty');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'empty');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-empty');
    assert.match((await discoveryCard.textContent()) || '', /Bridge 已完成探测，未在此机器上发现已知 Agent 可执行文件/);
  }

  // 1e. Legacy Bridge -> distinct legacy state (not empty, not offline)
  {
    const { discoveryCard } = await expandAgentCard(dialog, 'agent-legacy');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'legacy');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-legacy');
    assert.match((await discoveryCard.textContent()) || '', /当前连接的 Bridge 未上报运行时发现/);
  }

  // 1f. Unsupported version (v2) -> distinct unsupported-version state, hides guessed items
  {
    const { discoveryCard } = await expandAgentCard(dialog, 'agent-unsupported');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'unsupported-version');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-unsupported');
    assert.match((await discoveryCard.textContent()) || '', /v2/);
    assert.equal(await discoveryCard.getByTestId('runtime-provider-codex').count(), 0, 'Unsupported version must not render guessed providers');
  }

  // 1g. Malformed payload -> distinct malformed state (not empty)
  {
    const { discoveryCard } = await expandAgentCard(dialog, 'agent-malformed');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'malformed');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-malformed');
    assert.match((await discoveryCard.textContent()) || '', /无法安全读取该 Bridge 上报的运行时发现数据/);
  }

  // 1h. Offline machine -> distinct offline state (ignores stale runtimeDiscovery)
  {
    const { details, discoveryCard } = await expandAgentCard(dialog, 'agent-offline');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'offline');
    await assertNoFakeControlsOrBadges(discoveryCard, 'orch-zh-offline');
    assert.match((await discoveryCard.textContent()) || '', /该机器当前离线/);
    assert.equal(await discoveryCard.getByTestId('runtime-provider-codex').count(), 0, 'Offline machine must not render stale providers');
    assert.equal(await details.getByText('尚未上报能力', { exact: false }).count(), 0, 'Offline machine should not show online legacy noCapabilitiesReported banner');
  }

  // 1i. Live /api/agents refresh updates discovery inside the open Settings dialog without page reload
  {
    const { discoveryCard } = await expandAgentCard(dialog, 'agent-empty');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'empty');

    const emptyAgent = agentsFixture.find((a) => a.id === 'agent-empty');
    emptyAgent.capabilities.runtimeDiscovery = { version: 1, detected: ['opencode'] };

    const countBeforeVisibility = agentFetchCount;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitUntil(() => agentFetchCount > countBeforeVisibility, 'visibilitychange should trigger real GET /api/agents refresh');
    await waitUntil(
      async () => (await discoveryCard.getAttribute('data-discovery-state')) === 'detected',
      'agent-empty should live-transition from empty to detected without page reload',
    );
    const opencodeRow = discoveryCard.getByTestId('runtime-provider-opencode');
    await opencodeRow.waitFor({ state: 'visible' });
    assert.equal(await opencodeRow.getAttribute('data-execution-state'), 'detected-only');
    assert.ok(((await opencodeRow.textContent()) || '').includes('OpenCode'));
  }

  // 1j. Existing Settings sections (Model Library + AutomationSettings) still coexist cleanly
  {
    await dialog.getByRole('button', { name: '模型库', exact: true }).click();
    const modelLibrary = page.getByRole('dialog', { name: '模型库', exact: true });
    await modelLibrary.waitFor({ state: 'visible' });
    await modelLibrary.getByRole('button', { name: '取消', exact: true }).click();
    await modelLibrary.waitFor({ state: 'hidden' });
    assert.equal(await dialog.isVisible(), true, 'Closing Model Library preserves Settings');

    const automationCard = dialog.getByTestId('automation-settings');
    await automationCard.getByRole('button', { name: '终端与邮件', exact: true }).click();
    await automationCard.getByRole('button', { name: '终端与邮件', exact: true }).click();
  }

  // 1k. Toggle language to English inside Settings & verify EN headings, provider names, states, disclaimers
  {
    await dialog.getByRole('button', { name: 'English', exact: true }).click();
    const dialogEn = page.getByRole('dialog', { name: 'Settings', exact: true });
    await dialogEn.waitFor({ state: 'visible' });

    const { discoveryCard: mixedCardEn } = await expandAgentCard(dialogEn, 'agent-mixed');
    assert.match((await mixedCardEn.textContent()) || '', /Detected Agents/);
    assert.match((await mixedCardEn.textContent()) || '', /Detected: 10/);
    assert.match((await mixedCardEn.getByTestId('runtime-discovery-disclaimer').textContent()) || '', /does not verify login/i);
    assert.match((await mixedCardEn.getByTestId('runtime-provider-codex').textContent()) || '', /Reported executable: Chat · Orchestration/);
    assert.match((await mixedCardEn.getByTestId('runtime-provider-claude').textContent()) || '', /Reported executable: Orchestration/);
    assert.match((await mixedCardEn.getByTestId('runtime-provider-opencode').textContent()) || '', /Detected only/);
    for (const [id, name] of Object.entries(EXPECTED_PROVIDER_NAMES)) {
      assert.ok(((await mixedCardEn.getByTestId(`runtime-provider-${id}`).textContent()) || '').includes(name), `EN row ${id} should show ${name}`);
    }

    const { discoveryCard: blockedCardEn } = await expandAgentCard(dialogEn, 'agent-approval-blocked');
    assert.match((await blockedCardEn.getByTestId('runtime-provider-claude').textContent()) || '', /Approval unavailable/);

    assert.match((await dialogEn.getByTestId('agent-discovery-summary-agent-legacy').textContent()) || '', /Not reported by this Bridge/);
    assert.match((await dialogEn.getByTestId('agent-discovery-summary-agent-unsupported').textContent()) || '', /Unsupported version \(v2\)/);
    assert.match((await dialogEn.getByTestId('agent-discovery-summary-agent-malformed').textContent()) || '', /Unreadable discovery data/);
    assert.match((await dialogEn.getByTestId('agent-discovery-summary-agent-offline').textContent()) || '', /Unavailable while offline/);

    // Verify accordion toggle collapse/expand via keyboard and Escape closes Settings
    const { toggleBtn } = await expandAgentCard(dialogEn, 'agent-mixed');
    await toggleBtn.focus();
    await page.keyboard.press('Enter');
    assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'false', 'Pressing Enter on expanded machine button collapses it');
    await page.keyboard.press('Space');
    assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'true', 'Pressing Space on collapsed machine button expands it');
    await page.keyboard.press('Escape');
    await dialogEn.waitFor({ state: 'hidden' });
  }

  // =========================================================================
  // 2. CHAT WORKSPACE (/) - Desktop EN + Live Refresh + Mobile 390x844 & 390x400
  // =========================================================================
  agentsFixture = makeFixtures(); // Reset fixtures so agent-empty starts empty again
  await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
  const chatSettingsBtnEn = page.getByRole('button', { name: /^Settings\b/ }).first();
  await chatSettingsBtnEn.waitFor({ state: 'visible' });
  await chatSettingsBtnEn.click();

  const chatDialogEn = page.getByRole('dialog', { name: 'Settings', exact: true });
  await chatDialogEn.waitFor({ state: 'visible' });

  // Verify mixed-runtime machine and live /api/agents refresh on Chat (/)
  {
    const { discoveryCard } = await expandAgentCard(chatDialogEn, 'agent-mixed');
    assert.equal(await discoveryCard.getAttribute('data-discovery-state'), 'detected');
    assert.equal(await discoveryCard.locator('li').count(), 10);

    const { discoveryCard: emptyCard } = await expandAgentCard(chatDialogEn, 'agent-empty');
    assert.equal(await emptyCard.getAttribute('data-discovery-state'), 'empty');
    assert.match((await emptyCard.textContent()) || '', /found no known Agent executables/i);

    const emptyAgent = agentsFixture.find((a) => a.id === 'agent-empty');
    emptyAgent.capabilities.runtimeDiscovery = { version: 1, detected: ['gemini'] };
    const beforeRefresh = agentFetchCount;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitUntil(() => agentFetchCount > beforeRefresh, 'Chat workspace visibilitychange should fetch /api/agents');
    await waitUntil(
      async () => (await emptyCard.getAttribute('data-discovery-state')) === 'detected',
      'Chat Settings should live-update discovery when /api/agents updates',
    );
    const geminiRow = emptyCard.getByTestId('runtime-provider-gemini');
    await geminiRow.waitFor({ state: 'visible' });
    assert.equal(await geminiRow.getAttribute('data-execution-state'), 'detected-only');
    assert.ok(((await geminiRow.textContent()) || '').includes('Gemini CLI'));
  }

  // Switch back to ZH and test Mobile 390x844 + 390x400 viewports with all 10 agents expanded
  await chatDialogEn.getByRole('button', { name: 'Chinese', exact: true }).click();
  const chatDialogZh = page.getByRole('dialog', { name: '设置', exact: true });
  await chatDialogZh.waitFor({ state: 'visible' });

  await page.setViewportSize({ width: 390, height: 844 });
  {
    const { discoveryCard } = await expandAgentCard(chatDialogZh, 'agent-mixed');
    assert.equal(await discoveryCard.locator('li').count(), 10);
    await assertNoOverflow(chatDialogZh, 'chat-mobile-390x844-mixed');
    if (screenshotDir) {
      await discoveryCard.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(screenshotDir, 'runtime-discovery-mobile-390x844.png') });
    }
  }

  await page.setViewportSize({ width: 390, height: 400 });
  {
    const { discoveryCard } = await expandAgentCard(chatDialogZh, 'agent-mixed');
    assert.equal(await discoveryCard.locator('li').count(), 10);
    await assertNoOverflow(chatDialogZh, 'chat-mobile-390x400-mixed');
  }

  // Keyboard Escape closes Settings on mobile too
  await page.keyboard.press('Escape');
  await chatDialogZh.waitFor({ state: 'hidden' });

  // Verify ZERO fake runtime endpoints were ever called across the entire run
  const fakeCalls = apiCalls.filter((call) =>
    /\/runtimes|\/runtime-discovery|\/discover|\/reprobe|\/install|\/login/i.test(call.pathname),
  );
  assert.deepEqual(fakeCalls, [], `Unexpected fake discovery/install/login API calls: ${JSON.stringify(fakeCalls)}`);
  assert.deepEqual(errors, [], `Page errors occurred: ${errors.join('\n')}`);

  console.log(
    `Runtime discovery browser check passed: Chat (/) & Orchestration (/orchestrate), all 8 machine fixtures (6 discovery states + capability/approval separation), live /api/agents refresh (${agentFetchCount} fetches, 0 fake endpoints), ZH/EN toggle, Desktop 1280x900 & Mobile 390x844/390x400 zero-overflow, and keyboard a11y.`,
  );
} finally {
  await browser.close();
  if (localServer) {
    await new Promise((resolve) => localServer.close(resolve));
  }
}
