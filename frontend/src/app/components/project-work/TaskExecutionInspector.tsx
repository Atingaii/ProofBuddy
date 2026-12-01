import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  Inbox,
  Link2,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import type { Agent, Language } from '../../lib/types';
import {
  buildProjectTaskWorkPath,
  formatWorkTimestamp,
  mergeById,
  prependOrReplaceById,
  PROJECT_WORK_LIMITS,
  utf8ByteLength,
  type Project,
  type ProjectTask,
  type ProjectTaskStatus,
  type Requirement,
} from '../../lib/projectWork';
import {
  acceptProjectDelivery,
  assessProjectTaskCapabilities,
  canSubmitTaskDelivery,
  classifyDeliveryEvidence,
  classifyTaskRunError,
  COLLABORATION_TEMPLATE_THREE_RUNTIMES,
  getProjectTaskExecution,
  isActiveRunStatus,
  isRecoverableEmptyBoundRun,
  isTaskRevisionDrifted,
  listProjectDeliveries,
  loadPendingTaskRunForTask,
  orchestrationRunPath,
  prepareTaskRunSubmission,
  PROJECT_TASK_MAX_TURNS_DEFAULT,
  PROJECT_TASK_MAX_TURNS_MAX,
  PROJECT_TASK_MAX_TURNS_MIN,
  ProjectWorkApiError,
  removePendingTaskRunForTask,
  runProjectTask,
  submitProjectDelivery,
  upsertPendingTaskRunForTask,
  validateRunProjectTaskInput,
  type PendingTaskRunSubmission,
  type ProjectDelivery,
  type ProjectTaskExecutionDetail,
  type ProjectTaskRunStatus,
} from '../../lib/projectTaskExecution';
import type { ProjectWorkText } from '../../lib/projectWorkI18n';
import {
  describeExecutionAssistantError,
  extractApiErrorCode,
  projectWorkExecutionText,
  type ProjectWorkExecutionText,
} from '../../lib/projectWorkExecutionI18n';
import { cn, copyText } from '../../lib/utils';
import {
  canShowDeliveryHandoffPreflight,
  projectHandoffScopeKey,
} from '../../lib/projectHandoffPreflight';
import { projectHandoffPreflightText } from '../../lib/projectHandoffPreflightI18n';
import { Button, Input } from '../ui';
import { DeliveryHandoffPreflightPanel } from './DeliveryHandoffPreflightPanel';

type ApiErrorState = {
  code?: string;
  raw: unknown;
};

type RunSuccessState = {
  runId: string;
  status?: string;
  requirementVersion: number;
  promptSeq?: number;
  requestId?: string;
};

export type TaskExecutionInspectorProps = {
  userId?: string;
  projectId: string;
  taskId: string;
  projectArchived: boolean;
  projectCwd: string;
  sourceProject?: Project | null;
  machine: Agent | null;
  machines?: Agent[];
  machinesLoaded?: boolean;
  loadingMachines?: boolean;
  taskSummary: ProjectTask | null;
  requirementsById: Map<string, Requirement>;
  highlightedDeliveryId?: string;
  refreshKey: number;
  onSelectRequirement: (requirementId: string) => void;
  onNavigate: (nextPath: string, options?: { replace?: boolean }) => void;
  onTaskMutated: () => void;
  onClose: () => void;
  language: Language;
  wt: ProjectWorkText;
};

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

function taskStatusLabel(status: ProjectTaskStatus, wt: ProjectWorkText): string {
  if (status === 'needs_review') return wt.taskStatusNeedsReview;
  if (status === 'accepted') return wt.taskStatusAccepted;
  return wt.taskStatusReady;
}

function taskStatusBadgeClass(status: ProjectTaskStatus): string {
  if (status === 'needs_review') return 'work-badge-needs-review';
  if (status === 'accepted') return 'work-badge-accepted';
  return 'work-badge-ready';
}

function runStatusLabel(
  runId: string,
  status: ProjectTaskRunStatus | undefined,
  et: ProjectWorkExecutionText,
): string {
  if (!runId) return et.runStatus.notStarted;
  switch (status) {
    case 'queued':
      return et.runStatus.queued;
    case 'running':
      return et.runStatus.running;
    case 'canceling':
      return et.runStatus.canceling;
    case 'completed':
      return et.runStatus.completed;
    case 'failed':
      return et.runStatus.failed;
    case 'canceled':
      return et.runStatus.canceled;
    case 'missing':
      return et.runStatus.missing;
    default:
      return status || et.runStatus.notStarted;
  }
}

function runStatusBadgeClass(runId: string, status?: ProjectTaskRunStatus): string {
  if (!runId) return 'work-badge-archived';
  switch (status) {
    case 'completed':
      return 'work-badge-ready';
    case 'running':
      return 'work-badge-running';
    case 'queued':
    case 'canceling':
      return 'work-badge-needs-review';
    case 'failed':
    case 'missing':
      return 'work-badge-error';
    default:
      return 'work-badge-archived';
  }
}

function ErrorBanner({
  error,
  et,
  testId,
  refreshTestId,
  onRefresh,
  refreshDisabled,
}: {
  error: ApiErrorState;
  et: ProjectWorkExecutionText;
  testId: string;
  refreshTestId?: string;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
}) {
  const message = describeExecutionAssistantError(error.raw, et);
  return (
    <div
      role="alert"
      data-testid={testId}
      data-error-code={error.code || ''}
      className="work-alert-error rounded-lg p-3 space-y-2 text-xs"
    >
      <div className="flex items-start gap-2 min-w-0">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          {error.code && (
            <div>
              <code className="work-error-code-pill">{error.code}</code>
            </div>
          )}
          <p className="leading-relaxed break-words">{message}</p>
        </div>
      </div>
      {onRefresh && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-full gap-1.5"
          onClick={onRefresh}
          disabled={refreshDisabled}
          data-testid={refreshTestId}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshDisabled && 'animate-spin')} />
          <span>{et.refresh}</span>
        </Button>
      )}
    </div>
  );
}

export function TaskExecutionInspector({
  userId,
  projectId,
  taskId,
  projectArchived,
  projectCwd,
  sourceProject = null,
  machine,
  machines = [],
  machinesLoaded = false,
  loadingMachines = false,
  taskSummary,
  requirementsById,
  highlightedDeliveryId,
  refreshKey,
  onSelectRequirement,
  onNavigate,
  onTaskMutated,
  onClose,
  language,
  wt,
}: TaskExecutionInspectorProps) {
  const et = projectWorkExecutionText[language];
  const ht = projectHandoffPreflightText[language];

  // Data state
  const [taskDetail, setTaskDetail] = useState<ProjectTaskExecutionDetail | null>(null);
  const [deliveries, setDeliveries] = useState<ProjectDelivery[]>([]);
  const [nextDeliveriesBeforeId, setNextDeliveriesBeforeId] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMoreDeliveries, setLoadingMoreDeliveries] = useState(false);
  const [loadError, setLoadError] = useState<ApiErrorState | null>(null);
  const [deliveriesError, setDeliveriesError] = useState<ApiErrorState | null>(null);

  // Run execution form state
  const [runPrompt, setRunPrompt] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState('');
  const [maxTurnsInput, setMaxTurnsInput] = useState(String(PROJECT_TASK_MAX_TURNS_DEFAULT));
  const [pendingSubmission, setPendingSubmission] = useState<PendingTaskRunSubmission | null>(null);
  const [submittingRun, setSubmittingRun] = useState(false);
  const [runError, setRunError] = useState<ApiErrorState | null>(null);
  const [runSuccess, setRunSuccess] = useState<RunSuccessState | null>(null);

  // Delivery submission & acceptance state
  const [submittingDelivery, setSubmittingDelivery] = useState(false);
  const [deliverySubmitError, setDeliverySubmitError] = useState<ApiErrorState | null>(null);
  const [acceptingDeliveryId, setAcceptingDeliveryId] = useState('');
  const [acceptErrorById, setAcceptErrorById] = useState<Record<string, ApiErrorState>>({});
  // At most one accepted delivery's inline cross-machine preflight panel is open at a time.
  const [openHandoffDeliveryId, setOpenHandoffDeliveryId] = useState('');

  // Copy feedback state
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedHeadId, setCopiedHeadId] = useState('');

  const reqGenRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prevTargetRef = useRef('');
  const currentTargetKeyRef = useRef('');
  currentTargetKeyRef.current = `${userId || ''}::${projectId}::${taskId}`;
  const mountedRef = useRef(true);
  const runDraftEpochRef = useRef(0);
  const activeRunSubmitSeqRef = useRef(0);
  const copiedLinkTimerRef = useRef<number | null>(null);
  const copiedHeadTimerRef = useRef<number | null>(null);
  const highlightedDeliveryRef = useRef<HTMLElement | null>(null);
  const lastScrolledDeliveryKeyRef = useRef('');

  const cleanHighlightedDeliveryId = highlightedDeliveryId?.trim() || '';
  const highlightedDeliveryLoaded = Boolean(
    cleanHighlightedDeliveryId &&
      deliveries.some((delivery) => delivery.id === cleanHighlightedDeliveryId),
  );

  // Smoothly scroll the deep-linked delivery card into view inside the inspector once loaded.
  useEffect(() => {
    if (!cleanHighlightedDeliveryId) {
      lastScrolledDeliveryKeyRef.current = '';
      return;
    }
    if (!highlightedDeliveryLoaded) return;
    const key = `${projectId}|${taskId}|${cleanHighlightedDeliveryId}`;
    if (lastScrolledDeliveryKeyRef.current === key) return;
    const el = highlightedDeliveryRef.current;
    if (!el) return;
    lastScrolledDeliveryKeyRef.current = key;
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [cleanHighlightedDeliveryId, highlightedDeliveryLoaded, projectId, taskId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeAbortRef.current?.abort();
      if (copiedLinkTimerRef.current !== null) window.clearTimeout(copiedLinkTimerRef.current);
      if (copiedHeadTimerRef.current !== null) window.clearTimeout(copiedHeadTimerRef.current);
    };
  }, []);

  const loadTaskData = useCallback(
    async (targetProjectId: string, targetTaskId: string, externalSignal?: AbortSignal) => {
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
          return;
        }
        externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      const gen = ++reqGenRef.current;
      setLoading(true);
      setLoadError(null);
      setDeliveriesError(null);

      const [taskResult, deliveriesResult] = await Promise.allSettled([
        getProjectTaskExecution(targetProjectId, targetTaskId, controller.signal),
        listProjectDeliveries(targetProjectId, targetTaskId, undefined, controller.signal),
      ]);

      if (controller.signal.aborted || gen !== reqGenRef.current) return;

      if (taskResult.status === 'fulfilled') {
        setTaskDetail(taskResult.value);
        setLoadError(null);
      } else if (!isAbortError(taskResult.reason)) {
        setLoadError({
          code: extractApiErrorCode(taskResult.reason),
          raw: taskResult.reason,
        });
      }

      if (deliveriesResult.status === 'fulfilled') {
        setDeliveries(deliveriesResult.value.deliveries);
        setNextDeliveriesBeforeId(deliveriesResult.value.nextBeforeId);
        setDeliveriesError(null);
      } else if (!isAbortError(deliveriesResult.reason)) {
        setDeliveriesError({
          code: extractApiErrorCode(deliveriesResult.reason),
          raw: deliveriesResult.reason,
        });
      }

      setLoading(false);
    },
    [],
  );

  // Fetch when userId, projectId, taskId, or refreshKey changes; reset/restore drafts only when target task changes.
  useEffect(() => {
    if (!projectId || !taskId) return;
    const targetKey = `${userId || ''}::${projectId}::${taskId}`;
    const targetChanged = prevTargetRef.current !== targetKey;
    prevTargetRef.current = targetKey;

    if (targetChanged) {
      runDraftEpochRef.current += 1;
      setTaskDetail((prev) => (prev?.id === taskId && prev?.projectId === projectId ? prev : null));
      setDeliveries([]);
      setNextDeliveriesBeforeId('');
      setLoadingMoreDeliveries(false);
      setLoadError(null);
      setDeliveriesError(null);
      let restored: PendingTaskRunSubmission | null = null;
      if (userId && typeof window !== 'undefined') {
        try {
          restored = loadPendingTaskRunForTask(window.sessionStorage, userId, projectId, taskId);
        } catch {
          restored = null;
        }
      }
      setRunPrompt(restored?.payload.prompt ?? '');
      setSelectedTemplate(restored?.payload.template ?? '');
      setMaxTurnsInput(
        restored?.payload.maxTurns !== undefined
          ? String(restored.payload.maxTurns)
          : String(PROJECT_TASK_MAX_TURNS_DEFAULT),
      );
      setPendingSubmission(restored);
      setSubmittingRun(false);
      setRunError(null);
      setRunSuccess(null);
      setSubmittingDelivery(false);
      setDeliverySubmitError(null);
      setAcceptingDeliveryId('');
      setAcceptErrorById({});
      setOpenHandoffDeliveryId('');
    }

    const controller = new AbortController();
    void loadTaskData(projectId, taskId, controller.signal);
    return () => controller.abort();
  }, [userId, projectId, taskId, refreshKey, loadTaskData]);

  const handleManualRefresh = useCallback(() => {
    if (!projectId || !taskId) return;
    onTaskMutated();
    void loadTaskData(projectId, taskId);
  }, [loadTaskData, onTaskMutated, projectId, taskId]);

  const handleCopyTaskLink = async () => {
    const relPath = buildProjectTaskWorkPath(projectId, taskId);
    const fullUrl =
      typeof window !== 'undefined' && window.location?.origin
        ? `${window.location.origin}${relPath}`
        : relPath;
    try {
      await copyText(fullUrl);
      setCopiedLink(true);
      if (copiedLinkTimerRef.current !== null) window.clearTimeout(copiedLinkTimerRef.current);
      copiedLinkTimerRef.current = window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleCopyDeliveryHead = async (deliveryId: string, head: string) => {
    try {
      await copyText(head);
      setCopiedHeadId(deliveryId);
      if (copiedHeadTimerRef.current !== null) window.clearTimeout(copiedHeadTimerRef.current);
      copiedHeadTimerRef.current = window.setTimeout(() => setCopiedHeadId(''), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleSpaLinkClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    targetPath: string,
  ) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onNavigate(targetPath);
  };

  const effectiveArchived = Boolean(taskDetail?.archived || projectArchived);
  useEffect(() => {
    if (effectiveArchived && openHandoffDeliveryId) {
      setOpenHandoffDeliveryId('');
    }
  }, [effectiveArchived, openHandoffDeliveryId]);
  const effectiveTask = useMemo<ProjectTaskExecutionDetail | null>(() => {
    if (!taskDetail) return null;
    return {
      ...taskDetail,
      archived: effectiveArchived,
    };
  }, [effectiveArchived, taskDetail]);

  const capability = useMemo(
    () => assessProjectTaskCapabilities(machine, projectCwd),
    [machine, projectCwd],
  );

  const deliveryReadiness = useMemo(
    () => (effectiveTask ? canSubmitTaskDelivery(effectiveTask) : null),
    [effectiveTask],
  );

  const revisionDrifted = effectiveTask ? isTaskRevisionDrifted(effectiveTask) : false;
  const recoverableEmptyRun = effectiveTask ? isRecoverableEmptyBoundRun(effectiveTask) : false;
  const missingRunHistory = effectiveTask?.runStatus === 'missing';
  const activeRunBlocking = effectiveTask
    ? isActiveRunStatus(effectiveTask.runStatus) && !recoverableEmptyRun
    : false;
  const isStartMode = Boolean(effectiveTask && !effectiveTask.runId);
  const selectedThreeRuntimes =
    isStartMode && selectedTemplate === COLLABORATION_TEMPLATE_THREE_RUNTIMES;

  const runSubmitDisabled =
    !effectiveTask ||
    submittingRun ||
    effectiveArchived ||
    missingRunHistory ||
    activeRunBlocking ||
    !capability.canRunDefault ||
    (selectedThreeRuntimes && !capability.templateThreeRuntimesReady);

  const attestedCandidate = deliveryReadiness?.ready ? deliveryReadiness.candidate || null : null;

  const matchingSubmittedDelivery = useMemo(() => {
    if (!effectiveTask || !attestedCandidate) return null;
    const candidateHead = attestedCandidate.gitHead.toLowerCase();
    return (
      deliveries.find(
        (delivery) =>
          delivery.runId === effectiveTask.runId &&
          delivery.promptSeq === attestedCandidate.promptSeq &&
          delivery.evidenceSeq === attestedCandidate.evidenceSeq &&
          delivery.requirementVersion === attestedCandidate.requirementVersion &&
          delivery.gitHead.toLowerCase() === candidateHead,
      ) || null
    );
  }, [attestedCandidate, deliveries, effectiveTask]);

  const deliverySubmitDisabled =
    !effectiveTask ||
    !deliveryReadiness?.ready ||
    !attestedCandidate ||
    submittingDelivery;

  const clearPendingOnDraftEdit = useCallback(() => {
    runDraftEpochRef.current += 1;
    setPendingSubmission(null);
    setRunError(null);
    if (userId && typeof window !== 'undefined') {
      try {
        removePendingTaskRunForTask(window.sessionStorage, userId, projectId, taskId);
      } catch {
        // Storage cleanup is best-effort.
      }
    }
  }, [projectId, taskId, userId]);

  const executeTaskRun = async (submission: PendingTaskRunSubmission) => {
    const submitUserId = userId || '';
    const submitProjectId = projectId;
    const submitTaskId = taskId;
    const submitTargetKey = `${submitUserId}::${submitProjectId}::${submitTaskId}`;
    const startDraftEpoch = runDraftEpochRef.current;
    const submitSeq = ++activeRunSubmitSeqRef.current;

    // Persist captured key + payload in account-scoped sessionStorage BEFORE POST so
    // a lost response across reload/view change restores as uncertain without auto-resubmitting.
    if (submitUserId && typeof window !== 'undefined') {
      try {
        upsertPendingTaskRunForTask(
          window.sessionStorage,
          submitUserId,
          submitProjectId,
          submitTaskId,
          submission,
        );
      } catch {
        // Restricted storage must not block submission.
      }
    }

    setSubmittingRun(true);
    setRunError(null);
    setRunSuccess(null);

    try {
      const { run, receipt } = await runProjectTask(
        submitProjectId,
        submitTaskId,
        submission.payload,
      );
      if (submitUserId && typeof window !== 'undefined') {
        try {
          removePendingTaskRunForTask(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            submitTaskId,
            submission.requestId,
          );
        } catch {
          // Storage cleanup is best-effort.
        }
      }
      if (!mountedRef.current) return;
      onTaskMutated();
      if (currentTargetKeyRef.current !== submitTargetKey) {
        // User switched to another task while this request was in flight: never clobber the active task's draft or UI.
        return;
      }
      setPendingSubmission((prev) =>
        prev?.requestId === submission.requestId ? null : prev,
      );
      if (runDraftEpochRef.current === startDraftEpoch) {
        setRunPrompt('');
      }
      if (activeRunSubmitSeqRef.current === submitSeq) {
        setRunSuccess({
          runId: receipt?.runId || run.id,
          status: run.status,
          requirementVersion: submission.payload.requirementVersion,
          promptSeq: receipt?.promptSeq,
          requestId: submission.requestId,
        });
      }
      await loadTaskData(submitProjectId, submitTaskId);
    } catch (err) {
      const code = extractApiErrorCode(err);
      const kind = classifyTaskRunError(err);
      if (kind !== 'uncertain' && submitUserId && typeof window !== 'undefined') {
        try {
          removePendingTaskRunForTask(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            submitTaskId,
            submission.requestId,
          );
        } catch {
          // Storage cleanup is best-effort.
        }
      }
      if (!mountedRef.current || currentTargetKeyRef.current !== submitTargetKey) {
        return;
      }
      if (kind === 'uncertain') {
        // Keep the exact same requestId and captured payload for explicit retry without mutating version or clearing draft.
        if (runDraftEpochRef.current === startDraftEpoch) {
          setRunError({ code, raw: err });
          setPendingSubmission({ ...submission, uncertain: true });
        }
      } else {
        // Definitive conflict or rejection: rotate key on next explicit submit, preserve draft, and refresh scopes.
        if (runDraftEpochRef.current === startDraftEpoch) {
          setRunError({ code, raw: err });
          setPendingSubmission((prev) =>
            prev?.requestId === submission.requestId ? null : prev,
          );
        }
        if (
          kind === 'definitive_conflict' ||
          code === 'PROJECT_ARCHIVED' ||
          code === 'NOT_FOUND'
        ) {
          onTaskMutated();
          void loadTaskData(submitProjectId, submitTaskId);
        }
      }
    } finally {
      if (
        mountedRef.current &&
        currentTargetKeyRef.current === submitTargetKey &&
        activeRunSubmitSeqRef.current === submitSeq
      ) {
        setSubmittingRun(false);
      }
    }
  };

  const handleSubmitRun = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!effectiveTask || runSubmitDisabled) return;

    const trimmedMaxTurns = maxTurnsInput.trim();
    const parsedMaxTurns =
      trimmedMaxTurns === '' ? PROJECT_TASK_MAX_TURNS_DEFAULT : Number(trimmedMaxTurns);

    const input = {
      requirementVersion: effectiveTask.requirementVersion,
      prompt: runPrompt,
      ...(isStartMode && selectedTemplate ? { template: selectedTemplate } : {}),
      maxTurns: parsedMaxTurns,
    };

    const validationCode = validateRunProjectTaskInput(input);
    if (validationCode) {
      setRunError({ code: validationCode, raw: validationCode });
      return;
    }

    const submission = prepareTaskRunSubmission(input, pendingSubmission);
    setPendingSubmission(submission);
    await executeTaskRun(submission);
  };

  const handleRetrySameRun = async () => {
    if (!pendingSubmission?.uncertain || submittingRun) return;
    await executeTaskRun(pendingSubmission);
  };

  const handleSubmitDelivery = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!effectiveTask || !attestedCandidate || deliverySubmitDisabled) return;

    const submitProjectId = projectId;
    const submitTaskId = taskId;
    const submitTargetKey = `${userId || ''}::${submitProjectId}::${submitTaskId}`;
    const input = {
      head: attestedCandidate.gitHead,
      requirementVersion: attestedCandidate.requirementVersion,
    };

    setSubmittingDelivery(true);
    setDeliverySubmitError(null);

    try {
      const created = await submitProjectDelivery(submitProjectId, submitTaskId, input);
      if (!mountedRef.current) return;
      onTaskMutated();
      if (currentTargetKeyRef.current !== submitTargetKey) return;
      setDeliveries((prev) => prependOrReplaceById(prev, created));
      await loadTaskData(submitProjectId, submitTaskId);
    } catch (err) {
      if (!mountedRef.current || currentTargetKeyRef.current !== submitTargetKey) return;
      const code = extractApiErrorCode(err);
      setDeliverySubmitError({ code, raw: err });
      const shouldReconcile =
        (err instanceof ProjectWorkApiError && (err.status === 409 || err.status === 404)) ||
        code === 'PROJECT_ARCHIVED' ||
        code === 'PROJECT_DELIVERY_STALE' ||
        code === 'PROJECT_DELIVERY_UNVERIFIED';
      if (shouldReconcile) {
        onTaskMutated();
        void loadTaskData(submitProjectId, submitTaskId);
      }
    } finally {
      if (mountedRef.current && currentTargetKeyRef.current === submitTargetKey) {
        setSubmittingDelivery(false);
      }
    }
  };

  const handleAcceptDelivery = async (deliveryId: string) => {
    if (!effectiveTask || acceptingDeliveryId) return;
    const submitProjectId = projectId;
    const submitTaskId = taskId;
    const submitTargetKey = `${userId || ''}::${submitProjectId}::${submitTaskId}`;
    setAcceptingDeliveryId(deliveryId);
    setAcceptErrorById((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });

    try {
      const accepted = await acceptProjectDelivery(submitProjectId, submitTaskId, deliveryId);
      if (!mountedRef.current) return;
      onTaskMutated();
      if (currentTargetKeyRef.current !== submitTargetKey) return;
      setDeliveries((prev) => prev.map((item) => (item.id === accepted.id ? accepted : item)));
      await loadTaskData(submitProjectId, submitTaskId);
    } catch (err) {
      if (!mountedRef.current || currentTargetKeyRef.current !== submitTargetKey) return;
      const code = extractApiErrorCode(err);
      setAcceptErrorById((prev) => ({
        ...prev,
        [deliveryId]: { code, raw: err },
      }));
      const shouldReconcile =
        (err instanceof ProjectWorkApiError && (err.status === 409 || err.status === 404)) ||
        code === 'PROJECT_ARCHIVED' ||
        code === 'PROJECT_DELIVERY_STALE';
      if (shouldReconcile) {
        onTaskMutated();
        void loadTaskData(submitProjectId, submitTaskId);
      }
    } finally {
      if (mountedRef.current && currentTargetKeyRef.current === submitTargetKey) {
        setAcceptingDeliveryId('');
      }
    }
  };

  const handleLoadMoreDeliveries = async () => {
    if (!nextDeliveriesBeforeId || loadingMoreDeliveries) return;
    const submitProjectId = projectId;
    const submitTaskId = taskId;
    const submitTargetKey = `${userId || ''}::${submitProjectId}::${submitTaskId}`;
    setLoadingMoreDeliveries(true);
    setDeliveriesError(null);
    try {
      const page = await listProjectDeliveries(
        submitProjectId,
        submitTaskId,
        nextDeliveriesBeforeId,
      );
      if (!mountedRef.current || currentTargetKeyRef.current !== submitTargetKey) return;
      setDeliveries((prev) => mergeById(prev, page.deliveries));
      setNextDeliveriesBeforeId(page.nextBeforeId);
    } catch (err) {
      if (!mountedRef.current || currentTargetKeyRef.current !== submitTargetKey) return;
      setDeliveriesError({ code: extractApiErrorCode(err), raw: err });
    } finally {
      if (mountedRef.current && currentTargetKeyRef.current === submitTargetKey) {
        setLoadingMoreDeliveries(false);
      }
    }
  };

  const displayTitle = taskDetail?.title || taskSummary?.title || et.taskExecutionTitle;
  const linkedRequirement =
    effectiveTask?.requirementId ? requirementsById.get(effectiveTask.requirementId) || null : null;
  const promptBytes = utf8ByteLength(runPrompt.trim());
  const machineLabel = machine?.name || machine?.hostname || et.machineUnavailable;

  const executionFormHeading = isStartMode
    ? et.startExecutionHeading
    : recoverableEmptyRun
      ? et.recoverExecutionHeading
      : et.continueExecutionHeading;

  const executionSubmitLabel = isStartMode
    ? submittingRun
      ? et.startingExecution
      : et.startExecutionSubmit
    : recoverableEmptyRun
      ? submittingRun
        ? et.recoveringExecution
        : et.recoverExecutionSubmit
      : submittingRun
        ? et.continuingExecution
        : et.continueExecutionSubmit;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-card text-card-foreground"
      data-testid="work-task-inspector"
    >
      {/* Inspector Header (Desktop shows title + status + copy + refresh + close; phone uses MobileSurface title/close and keeps status + copy + refresh reachable) */}
      <div className="shrink-0 min-h-14 border-b border-border px-4 py-2 flex items-center justify-between gap-2 bg-card">
        <div className="min-w-0 flex items-center gap-2 flex-1">
          <h2
            className="phone-desktop-only text-sm font-semibold truncate"
            title={displayTitle}
          >
            {displayTitle}
          </h2>
          {taskSummary && (
            <span
              data-testid="work-task-inspector-status"
              data-task-status={taskSummary.status}
              className={cn('work-badge', taskStatusBadgeClass(taskSummary.status))}
            >
              {taskSummary.status === 'accepted' && <CheckCircle2 className="h-3 w-3" />}
              {taskStatusLabel(taskSummary.status, wt)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="work-icon-btn h-8 w-8 text-muted-foreground"
            onClick={() => {
              void handleCopyTaskLink();
            }}
            aria-label={copiedLink ? et.copied : et.copyTaskLink}
            title={copiedLink ? et.copied : et.copyTaskLink}
            data-testid="work-task-copy-link"
          >
            {copiedLink ? (
              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="work-icon-btn h-8 w-8 text-muted-foreground"
            onClick={handleManualRefresh}
            disabled={loading}
            aria-label={et.refresh}
            title={et.refresh}
            data-testid="work-task-inspector-refresh"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="phone-desktop-only h-8 w-8 text-muted-foreground"
            onClick={onClose}
            aria-label={et.closeTaskInspector}
            title={et.closeTaskInspector}
            data-testid="work-task-inspector-close"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5 elegant-scrollbar">
        {loadError && (
          <ErrorBanner
            error={loadError}
            et={et}
            testId="work-task-load-error"
            refreshTestId="work-task-load-error-refresh-btn"
            onRefresh={handleManualRefresh}
            refreshDisabled={loading}
          />
        )}

        {loading && !effectiveTask ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            <span>{et.loading}</span>
          </div>
        ) : effectiveTask ? (
          <>
            {/* 1. Execution State Card */}
            <section
              data-testid="work-task-execution-section"
              className="rounded-lg border border-border bg-background p-3.5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                  {et.executionSectionHeading}
                </h3>
                <span
                  data-testid="work-task-run-status"
                  data-run-status={
                    effectiveTask.runId ? effectiveTask.runStatus || 'unknown' : 'not_started'
                  }
                  className={cn(
                    'work-badge',
                    runStatusBadgeClass(effectiveTask.runId, effectiveTask.runStatus),
                  )}
                >
                  {runStatusLabel(effectiveTask.runId, effectiveTask.runStatus, et)}
                </span>
              </div>

              {effectiveTask.goal && (
                <p className="work-spec-body rounded-md border border-border bg-muted/35 px-2.5 py-2 text-xs text-foreground">
                  {effectiveTask.goal}
                </p>
              )}

              {/* Execution State Banners */}
              {effectiveArchived && (
                <div
                  role="status"
                  data-testid="work-task-archived-banner"
                  className="work-alert-amber rounded-md p-2.5 flex items-start gap-2 text-xs"
                >
                  <Archive className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold">{et.archivedReadOnlyTitle}</div>
                    <p className="leading-relaxed opacity-90">{et.archivedReadOnlyDescription}</p>
                  </div>
                </div>
              )}

              {revisionDrifted && (
                <div
                  role="status"
                  data-testid="work-task-revision-drift-banner"
                  className="work-alert-amber rounded-md p-2.5 flex items-start gap-2 text-xs"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                      <span>{et.revisionDriftTitle}</span>
                      <span className="work-badge work-badge-stale-version work-mono">
                        v{effectiveTask.runRequirementVersion} → v{effectiveTask.requirementVersion}
                      </span>
                    </div>
                    <p className="leading-relaxed opacity-90">{et.revisionDriftDescription}</p>
                  </div>
                </div>
              )}

              {recoverableEmptyRun && (
                <div
                  role="status"
                  data-testid="work-task-recoverable-run-banner"
                  className="work-alert-amber rounded-md p-2.5 flex items-start gap-2 text-xs"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold">{et.recoverableEmptyRunTitle}</div>
                    <p className="leading-relaxed opacity-90">{et.recoverableEmptyRunDescription}</p>
                  </div>
                </div>
              )}

              {missingRunHistory && (
                <div
                  role="alert"
                  data-testid="work-task-missing-run-banner"
                  className="work-alert-error rounded-md p-2.5 flex items-start gap-2 text-xs"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold">{et.missingRunHistoryTitle}</div>
                    <p className="leading-relaxed">{et.missingRunHistoryDescription}</p>
                  </div>
                </div>
              )}

              {activeRunBlocking && (
                <div
                  role="status"
                  data-testid="work-task-active-run-banner"
                  className="work-alert-amber rounded-md p-2.5 flex items-start gap-2 text-xs"
                >
                  <Clock className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold">{et.activeRunBannerTitle}</div>
                    <p className="leading-relaxed opacity-90">{et.activeRunBannerDescription}</p>
                  </div>
                </div>
              )}

              {/* Execution Metadata Grid */}
              <dl className="space-y-2.5 text-xs border-t border-border pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <dt className="text-muted-foreground">{et.taskRequirementVersionLabel}</dt>
                  <dd className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {effectiveTask.requirementId ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectRequirement(effectiveTask.requirementId)}
                          data-testid="work-task-linked-requirement-btn"
                          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs text-foreground hover:bg-accent transition-colors"
                        >
                          <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                          <span className="truncate max-w-[180px]">
                            {linkedRequirement ? linkedRequirement.title : effectiveTask.requirementId}
                          </span>
                        </button>
                        <span className="work-badge work-badge-version">
                          v{effectiveTask.requirementVersion}
                        </span>
                      </>
                    ) : (
                      <span className="work-badge work-badge-standalone">
                        {et.standaloneVersionLabel}
                      </span>
                    )}
                  </dd>
                </div>

                <div className="flex flex-wrap items-start justify-between gap-2">
                  <dt className="text-muted-foreground shrink-0">{et.boundRunIdLabel}</dt>
                  <dd
                    data-testid="work-task-bound-run-id"
                    className="min-w-0 text-right flex-1"
                  >
                    {effectiveTask.runId ? (
                      <span className="work-code-wrap text-foreground">
                        {effectiveTask.runId}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">{et.noRunBoundYet}</span>
                    )}
                  </dd>
                </div>

                {effectiveTask.runId && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <dt className="text-muted-foreground">{et.runRequirementVersionLabel}</dt>
                      <dd className="work-badge work-badge-version">
                        v{effectiveTask.runRequirementVersion}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <dt className="text-muted-foreground">{et.lastPromptSeqLabel}</dt>
                      <dd className="work-mono text-foreground">
                        #{effectiveTask.lastPromptSeq}
                      </dd>
                    </div>
                  </>
                )}
              </dl>

              {effectiveTask.runId && !missingRunHistory && (
                <div className="pt-1">
                  <a
                    href={orchestrationRunPath(effectiveTask.runId)}
                    onClick={(event) =>
                      handleSpaLinkClick(event, orchestrationRunPath(effectiveTask.runId))
                    }
                    data-testid="work-task-open-orchestration-link"
                    className="work-action-link w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-secondary px-3 py-2 text-xs font-medium text-secondary-foreground hover:bg-secondary/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    <span>{et.openInOrchestration}</span>
                  </a>
                </div>
              )}
            </section>

            {/* 2. Honest Capability & Template Readiness Panel */}
            <section
              data-testid="work-task-capability-panel"
              data-can-run={capability.canRunDefault ? 'true' : 'false'}
              data-capability-reason={capability.baseOrchestrationReason}
              className="rounded-lg border border-border bg-background p-3.5 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Server className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                    {et.capabilityHeading}
                  </h3>
                </div>
                <span
                  className={cn(
                    'work-badge',
                    !capability.machineFound
                      ? 'work-badge-archived'
                      : capability.canRunDefault
                        ? 'work-badge-online'
                        : 'work-badge-offline',
                  )}
                >
                  <span className="truncate max-w-[140px]">{machineLabel}</span>
                  <span>
                    ·{' '}
                    {!capability.machineFound
                      ? et.machineUnavailable
                      : capability.machineOnline
                        ? et.machineOnline
                        : et.machineOffline}
                  </span>
                </span>
              </div>

              <div
                className={cn(
                  'rounded-md px-2.5 py-2 text-xs leading-relaxed flex items-start gap-2',
                  capability.canRunDefault
                    ? 'work-alert-green'
                    : capability.legacyProjectTasksOnly
                      ? 'work-alert-amber'
                      : 'work-alert-muted',
                )}
              >
                {capability.canRunDefault ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 break-words">
                  {et.capabilityReasons[capability.baseOrchestrationReason]}
                </span>
              </div>
            </section>

            {/* 3. Start / Continue / Recover Execution Form (hidden when archived or missing run history) */}
            {!effectiveArchived && !missingRunHistory && (
              <form
                onSubmit={(event) => {
                  void handleSubmitRun(event);
                }}
                data-testid="work-task-run-form"
                className="rounded-lg border border-border bg-background p-3.5 space-y-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                    {executionFormHeading}
                  </h3>
                  <span className="work-badge work-badge-version">
                    v{effectiveTask.requirementVersion}
                  </span>
                </div>

                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {et.explicitVersionNotice}:{' '}
                  <span className="work-mono font-medium text-foreground">
                    {effectiveTask.requirementId
                      ? `v${effectiveTask.requirementVersion}`
                      : et.standaloneVersionLabel}
                  </span>
                </p>

                {/* Instruction textarea */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="work-task-run-prompt"
                      className="text-xs font-medium text-foreground"
                    >
                      {isStartMode || recoverableEmptyRun
                        ? et.executionPromptOptionalLabel
                        : et.executionPromptLabel}
                    </label>
                    <span
                      className={cn(
                        'work-tabular text-[11px]',
                        promptBytes > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES
                          ? 'text-destructive font-medium'
                          : 'text-muted-foreground',
                      )}
                    >
                      {promptBytes} / {PROJECT_WORK_LIMITS.TEXT_MAX_BYTES} {wt.bytesUnit}
                    </span>
                  </div>
                  <textarea
                    id="work-task-run-prompt"
                    rows={4}
                    value={runPrompt}
                    onChange={(event) => {
                      setRunPrompt(event.target.value);
                      clearPendingOnDraftEdit();
                    }}
                    placeholder={
                      isStartMode || recoverableEmptyRun
                        ? et.executionPromptPlaceholderStart
                        : et.executionPromptPlaceholderContinue
                    }
                    disabled={submittingRun}
                    data-testid="work-task-run-prompt"
                    className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
                  />
                  <p className="text-[11px] text-muted-foreground">{et.executionPromptDefaultHint}</p>
                </div>

                {/* Template selector (ONLY on first start) vs locked note on continue/recover */}
                {isStartMode ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="work-task-template-select"
                      className="text-xs font-medium text-foreground block"
                    >
                      {et.templateLabel}
                    </label>
                    <select
                      id="work-task-template-select"
                      value={selectedTemplate}
                      onChange={(event) => {
                        setSelectedTemplate(event.target.value);
                        clearPendingOnDraftEdit();
                      }}
                      disabled={submittingRun}
                      data-testid="work-task-template-select"
                      className="w-full h-9 rounded-md border border-border bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                    >
                      <option value="">{et.templateStandardOption}</option>
                      <option value={COLLABORATION_TEMPLATE_THREE_RUNTIMES}>
                        {et.templateThreeRuntimesOption}
                      </option>
                    </select>

                    {(selectedThreeRuntimes || !capability.templateThreeRuntimesReady) && (
                      <div
                        data-testid="work-task-template-status"
                        data-template-ready={
                          capability.templateThreeRuntimesReady ? 'true' : 'false'
                        }
                        className={cn(
                          'rounded-md px-2.5 py-2 text-[11px] leading-relaxed space-y-1',
                          selectedThreeRuntimes
                            ? capability.templateThreeRuntimesReady
                              ? 'work-alert-green'
                              : 'work-alert-amber'
                            : 'work-alert-muted',
                        )}
                      >
                        {selectedThreeRuntimes && capability.templateThreeRuntimesReady && (
                          <p>{et.templateThreeRuntimesDescription}</p>
                        )}
                        <p>{et.templateReasons[capability.templateThreeRuntimesReason]}</p>
                        {capability.missingTemplateRuntimes.length > 0 && (
                          <p className="work-mono">
                            {et.missingRuntimesLabel}:{' '}
                            {capability.missingTemplateRuntimes.join(', ')}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    data-testid="work-task-template-locked-note"
                    className="work-alert-muted rounded-md px-2.5 py-2 text-[11px] leading-relaxed"
                  >
                    {et.templateLockedOnContinueHint}
                  </div>
                )}

                {/* Max turns input (1..12) */}
                <div className="space-y-1">
                  <label
                    htmlFor="work-task-max-turns"
                    className="text-xs font-medium text-foreground block"
                  >
                    {et.maxTurnsLabel}
                  </label>
                  <Input
                    id="work-task-max-turns"
                    type="number"
                    min={PROJECT_TASK_MAX_TURNS_MIN}
                    max={PROJECT_TASK_MAX_TURNS_MAX}
                    step={1}
                    value={maxTurnsInput}
                    onChange={(event) => {
                      setMaxTurnsInput(event.target.value);
                      clearPendingOnDraftEdit();
                    }}
                    disabled={submittingRun}
                    data-testid="work-task-max-turns"
                    className="h-9 border-border bg-card text-xs work-tabular"
                  />
                  <p className="text-[11px] text-muted-foreground">{et.maxTurnsHint}</p>
                </div>

                {runSuccess && (
                  <div
                    role="status"
                    data-testid="work-task-run-success"
                    className="work-alert-green rounded-lg p-3 space-y-2 text-xs"
                  >
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="font-semibold">
                          {et.boundRunIdLabel}:{' '}
                          <span className="work-code-wrap">{runSuccess.runId}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] opacity-90">
                          <span>v{runSuccess.requirementVersion}</span>
                          {typeof runSuccess.promptSeq === 'number' && runSuccess.promptSeq > 0 && (
                            <span
                              data-testid="work-task-run-receipt"
                              className="work-badge work-badge-version py-0"
                            >
                              {et.runReceiptLabel}: #{runSuccess.promptSeq}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <a
                      href={orchestrationRunPath(runSuccess.runId)}
                      onClick={(event) =>
                        handleSpaLinkClick(event, orchestrationRunPath(runSuccess.runId))
                      }
                      data-testid="work-task-run-success-link"
                      className="work-action-link w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors"
                    >
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                      <span>{et.openInOrchestration}</span>
                    </a>
                  </div>
                )}

                {runError && (
                  <ErrorBanner
                    error={runError}
                    et={et}
                    testId="work-task-run-error"
                    refreshTestId="work-task-error-refresh-btn"
                    onRefresh={handleManualRefresh}
                    refreshDisabled={loading}
                  />
                )}

                {pendingSubmission?.uncertain && (
                  <div
                    role="status"
                    data-testid="work-task-run-uncertain-banner"
                    className="work-alert-amber rounded-lg p-3 space-y-2 text-xs"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="font-semibold">{et.runUncertainTitle}</div>
                        <p className="leading-relaxed opacity-90">{et.runUncertainDescription}</p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span>{et.runRequestIdLabel}:</span>
                          <code
                            data-testid="work-task-run-pending-request-id"
                            className="work-error-code-pill"
                          >
                            {pendingSubmission.requestId}
                          </code>
                          <span className="work-badge work-badge-version py-0">
                            v{pendingSubmission.payload.requirementVersion}
                          </span>
                        </div>
                        {effectiveTask.requirementVersion !==
                          pendingSubmission.payload.requirementVersion && (
                          <p
                            data-testid="work-task-run-uncertain-version-note"
                            className="text-[11px] font-medium"
                          >
                            {et.runUncertainVersionDriftedNote}
                          </p>
                        )}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="w-full gap-1.5"
                      onClick={() => {
                        void handleRetrySameRun();
                      }}
                      disabled={submittingRun}
                      data-testid="work-task-run-retry-same-btn"
                    >
                      <RefreshCw className={cn('h-3.5 w-3.5', submittingRun && 'animate-spin')} />
                      <span>{et.runRetrySameRequestButton}</span>
                    </Button>
                  </div>
                )}

                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  className="w-full gap-1.5"
                  disabled={runSubmitDisabled}
                  data-testid="work-task-run-submit-btn"
                >
                  {submittingRun ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>{executionSubmitLabel}</span>
                </Button>
              </form>
            )}

            {/* 4. Verified Delivery Submission & History */}
            <section
              data-testid="work-task-delivery-section"
              className="space-y-3.5 border-t border-border pt-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                    {et.deliverySectionHeading}
                  </h3>
                </div>
                <span className="work-badge work-badge-version py-0">{deliveries.length}</span>
              </div>

              {/* Delivery Submission Readiness Banner */}
              {deliveryReadiness && (
                <div
                  role="status"
                  data-testid="work-delivery-readiness-banner"
                  data-delivery-ready={deliveryReadiness.ready ? 'true' : 'false'}
                  data-delivery-reason={deliveryReadiness.reason}
                  className={cn(
                    'rounded-md px-3 py-2 text-xs leading-relaxed flex items-start gap-2',
                    deliveryReadiness.ready
                      ? 'work-alert-green'
                      : deliveryReadiness.reason === 'revision_drift' ||
                          deliveryReadiness.reason === 'project_archived' ||
                          deliveryReadiness.reason === 'candidate_unsupported' ||
                          deliveryReadiness.reason === 'candidate_stale'
                        ? 'work-alert-amber'
                        : 'work-alert-muted',
                  )}
                >
                  {deliveryReadiness.ready ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 break-words">
                    {et.deliverySubmitReadiness[deliveryReadiness.reason]}
                  </span>
                </div>
              )}

              {/* Submit Verified Delivery Form (hidden when archived) */}
              {!effectiveArchived && (
                <form
                  onSubmit={(event) => {
                    void handleSubmitDelivery(event);
                  }}
                  data-testid="work-delivery-submit-form"
                  className="rounded-lg border border-border bg-background p-3.5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      {et.submitDeliveryHeading}
                    </span>
                    <span className="work-badge work-badge-version">
                      v{effectiveTask.requirementVersion}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-foreground">
                      {et.deliveryHeadLabel}
                    </div>
                    {deliveryReadiness?.reason === 'candidate_unsupported' ? (
                      <div
                        role="status"
                        data-testid="work-delivery-evidence-unavailable"
                        className="work-alert-amber rounded-md p-2.5 space-y-1 text-xs"
                      >
                        <div className="font-semibold">{et.deliveryCandidateUnsupportedTitle}</div>
                        <p className="text-[11px] leading-relaxed opacity-90">
                          {et.deliverySubmitReadiness.candidate_unsupported}
                        </p>
                      </div>
                    ) : attestedCandidate ? (
                      <div
                        data-testid="work-delivery-candidate-card"
                        className="rounded-md border border-border bg-muted/35 p-2.5 space-y-2 text-xs"
                      >
                        <div className="flex items-start gap-1.5 rounded border border-border bg-card px-2 py-1.5">
                          <code
                            data-testid="work-delivery-candidate-sha"
                            className="work-code-wrap flex-1 min-w-0 text-foreground"
                          >
                            {attestedCandidate.gitHead}
                          </code>
                          <button
                            type="button"
                            onClick={() => {
                              void handleCopyDeliveryHead(
                                'delivery-candidate',
                                attestedCandidate.gitHead,
                              );
                            }}
                            aria-label={
                              copiedHeadId === 'delivery-candidate' ? et.copied : et.copy
                            }
                            title={copiedHeadId === 'delivery-candidate' ? et.copied : et.copy}
                            data-testid="work-delivery-candidate-copy"
                            className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent"
                          >
                            {copiedHeadId === 'delivery-candidate' ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <div
                          data-testid="work-delivery-candidate-meta"
                          className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground"
                        >
                          <span className="work-badge work-badge-version py-0">
                            v{attestedCandidate.requirementVersion}
                          </span>
                          <span className="work-badge work-badge-version py-0">
                            {et.deliveryPromptSeqLabel} #{attestedCandidate.promptSeq}
                          </span>
                          <span className="work-badge work-badge-version py-0">
                            {et.deliveryEvidenceSeqLabel} #{attestedCandidate.evidenceSeq}
                          </span>
                        </div>
                        {matchingSubmittedDelivery && (
                          <p
                            data-testid="work-delivery-candidate-submitted-note"
                            className="text-[11px] text-emerald-700 dark:text-emerald-300"
                          >
                            {et.deliveryCandidateAlreadySubmitted}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div
                        role="status"
                        data-testid="work-delivery-no-candidate"
                        className="work-alert-muted rounded-md p-2.5 space-y-1 text-xs"
                      >
                        <div className="font-medium text-foreground">
                          {et.deliveryCandidateNoneTitle}
                        </div>
                        <p className="text-[11px] leading-relaxed">{et.deliveryHeadHint}</p>
                      </div>
                    )}
                  </div>

                  {deliverySubmitError && (
                    <ErrorBanner
                      error={deliverySubmitError}
                      et={et}
                      testId="work-delivery-submit-error"
                      refreshTestId="work-delivery-error-refresh-btn"
                      onRefresh={handleManualRefresh}
                      refreshDisabled={loading}
                    />
                  )}

                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    className="w-full gap-1.5"
                    disabled={deliverySubmitDisabled}
                    data-testid="work-delivery-submit-btn"
                  >
                    {submittingDelivery ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <GitCommitHorizontal className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {submittingDelivery ? et.submittingDelivery : et.submitDeliveryButton}
                    </span>
                  </Button>
                </form>
              )}

              {/* Delivery Evidence History */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {et.deliveryHistoryHeading}
                </h4>

                {deliveriesError && (
                  <ErrorBanner
                    error={deliveriesError}
                    et={et}
                    testId="work-deliveries-list-error"
                    refreshTestId="work-deliveries-list-error-refresh-btn"
                    onRefresh={handleManualRefresh}
                    refreshDisabled={loading}
                  />
                )}

                {Boolean(
                  cleanHighlightedDeliveryId &&
                    !loading &&
                    !deliveriesError &&
                    !highlightedDeliveryLoaded,
                ) && (
                  <div
                    role="status"
                    data-testid="work-highlighted-delivery-missing"
                    className="work-alert-focus rounded-md px-3 py-2.5 flex items-start gap-2 text-xs"
                  >
                    <Inbox className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="work-badge work-badge-delivery">
                          {et.deliveryFocusedBadge}
                        </span>
                        <span className="work-code-wrap text-[11px] text-foreground">
                          {cleanHighlightedDeliveryId}
                        </span>
                      </div>
                      <p className="leading-relaxed text-muted-foreground">
                        {nextDeliveriesBeforeId
                          ? et.deliveryFocusedNotLoadedHint
                          : et.deliveryFocusedNotFoundHint}
                      </p>
                    </div>
                  </div>
                )}

                <div className="space-y-3" data-testid="work-delivery-list">
                  {loading && deliveries.length === 0 ? (
                    <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      <span>{et.loadingDeliveries}</span>
                    </div>
                  ) : deliveries.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border bg-background/60 px-3.5 py-5 text-center space-y-1">
                      <div className="text-xs font-medium text-foreground">
                        {et.noDeliveriesTitle}
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {et.noDeliveriesDescription}
                      </p>
                    </div>
                  ) : (
                    deliveries.map((delivery) => {
                      const cls = classifyDeliveryEvidence(delivery, effectiveTask);
                      const acceptErr = acceptErrorById[delivery.id];
                      const isAccepting = acceptingDeliveryId === delivery.id;
                      const isHighlighted = Boolean(
                        cleanHighlightedDeliveryId && delivery.id === cleanHighlightedDeliveryId,
                      );
                      const createdText = formatWorkTimestamp(delivery.createdAt, language);
                      const acceptedText = delivery.acceptedAt
                        ? formatWorkTimestamp(delivery.acceptedAt, language)
                        : '';
                      const canHandoffPreflight = canShowDeliveryHandoffPreflight(
                        delivery,
                        effectiveArchived,
                      );
                      const isHandoffOpen =
                        canHandoffPreflight && openHandoffDeliveryId === delivery.id;
                      const handoffScopeKey = projectHandoffScopeKey(
                        userId,
                        projectId,
                        taskId,
                        delivery.id,
                      );

                      return (
                        <article
                          key={delivery.id}
                          ref={isHighlighted ? highlightedDeliveryRef : undefined}
                          data-testid={`work-delivery-item-${delivery.id}`}
                          data-highlighted-delivery={isHighlighted ? 'true' : undefined}
                          className={cn(
                            'rounded-lg border p-3.5 space-y-2.5 bg-background',
                            cls.isCurrent ? 'border-foreground/25' : 'border-border',
                            isHighlighted && 'work-task-focused',
                          )}
                        >
                          {isHighlighted && (
                            <div className="flex flex-wrap items-center gap-1.5 pb-1.5 border-b border-border/70">
                              <span
                                data-testid="work-highlighted-delivery-badge"
                                className="work-badge work-badge-delivery"
                              >
                                <Inbox className="h-3 w-3 shrink-0" />
                                <span>{et.deliveryFocusedBadge}</span>
                              </span>
                            </div>
                          )}

                          {/* Evidence Classification Header */}
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span
                                data-testid={`work-delivery-evidence-badge-${delivery.id}`}
                                data-evidence-state={cls.state}
                                className={cn(
                                  'work-badge',
                                  cls.state === 'current_accepted'
                                    ? 'work-badge-accepted'
                                    : cls.state === 'current_ready'
                                      ? 'work-badge-ready'
                                      : 'work-badge-stale-version',
                                )}
                              >
                                {cls.state === 'current_accepted' ? (
                                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                                ) : cls.state === 'current_ready' ? (
                                  <ShieldCheck className="h-3 w-3 shrink-0" />
                                ) : (
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                )}
                                <span>{et.deliveryStates[cls.state]}</span>
                              </span>

                              <span className="work-badge work-badge-version">
                                v{delivery.requirementVersion}
                              </span>
                            </div>

                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              {et.deliveryReasons[cls.reason]}
                            </p>
                          </div>

                          {/* Frozen Delivery Evidence Metadata */}
                          <dl className="space-y-2 border-t border-border pt-2 text-[11px]">
                            <div className="space-y-1">
                              <dt className="text-muted-foreground">{et.deliveryCommitLabel}</dt>
                              <dd className="flex items-start gap-1.5 rounded border border-border bg-muted/40 px-2 py-1.5">
                                <span className="work-code-wrap flex-1 min-w-0 text-foreground">
                                  {delivery.gitHead}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void handleCopyDeliveryHead(delivery.id, delivery.gitHead);
                                  }}
                                  aria-label={copiedHeadId === delivery.id ? et.copied : et.copy}
                                  title={copiedHeadId === delivery.id ? et.copied : et.copy}
                                  data-testid={`work-delivery-copy-head-${delivery.id}`}
                                  className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent"
                                >
                                  {copiedHeadId === delivery.id ? (
                                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </dd>
                            </div>

                            {delivery.sourceDigest && (
                              <div className="space-y-0.5">
                                <dt className="text-muted-foreground">
                                  {et.deliverySourceDigestLabel}
                                </dt>
                                <dd className="work-code-wrap text-foreground">
                                  {delivery.sourceDigest}
                                </dd>
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <dt className="text-muted-foreground">{et.deliveryRunIdLabel}</dt>
                              <dd className="min-w-0">
                                <a
                                  href={orchestrationRunPath(delivery.runId)}
                                  onClick={(event) =>
                                    handleSpaLinkClick(event, orchestrationRunPath(delivery.runId))
                                  }
                                  data-testid={`work-delivery-run-link-${delivery.id}`}
                                  className="inline-flex items-center gap-1 work-code-wrap text-foreground underline underline-offset-2 hover:opacity-80"
                                >
                                  <span>{delivery.runId}</span>
                                  <ExternalLink className="h-3 w-3 shrink-0" />
                                </a>
                              </dd>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <dt className="text-muted-foreground">
                                {et.deliveryPromptSeqLabel} / {et.deliveryEvidenceSeqLabel}
                              </dt>
                              <dd className="work-mono text-foreground">
                                #{delivery.promptSeq} · #{delivery.evidenceSeq}
                              </dd>
                            </div>

                            {createdText && (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <dt className="text-muted-foreground">
                                  {et.deliveryCreatedAtLabel}
                                </dt>
                                <dd className="work-tabular text-foreground">{createdText}</dd>
                              </div>
                            )}

                            {acceptedText && (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <dt className="text-muted-foreground">
                                  {et.deliveryAcceptedAtLabel}
                                </dt>
                                <dd className="work-tabular font-medium text-emerald-700 dark:text-emerald-300">
                                  {acceptedText}
                                </dd>
                              </div>
                            )}
                          </dl>

                          {/* Verified Reviewer Commands */}
                          <div className="space-y-1.5 border-t border-border pt-2">
                            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
                              <span className="inline-flex items-center gap-1">
                                <Terminal className="h-3 w-3 shrink-0" />
                                {et.verifiedCommandsHeading}
                              </span>
                              <span className="work-tabular">{delivery.commands.length}</span>
                            </div>

                            {delivery.commands.length === 0 ? (
                              <div className="text-[11px] italic text-muted-foreground">
                                {et.noVerifiedCommands}
                              </div>
                            ) : (
                              <ul className="space-y-1.5">
                                {delivery.commands.map((cmd, idx) => (
                                  <li
                                    key={`${delivery.id}-cmd-${cmd.eventSeq}-${idx}`}
                                    className="rounded border border-border bg-muted/35 px-2.5 py-1.5 space-y-1 text-[11px]"
                                  >
                                    <div className="work-code-wrap text-foreground">
                                      {cmd.command}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span
                                        className={cn(
                                          'work-badge py-0 text-[10px]',
                                          cmd.exitCode === 0
                                            ? 'work-badge-ready'
                                            : 'work-badge-error',
                                        )}
                                      >
                                        {et.commandExitCodeLabel}: {cmd.exitCode}
                                      </span>
                                      <span className="work-badge work-badge-version py-0 text-[10px]">
                                        {et.commandEventSeqLabel} #{cmd.eventSeq}
                                      </span>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>

                          {/* Explicit Accept Delivery Action (ONLY when current, unaccepted, unarchived) */}
                          {cls.canAccept && (
                            <div className="space-y-2 border-t border-border pt-2.5">
                              <p className="text-[11px] leading-relaxed text-muted-foreground">
                                {et.acceptDeliveryHint}
                              </p>
                              {acceptErr && (
                                <ErrorBanner
                                  error={acceptErr}
                                  et={et}
                                  testId={`work-delivery-accept-error-${delivery.id}`}
                                  refreshTestId={`work-delivery-accept-error-refresh-${delivery.id}`}
                                  onRefresh={handleManualRefresh}
                                  refreshDisabled={loading}
                                />
                              )}
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                className="w-full gap-1.5"
                                onClick={() => {
                                  void handleAcceptDelivery(delivery.id);
                                }}
                                disabled={Boolean(acceptingDeliveryId)}
                                data-testid={`work-delivery-accept-btn-${delivery.id}`}
                              >
                                {isAccepting ? (
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                                <span>
                                  {isAccepting ? et.acceptingDelivery : et.acceptDeliveryButton}
                                </span>
                              </Button>
                            </div>
                          )}

                          {/* Show accept error even if classification transitioned after stale error */}
                          {!cls.canAccept && acceptErr && (
                            <ErrorBanner
                              error={acceptErr}
                              et={et}
                              testId={`work-delivery-accept-error-${delivery.id}`}
                              refreshTestId={`work-delivery-accept-error-refresh-${delivery.id}`}
                              onRefresh={handleManualRefresh}
                              refreshDisabled={loading}
                            />
                          )}

                          {/* Explicit Cross-Machine Delivery Preflight (active projects + accepted deliveries, including historical/superseded accepted deliveries) */}
                          {canHandoffPreflight && (
                            <div className="space-y-2.5 border-t border-border pt-2.5">
                              <Button
                                type="button"
                                variant={isHandoffOpen ? 'primary' : 'secondary'}
                                size="sm"
                                className="w-full gap-1.5"
                                onClick={() => {
                                  setOpenHandoffDeliveryId((prev) =>
                                    prev === delivery.id ? '' : delivery.id,
                                  );
                                }}
                                aria-expanded={isHandoffOpen}
                                data-handoff-open={isHandoffOpen ? 'true' : 'false'}
                                data-testid={`work-delivery-handoff-toggle-${delivery.id}`}
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                  {isHandoffOpen ? ht.toggleCloseButton : ht.toggleOpenButton}
                                </span>
                              </Button>

                              {isHandoffOpen && (
                                <DeliveryHandoffPreflightPanel
                                  key={handoffScopeKey}
                                  userId={userId}
                                  projectId={projectId}
                                  projectName={sourceProject?.name || ''}
                                  projectCwd={projectCwd || sourceProject?.cwd || ''}
                                  projectArchived={effectiveArchived}
                                  sourceAgentId={sourceProject?.agentId || ''}
                                  sourceMachine={machine}
                                  machines={machines}
                                  machinesLoaded={machinesLoaded}
                                  loadingMachines={loadingMachines}
                                  taskId={taskId}
                                  delivery={delivery}
                                  language={language}
                                  onClose={() => setOpenHandoffDeliveryId('')}
                                />
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })
                  )}
                </div>

                {Boolean(nextDeliveriesBeforeId) && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full gap-1.5"
                    onClick={() => {
                      void handleLoadMoreDeliveries();
                    }}
                    disabled={loadingMoreDeliveries}
                    data-testid="work-load-more-deliveries-btn"
                  >
                    {loadingMoreDeliveries && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                    <span>
                      {loadingMoreDeliveries ? et.loadingDeliveries : et.loadMoreDeliveries}
                    </span>
                  </Button>
                )}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}
