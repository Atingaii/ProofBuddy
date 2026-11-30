import { ProjectWorkApiError, projectWorkFetch } from './projectWork';

export { ProjectWorkApiError };

export const ASSISTANT_DISPATCH_POLICY_PATH = '/api/assistant/dispatch-policy';

export type AssistantDispatchPolicy = {
  paused: boolean;
  revision: number;
};

export type UpdateAssistantDispatchPolicyInput = {
  paused: boolean;
  expectedRevision: number;
};

export type UpdateAssistantDispatchPolicyPayload = {
  paused: boolean;
  expectedRevision: number;
};

export type AssistantDispatchPolicyValidationCode =
  | 'DISPATCH_POLICY_PAUSED_INVALID'
  | 'DISPATCH_POLICY_EXPECTED_REVISION_INVALID';

export type AssistantDispatchPolicyLoadStatus = 'unknown' | 'ready' | 'unavailable' | 'error';

export type AssistantDispatchPolicyMutationErrorKind =
  | 'conflict'
  | 'unavailable'
  | 'uncertain'
  | 'rejected';

export type PendingDispatchPolicyMutation = {
  paused: boolean;
  expectedRevision: number;
};

export type AssistantDispatchPolicyConflictNotice = {
  code: string;
  attemptedPaused: boolean;
  attemptedRevision: number;
  reconciledPolicy: AssistantDispatchPolicy;
};

export type AssistantDispatchPolicyError = {
  code?: string;
  raw: unknown;
  kind: 'load' | 'conflict' | 'uncertain' | 'rejected';
};

export type AssistantDispatchPolicyState = {
  status: AssistantDispatchPolicyLoadStatus;
  policy: AssistantDispatchPolicy | null;
  loading: boolean;
  mutating: boolean;
  needsRefresh: boolean;
  pendingRetry: PendingDispatchPolicyMutation | null;
  conflictNotice: AssistantDispatchPolicyConflictNotice | null;
  error: AssistantDispatchPolicyError | null;
};

export type AssistantDispatchPolicyEvent =
  | { type: 'reset' }
  | { type: 'load_started' }
  | {
      type: 'load_succeeded';
      policy: AssistantDispatchPolicy;
      preserveConflictNotice?: boolean;
    }
  | { type: 'load_unavailable' }
  | { type: 'load_failed'; code?: string; raw: unknown }
  | { type: 'mutation_started' }
  | { type: 'mutation_succeeded'; policy: AssistantDispatchPolicy }
  | { type: 'mutation_conflict_refetching' }
  | {
      type: 'mutation_conflict_reconciled';
      code?: string;
      attemptedPaused: boolean;
      attemptedRevision: number;
      reconciledPolicy: AssistantDispatchPolicy;
    }
  | { type: 'mutation_conflict_refetch_failed'; code?: string; raw: unknown }
  | {
      type: 'mutation_uncertain';
      paused: boolean;
      expectedRevision: number;
      code?: string;
      raw: unknown;
    }
  | { type: 'mutation_rejected'; code?: string; raw: unknown }
  | { type: 'mutation_unavailable' }
  | { type: 'dismiss_conflict_notice' };

export const INITIAL_ASSISTANT_DISPATCH_POLICY_STATE: AssistantDispatchPolicyState = {
  status: 'unknown',
  policy: null,
  loading: true,
  mutating: false,
  needsRefresh: false,
  pendingRetry: null,
  conflictNotice: null,
  error: null,
};

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;
const DEFAULT_CONFLICT_CODE = 'PROJECT_DISPATCH_POLICY_CHANGED';

function normalizeErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function clonePolicy(policy: AssistantDispatchPolicy): AssistantDispatchPolicy {
  return {
    paused: policy.paused,
    revision: policy.revision,
  };
}

export function extractDispatchPolicyErrorCode(err: unknown): string | undefined {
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
 * Strictly validates `{ policy: { paused: boolean, revision: positive integer } }`.
 * Never fabricates a default `{ paused: false, revision: 1 }` on empty or malformed 200 payloads.
 */
export function parseAssistantDispatchPolicyResponse(raw: unknown): AssistantDispatchPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProjectWorkApiError(
      'Invalid dispatch policy response',
      502,
      'INVALID_POLICY_RESPONSE',
    );
  }
  const policy = (raw as { policy?: unknown }).policy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    throw new ProjectWorkApiError(
      'Invalid dispatch policy response',
      502,
      'INVALID_POLICY_RESPONSE',
    );
  }
  const { paused, revision } = policy as { paused?: unknown; revision?: unknown };
  if (
    typeof paused !== 'boolean' ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  ) {
    throw new ProjectWorkApiError(
      'Invalid dispatch policy response',
      502,
      'INVALID_POLICY_RESPONSE',
    );
  }
  return {
    paused,
    revision,
  };
}

/**
 * Strict payload builder returning ONLY the 2 keys accepted by Go's DisallowUnknownFields() decoder.
 */
export function buildUpdateAssistantDispatchPolicyPayload(
  input: UpdateAssistantDispatchPolicyInput,
): UpdateAssistantDispatchPolicyPayload {
  return {
    paused: Boolean(input.paused),
    expectedRevision: input.expectedRevision,
  };
}

export function validateUpdateAssistantDispatchPolicyInput(
  input: UpdateAssistantDispatchPolicyInput,
): AssistantDispatchPolicyValidationCode | null {
  if (!input || typeof input !== 'object') {
    return 'DISPATCH_POLICY_PAUSED_INVALID';
  }
  if (typeof input.paused !== 'boolean') {
    return 'DISPATCH_POLICY_PAUSED_INVALID';
  }
  if (
    typeof input.expectedRevision !== 'number' ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision < 1
  ) {
    return 'DISPATCH_POLICY_EXPECTED_REVISION_INVALID';
  }
  return null;
}

/**
 * Older-Hub feature-unavailable detection mirroring isProjectSchedulesUnsupportedError:
 * returns true ONLY when HTTP status is 404, 405, or 501 AND there is no structured JSON domain error code.
 * Keeps JSON 404 `{ code: 'NOT_FOUND' }` as a real domain error.
 */
export function isDispatchPolicyUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { status?: unknown };
  const status =
    typeof candidate.status === 'number' && Number.isFinite(candidate.status)
      ? candidate.status
      : null;
  if (status !== 404 && status !== 405 && status !== 501) {
    return false;
  }
  return extractDispatchPolicyErrorCode(err) === undefined;
}

/**
 * Classifies PATCH /api/assistant/dispatch-policy failures:
 * - 'unavailable': older Hub 404/405/501 without structured domain error code
 * - 'conflict': HTTP 409 or code === 'PROJECT_DISPATCH_POLICY_CHANGED'
 * - 'uncertain': network/transport failure (status 0 / TypeError / non-numeric status / 408 / 429 / 5xx)
 * - 'rejected': other definitive 4xx
 */
export function classifyDispatchPolicyMutationError(
  err: unknown,
): AssistantDispatchPolicyMutationErrorKind {
  if (isDispatchPolicyUnsupportedError(err)) {
    return 'unavailable';
  }
  const code = extractDispatchPolicyErrorCode(err);
  let status: number | null = null;
  if (err && typeof err === 'object') {
    const rawStatus = (err as { status?: unknown }).status;
    if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
      status = rawStatus;
    }
  }
  if (status === 409 || code === DEFAULT_CONFLICT_CODE) {
    return 'conflict';
  }
  if (status === null) {
    return 'uncertain';
  }
  if (status === 0 || status === 408 || status === 429 || status >= 500) {
    return 'uncertain';
  }
  if (status >= 400 && status < 500) {
    return 'rejected';
  }
  return 'uncertain';
}

export function resolveDispatchPolicyTransition(
  current: AssistantDispatchPolicyState,
  event: AssistantDispatchPolicyEvent,
): AssistantDispatchPolicyState {
  switch (event.type) {
    case 'reset':
      return INITIAL_ASSISTANT_DISPATCH_POLICY_STATE;

    case 'load_started':
      return {
        ...current,
        loading: true,
        mutating: false,
        error: null,
      };

    case 'load_succeeded':
      return {
        status: 'ready',
        policy: clonePolicy(event.policy),
        loading: false,
        mutating: false,
        needsRefresh: false,
        pendingRetry: null,
        conflictNotice: event.preserveConflictNotice ? current.conflictNotice : null,
        error: null,
      };

    case 'load_unavailable':
    case 'mutation_unavailable':
      return {
        status: 'unavailable',
        policy: null,
        loading: false,
        mutating: false,
        needsRefresh: false,
        pendingRetry: null,
        conflictNotice: null,
        error: null,
      };

    case 'load_failed': {
      const code = normalizeErrorCode(event.code) ?? extractDispatchPolicyErrorCode(event.raw);
      return {
        ...current,
        status: current.policy !== null ? current.status : 'error',
        loading: false,
        mutating: false,
        needsRefresh: true,
        error: {
          ...(code !== undefined ? { code } : {}),
          raw: event.raw,
          kind: 'load',
        },
      };
    }

    case 'mutation_started':
      return {
        ...current,
        loading: false,
        mutating: true,
        conflictNotice: null,
        error: null,
      };

    case 'mutation_succeeded':
      return {
        status: 'ready',
        policy: clonePolicy(event.policy),
        loading: false,
        mutating: false,
        needsRefresh: false,
        pendingRetry: null,
        conflictNotice: null,
        error: null,
      };

    case 'mutation_conflict_refetching':
      return {
        ...current,
        mutating: false,
        loading: true,
        needsRefresh: true,
        pendingRetry: null,
        conflictNotice: null,
        error: null,
      };

    case 'mutation_conflict_reconciled': {
      const reconciled = clonePolicy(event.reconciledPolicy);
      return {
        status: 'ready',
        policy: reconciled,
        mutating: false,
        loading: false,
        needsRefresh: false,
        pendingRetry: null,
        conflictNotice: {
          code: normalizeErrorCode(event.code) ?? DEFAULT_CONFLICT_CODE,
          attemptedPaused: event.attemptedPaused,
          attemptedRevision: event.attemptedRevision,
          reconciledPolicy: reconciled,
        },
        error: null,
      };
    }

    case 'mutation_conflict_refetch_failed':
      return {
        status: 'error',
        policy: null,
        mutating: false,
        loading: false,
        needsRefresh: true,
        pendingRetry: null,
        conflictNotice: null,
        error: {
          code: normalizeErrorCode(event.code) ?? DEFAULT_CONFLICT_CODE,
          raw: event.raw,
          kind: 'conflict',
        },
      };

    case 'mutation_uncertain': {
      const code = normalizeErrorCode(event.code) ?? extractDispatchPolicyErrorCode(event.raw);
      return {
        ...current,
        mutating: false,
        loading: false,
        pendingRetry: {
          paused: event.paused,
          expectedRevision: event.expectedRevision,
        },
        conflictNotice: null,
        error: {
          ...(code !== undefined ? { code } : {}),
          raw: event.raw,
          kind: 'uncertain',
        },
      };
    }

    case 'mutation_rejected': {
      const code = normalizeErrorCode(event.code) ?? extractDispatchPolicyErrorCode(event.raw);
      return {
        ...current,
        mutating: false,
        loading: false,
        pendingRetry: null,
        error: {
          ...(code !== undefined ? { code } : {}),
          raw: event.raw,
          kind: 'rejected',
        },
      };
    }

    case 'dismiss_conflict_notice':
      if (current.conflictNotice === null) return current;
      return {
        ...current,
        conflictNotice: null,
      };
  }
}

export function canMutateDispatchPolicy(state: AssistantDispatchPolicyState): boolean {
  return (
    state.status === 'ready' &&
    state.policy !== null &&
    !state.loading &&
    !state.mutating &&
    !state.needsRefresh &&
    state.pendingRetry === null
  );
}

export function canRetryPendingDispatchPolicyMutation(
  state: AssistantDispatchPolicyState,
): boolean {
  return (
    state.pendingRetry !== null &&
    !state.mutating &&
    !state.loading &&
    state.status !== 'unavailable'
  );
}

export async function getAssistantDispatchPolicy(
  signal?: AbortSignal,
): Promise<AssistantDispatchPolicy> {
  const raw = await projectWorkFetch<unknown>(ASSISTANT_DISPATCH_POLICY_PATH, { signal });
  return parseAssistantDispatchPolicyResponse(raw);
}

export async function updateAssistantDispatchPolicy(
  input: UpdateAssistantDispatchPolicyInput,
  signal?: AbortSignal,
): Promise<AssistantDispatchPolicy> {
  const raw = await projectWorkFetch<unknown>(ASSISTANT_DISPATCH_POLICY_PATH, {
    method: 'PATCH',
    body: buildUpdateAssistantDispatchPolicyPayload(input),
    signal,
  });
  return parseAssistantDispatchPolicyResponse(raw);
}
