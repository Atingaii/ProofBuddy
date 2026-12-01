import {
  PROJECT_WORK_LIMITS,
  ProjectWorkApiError,
  projectWorkFetch,
  utf8ByteLength,
} from './projectWork';

export { ProjectWorkApiError, utf8ByteLength };

// Constants & feature gate mirroring internal/rollout/rollout.go,
// internal/store/project_knowledge_review.go, and internal/hub/project_work.go.
export const SCHEDULED_KNOWLEDGE_REVIEW_FEATURE = 'scheduled-knowledge-review';
export const KNOWLEDGE_REVIEW_INTERVAL_MIN_SECONDS = 86400; // 24 * 60 * 60
export const KNOWLEDGE_REVIEW_INTERVAL_MAX_SECONDS = 2592000; // 30 * 86400
export const KNOWLEDGE_REVIEW_INTERVAL_DEFAULT_SECONDS = 604800; // 7 * 86400
export const KNOWLEDGE_REVIEW_INTERVAL_PRESET_DAYS = [1, 3, 7, 14, 30] as const;
export const KNOWLEDGE_REVIEW_TITLE_MAX_BYTES = PROJECT_WORK_LIMITS.TITLE_MAX_BYTES;
export const KNOWLEDGE_REVIEW_BODY_MAX_BYTES = PROJECT_WORK_LIMITS.TEXT_MAX_BYTES;
export const KNOWLEDGE_REVIEW_INBOX_LIMIT = PROJECT_WORK_LIMITS.PAGE_SIZE;
export const INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE = 'INVALID_KNOWLEDGE_REVIEW_RESPONSE';

export const KNOWLEDGE_REVIEW_SWEEP_STATES = ['scanning', 'completed', 'canceled'] as const;
export const KNOWLEDGE_REVIEW_PROPOSAL_STATES = ['pending', 'approved', 'rejected'] as const;
export const KNOWLEDGE_REVIEW_PROPOSAL_BUCKETS = [
  'pending_current',
  'pending_stale',
  'approved',
  'rejected',
] as const;

export type KnowledgeReviewSweepState = (typeof KNOWLEDGE_REVIEW_SWEEP_STATES)[number];
export type KnowledgeReviewProposalState = (typeof KNOWLEDGE_REVIEW_PROPOSAL_STATES)[number];
export type KnowledgeReviewProposalBucket = (typeof KNOWLEDGE_REVIEW_PROPOSAL_BUCKETS)[number];

export function hasScheduledKnowledgeReviewFeature(
  features?: readonly string[] | null,
): boolean {
  if (!Array.isArray(features) || features.length === 0) {
    return false;
  }
  return features.some(
    (feature) =>
      typeof feature === 'string' &&
      feature.trim().toLowerCase() === SCHEDULED_KNOWLEDGE_REVIEW_FEATURE,
  );
}

// Exact wire types mirroring Go structs in internal/store/project_knowledge_review*.go
// and internal/store/project_knowledge.go.

export type KnowledgeReviewPolicy = {
  enabled: boolean;
  revision: number;
  intervalSeconds: number;
  nextAt: number;
};

export type KnowledgeReviewSweep = {
  id: string;
  policyRevision: number;
  scheduledAt: number;
  startedAt: number;
  finishedAt: number;
  scanned: number;
  created: number;
  state: KnowledgeReviewSweepState;
};

export type KnowledgeReviewProposal = {
  id: string;
  projectId: string;
  projectName: string;
  entryId: string;
  entryTitle: string;
  baseVersion: number;
  requirementId: string;
  sourceVersion: number;
  targetVersion: number;
  sweepId: string;
  createdAt: number;
  current: boolean;
  state: KnowledgeReviewProposalState;
  decidedAt: number;
  appliedVersion: number;
};

export type KnowledgeReviewKnowledgeVersion = {
  entryId: string;
  version: number;
  title: string;
  body: string;
  sourceRequirementId?: string;
  sourceVersion?: number;
  sourceStale?: boolean;
  withdrawn: boolean;
  createdAt: number;
  approvedAt?: number;
};

export type KnowledgeReviewDetails = {
  proposal: KnowledgeReviewProposal;
  knowledge: KnowledgeReviewKnowledgeVersion;
  sourceSpecification: string;
  targetSpecification: string;
};

export type KnowledgeReviewSweepListPage = {
  sweeps: KnowledgeReviewSweep[];
  nextBeforeId: string;
};

export type KnowledgeReviewProposalListPage = {
  proposals: KnowledgeReviewProposal[];
  nextBeforeId: string;
};

export type UpdateKnowledgeReviewPolicyInput = {
  enabled: boolean;
  expectedRevision: number;
  intervalSeconds: number;
};

export type UpdateKnowledgeReviewPolicyPayload = {
  enabled: boolean;
  expectedRevision: number;
  intervalSeconds: number;
};

export type ApproveKnowledgeReviewInput = {
  title: string;
  body: string;
};

export type ApproveKnowledgeReviewPayload = {
  title: string;
  body: string;
};

export type RejectKnowledgeReviewPayload = Record<string, never>;

export type KnowledgeReviewDraft = {
  title: string;
  body: string;
  baseTitle: string;
  baseBody: string;
  dirty: boolean;
};

export type KnowledgeReviewPendingDecision =
  | {
      kind: 'approve';
      payload: ApproveKnowledgeReviewPayload;
      errorCode?: string;
    }
  | {
      kind: 'reject';
      errorCode?: string;
    };

export type KnowledgeReviewPolicyValidationCode =
  | 'KNOWLEDGE_REVIEW_ENABLED_INVALID'
  | 'KNOWLEDGE_REVIEW_EXPECTED_REVISION_INVALID'
  | 'KNOWLEDGE_REVIEW_INTERVAL_INVALID'
  | 'KNOWLEDGE_REVIEW_INTERVAL_OUT_OF_RANGE';

export type KnowledgeReviewApprovalValidationCode =
  | 'KNOWLEDGE_REVIEW_TITLE_REQUIRED'
  | 'KNOWLEDGE_REVIEW_TITLE_TOO_LONG'
  | 'KNOWLEDGE_REVIEW_BODY_REQUIRED'
  | 'KNOWLEDGE_REVIEW_BODY_TOO_LONG';

export type KnowledgeReviewPolicyErrorKind =
  | 'unsupported'
  | 'conflict'
  | 'archived'
  | 'not_found'
  | 'uncertain'
  | 'rejected';

export type KnowledgeReviewDecisionErrorKind =
  | 'unsupported'
  | 'stale'
  | 'decided'
  | 'archived'
  | 'not_found'
  | 'uncertain'
  | 'rejected';

export type ParseKnowledgeReviewProposalOptions = {
  expectedProjectId?: string;
  expectedProposalId?: string;
  expectedState?: KnowledgeReviewProposalState;
};

// Internal validation guards & error factory.

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;

function invalidKnowledgeReviewResponseError(): ProjectWorkApiError {
  return new ProjectWorkApiError(
    'Invalid knowledge review response',
    502,
    INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE,
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidSweepState(value: unknown): value is KnowledgeReviewSweepState {
  return (
    typeof value === 'string' &&
    (KNOWLEDGE_REVIEW_SWEEP_STATES as readonly string[]).includes(value)
  );
}

function isValidProposalState(value: unknown): value is KnowledgeReviewProposalState {
  return (
    typeof value === 'string' &&
    (KNOWLEDGE_REVIEW_PROPOSAL_STATES as readonly string[]).includes(value)
  );
}

function requireNonEmptyTrimmedString(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalidKnowledgeReviewResponseError();
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw invalidKnowledgeReviewResponseError();
  }
  return trimmed;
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

// Strict response envelope parsers.

export function parseKnowledgeReviewPolicyResponse(raw: unknown): KnowledgeReviewPolicy {
  if (!isPlainObject(raw) || !isPlainObject(raw.policy)) {
    throw invalidKnowledgeReviewResponseError();
  }
  const { enabled, revision, intervalSeconds, nextAt } = raw.policy;
  if (
    typeof enabled !== 'boolean' ||
    !isPositiveSafeInt(revision) ||
    !isPositiveSafeInt(intervalSeconds) ||
    intervalSeconds < KNOWLEDGE_REVIEW_INTERVAL_MIN_SECONDS ||
    intervalSeconds > KNOWLEDGE_REVIEW_INTERVAL_MAX_SECONDS ||
    !isNonNegativeSafeInt(nextAt)
  ) {
    throw invalidKnowledgeReviewResponseError();
  }
  if (!enabled && nextAt !== 0) {
    throw invalidKnowledgeReviewResponseError();
  }
  if (enabled && nextAt <= 0) {
    throw invalidKnowledgeReviewResponseError();
  }
  return {
    enabled,
    revision,
    intervalSeconds,
    nextAt,
  };
}

export function parseKnowledgeReviewSweepStrict(raw: unknown): KnowledgeReviewSweep {
  if (!isPlainObject(raw)) {
    throw invalidKnowledgeReviewResponseError();
  }
  const id = requireNonEmptyTrimmedString(raw.id);
  const { policyRevision, scheduledAt, startedAt, finishedAt, scanned, created, state } = raw;
  if (
    !isPositiveSafeInt(policyRevision) ||
    !isPositiveSafeInt(scheduledAt) ||
    !isPositiveSafeInt(startedAt) ||
    !isNonNegativeSafeInt(finishedAt) ||
    !isNonNegativeSafeInt(scanned) ||
    !isNonNegativeSafeInt(created) ||
    !isValidSweepState(state)
  ) {
    throw invalidKnowledgeReviewResponseError();
  }
  if (state === 'scanning' && finishedAt !== 0) {
    throw invalidKnowledgeReviewResponseError();
  }
  if ((state === 'completed' || state === 'canceled') && finishedAt <= 0) {
    throw invalidKnowledgeReviewResponseError();
  }
  return {
    id,
    policyRevision,
    scheduledAt,
    startedAt,
    finishedAt,
    scanned,
    created,
    state,
  };
}

export function parseKnowledgeReviewSweepListResponse(
  raw: unknown,
): KnowledgeReviewSweepListPage {
  if (!isPlainObject(raw) || !Array.isArray(raw.sweeps) || typeof raw.nextBeforeId !== 'string') {
    throw invalidKnowledgeReviewResponseError();
  }
  const seen = new Set<string>();
  const sweeps: KnowledgeReviewSweep[] = [];
  for (const item of raw.sweeps) {
    const parsed = parseKnowledgeReviewSweepStrict(item);
    if (seen.has(parsed.id)) {
      throw invalidKnowledgeReviewResponseError();
    }
    seen.add(parsed.id);
    sweeps.push(parsed);
  }
  const nextBeforeId = raw.nextBeforeId.trim();
  if (sweeps.length === 0 && nextBeforeId !== '') {
    throw invalidKnowledgeReviewResponseError();
  }
  return {
    sweeps,
    nextBeforeId,
  };
}

export function parseKnowledgeReviewProposalStrict(
  raw: unknown,
  options?: ParseKnowledgeReviewProposalOptions,
): KnowledgeReviewProposal {
  if (!isPlainObject(raw)) {
    throw invalidKnowledgeReviewResponseError();
  }
  const id = requireNonEmptyTrimmedString(raw.id);
  const projectId = requireNonEmptyTrimmedString(raw.projectId);
  if (typeof raw.projectName !== 'string') {
    throw invalidKnowledgeReviewResponseError();
  }
  const entryId = requireNonEmptyTrimmedString(raw.entryId);
  if (typeof raw.entryTitle !== 'string') {
    throw invalidKnowledgeReviewResponseError();
  }
  const requirementId = requireNonEmptyTrimmedString(raw.requirementId);
  const sweepId = requireNonEmptyTrimmedString(raw.sweepId);

  const {
    baseVersion,
    sourceVersion,
    targetVersion,
    createdAt,
    current,
    state,
    decidedAt,
    appliedVersion,
  } = raw;

  if (
    !isPositiveSafeInt(baseVersion) ||
    !isPositiveSafeInt(sourceVersion) ||
    !isPositiveSafeInt(targetVersion) ||
    targetVersion <= sourceVersion ||
    !isPositiveSafeInt(createdAt) ||
    typeof current !== 'boolean' ||
    !isValidProposalState(state) ||
    !isNonNegativeSafeInt(decidedAt) ||
    !isNonNegativeSafeInt(appliedVersion)
  ) {
    throw invalidKnowledgeReviewResponseError();
  }

  if (state === 'pending') {
    if (decidedAt !== 0 || appliedVersion !== 0) {
      throw invalidKnowledgeReviewResponseError();
    }
  } else if (state === 'approved') {
    if (decidedAt <= 0 || appliedVersion <= baseVersion) {
      throw invalidKnowledgeReviewResponseError();
    }
  } else if (state === 'rejected') {
    if (decidedAt <= 0 || appliedVersion !== 0) {
      throw invalidKnowledgeReviewResponseError();
    }
  }

  if (options?.expectedProjectId !== undefined) {
    const expectedProjectId = options.expectedProjectId.trim();
    if (!expectedProjectId || projectId !== expectedProjectId) {
      throw invalidKnowledgeReviewResponseError();
    }
  }
  if (options?.expectedProposalId !== undefined) {
    const expectedProposalId = options.expectedProposalId.trim();
    if (!expectedProposalId || id !== expectedProposalId) {
      throw invalidKnowledgeReviewResponseError();
    }
  }
  if (options?.expectedState !== undefined && state !== options.expectedState) {
    throw invalidKnowledgeReviewResponseError();
  }

  return {
    id,
    projectId,
    projectName: raw.projectName,
    entryId,
    entryTitle: raw.entryTitle,
    baseVersion,
    requirementId,
    sourceVersion,
    targetVersion,
    sweepId,
    createdAt,
    current,
    state,
    decidedAt,
    appliedVersion,
  };
}

export function parseKnowledgeReviewProposalListResponse(
  raw: unknown,
  expectedProjectId?: string,
): KnowledgeReviewProposalListPage {
  if (
    !isPlainObject(raw) ||
    !Array.isArray(raw.proposals) ||
    typeof raw.nextBeforeId !== 'string'
  ) {
    throw invalidKnowledgeReviewResponseError();
  }
  const proposalOptions =
    expectedProjectId !== undefined ? { expectedProjectId } : undefined;
  const seen = new Set<string>();
  const proposals: KnowledgeReviewProposal[] = [];
  for (const item of raw.proposals) {
    const parsed = parseKnowledgeReviewProposalStrict(item, proposalOptions);
    if (seen.has(parsed.id)) {
      throw invalidKnowledgeReviewResponseError();
    }
    seen.add(parsed.id);
    proposals.push(parsed);
  }
  const nextBeforeId = raw.nextBeforeId.trim();
  if (proposals.length === 0 && nextBeforeId !== '') {
    throw invalidKnowledgeReviewResponseError();
  }
  return {
    proposals,
    nextBeforeId,
  };
}

export function parseKnowledgeReviewDetailsResponse(
  raw: unknown,
  expectedProjectId: string,
  expectedProposalId: string,
): KnowledgeReviewDetails {
  if (!isPlainObject(raw)) {
    throw invalidKnowledgeReviewResponseError();
  }
  const proposal = parseKnowledgeReviewProposalStrict(raw.proposal, {
    expectedProjectId,
    expectedProposalId,
  });

  if (!isPlainObject(raw.knowledge)) {
    throw invalidKnowledgeReviewResponseError();
  }
  const k = raw.knowledge;
  const entryId = requireNonEmptyTrimmedString(k.entryId);
  if (entryId !== proposal.entryId) {
    throw invalidKnowledgeReviewResponseError();
  }
  if (!isPositiveSafeInt(k.version) || k.version !== proposal.baseVersion) {
    throw invalidKnowledgeReviewResponseError();
  }
  if (typeof k.title !== 'string' || typeof k.body !== 'string') {
    throw invalidKnowledgeReviewResponseError();
  }
  if (typeof k.withdrawn !== 'boolean' || !isPositiveSafeInt(k.createdAt)) {
    throw invalidKnowledgeReviewResponseError();
  }

  let sourceRequirementId: string | undefined;
  if (k.sourceRequirementId !== undefined) {
    if (typeof k.sourceRequirementId !== 'string') {
      throw invalidKnowledgeReviewResponseError();
    }
    const trimmedReqId = k.sourceRequirementId.trim();
    if (trimmedReqId) {
      if (trimmedReqId !== proposal.requirementId) {
        throw invalidKnowledgeReviewResponseError();
      }
      sourceRequirementId = trimmedReqId;
    }
  }

  let sourceVersion: number | undefined;
  if (k.sourceVersion !== undefined) {
    if (!isNonNegativeSafeInt(k.sourceVersion)) {
      throw invalidKnowledgeReviewResponseError();
    }
    if (k.sourceVersion > 0) {
      if (k.sourceVersion !== proposal.sourceVersion) {
        throw invalidKnowledgeReviewResponseError();
      }
      sourceVersion = k.sourceVersion;
    }
  }

  let sourceStale: boolean | undefined;
  if (k.sourceStale !== undefined) {
    if (typeof k.sourceStale !== 'boolean') {
      throw invalidKnowledgeReviewResponseError();
    }
    sourceStale = k.sourceStale;
  }

  let approvedAt: number | undefined;
  if (k.approvedAt !== undefined) {
    if (!isNonNegativeSafeInt(k.approvedAt)) {
      throw invalidKnowledgeReviewResponseError();
    }
    approvedAt = k.approvedAt;
  }

  if (typeof raw.sourceSpecification !== 'string' || typeof raw.targetSpecification !== 'string') {
    throw invalidKnowledgeReviewResponseError();
  }

  const knowledge: KnowledgeReviewKnowledgeVersion = {
    entryId,
    version: k.version,
    title: k.title,
    body: k.body,
    ...(sourceRequirementId !== undefined ? { sourceRequirementId } : {}),
    ...(sourceVersion !== undefined ? { sourceVersion } : {}),
    ...(sourceStale !== undefined ? { sourceStale } : {}),
    withdrawn: k.withdrawn,
    createdAt: k.createdAt,
    ...(approvedAt !== undefined ? { approvedAt } : {}),
  };

  return {
    proposal,
    knowledge,
    sourceSpecification: raw.sourceSpecification,
    targetSpecification: raw.targetSpecification,
  };
}

export function parseKnowledgeReviewDecisionResponse(
  raw: unknown,
  expectedProjectId: string,
  expectedProposalId: string,
  expectedState: 'approved' | 'rejected',
): KnowledgeReviewProposal {
  if (!isPlainObject(raw)) {
    throw invalidKnowledgeReviewResponseError();
  }
  return parseKnowledgeReviewProposalStrict(raw.proposal, {
    expectedProjectId,
    expectedProposalId,
    expectedState,
  });
}

// Strict payload builders: return ONLY backend-accepted keys because Go uses DisallowUnknownFields().

export function buildUpdateKnowledgeReviewPolicyPayload(
  input: UpdateKnowledgeReviewPolicyInput,
): UpdateKnowledgeReviewPolicyPayload {
  return {
    enabled: Boolean(input.enabled),
    expectedRevision: input.expectedRevision,
    intervalSeconds: input.intervalSeconds,
  };
}

export function buildApproveKnowledgeReviewPayload(
  input: ApproveKnowledgeReviewInput,
): ApproveKnowledgeReviewPayload {
  return {
    title: typeof input.title === 'string' ? input.title.trim() : '',
    body: typeof input.body === 'string' ? input.body.trim() : '',
  };
}

export function buildRejectKnowledgeReviewPayload(): RejectKnowledgeReviewPayload {
  return {};
}

// Validators mirroring internal/hub/project_knowledge_review.go & internal/hub/project_work.go.

export function validateUpdateKnowledgeReviewPolicyInput(
  input: UpdateKnowledgeReviewPolicyInput,
): KnowledgeReviewPolicyValidationCode | null {
  if (!input || typeof input !== 'object') {
    return 'KNOWLEDGE_REVIEW_ENABLED_INVALID';
  }
  if (typeof input.enabled !== 'boolean') {
    return 'KNOWLEDGE_REVIEW_ENABLED_INVALID';
  }
  if (!isPositiveSafeInt(input.expectedRevision)) {
    return 'KNOWLEDGE_REVIEW_EXPECTED_REVISION_INVALID';
  }
  if (typeof input.intervalSeconds !== 'number' || !Number.isSafeInteger(input.intervalSeconds)) {
    return 'KNOWLEDGE_REVIEW_INTERVAL_INVALID';
  }
  if (
    input.intervalSeconds < KNOWLEDGE_REVIEW_INTERVAL_MIN_SECONDS ||
    input.intervalSeconds > KNOWLEDGE_REVIEW_INTERVAL_MAX_SECONDS
  ) {
    return 'KNOWLEDGE_REVIEW_INTERVAL_OUT_OF_RANGE';
  }
  return null;
}

export function validateApproveKnowledgeReviewInput(
  input: ApproveKnowledgeReviewInput,
): KnowledgeReviewApprovalValidationCode | null {
  const title = input && typeof input.title === 'string' ? input.title.trim() : '';
  const body = input && typeof input.body === 'string' ? input.body.trim() : '';

  if (!title) return 'KNOWLEDGE_REVIEW_TITLE_REQUIRED';
  if (utf8ByteLength(title) > KNOWLEDGE_REVIEW_TITLE_MAX_BYTES) {
    return 'KNOWLEDGE_REVIEW_TITLE_TOO_LONG';
  }
  if (!body) return 'KNOWLEDGE_REVIEW_BODY_REQUIRED';
  if (utf8ByteLength(body) > KNOWLEDGE_REVIEW_BODY_MAX_BYTES) {
    return 'KNOWLEDGE_REVIEW_BODY_TOO_LONG';
  }
  return null;
}

// Error classification.

export function extractKnowledgeReviewErrorCode(err: unknown): string | undefined {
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
 * Returns true ONLY when HTTP status is 404, 405, or 501 AND there is no structured
 * JSON error code, distinguishing older Hubs from JSON 404 `{ code: 'NOT_FOUND' }`.
 */
export function isKnowledgeReviewUnsupportedError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status !== 404 && status !== 405 && status !== 501) {
    return false;
  }
  return extractKnowledgeReviewErrorCode(err) === undefined;
}

export function classifyKnowledgeReviewPolicyError(err: unknown): KnowledgeReviewPolicyErrorKind {
  if (isKnowledgeReviewUnsupportedError(err)) {
    return 'unsupported';
  }
  const code = extractKnowledgeReviewErrorCode(err);
  if (code === 'KNOWLEDGE_REVIEW_POLICY_CHANGED') return 'conflict';
  if (code === 'PROJECT_ARCHIVED') return 'archived';
  if (code === 'NOT_FOUND') return 'not_found';

  const status = extractHttpStatus(err);
  if (status === null || status === 0 || status === 408 || status === 429 || status >= 500) {
    return 'uncertain';
  }
  if (status >= 400 && status < 500) {
    return 'rejected';
  }
  return 'uncertain';
}

export function classifyKnowledgeReviewDecisionError(
  err: unknown,
): KnowledgeReviewDecisionErrorKind {
  if (isKnowledgeReviewUnsupportedError(err)) {
    return 'unsupported';
  }
  const code = extractKnowledgeReviewErrorCode(err);
  if (code === 'KNOWLEDGE_REVIEW_STALE') return 'stale';
  if (code === 'KNOWLEDGE_REVIEW_DECIDED') return 'decided';
  if (code === 'PROJECT_ARCHIVED') return 'archived';
  if (code === 'NOT_FOUND') return 'not_found';

  const status = extractHttpStatus(err);
  if (status === null || status === 0 || status === 408 || status === 429 || status >= 500) {
    return 'uncertain';
  }
  if (status >= 400 && status < 500) {
    return 'rejected';
  }
  return 'uncertain';
}

// API client (7 scheduled knowledge review endpoints in internal/hub/server.go).

export async function getKnowledgeReviewPolicy(
  projectId: string,
  signal?: AbortSignal,
): Promise<KnowledgeReviewPolicy> {
  const cleanProjectId = projectId.trim();
  const raw = await projectWorkFetch<unknown>(
    `/api/projects/${encodeURIComponent(cleanProjectId)}/knowledge-review/policy`,
    { signal },
  );
  return parseKnowledgeReviewPolicyResponse(raw);
}

export async function updateKnowledgeReviewPolicy(
  projectId: string,
  input: UpdateKnowledgeReviewPolicyInput,
  signal?: AbortSignal,
): Promise<KnowledgeReviewPolicy> {
  const cleanProjectId = projectId.trim();
  const raw = await projectWorkFetch<unknown>(
    `/api/projects/${encodeURIComponent(cleanProjectId)}/knowledge-review/policy`,
    {
      method: 'PUT',
      body: buildUpdateKnowledgeReviewPolicyPayload(input),
      signal,
    },
  );
  return parseKnowledgeReviewPolicyResponse(raw);
}

export async function listKnowledgeReviewSweeps(
  projectId: string,
  beforeId?: string,
  signal?: AbortSignal,
): Promise<KnowledgeReviewSweepListPage> {
  const cleanProjectId = projectId.trim();
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(cleanProjectId)}/knowledge-review/sweeps`;
  const raw = await projectWorkFetch<unknown>(qs ? `${basePath}?${qs}` : basePath, { signal });
  return parseKnowledgeReviewSweepListResponse(raw);
}

export async function listKnowledgeReviewProposals(
  projectId: string,
  beforeId?: string,
  signal?: AbortSignal,
): Promise<KnowledgeReviewProposalListPage> {
  const cleanProjectId = projectId.trim();
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(cleanProjectId)}/knowledge-review/proposals`;
  const raw = await projectWorkFetch<unknown>(qs ? `${basePath}?${qs}` : basePath, { signal });
  return parseKnowledgeReviewProposalListResponse(raw, cleanProjectId);
}

export async function getKnowledgeReviewDetails(
  projectId: string,
  proposalId: string,
  signal?: AbortSignal,
): Promise<KnowledgeReviewDetails> {
  const cleanProjectId = projectId.trim();
  const cleanProposalId = proposalId.trim();
  const raw = await projectWorkFetch<unknown>(
    `/api/projects/${encodeURIComponent(cleanProjectId)}/knowledge-review/proposals/${encodeURIComponent(cleanProposalId)}`,
    { signal },
  );
  return parseKnowledgeReviewDetailsResponse(raw, cleanProjectId, cleanProposalId);
}

export async function approveKnowledgeReviewProposal(
  projectId: string,
  proposalId: string,
  input: ApproveKnowledgeReviewInput,
  signal?: AbortSignal,
): Promise<KnowledgeReviewProposal> {
  const cleanProjectId = projectId.trim();
  const cleanProposalId = proposalId.trim();
  const raw = await projectWorkFetch<unknown>(
    `/api/projects/${encodeURIComponent(cleanProjectId)}/knowledge-review/proposals/${encodeURIComponent(cleanProposalId)}/approve`,
    {
      method: 'POST',
      body: buildApproveKnowledgeReviewPayload(input),
      signal,
    },
  );
  return parseKnowledgeReviewDecisionResponse(raw, cleanProjectId, cleanProposalId, 'approved');
}

export async function rejectKnowledgeReviewProposal(
  projectId: string,
  proposalId: string,
  signal?: AbortSignal,
): Promise<KnowledgeReviewProposal> {
  const cleanProjectId = projectId.trim();
  const cleanProposalId = proposalId.trim();
  const raw = await projectWorkFetch<unknown>(
    `/api/projects/${encodeURIComponent(cleanProjectId)}/knowledge-review/proposals/${encodeURIComponent(cleanProposalId)}/reject`,
    {
      method: 'POST',
      body: buildRejectKnowledgeReviewPayload(),
      signal,
    },
  );
  return parseKnowledgeReviewDecisionResponse(raw, cleanProjectId, cleanProposalId, 'rejected');
}

// Pure helpers (zero React/DOM dependencies).

export function classifyKnowledgeReviewProposalBucket(
  proposal: Pick<KnowledgeReviewProposal, 'state' | 'current'>,
): KnowledgeReviewProposalBucket {
  if (proposal.state === 'approved') return 'approved';
  if (proposal.state === 'rejected') return 'rejected';
  return proposal.current === true ? 'pending_current' : 'pending_stale';
}

export function knowledgeReviewScopeKey(
  userId: string,
  projectId: string,
  proposalId?: string,
): string {
  const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
  const cleanProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  const cleanProposalId = typeof proposalId === 'string' ? proposalId.trim() : '';
  return cleanProposalId
    ? `${cleanUserId}::${cleanProjectId}::${cleanProposalId}`
    : `${cleanUserId}::${cleanProjectId}`;
}

export function createKnowledgeReviewDraft(
  details: Pick<KnowledgeReviewDetails, 'knowledge'>,
): KnowledgeReviewDraft {
  const baseTitle = details.knowledge.title;
  const baseBody = details.knowledge.body;
  return {
    title: baseTitle,
    body: baseBody,
    baseTitle,
    baseBody,
    dirty: false,
  };
}

export function updateKnowledgeReviewDraft(
  draft: KnowledgeReviewDraft,
  patch: Partial<ApproveKnowledgeReviewInput>,
): KnowledgeReviewDraft {
  const nextTitle = patch.title !== undefined ? patch.title : draft.title;
  const nextBody = patch.body !== undefined ? patch.body : draft.body;
  return {
    ...draft,
    title: nextTitle,
    body: nextBody,
    dirty: nextTitle !== draft.baseTitle || nextBody !== draft.baseBody,
  };
}

export function isKnowledgeReviewDraftDirty(
  draft:
    | Pick<KnowledgeReviewDraft, 'title' | 'body' | 'baseTitle' | 'baseBody' | 'dirty'>
    | null
    | undefined,
): boolean {
  if (!draft) return false;
  return (
    draft.dirty === true || draft.title !== draft.baseTitle || draft.body !== draft.baseBody
  );
}

export function isKnowledgeReviewDraftMatchingPayload(
  draft: ApproveKnowledgeReviewInput | null | undefined,
  payload: ApproveKnowledgeReviewPayload | null | undefined,
): boolean {
  if (!draft || !payload) return false;
  const normalizedDraft = buildApproveKnowledgeReviewPayload(draft);
  const normalizedPayload = buildApproveKnowledgeReviewPayload(payload);
  return (
    normalizedDraft.title === normalizedPayload.title &&
    normalizedDraft.body === normalizedPayload.body
  );
}

export function mergePaginatedById<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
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

export function formatKnowledgeReviewTimestampUtc(
  unixSeconds: number,
  language: 'en' | 'zh' = 'en',
): string {
  void language;
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return '';
  }
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

export function formatKnowledgeReviewInterval(
  intervalSeconds: number,
  language: 'en' | 'zh',
): string {
  if (
    typeof intervalSeconds !== 'number' ||
    !Number.isSafeInteger(intervalSeconds) ||
    intervalSeconds <= 0
  ) {
    return '';
  }
  if (intervalSeconds < 60) {
    return language === 'zh'
      ? `${intervalSeconds} UTC 秒`
      : `${intervalSeconds} UTC ${intervalSeconds === 1 ? 'second' : 'seconds'}`;
  }

  const days = Math.floor(intervalSeconds / 86400);
  const hours = Math.floor((intervalSeconds % 86400) / 3600);
  const minutes = Math.floor((intervalSeconds % 3600) / 60);
  const remSeconds = intervalSeconds % 60;

  if (language === 'zh') {
    const parts: string[] = [];
    if (days > 0) parts.push(`${days} 天`);
    if (hours > 0) parts.push(`${hours} 小时`);
    if (minutes > 0) parts.push(`${minutes} 分钟`);
    if (remSeconds > 0) parts.push(`${remSeconds} 秒`);
    return `${parts.join(' ')}（${intervalSeconds} UTC 秒）`;
  }

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`);
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  if (remSeconds > 0) parts.push(`${remSeconds} ${remSeconds === 1 ? 'second' : 'seconds'}`);
  return `${parts.join(' ')} (${intervalSeconds} UTC seconds)`;
}
