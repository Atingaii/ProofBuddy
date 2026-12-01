import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('./src/app/App.tsx', import.meta.url), 'utf8');
const shell = readFileSync(new URL('./src/app/components/shell/WorkspaceShell.tsx', import.meta.url), 'utf8');
const palette = readFileSync(new URL('./src/app/lib/commandPalette.ts', import.meta.url), 'utf8');
const overview = readFileSync(new URL('./src/app/pages/AdminUsagePage.tsx', import.meta.url), 'utf8');
const detail = readFileSync(new URL('./src/app/pages/AdminUserUsagePage.tsx', import.meta.url), 'utf8');

assert.match(app, /const path = routeUrl\.split\(\/\[\?#\]\/, 1\)\[0\];/);
assert.match(app, /if \(!booting && user && path\.startsWith\('\/admin'\) && !user\.isAdmin\)\s*\{[\s\S]{0,160}?window\.history\.replaceState\(\{\}, '', '\/'\);/);
assert.match(app, /if \(path\.startsWith\('\/admin'\)\)\s*\{\s*if \(!user\.isAdmin\) return null;/);
assert.match(app, /\/admin\\\/usage\\\/users/);
assert.match(shell, /user\.isAdmin && \([\s\S]{0,450}?navigate\('\/admin\/usage'\)/);
assert.match(palette, /input\.isAdmin[\s\S]{0,300}?\/admin\/usage/);
assert.match(overview, /navigate\(`\/admin\/usage\/users\/\$\{encodeURIComponent\(item\.userId\)\}`\)/);
assert.match(detail, /\/api\/admin\/users\/\$\{encodeURIComponent\(userID\)\}\/usage/);
assert.match(detail, /\/api\/admin\/users\/\$\{encodeURIComponent\(userID\)\}\/conversations/);
assert.doesNotMatch(detail, /\/api\/sessions\/|\/api\/orchestrations\/\$\{/);
assert.doesNotMatch(detail, /remoteThreadId|runCwd|codexThreadId|claudeSessionId/i);
