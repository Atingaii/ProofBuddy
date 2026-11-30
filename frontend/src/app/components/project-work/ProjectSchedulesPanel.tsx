import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Ban,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  History,
  Link2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  X,
} from 'lucide-react';
import type { Language } from '../../lib/types';
import {
  utf8ByteLength,
  type Project,
  type ProjectTask,
  type Requirement,
} from '../../lib/projectWork';
import type { ProjectWorkText } from '../../lib/projectWorkI18n';
import {
  PROJECT_SCHEDULE_MAX_TURNS_DEFAULT,
  PROJECT_SCHEDULE_MAX_TURNS_MAX,
  PROJECT_SCHEDULE_MAX_TURNS_MIN,
  PROJECT_SCHEDULE_PROMPT_MAX_BYTES,
  ProjectWorkApiError,
  SCHEDULE_INTERVAL_UNITS,
  buildSchedulePatchFromDraft,
  cancelProjectScheduleOccurrence,
  classifyScheduleMutationError,
  createProjectSchedule,
  createScheduleEditDraft,
  formatScheduleInterval,
  formatScheduleTimestamp,
  friendlyIntervalToSeconds,
  intervalToFriendlyParts,
  isManualOccurrence,
  isOccurrenceCancelable,
  isProjectSchedulesUnsupportedError,
  isScheduleEditDraftDirty,
  isScheduleRequirementDrifted,
  listProjectScheduleOccurrences,
  listProjectSchedules,
  loadPendingScheduleCreateForProject,
  loadPendingScheduleRunNowMapForProject,
  mergeById,
  mergeFirstPageRefresh,
  mergePageAfterCursor,
  orchestrationRunPath,
  prepareScheduleCreateReplay,
  prepareScheduleCreateSubmission,
  prepareScheduleRunNowReplay,
  prepareScheduleRunNowSubmission,
  prependOrReplaceById,
  removePendingScheduleCreateForProject,
  removePendingScheduleRunNowForSchedule,
  resolveScheduleServerRefreshForEditor,
  runProjectScheduleNow,
  scheduleCreateInputFingerprint,
  taskCurrentRequirementVersion,
  updateProjectSchedule,
  upsertPendingScheduleCreateForProject,
  upsertPendingScheduleRunNowForSchedule,
  validateCreateProjectScheduleInput,
  validateRunProjectScheduleNowInput,
  validateScheduleEditDraft,
  type PendingScheduleCreateSubmission,
  type PendingScheduleRunNowSubmission,
  type ProjectSchedule,
  type ProjectScheduleOccurrence,
  type ProjectScheduleOccurrenceState,
  type ScheduleEditDraft,
  type ScheduleIntervalUnit,
} from '../../lib/projectSchedules';
import {
  describeProjectScheduleError,
  describeScheduleOccurrenceReason,
  describeScheduleOccurrenceState,
  projectSchedulesText,
  type ProjectSchedulesText,
} from '../../lib/projectSchedulesI18n';
import {
  buildScheduleDeepLinkScopeKey,
  canRequestNextDeepLinkPage,
  consumeDeepLinkScanPage,
  createDeepLinkScanBudget,
  hasScheduleDeepLinkTarget,
  resolveScheduleDeepLinkState,
  settleDeepLinkScanBudget,
  syncDeepLinkScanBudget,
  type DeepLinkScanBudgetState,
  type DeepLinkTaskResolutionState,
  type ScheduleDeepLinkOccurrencesSnapshot,
} from '../../lib/projectScheduleDeepLink';
import {
  getAssistantDispatchPolicy,
  isDispatchPolicyUnsupportedError,
  type AssistantDispatchPolicy,
} from '../../lib/assistantDispatchPolicy';
import { cn } from '../../lib/utils';
import { Button, Input } from '../ui';
import {
  OccurrenceDeepLinkMissingBanner,
  ScheduleDeepLinkBanner,
} from './ScheduleDeepLinkBanner';

export type ScheduleCreateTrigger = {
  taskId: string;
  nonce: number;
};

export type ProjectSchedulesPanelProps = {
  userId: string;
  project: Project;
  archived: boolean;
  tasks: ProjectTask[];
  requirementsById: Map<string, Requirement>;
  selectedRequirementId: string;
  selectedTaskId: string;
  deepLinkScheduleId?: string;
  deepLinkOccurrenceId?: string;
  taskResolutionState?: DeepLinkTaskResolutionState;
  onRetryTaskResolution?: () => void;
  onDismissDeepLink?: () => void;
  hasMoreTasks: boolean;
  loadingMoreTasks: boolean;
  refreshKey: number;
  createForTaskRequest?: ScheduleCreateTrigger | null;
  onLoadMoreTasks: () => void;
  onSelectTask: (taskId: string) => void;
  onSelectRequirement: (requirementId: string) => void;
  onNavigate: (nextPath: string, options?: { replace?: boolean }) => void;
  onRefreshProject: () => Promise<void>;
  onProjectArchivedDetected: () => void;
  language: Language;
  wt: ProjectWorkText;
};

type ScheduleStatusFilter = 'all' | 'enabled' | 'paused';

type ScheduleErrorState = {
  code?: string;
  raw: unknown;
};

type CreateSuccessNotice = {
  scheduleId: string;
  replayed: boolean;
};

type RunNowSuccessNotice = {
  occurrenceId: string;
  replayed: boolean;
  state: ProjectScheduleOccurrenceState;
};

type ScheduleEditorState = {
  baseSchedule: ProjectSchedule;
  latestServerSchedule: ProjectSchedule;
  draft: ScheduleEditDraft;
  conflict: boolean;
  serverChangedWhileEditing: boolean;
  loadingLatest: boolean;
  saving: boolean;
  error: ScheduleErrorState | null;
};

type ScheduleOccurrencesState = {
  items: ProjectScheduleOccurrence[];
  nextBeforeId: string;
  loading: boolean;
  loadingMore: boolean;
  loaded: boolean;
  error: ScheduleErrorState | null;
};

const INTERVAL_PRESETS: ReadonlyArray<{
  id: '15m' | '1h' | '6h' | '24h';
  labelEn: string;
  labelZh: string;
  value: number;
  unit: ScheduleIntervalUnit;
  seconds: number;
}> = [
  { id: '15m', labelEn: '15m', labelZh: '15 分钟', value: 15, unit: 'minutes', seconds: 900 },
  { id: '1h', labelEn: '1h', labelZh: '1 小时', value: 1, unit: 'hours', seconds: 3600 },
  { id: '6h', labelEn: '6h', labelZh: '6 小时', value: 6, unit: 'hours', seconds: 21600 },
  { id: '24h', labelEn: '24h', labelZh: '24 小时', value: 24, unit: 'hours', seconds: 86400 },
];

const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]+$/;

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

function extractScheduleApiErrorCode(err: unknown): string | undefined {
  if (err instanceof ProjectWorkApiError) {
    const code = err.code?.trim();
    return code || undefined;
  }
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return ERROR_CODE_RE.test(trimmed) ? trimmed : undefined;
  }
  if (err && typeof err === 'object') {
    const record = err as { code?: unknown };
    if (typeof record.code === 'string' && record.code.trim()) {
      return record.code.trim();
    }
  }
  return undefined;
}

function occurrenceStateBadgeClass(state: ProjectScheduleOccurrenceState): string {
  switch (state) {
    case 'pending':
      return 'work-badge-occ-pending';
    case 'deferred':
      return 'work-badge-occ-deferred';
    case 'accepted':
      return 'work-badge-occ-accepted';
    case 'blocked':
      return 'work-badge-occ-blocked';
    case 'canceled':
    default:
      return 'work-badge-occ-canceled';
  }
}

function resolveDefaultCreateTask(
  tasks: ProjectTask[],
  selectedTaskId: string,
  selectedRequirementId: string,
): ProjectTask | null {
  if (tasks.length === 0) return null;
  if (selectedTaskId) {
    const exact = tasks.find((task) => task.id === selectedTaskId);
    if (exact) return exact;
  }
  if (selectedRequirementId) {
    const linked = tasks.find((task) => task.requirementId === selectedRequirementId);
    if (linked) return linked;
  }
  return tasks[0] ?? null;
}

function parseMaxTurnsInput(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return Number.NaN;
  return Number(trimmed);
}

function ScheduleErrorAlert({
  error,
  st,
  testId,
  onRetry,
  retryDisabled,
  retryLabel,
}: {
  error: ScheduleErrorState;
  st: ProjectSchedulesText;
  testId: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  retryLabel?: string;
}) {
  const message = describeProjectScheduleError(error.raw, st);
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
      {onRetry && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="gap-1.5"
          onClick={onRetry}
          disabled={retryDisabled}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', retryDisabled && 'animate-spin')} />
          <span>{retryLabel || st.refresh}</span>
        </Button>
      )}
    </div>
  );
}

export function ProjectSchedulesPanel({
  userId,
  project,
  archived,
  tasks,
  requirementsById,
  selectedRequirementId,
  selectedTaskId,
  deepLinkScheduleId,
  deepLinkOccurrenceId,
  taskResolutionState,
  onRetryTaskResolution,
  onDismissDeepLink,
  hasMoreTasks,
  loadingMoreTasks,
  refreshKey,
  createForTaskRequest,
  onLoadMoreTasks,
  onSelectTask,
  onSelectRequirement,
  onNavigate,
  onRefreshProject,
  onProjectArchivedDetected,
  language,
  wt,
}: ProjectSchedulesPanelProps) {
  const st = projectSchedulesText[language];

  const projectId = project.id;
  const targetKey = `${userId}::${projectId}`;
  const cleanDeepLinkScheduleId = deepLinkScheduleId?.trim() || '';
  const cleanDeepLinkOccurrenceId = deepLinkOccurrenceId?.trim() || '';
  const hasDeepLink = hasScheduleDeepLinkTarget(cleanDeepLinkScheduleId, cleanDeepLinkOccurrenceId);
  const effectiveTaskResolutionState: DeepLinkTaskResolutionState = taskResolutionState ?? 'none';

  const mountedRef = useRef(true);
  const currentProjectIdRef = useRef(projectId);
  currentProjectIdRef.current = projectId;
  const currentUserIdRef = useRef(userId);
  currentUserIdRef.current = userId;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  const sectionRef = useRef<HTMLElement | null>(null);
  const focusedScheduleRef = useRef<HTMLElement | null>(null);
  const highlightedOccurrenceRef = useRef<HTMLElement | null>(null);
  const deepLinkBannerRef = useRef<HTMLDivElement | null>(null);
  const missingOccurrenceBannerRef = useRef<HTMLDivElement | null>(null);
  const schedulesScopeGenRef = useRef(0);
  const schedulesFirstPageGenRef = useRef(0);
  const schedulesAbortRef = useRef<AbortController | null>(null);
  const loadMoreSchedulesGenRef = useRef(0);
  const loadMoreSchedulesAbortRef = useRef<AbortController | null>(null);
  const loadingMoreSchedulesRef = useRef(false);
  const deepLinkReqGenRef = useRef(0);
  const deepLinkOccReqGenRef = useRef(0);
  const deepLinkScheduleAbortRef = useRef<AbortController | null>(null);
  const deepLinkOccurrenceAbortRef = useRef<AbortController | null>(null);
  const resolvingSchedulePagesRef = useRef(false);
  const needsScheduleAutoScanRef = useRef(false);
  const resolvingOccurrencePagesRef = useRef(false);
  const needsOccurrenceAutoScanRef = useRef(false);
  const matchedScheduleIdForScanRef = useRef('');
  const activeOccurrenceScanScheduleIdRef = useRef('');
  const scheduleScanBudgetRef = useRef<DeepLinkScanBudgetState>(createDeepLinkScanBudget());
  const occurrenceScanBudgetRef = useRef<DeepLinkScanBudgetState>(createDeepLinkScanBudget());
  const autoExpandedScopeKeyRef = useRef('');
  const autoScrolledScopeKeyRef = useRef('');
  const policyReqGenRef = useRef(0);
  const policyAbortRef = useRef<AbortController | null>(null);
  const prevPolicyUserIdRef = useRef<string | null>(null);
  const nextOccurrenceTokenRef = useRef(0);
  const occurrencesScopeGenMapRef = useRef<Map<string, number>>(new Map());
  const occurrencesFirstPageGenMapRef = useRef<Map<string, number>>(new Map());
  const occurrencesAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const occurrencesLoadingRef = useRef<Set<string>>(new Set());
  const loadMoreOccurrencesGenMapRef = useRef<Map<string, number>>(new Map());
  const loadMoreOccurrencesAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const loadingMoreOccurrencesRef = useRef<Set<string>>(new Set());
  const prevTargetKeyRef = useRef('');
  const lastHandledCreateNonceRef = useRef(0);

  // Scope key tracks which userId::projectId currently owns the loaded schedules/occurrences state.
  const [dataScopeKey, setDataScopeKey] = useState(targetKey);
  const scopeMismatch = dataScopeKey !== targetKey;
  const [scheduleDeepLinkRetryGen, setScheduleDeepLinkRetryGen] = useState(0);
  const [occurrenceDeepLinkRetryGen, setOccurrenceDeepLinkRetryGen] = useState(0);
  const [resolvingSchedulePages, setResolvingSchedulePages] = useState(false);
  const [settledScheduleBudgetKey, setSettledScheduleBudgetKey] = useState('');
  const [resolvingOccurrencePages, setResolvingOccurrencePages] = useState(false);
  const [settledOccurrenceBudgetKey, setSettledOccurrenceBudgetKey] = useState('');

  // Lightweight read-only workspace project-dispatch policy notice state
  const [workspaceDispatchPolicy, setWorkspaceDispatchPolicy] =
    useState<AssistantDispatchPolicy | null>(null);
  const workspaceDispatchPolicyRef = useRef<AssistantDispatchPolicy | null>(null);
  workspaceDispatchPolicyRef.current = workspaceDispatchPolicy;

  // Schedules list state (kept atomic so pagination items & cursor never diverge)
  const [schedulesListState, setSchedulesListState] = useState<{
    items: ProjectSchedule[];
    nextBeforeId: string;
  }>({ items: [], nextBeforeId: '' });
  const schedules = schedulesListState.items;
  const nextSchedulesBeforeId = schedulesListState.nextBeforeId;
  const [loadingSchedules, setLoadingSchedules] = useState(true);
  const [loadingMoreSchedules, setLoadingMoreSchedules] = useState(false);
  const [schedulesError, setSchedulesError] = useState<ScheduleErrorState | null>(null);
  const [schedulesUnsupported, setSchedulesUnsupported] = useState(false);

  // Filter state
  const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>('all');
  const [onlySelectedRequirement, setOnlySelectedRequirement] = useState(false);
  const [onlySelectedTask, setOnlySelectedTask] = useState(false);

  // Create form state
  const [createOpen, setCreateOpen] = useState(false);
  const [createTaskId, setCreateTaskId] = useState('');
  const [createAuthorizedVersion, setCreateAuthorizedVersion] = useState(0);
  const [createIntervalValue, setCreateIntervalValue] = useState('60');
  const [createIntervalUnit, setCreateIntervalUnit] = useState<ScheduleIntervalUnit>('minutes');
  const [createMaxTurnsInput, setCreateMaxTurnsInput] = useState(
    String(PROJECT_SCHEDULE_MAX_TURNS_DEFAULT),
  );
  const [createPrompt, setCreatePrompt] = useState('');
  const [createEnabled, setCreateEnabled] = useState(false);
  const [creatingSchedule, setCreatingSchedule] = useState(false);
  const [createError, setCreateError] = useState<ScheduleErrorState | null>(null);
  const [createVersionConflict, setCreateVersionConflict] = useState(false);
  const [pendingCreate, setPendingCreate] = useState<PendingScheduleCreateSubmission | null>(null);
  const [createResult, setCreateResult] = useState<CreateSuccessNotice | null>(null);

  // Per-schedule editor, quick actions, run-now & occurrences state
  const [editorsByScheduleId, setEditorsByScheduleId] = useState<
    Record<string, ScheduleEditorState>
  >({});
  const [togglingScheduleIds, setTogglingScheduleIds] = useState<Record<string, boolean>>({});
  const [runningNowScheduleIds, setRunningNowScheduleIds] = useState<Record<string, boolean>>({});
  const [pendingRunNowByScheduleId, setPendingRunNowByScheduleId] = useState<
    Record<string, PendingScheduleRunNowSubmission>
  >({});
  const [runNowResultByScheduleId, setRunNowResultByScheduleId] = useState<
    Record<string, RunNowSuccessNotice>
  >({});
  const [scheduleErrorById, setScheduleErrorById] = useState<
    Record<string, ScheduleErrorState>
  >({});
  const [expandedScheduleIds, setExpandedScheduleIds] = useState<Record<string, boolean>>({});
  const [occurrencesByScheduleId, setOccurrencesByScheduleId] = useState<
    Record<string, ScheduleOccurrencesState>
  >({});
  const [cancelingOccurrenceIds, setCancelingOccurrenceIds] = useState<Record<string, boolean>>({});
  const [occurrenceErrorById, setOccurrenceErrorById] = useState<
    Record<string, ScheduleErrorState>
  >({});

  const schedulesListStateRef = useRef(schedulesListState);
  schedulesListStateRef.current = schedulesListState;
  const occurrencesByScheduleIdRef = useRef(occurrencesByScheduleId);
  occurrencesByScheduleIdRef.current = occurrencesByScheduleId;

  const tasksById = useMemo(() => {
    const map = new Map<string, ProjectTask>();
    for (const task of tasks) {
      map.set(task.id, task);
    }
    return map;
  }, [tasks]);

  const abortAllOccurrenceRequests = useCallback(() => {
    for (const controller of occurrencesAbortMapRef.current.values()) {
      controller.abort();
    }
    for (const controller of loadMoreOccurrencesAbortMapRef.current.values()) {
      controller.abort();
    }
    occurrencesAbortMapRef.current.clear();
    occurrencesScopeGenMapRef.current.clear();
    occurrencesFirstPageGenMapRef.current.clear();
    occurrencesLoadingRef.current.clear();
    loadMoreOccurrencesAbortMapRef.current.clear();
    loadMoreOccurrencesGenMapRef.current.clear();
    loadingMoreOccurrencesRef.current.clear();
  }, []);

  const abortAllDeepLinkRequests = useCallback(() => {
    deepLinkReqGenRef.current += 1;
    deepLinkOccReqGenRef.current += 1;
    deepLinkScheduleAbortRef.current?.abort();
    deepLinkScheduleAbortRef.current = null;
    deepLinkOccurrenceAbortRef.current?.abort();
    deepLinkOccurrenceAbortRef.current = null;
    resolvingSchedulePagesRef.current = false;
    resolvingOccurrencePagesRef.current = false;
    activeOccurrenceScanScheduleIdRef.current = '';
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      schedulesScopeGenRef.current += 1;
      schedulesFirstPageGenRef.current += 1;
      schedulesAbortRef.current?.abort();
      schedulesAbortRef.current = null;
      loadMoreSchedulesGenRef.current += 1;
      loadMoreSchedulesAbortRef.current?.abort();
      loadMoreSchedulesAbortRef.current = null;
      loadingMoreSchedulesRef.current = false;
      policyReqGenRef.current += 1;
      policyAbortRef.current?.abort();
      policyAbortRef.current = null;
      abortAllOccurrenceRequests();
      abortAllDeepLinkRequests();
    };
  }, [abortAllDeepLinkRequests, abortAllOccurrenceRequests]);

  // Clear contextual requirement/task filters if selection clears.
  useEffect(() => {
    if (!selectedRequirementId) {
      setOnlySelectedRequirement(false);
    }
  }, [selectedRequirementId]);

  useEffect(() => {
    if (!selectedTaskId) {
      setOnlySelectedTask(false);
    }
  }, [selectedTaskId]);

  // Keep open schedule editors' targetRequirementVersion aware of task version changes WITHOUT
  // implicitly enabling adoptRequirementVersion or overwriting any draft fields. If the task
  // version advances while the editor is open, reset adoptRequirementVersion to false so a
  // previously checked adoption cannot silently authorize a newer version without re-confirmation.
  useEffect(() => {
    setEditorsByScheduleId((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      let changed = false;
      const next: Record<string, ScheduleEditorState> = { ...prev };
      for (const scheduleId of keys) {
        const editor = prev[scheduleId];
        const task = tasksById.get(editor.baseSchedule.taskId);
        if (!task) continue;
        const latestTaskVersion = taskCurrentRequirementVersion(task);
        if (editor.draft.targetRequirementVersion !== latestTaskVersion) {
          changed = true;
          next[scheduleId] = {
            ...editor,
            draft: {
              ...editor.draft,
              adoptRequirementVersion: false,
              targetRequirementVersion: latestTaskVersion,
            },
          };
        }
      }
      return changed ? next : prev;
    });
  }, [tasksById]);

  // Helper to reconcile open editors safely against refreshed schedules without clobbering dirty drafts.
  const reconcileEditorsWithSchedules = useCallback((freshList: ProjectSchedule[]) => {
    const freshById = new Map(freshList.map((item) => [item.id, item]));
    const taskMap = new Map(tasksRef.current.map((t) => [t.id, t]));
    setEditorsByScheduleId((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const next: Record<string, ScheduleEditorState> = { ...prev };
      let changed = false;
      for (const scheduleId of keys) {
        const editor = prev[scheduleId];
        const latest = freshById.get(scheduleId);
        if (!latest) continue;
        const dirty = isScheduleEditDraftDirty(editor.baseSchedule, editor.draft);
        const task = taskMap.get(latest.taskId) ?? null;
        const resolution = resolveScheduleServerRefreshForEditor(
          editor.baseSchedule,
          latest,
          editor.draft,
          dirty,
          editor.conflict,
          task,
        );
        const nextBase = resolution.schedule ?? editor.baseSchedule;
        const nextLatest = resolution.latestServerSchedule ?? latest;
        const nextDraft = resolution.draft ?? editor.draft;
        const nextConflict = resolution.conflict;
        const nextServerChanged =
          editor.serverChangedWhileEditing || resolution.serverChangedWhileEditing;
        if (
          nextBase !== editor.baseSchedule ||
          nextLatest !== editor.latestServerSchedule ||
          nextDraft !== editor.draft ||
          nextConflict !== editor.conflict ||
          nextServerChanged !== editor.serverChangedWhileEditing
        ) {
          changed = true;
          next[scheduleId] = {
            ...editor,
            baseSchedule: nextBase,
            latestServerSchedule: nextLatest,
            draft: nextDraft,
            conflict: nextConflict,
            serverChangedWhileEditing: nextServerChanged,
          };
        }
      }
      return changed ? next : prev;
    });
  }, []);

  // Lightweight read-only workspace dispatch policy load (silent null fallback on older Hubs / errors).
  const loadWorkspaceDispatchPolicy = useCallback(
    async (options: { externalSignal?: AbortSignal; resetBeforeLoad?: boolean } = {}) => {
      const submitUserId = currentUserIdRef.current;
      policyAbortRef.current?.abort();
      const controller = new AbortController();
      policyAbortRef.current = controller;
      if (options.externalSignal) {
        if (options.externalSignal.aborted) {
          controller.abort();
          return;
        }
        options.externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      const gen = ++policyReqGenRef.current;
      if (options.resetBeforeLoad) {
        setWorkspaceDispatchPolicy(null);
      }

      try {
        const policy = await getAssistantDispatchPolicy(controller.signal);
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== policyReqGenRef.current ||
          currentUserIdRef.current !== submitUserId
        ) {
          return;
        }
        setWorkspaceDispatchPolicy(policy);
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== policyReqGenRef.current ||
          currentUserIdRef.current !== submitUserId
        ) {
          return;
        }
        if (isDispatchPolicyUnsupportedError(err)) {
          setWorkspaceDispatchPolicy(null);
          return;
        }
        setWorkspaceDispatchPolicy(null);
      }
    },
    [],
  );

  // Sync workspace dispatch policy on mount, userId change (with immediate reset), and refreshKey change.
  useEffect(() => {
    const userChanged =
      prevPolicyUserIdRef.current !== null && prevPolicyUserIdRef.current !== userId;
    prevPolicyUserIdRef.current = userId;
    if (userChanged) {
      policyReqGenRef.current += 1;
      policyAbortRef.current?.abort();
      setWorkspaceDispatchPolicy(null);
    }
    const controller = new AbortController();
    void loadWorkspaceDispatchPolicy({
      externalSignal: controller.signal,
      resetBeforeLoad: userChanged,
    });
    return () => controller.abort();
  }, [userId, refreshKey, loadWorkspaceDispatchPolicy]);

  // Load schedules list for a project with generation counter + AbortController protection.
  const loadSchedules = useCallback(
    async (
      targetProjectId: string,
      options: { externalSignal?: AbortSignal; preservePagination?: boolean; silent?: boolean } = {},
    ): Promise<ProjectSchedule[] | null> => {
      const submitUserId = currentUserIdRef.current;
      const preservePagination = Boolean(options.preservePagination);

      schedulesAbortRef.current?.abort();
      const controller = new AbortController();
      schedulesAbortRef.current = controller;
      if (options.externalSignal) {
        if (options.externalSignal.aborted) {
          controller.abort();
          return null;
        }
        options.externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      const firstPageGen = ++schedulesFirstPageGenRef.current;
      let scopeGen = schedulesScopeGenRef.current;
      if (!preservePagination) {
        scopeGen = ++schedulesScopeGenRef.current;
        loadMoreSchedulesGenRef.current += 1;
        loadMoreSchedulesAbortRef.current?.abort();
        loadMoreSchedulesAbortRef.current = null;
        loadingMoreSchedulesRef.current = false;
        setLoadingMoreSchedules(false);

        deepLinkReqGenRef.current += 1;
        deepLinkScheduleAbortRef.current?.abort();
        deepLinkScheduleAbortRef.current = null;
        resolvingSchedulePagesRef.current = false;
        setResolvingSchedulePages(false);
      }

      if (!options.silent) {
        setLoadingSchedules(true);
      }
      setSchedulesError(null);

      try {
        const page = await listProjectSchedules(targetProjectId, undefined, controller.signal);
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          firstPageGen !== schedulesFirstPageGenRef.current ||
          scopeGen !== schedulesScopeGenRef.current ||
          currentUserIdRef.current !== submitUserId ||
          currentProjectIdRef.current !== targetProjectId
        ) {
          return null;
        }

        setSchedulesUnsupported(false);
        setSchedulesError(null);
        setSchedulesListState((prev) => {
          if (preservePagination) {
            return mergeFirstPageRefresh(
              prev.items,
              prev.nextBeforeId,
              page.schedules,
              page.nextBeforeId,
            );
          }
          return {
            items: page.schedules,
            nextBeforeId: page.nextBeforeId,
          };
        });
        reconcileEditorsWithSchedules(page.schedules);
        return page.schedules;
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          firstPageGen !== schedulesFirstPageGenRef.current ||
          scopeGen !== schedulesScopeGenRef.current ||
          currentUserIdRef.current !== submitUserId ||
          currentProjectIdRef.current !== targetProjectId
        ) {
          return null;
        }
        if (isProjectSchedulesUnsupportedError(err)) {
          setSchedulesUnsupported(true);
          setSchedulesListState({ items: [], nextBeforeId: '' });
          setSchedulesError(null);
          setCreateOpen(false);
        } else {
          setSchedulesUnsupported(false);
          setSchedulesError({
            code: extractScheduleApiErrorCode(err),
            raw: err,
          });
        }
        return null;
      } finally {
        if (
          !controller.signal.aborted &&
          mountedRef.current &&
          firstPageGen === schedulesFirstPageGenRef.current &&
          scopeGen === schedulesScopeGenRef.current &&
          currentUserIdRef.current === submitUserId &&
          currentProjectIdRef.current === targetProjectId
        ) {
          setLoadingSchedules(false);
          if (schedulesAbortRef.current === controller) {
            schedulesAbortRef.current = null;
          }
        }
      }
    },
    [reconcileEditorsWithSchedules],
  );

  // Fetch latest snapshot of a specific schedule (walks pages if needed) for conflict recovery.
  const fetchLatestScheduleSnapshot = useCallback(
    async (targetProjectId: string, scheduleId: string): Promise<ProjectSchedule | null> => {
      const submitUserId = currentUserIdRef.current;
      const startScopeGen = schedulesScopeGenRef.current;
      const firstPage = await loadSchedules(targetProjectId, {
        preservePagination: true,
        silent: true,
      });
      if (
        !firstPage ||
        !mountedRef.current ||
        currentUserIdRef.current !== submitUserId ||
        currentProjectIdRef.current !== targetProjectId ||
        schedulesScopeGenRef.current !== startScopeGen
      ) {
        return null;
      }
      const inFirst = firstPage.find((item) => item.id === scheduleId);
      if (inFirst) return inFirst;

      let cursor = firstPage.length > 0 ? firstPage[firstPage.length - 1].id : '';
      let pagesWalked = 0;
      while (cursor && pagesWalked < 8) {
        pagesWalked += 1;
        try {
          const page = await listProjectSchedules(targetProjectId, cursor);
          if (
            !mountedRef.current ||
            currentUserIdRef.current !== submitUserId ||
            currentProjectIdRef.current !== targetProjectId ||
            schedulesScopeGenRef.current !== startScopeGen
          ) {
            return null;
          }
          if (page.schedules.length > 0) {
            setSchedulesListState((prev) => {
              const pageMap = new Map(page.schedules.map((item) => [item.id, item]));
              return {
                ...prev,
                items: mergeById(prev.items, page.schedules).map(
                  (item) => pageMap.get(item.id) ?? item,
                ),
              };
            });
          }
          const found = page.schedules.find((item) => item.id === scheduleId);
          if (found) return found;
          cursor = page.nextBeforeId;
        } catch {
          return null;
        }
      }
      return null;
    },
    [loadSchedules],
  );

  // Load occurrences for a single schedule with per-schedule generation counter + AbortController.
  const loadOccurrences = useCallback(
    async (
      targetProjectId: string,
      scheduleId: string,
      options: {
        preserveExistingOnEmpty?: ProjectScheduleOccurrence;
        preservePagination?: boolean;
      } = {},
    ) => {
      const submitUserId = currentUserIdRef.current;
      const preservePagination = Boolean(options.preservePagination);

      occurrencesAbortMapRef.current.get(scheduleId)?.abort();
      const controller = new AbortController();
      occurrencesAbortMapRef.current.set(scheduleId, controller);

      const firstPageGen = ++nextOccurrenceTokenRef.current;
      occurrencesFirstPageGenMapRef.current.set(scheduleId, firstPageGen);

      let scopeGen = occurrencesScopeGenMapRef.current.get(scheduleId) ?? 0;
      if (!preservePagination || scopeGen === 0) {
        scopeGen = ++nextOccurrenceTokenRef.current;
        occurrencesScopeGenMapRef.current.set(scheduleId, scopeGen);
      }
      if (!preservePagination) {
        loadMoreOccurrencesGenMapRef.current.set(scheduleId, ++nextOccurrenceTokenRef.current);
        loadMoreOccurrencesAbortMapRef.current.get(scheduleId)?.abort();
        loadMoreOccurrencesAbortMapRef.current.delete(scheduleId);
        loadingMoreOccurrencesRef.current.delete(scheduleId);

        if (activeOccurrenceScanScheduleIdRef.current === scheduleId) {
          deepLinkOccReqGenRef.current += 1;
          deepLinkOccurrenceAbortRef.current?.abort();
          deepLinkOccurrenceAbortRef.current = null;
          activeOccurrenceScanScheduleIdRef.current = '';
          resolvingOccurrencePagesRef.current = false;
          setResolvingOccurrencePages(false);
        }
      }
      occurrencesLoadingRef.current.add(scheduleId);

      setOccurrencesByScheduleId((prev) => {
        const existing = prev[scheduleId];
        return {
          ...prev,
          [scheduleId]: {
            items: existing?.items ?? [],
            nextBeforeId: existing?.nextBeforeId ?? '',
            loading: true,
            loadingMore: preservePagination ? Boolean(existing?.loadingMore) : false,
            loaded: existing?.loaded ?? false,
            error: null,
          },
        };
      });

      try {
        const page = await listProjectScheduleOccurrences(
          targetProjectId,
          scheduleId,
          undefined,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          currentUserIdRef.current !== submitUserId ||
          currentProjectIdRef.current !== targetProjectId ||
          occurrencesFirstPageGenMapRef.current.get(scheduleId) !== firstPageGen ||
          (occurrencesScopeGenMapRef.current.get(scheduleId) ?? 0) !== scopeGen
        ) {
          return;
        }
        const fallback = options.preserveExistingOnEmpty;
        const freshItems =
          fallback && !page.occurrences.some((item) => item.id === fallback.id)
            ? [fallback, ...page.occurrences]
            : page.occurrences;
        setOccurrencesByScheduleId((prev) => {
          const existing = prev[scheduleId];
          const merged =
            preservePagination && existing && existing.items.length > 0
              ? mergeFirstPageRefresh(
                  existing.items,
                  existing.nextBeforeId,
                  freshItems,
                  page.nextBeforeId,
                )
              : { items: freshItems, nextBeforeId: page.nextBeforeId };
          return {
            ...prev,
            [scheduleId]: {
              items: merged.items,
              nextBeforeId: merged.nextBeforeId,
              loading: false,
              loadingMore: preservePagination ? Boolean(existing?.loadingMore) : false,
              loaded: true,
              error: null,
            },
          };
        });
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          currentUserIdRef.current !== submitUserId ||
          currentProjectIdRef.current !== targetProjectId ||
          occurrencesFirstPageGenMapRef.current.get(scheduleId) !== firstPageGen ||
          (occurrencesScopeGenMapRef.current.get(scheduleId) ?? 0) !== scopeGen
        ) {
          return;
        }
        setOccurrencesByScheduleId((prev) => {
          const existing = prev[scheduleId];
          return {
            ...prev,
            [scheduleId]: {
              items: existing?.items ?? [],
              nextBeforeId: existing?.nextBeforeId ?? '',
              loading: false,
              loadingMore: preservePagination ? Boolean(existing?.loadingMore) : false,
              loaded: existing?.loaded ?? false,
              error: {
                code: extractScheduleApiErrorCode(err),
                raw: err,
              },
            },
          };
        });
      } finally {
        if (
          occurrencesFirstPageGenMapRef.current.get(scheduleId) === firstPageGen &&
          occurrencesAbortMapRef.current.get(scheduleId) === controller
        ) {
          occurrencesLoadingRef.current.delete(scheduleId);
          occurrencesAbortMapRef.current.delete(scheduleId);
        }
      }
    },
    [],
  );

  // Reset project-scoped state & hydrate persisted uncertain submissions when projectId/userId changes,
  // and refresh schedules cleanly when refreshKey bumps without clobbering open dirty edit drafts.
  useEffect(() => {
    const nextTargetKey = `${userId}::${projectId}`;
    const targetChanged = prevTargetKeyRef.current !== nextTargetKey;
    prevTargetKeyRef.current = nextTargetKey;

    if (targetChanged) {
      schedulesScopeGenRef.current += 1;
      schedulesFirstPageGenRef.current += 1;
      schedulesAbortRef.current?.abort();
      schedulesAbortRef.current = null;
      loadMoreSchedulesGenRef.current += 1;
      loadMoreSchedulesAbortRef.current?.abort();
      loadMoreSchedulesAbortRef.current = null;
      loadingMoreSchedulesRef.current = false;
      abortAllOccurrenceRequests();
      abortAllDeepLinkRequests();

      setDataScopeKey(nextTargetKey);
      scheduleScanBudgetRef.current = createDeepLinkScanBudget();
      setSettledScheduleBudgetKey('');
      setResolvingSchedulePages(false);
      occurrenceScanBudgetRef.current = createDeepLinkScanBudget();
      setSettledOccurrenceBudgetKey('');
      setResolvingOccurrencePages(false);
      autoExpandedScopeKeyRef.current = '';
      autoScrolledScopeKeyRef.current = '';

      setSchedulesListState({ items: [], nextBeforeId: '' });
      setLoadingSchedules(true);
      setLoadingMoreSchedules(false);
      setSchedulesError(null);
      setSchedulesUnsupported(false);
      setStatusFilter('all');
      setOnlySelectedRequirement(false);
      setOnlySelectedTask(false);

      setCreatingSchedule(false);
      setCreateError(null);
      setCreateVersionConflict(false);
      setCreateResult(null);

      setEditorsByScheduleId({});
      setTogglingScheduleIds({});
      setRunningNowScheduleIds({});
      setRunNowResultByScheduleId({});
      setScheduleErrorById({});
      setExpandedScheduleIds({});
      setOccurrencesByScheduleId({});
      setCancelingOccurrenceIds({});
      setOccurrenceErrorById({});

      let restoredCreate: PendingScheduleCreateSubmission | null = null;
      let restoredRunNowMap: Record<string, PendingScheduleRunNowSubmission> = {};
      if (userId && typeof window !== 'undefined') {
        try {
          restoredCreate = loadPendingScheduleCreateForProject(
            window.sessionStorage,
            userId,
            projectId,
          );
        } catch {
          restoredCreate = null;
        }
        try {
          restoredRunNowMap = loadPendingScheduleRunNowMapForProject(
            window.sessionStorage,
            userId,
            projectId,
          );
        } catch {
          restoredRunNowMap = {};
        }
      }

      setPendingCreate(restoredCreate);
      setPendingRunNowByScheduleId(restoredRunNowMap);

      if (restoredCreate) {
        const parts = intervalToFriendlyParts(restoredCreate.payload.intervalSeconds);
        setCreateTaskId(restoredCreate.payload.taskId);
        setCreateAuthorizedVersion(restoredCreate.payload.requirementVersion);
        setCreateIntervalValue(String(parts.value || 60));
        setCreateIntervalUnit(parts.value > 0 ? parts.unit : 'minutes');
        setCreateMaxTurnsInput(String(restoredCreate.payload.maxTurns));
        setCreatePrompt(restoredCreate.payload.prompt);
        setCreateEnabled(Boolean(restoredCreate.payload.enabled));
        setCreateOpen(!archived);
      } else {
        setCreateOpen(false);
        setCreateTaskId('');
        setCreateAuthorizedVersion(0);
        setCreateIntervalValue('60');
        setCreateIntervalUnit('minutes');
        setCreateMaxTurnsInput(String(PROJECT_SCHEDULE_MAX_TURNS_DEFAULT));
        setCreatePrompt('');
        setCreateEnabled(false);
      }
    }

    const controller = new AbortController();
    void loadSchedules(projectId, {
      externalSignal: controller.signal,
      preservePagination: !targetChanged,
      silent: !targetChanged,
    });
    return () => controller.abort();
  }, [
    abortAllDeepLinkRequests,
    abortAllOccurrenceRequests,
    archived,
    loadSchedules,
    projectId,
    refreshKey,
    userId,
  ]);

  // Handle quick-schedule trigger from a task card in ProjectWorkWorkspace.
  useEffect(() => {
    if (!createForTaskRequest) return;
    if (createForTaskRequest.nonce === lastHandledCreateNonceRef.current) return;
    lastHandledCreateNonceRef.current = createForTaskRequest.nonce;
    if (archived || schedulesUnsupported) return;

    const matchedTask = tasksRef.current.find((item) => item.id === createForTaskRequest.taskId);
    setCreateOpen(true);
    setCreateTaskId(createForTaskRequest.taskId);
    setCreateAuthorizedVersion(taskCurrentRequirementVersion(matchedTask));
    setCreateVersionConflict(false);
    setCreateError(null);

    if (sectionRef.current && typeof sectionRef.current.scrollIntoView === 'function') {
      sectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [archived, createForTaskRequest, schedulesUnsupported]);

  // If the create form is open with no task selected yet and tasks become available, default it.
  useEffect(() => {
    if (!createOpen || createTaskId || tasks.length === 0 || pendingCreate?.uncertain) return;
    const defaultTask = resolveDefaultCreateTask(tasks, selectedTaskId, selectedRequirementId);
    if (!defaultTask) return;
    setCreateTaskId(defaultTask.id);
    setCreateAuthorizedVersion(taskCurrentRequirementVersion(defaultTask));
  }, [createOpen, createTaskId, pendingCreate?.uncertain, selectedRequirementId, selectedTaskId, tasks]);

  // Close create form and inline editors if the project becomes archived.
  useEffect(() => {
    if (archived) {
      setCreateOpen(false);
      setEditorsByScheduleId({});
    }
  }, [archived]);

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

  // --- Create Schedule handlers ---

  const handleToggleCreateForm = () => {
    if (archived || schedulesUnsupported) return;
    if (createOpen) {
      setCreateOpen(false);
      return;
    }
    if (!pendingCreate?.uncertain) {
      const existingSelected = createTaskId ? tasksById.get(createTaskId) || null : null;
      const targetTask =
        existingSelected || resolveDefaultCreateTask(tasks, selectedTaskId, selectedRequirementId);
      if (targetTask) {
        setCreateTaskId(targetTask.id);
        setCreateAuthorizedVersion(taskCurrentRequirementVersion(targetTask));
      }
      setCreateVersionConflict(false);
      setCreateError(null);
    }
    setCreateOpen(true);
  };

  const handleSelectCreateTask = (nextTaskId: string) => {
    const matched = tasksById.get(nextTaskId) || null;
    setCreateTaskId(nextTaskId);
    setCreateAuthorizedVersion(taskCurrentRequirementVersion(matched));
    setCreateVersionConflict(false);
    setCreateError(null);
  };

  const handleAdoptCreateVersion = () => {
    const matched = tasksById.get(createTaskId) || null;
    if (!matched) return;
    setCreateAuthorizedVersion(taskCurrentRequirementVersion(matched));
    setCreateVersionConflict(false);
    setCreateError(null);
  };

  const handleDismissPendingCreate = () => {
    setPendingCreate(null);
    setCreateError(null);
    if (userId && typeof window !== 'undefined') {
      try {
        removePendingScheduleCreateForProject(window.sessionStorage, userId, projectId);
      } catch {
        // Storage cleanup is best-effort.
      }
    }
  };

  const executeCreateSchedule = async (submission: PendingScheduleCreateSubmission) => {
    const submitUserId = userId;
    const submitProjectId = projectId;

    // Persist captured requestId + payload BEFORE POST so an uncertain failure survives reload.
    if (submitUserId && typeof window !== 'undefined') {
      try {
        upsertPendingScheduleCreateForProject(
          window.sessionStorage,
          submitUserId,
          submitProjectId,
          submission,
        );
      } catch {
        // Restricted storage must not block submission.
      }
    }

    setCreatingSchedule(true);
    setCreateError(null);
    setCreateResult(null);

    try {
      const { schedule, replayed } = await createProjectSchedule(
        submitProjectId,
        submission.payload,
      );
      if (submitUserId && typeof window !== 'undefined') {
        try {
          removePendingScheduleCreateForProject(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            submission.requestId,
          );
        } catch {
          // Storage cleanup is best-effort.
        }
      }
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }

      setPendingCreate((prev) => (prev?.requestId === submission.requestId ? null : prev));
      setSchedulesListState((prev) => ({
        ...prev,
        items: prependOrReplaceById(prev.items, schedule),
      }));
      setCreateResult({ scheduleId: schedule.id, replayed });
      setCreateVersionConflict(false);
      setCreateError(null);
      setCreateOpen(false);
      // Reset create draft cleanly for next schedule.
      setCreatePrompt('');
      setCreateMaxTurnsInput(String(PROJECT_SCHEDULE_MAX_TURNS_DEFAULT));
      setCreateIntervalValue('60');
      setCreateIntervalUnit('minutes');
      setCreateEnabled(false);

      // Ensure the newly created schedule is visible & auto-expanded.
      setStatusFilter('all');
      setOnlySelectedRequirement(false);
      setOnlySelectedTask(false);
      setExpandedScheduleIds((prev) => ({ ...prev, [schedule.id]: true }));
      void loadOccurrences(submitProjectId, schedule.id);
    } catch (err) {
      const kind = classifyScheduleMutationError(err);
      const code = extractScheduleApiErrorCode(err);

      if (kind !== 'uncertain' && submitUserId && typeof window !== 'undefined') {
        try {
          removePendingScheduleCreateForProject(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            submission.requestId,
          );
        } catch {
          // Storage cleanup is best-effort.
        }
      }

      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }

      if (kind === 'uncertain') {
        setPendingCreate({ ...submission, uncertain: true });
        setCreateError({ code, raw: err });
      } else {
        setPendingCreate((prev) => (prev?.requestId === submission.requestId ? null : prev));
        setCreateError({ code, raw: err });
        if (code === 'REVISION_CONFLICT') {
          setCreateVersionConflict(true);
          void onRefreshProject();
        } else if (code === 'PROJECT_ARCHIVED') {
          onProjectArchivedDetected();
        } else if (code === 'PROJECT_SCHEDULE_REQUEST_CONFLICT') {
          void loadSchedules(submitProjectId, { preservePagination: true, silent: true });
        }
      }
    } finally {
      if (
        mountedRef.current &&
        currentProjectIdRef.current === submitProjectId &&
        currentUserIdRef.current === submitUserId
      ) {
        setCreatingSchedule(false);
      }
    }
  };

  const handleSubmitCreateSchedule = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creatingSchedule || archived || schedulesUnsupported) return;

    const intervalSeconds = friendlyIntervalToSeconds(createIntervalValue, createIntervalUnit);
    const maxTurns = parseMaxTurnsInput(createMaxTurnsInput);
    const draftInput = {
      taskId: createTaskId.trim(),
      requirementVersion: createAuthorizedVersion,
      prompt: createPrompt,
      maxTurns,
      intervalSeconds,
      enabled: createEnabled,
    };

    const validationCode = validateCreateProjectScheduleInput(draftInput);
    if (validationCode) {
      setCreateError({ code: validationCode, raw: validationCode });
      return;
    }

    const submission = prepareScheduleCreateSubmission(draftInput, pendingCreate);
    setPendingCreate(submission);
    await executeCreateSchedule(submission);
  };

  const handleRetrySameCreate = async () => {
    if (!pendingCreate?.uncertain || creatingSchedule || archived || schedulesUnsupported) return;
    const replay = prepareScheduleCreateReplay(pendingCreate);
    if (!replay) {
      setCreateError({ code: 'BAD_PROJECT_SCHEDULE', raw: 'BAD_PROJECT_SCHEDULE' });
      return;
    }
    await executeCreateSchedule(replay);
  };

  // --- Schedules list pagination & manual refresh ---

  const handleRefreshSchedules = () => {
    const preservePagination =
      !schedulesError && !schedulesUnsupported && schedulesListStateRef.current.items.length > 0;
    void loadSchedules(projectId, { preservePagination, silent: false });
    void loadWorkspaceDispatchPolicy();
  };

  const handleRetryScheduleDeepLink = () => {
    setScheduleDeepLinkRetryGen((prev) => prev + 1);
    void loadSchedules(projectId, { preservePagination: false, silent: false });
    void loadWorkspaceDispatchPolicy();
  };

  const handleLoadMoreSchedules = async () => {
    const currentList = schedulesListStateRef.current;
    if (
      scopeMismatch ||
      loadingSchedules ||
      !currentList.nextBeforeId ||
      loadingMoreSchedulesRef.current ||
      resolvingSchedulePagesRef.current ||
      needsScheduleAutoScanRef.current
    ) {
      return;
    }
    const submitUserId = currentUserIdRef.current;
    const submitProjectId = currentProjectIdRef.current;
    const startScopeGen = schedulesScopeGenRef.current;
    const requestedCursor = currentList.nextBeforeId;
    const loadMoreGen = ++loadMoreSchedulesGenRef.current;

    loadMoreSchedulesAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreSchedulesAbortRef.current = controller;
    loadingMoreSchedulesRef.current = true;
    setLoadingMoreSchedules(true);
    setSchedulesError(null);
    try {
      const page = await listProjectSchedules(submitProjectId, requestedCursor, controller.signal);
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId ||
        schedulesScopeGenRef.current !== startScopeGen ||
        loadMoreSchedulesGenRef.current !== loadMoreGen
      ) {
        return;
      }
      setSchedulesListState((prev) => {
        if (prev.nextBeforeId !== requestedCursor) {
          return prev;
        }
        return {
          items: mergePageAfterCursor(prev.items, requestedCursor, page.schedules),
          nextBeforeId: page.nextBeforeId,
        };
      });
    } catch (err) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId ||
        schedulesScopeGenRef.current !== startScopeGen ||
        loadMoreSchedulesGenRef.current !== loadMoreGen
      ) {
        return;
      }
      setSchedulesError({ code: extractScheduleApiErrorCode(err), raw: err });
    } finally {
      if (loadMoreSchedulesGenRef.current === loadMoreGen) {
        loadingMoreSchedulesRef.current = false;
        if (loadMoreSchedulesAbortRef.current === controller) {
          loadMoreSchedulesAbortRef.current = null;
        }
        if (mountedRef.current) {
          setLoadingMoreSchedules(false);
        }
      }
    }
  };

  // --- Quick Enable / Pause toggle ---

  const handleToggleScheduleEnabled = async (schedule: ProjectSchedule) => {
    if (archived || togglingScheduleIds[schedule.id]) return;
    const submitUserId = userId;
    const submitProjectId = projectId;
    setTogglingScheduleIds((prev) => ({ ...prev, [schedule.id]: true }));
    setScheduleErrorById((prev) => {
      if (!(schedule.id in prev)) return prev;
      const next = { ...prev };
      delete next[schedule.id];
      return next;
    });

    try {
      // Strictly send ONLY expectedRevision and enabled — NEVER implicitly adopt requirementVersion!
      const updated = await updateProjectSchedule(submitProjectId, schedule.id, {
        expectedRevision: schedule.revision,
        enabled: !schedule.enabled,
      });
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      setSchedulesListState((prev) => ({
        ...prev,
        items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
      }));
      reconcileEditorsWithSchedules([updated]);
    } catch (err) {
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      const code = extractScheduleApiErrorCode(err);
      setScheduleErrorById((prev) => ({
        ...prev,
        [schedule.id]: { code, raw: err },
      }));
      if (code === 'PROJECT_SCHEDULE_REVISION_CHANGED' || code === 'REVISION_CONFLICT') {
        void loadSchedules(submitProjectId, { preservePagination: true, silent: true });
        void onRefreshProject();
      } else if (code === 'PROJECT_ARCHIVED') {
        onProjectArchivedDetected();
      }
    } finally {
      if (
        mountedRef.current &&
        currentProjectIdRef.current === submitProjectId &&
        currentUserIdRef.current === submitUserId
      ) {
        setTogglingScheduleIds((prev) => {
          const next = { ...prev };
          delete next[schedule.id];
          return next;
        });
      }
    }
  };

  // --- Inline Edit & 409 Conflict Recovery ---

  const handleToggleEditSchedule = (schedule: ProjectSchedule) => {
    if (archived) return;
    setEditorsByScheduleId((prev) => {
      if (prev[schedule.id]) {
        const next = { ...prev };
        delete next[schedule.id];
        return next;
      }
      const linkedTask = tasksById.get(schedule.taskId) ?? null;
      return {
        ...prev,
        [schedule.id]: {
          baseSchedule: schedule,
          latestServerSchedule: schedule,
          draft: createScheduleEditDraft(schedule, linkedTask),
          conflict: false,
          serverChangedWhileEditing: false,
          loadingLatest: false,
          saving: false,
          error: null,
        },
      };
    });
  };

  const updateEditorDraft = (
    scheduleId: string,
    updater: (draft: ScheduleEditDraft) => ScheduleEditDraft,
  ) => {
    setEditorsByScheduleId((prev) => {
      const editor = prev[scheduleId];
      if (!editor) return prev;
      return {
        ...prev,
        [scheduleId]: {
          ...editor,
          draft: updater(editor.draft),
          error: null,
        },
      };
    });
  };

  const submitScheduleEdit = async (scheduleId: string, rebaseToLatest: boolean) => {
    const editor = editorsByScheduleId[scheduleId];
    if (!editor || editor.saving || archived) return;
    const submitUserId = userId;
    const submitProjectId = projectId;
    const targetBaseline = rebaseToLatest ? editor.latestServerSchedule : editor.baseSchedule;

    const patch = buildSchedulePatchFromDraft(targetBaseline, editor.draft);
    const validationCode = validateScheduleEditDraft(targetBaseline, editor.draft);
    if (validationCode) {
      setEditorsByScheduleId((prev) => {
        const current = prev[scheduleId];
        if (!current) return prev;
        return {
          ...prev,
          [scheduleId]: {
            ...current,
            error: { code: validationCode, raw: validationCode },
          },
        };
      });
      return;
    }

    setEditorsByScheduleId((prev) => {
      const current = prev[scheduleId];
      if (!current) return prev;
      return {
        ...prev,
        [scheduleId]: {
          ...current,
          saving: true,
          error: null,
        },
      };
    });

    try {
      const updated = await updateProjectSchedule(submitProjectId, scheduleId, patch);
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      setSchedulesListState((prev) => ({
        ...prev,
        items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
      }));
      setScheduleErrorById((prev) => {
        if (!(scheduleId in prev)) return prev;
        const next = { ...prev };
        delete next[scheduleId];
        return next;
      });
      setEditorsByScheduleId((prev) => {
        if (!(scheduleId in prev)) return prev;
        const next = { ...prev };
        delete next[scheduleId];
        return next;
      });
    } catch (err) {
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      const code = extractScheduleApiErrorCode(err);

      if (code === 'PROJECT_SCHEDULE_REVISION_CHANGED') {
        // Preserve draft verbatim and fetch latest server snapshot in background!
        setEditorsByScheduleId((prev) => {
          const current = prev[scheduleId];
          if (!current) return prev;
          return {
            ...prev,
            [scheduleId]: {
              ...current,
              baseSchedule: targetBaseline,
              conflict: true,
              serverChangedWhileEditing: true,
              loadingLatest: true,
              saving: false,
              error: null,
            },
          };
        });
        const latest = await fetchLatestScheduleSnapshot(submitProjectId, scheduleId);
        if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
        setEditorsByScheduleId((prev) => {
          const current = prev[scheduleId];
          if (!current) return prev;
          return {
            ...prev,
            [scheduleId]: {
              ...current,
              latestServerSchedule: latest ?? current.latestServerSchedule,
              loadingLatest: false,
            },
          };
        });
        return;
      }

      setEditorsByScheduleId((prev) => {
        const current = prev[scheduleId];
        if (!current) return prev;
        return {
          ...prev,
          [scheduleId]: {
            ...current,
            baseSchedule: rebaseToLatest ? targetBaseline : current.baseSchedule,
            conflict: rebaseToLatest ? false : current.conflict,
            saving: false,
            error: { code, raw: err },
          },
        };
      });

      if (code === 'REVISION_CONFLICT') {
        void onRefreshProject();
      } else if (code === 'PROJECT_ARCHIVED') {
        onProjectArchivedDetected();
      }
    }
  };

  const handleLoadServerVersionInEditor = (scheduleId: string) => {
    setEditorsByScheduleId((prev) => {
      const editor = prev[scheduleId];
      if (!editor) return prev;
      const latest = editor.latestServerSchedule;
      const linkedTask = tasksById.get(latest.taskId) ?? null;
      return {
        ...prev,
        [scheduleId]: {
          baseSchedule: latest,
          latestServerSchedule: latest,
          draft: createScheduleEditDraft(latest, linkedTask),
          conflict: false,
          serverChangedWhileEditing: false,
          loadingLatest: false,
          saving: false,
          error: null,
        },
      };
    });
  };

  // --- Run-now idempotent submission & uncertain retry ---

  const executeRunNow = async (
    scheduleId: string,
    submission: PendingScheduleRunNowSubmission,
  ) => {
    const submitUserId = userId;
    const submitProjectId = projectId;

    // Persist captured (requestId, expectedRevision) BEFORE POST.
    if (submitUserId && typeof window !== 'undefined') {
      try {
        upsertPendingScheduleRunNowForSchedule(
          window.sessionStorage,
          submitUserId,
          submitProjectId,
          scheduleId,
          submission,
        );
      } catch {
        // Restricted storage must not block run-now.
      }
    }

    setRunningNowScheduleIds((prev) => ({ ...prev, [scheduleId]: true }));
    setScheduleErrorById((prev) => {
      if (!(scheduleId in prev)) return prev;
      const next = { ...prev };
      delete next[scheduleId];
      return next;
    });
    setRunNowResultByScheduleId((prev) => {
      if (!(scheduleId in prev)) return prev;
      const next = { ...prev };
      delete next[scheduleId];
      return next;
    });

    try {
      const { occurrence, replayed } = await runProjectScheduleNow(
        submitProjectId,
        scheduleId,
        submission.payload,
      );
      if (submitUserId && typeof window !== 'undefined') {
        try {
          removePendingScheduleRunNowForSchedule(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            scheduleId,
            submission.requestId,
          );
        } catch {
          // Storage cleanup is best-effort.
        }
      }
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }

      setPendingRunNowByScheduleId((prev) => {
        if (prev[scheduleId]?.requestId !== submission.requestId) return prev;
        const next = { ...prev };
        delete next[scheduleId];
        return next;
      });
      setRunNowResultByScheduleId((prev) => ({
        ...prev,
        [scheduleId]: {
          occurrenceId: occurrence.id,
          replayed,
          state: occurrence.state,
        },
      }));
      setExpandedScheduleIds((prev) => ({ ...prev, [scheduleId]: true }));
      const alreadyLoaded = Boolean(occurrencesByScheduleId[scheduleId]?.loaded);
      setOccurrencesByScheduleId((prev) => {
        const existing = prev[scheduleId];
        return {
          ...prev,
          [scheduleId]: {
            items: prependOrReplaceById(existing?.items ?? [], occurrence),
            nextBeforeId: existing?.nextBeforeId ?? '',
            loading: false,
            loadingMore: false,
            loaded: existing?.loaded ?? true,
            error: null,
          },
        };
      });
      if (!alreadyLoaded) {
        void loadOccurrences(submitProjectId, scheduleId, {
          preserveExistingOnEmpty: occurrence,
        });
      }
      if (!replayed && workspaceDispatchPolicyRef.current?.paused) {
        void loadWorkspaceDispatchPolicy();
      }
    } catch (err) {
      const kind = classifyScheduleMutationError(err);
      const code = extractScheduleApiErrorCode(err);

      if (kind !== 'uncertain' && submitUserId && typeof window !== 'undefined') {
        try {
          removePendingScheduleRunNowForSchedule(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            scheduleId,
            submission.requestId,
          );
        } catch {
          // Storage cleanup is best-effort.
        }
      }

      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }

      if (kind === 'uncertain') {
        setPendingRunNowByScheduleId((prev) => ({
          ...prev,
          [scheduleId]: { ...submission, uncertain: true },
        }));
        setScheduleErrorById((prev) => ({
          ...prev,
          [scheduleId]: { code, raw: err },
        }));
      } else {
        setPendingRunNowByScheduleId((prev) => {
          if (prev[scheduleId]?.requestId !== submission.requestId) return prev;
          const next = { ...prev };
          delete next[scheduleId];
          return next;
        });
        setScheduleErrorById((prev) => ({
          ...prev,
          [scheduleId]: { code, raw: err },
        }));
        if (code === 'PROJECT_DISPATCH_PAUSED') {
          void loadWorkspaceDispatchPolicy();
        } else if (
          code === 'PROJECT_SCHEDULE_REVISION_CHANGED' ||
          code === 'PROJECT_SCHEDULE_PAUSED' ||
          code === 'PROJECT_ARCHIVED' ||
          code === 'NOT_FOUND'
        ) {
          void loadSchedules(submitProjectId, { preservePagination: true, silent: true });
          if (code === 'PROJECT_ARCHIVED') {
            onProjectArchivedDetected();
          }
        }
      }
    } finally {
      if (
        mountedRef.current &&
        currentProjectIdRef.current === submitProjectId &&
        currentUserIdRef.current === submitUserId
      ) {
        setRunningNowScheduleIds((prev) => {
          const next = { ...prev };
          delete next[scheduleId];
          return next;
        });
      }
    }
  };

  const handleRunScheduleNow = async (schedule: ProjectSchedule) => {
    if (archived || !schedule.enabled || runningNowScheduleIds[schedule.id]) return;
    const submission = prepareScheduleRunNowSubmission(
      schedule.revision,
      pendingRunNowByScheduleId[schedule.id] ?? null,
    );
    const validationCode = validateRunProjectScheduleNowInput(submission.payload);
    if (validationCode) {
      setScheduleErrorById((prev) => ({
        ...prev,
        [schedule.id]: { code: validationCode, raw: validationCode },
      }));
      return;
    }
    setPendingRunNowByScheduleId((prev) => ({ ...prev, [schedule.id]: submission }));
    await executeRunNow(schedule.id, submission);
  };

  const handleRetrySameRunNow = async (scheduleId: string) => {
    if (archived || runningNowScheduleIds[scheduleId]) return;
    const pending = pendingRunNowByScheduleId[scheduleId] ?? null;
    const replay = prepareScheduleRunNowReplay(pending);
    if (!replay) return;
    await executeRunNow(scheduleId, replay);
  };

  const handleDismissPendingRunNow = (scheduleId: string) => {
    setPendingRunNowByScheduleId((prev) => {
      if (!(scheduleId in prev)) return prev;
      const next = { ...prev };
      delete next[scheduleId];
      return next;
    });
    setScheduleErrorById((prev) => {
      if (!(scheduleId in prev)) return prev;
      const next = { ...prev };
      delete next[scheduleId];
      return next;
    });
    if (userId && typeof window !== 'undefined') {
      try {
        removePendingScheduleRunNowForSchedule(
          window.sessionStorage,
          userId,
          projectId,
          scheduleId,
        );
      } catch {
        // Storage cleanup is best-effort.
      }
    }
  };

  // --- Occurrences expand, paginate & cancel ---

  const handleToggleOccurrences = (scheduleId: string) => {
    const currentlyExpanded = Boolean(expandedScheduleIds[scheduleId]);
    if (currentlyExpanded) {
      setExpandedScheduleIds((prev) => {
        const next = { ...prev };
        delete next[scheduleId];
        return next;
      });
      return;
    }
    setExpandedScheduleIds((prev) => ({ ...prev, [scheduleId]: true }));
    if (!occurrencesByScheduleId[scheduleId]?.loaded) {
      void loadOccurrences(projectId, scheduleId);
    }
  };

  const handleRetryOccurrences = (scheduleId: string) => {
    if (scheduleId === matchedScheduleIdForScanRef.current) {
      setOccurrenceDeepLinkRetryGen((prev) => prev + 1);
    }
    void loadOccurrences(projectId, scheduleId, { preservePagination: false });
  };

  const handleLoadMoreOccurrences = async (scheduleId: string) => {
    const state = occurrencesByScheduleIdRef.current[scheduleId];
    const isAutoScanningThisSchedule =
      (activeOccurrenceScanScheduleIdRef.current === scheduleId &&
        resolvingOccurrencePagesRef.current) ||
      (matchedScheduleIdForScanRef.current === scheduleId &&
        (resolvingOccurrencePagesRef.current || needsOccurrenceAutoScanRef.current));
    if (
      scopeMismatch ||
      !state ||
      !state.nextBeforeId ||
      state.loading ||
      state.loadingMore ||
      occurrencesLoadingRef.current.has(scheduleId) ||
      loadingMoreOccurrencesRef.current.has(scheduleId) ||
      isAutoScanningThisSchedule
    ) {
      return;
    }
    const submitUserId = currentUserIdRef.current;
    const submitProjectId = currentProjectIdRef.current;
    const startOccScopeGen = occurrencesScopeGenMapRef.current.get(scheduleId) ?? 0;
    const requestedCursor = state.nextBeforeId;
    const loadMoreGen = ++nextOccurrenceTokenRef.current;
    loadMoreOccurrencesGenMapRef.current.set(scheduleId, loadMoreGen);

    loadMoreOccurrencesAbortMapRef.current.get(scheduleId)?.abort();
    const controller = new AbortController();
    loadMoreOccurrencesAbortMapRef.current.set(scheduleId, controller);
    loadingMoreOccurrencesRef.current.add(scheduleId);

    setOccurrencesByScheduleId((prev) => {
      const current = prev[scheduleId];
      if (!current || current.nextBeforeId !== requestedCursor) return prev;
      return {
        ...prev,
        [scheduleId]: { ...current, loadingMore: true, error: null },
      };
    });

    try {
      const page = await listProjectScheduleOccurrences(
        submitProjectId,
        scheduleId,
        requestedCursor,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId ||
        (occurrencesScopeGenMapRef.current.get(scheduleId) ?? 0) !== startOccScopeGen ||
        loadMoreOccurrencesGenMapRef.current.get(scheduleId) !== loadMoreGen
      ) {
        return;
      }
      setOccurrencesByScheduleId((prev) => {
        const current = prev[scheduleId];
        if (!current) return prev;
        if (current.nextBeforeId !== requestedCursor) {
          return {
            ...prev,
            [scheduleId]: { ...current, loadingMore: false },
          };
        }
        return {
          ...prev,
          [scheduleId]: {
            ...current,
            items: mergePageAfterCursor(current.items, requestedCursor, page.occurrences),
            nextBeforeId: page.nextBeforeId,
            loadingMore: false,
            loaded: true,
            error: null,
          },
        };
      });
    } catch (err) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId ||
        (occurrencesScopeGenMapRef.current.get(scheduleId) ?? 0) !== startOccScopeGen ||
        loadMoreOccurrencesGenMapRef.current.get(scheduleId) !== loadMoreGen
      ) {
        return;
      }
      setOccurrencesByScheduleId((prev) => {
        const current = prev[scheduleId];
        if (!current) return prev;
        return {
          ...prev,
          [scheduleId]: {
            ...current,
            loadingMore: false,
            error: { code: extractScheduleApiErrorCode(err), raw: err },
          },
        };
      });
    } finally {
      if (
        loadMoreOccurrencesGenMapRef.current.get(scheduleId) === loadMoreGen &&
        loadMoreOccurrencesAbortMapRef.current.get(scheduleId) === controller
      ) {
        loadingMoreOccurrencesRef.current.delete(scheduleId);
        loadMoreOccurrencesAbortMapRef.current.delete(scheduleId);
        if (mountedRef.current) {
          setOccurrencesByScheduleId((prev) => {
            const current = prev[scheduleId];
            if (!current || !current.loadingMore) return prev;
            return {
              ...prev,
              [scheduleId]: { ...current, loadingMore: false },
            };
          });
        }
      }
    }
  };

  const handleCancelOccurrence = async (
    scheduleId: string,
    occurrence: ProjectScheduleOccurrence,
  ) => {
    if (archived || !isOccurrenceCancelable(occurrence) || cancelingOccurrenceIds[occurrence.id]) {
      return;
    }
    const submitUserId = userId;
    const submitProjectId = projectId;
    setCancelingOccurrenceIds((prev) => ({ ...prev, [occurrence.id]: true }));
    setOccurrenceErrorById((prev) => {
      if (!(occurrence.id in prev)) return prev;
      const next = { ...prev };
      delete next[occurrence.id];
      return next;
    });

    try {
      const updated = await cancelProjectScheduleOccurrence(
        submitProjectId,
        scheduleId,
        occurrence.id,
      );
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      setOccurrencesByScheduleId((prev) => {
        const current = prev[scheduleId];
        if (!current) return prev;
        return {
          ...prev,
          [scheduleId]: {
            ...current,
            items: current.items.map((item) => (item.id === updated.id ? updated : item)),
          },
        };
      });
    } catch (err) {
      if (
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      const code = extractScheduleApiErrorCode(err);
      setOccurrenceErrorById((prev) => ({
        ...prev,
        [occurrence.id]: { code, raw: err },
      }));
      if (code === 'PROJECT_SCHEDULE_OCCURRENCE_CLOSED' || code === 'NOT_FOUND') {
        void loadOccurrences(submitProjectId, scheduleId, { preservePagination: true });
      } else if (code === 'PROJECT_ARCHIVED') {
        onProjectArchivedDetected();
      }
    } finally {
      if (
        mountedRef.current &&
        currentProjectIdRef.current === submitProjectId &&
        currentUserIdRef.current === submitUserId
      ) {
        setCancelingOccurrenceIds((prev) => {
          const next = { ...prev };
          delete next[occurrence.id];
          return next;
        });
      }
    }
  };

  // --- Project/account scoped render snapshots (prevents Render Frame 1 leakage on prop change) ---

  const scopedSchedules = scopeMismatch ? [] : schedules;
  const scopedNextSchedulesBeforeId = scopeMismatch ? '' : nextSchedulesBeforeId;
  const scopedLoadingSchedules = scopeMismatch ? true : loadingSchedules;
  const scopedSchedulesUnsupported = scopeMismatch ? false : schedulesUnsupported;
  const scopedSchedulesError = scopeMismatch ? null : schedulesError;
  const scopedExpandedScheduleIds = scopeMismatch ? {} : expandedScheduleIds;
  const scopedOccurrencesByScheduleId = scopeMismatch ? {} : occurrencesByScheduleId;

  // --- Computed counts & filtered schedules ---

  const scheduleCounts = useMemo(() => {
    let enabledCount = 0;
    let pausedCount = 0;
    for (const schedule of scopedSchedules) {
      if (schedule.enabled) enabledCount += 1;
      else pausedCount += 1;
    }
    return {
      all: scopedSchedules.length,
      enabled: enabledCount,
      paused: pausedCount,
    };
  }, [scopedSchedules]);

  const filteredSchedules = useMemo(() => {
    return scopedSchedules.filter((schedule) => {
      if (statusFilter === 'enabled' && !schedule.enabled) return false;
      if (statusFilter === 'paused' && schedule.enabled) return false;
      if (onlySelectedTask && selectedTaskId && schedule.taskId !== selectedTaskId) {
        return false;
      }
      if (onlySelectedRequirement && selectedRequirementId) {
        const linkedTask = tasksById.get(schedule.taskId);
        if (!linkedTask || linkedTask.requirementId !== selectedRequirementId) {
          return false;
        }
      }
      return true;
    });
  }, [
    onlySelectedRequirement,
    onlySelectedTask,
    scopedSchedules,
    selectedRequirementId,
    selectedTaskId,
    statusFilter,
    tasksById,
  ]);

  // --- Exact Schedule & Occurrence Deep-Link Resolution (read-only) ---

  const deepLinkScopeKey = useMemo(
    () =>
      hasDeepLink
        ? buildScheduleDeepLinkScopeKey(
            userId,
            projectId,
            selectedTaskId,
            cleanDeepLinkScheduleId,
            cleanDeepLinkOccurrenceId,
          )
        : '',
    [
      cleanDeepLinkOccurrenceId,
      cleanDeepLinkScheduleId,
      hasDeepLink,
      projectId,
      selectedTaskId,
      userId,
    ],
  );

  // Clear the occurrence budget when its address is removed, even if the
  // schedule remains focused. A refresh of the same address keeps the budget.
  useEffect(() => {
    if (!hasDeepLink || !cleanDeepLinkScheduleId || !cleanDeepLinkOccurrenceId) {
      occurrenceScanBudgetRef.current = createDeepLinkScanBudget();
      setSettledOccurrenceBudgetKey('');
    }
    if (!hasDeepLink) {
      autoExpandedScopeKeyRef.current = '';
      autoScrolledScopeKeyRef.current = '';
      scheduleScanBudgetRef.current = createDeepLinkScanBudget();
      setSettledScheduleBudgetKey('');
      return;
    }
    setStatusFilter('all');
    setOnlySelectedRequirement(false);
    setOnlySelectedTask(false);
  }, [cleanDeepLinkOccurrenceId, cleanDeepLinkScheduleId, deepLinkScopeKey, hasDeepLink]);

  const taskBlocksScheduleScan = Boolean(
    selectedTaskId &&
      (effectiveTaskResolutionState === 'loading' ||
        effectiveTaskResolutionState === 'not_found' ||
        effectiveTaskResolutionState === 'not_loaded' ||
        effectiveTaskResolutionState === 'error'),
  );

  const exactScheduleLoaded = useMemo(() => {
    if (!cleanDeepLinkScheduleId) return null;
    return (
      scopedSchedules.find(
        (schedule) =>
          schedule.id === cleanDeepLinkScheduleId &&
          schedule.projectId === projectId,
      ) ?? null
    );
  }, [cleanDeepLinkScheduleId, projectId, scopedSchedules]);

  const scheduleDeepLinkBudgetKey =
    hasDeepLink && cleanDeepLinkScheduleId && !scopeMismatch
      ? `${deepLinkScopeKey}|r:${scheduleDeepLinkRetryGen}`
      : '';
  const hasMoreSchedulesForScan = Boolean(scopedNextSchedulesBeforeId);

  const needsScheduleAutoScan = Boolean(
    scheduleDeepLinkBudgetKey &&
      !scopedLoadingSchedules &&
      !scopedSchedulesUnsupported &&
      !scopedSchedulesError &&
      !taskBlocksScheduleScan &&
      !exactScheduleLoaded &&
      hasMoreSchedulesForScan &&
      settledScheduleBudgetKey !== scheduleDeepLinkBudgetKey,
  );
  needsScheduleAutoScanRef.current = needsScheduleAutoScan;

  // Bounded read-only pagination loop when the exact schedule is not on page 1.
  useEffect(() => {
    if (
      !scheduleDeepLinkBudgetKey ||
      scopedLoadingSchedules ||
      scopedSchedulesUnsupported ||
      scopedSchedulesError ||
      taskBlocksScheduleScan ||
      loadingMoreSchedules ||
      loadingMoreSchedulesRef.current
    ) {
      return;
    }

    scheduleScanBudgetRef.current = syncDeepLinkScanBudget(
      scheduleScanBudgetRef.current,
      scheduleDeepLinkBudgetKey,
    );
    if (
      scheduleScanBudgetRef.current.settled ||
      !canRequestNextDeepLinkPage(scheduleScanBudgetRef.current)
    ) {
      scheduleScanBudgetRef.current = settleDeepLinkScanBudget(scheduleScanBudgetRef.current);
      setSettledScheduleBudgetKey(scheduleDeepLinkBudgetKey);
      return;
    }

    const currentList = schedulesListStateRef.current;
    const alreadyLoaded = currentList.items.some(
      (schedule) =>
        schedule.id === cleanDeepLinkScheduleId &&
        schedule.projectId === projectId,
    );
    if (alreadyLoaded) {
      return;
    }
    const initialCursor = currentList.nextBeforeId;
    if (!initialCursor) {
      scheduleScanBudgetRef.current = settleDeepLinkScanBudget(scheduleScanBudgetRef.current);
      setSettledScheduleBudgetKey(scheduleDeepLinkBudgetKey);
      return;
    }

    deepLinkScheduleAbortRef.current?.abort();
    const controller = new AbortController();
    deepLinkScheduleAbortRef.current = controller;
    const gen = ++deepLinkReqGenRef.current;
    const startScopeGen = schedulesScopeGenRef.current;
    const submitUserId = userId;
    const submitProjectId = projectId;
    const activeBudgetKey = scheduleDeepLinkBudgetKey;

    resolvingSchedulePagesRef.current = true;
    setResolvingSchedulePages(true);

    void (async () => {
      let cursor = initialCursor;
      let settledOutcome = false;
      try {
        while (cursor && canRequestNextDeepLinkPage(scheduleScanBudgetRef.current)) {
          if (
            schedulesListStateRef.current.items.some(
              (schedule) =>
                schedule.id === cleanDeepLinkScheduleId &&
                schedule.projectId === submitProjectId,
            )
          ) {
            break;
          }
          const requestedCursor = cursor;
          scheduleScanBudgetRef.current = consumeDeepLinkScanPage(scheduleScanBudgetRef.current);
          const page = await listProjectSchedules(submitProjectId, requestedCursor, controller.signal);
          if (
            controller.signal.aborted ||
            !mountedRef.current ||
            gen !== deepLinkReqGenRef.current ||
            schedulesScopeGenRef.current !== startScopeGen ||
            currentUserIdRef.current !== submitUserId ||
            currentProjectIdRef.current !== submitProjectId ||
            scheduleScanBudgetRef.current.budgetKey !== activeBudgetKey
          ) {
            return;
          }
          setSchedulesListState((prev) => {
            const cursorMatches = prev.nextBeforeId === requestedCursor;
            return {
              items: mergePageAfterCursor(prev.items, requestedCursor, page.schedules),
              nextBeforeId: cursorMatches ? page.nextBeforeId : prev.nextBeforeId,
            };
          });
          const found = page.schedules.some(
            (schedule) =>
              schedule.id === cleanDeepLinkScheduleId &&
              schedule.projectId === submitProjectId,
          );
          if (found) {
            break;
          }
          if (
            !page.nextBeforeId ||
            page.nextBeforeId === requestedCursor ||
            !canRequestNextDeepLinkPage(scheduleScanBudgetRef.current)
          ) {
            settledOutcome = true;
            break;
          }
          cursor = page.nextBeforeId;
        }
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== deepLinkReqGenRef.current ||
          schedulesScopeGenRef.current !== startScopeGen ||
          currentUserIdRef.current !== submitUserId ||
          currentProjectIdRef.current !== submitProjectId ||
          scheduleScanBudgetRef.current.budgetKey !== activeBudgetKey
        ) {
          return;
        }
        settledOutcome = true;
        if (isProjectSchedulesUnsupportedError(err)) {
          setSchedulesUnsupported(true);
          setSchedulesError(null);
        } else {
          setSchedulesError({ code: extractScheduleApiErrorCode(err), raw: err });
        }
      } finally {
        if (gen === deepLinkReqGenRef.current) {
          resolvingSchedulePagesRef.current = false;
          if (deepLinkScheduleAbortRef.current === controller) {
            deepLinkScheduleAbortRef.current = null;
          }
          if (mountedRef.current) {
            setResolvingSchedulePages(false);
            if (
              scheduleScanBudgetRef.current.budgetKey === activeBudgetKey &&
              (settledOutcome ||
                scheduleScanBudgetRef.current.settled ||
                !canRequestNextDeepLinkPage(scheduleScanBudgetRef.current))
            ) {
              scheduleScanBudgetRef.current = settleDeepLinkScanBudget(
                scheduleScanBudgetRef.current,
              );
              setSettledScheduleBudgetKey(activeBudgetKey);
            }
          }
        }
      }
    })();

    return () => {
      deepLinkReqGenRef.current += 1;
      controller.abort();
      resolvingSchedulePagesRef.current = false;
      if (deepLinkScheduleAbortRef.current === controller) {
        deepLinkScheduleAbortRef.current = null;
      }
      if (mountedRef.current) {
        setResolvingSchedulePages(false);
      }
    };
  }, [
    cleanDeepLinkScheduleId,
    hasMoreSchedulesForScan,
    loadingMoreSchedules,
    projectId,
    scheduleDeepLinkBudgetKey,
    scopedLoadingSchedules,
    scopedSchedulesError,
    scopedSchedulesUnsupported,
    taskBlocksScheduleScan,
    userId,
  ]);

  const matchedScheduleForOccurrenceScan = useMemo(() => {
    if (
      scopeMismatch ||
      scopedSchedulesUnsupported ||
      !cleanDeepLinkScheduleId ||
      taskBlocksScheduleScan ||
      !exactScheduleLoaded
    ) {
      return null;
    }
    if (selectedTaskId && exactScheduleLoaded.taskId !== selectedTaskId) {
      return null;
    }
    return exactScheduleLoaded;
  }, [
    cleanDeepLinkScheduleId,
    exactScheduleLoaded,
    scopeMismatch,
    scopedSchedulesUnsupported,
    selectedTaskId,
    taskBlocksScheduleScan,
  ]);

  const matchedScheduleIdForScan = matchedScheduleForOccurrenceScan?.id || '';
  matchedScheduleIdForScanRef.current = matchedScheduleIdForScan;
  const matchedOccStateForScan = matchedScheduleIdForScan
    ? scopedOccurrencesByScheduleId[matchedScheduleIdForScan]
    : undefined;
  const matchedOccLoaded = Boolean(matchedOccStateForScan?.loaded);
  const matchedOccLoading = Boolean(matchedOccStateForScan?.loading);
  const matchedOccLoadingMore = Boolean(matchedOccStateForScan?.loadingMore);
  const matchedOccHasMore = Boolean(matchedOccStateForScan?.nextBeforeId);
  const matchedOccHasError = Boolean(matchedOccStateForScan?.error);

  const exactOccurrenceLoaded = Boolean(
    matchedScheduleIdForScan &&
      cleanDeepLinkOccurrenceId &&
      matchedOccStateForScan?.items.some(
        (occ) =>
          occ.id === cleanDeepLinkOccurrenceId &&
          occ.scheduleId === matchedScheduleIdForScan,
      ),
  );

  const occurrenceDeepLinkBudgetKey =
    matchedScheduleIdForScan && cleanDeepLinkOccurrenceId && !scopeMismatch
      ? `${deepLinkScopeKey}|${matchedScheduleIdForScan}|r:${occurrenceDeepLinkRetryGen}`
      : '';

  const pendingAutoExpandOccurrenceRefresh = Boolean(
    deepLinkScopeKey &&
      matchedScheduleIdForScan &&
      cleanDeepLinkOccurrenceId &&
      !scopeMismatch &&
      !exactOccurrenceLoaded &&
      autoExpandedScopeKeyRef.current !== deepLinkScopeKey,
  );

  const needsOccurrenceAutoScan = Boolean(
    occurrenceDeepLinkBudgetKey &&
      matchedOccLoaded &&
      !matchedOccLoading &&
      !matchedOccHasError &&
      !exactOccurrenceLoaded &&
      matchedOccHasMore &&
      settledOccurrenceBudgetKey !== occurrenceDeepLinkBudgetKey,
  );
  needsOccurrenceAutoScanRef.current = needsOccurrenceAutoScan;

  // Auto-expand ONLY the exact confirmed schedule ONCE per deep-link scope key, and load/refresh its occurrences.
  // Declared BEFORE the occurrence auto-scan effect so a fresh page-1 load starts first and suppresses any
  // redundant throwaway page-2 request in the same commit.
  useEffect(() => {
    if (!deepLinkScopeKey || !matchedScheduleIdForScan || scopeMismatch) return;
    if (autoExpandedScopeKeyRef.current === deepLinkScopeKey) return;
    autoExpandedScopeKeyRef.current = deepLinkScopeKey;
    setExpandedScheduleIds((prev) =>
      prev[matchedScheduleIdForScan] ? prev : { ...prev, [matchedScheduleIdForScan]: true },
    );
    const existing = occurrencesByScheduleIdRef.current[matchedScheduleIdForScan];
    const alreadyHasTargetOccurrence = Boolean(
      cleanDeepLinkOccurrenceId &&
        existing?.items.some(
          (occ) =>
            occ.id === cleanDeepLinkOccurrenceId &&
            occ.scheduleId === matchedScheduleIdForScan,
        ),
    );
    if (
      !existing ||
      (!existing.loaded && !existing.loading) ||
      (cleanDeepLinkOccurrenceId && !alreadyHasTargetOccurrence && !existing.loading)
    ) {
      void loadOccurrences(projectId, matchedScheduleIdForScan, {
        preservePagination: Boolean(existing?.loaded && !existing?.error),
      });
    }
  }, [
    cleanDeepLinkOccurrenceId,
    deepLinkScopeKey,
    loadOccurrences,
    matchedScheduleIdForScan,
    projectId,
    scopeMismatch,
  ]);

  // Bounded read-only pagination loop when the exact occurrence is not on page 1.
  useEffect(() => {
    if (
      !occurrenceDeepLinkBudgetKey ||
      !matchedScheduleIdForScan ||
      !cleanDeepLinkOccurrenceId ||
      !matchedOccLoaded ||
      matchedOccLoading ||
      matchedOccLoadingMore ||
      matchedOccHasError ||
      occurrencesLoadingRef.current.has(matchedScheduleIdForScan) ||
      loadingMoreOccurrencesRef.current.has(matchedScheduleIdForScan)
    ) {
      return;
    }

    occurrenceScanBudgetRef.current = syncDeepLinkScanBudget(
      occurrenceScanBudgetRef.current,
      occurrenceDeepLinkBudgetKey,
    );
    if (
      occurrenceScanBudgetRef.current.settled ||
      !canRequestNextDeepLinkPage(occurrenceScanBudgetRef.current)
    ) {
      occurrenceScanBudgetRef.current = settleDeepLinkScanBudget(occurrenceScanBudgetRef.current);
      setSettledOccurrenceBudgetKey(occurrenceDeepLinkBudgetKey);
      return;
    }

    const currentOcc = occurrencesByScheduleIdRef.current[matchedScheduleIdForScan];
    const alreadyLoaded = Boolean(
      currentOcc?.items.some(
        (occ) =>
          occ.id === cleanDeepLinkOccurrenceId &&
          occ.scheduleId === matchedScheduleIdForScan,
      ),
    );
    if (alreadyLoaded) {
      return;
    }
    const initialCursor = currentOcc?.nextBeforeId || '';
    if (!initialCursor) {
      occurrenceScanBudgetRef.current = settleDeepLinkScanBudget(occurrenceScanBudgetRef.current);
      setSettledOccurrenceBudgetKey(occurrenceDeepLinkBudgetKey);
      return;
    }

    activeOccurrenceScanScheduleIdRef.current = matchedScheduleIdForScan;
    deepLinkOccurrenceAbortRef.current?.abort();
    const controller = new AbortController();
    deepLinkOccurrenceAbortRef.current = controller;
    const gen = ++deepLinkOccReqGenRef.current;
    const startOccScopeGen = occurrencesScopeGenMapRef.current.get(matchedScheduleIdForScan) ?? 0;
    const submitUserId = userId;
    const submitProjectId = projectId;
    const targetScheduleId = matchedScheduleIdForScan;
    const activeBudgetKey = occurrenceDeepLinkBudgetKey;

    resolvingOccurrencePagesRef.current = true;
    setResolvingOccurrencePages(true);

    void (async () => {
      let cursor = initialCursor;
      let settledOutcome = false;
      try {
        while (cursor && canRequestNextDeepLinkPage(occurrenceScanBudgetRef.current)) {
          const liveOcc = occurrencesByScheduleIdRef.current[targetScheduleId];
          if (
            liveOcc?.items.some(
              (occ) =>
                occ.id === cleanDeepLinkOccurrenceId &&
                occ.scheduleId === targetScheduleId,
            )
          ) {
            break;
          }
          const requestedCursor = cursor;
          occurrenceScanBudgetRef.current = consumeDeepLinkScanPage(
            occurrenceScanBudgetRef.current,
          );
          const page = await listProjectScheduleOccurrences(
            submitProjectId,
            targetScheduleId,
            requestedCursor,
            controller.signal,
          );
          if (
            controller.signal.aborted ||
            !mountedRef.current ||
            gen !== deepLinkOccReqGenRef.current ||
            (occurrencesScopeGenMapRef.current.get(targetScheduleId) ?? 0) !== startOccScopeGen ||
            currentUserIdRef.current !== submitUserId ||
            currentProjectIdRef.current !== submitProjectId ||
            occurrenceScanBudgetRef.current.budgetKey !== activeBudgetKey
          ) {
            return;
          }
          setOccurrencesByScheduleId((prev) => {
            const existing = prev[targetScheduleId];
            if (!existing) return prev;
            const cursorMatches = existing.nextBeforeId === requestedCursor;
            return {
              ...prev,
              [targetScheduleId]: {
                ...existing,
                items: mergePageAfterCursor(existing.items, requestedCursor, page.occurrences),
                nextBeforeId: cursorMatches ? page.nextBeforeId : existing.nextBeforeId,
                loaded: true,
                error: null,
              },
            };
          });
          const found = page.occurrences.some(
            (occ) =>
              occ.id === cleanDeepLinkOccurrenceId &&
              occ.scheduleId === targetScheduleId,
          );
          if (found) {
            break;
          }
          if (
            !page.nextBeforeId ||
            page.nextBeforeId === requestedCursor ||
            !canRequestNextDeepLinkPage(occurrenceScanBudgetRef.current)
          ) {
            settledOutcome = true;
            break;
          }
          cursor = page.nextBeforeId;
        }
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== deepLinkOccReqGenRef.current ||
          (occurrencesScopeGenMapRef.current.get(targetScheduleId) ?? 0) !== startOccScopeGen ||
          currentUserIdRef.current !== submitUserId ||
          currentProjectIdRef.current !== submitProjectId ||
          occurrenceScanBudgetRef.current.budgetKey !== activeBudgetKey
        ) {
          return;
        }
        settledOutcome = true;
        setOccurrencesByScheduleId((prev) => {
          const existing = prev[targetScheduleId];
          if (!existing) return prev;
          return {
            ...prev,
            [targetScheduleId]: {
              ...existing,
              loadingMore: false,
              error: { code: extractScheduleApiErrorCode(err), raw: err },
            },
          };
        });
      } finally {
        if (gen === deepLinkOccReqGenRef.current) {
          if (activeOccurrenceScanScheduleIdRef.current === targetScheduleId) {
            activeOccurrenceScanScheduleIdRef.current = '';
          }
          resolvingOccurrencePagesRef.current = false;
          if (deepLinkOccurrenceAbortRef.current === controller) {
            deepLinkOccurrenceAbortRef.current = null;
          }
          if (mountedRef.current) {
            setResolvingOccurrencePages(false);
            if (
              occurrenceScanBudgetRef.current.budgetKey === activeBudgetKey &&
              (settledOutcome ||
                occurrenceScanBudgetRef.current.settled ||
                !canRequestNextDeepLinkPage(occurrenceScanBudgetRef.current))
            ) {
              occurrenceScanBudgetRef.current = settleDeepLinkScanBudget(
                occurrenceScanBudgetRef.current,
              );
              setSettledOccurrenceBudgetKey(activeBudgetKey);
            }
          }
        }
      }
    })();

    return () => {
      deepLinkOccReqGenRef.current += 1;
      controller.abort();
      if (activeOccurrenceScanScheduleIdRef.current === targetScheduleId) {
        activeOccurrenceScanScheduleIdRef.current = '';
      }
      resolvingOccurrencePagesRef.current = false;
      if (deepLinkOccurrenceAbortRef.current === controller) {
        deepLinkOccurrenceAbortRef.current = null;
      }
      if (mountedRef.current) {
        setResolvingOccurrencePages(false);
      }
    };
  }, [
    cleanDeepLinkOccurrenceId,
    matchedOccHasError,
    matchedOccHasMore,
    matchedOccLoaded,
    matchedOccLoading,
    matchedOccLoadingMore,
    matchedScheduleIdForScan,
    occurrenceDeepLinkBudgetKey,
    projectId,
    userId,
  ]);

  const deepLinkOccurrencesSnapshot = useMemo(() => {
    const out: Record<string, ScheduleDeepLinkOccurrencesSnapshot> = {};
    for (const [scheduleId, entry] of Object.entries(scopedOccurrencesByScheduleId)) {
      if (!entry) continue;
      out[scheduleId] = {
        items: entry.items,
        nextBeforeId: entry.nextBeforeId,
        loading: entry.loading,
        loadingMore: entry.loadingMore,
        loaded: entry.loaded,
        error: Boolean(entry.error),
      };
    }
    return out;
  }, [scopedOccurrencesByScheduleId]);

  const deepLinkResolution = useMemo(
    () =>
      resolveScheduleDeepLinkState({
        projectId,
        taskId: selectedTaskId,
        scheduleId: cleanDeepLinkScheduleId,
        occurrenceId: cleanDeepLinkOccurrenceId,
        taskResolutionState: effectiveTaskResolutionState,
        schedules: scopedSchedules,
        schedulesLoading: scopedLoadingSchedules,
        schedulesResolvingPages: resolvingSchedulePages || needsScheduleAutoScan,
        schedulesHasMore: Boolean(scopedNextSchedulesBeforeId),
        schedulesUnsupported: scopedSchedulesUnsupported,
        schedulesError: Boolean(scopedSchedulesError),
        occurrencesByScheduleId: deepLinkOccurrencesSnapshot,
        occurrencesResolvingPages:
          resolvingOccurrencePages ||
          needsOccurrenceAutoScan ||
          pendingAutoExpandOccurrenceRefresh,
      }),
    [
      cleanDeepLinkOccurrenceId,
      cleanDeepLinkScheduleId,
      deepLinkOccurrencesSnapshot,
      effectiveTaskResolutionState,
      needsOccurrenceAutoScan,
      needsScheduleAutoScan,
      pendingAutoExpandOccurrenceRefresh,
      projectId,
      resolvingOccurrencePages,
      resolvingSchedulePages,
      scopedLoadingSchedules,
      scopedNextSchedulesBeforeId,
      scopedSchedules,
      scopedSchedulesError,
      scopedSchedulesUnsupported,
      selectedTaskId,
    ],
  );

  // Smoothly scroll the resolved occurrence, schedule, or status banner into view once per scope key.
  useEffect(() => {
    if (
      !deepLinkScopeKey ||
      !deepLinkResolution.active ||
      deepLinkResolution.status === 'idle' ||
      deepLinkResolution.status === 'resolving'
    ) {
      return;
    }

    const scrollPhase = deepLinkResolution.shouldHighlightOccurrence
      ? 'occ'
      : deepLinkResolution.status === 'occurrence_not_found' ||
          deepLinkResolution.status === 'occurrence_not_loaded' ||
          deepLinkResolution.status === 'occurrence_error'
        ? 'occ-missing'
        : deepLinkResolution.shouldHighlightSchedule
          ? 'sched'
          : 'banner';
    const scrollKey = `${deepLinkScopeKey}|${scrollPhase}`;
    if (autoScrolledScopeKeyRef.current === scrollKey) return;

    const targetEl =
      scrollPhase === 'occ'
        ? highlightedOccurrenceRef.current
        : scrollPhase === 'occ-missing'
          ? missingOccurrenceBannerRef.current || focusedScheduleRef.current
          : scrollPhase === 'sched'
            ? focusedScheduleRef.current
            : deepLinkBannerRef.current;

    if (!targetEl) return;
    autoScrolledScopeKeyRef.current = scrollKey;
    if (typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [
    deepLinkResolution.active,
    deepLinkResolution.shouldHighlightOccurrence,
    deepLinkResolution.shouldHighlightSchedule,
    deepLinkResolution.status,
    deepLinkScopeKey,
    scopedExpandedScheduleIds,
  ]);

  // Create form derived values
  const selectedCreateTask = createTaskId ? tasksById.get(createTaskId) ?? null : null;
  const selectedCreateReq =
    selectedCreateTask?.requirementId
      ? requirementsById.get(selectedCreateTask.requirementId) ?? null
      : null;
  const currentCreateTaskVersion = selectedCreateTask
    ? taskCurrentRequirementVersion(selectedCreateTask)
    : createAuthorizedVersion;
  const createVersionDrifted = Boolean(
    selectedCreateTask && currentCreateTaskVersion !== createAuthorizedVersion,
  );
  const computedCreateIntervalSeconds = friendlyIntervalToSeconds(
    createIntervalValue,
    createIntervalUnit,
  );
  const createIntervalSummary = Number.isFinite(computedCreateIntervalSeconds)
    ? formatScheduleInterval(computedCreateIntervalSeconds, language)
    : '';
  const createPromptBytes = utf8ByteLength(createPrompt.trim());
  const currentCreateDraftFingerprint = scheduleCreateInputFingerprint({
    taskId: createTaskId.trim(),
    requirementVersion: createAuthorizedVersion,
    prompt: createPrompt,
    maxTurns: parseMaxTurnsInput(createMaxTurnsInput),
    intervalSeconds: computedCreateIntervalSeconds,
    enabled: createEnabled,
  });
  const pendingCreateDraftChanged = Boolean(
    pendingCreate?.uncertain && pendingCreate.fingerprint !== currentCreateDraftFingerprint,
  );

  const renderUncertainCreateBanner = () => {
    if (!pendingCreate?.uncertain || archived || scopedSchedulesUnsupported || scopeMismatch) {
      return null;
    }
    return (
      <div
        role="status"
        data-testid="work-schedule-create-uncertain-banner"
        className="work-alert-amber rounded-lg p-3 space-y-2.5 text-xs"
      >
        <div className="flex items-start gap-2 min-w-0">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-semibold">{st.createUncertainTitle}</div>
            <p className="leading-relaxed opacity-90">{st.createUncertainDescription}</p>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span>{st.requestIdLabel}:</span>
              <code
                data-testid="work-schedule-create-pending-request-id"
                className="work-error-code-pill"
              >
                {pendingCreate.requestId}
              </code>
              <span className="work-badge work-badge-version py-0">
                v{pendingCreate.payload.requirementVersion}
              </span>
            </div>
            {pendingCreateDraftChanged && (
              <p className="text-[11px] font-medium leading-relaxed">
                {language === 'zh'
                  ? '你已修改下方草稿：重试将重放原始捕获请求，提交表单则会生成新的请求键。'
                  : 'Draft modified: retrying above replays the original captured request, while submitting the form sends your updated settings with a fresh request key.'}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="gap-1.5"
            onClick={() => {
              void handleRetrySameCreate();
            }}
            disabled={creatingSchedule}
            data-testid="work-schedule-create-retry-same-btn"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', creatingSchedule && 'animate-spin')} />
            <span>
              {language === 'zh' ? st.createRetrySameRequestButton : 'Retry same create request'}
            </span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDismissPendingCreate}
            disabled={creatingSchedule}
            data-testid="work-schedule-create-dismiss-pending-btn"
          >
            <span>{st.createDiscardPendingButton}</span>
          </Button>
        </div>
      </div>
    );
  };

  return (
    <section
      ref={sectionRef}
      className="work-section-card overflow-hidden"
      data-testid="work-schedules-section"
    >
      {/* Section Header */}
      <div className="px-4 py-3 border-b border-border space-y-2.5 bg-muted/25">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarClock className="h-4 w-4 text-muted-foreground shrink-0" />
            <h2 className="text-sm font-semibold">{st.sectionTitle}</h2>
            {!scopedSchedulesUnsupported && (
              <span className="work-badge work-badge-version py-0">{scopedSchedules.length}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="work-icon-btn h-8 w-8 text-muted-foreground"
              onClick={handleRefreshSchedules}
              disabled={scopedLoadingSchedules}
              aria-label={st.refresh}
              title={st.refresh}
              data-testid="work-schedules-refresh-btn"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', scopedLoadingSchedules && 'animate-spin')} />
            </Button>

            {!archived && !scopedSchedulesUnsupported && (
              <Button
                type="button"
                variant={createOpen ? 'secondary' : 'primary'}
                size="sm"
                className="gap-1.5"
                onClick={handleToggleCreateForm}
                disabled={tasks.length === 0 && !createOpen}
                title={tasks.length === 0 ? st.noTasksForScheduleHint : undefined}
                data-testid="work-schedule-create-toggle"
              >
                {createOpen ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                <span>{createOpen ? st.cancelButton : st.newScheduleButton}</span>
              </Button>
            )}
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">{st.sectionSubtitle}</p>

        {/* Filter Pills (matching Tasks section style) */}
        {!scopedSchedulesUnsupported && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {
                  id: 'all' as const,
                  label: wt.taskFilterAll,
                  count: scheduleCounts.all,
                },
                {
                  id: 'enabled' as const,
                  label: st.statusEnabled,
                  count: scheduleCounts.enabled,
                },
                {
                  id: 'paused' as const,
                  label: st.statusPaused,
                  count: scheduleCounts.paused,
                },
              ] as const
            ).map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(pill.id)}
                  data-testid={`work-schedule-filter-${pill.id}`}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60',
                  )}
                >
                  <span>{pill.label}</span>
                  <span className="work-tabular text-[11px] opacity-80">{pill.count}</span>
                </button>
              );
            })}

            {selectedRequirementId && (
              <button
                type="button"
                aria-pressed={onlySelectedRequirement}
                onClick={() => setOnlySelectedRequirement((prev) => !prev)}
                data-testid="work-schedule-filter-selected-req"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  onlySelectedRequirement
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60',
                )}
              >
                <span>{wt.taskFilterSelectedRequirement}</span>
              </button>
            )}

            {selectedTaskId && (
              <button
                type="button"
                aria-pressed={onlySelectedTask}
                onClick={() => setOnlySelectedTask((prev) => !prev)}
                data-testid="work-schedule-filter-selected-task"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  onlySelectedTask
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60',
                )}
              >
                <span>{language === 'zh' ? '当前任务' : 'Selected task'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Top-Level Schedule Deep-Link Status Banner */}
      <ScheduleDeepLinkBanner
        resolution={deepLinkResolution}
        st={st}
        wt={wt}
        bannerRef={deepLinkBannerRef}
        hasMoreTasks={hasMoreTasks}
        loadingMoreTasks={loadingMoreTasks}
        onLoadMoreTasks={onLoadMoreTasks}
        hasMoreSchedules={Boolean(scopedNextSchedulesBeforeId)}
        loadingMoreSchedules={
          loadingMoreSchedules ||
          scopedLoadingSchedules ||
          resolvingSchedulePages ||
          needsScheduleAutoScan
        }
        onLoadMoreSchedules={() => {
          void handleLoadMoreSchedules();
        }}
        retryingSchedules={
          effectiveTaskResolutionState === 'loading' || scopedLoadingSchedules
        }
        onRetrySchedules={() => {
          let retried = false;
          if (effectiveTaskResolutionState === 'error' && onRetryTaskResolution) {
            onRetryTaskResolution();
            retried = true;
          }
          if (scopedSchedulesError || !retried) {
            handleRetryScheduleDeepLink();
          }
        }}
        onDismiss={onDismissDeepLink}
      />

      {/* Older-Hub Feature-Unavailable State */}
      {scopedSchedulesUnsupported ? (
        <div className="p-4">
          <div
            role="status"
            data-testid="work-schedules-unavailable"
            className="work-alert-muted rounded-lg px-3.5 py-3 flex items-start gap-2.5 text-xs"
          >
            <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 space-y-1">
              <div className="font-semibold text-foreground">{st.unsupportedTitle}</div>
              <p className="leading-relaxed">{st.unsupportedDescription}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border">
          {/* Archived Read-Only Notice */}
          {archived && (
            <div className="px-4 py-3 bg-muted/15">
              <div
                role="status"
                data-testid="work-schedules-archived-notice"
                className="work-alert-muted rounded-lg px-3 py-2.5 flex items-start gap-2 text-xs"
              >
                <Archive className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium text-foreground">{st.archivedReadOnlyTitle}</div>
                  <p className="leading-relaxed">{st.archivedReadOnlyDescription}</p>
                </div>
              </div>
            </div>
          )}

          {/* Global Workspace Dispatch Paused Notice (read-only mirror of Assistant policy) */}
          {workspaceDispatchPolicy?.paused === true && (
            <div className="px-4 py-3 bg-muted/15">
              <div
                role="status"
                data-testid="work-schedules-dispatch-paused-notice"
                data-policy-revision={String(workspaceDispatchPolicy.revision)}
                className="work-alert-amber rounded-lg px-3 py-2.5 flex flex-wrap items-start justify-between gap-2.5 text-xs"
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{st.workspaceDispatchPausedTitle}</span>
                      <span
                        data-testid="work-schedules-dispatch-policy-rev"
                        className="work-badge work-badge-version py-0"
                      >
                        {st.workspaceDispatchPolicyRevPrefix} {workspaceDispatchPolicy.revision}
                      </span>
                    </div>
                    <p className="leading-relaxed opacity-95 break-words">
                      {st.workspaceDispatchPausedDescription}
                    </p>
                  </div>
                </div>
                <a
                  href="/workspace"
                  onClick={(event) => handleSpaLinkClick(event, '/workspace')}
                  data-testid="work-schedules-dispatch-manage-link"
                  className="work-action-link inline-flex items-center gap-1.5 rounded-md border border-border bg-background/90 px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span>{st.workspaceDispatchManageInAssistant}</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-75" />
                </a>
              </div>
            </div>
          )}

          {/* Create result feedback notice */}
          {createResult && (
            <div className="px-4 py-3">
              <div
                role="status"
                data-testid="work-schedule-create-result"
                data-replayed={createResult.replayed ? 'true' : 'false'}
                className="work-alert-green rounded-lg px-3 py-2.5 flex items-start justify-between gap-2 text-xs"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words leading-relaxed">
                    {createResult.replayed
                      ? st.createReplayedNotice
                      : language === 'zh'
                        ? '定时计划已创建。'
                        : 'Schedule created.'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateResult(null)}
                  aria-label={wt.deepLinkDismiss}
                  className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-75 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Uncertain create banner when form is collapsed */}
          {!createOpen && pendingCreate?.uncertain && !archived && (
            <div className="px-4 py-3">{renderUncertainCreateBanner()}</div>
          )}

          {/* Create Schedule Composer */}
          {createOpen && !archived && (
            <div className="p-4 bg-muted/15">
              <form
                onSubmit={(event) => {
                  void handleSubmitCreateSchedule(event);
                }}
                data-testid="work-schedule-create-form"
                className="rounded-lg border border-border bg-background p-3.5 space-y-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                    {st.createFormTitle}
                  </h3>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="gap-1 text-muted-foreground"
                    onClick={() => setCreateOpen(false)}
                    disabled={creatingSchedule}
                    data-testid="work-schedule-create-cancel"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>{st.cancelButton}</span>
                  </Button>
                </div>

                {renderUncertainCreateBanner()}

                {/* Task Selector */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="work-schedule-create-task-select"
                      className="text-xs font-medium text-foreground"
                    >
                      {st.createTaskFieldLabel}
                    </label>
                    {hasMoreTasks && (
                      <button
                        type="button"
                        onClick={onLoadMoreTasks}
                        disabled={loadingMoreTasks || creatingSchedule}
                        data-testid="work-schedule-create-load-more-tasks-btn"
                        className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent disabled:opacity-50"
                      >
                        {loadingMoreTasks && <RefreshCw className="h-3 w-3 animate-spin" />}
                        <span>{loadingMoreTasks ? wt.loadingTasks : wt.loadMoreTasks}</span>
                      </button>
                    )}
                  </div>

                  <select
                    id="work-schedule-create-task-select"
                    value={createTaskId}
                    onChange={(event) => handleSelectCreateTask(event.target.value)}
                    disabled={creatingSchedule || tasks.length === 0}
                    data-testid="work-schedule-create-task"
                    className="w-full h-9 rounded-md border border-border bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                  >
                    {tasks.length === 0 && <option value="">{st.createTaskPlaceholder}</option>}
                    {createTaskId && !tasksById.has(createTaskId) && (
                      <option value={createTaskId}>{createTaskId}</option>
                    )}
                    {tasks.map((task) => {
                      const req = task.requirementId
                        ? requirementsById.get(task.requirementId) ?? null
                        : null;
                      const ver = taskCurrentRequirementVersion(task);
                      const suffix = task.requirementId
                        ? `${req ? req.title : task.requirementId} (${wt.versionPrefix}${ver})`
                        : st.standaloneVersionLabel;
                      return (
                        <option key={task.id} value={task.id}>
                          {`${task.title} — ${suffix}`}
                        </option>
                      );
                    })}
                  </select>
                </div>

                {/* Explicit Requirement Version Readout + Conflict Adopt Action */}
                <div
                  data-testid="work-schedule-create-req-version"
                  data-version={createAuthorizedVersion}
                  className="rounded-md border border-border bg-muted/35 px-3 py-2 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted-foreground">{st.createVersionReadoutLabel}</span>
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      {selectedCreateTask?.requirementId ? (
                        <>
                          <span className="truncate max-w-[220px] font-medium text-foreground">
                            {selectedCreateReq
                              ? selectedCreateReq.title
                              : selectedCreateTask.requirementId}
                          </span>
                          <span className="work-badge work-badge-version">
                            {wt.versionPrefix}
                            {createAuthorizedVersion}
                          </span>
                        </>
                      ) : (
                        <span className="work-badge work-badge-standalone">
                          {st.standaloneVersionLabel}
                        </span>
                      )}
                    </div>
                  </div>

                  {(createVersionDrifted || createVersionConflict) && selectedCreateTask && (
                    <div
                      role="alert"
                      className="work-alert-amber rounded-md p-2.5 space-y-2 text-xs"
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold">
                            {language === 'zh'
                              ? `任务需求版本已更新至 v${currentCreateTaskVersion}`
                              : `Task requirement version updated to v${currentCreateTaskVersion}`}
                          </div>
                          <p className="text-[11px] leading-relaxed opacity-90">
                            {language === 'zh'
                              ? `当前草稿仍锁定 v${createAuthorizedVersion}，不会自动采纳新版本。确认无误后可显式采纳 v${currentCreateTaskVersion}。`
                              : `Your draft stays pinned to v${createAuthorizedVersion} and will not implicitly adopt the new version. Explicitly adopt v${currentCreateTaskVersion} below if you intend to authorize it.`}
                          </p>
                        </div>
                      </div>
                      {createVersionDrifted && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={handleAdoptCreateVersion}
                          disabled={creatingSchedule}
                          data-testid="work-schedule-create-adopt-version-btn"
                        >
                          <span>
                            {language === 'zh'
                              ? `采纳 v${currentCreateTaskVersion}`
                              : `Adopt v${currentCreateTaskVersion}`}
                          </span>
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {/* Interval & Max Turns */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <label
                      htmlFor="work-schedule-create-interval-val"
                      className="text-xs font-medium text-foreground block"
                    >
                      {st.createIntervalLabel}
                    </label>
                    <div className="flex items-center gap-2 min-w-0">
                      <Input
                        id="work-schedule-create-interval-val"
                        type="number"
                        min={1}
                        step={1}
                        value={createIntervalValue}
                        onChange={(event) => {
                          setCreateIntervalValue(event.target.value);
                          setCreateError(null);
                        }}
                        disabled={creatingSchedule}
                        data-testid="work-schedule-create-interval-value"
                        className="h-9 min-w-0 flex-1 border-border bg-card text-xs work-tabular"
                      />
                      <select
                        aria-label={st.createIntervalUnitLabel}
                        value={createIntervalUnit}
                        onChange={(event) => {
                          setCreateIntervalUnit(event.target.value as ScheduleIntervalUnit);
                          setCreateError(null);
                        }}
                        disabled={creatingSchedule}
                        data-testid="work-schedule-create-interval-unit"
                        className="h-9 shrink-0 rounded-md border border-border bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                      >
                        <option value="minutes">{st.intervalUnits.minutes}</option>
                        <option value="hours">{st.intervalUnits.hours}</option>
                        <option value="seconds">{st.intervalUnits.seconds}</option>
                      </select>
                    </div>

                    {/* Quick Preset Pills */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {INTERVAL_PRESETS.map((preset) => {
                        const active = computedCreateIntervalSeconds === preset.seconds;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-active={active ? 'true' : 'false'}
                            onClick={() => {
                              setCreateIntervalValue(String(preset.value));
                              setCreateIntervalUnit(preset.unit);
                              setCreateError(null);
                            }}
                            disabled={creatingSchedule}
                            data-testid={`work-schedule-create-preset-${preset.id}`}
                            className="work-schedule-preset-btn"
                          >
                            {language === 'zh' ? preset.labelZh : preset.labelEn}
                          </button>
                        );
                      })}
                    </div>

                    <div
                      data-testid="work-schedule-create-interval-summary"
                      className="text-[11px] text-muted-foreground space-y-0.5"
                    >
                      {createIntervalSummary && (
                        <div className="font-medium text-foreground work-tabular">
                          {createIntervalSummary}
                        </div>
                      )}
                      <p className="leading-relaxed">{st.createIntervalHint}</p>
                    </div>
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <label
                      htmlFor="work-schedule-create-max-turns-input"
                      className="text-xs font-medium text-foreground block"
                    >
                      {st.createMaxTurnsLabel}
                    </label>
                    <Input
                      id="work-schedule-create-max-turns-input"
                      type="number"
                      min={PROJECT_SCHEDULE_MAX_TURNS_MIN}
                      max={PROJECT_SCHEDULE_MAX_TURNS_MAX}
                      step={1}
                      value={createMaxTurnsInput}
                      onChange={(event) => {
                        setCreateMaxTurnsInput(event.target.value);
                        setCreateError(null);
                      }}
                      disabled={creatingSchedule}
                      data-testid="work-schedule-create-max-turns"
                      className="h-9 border-border bg-card text-xs work-tabular"
                    />
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {st.createMaxTurnsHint}
                    </p>
                  </div>
                </div>

                {/* Optional Instruction */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="work-schedule-create-prompt-input"
                      className="text-xs font-medium text-foreground"
                    >
                      {st.createPromptLabel}
                    </label>
                    <span
                      className={cn(
                        'work-tabular text-[11px]',
                        createPromptBytes > PROJECT_SCHEDULE_PROMPT_MAX_BYTES
                          ? 'text-destructive font-medium'
                          : 'text-muted-foreground',
                      )}
                    >
                      {createPromptBytes} / {PROJECT_SCHEDULE_PROMPT_MAX_BYTES} {wt.bytesUnit}
                    </span>
                  </div>
                  <textarea
                    id="work-schedule-create-prompt-input"
                    rows={3}
                    value={createPrompt}
                    onChange={(event) => {
                      setCreatePrompt(event.target.value);
                      setCreateError(null);
                    }}
                    placeholder={st.createPromptPlaceholder}
                    disabled={creatingSchedule}
                    data-testid="work-schedule-create-prompt"
                    className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
                  />
                  <p className="text-[11px] text-muted-foreground">{st.createPromptHint}</p>
                </div>

                {/* Explicit Enable Checkbox (default false) */}
                <label className="work-checkbox-row flex items-start gap-2.5 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createEnabled}
                    onChange={(event) => {
                      setCreateEnabled(event.target.checked);
                      setCreateError(null);
                    }}
                    disabled={creatingSchedule}
                    data-testid="work-schedule-create-enabled"
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-primary"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium text-foreground">
                      {st.createEnableImmediatelyLabel}
                    </div>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {st.createEnableImmediatelyHint}
                    </p>
                  </div>
                </label>

                {createError && (
                  <ScheduleErrorAlert
                    error={createError}
                    st={st}
                    testId="work-schedule-create-error"
                  />
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setCreateOpen(false)}
                    disabled={creatingSchedule}
                  >
                    <span>{st.cancelButton}</span>
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    className="gap-1.5"
                    disabled={creatingSchedule || !createTaskId}
                    data-testid="work-schedule-create-submit"
                  >
                    {creatingSchedule ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {creatingSchedule ? st.creatingSubmitButton : st.createSubmitButton}
                    </span>
                  </Button>
                </div>
              </form>
            </div>
          )}

          {/* Schedules Load Error */}
          {scopedSchedulesError && (
            <div className="p-4">
              <ScheduleErrorAlert
                error={scopedSchedulesError}
                st={st}
                testId="work-schedules-error"
                onRetry={handleRetryScheduleDeepLink}
                retryDisabled={scopedLoadingSchedules}
              />
            </div>
          )}

          {/* Schedules List */}
          <div className="divide-y divide-border" data-testid="work-schedules-list">
            {scopedLoadingSchedules && scopedSchedules.length === 0 ? (
              <div className="px-4 py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>{st.loading}</span>
              </div>
            ) : scopedSchedules.length === 0 ? (
              <div className="px-4 py-8 text-center space-y-1.5">
                <div className="text-sm font-medium text-foreground">{st.emptySchedulesTitle}</div>
                <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                  {tasks.length === 0 && !archived
                    ? st.noTasksForScheduleHint
                    : st.emptySchedulesDescription}
                </p>
              </div>
            ) : filteredSchedules.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                {language === 'zh'
                  ? '当前筛选条件下无已加载的定时计划。'
                  : 'No loaded schedules match the current filter.'}
              </div>
            ) : (
              filteredSchedules.map((schedule) => {
                const linkedTask = tasksById.get(schedule.taskId) ?? null;
                const linkedReq =
                  linkedTask?.requirementId
                    ? requirementsById.get(linkedTask.requirementId) ?? null
                    : null;
                const drifted = isScheduleRequirementDrifted(schedule, linkedTask);
                const taskVersion = linkedTask
                  ? taskCurrentRequirementVersion(linkedTask)
                  : schedule.requirementVersion;
                const editor = editorsByScheduleId[schedule.id] ?? null;
                const isToggling = Boolean(togglingScheduleIds[schedule.id]);
                const isRunningNow = Boolean(runningNowScheduleIds[schedule.id]);
                const pendingRunNow = pendingRunNowByScheduleId[schedule.id] ?? null;
                const runNowResult = runNowResultByScheduleId[schedule.id] ?? null;
                const cardError = scheduleErrorById[schedule.id] ?? null;
                const occExpanded = Boolean(scopedExpandedScheduleIds[schedule.id]);
                const occState = scopedOccurrencesByScheduleId[schedule.id] ?? null;
                const nextRunFormatted =
                  schedule.enabled && schedule.nextAt && schedule.nextAt > 0
                    ? formatScheduleTimestamp(schedule.nextAt, language)
                    : '';
                const createdFormatted = formatScheduleTimestamp(schedule.createdAt, language);
                const intervalFormatted =
                  formatScheduleInterval(schedule.intervalSeconds, language) ||
                  `${schedule.intervalSeconds}s`;

                const showAdoptInEditor = Boolean(
                  editor &&
                    (editor.draft.targetRequirementVersion !==
                      editor.baseSchedule.requirementVersion ||
                      editor.draft.targetRequirementVersion !==
                        editor.latestServerSchedule.requirementVersion) &&
                    (isScheduleRequirementDrifted(editor.baseSchedule, linkedTask) ||
                      isScheduleRequirementDrifted(editor.latestServerSchedule, linkedTask) ||
                      editor.error?.code === 'REVISION_CONFLICT'),
                );
                const editComputedSeconds = editor
                  ? friendlyIntervalToSeconds(
                      editor.draft.intervalValue,
                      editor.draft.intervalUnit,
                    )
                  : Number.NaN;
                const editIntervalSummary = Number.isFinite(editComputedSeconds)
                  ? formatScheduleInterval(editComputedSeconds, language)
                  : '';
                const editPromptBytes = editor ? utf8ByteLength(editor.draft.prompt.trim()) : 0;
                const isFocusedSchedule = Boolean(
                  deepLinkResolution.shouldHighlightSchedule &&
                    deepLinkResolution.matchedSchedule?.id === schedule.id,
                );
                const isAutoScanningScheduleOccurrences = Boolean(
                  matchedScheduleIdForScan === schedule.id &&
                    (resolvingOccurrencePages || needsOccurrenceAutoScan),
                );

                return (
                  <article
                    key={schedule.id}
                    ref={isFocusedSchedule ? focusedScheduleRef : undefined}
                    tabIndex={isFocusedSchedule ? -1 : undefined}
                    data-testid={`work-schedule-item-${schedule.id}`}
                    data-schedule-id={schedule.id}
                    data-focused-schedule={isFocusedSchedule ? 'true' : undefined}
                    className={cn(
                      'work-schedule-card px-4 py-3.5 space-y-2.5 transition-colors',
                      isFocusedSchedule && 'work-schedule-focused',
                    )}
                  >
                    {isFocusedSchedule && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border/70"
                        data-testid="work-focused-schedule-bar"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span
                            className="work-badge work-badge-delivery"
                            data-testid="work-focused-schedule-badge"
                          >
                            <Link2 className="h-3 w-3 shrink-0" />
                            <span>{st.deepLinkFocusedScheduleBadge}</span>
                          </span>
                          <span className="work-code-wrap text-[11px] text-muted-foreground">
                            {schedule.id}
                          </span>
                        </div>
                        {onDismissDeepLink && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 gap-1 text-[11px] text-muted-foreground hover:text-foreground shrink-0"
                            onClick={onDismissDeepLink}
                            data-testid="work-focused-schedule-dismiss"
                          >
                            <X className="h-3 w-3 shrink-0" />
                            <span>{st.deepLinkDismiss}</span>
                          </Button>
                        )}
                      </div>
                    )}

                    {/* Card Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectTask(schedule.taskId)}
                          className="inline-flex max-w-full items-center gap-1.5 text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
                          title={schedule.taskId}
                        >
                          <span className={cn('break-words', !linkedTask && 'work-mono text-xs')}>
                            {linkedTask ? linkedTask.title : schedule.taskId}
                          </span>
                        </button>

                        {linkedTask?.requirementId && (
                          <button
                            type="button"
                            onClick={() => onSelectRequirement(linkedTask.requirementId!)}
                            className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] text-foreground hover:bg-accent transition-colors"
                          >
                            <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                            <span className="truncate max-w-[180px]">
                              {linkedReq ? linkedReq.title : linkedTask.requirementId}
                            </span>
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <span
                          data-testid={`work-schedule-auth-version-${schedule.id}`}
                          className={cn(
                            'work-badge',
                            drifted ? 'work-badge-stale-version work-mono' : 'work-badge-version',
                          )}
                          title={st.authorizedVersionLabel}
                        >
                          {wt.versionPrefix}
                          {schedule.requirementVersion}
                        </span>

                        <span
                          data-testid={`work-schedule-status-${schedule.id}`}
                          data-schedule-enabled={schedule.enabled ? 'true' : 'false'}
                          className={cn(
                            'work-badge',
                            schedule.enabled ? 'work-badge-online' : 'work-badge-archived',
                          )}
                        >
                          {schedule.enabled ? st.statusEnabled : st.statusPaused}
                        </span>

                        <span
                          data-testid={`work-schedule-revision-${schedule.id}`}
                          className="work-badge work-badge-version"
                          title={st.revisionLabel}
                        >
                          rev {schedule.revision}
                        </span>
                      </div>
                    </div>

                    {/* Requirement Version Drift Banner */}
                    {drifted && (
                      <div
                        role="status"
                        data-testid={`work-schedule-drift-${schedule.id}`}
                        className="work-alert-amber rounded-md px-3 py-2 flex items-start gap-2 text-xs"
                      >
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                            <span>{st.driftBannerTitle}</span>
                            <span className="work-badge work-badge-stale-version work-mono py-0">
                              {st.driftBadge}: v{schedule.requirementVersion} → v{taskVersion}
                            </span>
                          </div>
                          <p className="text-[11px] leading-relaxed opacity-90">
                            {st.driftBannerDescription}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Metadata Row */}
                    <div className="work-schedule-meta-grid text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1 work-tabular text-foreground">
                        <Repeat className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <span>{intervalFormatted}</span>
                      </span>

                      <span className="work-tabular">
                        {st.maxTurnsLabel}:{' '}
                        <strong className="font-medium text-foreground">{schedule.maxTurns}</strong>
                      </span>

                      {nextRunFormatted ? (
                        <span
                          data-testid={`work-schedule-next-at-${schedule.id}`}
                          className="inline-flex items-center gap-1 work-tabular"
                        >
                          <Clock className="h-3 w-3 shrink-0" />
                          <span>
                            {st.nextRunAtLabel}: {nextRunFormatted}
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <Pause className="h-3 w-3 shrink-0" />
                          <span>{st.nextRunPaused}</span>
                        </span>
                      )}

                      {createdFormatted && (
                        <span className="work-tabular text-[11px] opacity-85">
                          {st.createdAtLabel}: {createdFormatted}
                        </span>
                      )}
                    </div>

                    {/* Instruction Preview */}
                    <div className="text-xs">
                      {schedule.prompt.trim() ? (
                        <div className="rounded-md border border-border bg-muted/30 px-2.5 py-1.5 space-y-0.5">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                            {st.promptLabel}
                          </div>
                          <p className="work-spec-body text-xs text-foreground">
                            {schedule.prompt}
                          </p>
                        </div>
                      ) : (
                        <span className="work-badge work-badge-standalone">
                          {st.promptDefaultBadge}
                        </span>
                      )}
                    </div>

                    {/* Action Bar */}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {!archived && (
                        <>
                          <Button
                            type="button"
                            variant={schedule.enabled ? 'secondary' : 'primary'}
                            size="sm"
                            className="gap-1.5"
                            onClick={() => {
                              void handleToggleScheduleEnabled(schedule);
                            }}
                            disabled={isToggling}
                            data-testid={`work-schedule-toggle-enabled-${schedule.id}`}
                          >
                            {isToggling ? (
                              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            ) : schedule.enabled ? (
                              <Pause className="h-3.5 w-3.5" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {isToggling
                                ? schedule.enabled
                                  ? st.pausingScheduleButton
                                  : st.enablingScheduleButton
                                : schedule.enabled
                                  ? st.pauseScheduleButton
                                  : st.enableScheduleButton}
                            </span>
                          </Button>

                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="gap-1.5"
                            onClick={() => {
                              void handleRunScheduleNow(schedule);
                            }}
                            disabled={!schedule.enabled || archived || isRunningNow}
                            title={!schedule.enabled ? st.runNowDisabledPausedHint : undefined}
                            data-testid={`work-schedule-run-now-${schedule.id}`}
                          >
                            {isRunningNow ? (
                              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            <span>{isRunningNow ? st.runningNowButton : st.runNowButton}</span>
                          </Button>

                          <Button
                            type="button"
                            variant={editor ? 'secondary' : 'ghost'}
                            size="sm"
                            className="gap-1.5 border border-border"
                            onClick={() => handleToggleEditSchedule(schedule)}
                            data-testid={`work-schedule-edit-btn-${schedule.id}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>
                              {editor
                                ? language === 'zh'
                                  ? '收起编辑'
                                  : 'Close editor'
                                : language === 'zh'
                                  ? '编辑计划'
                                  : 'Edit schedule'}
                            </span>
                          </Button>
                        </>
                      )}

                      <Button
                        type="button"
                        variant={occExpanded ? 'secondary' : 'ghost'}
                        size="sm"
                        className="gap-1.5 border border-border"
                        onClick={() => handleToggleOccurrences(schedule.id)}
                        aria-expanded={occExpanded}
                        data-testid={`work-schedule-occurrences-toggle-${schedule.id}`}
                      >
                        <History className="h-3.5 w-3.5" />
                        <span>{st.occurrencesHeading}</span>
                        {occExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>

                    {/* Run-Now Result Notice */}
                    {runNowResult && (
                      <div
                        role="status"
                        data-testid={`work-schedule-run-now-result-${schedule.id}`}
                        data-replayed={runNowResult.replayed ? 'true' : 'false'}
                        className="work-alert-green rounded-md px-3 py-2 flex items-start justify-between gap-2 text-xs"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-medium">
                              {runNowResult.replayed
                                ? st.runNowReplayedNotice
                                : language === 'zh'
                                  ? '已排队立即运行批次。'
                                  : 'Manual occurrence queued.'}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] opacity-90">
                              <code className="work-code-wrap">{runNowResult.occurrenceId}</code>
                              <span
                                className={cn(
                                  'work-badge py-0',
                                  occurrenceStateBadgeClass(runNowResult.state),
                                )}
                              >
                                {describeScheduleOccurrenceState(runNowResult.state, st)}
                              </span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setRunNowResultByScheduleId((prev) => {
                              const next = { ...prev };
                              delete next[schedule.id];
                              return next;
                            })
                          }
                          aria-label={wt.deepLinkDismiss}
                          className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-75 hover:opacity-100"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    {/* Run-Now Uncertain Retry Banner */}
                    {pendingRunNow?.uncertain && !archived && (
                      <div
                        role="status"
                        data-testid={`work-schedule-run-now-uncertain-${schedule.id}`}
                        className="work-alert-amber rounded-lg p-3 space-y-2 text-xs"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="font-semibold">{st.runNowUncertainTitle}</div>
                            <p className="leading-relaxed opacity-90">
                              {st.runNowUncertainDescription}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span>{st.requestIdLabel}:</span>
                              <code
                                data-testid={`work-schedule-run-now-key-${schedule.id}`}
                                className="work-error-code-pill"
                              >
                                {pendingRunNow.requestId}
                              </code>
                              <span className="work-badge work-badge-version py-0">
                                rev {pendingRunNow.expectedRevision}
                              </span>
                            </div>
                            {schedule.revision !== pendingRunNow.expectedRevision && (
                              <p className="text-[11px] font-medium leading-relaxed">
                                {st.runNowUncertainRevisionMovedNote}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="gap-1.5"
                            onClick={() => {
                              void handleRetrySameRunNow(schedule.id);
                            }}
                            disabled={isRunningNow}
                            data-testid={`work-schedule-run-now-retry-${schedule.id}`}
                          >
                            <RefreshCw
                              className={cn('h-3.5 w-3.5', isRunningNow && 'animate-spin')}
                            />
                            <span>
                              {language === 'zh'
                                ? st.runNowRetrySameRequestButton
                                : 'Retry same request'}
                            </span>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDismissPendingRunNow(schedule.id)}
                            disabled={isRunningNow}
                            data-testid={`work-schedule-run-now-dismiss-${schedule.id}`}
                          >
                            <span>{st.runNowDiscardPendingButton}</span>
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* Inline Schedule Card Error */}
                    {cardError && (
                      <ScheduleErrorAlert
                        error={cardError}
                        st={st}
                        testId={`work-schedule-error-${schedule.id}`}
                      />
                    )}

                    {/* Inline Edit Schedule Form */}
                    {editor && !archived && (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submitScheduleEdit(schedule.id, false);
                        }}
                        data-testid={`work-schedule-edit-form-${schedule.id}`}
                        className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase tracking-wider text-foreground">
                            {st.editScheduleHeading}
                          </span>
                          <span className="work-badge work-badge-version">
                            rev {editor.baseSchedule.revision}
                          </span>
                        </div>

                        {/* 409 Revision Conflict Recovery Banner */}
                        {editor.conflict && (
                          <div
                            role="alert"
                            data-testid={`work-schedule-edit-conflict-${schedule.id}`}
                            className="work-alert-amber rounded-lg p-3 space-y-2.5 text-xs"
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="font-semibold">{st.conflictTitle}</div>
                                <p className="leading-relaxed opacity-90">
                                  {st.conflictDescription}
                                </p>
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px] pt-0.5">
                                  <span className="work-badge work-badge-version py-0">
                                    {language === 'zh' ? '编辑基准' : 'Your draft base'}: rev{' '}
                                    {editor.baseSchedule.revision}
                                  </span>
                                  <span>→</span>
                                  <span className="work-badge work-badge-stale-version work-mono py-0">
                                    {st.conflictServerRevisionLabel}: rev{' '}
                                    {editor.latestServerSchedule.revision}
                                  </span>
                                  <span
                                    className={cn(
                                      'work-badge py-0',
                                      editor.latestServerSchedule.enabled
                                        ? 'work-badge-online'
                                        : 'work-badge-archived',
                                    )}
                                  >
                                    {editor.latestServerSchedule.enabled
                                      ? st.statusEnabled
                                      : st.statusPaused}
                                  </span>
                                  <span className="work-badge work-badge-version py-0">
                                    v{editor.latestServerSchedule.requirementVersion}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                className="gap-1.5"
                                onClick={() => {
                                  void submitScheduleEdit(schedule.id, true);
                                }}
                                disabled={editor.saving || editor.loadingLatest}
                                data-testid={`work-schedule-edit-conflict-retry-${schedule.id}`}
                              >
                                {(editor.saving || editor.loadingLatest) && (
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                )}
                                <span>
                                  {language === 'zh'
                                    ? `基于修订号 ${editor.latestServerSchedule.revision} 重试草稿`
                                    : `Retry my draft on rev ${editor.latestServerSchedule.revision}`}
                                </span>
                              </Button>

                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => handleLoadServerVersionInEditor(schedule.id)}
                                disabled={editor.saving || editor.loadingLatest}
                                data-testid={`work-schedule-edit-conflict-reload-${schedule.id}`}
                              >
                                <span>
                                  {language === 'zh' ? '加载服务端版本' : 'Load server version'}
                                </span>
                              </Button>
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1 min-w-0">
                            <label
                              htmlFor={`work-schedule-edit-interval-${schedule.id}`}
                              className="text-xs font-medium text-foreground block"
                            >
                              {st.createIntervalLabel}
                            </label>
                            <div className="flex items-center gap-2 min-w-0">
                              <Input
                                id={`work-schedule-edit-interval-${schedule.id}`}
                                type="number"
                                min={1}
                                step={1}
                                value={String(editor.draft.intervalValue)}
                                onChange={(event) =>
                                  updateEditorDraft(schedule.id, (d) => ({
                                    ...d,
                                    intervalValue: event.target.value,
                                  }))
                                }
                                disabled={editor.saving}
                                data-testid={`work-schedule-edit-interval-value-${schedule.id}`}
                                className="h-9 min-w-0 flex-1 border-border bg-card text-xs work-tabular"
                              />
                              <select
                                aria-label={st.createIntervalUnitLabel}
                                value={editor.draft.intervalUnit}
                                onChange={(event) =>
                                  updateEditorDraft(schedule.id, (d) => ({
                                    ...d,
                                    intervalUnit: event.target.value as ScheduleIntervalUnit,
                                  }))
                                }
                                disabled={editor.saving}
                                data-testid={`work-schedule-edit-interval-unit-${schedule.id}`}
                                className="h-9 shrink-0 rounded-md border border-border bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                              >
                                {SCHEDULE_INTERVAL_UNITS.map((unit) => (
                                  <option key={unit} value={unit}>
                                    {st.intervalUnits[unit]}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {editIntervalSummary && (
                              <div className="text-[11px] text-muted-foreground work-tabular">
                                {editIntervalSummary}
                              </div>
                            )}
                          </div>

                          <div className="space-y-1 min-w-0">
                            <label
                              htmlFor={`work-schedule-edit-turns-${schedule.id}`}
                              className="text-xs font-medium text-foreground block"
                            >
                              {st.createMaxTurnsLabel}
                            </label>
                            <Input
                              id={`work-schedule-edit-turns-${schedule.id}`}
                              type="number"
                              min={PROJECT_SCHEDULE_MAX_TURNS_MIN}
                              max={PROJECT_SCHEDULE_MAX_TURNS_MAX}
                              step={1}
                              value={
                                Number.isFinite(editor.draft.maxTurns)
                                  ? String(editor.draft.maxTurns)
                                  : ''
                              }
                              onChange={(event) =>
                                updateEditorDraft(schedule.id, (d) => ({
                                  ...d,
                                  maxTurns: parseMaxTurnsInput(event.target.value),
                                }))
                              }
                              disabled={editor.saving}
                              data-testid={`work-schedule-edit-max-turns-${schedule.id}`}
                              className="h-9 border-border bg-card text-xs work-tabular"
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor={`work-schedule-edit-prompt-${schedule.id}`}
                              className="text-xs font-medium text-foreground"
                            >
                              {st.createPromptLabel}
                            </label>
                            <span
                              className={cn(
                                'work-tabular text-[11px]',
                                editPromptBytes > PROJECT_SCHEDULE_PROMPT_MAX_BYTES
                                  ? 'text-destructive font-medium'
                                  : 'text-muted-foreground',
                              )}
                            >
                              {editPromptBytes} / {PROJECT_SCHEDULE_PROMPT_MAX_BYTES} {wt.bytesUnit}
                            </span>
                          </div>
                          <textarea
                            id={`work-schedule-edit-prompt-${schedule.id}`}
                            rows={3}
                            value={editor.draft.prompt}
                            onChange={(event) =>
                              updateEditorDraft(schedule.id, (d) => ({
                                ...d,
                                prompt: event.target.value,
                              }))
                            }
                            placeholder={st.createPromptPlaceholder}
                            disabled={editor.saving}
                            data-testid={`work-schedule-edit-prompt-${schedule.id}`}
                            className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
                          />
                        </div>

                        <label className="work-checkbox-row flex items-start gap-2.5 rounded-md border border-border bg-background px-3 py-2 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editor.draft.enabled}
                            onChange={(event) =>
                              updateEditorDraft(schedule.id, (d) => ({
                                ...d,
                                enabled: event.target.checked,
                              }))
                            }
                            disabled={editor.saving}
                            data-testid={`work-schedule-edit-enabled-${schedule.id}`}
                            className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-primary"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-medium text-foreground">{st.statusEnabled}</div>
                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              {st.pausedAutoNote}
                            </p>
                          </div>
                        </label>

                        {showAdoptInEditor && (
                          <label className="work-checkbox-row work-alert-amber flex items-start gap-2.5 rounded-md px-3 py-2 text-xs cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editor.draft.adoptRequirementVersion}
                              onChange={(event) =>
                                updateEditorDraft(schedule.id, (d) => ({
                                  ...d,
                                  adoptRequirementVersion: event.target.checked,
                                }))
                              }
                              disabled={editor.saving}
                              data-testid={`work-schedule-edit-adopt-version-${schedule.id}`}
                              className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-primary"
                            />
                            <div className="min-w-0 space-y-0.5">
                              <div className="font-semibold">
                                {`${st.adoptVersionCheckboxLabel} (v${editor.draft.targetRequirementVersion})`}
                              </div>
                              <p className="text-[11px] leading-relaxed opacity-90">
                                {st.adoptVersionCheckboxHint}
                              </p>
                            </div>
                          </label>
                        )}

                        {editor.error && (
                          <ScheduleErrorAlert
                            error={editor.error}
                            st={st}
                            testId={`work-schedule-edit-error-${schedule.id}`}
                          />
                        )}

                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleToggleEditSchedule(schedule)}
                            disabled={editor.saving}
                            data-testid={`work-schedule-edit-cancel-${schedule.id}`}
                          >
                            <span>{st.cancelButton}</span>
                          </Button>
                          <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            className="gap-1.5"
                            disabled={editor.saving || editor.conflict}
                            data-testid={`work-schedule-edit-save-${schedule.id}`}
                          >
                            {editor.saving && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                            <span>
                              {editor.saving ? st.savingChangesButton : st.saveChangesButton}
                            </span>
                          </Button>
                        </div>
                      </form>
                    )}

                    {/* Expanded Occurrence History Panel */}
                    {occExpanded && (
                      <div
                        data-testid={`work-schedule-occurrences-${schedule.id}`}
                        className="rounded-lg border border-border bg-muted/20 p-3 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <History className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            <h3 className="text-xs font-semibold text-foreground">
                              {st.occurrencesHeading}
                            </h3>
                            <span className="work-badge work-badge-version py-0">
                              {occState?.items.length ?? 0}
                            </span>
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="gap-1.5 text-muted-foreground"
                            onClick={() => {
                              void loadOccurrences(projectId, schedule.id, {
                                preservePagination: Boolean(occState?.loaded && !occState?.error),
                              });
                            }}
                            disabled={Boolean(occState?.loading)}
                            data-testid={`work-schedule-occurrences-refresh-${schedule.id}`}
                          >
                            <RefreshCw
                              className={cn(
                                'h-3.5 w-3.5',
                                occState?.loading && 'animate-spin',
                              )}
                            />
                            <span>{st.refresh}</span>
                          </Button>
                        </div>

                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          {archived ? st.archivedReadOnlyDescription : st.cancelOccurrenceNote}
                        </p>

                        <OccurrenceDeepLinkMissingBanner
                          resolution={deepLinkResolution}
                          scheduleId={schedule.id}
                          st={st}
                          bannerRef={missingOccurrenceBannerRef}
                          hasMoreOccurrences={Boolean(occState?.nextBeforeId)}
                          loadingMoreOccurrences={Boolean(
                            occState?.loading ||
                              occState?.loadingMore ||
                              isAutoScanningScheduleOccurrences,
                          )}
                          onLoadMoreOccurrences={() => {
                            void handleLoadMoreOccurrences(schedule.id);
                          }}
                          retryingOccurrences={Boolean(occState?.loading)}
                          onRetryOccurrences={() => {
                            handleRetryOccurrences(schedule.id);
                          }}
                          onDismiss={onDismissDeepLink}
                        />

                        {occState?.error && (
                          <ScheduleErrorAlert
                            error={occState.error}
                            st={st}
                            testId={`work-schedule-occurrences-error-${schedule.id}`}
                            onRetry={() => {
                              handleRetryOccurrences(schedule.id);
                            }}
                            retryDisabled={occState.loading}
                          />
                        )}

                        {occState?.loading && (occState.items.length === 0) ? (
                          <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            <span>{st.loadingOccurrences}</span>
                          </div>
                        ) : !occState || occState.items.length === 0 ? (
                          <div className="rounded-md border border-dashed border-border bg-background/60 px-3 py-4 text-center space-y-1">
                            <div className="text-xs font-medium text-foreground">
                              {st.emptyOccurrencesTitle}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              {st.emptyOccurrencesDescription}
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {occState.items.map((occ) => {
                              const manual = isManualOccurrence(occ);
                              const cancelable = isOccurrenceCancelable(occ) && !archived;
                              const isCanceling = Boolean(cancelingOccurrenceIds[occ.id]);
                              const occError = occurrenceErrorById[occ.id] ?? null;
                              const isHighlightedOccurrence = Boolean(
                                isFocusedSchedule &&
                                  deepLinkResolution.shouldHighlightOccurrence &&
                                  deepLinkResolution.matchedOccurrence?.id === occ.id,
                              );
                              const createdAtText = formatScheduleTimestamp(
                                occ.createdAt,
                                language,
                              );
                              const scheduledAtText = occ.scheduledAt
                                ? formatScheduleTimestamp(occ.scheduledAt, language)
                                : '';
                              const nextAttemptText =
                                occ.nextAttemptAt &&
                                (occ.state === 'pending' || occ.state === 'deferred')
                                  ? formatScheduleTimestamp(occ.nextAttemptAt, language)
                                  : '';

                              return (
                                <article
                                  key={occ.id}
                                  ref={
                                    isHighlightedOccurrence ? highlightedOccurrenceRef : undefined
                                  }
                                  tabIndex={isHighlightedOccurrence ? -1 : undefined}
                                  data-testid={`work-schedule-occurrence-${occ.id}`}
                                  data-occurrence-id={occ.id}
                                  data-highlighted-occurrence={
                                    isHighlightedOccurrence ? 'true' : undefined
                                  }
                                  className={cn(
                                    'work-schedule-occurrence-card rounded-md border border-border bg-background p-2.5 space-y-2 text-xs transition-colors',
                                    isHighlightedOccurrence && 'work-task-focused',
                                  )}
                                >
                                  {isHighlightedOccurrence && (
                                    <div
                                      className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border/70"
                                      data-testid="work-highlighted-occurrence-bar"
                                    >
                                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                        <span
                                          className="work-badge work-badge-delivery"
                                          data-testid="work-highlighted-occurrence-badge"
                                        >
                                          <Link2 className="h-3 w-3 shrink-0" />
                                          <span>{st.deepLinkFocusedOccurrenceBadge}</span>
                                        </span>
                                        <span className="work-code-wrap text-[11px] text-muted-foreground">
                                          {occ.id}
                                        </span>
                                      </div>
                                    </div>
                                  )}

                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                      <span
                                        data-testid={`work-schedule-occurrence-state-${occ.id}`}
                                        data-occurrence-state={occ.state}
                                        className={cn(
                                          'work-badge',
                                          occurrenceStateBadgeClass(occ.state),
                                        )}
                                      >
                                        {describeScheduleOccurrenceState(occ.state, st)}
                                      </span>

                                      <span className="work-badge work-badge-standalone">
                                        {manual
                                          ? st.occurrenceTriggerManual
                                          : st.occurrenceTriggerScheduled}
                                      </span>

                                      <span className="work-badge work-badge-version">
                                        {wt.versionPrefix}
                                        {occ.requirementVersion}
                                      </span>

                                      <span className="work-badge work-badge-version">
                                        rev {occ.scheduleRevision}
                                      </span>
                                    </div>

                                    {cancelable && (
                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        className="gap-1.5"
                                        onClick={() => {
                                          void handleCancelOccurrence(schedule.id, occ);
                                        }}
                                        disabled={isCanceling}
                                        data-testid={`work-schedule-occurrence-cancel-${occ.id}`}
                                      >
                                        {isCanceling ? (
                                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <Ban className="h-3.5 w-3.5" />
                                        )}
                                        <span>
                                          {isCanceling
                                            ? st.cancelingOccurrenceButton
                                            : st.cancelOccurrenceButton}
                                        </span>
                                      </Button>
                                    )}
                                  </div>

                                  {/* Metadata & Timestamps */}
                                  <div className="work-schedule-meta-grid text-[11px] text-muted-foreground work-tabular">
                                    <span>
                                      {st.occurrenceMaxTurnsLabel}: {occ.maxTurns}
                                    </span>
                                    <span>
                                      {st.occurrenceAttemptsLabel}: {occ.attempts}
                                    </span>
                                    {createdAtText && (
                                      <span>
                                        {st.occurrenceCreatedAtLabel}: {createdAtText}
                                      </span>
                                    )}
                                    {scheduledAtText && (
                                      <span>
                                        {st.occurrenceScheduledAtLabel}: {scheduledAtText}
                                      </span>
                                    )}
                                    {nextAttemptText && (
                                      <span>
                                        {st.occurrenceNextAttemptAtLabel}: {nextAttemptText}
                                      </span>
                                    )}
                                  </div>

                                  {/* Prompt preview */}
                                  <div>
                                    {occ.prompt.trim() ? (
                                      <p className="work-spec-body rounded border border-border bg-muted/30 px-2 py-1.5 text-[11px] text-foreground">
                                        {occ.prompt}
                                      </p>
                                    ) : (
                                      <span className="work-badge work-badge-standalone py-0 text-[10px]">
                                        {st.promptDefaultBadge}
                                      </span>
                                    )}
                                  </div>

                                  {/* Reason (localized human copy + raw monospace code pill) */}
                                  {occ.reason && (
                                    <div
                                      data-testid={`work-schedule-occurrence-reason-${occ.id}`}
                                      className={cn(
                                        'rounded-md px-2.5 py-2 space-y-1 text-[11px]',
                                        occ.state === 'blocked'
                                          ? 'work-alert-error'
                                          : occ.state === 'deferred'
                                            ? 'work-alert-amber'
                                            : 'work-alert-muted',
                                      )}
                                    >
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-medium">
                                          {st.occurrenceReasonLabel}:
                                        </span>
                                        <code className="work-error-code-pill">{occ.reason}</code>
                                      </div>
                                      <p className="leading-relaxed break-words">
                                        {describeScheduleOccurrenceReason(occ.reason, st)}
                                      </p>
                                    </div>
                                  )}

                                  {/* Accepted Orchestration Run Link + Prompt Seq */}
                                  {occ.runId && (
                                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                      <a
                                        href={orchestrationRunPath(occ.runId)}
                                        onClick={(event) =>
                                          handleSpaLinkClick(
                                            event,
                                            orchestrationRunPath(occ.runId!),
                                          )
                                        }
                                        data-testid={`work-schedule-occurrence-run-link-${occ.id}`}
                                        className="work-action-link inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 py-1.5 text-xs font-medium text-secondary-foreground hover:bg-secondary/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                      >
                                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                                        <span className="shrink-0">{st.openRunButton}:</span>
                                        <span className="work-code-wrap truncate max-w-[200px]">
                                          {occ.runId}
                                        </span>
                                      </a>
                                      {typeof occ.promptSeq === 'number' && occ.promptSeq > 0 && (
                                        <span
                                          data-testid={`work-schedule-occurrence-prompt-seq-${occ.id}`}
                                          className="work-badge work-badge-version work-mono"
                                          title={st.occurrencePromptSeqLabel}
                                        >
                                          #{occ.promptSeq}
                                        </span>
                                      )}
                                    </div>
                                  )}

                                  {occError && (
                                    <ScheduleErrorAlert
                                      error={occError}
                                      st={st}
                                      testId={`work-schedule-occurrence-error-${occ.id}`}
                                    />
                                  )}
                                </article>
                              );
                            })}
                          </div>
                        )}

                        {Boolean(occState?.nextBeforeId) && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="w-full gap-1.5"
                            onClick={() => {
                              void handleLoadMoreOccurrences(schedule.id);
                            }}
                            disabled={Boolean(
                              occState?.loading ||
                                occState?.loadingMore ||
                                isAutoScanningScheduleOccurrences,
                            )}
                            data-testid={`work-schedule-occurrences-load-more-${schedule.id}`}
                          >
                            {occState?.loadingMore && (
                              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            )}
                            <span>
                              {occState?.loadingMore
                                ? st.loadingMoreOccurrences
                                : language === 'zh'
                                  ? '加载更早批次'
                                  : 'Load older occurrences'}
                            </span>
                          </Button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>

          {/* Load More Schedules Pagination */}
          {Boolean(scopedNextSchedulesBeforeId) && (
            <div className="px-4 py-3 bg-muted/20">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full gap-1.5"
                onClick={() => {
                  void handleLoadMoreSchedules();
                }}
                disabled={
                  loadingMoreSchedules ||
                  scopedLoadingSchedules ||
                  resolvingSchedulePages ||
                  needsScheduleAutoScan
                }
                data-testid="work-load-more-schedules-btn"
              >
                {loadingMoreSchedules && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {loadingMoreSchedules ? st.loadingMoreSchedules : st.loadMoreSchedules}
                </span>
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
