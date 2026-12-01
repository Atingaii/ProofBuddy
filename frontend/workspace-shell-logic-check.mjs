import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'pb-shell-logic-'));
const libRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'src/app/lib');

function transpileLib(fileNames) {
  for (const name of fileNames) {
    const source = readFileSync(path.join(libRoot, `${name}.ts`), 'utf8');
    let output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    output = output.replace(
      /from\s+['"]\.\/([A-Za-z0-9_-]+)['"]/g,
      (_, dep) => `from './${dep}.mjs'`,
    );
    writeFileSync(path.join(tempDir, `${name}.mjs`), output, 'utf8');
  }
}

try {
  transpileLib(['api', 'projectWork', 'workspaceShell', 'commandPalette']);
  const shell = await import(pathToFileURL(path.join(tempDir, 'workspaceShell.mjs')).href);
  const palette = await import(pathToFileURL(path.join(tempDir, 'commandPalette.mjs')).href);

  // 1. Canonical 5-destination registry
  assert.deepEqual(
    shell.PRIMARY_DESTINATIONS.map((d) => d.id),
    ['chat', 'orchestration', 'work', 'assistant', 'inbox'],
  );
  assert.deepEqual(
    shell.PRIMARY_DESTINATIONS.map((d) => d.path),
    ['/', '/orchestrate', '/work', '/workspace', '/inbox'],
  );

  // 2. Route resolution across every stable URL
  assert.equal(shell.resolveActiveSection('/'), 'chat');
  assert.equal(shell.resolveActiveSection('/?sid=sess-1'), 'chat');
  assert.equal(shell.resolveActiveSection('/orchestrate'), 'orchestration');
  assert.equal(shell.resolveActiveSection('/orchestrate/runs/run-1'), 'orchestration');
  assert.equal(shell.resolveActiveSection('/orchestrate/stats?run=run-1'), 'usage');
  assert.equal(shell.resolveActiveSection('/orchestrate/usage'), 'usage');
  assert.equal(shell.resolveActiveSection('/work'), 'work');
  assert.equal(shell.resolveActiveSection('/work/projects/p-1?task=t-1'), 'work');
  assert.equal(shell.resolveActiveSection('/workspace'), 'assistant');
  assert.equal(shell.resolveActiveSection('/inbox'), 'inbox');
  assert.equal(shell.resolveActiveSection('/admin/usage'), 'admin');
  assert.equal(shell.resolveActiveSection('/admin/usage/users/u-1'), 'admin');
  assert.equal(shell.resolveActiveSection('/share/sh-1'), null);
  assert.equal(shell.resolveActiveSection('/help'), null);
  assert.equal(shell.resolveActiveSection('/hlep'), null);
  assert.equal(shell.resolveActiveSection('/updates'), null);
  assert.equal(shell.resolveActiveSection('/blog/orchestration-design'), null);
  assert.equal(shell.resolveActiveSection('/conversation-snapshot'), null);

  // 3. Badge count formatting
  assert.equal(shell.formatInboxBadgeCount(null), '');
  assert.equal(shell.formatInboxBadgeCount(0), '');
  assert.equal(shell.formatInboxBadgeCount(-3), '');
  assert.equal(shell.formatInboxBadgeCount(7), '7');
  assert.equal(shell.formatInboxBadgeCount(99), '99');
  assert.equal(shell.formatInboxBadgeCount(142), '99+');

  // 4. Keyboard focus guards & shortcuts
  assert.equal(shell.isEditableEventTarget({ tagName: 'INPUT' }), true);
  assert.equal(shell.isEditableEventTarget({ tagName: 'textarea' }), true);
  assert.equal(shell.isEditableEventTarget({ tagName: 'SELECT' }), true);
  assert.equal(shell.isEditableEventTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(shell.isEditableEventTarget({ tagName: 'DIV', getAttribute: () => 'textbox' }), true);
  assert.equal(shell.isEditableEventTarget({ tagName: 'BUTTON' }), false);
  assert.equal(shell.isEditableEventTarget(null), false);

  assert.equal(shell.shouldOpenCommandPalette({ key: 'k', metaKey: true }), true);
  assert.equal(shell.shouldOpenCommandPalette({ key: 'K', ctrlKey: true }), true);
  assert.equal(shell.shouldOpenCommandPalette({ key: 'k', metaKey: true, altKey: true }), false);
  assert.equal(shell.shouldOpenCommandPalette({ key: 'k' }), false);
  assert.equal(shell.shouldOpenSettingsShortcut({ key: ',', metaKey: true }), true);
  assert.equal(shell.shouldOpenSettingsShortcut({ key: ',', ctrlKey: true }), true);
  assert.equal(shell.shouldOpenSettingsShortcut({ key: ',', ctrlKey: true, shiftKey: true }), false);

  // 5. Roving focus index math
  assert.equal(shell.nextRovingIndex(0, 'ArrowDown', 5), 1);
  assert.equal(shell.nextRovingIndex(4, 'ArrowDown', 5), 0);
  assert.equal(shell.nextRovingIndex(0, 'ArrowUp', 5), 4);
  assert.equal(shell.nextRovingIndex(2, 'Home', 5), 0);
  assert.equal(shell.nextRovingIndex(2, 'End', 5), 4);
  assert.equal(shell.nextRovingIndex(2, 'Enter', 5), null);

  // 6. Command Palette tab rotation
  assert.equal(palette.rotateCommandPaletteTab('all', 'next'), 'sessions');
  assert.equal(palette.rotateCommandPaletteTab('actions', 'next'), 'all');
  assert.equal(palette.rotateCommandPaletteTab('all', 'previous'), 'actions');

  // 7. Command Palette item building, admin gating, current-URL exclusion from Recent, active-over-archived ranking
  const snapshot = {
    agents: [
      { id: 'ag-1', name: 'Oracle ARM64', hostname: 'arm64-host', machineId: 'm-1', online: true, lastSeenAt: 1000, workingDirs: ['/srv/repo'] },
      { id: 'ag-2', name: 'OptiPlex x64', hostname: 'x64-host', machineId: 'm-2', online: false, lastSeenAt: 900, workingDirs: [] },
    ],
    sessions: [
      { id: 'sess-current', agentId: 'ag-1', userId: 'u-1', title: 'Active Lemma Session', createdAt: 100, updatedAt: 500 },
      { id: 'sess-other', agentId: 'ag-1', userId: 'u-1', title: 'Parser Refactor', runtime: 'antigravity', createdAt: 100, updatedAt: 400 },
    ],
    runs: [
      { id: 'run-live', agentId: 'ag-1', title: 'Safety Proof Run', mode: 'collaboration', prompt: 'verify', maxTurns: 3, status: 'running', createdAt: 100, updatedAt: 600 },
      { id: 'run-archived', agentId: 'ag-2', title: 'Safety Proof Old', mode: 'debate', prompt: 'old', maxTurns: 2, status: 'completed', archivedAt: 550, createdAt: 50, updatedAt: 650 },
    ],
    projects: [
      { id: 'proj-1', userId: 'u-1', agentId: 'ag-1', name: 'Kernel Verification', description: '', cwd: '/srv/repo/kernel', createdAt: 100, updatedAt: 550, archivedAt: 0 },
      { id: 'proj-archived', userId: 'u-1', agentId: 'ag-2', name: 'Kernel Legacy', description: '', cwd: '/srv/repo/legacy', createdAt: 90, updatedAt: 700, archivedAt: 700 },
    ],
  };

  const nonAdminItems = palette.buildCommandPaletteItems({
    snapshot,
    language: 'en',
    isAdmin: false,
    isDarkMode: true,
    currentUrl: '/?sid=sess-current',
  });
  assert.equal(nonAdminItems.some((item) => item.id === 'action:nav:admin'), false);

  const adminItems = palette.buildCommandPaletteItems({
    snapshot,
    language: 'en',
    isAdmin: true,
    isDarkMode: true,
    currentUrl: '/?sid=sess-current',
  });
  assert.equal(adminItems.some((item) => item.id === 'action:nav:admin'), true);

  const defaultSections = palette.buildCommandPaletteSections({
    items: adminItems,
    tab: 'all',
    query: '',
    currentUrl: '/?sid=sess-current',
    language: 'en',
  });
  const recentSection = defaultSections.find((s) => s.id === 'recent');
  assert.ok(recentSection, 'Recent section should be present when query is empty');
  assert.equal(
    recentSection.items.some((item) => item.id === 'session:sess-current'),
    false,
    'Currently open session must be excluded from Recent',
  );
  assert.equal(
    recentSection.items.some((item) => item.archived),
    false,
    'Archived records must not appear in Recent',
  );

  // Active runs sort strictly ahead of archived runs even when archived updatedAt is newer
  const runSearch = palette.buildCommandPaletteSections({
    items: adminItems,
    tab: 'runs',
    query: 'Safety Proof',
    currentUrl: '/',
    language: 'en',
  });
  assert.equal(runSearch.length, 1);
  assert.deepEqual(
    runSearch[0].items.map((item) => item.id),
    ['run:run-live', 'run:run-archived'],
  );

  // Unmatched query produces empty sections cleanly
  const emptySearch = palette.buildCommandPaletteSections({
    items: adminItems,
    tab: 'all',
    query: 'zzz-does-not-exist-999',
    currentUrl: '/',
    language: 'en',
  });
  assert.deepEqual(emptySearch, []);

  // Bilingual ZH labels work cleanly
  const zhItems = palette.buildCommandPaletteItems({
    snapshot,
    language: 'zh',
    isAdmin: false,
    isDarkMode: false,
    currentUrl: '/inbox',
  });
  assert.equal(zhItems.find((item) => item.id === 'action:theme')?.title, '切换到深色主题');

  console.log('Workspace shell and command palette logic checks passed.');
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
