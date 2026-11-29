import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const baseURL = process.env.ORCHESTRATION_SIDEBAR_TEST_URL || 'http://127.0.0.1:37659';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname));
const browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(12000);
const run = {
  id: 'sidebar-fixture',
  agentId: 'sidebar-agent',
  title: 'Sidebar fixture',
  prompt: 'Read this proof',
  mode: 'collaboration',
  workerPair: 'codex-codex',
  executionMode: 'dynamic',
  status: 'completed',
  createdAt: 1,
  updatedAt: 1,
};
const agent = { id: run.agentId, name: 'Fixture agent', online: true, workingDirs: ['/tmp'], capabilities: {} };
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

const workspace = page.locator('.orchestration-workspace');
const history = page.locator('#orchestration-history');
const configuration = page.locator('#orchestration-configuration');
const conversation = page.locator('.phone-transcript-column');
const historyDivider = page.getByRole('separator', { name: '调整运行历史宽度' });
const configurationDivider = page.getByRole('separator', { name: '调整运行配置宽度' });
const button = (name) => page.getByRole('button', { name, exact: true });

async function width(panel) {
  return Math.round((await panel.boundingBox()).width);
}

async function widthBecomes(divider, expected) {
  await page.waitForFunction(({ controls, expected }) => document.querySelector(`[role="separator"][aria-controls="${controls}"]`)?.getAttribute('aria-valuenow') === String(expected), {
    controls: await divider.getAttribute('aria-controls'),
    expected,
  });
}

async function drag(divider, delta) {
  const box = await divider.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta, y, { steps: 5 });
  await page.mouse.up();
}

async function verifyNarrowDesktop(viewportWidth) {
  await page.setViewportSize({ width: viewportWidth, height: 900 });
  await page.waitForFunction((expected) => {
    const root = document.querySelector('.orchestration-workspace');
    const center = root?.querySelector('.phone-transcript-column');
    return root?.clientWidth === expected && center?.clientWidth >= 320;
  }, viewportWidth);
  const widthBudget = await width(history) + await width(configuration) + await width(conversation);
  assert.ok(widthBudget <= viewportWidth);
  const configurationToggle = await button('收起运行配置').boundingBox();
  assert.ok(configurationToggle.x + configurationToggle.width <= viewportWidth);
  const scrollArea = await page.locator('.phone-transcript').boundingBox();
  assert.ok(scrollArea.height >= 500, 'narrow desktop transcript should fill the available height');
  const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(documentWidth <= viewportWidth + 1);
}

try {
  await page.addInitScript(() => localStorage.setItem('codexBridge.language', 'zh'));
  await page.route('**/api/**', async (route) => {
    assert.equal(route.request().method(), 'GET');
    const path = new URL(route.request().url()).pathname;
    let data = {};
    if (path === '/api/me') data = { user: { id: 'sidebar-reader', username: 'Reader', features: [] } };
    else if (path === '/api/agents') data = { agents: [agent] };
    else if (path === '/api/orchestrations') data = { runs: [run] };
    else if (path.endsWith('/events')) data = { events: [], hasMoreBefore: false };
    else if (path.endsWith(run.id)) data = { run };
    await route.fulfill({ json: data });
  });
  await page.routeWebSocket('**/ws/**', (socket) => socket.onMessage(() => {}));

  const route = '/orchestrate/runs/' + run.id;
  await page.goto(baseURL + route, { waitUntil: 'domcontentloaded' });
  await historyDivider.waitFor();
  await configurationDivider.waitFor();
  await page.getByText(run.title, { exact: true }).first().waitFor();
  const leftStart = await width(history);
  const rightStart = await width(configuration);
  const centerStart = await width(conversation);
  await drag(historyDivider, 52);
  await widthBecomes(historyDivider, leftStart + 52);
  assert.equal(await width(history), leftStart + 52);
  assert.equal(await width(configuration), rightStart);
  assert.equal(await width(conversation), centerStart - 52);

  await drag(configurationDivider, -48);
  await widthBecomes(configurationDivider, rightStart + 48);
  assert.equal(await width(history), leftStart + 52);
  assert.equal(await width(configuration), rightStart + 48);
  assert.equal(await width(conversation), centerStart - 100);

  await button('收起运行历史').click();
  await history.waitFor({ state: 'hidden' });
  assert.equal(await width(configuration), rightStart + 48);
  await button('收起运行配置').click();
  await configuration.waitFor({ state: 'hidden' });
  assert.equal(await width(conversation), 1440);
  assert.equal(new URL(page.url()).pathname, route);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await button('展开运行历史').waitFor();
  await button('展开运行配置').waitFor();
  assert.equal(await button('展开运行历史').getAttribute('aria-expanded'), 'false');
  assert.equal(await button('展开运行配置').getAttribute('aria-expanded'), 'false');
  await button('展开运行历史').click();
  await history.waitFor();
  assert.equal(await width(history), leftStart + 52);
  assert.equal(await configuration.isVisible(), false);
  await button('展开运行配置').click();
  await configuration.waitFor();
  assert.equal(await width(configuration), rightStart + 48);

  await historyDivider.press('Home');
  await widthBecomes(historyDivider, Number(await historyDivider.getAttribute('aria-valuemin')));
  await historyDivider.press('End');
  const leftMax = Number(await historyDivider.getAttribute('aria-valuemax'));
  await widthBecomes(historyDivider, leftMax);
  await historyDivider.press('ArrowLeft');
  await widthBecomes(historyDivider, leftMax - 12);
  await configurationDivider.press('ArrowLeft');
  await widthBecomes(configurationDivider, rightStart + 60);
  assert.equal(await width(history), leftMax - 12);

  await verifyNarrowDesktop(920);
  await verifyNarrowDesktop(768);
  await page.setViewportSize({ width: 1440, height: 960 });
  await widthBecomes(historyDivider, leftMax - 12);
  await widthBecomes(configurationDivider, rightStart + 60);

  await button('收起运行配置').click();
  await button('新运行').click();
  await configuration.waitFor();
  await button('收起运行配置').click();
  await button('收起运行历史').click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('.orchestration-workspace')?.getAttribute('data-desktop-layout') === 'false');
  assert.equal(await workspace.getByRole('separator', { name: /调整运行/ }).count(), 0);
  const phoneNav = page.locator('.phone-run-navigation');
  await phoneNav.getByRole('button', { name: '运行历史', exact: true }).click();
  const historyDrawer = page.getByRole('dialog', { name: '运行历史', exact: true });
  await historyDrawer.waitFor();
  await page.keyboard.press('Escape');
  await historyDrawer.waitFor({ state: 'hidden' });
  await phoneNav.getByRole('button', { name: '初始化任务', exact: true }).click();
  const configurationDrawer = page.getByRole('dialog', { name: '初始化任务', exact: true });
  await configurationDrawer.waitFor();
  await page.keyboard.press('Escape');
  await configurationDrawer.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.setViewportSize({ width: 1440, height: 960 });
  await button('展开运行历史').waitFor();
  await button('展开运行配置').waitFor();
  assert.equal(await history.isVisible(), false);
  assert.equal(await configuration.isVisible(), false);
  assert.deepEqual(errors, []);
  console.log('Desktop sidebar toggles, pointer and keyboard resizing, persistence, narrow bounds, and mobile drawers passed.');
} finally {
  await browser.close();
}
