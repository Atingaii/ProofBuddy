import type { Agent } from './types';
import type { ProjectDelivery } from './projectTaskExecution';
import {
  ProjectWorkApiError,
  isProjectArchived,
  projectWorkFetch,
  utf8ByteLength,
  type Project,
} from './projectWork';

export { ProjectWorkApiError };

// Constants mirroring internal/protocol/project_handoff.go, internal/hub/project_handoff.go,
// and internal/store/project_deliveries.go.
export const PROJECT_HANDOFF_CHECK_CAPABILITY_VERSION = 1;
export const INVALID_HANDOFF_RESPONSE_CODE = 'INVALID_HANDOFF_RESPONSE';
export const PROJECT_HANDOFF_TARGET_ID_MAX_BYTES = 128;

export const PROJECT_HANDOFF_COMMIT_REGEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const PROJECT_HANDOFF_GITHUB_REPO_REGEX =
  /^github\.com\/[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}$/;

export const PROJECT_HANDOFF_SIDES = ['source', 'target'] as const;

export const PROJECT_HANDOFF_SIDE_STATUSES = [
  'offline',
  'unsupported',
  'busy',
  'timed_out',
  'workspace_unavailable',
  'repository_unavailable',
  'commit_unavailable',
] as const;

export const PROJECT_HANDOFF_MISMATCH_STATUSES = [
  'repository_mismatch',
  'tree_mismatch',
] as const;

export const PROJECT_HANDOFF_STATUSES = [
  'ready',
  ...PROJECT_HANDOFF_SIDE_STATUSES,
  ...PROJECT_HANDOFF_MISMATCH_STATUSES,
] as const;

export type ProjectHandoffSide = (typeof PROJECT_HANDOFF_SIDES)[number];
export type ProjectHandoffSideStatus = (typeof PROJECT_HANDOFF_SIDE_STATUSES)[number];
export type ProjectHandoffMismatchStatus = (typeof PROJECT_HANDOFF_MISMATCH_STATUSES)[number];
export type ProjectHandoffStatus = (typeof PROJECT_HANDOFF_STATUSES)[number];

export type ProjectHandoffCheckReadyResult = {
  status: 'ready';
  commit: string;
  tree: string;
  repository: string;
};

export type ProjectHandoffCheckSideResult = {
  status: ProjectHandoffSideStatus;
  side: ProjectHandoffSide;
};

export type ProjectHandoffCheckMismatchResult = {
  status: ProjectHandoffMismatchStatus;
};

export type ProjectHandoffCheckResult =
  | ProjectHandoffCheckReadyResult
  | ProjectHandoffCheckSideResult
  | ProjectHandoffCheckMismatchResult;

export type ProjectHandoffCheckPayload = {
  targetProjectId: string;
};

export type ProjectHandoffCandidatePage = {
  projects: Project[];
  nextBeforeId: string;
};

export type ProjectHandoffSourceContext = {
  id: string;
  agentId: string;
  archivedAt?: number;
};

export type ProjectHandoffTargetCandidate = {
  project: Project;
  machine: Agent | null;
  machineKnown: boolean;
  machineOnline: boolean;
  legacyBridge: boolean;
};

export type ProjectHandoffErrorKind =
  | 'unsupported_hub'
  | 'domain_error'
  | 'invalid_response'
  | 'unauthorized'
  | 'network'
  | 'unknown';

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;
const SIDE_STATUS_SET = new Set<string>(PROJECT_HANDOFF_SIDE_STATUSES);
const MISMATCH_STATUS_SET = new Set<string>(PROJECT_HANDOFF_MISMATCH_STATUSES);

function invalidHandoffResponseError(message = 'Invalid handoff preflight response'): ProjectWorkApiError {
  return new ProjectWorkApiError(message, 502, INVALID_HANDOFF_RESPONSE_CODE);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isAbsentOrEmptyString(value: unknown): boolean {
  return value === undefined || value === '';
}

function normalizeErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function extractHttpStatus(err: unknown): number | null {
  if (err instanceof ProjectWorkApiError) {
    return Number.isFinite(err.status) ? err.status : null;
  }
  if (err && typeof err === 'object') {
    const rawStatus = (err as { status?: unknown }).status;
    if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
      return rawStatus;
    }
  }
  return null;
}

// Strict validators & pure eligibility helpers (zero React/DOM dependencies).

export function isStrictGitCommitHash(value: unknown): value is string {
  return typeof value === 'string' && PROJECT_HANDOFF_COMMIT_REGEX.test(value);
}

/**
 * Exact mirror of internal/protocol/project_handoff.go:ValidHandoffRepository.
 */
export function isCanonicalHandoffRepository(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return (
    PROJECT_HANDOFF_GITHUB_REPO_REGEX.test(value) &&
    !value.endsWith('/.') &&
    !value.endsWith('/..')
  );
}

export function isProjectHandoffSide(value: unknown): value is ProjectHandoffSide {
  return value === 'source' || value === 'target';
}

export function isProjectHandoffSideStatus(value: unknown): value is ProjectHandoffSideStatus {
  return typeof value === 'string' && SIDE_STATUS_SET.has(value);
}

export function isProjectHandoffMismatchStatus(
  value: unknown,
): value is ProjectHandoffMismatchStatus {
  return typeof value === 'string' && MISMATCH_STATUS_SET.has(value);
}

/**
 * Matches ADR-048 and internal/hub/project_handoff.go:120-127:
 * - Source project must be active (not archived).
 * - Delivery must be accepted (acceptedAt > 0), including historical/superseded accepted deliveries.
 * - Delivery commit must be a strict lowercase 40-char SHA-1 or 64-char SHA-256 hash.
 */
export function canShowDeliveryHandoffPreflight(
  delivery: Pick<ProjectDelivery, 'acceptedAt' | 'gitHead'> | null | undefined,
  projectArchived: boolean,
): boolean {
  if (projectArchived || !delivery) return false;
  if (
    typeof delivery.acceptedAt !== 'number' ||
    !Number.isFinite(delivery.acceptedAt) ||
    delivery.acceptedAt <= 0
  ) {
    return false;
  }
  return isStrictGitCommitHash(delivery.gitHead);
}

export function projectHandoffScopeKey(
  userId: string | undefined,
  projectId: string,
  taskId: string,
  deliveryId: string,
): string {
  return `${userId || ''}::${projectId}::${taskId}::${deliveryId}`;
}

export function isLegacyHandoffBridge(machine: Pick<Agent, 'online' | 'capabilities'> | null | undefined): boolean {
  if (!machine || !machine.online) return false;
  const version = machine.capabilities?.projectHandoffCheck;
  return typeof version !== 'number' || !Number.isFinite(version) || version < PROJECT_HANDOFF_CHECK_CAPABILITY_VERSION;
}

export function isEligibleHandoffTargetProject(
  candidate: Project | null | undefined,
  sourceProject: ProjectHandoffSourceContext | null | undefined,
  machinesById?: Readonly<Record<string, Agent | undefined>> | null,
): boolean {
  if (!candidate || !sourceProject) return false;
  if (isProjectArchived(sourceProject) || isProjectArchived(candidate)) {
    return false;
  }

  const sourceId = typeof sourceProject.id === 'string' ? sourceProject.id.trim() : '';
  const sourceAgentId = typeof sourceProject.agentId === 'string' ? sourceProject.agentId.trim() : '';
  const candidateId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  const candidateAgentId = typeof candidate.agentId === 'string' ? candidate.agentId.trim() : '';
  const candidateCwd = typeof candidate.cwd === 'string' ? candidate.cwd.trim() : '';

  if (!sourceId || !sourceAgentId || !candidateId || !candidateAgentId || !candidateCwd) {
    return false;
  }
  if (candidateId === sourceId) {
    return false;
  }
  if (candidateAgentId === sourceAgentId) {
    return false;
  }

  if (machinesById && sourceAgentId) {
    const sourceMachine = machinesById[sourceAgentId];
    const targetMachine = machinesById[candidateAgentId];
    const sourceMachineId =
      typeof sourceMachine?.machineId === 'string' ? sourceMachine.machineId.trim() : '';
    const targetMachineId =
      typeof targetMachine?.machineId === 'string' ? targetMachine.machineId.trim() : '';
    if (sourceMachineId && targetMachineId && sourceMachineId === targetMachineId) {
      return false;
    }
  }

  return true;
}

export function filterEligibleHandoffTargetProjects(
  projects: readonly Project[],
  sourceProject: ProjectHandoffSourceContext | null | undefined,
  machinesById?: Readonly<Record<string, Agent | undefined>> | null,
): Project[] {
  if (!Array.isArray(projects) || !sourceProject) return [];
  const seen = new Set<string>();
  const eligible: Project[] = [];
  for (const project of projects) {
    if (!isEligibleHandoffTargetProject(project, sourceProject, machinesById)) {
      continue;
    }
    if (seen.has(project.id)) continue;
    seen.add(project.id);
    eligible.push(project);
  }
  return eligible;
}

export function buildHandoffTargetCandidates(
  projects: readonly Project[],
  sourceProject: ProjectHandoffSourceContext | null | undefined,
  machinesById?: Readonly<Record<string, Agent | undefined>> | null,
): ProjectHandoffTargetCandidate[] {
  return filterEligibleHandoffTargetProjects(projects, sourceProject, machinesById).map((project) => {
    const machine = (machinesById && machinesById[project.agentId]) || null;
    return {
      project,
      machine,
      machineKnown: machine !== null,
      machineOnline: Boolean(machine?.online),
      legacyBridge: isLegacyHandoffBridge(machine),
    };
  });
}

// Strict payload builder: returns ONLY `{ targetProjectId }` because Go uses DisallowUnknownFields().

export function isValidProjectHandoffTargetId(targetProjectId: unknown): targetProjectId is string {
  if (typeof targetProjectId !== 'string') return false;
  const trimmed = targetProjectId.trim();
  if (!trimmed || trimmed !== targetProjectId) return false;
  return utf8ByteLength(trimmed) <= PROJECT_HANDOFF_TARGET_ID_MAX_BYTES;
}

export function buildProjectHandoffCheckPayload(targetProjectId: string): ProjectHandoffCheckPayload {
  if (typeof targetProjectId !== 'string') {
    throw new ProjectWorkApiError('select a target project', 400, 'BAD_TARGET_PROJECT');
  }
  const clean = targetProjectId.trim();
  if (!clean || utf8ByteLength(clean) > PROJECT_HANDOFF_TARGET_ID_MAX_BYTES) {
    throw new ProjectWorkApiError('select a target project', 400, 'BAD_TARGET_PROJECT');
  }
  return { targetProjectId: clean };
}

// Strict response parsers.

function parseProjectItemStrict(raw: unknown): Project {
  if (!isPlainObject(raw)) {
    throw invalidHandoffResponseError('Invalid project list entry');
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const agentId = typeof raw.agentId === 'string' ? raw.agentId.trim() : '';
  const cwd = typeof raw.cwd === 'string' ? raw.cwd.trim() : '';
  if (!id || !name || !agentId || !cwd) {
    throw invalidHandoffResponseError('Incomplete project list entry');
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    throw invalidHandoffResponseError('Invalid project description');
  }
  if (
    raw.createdAt !== undefined &&
    (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt) || raw.createdAt < 0)
  ) {
    throw invalidHandoffResponseError('Invalid project createdAt');
  }
  if (
    raw.archivedAt !== undefined &&
    (typeof raw.archivedAt !== 'number' || !Number.isFinite(raw.archivedAt) || raw.archivedAt < 0)
  ) {
    throw invalidHandoffResponseError('Invalid project archivedAt');
  }
  return {
    id,
    name,
    description: typeof raw.description === 'string' ? raw.description : '',
    agentId,
    cwd,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    ...(typeof raw.archivedAt === 'number' && raw.archivedAt > 0
      ? { archivedAt: raw.archivedAt }
      : {}),
  };
}

export type ParseCandidatePageOptions = {
  requestedBeforeId?: string;
  seenBeforeIds?: ReadonlySet<string>;
};

export function parseProjectHandoffCandidatePageStrict(
  raw: unknown,
  options: ParseCandidatePageOptions = {},
): ProjectHandoffCandidatePage {
  if (!isPlainObject(raw) || !Array.isArray(raw.projects)) {
    throw invalidHandoffResponseError('Invalid project candidate list response');
  }
  if (raw.nextBeforeId !== undefined && typeof raw.nextBeforeId !== 'string') {
    throw invalidHandoffResponseError('Invalid nextBeforeId cursor');
  }
  const rawNextBeforeId = typeof raw.nextBeforeId === 'string' ? raw.nextBeforeId : '';
  const nextBeforeId = rawNextBeforeId.trim();
  if (rawNextBeforeId !== '' && nextBeforeId === '') {
    throw invalidHandoffResponseError('Whitespace-only nextBeforeId cursor');
  }

  const seenIds = new Set<string>();
  const projects: Project[] = [];
  for (const item of raw.projects) {
    const parsed = parseProjectItemStrict(item);
    if (seenIds.has(parsed.id)) {
      throw invalidHandoffResponseError('Duplicate project ID in candidate page');
    }
    seenIds.add(parsed.id);
    projects.push(parsed);
  }

  if (projects.length === 0 && nextBeforeId !== '') {
    throw invalidHandoffResponseError('Empty project page returned a non-empty nextBeforeId');
  }

  const requestedBeforeId =
    typeof options.requestedBeforeId === 'string' ? options.requestedBeforeId.trim() : '';
  if (nextBeforeId) {
    if (requestedBeforeId && nextBeforeId === requestedBeforeId) {
      throw invalidHandoffResponseError('Stalled beforeId cursor repeated previous cursor');
    }
    if (options.seenBeforeIds && options.seenBeforeIds.has(nextBeforeId)) {
      throw invalidHandoffResponseError('Repeated beforeId cursor detected');
    }
  }

  return { projects, nextBeforeId };
}

/**
 * Strictly validates 200 OK payloads from POST .../handoff-check against
 * internal/hub/project_handoff.go and internal/protocol/project_handoff.go.
 * Any malformed, tampered, or mismatched 200 payload throws ProjectWorkApiError(502, 'INVALID_HANDOFF_RESPONSE').
 */
export function parseProjectHandoffCheckResponseStrict(
  raw: unknown,
  expectedCommit: string,
): ProjectHandoffCheckResult {
  if (!isStrictGitCommitHash(expectedCommit) || !isPlainObject(raw)) {
    throw invalidHandoffResponseError();
  }

  const status = raw.status;
  if (typeof status !== 'string') {
    throw invalidHandoffResponseError();
  }

  if (status === 'ready') {
    if (!isAbsentOrEmptyString(raw.side)) {
      throw invalidHandoffResponseError('Unexpected side on ready handoff response');
    }
    if (!isStrictGitCommitHash(raw.commit) || raw.commit !== expectedCommit) {
      throw invalidHandoffResponseError('Commit evidence does not match selected delivery');
    }
    if (!isStrictGitCommitHash(raw.tree) || raw.tree.length !== raw.commit.length) {
      throw invalidHandoffResponseError('Invalid tree hash on ready handoff response');
    }
    if (!isCanonicalHandoffRepository(raw.repository)) {
      throw invalidHandoffResponseError('Invalid canonical GitHub repository identity');
    }
    return {
      status: 'ready',
      commit: raw.commit,
      tree: raw.tree,
      repository: raw.repository,
    };
  }

  if (isProjectHandoffSideStatus(status)) {
    if (!isProjectHandoffSide(raw.side)) {
      throw invalidHandoffResponseError('Missing or invalid side on side-scoped handoff status');
    }
    if (
      !isAbsentOrEmptyString(raw.commit) ||
      !isAbsentOrEmptyString(raw.tree) ||
      !isAbsentOrEmptyString(raw.repository)
    ) {
      throw invalidHandoffResponseError('Unexpected evidence on non-ready handoff response');
    }
    return {
      status,
      side: raw.side,
    };
  }

  if (isProjectHandoffMismatchStatus(status)) {
    if (
      !isAbsentOrEmptyString(raw.side) ||
      !isAbsentOrEmptyString(raw.commit) ||
      !isAbsentOrEmptyString(raw.tree) ||
      !isAbsentOrEmptyString(raw.repository)
    ) {
      throw invalidHandoffResponseError('Unexpected side or evidence on mismatch handoff response');
    }
    return { status };
  }

  throw invalidHandoffResponseError('Unknown handoff preflight status');
}

// Error classification helpers.

export function extractProjectHandoffErrorCode(err: unknown): string | undefined {
  if (err instanceof ProjectWorkApiError) {
    return normalizeErrorCode(err.code);
  }
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return ERROR_CODE_PATTERN.test(trimmed) ? trimmed : undefined;
  }
  if (err && typeof err === 'object') {
    const record = err as { code?: unknown; payload?: { code?: unknown } };
    const direct = normalizeErrorCode(record.code);
    if (direct) return direct;
    if (record.payload && typeof record.payload === 'object') {
      const nested = normalizeErrorCode(record.payload.code);
      if (nested) return nested;
    }
  }
  return undefined;
}

/**
 * Returns true ONLY when HTTP status is 404, 405, or 501 AND there is NO structured
 * JSON domain error code, distinguishing older Hubs from JSON 404 `{ code: 'NOT_FOUND' }`
 * and 409 domain conflicts.
 */
export function isProjectHandoffUnsupportedHubError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status !== 404 && status !== 405 && status !== 501) {
    return false;
  }
  return extractProjectHandoffErrorCode(err) === undefined;
}

export function classifyProjectHandoffError(err: unknown): ProjectHandoffErrorKind {
  if (isProjectHandoffUnsupportedHubError(err)) {
    return 'unsupported_hub';
  }
  const code = extractProjectHandoffErrorCode(err);
  if (code === INVALID_HANDOFF_RESPONSE_CODE) {
    return 'invalid_response';
  }
  const status = extractHttpStatus(err);
  if (status === 401 || code === 'UNAUTHORIZED' || code === 'INVALID_TOKEN') {
    return 'unauthorized';
  }
  if (code) {
    return 'domain_error';
  }
  if (
    err &&
    typeof err === 'object' &&
    (err as { name?: unknown }).name === 'TypeError' &&
    typeof (err as { message?: unknown }).message === 'string' &&
    /fetch|network/i.test((err as { message: string }).message)
  ) {
    return 'network';
  }
  return 'unknown';
}

// API functions.

export async function listProjectHandoffTargetProjectsPage(options: {
  beforeId?: string;
  seenBeforeIds?: ReadonlySet<string>;
  signal?: AbortSignal;
} = {}): Promise<ProjectHandoffCandidatePage> {
  const params = new URLSearchParams();
  const cursor = typeof options.beforeId === 'string' ? options.beforeId.trim() : '';
  if (cursor) {
    params.set('beforeId', cursor);
  }
  const qs = params.toString();
  const raw = await projectWorkFetch<unknown>(qs ? `/api/projects?${qs}` : '/api/projects', {
    signal: options.signal,
  });
  return parseProjectHandoffCandidatePageStrict(raw, {
    requestedBeforeId: cursor,
    seenBeforeIds: options.seenBeforeIds,
  });
}

export async function checkProjectDeliveryHandoff(params: {
  projectId: string;
  taskId: string;
  deliveryId: string;
  targetProjectId: string;
  expectedCommit: string;
  signal?: AbortSignal;
}): Promise<ProjectHandoffCheckResult> {
  const cleanProjectId = params.projectId.trim();
  const cleanTaskId = params.taskId.trim();
  const cleanDeliveryId = params.deliveryId.trim();
  const payload = buildProjectHandoffCheckPayload(params.targetProjectId);
  const path =
    `/api/projects/${encodeURIComponent(cleanProjectId)}` +
    `/tasks/${encodeURIComponent(cleanTaskId)}` +
    `/deliveries/${encodeURIComponent(cleanDeliveryId)}` +
    `/handoff-check`;
  const raw = await projectWorkFetch<unknown>(path, {
    method: 'POST',
    body: payload,
    signal: params.signal,
  });
  return parseProjectHandoffCheckResponseStrict(raw, params.expectedCommit);
}
