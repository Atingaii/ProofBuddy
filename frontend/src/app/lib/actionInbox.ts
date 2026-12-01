import type { Agent, UserInputOption, UserInputQuestion, UserInputRequest } from './types';

export const INBOX_RUN_LIMIT = 24;
export const INBOX_SCHEDULE_ISSUE_LIMIT = 50;
export const INBOX_KNOWLEDGE_REVIEW_LIMIT = 50;

export type InboxApprovalRequest = {
  instanceId?: string;
  executionId?: string;
  requestId: string;
  kind: string;
  command?: string;
  cwd?: string;
  reason?: string;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  runId?: string;
  promptId?: string;
  params?: unknown;
};

export type InboxRunInteraction = {
  id: string;
  agentId: string;
  title: string;
  approvals: InboxApprovalRequest[];
  questions: UserInputRequest[];
};

export type InboxDelivery = {
  projectId: string;
  taskId: string;
  deliveryId: string;
  runId: string;
  title: string;
  requirementVersion: number;
  gitHead: string;
};

export type InboxScheduleIssueState = 'blocked' | 'deferred';

export type InboxScheduleIssue = {
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  scheduleId: string;
  occurrenceId: string;
  requirementVersion: number;
  state: InboxScheduleIssueState;
  reason: string;
  nextAttemptAt?: number;
};

export type InboxKnowledgeReviewState = 'pending' | 'approved' | 'rejected';

export type InboxKnowledgeReview = {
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
  state: InboxKnowledgeReviewState;
  decidedAt: number;
  appliedVersion: number;
};

export type ActionInboxSnapshot = {
  interactions: InboxRunInteraction[];
  deliveries: InboxDelivery[];
  scheduleIssues: InboxScheduleIssue[];
  knowledgeReviews: InboxKnowledgeReview[];
  unavailableRunIds: string[];
  hasMoreRuns: boolean;
  hasMoreDeliveries: boolean;
  hasMoreScheduleIssues: boolean;
  scheduleIssuesUnavailable: boolean;
  hasMoreKnowledgeReviews: boolean;
  knowledgeReviewsUnavailable: boolean;
};

export type ActionInboxItemKind =
  | 'approval'
  | 'question'
  | 'delivery'
  | 'schedule_issue'
  | 'knowledge_review';
export type ActionInboxFilter =
  | 'all'
  | 'approvals'
  | 'questions'
  | 'deliveries'
  | 'schedule_issues'
  | 'knowledge_reviews';
export type ActionInboxPriority = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type ActionInboxApprovalItem = {
  id: string;
  kind: 'approval';
  priority: 1;
  runId: string;
  agentId: string;
  runTitle: string;
  approval: InboxApprovalRequest;
  targetPath: string;
};

export type ActionInboxQuestionItem = {
  id: string;
  kind: 'question';
  priority: 2 | 3;
  blocking: boolean;
  runId: string;
  agentId: string;
  runTitle: string;
  question: UserInputRequest;
  targetPath: string;
};

export type ActionInboxDeliveryItem = {
  id: string;
  kind: 'delivery';
  priority: 4;
  delivery: InboxDelivery;
  targetPath: string;
  runPath: string | null;
};

export type ActionInboxScheduleIssueItem = {
  id: string;
  kind: 'schedule_issue';
  priority: 5 | 6;
  issue: InboxScheduleIssue;
  targetPath: string;
};

export type ActionInboxKnowledgeReviewItem = {
  id: string;
  kind: 'knowledge_review';
  priority: 7;
  proposal: InboxKnowledgeReview;
};

export type ActionInboxItem =
  | ActionInboxApprovalItem
  | ActionInboxQuestionItem
  | ActionInboxDeliveryItem
  | ActionInboxScheduleIssueItem
  | ActionInboxKnowledgeReviewItem;

export type BuildActionInboxItemsOptions = {
  includeKnowledgeReviews?: boolean;
};

export type ActionInboxCounts = {
  all: number;
  approvals: number;
  questions: number;
  blockingQuestions: number;
  nonBlockingQuestions: number;
  deliveries: number;
  scheduleIssues: number;
  blockedScheduleIssues: number;
  deferredScheduleIssues: number;
  knowledgeReviews: number;
  unavailableRuns: number;
};

export type ResolvedInboxMachine = {
  name: string;
  online: boolean | null;
  found: boolean;
};

export class ActionInboxApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ActionInboxApiError';
    this.status = status;
    this.code = code;
  }
}

export function emptyActionInboxSnapshot(): ActionInboxSnapshot {
  return {
    interactions: [],
    deliveries: [],
    scheduleIssues: [],
    knowledgeReviews: [],
    unavailableRunIds: [],
    hasMoreRuns: false,
    hasMoreDeliveries: false,
    hasMoreScheduleIssues: false,
    scheduleIssuesUnavailable: false,
    hasMoreKnowledgeReviews: false,
    knowledgeReviewsUnavailable: false,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function asNonNegativeInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  return 0;
}

function normalizeUserInputOption(raw: unknown): UserInputOption | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asTrimmedString(record.id);
  const label = asTrimmedString(record.label);
  if (!id && !label) return null;
  const description = asOptionalString(record.description);
  return {
    id: id || label,
    label: label || id,
    ...(description ? { description } : {}),
  };
}

function normalizeUserInputQuestion(raw: unknown, index: number): UserInputQuestion | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asTrimmedString(record.id) || `q-${index + 1}`;
  const question = asString(record.question).trim();
  const header = asOptionalString(record.header);
  if (!question && !header) return null;
  const options = Array.isArray(record.options)
    ? record.options.map(normalizeUserInputOption).filter((opt): opt is UserInputOption => opt !== null)
    : undefined;
  const selectionMode: 'single' | 'multiple' =
    record.selectionMode === 'multiple' ? 'multiple' : 'single';
  return {
    id,
    ...(header ? { header } : {}),
    question: question || header || '',
    ...(options && options.length > 0 ? { options } : {}),
    selectionMode,
    ...(record.allowCustom === true ? { allowCustom: true } : {}),
    ...(record.secret === true ? { secret: true } : {}),
  };
}

function normalizeInboxApproval(raw: unknown, fallbackRunId: string): InboxApprovalRequest | null {
  const record = asRecord(raw);
  if (!record) return null;
  const requestId = asTrimmedString(record.requestId);
  if (!requestId) return null;
  const kind = asTrimmedString(record.kind);
  const command = asString(record.command).trim() || undefined;
  const cwd = asString(record.cwd).trim() || undefined;
  const reason = asString(record.reason).trim() || undefined;
  const instanceId = asOptionalString(record.instanceId);
  const executionId = asOptionalString(record.executionId);
  const threadId = asOptionalString(record.threadId);
  const turnId = asOptionalString(record.turnId);
  const itemId = asOptionalString(record.itemId);
  const runId = asOptionalString(record.runId) || fallbackRunId || undefined;
  const promptId = asOptionalString(record.promptId);
  return {
    requestId,
    kind,
    ...(instanceId ? { instanceId } : {}),
    ...(executionId ? { executionId } : {}),
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {}),
    ...(reason ? { reason } : {}),
    ...(threadId ? { threadId } : {}),
    ...(turnId ? { turnId } : {}),
    ...(itemId ? { itemId } : {}),
    ...(runId ? { runId } : {}),
    ...(promptId ? { promptId } : {}),
    ...(record.params !== undefined ? { params: record.params } : {}),
  };
}

function normalizeInboxQuestion(raw: unknown, fallbackRunId: string): UserInputRequest | null {
  const record = asRecord(raw);
  if (!record) return null;
  const requestId = asTrimmedString(record.requestId);
  if (!requestId) return null;
  const runId = asTrimmedString(record.runId) || fallbackRunId;
  const executionId = asTrimmedString(record.executionId);
  const instanceId = asOptionalString(record.instanceId);
  const workerId = asOptionalString(record.workerId);
  const turnId = asOptionalString(record.turnId);
  const cli = asTrimmedString(record.cli);
  const blocking = record.blocking !== false;
  const questions = Array.isArray(record.questions)
    ? record.questions
      .map((item, idx) => normalizeUserInputQuestion(item, idx))
      .filter((q): q is UserInputQuestion => q !== null)
    : [];
  const revision = asNonNegativeInt(record.revision);
  return {
    requestId,
    runId,
    executionId,
    ...(instanceId ? { instanceId } : {}),
    ...(workerId ? { workerId } : {}),
    ...(turnId ? { turnId } : {}),
    cli,
    blocking,
    questions,
    revision,
  };
}

function normalizeInboxInteraction(raw: unknown): InboxRunInteraction | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asTrimmedString(record.id);
  if (!id) return null;
  const agentId = asTrimmedString(record.agentId);
  const title = asString(record.title).trim();
  const approvals = Array.isArray(record.approvals)
    ? record.approvals
      .map((item) => normalizeInboxApproval(item, id))
      .filter((item): item is InboxApprovalRequest => item !== null)
    : [];
  const questions = Array.isArray(record.questions)
    ? record.questions
      .map((item) => normalizeInboxQuestion(item, id))
      .filter((item): item is UserInputRequest => item !== null)
    : [];
  return {
    id,
    agentId,
    title,
    approvals,
    questions,
  };
}

function normalizeInboxDelivery(raw: unknown): InboxDelivery | null {
  const record = asRecord(raw);
  if (!record) return null;
  const projectId = asTrimmedString(record.projectId);
  const taskId = asTrimmedString(record.taskId);
  const deliveryId = asTrimmedString(record.deliveryId);
  if (!projectId || !taskId || !deliveryId) return null;
  return {
    projectId,
    taskId,
    deliveryId,
    runId: asTrimmedString(record.runId),
    title: asString(record.title).trim(),
    requirementVersion: asNonNegativeInt(record.requirementVersion),
    gitHead: asTrimmedString(record.gitHead),
  };
}

function normalizeInboxScheduleIssue(raw: unknown): InboxScheduleIssue | null {
  const record = asRecord(raw);
  if (!record) return null;
  const projectId = asTrimmedString(record.projectId);
  const taskId = asTrimmedString(record.taskId);
  const scheduleId = asTrimmedString(record.scheduleId);
  const occurrenceId = asTrimmedString(record.occurrenceId);
  if (!projectId || !taskId || !scheduleId || !occurrenceId) return null;
  const state: InboxScheduleIssueState | null =
    record.state === 'blocked' || record.state === 'deferred' ? record.state : null;
  if (!state) return null;
  const truncatedNextAttemptAt =
    typeof record.nextAttemptAt === 'number' && Number.isFinite(record.nextAttemptAt)
      ? Math.trunc(record.nextAttemptAt)
      : 0;
  const nextAttemptAt = truncatedNextAttemptAt > 0 ? truncatedNextAttemptAt : undefined;
  return {
    projectId,
    projectName: asTrimmedString(record.projectName),
    taskId,
    taskTitle: asTrimmedString(record.taskTitle),
    scheduleId,
    occurrenceId,
    requirementVersion: asNonNegativeInt(record.requirementVersion),
    state,
    reason: asTrimmedString(record.reason),
    ...(nextAttemptAt !== undefined ? { nextAttemptAt } : {}),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function parseInboxKnowledgeReview(raw: unknown): InboxKnowledgeReview | null {
  if (!isPlainObject(raw)) return null;

  if (
    typeof raw.id !== 'string' ||
    typeof raw.projectId !== 'string' ||
    typeof raw.projectName !== 'string' ||
    typeof raw.entryId !== 'string' ||
    typeof raw.entryTitle !== 'string' ||
    typeof raw.requirementId !== 'string' ||
    typeof raw.sweepId !== 'string'
  ) {
    return null;
  }

  const id = raw.id.trim();
  const projectId = raw.projectId.trim();
  const entryId = raw.entryId.trim();
  const requirementId = raw.requirementId.trim();
  const sweepId = raw.sweepId.trim();
  if (!id || !projectId || !entryId || !requirementId || !sweepId) {
    return null;
  }

  if (
    !isSafeInt(raw.baseVersion) ||
    raw.baseVersion < 1 ||
    !isSafeInt(raw.sourceVersion) ||
    raw.sourceVersion < 1 ||
    !isSafeInt(raw.targetVersion) ||
    raw.targetVersion <= raw.sourceVersion ||
    !isSafeInt(raw.createdAt) ||
    raw.createdAt <= 0 ||
    !isSafeInt(raw.decidedAt) ||
    raw.decidedAt < 0 ||
    !isSafeInt(raw.appliedVersion) ||
    raw.appliedVersion < 0
  ) {
    return null;
  }

  if (typeof raw.current !== 'boolean') {
    return null;
  }

  const state: InboxKnowledgeReviewState | null =
    raw.state === 'pending' || raw.state === 'approved' || raw.state === 'rejected'
      ? raw.state
      : null;
  if (!state) {
    return null;
  }

  if (state === 'pending' && (raw.decidedAt !== 0 || raw.appliedVersion !== 0)) {
    return null;
  }
  if (state === 'approved' && (raw.decidedAt <= 0 || raw.appliedVersion <= raw.baseVersion)) {
    return null;
  }
  if (state === 'rejected' && (raw.decidedAt <= 0 || raw.appliedVersion !== 0)) {
    return null;
  }

  return {
    id,
    projectId,
    projectName: raw.projectName.trim(),
    entryId,
    entryTitle: raw.entryTitle.trim(),
    baseVersion: raw.baseVersion,
    requirementId,
    sourceVersion: raw.sourceVersion,
    targetVersion: raw.targetVersion,
    sweepId,
    createdAt: raw.createdAt,
    current: raw.current,
    state,
    decidedAt: raw.decidedAt,
    appliedVersion: raw.appliedVersion,
  };
}

export function normalizeActionInboxSnapshot(raw: unknown): ActionInboxSnapshot {
  const record = asRecord(raw);
  if (!record) return emptyActionInboxSnapshot();

  const interactions = Array.isArray(record.interactions)
    ? record.interactions
      .map(normalizeInboxInteraction)
      .filter((item): item is InboxRunInteraction => item !== null)
    : [];

  const deliveries = Array.isArray(record.deliveries)
    ? record.deliveries
      .map(normalizeInboxDelivery)
      .filter((item): item is InboxDelivery => item !== null)
    : [];

  const scheduleIssues = Array.isArray(record.scheduleIssues)
    ? record.scheduleIssues
      .map(normalizeInboxScheduleIssue)
      .filter((item): item is InboxScheduleIssue => item !== null)
    : [];

  const knowledgeReviews: InboxKnowledgeReview[] = [];
  let knowledgeReviewsUnavailable = record.knowledgeReviewsUnavailable === true;
  let hasMoreKnowledgeReviews = record.hasMoreKnowledgeReviews === true;
  if (record.knowledgeReviews !== undefined) {
    if (!Array.isArray(record.knowledgeReviews)) {
      knowledgeReviewsUnavailable = true;
      hasMoreKnowledgeReviews = false;
    } else {
      const seenProposalIds = new Set<string>();
      for (const rawProposal of record.knowledgeReviews) {
        const proposal = parseInboxKnowledgeReview(rawProposal);
        if (!proposal) {
          knowledgeReviewsUnavailable = true;
          continue;
        }
        if (seenProposalIds.has(proposal.id)) {
          knowledgeReviewsUnavailable = true;
          continue;
        }
        seenProposalIds.add(proposal.id);
        if (
          proposal.state !== 'pending' ||
          !proposal.current ||
          proposal.decidedAt !== 0 ||
          proposal.appliedVersion !== 0
        ) {
          continue;
        }
        knowledgeReviews.push(proposal);
      }
    }
  }

  const unavailableRunIds: string[] = [];
  if (Array.isArray(record.unavailableRunIds)) {
    const seen = new Set<string>();
    for (const rawId of record.unavailableRunIds) {
      const id = asTrimmedString(rawId);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unavailableRunIds.push(id);
    }
  }

  return {
    interactions,
    deliveries,
    scheduleIssues,
    knowledgeReviews,
    unavailableRunIds,
    hasMoreRuns: record.hasMoreRuns === true,
    hasMoreDeliveries: record.hasMoreDeliveries === true,
    hasMoreScheduleIssues: record.hasMoreScheduleIssues === true,
    scheduleIssuesUnavailable: record.scheduleIssuesUnavailable === true,
    hasMoreKnowledgeReviews,
    knowledgeReviewsUnavailable,
  };
}

export function isInboxUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: unknown }).status;
  if (status !== 404) return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && code.trim().length > 0) {
    return false;
  }
  return true;
}

export function buildInboxRunPath(runId: string): string {
  const cleanRunId = runId.trim();
  if (!cleanRunId) return '/orchestrate';
  return `/orchestrate/runs/${encodeURIComponent(cleanRunId)}`;
}

export function buildInboxDeliveryWorkPath(
  delivery: Pick<InboxDelivery, 'projectId' | 'taskId' | 'deliveryId'>,
): string {
  const cleanProjectId = delivery.projectId.trim();
  if (!cleanProjectId) return '/work';
  const base = `/work/projects/${encodeURIComponent(cleanProjectId)}`;
  const queryParts: string[] = [];
  const cleanTaskId = delivery.taskId.trim();
  const cleanDeliveryId = delivery.deliveryId.trim();
  if (cleanTaskId) queryParts.push(`task=${encodeURIComponent(cleanTaskId)}`);
  if (cleanDeliveryId) queryParts.push(`delivery=${encodeURIComponent(cleanDeliveryId)}`);
  return queryParts.length > 0 ? `${base}?${queryParts.join('&')}` : base;
}

export function buildInboxScheduleIssueWorkPath(
  issue: Pick<InboxScheduleIssue, 'projectId' | 'taskId' | 'scheduleId' | 'occurrenceId'>,
): string {
  const cleanProjectId = issue.projectId.trim();
  if (!cleanProjectId) return '/work';
  const base = `/work/projects/${encodeURIComponent(cleanProjectId)}`;
  const queryParts: string[] = [];
  const cleanTaskId = issue.taskId.trim();
  const cleanScheduleId = issue.scheduleId.trim();
  const cleanOccurrenceId = issue.occurrenceId.trim();
  if (cleanTaskId) queryParts.push(`task=${encodeURIComponent(cleanTaskId)}`);
  if (cleanScheduleId) queryParts.push(`schedule=${encodeURIComponent(cleanScheduleId)}`);
  if (cleanOccurrenceId) queryParts.push(`occurrence=${encodeURIComponent(cleanOccurrenceId)}`);
  return queryParts.length > 0 ? `${base}?${queryParts.join('&')}` : base;
}

export function buildActionInboxItems(
  snapshot: ActionInboxSnapshot,
  options?: BuildActionInboxItemsOptions,
): ActionInboxItem[] {
  const collected: Array<{ item: ActionInboxItem; order: number }> = [];
  let order = 0;

  for (const run of snapshot.interactions) {
    const runPath = buildInboxRunPath(run.id);
    for (const approval of run.approvals) {
      collected.push({
        order: order++,
        item: {
          id: `approval:${run.id}:${approval.requestId}`,
          kind: 'approval',
          priority: 1,
          runId: run.id,
          agentId: run.agentId,
          runTitle: run.title,
          approval,
          targetPath: runPath,
        },
      });
    }
    for (const question of run.questions) {
      const blocking = question.blocking !== false;
      collected.push({
        order: order++,
        item: {
          id: `question:${run.id}:${question.requestId}`,
          kind: 'question',
          priority: blocking ? 2 : 3,
          blocking,
          runId: run.id,
          agentId: run.agentId,
          runTitle: run.title,
          question,
          targetPath: runPath,
        },
      });
    }
  }

  for (const delivery of snapshot.deliveries) {
    const runPath = delivery.runId ? buildInboxRunPath(delivery.runId) : null;
    collected.push({
      order: order++,
      item: {
        id: `delivery:${delivery.projectId}:${delivery.taskId}:${delivery.deliveryId}`,
        kind: 'delivery',
        priority: 4,
        delivery,
        targetPath: buildInboxDeliveryWorkPath(delivery),
        runPath,
      },
    });
  }

  for (const issue of snapshot.scheduleIssues) {
    collected.push({
      order: order++,
      item: {
        id: `schedule-issue:${issue.projectId}:${issue.taskId}:${issue.scheduleId}:${issue.occurrenceId}`,
        kind: 'schedule_issue',
        priority: issue.state === 'blocked' ? 5 : 6,
        issue,
        targetPath: buildInboxScheduleIssueWorkPath(issue),
      },
    });
  }

  if (options?.includeKnowledgeReviews !== false && Array.isArray(snapshot.knowledgeReviews)) {
    for (const proposal of snapshot.knowledgeReviews) {
      collected.push({
        order: order++,
        item: {
          id: `knowledge-review:${proposal.projectId}:${proposal.id}`,
          kind: 'knowledge_review',
          priority: 7,
          proposal,
        },
      });
    }
  }

  collected.sort((a, b) => a.item.priority - b.item.priority || a.order - b.order);
  return collected.map((entry) => entry.item);
}

export function summarizeActionInbox(
  snapshot: ActionInboxSnapshot,
  items?: ActionInboxItem[],
): ActionInboxCounts {
  const list = items ?? buildActionInboxItems(snapshot);
  let approvals = 0;
  let blockingQuestions = 0;
  let nonBlockingQuestions = 0;
  let deliveries = 0;
  let blockedScheduleIssues = 0;
  let deferredScheduleIssues = 0;
  let knowledgeReviews = 0;
  for (const item of list) {
    if (item.kind === 'approval') {
      approvals += 1;
    } else if (item.kind === 'question') {
      if (item.blocking) blockingQuestions += 1;
      else nonBlockingQuestions += 1;
    } else if (item.kind === 'delivery') {
      deliveries += 1;
    } else if (item.kind === 'schedule_issue') {
      if (item.issue.state === 'blocked') blockedScheduleIssues += 1;
      else deferredScheduleIssues += 1;
    } else {
      knowledgeReviews += 1;
    }
  }
  const questions = blockingQuestions + nonBlockingQuestions;
  const scheduleIssues = blockedScheduleIssues + deferredScheduleIssues;
  return {
    all: list.length,
    approvals,
    questions,
    blockingQuestions,
    nonBlockingQuestions,
    deliveries,
    scheduleIssues,
    blockedScheduleIssues,
    deferredScheduleIssues,
    knowledgeReviews,
    unavailableRuns: snapshot.unavailableRunIds.length,
  };
}

export function filterActionInboxItems(
  items: ActionInboxItem[],
  filter: ActionInboxFilter,
): ActionInboxItem[] {
  if (filter === 'all') return items;
  if (filter === 'approvals') return items.filter((item) => item.kind === 'approval');
  if (filter === 'questions') return items.filter((item) => item.kind === 'question');
  if (filter === 'deliveries') return items.filter((item) => item.kind === 'delivery');
  if (filter === 'schedule_issues') return items.filter((item) => item.kind === 'schedule_issue');
  return items.filter((item) => item.kind === 'knowledge_review');
}

export function shortGitSha(sha: string): string {
  const trimmed = sha.trim();
  return trimmed ? trimmed.slice(0, 8) : '';
}

export function firstQuestionPreview(request: Pick<UserInputRequest, 'questions'>): {
  header?: string;
  question: string;
  totalCount: number;
  remainingCount: number;
} {
  const list = Array.isArray(request.questions) ? request.questions : [];
  const first = list[0];
  return {
    ...(first?.header ? { header: first.header } : {}),
    question: first?.question || '',
    totalCount: list.length,
    remainingCount: Math.max(0, list.length - 1),
  };
}

export function resolveInboxMachine(
  agentId: string,
  agents: readonly Pick<Agent, 'id' | 'name' | 'hostname' | 'online'>[],
): ResolvedInboxMachine {
  const cleanId = agentId.trim();
  if (!cleanId) {
    return { name: '', online: null, found: false };
  }
  const matched = agents.find((agent) => agent.id === cleanId);
  if (!matched) {
    return { name: cleanId, online: null, found: false };
  }
  return {
    name: matched.name?.trim() || matched.hostname?.trim() || matched.id,
    online: Boolean(matched.online),
    found: true,
  };
}

export function formatInboxParticipant(cli?: string, workerId?: string): string {
  const slot = (workerId || '').trim();
  const match = slot.match(/^(verifier:)?(codex|claude)(?:-([ab]))?$/i);
  if (match) {
    const name = match[2].toLowerCase() === 'codex' ? 'Codex' : 'Claude';
    return `${name}${match[3] ? ` ${match[3].toUpperCase()}` : ''}${match[1] ? ' · Verifier' : ''}`;
  }
  const cleanCli = (cli || '').trim();
  const lower = cleanCli.toLowerCase();
  const name = lower === 'codex' ? 'Codex' : lower === 'claude' ? 'Claude' : cleanCli;
  return [name, slot].filter(Boolean).join(' · ');
}

// Strictly read-only HTTP transport: Action Inbox NEVER issues POST/PUT/PATCH/DELETE.
async function inboxReadFetch<T>(path: string, signal?: AbortSignal): Promise<T> {
  const init: RequestInit = {
    method: 'GET',
    credentials: 'include',
  };
  if (signal !== undefined) {
    init.signal = signal;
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
    const record = asRecord(body);
    const code = typeof record?.code === 'string' && record.code.trim() ? record.code.trim() : undefined;
    const message =
      (typeof record?.message === 'string' && record.message.trim()) ||
      code ||
      `HTTP ${res.status}`;
    throw new ActionInboxApiError(message, res.status, code);
  }

  return (body ?? {}) as T;
}

export async function fetchActionInbox(signal?: AbortSignal): Promise<ActionInboxSnapshot> {
  const data = await inboxReadFetch<unknown>('/api/inbox', signal);
  return normalizeActionInboxSnapshot(data);
}

export async function fetchInboxAgents(signal?: AbortSignal): Promise<Agent[]> {
  const data = await inboxReadFetch<{ agents?: unknown }>('/api/agents', signal);
  return Array.isArray(data.agents) ? (data.agents as Agent[]) : [];
}
