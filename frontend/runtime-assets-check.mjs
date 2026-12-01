import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

async function loadTS(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}

const ra = await loadTS('./src/app/lib/runtimeAssets.ts');
const i18n = await loadTS('./src/app/lib/runtimeAssetsI18n.ts');

// 1. Strict gating: runtimeAssetSync: 1 OR confirmed historical config
const onlineCapable = { id: 'a1', online: true, capabilities: { runtimeAssetSync: 1 } };
const offlineCapable = { id: 'a2', online: false, capabilities: { runtimeAssetSync: 1 } };
const onlineLegacy = { id: 'a3', online: true, capabilities: { runner: 'codex-app-server' } };
const wrongVersion = { id: 'a4', online: true, capabilities: { runtimeAssetSync: 2 } };
const emptyState = ra.defaultRuntimeAssetState();
const rev1State = ra.normalizeRuntimeAssetState({
  revision: 1,
  digest: 'a'.repeat(64),
  assets: { mcpServers: [], skills: [] },
  appliedRevision: 0,
  status: 'pending',
});
const legacyNonEmptyState = ra.normalizeRuntimeAssetState({
  revision: 0,
  digest: '',
  assets: {
    mcpServers: [{ id: 'docs', url: 'https://docs.example.test/mcp' }],
    skills: [],
  },
  appliedRevision: 0,
  status: 'unconfigured',
});

assert.equal(ra.hasRuntimeAssetSyncCapability(onlineCapable), true);
assert.equal(ra.hasRuntimeAssetSyncCapability(offlineCapable), false);
assert.equal(ra.hasRuntimeAssetSyncCapability(onlineLegacy), false);
assert.equal(ra.hasRuntimeAssetSyncCapability(wrongVersion), false);
assert.equal(ra.hasRuntimeAssetSyncCapability(null), false);
assert.equal(ra.hasRuntimeAssetSyncCapability(undefined), false);

assert.equal(ra.hasHistoricalRuntimeAssets(emptyState), false);
assert.equal(ra.hasHistoricalRuntimeAssets(null), false);
assert.equal(ra.hasHistoricalRuntimeAssets(rev1State), true);
assert.equal(ra.hasHistoricalRuntimeAssets(legacyNonEmptyState), true);
assert.equal(
  ra.hasHistoricalRuntimeAssets({ ...emptyState, status: 'error', error: 'disk full' }),
  true,
);

assert.equal(ra.shouldRenderRuntimeAssetsSection(onlineCapable, emptyState), true);
assert.equal(ra.shouldRenderRuntimeAssetsSection(onlineLegacy, emptyState), false);
assert.equal(ra.shouldRenderRuntimeAssetsSection(onlineLegacy, null), false);
assert.equal(ra.shouldRenderRuntimeAssetsSection(offlineCapable, emptyState), false);
assert.equal(ra.shouldRenderRuntimeAssetsSection(offlineCapable, rev1State), true);
assert.equal(ra.shouldRenderRuntimeAssetsSection(onlineLegacy, rev1State), true);

assert.equal(ra.isRuntimeAssetsNotFoundError({ status: 404 }), true);
assert.equal(ra.isRuntimeAssetsNotFoundError({ status: 500 }), false);
assert.equal(ra.isRuntimeAssetsConflictError({ status: 409 }), true);
assert.equal(ra.isRuntimeAssetsConflictError({ code: 'RUNTIME_ASSETS_REVISION_CONFLICT' }), true);
assert.equal(ra.isRuntimeAssetsConflictError({ status: 400 }), false);

// 2. ID validation (format, reserved names, length, per-list uniqueness)
for (const validId of ['a', 'docs', 'my-mcp-01', `a${'b'.repeat(47)}`]) {
  assert.equal(ra.validateRuntimeAssetId(validId), null, `expected valid id: ${validId}`);
}
assert.equal(ra.validateRuntimeAssetId(''), 'id_required');
assert.equal(ra.validateRuntimeAssetId('proofbridge'), 'id_reserved');
assert.equal(ra.validateRuntimeAssetId('proofbuddy'), 'id_reserved');
for (const badId of ['Docs', '1docs', '-docs', 'my_docs', 'my docs', 'docs/sub', `a${'b'.repeat(48)}`]) {
  assert.equal(ra.validateRuntimeAssetId(badId), 'id_format', `expected invalid id: ${badId}`);
}

// 3. MCP URL validation (https or loopback http, no credentials/query/fragment/whitespace, <= 2048 bytes)
for (const validUrl of [
  'https://docs.example.test/mcp',
  'https://api.example.test:8443/v1/mcp',
  'http://localhost/mcp',
  'http://localhost:8787/mcp',
  'http://127.0.0.1:8080/mcp',
  'http://127.0.1.2:9000/mcp',
  'http://[::1]:8080/mcp',
  'http://[::1]/mcp',
]) {
  assert.equal(ra.validateRuntimeMCPUrl(validUrl), null, `expected valid URL: ${validUrl}`);
}

assert.equal(ra.validateRuntimeMCPUrl(''), 'url_required');
assert.equal(ra.validateRuntimeMCPUrl(' https://docs.example.test/mcp'), 'url_whitespace');
assert.equal(ra.validateRuntimeMCPUrl('https://docs.example.test/mcp '), 'url_whitespace');
assert.equal(ra.validateRuntimeMCPUrl('https://docs.example.test/my mcp'), 'url_whitespace');
assert.equal(ra.validateRuntimeMCPUrl('https://user:pass@docs.example.test/mcp'), 'url_credentials');
assert.equal(ra.validateRuntimeMCPUrl('https://@docs.example.test/mcp'), 'url_credentials');
assert.equal(ra.validateRuntimeMCPUrl('https://docs.example.test/mcp?token=1'), 'url_query_or_fragment');
assert.equal(ra.validateRuntimeMCPUrl('https://docs.example.test/mcp#top'), 'url_query_or_fragment');
assert.equal(ra.validateRuntimeMCPUrl('http://docs.example.test/mcp'), 'url_scheme');
assert.equal(ra.validateRuntimeMCPUrl('http://0.0.0.0:8080/mcp'), 'url_scheme');
assert.equal(ra.validateRuntimeMCPUrl('http://127.1:8080/mcp'), 'url_scheme');
assert.equal(ra.validateRuntimeMCPUrl('ftp://docs.example.test/mcp'), 'url_scheme');
assert.equal(ra.validateRuntimeMCPUrl('not-a-url'), 'url_invalid');
assert.equal(
  ra.validateRuntimeMCPUrl(`https://docs.example.test/${'a'.repeat(2040)}`),
  'url_too_long',
);

// 4. Zero-secret policy on bearerEnv
assert.equal(ra.validateRuntimeBearerEnv(''), null);
assert.equal(ra.validateRuntimeBearerEnv(undefined), null);
assert.equal(ra.validateRuntimeBearerEnv('PROOFBUDDY_MCP_DOCS'), null);
assert.equal(ra.validateRuntimeBearerEnv(`PROOFBUDDY_MCP_${'A'.repeat(48)}`), null);

for (const secretLike of [
  'Bearer sk-live-123',
  'bearer mytoken',
  'sk-proj-1234567890',
  'ghp_abcdef123456',
  'pb_mcp_secret',
  'eyJhbGciOiJIUzI1NiJ9.payload.sig',
  'PROOFBUDDY_MCP_DOCS=supersecret',
  'my-raw-token',
  'PROOFBUDDY_MCP_DOCS ',
  '  ',
]) {
  assert.equal(
    ra.validateRuntimeBearerEnv(secretLike),
    'bearer_env_secret_like',
    `expected secret-like rejection for: ${secretLike}`,
  );
}
assert.equal(ra.validateRuntimeBearerEnv('OPENAI_API_KEY'), 'bearer_env_prefix');
assert.equal(ra.validateRuntimeBearerEnv('HOME'), 'bearer_env_prefix');
assert.equal(ra.validateRuntimeBearerEnv('PROOFBUDDY_MCP_'), 'bearer_env_format');
assert.equal(ra.validateRuntimeBearerEnv('PROOFBUDDY_MCP_docs'), 'bearer_env_format');
assert.equal(
  ra.validateRuntimeBearerEnv(`PROOFBUDDY_MCP_${'A'.repeat(49)}`),
  'bearer_env_format',
);

// Source-level Zero-Secret check: RuntimeAssetsSection must NEVER render type="password"
const componentSource = readFileSync(
  new URL('./src/app/components/RuntimeAssetsSection.tsx', import.meta.url),
  'utf8',
);
assert.equal(
  /type\s*=\s*["'{]\s*['"]?password/i.test(componentSource),
  false,
  'RuntimeAssetsSection must never render a password input',
);

// 5. Skill front matter parsing & byte limits (32 KiB per skill, 256 KiB total)
const validSkillMd =
  '---\nname: Standards\ndescription: Review   agreed\tstandards\n---\nUse the team style guide.';
const parsedLF = ra.parseSkillFrontMatter(validSkillMd);
assert.equal(parsedLF.ok, true);
assert.equal(parsedLF.name, 'Standards');
assert.equal(parsedLF.description, 'Review agreed standards');

const validCRLF =
  '---\r\nname: "Team: Guide"\r\ndescription: \'Use team\'\'s rules\'\r\nversion: 1\r\n---\r\nBody content here.';
const parsedCRLF = ra.parseSkillFrontMatter(validCRLF);
assert.equal(parsedCRLF.ok, true);
assert.equal(parsedCRLF.name, 'Team: Guide');
assert.equal(parsedCRLF.description, "Use team's rules");

const foldedBlock =
  '---\nname: Proof Guide\ndescription: >\n  Verify proof steps\n  before finishing.\n---\nCheck every lemma.';
const parsedFolded = ra.parseSkillFrontMatter(foldedBlock);
assert.equal(parsedFolded.ok, true);
assert.equal(parsedFolded.description, 'Verify proof steps before finishing.');

assert.equal(ra.validateRuntimeSkillMarkdown('').error, 'skill_empty');
assert.equal(ra.validateRuntimeSkillMarkdown('   \n\t ').error, 'skill_empty');
assert.equal(ra.validateRuntimeSkillMarkdown(`${validSkillMd}\0`).error, 'skill_nul_byte');
assert.equal(
  ra.validateRuntimeSkillMarkdown('# No front matter\nBody').error,
  'skill_frontmatter_missing',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\nname: A\ndescription: B\n---').error,
  'skill_frontmatter_missing',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\nname: A\ndescription: B\n---\n   \n').error,
  'skill_body_empty',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\ndescription: B\n---\nBody').error,
  'skill_name_missing',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\nname: A\n---\nBody').error,
  'skill_description_missing',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\nname: null\ndescription: B\n---\nBody').error,
  'skill_name_missing',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\nname: [a, b]\ndescription: B\n---\nBody').error,
  'skill_frontmatter_invalid',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\nnot valid yaml line\nname: A\ndescription: B\n---\nBody').error,
  'skill_frontmatter_invalid',
);
assert.equal(
  ra.validateRuntimeSkillMarkdown('---\nname:NoSpace\ndescription: B\n---\nBody').error,
  'skill_frontmatter_invalid',
);

// Exact 32 KiB UTF-8 byte boundary (including multi-byte UTF-8 characters)
const skillPrefix = '---\nname: Big\ndescription: Boundary check\n---\n';
const prefixBytes = ra.utf8ByteLength(skillPrefix);
const exact32KiB = skillPrefix + 'a'.repeat(32768 - prefixBytes);
assert.equal(ra.utf8ByteLength(exact32KiB), 32768);
assert.equal(ra.validateRuntimeSkillMarkdown(exact32KiB).error, null);
const over32KiB = exact32KiB + 'a';
assert.equal(ra.validateRuntimeSkillMarkdown(over32KiB).error, 'skill_too_large');
// Multi-byte UTF-8 ("中" = 3 bytes) crosses 32768 bytes even when string.length < 32768
const multibyteOver = skillPrefix + '中'.repeat(Math.ceil((32768 - prefixBytes + 1) / 3));
assert.ok(multibyteOver.length < 32768);
assert.equal(ra.validateRuntimeSkillMarkdown(multibyteOver).error, 'skill_too_large');

// 256 KiB total bundle boundary (8 * 32768 = 262144 OK; 8 * 32768 + small skill fails)
const eightFullSkills = Array.from({ length: 8 }, (_, idx) => ({
  id: `skill-${idx}`,
  markdown: exact32KiB,
}));
const bundleAtLimit = ra.validateRuntimeAssets({ mcpServers: [], skills: eightFullSkills });
assert.equal(bundleAtLimit.valid, true);
assert.equal(bundleAtLimit.totalSkillBytes, 262144);

const bundleOverLimit = ra.validateRuntimeAssets({
  mcpServers: [],
  skills: [...eightFullSkills, { id: 'skill-extra', markdown: validSkillMd }],
});
assert.equal(bundleOverLimit.valid, false);
assert.ok(bundleOverLimit.listErrors.includes('skills_bundle_too_large'));

// Max 24 MCP servers and max 24 skills + per-list uniqueness
const twentyFiveMcp = Array.from({ length: 25 }, (_, idx) => ({
  id: `mcp-${idx}`,
  url: `https://mcp-${idx}.example.test/mcp`,
}));
const overMcp = ra.validateRuntimeAssets({ mcpServers: twentyFiveMcp, skills: [] });
assert.equal(overMcp.valid, false);
assert.ok(overMcp.listErrors.includes('mcp_limit_exceeded'));

const twentyFiveSkills = Array.from({ length: 25 }, (_, idx) => ({
  id: `sk-${idx}`,
  markdown: validSkillMd,
}));
const overSkills = ra.validateRuntimeAssets({ mcpServers: [], skills: twentyFiveSkills });
assert.equal(overSkills.valid, false);
assert.ok(overSkills.listErrors.includes('skill_limit_exceeded'));

// Duplicate ID within same list fails, same ID across MCP & Skill is allowed
const dupCheck = ra.validateRuntimeAssets({
  mcpServers: [
    { id: 'shared', url: 'https://a.example.test/mcp' },
    { id: 'shared', url: 'https://b.example.test/mcp' },
  ],
  skills: [{ id: 'shared', markdown: validSkillMd }],
});
assert.equal(dupCheck.valid, false);
assert.equal(dupCheck.mcpErrors[0].id, 'id_duplicate');
assert.equal(dupCheck.mcpErrors[1].id, 'id_duplicate');
assert.equal(dupCheck.skillErrors[0].id, undefined);

const crossListSameId = ra.validateRuntimeAssets({
  mcpServers: [{ id: 'docs', url: 'https://docs.example.test/mcp' }],
  skills: [{ id: 'docs', markdown: validSkillMd }],
});
assert.equal(crossListSameId.valid, true);

// 6. Strict PUT payload builder (DisallowUnknownFields compliance + omit empty bearerEnv)
const putPayload = ra.buildPutRuntimeAssetsBody(3, {
  mcpServers: [
    { id: 'docs', url: 'https://docs.example.test/mcp', bearerEnv: '', extra: 'strip-me' },
    { id: 'auth', url: 'http://127.0.0.1:9000/mcp', bearerEnv: 'PROOFBUDDY_MCP_AUTH', ignored: 123 },
  ],
  skills: [{ id: 'standards', markdown: validSkillMd, localOnly: true }],
});
assert.deepEqual(Object.keys(putPayload).sort(), ['assets', 'baseRevision']);
assert.deepEqual(Object.keys(putPayload.assets).sort(), ['mcpServers', 'skills']);
assert.equal(putPayload.baseRevision, 3);
assert.deepEqual(putPayload.assets.mcpServers[0], {
  id: 'docs',
  url: 'https://docs.example.test/mcp',
});
assert.equal('bearerEnv' in putPayload.assets.mcpServers[0], false);
assert.deepEqual(putPayload.assets.mcpServers[1], {
  id: 'auth',
  url: 'http://127.0.0.1:9000/mcp',
  bearerEnv: 'PROOFBUDDY_MCP_AUTH',
});
assert.deepEqual(putPayload.assets.skills[0], {
  id: 'standards',
  markdown: validSkillMd,
});

// 7. Dirty-preserving refresh & HTTP 409 conflict resolution helpers
const rev1Server = ra.normalizeRuntimeAssetState({
  revision: 1,
  digest: '1'.repeat(64),
  appliedRevision: 0,
  status: 'pending',
  assets: {
    mcpServers: [{ id: 'docs', url: 'https://docs.example.test/mcp' }],
    skills: [],
  },
});
const rev1Applied = ra.normalizeRuntimeAssetState({
  ...rev1Server,
  appliedRevision: 1,
  status: 'applied',
});
const rev2Server = ra.normalizeRuntimeAssetState({
  revision: 2,
  digest: '2'.repeat(64),
  appliedRevision: 2,
  status: 'applied',
  assets: {
    mcpServers: [{ id: 'remote', url: 'https://remote.example.test/mcp' }],
    skills: [],
  },
});

// Clean refresh updates state & draft cleanly
const cleanRefresh = ra.applyServerRefreshToEditor(
  {
    serverState: rev1Server,
    draft: ra.cloneRuntimeAssetsManifest(rev1Server.assets),
    baseRevision: 1,
    conflictServerState: null,
  },
  rev1Applied,
);
assert.equal(cleanRefresh.preservedDraft, false);
assert.equal(cleanRefresh.next.serverState.status, 'applied');
assert.equal(cleanRefresh.next.serverState.appliedRevision, 1);

// Dirty refresh preserves unsaved user draft intact
const unsavedDraft = {
  mcpServers: [{ id: 'docs', url: 'https://docs.example.test/v2/mcp', bearerEnv: 'PROOFBUDDY_MCP_DOCS' }],
  skills: [{ id: 'standards', markdown: validSkillMd }],
};
const dirtyRefreshSameRev = ra.applyServerRefreshToEditor(
  {
    serverState: rev1Server,
    draft: unsavedDraft,
    baseRevision: 1,
    conflictServerState: null,
  },
  rev1Applied,
);
assert.equal(dirtyRefreshSameRev.preservedDraft, true);
assert.deepEqual(dirtyRefreshSameRev.next.draft, unsavedDraft);
assert.equal(dirtyRefreshSameRev.next.serverState.appliedRevision, 1);
assert.equal(dirtyRefreshSameRev.next.conflictServerState, null);

// Dirty refresh when server moved ahead surfaces conflictServerState WITHOUT wiping draft
const dirtyRefreshDrifted = ra.applyServerRefreshToEditor(
  {
    serverState: rev1Server,
    draft: unsavedDraft,
    baseRevision: 1,
    conflictServerState: null,
  },
  rev2Server,
);
assert.equal(dirtyRefreshDrifted.preservedDraft, true);
assert.deepEqual(dirtyRefreshDrifted.next.draft, unsavedDraft);
assert.equal(dirtyRefreshDrifted.next.baseRevision, 1);
assert.equal(dirtyRefreshDrifted.next.conflictServerState?.revision, 2);

// Conflict action 1: update base to rev 2 & keep user's draft
const kept = ra.applyConflictResolutionKeepDraft(dirtyRefreshDrifted.next, rev2Server);
assert.equal(kept.baseRevision, 2);
assert.equal(kept.conflictServerState, null);
assert.deepEqual(kept.draft, unsavedDraft);

// Conflict action 2: reload server rev 2 (discard draft)
const reloaded = ra.applyConflictResolutionReloadServer(rev2Server);
assert.equal(reloaded.baseRevision, 2);
assert.equal(reloaded.conflictServerState, null);
assert.deepEqual(reloaded.draft, rev2Server.assets);

// 8. Bilingual en/zh i18n key parity
const enKeys = Object.keys(i18n.runtimeAssetsText.en).sort();
const zhKeys = Object.keys(i18n.runtimeAssetsText.zh).sort();
assert.deepEqual(enKeys, zhKeys, 'runtimeAssetsText en and zh must have identical keys');
assert.equal(
  i18n.formatRuntimeAssetTemplate(i18n.runtimeAssetsText.en.conflictKeepDraft, { revision: 4 }),
  'Update base to rev 4 & keep my draft',
);

console.log(
  'Runtime assets unit checks passed: gating, protocol 1:1 validators, zero-secret policy, skill front matter & byte limits, strict PUT payload, conflict/dirty state, and en/zh i18n parity.',
);
