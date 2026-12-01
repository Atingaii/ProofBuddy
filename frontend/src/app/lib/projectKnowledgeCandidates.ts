import {
  PROJECT_WORK_LIMITS,
  ProjectWorkApiError,
  formatWorkTimestamp,
  projectWorkFetch,
  utf8ByteLength,
} from './projectWork';
import { orchestrationRunPath } from './projectTaskExecution';
import {
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
  clearPendingKnowledgeCandidateStorage,
  getPendingKnowledgeCandidateStorageGeneration,
} from './projectKnowledgeCandidateStorage';
import {
  applyAuthoritativeKnowledgeCandidate,
  applyAuthoritativeKnowledgeCandidateToListState,
  candidateScopeKey,
  compareProjectKnowledgeCandidatesDesc,
  isKnowledgeCandidateDraftDirty,
  mergeKnowledgeCandidatesByDeliveryId,
  pruneDraftOnCandidateTransition,
  reconcileKnowledgeCandidateLoadMore,
  reconcileKnowledgeCandidatePage1,
  reconcileKnowledgeCandidateWalkedPage,
  replaceKnowledgeCandidateByDeliveryId,
  shouldPreserveDirtyStaleDraft,
  type ProjectKnowledgeCandidateListState,
  type ReconcileKnowledgeCandidatePage1Options,
} from './projectKnowledgeCandidateState';

export {
  PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX,
  ProjectWorkApiError,
  applyAuthoritativeKnowledgeCandidate,
  applyAuthoritativeKnowledgeCandidateToListState,
  candidateScopeKey,
  clearPendingKnowledgeCandidateStorage,
  compareProjectKnowledgeCandidatesDesc,
  formatWorkTimestamp,
  getPendingKnowledgeCandidateStorageGeneration,
  isKnowledgeCandidateDraftDirty,
  mergeKnowledgeCandidatesByDeliveryId,
  orchestrationRunPath,
  pruneDraftOnCandidateTransition,
  reconcileKnowledgeCandidateLoadMore,
  reconcileKnowledgeCandidatePage1,
  reconcileKnowledgeCandidateWalkedPage,
  replaceKnowledgeCandidateByDeliveryId,
  shouldPreserveDirtyStaleDraft,
  utf8ByteLength,
  type ProjectKnowledgeCandidateListState,
  type ReconcileKnowledgeCandidatePage1Options,
};

// Constants mirroring internal/hub/project_knowledge_candidates.go & internal/hub/project_work.go.
export const KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES = PROJECT_WORK_LIMITS.TITLE_MAX_BYTES;
export const KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES = PROJECT_WORK_LIMITS.TEXT_MAX_BYTES;
export const PROJECT_KNOWLEDGE_CANDIDATE_PENDING_MAX_ENTRIES = 64;
export const INVALID_CANDIDATE_RESPONSE_CODE = 'INVALID_CANDIDATE_RESPONSE';

export const PROJECT_KNOWLEDGE_CANDIDATE_STATES = ['pending', 'approved', 'rejected'] as const;
export const PROJECT_KNOWLEDGE_CANDIDATE_BUCKETS = [
  'pending_current',
  'pending_stale',
  'approved',
  'rejected',
] as const;

export type ProjectKnowledgeCandidateState = (typeof PROJECT_KNOWLEDGE_CANDIDATE_STATES)[number];
export type KnowledgeCandidateBucket = (typeof PROJECT_KNOWLEDGE_CANDIDATE_BUCKETS)[number];

/**
 * Exact wire projection of Go `store.ProjectKnowledgeCandidate`
 * (internal/store/project_knowledge_candidates.go).
 */
export type ProjectKnowledgeCandidate = {
  deliveryId: string;
  taskId: string;
  taskTitle: string;
  runId: string;
  promptSeq: number;
  requirementId?: string;
  requirementVersion: number;
  gitHead: string;
  evidenceSeq: number;
  sourceDigest: string;
  acceptedAt: number;
  current: boolean;
  state: ProjectKnowledgeCandidateState;
  entryId?: string;
  decidedAt?: number;
};

export type ProjectKnowledgeCandidateListPage = {
  candidates: ProjectKnowledgeCandidate[];
  nextBeforeId: string;
};

export type ApproveProjectKnowledgeCandidateInput = {
  title: string;
  body: string;
};

export type ApproveProjectKnowledgeCandidatePayload = {
  title: string;
  body: string;
};

export type RejectProjectKnowledgeCandidatePayload = Record<string, never>;

export type ProjectKnowledgeCandidateValidationCode =
  | 'KNOWLEDGE_TITLE_REQUIRED'
  | 'KNOWLEDGE_TITLE_TOO_LONG'
  | 'KNOWLEDGE_BODY_REQUIRED'
  | 'KNOWLEDGE_BODY_TOO_LONG';

export type KnowledgeCandidateMutationErrorKind =
  | 'uncertain'
  | 'stale'
  | 'decided'
  | 'archived'
  | 'definitive_rejection';

export type KnowledgeCandidateProposalTemplateOptions = {
  requirementTitle?: string;
};

export type KnowledgeCandidateProposalTemplate = {
  title: string;
  body: string;
};

export type KnowledgeCandidateDraft = {
  title: string;
  body: string;
  templateTitle: string;
  templateBody: string;
  dirty: boolean;
};

export type KnowledgeCandidateCounts = {
  all: number;
  pendingCurrent: number;
  pendingStale: number;
  approved: number;
  rejected: number;
};

export type KnowledgeCandidateFilterOptions = {
  bucket?: 'all' | KnowledgeCandidateBucket;
  taskId?: string;
  requirementId?: string;
};

export type PendingKnowledgeCandidateAction =
  | {
      kind: 'approve';
      payload: ApproveProjectKnowledgeCandidatePayload;
      uncertain: boolean;
    }
  | {
      kind: 'reject';
      uncertain: boolean;
    };

export type StoredPendingKnowledgeCandidateAction =
  | {
      userId: string;
      projectId: string;
      deliveryId: string;
      kind: 'approve';
      payload: ApproveProjectKnowledgeCandidatePayload;
      createdAt: number;
    }
  | {
      userId: string;
      projectId: string;
      deliveryId: string;
      kind: 'reject';
      createdAt: number;
    };

export type ParseProjectKnowledgeCandidateOptions = {
  expectedDeliveryId?: string;
  expectedState?: ProjectKnowledgeCandidateState;
};

// Response normalizer & strict wire parsers.

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidCandidateState(value: unknown): value is ProjectKnowledgeCandidateState {
  return (
    typeof value === 'string' &&
    (PROJECT_KNOWLEDGE_CANDIDATE_STATES as readonly string[]).includes(value)
  );
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function invalidCandidateResponseError(): ProjectWorkApiError {
  return new ProjectWorkApiError(
    'Invalid knowledge candidate response',
    502,
    INVALID_CANDIDATE_RESPONSE_CODE,
  );
}

function normalizeNonNegativeInt(value: unknown): number {
  return isNonNegativeSafeInt(value) ? value : 0;
}

export function normalizeProjectKnowledgeCandidate(
  raw: Partial<ProjectKnowledgeCandidate> | null | undefined,
): ProjectKnowledgeCandidate {
  const requirementId =
    typeof raw?.requirementId === 'string' && raw.requirementId.trim()
      ? raw.requirementId.trim()
      : undefined;
  const entryId =
    typeof raw?.entryId === 'string' && raw.entryId.trim() ? raw.entryId.trim() : undefined;
  const decidedAt =
    typeof raw?.decidedAt === 'number' && Number.isFinite(raw.decidedAt) && raw.decidedAt > 0
      ? raw.decidedAt
      : undefined;

  return {
    deliveryId: typeof raw?.deliveryId === 'string' ? raw.deliveryId.trim() : '',
    taskId: typeof raw?.taskId === 'string' ? raw.taskId.trim() : '',
    taskTitle: typeof raw?.taskTitle === 'string' ? raw.taskTitle : '',
    runId: typeof raw?.runId === 'string' ? raw.runId.trim() : '',
    promptSeq: normalizeNonNegativeInt(raw?.promptSeq),
    ...(requirementId !== undefined ? { requirementId } : {}),
    requirementVersion: normalizeNonNegativeInt(raw?.requirementVersion),
    gitHead: typeof raw?.gitHead === 'string' ? raw.gitHead.trim() : '',
    evidenceSeq: normalizeNonNegativeInt(raw?.evidenceSeq),
    sourceDigest: typeof raw?.sourceDigest === 'string' ? raw.sourceDigest.trim() : '',
    acceptedAt:
      typeof raw?.acceptedAt === 'number' && Number.isFinite(raw.acceptedAt) && raw.acceptedAt > 0
        ? raw.acceptedAt
        : 0,
    current: Boolean(raw?.current),
    state: isValidCandidateState(raw?.state) ? raw.state : 'pending',
    ...(entryId !== undefined ? { entryId } : {}),
    ...(decidedAt !== undefined ? { decidedAt } : {}),
  };
}

/**
 * Strictly validates a Go `store.ProjectKnowledgeCandidate` wire object.
 * Rejects proxy HTML / empty objects / malformed fields / mismatched IDs or states
 * with HTTP 502 `INVALID_CANDIDATE_RESPONSE`.
 */
export function parseProjectKnowledgeCandidateStrict(
  raw: unknown,
  options?: ParseProjectKnowledgeCandidateOptions,
): ProjectKnowledgeCandidate {
  if (!isPlainObject(raw)) {
    throw invalidCandidateResponseError();
  }

  if (typeof raw.deliveryId !== 'string') {
    throw invalidCandidateResponseError();
  }
  const deliveryId = raw.deliveryId.trim();
  if (!deliveryId) {
    throw invalidCandidateResponseError();
  }
  if (options?.expectedDeliveryId !== undefined) {
    const expectedDeliveryId = options.expectedDeliveryId.trim();
    if (!expectedDeliveryId || deliveryId !== expectedDeliveryId) {
      throw invalidCandidateResponseError();
    }
  }

  if (typeof raw.taskId !== 'string') {
    throw invalidCandidateResponseError();
  }
  const taskId = raw.taskId.trim();
  if (!taskId) {
    throw invalidCandidateResponseError();
  }

  if (typeof raw.taskTitle !== 'string') {
    throw invalidCandidateResponseError();
  }
  if (typeof raw.runId !== 'string') {
    throw invalidCandidateResponseError();
  }
  if (!isNonNegativeSafeInt(raw.promptSeq)) {
    throw invalidCandidateResponseError();
  }

  let requirementId: string | undefined;
  if (raw.requirementId !== undefined) {
    if (typeof raw.requirementId !== 'string') {
      throw invalidCandidateResponseError();
    }
    const trimmedReqId = raw.requirementId.trim();
    if (trimmedReqId) {
      requirementId = trimmedReqId;
    }
  }

  if (!isNonNegativeSafeInt(raw.requirementVersion)) {
    throw invalidCandidateResponseError();
  }
  if (typeof raw.gitHead !== 'string') {
    throw invalidCandidateResponseError();
  }
  if (!isNonNegativeSafeInt(raw.evidenceSeq)) {
    throw invalidCandidateResponseError();
  }
  if (typeof raw.sourceDigest !== 'string') {
    throw invalidCandidateResponseError();
  }
  if (!isPositiveSafeInt(raw.acceptedAt)) {
    throw invalidCandidateResponseError();
  }
  if (typeof raw.current !== 'boolean') {
    throw invalidCandidateResponseError();
  }
  if (!isValidCandidateState(raw.state)) {
    throw invalidCandidateResponseError();
  }
  if (options?.expectedState !== undefined && raw.state !== options.expectedState) {
    throw invalidCandidateResponseError();
  }

  let entryId: string | undefined;
  if (raw.entryId !== undefined) {
    if (typeof raw.entryId !== 'string') {
      throw invalidCandidateResponseError();
    }
    const trimmedEntryId = raw.entryId.trim();
    if (trimmedEntryId) {
      entryId = trimmedEntryId;
    }
  }
  if (raw.state === 'approved' && !entryId) {
    throw invalidCandidateResponseError();
  }

  let decidedAt: number | undefined;
  if (raw.decidedAt !== undefined) {
    if (!isNonNegativeSafeInt(raw.decidedAt)) {
      throw invalidCandidateResponseError();
    }
    if (raw.decidedAt > 0) {
      decidedAt = raw.decidedAt;
    }
  }

  return {
    deliveryId,
    taskId,
    taskTitle: raw.taskTitle,
    runId: raw.runId.trim(),
    promptSeq: raw.promptSeq,
    ...(requirementId !== undefined ? { requirementId } : {}),
    requirementVersion: raw.requirementVersion,
    gitHead: raw.gitHead.trim(),
    evidenceSeq: raw.evidenceSeq,
    sourceDigest: raw.sourceDigest.trim(),
    acceptedAt: raw.acceptedAt,
    current: raw.current,
    state: raw.state,
    ...(entryId !== undefined ? { entryId } : {}),
    ...(decidedAt !== undefined ? { decidedAt } : {}),
  };
}

export function parseProjectKnowledgeCandidateListResponse(
  raw: unknown,
): ProjectKnowledgeCandidateListPage {
  if (!isPlainObject(raw)) {
    throw invalidCandidateResponseError();
  }
  if (!Array.isArray(raw.candidates) || typeof raw.nextBeforeId !== 'string') {
    throw invalidCandidateResponseError();
  }
  const seen = new Set<string>();
  const candidates: ProjectKnowledgeCandidate[] = [];
  for (const item of raw.candidates) {
    const parsed = parseProjectKnowledgeCandidateStrict(item);
    if (seen.has(parsed.deliveryId)) {
      throw invalidCandidateResponseError();
    }
    seen.add(parsed.deliveryId);
    candidates.push(parsed);
  }
  const nextBeforeId = raw.nextBeforeId.trim();
  if (candidates.length === 0 && nextBeforeId !== '') {
    throw invalidCandidateResponseError();
  }
  return {
    candidates,
    nextBeforeId,
  };
}

export function parseProjectKnowledgeCandidateMutationResponse(
  raw: unknown,
  expectedDeliveryId: string,
  expectedState: 'approved' | 'rejected',
): ProjectKnowledgeCandidate {
  if (!isPlainObject(raw)) {
    throw invalidCandidateResponseError();
  }
  return parseProjectKnowledgeCandidateStrict(raw.candidate, {
    expectedDeliveryId,
    expectedState,
  });
}

export function extractAuthoritativeCandidateFromConflictError(
  err: unknown,
  expectedDeliveryId: string,
  conflictKind?: 'stale' | 'decided',
): ProjectKnowledgeCandidate | null {
  if (!err || typeof err !== 'object') {
    return null;
  }
  const cleanExpectedId = typeof expectedDeliveryId === 'string' ? expectedDeliveryId.trim() : '';
  if (!cleanExpectedId) {
    return null;
  }

  const record = err as { payload?: unknown; candidate?: unknown };
  const rawCandidate =
    isPlainObject(record.payload) && record.payload.candidate !== undefined
      ? record.payload.candidate
      : record.candidate;
  if (rawCandidate === undefined) {
    return null;
  }

  let parsed: ProjectKnowledgeCandidate;
  try {
    parsed = parseProjectKnowledgeCandidateStrict(rawCandidate, {
      expectedDeliveryId: cleanExpectedId,
    });
  } catch {
    return null;
  }

  const effectiveConflictKind: 'stale' | 'decided' | undefined =
    conflictKind ??
    (() => {
      const code = extractKnowledgeCandidateErrorCode(err);
      if (code === 'KNOWLEDGE_CANDIDATE_STALE') return 'stale';
      if (code === 'KNOWLEDGE_CANDIDATE_DECIDED') return 'decided';
      return undefined;
    })();

  if (effectiveConflictKind === 'decided' && parsed.state === 'pending') {
    return null;
  }
  if (effectiveConflictKind === 'stale' && parsed.state === 'pending' && parsed.current === true) {
    return null;
  }
  return parsed;
}

// Strict payload builders: return ONLY backend-accepted keys because Go uses DisallowUnknownFields().

export function buildApproveProjectKnowledgeCandidatePayload(
  input: ApproveProjectKnowledgeCandidateInput,
): ApproveProjectKnowledgeCandidatePayload {
  return {
    title: typeof input.title === 'string' ? input.title.trim() : '',
    body: typeof input.body === 'string' ? input.body.trim() : '',
  };
}

export function buildRejectProjectKnowledgeCandidatePayload(): RejectProjectKnowledgeCandidatePayload {
  return {};
}

// Validation mirroring internal/hub/project_knowledge_candidates.go & internal/hub/project_work.go.

export function validateApproveProjectKnowledgeCandidateInput(
  input: ApproveProjectKnowledgeCandidateInput,
): ProjectKnowledgeCandidateValidationCode | null {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const body = typeof input.body === 'string' ? input.body.trim() : '';

  if (!title) return 'KNOWLEDGE_TITLE_REQUIRED';
  if (utf8ByteLength(title) > KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES) {
    return 'KNOWLEDGE_TITLE_TOO_LONG';
  }
  if (!body) return 'KNOWLEDGE_BODY_REQUIRED';
  if (utf8ByteLength(body) > KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES) {
    return 'KNOWLEDGE_BODY_TOO_LONG';
  }
  return null;
}

// API functions (3 PB-11 KRV-025.2 Delivery Knowledge Candidate endpoints).

export async function listProjectKnowledgeCandidates(
  projectId: string,
  beforeId?: string,
  signal?: AbortSignal,
): Promise<ProjectKnowledgeCandidateListPage> {
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(projectId)}/knowledge-candidates`;
  const data = await projectWorkFetch<unknown>(qs ? `${basePath}?${qs}` : basePath, { signal });
  return parseProjectKnowledgeCandidateListResponse(data);
}

export async function approveProjectKnowledgeCandidate(
  projectId: string,
  deliveryId: string,
  input: ApproveProjectKnowledgeCandidateInput,
  signal?: AbortSignal,
): Promise<ProjectKnowledgeCandidate> {
  const data = await projectWorkFetch<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/knowledge-candidates/${encodeURIComponent(deliveryId)}/approve`,
    {
      method: 'POST',
      body: buildApproveProjectKnowledgeCandidatePayload(input),
      signal,
    },
  );
  return parseProjectKnowledgeCandidateMutationResponse(data, deliveryId, 'approved');
}

export async function rejectProjectKnowledgeCandidate(
  projectId: string,
  deliveryId: string,
  signal?: AbortSignal,
): Promise<ProjectKnowledgeCandidate> {
  const data = await projectWorkFetch<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/knowledge-candidates/${encodeURIComponent(deliveryId)}/reject`,
    {
      method: 'POST',
      body: buildRejectProjectKnowledgeCandidatePayload(),
      signal,
    },
  );
  return parseProjectKnowledgeCandidateMutationResponse(data, deliveryId, 'rejected');
}

// Older-Hub absent endpoint detection & mutation error classification.

/**
 * Returns true ONLY when HTTP status is 404, 405, or 501 AND there is NO structured
 * JSON domain error code (so `404 { code: 'NOT_FOUND' }` stays a real domain error).
 */
export function isProjectKnowledgeCandidatesUnsupportedError(err: unknown): boolean {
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

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;

export function extractKnowledgeCandidateErrorCode(err: unknown): string | undefined {
  if (err instanceof ProjectWorkApiError) {
    const code = err.code?.trim();
    return code || undefined;
  }
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return ERROR_CODE_PATTERN.test(trimmed) ? trimmed : undefined;
  }
  if (err && typeof err === 'object') {
    const record = err as { code?: unknown; payload?: { code?: unknown } };
    if (typeof record.code === 'string' && record.code.trim()) {
      return record.code.trim();
    }
    if (
      record.payload &&
      typeof record.payload === 'object' &&
      typeof record.payload.code === 'string' &&
      record.payload.code.trim()
    ) {
      return record.payload.code.trim();
    }
  }
  return undefined;
}

/**
 * Classifies approve / reject mutation failures for idempotent retry & conflict refresh:
 * - 'stale': `KNOWLEDGE_CANDIDATE_STALE` (task requirement version moved ahead)
 * - 'decided': `KNOWLEDGE_CANDIDATE_DECIDED` (different decision or different approval text already recorded)
 * - 'archived': `PROJECT_ARCHIVED` (project became read-only)
 * - 'uncertain': 0 / 408 / 429 / 5xx or non-API network / TypeError — retain pending action for safe replay
 * - 'definitive_rejection': other 4xx errors
 */
export function classifyKnowledgeCandidateMutationError(
  err: unknown,
): KnowledgeCandidateMutationErrorKind {
  const code = extractKnowledgeCandidateErrorCode(err);
  if (code === 'KNOWLEDGE_CANDIDATE_STALE') return 'stale';
  if (code === 'KNOWLEDGE_CANDIDATE_DECIDED') return 'decided';
  if (code === 'PROJECT_ARCHIVED') return 'archived';

  if (err instanceof ProjectWorkApiError) {
    if (err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500) {
      return 'uncertain';
    }
    return 'definitive_rejection';
  }
  if (err && typeof err === 'object') {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number' && Number.isFinite(status)) {
      if (status === 0 || status === 408 || status === 429 || status >= 500) {
        return 'uncertain';
      }
      if (status >= 400 && status < 500) {
        return 'definitive_rejection';
      }
    }
  }
  return 'uncertain';
}

// Harmless factual proposal template builder & draft helpers (zero invented claims).

/**
 * Clamps a string cleanly on Unicode code-point boundaries so its UTF-8 byte length
 * never exceeds `maxBytes` and never splits multi-byte characters or surrogate pairs.
 */
export function clampUtf8Bytes(value: string, maxBytes: number): string {
  if (!value || !Number.isFinite(maxBytes) || maxBytes <= 0) return '';
  if (utf8ByteLength(value) <= maxBytes) return value;

  let out = '';
  let used = 0;
  for (const ch of value) {
    const chBytes = utf8ByteLength(ch);
    if (used + chBytes > maxBytes) {
      break;
    }
    out += ch;
    used += chBytes;
  }
  return out.trimEnd();
}

function formatFactTaskLine(candidate: ProjectKnowledgeCandidate, language: 'en' | 'zh'): string {
  const cleanTitle = clampUtf8Bytes(candidate.taskTitle.trim(), KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES);
  const cleanTaskId = candidate.taskId.trim();
  if (cleanTitle && cleanTaskId && cleanTitle !== cleanTaskId) {
    return language === 'zh'
      ? `- 任务：${cleanTitle}（${cleanTaskId}）`
      : `- Task: ${cleanTitle} (${cleanTaskId})`;
  }
  const label = cleanTitle || cleanTaskId || '-';
  return language === 'zh' ? `- 任务：${label}` : `- Task: ${label}`;
}

function formatFactRequirementLine(
  candidate: ProjectKnowledgeCandidate,
  language: 'en' | 'zh',
  requirementTitle?: string,
): string {
  const reqId = candidate.requirementId?.trim() ?? '';
  const reqTitle = clampUtf8Bytes(
    typeof requirementTitle === 'string' ? requirementTitle.trim() : '',
    KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES,
  );
  const version = normalizeNonNegativeInt(candidate.requirementVersion);

  if (reqId) {
    if (reqTitle && reqTitle !== reqId) {
      return language === 'zh'
        ? `- 需求：${reqTitle}（${reqId}）· v${version}`
        : `- Requirement: ${reqTitle} (${reqId}) · v${version}`;
    }
    return language === 'zh'
      ? `- 需求：${reqId} · v${version}`
      : `- Requirement: ${reqId} · v${version}`;
  }
  if (version > 0) {
    return language === 'zh' ? `- 需求版本：v${version}` : `- Requirement version: v${version}`;
  }
  return language === 'zh' ? '- 需求：独立任务（v0）' : '- Requirement: Standalone task (v0)';
}

/**
 * Seeds a harmless factual proposal draft citing ONLY persisted candidate facts.
 * Clearly distinguishes an unapproved proposal draft from owner-approved project knowledge.
 */
export function buildKnowledgeCandidateProposalTemplate(
  candidate: ProjectKnowledgeCandidate,
  language: 'en' | 'zh',
  options?: KnowledgeCandidateProposalTemplateOptions,
): KnowledgeCandidateProposalTemplate {
  const normalized = normalizeProjectKnowledgeCandidate(candidate);
  const subject =
    normalized.taskTitle.trim() ||
    normalized.taskId.trim() ||
    normalized.deliveryId.trim() ||
    (language === 'zh' ? '已验收交付' : 'Accepted delivery');

  const rawTitle = language === 'zh' ? `交付知识：${subject}` : `Delivery note: ${subject}`;
  const title = clampUtf8Bytes(rawTitle, KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES);

  const lines: string[] = [];
  if (language === 'zh') {
    lines.push('知识提案草稿（尚未批准为项目知识 — 批准前请审阅并按需编辑）：');
    lines.push('');
    lines.push('已验收交付事实：');
    lines.push(formatFactTaskLine(normalized, 'zh'));
    lines.push(`- 交付编号：${normalized.deliveryId}`);
    lines.push(formatFactRequirementLine(normalized, 'zh', options?.requirementTitle));
    lines.push(`- 原运行：${normalized.runId}`);
    lines.push(`- 指令序号：#${normalized.promptSeq}`);
    lines.push(`- 核验证据序号：#${normalized.evidenceSeq}`);
    lines.push(`- Git SHA：${normalized.gitHead}`);
    if (normalized.sourceDigest) {
      lines.push(`- 来源摘要：${normalized.sourceDigest}`);
    }
    if (normalized.acceptedAt > 0) {
      const formattedAcceptedAt = formatWorkTimestamp(normalized.acceptedAt, 'zh');
      if (formattedAcceptedAt) {
        lines.push(`- 验收时间：${formattedAcceptedAt}`);
      }
    }
    lines.push('');
    lines.push('所有者补充说明：');
    lines.push('请在此编辑经核验的约束、前提或仓库经验；显式批准后才会进入后续项目任务的上下文快照。');
  } else {
    lines.push(
      'Proposal draft (not yet approved project knowledge — review and edit before approving):',
    );
    lines.push('');
    lines.push('Verified delivery facts:');
    lines.push(formatFactTaskLine(normalized, 'en'));
    lines.push(`- Delivery: ${normalized.deliveryId}`);
    lines.push(formatFactRequirementLine(normalized, 'en', options?.requirementTitle));
    lines.push(`- Run: ${normalized.runId}`);
    lines.push(`- Prompt sequence: #${normalized.promptSeq}`);
    lines.push(`- Evidence sequence: #${normalized.evidenceSeq}`);
    lines.push(`- Git SHA: ${normalized.gitHead}`);
    if (normalized.sourceDigest) {
      lines.push(`- Source digest: ${normalized.sourceDigest}`);
    }
    if (normalized.acceptedAt > 0) {
      const formattedAcceptedAt = formatWorkTimestamp(normalized.acceptedAt, 'en');
      if (formattedAcceptedAt) {
        lines.push(`- Accepted at: ${formattedAcceptedAt}`);
      }
    }
    lines.push('');
    lines.push('Owner notes:');
    lines.push(
      'Edit or expand this draft with the verified constraints, invariants, or workspace lessons to carry into future project task snapshots once approved.',
    );
  }

  const body = clampUtf8Bytes(lines.join('\n'), KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES);
  return { title, body };
}

export function createKnowledgeCandidateDraft(
  candidate: ProjectKnowledgeCandidate,
  language: 'en' | 'zh',
  options?: KnowledgeCandidateProposalTemplateOptions,
): KnowledgeCandidateDraft {
  const template = buildKnowledgeCandidateProposalTemplate(candidate, language, options);
  return {
    title: template.title,
    body: template.body,
    templateTitle: template.title,
    templateBody: template.body,
    dirty: false,
  };
}

export function updateKnowledgeCandidateDraft(
  draft: KnowledgeCandidateDraft,
  patch: Partial<ApproveProjectKnowledgeCandidateInput>,
): KnowledgeCandidateDraft {
  const nextTitle = patch.title !== undefined ? patch.title : draft.title;
  const nextBody = patch.body !== undefined ? patch.body : draft.body;
  return {
    ...draft,
    title: nextTitle,
    body: nextBody,
    dirty: nextTitle !== draft.templateTitle || nextBody !== draft.templateBody,
  };
}

/**
 * Reseeds a draft when switching UI language (or refreshing metadata) ONLY when the
 * draft is still pristine; preserves user-edited `title` and `body` untouched when dirty.
 */
export function reseedPristineKnowledgeCandidateDraft(
  draft: KnowledgeCandidateDraft,
  candidate: ProjectKnowledgeCandidate,
  language: 'en' | 'zh',
  options?: KnowledgeCandidateProposalTemplateOptions,
): KnowledgeCandidateDraft {
  if (isKnowledgeCandidateDraftDirty(draft)) {
    return draft.dirty ? draft : { ...draft, dirty: true };
  }
  return createKnowledgeCandidateDraft(candidate, language, options);
}

// State classification, permission predicates, counting & filtering.

export function classifyKnowledgeCandidateBucket(
  candidate: Pick<ProjectKnowledgeCandidate, 'state' | 'current'>,
): KnowledgeCandidateBucket {
  if (candidate.state === 'approved') return 'approved';
  if (candidate.state === 'rejected') return 'rejected';
  return candidate.current === true ? 'pending_current' : 'pending_stale';
}

export function canApproveKnowledgeCandidate(
  candidate: Pick<ProjectKnowledgeCandidate, 'state' | 'current'> | null | undefined,
  archived: boolean,
): boolean {
  return Boolean(candidate && !archived && candidate.state === 'pending' && candidate.current === true);
}

/**
 * Mirrors internal/store/project_knowledge_candidates.go: rejecting a stale pending
 * candidate is explicitly permitted on active (non-archived) projects.
 */
export function canRejectKnowledgeCandidate(
  candidate: Pick<ProjectKnowledgeCandidate, 'state'> | null | undefined,
  archived: boolean,
): boolean {
  return Boolean(candidate && !archived && candidate.state === 'pending');
}

export function countKnowledgeCandidates(
  candidates: readonly Pick<ProjectKnowledgeCandidate, 'state' | 'current'>[],
): KnowledgeCandidateCounts {
  const counts: KnowledgeCandidateCounts = {
    all: candidates.length,
    pendingCurrent: 0,
    pendingStale: 0,
    approved: 0,
    rejected: 0,
  };
  for (const candidate of candidates) {
    const bucket = classifyKnowledgeCandidateBucket(candidate);
    if (bucket === 'pending_current') counts.pendingCurrent += 1;
    else if (bucket === 'pending_stale') counts.pendingStale += 1;
    else if (bucket === 'approved') counts.approved += 1;
    else counts.rejected += 1;
  }
  return counts;
}

export function filterKnowledgeCandidates(
  candidates: readonly ProjectKnowledgeCandidate[],
  options: KnowledgeCandidateFilterOptions = {},
): ProjectKnowledgeCandidate[] {
  const bucket = options.bucket && options.bucket !== 'all' ? options.bucket : null;
  const taskId = options.taskId?.trim() ?? '';
  const requirementId = options.requirementId?.trim() ?? '';

  return candidates.filter((candidate) => {
    if (bucket && classifyKnowledgeCandidateBucket(candidate) !== bucket) {
      return false;
    }
    if (taskId && candidate.taskId !== taskId) {
      return false;
    }
    if (requirementId && candidate.requirementId !== requirementId) {
      return false;
    }
    return true;
  });
}

// Account-scoped + project-scoped sessionStorage persistence for uncertain approve/reject retries.

function isValidStoredPendingKnowledgeCandidateAction(
  raw: unknown,
  userId: string,
): raw is StoredPendingKnowledgeCandidateAction {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (rec.userId !== userId) return false;
  if (typeof rec.projectId !== 'string' || !rec.projectId.trim()) return false;
  if (typeof rec.deliveryId !== 'string' || !rec.deliveryId.trim()) return false;
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) return false;

  if (rec.kind === 'reject') {
    return true;
  }
  if (rec.kind === 'approve') {
    if (!rec.payload || typeof rec.payload !== 'object' || Array.isArray(rec.payload)) {
      return false;
    }
    const payload = rec.payload as Record<string, unknown>;
    if (typeof payload.title !== 'string' || typeof payload.body !== 'string') {
      return false;
    }
    return (
      validateApproveProjectKnowledgeCandidateInput({
        title: payload.title,
        body: payload.body,
      }) === null
    );
  }
  return false;
}

export function loadPendingKnowledgeCandidateStorage(
  storage: Storage,
  userId: string,
): StoredPendingKnowledgeCandidateAction[] {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return [];
  try {
    const raw = storage.getItem(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX + cleanUserId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > PROJECT_KNOWLEDGE_CANDIDATE_PENDING_MAX_ENTRIES) {
      return [];
    }
    const valid: StoredPendingKnowledgeCandidateAction[] = [];
    for (const entry of parsed) {
      if (!isValidStoredPendingKnowledgeCandidateAction(entry, cleanUserId)) continue;
      if (entry.kind === 'approve') {
        valid.push({
          userId: cleanUserId,
          projectId: entry.projectId.trim(),
          deliveryId: entry.deliveryId.trim(),
          kind: 'approve',
          payload: buildApproveProjectKnowledgeCandidatePayload(entry.payload),
          createdAt: entry.createdAt,
        });
      } else {
        valid.push({
          userId: cleanUserId,
          projectId: entry.projectId.trim(),
          deliveryId: entry.deliveryId.trim(),
          kind: 'reject',
          createdAt: entry.createdAt,
        });
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function savePendingKnowledgeCandidateStorage(
  storage: Storage,
  userId: string,
  entries: StoredPendingKnowledgeCandidateAction[],
): void {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return;
  const key = PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX + cleanUserId;
  try {
    if (entries.length === 0) {
      storage.removeItem(key);
      return;
    }
    const bounded = [...entries]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, PROJECT_KNOWLEDGE_CANDIDATE_PENDING_MAX_ENTRIES);
    storage.setItem(key, JSON.stringify(bounded));
  } catch {
    // Gracefully ignore storage quota / SecurityError failures.
  }
}

export function loadPendingKnowledgeCandidateActionsForProject(
  storage: Storage,
  userId: string,
  projectId: string,
): Record<string, PendingKnowledgeCandidateAction> {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId) return {};
  const entries = loadPendingKnowledgeCandidateStorage(storage, userId);
  const out: Record<string, PendingKnowledgeCandidateAction> = {};
  for (const entry of entries) {
    if (entry.projectId !== cleanProjectId) continue;
    if (out[entry.deliveryId]) continue;
    if (entry.kind === 'approve') {
      out[entry.deliveryId] = {
        kind: 'approve',
        payload: entry.payload,
        uncertain: true,
      };
    } else {
      out[entry.deliveryId] = {
        kind: 'reject',
        uncertain: true,
      };
    }
  }
  return out;
}

export function upsertPendingKnowledgeCandidateAction(
  storage: Storage,
  userId: string,
  projectId: string,
  deliveryId: string,
  action: PendingKnowledgeCandidateAction,
  nowMs: number = Date.now(),
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanDeliveryId = deliveryId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanDeliveryId) return;

  const existing = loadPendingKnowledgeCandidateStorage(storage, cleanUserId).filter(
    (entry) => !(entry.projectId === cleanProjectId && entry.deliveryId === cleanDeliveryId),
  );

  if (action.kind === 'approve') {
    const normalizedPayload = buildApproveProjectKnowledgeCandidatePayload(action.payload);
    if (validateApproveProjectKnowledgeCandidateInput(normalizedPayload) !== null) {
      return;
    }
    existing.unshift({
      userId: cleanUserId,
      projectId: cleanProjectId,
      deliveryId: cleanDeliveryId,
      kind: 'approve',
      payload: normalizedPayload,
      createdAt: nowMs,
    });
  } else {
    existing.unshift({
      userId: cleanUserId,
      projectId: cleanProjectId,
      deliveryId: cleanDeliveryId,
      kind: 'reject',
      createdAt: nowMs,
    });
  }

  savePendingKnowledgeCandidateStorage(storage, cleanUserId, existing);
}

export function hasPendingKnowledgeCandidateAction(
  storage: Storage,
  userId: string,
  projectId: string,
  deliveryId: string,
): boolean {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanDeliveryId = deliveryId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanDeliveryId) return false;
  return loadPendingKnowledgeCandidateStorage(storage, cleanUserId).some(
    (entry) => entry.projectId === cleanProjectId && entry.deliveryId === cleanDeliveryId,
  );
}

export function reconcileUncertainPendingKnowledgeCandidateAction(
  storage: Storage,
  userId: string,
  projectId: string,
  deliveryId: string,
  action: PendingKnowledgeCandidateAction,
  capturedGeneration: number,
  options: { allowCreateIfMissing?: boolean; nowMs?: number } = {},
): boolean {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanDeliveryId = deliveryId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanDeliveryId) return false;
  if (getPendingKnowledgeCandidateStorageGeneration(storage, cleanUserId) !== capturedGeneration) {
    return false;
  }
  const exists = hasPendingKnowledgeCandidateAction(
    storage,
    cleanUserId,
    cleanProjectId,
    cleanDeliveryId,
  );
  if (!exists && !options.allowCreateIfMissing) {
    return false;
  }
  if (action.kind === 'approve') {
    const normalizedPayload = buildApproveProjectKnowledgeCandidatePayload(action.payload);
    if (validateApproveProjectKnowledgeCandidateInput(normalizedPayload) !== null) {
      return false;
    }
  }
  upsertPendingKnowledgeCandidateAction(
    storage,
    cleanUserId,
    cleanProjectId,
    cleanDeliveryId,
    action,
    options.nowMs,
  );
  return true;
}

export function removePendingKnowledgeCandidateAction(
  storage: Storage,
  userId: string,
  projectId: string,
  deliveryId: string,
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanDeliveryId = deliveryId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanDeliveryId) return;
  const existing = loadPendingKnowledgeCandidateStorage(storage, cleanUserId);
  const next = existing.filter(
    (entry) => !(entry.projectId === cleanProjectId && entry.deliveryId === cleanDeliveryId),
  );
  if (next.length !== existing.length) {
    savePendingKnowledgeCandidateStorage(storage, cleanUserId, next);
  }
}

export function removePendingKnowledgeCandidateActionIfCurrent(
  storage: Storage,
  userId: string,
  projectId: string,
  deliveryId: string,
  capturedGeneration: number,
): boolean {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanDeliveryId = deliveryId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanDeliveryId) return false;
  if (getPendingKnowledgeCandidateStorageGeneration(storage, cleanUserId) !== capturedGeneration) {
    return false;
  }
  removePendingKnowledgeCandidateAction(storage, cleanUserId, cleanProjectId, cleanDeliveryId);
  return true;
}

/**
 * Checks whether the current draft's trimmed `{ title, body }` matches the exact
 * captured approval payload (matching Go's `strings.TrimSpace` + exact equality check
 * for idempotent replay without triggering 409 `KNOWLEDGE_CANDIDATE_DECIDED`).
 */
export function isDraftMatchingPendingApproval(
  draft: ApproveProjectKnowledgeCandidateInput,
  pending?: PendingKnowledgeCandidateAction | null,
): boolean {
  if (!pending || pending.kind !== 'approve') return false;
  const normalizedDraft = buildApproveProjectKnowledgeCandidatePayload(draft);
  const normalizedPending = buildApproveProjectKnowledgeCandidatePayload(pending.payload);
  return (
    normalizedDraft.title === normalizedPending.title &&
    normalizedDraft.body === normalizedPending.body
  );
}
