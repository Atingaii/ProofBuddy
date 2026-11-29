import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const baseURL = process.env.ORCHESTRATION_REPLY_TEST_URL || 'http://127.0.0.1:37649';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname));

const browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'] });
const context = await browser.newContext({
  viewport: { width: 1440, height: 960 },
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));

const run = {
  id: 'reply-fixture', agentId: 'agent-fixture', title: 'Readable replies',
  prompt: 'Check the proof', status: 'running', mode: 'collaboration',
  workerPair: 'codex-codex', executionMode: 'dynamic', createdAt: 10, updatedAt: 10,
};
const agent = { id: run.agentId, name: 'Fixture', online: true, workingDirs: ['/tmp'], capabilities: {} };
const source = 'def example(value):\n    return value + r"\\n"\n';
const lead = '# 证据摘要\n[PLAN_UPDATE id="P1" status="completed" progress="100"] 已核对格式。\n\n';
const handoff = 'Msg: to=review; intent=review; need=审查交接细节';
const command = 'printf "%s\\n" ' + 'x'.repeat(650);
let seq = 0;
const event = (kind, content, extra = {}) => {
  seq++;
  return { id: 'event-' + seq, runId: run.id, seq, kind, content, createdAt: 15,
    turnId: 'round-1', cli: 'codex', role: 'candidate-a', ...extra };
};
const initial = [
  event('user.message', run.prompt, { turnId: undefined, cli: undefined, role: 'user' }),
  event('turn.start', '', { task: { workerSlot: 'codex-a', name: 'candidate-a', round: 1 } }),
  event('turn.delta', lead + '### [sample.py](/tmp/sample.py)\n\n```python\n' + source.slice(0, -1)),
];
let history = initial;
let socket;
await page.addInitScript(() => localStorage.setItem('codexBridge.language', 'zh'));
await page.route('**/api/**', async route => {
  assert.equal(route.request().method(), 'GET');
  const path = new URL(route.request().url()).pathname;
  let result = {};
  if (path === '/api/me') result = { user: { id: 'fixture-owner', username: 'reader', features: [] } };
  else if (path === '/api/agents') result = { agents: [agent] };
  else if (path === '/api/orchestrations') result = { runs: [run] };
  else if (path.endsWith('/events')) result = { events: history, hasMoreBefore: false };
  else if (path.endsWith(run.id)) result = { run };
  await route.fulfill({ json: result });
});
await page.routeWebSocket('**/ws/**', ws => {
  socket = ws;
  ws.onMessage(() => {});
});

try {
  const url = baseURL + '/orchestrate/runs/' + run.id;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '证据摘要' }).waitFor();
  assert.ok(socket, 'the active run must establish a WebSocket');
  const finish = [
    event('turn.delta', '\n'),
    event('turn.delta', '```\n\n## 验证结果\n\n已通过。\n\n' + handoff),
    event('command.end', '', { commandData: { command, output: '  first\n    second\n', exitCode: 0, status: 'completed' } }),
    event('turn.end', '已通过。', { status: 'success' }),
    event('verifier.verdict', 'Verifier (fixture: pass): Confirmed', {
      data: { verdict: { status: 'pass', reason: '独立复核确认正确。' } },
    }),
    event('run.conclusion', '', { turnId: undefined, runConclusion: {
      outcome: 'completed', summary: '最终结论正文。', verificationStatus: 'pass',
      buildOrAuditCommands: [command],
    } }),
    event('run.end', '', { turnId: undefined, status: 'completed' }),
  ];
  for (const next of finish) socket.send(JSON.stringify({ type: 'orchestration_event', payload: next }));

  async function verifyConversation() {
    await page.getByRole('heading', { name: '验证结果' }).waitFor();
    await page.getByText('独立复核确认正确。', { exact: true }).waitFor();
    const code = page.locator('.markdown-code-block').filter({ hasText: 'sample.py' }).first();
    await code.waitFor();
    assert.equal(await code.locator('code').textContent(), source);
    await code.locator('.hljs-keyword').first().waitFor({ state: 'attached' });
    await code.locator('[data-code-action="wrap"]').click();
    assert.equal(await code.locator('[data-code-action="wrap"]').getAttribute('aria-pressed'), 'true');
    await code.locator('[data-code-action="copy"]').click();
    await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), source);
    assert.equal(await page.getByText('[PLAN_UPDATE', { exact: false }).count(), 0);
    assert.equal(await page.getByText('审查交接细节', { exact: false }).count(), 0);

    const activity = page.locator('details').filter({ has: page.locator('summary').getByText('执行详情', { exact: true }) }).first();
    await activity.locator(':scope > summary').click();
    await page.getByText('审查交接细节', { exact: false }).waitFor();
    const commandRow = activity.locator('details > summary').filter({ hasText: 'printf' }).first();
    await commandRow.click();
    await activity.getByRole('button', { name: '复制命令', exact: true }).click();
    await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), command);
    await page.getByRole('button', { name: '跳转到最终结论' }).click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'orchestration-final-conclusion');

    const overflow = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      timeline: (element => element.scrollWidth - element.clientWidth)(document.querySelector('.phone-transcript')),
    }));
    assert.ok(overflow.page <= 1 && overflow.timeline <= 1, JSON.stringify(overflow));
  }

  await verifyConversation();
  history = [...initial, ...finish];
  run.status = 'completed';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await verifyConversation();
  assert.deepEqual(errors, []);
  console.log('Conversation passed live desktop and historical phone checks: formatting, details, copy, final jump and overflow.');
} finally {
  await browser.close();
}
