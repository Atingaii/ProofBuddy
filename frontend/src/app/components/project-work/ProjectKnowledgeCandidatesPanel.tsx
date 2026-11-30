import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Ban,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  Inbox,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { Language } from '../../lib/types';
import type { Project, Requirement } from '../../lib/projectWork';
import type { ProjectWorkText } from '../../lib/projectWorkI18n';
import {
  KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES,
  KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES,
  approveProjectKnowledgeCandidate,
  buildApproveProjectKnowledgeCandidatePayload,
  canApproveKnowledgeCandidate,
  canRejectKnowledgeCandidate,
  classifyKnowledgeCandidateBucket,
  classifyKnowledgeCandidateMutationError,
  countKnowledgeCandidates,
  createKnowledgeCandidateDraft,
  extractKnowledgeCandidateErrorCode,
  filterKnowledgeCandidates,
  formatWorkTimestamp,
  isDraftMatchingPendingApproval,
  isKnowledgeCandidateDraftDirty,
  isProjectKnowledgeCandidatesUnsupportedError,
  listProjectKnowledgeCandidates,
  loadPendingKnowledgeCandidateActionsForProject,
  mergeKnowledgeCandidatesByDeliveryId,
  orchestrationRunPath,
  rejectProjectKnowledgeCandidate,
  removePendingKnowledgeCandidateAction,
  replaceKnowledgeCandidateByDeliveryId,
  reseedPristineKnowledgeCandidateDraft,
  updateKnowledgeCandidateDraft,
  upsertPendingKnowledgeCandidateAction,
  utf8ByteLength,
  validateApproveProjectKnowledgeCandidateInput,
  type ApproveProjectKnowledgeCandidatePayload,
  type KnowledgeCandidateBucket,
  type KnowledgeCandidateDraft,
  type PendingKnowledgeCandidateAction,
  type ProjectKnowledgeCandidate,
  type ProjectKnowledgeCandidateValidationCode,
} from '../../lib/projectKnowledgeCandidates';
import {
  describeKnowledgeCandidateBucket,
  describeProjectKnowledgeCandidateError,
  describeProjectKnowledgeCandidateValidation,
  projectKnowledgeCandidatesText,
  type ProjectKnowledgeCandidatesText,
} from '../../lib/projectKnowledgeCandidatesI18n';
import { cn, copyText } from '../../lib/utils';
import { Button, Input } from '../ui';

export type ProjectKnowledgeCandidatesPanelProps = {
  userId: string;
  project: Project;
  archived: boolean;
  requirementsById: Map<string, Requirement>;
  selectedRequirementId: string;
  selectedTaskId: string;
  refreshKey: number;
  onSelectTask: (taskId: string, deliveryId?: string) => void;
  onSelectRequirement: (requirementId: string) => void;
  onNavigate: (nextPath: string, options?: { replace?: boolean }) => void;
  onRefreshProject: () => Promise<void>;
  onProjectArchivedDetected: () => void;
  language: Language;
  wt: ProjectWorkText;
};

type CandidateBucketFilter = 'all' | KnowledgeCandidateBucket;

type CandidateErrorState = {
  code?: string;
  raw: unknown;
};

type SessionDecisionNotice =
  | {
      kind: 'approved';
      title: string;
      entryId?: string;
    }
  | {
      kind: 'rejected';
    };

function isAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError',
  );
}

function candidateBucketBadgeClass(bucket: KnowledgeCandidateBucket): string {
  switch (bucket) {
    case 'pending_current':
      return 'work-badge-kc-pending-current';
    case 'pending_stale':
      return 'work-badge-kc-pending-stale';
    case 'approved':
      return 'work-badge-kc-approved';
    case 'rejected':
    default:
      return 'work-badge-kc-rejected';
  }
}

function KnowledgeCandidateErrorAlert({
  error,
  kt,
  testId,
  retryTestId,
  onRetry,
  retryDisabled,
  retryLabel,
  onDismiss,
  dismissLabel,
}: {
  error: CandidateErrorState;
  kt: ProjectKnowledgeCandidatesText;
  testId: string;
  retryTestId?: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  retryLabel?: string;
  onDismiss?: () => void;
  dismissLabel?: string;
}) {
  const message = describeProjectKnowledgeCandidateError(error.raw, kt);
  return (
    <div
      role="alert"
      data-testid={testId}
      data-error-code={error.code || ''}
      className="work-alert-error rounded-lg p-3 space-y-2 text-xs"
    >
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="flex items-start gap-2 min-w-0 flex-1">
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
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={dismissLabel || kt.dismissPendingButton}
            className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {onRetry && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="gap-1.5"
          onClick={onRetry}
          disabled={retryDisabled}
          data-testid={retryTestId}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', retryDisabled && 'animate-spin')} />
          <span>{retryLabel || kt.refresh}</span>
        </Button>
      )}
    </div>
  );
}

export function ProjectKnowledgeCandidatesPanel({
  userId,
  project,
  archived,
  requirementsById,
  selectedRequirementId,
  selectedTaskId,
  refreshKey,
  onSelectTask,
  onSelectRequirement,
  onNavigate,
  onRefreshProject,
  onProjectArchivedDetected,
  language,
  wt,
}: ProjectKnowledgeCandidatesPanelProps) {
  const kt = projectKnowledgeCandidatesText[language];
  const projectId = project.id;

  // Synchronous latest-value refs so callbacks & guards stay referentially stable and never
  // cause redundant GET /knowledge-candidates requests on normal rerenders.
  const mountedRef = useRef(true);
  const currentProjectIdRef = useRef(projectId);
  currentProjectIdRef.current = projectId;
  const currentUserIdRef = useRef(userId);
  currentUserIdRef.current = userId;
  const archivedRef = useRef(archived);
  archivedRef.current = archived;
  const languageRef = useRef(language);
  languageRef.current = language;
  const requirementsByIdRef = useRef(requirementsById);
  requirementsByIdRef.current = requirementsById;
  const onRefreshProjectRef = useRef(onRefreshProject);
  onRefreshProjectRef.current = onRefreshProject;
  const onProjectArchivedDetectedRef = useRef(onProjectArchivedDetected);
  onProjectArchivedDetectedRef.current = onProjectArchivedDetected;

  const listAbortRef = useRef<AbortController | null>(null);
  const listReqGenRef = useRef(0);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const loadMoreReqGenRef = useRef(0);
  const inFlightMutationsRef = useRef<Set<string>>(new Set());
  const prevTargetKeyRef = useRef('');
  const hasLoadedMoreRef = useRef(false);
  const autoOpenedForProjectRef = useRef(false);
  const copiedShaTimersRef = useRef<Map<string, number>>(new Map());

  // Candidates list & pagination state
  const [candidates, setCandidates] = useState<ProjectKnowledgeCandidate[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<CandidateErrorState | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;

  // Filter state
  const [bucketFilter, setBucketFilter] = useState<CandidateBucketFilter>('all');
  const [onlySelectedTask, setOnlySelectedTask] = useState(false);
  const [onlySelectedRequirement, setOnlySelectedRequirement] = useState(false);

  // Per-candidate drafts, open editors, mutations, uncertain retries & notices
  const [draftsByDeliveryId, setDraftsByDeliveryId] = useState<
    Record<string, KnowledgeCandidateDraft>
  >({});
  const [openEditorsByDeliveryId, setOpenEditorsByDeliveryId] = useState<Record<string, boolean>>(
    {},
  );
  const [submittingByDeliveryId, setSubmittingByDeliveryId] = useState<
    Record<string, 'approve' | 'reject'>
  >({});
  const [validationErrorByDeliveryId, setValidationErrorByDeliveryId] = useState<
    Record<string, ProjectKnowledgeCandidateValidationCode>
  >({});
  const [cardErrorByDeliveryId, setCardErrorByDeliveryId] = useState<
    Record<string, CandidateErrorState>
  >({});
  const [pendingActionByDeliveryId, setPendingActionByDeliveryId] = useState<
    Record<string, PendingKnowledgeCandidateAction>
  >({});
  const [sessionNoticeByDeliveryId, setSessionNoticeByDeliveryId] = useState<
    Record<string, SessionDecisionNotice>
  >({});
  const [copiedShaByDeliveryId, setCopiedShaByDeliveryId] = useState<Record<string, boolean>>({});

  // Unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      for (const timer of copiedShaTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      copiedShaTimersRef.current.clear();
    };
  }, []);

  // Auto-clear contextual filters when selection clears
  useEffect(() => {
    if (!selectedTaskId) {
      setOnlySelectedTask(false);
    }
  }, [selectedTaskId]);

  useEffect(() => {
    if (!selectedRequirementId) {
      setOnlySelectedRequirement(false);
    }
  }, [selectedRequirementId]);

  // Reseed ONLY pristine drafts when language or loaded requirement titles change.
  // Dirty drafts preserve the owner's edited title and body verbatim without refetching.
  useEffect(() => {
    setDraftsByDeliveryId((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const candidateById = new Map(candidatesRef.current.map((item) => [item.deliveryId, item]));
      let changed = false;
      const next: Record<string, KnowledgeCandidateDraft> = { ...prev };
      for (const deliveryId of keys) {
        const candidate = candidateById.get(deliveryId);
        if (!candidate) continue;
        const existing = prev[deliveryId];
        const reqTitle = candidate.requirementId
          ? requirementsById.get(candidate.requirementId)?.title
          : undefined;
        const updated = reseedPristineKnowledgeCandidateDraft(existing, candidate, language, {
          requirementTitle: reqTitle,
        });
        if (
          updated.title !== existing.title ||
          updated.body !== existing.body ||
          updated.templateTitle !== existing.templateTitle ||
          updated.templateBody !== existing.templateBody ||
          updated.dirty !== existing.dirty
        ) {
          next[deliveryId] = updated;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [language, requirementsById]);

  const pruneDecidedCandidateUiState = useCallback(
    (
      targetUserId: string,
      targetProjectId: string,
      items: ProjectKnowledgeCandidate[],
      options: { preserveDecidedConflictError?: boolean } = {},
    ) => {
      const decidedIds = items
        .filter((item) => item.state !== 'pending')
        .map((item) => item.deliveryId);
      if (decidedIds.length === 0) return;

      if (targetUserId && typeof window !== 'undefined') {
        for (const deliveryId of decidedIds) {
          try {
            removePendingKnowledgeCandidateAction(
              window.sessionStorage,
              targetUserId,
              targetProjectId,
              deliveryId,
            );
          } catch {
            // Storage cleanup is best-effort.
          }
        }
      }

      const decidedSet = new Set(decidedIds);
      const pruneRecord = <T,>(prev: Record<string, T>): Record<string, T> => {
        let changed = false;
        const next: Record<string, T> = { ...prev };
        for (const id of decidedSet) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      };

      setPendingActionByDeliveryId(pruneRecord);
      setDraftsByDeliveryId(pruneRecord);
      setOpenEditorsByDeliveryId(pruneRecord);
      setValidationErrorByDeliveryId(pruneRecord);
      setCardErrorByDeliveryId((prev) => {
        let changed = false;
        const next: Record<string, CandidateErrorState> = { ...prev };
        for (const id of decidedSet) {
          if (!(id in next)) continue;
          if (
            options.preserveDecidedConflictError &&
            next[id]?.code === 'KNOWLEDGE_CANDIDATE_DECIDED'
          ) {
            continue;
          }
          delete next[id];
          changed = true;
        }
        return changed ? next : prev;
      });
    },
    [],
  );

  // Fetch page 1 of delivery knowledge candidates with strict generation & AbortController guards.
  const loadCandidates = useCallback(
    async (
      targetUserId: string,
      targetProjectId: string,
      options: {
        externalSignal?: AbortSignal;
        preservePagination?: boolean;
        silent?: boolean;
      } = {},
    ): Promise<{ candidates: ProjectKnowledgeCandidate[]; nextBeforeId: string } | null> => {
      listAbortRef.current?.abort();
      if (!options.preservePagination) {
        loadMoreReqGenRef.current += 1;
        loadMoreAbortRef.current?.abort();
        hasLoadedMoreRef.current = false;
        setLoadingMore(false);
      }

      const controller = new AbortController();
      listAbortRef.current = controller;
      if (options.externalSignal) {
        if (options.externalSignal.aborted) {
          controller.abort();
          return null;
        }
        options.externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      const gen = ++listReqGenRef.current;
      if (!options.silent) {
        setLoading(true);
      }
      setListError(null);

      try {
        const page = await listProjectKnowledgeCandidates(
          targetProjectId,
          undefined,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== listReqGenRef.current ||
          currentProjectIdRef.current !== targetProjectId ||
          currentUserIdRef.current !== targetUserId
        ) {
          return null;
        }

        setUnsupported(false);
        setListError(null);
        if (!options.silent) {
          setCardErrorByDeliveryId({});
        }
        setCandidates((prev) => {
          if (options.preservePagination && prev.length > page.candidates.length) {
            // Preserve extra paginated pages: update matching items in place and prepend any
            // newly arrived deliveries while keeping existing order & later pages intact.
            const freshById = new Map(page.candidates.map((item) => [item.deliveryId, item]));
            const prevIds = new Set(prev.map((item) => item.deliveryId));
            const newlyAdded = page.candidates.filter((item) => !prevIds.has(item.deliveryId));
            const updatedPrev = prev.map((item) => freshById.get(item.deliveryId) ?? item);
            return newlyAdded.length > 0 ? [...newlyAdded, ...updatedPrev] : updatedPrev;
          }
          return page.candidates;
        });
        setNextBeforeId((prevCursor) => {
          if (options.preservePagination && hasLoadedMoreRef.current) {
            return prevCursor;
          }
          return page.nextBeforeId;
        });

        // Prune persisted uncertain actions, stale drafts/editors, and superseded card errors
        // for deliveries that the server now reports as decided.
        pruneDecidedCandidateUiState(targetUserId, targetProjectId, page.candidates, {
          preserveDecidedConflictError: Boolean(options.silent),
        });

        // Update any open pristine drafts with freshly loaded metadata while NEVER clobbering dirty drafts.
        setDraftsByDeliveryId((prev) => {
          const keys = Object.keys(prev);
          if (keys.length === 0) return prev;
          const freshById = new Map(page.candidates.map((item) => [item.deliveryId, item]));
          let changed = false;
          const next: Record<string, KnowledgeCandidateDraft> = { ...prev };
          for (const deliveryId of keys) {
            const fresh = freshById.get(deliveryId);
            if (!fresh) continue;
            const existing = prev[deliveryId];
            if (isKnowledgeCandidateDraftDirty(existing)) continue;
            const reqTitle = fresh.requirementId
              ? requirementsByIdRef.current.get(fresh.requirementId)?.title
              : undefined;
            const updated = reseedPristineKnowledgeCandidateDraft(
              existing,
              fresh,
              languageRef.current,
              { requirementTitle: reqTitle },
            );
            if (
              updated.title !== existing.title ||
              updated.body !== existing.body ||
              updated.templateTitle !== existing.templateTitle ||
              updated.templateBody !== existing.templateBody ||
              updated.dirty !== existing.dirty
            ) {
              next[deliveryId] = updated;
              changed = true;
            }
          }
          return changed ? next : prev;
        });

        // Auto-open the first actionable pending_current candidate once per project so the owner
        // immediately sees the seeded factual proposal without cluttering long lists.
        if (!autoOpenedForProjectRef.current && !archivedRef.current) {
          const firstPendingCurrent = page.candidates.find(
            (item) => classifyKnowledgeCandidateBucket(item) === 'pending_current',
          );
          if (firstPendingCurrent) {
            autoOpenedForProjectRef.current = true;
            const reqTitle = firstPendingCurrent.requirementId
              ? requirementsByIdRef.current.get(firstPendingCurrent.requirementId)?.title
              : undefined;
            setOpenEditorsByDeliveryId((prev) =>
              prev[firstPendingCurrent.deliveryId]
                ? prev
                : { ...prev, [firstPendingCurrent.deliveryId]: true },
            );
            setDraftsByDeliveryId((prev) => {
              if (prev[firstPendingCurrent.deliveryId]) return prev;
              return {
                ...prev,
                [firstPendingCurrent.deliveryId]: createKnowledgeCandidateDraft(
                  firstPendingCurrent,
                  languageRef.current,
                  { requirementTitle: reqTitle },
                ),
              };
            });
          }
        }

        return { candidates: page.candidates, nextBeforeId: page.nextBeforeId };
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== listReqGenRef.current ||
          currentProjectIdRef.current !== targetProjectId ||
          currentUserIdRef.current !== targetUserId
        ) {
          return null;
        }
        if (isProjectKnowledgeCandidatesUnsupportedError(err)) {
          setUnsupported(true);
          setCandidates([]);
          setNextBeforeId('');
          setListError(null);
        } else {
          setUnsupported(false);
          setListError({
            code: extractKnowledgeCandidateErrorCode(err),
            raw: err,
          });
        }
        return null;
      } finally {
        if (
          !controller.signal.aborted &&
          mountedRef.current &&
          gen === listReqGenRef.current &&
          currentProjectIdRef.current === targetProjectId &&
          currentUserIdRef.current === targetUserId
        ) {
          setLoading(false);
        }
      }
    },
    [pruneDecidedCandidateUiState],
  );

  // Re-fetch page 1 and, if a conflicted/stale candidate lives on page 2+, walk subsequent
  // cursors (bounded) so page-2+ cards update cleanly to their authoritative server state.
  const refreshCandidateAcrossPages = useCallback(
    async (
      targetUserId: string,
      targetProjectId: string,
      targetDeliveryId: string,
      options: { silent?: boolean } = {},
    ) => {
      const firstPage = await loadCandidates(targetUserId, targetProjectId, {
        preservePagination: true,
        silent: options.silent,
      });
      if (
        !firstPage ||
        !mountedRef.current ||
        currentUserIdRef.current !== targetUserId ||
        currentProjectIdRef.current !== targetProjectId
      ) {
        return;
      }
      if (firstPage.candidates.some((item) => item.deliveryId === targetDeliveryId)) {
        return;
      }

      const listGen = listReqGenRef.current;
      let cursor = firstPage.nextBeforeId;
      let pagesWalked = 0;
      while (cursor && pagesWalked < 10) {
        pagesWalked += 1;
        try {
          const page = await listProjectKnowledgeCandidates(targetProjectId, cursor);
          if (
            !mountedRef.current ||
            currentUserIdRef.current !== targetUserId ||
            currentProjectIdRef.current !== targetProjectId ||
            listReqGenRef.current !== listGen
          ) {
            return;
          }
          if (page.candidates.length > 0) {
            setCandidates((prev) => mergeKnowledgeCandidatesByDeliveryId(prev, page.candidates));
            pruneDecidedCandidateUiState(targetUserId, targetProjectId, page.candidates, {
              preserveDecidedConflictError: Boolean(options.silent),
            });
          }
          if (page.candidates.some((item) => item.deliveryId === targetDeliveryId)) {
            return;
          }
          cursor = page.nextBeforeId;
        } catch {
          return;
        }
      }
    },
    [loadCandidates, pruneDecidedCandidateUiState],
  );

  // Project/account switch resets state cleanly and hydrates pending uncertain retries;
  // refreshKey bump runs a silent, pagination-preserving & draft-preserving refresh.
  // Dependencies are strictly [loadCandidates, projectId, refreshKey, userId] so normal
  // rerenders (language, theme, selections, filters, typing) NEVER issue redundant GETs.
  useEffect(() => {
    const targetKey = `${userId}::${projectId}`;
    const targetChanged = prevTargetKeyRef.current !== targetKey;
    prevTargetKeyRef.current = targetKey;

    if (targetChanged) {
      listReqGenRef.current += 1;
      loadMoreReqGenRef.current += 1;
      listAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      hasLoadedMoreRef.current = false;
      autoOpenedForProjectRef.current = false;

      for (const timer of copiedShaTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      copiedShaTimersRef.current.clear();

      setCandidates([]);
      setNextBeforeId('');
      setLoading(true);
      setLoadingMore(false);
      setListError(null);
      setUnsupported(false);

      setBucketFilter('all');
      setOnlySelectedTask(false);
      setOnlySelectedRequirement(false);

      setSubmittingByDeliveryId({});
      setValidationErrorByDeliveryId({});
      setCardErrorByDeliveryId({});
      setSessionNoticeByDeliveryId({});
      setCopiedShaByDeliveryId({});

      let restoredPending: Record<string, PendingKnowledgeCandidateAction> = {};
      if (userId && typeof window !== 'undefined') {
        try {
          restoredPending = loadPendingKnowledgeCandidateActionsForProject(
            window.sessionStorage,
            userId,
            projectId,
          );
        } catch {
          restoredPending = {};
        }
      }
      setPendingActionByDeliveryId(restoredPending);

      const restoredDrafts: Record<string, KnowledgeCandidateDraft> = {};
      const restoredOpenEditors: Record<string, boolean> = {};
      for (const [deliveryId, action] of Object.entries(restoredPending)) {
        if (action.kind === 'approve') {
          restoredDrafts[deliveryId] = {
            title: action.payload.title,
            body: action.payload.body,
            templateTitle: '',
            templateBody: '',
            dirty: true,
          };
          restoredOpenEditors[deliveryId] = true;
        }
      }
      setDraftsByDeliveryId(restoredDrafts);
      setOpenEditorsByDeliveryId(restoredOpenEditors);
    }

    const controller = new AbortController();
    void loadCandidates(userId, projectId, {
      externalSignal: controller.signal,
      preservePagination: !targetChanged,
      silent: !targetChanged,
    });
    return () => controller.abort();
  }, [loadCandidates, projectId, refreshKey, userId]);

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

  const handleRefreshCandidates = () => {
    void loadCandidates(userId, projectId, {
      preservePagination: false,
      silent: false,
    });
  };

  const handleStaleRefresh = (deliveryId?: string) => {
    if (deliveryId) {
      void refreshCandidateAcrossPages(userId, projectId, deliveryId, {
        silent: false,
      });
    } else {
      void loadCandidates(userId, projectId, {
        preservePagination: true,
        silent: false,
      });
    }
    void onRefreshProjectRef.current();
  };

  const handleLoadMore = async () => {
    if (!nextBeforeId || loadingMore) return;
    const submitUserId = userId;
    const submitProjectId = projectId;
    const listGen = listReqGenRef.current;

    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    const loadMoreGen = ++loadMoreReqGenRef.current;

    setLoadingMore(true);
    setListError(null);

    try {
      const page = await listProjectKnowledgeCandidates(
        submitProjectId,
        nextBeforeId,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId ||
        listReqGenRef.current !== listGen ||
        loadMoreReqGenRef.current !== loadMoreGen
      ) {
        return;
      }

      hasLoadedMoreRef.current = true;
      setCandidates((prev) => mergeKnowledgeCandidatesByDeliveryId(prev, page.candidates));
      setNextBeforeId(page.nextBeforeId);

      // Prune pending uncertain actions, drafts/editors, and errors for newly loaded decided items.
      pruneDecidedCandidateUiState(submitUserId, submitProjectId, page.candidates, {
        preserveDecidedConflictError: false,
      });
    } catch (err) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        !mountedRef.current ||
        currentProjectIdRef.current !== submitProjectId ||
        currentUserIdRef.current !== submitUserId ||
        listReqGenRef.current !== listGen ||
        loadMoreReqGenRef.current !== loadMoreGen
      ) {
        return;
      }
      setListError({
        code: extractKnowledgeCandidateErrorCode(err),
        raw: err,
      });
    } finally {
      if (
        !controller.signal.aborted &&
        mountedRef.current &&
        currentProjectIdRef.current === submitProjectId &&
        currentUserIdRef.current === submitUserId &&
        loadMoreReqGenRef.current === loadMoreGen
      ) {
        setLoadingMore(false);
      }
    }
  };

  const handleCopySha = async (deliveryId: string, sha: string) => {
    if (!sha) return;
    try {
      await copyText(sha);
      if (!mountedRef.current) return;
      setCopiedShaByDeliveryId((prev) => ({ ...prev, [deliveryId]: true }));
      const existingTimer = copiedShaTimersRef.current.get(deliveryId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const nextTimer = window.setTimeout(() => {
        copiedShaTimersRef.current.delete(deliveryId);
        if (!mountedRef.current) return;
        setCopiedShaByDeliveryId((prev) => {
          if (!(deliveryId in prev)) return prev;
          const next = { ...prev };
          delete next[deliveryId];
          return next;
        });
      }, 1800);
      copiedShaTimersRef.current.set(deliveryId, nextTimer);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  // --- Draft helpers ---

  const getOrSeedDraft = (candidate: ProjectKnowledgeCandidate): KnowledgeCandidateDraft => {
    const existing = draftsByDeliveryId[candidate.deliveryId];
    if (existing) return existing;
    const reqTitle = candidate.requirementId
      ? requirementsById.get(candidate.requirementId)?.title
      : undefined;
    return createKnowledgeCandidateDraft(candidate, language, { requirementTitle: reqTitle });
  };

  const handleToggleEditor = (candidate: ProjectKnowledgeCandidate) => {
    if (archived) return;
    const deliveryId = candidate.deliveryId;
    const currentlyOpen = Boolean(openEditorsByDeliveryId[deliveryId]);
    if (currentlyOpen) {
      setOpenEditorsByDeliveryId((prev) => {
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      return;
    }
    setDraftsByDeliveryId((prev) => {
      if (prev[deliveryId]) return prev;
      const reqTitle = candidate.requirementId
        ? requirementsById.get(candidate.requirementId)?.title
        : undefined;
      return {
        ...prev,
        [deliveryId]: createKnowledgeCandidateDraft(candidate, language, {
          requirementTitle: reqTitle,
        }),
      };
    });
    setOpenEditorsByDeliveryId((prev) => ({ ...prev, [deliveryId]: true }));
  };

  const handleDraftFieldChange = (
    candidate: ProjectKnowledgeCandidate,
    patch: Partial<{ title: string; body: string }>,
  ) => {
    const deliveryId = candidate.deliveryId;
    setDraftsByDeliveryId((prev) => {
      const base =
        prev[deliveryId] ??
        createKnowledgeCandidateDraft(candidate, language, {
          requirementTitle: candidate.requirementId
            ? requirementsById.get(candidate.requirementId)?.title
            : undefined,
        });
      return {
        ...prev,
        [deliveryId]: updateKnowledgeCandidateDraft(base, patch),
      };
    });
    setValidationErrorByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });
  };

  const handleResetDraftToTemplate = (candidate: ProjectKnowledgeCandidate) => {
    const deliveryId = candidate.deliveryId;
    const reqTitle = candidate.requirementId
      ? requirementsById.get(candidate.requirementId)?.title
      : undefined;
    setDraftsByDeliveryId((prev) => ({
      ...prev,
      [deliveryId]: createKnowledgeCandidateDraft(candidate, language, {
        requirementTitle: reqTitle,
      }),
    }));
    setValidationErrorByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });
  };

  const handleDismissPendingAction = (deliveryId: string) => {
    setPendingActionByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });
    setCardErrorByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });
    if (userId && typeof window !== 'undefined') {
      try {
        removePendingKnowledgeCandidateAction(window.sessionStorage, userId, projectId, deliveryId);
      } catch {
        // Best-effort storage cleanup.
      }
    }
  };

  // --- Approve & Reject mutations with idempotent uncertain retry & conflict handling ---

  const executeApprove = async (
    deliveryId: string,
    payload: ApproveProjectKnowledgeCandidatePayload,
  ) => {
    const submitUserId = userId;
    const submitProjectId = projectId;
    const flightKey = `${submitUserId}::${submitProjectId}::${deliveryId}`;
    if (inFlightMutationsRef.current.has(flightKey)) {
      return;
    }
    inFlightMutationsRef.current.add(flightKey);

    setSubmittingByDeliveryId((prev) => ({ ...prev, [deliveryId]: 'approve' }));
    setValidationErrorByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });
    setCardErrorByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });

    // Persist exact captured approval before network dispatch so even a mid-flight reload
    // can recover and replay idempotently; cleared below on success or definitive 4xx.
    if (submitUserId && typeof window !== 'undefined') {
      try {
        upsertPendingKnowledgeCandidateAction(
          window.sessionStorage,
          submitUserId,
          submitProjectId,
          deliveryId,
          { kind: 'approve', payload, uncertain: true },
        );
      } catch {
        // Restricted storage must not block submission.
      }
    }

    try {
      const updated = await approveProjectKnowledgeCandidate(submitProjectId, deliveryId, payload);

      // Always clear persisted pending action on success even if user switched projects mid-flight.
      if (submitUserId && typeof window !== 'undefined') {
        try {
          removePendingKnowledgeCandidateAction(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            deliveryId,
          );
        } catch {
          // Best-effort storage cleanup.
        }
      }

      if (
        !mountedRef.current ||
        currentUserIdRef.current !== submitUserId ||
        currentProjectIdRef.current !== submitProjectId
      ) {
        return;
      }

      setCandidates((prev) => replaceKnowledgeCandidateByDeliveryId(prev, updated));
      setPendingActionByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setCardErrorByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setOpenEditorsByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setDraftsByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setSessionNoticeByDeliveryId((prev) => ({
        ...prev,
        [deliveryId]: {
          kind: 'approved',
          title: payload.title,
          entryId: updated.entryId,
        },
      }));
    } catch (err) {
      const kind = classifyKnowledgeCandidateMutationError(err);
      const code = extractKnowledgeCandidateErrorCode(err);

      if (submitUserId && typeof window !== 'undefined') {
        try {
          if (kind === 'uncertain') {
            upsertPendingKnowledgeCandidateAction(
              window.sessionStorage,
              submitUserId,
              submitProjectId,
              deliveryId,
              { kind: 'approve', payload, uncertain: true },
            );
          } else {
            removePendingKnowledgeCandidateAction(
              window.sessionStorage,
              submitUserId,
              submitProjectId,
              deliveryId,
            );
          }
        } catch {
          // Restricted storage must not block error rendering.
        }
      }

      if (
        !mountedRef.current ||
        currentUserIdRef.current !== submitUserId ||
        currentProjectIdRef.current !== submitProjectId
      ) {
        return;
      }

      if (kind === 'uncertain') {
        setPendingActionByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: { kind: 'approve', payload, uncertain: true },
        }));
        setCardErrorByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: { code, raw: err },
        }));
      } else {
        setPendingActionByDeliveryId((prev) => {
          if (!(deliveryId in prev)) return prev;
          const next = { ...prev };
          delete next[deliveryId];
          return next;
        });

        if (kind === 'stale') {
          setCandidates((prev) =>
            prev.map((item) =>
              item.deliveryId === deliveryId ? { ...item, current: false } : item,
            ),
          );
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code: code || 'KNOWLEDGE_CANDIDATE_STALE', raw: err },
          }));
          // Preserve draft in state and sync fresh list (walking pages if needed) + project state.
          void refreshCandidateAcrossPages(submitUserId, submitProjectId, deliveryId, {
            silent: true,
          });
          void onRefreshProjectRef.current();
        } else if (kind === 'decided') {
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code: code || 'KNOWLEDGE_CANDIDATE_DECIDED', raw: err },
          }));
          void refreshCandidateAcrossPages(submitUserId, submitProjectId, deliveryId, {
            silent: true,
          });
        } else if (kind === 'archived') {
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code: code || 'PROJECT_ARCHIVED', raw: err },
          }));
          onProjectArchivedDetectedRef.current();
        } else {
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code, raw: err },
          }));
          if (code === 'NOT_FOUND') {
            void loadCandidates(submitUserId, submitProjectId, {
              preservePagination: true,
              silent: true,
            });
          }
        }
      }
    } finally {
      inFlightMutationsRef.current.delete(flightKey);
      if (
        mountedRef.current &&
        currentUserIdRef.current === submitUserId &&
        currentProjectIdRef.current === submitProjectId
      ) {
        setSubmittingByDeliveryId((prev) => {
          if (!(deliveryId in prev)) return prev;
          const next = { ...prev };
          delete next[deliveryId];
          return next;
        });
      }
    }
  };

  const handleApproveCandidate = async (candidate: ProjectKnowledgeCandidate) => {
    if (
      archived ||
      !canApproveKnowledgeCandidate(candidate, archived) ||
      submittingByDeliveryId[candidate.deliveryId]
    ) {
      return;
    }
    const draft = getOrSeedDraft(candidate);
    const validationCode = validateApproveProjectKnowledgeCandidateInput({
      title: draft.title,
      body: draft.body,
    });
    if (validationCode) {
      setValidationErrorByDeliveryId((prev) => ({
        ...prev,
        [candidate.deliveryId]: validationCode,
      }));
      return;
    }
    const payload = buildApproveProjectKnowledgeCandidatePayload({
      title: draft.title,
      body: draft.body,
    });
    await executeApprove(candidate.deliveryId, payload);
  };

  const handleRetryPendingApprove = async (deliveryId: string) => {
    if (archived || submittingByDeliveryId[deliveryId]) return;
    const pending = pendingActionByDeliveryId[deliveryId];
    if (!pending || pending.kind !== 'approve') return;
    await executeApprove(deliveryId, pending.payload);
  };

  const executeReject = async (deliveryId: string) => {
    const submitUserId = userId;
    const submitProjectId = projectId;
    const flightKey = `${submitUserId}::${submitProjectId}::${deliveryId}`;
    if (inFlightMutationsRef.current.has(flightKey)) {
      return;
    }
    inFlightMutationsRef.current.add(flightKey);

    setSubmittingByDeliveryId((prev) => ({ ...prev, [deliveryId]: 'reject' }));
    setValidationErrorByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });
    setCardErrorByDeliveryId((prev) => {
      if (!(deliveryId in prev)) return prev;
      const next = { ...prev };
      delete next[deliveryId];
      return next;
    });

    // Persist pending rejection before network dispatch so even a mid-flight reload can replay `{}` safely.
    if (submitUserId && typeof window !== 'undefined') {
      try {
        upsertPendingKnowledgeCandidateAction(
          window.sessionStorage,
          submitUserId,
          submitProjectId,
          deliveryId,
          { kind: 'reject', uncertain: true },
        );
      } catch {
        // Restricted storage must not block submission.
      }
    }

    try {
      const updated = await rejectProjectKnowledgeCandidate(submitProjectId, deliveryId);

      // Always clear persisted pending action on success even if user switched projects mid-flight.
      if (submitUserId && typeof window !== 'undefined') {
        try {
          removePendingKnowledgeCandidateAction(
            window.sessionStorage,
            submitUserId,
            submitProjectId,
            deliveryId,
          );
        } catch {
          // Best-effort storage cleanup.
        }
      }

      if (
        !mountedRef.current ||
        currentUserIdRef.current !== submitUserId ||
        currentProjectIdRef.current !== submitProjectId
      ) {
        return;
      }

      setCandidates((prev) => replaceKnowledgeCandidateByDeliveryId(prev, updated));
      setPendingActionByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setCardErrorByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setOpenEditorsByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setDraftsByDeliveryId((prev) => {
        if (!(deliveryId in prev)) return prev;
        const next = { ...prev };
        delete next[deliveryId];
        return next;
      });
      setSessionNoticeByDeliveryId((prev) => ({
        ...prev,
        [deliveryId]: { kind: 'rejected' },
      }));
    } catch (err) {
      const kind = classifyKnowledgeCandidateMutationError(err);
      const code = extractKnowledgeCandidateErrorCode(err);

      if (submitUserId && typeof window !== 'undefined') {
        try {
          if (kind === 'uncertain') {
            upsertPendingKnowledgeCandidateAction(
              window.sessionStorage,
              submitUserId,
              submitProjectId,
              deliveryId,
              { kind: 'reject', uncertain: true },
            );
          } else {
            removePendingKnowledgeCandidateAction(
              window.sessionStorage,
              submitUserId,
              submitProjectId,
              deliveryId,
            );
          }
        } catch {
          // Restricted storage must not block error rendering.
        }
      }

      if (
        !mountedRef.current ||
        currentUserIdRef.current !== submitUserId ||
        currentProjectIdRef.current !== submitProjectId
      ) {
        return;
      }

      if (kind === 'uncertain') {
        setPendingActionByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: { kind: 'reject', uncertain: true },
        }));
        setCardErrorByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: { code, raw: err },
        }));
      } else {
        setPendingActionByDeliveryId((prev) => {
          if (!(deliveryId in prev)) return prev;
          const next = { ...prev };
          delete next[deliveryId];
          return next;
        });

        if (kind === 'stale') {
          setCandidates((prev) =>
            prev.map((item) =>
              item.deliveryId === deliveryId ? { ...item, current: false } : item,
            ),
          );
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code: code || 'KNOWLEDGE_CANDIDATE_STALE', raw: err },
          }));
          void refreshCandidateAcrossPages(submitUserId, submitProjectId, deliveryId, {
            silent: true,
          });
          void onRefreshProjectRef.current();
        } else if (kind === 'decided') {
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code: code || 'KNOWLEDGE_CANDIDATE_DECIDED', raw: err },
          }));
          void refreshCandidateAcrossPages(submitUserId, submitProjectId, deliveryId, {
            silent: true,
          });
        } else if (kind === 'archived') {
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code: code || 'PROJECT_ARCHIVED', raw: err },
          }));
          onProjectArchivedDetectedRef.current();
        } else {
          setCardErrorByDeliveryId((prev) => ({
            ...prev,
            [deliveryId]: { code, raw: err },
          }));
          if (code === 'NOT_FOUND') {
            void loadCandidates(submitUserId, submitProjectId, {
              preservePagination: true,
              silent: true,
            });
          }
        }
      }
    } finally {
      inFlightMutationsRef.current.delete(flightKey);
      if (
        mountedRef.current &&
        currentUserIdRef.current === submitUserId &&
        currentProjectIdRef.current === submitProjectId
      ) {
        setSubmittingByDeliveryId((prev) => {
          if (!(deliveryId in prev)) return prev;
          const next = { ...prev };
          delete next[deliveryId];
          return next;
        });
      }
    }
  };

  const handleRejectCandidate = async (candidate: ProjectKnowledgeCandidate) => {
    if (
      archived ||
      !canRejectKnowledgeCandidate(candidate, archived) ||
      submittingByDeliveryId[candidate.deliveryId]
    ) {
      return;
    }
    await executeReject(candidate.deliveryId);
  };

  const handleRetryPendingReject = async (deliveryId: string) => {
    if (archived || submittingByDeliveryId[deliveryId]) return;
    const pending = pendingActionByDeliveryId[deliveryId];
    if (!pending || pending.kind !== 'reject') return;
    await executeReject(deliveryId);
  };

  // --- Derived counts & filtered list ---

  const counts = useMemo(() => countKnowledgeCandidates(candidates), [candidates]);

  const filteredCandidates = useMemo(
    () =>
      filterKnowledgeCandidates(candidates, {
        bucket: bucketFilter,
        taskId: onlySelectedTask ? selectedTaskId : undefined,
        requirementId: onlySelectedRequirement ? selectedRequirementId : undefined,
      }),
    [
      bucketFilter,
      candidates,
      onlySelectedRequirement,
      onlySelectedTask,
      selectedRequirementId,
      selectedTaskId,
    ],
  );

  return (
    <section
      className="work-section-card overflow-hidden"
      data-testid="work-knowledge-candidates-section"
    >
      {/* Section Header */}
      <div className="px-4 py-3 border-b border-border space-y-2.5 bg-muted/25">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="h-4 w-4 text-muted-foreground shrink-0" />
            <h2 className="text-sm font-semibold">{kt.sectionTitle}</h2>
            {!unsupported && (
              <span className="work-badge work-badge-version py-0">{candidates.length}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="work-icon-btn h-8 w-8 text-muted-foreground"
              onClick={handleRefreshCandidates}
              disabled={loading}
              aria-label={kt.refresh}
              title={kt.refresh}
              data-testid="work-kc-refresh-btn"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            </Button>
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">{kt.sectionSubtitle}</p>

        {/* Status Bucket & Contextual Filter Pills */}
        {!unsupported && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all' as const, label: kt.filterAll, count: counts.all },
                {
                  id: 'pending_current' as const,
                  label: kt.buckets.pending_current,
                  count: counts.pendingCurrent,
                },
                {
                  id: 'pending_stale' as const,
                  label: kt.buckets.pending_stale,
                  count: counts.pendingStale,
                },
                {
                  id: 'approved' as const,
                  label: kt.buckets.approved,
                  count: counts.approved,
                },
                {
                  id: 'rejected' as const,
                  label: kt.buckets.rejected,
                  count: counts.rejected,
                },
              ] as const
            ).map((pill) => {
              const active = bucketFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setBucketFilter(pill.id)}
                  data-testid={`work-kc-filter-${pill.id}`}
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

            {selectedTaskId && (
              <button
                type="button"
                aria-pressed={onlySelectedTask}
                onClick={() => setOnlySelectedTask((prev) => !prev)}
                data-testid="work-kc-filter-selected-task"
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

            {selectedRequirementId && (
              <button
                type="button"
                aria-pressed={onlySelectedRequirement}
                onClick={() => setOnlySelectedRequirement((prev) => !prev)}
                data-testid="work-kc-filter-selected-req"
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
          </div>
        )}
      </div>

      {/* Older-Hub Absent Endpoint Graceful Notice */}
      {unsupported ? (
        <div className="p-4">
          <div
            role="status"
            data-testid="work-kc-unavailable"
            className="work-alert-muted rounded-lg px-3.5 py-3 flex items-start gap-2.5 text-xs"
          >
            <BookOpen className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 space-y-1">
              <div className="font-semibold text-foreground">{kt.unsupportedTitle}</div>
              <p className="leading-relaxed">{kt.unsupportedDescription}</p>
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
                data-testid="work-kc-archived-notice"
                className="work-alert-muted rounded-lg px-3 py-2.5 flex items-start gap-2 text-xs"
              >
                <Archive className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium text-foreground">{kt.archivedReadOnlyTitle}</div>
                  <p className="leading-relaxed">{kt.archivedReadOnlyDescription}</p>
                </div>
              </div>
            </div>
          )}

          {/* List Load Error */}
          {listError && (
            <div className="p-4">
              <KnowledgeCandidateErrorAlert
                error={listError}
                kt={kt}
                testId="work-kc-error"
                retryTestId="work-kc-error-retry-btn"
                onRetry={handleRefreshCandidates}
                retryDisabled={loading}
              />
            </div>
          )}

          {/* Candidate Cards List */}
          <div className="divide-y divide-border" data-testid="work-kc-list">
            {loading && candidates.length === 0 ? (
              <div className="px-4 py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>{kt.loading}</span>
              </div>
            ) : candidates.length === 0 ? (
              <div className="px-4 py-8 text-center space-y-1.5">
                <div className="text-sm font-medium text-foreground">
                  {kt.emptyCandidatesTitle}
                </div>
                <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                  {kt.emptyCandidatesDescription}
                </p>
              </div>
            ) : filteredCandidates.length === 0 ? (
              <div className="px-4 py-6 text-center space-y-1">
                <div className="text-xs font-medium text-foreground">{kt.emptyFilteredTitle}</div>
                <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                  {kt.emptyFilteredDescription}
                </p>
              </div>
            ) : (
              filteredCandidates.map((candidate) => {
                const deliveryId = candidate.deliveryId;
                const bucket = classifyKnowledgeCandidateBucket(candidate);
                const linkedReq = candidate.requirementId
                  ? requirementsById.get(candidate.requirementId) ?? null
                  : null;
                const acceptedFormatted =
                  candidate.acceptedAt > 0
                    ? formatWorkTimestamp(candidate.acceptedAt, language)
                    : '';
                const decidedFormatted =
                  candidate.decidedAt && candidate.decidedAt > 0
                    ? formatWorkTimestamp(candidate.decidedAt, language)
                    : '';
                const submitting = submittingByDeliveryId[deliveryId] ?? null;
                const cardError = cardErrorByDeliveryId[deliveryId] ?? null;
                const validationCode = validationErrorByDeliveryId[deliveryId] ?? null;
                const validationMessage = describeProjectKnowledgeCandidateValidation(
                  validationCode,
                  kt,
                );
                const pendingAction = pendingActionByDeliveryId[deliveryId] ?? null;
                const sessionNotice = sessionNoticeByDeliveryId[deliveryId] ?? null;
                const copiedSha = Boolean(copiedShaByDeliveryId[deliveryId]);

                const existingDraft = draftsByDeliveryId[deliveryId] ?? null;
                const editorOpen = Boolean(openEditorsByDeliveryId[deliveryId]);
                const activeDraft =
                  editorOpen && bucket === 'pending_current' && !archived
                    ? getOrSeedDraft(candidate)
                    : existingDraft;
                const draftDirty = isKnowledgeCandidateDraftDirty(activeDraft);
                const titleBytes = activeDraft ? utf8ByteLength(activeDraft.title.trim()) : 0;
                const bodyBytes = activeDraft ? utf8ByteLength(activeDraft.body.trim()) : 0;

                const showPendingApproveBanner = Boolean(
                  !archived &&
                    bucket === 'pending_current' &&
                    pendingAction?.uncertain &&
                    pendingAction.kind === 'approve',
                );
                const showPendingRejectBanner = Boolean(
                  !archived &&
                    candidate.state === 'pending' &&
                    pendingAction?.uncertain &&
                    pendingAction.kind === 'reject',
                );
                const pendingApproveDraftChanged = Boolean(
                  showPendingApproveBanner &&
                    pendingAction?.kind === 'approve' &&
                    activeDraft &&
                    !isDraftMatchingPendingApproval(activeDraft, pendingAction),
                );
                const showPreservedStaleDraft = Boolean(
                  bucket === 'pending_stale' &&
                    existingDraft &&
                    isKnowledgeCandidateDraftDirty(existingDraft),
                );

                return (
                  <article
                    key={deliveryId}
                    data-testid={`work-kc-card-${deliveryId}`}
                    data-candidate-state={candidate.state}
                    data-candidate-bucket={bucket}
                    data-candidate-current={String(candidate.current)}
                    className="work-kc-card px-4 py-4 space-y-3"
                  >
                    {/* Card Header: Task/Delivery Title + Semantic Badges */}
                    <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="text-sm font-semibold text-foreground break-words">
                            {candidate.taskTitle || candidate.taskId || deliveryId}
                          </span>
                        </div>
                        {acceptedFormatted && (
                          <div className="inline-flex items-center gap-1 text-[11px] text-muted-foreground work-tabular">
                            <Clock className="h-3 w-3 shrink-0" />
                            <span>
                              {kt.acceptedAtLabel}: {acceptedFormatted}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 max-w-full min-w-0">
                        <span
                          data-testid={`work-kc-status-${deliveryId}`}
                          className={cn('work-badge', candidateBucketBadgeClass(bucket))}
                        >
                          {bucket === 'approved' && <CheckCircle2 className="h-3 w-3 shrink-0" />}
                          {bucket === 'pending_stale' && (
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                          )}
                          {bucket === 'rejected' && <Ban className="h-3 w-3 shrink-0" />}
                          <span>{describeKnowledgeCandidateBucket(bucket, kt)}</span>
                        </span>

                        <span
                          data-testid={`work-kc-freshness-${deliveryId}`}
                          className={cn(
                            'work-badge',
                            candidate.current
                              ? 'work-badge-version'
                              : 'work-badge-stale-version',
                          )}
                        >
                          {candidate.current ? kt.currentBadge : kt.staleBadge}
                        </span>

                        {bucket === 'pending_current' && !archived && (
                          <span
                            data-testid={`work-kc-proposal-badge-${deliveryId}`}
                            className="work-badge work-badge-kc-proposal"
                          >
                            {kt.proposalBadge}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Immutable Source Citations Block (always read-only across ALL states) */}
                    <div
                      data-testid={`work-kc-citations-${deliveryId}`}
                      className="work-kc-citations p-3 space-y-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                          <span>{kt.provenanceHeading}</span>
                        </span>
                        <span
                          data-testid={`work-kc-delivery-id-${deliveryId}`}
                          className="work-badge work-badge-delivery py-0 max-w-full"
                        >
                          <Inbox className="h-3 w-3 shrink-0" />
                          <span className="work-code-wrap">{deliveryId}</span>
                        </span>
                      </div>

                      {/* Primary Navigation Citations: Task + Delivery, Requirement + Version, Orchestration Run */}
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={() => onSelectTask(candidate.taskId, deliveryId)}
                          data-testid={`work-kc-task-link-${deliveryId}`}
                          title={`${candidate.taskTitle || candidate.taskId} (${deliveryId})`}
                          className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Inbox className="h-3.5 w-3.5 shrink-0 text-primary" />
                          <span className="min-w-0 break-words text-left">
                            {candidate.taskTitle || candidate.taskId}
                          </span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            · {kt.openDeliveryButton}
                          </span>
                        </button>

                        {candidate.requirementId ? (
                          <button
                            type="button"
                            onClick={() => onSelectRequirement(candidate.requirementId!)}
                            data-testid={`work-kc-req-link-${deliveryId}`}
                            title={`${linkedReq ? linkedReq.title : candidate.requirementId} (${kt.versionPrefix}${candidate.requirementVersion})`}
                            className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 break-words text-left">
                              {linkedReq ? linkedReq.title : candidate.requirementId}
                            </span>
                            <span className="work-badge work-badge-version py-0 shrink-0">
                              {kt.versionPrefix}
                              {candidate.requirementVersion}
                            </span>
                          </button>
                        ) : (
                          <span className="work-badge work-badge-standalone">
                            {kt.standaloneVersionLabel}
                          </span>
                        )}

                        {candidate.runId && (
                          <a
                            href={orchestrationRunPath(candidate.runId)}
                            onClick={(event) =>
                              handleSpaLinkClick(event, orchestrationRunPath(candidate.runId))
                            }
                            data-testid={`work-kc-run-link-${deliveryId}`}
                            className="work-action-link inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 py-1.5 text-xs font-medium text-secondary-foreground hover:bg-secondary/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                            <span className="shrink-0">{kt.openRunButton}:</span>
                            <span className="work-code-wrap">{candidate.runId}</span>
                          </a>
                        )}
                      </div>

                      {/* Verified Facts Grid: Git SHA + Copy, Prompt Seq, Evidence Seq, Source Digest */}
                      <div className="work-kc-citation-grid pt-1 border-t border-border/70">
                        <div className="work-kc-citation-cell col-span-full">
                          <span className="text-[11px] text-muted-foreground">
                            {kt.gitHeadLabel}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="inline-flex items-start gap-1 min-w-0 flex-1 text-foreground">
                              <GitCommitHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              <code
                                data-testid={`work-kc-git-head-${deliveryId}`}
                                className="work-code-wrap text-[11px]"
                              >
                                {candidate.gitHead}
                              </code>
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 gap-1 border border-border bg-background text-[11px] shrink-0"
                              onClick={() => {
                                void handleCopySha(deliveryId, candidate.gitHead);
                              }}
                              data-testid={`work-kc-copy-sha-${deliveryId}`}
                            >
                              {copiedSha ? (
                                <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              <span>{copiedSha ? kt.copiedShaButton : kt.copyShaButton}</span>
                            </Button>
                          </div>
                        </div>

                        <div className="work-kc-citation-cell">
                          <span className="text-[11px] text-muted-foreground">
                            {kt.promptSeqLabel}
                          </span>
                          <div>
                            <code
                              data-testid={`work-kc-prompt-seq-${deliveryId}`}
                              className="work-badge work-badge-version work-mono py-0"
                            >
                              #{candidate.promptSeq}
                            </code>
                          </div>
                        </div>

                        <div className="work-kc-citation-cell">
                          <span className="text-[11px] text-muted-foreground">
                            {kt.evidenceSeqLabel}
                          </span>
                          <div>
                            <code
                              data-testid={`work-kc-evidence-seq-${deliveryId}`}
                              className="work-badge work-badge-version work-mono py-0"
                            >
                              #{candidate.evidenceSeq}
                            </code>
                          </div>
                        </div>

                        {candidate.sourceDigest && (
                          <div className="work-kc-citation-cell col-span-full">
                            <span className="text-[11px] text-muted-foreground">
                              {kt.sourceDigestLabel}
                            </span>
                            <code
                              data-testid={`work-kc-source-digest-${deliveryId}`}
                              className="work-code-wrap text-[11px] text-foreground"
                            >
                              {candidate.sourceDigest}
                            </code>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* State 1: Approved (Owner-Approved Project Knowledge — never show proposal form) */}
                    {candidate.state === 'approved' && (
                      <div className="space-y-2">
                        {sessionNotice?.kind === 'approved' && (
                          <div
                            role="status"
                            data-testid={`work-kc-session-approved-${deliveryId}`}
                            className="work-alert-green rounded-lg px-3 py-2.5 flex items-start justify-between gap-2 text-xs"
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                              <div className="min-w-0 space-y-0.5">
                                <div className="font-medium">{kt.approvedSuccessNotice}</div>
                                <div className="text-[11px] opacity-90 break-words">
                                  {language === 'zh' ? '已提交标题' : 'Submitted title'}:{' '}
                                  <span className="font-medium">{sessionNotice.title}</span>
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setSessionNoticeByDeliveryId((prev) => {
                                  const next = { ...prev };
                                  delete next[deliveryId];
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

                        <div
                          data-testid={`work-kc-approved-banner-${deliveryId}`}
                          className="work-alert-green rounded-lg p-3 space-y-2 text-xs"
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="font-semibold">{kt.approvedBannerTitle}</div>
                              <p className="leading-relaxed opacity-90">
                                {kt.approvedBannerDescription}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 border-t border-current/15 text-[11px]">
                            {candidate.entryId && (
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span className="opacity-85">{kt.knowledgeEntryIdLabel}:</span>
                                <code
                                  data-testid={`work-kc-entry-id-${deliveryId}`}
                                  className="work-error-code-pill"
                                >
                                  {candidate.entryId}
                                </code>
                              </div>
                            )}
                            {decidedFormatted && (
                              <span
                                data-testid={`work-kc-decided-at-${deliveryId}`}
                                className="work-tabular opacity-90"
                              >
                                {kt.decidedAtLabel}: {decidedFormatted}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* State 2: Rejected (No Project Knowledge Created — never show proposal form) */}
                    {candidate.state === 'rejected' && (
                      <div className="space-y-2">
                        {sessionNotice?.kind === 'rejected' && (
                          <div
                            role="status"
                            data-testid={`work-kc-session-rejected-${deliveryId}`}
                            className="work-alert-muted rounded-lg px-3 py-2 flex items-start justify-between gap-2 text-xs"
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <Ban className="mt-0.5 h-4 w-4 shrink-0" />
                              <span className="leading-relaxed text-foreground">
                                {kt.rejectedSuccessNotice}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setSessionNoticeByDeliveryId((prev) => {
                                  const next = { ...prev };
                                  delete next[deliveryId];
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

                        <div
                          data-testid={`work-kc-rejected-banner-${deliveryId}`}
                          className="work-alert-muted rounded-lg p-3 space-y-1.5 text-xs"
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <Ban className="mt-0.5 h-4 w-4 shrink-0" />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="font-semibold text-foreground">
                                {kt.rejectedBannerTitle}
                              </div>
                              <p className="leading-relaxed">{kt.rejectedBannerDescription}</p>
                            </div>
                          </div>
                          {decidedFormatted && (
                            <div
                              data-testid={`work-kc-decided-at-${deliveryId}`}
                              className="work-tabular text-[11px] pt-1 border-t border-border/80"
                            >
                              {kt.decidedAtLabel}: {decidedFormatted}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* State 3: Stale Pending (Requirement Version Moved Ahead) */}
                    {bucket === 'pending_stale' && (
                      <div className="space-y-2.5">
                        <div
                          role="status"
                          data-testid={`work-kc-stale-banner-${deliveryId}`}
                          className="work-alert-amber rounded-lg p-3 space-y-2.5 text-xs"
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="font-semibold">{kt.staleBannerTitle}</div>
                              <p className="leading-relaxed opacity-90">
                                {kt.staleBannerDescription}
                              </p>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              className="gap-1.5"
                              onClick={() => handleStaleRefresh(deliveryId)}
                              disabled={loading}
                              data-testid={`work-kc-stale-refresh-${deliveryId}`}
                            >
                              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                              <span>{kt.refresh}</span>
                            </Button>
                          </div>
                        </div>

                        {/* Preserved dirty local draft if candidate became stale mid-edit */}
                        {showPreservedStaleDraft && existingDraft && (
                          <div
                            data-testid={`work-kc-preserved-draft-${deliveryId}`}
                            className="work-kc-preserved-draft p-3 space-y-2 text-xs"
                          >
                            <div className="space-y-0.5">
                              <div className="font-semibold text-foreground">
                                {language === 'zh'
                                  ? '已保留的本地草稿（只读）'
                                  : 'Preserved local draft (read-only)'}
                              </div>
                              <p className="text-[11px] leading-relaxed text-muted-foreground">
                                {language === 'zh'
                                  ? '候选变为过期状态后，你编辑过的标题和正文仍完整保留，方便核对或复制。'
                                  : 'Your edited title and body were preserved when this candidate became stale so you can review or copy them.'}
                              </p>
                            </div>
                            <div className="space-y-1">
                              <div className="text-[11px] font-medium text-muted-foreground">
                                {kt.titleLabel}
                              </div>
                              <div className="rounded border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground break-words">
                                {existingDraft.title}
                              </div>
                            </div>
                            <div className="space-y-1">
                              <div className="text-[11px] font-medium text-muted-foreground">
                                {kt.bodyLabel}
                              </div>
                              <pre className="work-spec-body rounded border border-border bg-background px-2.5 py-2 text-xs text-foreground font-sans">
                                {existingDraft.body}
                              </pre>
                            </div>
                          </div>
                        )}

                        {!archived && (
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              className="gap-1.5"
                              disabled
                              title={kt.approveBlockedStaleHint}
                              data-testid={`work-kc-approve-btn-${deliveryId}`}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>{kt.approveButton}</span>
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              className="gap-1.5"
                              onClick={() => {
                                void handleRejectCandidate(candidate);
                              }}
                              disabled={Boolean(submitting)}
                              data-testid={`work-kc-reject-btn-${deliveryId}`}
                            >
                              {submitting === 'reject' ? (
                                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Ban className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {submitting === 'reject'
                                  ? kt.rejectingButton
                                  : kt.rejectStaleButton}
                              </span>
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Uncertain Retry Banner (Approve or Reject) */}
                    {(showPendingApproveBanner || showPendingRejectBanner) && pendingAction && (
                      <div
                        role="status"
                        data-testid={`work-kc-uncertain-banner-${deliveryId}`}
                        className="work-alert-amber rounded-lg p-3 space-y-2.5 text-xs"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="font-semibold">
                              {pendingAction.kind === 'approve'
                                ? kt.pendingApproveUncertainTitle
                                : kt.pendingRejectUncertainTitle}
                            </div>
                            <p className="leading-relaxed opacity-90">
                              {pendingAction.kind === 'approve'
                                ? kt.pendingApproveUncertainDescription
                                : kt.pendingRejectUncertainDescription}
                            </p>
                            {pendingAction.kind === 'approve' && (
                              <div className="text-[11px] break-words pt-0.5">
                                <span className="opacity-85">
                                  {language === 'zh' ? '已捕获标题' : 'Captured title'}:{' '}
                                </span>
                                <span className="font-medium">{pendingAction.payload.title}</span>
                              </div>
                            )}
                            {pendingApproveDraftChanged && (
                              <p className="text-[11px] font-medium leading-relaxed pt-0.5">
                                {kt.pendingApproveDraftChangedNote}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {pendingAction.kind === 'approve' ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              className="gap-1.5"
                              onClick={() => {
                                void handleRetryPendingApprove(deliveryId);
                              }}
                              disabled={Boolean(submitting)}
                              data-testid={`work-kc-retry-approve-${deliveryId}`}
                            >
                              <RefreshCw
                                className={cn(
                                  'h-3.5 w-3.5',
                                  submitting === 'approve' && 'animate-spin',
                                )}
                              />
                              <span>
                                {submitting === 'approve'
                                  ? kt.approvingButton
                                  : kt.retryApproveButton}
                              </span>
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              className="gap-1.5"
                              onClick={() => {
                                void handleRetryPendingReject(deliveryId);
                              }}
                              disabled={Boolean(submitting)}
                              data-testid={`work-kc-retry-reject-${deliveryId}`}
                            >
                              <RefreshCw
                                className={cn(
                                  'h-3.5 w-3.5',
                                  submitting === 'reject' && 'animate-spin',
                                )}
                              />
                              <span>
                                {submitting === 'reject'
                                  ? kt.rejectingButton
                                  : kt.retryRejectButton}
                              </span>
                            </Button>
                          )}

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDismissPendingAction(deliveryId)}
                            disabled={Boolean(submitting)}
                            data-testid={`work-kc-dismiss-pending-${deliveryId}`}
                          >
                            <span>{kt.dismissPendingButton}</span>
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* Per-Card Error Alert (409 STALE, 409 DECIDED, 409 ARCHIVED, 400, network, 5xx) */}
                    {cardError && (
                      <KnowledgeCandidateErrorAlert
                        error={cardError}
                        kt={kt}
                        testId={`work-kc-card-error-${deliveryId}`}
                        onRetry={
                          cardError.code === 'KNOWLEDGE_CANDIDATE_STALE' ||
                          cardError.code === 'KNOWLEDGE_CANDIDATE_DECIDED'
                            ? () => handleStaleRefresh(deliveryId)
                            : undefined
                        }
                        retryDisabled={loading}
                        retryLabel={kt.conflictRefreshButton}
                        onDismiss={() =>
                          setCardErrorByDeliveryId((prev) => {
                            const next = { ...prev };
                            delete next[deliveryId];
                            return next;
                          })
                        }
                        dismissLabel={wt.deepLinkDismiss}
                      />
                    )}

                    {/* State 4: Pending Current (Actionable Proposal Draft — hidden on archived projects) */}
                    {bucket === 'pending_current' && !archived && (
                      <div className="space-y-2.5">
                        <div
                          data-testid={`work-kc-proposal-banner-${deliveryId}`}
                          className="work-alert-proposal rounded-lg px-3 py-2.5 flex flex-wrap items-start justify-between gap-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="font-semibold">{kt.proposalBannerTitle}</div>
                            <p className="text-[11px] leading-relaxed opacity-90">
                              {kt.proposalBannerDescription}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 max-w-full min-w-0">
                            <Button
                              type="button"
                              variant={editorOpen ? 'secondary' : 'primary'}
                              size="sm"
                              className="gap-1.5"
                              onClick={() => handleToggleEditor(candidate)}
                              aria-expanded={editorOpen}
                              data-testid={`work-kc-toggle-editor-${deliveryId}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>
                                {editorOpen
                                  ? language === 'zh'
                                    ? '收起提案编辑'
                                    : 'Hide proposal editor'
                                  : language === 'zh'
                                    ? '审阅并编辑提案'
                                    : 'Review & edit proposal'}
                              </span>
                              {editorOpen ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </Button>

                            {!editorOpen && (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="gap-1.5"
                                onClick={() => {
                                  void handleRejectCandidate(candidate);
                                }}
                                disabled={Boolean(submitting)}
                                data-testid={`work-kc-reject-btn-${deliveryId}`}
                              >
                                {submitting === 'reject' ? (
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Ban className="h-3.5 w-3.5" />
                                )}
                                <span>
                                  {submitting === 'reject' ? kt.rejectingButton : kt.rejectButton}
                                </span>
                              </Button>
                            )}
                          </div>
                        </div>

                        {editorOpen && activeDraft && (
                          <div
                            data-testid={`work-kc-editor-${deliveryId}`}
                            className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold uppercase tracking-wider text-foreground">
                                {kt.editorHeading}
                              </span>
                              <span className="work-badge work-badge-kc-proposal py-0">
                                {kt.proposalBadge}
                              </span>
                            </div>

                            {/* Knowledge Title Field */}
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <label
                                  htmlFor={`work-kc-title-${deliveryId}`}
                                  className="text-xs font-medium text-foreground"
                                >
                                  {kt.titleLabel}
                                </label>
                                <span
                                  className={cn(
                                    'work-tabular text-[11px]',
                                    titleBytes > KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES
                                      ? 'text-destructive font-medium'
                                      : 'text-muted-foreground',
                                  )}
                                >
                                  {titleBytes} / {KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES}{' '}
                                  {kt.bytesUnit}
                                </span>
                              </div>
                              <Input
                                id={`work-kc-title-${deliveryId}`}
                                type="text"
                                value={activeDraft.title}
                                onChange={(event) =>
                                  handleDraftFieldChange(candidate, { title: event.target.value })
                                }
                                placeholder={kt.titlePlaceholder}
                                disabled={Boolean(submitting)}
                                data-testid={`work-kc-title-input-${deliveryId}`}
                                className="h-9 border-border bg-card text-xs"
                              />
                              <p className="text-[11px] text-muted-foreground">
                                {kt.titleLimitHint}
                              </p>
                            </div>

                            {/* Knowledge Body Field */}
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <label
                                  htmlFor={`work-kc-body-${deliveryId}`}
                                  className="text-xs font-medium text-foreground"
                                >
                                  {kt.bodyLabel}
                                </label>
                                <span
                                  className={cn(
                                    'work-tabular text-[11px]',
                                    bodyBytes > KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES
                                      ? 'text-destructive font-medium'
                                      : 'text-muted-foreground',
                                  )}
                                >
                                  {bodyBytes.toLocaleString('en-US')} /{' '}
                                  {KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES.toLocaleString('en-US')}{' '}
                                  {kt.bytesUnit}
                                </span>
                              </div>
                              <textarea
                                id={`work-kc-body-${deliveryId}`}
                                rows={8}
                                value={activeDraft.body}
                                onChange={(event) =>
                                  handleDraftFieldChange(candidate, { body: event.target.value })
                                }
                                placeholder={kt.bodyPlaceholder}
                                disabled={Boolean(submitting)}
                                data-testid={`work-kc-body-input-${deliveryId}`}
                                className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
                              />
                              <p className="text-[11px] text-muted-foreground">
                                {kt.bodyLimitHint}
                              </p>
                            </div>

                            {/* Client-side Validation Error Alert */}
                            {validationMessage && (
                              <div
                                role="alert"
                                data-testid={`work-kc-validation-error-${deliveryId}`}
                                data-error-code={validationCode || ''}
                                className="work-alert-error rounded-md px-3 py-2 flex items-start gap-2 text-xs"
                              >
                                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                                <span className="min-w-0 break-words leading-relaxed">
                                  {validationMessage}
                                </span>
                              </div>
                            )}

                            {/* Explicit Editor Action Footer */}
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="gap-1.5 border border-border text-muted-foreground hover:text-foreground"
                                onClick={() => handleResetDraftToTemplate(candidate)}
                                disabled={!draftDirty || Boolean(submitting)}
                                data-testid={`work-kc-reset-template-${deliveryId}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                <span>{kt.resetTemplateButton}</span>
                              </Button>

                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  className="gap-1.5"
                                  onClick={() => {
                                    void handleRejectCandidate(candidate);
                                  }}
                                  disabled={Boolean(submitting)}
                                  data-testid={`work-kc-reject-btn-${deliveryId}`}
                                >
                                  {submitting === 'reject' ? (
                                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Ban className="h-3.5 w-3.5" />
                                  )}
                                  <span>
                                    {submitting === 'reject'
                                      ? kt.rejectingButton
                                      : kt.rejectButton}
                                  </span>
                                </Button>

                                <Button
                                  type="button"
                                  variant="primary"
                                  size="sm"
                                  className="gap-1.5"
                                  onClick={() => {
                                    void handleApproveCandidate(candidate);
                                  }}
                                  disabled={Boolean(submitting)}
                                  data-testid={`work-kc-approve-btn-${deliveryId}`}
                                >
                                  {submitting === 'approve' ? (
                                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                  )}
                                  <span>
                                    {submitting === 'approve'
                                      ? kt.approvingButton
                                      : kt.approveButton}
                                  </span>
                                </Button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>

          {/* Load More Candidates Pagination */}
          {Boolean(nextBeforeId) && (
            <div className="px-4 py-3 bg-muted/20">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full gap-1.5"
                onClick={() => {
                  void handleLoadMore();
                }}
                disabled={loadingMore}
                data-testid="work-load-more-knowledge-candidates-btn"
              >
                {loadingMore && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {loadingMore ? kt.loadingMoreCandidates : kt.loadMoreCandidates}
                </span>
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
