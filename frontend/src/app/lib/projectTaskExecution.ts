import type { Agent, BridgeCLICapability, OrchestrationRun, Session } from './types';
import {
  PROJECT_WORK_LIMITS,
  ProjectWorkApiError,
  machineReportedDirs,
  mergeById,
  projectWorkFetch,
  utf8ByteLength,
} from './projectWork';

export { ProjectWorkApiError, mergeById };

// Constants mirroring internal/protocol/envelope.go & internal/hub/{orchestration,default_assistant,project_runs}.go.
export const COLLABORATION_TEMPLATE_THREE_RUNTIMES = 'codex-claude-antigravity-v1';
export const PROJECT_TASK_MIN_CAPABILITY_VERSION = 2;
export const PROJECT_TASK_MAX_TURNS_MIN = 1;
export const PROJECT_TASK_MAX_TURNS_MAX = 12;
export const PROJECT_TASK_MAX_TURNS_DEFAULT = 2;
export const PROJECT_TASK_REQUEST_ID_MAX_BYTES = 128;
export const PROJECT_TASK_PENDING_STORAGE_PREFIX = 'codexBridge.projectTaskRunPending.v1:';
const PROJECT_TASK_PENDING_MAX_ENTRIES = 64;
export const ASSISTANT_SUPPORTED_RUNTIMES = ['', 'antigravity', 'opencode'] as const;

const PROJECT_DELIVERY_HEAD_REGEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TEMPLATE_THREE_RUNTIMES_REQUIRED = ['codex', 'claude', 'antigravity'] as const;

export type ProjectTaskRunStatus =
  | 'queued'
  | 'running'
  | 'canceling'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'missing'
  | string;

export type ProjectDeliveryCandidate = {
  gitHead: string;
  promptSeq: number;
  requirementVersion: number;
  evidenceSeq: number;
};

export type ProjectTaskExecutionDetail = {
  id: string;
  projectId: string;
  title: string;
  goal: string;
  requirementId: string;
  requirementVersion: number;
  archived: boolean;
  runId: string;
  runRequirementVersion: number;
  lastPromptSeq: number;
  runStatus?: ProjectTaskRunStatus;
  /** True when the Hub response explicitly included the `deliveryCandidate` field (null or object); false on legacy Hubs. */
  deliveryCandidateSupported?: boolean;
  /** Server-attested delivery candidate (null if none eligible; undefined if Hub predates deliveryCandidate). */
  deliveryCandidate?: ProjectDeliveryCandidate | null;
};

export type RunProjectTaskInput = {
  requirementVersion: number;
  prompt?: string;
  template?: string;
  maxTurns?: number;
  restartNativeTasks?: string[];
  requestId?: string;
};

export type ProjectTaskRunReceipt = {
  runId: string;
  promptSeq: number;
};

export type RunProjectTaskPayload = {
  requirementVersion: number;
  prompt?: string;
  template?: string;
  maxTurns?: number;
  restartNativeTasks?: string[];
  requestId?: string;
};

export type PendingTaskRunSubmission = {
  requestId: string;
  fingerprint: string;
  payload: RunProjectTaskPayload;
  uncertain: boolean;
};

export type StoredPendingTaskRunSubmission = {
  userId: string;
  projectId: string;
  taskId: string;
  requestId: string;
  fingerprint: string;
  payload: RunProjectTaskPayload;
  createdAt: number;
};

export type TaskRunErrorKind = 'uncertain' | 'definitive_conflict' | 'definitive_rejection';

export type ProjectDeliveryCommand = {
  eventSeq: number;
  command: string;
  exitCode: number;
};

export type ProjectDelivery = {
  id: string;
  taskId: string;
  runId: string;
  promptSeq: number;
  requirementVersion: number;
  evidenceSeq: number;
  gitHead: string;
  sourceDigest: string;
  commands: ProjectDeliveryCommand[];
  createdAt: number;
  acceptedAt?: number;
};

export type ProjectDeliveryListPage = {
  deliveries: ProjectDelivery[];
  nextBeforeId: string;
};

export type SubmitProjectDeliveryInput = {
  head: string;
  requirementVersion: number;
};

export type DeliveryEvidenceState =
  | 'current_accepted'
  | 'current_ready'
  | 'stale_revision'
  | 'stale_prompt'
  | 'stale_run';

export type DeliveryEvidenceClassification = {
  state: DeliveryEvidenceState;
  isCurrent: boolean;
  canAccept: boolean;
  accepted: boolean;
  reason:
    | 'current'
    | 'project_archived'
    | 'requirement_version_changed'
    | 'run_version_mismatch'
    | 'superseded_prompt'
    | 'different_run';
};

export type DeliverySubmissionReadiness = {
  ready: boolean;
  reason:
    | 'ready'
    | 'project_archived'
    | 'no_run'
    | 'run_not_completed'
    | 'no_prompt'
    | 'revision_drift'
    | 'candidate_unsupported'
    | 'no_verified_candidate'
    | 'candidate_stale';
  candidate?: ProjectDeliveryCandidate;
};

export type AssistantRuntime = (typeof ASSISTANT_SUPPORTED_RUNTIMES)[number];

export type AssistantLoadState = 'unknown' | 'confirmed_unbound' | 'confirmed_bound';

export type AssistantLoadSnapshot = {
  loadState: AssistantLoadState;
  assistant: Session | null;
  unboundAfterDelete: boolean;
  loadError: string;
};

export type AssistantLoadTransitionEvent =
  | { type: 'load_succeeded'; assistant: Session | null; markUnboundAfterDelete?: boolean }
  | { type: 'load_failed'; error: string }
  | { type: 'bound'; assistant: Session }
  | { type: 'clear_error' };

export const INITIAL_ASSISTANT_LOAD_SNAPSHOT: AssistantLoadSnapshot = {
  loadState: 'unknown',
  assistant: null,
  unboundAfterDelete: false,
  loadError: '',
};

export type CreateDefaultAssistantInput = {
  agentId: string;
  runtime?: AssistantRuntime;
};

export type AssistantRouteState = 'pending' | 'applied' | 'rejected';

export type AssistantRoute = {
  id: string;
  requestId: string;
  sessionId: string;
  projectId: string;
  taskId: string;
  requirementVersion: number;
  prompt: string;
  state: AssistantRouteState;
  runId?: string;
  promptSeq?: number;
  createdAt: number;
  updatedAt: number;
};

export type AssistantRouteListPage = {
  routes: AssistantRoute[];
  nextBeforeId: string;
};

export type ProjectTaskCapabilityAssessment = {
  machineFound: boolean;
  machineOnline: boolean;
  directoryAdvertised: boolean;
  durableTaskGraph: boolean;
  projectTasksVersion: number;
  legacyProjectTasksOnly: boolean;
  projectTasksSupported: boolean;
  baseOrchestrationReady: boolean;
  baseOrchestrationReason:
    | 'ready'
    | 'machine_unavailable'
    | 'machine_offline'
    | 'directory_unavailable'
    | 'durable_runtime_unavailable'
    | 'legacy_bridge_upgrade_required'
    | 'missing_orchestration_clis'
    | 'approval_mode_unavailable';
  canRunDefault: boolean;
  templateThreeRuntimesReady: boolean;
  templateThreeRuntimesReason:
    | 'ready'
    | 'machine_unavailable'
    | 'machine_offline'
    | 'durable_runtime_unavailable'
    | 'template_not_advertised'
    | 'runtime_review_approval_unavailable';
  missingTemplateRuntimes: string[];
};

export type AssistantRuntimeAssessment = {
  runtime: AssistantRuntime;
  available: boolean;
  reason:
    | 'ready'
    | 'machine_unavailable'
    | 'machine_offline'
    | 'runtime_unavailable'
    | 'approval_mode_unavailable';
  requiresOnlineForBinding: boolean;
};

export type ProjectTaskExecutionValidationCode =
  | 'TASK_REQUIREMENT_VERSION_INVALID'
  | 'TASK_PROMPT_TOO_LONG'
  | 'TASK_TEMPLATE_INVALID'
  | 'TASK_MAX_TURNS_INVALID'
  | 'TASK_REQUEST_ID_INVALID'
  | 'DELIVERY_HEAD_REQUIRED'
  | 'DELIVERY_HEAD_INVALID'
  | 'DELIVERY_REQUIREMENT_VERSION_INVALID'
  | 'ASSISTANT_MACHINE_REQUIRED'
  | 'ASSISTANT_RUNTIME_INVALID';

// Pure helpers (zero React/DOM dependencies).

export function orchestrationRunPath(runId: string): string {
  const clean = runId.trim();
  return clean ? `/orchestrate/runs/${encodeURIComponent(clean)}` : '/orchestrate';
}

export function chatSessionPath(sid: string): string {
  const clean = sid.trim();
  return clean ? `/?sid=${encodeURIComponent(clean)}` : '/';
}

/**
 * Pure state-machine reducer for Default Assistant (/workspace) confirmation state:
 * - Never transitions from 'unknown' to 'confirmed_unbound' on load failure.
 * - Preserves a confirmed bound Session across transient refresh failures.
 * - Transitions to 'confirmed_unbound' ONLY on a confirmed successful explicit null response.
 */
export function resolveAssistantLoadTransition(
  current: AssistantLoadSnapshot,
  event: AssistantLoadTransitionEvent,
): AssistantLoadSnapshot {
  switch (event.type) {
    case 'clear_error':
      if (!current.loadError) return current;
      return { ...current, loadError: '' };
    case 'load_succeeded':
      if (event.assistant) {
        return {
          loadState: 'confirmed_bound',
          assistant: event.assistant,
          unboundAfterDelete: false,
          loadError: '',
        };
      }
      return {
        loadState: 'confirmed_unbound',
        assistant: null,
        unboundAfterDelete:
          event.markUnboundAfterDelete === true ||
          current.assistant !== null ||
          current.unboundAfterDelete,
        loadError: '',
      };
    case 'load_failed':
      return {
        loadState: current.loadState,
        assistant: current.assistant,
        unboundAfterDelete: current.unboundAfterDelete,
        loadError: event.error,
      };
    case 'bound':
      return {
        loadState: 'confirmed_bound',
        assistant: event.assistant,
        unboundAfterDelete: false,
        loadError: '',
      };
  }
}

export function normalizeDeliveryHead(raw: string): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isValidDeliveryHead(raw: string): boolean {
  return PROJECT_DELIVERY_HEAD_REGEX.test(normalizeDeliveryHead(raw));
}

export function isTaskRevisionDrifted(
  task: Pick<ProjectTaskExecutionDetail, 'runId' | 'requirementVersion' | 'runRequirementVersion'>,
): boolean {
  return Boolean(task.runId && task.runRequirementVersion !== task.requirementVersion);
}

export function isActiveRunStatus(status?: string): boolean {
  return status === 'queued' || status === 'running' || status === 'canceling';
}

export function isRecoverableEmptyBoundRun(
  task: Pick<ProjectTaskExecutionDetail, 'runId' | 'lastPromptSeq' | 'runStatus'>,
): boolean {
  return Boolean(task.runId && task.lastPromptSeq === 0 && task.runStatus === 'queued');
}

/**
 * Mirrors internal/store/project_deliveries.go:180 (AcceptProjectDelivery):
 * acceptance requires an unarchived project and exact match on runId,
 * lastPromptSeq (> 0), requirementVersion, and runRequirementVersion.
 */
export function classifyDeliveryEvidence(
  delivery: ProjectDelivery,
  task: ProjectTaskExecutionDetail,
): DeliveryEvidenceClassification {
  const accepted = Boolean(delivery.acceptedAt && delivery.acceptedAt > 0);

  if (!task.runId || task.runId !== delivery.runId) {
    return {
      state: 'stale_run',
      isCurrent: false,
      canAccept: false,
      accepted,
      reason: 'different_run',
    };
  }

  if (task.requirementVersion !== delivery.requirementVersion) {
    return {
      state: 'stale_revision',
      isCurrent: false,
      canAccept: false,
      accepted,
      reason: 'requirement_version_changed',
    };
  }

  if (task.runRequirementVersion !== delivery.requirementVersion) {
    return {
      state: 'stale_revision',
      isCurrent: false,
      canAccept: false,
      accepted,
      reason: 'run_version_mismatch',
    };
  }

  if (task.lastPromptSeq <= 0 || task.lastPromptSeq !== delivery.promptSeq) {
    return {
      state: 'stale_prompt',
      isCurrent: false,
      canAccept: false,
      accepted,
      reason: 'superseded_prompt',
    };
  }

  const state: DeliveryEvidenceState = accepted ? 'current_accepted' : 'current_ready';
  if (task.archived) {
    return {
      state,
      isCurrent: true,
      canAccept: false,
      accepted,
      reason: 'project_archived',
    };
  }

  return {
    state,
    isCurrent: true,
    canAccept: !accepted,
    accepted,
    reason: 'current',
  };
}

/**
 * Mirrors internal/store/project_deliveries.go (SubmitProjectDelivery) and
 * GET /api/projects/{projectID}/tasks/{taskID} `deliveryCandidate` attestation.
 * Only a server-attested candidate matching the task's current completed run,
 * latest promptSeq, and requirementVersion may be submitted.
 * Legacy Hubs that omit `deliveryCandidate` (`deliveryCandidateSupported !== true`)
 * report `candidate_unsupported` ("evidence unavailable").
 */
export function canSubmitTaskDelivery(
  task: ProjectTaskExecutionDetail,
): DeliverySubmissionReadiness {
  if (task.archived) {
    return { ready: false, reason: 'project_archived' };
  }
  if (!task.runId) {
    return { ready: false, reason: 'no_run' };
  }
  if (task.runStatus !== 'completed') {
    return { ready: false, reason: 'run_not_completed' };
  }
  if (task.lastPromptSeq <= 0) {
    return { ready: false, reason: 'no_prompt' };
  }
  if (task.runRequirementVersion !== task.requirementVersion) {
    return { ready: false, reason: 'revision_drift' };
  }
  if (task.deliveryCandidateSupported !== true) {
    return { ready: false, reason: 'candidate_unsupported' };
  }
  const candidate = task.deliveryCandidate;
  if (!candidate) {
    return { ready: false, reason: 'no_verified_candidate' };
  }
  if (
    !isValidDeliveryHead(candidate.gitHead) ||
    !Number.isInteger(candidate.evidenceSeq) ||
    candidate.evidenceSeq <= 0 ||
    candidate.promptSeq !== task.lastPromptSeq ||
    candidate.requirementVersion !== task.requirementVersion
  ) {
    return { ready: false, reason: 'candidate_stale' };
  }
  return { ready: true, reason: 'ready', candidate };
}

export function generateTaskRunRequestId(): string {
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
  return `ptr_${timePart}_${randPart}`;
}

export function taskRunInputFingerprint(
  input: Omit<RunProjectTaskInput, 'requestId'>,
): string {
  const normalized = buildRunProjectTaskPayload({
    requirementVersion: input.requirementVersion,
    prompt: input.prompt,
    template: input.template,
    maxTurns: input.maxTurns,
    restartNativeTasks: input.restartNativeTasks,
  });
  return JSON.stringify({
    requirementVersion: normalized.requirementVersion,
    prompt: normalized.prompt ?? '',
    template: normalized.template ?? '',
    maxTurns: normalized.maxTurns ?? null,
    restartNativeTasks: normalized.restartNativeTasks ?? [],
  });
}

/**
 * Maintains one stable `requestId` across uncertain retries of the exact same
 * captured submission, and rotates to a fresh `requestId` whenever the user
 * submits a new/edited instruction or adopts a different requirementVersion.
 */
export function prepareTaskRunSubmission(
  currentInput: Omit<RunProjectTaskInput, 'requestId'>,
  pending: PendingTaskRunSubmission | null,
  idFactory: () => string = generateTaskRunRequestId,
): PendingTaskRunSubmission {
  const fingerprint = taskRunInputFingerprint(currentInput);
  if (pending && pending.fingerprint === fingerprint && pending.requestId.trim()) {
    return {
      requestId: pending.requestId,
      fingerprint: pending.fingerprint,
      payload: pending.payload,
      uncertain: false,
    };
  }
  const requestId = idFactory().trim();
  const payload = buildRunProjectTaskPayload({
    ...currentInput,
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
 * Classifies POST /tasks/{taskID}/runs failures for retry-key lifecycle:
 * - 'uncertain': transport drop, timeout, 408/429/5xx — keep the exact same
 *   requestId and captured payload so retrying replays idempotently.
 * - 'definitive_conflict': HTTP 409 — rotate key, preserve draft, refresh scopes.
 * - 'definitive_rejection': other 4xx — rotate key, preserve draft.
 */
export function classifyTaskRunError(err: unknown): TaskRunErrorKind {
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

function isValidStoredPendingTaskRun(
  raw: unknown,
  userId: string,
): raw is StoredPendingTaskRunSubmission {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (rec.userId !== userId) return false;
  if (typeof rec.projectId !== 'string' || !rec.projectId.trim()) return false;
  if (typeof rec.taskId !== 'string' || !rec.taskId.trim()) return false;
  if (
    typeof rec.requestId !== 'string' ||
    !rec.requestId.trim() ||
    utf8ByteLength(rec.requestId.trim()) > PROJECT_TASK_REQUEST_ID_MAX_BYTES
  ) {
    return false;
  }
  if (typeof rec.fingerprint !== 'string' || !rec.fingerprint.trim()) return false;
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) return false;
  if (!rec.payload || typeof rec.payload !== 'object' || Array.isArray(rec.payload)) return false;
  const payload = rec.payload as Record<string, unknown>;
  if (
    typeof payload.requirementVersion !== 'number' ||
    !Number.isInteger(payload.requirementVersion) ||
    payload.requirementVersion < 0
  ) {
    return false;
  }
  if (payload.requestId !== rec.requestId.trim()) return false;
  if (payload.prompt !== undefined && typeof payload.prompt !== 'string') return false;
  if (payload.template !== undefined && typeof payload.template !== 'string') return false;
  if (
    payload.maxTurns !== undefined &&
    (typeof payload.maxTurns !== 'number' || !Number.isInteger(payload.maxTurns) || payload.maxTurns <= 0)
  ) {
    return false;
  }
  if (
    payload.restartNativeTasks !== undefined &&
    (!Array.isArray(payload.restartNativeTasks) ||
      !payload.restartNativeTasks.every((item) => typeof item === 'string' && item.trim().length > 0))
  ) {
    return false;
  }
  return true;
}

/**
 * Account-scoped browser sessionStorage persistence for in-flight / uncertain
 * POST /tasks/{taskID}/runs requests (mirroring userInput.ts storage hygiene).
 */
export function loadPendingTaskRunStorage(
  storage: Storage,
  userId: string,
): StoredPendingTaskRunSubmission[] {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return [];
  try {
    const raw = storage.getItem(PROJECT_TASK_PENDING_STORAGE_PREFIX + cleanUserId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > PROJECT_TASK_PENDING_MAX_ENTRIES) {
      return [];
    }
    const valid: StoredPendingTaskRunSubmission[] = [];
    for (const entry of parsed) {
      if (!isValidStoredPendingTaskRun(entry, cleanUserId)) continue;
      const requestId = entry.requestId.trim();
      const normalizedPayload = buildRunProjectTaskPayload({
        requirementVersion: entry.payload.requirementVersion,
        prompt: entry.payload.prompt,
        template: entry.payload.template,
        maxTurns: entry.payload.maxTurns,
        restartNativeTasks: entry.payload.restartNativeTasks,
        requestId,
      });
      valid.push({
        userId: cleanUserId,
        projectId: entry.projectId.trim(),
        taskId: entry.taskId.trim(),
        requestId,
        fingerprint: entry.fingerprint.trim(),
        payload: normalizedPayload,
        createdAt: entry.createdAt,
      });
    }
    return valid;
  } catch {
    return [];
  }
}

export function savePendingTaskRunStorage(
  storage: Storage,
  userId: string,
  entries: StoredPendingTaskRunSubmission[],
): void {
  const cleanUserId = userId.trim();
  if (!cleanUserId) return;
  const key = PROJECT_TASK_PENDING_STORAGE_PREFIX + cleanUserId;
  if (entries.length === 0) {
    storage.removeItem(key);
    return;
  }
  const bounded = [...entries]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, PROJECT_TASK_PENDING_MAX_ENTRIES);
  storage.setItem(key, JSON.stringify(bounded));
}

export function loadPendingTaskRunForTask(
  storage: Storage,
  userId: string,
  projectId: string,
  taskId: string,
): PendingTaskRunSubmission | null {
  const cleanProjectId = projectId.trim();
  const cleanTaskId = taskId.trim();
  if (!cleanProjectId || !cleanTaskId) return null;
  const entries = loadPendingTaskRunStorage(storage, userId);
  const match = entries.find(
    (entry) => entry.projectId === cleanProjectId && entry.taskId === cleanTaskId,
  );
  if (!match) return null;
  return {
    requestId: match.requestId,
    fingerprint: match.fingerprint,
    payload: match.payload,
    uncertain: true,
  };
}

export function upsertPendingTaskRunForTask(
  storage: Storage,
  userId: string,
  projectId: string,
  taskId: string,
  submission: PendingTaskRunSubmission,
  nowMs: number = Date.now(),
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanTaskId = taskId.trim();
  const cleanRequestId = submission.requestId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanTaskId || !cleanRequestId) return;
  const existing = loadPendingTaskRunStorage(storage, cleanUserId).filter(
    (entry) => !(entry.projectId === cleanProjectId && entry.taskId === cleanTaskId),
  );
  existing.unshift({
    userId: cleanUserId,
    projectId: cleanProjectId,
    taskId: cleanTaskId,
    requestId: cleanRequestId,
    fingerprint: submission.fingerprint,
    payload: buildRunProjectTaskPayload({
      ...submission.payload,
      requestId: cleanRequestId,
    }),
    createdAt: nowMs,
  });
  savePendingTaskRunStorage(storage, cleanUserId, existing);
}

export function removePendingTaskRunForTask(
  storage: Storage,
  userId: string,
  projectId: string,
  taskId: string,
  expectedRequestId?: string,
): void {
  const cleanUserId = userId.trim();
  const cleanProjectId = projectId.trim();
  const cleanTaskId = taskId.trim();
  if (!cleanUserId || !cleanProjectId || !cleanTaskId) return;
  const existing = loadPendingTaskRunStorage(storage, cleanUserId);
  const expected = expectedRequestId?.trim();
  const next = existing.filter((entry) => {
    if (entry.projectId !== cleanProjectId || entry.taskId !== cleanTaskId) {
      return true;
    }
    if (expected && entry.requestId !== expected) {
      return true;
    }
    return false;
  });
  if (next.length !== existing.length) {
    savePendingTaskRunStorage(storage, cleanUserId, next);
  }
}

export function clearPendingTaskRunStorage(storage: Storage, userId?: string): void {
  if (userId) {
    storage.removeItem(PROJECT_TASK_PENDING_STORAGE_PREFIX + userId.trim());
    return;
  }
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (key?.startsWith(PROJECT_TASK_PENDING_STORAGE_PREFIX)) {
      storage.removeItem(key);
    }
  }
}

export function clearPendingTaskRunStorageExcept(
  storage: Storage,
  keepUserId?: string | null,
): boolean {
  const cleanKeep = typeof keepUserId === 'string' ? keepUserId.trim() : '';
  const keepKey = cleanKeep ? PROJECT_TASK_PENDING_STORAGE_PREFIX + cleanKeep : '';
  let keys: Array<string | null> = [];
  try {
    keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  } catch {
    return false;
  }
  let foundForeign = false;
  for (const key of keys) {
    if (key?.startsWith(PROJECT_TASK_PENDING_STORAGE_PREFIX) && key !== keepKey) {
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

function hasReviewRequiredCapability(capability: BridgeCLICapability | undefined | null): boolean {
  return (
    capability?.available === true &&
    capability?.browserApproval === true &&
    capability?.approvalMode === 'review-required'
  );
}

/**
 * Mirrors:
 * - internal/hub/project_runs.go:validateProjectExecutionDirectory
 * - internal/hub/pool.go:projectTaskRuntimeAvailable (ProjectTaskContextVersion = 2)
 * - internal/hub/orchestration.go:validateOrchestrationCapabilities
 * - internal/hub/pool.go:collaborationTemplateAvailable
 */
export function assessProjectTaskCapabilities(
  agent: Agent | null | undefined,
  projectCwd: string,
): ProjectTaskCapabilityAssessment {
  const machineFound = Boolean(agent);
  const machineOnline = Boolean(agent && agent.online === true);
  const cleanCwd = typeof projectCwd === 'string' ? projectCwd.trim() : '';
  const directoryAdvertised = Boolean(
    agent && cleanCwd && machineReportedDirs(agent).includes(cleanCwd),
  );

  // Only an online Bridge has live capabilities in Hub's Pool.
  const caps = machineOnline ? agent?.capabilities : undefined;
  const durableTaskGraph = caps?.durableTaskGraph === true;
  const projectTasksVersion =
    typeof caps?.projectTasks === 'number' &&
    Number.isInteger(caps.projectTasks) &&
    caps.projectTasks > 0
      ? caps.projectTasks
      : 0;
  const legacyProjectTasksOnly = durableTaskGraph && projectTasksVersion === 1;
  const projectTasksSupported =
    durableTaskGraph && projectTasksVersion >= PROJECT_TASK_MIN_CAPABILITY_VERSION;

  let baseOrchestrationReason: ProjectTaskCapabilityAssessment['baseOrchestrationReason'];
  if (!machineFound) {
    baseOrchestrationReason = 'machine_unavailable';
  } else if (!machineOnline) {
    baseOrchestrationReason = 'machine_offline';
  } else if (!directoryAdvertised) {
    baseOrchestrationReason = 'directory_unavailable';
  } else if (!durableTaskGraph || projectTasksVersion < 1) {
    baseOrchestrationReason = 'durable_runtime_unavailable';
  } else if (legacyProjectTasksOnly) {
    baseOrchestrationReason = 'legacy_bridge_upgrade_required';
  } else {
    const claudeCap = caps?.orchestration?.claude;
    const codexCap = caps?.orchestration?.codex;
    if (claudeCap?.available !== true || codexCap?.available !== true) {
      baseOrchestrationReason = 'missing_orchestration_clis';
    } else {
      const approvalPolicy = caps?.approvalPolicy?.toLowerCase() ?? '';
      const sandbox = caps?.sandbox?.toLowerCase() ?? '';
      const metadataApprovalMode = caps?.metadata?.approvalMode?.toLowerCase() ?? '';
      const autoExecuteBypass =
        (approvalPolicy === 'never' && sandbox === 'danger-full-access') ||
        metadataApprovalMode === 'auto-execute' ||
        metadataApprovalMode === 'strict-workspace';
      if (
        !autoExecuteBypass &&
        (claudeCap.browserApproval !== true || codexCap.browserApproval !== true)
      ) {
        baseOrchestrationReason = 'approval_mode_unavailable';
      } else {
        baseOrchestrationReason = 'ready';
      }
    }
  }

  const baseOrchestrationReady = baseOrchestrationReason === 'ready';
  const canRunDefault = baseOrchestrationReady;

  let templateThreeRuntimesReason: ProjectTaskCapabilityAssessment['templateThreeRuntimesReason'];
  const missingTemplateRuntimes: string[] = [];

  if (!machineFound) {
    templateThreeRuntimesReason = 'machine_unavailable';
  } else if (!machineOnline) {
    templateThreeRuntimesReason = 'machine_offline';
  } else if (!durableTaskGraph || !projectTasksSupported) {
    templateThreeRuntimesReason = 'durable_runtime_unavailable';
  } else if (
    !Array.isArray(caps?.collaborationTemplates) ||
    !caps.collaborationTemplates.includes(COLLABORATION_TEMPLATE_THREE_RUNTIMES)
  ) {
    templateThreeRuntimesReason = 'template_not_advertised';
  } else {
    for (const runtime of TEMPLATE_THREE_RUNTIMES_REQUIRED) {
      if (!hasReviewRequiredCapability(caps.orchestration?.[runtime])) {
        missingTemplateRuntimes.push(runtime);
      }
    }
    templateThreeRuntimesReason =
      missingTemplateRuntimes.length > 0 ? 'runtime_review_approval_unavailable' : 'ready';
  }

  return {
    machineFound,
    machineOnline,
    directoryAdvertised,
    durableTaskGraph,
    projectTasksVersion,
    legacyProjectTasksOnly,
    projectTasksSupported,
    baseOrchestrationReady,
    baseOrchestrationReason,
    canRunDefault,
    templateThreeRuntimesReady: templateThreeRuntimesReason === 'ready',
    templateThreeRuntimesReason,
    missingTemplateRuntimes,
  };
}

/**
 * Mirrors internal/hub/default_assistant.go and internal/hub/pool.go:chatRuntimeAvailable.
 * Passive runtime discovery never grants chat execution capability.
 */
export function assessAssistantRuntimeCapability(
  agent: Agent | null | undefined,
  runtime: AssistantRuntime,
): AssistantRuntimeAssessment {
  const requiresOnlineForBinding = runtime !== '';
  if (!ASSISTANT_SUPPORTED_RUNTIMES.includes(runtime)) {
    return {
      runtime,
      available: false,
      reason: 'runtime_unavailable',
      requiresOnlineForBinding: true,
    };
  }
  if (!agent) {
    return {
      runtime,
      available: false,
      reason: 'machine_unavailable',
      requiresOnlineForBinding,
    };
  }
  if (runtime === '') {
    return {
      runtime: '',
      available: true,
      reason: 'ready',
      requiresOnlineForBinding: false,
    };
  }
  if (agent.online !== true) {
    return {
      runtime,
      available: false,
      reason: 'machine_offline',
      requiresOnlineForBinding: true,
    };
  }
  const capability = agent.capabilities?.chat?.[runtime];
  if (!capability || capability.available !== true) {
    return {
      runtime,
      available: false,
      reason: 'runtime_unavailable',
      requiresOnlineForBinding: true,
    };
  }
  if (capability.browserApproval !== true || capability.approvalMode !== 'review-required') {
    return {
      runtime,
      available: false,
      reason: 'approval_mode_unavailable',
      requiresOnlineForBinding: true,
    };
  }
  return {
    runtime,
    available: true,
    reason: 'ready',
    requiresOnlineForBinding: true,
  };
}

// Strict payload builders: return ONLY backend-accepted keys (Go uses DisallowUnknownFields()).

export function buildRunProjectTaskPayload(input: RunProjectTaskInput): RunProjectTaskPayload {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  const template = typeof input.template === 'string' ? input.template.trim() : '';
  const maxTurns =
    typeof input.maxTurns === 'number' && Number.isInteger(input.maxTurns) && input.maxTurns > 0
      ? input.maxTurns
      : undefined;
  let restartNativeTasks: string[] | undefined;
  if (Array.isArray(input.restartNativeTasks)) {
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const rawTask of input.restartNativeTasks) {
      if (typeof rawTask !== 'string') continue;
      const trimmed = rawTask.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      normalized.push(trimmed);
    }
    if (normalized.length > 0) {
      restartNativeTasks = normalized;
    }
  }
  const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
  return {
    requirementVersion: input.requirementVersion,
    ...(prompt ? { prompt } : {}),
    ...(template ? { template } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(restartNativeTasks ? { restartNativeTasks } : {}),
    ...(requestId ? { requestId } : {}),
  };
}

export function buildSubmitProjectDeliveryPayload(input: SubmitProjectDeliveryInput): {
  head: string;
  requirementVersion: number;
} {
  return {
    head: normalizeDeliveryHead(input.head),
    requirementVersion: input.requirementVersion,
  };
}

export function buildCreateDefaultAssistantPayload(input: CreateDefaultAssistantInput): {
  agentId: string;
  runtime?: AssistantRuntime;
} {
  const agentId = typeof input.agentId === 'string' ? input.agentId.trim() : '';
  const runtime = typeof input.runtime === 'string' ? (input.runtime.trim() as AssistantRuntime) : '';
  return {
    agentId,
    ...(runtime ? { runtime } : {}),
  };
}

// Validators mirroring Go backend constraints.

export function validateRunProjectTaskInput(
  input: RunProjectTaskInput,
): ProjectTaskExecutionValidationCode | null {
  if (!Number.isInteger(input.requirementVersion) || input.requirementVersion < 0) {
    return 'TASK_REQUIREMENT_VERSION_INVALID';
  }
  if (typeof input.prompt === 'string') {
    const prompt = input.prompt.trim();
    if (prompt && utf8ByteLength(prompt) > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES) {
      return 'TASK_PROMPT_TOO_LONG';
    }
  }
  if (typeof input.template === 'string') {
    const template = input.template.trim();
    if (template && template !== COLLABORATION_TEMPLATE_THREE_RUNTIMES) {
      return 'TASK_TEMPLATE_INVALID';
    }
  }
  if (input.maxTurns !== undefined) {
    if (
      !Number.isInteger(input.maxTurns) ||
      input.maxTurns < PROJECT_TASK_MAX_TURNS_MIN ||
      input.maxTurns > PROJECT_TASK_MAX_TURNS_MAX
    ) {
      return 'TASK_MAX_TURNS_INVALID';
    }
  }
  if (input.requestId !== undefined) {
    if (typeof input.requestId !== 'string') {
      return 'TASK_REQUEST_ID_INVALID';
    }
    const requestId = input.requestId.trim();
    if (!requestId || utf8ByteLength(requestId) > PROJECT_TASK_REQUEST_ID_MAX_BYTES) {
      return 'TASK_REQUEST_ID_INVALID';
    }
  }
  return null;
}

export function validateSubmitProjectDeliveryInput(
  input: SubmitProjectDeliveryInput,
): ProjectTaskExecutionValidationCode | null {
  const head = normalizeDeliveryHead(input.head);
  if (!head) {
    return 'DELIVERY_HEAD_REQUIRED';
  }
  if (!PROJECT_DELIVERY_HEAD_REGEX.test(head)) {
    return 'DELIVERY_HEAD_INVALID';
  }
  if (!Number.isInteger(input.requirementVersion) || input.requirementVersion < 0) {
    return 'DELIVERY_REQUIREMENT_VERSION_INVALID';
  }
  return null;
}

export function validateCreateDefaultAssistantInput(
  input: CreateDefaultAssistantInput,
): ProjectTaskExecutionValidationCode | null {
  const agentId = typeof input.agentId === 'string' ? input.agentId.trim() : '';
  if (!agentId) {
    return 'ASSISTANT_MACHINE_REQUIRED';
  }
  if (input.runtime !== undefined) {
    if (
      typeof input.runtime !== 'string' ||
      !ASSISTANT_SUPPORTED_RUNTIMES.includes(input.runtime.trim() as AssistantRuntime)
    ) {
      return 'ASSISTANT_RUNTIME_INVALID';
    }
  }
  return null;
}

// Response normalizers.

function normalizeDeliveryCandidate(raw: unknown): ProjectDeliveryCandidate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const gitHead = normalizeDeliveryHead(typeof rec.gitHead === 'string' ? rec.gitHead : '');
  const promptSeq = typeof rec.promptSeq === 'number' && Number.isInteger(rec.promptSeq) ? rec.promptSeq : 0;
  const requirementVersion =
    typeof rec.requirementVersion === 'number' && Number.isInteger(rec.requirementVersion)
      ? rec.requirementVersion
      : -1;
  const evidenceSeq =
    typeof rec.evidenceSeq === 'number' && Number.isInteger(rec.evidenceSeq) ? rec.evidenceSeq : 0;
  if (!PROJECT_DELIVERY_HEAD_REGEX.test(gitHead) || promptSeq <= 0 || requirementVersion < 0 || evidenceSeq <= 0) {
    return null;
  }
  return {
    gitHead,
    promptSeq,
    requirementVersion,
    evidenceSeq,
  };
}

function normalizeTaskRunReceipt(raw: unknown): ProjectTaskRunReceipt | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  const runId = typeof rec.runId === 'string' ? rec.runId.trim() : '';
  const promptSeq =
    typeof rec.promptSeq === 'number' && Number.isInteger(rec.promptSeq) && rec.promptSeq > 0
      ? rec.promptSeq
      : 0;
  if (!runId || promptSeq <= 0) {
    return undefined;
  }
  return { runId, promptSeq };
}

function normalizeTaskExecutionDetail(
  raw: ProjectTaskExecutionDetail & Record<string, unknown>,
): ProjectTaskExecutionDetail {
  const hasCandidateField =
    Boolean(raw) &&
    typeof raw === 'object' &&
    Object.prototype.hasOwnProperty.call(raw, 'deliveryCandidate') &&
    raw.deliveryCandidate !== undefined;
  const detail: ProjectTaskExecutionDetail = {
    id: raw.id,
    projectId: raw.projectId,
    title: raw.title,
    goal: raw.goal,
    requirementId: typeof raw.requirementId === 'string' ? raw.requirementId : '',
    requirementVersion: typeof raw.requirementVersion === 'number' ? raw.requirementVersion : 0,
    archived: Boolean(raw.archived),
    runId: typeof raw.runId === 'string' ? raw.runId : '',
    runRequirementVersion:
      typeof raw.runRequirementVersion === 'number' ? raw.runRequirementVersion : 0,
    lastPromptSeq: typeof raw.lastPromptSeq === 'number' ? raw.lastPromptSeq : 0,
    deliveryCandidateSupported: hasCandidateField,
  };
  if (typeof raw.runStatus === 'string' && raw.runStatus) {
    detail.runStatus = raw.runStatus;
  }
  if (hasCandidateField) {
    detail.deliveryCandidate = normalizeDeliveryCandidate(raw.deliveryCandidate);
  }
  return detail;
}

function normalizeProjectDelivery(raw: ProjectDelivery): ProjectDelivery {
  return {
    ...raw,
    commands: Array.isArray(raw?.commands) ? raw.commands : [],
  };
}

// API functions (10 endpoints across Project Task Execution, Deliveries, Default Assistant, Assistant Routes).

export async function getProjectTaskExecution(
  projectId: string,
  taskId: string,
  signal?: AbortSignal,
): Promise<ProjectTaskExecutionDetail> {
  const data = await projectWorkFetch<{ task: ProjectTaskExecutionDetail & Record<string, unknown> }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`,
    { signal },
  );
  return normalizeTaskExecutionDetail(data.task);
}

export async function runProjectTask(
  projectId: string,
  taskId: string,
  input: RunProjectTaskInput,
  signal?: AbortSignal,
): Promise<{ run: OrchestrationRun; receipt?: ProjectTaskRunReceipt }> {
  const data = await projectWorkFetch<{ run: OrchestrationRun; receipt?: unknown }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/runs`,
    {
      method: 'POST',
      body: buildRunProjectTaskPayload(input),
      signal,
    },
  );
  const receipt = normalizeTaskRunReceipt(data.receipt);
  return receipt ? { run: data.run, receipt } : { run: data.run };
}

export async function listProjectDeliveries(
  projectId: string,
  taskId: string,
  beforeId?: string,
  signal?: AbortSignal,
): Promise<ProjectDeliveryListPage> {
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const basePath = `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/deliveries`;
  const data = await projectWorkFetch<Partial<ProjectDeliveryListPage>>(
    qs ? `${basePath}?${qs}` : basePath,
    { signal },
  );
  return {
    deliveries: Array.isArray(data.deliveries)
      ? data.deliveries.map(normalizeProjectDelivery)
      : [],
    nextBeforeId: typeof data.nextBeforeId === 'string' ? data.nextBeforeId : '',
  };
}

export async function submitProjectDelivery(
  projectId: string,
  taskId: string,
  input: SubmitProjectDeliveryInput,
  signal?: AbortSignal,
): Promise<ProjectDelivery> {
  const data = await projectWorkFetch<{ delivery: ProjectDelivery }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/deliveries`,
    {
      method: 'POST',
      body: buildSubmitProjectDeliveryPayload(input),
      signal,
    },
  );
  return normalizeProjectDelivery(data.delivery);
}

export async function acceptProjectDelivery(
  projectId: string,
  taskId: string,
  deliveryId: string,
  signal?: AbortSignal,
): Promise<ProjectDelivery> {
  const data = await projectWorkFetch<{ delivery: ProjectDelivery }>(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/deliveries/${encodeURIComponent(deliveryId)}/accept`,
    {
      method: 'POST',
      signal,
    },
  );
  return normalizeProjectDelivery(data.delivery);
}

function parseDefaultAssistantResponse(raw: unknown): Session | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProjectWorkApiError('unexpected default assistant response', 502, 'OPERATION_FAILED');
  }
  const record = raw as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, 'assistant')) {
    throw new ProjectWorkApiError('unexpected default assistant response', 502, 'OPERATION_FAILED');
  }
  const assistant = record.assistant;
  if (assistant === null) {
    return null;
  }
  if (
    assistant &&
    typeof assistant === 'object' &&
    !Array.isArray(assistant) &&
    typeof (assistant as { id?: unknown }).id === 'string' &&
    (assistant as { id: string }).id.trim().length > 0
  ) {
    return assistant as Session;
  }
  throw new ProjectWorkApiError('unexpected default assistant response', 502, 'OPERATION_FAILED');
}

export async function getDefaultAssistant(signal?: AbortSignal): Promise<Session | null> {
  const data = await projectWorkFetch<unknown>('/api/assistant', { signal });
  return parseDefaultAssistantResponse(data);
}

export async function createDefaultAssistant(
  input: CreateDefaultAssistantInput,
  signal?: AbortSignal,
): Promise<Session> {
  const data = await projectWorkFetch<{ assistant: Session }>('/api/assistant', {
    method: 'POST',
    body: buildCreateDefaultAssistantPayload(input),
    signal,
  });
  return data.assistant;
}

export async function listAssistantRoutes(
  beforeId?: string,
  signal?: AbortSignal,
): Promise<AssistantRouteListPage> {
  const params = new URLSearchParams();
  const cursor = beforeId?.trim();
  if (cursor) params.set('beforeId', cursor);
  const qs = params.toString();
  const data = await projectWorkFetch<Partial<AssistantRouteListPage>>(
    qs ? `/api/assistant/routes?${qs}` : '/api/assistant/routes',
    { signal },
  );
  return {
    routes: Array.isArray(data.routes) ? data.routes : [],
    nextBeforeId: typeof data.nextBeforeId === 'string' ? data.nextBeforeId : '',
  };
}

export async function acceptAssistantRoute(
  routeId: string,
  signal?: AbortSignal,
): Promise<AssistantRoute> {
  const data = await projectWorkFetch<{ route: AssistantRoute }>(
    `/api/assistant/routes/${encodeURIComponent(routeId)}/accept`,
    {
      method: 'POST',
      signal,
    },
  );
  return data.route;
}

export async function rejectAssistantRoute(
  routeId: string,
  signal?: AbortSignal,
): Promise<AssistantRoute> {
  const data = await projectWorkFetch<{ route: AssistantRoute }>(
    `/api/assistant/routes/${encodeURIComponent(routeId)}/reject`,
    {
      method: 'POST',
      signal,
    },
  );
  return data.route;
}
