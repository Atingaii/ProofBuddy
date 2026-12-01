import type { Agent } from './types';

export type Project = {
  id: string;
  name: string;
  description: string;
  agentId: string;
  cwd: string;
  createdAt: number;
  archivedAt?: number;
};

export type Requirement = {
  id: string;
  projectId: string;
  title: string;
  currentVersion: number;
  createdAt: number;
};

export type RequirementRevision = {
  requirementId: string;
  version: number;
  specification: string;
  reason: string;
  affectedTaskIds: string[];
  createdAt: number;
};

export type ProjectTaskStatus = 'ready' | 'needs_review' | 'accepted';

export type ProjectTask = {
  id: string;
  projectId: string;
  requirementId?: string;
  requirementVersion?: number;
  title: string;
  goal: string;
  status: ProjectTaskStatus;
  createdAt: number;
  updatedAt: number;
};

export type ProjectListPage = {
  projects: Project[];
  nextBeforeId: string;
};

export type ProjectWorkDetail = {
  project: Project;
  requirements: Requirement[];
  tasks: ProjectTask[];
  nextRequirementBeforeId: string;
  nextTaskBeforeId: string;
};

export type RequirementHistoryDetail = {
  requirement: Requirement;
  revisions: RequirementRevision[];
  nextBeforeVersion: number;
};

export type CreateProjectInput = {
  name: string;
  description: string;
  agentId: string;
  cwd: string;
};

export type CreateRequirementInput = {
  title: string;
  specification: string;
};

export type ReviseRequirementInput = {
  baseVersion: number;
  specification: string;
  reason: string;
  affectedTaskIds: string[];
};

export type CreateProjectTaskInput = {
  title: string;
  goal: string;
  requirementId?: string;
};

export type ProjectWorkRoute =
  | { kind: 'index' }
  | {
      kind: 'project';
      projectId: string;
      requirementId?: string;
      taskId?: string;
      deliveryId?: string;
      scheduleId?: string;
      occurrenceId?: string;
    };

export type ProjectWorkPathOptions = {
  taskId?: string;
  deliveryId?: string;
  scheduleId?: string;
  occurrenceId?: string;
};

export type ProjectWorkErrorCode =
  | 'BAD_REQUEST'
  | 'BAD_PROJECT'
  | 'PROJECT_DIRECTORY_UNAVAILABLE'
  | 'BAD_REQUIREMENT'
  | 'BAD_CURSOR'
  | 'BAD_REVISION'
  | 'BAD_TASK'
  | 'NOT_FOUND'
  | 'PROJECT_ARCHIVED'
  | 'REVISION_CONFLICT'
  | 'STORE_ERROR'
  | string;

export type ProjectWorkValidationCode =
  | 'PROJECT_NAME_REQUIRED'
  | 'PROJECT_NAME_TOO_LONG'
  | 'PROJECT_DESCRIPTION_TOO_LONG'
  | 'PROJECT_MACHINE_REQUIRED'
  | 'PROJECT_DIRECTORY_REQUIRED'
  | 'PROJECT_DIRECTORY_INVALID'
  | 'PROJECT_DIRECTORY_UNAVAILABLE'
  | 'REQUIREMENT_TITLE_REQUIRED'
  | 'REQUIREMENT_TITLE_TOO_LONG'
  | 'REQUIREMENT_SPEC_REQUIRED'
  | 'REQUIREMENT_SPEC_TOO_LONG'
  | 'REVISION_BASE_VERSION_INVALID'
  | 'REVISION_SPEC_REQUIRED'
  | 'REVISION_SPEC_TOO_LONG'
  | 'REVISION_REASON_REQUIRED'
  | 'REVISION_REASON_TOO_LONG'
  | 'REVISION_AFFECTED_TASKS_INVALID'
  | 'REVISION_AFFECTED_TASKS_TOO_MANY'
  | 'REVISION_AFFECTED_TASKS_DUPLICATE'
  | 'REVISION_AFFECTED_TASK_UNRELATED'
  | 'TASK_TITLE_REQUIRED'
  | 'TASK_TITLE_TOO_LONG'
  | 'TASK_GOAL_REQUIRED'
  | 'TASK_GOAL_TOO_LONG';

export const PROJECT_WORK_LIMITS = {
  TITLE_MAX_BYTES: 480,
  TEXT_MAX_BYTES: 32 * 1024,
  REASON_MAX_BYTES: 2560,
  CWD_MAX_BYTES: 4096,
  AFFECTED_TASKS_MAX: 500,
  PAGE_SIZE: 50,
} as const;

const AFFECTED_TASK_ID_MAX_BYTES = 128;

export type ProjectWorkFetchOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
};

export class ProjectWorkApiError<TPayload = Record<string, unknown>> extends Error {
  readonly status: number;
  readonly code?: string;
  readonly payload?: TPayload;

  constructor(message: string, status: number, code?: string, payload?: TPayload) {
    super(message);
    this.name = 'ProjectWorkApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

function normalizeRevision(revision: RequirementRevision): RequirementRevision {
  return {
    ...revision,
    affectedTaskIds: Array.isArray(revision?.affectedTaskIds) ? revision.affectedTaskIds : [],
  };
}

export async function projectWorkFetch<T>(
  path: string,
  options: ProjectWorkFetchOptions = {},
): Promise<T> {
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
    const record = body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
    const code = typeof record?.code === 'string' && record.code.trim() ? record.code.trim() : undefined;
    const message =
      (typeof record?.message === 'string' && record.message.trim()) ||
      code ||
      `HTTP ${res.status}`;
    throw new ProjectWorkApiError(message, res.status, code, record ?? undefined);
  }

  return (body ?? {}) as T;
}

// Strict payload builders: return ONLY backend-accepted keys because Go uses DisallowUnknownFields().

export function buildCreateProjectPayload(input: CreateProjectInput): {
  name: string;
  description: string;
  agentId: string;
  cwd: string;
} {
  return {
    name: input.name.trim(),
    description: input.description.trim(),
    agentId: input.agentId.trim(),
    cwd: input.cwd.trim(),
  };
}

export function buildCreateRequirementPayload(input: CreateRequirementInput): {
  title: string;
  specification: string;
} {
  return {
    title: input.title.trim(),
    specification: input.specification.trim(),
  };
}

export function buildReviseRequirementPayload(input: ReviseRequirementInput): {
  baseVersion: number;
  specification: string;
  reason: string;
  affectedTaskIds: string[];
} {
  const seen = new Set<string>();
  const affectedTaskIds: string[] = [];
  if (Array.isArray(input.affectedTaskIds)) {
    for (const rawId of input.affectedTaskIds) {
      if (typeof rawId !== 'string') continue;
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      affectedTaskIds.push(id);
    }
  }
  return {
    baseVersion: input.baseVersion,
    specification: input.specification.trim(),
    reason: input.reason.trim(),
    affectedTaskIds,
  };
}

export function buildCreateTaskPayload(input: CreateProjectTaskInput): {
  title: string;
  goal: string;
  requirementId?: string;
} {
  const trimmedReqId = typeof input.requirementId === 'string' ? input.requirementId.trim() : '';
  return {
    title: input.title.trim(),
    goal: input.goal.trim(),
    ...(trimmedReqId ? { requirementId: trimmedReqId } : {}),
  };
}

// API functions (8 Project Work endpoints + GET /api/agents).

export async function listProjectMachines(signal?: AbortSignal): Promise<Agent[]> {
  const data = await projectWorkFetch<{ agents?: Agent[] }>('/api/agents', { signal });
  return Array.isArray(data.agents) ? data.agents : [];
}

export async function listProjects(beforeId?: string, signal?: AbortSignal): Promise<ProjectListPage> {
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const data = await projectWorkFetch<Partial<ProjectListPage>>(
    qs ? `/api/projects?${qs}` : '/api/projects',
    { signal },
  );
  return {
    projects: Array.isArray(data.projects) ? data.projects : [],
    nextBeforeId: typeof data.nextBeforeId === 'string' ? data.nextBeforeId : '',
  };
}

export async function createProject(input: CreateProjectInput, signal?: AbortSignal): Promise<Project> {
  const data = await projectWorkFetch<{ project: Project }>('/api/projects', {
    method: 'POST',
    body: buildCreateProjectPayload(input),
    signal,
  });
  return data.project;
}

export async function getProjectWork(
  projectId: string,
  cursors?: { requirementBeforeId?: string; taskBeforeId?: string },
  signal?: AbortSignal,
): Promise<ProjectWorkDetail> {
  const params = new URLSearchParams();
  const reqCursor = cursors?.requirementBeforeId?.trim();
  const taskCursor = cursors?.taskBeforeId?.trim();
  if (reqCursor) params.set('requirementBeforeId', reqCursor);
  if (taskCursor) params.set('taskBeforeId', taskCursor);
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(projectId)}`;
  const data = await projectWorkFetch<ProjectWorkDetail>(qs ? `${basePath}?${qs}` : basePath, { signal });
  return {
    project: data.project,
    requirements: Array.isArray(data.requirements) ? data.requirements : [],
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    nextRequirementBeforeId: typeof data.nextRequirementBeforeId === 'string' ? data.nextRequirementBeforeId : '',
    nextTaskBeforeId: typeof data.nextTaskBeforeId === 'string' ? data.nextTaskBeforeId : '',
  };
}

export async function archiveProject(projectId: string, signal?: AbortSignal): Promise<Project> {
  const data = await projectWorkFetch<{ project: Project }>(
    `/api/projects/${encodeURIComponent(projectId)}/archive`,
    { method: 'POST', signal },
  );
  return data.project;
}

export async function createRequirement(
  projectId: string,
  input: CreateRequirementInput,
  signal?: AbortSignal,
): Promise<{ requirement: Requirement; revision: RequirementRevision }> {
  const data = await projectWorkFetch<{ requirement: Requirement; revision: RequirementRevision }>(
    `/api/projects/${encodeURIComponent(projectId)}/requirements`,
    {
      method: 'POST',
      body: buildCreateRequirementPayload(input),
      signal,
    },
  );
  return {
    requirement: data.requirement,
    revision: normalizeRevision(data.revision),
  };
}

export async function getRequirementHistory(
  projectId: string,
  requirementId: string,
  beforeVersion?: number,
  signal?: AbortSignal,
): Promise<RequirementHistoryDetail> {
  const params = new URLSearchParams();
  if (typeof beforeVersion === 'number' && Number.isInteger(beforeVersion) && beforeVersion >= 1) {
    params.set('beforeVersion', String(beforeVersion));
  }
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(projectId)}/requirements/${encodeURIComponent(requirementId)}`;
  const data = await projectWorkFetch<RequirementHistoryDetail>(qs ? `${basePath}?${qs}` : basePath, { signal });
  return {
    requirement: data.requirement,
    revisions: Array.isArray(data.revisions) ? data.revisions.map(normalizeRevision) : [],
    nextBeforeVersion:
      typeof data.nextBeforeVersion === 'number' && Number.isInteger(data.nextBeforeVersion) && data.nextBeforeVersion > 0
        ? data.nextBeforeVersion
        : 0,
  };
}

export async function reviseRequirement(
  projectId: string,
  requirementId: string,
  input: ReviseRequirementInput,
  signal?: AbortSignal,
): Promise<RequirementRevision> {
  const data = await projectWorkFetch<{ revision: RequirementRevision }>(
    `/api/projects/${encodeURIComponent(projectId)}/requirements/${encodeURIComponent(requirementId)}/revisions`,
    {
      method: 'POST',
      body: buildReviseRequirementPayload(input),
      signal,
    },
  );
  return normalizeRevision(data.revision);
}

export async function createProjectTask(
  projectId: string,
  input: CreateProjectTaskInput,
  signal?: AbortSignal,
): Promise<ProjectTask> {
  const data = await projectWorkFetch<{ task: ProjectTask }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks`,
    {
      method: 'POST',
      body: buildCreateTaskPayload(input),
      signal,
    },
  );
  return data.task;
}

// Pure helpers (zero React/DOM dependencies).

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export function utf8ByteLength(value: string): number {
  if (!value) return 0;
  if (utf8Encoder) {
    return utf8Encoder.encode(value).length;
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isCleanAbsolutePath(value: string): boolean {
  if (!value || !value.startsWith('/')) return false;
  if (value.includes('\0')) return false;
  if (utf8ByteLength(value) > PROJECT_WORK_LIMITS.CWD_MAX_BYTES) return false;
  if (value === '/') return true;
  if (value.endsWith('/')) return false;
  const segments = value.slice(1).split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return false;
    }
  }
  return true;
}

export function directoryBasename(cwd: string): string {
  const trimmed = cwd.trim();
  if (!trimmed) return '';
  if (/^\/+$/.test(trimmed)) return '/';
  const normalized = trimmed.replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function machineReportedDirs(agent?: Pick<Agent, 'workingDirs'> | null): string[] {
  const dirs = agent?.workingDirs;
  if (!Array.isArray(dirs) || dirs.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of dirs) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function isProjectArchived(project?: Pick<Project, 'archivedAt'> | null): boolean {
  return Boolean(project?.archivedAt && project.archivedAt > 0);
}

export function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  if (incoming.length === 0) return existing.slice();
  const result = existing.slice();
  const indexById = new Map<string, number>();
  for (let i = 0; i < result.length; i += 1) {
    indexById.set(result[i].id, i);
  }
  for (const item of incoming) {
    const idx = indexById.get(item.id);
    if (idx !== undefined) {
      result[idx] = item;
    } else {
      indexById.set(item.id, result.length);
      result.push(item);
    }
  }
  return result;
}

export function mergePageAfterCursor<T extends { id: string }>(
  existing: T[],
  cursor: string,
  page: T[],
): T[] {
  if (page.length === 0) return existing;
  const cursorIndex = existing.findIndex((item) => item.id === cursor);
  if (cursorIndex < 0 || cursorIndex === existing.length - 1) {
    return mergeById(existing, page);
  }

  // A first-page refresh can leave cached rows beyond the next server cursor.
  const merged = mergeById(existing.slice(0, cursorIndex + 1), page);
  const mergedIds = new Set(merged.map((item) => item.id));
  return merged.concat(existing.slice(cursorIndex + 1).filter((item) => !mergedIds.has(item.id)));
}

export function prependOrReplaceById<T extends { id: string }>(existing: T[], item: T): T[] {
  const idx = existing.findIndex((entry) => entry.id === item.id);
  if (idx >= 0) {
    const next = existing.slice();
    next[idx] = item;
    return next;
  }
  return [item, ...existing];
}

export type PaginatedFirstPageMergeResult<T> = {
  items: T[];
  nextBeforeId: string;
};

/**
 * Merges a refreshed first page into an existing newest-first paginated list while
 * preserving visited items and cursor state—including when exactly one full page was
 * loaded and newer items shifted its tail beyond page 1.
 */
export function mergeFirstPageRefresh<T extends { id: string }>(
  prevItems: readonly T[],
  prevNextBeforeId: string,
  freshItems: readonly T[],
  freshNextBeforeId: string,
): PaginatedFirstPageMergeResult<T> {
  if (prevItems.length === 0) {
    return {
      items: freshItems.slice(),
      nextBeforeId: freshNextBeforeId,
    };
  }
  if (freshItems.length === 0) {
    if (!freshNextBeforeId) {
      return {
        items: [],
        nextBeforeId: '',
      };
    }
    return {
      items: prevItems.slice(),
      nextBeforeId: prevNextBeforeId || freshNextBeforeId,
    };
  }

  const prevIds = new Set<string>();
  for (const item of prevItems) {
    prevIds.add(item.id);
  }

  const mergedItems: T[] = [];
  const seenIds = new Set<string>();
  for (const item of freshItems) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    mergedItems.push(item);
  }

  let preservedOlderCount = 0;
  for (const item of prevItems) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    mergedItems.push(item);
    preservedOlderCount += 1;
  }

  if (preservedOlderCount === 0) {
    return {
      items: mergedItems,
      nextBeforeId: freshNextBeforeId,
    };
  }

  const freshTailId = freshItems[freshItems.length - 1].id;
  const freshOverlapsPrev =
    prevIds.has(freshTailId) || (Boolean(freshNextBeforeId) && prevIds.has(freshNextBeforeId));

  return {
    items: mergedItems,
    nextBeforeId: freshOverlapsPrev ? prevNextBeforeId : freshNextBeforeId,
  };
}

export function mergeRevisionsByVersion(
  existing: RequirementRevision[],
  incoming: RequirementRevision[],
): RequirementRevision[] {
  const byVersion = new Map<number, RequirementRevision>();
  for (const rev of existing) {
    byVersion.set(rev.version, rev);
  }
  for (const rev of incoming) {
    byVersion.set(rev.version, rev);
  }
  return Array.from(byVersion.values()).sort((a, b) => b.version - a.version);
}

export function tasksForRequirement(tasks: ProjectTask[], requirementId: string): ProjectTask[] {
  const target = requirementId.trim();
  if (!target) return [];
  return tasks.filter((task) => task.requirementId === target);
}

export function standaloneTasks(tasks: ProjectTask[]): ProjectTask[] {
  return tasks.filter((task) => !task.requirementId);
}

export function sanitizeAffectedTaskIds(
  selectedIds: string[],
  requirementTasks: ProjectTask[],
): string[] {
  const allowed = new Set<string>();
  for (const task of requirementTasks) {
    if (task.id) allowed.add(task.id);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawId of selectedIds) {
    if (typeof rawId !== 'string') continue;
    const id = rawId.trim();
    if (!id || utf8ByteLength(id) > AFFECTED_TASK_ID_MAX_BYTES || !allowed.has(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(id);
    if (out.length >= PROJECT_WORK_LIMITS.AFFECTED_TASKS_MAX) {
      break;
    }
  }
  return out;
}

function safeDecodeURIComponent(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parseProjectWorkQuery(rawSearch: string): {
  taskId?: string;
  deliveryId?: string;
  scheduleId?: string;
  occurrenceId?: string;
} {
  if (!rawSearch) return {};
  const params = new URLSearchParams(rawSearch);
  const taskId = params.get('task')?.trim() || params.get('taskId')?.trim() || '';
  const deliveryId = params.get('delivery')?.trim() || params.get('deliveryId')?.trim() || '';
  const scheduleId = params.get('schedule')?.trim() || params.get('scheduleId')?.trim() || '';
  const occurrenceId =
    params.get('occurrence')?.trim() || params.get('occurrenceId')?.trim() || '';
  return {
    ...(taskId ? { taskId } : {}),
    ...(deliveryId ? { deliveryId } : {}),
    ...(scheduleId ? { scheduleId } : {}),
    ...(occurrenceId ? { occurrenceId } : {}),
  };
}

export function parseProjectWorkPath(path: string): ProjectWorkRoute {
  const withoutHash = path.split('#', 1)[0];
  const queryIdx = withoutHash.indexOf('?');
  const rawPathname = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
  const rawSearch = queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : '';
  const cleanPath = rawPathname.replace(/\/+$/, '');
  const segments = cleanPath.split('/').filter(Boolean);
  if (segments[0] !== 'work') {
    return { kind: 'index' };
  }
  const query = parseProjectWorkQuery(rawSearch);
  if (segments.length === 1) {
    if (rawSearch) {
      const params = new URLSearchParams(rawSearch);
      const queryProjectId = params.get('projectId')?.trim() || params.get('project')?.trim() || '';
      if (queryProjectId) {
        return { kind: 'project', projectId: queryProjectId, ...query };
      }
    }
    return { kind: 'index' };
  }
  if (segments.length === 3 && segments[1] === 'projects') {
    const projectId = safeDecodeURIComponent(segments[2]).trim();
    if (projectId) {
      return { kind: 'project', projectId, ...query };
    }
  }
  if (segments.length === 5 && segments[1] === 'projects' && segments[3] === 'requirements') {
    const projectId = safeDecodeURIComponent(segments[2]).trim();
    const requirementId = safeDecodeURIComponent(segments[4]).trim();
    if (projectId && requirementId) {
      return { kind: 'project', projectId, requirementId, ...query };
    }
    if (projectId) {
      return { kind: 'project', projectId, ...query };
    }
  }
  if (segments.length === 5 && segments[1] === 'projects' && segments[3] === 'tasks') {
    const projectId = safeDecodeURIComponent(segments[2]).trim();
    const taskId = safeDecodeURIComponent(segments[4]).trim();
    if (projectId && taskId) {
      return { kind: 'project', projectId, ...query, taskId };
    }
    if (projectId) {
      return { kind: 'project', projectId, ...query };
    }
  }
  return { kind: 'index' };
}

export function buildProjectWorkPath(
  projectId?: string,
  requirementId?: string,
  options?: ProjectWorkPathOptions,
): string {
  const cleanProjectId = projectId?.trim();
  if (!cleanProjectId) return '/work';
  const cleanRequirementId = requirementId?.trim();
  const base = cleanRequirementId
    ? `/work/projects/${encodeURIComponent(cleanProjectId)}/requirements/${encodeURIComponent(cleanRequirementId)}`
    : `/work/projects/${encodeURIComponent(cleanProjectId)}`;
  const queryParts: string[] = [];
  const cleanTaskId = options?.taskId?.trim();
  const cleanDeliveryId = options?.deliveryId?.trim();
  const cleanScheduleId = options?.scheduleId?.trim();
  const cleanOccurrenceId = options?.occurrenceId?.trim();
  if (cleanTaskId) queryParts.push(`task=${encodeURIComponent(cleanTaskId)}`);
  if (cleanDeliveryId) queryParts.push(`delivery=${encodeURIComponent(cleanDeliveryId)}`);
  if (cleanScheduleId) queryParts.push(`schedule=${encodeURIComponent(cleanScheduleId)}`);
  if (cleanOccurrenceId) queryParts.push(`occurrence=${encodeURIComponent(cleanOccurrenceId)}`);
  return queryParts.length > 0 ? `${base}?${queryParts.join('&')}` : base;
}

export function buildProjectTaskWorkPath(
  projectId: string,
  taskId?: string,
  options?: { deliveryId?: string },
): string {
  const cleanProjectId = projectId?.trim();
  if (!cleanProjectId) return '/work';
  const cleanTaskId = taskId?.trim();
  const cleanDeliveryId = options?.deliveryId?.trim();
  if (!cleanTaskId) {
    return buildProjectWorkPath(
      cleanProjectId,
      undefined,
      cleanDeliveryId ? { deliveryId: cleanDeliveryId } : undefined,
    );
  }
  const base = `/work/projects/${encodeURIComponent(cleanProjectId)}/tasks/${encodeURIComponent(cleanTaskId)}`;
  return cleanDeliveryId ? `${base}?delivery=${encodeURIComponent(cleanDeliveryId)}` : base;
}

// Validation helpers mirroring Go backend constraints in internal/hub/project_work.go.

export function validateCreateProjectInput(
  input: CreateProjectInput,
  reportedDirs: string[],
): ProjectWorkValidationCode | null {
  const name = input.name.trim();
  const description = input.description.trim();
  const agentId = input.agentId.trim();
  const cwd = input.cwd.trim();

  if (!name) return 'PROJECT_NAME_REQUIRED';
  if (utf8ByteLength(name) > PROJECT_WORK_LIMITS.TITLE_MAX_BYTES) return 'PROJECT_NAME_TOO_LONG';
  if (utf8ByteLength(description) > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES) return 'PROJECT_DESCRIPTION_TOO_LONG';
  if (!agentId) return 'PROJECT_MACHINE_REQUIRED';
  if (!cwd) return 'PROJECT_DIRECTORY_REQUIRED';
  if (!isCleanAbsolutePath(cwd)) return 'PROJECT_DIRECTORY_INVALID';

  const normalizedDirs = reportedDirs.map((dir) => dir.trim()).filter(Boolean);
  if (!normalizedDirs.includes(cwd)) return 'PROJECT_DIRECTORY_UNAVAILABLE';
  return null;
}

export function validateCreateRequirementInput(
  input: CreateRequirementInput,
): ProjectWorkValidationCode | null {
  const title = input.title.trim();
  const specification = input.specification.trim();

  if (!title) return 'REQUIREMENT_TITLE_REQUIRED';
  if (utf8ByteLength(title) > PROJECT_WORK_LIMITS.TITLE_MAX_BYTES) return 'REQUIREMENT_TITLE_TOO_LONG';
  if (!specification) return 'REQUIREMENT_SPEC_REQUIRED';
  if (utf8ByteLength(specification) > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES) return 'REQUIREMENT_SPEC_TOO_LONG';
  return null;
}

export function validateReviseRequirementInput(
  input: ReviseRequirementInput,
  requirementTasks: ProjectTask[],
): ProjectWorkValidationCode | null {
  if (!Number.isInteger(input.baseVersion) || input.baseVersion < 1) {
    return 'REVISION_BASE_VERSION_INVALID';
  }
  const specification = input.specification.trim();
  const reason = input.reason.trim();

  if (!specification) return 'REVISION_SPEC_REQUIRED';
  if (utf8ByteLength(specification) > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES) return 'REVISION_SPEC_TOO_LONG';
  if (!reason) return 'REVISION_REASON_REQUIRED';
  if (utf8ByteLength(reason) > PROJECT_WORK_LIMITS.REASON_MAX_BYTES) return 'REVISION_REASON_TOO_LONG';

  if (!Array.isArray(input.affectedTaskIds)) {
    return 'REVISION_AFFECTED_TASKS_INVALID';
  }
  if (input.affectedTaskIds.length > PROJECT_WORK_LIMITS.AFFECTED_TASKS_MAX) {
    return 'REVISION_AFFECTED_TASKS_TOO_MANY';
  }

  const allowed = new Set(requirementTasks.map((task) => task.id));
  const seen = new Set<string>();
  for (const rawId of input.affectedTaskIds) {
    if (typeof rawId !== 'string') return 'REVISION_AFFECTED_TASKS_INVALID';
    const id = rawId.trim();
    if (!id || utf8ByteLength(id) > AFFECTED_TASK_ID_MAX_BYTES) {
      return 'REVISION_AFFECTED_TASKS_INVALID';
    }
    if (seen.has(id)) return 'REVISION_AFFECTED_TASKS_DUPLICATE';
    if (!allowed.has(id)) return 'REVISION_AFFECTED_TASK_UNRELATED';
    seen.add(id);
  }
  return null;
}

export function validateCreateTaskInput(
  input: CreateProjectTaskInput,
): ProjectWorkValidationCode | null {
  const title = input.title.trim();
  const goal = input.goal.trim();

  if (!title) return 'TASK_TITLE_REQUIRED';
  if (utf8ByteLength(title) > PROJECT_WORK_LIMITS.TITLE_MAX_BYTES) return 'TASK_TITLE_TOO_LONG';
  if (!goal) return 'TASK_GOAL_REQUIRED';
  if (utf8ByteLength(goal) > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES) return 'TASK_GOAL_TOO_LONG';
  return null;
}

export function formatWorkTimestamp(unixSeconds: number, language: 'en' | 'zh'): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return '';
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return '';
  try {
    if (language === 'zh') {
      return new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(date);
    }
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    const iso = date.toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  }
}
