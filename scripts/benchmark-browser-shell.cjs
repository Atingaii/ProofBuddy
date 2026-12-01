const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, mkdirSync, readFileSync, rmSync } = require('node:fs');
const { createServer } = require('node:net');
const path = require('node:path');
const { chromium } = require('../frontend/node_modules/playwright');

const {
  PB_BASELINE_HUB: binary,
  PB_BASELINE_HUB_SHA256: expectedDigest,
  PB_BASELINE_VERSION: expectedVersion,
  PB_BASELINE_LANDMARKS: landmarkProfile = 'route-content',
  PB_CHROMIUM: executablePath,
} = process.env;
assert.ok(binary && path.isAbsolute(binary) && expectedVersion,
  'Set PB_BASELINE_HUB to an absolute path and PB_BASELINE_VERSION to its health version.');
assert.match(expectedDigest ?? '', /^[0-9a-f]{64}$/, 'Set PB_BASELINE_HUB_SHA256 to the binary digest.');
const landmarkProfiles = {
  'route-content': [
    ['/work', '[data-testid="work-workspace"]'],
    ['/inbox', '[data-testid="inbox-summary-strip"]'],
    ['/orchestrate', '.orchestration-workspace main'],
  ],
  'legacy-nav': [
    ['/work', '[data-testid="work-nav-inbox"]'],
    ['/inbox', '[data-testid="inbox-summary-strip"]'],
    ['/orchestrate', '[data-testid="orchestration-work-btn"]'],
  ],
};
assert.ok(Object.hasOwn(landmarkProfiles, landmarkProfile),
  'Set PB_BASELINE_LANDMARKS to route-content or legacy-nav.');
const journeys = landmarkProfiles[landmarkProfile];
const root = mkdtempSync('/tmp/proofbuddy-browser-baseline.');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const secret = () => randomBytes(24).toString('hex');
let hub;
let browser;

async function main() {
  const digest = createHash('sha256').update(readFileSync(binary)).digest('hex');
  assert.equal(digest, expectedDigest);
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const configs = path.join(root, 'configs');
  mkdirSync(configs, { mode: 0o700 });
  const password = secret();
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    CODEX_BRIDGE_CONFIG_DIR: configs,
    APP_ENV: 'dev',
    APP_HOST: '127.0.0.1',
    APP_PORT: String(port),
    HUB_DB_PATH: path.join(root, 'hub.db'),
    JWT_SECRET: secret(),
    HUB_COOKIE_SECURE: 'false',
    HUB_USERNAME: 'baseline-owner',
    HUB_PASSWORD: password,
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1',
  };
  assert.equal(spawnSync(binary, ['user'], { cwd: root, env }).status, 0);
  hub = spawn(binary, ['hub'], { cwd: root, env, stdio: 'ignore' });
  let health;
  for (let attempt = 0; attempt < 80; attempt++) {
    health = await fetch(base + '/health').then(response => response.json()).catch(() => undefined);
    if (health) break;
    assert.equal(hub.exitCode, null);
    await pause(100);
  }
  assert.equal(health?.status, 'ok');
  assert.equal(health?.version, expectedVersion);
  browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});
  console.log(JSON.stringify({
    version: health.version, binary: digest, chromium: browser.version(),
    ownerCount: 1, seededProjectCount: 0, seededRunCount: 0, concurrency: 1,
    viewport: [1440, 900], samplesPerRoute: 5,
    cache: 'fresh context for each route, reused test auth cookie',
    uncachedNetwork: 'loopback only', loadMetric: 'visible route landmark observed by Playwright',
    landmarkProfile, landmarks: Object.fromEntries(journeys),
  }));
  const loginContext = await browser.newContext();
  const login = await loginContext.request.post(base + '/api/login', {
    data: { username: env.HUB_USERNAME, password },
  });
  assert.equal(login.status(), 200);
  assert.equal((await loginContext.request.get(base + '/api/me')).status(), 200);
  const storageState = await loginContext.storageState();
  await loginContext.close();
  for (let round = 1; round <= 5; round++) {
    for (let offset = 0; offset < journeys.length; offset++) {
      const [route, selector] = journeys[(round - 1 + offset) % journeys.length];
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', storageState,
      });
      try {
        const page = await context.newPage();
        await page.route('**/*', request => request.request().url().startsWith(base + '/')
          ? request.continue()
          : request.abort());
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const start = performance.now();
        const response = await page.goto(base + route, { waitUntil: 'domcontentloaded' });
        assert.equal(response.status(), 200);
        await page.locator(selector).waitFor({ state: 'visible', timeout: 12000 });
        assert.equal(new URL(page.url()).pathname, route);
        const landmarkMs = performance.now() - start;
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.deepEqual(errors, []);
        const value = await page.evaluate(() => {
          const navigation = performance.getEntriesByType('navigation')[0];
          const assets = performance.getEntriesByType('resource')
            .filter(entry => new URL(entry.name).pathname.startsWith('/assets/'));
          const fcp = performance.getEntriesByName('first-contentful-paint')[0];
          return {
            fcpMs: fcp?.startTime ?? null,
            ttfbMs: navigation.responseStart,
            fetchedAssets: assets.length,
            embeddedTransferBytes: assets.reduce((size, entry) => size + entry.transferSize, 0),
          };
        });
        assert.ok(value.fetchedAssets > 0);
        console.log(JSON.stringify({ route, round, landmarkMs, errors: 0, ...value }));
      } finally {
        await context.close();
      }
    }
  }
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(async () => {
  try {
    if (browser) await browser.close();
  } finally {
    if (hub && hub.exitCode === null && hub.signalCode === null) {
      const done = once(hub, 'exit');
      const timeout = setTimeout(() => hub.kill('SIGKILL'), 3000);
      hub.kill('SIGTERM');
      await done;
      clearTimeout(timeout);
    }
    rmSync(root, { recursive: true, force: true });
  }
});
