import {
  PROJECT_WORK_LIMITS,
  ProjectWorkApiError,
  type PaginatedFirstPageMergeResult,
  type ProjectTask,
  type ProjectWorkFetchOptions,
  formatWorkTimestamp,
  mergeById,
  mergeFirstPageRefresh,
  mergePageAfterCursor,
  prependOrReplaceById,
  utf8ByteLength,
} from './projectWork';
import {
  PROJECT_TASK_MAX_TURNS_DEFAULT,
  PROJECT_TASK_MAX_TURNS_MAX,
  PROJECT_TASK_MAX_TURNS_MIN,
  PROJECT_TASK_REQUEST_ID_MAX_BYTES,
  orchestrationRunPath,
} from './projectTaskExecution';

export {
  ProjectWorkApiError,
  formatWorkTimestamp,
  mergeById,
  mergeFirstPageRefresh,
  mergePageAfterCursor,
  orchestrationRunPath,
  prependOrReplaceById,
  type PaginatedFirstPageMergeResult,
};

// Constants mirroring internal/hub/project_schedules.go & internal/store/project_schedules.go.
export const PROJECT_SCHEDULE_MAX_TURNS_MIN = PROJECT_TASK_MAX_TURNS_MIN;
export const PROJECT_SCHEDULE_MAX_TURNS_MAX = PROJECT_TASK_MAX_TURNS_MAX;
export const PROJECT_SCHEDULE_MAX_TURNS_DEFAULT = PROJECT_TASK_MAX_TURNS_DEFAULT;
export const PROJECT_SCHEDULE_INTERVAL_SECONDS_MIN = 1;
/** 10 years in seconds; keeps interval arithmetic well inside Go int64 and JS safe integer ranges. */
export const PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX = 315_360_000;
export const PROJECT_SCHEDULE_INTERVAL_SECONDS_DEFAULT = 3600;
export const PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES = PROJECT_TASK_REQUEST_ID_MAX_BYTES;
export const PROJECT_SCHEDULE_PROMPT_MAX_BYTES = PROJECT_WORK_LIMITS.TEXT_MAX_BYTES;

export const PROJECT_SCHEDULE_CREATE_REQUEST_ID_PREFIX = 'pscr_';
export const PROJECT_SCHEDULE_RUN_NOW_REQUEST_ID_PREFIX = 'psrn_';

export const PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX =
  'codexBridge.projectScheduleCreatePending.v1:';
export const PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX =
  'codexBridge.projectScheduleRunNowPending.v1:';
const PROJECT_SCHEDULE_PENDING_MAX_ENTRIES = 64;

export const PROJECT_SCHEDULE_OCCURRENCE_STATES = [
  'pending',
  'deferred',
  'accepted',
  'blocked',
  'canceled',
] as const;

export const SCHEDULE_INTERVAL_UNITS = ['seconds', 'minutes', 'hours'] as const;

export type ProjectScheduleOccurrenceState = (typeof PROJECT_SCHEDULE_OCCURRENCE_STATES)[number];
export type ScheduleIntervalUnit = (typeof SCHEDULE_INTERVAL_UNITS)[number];

export type ProjectSchedule = {
  id: string;
  projectId: string;
  taskId: string;
  requirementVersion: number;
  prompt: string;
  maxTurns: number;
  intervalSeconds: number;
  revision: number;
  enabled: boolean;
  nextAt?: number;
  createdAt: number;
};

export type ProjectScheduleOccurrence = {
  id: string;
  scheduleId: string;
  scheduleRevision: number;
  scheduledAt?: number;
  requirementVersion: number;
  prompt: string;
  maxTurns: number;
  state: ProjectScheduleOccurrenceState;
  runId?: string;
  promptSeq?: number;
  reason?: string;
  createdAt: number;
  nextAttemptAt?: number;
  attempts: number;
};

export type ProjectScheduleListPage = {
  schedules: ProjectSchedule[];
  nextBeforeId: string;
};

export type ProjectScheduleOccurrenceListPage = {
  occurrences: ProjectScheduleOccurrence[];
  nextBeforeId: string;
};

export type CreateProjectScheduleInput = {
  taskId: string;
  requirementVersion: number;
  prompt: string;
  maxTurns: number;
  intervalSeconds: number;
  enabled: boolean;
  requestId?: string;
};

export type CreateProjectSchedulePayload = {
  taskId: string;
  requirementVersion: number;
  prompt: string;
  maxTurns: number;
  intervalSeconds: number;
  enabled: boolean;
  requestId: string;
};

export type CreateProjectScheduleResult = {
  schedule: ProjectSchedule;
  replayed: boolean;
};

export type UpdateProjectScheduleInput = {
  expectedRevision: number;
  requirementVersion?: number;
  prompt?: string;
  maxTurns?: number;
  intervalSeconds?: number;
  enabled?: boolean;
};

export type UpdateProjectSchedulePayload = {
  expectedRevision: number;
  requirementVersion?: number;
  prompt?: string;
  maxTurns?: number;
  intervalSeconds?: number;
  enabled?: boolean;
};

export type RunProjectScheduleNowInput = {
  requestId: string;
  expectedRevision: number;
};

export type RunProjectScheduleNowPayload = {
  requestId: string;
  expectedRevision: number;
};

export type RunProjectScheduleNowResult = {
  occurrence: ProjectScheduleOccurrence;
  replayed: boolean;
};

export type PendingScheduleCreateSubmission = {
  requestId: string;
  fingerprint: string;
  payload: CreateProjectSchedulePayload;
  uncertain: boolean;
};

export type StoredPendingScheduleCreateSubmission = {
  userId: string;
  projectId: string;
  requestId: string;
  fingerprint: string;
  payload: CreateProjectSchedulePayload;
  createdAt: number;
};

export type PendingScheduleRunNowSubmission = {
  requestId: string;
  expectedRevision: number;
  payload: RunProjectScheduleNowPayload;
  uncertain: boolean;
};

export type StoredPendingScheduleRunNowSubmission = {
  userId: string;
  projectId: string;
  scheduleId: string;
  requestId: string;
  expectedRevision: number;
  payload: RunProjectScheduleNowPayload;
  createdAt: number;
};

export type ScheduleMutationErrorKind =
  | 'uncertain'
  | 'definitive_conflict'
  | 'definitive_rejection';

export type ScheduleIntervalParts = {
  value: number;
  unit: ScheduleIntervalUnit;
};

export type ScheduleEditDraft = {
  prompt: string;
  maxTurns: number;
  intervalValue: number | string;
  intervalUnit: ScheduleIntervalUnit;
  enabled: boolean;
  adoptRequirementVersion: boolean;
  targetRequirementVersion: number;
};

export type ScheduleEditorRefreshResolution = {
  schedule: ProjectSchedule | null;
  latestServerSchedule: ProjectSchedule | null;
  draft: ScheduleEditDraft | null;
  dirty: boolean;
  conflict: boolean;
  serverChangedWhileEditing: boolean;
  synced: boolean;
};

export type ProjectScheduleValidationCode =
  | 'SCHEDULE_TASK_REQUIRED'
  | 'SCHEDULE_REQUIREMENT_VERSION_INVALID'
  | 'SCHEDULE_PROMPT_TOO_LONG'
  | 'SCHEDULE_MAX_TURNS_INVALID'
  | 'SCHEDULE_INTERVAL_INVALID'
  | 'SCHEDULE_INTERVAL_TOO_LARGE'
  | 'SCHEDULE_REQUEST_ID_INVALID'
  | 'SCHEDULE_EXPECTED_REVISION_INVALID'
  | 'SCHEDULE_NO_CHANGES';

// Fetch helper mirroring projectWorkFetch while exposing HTTP status for replay detection (201/202 vs 200).

export async function projectScheduleFetch<T>(
  path: string,
  options: ProjectWorkFetchOptions = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  const init: RequestInit = {
    method: options.method ?? 'GET',
    credentials: 'include',
  };
  if (options.signal !== undefined) {
    init.signal = options.signal;
  }
  if (options.body !== undefined) {
    const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
    if (!hasContentType) {
      headers['Content-Type'] = 'application/json';
    }
    init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  if (Object.keys(headers).length > 0) {
    init.headers = headers;
  }

  const res = await fetch(path, init);
  let body: unknown = undefined;
  if (typeof res.text === 'function') {
    const rawText = await res.text().catch(() => '');
    if (rawText) {
      try {
        body = JSON.parse(rawText);
      } catch {
        body = undefined;
      }
    }
  } else if (typeof res.json === 'function') {
    body = await res.json().catch(() => undefined);
  }

  if (!res.ok) {
    const record =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    const code =
      typeof record?.code === 'string' && record.code.trim() ? record.code.trim() : undefined;
    const message =
      (typeof record?.message === 'string' && record.message.trim()) ||
      code ||
      `HTTP ${res.status}`;
    throw new ProjectWorkApiError(message, res.status, code);
  }

  return {
    status: res.status,
    data: (body ?? {}) as T,
  };
}

/**
 * Older-Hub feature-unavailable detection:
 * returns true ONLY when status is 404, 405, or 501 AND there is no structured
 * JSON domain error code (matching Go http.ServeMux / staticHandler http.NotFound
 * on Hubs predating PB-11 scheduling routes, while keeping 404 { code: 'NOT_FOUND' }
 * as a real domain error).
 */
export function isProjectSchedulesUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { status?: unknown; code?: unknown };
  const status =
    typeof candidate.status === 'number' && Number.isFinite(candidate.status)
      ? candidate.status
      : null;
  if (status !== 404 && status !== 405 && status !== 501) {
    return false;
  }
  const code = typeof candidate.code === 'string' ? candidate.code.trim() : '';
  return code === '';
}

/**
 * Classifies schedule mutation failures (create / run-now) for idempotent retry lifecycle:
 * - 'uncertain': network drop, timeout, 0/408/429/5xx — keep exact requestId & captured payload.
 * - 'definitive_conflict': HTTP 409 — clear pending retry key and surface conflict / refresh state.
 * - 'definitive_rejection': other 4xx — clear pending retry key and preserve form draft.
 */
export function classifyScheduleMutationError(err: unknown): ScheduleMutationErrorKind {
  if (err instanceof ProjectWorkApiError) {
    if (err.status === 409) {
      return 'definitive_conflict';
    }
    if (err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500) {
      return 'uncertain';
    }
    return 'definitive_rejection';
  }
  if (err && typeof err === 'object') {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') {
      if (status === 409) return 'definitive_conflict';
      if (status === 0 || status === 408 || status === 429 || status >= 500) return 'uncertain';
      if (status >= 400 && status < 500) return 'definitive_rejection';
    }
  }
  return 'uncertain';
}

// Response normalizers.

function isValidOccurrenceState(value: unknown): value is ProjectScheduleOccurrenceState {
  return (
    typeof value === 'string' &&
    (PROJECT_SCHEDULE_OCCURRENCE_STATES as readonly string[]).includes(value)
  );
}

export function normalizeProjectSchedule(raw: ProjectSchedule): ProjectSchedule {
  const nextAt =
    typeof raw?.nextAt === 'number' && Number.isFinite(raw.nextAt) && raw.nextAt > 0
      ? raw.nextAt
      : undefined;
  return {
    id: typeof raw?.id === 'string' ? raw.id : '',
    projectId: typeof raw?.projectId === 'string' ? raw.projectId : '',
    taskId: typeof raw?.taskId === 'string' ? raw.taskId : '',
    requirementVersion:
      typeof raw?.requirementVersion === 'number' &&
      Number.isInteger(raw.requirementVersion) &&
      raw.requirementVersion >= 0
        ? raw.requirementVersion
        : 0,
    prompt: typeof raw?.prompt === 'string' ? raw.prompt : '',
    maxTurns:
      typeof raw?.maxTurns === 'number' && Number.isInteger(raw.maxTurns) && raw.maxTurns >= 1
        ? raw.maxTurns
        : PROJECT_SCHEDULE_MAX_TURNS_DEFAULT,
    intervalSeconds:
      typeof raw?.intervalSeconds === 'number' &&
      Number.isInteger(raw.intervalSeconds) &&
      raw.intervalSeconds >= 1
        ? raw.intervalSeconds
        : 0,
    revision:
      typeof raw?.revision === 'number' && Number.isInteger(raw.revision) && raw.revision >= 1
        ? raw.revision
        : 1,
    enabled: Boolean(raw?.enabled),
    ...(nextAt !== undefined ? { nextAt } : {}),
    createdAt:
      typeof raw?.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0
        ? raw.createdAt
        : 0,
  };
}

export function normalizeProjectScheduleOccurrence(
  raw: ProjectScheduleOccurrence,
): ProjectScheduleOccurrence {
  const scheduledAt =
    typeof raw?.scheduledAt === 'number' && Number.isFinite(raw.scheduledAt) && raw.scheduledAt > 0
      ? raw.scheduledAt
      : undefined;
  const runId = typeof raw?.runId === 'string' && raw.runId.trim() ? raw.runId.trim() : undefined;
  const promptSeq =
    typeof raw?.promptSeq === 'number' && Number.isInteger(raw.promptSeq) && raw.promptSeq > 0
      ? raw.promptSeq
      : undefined;
  const reason =
    typeof raw?.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : undefined;
  const nextAttemptAt =
    typeof raw?.nextAttemptAt === 'number' &&
    Number.isFinite(raw.nextAttemptAt) &&
    raw.nextAttemptAt > 0
      ? raw.nextAttemptAt
      : undefined;

  return {
    id: typeof raw?.id === 'string' ? raw.id : '',
    scheduleId: typeof raw?.scheduleId === 'string' ? raw.scheduleId : '',
    scheduleRevision:
      typeof raw?.scheduleRevision === 'number' &&
      Number.isInteger(raw.scheduleRevision) &&
      raw.scheduleRevision >= 1
        ? raw.scheduleRevision
        : 1,
    ...(scheduledAt !== undefined ? { scheduledAt } : {}),
    requirementVersion:
      typeof raw?.requirementVersion === 'number' &&
      Number.isInteger(raw.requirementVersion) &&
      raw.requirementVersion >= 0
        ? raw.requirementVersion
        : 0,
    prompt: typeof raw?.prompt === 'string' ? raw.prompt : '',
    maxTurns:
      typeof raw?.maxTurns === 'number' && Number.isInteger(raw.maxTurns) && raw.maxTurns >= 1
        ? raw.maxTurns
        : PROJECT_SCHEDULE_MAX_TURNS_DEFAULT,
    state: isValidOccurrenceState(raw?.state) ? raw.state : 'pending',
    ...(runId !== undefined ? { runId } : {}),
    ...(promptSeq !== undefined ? { promptSeq } : {}),
    ...(reason !== undefined ? { reason } : {}),
    createdAt:
      typeof raw?.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0
        ? raw.createdAt
        : 0,
    ...(nextAttemptAt !== undefined ? { nextAttemptAt } : {}),
    attempts:
      typeof raw?.attempts === 'number' && Number.isInteger(raw.attempts) && raw.attempts >= 0
        ? raw.attempts
        : 0,
  };
}

// Strict payload builders: return ONLY backend-accepted keys (Go uses DisallowUnknownFields()).

export function buildCreateProjectSchedulePayload(
  input: CreateProjectSchedulePayload,
): CreateProjectSchedulePayload {
  return {
    taskId: typeof input.taskId === 'string' ? input.taskId.trim() : '',
    requirementVersion: input.requirementVersion,
    prompt: typeof input.prompt === 'string' ? input.prompt.trim() : '',
    maxTurns: input.maxTurns,
    intervalSeconds: input.intervalSeconds,
    enabled: Boolean(input.enabled),
    requestId: typeof input.requestId === 'string' ? input.requestId.trim() : '',
  };
}

export function buildUpdateProjectSchedulePayload(
  input: UpdateProjectScheduleInput,
): UpdateProjectSchedulePayload {
  const payload: UpdateProjectSchedulePayload = {
    expectedRevision: input.expectedRevision,
  };
  if (input.requirementVersion !== undefined) {
    payload.requirementVersion = input.requirementVersion;
  }
  if (input.prompt !== undefined) {
    payload.prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  }
  if (input.maxTurns !== undefined) {
    payload.maxTurns = input.maxTurns;
  }
  if (input.intervalSeconds !== undefined) {
    payload.intervalSeconds = input.intervalSeconds;
  }
  if (input.enabled !== undefined) {
    payload.enabled = Boolean(input.enabled);
  }
  return payload;
}

export function buildRunProjectScheduleNowPayload(
  input: RunProjectScheduleNowInput,
): RunProjectScheduleNowPayload {
  return {
    requestId: typeof input.requestId === 'string' ? input.requestId.trim() : '',
    expectedRevision: input.expectedRevision,
  };
}

export function hasSchedulePatchChanges(patch: UpdateProjectSchedulePayload): boolean {
  return (
    patch.requirementVersion !== undefined ||
    patch.prompt !== undefined ||
    patch.maxTurns !== undefined ||
    patch.intervalSeconds !== undefined ||
    patch.enabled !== undefined
  );
}

// Validators mirroring Go backend constraints in internal/hub/project_schedules.go & internal/store/project_schedules.go.

export function validateCreateProjectScheduleInput(
  input: CreateProjectScheduleInput,
  options?: { requireRequestId?: boolean },
): ProjectScheduleValidationCode | null {
  const taskId = typeof input.taskId === 'string' ? input.taskId.trim() : '';
  if (!taskId) {
    return 'SCHEDULE_TASK_REQUIRED';
  }
  if (!Number.isInteger(input.requirementVersion) || input.requirementVersion < 0) {
    return 'SCHEDULE_REQUIREMENT_VERSION_INVALID';
  }
  if (typeof input.prompt !== 'string') {
    return 'SCHEDULE_PROMPT_TOO_LONG';
  }
  const prompt = input.prompt.trim();
  if (prompt && utf8ByteLength(prompt) > PROJECT_SCHEDULE_PROMPT_MAX_BYTES) {
    return 'SCHEDULE_PROMPT_TOO_LONG';
  }
  if (
    !Number.isInteger(input.maxTurns) ||
    input.maxTurns < PROJECT_SCHEDULE_MAX_TURNS_MIN ||
    input.maxTurns > PROJECT_SCHEDULE_MAX_TURNS_MAX
  ) {
    return 'SCHEDULE_MAX_TURNS_INVALID';
  }
  if (
    !Number.isInteger(input.intervalSeconds) ||
    input.intervalSeconds < PROJECT_SCHEDULE_INTERVAL_SECONDS_MIN
  ) {
    return 'SCHEDULE_INTERVAL_INVALID';
  }
  if (input.intervalSeconds > PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX) {
    return 'SCHEDULE_INTERVAL_TOO_LARGE';
  }
  if (options?.requireRequestId === true || input.requestId !== undefined) {
    if (typeof input.requestId !== 'string') {
      return 'SCHEDULE_REQUEST_ID_INVALID';
    }
    const requestId = input.requestId.trim();
    if (!requestId || utf8ByteLength(requestId) > PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES) {
      return 'SCHEDULE_REQUEST_ID_INVALID';
    }
  }
  return null;
}

export function validateUpdateProjectScheduleInput(
  input: UpdateProjectScheduleInput,
  options?: { requireChanges?: boolean },
): ProjectScheduleValidationCode | null {
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
    return 'SCHEDULE_EXPECTED_REVISION_INVALID';
  }
  if (input.requirementVersion !== undefined) {
    if (!Number.isInteger(input.requirementVersion) || input.requirementVersion < 0) {
      return 'SCHEDULE_REQUIREMENT_VERSION_INVALID';
    }
  }
  if (input.prompt !== undefined) {
    if (typeof input.prompt !== 'string') {
      return 'SCHEDULE_PROMPT_TOO_LONG';
    }
    const prompt = input.prompt.trim();
    if (prompt && utf8ByteLength(prompt) > PROJECT_SCHEDULE_PROMPT_MAX_BYTES) {
      return 'SCHEDULE_PROMPT_TOO_LONG';
    }
  }
  if (input.maxTurns !== undefined) {
    if (
      !Number.isInteger(input.maxTurns) ||
      input.maxTurns < PROJECT_SCHEDULE_MAX_TURNS_MIN ||
      input.maxTurns > PROJECT_SCHEDULE_MAX_TURNS_MAX
    ) {
      return 'SCHEDULE_MAX_TURNS_INVALID';
    }
  }
  if (input.intervalSeconds !== undefined) {
    if (
      !Number.isInteger(input.intervalSeconds) ||
      input.intervalSeconds < PROJECT_SCHEDULE_INTERVAL_SECONDS_MIN
    ) {
      return 'SCHEDULE_INTERVAL_INVALID';
    }
    if (input.intervalSeconds > PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX) {
      return 'SCHEDULE_INTERVAL_TOO_LARGE';
    }
  }
  if (options?.requireChanges === true && !hasSchedulePatchChanges(input)) {
    return 'SCHEDULE_NO_CHANGES';
  }
  return null;
}

export function validateRunProjectScheduleNowInput(
  input: RunProjectScheduleNowInput,
): ProjectScheduleValidationCode | null {
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
    return 'SCHEDULE_EXPECTED_REVISION_INVALID';
  }
  if (typeof input.requestId !== 'string') {
    return 'SCHEDULE_REQUEST_ID_INVALID';
  }
  const requestId = input.requestId.trim();
  if (!requestId || utf8ByteLength(requestId) > PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES) {
    return 'SCHEDULE_REQUEST_ID_INVALID';
  }
  return null;
}

// API functions (6 PB-11 Project Scheduling endpoints).

export async function listProjectSchedules(
  projectId: string,
  beforeId?: string,
  signal?: AbortSignal,
): Promise<ProjectScheduleListPage> {
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(projectId)}/schedules`;
  const { data } = await projectScheduleFetch<Partial<ProjectScheduleListPage>>(
    qs ? `${basePath}?${qs}` : basePath,
    { signal },
  );
  return {
    schedules: Array.isArray(data.schedules) ? data.schedules.map(normalizeProjectSchedule) : [],
    nextBeforeId: typeof data.nextBeforeId === 'string' ? data.nextBeforeId : '',
  };
}

export async function createProjectSchedule(
  projectId: string,
  input: CreateProjectSchedulePayload,
  signal?: AbortSignal,
): Promise<CreateProjectScheduleResult> {
  const payload = buildCreateProjectSchedulePayload(input);
  const { status, data } = await projectScheduleFetch<{ schedule: ProjectSchedule }>(
    `/api/projects/${encodeURIComponent(projectId)}/schedules`,
    {
      method: 'POST',
      body: payload,
      signal,
    },
  );
  return {
    schedule: normalizeProjectSchedule(data.schedule),
    replayed: status === 200,
  };
}

export async function updateProjectSchedule(
  projectId: string,
  scheduleId: string,
  input: UpdateProjectScheduleInput,
  signal?: AbortSignal,
): Promise<ProjectSchedule> {
  const { data } = await projectScheduleFetch<{ schedule: ProjectSchedule }>(
    `/api/projects/${encodeURIComponent(projectId)}/schedules/${encodeURIComponent(scheduleId)}`,
    {
      method: 'PATCH',
      body: buildUpdateProjectSchedulePayload(input),
      signal,
    },
  );
  return normalizeProjectSchedule(data.schedule);
}

export async function listProjectScheduleOccurrences(
  projectId: string,
  scheduleId: string,
  beforeId?: string,
  signal?: AbortSignal,
): Promise<ProjectScheduleOccurrenceListPage> {
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(projectId)}/schedules/${encodeURIComponent(scheduleId)}/occurrences`;
  const { data } = await projectScheduleFetch<Partial<ProjectScheduleOccurrenceListPage>>(
    qs ? `${basePath}?${qs}` : basePath,
    { signal },
  );
  return {
    occurrences: Array.isArray(data.occurrences)
      ? data.occurrences.map(normalizeProjectScheduleOccurrence)
      : [],
    nextBeforeId: typeof data.nextBeforeId === 'string' ? data.nextBeforeId : '',
  };
}

export async function runProjectScheduleNow(
  projectId: string,
  scheduleId: string,
  input: RunProjectScheduleNowInput,
  signal?: AbortSignal,
): Promise<RunProjectScheduleNowResult> {
  const { status, data } = await projectScheduleFetch<{ occurrence: ProjectScheduleOccurrence }>(
    `/api/projects/${encodeURIComponent(projectId)}/schedules/${encodeURIComponent(scheduleId)}/run-now`,
    {
      method: 'POST',
      body: buildRunProjectScheduleNowPayload(input),
      signal,
    },
  );
  return {
    occurrence: normalizeProjectScheduleOccurrence(data.occurrence),
    replayed: status === 200,
  };
}

export async function cancelProjectScheduleOccurrence(
  projectId: string,
  scheduleId: string,
  occurrenceId: string,
  signal?: AbortSignal,
): Promise<ProjectScheduleOccurrence> {
  const { data } = await projectScheduleFetch<{ occurrence: ProjectScheduleOccurrence }>(
    `/api/projects/${encodeURIComponent(projectId)}/schedules/${encodeURIComponent(scheduleId)}/occurrences/${encodeURIComponent(occurrenceId)}/cancel`,
    {
      method: 'POST',
      signal,
    },
  );
  return normalizeProjectScheduleOccurrence(data.occurrence);
}

// Idempotent request ID generators (distinct prefixes for create vs run-now).

function generatePrefixedRequestId(prefix: string): string {
  const timePart = Date.now().toString(36);
  let randPart = '';
  const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    randPart = webCrypto.randomUUID().replace(/-/g, '').slice(0, 16);
  } else if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    webCrypto.getRandomValues(bytes);
    randPart = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    randPart = Math.random().toString(16).slice(2, 18).padEnd(16, '0');
  }
  return `${prefix}${timePart}_${randPart}`;
}

export function generateScheduleCreateRequestId(): string {
  return generatePrefixedRequestId(PROJECT_SCHEDULE_CREATE_REQUEST_ID_PREFIX);
}

export function generateScheduleRunNowRequestId(): string {
  return generatePrefixedRequestId(PROJECT_SCHEDULE_RUN_NOW_REQUEST_ID_PREFIX);
}

// Create-schedule idempotent submission & account-scoped sessionStorage persistence.

export function scheduleCreateInputFingerprint(
  input: Omit<CreateProjectScheduleInput, 'requestId'>,
): string {
  return JSON.stringify({
    taskId: typeof input.taskId === 'string' ? input.taskId.trim() : '',
    requirementVersion: input.requirementVersion,
    prompt: typeof input.prompt === 'string' ? input.prompt.trim() : '',
    maxTurns: input.maxTurns,
    intervalSeconds: input.intervalSeconds,
    enabled: Boolean(input.enabled),
  });
}

/**
 * Reuses the exact captured create requestId & payload when the normalized create
 * values match the pending submission; rotates to a fresh pscr_ key whenever the
 * user edits any create field to avoid 409 PROJECT_SCHEDULE_REQUEST_CONFLICT.
 */
export function prepareScheduleCreateSubmission(
  input: Omit<CreateProjectScheduleInput, 'requestId'>,
  pending: PendingScheduleCreateSubmission | null,
  idFactory: () => string = generateScheduleCreateRequestId,
): PendingScheduleCreateSubmission {
  const fingerprint = scheduleCreateInputFingerprint(input);
  if (pending && pending.fingerprint === fingerprint && pending.requestId.trim()) {
    const requestId = pending.requestId.trim();
    return {
      requestId,
      fingerprint: pending.fingerprint,
      payload: buildCreateProjectSchedulePayload({
        ...pending.payload,
        requestId,
      }),
      uncertain: false,
    };
  }
  const requestId = idFactory().trim();
  const payload = buildCreateProjectSchedulePayload({
    ...input,
    requestId,
  });
  return {
    requestId,
    fingerprint,
    payload,
    uncertain: false,
  };
}

/**
 * Explicitly prepares a replay of an uncertain create submission using its exact
 * captured requestId & create payload (even if the user subsequently edited the draft form).
 */
export function prepareScheduleCreateReplay(
  pending: PendingScheduleCreateSubmission | null,
): PendingScheduleCreateSubmission | null {
  if (!pending) return null;
  const requestId = pending.requestId.trim();
  if (!requestId || utf8ByteLength(requestId) > PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES) {
    return null;
  }
  const payload = buildCreateProjectSchedulePayload({
    ...pending.payload,
    requestId,
  });
  if (validateCreateProjectScheduleInput(payload, { requireRequestId: true }) !== null) {
    return null;
  }
  return {
    requestId,
    fingerprint: scheduleCreateInputFingerprint(payload),
    payload,
    uncertain: false,
  };
}

function isValidStoredPendingScheduleCreate(
  raw: unknown,
  userId: string,
): raw is StoredPendingScheduleCreateSubmission {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (rec.userId !== userId) return false;
  if (typeof rec.projectId !== 'string' || !rec.projectId.trim()) return false;
  if (
    typeof rec.requestId !== 'string' ||
    !rec.requestId.trim() ||
    utf8ByteLength(rec.requestId.trim()) > PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES
  ) {
    return false;
  }
  if (typeof rec.fingerprint !== 'string' || !rec.fingerprint.trim()) return false;
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) return false;
  if (!rec.payload || typeof rec.payload !== 'object' || Array.isArray(rec.payload)) return false;
  const payload = rec.payload as Record<string, unknown>;
  if (typeof payload.taskId !== 'string' || !payload.taskId.trim()) return false;
  if (
    typeof payload.requirementVersion !== 'number' ||
    !Number.isInteger(payload.requirementVersion) ||
    payload.requirementVersion < 0
  ) {
    return false;
  }
  if (typeof payload.prompt !== 'string') return false;
  if (
    typeof payload.maxTurns !== 'number' ||
    !Number.isInteger(payload.maxTurns) ||
    payload.maxTurns < PROJECT_SCHEDULE_MAX_TURNS_MIN ||
    payload.maxTurns > PROJECT_SCHEDULE_MAX_TURNS_MAX
  ) {
    return false;
  }
  if (
    typeof payload.intervalSeconds !== 'number' ||
    !Number.isInteger(payload.intervalSeconds) ||
    payload.intervalSeconds < PROJECT_SCHEDULE_INTERVAL_SECONDS_MIN ||
    payload.intervalSeconds > PROJECT_SCHEDULE_INTERVAL_SECONDS_MAX
  ) {
    return false;
  }
  if (typeof payload.enabled !== 'boolean') return false;
  if (typeof payload.requestId !== 'string' || payload.requestId.trim() !== rec.requestId.trim()) {
    return false;
  }
  return true;
}

export function loadPendingScheduleCreateStorage(
  storage: Storage,
  userId: string,
): StoredPendingScheduleCreateSubmission[] {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return [];
  try {
    const raw = storage.getItem(PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX + cleanUserId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > PROJECT_SCHEDULE_PENDING_MAX_ENTRIES) {
      return [];
    }
    const valid: StoredPendingScheduleCreateSubmission[] = [];
    for (const entry of parsed) {
      if (!isValidStoredPendingScheduleCreate(entry, cleanUserId)) continue;
      const requestId = entry.requestId.trim();
      const normalizedPayload = buildCreateProjectSchedulePayload({
        taskId: entry.payload.taskId,
        requirementVersion: entry.payload.requirementVersion,
        prompt: entry.payload.prompt,
        maxTurns: entry.payload.maxTurns,
        intervalSeconds: entry.payload.intervalSeconds,
        enabled: entry.payload.enabled,
        requestId,
      });
      valid.push({
        userId: cleanUserId,
        projectId: entry.projectId.trim(),
        requestId,
        fingerprint: scheduleCreateInputFingerprint(normalizedPayload),
        payload: normalizedPayload,
        createdAt: entry.createdAt,
      });
    }
    return valid;
  } catch {
    return [];
  }
}

export function savePendingScheduleCreateStorage(
  storage: Storage,
  userId: string,
  entries: StoredPendingScheduleCreateSubmission[],
): void {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return;
  const key = PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX + cleanUserId;
  if (entries.length === 0) {
    storage.removeItem(key);
    return;
  }
  const bounded = [...entries]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, PROJECT_SCHEDULE_PENDING_MAX_ENTRIES);
  storage.setItem(key, JSON.stringify(bounded));
}

export function loadPendingScheduleCreateForProject(
  storage: Storage,
  userId: string,
  projectId: string,
): PendingScheduleCreateSubmission | null {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId) return null;
  const entries = loadPendingScheduleCreateStorage(storage, userId);
  const match = entries.find((entry) => entry.projectId === cleanProjectId);
  if (!match) return null;
  return {
    requestId: match.requestId,
    fingerprint: match.fingerprint,
    payload: match.payload,
    uncertain: true,
  };
}

export function upsertPendingScheduleCreateForProject(
  storage: Storage,
  userId: string,
  projectId: string,
  submission: PendingScheduleCreateSubmission,
  nowMs: number = Date.now(),
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanRequestId = submission.requestId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanRequestId) return;
  const normalizedPayload = buildCreateProjectSchedulePayload({
    ...submission.payload,
    requestId: cleanRequestId,
  });
  const existing = loadPendingScheduleCreateStorage(storage, cleanUserId).filter(
    (entry) => entry.projectId !== cleanProjectId,
  );
  existing.unshift({
    userId: cleanUserId,
    projectId: cleanProjectId,
    requestId: cleanRequestId,
    fingerprint: scheduleCreateInputFingerprint(normalizedPayload),
    payload: normalizedPayload,
    createdAt: nowMs,
  });
  savePendingScheduleCreateStorage(storage, cleanUserId, existing);
}

export function removePendingScheduleCreateForProject(
  storage: Storage,
  userId: string,
  projectId: string,
  expectedRequestId?: string,
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  if (!cleanUserId || !cleanProjectId) return;
  const existing = loadPendingScheduleCreateStorage(storage, cleanUserId);
  const expected = expectedRequestId?.trim();
  const next = existing.filter((entry) => {
    if (entry.projectId !== cleanProjectId) {
      return true;
    }
    if (expected && entry.requestId !== expected) {
      return true;
    }
    return false;
  });
  if (next.length !== existing.length) {
    savePendingScheduleCreateStorage(storage, cleanUserId, next);
  }
}

export function clearPendingScheduleCreateStorage(storage: Storage, userId?: string): void {
  const cleanUserId = userId?.trim();
  if (cleanUserId) {
    storage.removeItem(PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX + cleanUserId);
    return;
  }
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (key?.startsWith(PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX)) {
      storage.removeItem(key);
    }
  }
}

export function clearPendingScheduleCreateStorageExcept(
  storage: Storage,
  keepUserId?: string | null,
): boolean {
  const cleanKeep = typeof keepUserId === 'string' ? keepUserId.trim() : '';
  const keepKey = cleanKeep ? PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX + cleanKeep : '';
  let keys: Array<string | null> = [];
  try {
    keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  } catch {
    return false;
  }
  let foundForeign = false;
  for (const key of keys) {
    if (key?.startsWith(PROJECT_SCHEDULE_CREATE_PENDING_STORAGE_PREFIX) && key !== keepKey) {
      foundForeign = true;
      try {
        storage.removeItem(key);
      } catch {
        // Continue clearing any remaining keys when one removal fails.
      }
    }
  }
  return foundForeign;
}

// Run-now idempotent submission & account-scoped sessionStorage persistence.

/**
 * Prepares a run-now submission against expectedRevision:
 * reuses the pending requestId + expectedRevision when the pending entry matches
 * expectedRevision; generates a fresh psrn_ key when no matching pending entry exists.
 */
export function prepareScheduleRunNowSubmission(
  expectedRevision: number,
  pending: PendingScheduleRunNowSubmission | null,
  idFactory: () => string = generateScheduleRunNowRequestId,
): PendingScheduleRunNowSubmission {
  if (
    pending &&
    pending.expectedRevision === expectedRevision &&
    pending.requestId.trim()
  ) {
    const requestId = pending.requestId.trim();
    return {
      requestId,
      expectedRevision: pending.expectedRevision,
      payload: buildRunProjectScheduleNowPayload({
        requestId,
        expectedRevision: pending.expectedRevision,
      }),
      uncertain: false,
    };
  }
  const requestId = idFactory().trim();
  const payload = buildRunProjectScheduleNowPayload({
    requestId,
    expectedRevision,
  });
  return {
    requestId,
    expectedRevision,
    payload,
    uncertain: false,
  };
}

/**
 * Explicitly replays an uncertain run-now submission using its exact captured
 * (requestId, expectedRevision) tuple, even if the schedule revision has since advanced.
 * If the Hub already queued that occurrence at the captured revision, it replays 200;
 * otherwise Hub returns 409 PROJECT_SCHEDULE_REVISION_CHANGED without double-queuing.
 */
export function prepareScheduleRunNowReplay(
  pending: PendingScheduleRunNowSubmission | null,
): PendingScheduleRunNowSubmission | null {
  if (!pending) return null;
  const requestId = pending.requestId.trim();
  if (
    !requestId ||
    utf8ByteLength(requestId) > PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES ||
    !Number.isInteger(pending.expectedRevision) ||
    pending.expectedRevision < 1
  ) {
    return null;
  }
  return {
    requestId,
    expectedRevision: pending.expectedRevision,
    payload: buildRunProjectScheduleNowPayload({
      requestId,
      expectedRevision: pending.expectedRevision,
    }),
    uncertain: false,
  };
}

function isValidStoredPendingScheduleRunNow(
  raw: unknown,
  userId: string,
): raw is StoredPendingScheduleRunNowSubmission {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (rec.userId !== userId) return false;
  if (typeof rec.projectId !== 'string' || !rec.projectId.trim()) return false;
  if (typeof rec.scheduleId !== 'string' || !rec.scheduleId.trim()) return false;
  if (
    typeof rec.requestId !== 'string' ||
    !rec.requestId.trim() ||
    utf8ByteLength(rec.requestId.trim()) > PROJECT_SCHEDULE_REQUEST_ID_MAX_BYTES
  ) {
    return false;
  }
  if (
    typeof rec.expectedRevision !== 'number' ||
    !Number.isInteger(rec.expectedRevision) ||
    rec.expectedRevision < 1
  ) {
    return false;
  }
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) return false;
  if (!rec.payload || typeof rec.payload !== 'object' || Array.isArray(rec.payload)) return false;
  const payload = rec.payload as Record<string, unknown>;
  if (typeof payload.requestId !== 'string' || payload.requestId.trim() !== rec.requestId.trim()) {
    return false;
  }
  if (payload.expectedRevision !== rec.expectedRevision) {
    return false;
  }
  return true;
}

export function loadPendingScheduleRunNowStorage(
  storage: Storage,
  userId: string,
): StoredPendingScheduleRunNowSubmission[] {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return [];
  try {
    const raw = storage.getItem(PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX + cleanUserId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > PROJECT_SCHEDULE_PENDING_MAX_ENTRIES) {
      return [];
    }
    const valid: StoredPendingScheduleRunNowSubmission[] = [];
    for (const entry of parsed) {
      if (!isValidStoredPendingScheduleRunNow(entry, cleanUserId)) continue;
      const requestId = entry.requestId.trim();
      const payload = buildRunProjectScheduleNowPayload({
        requestId,
        expectedRevision: entry.expectedRevision,
      });
      valid.push({
        userId: cleanUserId,
        projectId: entry.projectId.trim(),
        scheduleId: entry.scheduleId.trim(),
        requestId,
        expectedRevision: entry.expectedRevision,
        payload,
        createdAt: entry.createdAt,
      });
    }
    return valid;
  } catch {
    return [];
  }
}

export function savePendingScheduleRunNowStorage(
  storage: Storage,
  userId: string,
  entries: StoredPendingScheduleRunNowSubmission[],
): void {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return;
  const key = PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX + cleanUserId;
  if (entries.length === 0) {
    storage.removeItem(key);
    return;
  }
  const bounded = [...entries]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, PROJECT_SCHEDULE_PENDING_MAX_ENTRIES);
  storage.setItem(key, JSON.stringify(bounded));
}

export function loadPendingScheduleRunNowMapForProject(
  storage: Storage,
  userId: string,
  projectId: string,
): Record<string, PendingScheduleRunNowSubmission> {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId) return {};
  const entries = loadPendingScheduleRunNowStorage(storage, userId);
  const out: Record<string, PendingScheduleRunNowSubmission> = {};
  for (const entry of entries) {
    if (entry.projectId !== cleanProjectId) continue;
    if (out[entry.scheduleId]) continue;
    out[entry.scheduleId] = {
      requestId: entry.requestId,
      expectedRevision: entry.expectedRevision,
      payload: entry.payload,
      uncertain: true,
    };
  }
  return out;
}

export function loadPendingScheduleRunNowForSchedule(
  storage: Storage,
  userId: string,
  projectId: string,
  scheduleId: string,
): PendingScheduleRunNowSubmission | null {
  const cleanProjectId = projectId.trim();
  const cleanScheduleId = scheduleId.trim();
  if (!cleanProjectId || !cleanScheduleId) return null;
  const entries = loadPendingScheduleRunNowStorage(storage, userId);
  const match = entries.find(
    (entry) => entry.projectId === cleanProjectId && entry.scheduleId === cleanScheduleId,
  );
  if (!match) return null;
  return {
    requestId: match.requestId,
    expectedRevision: match.expectedRevision,
    payload: match.payload,
    uncertain: true,
  };
}

export function upsertPendingScheduleRunNowForSchedule(
  storage: Storage,
  userId: string,
  projectId: string,
  scheduleId: string,
  submission: PendingScheduleRunNowSubmission,
  nowMs: number = Date.now(),
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanScheduleId = scheduleId.trim();
  const cleanRequestId = submission.requestId.trim();
  if (
    !cleanUserId ||
    !cleanProjectId ||
    !cleanScheduleId ||
    !cleanRequestId ||
    !Number.isInteger(submission.expectedRevision) ||
    submission.expectedRevision < 1
  ) {
    return;
  }
  const existing = loadPendingScheduleRunNowStorage(storage, cleanUserId).filter(
    (entry) => !(entry.projectId === cleanProjectId && entry.scheduleId === cleanScheduleId),
  );
  existing.unshift({
    userId: cleanUserId,
    projectId: cleanProjectId,
    scheduleId: cleanScheduleId,
    requestId: cleanRequestId,
    expectedRevision: submission.expectedRevision,
    payload: buildRunProjectScheduleNowPayload({
      requestId: cleanRequestId,
      expectedRevision: submission.expectedRevision,
    }),
    createdAt: nowMs,
  });
  savePendingScheduleRunNowStorage(storage, cleanUserId, existing);
}

export function removePendingScheduleRunNowForSchedule(
  storage: Storage,
  userId: string,
  projectId: string,
  scheduleId: string,
  expectedRequestId?: string,
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanScheduleId = scheduleId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanScheduleId) return;
  const existing = loadPendingScheduleRunNowStorage(storage, cleanUserId);
  const expected = expectedRequestId?.trim();
  const next = existing.filter((entry) => {
    if (entry.projectId !== cleanProjectId || entry.scheduleId !== cleanScheduleId) {
      return true;
    }
    if (expected && entry.requestId !== expected) {
      return true;
    }
    return false;
  });
  if (next.length !== existing.length) {
    savePendingScheduleRunNowStorage(storage, cleanUserId, next);
  }
}

export function clearPendingScheduleRunNowStorage(storage: Storage, userId?: string): void {
  const cleanUserId = userId?.trim();
  if (cleanUserId) {
    storage.removeItem(PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX + cleanUserId);
    return;
  }
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (key?.startsWith(PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX)) {
      storage.removeItem(key);
    }
  }
}

export function clearPendingScheduleRunNowStorageExcept(
  storage: Storage,
  keepUserId?: string | null,
): boolean {
  const cleanKeep = typeof keepUserId === 'string' ? keepUserId.trim() : '';
  const keepKey = cleanKeep ? PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX + cleanKeep : '';
  let keys: Array<string | null> = [];
  try {
    keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  } catch {
    return false;
  }
  let foundForeign = false;
  for (const key of keys) {
    if (key?.startsWith(PROJECT_SCHEDULE_RUN_NOW_PENDING_STORAGE_PREFIX) && key !== keepKey) {
      foundForeign = true;
      try {
        storage.removeItem(key);
      } catch {
        // Continue clearing any remaining keys when one removal fails.
      }
    }
  }
  return foundForeign;
}

/**
 * Unified logout/session-cleanup helper: clears BOTH pending create and pending
 * run-now schedule entries (either for one userId or for every user).
 */
export function clearPendingScheduleStorage(storage: Storage, userId?: string): void {
  clearPendingScheduleCreateStorage(storage, userId);
  clearPendingScheduleRunNowStorage(storage, userId);
}

export function clearPendingScheduleStorageExcept(
  storage: Storage,
  keepUserId?: string | null,
): boolean {
  const removedCreate = clearPendingScheduleCreateStorageExcept(storage, keepUserId);
  const removedRunNow = clearPendingScheduleRunNowStorageExcept(storage, keepUserId);
  return removedCreate || removedRunNow;
}

// Friendly interval conversion & formatting helpers.

const INTERVAL_UNIT_MULTIPLIER: Record<ScheduleIntervalUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
};

export function intervalToFriendlyParts(intervalSeconds: number): ScheduleIntervalParts {
  if (!Number.isFinite(intervalSeconds) || !Number.isInteger(intervalSeconds) || intervalSeconds < 1) {
    return { value: 0, unit: 'seconds' };
  }
  if (intervalSeconds >= 3600 && intervalSeconds % 3600 === 0) {
    return { value: intervalSeconds / 3600, unit: 'hours' };
  }
  if (intervalSeconds >= 60 && intervalSeconds % 60 === 0) {
    return { value: intervalSeconds / 60, unit: 'minutes' };
  }
  return { value: intervalSeconds, unit: 'seconds' };
}

export function friendlyIntervalToSeconds(
  value: number | string,
  unit: ScheduleIntervalUnit,
): number {
  const multiplier = INTERVAL_UNIT_MULTIPLIER[unit];
  if (!multiplier) {
    return Number.NaN;
  }
  let parsed: number;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return Number.NaN;
    }
    parsed = Number(trimmed);
  } else if (typeof value === 'number') {
    parsed = value;
  } else {
    return Number.NaN;
  }
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return Number.NaN;
  }
  const total = parsed * multiplier;
  if (!Number.isSafeInteger(total) || total < PROJECT_SCHEDULE_INTERVAL_SECONDS_MIN) {
    return Number.NaN;
  }
  return total;
}

export function formatScheduleInterval(
  intervalSeconds: number,
  language: 'en' | 'zh',
): string {
  if (!Number.isFinite(intervalSeconds) || !Number.isInteger(intervalSeconds) || intervalSeconds < 1) {
    return '';
  }
  const { value, unit } = intervalToFriendlyParts(intervalSeconds);
  if (language === 'zh') {
    if (unit === 'hours') {
      return `每 ${value} 小时 (${intervalSeconds} 秒)`;
    }
    if (unit === 'minutes') {
      return `每 ${value} 分钟 (${intervalSeconds} 秒)`;
    }
    return `每 ${value} 秒`;
  }
  if (unit === 'hours') {
    const unitWord = value === 1 ? 'hour' : 'hours';
    return `Every ${value.toLocaleString('en-US')} ${unitWord} (${intervalSeconds.toLocaleString('en-US')}s)`;
  }
  if (unit === 'minutes') {
    const unitWord = value === 1 ? 'minute' : 'minutes';
    return `Every ${value.toLocaleString('en-US')} ${unitWord} (${intervalSeconds.toLocaleString('en-US')}s)`;
  }
  const unitWord = value === 1 ? 'second' : 'seconds';
  return `Every ${value.toLocaleString('en-US')} ${unitWord}`;
}

export function formatScheduleTimestamp(
  unixSeconds: number | undefined,
  language: 'en' | 'zh',
): string {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return '';
  }
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  try {
    if (language === 'zh') {
      return new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(date);
    }
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    const iso = date.toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
  }
}

// Domain predicates & editor draft / patch / conflict-safe refresh helpers.

export function taskCurrentRequirementVersion(
  task: Pick<ProjectTask, 'requirementVersion'> | null | undefined,
): number {
  return typeof task?.requirementVersion === 'number' &&
    Number.isInteger(task.requirementVersion) &&
    task.requirementVersion >= 0
    ? task.requirementVersion
    : 0;
}

export function isScheduleRequirementDrifted(
  schedule: Pick<ProjectSchedule, 'requirementVersion'> | null | undefined,
  task: Pick<ProjectTask, 'requirementVersion'> | null | undefined,
): boolean {
  return Boolean(
    schedule && task && schedule.requirementVersion !== taskCurrentRequirementVersion(task),
  );
}

export function isOccurrenceCancelable(
  occ: Pick<ProjectScheduleOccurrence, 'state'> | null | undefined,
): boolean {
  return Boolean(occ && (occ.state === 'pending' || occ.state === 'deferred'));
}

export function isManualOccurrence(
  occ: Pick<ProjectScheduleOccurrence, 'scheduledAt'> | null | undefined,
): boolean {
  return Boolean(occ && !(typeof occ.scheduledAt === 'number' && occ.scheduledAt > 0));
}

export function createScheduleEditDraft(
  schedule: ProjectSchedule,
  task?: Pick<ProjectTask, 'requirementVersion'> | null,
): ScheduleEditDraft {
  const parts = intervalToFriendlyParts(schedule.intervalSeconds);
  return {
    prompt: schedule.prompt,
    maxTurns: schedule.maxTurns,
    intervalValue: parts.value,
    intervalUnit: parts.unit,
    enabled: Boolean(schedule.enabled),
    adoptRequirementVersion: false,
    targetRequirementVersion: task ? taskCurrentRequirementVersion(task) : schedule.requirementVersion,
  };
}

export function isScheduleEditDraftDirty(
  current: ProjectSchedule,
  draft: ScheduleEditDraft,
): boolean {
  if (draft.prompt.trim() !== current.prompt.trim()) {
    return true;
  }
  if (draft.maxTurns !== current.maxTurns) {
    return true;
  }
  const intervalSeconds = friendlyIntervalToSeconds(draft.intervalValue, draft.intervalUnit);
  if (intervalSeconds !== current.intervalSeconds) {
    return true;
  }
  if (Boolean(draft.enabled) !== Boolean(current.enabled)) {
    return true;
  }
  if (
    draft.adoptRequirementVersion === true &&
    draft.targetRequirementVersion !== current.requirementVersion
  ) {
    return true;
  }
  return false;
}

/**
 * Builds a strict PATCH payload from an editor draft.
 * NEVER implicitly changes requirementVersion: `requirementVersion` is included ONLY
 * when `draft.adoptRequirementVersion === true` AND `draft.targetRequirementVersion !== current.requirementVersion`.
 */
export function buildSchedulePatchFromDraft(
  current: ProjectSchedule,
  draft: ScheduleEditDraft,
): UpdateProjectSchedulePayload {
  const patch: UpdateProjectScheduleInput = {
    expectedRevision: current.revision,
  };
  const nextPrompt = draft.prompt.trim();
  if (nextPrompt !== current.prompt.trim()) {
    patch.prompt = nextPrompt;
  }
  if (draft.maxTurns !== current.maxTurns) {
    patch.maxTurns = draft.maxTurns;
  }
  const nextIntervalSeconds = friendlyIntervalToSeconds(draft.intervalValue, draft.intervalUnit);
  if (nextIntervalSeconds !== current.intervalSeconds) {
    patch.intervalSeconds = nextIntervalSeconds;
  }
  const nextEnabled = Boolean(draft.enabled);
  if (nextEnabled !== Boolean(current.enabled)) {
    patch.enabled = nextEnabled;
  }
  if (
    draft.adoptRequirementVersion === true &&
    draft.targetRequirementVersion !== current.requirementVersion
  ) {
    patch.requirementVersion = draft.targetRequirementVersion;
  }
  return buildUpdateProjectSchedulePayload(patch);
}

export function validateScheduleEditDraft(
  current: ProjectSchedule,
  draft: ScheduleEditDraft,
): ProjectScheduleValidationCode | null {
  const patch = buildSchedulePatchFromDraft(current, draft);
  return validateUpdateProjectScheduleInput(patch, { requireChanges: true });
}

function scheduleEditableStateChanged(a: ProjectSchedule, b: ProjectSchedule): boolean {
  return (
    a.revision !== b.revision ||
    a.enabled !== b.enabled ||
    a.requirementVersion !== b.requirementVersion ||
    a.prompt !== b.prompt ||
    a.maxTurns !== b.maxTurns ||
    a.intervalSeconds !== b.intervalSeconds
  );
}

/**
 * Reconciles a background server refresh against an open schedule editor without
 * clobbering unsaved edits or silently discarding conflict state:
 * - When untouched (`!dirty && !conflict`), syncs schedule & draft cleanly to `latestSchedule`.
 * - When dirty or conflicted, preserves `draft` intact. If the server revision/fields
 *   advanced while editing, anchors `schedule` at `currentSchedule` (so `expectedRevision`
 *   cannot silently bypass optimistic concurrency) and marks `conflict: true` +
 *   `serverChangedWhileEditing: true`.
 */
export function resolveScheduleServerRefreshForEditor(
  currentSchedule: ProjectSchedule | null,
  latestSchedule: ProjectSchedule | null,
  draft: ScheduleEditDraft | null,
  dirty: boolean,
  conflict: boolean,
  task?: Pick<ProjectTask, 'requirementVersion'> | null,
): ScheduleEditorRefreshResolution {
  if (!latestSchedule) {
    if (dirty || conflict) {
      return {
        schedule: currentSchedule,
        latestServerSchedule: null,
        draft,
        dirty,
        conflict,
        serverChangedWhileEditing: false,
        synced: false,
      };
    }
    return {
      schedule: null,
      latestServerSchedule: null,
      draft: null,
      dirty: false,
      conflict: false,
      serverChangedWhileEditing: false,
      synced: true,
    };
  }

  if (!currentSchedule) {
    if (dirty && draft) {
      return {
        schedule: latestSchedule,
        latestServerSchedule: latestSchedule,
        draft,
        dirty: true,
        conflict,
        serverChangedWhileEditing: false,
        synced: false,
      };
    }
    return {
      schedule: latestSchedule,
      latestServerSchedule: latestSchedule,
      draft: createScheduleEditDraft(latestSchedule, task),
      dirty: false,
      conflict: false,
      serverChangedWhileEditing: false,
      synced: true,
    };
  }

  if (currentSchedule.id !== latestSchedule.id) {
    if (dirty || conflict) {
      return {
        schedule: currentSchedule,
        latestServerSchedule: latestSchedule,
        draft,
        dirty,
        conflict,
        serverChangedWhileEditing: false,
        synced: false,
      };
    }
    return {
      schedule: latestSchedule,
      latestServerSchedule: latestSchedule,
      draft: createScheduleEditDraft(latestSchedule, task),
      dirty: false,
      conflict: false,
      serverChangedWhileEditing: false,
      synced: true,
    };
  }

  const serverChanged = scheduleEditableStateChanged(currentSchedule, latestSchedule);

  if (dirty || conflict) {
    return {
      schedule: serverChanged || conflict ? currentSchedule : latestSchedule,
      latestServerSchedule: latestSchedule,
      draft,
      dirty,
      conflict: conflict || serverChanged,
      serverChangedWhileEditing: serverChanged,
      synced: false,
    };
  }

  const syncedDraft = createScheduleEditDraft(latestSchedule, task);
  if (!task && draft && currentSchedule.requirementVersion === latestSchedule.requirementVersion) {
    syncedDraft.targetRequirementVersion = draft.targetRequirementVersion;
  }
  return {
    schedule: latestSchedule,
    latestServerSchedule: latestSchedule,
    draft: syncedDraft,
    dirty: false,
    conflict: false,
    serverChangedWhileEditing: false,
    synced: true,
  };
}
