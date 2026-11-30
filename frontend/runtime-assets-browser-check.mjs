import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';

const DEFAULT_PORT = 41794;
const DEFAULT_CHROMIUM =
  '/var/lib/t3code/.t3/tools/chrome-headless-shell/linux-arm64/158.0.8127.88/chrome-headless-shell';
const frontendDir = path.dirname(fileURLToPath(import.meta.url));
const screenshotDir = process.env.RUNTIME_ASSETS_SCREENSHOT_DIR || '';
if (screenshotDir) {
  await mkdir(screenshotDir, { recursive: true });
}

const waitUntil = async (predicate, message = 'condition did not converge', timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
};

async function isReachable(url) {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureViteServer() {
  if (process.env.RUNTIME_ASSETS_TEST_URL) {
    const url = process.env.RUNTIME_ASSETS_TEST_URL;
    assert.ok(['127.0.0.1', 'localhost'].includes(new URL(url).hostname), 'fixture test requires local origin');
    return { baseURL: url, stop: async () => {} };
  }
  const baseURL = `http://127.0.0.1:${DEFAULT_PORT}`;
  if (await isReachable(baseURL)) {
    return { baseURL, stop: async () => {} };
  }
  const viteBin = path.join(frontendDir, 'node_modules', '.bin', 'vite');
  const child = spawn(viteBin, ['--host', '127.0.0.1', '--port', String(DEFAULT_PORT), '--strictPort'], {
    cwd: frontendDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  await waitUntil(async () => {
    if (child.exitCode !== null) {
      throw new Error(`Vite exited early with code ${child.exitCode}:\n${logs}`);
    }
    return isReachable(baseURL);
  }, `Vite failed to start on ${baseURL}:\n${logs}`);

  return {
    baseURL,
    stop: async () => {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            if (child.exitCode === null) child.kill('SIGKILL');
            resolve();
          }, 3000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    },
  };
}

const server = await ensureViteServer();
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (existsSync(DEFAULT_CHROMIUM) ? DEFAULT_CHROMIUM : undefined);

const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
});

const pageErrors = [];
const consoleErrors = [];

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (/^Failed to load resource: the server responded with a status of (404|409)\b/.test(text)) {
      return;
    }
    consoleErrors.push(text);
  });

  await page.addInitScript(() => {
    localStorage.setItem('codexBridge.language', 'en');
    localStorage.setItem('codexBridge.theme', 'dark');
  });

  const agents = [
    {
      id: 'agent-legacy',
      name: 'Legacy Workstation',
      machineId: 'machine-legacy',
      hostname: 'legacy.local',
      online: true,
      lastSeenAt: 1700000100,
      workingDirs: ['/srv/legacy'],
      capabilities: {
        runner: 'codex-app-server',
        sandbox: 'workspace-write',
        approvalPolicy: 'never',
      },
    },
    {
      id: 'agent-legacy-404',
      name: 'Old Hub Target',
      machineId: 'machine-legacy-404',
      hostname: 'oldhub.local',
      online: true,
      lastSeenAt: 1700000150,
      workingDirs: ['/srv/old'],
      capabilities: {
        runner: 'codex-app-server',
      },
    },
    {
      id: 'agent-sync',
      name: 'OpenCode Lab',
      machineId: 'machine-sync',
      hostname: 'lab-01.local',
      connectionMode: 'machine',
      online: true,
      lastSeenAt: 1700000200,
      workingDirs: ['/srv/opencode-lab'],
      capabilities: {
        runner: 'codex-app-server',
        sandbox: 'workspace-write',
        approvalPolicy: 'never',
        chat: {
          codex: { available: true },
          claude: { available: true },
          opencode: { available: true },
        },
        runtimeDiscovery: {
          version: 1,
          detected: ['codex', 'claude', 'opencode'],
        },
        runtimeAssetSync: 1,
      },
    },
    {
      id: 'agent-offline-history',
      name: 'Offline Laptop',
      machineId: 'machine-offline',
      hostname: 'laptop.local',
      online: false,
      lastSeenAt: 1700000050,
      workingDirs: ['/home/dev/project'],
      capabilities: {
        runner: 'codex-app-server',
      },
    },
  ];

  const runtimeAssetStore = new Map([
    [
      'agent-legacy',
      {
        revision: 0,
        digest: '',
        assets: { mcpServers: [], skills: [] },
        appliedRevision: 0,
        status: 'unconfigured',
      },
    ],
    [
      'agent-sync',
      {
        revision: 0,
        digest: '',
        assets: { mcpServers: [], skills: [] },
        appliedRevision: 0,
        status: 'unconfigured',
      },
    ],
    [
      'agent-offline-history',
      {
        revision: 2,
        digest: '2'.repeat(64),
        assets: {
          mcpServers: [{ id: 'local-docs', url: 'http://127.0.0.1:8787/mcp' }],
          skills: [
            {
              id: 'offline-guide',
              markdown: '---\nname: Offline Guide\ndescription: Cached local rules\n---\nWork offline safely.',
            },
          ],
        },
        appliedRevision: 2,
        status: 'applied',
        updatedAt: 1700000050,
      },
    ],
  ]);

  const putRequests = [];
  const getRequests = [];

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const pathname = url.pathname;

    if (pathname === '/api/me') {
      return route.fulfill({
        json: { user: { id: 'user-1', username: 'researcher', createdAt: 1700000000, features: [] } },
      });
    }
    if (pathname === '/api/agents') {
      return route.fulfill({ json: { agents } });
    }
    if (pathname === '/api/sessions') {
      return route.fulfill({ json: { sessions: [] } });
    }
    if (pathname.endsWith('/presets')) {
      return route.fulfill({ json: { presets: [] } });
    }

    const assetMatch = /^\/api\/agents\/([^/]+)\/runtime-assets$/.exec(pathname);
    if (assetMatch) {
      const agentId = decodeURIComponent(assetMatch[1]);
      if (agentId === 'agent-legacy-404') {
        getRequests.push({ agentId, status: 404 });
        return route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'not found' } });
      }
      if (method === 'GET') {
        getRequests.push({ agentId, status: 200 });
        const current = runtimeAssetStore.get(agentId) || {
          revision: 0,
          digest: '',
          assets: { mcpServers: [], skills: [] },
          appliedRevision: 0,
          status: 'unconfigured',
        };
        return route.fulfill({ json: structuredClone(current) });
      }
      if (method === 'PUT') {
        const body = req.postDataJSON();
        putRequests.push({ agentId, body: structuredClone(body) });

        // Strict Go DisallowUnknownFields contract check on every PUT
        assert.deepEqual(Object.keys(body).sort(), ['assets', 'baseRevision']);
        assert.deepEqual(Object.keys(body.assets).sort(), ['mcpServers', 'skills']);
        for (const s of body.assets.mcpServers) {
          const keys = Object.keys(s).sort();
          assert.ok(
            (keys.length === 2 && keys[0] === 'id' && keys[1] === 'url') ||
              (keys.length === 3 && keys[0] === 'bearerEnv' && keys[1] === 'id' && keys[2] === 'url'),
            `unexpected MCP server keys: ${keys.join(',')}`,
          );
          if ('bearerEnv' in s) {
            assert.match(s.bearerEnv, /^PROOFBUDDY_MCP_[A-Z0-9_]{1,48}$/);
          }
        }
        for (const sk of body.assets.skills) {
          assert.deepEqual(Object.keys(sk).sort(), ['id', 'markdown']);
        }

        const current = runtimeAssetStore.get(agentId);
        if (body.baseRevision !== current.revision) {
          return route.fulfill({
            status: 409,
            json: {
              code: 'RUNTIME_ASSETS_REVISION_CONFLICT',
              message: 'the machine has a newer runtime asset revision',
            },
          });
        }
        const nextRev = current.revision + 1;
        const nextState = {
          revision: nextRev,
          digest: String(nextRev).repeat(64).slice(0, 64),
          assets: structuredClone(body.assets),
          appliedRevision: current.appliedRevision,
          status: 'pending',
          updatedAt: 1700000500 + nextRev,
        };
        runtimeAssetStore.set(agentId, nextState);
        return route.fulfill({ json: structuredClone(nextState) });
      }
    }

    return route.fulfill({ json: { runs: [], events: [], agents: [], sessions: [] } });
  });

  await page.routeWebSocket('**/ws/**', (ws) => ws.onMessage(() => {}));

  // Open Chat workspace and open Settings modal
  await page.goto(`${server.baseURL}/`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /Settings/ }).click();
  const settingsDialog = page.locator('[role="dialog"][aria-label="Settings"]');
  await settingsDialog.waitFor();
  // Verify upgraded 2f9a775 Settings shell (MachineConnectPanel) coexists cleanly
  await settingsDialog.getByTestId('machine-connect-panel').waitFor();

  const expandAgent = async (agentId) => {
    const card = settingsDialog.getByTestId(`agent-card-${agentId}`);
    await card.waitFor();
    const btn = card.locator(':scope > button[aria-expanded]');
    await btn.waitFor();
    if ((await btn.getAttribute('aria-expanded')) !== 'true') {
      await btn.click();
    }
    await waitUntil(async () => (await btn.getAttribute('aria-expanded')) === 'true', `agent ${agentId} did not expand`);
    return card;
  };

  const checkDesktopOverflow = async (label, { checkEditor = false } = {}) => {
    const metrics = await page.evaluate((shouldCheckEditor) => {
      const settings = document.querySelector('[role="dialog"][aria-label="Settings"]');
      const settingsBody = settings?.querySelector('.phone-modal-body');
      const dlg = shouldCheckEditor ? document.querySelector('[data-testid="runtime-assets-dialog"]') : null;
      const dlgBody = dlg?.querySelector('.phone-modal-body');
      return {
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        settingsOverflow: settings ? settings.scrollWidth > settings.clientWidth + 1 : true,
        settingsBodyOverflow: settingsBody ? settingsBody.scrollWidth > settingsBody.clientWidth + 1 : true,
        dialogOverflow: shouldCheckEditor ? (dlg ? dlg.scrollWidth > dlg.clientWidth + 1 : true) : false,
        dialogBodyOverflow: shouldCheckEditor ? (dlgBody ? dlgBody.scrollWidth > dlgBody.clientWidth + 1 : true) : false,
      };
    }, checkEditor);
    assert.equal(metrics.docOverflow, false, `${label}: document horizontal overflow`);
    assert.equal(metrics.settingsOverflow, false, `${label}: Settings dialog horizontal overflow`);
    assert.equal(metrics.settingsBodyOverflow, false, `${label}: Settings body horizontal overflow`);
    if (checkEditor) {
      assert.equal(metrics.dialogOverflow, false, `${label}: Runtime Assets dialog horizontal overflow`);
      assert.equal(metrics.dialogBodyOverflow, false, `${label}: Runtime Assets body horizontal overflow`);
    }
  };

  // 1. Incapable online unconfigured machine -> hidden after silent probe
  const legacyCard = await expandAgent('agent-legacy');
  await legacyCard.getByTestId('runtime-discovery-card').waitFor();
  await waitUntil(() => getRequests.some((r) => r.agentId === 'agent-legacy'), 'legacy probe not issued');
  await page.waitForTimeout(150);
  assert.equal(await page.getByTestId('runtime-assets-card-agent-legacy').count(), 0);

  // 2. Incapable machine on legacy Hub 404 -> hidden silently
  await expandAgent('agent-legacy-404');
  await waitUntil(() => getRequests.some((r) => r.agentId === 'agent-legacy-404'), 'legacy 404 probe not issued');
  await page.waitForTimeout(150);
  assert.equal(await page.getByTestId('runtime-assets-card-agent-legacy-404').count(), 0);

  // 3. Capable online machine (runtimeAssetSync: 1) -> visible even when unconfigured alongside RuntimeDiscoveryCard
  const syncAgentCard = await expandAgent('agent-sync');
  await syncAgentCard.getByTestId('runtime-discovery-card').waitFor();
  assert.equal(
    await syncAgentCard.getByTestId('runtime-discovery-card').getAttribute('data-discovery-state'),
    'detected',
  );
  const syncCard = page.getByTestId('runtime-assets-card-agent-sync');
  await syncCard.waitFor();
  assert.match(await page.getByTestId('runtime-assets-status-agent-sync').textContent(), /Unconfigured/);
  assert.match(await page.getByTestId('runtime-assets-revisions-agent-sync').textContent(), /rev 0.*rev 0/);
  await checkDesktopOverflow('desktop 1440x900 Settings expanded card');

  // Open editor dialog
  await page.getByTestId('runtime-assets-open-agent-sync').click();
  const dialog = page.getByTestId('runtime-assets-dialog');
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('role'), 'dialog');
  assert.equal(await dialog.getAttribute('aria-modal'), 'true');
  assert.equal(await dialog.locator('input[type="password"]').count(), 0, 'zero password inputs allowed');
  await page.getByTestId('runtime-assets-zero-secret-notice').waitFor();

  // Add MCP server + reject secrets + accept PROOFBUDDY_MCP_*
  await page.getByTestId('runtime-assets-add-mcp').click();
  await page.getByTestId('runtime-mcp-id-0').fill('docs');
  await page.getByTestId('runtime-mcp-url-0').fill('https://docs.example.test/mcp');

  const saveBtn = page.getByTestId('runtime-assets-save');
  await page.getByTestId('runtime-mcp-bearer-env-0').fill('Bearer sk-live-secret-999');
  await page.getByTestId('runtime-mcp-error-0-bearerEnv').waitFor();
  assert.match(
    await page.getByTestId('runtime-mcp-error-0-bearerEnv').textContent(),
    /PROOFBUDDY_MCP_/,
  );
  assert.equal(await saveBtn.isDisabled(), true, 'secret-like bearerEnv must block save');
  assert.equal(putRequests.length, 0);

  await page.getByTestId('runtime-mcp-bearer-env-0').fill('OPENAI_API_KEY');
  await page.getByTestId('runtime-mcp-error-0-bearerEnv').waitFor();
  assert.equal(await saveBtn.isDisabled(), true);

  await page.getByTestId('runtime-mcp-bearer-env-0').fill('PROOFBUDDY_MCP_DOCS');
  await waitUntil(async () => (await page.getByTestId('runtime-mcp-error-0-bearerEnv').count()) === 0);

  // Add Skill with pre-filled valid front matter template & verify live preview + byte counter
  await page.getByTestId('runtime-assets-add-skill').click();
  const prefilled = await page.getByTestId('runtime-skill-markdown-0').inputValue();
  assert.match(prefilled, /^---\nname:/);
  await page.getByTestId('runtime-skill-preview-0').waitFor();
  await page.getByTestId('runtime-skill-bytes-0').waitFor();
  await page.getByTestId('runtime-skill-id-0').fill('standards');
  await page
    .getByTestId('runtime-skill-markdown-0')
    .fill('---\nname: Team Standards\ndescription: Enforce repo coding rules\n---\nAlways run tests before merging.');
  assert.match(await page.getByTestId('runtime-skill-preview-0').textContent(), /Team Standards/);
  assert.match(
    await page.getByTestId('runtime-skill-preview-0').textContent(),
    /Enforce repo coding rules/,
  );

  // Save rev 0 -> rev 1 (pending)
  assert.equal(await saveBtn.isDisabled(), false);
  await saveBtn.click();
  await waitUntil(() => putRequests.length === 1, 'first PUT not sent');
  assert.equal(putRequests[0].body.baseRevision, 0);
  assert.equal(putRequests[0].body.assets.mcpServers[0].bearerEnv, 'PROOFBUDDY_MCP_DOCS');
  await waitUntil(async () =>
    /Pending sync/.test((await page.getByTestId('runtime-assets-editor-status-badge').textContent()) || ''),
  );
  assert.match(await page.getByTestId('runtime-assets-editor-revisions').textContent(), /rev 1.*rev 0/);

  // Desktop 1440x900 overflow check + screenshot with MCP + Skill + pending status
  await checkDesktopOverflow('desktop 1440x900 editor dialog', { checkEditor: true });
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, 'runtime-assets-desktop-1440x900.png') });
  }

  // Compact desktop 1024x768 check (post-save focus restoration + Tab/Shift+Tab trap inside dialog)
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(100);
  await checkDesktopOverflow('compact desktop 1024x768 editor dialog', { checkEditor: true });
  const isFocusInsideDialog = () =>
    page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="runtime-assets-dialog"]');
      return Boolean(dlg && dlg.contains(document.activeElement));
    });
  assert.equal(await isFocusInsideDialog(), true, 'post-save focus must remain inside Runtime Assets dialog');
  await page.keyboard.press('Tab');
  assert.equal(await isFocusInsideDialog(), true, '1024x768 Tab focus must stay inside Runtime Assets dialog');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await isFocusInsideDialog(), true, '1024x768 Shift+Tab focus must stay inside Runtime Assets dialog');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(80);

  // Stale ack refresh keeps pending & old appliedRevision (0)
  await page.getByTestId('runtime-assets-editor-refresh').click();
  await page.getByTestId('runtime-assets-status-message').waitFor();
  assert.match(await page.getByTestId('runtime-assets-editor-status-badge').textContent(), /Pending sync/);
  assert.match(await page.getByTestId('runtime-assets-editor-revisions').textContent(), /rev 1.*rev 0/);

  // Matching ack updates to applied & appliedRevision: 1
  runtimeAssetStore.set('agent-sync', {
    ...runtimeAssetStore.get('agent-sync'),
    appliedRevision: 1,
    status: 'applied',
    updatedAt: 1700000600,
  });
  await page.getByTestId('runtime-assets-editor-refresh').click();
  await waitUntil(async () =>
    /Applied/.test((await page.getByTestId('runtime-assets-editor-status-badge').textContent()) || ''),
  );
  assert.match(await page.getByTestId('runtime-assets-editor-revisions').textContent(), /rev 1.*rev 1/);

  // Dirty refresh preserves unsaved edits
  await page.getByTestId('runtime-mcp-url-0').fill('https://docs.example.test/v2/mcp');
  await page.getByTestId('runtime-assets-editor-refresh').click();
  assert.equal(
    await page.getByTestId('runtime-mcp-url-0').inputValue(),
    'https://docs.example.test/v2/mcp',
    'dirty refresh must preserve unsaved edits',
  );
  assert.match(
    await page.getByTestId('runtime-assets-status-message').textContent(),
    /unsaved draft was preserved/i,
  );

  // HTTP 409 Conflict: server advances to rev 2 while draft is still based on rev 1
  runtimeAssetStore.set('agent-sync', {
    revision: 2,
    digest: '2'.repeat(64),
    assets: {
      mcpServers: [{ id: 'other-client', url: 'https://other.example.test/mcp' }],
      skills: [],
    },
    appliedRevision: 2,
    status: 'applied',
    updatedAt: 1700000700,
  });

  await saveBtn.click();
  await page.getByTestId('runtime-assets-conflict-banner').waitFor();
  assert.equal(
    await page.getByTestId('runtime-mcp-url-0').inputValue(),
    'https://docs.example.test/v2/mcp',
    'HTTP 409 must preserve user draft intact',
  );
  assert.equal(
    await page.getByTestId('runtime-skill-id-0').inputValue(),
    'standards',
    'HTTP 409 must preserve user skill draft intact',
  );
  assert.match(
    await page.getByTestId('runtime-assets-conflict-keep-draft').textContent(),
    /Update base to rev 2 & keep my draft/,
  );
  assert.match(
    await page.getByTestId('runtime-assets-conflict-reload').textContent(),
    /Reload server rev 2/,
  );

  // Update base to rev 2 & keep draft, then save cleanly as rev 3
  await page.getByTestId('runtime-assets-conflict-keep-draft').click();
  assert.equal(await page.getByTestId('runtime-assets-conflict-banner').count(), 0);
  assert.equal(
    await page.getByTestId('runtime-mcp-url-0').inputValue(),
    'https://docs.example.test/v2/mcp',
  );
  assert.equal(await saveBtn.isDisabled(), false);
  const putsBeforeRetry = putRequests.length;
  await saveBtn.click();
  await waitUntil(() => putRequests.length === putsBeforeRetry + 1);
  assert.equal(putRequests.at(-1).body.baseRevision, 2);
  await waitUntil(async () =>
    /rev 3.*rev 2/.test((await page.getByTestId('runtime-assets-editor-revisions').textContent()) || ''),
  );
  assert.match(await page.getByTestId('runtime-assets-editor-status-badge').textContent(), /Pending sync/);

  // Error ack displays error badge and exact Bridge error message
  runtimeAssetStore.set('agent-sync', {
    ...runtimeAssetStore.get('agent-sync'),
    status: 'error',
    error: 'a machine-local MCP credential reference is missing or invalid',
    updatedAt: 1700000800,
  });
  await page.getByTestId('runtime-assets-editor-refresh').click();
  await page.getByTestId('runtime-assets-editor-server-error').waitFor();
  assert.match(await page.getByTestId('runtime-assets-editor-status-badge').textContent(), /Apply failed/);
  assert.match(
    await page.getByTestId('runtime-assets-editor-server-error').textContent(),
    /machine-local MCP credential reference is missing or invalid/,
  );

  // Keyboard accessibility: Tab stays inside dialog, Escape closes ONLY Runtime Assets dialog
  await page.keyboard.press('Tab');
  const activeInsideDialog = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="runtime-assets-dialog"]');
    return Boolean(dlg && dlg.contains(document.activeElement));
  });
  assert.equal(activeInsideDialog, true, 'Tab focus must stay inside Runtime Assets dialog');

  await page.keyboard.press('Escape');
  await waitUntil(async () => (await page.getByTestId('runtime-assets-dialog').count()) === 0);
  assert.equal(
    await settingsDialog.isVisible(),
    true,
    'Escape must close only the Runtime Assets dialog and leave SettingsModal open',
  );
  // Summary card reflects error status & message
  assert.match(
    await page.getByTestId('runtime-assets-server-error-agent-sync').textContent(),
    /machine-local MCP credential reference is missing or invalid/,
  );

  // 4. Offline machine WITH historical config -> visible, offline notice shown, Save ENABLED!
  await expandAgent('agent-offline-history');
  const offlineCard = page.getByTestId('runtime-assets-card-agent-offline-history');
  await offlineCard.waitFor();
  assert.match(await page.getByTestId('runtime-assets-status-agent-offline-history').textContent(), /Applied/);
  assert.match(
    await page.getByTestId('runtime-assets-revisions-agent-offline-history').textContent(),
    /rev 2.*rev 2/,
  );

  // Verify compact desktop 1024x768 on Settings expanded offline card as well
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(80);
  await checkDesktopOverflow('compact desktop 1024x768 Settings expanded offline card');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(80);

  await page.getByTestId('runtime-assets-open-agent-offline-history').click();
  await dialog.waitFor();
  await page.getByTestId('runtime-assets-offline-notice').waitFor();

  await page.getByTestId('runtime-assets-add-mcp').click();
  await page.getByTestId('runtime-mcp-id-1').fill('notes');
  await page.getByTestId('runtime-mcp-url-1').fill('https://notes.example.test/mcp');
  assert.equal(await saveBtn.isDisabled(), false, 'Save must remain enabled while offline');

  const putsBeforeOfflineSave = putRequests.length;
  await saveBtn.click();
  await waitUntil(() => putRequests.length === putsBeforeOfflineSave + 1);
  const offlinePut = putRequests.at(-1);
  assert.equal(offlinePut.agentId, 'agent-offline-history');
  assert.equal(offlinePut.body.baseRevision, 2);
  assert.equal('bearerEnv' in offlinePut.body.assets.mcpServers[0], false, 'empty bearerEnv must be omitted');
  assert.equal('bearerEnv' in offlinePut.body.assets.mcpServers[1], false, 'empty bearerEnv must be omitted');
  await waitUntil(async () =>
    /Pending sync/.test((await page.getByTestId('runtime-assets-editor-status-badge').textContent()) || ''),
  );
  assert.match(await page.getByTestId('runtime-assets-editor-revisions').textContent(), /rev 3.*rev 2/);

  // Test Conflict Recovery Option 2: Reload server rev N (discard draft)
  await page.getByTestId('runtime-mcp-url-1').fill('https://notes.example.test/draft-to-discard');
  runtimeAssetStore.set('agent-offline-history', {
    revision: 4,
    digest: '4'.repeat(64),
    assets: {
      mcpServers: [{ id: 'canonical', url: 'https://canonical.example.test/mcp' }],
      skills: [],
    },
    appliedRevision: 2,
    status: 'pending',
    updatedAt: 1700000900,
  });
  await saveBtn.click();
  await page.getByTestId('runtime-assets-conflict-banner').waitFor();
  await page.getByTestId('runtime-assets-conflict-reload').click();
  assert.equal(await page.getByTestId('runtime-assets-conflict-banner').count(), 0);
  assert.equal(await page.getByTestId('runtime-mcp-id-0').inputValue(), 'canonical');

  // 5. Mobile 390x844 layout, >= 44px touch targets, zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(100);
  const mobileMetrics844 = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="runtime-assets-dialog"]');
    const body = dlg?.querySelector('.phone-modal-body');
    const buttons = Array.from(dlg?.querySelectorAll('button') || []).filter(
      (b) => b.getClientRects().length > 0,
    );
    const minButtonHeight = Math.min(...buttons.map((b) => b.getBoundingClientRect().height));
    return {
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      dialogOverflow: dlg ? dlg.scrollWidth > dlg.clientWidth + 1 : true,
      bodyOverflow: body ? body.scrollWidth > body.clientWidth + 1 : true,
      dialogWidth: dlg?.getBoundingClientRect().width || 0,
      dialogHeight: dlg?.getBoundingClientRect().height || 0,
      minButtonHeight,
    };
  });
  assert.equal(mobileMetrics844.docOverflow, false, '390x844 document horizontal overflow');
  assert.equal(mobileMetrics844.dialogOverflow, false, '390x844 dialog horizontal overflow');
  assert.equal(mobileMetrics844.bodyOverflow, false, '390x844 body horizontal overflow');
  assert.ok(mobileMetrics844.dialogWidth >= 388, '390x844 phone-modal should span full width');
  assert.ok(mobileMetrics844.minButtonHeight >= 44, `390x844 touch target too small: ${mobileMetrics844.minButtonHeight}`);

  // Mobile screenshot #2 (390x844)
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, 'runtime-assets-mobile-390x844.png') });
  }

  // 6. Short Mobile 390x400 layout, zero horizontal overflow, Escape closes only Runtime Assets dialog
  await page.setViewportSize({ width: 390, height: 400 });
  await page.waitForTimeout(100);
  const mobileMetrics400 = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="runtime-assets-dialog"]');
    const body = dlg?.querySelector('.phone-modal-body');
    const buttons = Array.from(dlg?.querySelectorAll('button') || []).filter(
      (b) => b.getClientRects().length > 0,
    );
    const minButtonHeight = Math.min(...buttons.map((b) => b.getBoundingClientRect().height));
    return {
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      dialogOverflow: dlg ? dlg.scrollWidth > dlg.clientWidth + 1 : true,
      bodyOverflow: body ? body.scrollWidth > body.clientWidth + 1 : true,
      bodyHeight: body?.getBoundingClientRect().height || 0,
      minButtonHeight,
    };
  });
  assert.equal(mobileMetrics400.docOverflow, false, '390x400 document horizontal overflow');
  assert.equal(mobileMetrics400.dialogOverflow, false, '390x400 dialog horizontal overflow');
  assert.equal(mobileMetrics400.bodyOverflow, false, '390x400 body horizontal overflow');
  assert.ok(mobileMetrics400.bodyHeight > 120, `390x400 scrollable body too cramped: ${mobileMetrics400.bodyHeight}`);
  assert.ok(mobileMetrics400.minButtonHeight >= 44, `390x400 touch target too small: ${mobileMetrics400.minButtonHeight}`);

  await page.keyboard.press('Escape');
  await waitUntil(async () => (await page.getByTestId('runtime-assets-dialog').count()) === 0);
  assert.equal(await settingsDialog.isVisible(), true, '390x400 Escape must keep SettingsModal open');

  // 7. Switch to Chinese (zh) and verify bilingual UI renders cleanly + Enter opens editor
  await page.setViewportSize({ width: 1440, height: 900 });
  await settingsDialog.getByRole('button', { name: 'Chinese', exact: true }).click();
  await page.getByText('运行时资产（MCP 与 Skill）').first().waitFor();
  const zhOpenBtn = page.getByTestId('runtime-assets-open-agent-offline-history');
  await zhOpenBtn.focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  await dialog.getByText('零凭据策略').waitFor();
  await dialog.getByText('机器当前离线——仍可保存配置').waitFor();

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);

  console.log(
    'Runtime assets browser verification passed: gating, zero-secret rejection, MCP & Skill editor, offline save, HTTP 409 conflict preservation/recovery, stale/applied/error ack refreshes, Settings 2f9a775 coexistence, keyboard accessibility, zh/en i18n, and desktop 1440x900 + compact 1024x768 + mobile 390x844 & 390x400 layouts.',
  );
} finally {
  await browser.close();
  await server.stop();
}
