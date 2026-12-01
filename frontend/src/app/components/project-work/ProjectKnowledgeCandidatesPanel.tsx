import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, BookOpen, RefreshCw } from 'lucide-react';
import type { Language } from '../../lib/types';
import type { Project, Requirement } from '../../lib/projectWork';
import type { ProjectWorkText } from '../../lib/projectWorkI18n';
import {
  applyAuthoritativeKnowledgeCandidateToListState,
  approveProjectKnowledgeCandidate,
  buildApproveProjectKnowledgeCandidatePayload,
  canApproveKnowledgeCandidate,
  canRejectKnowledgeCandidate,
  candidateScopeKey,
  classifyKnowledgeCandidateBucket,
  classifyKnowledgeCandidateMutationError,
  countKnowledgeCandidates,
  createKnowledgeCandidateDraft,
  extractAuthoritativeCandidateFromConflictError,
  extractKnowledgeCandidateErrorCode,
  filterKnowledgeCandidates,
  getPendingKnowledgeCandidateStorageGeneration,
  hasPendingKnowledgeCandidateAction,
  isKnowledgeCandidateDraftDirty,
  isProjectKnowledgeCandidatesUnsupportedError,
  listProjectKnowledgeCandidates,
  loadPendingKnowledgeCandidateActionsForProject,
  pruneDraftOnCandidateTransition,
  reconcileKnowledgeCandidateLoadMore,
  reconcileKnowledgeCandidatePage1,
  reconcileKnowledgeCandidateWalkedPage,
  reconcileUncertainPendingKnowledgeCandidateAction,
  rejectProjectKnowledgeCandidate,
  removePendingKnowledgeCandidateAction,
  removePendingKnowledgeCandidateActionIfCurrent,
  reseedPristineKnowledgeCandidateDraft,
  updateKnowledgeCandidateDraft,
  upsertPendingKnowledgeCandidateAction,
  validateApproveProjectKnowledgeCandidateInput,
  type ApproveProjectKnowledgeCandidatePayload,
  type KnowledgeCandidateBucket,
  type KnowledgeCandidateDraft,
  type PendingKnowledgeCandidateAction,
  type ProjectKnowledgeCandidate,
  type ProjectKnowledgeCandidateListState,
  type ProjectKnowledgeCandidateValidationCode,
} from '../../lib/projectKnowledgeCandidates';
import { projectKnowledgeCandidatesText } from '../../lib/projectKnowledgeCandidatesI18n';
import { cn, copyText } from '../../lib/utils';
import { Button } from '../ui';
import {
  KnowledgeCandidateErrorAlert,
  type CandidateErrorState,
} from './KnowledgeCandidateErrorAlert';
import {
  KnowledgeCandidateCard,
  type SessionDecisionNotice,
} from './KnowledgeCandidateCard';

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

type CandidateMutationRequest =
  | { kind: 'approve'; payload: ApproveProjectKnowledgeCandidatePayload }
  | { kind: 'reject' };

const EMPTY_LIST: ProjectKnowledgeCandidate[] = [];
const EMPTY_DRAFTS: Record<string, KnowledgeCandidateDraft> = {};
const EMPTY_FLAGS: Record<string, boolean> = {};
const EMPTY_SUBMITTING: Record<string, 'approve' | 'reject'> = {};
const EMPTY_VALIDATION: Record<string, ProjectKnowledgeCandidateValidationCode> = {};
const EMPTY_CARD_ERRORS: Record<string, CandidateErrorState> = {};
const EMPTY_PENDING: Record<string, PendingKnowledgeCandidateAction> = {};
const EMPTY_NOTICES: Record<string, SessionDecisionNotice> = {};

function isAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError',
  );
}

function deleteKeyFromRecord<T>(prev: Record<string, T>, key: string): Record<string, T> {
  if (!(key in prev)) return prev;
  const next = { ...prev };
  delete next[key];
  return next;
}

function removeKeysFromRecord<T>(
  prev: Record<string, T>,
  keys: ReadonlySet<string>,
): Record<string, T> {
  if (keys.size === 0) return prev;
  let changed = false;
  const next: Record<string, T> = { ...prev };
  for (const key of keys) {
    if (key in next) {
      delete next[key];
      changed = true;
    }
  }
  return changed ? next : prev;
}

function isConflictErrorCode(code: string | undefined): boolean {
  return code === 'KNOWLEDGE_CANDIDATE_STALE' || code === 'KNOWLEDGE_CANDIDATE_DECIDED';
}

function getSessionStorageSafe(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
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
  const scopeKey = candidateScopeKey(userId, projectId);

  // Synchronous latest-value refs keep async handlers & loadCandidates referentially stable so
  // language/theme/typing/filter rerenders NEVER issue redundant GET /knowledge-candidates requests.
  const mountedRef = useRef(true);
  const currentScopeKeyRef = useRef(scopeKey);
  currentScopeKeyRef.current = scopeKey;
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
  const resetGenRef = useRef(0);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const loadMoreReqGenRef = useRef(0);
  const activeLoadMoreCursorRef = useRef<string | null>(null);
  const walkAbortRef = useRef<AbortController | null>(null);
  const inFlightMutationsRef = useRef<Set<string>>(new Set());
  const prevScopeKeyRef = useRef('');
  const autoOpenedForProjectRef = useRef(false);
  const copiedShaTimersRef = useRef<Map<string, number>>(new Map());

  // Scope tracking ensures zero 1st-render state bleed when switching projects or accounts.
  const [activeScopeKey, setActiveScopeKey] = useState(scopeKey);
  const isScopeSynced = activeScopeKey === scopeKey;

  // Atomic list + pagination state so candidates & nextBeforeId never drift out of sync.
  const [listState, setListState] = useState<ProjectKnowledgeCandidateListState>({
    candidates: [],
    nextBeforeId: '',
  });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<CandidateErrorState | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  const listStateRef = useRef(listState);
  listStateRef.current = listState;

  // Filter state
  const [bucketFilter, setBucketFilter] = useState<CandidateBucketFilter>('all');
  const [onlySelectedTask, setOnlySelectedTask] = useState(false);
  const [onlySelectedRequirement, setOnlySelectedRequirement] = useState(false);

  // Per-candidate drafts, open editors, mutations, uncertain retries, locks & notices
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
  const [decidedLockByDeliveryId, setDecidedLockByDeliveryId] = useState<Record<string, boolean>>(
    {},
  );
  const [sessionNoticeByDeliveryId, setSessionNoticeByDeliveryId] = useState<
    Record<string, SessionDecisionNotice>
  >({});
  const [copiedShaByDeliveryId, setCopiedShaByDeliveryId] = useState<Record<string, boolean>>({});

  const draftsRef = useRef(draftsByDeliveryId);
  draftsRef.current = draftsByDeliveryId;
  const openEditorsRef = useRef(openEditorsByDeliveryId);
  openEditorsRef.current = openEditorsByDeliveryId;
  const submittingRef = useRef(submittingByDeliveryId);
  submittingRef.current = submittingByDeliveryId;
  const pendingActionsRef = useRef(pendingActionByDeliveryId);
  pendingActionsRef.current = pendingActionByDeliveryId;
  const decidedLocksRef = useRef(decidedLockByDeliveryId);
  decidedLocksRef.current = decidedLockByDeliveryId;

  // Unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      walkAbortRef.current?.abort();
      walkAbortRef.current = null;
      activeLoadMoreCursorRef.current = null;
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

  const collectInFlightDeliveryIds = useCallback((targetScopeKey: string): Set<string> => {
    const ids = new Set<string>();
    const prefix = `${targetScopeKey}::`;
    for (const flightKey of inFlightMutationsRef.current) {
      if (flightKey.startsWith(prefix)) {
        const deliveryId = flightKey.slice(prefix.length);
        if (deliveryId) ids.add(deliveryId);
      }
    }
    if (currentScopeKeyRef.current === targetScopeKey) {
      for (const deliveryId of Object.keys(submittingRef.current)) {
        if (deliveryId) ids.add(deliveryId);
      }
    }
    return ids;
  }, []);

  const collectPreservedDeliveryIds = useCallback(
    (targetScopeKey: string): Set<string> => {
      const ids = collectInFlightDeliveryIds(targetScopeKey);
      for (const [id, open] of Object.entries(openEditorsRef.current)) {
        if (open) ids.add(id);
      }
      for (const [id, draft] of Object.entries(draftsRef.current)) {
        if (isKnowledgeCandidateDraftDirty(draft)) ids.add(id);
      }
      for (const [id, action] of Object.entries(pendingActionsRef.current)) {
        if (action?.uncertain) ids.add(id);
      }
      return ids;
    },
    [collectInFlightDeliveryIds],
  );

  const reconcileIncomingCandidateUiState = useCallback(
    (
      targetUserId: string,
      targetProjectId: string,
      items: ProjectKnowledgeCandidate[],
      options: { preserveConflictError?: boolean } = {},
    ) => {
      if (items.length === 0) return;

      const decidedIds = new Set<string>();
      const staleOrDecidedIds = new Set<string>();
      for (const item of items) {
        if (item.state !== 'pending') {
          decidedIds.add(item.deliveryId);
          staleOrDecidedIds.add(item.deliveryId);
        } else if (classifyKnowledgeCandidateBucket(item) === 'pending_stale') {
          staleOrDecidedIds.add(item.deliveryId);
        }
      }

      if (decidedIds.size > 0) {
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
        setPendingActionByDeliveryId((prev) => removeKeysFromRecord(prev, decidedIds));
        setDecidedLockByDeliveryId((prev) => removeKeysFromRecord(prev, decidedIds));
        setCardErrorByDeliveryId((prev) => {
          let changed = false;
          const next: Record<string, CandidateErrorState> = { ...prev };
          for (const id of decidedIds) {
            if (!(id in next)) continue;
            if (options.preserveConflictError && isConflictErrorCode(next[id]?.code)) {
              continue;
            }
            delete next[id];
            changed = true;
          }
          return changed ? next : prev;
        });
      }

      if (staleOrDecidedIds.size > 0) {
        setOpenEditorsByDeliveryId((prev) => removeKeysFromRecord(prev, staleOrDecidedIds));
        setValidationErrorByDeliveryId((prev) => removeKeysFromRecord(prev, staleOrDecidedIds));
      }

      // Prune decided drafts, keep dirty stale drafts / drop pristine stale drafts, and
      // refresh pristine pending_current drafts with latest metadata without clobbering dirty drafts.
      setDraftsByDeliveryId((prev) => {
        if (Object.keys(prev).length === 0) return prev;
        let next = prev;
        let changed = false;
        for (const item of items) {
          const deliveryId = item.deliveryId;
          if (!(deliveryId in next)) continue;
          if (item.state !== 'pending') {
            const pruned = pruneDraftOnCandidateTransition(next, deliveryId, item.state);
            if (pruned !== next) {
              next = pruned;
              changed = true;
            }
            continue;
          }
          if (classifyKnowledgeCandidateBucket(item) === 'pending_stale') {
            const pruned = pruneDraftOnCandidateTransition(next, deliveryId, 'pending');
            if (pruned !== next) {
              next = pruned;
              changed = true;
            }
            continue;
          }
          const existing = next[deliveryId];
          if (isKnowledgeCandidateDraftDirty(existing)) continue;
          const reqTitle = item.requirementId
            ? requirementsByIdRef.current.get(item.requirementId)?.title
            : undefined;
          const updated = reseedPristineKnowledgeCandidateDraft(
            existing,
            item,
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
            if (next === prev) next = { ...prev };
            next[deliveryId] = updated;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [],
  );

  // Fetch page 1 of delivery knowledge candidates with strict generation & AbortController guards.
  // Referentially stable across language/theme/typing rerenders.
  const loadCandidates = useCallback(
    async (
      targetUserId: string,
      targetProjectId: string,
      options: {
        externalSignal?: AbortSignal;
        preservePagination?: boolean;
        silent?: boolean;
      } = {},
    ): Promise<ProjectKnowledgeCandidateListState | null> => {
      const targetScopeKey = candidateScopeKey(targetUserId, targetProjectId);
      listAbortRef.current?.abort();
      walkAbortRef.current?.abort();
      walkAbortRef.current = null;
      if (!options.preservePagination) {
        resetGenRef.current += 1;
        loadMoreReqGenRef.current += 1;
        loadMoreAbortRef.current?.abort();
        activeLoadMoreCursorRef.current = null;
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
          currentScopeKeyRef.current !== targetScopeKey
        ) {
          return null;
        }

        setUnsupported(false);
        setListError(null);
        if (!options.silent) {
          setCardErrorByDeliveryId({});
        }
        if (!options.preservePagination) {
          setDecidedLockByDeliveryId({});
        }

        const preservedDeliveryIds = options.preservePagination
          ? collectPreservedDeliveryIds(targetScopeKey)
          : collectInFlightDeliveryIds(targetScopeKey);
        const reconcileOptions = {
          preservePagination: Boolean(options.preservePagination),
          preservedDeliveryIds,
        };
        const nextPreview = reconcileKnowledgeCandidatePage1(
          listStateRef.current,
          page,
          reconcileOptions,
        );
        if (
          activeLoadMoreCursorRef.current &&
          nextPreview.nextBeforeId !== activeLoadMoreCursorRef.current
        ) {
          loadMoreReqGenRef.current += 1;
          loadMoreAbortRef.current?.abort();
          activeLoadMoreCursorRef.current = null;
          setLoadingMore(false);
        }
        setListState((prev) => reconcileKnowledgeCandidatePage1(prev, page, reconcileOptions));

        reconcileIncomingCandidateUiState(targetUserId, targetProjectId, page.candidates, {
          preserveConflictError: Boolean(options.silent),
        });

        // Auto-open the first actionable pending_current candidate once per project so the owner
        // immediately sees the seeded factual proposal without cluttering long lists.
        if (!autoOpenedForProjectRef.current && !archivedRef.current) {
          const firstPendingCurrent = page.candidates.find(
            (item) =>
              classifyKnowledgeCandidateBucket(item) === 'pending_current' &&
              !decidedLocksRef.current[item.deliveryId],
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
          currentScopeKeyRef.current !== targetScopeKey
        ) {
          return null;
        }
        if (isProjectKnowledgeCandidatesUnsupportedError(err)) {
          setUnsupported(true);
          setListState({ candidates: [], nextBeforeId: '' });
          setListError(null);
        } else {
          // Strict 200 safety & transient error resilience: preserve existing listState & storage!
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
          currentScopeKeyRef.current === targetScopeKey
        ) {
          setLoading(false);
        }
      }
    },
    [collectInFlightDeliveryIds, collectPreservedDeliveryIds, reconcileIncomingCandidateUiState],
  );

  // Fallback page walk ONLY for legacy 409 responses lacking authoritative `candidate` or explicit
  // user-clicked stale/conflict refresh.
  const refreshCandidateAcrossPages = useCallback(
    async (
      targetUserId: string,
      targetProjectId: string,
      targetDeliveryId: string,
      options: { silent?: boolean } = {},
    ) => {
      const targetScopeKey = candidateScopeKey(targetUserId, targetProjectId);
      walkAbortRef.current?.abort();
      const firstPage = await loadCandidates(targetUserId, targetProjectId, {
        preservePagination: true,
        silent: options.silent,
      });
      if (!firstPage || !mountedRef.current || currentScopeKeyRef.current !== targetScopeKey) {
        return;
      }
      if (firstPage.candidates.some((item) => item.deliveryId === targetDeliveryId)) {
        return;
      }

      const listGen = listReqGenRef.current;
      const resetGen = resetGenRef.current;
      const walkController = new AbortController();
      walkAbortRef.current = walkController;
      let cursor = firstPage.nextBeforeId;
      let pagesWalked = 0;
      try {
        while (cursor && pagesWalked < 10) {
          pagesWalked += 1;
          const page = await listProjectKnowledgeCandidates(
            targetProjectId,
            cursor,
            walkController.signal,
          );
          if (
            walkController.signal.aborted ||
            !mountedRef.current ||
            currentScopeKeyRef.current !== targetScopeKey ||
            listReqGenRef.current !== listGen ||
            resetGenRef.current !== resetGen
          ) {
            return;
          }
          const walkedCursor = cursor;
          const nextPreview = reconcileKnowledgeCandidateWalkedPage(
            listStateRef.current,
            page,
            walkedCursor,
          );
          if (
            activeLoadMoreCursorRef.current &&
            nextPreview.nextBeforeId !== activeLoadMoreCursorRef.current
          ) {
            loadMoreReqGenRef.current += 1;
            loadMoreAbortRef.current?.abort();
            activeLoadMoreCursorRef.current = null;
            setLoadingMore(false);
          }
          setListState((prev) =>
            reconcileKnowledgeCandidateWalkedPage(prev, page, walkedCursor),
          );
          if (page.candidates.length > 0) {
            reconcileIncomingCandidateUiState(targetUserId, targetProjectId, page.candidates, {
              preserveConflictError: Boolean(options.silent),
            });
          }
          if (page.candidates.some((item) => item.deliveryId === targetDeliveryId)) {
            return;
          }
          cursor = page.nextBeforeId;
        }
      } catch {
        return;
      } finally {
        if (walkAbortRef.current === walkController) {
          walkAbortRef.current = null;
        }
      }
    },
    [loadCandidates, reconcileIncomingCandidateUiState],
  );

  // Project/account switch resets scoped state cleanly and hydrates pending uncertain retries;
  // refreshKey bump runs a silent, pagination-preserving & draft-preserving refresh.
  // Dependencies are strictly [loadCandidates, projectId, refreshKey, scopeKey, userId] so normal
  // rerenders (language, theme, selections, filters, typing) NEVER issue redundant GETs.
  useEffect(() => {
    const targetChanged = prevScopeKeyRef.current !== scopeKey;
    prevScopeKeyRef.current = scopeKey;

    if (targetChanged) {
      resetGenRef.current += 1;
      listReqGenRef.current += 1;
      loadMoreReqGenRef.current += 1;
      listAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      walkAbortRef.current?.abort();
      walkAbortRef.current = null;
      activeLoadMoreCursorRef.current = null;
      autoOpenedForProjectRef.current = false;

      for (const timer of copiedShaTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      copiedShaTimersRef.current.clear();

      setListState({ candidates: [], nextBeforeId: '' });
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
      setDecidedLockByDeliveryId({});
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
      setActiveScopeKey(scopeKey);
    }

    const controller = new AbortController();
    void loadCandidates(userId, projectId, {
      externalSignal: controller.signal,
      preservePagination: !targetChanged,
      silent: !targetChanged,
    });
    return () => controller.abort();
  }, [loadCandidates, projectId, refreshKey, scopeKey, userId]);

  // Reseed ONLY pristine pending_current drafts when language or loaded requirement titles change.
  // Dirty drafts preserve the owner's edited title and body verbatim without refetching.
  useEffect(() => {
    if (activeScopeKey !== scopeKey) return;
    setDraftsByDeliveryId((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const candidateById = new Map(
        listStateRef.current.candidates.map((item) => [item.deliveryId, item]),
      );
      let changed = false;
      const next: Record<string, KnowledgeCandidateDraft> = { ...prev };
      for (const deliveryId of keys) {
        const candidate = candidateById.get(deliveryId);
        if (!candidate || classifyKnowledgeCandidateBucket(candidate) !== 'pending_current') {
          continue;
        }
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
  }, [activeScopeKey, language, requirementsById, scopeKey]);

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
    const cursor = listStateRef.current.nextBeforeId;
    if (!cursor || loadingMore || !isScopeSynced) return;
    const submitUserId = userId;
    const submitProjectId = projectId;
    const submitScopeKey = scopeKey;
    // Capture resetGenRef (NOT listReqGenRef!) so concurrent silent refreshes & Load more
    // compose cleanly in both completion orders, while scope switches & manual Refresh still cancel.
    const submitResetGen = resetGenRef.current;

    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    const loadMoreGen = ++loadMoreReqGenRef.current;
    activeLoadMoreCursorRef.current = cursor;

    setLoadingMore(true);
    setListError(null);

    try {
      const page = await listProjectKnowledgeCandidates(submitProjectId, cursor, controller.signal);
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        currentScopeKeyRef.current !== submitScopeKey ||
        resetGenRef.current !== submitResetGen ||
        loadMoreReqGenRef.current !== loadMoreGen
      ) {
        return;
      }
      if (listStateRef.current.nextBeforeId !== cursor) {
        return;
      }

      setListState((prev) => reconcileKnowledgeCandidateLoadMore(prev, page, cursor));
      reconcileIncomingCandidateUiState(submitUserId, submitProjectId, page.candidates, {
        preserveConflictError: false,
      });
    } catch (err) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        !mountedRef.current ||
        currentScopeKeyRef.current !== submitScopeKey ||
        resetGenRef.current !== submitResetGen ||
        loadMoreReqGenRef.current !== loadMoreGen
      ) {
        return;
      }
      // Preserve existing listState & storage on strict 200 parse / network failures.
      setListError({
        code: extractKnowledgeCandidateErrorCode(err),
        raw: err,
      });
    } finally {
      if (
        loadMoreReqGenRef.current === loadMoreGen &&
        activeLoadMoreCursorRef.current === cursor
      ) {
        activeLoadMoreCursorRef.current = null;
      }
      if (
        !controller.signal.aborted &&
        mountedRef.current &&
        currentScopeKeyRef.current === submitScopeKey &&
        resetGenRef.current === submitResetGen &&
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
        setCopiedShaByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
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
    if (archived || decidedLockByDeliveryId[candidate.deliveryId]) return;
    const deliveryId = candidate.deliveryId;
    if (openEditorsByDeliveryId[deliveryId]) {
      setOpenEditorsByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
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
    setValidationErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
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
    setValidationErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
  };

  const handleDismissPendingAction = (deliveryId: string) => {
    setPendingActionByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
    setCardErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
    if (userId && typeof window !== 'undefined') {
      try {
        removePendingKnowledgeCandidateAction(window.sessionStorage, userId, projectId, deliveryId);
      } catch {
        // Best-effort storage cleanup.
      }
    }
  };

  const handleDismissSessionNotice = (deliveryId: string) => {
    setSessionNoticeByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
  };

  const handleDismissCardError = (deliveryId: string) => {
    setCardErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
  };

  // --- Unified Approve & Reject mutation with authoritative 409 & strict 200 handling ---

  const executeCandidateMutation = async (
    deliveryId: string,
    mutation: CandidateMutationRequest,
  ) => {
    const submitUserId = userId;
    const submitProjectId = projectId;
    const submitScopeKey = scopeKey;
    const flightKey = `${submitScopeKey}::${deliveryId}`;
    if (inFlightMutationsRef.current.has(flightKey)) {
      return;
    }
    inFlightMutationsRef.current.add(flightKey);

    const pendingAction: PendingKnowledgeCandidateAction =
      mutation.kind === 'approve'
        ? { kind: 'approve', payload: mutation.payload, uncertain: true }
        : { kind: 'reject', uncertain: true };

    setSubmittingByDeliveryId((prev) => ({ ...prev, [deliveryId]: mutation.kind }));
    setValidationErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
    setCardErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));

    // Persist exact captured submission before network dispatch so a mid-flight reload or
    // uncertain 5xx / 502 INVALID_CANDIDATE_RESPONSE can recover and replay idempotently.
    // Capture the per-user clear generation BEFORE persisting so a delayed settlement after
    // logout or account switch can NEVER resurrect cleared private draft text or clobber a
    // newer login session's pending retry.
    const storage = getSessionStorageSafe();
    const submitStorageGen =
      submitUserId && storage
        ? getPendingKnowledgeCandidateStorageGeneration(storage, submitUserId)
        : 0;
    let persistedBeforeDispatch = false;
    if (submitUserId && storage) {
      try {
        upsertPendingKnowledgeCandidateAction(
          storage,
          submitUserId,
          submitProjectId,
          deliveryId,
          pendingAction,
        );
        persistedBeforeDispatch = hasPendingKnowledgeCandidateAction(
          storage,
          submitUserId,
          submitProjectId,
          deliveryId,
        );
      } catch {
        // Restricted storage must not block submission.
        persistedBeforeDispatch = false;
      }
    }

    try {
      const updated =
        mutation.kind === 'approve'
          ? await approveProjectKnowledgeCandidate(submitProjectId, deliveryId, mutation.payload)
          : await rejectProjectKnowledgeCandidate(submitProjectId, deliveryId);

      // Clear persisted pending action on success only if still within the same storage clear
      // generation (even if the user switched projects mid-flight under the same account).
      if (submitUserId && storage) {
        try {
          removePendingKnowledgeCandidateActionIfCurrent(
            storage,
            submitUserId,
            submitProjectId,
            deliveryId,
            submitStorageGen,
          );
        } catch {
          // Best-effort storage cleanup.
        }
      }

      if (
        !mountedRef.current ||
        currentScopeKeyRef.current !== submitScopeKey ||
        (submitUserId &&
          storage &&
          getPendingKnowledgeCandidateStorageGeneration(storage, submitUserId) !== submitStorageGen)
      ) {
        return;
      }

      setListState((prev) => applyAuthoritativeKnowledgeCandidateToListState(prev, updated));
      setPendingActionByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
      setCardErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
      setOpenEditorsByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
      setDraftsByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
      setDecidedLockByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
      setSessionNoticeByDeliveryId((prev) => ({
        ...prev,
        [deliveryId]:
          mutation.kind === 'approve'
            ? {
                kind: 'approved',
                title: mutation.payload.title,
                entryId: updated.entryId,
              }
            : { kind: 'rejected' },
      }));
    } catch (err) {
      const kind = classifyKnowledgeCandidateMutationError(err);
      const code = extractKnowledgeCandidateErrorCode(err);

      if (submitUserId && storage) {
        try {
          if (kind === 'uncertain') {
            reconcileUncertainPendingKnowledgeCandidateAction(
              storage,
              submitUserId,
              submitProjectId,
              deliveryId,
              pendingAction,
              submitStorageGen,
              {
                allowCreateIfMissing:
                  !persistedBeforeDispatch &&
                  mountedRef.current &&
                  currentScopeKeyRef.current === submitScopeKey,
              },
            );
          } else {
            removePendingKnowledgeCandidateActionIfCurrent(
              storage,
              submitUserId,
              submitProjectId,
              deliveryId,
              submitStorageGen,
            );
          }
        } catch {
          // Restricted storage must not block error rendering.
        }
      }

      if (
        !mountedRef.current ||
        currentScopeKeyRef.current !== submitScopeKey ||
        (submitUserId &&
          storage &&
          getPendingKnowledgeCandidateStorageGeneration(storage, submitUserId) !== submitStorageGen)
      ) {
        return;
      }

      if (kind === 'uncertain') {
        // Uncertain network/5xx/502 INVALID_CANDIDATE_RESPONSE: retain pending action & draft/editor,
        // do NOT mutate listState.candidates (zero phantom cards).
        setPendingActionByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: pendingAction,
        }));
        setCardErrorByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: { code, raw: err },
        }));
        return;
      }

      setPendingActionByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));

      if (kind === 'stale') {
        setOpenEditorsByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
        setValidationErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
        setCardErrorByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: { code: code || 'KNOWLEDGE_CANDIDATE_STALE', raw: err },
        }));

        const authoritative = extractAuthoritativeCandidateFromConflictError(
          err,
          deliveryId,
          'stale',
        );
        if (authoritative) {
          setListState((prev) =>
            applyAuthoritativeKnowledgeCandidateToListState(prev, authoritative),
          );
          if (authoritative.state !== 'pending') {
            reconcileIncomingCandidateUiState(submitUserId, submitProjectId, [authoritative], {
              preserveConflictError: true,
            });
          } else {
            setDraftsByDeliveryId((prev) =>
              pruneDraftOnCandidateTransition(prev, deliveryId, 'pending'),
            );
            setDecidedLockByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
          }
          // Authoritative candidate consumed in place (any page) -> ZERO GET /knowledge-candidates walk!
          void onRefreshProjectRef.current();
        } else {
          // Legacy 409 STALE without authoritative candidate: mark stale in place and fall back safely.
          setListState((prev) => ({
            ...prev,
            candidates: prev.candidates.map((item) =>
              item.deliveryId === deliveryId ? { ...item, current: false } : item,
            ),
          }));
          setDraftsByDeliveryId((prev) =>
            pruneDraftOnCandidateTransition(prev, deliveryId, 'pending'),
          );
          void refreshCandidateAcrossPages(submitUserId, submitProjectId, deliveryId, {
            silent: true,
          });
          void onRefreshProjectRef.current();
        }
      } else if (kind === 'decided') {
        setOpenEditorsByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
        setValidationErrorByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
        setDraftsByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
        setCardErrorByDeliveryId((prev) => ({
          ...prev,
          [deliveryId]: { code: code || 'KNOWLEDGE_CANDIDATE_DECIDED', raw: err },
        }));

        const authoritative = extractAuthoritativeCandidateFromConflictError(
          err,
          deliveryId,
          'decided',
        );
        if (authoritative) {
          setListState((prev) =>
            applyAuthoritativeKnowledgeCandidateToListState(prev, authoritative),
          );
          reconcileIncomingCandidateUiState(submitUserId, submitProjectId, [authoritative], {
            preserveConflictError: true,
          });
          // Authoritative decided candidate consumed in place (any page) -> ZERO GET /knowledge-candidates walk!
        } else {
          // Legacy 409 DECIDED without authoritative candidate: stop active controls IMMEDIATELY
          // even while fallback GET is in-flight or fails, then reconcile across pages.
          setDecidedLockByDeliveryId((prev) => ({ ...prev, [deliveryId]: true }));
          void refreshCandidateAcrossPages(submitUserId, submitProjectId, deliveryId, {
            silent: true,
          });
        }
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
    } finally {
      inFlightMutationsRef.current.delete(flightKey);
      if (mountedRef.current && currentScopeKeyRef.current === submitScopeKey) {
        setSubmittingByDeliveryId((prev) => deleteKeyFromRecord(prev, deliveryId));
      }
    }
  };

  const handleApproveCandidate = async (candidate: ProjectKnowledgeCandidate) => {
    if (
      archived ||
      decidedLockByDeliveryId[candidate.deliveryId] ||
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
    await executeCandidateMutation(candidate.deliveryId, { kind: 'approve', payload });
  };

  const handleRetryPendingApprove = async (deliveryId: string) => {
    if (archived || decidedLockByDeliveryId[deliveryId] || submittingByDeliveryId[deliveryId]) {
      return;
    }
    const pending = pendingActionByDeliveryId[deliveryId];
    if (!pending || pending.kind !== 'approve') return;
    await executeCandidateMutation(deliveryId, { kind: 'approve', payload: pending.payload });
  };

  const handleRejectCandidate = async (candidate: ProjectKnowledgeCandidate) => {
    if (
      archived ||
      decidedLockByDeliveryId[candidate.deliveryId] ||
      !canRejectKnowledgeCandidate(candidate, archived) ||
      submittingByDeliveryId[candidate.deliveryId]
    ) {
      return;
    }
    await executeCandidateMutation(candidate.deliveryId, { kind: 'reject' });
  };

  const handleRetryPendingReject = async (deliveryId: string) => {
    if (archived || decidedLockByDeliveryId[deliveryId] || submittingByDeliveryId[deliveryId]) {
      return;
    }
    const pending = pendingActionByDeliveryId[deliveryId];
    if (!pending || pending.kind !== 'reject') return;
    await executeCandidateMutation(deliveryId, { kind: 'reject' });
  };

  // --- Scope-gated render state (guarantees zero cross-project/account bleed on 1st render) ---

  const effectiveCandidates = isScopeSynced ? listState.candidates : EMPTY_LIST;
  const effectiveNextBeforeId = isScopeSynced ? listState.nextBeforeId : '';
  const effectiveLoading = isScopeSynced ? loading : true;
  const effectiveLoadingMore = isScopeSynced ? loadingMore : false;
  const effectiveListError = isScopeSynced ? listError : null;
  const effectiveUnsupported = isScopeSynced ? unsupported : false;
  const effectiveBucketFilter = isScopeSynced ? bucketFilter : 'all';
  const effectiveOnlySelectedTask = isScopeSynced ? onlySelectedTask : false;
  const effectiveOnlySelectedRequirement = isScopeSynced ? onlySelectedRequirement : false;
  const effectiveDrafts = isScopeSynced ? draftsByDeliveryId : EMPTY_DRAFTS;
  const effectiveOpenEditors = isScopeSynced ? openEditorsByDeliveryId : EMPTY_FLAGS;
  const effectiveSubmitting = isScopeSynced ? submittingByDeliveryId : EMPTY_SUBMITTING;
  const effectiveValidationErrors = isScopeSynced ? validationErrorByDeliveryId : EMPTY_VALIDATION;
  const effectiveCardErrors = isScopeSynced ? cardErrorByDeliveryId : EMPTY_CARD_ERRORS;
  const effectivePendingActions = isScopeSynced ? pendingActionByDeliveryId : EMPTY_PENDING;
  const effectiveDecidedLocks = isScopeSynced ? decidedLockByDeliveryId : EMPTY_FLAGS;
  const effectiveSessionNotices = isScopeSynced ? sessionNoticeByDeliveryId : EMPTY_NOTICES;
  const effectiveCopiedSha = isScopeSynced ? copiedShaByDeliveryId : EMPTY_FLAGS;

  const counts = useMemo(
    () => countKnowledgeCandidates(effectiveCandidates),
    [effectiveCandidates],
  );

  const filteredCandidates = useMemo(
    () =>
      filterKnowledgeCandidates(effectiveCandidates, {
        bucket: effectiveBucketFilter,
        taskId: effectiveOnlySelectedTask ? selectedTaskId : undefined,
        requirementId: effectiveOnlySelectedRequirement ? selectedRequirementId : undefined,
      }),
    [
      effectiveBucketFilter,
      effectiveCandidates,
      effectiveOnlySelectedRequirement,
      effectiveOnlySelectedTask,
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
            {!effectiveUnsupported && (
              <span className="work-badge work-badge-version py-0">
                {effectiveCandidates.length}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="work-icon-btn h-8 w-8 text-muted-foreground"
              onClick={handleRefreshCandidates}
              disabled={effectiveLoading}
              aria-label={kt.refresh}
              title={kt.refresh}
              data-testid="work-kc-refresh-btn"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', effectiveLoading && 'animate-spin')} />
            </Button>
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">{kt.sectionSubtitle}</p>

        {/* Status Bucket & Contextual Filter Pills */}
        {!effectiveUnsupported && (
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
              const active = effectiveBucketFilter === pill.id;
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
                aria-pressed={effectiveOnlySelectedTask}
                onClick={() => setOnlySelectedTask((prev) => !prev)}
                data-testid="work-kc-filter-selected-task"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  effectiveOnlySelectedTask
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
                aria-pressed={effectiveOnlySelectedRequirement}
                onClick={() => setOnlySelectedRequirement((prev) => !prev)}
                data-testid="work-kc-filter-selected-req"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  effectiveOnlySelectedRequirement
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
      {effectiveUnsupported ? (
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
          {effectiveListError && (
            <div className="p-4">
              <KnowledgeCandidateErrorAlert
                error={effectiveListError}
                kt={kt}
                testId="work-kc-error"
                retryTestId="work-kc-error-retry-btn"
                onRetry={handleRefreshCandidates}
                retryDisabled={effectiveLoading}
              />
            </div>
          )}

          {/* Candidate Cards List */}
          <div className="divide-y divide-border" data-testid="work-kc-list">
            {effectiveLoading && effectiveCandidates.length === 0 ? (
              <div className="px-4 py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>{kt.loading}</span>
              </div>
            ) : effectiveCandidates.length === 0 ? (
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
                const decidedLocked = Boolean(effectiveDecidedLocks[deliveryId]);
                const existingDraft = effectiveDrafts[deliveryId] ?? null;
                const editorOpen = Boolean(effectiveOpenEditors[deliveryId]);
                const activeDraft =
                  editorOpen && bucket === 'pending_current' && !archived && !decidedLocked
                    ? getOrSeedDraft(candidate)
                    : existingDraft;
                const linkedRequirement = candidate.requirementId
                  ? requirementsById.get(candidate.requirementId) ?? null
                  : null;

                return (
                  <KnowledgeCandidateCard
                    key={deliveryId}
                    candidate={candidate}
                    archived={archived}
                    decidedLocked={decidedLocked}
                    loading={effectiveLoading}
                    linkedRequirement={linkedRequirement}
                    language={language}
                    kt={kt}
                    wt={wt}
                    submitting={effectiveSubmitting[deliveryId] ?? null}
                    cardError={effectiveCardErrors[deliveryId] ?? null}
                    validationCode={effectiveValidationErrors[deliveryId] ?? null}
                    pendingAction={effectivePendingActions[deliveryId] ?? null}
                    sessionNotice={effectiveSessionNotices[deliveryId] ?? null}
                    copiedSha={Boolean(effectiveCopiedSha[deliveryId])}
                    existingDraft={existingDraft}
                    activeDraft={activeDraft}
                    editorOpen={editorOpen}
                    onSelectTask={onSelectTask}
                    onSelectRequirement={onSelectRequirement}
                    onSpaLinkClick={handleSpaLinkClick}
                    onCopySha={(id, sha) => {
                      void handleCopySha(id, sha);
                    }}
                    onDismissSessionNotice={handleDismissSessionNotice}
                    onStaleRefresh={handleStaleRefresh}
                    onToggleEditor={handleToggleEditor}
                    onDraftFieldChange={handleDraftFieldChange}
                    onResetDraftToTemplate={handleResetDraftToTemplate}
                    onApproveCandidate={(item) => {
                      void handleApproveCandidate(item);
                    }}
                    onRejectCandidate={(item) => {
                      void handleRejectCandidate(item);
                    }}
                    onRetryPendingApprove={(id) => {
                      void handleRetryPendingApprove(id);
                    }}
                    onRetryPendingReject={(id) => {
                      void handleRetryPendingReject(id);
                    }}
                    onDismissPendingAction={handleDismissPendingAction}
                    onDismissCardError={handleDismissCardError}
                  />
                );
              })
            )}
          </div>

          {/* Load More Candidates Pagination */}
          {Boolean(effectiveNextBeforeId) && (
            <div className="px-4 py-3 bg-muted/20">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full gap-1.5"
                onClick={() => {
                  void handleLoadMore();
                }}
                disabled={effectiveLoadingMore}
                data-testid="work-load-more-knowledge-candidates-btn"
              >
                {effectiveLoadingMore && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {effectiveLoadingMore ? kt.loadingMoreCandidates : kt.loadMoreCandidates}
                </span>
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
