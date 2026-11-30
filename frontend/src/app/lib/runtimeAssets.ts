import type { Agent } from './types';

export const RUNTIME_ASSET_SYNC_VERSION = 1;
export const MAX_RUNTIME_MCP_SERVERS = 24;
export const MAX_RUNTIME_SKILLS = 24;
export const MAX_RUNTIME_MCP_URL_BYTES = 2048;
export const MAX_RUNTIME_SKILL_BYTES = 32 * 1024;
export const MAX_RUNTIME_SKILLS_TOTAL_BYTES = 256 * 1024;

export const RESERVED_RUNTIME_ASSET_IDS = new Set(['proofbridge', 'proofbuddy']);
export const RUNTIME_ASSET_ID_PATTERN = /^[a-z][a-z0-9-]{0,47}$/;
export const RUNTIME_ASSET_BEARER_ENV_PATTERN = /^PROOFBUDDY_MCP_[A-Z0-9_]{1,48}$/;

export const DEFAULT_SKILL_MARKDOWN_TEMPLATE = `---
name: Team Standards
description: Describe when the runtime should load this skill
---

Add clear instructions for this machine's runtime.
`;

export type RuntimeAssetStatus = 'unconfigured' | 'pending' | 'applied' | 'error';

export type RuntimeMCPServer = {
  id: string;
  url: string;
  bearerEnv?: string;
};

export type RuntimeSkill = {
  id: string;
  markdown: string;
};

export type RuntimeAssetsManifest = {
  mcpServers: RuntimeMCPServer[];
  skills: RuntimeSkill[];
};

export type RuntimeAssetState = {
  revision: number;
  digest: string;
  assets: RuntimeAssetsManifest;
  appliedRevision: number;
  status: RuntimeAssetStatus;
  error?: string;
  updatedAt?: number;
};

export type PutRuntimeAssetsBody = {
  baseRevision: number;
  assets: RuntimeAssetsManifest;
};

export type RuntimeAssetIdErrorCode =
  | 'id_required'
  | 'id_reserved'
  | 'id_format'
  | 'id_duplicate';

export type RuntimeMCPUrlErrorCode =
  | 'url_required'
  | 'url_whitespace'
  | 'url_too_long'
  | 'url_credentials'
  | 'url_query_or_fragment'
  | 'url_invalid'
  | 'url_scheme';

export type RuntimeBearerEnvErrorCode =
  | 'bearer_env_secret_like'
  | 'bearer_env_prefix'
  | 'bearer_env_format';

export type RuntimeSkillMarkdownErrorCode =
  | 'skill_empty'
  | 'skill_nul_byte'
  | 'skill_too_large'
  | 'skill_frontmatter_missing'
  | 'skill_frontmatter_invalid'
  | 'skill_name_missing'
  | 'skill_description_missing'
  | 'skill_body_empty';

export type RuntimeAssetListErrorCode =
  | 'mcp_limit_exceeded'
  | 'skill_limit_exceeded'
  | 'skills_bundle_too_large';

export type SkillFrontMatterResult =
  | { ok: true; name: string; description: string; body: string }
  | {
      ok: false;
      code:
        | 'skill_frontmatter_missing'
        | 'skill_frontmatter_invalid'
        | 'skill_name_missing'
        | 'skill_description_missing'
        | 'skill_body_empty';
    };

export type RuntimeMCPServerValidation = {
  id?: RuntimeAssetIdErrorCode;
  url?: RuntimeMCPUrlErrorCode;
  bearerEnv?: RuntimeBearerEnvErrorCode;
};

export type RuntimeSkillValidation = {
  id?: RuntimeAssetIdErrorCode;
  markdown?: RuntimeSkillMarkdownErrorCode;
  bytes: number;
  frontMatter: SkillFrontMatterResult | null;
};

export type RuntimeAssetsValidationResult = {
  valid: boolean;
  issueCount: number;
  listErrors: RuntimeAssetListErrorCode[];
  mcpErrors: RuntimeMCPServerValidation[];
  skillErrors: RuntimeSkillValidation[];
  totalSkillBytes: number;
};

export type RuntimeAssetsEditorSyncState = {
  serverState: RuntimeAssetState;
  draft: RuntimeAssetsManifest;
  baseRevision: number;
  conflictServerState: RuntimeAssetState | null;
};

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

export function emptyRuntimeAssetsManifest(): RuntimeAssetsManifest {
  return { mcpServers: [], skills: [] };
}

export function defaultRuntimeAssetState(): RuntimeAssetState {
  return {
    revision: 0,
    digest: '',
    assets: emptyRuntimeAssetsManifest(),
    appliedRevision: 0,
    status: 'unconfigured',
  };
}

export function cloneRuntimeAssetsManifest(assets: RuntimeAssetsManifest): RuntimeAssetsManifest {
  return {
    mcpServers: (assets.mcpServers || []).map((server) => ({
      id: server.id,
      url: server.url,
      ...(server.bearerEnv ? { bearerEnv: server.bearerEnv } : {}),
    })),
    skills: (assets.skills || []).map((skill) => ({
      id: skill.id,
      markdown: skill.markdown,
    })),
  };
}

export function normalizeRuntimeAssetStatus(raw: unknown): RuntimeAssetStatus {
  if (raw === 'pending' || raw === 'applied' || raw === 'error' || raw === 'unconfigured') {
    return raw;
  }
  return 'unconfigured';
}

export function normalizeRuntimeAssetState(raw: unknown): RuntimeAssetState {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawAssets =
    input.assets && typeof input.assets === 'object'
      ? (input.assets as Record<string, unknown>)
      : {};
  const rawMCP = Array.isArray(rawAssets.mcpServers) ? rawAssets.mcpServers : [];
  const rawSkills = Array.isArray(rawAssets.skills) ? rawAssets.skills : [];

  const mcpServers: RuntimeMCPServer[] = rawMCP
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const bearerEnv = typeof item.bearerEnv === 'string' && item.bearerEnv ? item.bearerEnv : undefined;
      return {
        id: typeof item.id === 'string' ? item.id : '',
        url: typeof item.url === 'string' ? item.url : '',
        ...(bearerEnv ? { bearerEnv } : {}),
      };
    });

  const skills: RuntimeSkill[] = rawSkills
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      markdown: typeof item.markdown === 'string' ? item.markdown : '',
    }));

  const revision =
    typeof input.revision === 'number' && Number.isFinite(input.revision) && input.revision >= 0
      ? Math.trunc(input.revision)
      : 0;
  const appliedRevision =
    typeof input.appliedRevision === 'number' &&
    Number.isFinite(input.appliedRevision) &&
    input.appliedRevision >= 0
      ? Math.trunc(input.appliedRevision)
      : 0;
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) && input.updatedAt > 0
      ? Math.trunc(input.updatedAt)
      : undefined;
  const error = typeof input.error === 'string' && input.error ? input.error : undefined;

  return {
    revision,
    digest: typeof input.digest === 'string' ? input.digest : '',
    assets: { mcpServers, skills },
    appliedRevision,
    status: normalizeRuntimeAssetStatus(input.status),
    ...(error ? { error } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function hasRuntimeAssetSyncCapability(
  agent: Pick<Agent, 'online' | 'capabilities'> | null | undefined,
): boolean {
  return agent?.online === true && agent.capabilities?.runtimeAssetSync === RUNTIME_ASSET_SYNC_VERSION;
}

export function hasHistoricalRuntimeAssets(
  state: RuntimeAssetState | null | undefined,
): boolean {
  if (!state) return false;
  return (
    state.revision > 0 ||
    state.status !== 'unconfigured' ||
    state.assets.mcpServers.length > 0 ||
    state.assets.skills.length > 0
  );
}

export function shouldRenderRuntimeAssetsSection(
  agent: Pick<Agent, 'online' | 'capabilities'> | null | undefined,
  probedState: RuntimeAssetState | null | undefined,
): boolean {
  if (hasRuntimeAssetSyncCapability(agent)) return true;
  return hasHistoricalRuntimeAssets(probedState);
}

export function areRuntimeAssetsEqual(
  left: RuntimeAssetsManifest,
  right: RuntimeAssetsManifest,
): boolean {
  if (left.mcpServers.length !== right.mcpServers.length) return false;
  if (left.skills.length !== right.skills.length) return false;
  for (let i = 0; i < left.mcpServers.length; i += 1) {
    const a = left.mcpServers[i];
    const b = right.mcpServers[i];
    if (a.id !== b.id || a.url !== b.url || (a.bearerEnv || '') !== (b.bearerEnv || '')) {
      return false;
    }
  }
  for (let i = 0; i < left.skills.length; i += 1) {
    const a = left.skills[i];
    const b = right.skills[i];
    if (a.id !== b.id || a.markdown !== b.markdown) {
      return false;
    }
  }
  return true;
}

export function validateRuntimeAssetId(id: string): RuntimeAssetIdErrorCode | null {
  if (id === '') return 'id_required';
  if (RESERVED_RUNTIME_ASSET_IDS.has(id)) return 'id_reserved';
  if (!RUNTIME_ASSET_ID_PATTERN.test(id)) return 'id_format';
  return null;
}

const IPV4_LOOPBACK_PATTERN =
  /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function extractRawAuthority(raw: string): string | null {
  const schemeEnd = raw.indexOf('://');
  if (schemeEnd <= 0) return null;
  const rest = raw.slice(schemeEnd + 3);
  const slash = rest.search(/[/?#]/);
  return slash === -1 ? rest : rest.slice(0, slash);
}

function extractRawHostWithoutPort(authority: string): string {
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    return close > 0 ? authority.slice(1, close) : '';
  }
  const colon = authority.lastIndexOf(':');
  return colon >= 0 ? authority.slice(0, colon) : authority;
}

function isIPv6Loopback(host: string): boolean {
  const cleaned = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (cleaned === '::1') return true;
  const parts = cleaned.split(':');
  if (parts.length !== 8) return false;
  for (let i = 0; i < 7; i += 1) {
    if (!/^0{1,4}$/.test(parts[i])) return false;
  }
  return /^0{0,3}1$/.test(parts[7]);
}

export function validateRuntimeMCPUrl(raw: string): RuntimeMCPUrlErrorCode | null {
  if (raw === '') return 'url_required';
  if (raw.trim() !== raw) return 'url_whitespace';
  if (utf8ByteLength(raw) > MAX_RUNTIME_MCP_URL_BYTES) return 'url_too_long';
  if (/\s/.test(raw)) return 'url_whitespace';
  if (raw.includes('?') || raw.includes('#')) return 'url_query_or_fragment';

  const authority = extractRawAuthority(raw);
  if (authority === null) return 'url_invalid';
  if (authority.includes('@')) return 'url_credentials';

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return 'url_invalid';
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return 'url_credentials';
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return 'url_query_or_fragment';
  }
  if (!parsed.hostname) {
    return 'url_invalid';
  }

  if (parsed.protocol === 'https:') {
    return null;
  }

  if (parsed.protocol === 'http:') {
    const rawHost = extractRawHostWithoutPort(authority);
    if (
      rawHost === 'localhost' ||
      IPV4_LOOPBACK_PATTERN.test(rawHost) ||
      isIPv6Loopback(rawHost)
    ) {
      return null;
    }
    return 'url_scheme';
  }

  return 'url_scheme';
}

const SECRET_PREFIX_PATTERN =
  /^(?:bearer\b|token\b|basic\b|sk-|pk_|ghp_|gho_|ghu_|ghs_|github_pat_|glpat-|xox[baprs]-|pb_mcp_|eyJ|AIza|AKIA)/i;

export function looksLikeSecretInput(value: string): boolean {
  if (!value) return false;
  if (/\s/.test(value)) return true;
  if (SECRET_PREFIX_PATTERN.test(value)) return true;
  if (/[=:/+.-]/.test(value)) return true;
  return false;
}

export function validateRuntimeBearerEnv(value: string | undefined): RuntimeBearerEnvErrorCode | null {
  if (!value) return null;
  if (RUNTIME_ASSET_BEARER_ENV_PATTERN.test(value)) return null;
  if (looksLikeSecretInput(value)) return 'bearer_env_secret_like';
  if (!value.startsWith('PROOFBUDDY_MCP_')) return 'bearer_env_prefix';
  return 'bearer_env_format';
}

function unescapeDoubleQuotedYaml(raw: string): string | null {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= raw.length) return null;
    const next = raw[i + 1];
    i += 1;
    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case '"':
        out += '"';
        break;
      case '\\':
        out += '\\';
        break;
      case '/':
        out += '/';
        break;
      default:
        out += next;
        break;
    }
  }
  return out;
}

function stripInlineYamlComment(value: string): string {
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '#' && (i === 0 || value[i - 1] === ' ' || value[i - 1] === '\t')) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value.trimEnd();
}

function parseYamlScalarInline(rawValue: string): { ok: true; value: string } | { ok: false } {
  const trimmed = rawValue.trim();
  if (!trimmed) return { ok: true, value: '' };

  if (trimmed.startsWith('"')) {
    let end = -1;
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        end = i;
        break;
      }
    }
    if (end === -1) return { ok: false };
    const trailing = trimmed.slice(end + 1).trim();
    if (trailing && !trailing.startsWith('#')) return { ok: false };
    const decoded = unescapeDoubleQuotedYaml(trimmed.slice(1, end));
    if (decoded === null) return { ok: false };
    return { ok: true, value: decoded };
  }

  if (trimmed.startsWith("'")) {
    let out = '';
    let end = -1;
    for (let i = 1; i < trimmed.length; i += 1) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          out += "'";
          i += 1;
          continue;
        }
        end = i;
        break;
      }
      out += trimmed[i];
    }
    if (end === -1) return { ok: false };
    const trailing = trimmed.slice(end + 1).trim();
    if (trailing && !trailing.startsWith('#')) return { ok: false };
    return { ok: true, value: out };
  }

  // Flow sequences/mappings cannot unmarshal into Go string fields.
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    return { ok: false };
  }

  const plain = stripInlineYamlComment(trimmed);
  if (plain === 'null' || plain === '~' || plain === 'NULL' || plain === 'Null') {
    return { ok: true, value: '' };
  }
  return { ok: true, value: plain };
}

export function parseSkillFrontMatter(markdown: string): SkillFrontMatterResult {
  const text = markdown.replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) {
    return { ok: false, code: 'skill_frontmatter_missing' };
  }
  const front = text.slice(4);
  const closeIdx = front.indexOf('\n---\n');
  if (closeIdx < 0) {
    return { ok: false, code: 'skill_frontmatter_missing' };
  }
  const header = front.slice(0, closeIdx);
  const body = front.slice(closeIdx + 5);
  if (body.trim() === '') {
    return { ok: false, code: 'skill_body_empty' };
  }

  const lines = header.split('\n');
  const fields: Record<string, string> = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }

    // Tabs at top-level indentation are invalid YAML.
    if (line.startsWith('\t')) {
      return { ok: false, code: 'skill_frontmatter_invalid' };
    }

    // Unexpected top-level indentation without a preceding key.
    if (line.startsWith(' ')) {
      return { ok: false, code: 'skill_frontmatter_invalid' };
    }

    const match = /^([A-Za-z0-9_.-]+)\s*:(?:([ \t]+.*)|)$/.exec(line);
    if (!match) {
      return { ok: false, code: 'skill_frontmatter_invalid' };
    }

    const key = match[1];
    const rest = match[2] ?? '';
    const trimmedRest = rest.trim();
    const isTarget = key === 'name' || key === 'description';

    // Handle block scalar headers (|, |-, |+, >, >-, >+).
    if (/^[|>][+-]?(?:\s+#.*)?$/.test(trimmedRest)) {
      const style = trimmedRest[0];
      const blockLines: string[] = [];
      let indent = -1;
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (nextLine.trim() === '') {
          blockLines.push('');
          i += 1;
          continue;
        }
        const spaces = /^ +/.exec(nextLine)?.[0].length || 0;
        if (spaces === 0) break;
        if (indent === -1) indent = spaces;
        blockLines.push(nextLine.slice(Math.min(spaces, indent)));
        i += 1;
      }
      if (isTarget) {
        fields[key] =
          style === '>'
            ? blockLines.map((part) => part.trim()).filter(Boolean).join(' ')
            : blockLines.join('\n').trim();
      }
      continue;
    }

    if (trimmedRest === '' || trimmedRest.startsWith('#')) {
      // Nested block under this key.
      const nestedLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (nextLine.trim() === '' || nextLine.trim().startsWith('#')) {
          i += 1;
          continue;
        }
        if (/^\s+/.test(nextLine)) {
          nestedLines.push(nextLine.trim());
          i += 1;
          continue;
        }
        break;
      }
      if (isTarget) {
        // Non-empty nested block (mapping/sequence) cannot unmarshal to string in Go yaml.v3.
        if (nestedLines.length > 0) {
          return { ok: false, code: 'skill_frontmatter_invalid' };
        }
        fields[key] = '';
      }
      continue;
    }

    // Collect plain multi-line continuation lines if indented.
    const parsedScalar = parseYamlScalarInline(rest);
    if (!parsedScalar.ok) {
      if (isTarget) return { ok: false, code: 'skill_frontmatter_invalid' };
      i += 1;
      continue;
    }

    let value = parsedScalar.value;
    const isQuoted = trimmedRest.startsWith('"') || trimmedRest.startsWith("'");
    i += 1;
    while (!isQuoted && i < lines.length) {
      const nextLine = lines[i];
      if (/^ +\S/.test(nextLine)) {
        value = `${value} ${stripInlineYamlComment(nextLine.trim())}`.trim();
        i += 1;
      } else {
        break;
      }
    }

    if (isTarget) {
      fields[key] = value;
    }
  }

  const name = (fields.name || '').trim();
  if (!name) {
    return { ok: false, code: 'skill_name_missing' };
  }
  const description = (fields.description || '').trim().split(/\s+/).filter(Boolean).join(' ');
  if (!description) {
    return { ok: false, code: 'skill_description_missing' };
  }

  return { ok: true, name, description, body };
}

export function validateRuntimeSkillMarkdown(markdown: string): {
  error: RuntimeSkillMarkdownErrorCode | null;
  bytes: number;
  frontMatter: SkillFrontMatterResult | null;
} {
  const bytes = utf8ByteLength(markdown);
  if (markdown.trim().length === 0) {
    return { error: 'skill_empty', bytes, frontMatter: null };
  }
  if (markdown.includes('\0')) {
    return { error: 'skill_nul_byte', bytes, frontMatter: null };
  }
  if (bytes > MAX_RUNTIME_SKILL_BYTES) {
    return { error: 'skill_too_large', bytes, frontMatter: null };
  }
  const frontMatter = parseSkillFrontMatter(markdown);
  if (!frontMatter.ok) {
    return { error: frontMatter.code, bytes, frontMatter };
  }
  return { error: null, bytes, frontMatter };
}

export function validateRuntimeAssets(assets: RuntimeAssetsManifest): RuntimeAssetsValidationResult {
  const listErrors: RuntimeAssetListErrorCode[] = [];
  if (assets.mcpServers.length > MAX_RUNTIME_MCP_SERVERS) {
    listErrors.push('mcp_limit_exceeded');
  }
  if (assets.skills.length > MAX_RUNTIME_SKILLS) {
    listErrors.push('skill_limit_exceeded');
  }

  const mcpIdCounts = new Map<string, number>();
  for (const server of assets.mcpServers) {
    if (server.id) {
      mcpIdCounts.set(server.id, (mcpIdCounts.get(server.id) || 0) + 1);
    }
  }

  const mcpErrors: RuntimeMCPServerValidation[] = assets.mcpServers.map((server) => {
    const errors: RuntimeMCPServerValidation = {};
    const idError = validateRuntimeAssetId(server.id);
    if (idError) {
      errors.id = idError;
    } else if ((mcpIdCounts.get(server.id) || 0) > 1) {
      errors.id = 'id_duplicate';
    }

    const urlError = validateRuntimeMCPUrl(server.url);
    if (urlError) {
      errors.url = urlError;
    }

    const bearerError = validateRuntimeBearerEnv(server.bearerEnv);
    if (bearerError) {
      errors.bearerEnv = bearerError;
    }

    return errors;
  });

  const skillIdCounts = new Map<string, number>();
  for (const skill of assets.skills) {
    if (skill.id) {
      skillIdCounts.set(skill.id, (skillIdCounts.get(skill.id) || 0) + 1);
    }
  }

  let totalSkillBytes = 0;
  const skillErrors: RuntimeSkillValidation[] = assets.skills.map((skill) => {
    const mdCheck = validateRuntimeSkillMarkdown(skill.markdown);
    totalSkillBytes += mdCheck.bytes;

    const errors: RuntimeSkillValidation = {
      bytes: mdCheck.bytes,
      frontMatter: mdCheck.frontMatter,
    };

    const idError = validateRuntimeAssetId(skill.id);
    if (idError) {
      errors.id = idError;
    } else if ((skillIdCounts.get(skill.id) || 0) > 1) {
      errors.id = 'id_duplicate';
    }

    if (mdCheck.error) {
      errors.markdown = mdCheck.error;
    }

    return errors;
  });

  if (totalSkillBytes > MAX_RUNTIME_SKILLS_TOTAL_BYTES) {
    listErrors.push('skills_bundle_too_large');
  }

  let issueCount = listErrors.length;
  for (const row of mcpErrors) {
    if (row.id) issueCount += 1;
    if (row.url) issueCount += 1;
    if (row.bearerEnv) issueCount += 1;
  }
  for (const row of skillErrors) {
    if (row.id) issueCount += 1;
    if (row.markdown) issueCount += 1;
  }

  return {
    valid: issueCount === 0,
    issueCount,
    listErrors,
    mcpErrors,
    skillErrors,
    totalSkillBytes,
  };
}

export function buildPutRuntimeAssetsBody(
  baseRevision: number,
  assets: RuntimeAssetsManifest,
): PutRuntimeAssetsBody {
  return {
    baseRevision,
    assets: {
      mcpServers: assets.mcpServers.map((server) => {
        const entry: RuntimeMCPServer = {
          id: server.id,
          url: server.url,
        };
        if (server.bearerEnv) {
          entry.bearerEnv = server.bearerEnv;
        }
        return entry;
      }),
      skills: assets.skills.map((skill) => ({
        id: skill.id,
        markdown: skill.markdown,
      })),
    },
  };
}

export function runtimeAssetsApiPath(agentId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/runtime-assets`;
}

export function isRuntimeAssetsConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { status?: unknown; code?: unknown };
  return candidate.status === 409 || candidate.code === 'RUNTIME_ASSETS_REVISION_CONFLICT';
}

export function isRuntimeAssetsNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { status?: unknown }).status === 404;
}

export function applyServerRefreshToEditor(
  current: RuntimeAssetsEditorSyncState,
  latestServer: RuntimeAssetState,
): { next: RuntimeAssetsEditorSyncState; preservedDraft: boolean } {
  const isDirty = !areRuntimeAssetsEqual(current.draft, current.serverState.assets);
  if (!isDirty && current.conflictServerState === null) {
    return {
      next: {
        serverState: latestServer,
        draft: cloneRuntimeAssetsManifest(latestServer.assets),
        baseRevision: latestServer.revision,
        conflictServerState: null,
      },
      preservedDraft: false,
    };
  }
  const hasRevisionDrift = latestServer.revision !== current.baseRevision;
  return {
    next: {
      serverState: latestServer,
      draft: current.draft,
      baseRevision: current.baseRevision,
      conflictServerState: hasRevisionDrift ? latestServer : current.conflictServerState,
    },
    preservedDraft: true,
  };
}

export function applyConflictResolutionKeepDraft(
  current: RuntimeAssetsEditorSyncState,
  latestServer: RuntimeAssetState,
): RuntimeAssetsEditorSyncState {
  return {
    serverState: latestServer,
    draft: current.draft,
    baseRevision: latestServer.revision,
    conflictServerState: null,
  };
}

export function applyConflictResolutionReloadServer(
  latestServer: RuntimeAssetState,
): RuntimeAssetsEditorSyncState {
  return {
    serverState: latestServer,
    draft: cloneRuntimeAssetsManifest(latestServer.assets),
    baseRevision: latestServer.revision,
    conflictServerState: null,
  };
}
