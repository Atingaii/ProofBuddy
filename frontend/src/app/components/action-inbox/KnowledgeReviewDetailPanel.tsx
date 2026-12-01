import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  GitCompareArrows,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { Language } from '../../lib/i18n';
import {
  INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE,
  KNOWLEDGE_REVIEW_BODY_MAX_BYTES,
  KNOWLEDGE_REVIEW_TITLE_MAX_BYTES,
  approveKnowledgeReviewProposal,
  buildApproveKnowledgeReviewPayload,
  classifyKnowledgeReviewDecisionError,
  classifyKnowledgeReviewProposalBucket,
  createKnowledgeReviewDraft,
  extractKnowledgeReviewErrorCode,
  formatKnowledgeReviewTimestampUtc,
  getKnowledgeReviewDetails,
  isKnowledgeReviewDraftDirty,
  isKnowledgeReviewDraftMatchingPayload,
  rejectKnowledgeReviewProposal,
  updateKnowledgeReviewDraft,
  utf8ByteLength,
  validateApproveKnowledgeReviewInput,
  type KnowledgeReviewApprovalValidationCode,
  type KnowledgeReviewDecisionErrorKind,
  type KnowledgeReviewDetails,
  type KnowledgeReviewDraft,
  type KnowledgeReviewPendingDecision,
  type KnowledgeReviewProposal,
} from '../../lib/knowledgeReview';
import {
  describeKnowledgeReviewApprovalValidation,
  describeKnowledgeReviewDecisionError,
  describeKnowledgeReviewProposalBucket,
  formatKnowledgeReviewText,
  knowledgeReviewText,
} from '../../lib/knowledgeReviewI18n';
import { Button, Input } from '../ui';
import { cn } from '../../lib/utils';

type ScopedDetailsState = {
  userId: string;
  projectId: string;
  proposalId: string;
  details: KnowledgeReviewDetails;
};

type ScopedErrorState = {
  userId: string;
  projectId: string;
  proposalId: string;
  kind: KnowledgeReviewDecisionErrorKind;
  err: unknown;
};

export type KnowledgeReviewDetailPanelProps = {
  id?: string;
  userId: string;
  proposal: KnowledgeReviewProposal;
  draft?: KnowledgeReviewDraft;
  onDraftChange: (draft: KnowledgeReviewDraft) => void;
  onDraftClear: () => void;
  pendingDecision?: KnowledgeReviewPendingDecision;
  onPendingDecisionChange: (decision: KnowledgeReviewPendingDecision | null) => void;
  onProposalUpdated: (proposal: KnowledgeReviewProposal) => void;
  onDecisionCommitted: (proposal: KnowledgeReviewProposal) => void;
  onRefreshInbox: () => void;
  language: Language;
};

function formatByteCount(value: number): string {
  return value.toLocaleString('en-US');
}

function decisionErrorTitle(
  kind: KnowledgeReviewDecisionErrorKind,
  krCopy: (typeof knowledgeReviewText)['en'],
): string {
  switch (kind) {
    case 'stale':
      return krCopy.staleConflictTitle;
    case 'decided':
      return krCopy.decidedConflictTitle;
    case 'archived':
      return krCopy.archivedDecisionBannerTitle;
    case 'not_found':
      return krCopy.proposalNotFoundTitle;
    case 'unsupported':
      return krCopy.unsupportedTitle;
    default:
      return krCopy.detailHeading;
  }
}

export function KnowledgeReviewDetailPanel({
  id,
  userId,
  proposal,
  draft,
  onDraftChange,
  onDraftClear,
  pendingDecision,
  onPendingDecisionChange,
  onProposalUpdated,
  onDecisionCommitted,
  onRefreshInbox,
  language,
}: KnowledgeReviewDetailPanelProps) {
  const krCopy = knowledgeReviewText[language];

  const [detailsState, setDetailsState] = useState<ScopedDetailsState | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(true);
  const [detailError, setDetailError] = useState<ScopedErrorState | null>(null);
  const [decisionError, setDecisionError] = useState<ScopedErrorState | null>(null);
  const [validationCode, setValidationCode] =
    useState<KnowledgeReviewApprovalValidationCode | null>(null);
  const [submittingKind, setSubmittingKind] = useState<'approve' | 'reject' | null>(null);
  const [archivedLocked, setArchivedLocked] = useState(false);
  const [notFoundLocked, setNotFoundLocked] = useState(false);
  const [unsupportedLocked, setUnsupportedLocked] = useState(false);
  const [decidedLocked, setDecidedLocked] = useState(false);

  const mountedRef = useRef(true);
  const currentOwnerRef = useRef({
    userId,
    projectId: proposal.projectId,
    proposalId: proposal.id,
  });
  currentOwnerRef.current = {
    userId,
    projectId: proposal.projectId,
    proposalId: proposal.id,
  };

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const pendingDecisionRef = useRef(pendingDecision);
  pendingDecisionRef.current = pendingDecision;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const onDraftClearRef = useRef(onDraftClear);
  onDraftClearRef.current = onDraftClear;
  const onPendingDecisionChangeRef = useRef(onPendingDecisionChange);
  onPendingDecisionChangeRef.current = onPendingDecisionChange;
  const onProposalUpdatedRef = useRef(onProposalUpdated);
  onProposalUpdatedRef.current = onProposalUpdated;
  const onDecisionCommittedRef = useRef(onDecisionCommitted);
  onDecisionCommittedRef.current = onDecisionCommitted;
  const activeProposalRef = useRef<KnowledgeReviewProposal>(proposal);
  activeProposalRef.current =
    detailsState &&
    detailsState.userId === userId &&
    detailsState.projectId === proposal.projectId &&
    detailsState.proposalId === proposal.id
      ? detailsState.details.proposal
      : proposal;

  const detailReqSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const decisionReqSeqRef = useRef(0);
  const decisionAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detailAbortRef.current?.abort();
      decisionAbortRef.current?.abort();
      detailReqSeqRef.current += 1;
      decisionReqSeqRef.current += 1;
    };
  }, []);

  const loadDetails = useCallback(async (opts?: { preserveDecisionBanner?: boolean }) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const seq = ++detailReqSeqRef.current;
    const {
      userId: submitUserId,
      projectId: submitProjectId,
      proposalId: submitProposalId,
    } = currentOwnerRef.current;

    setLoadingDetails(true);
    setDetailError(null);
    if (!opts?.preserveDecisionBanner) {
      setDecisionError(null);
      setValidationCode(null);
    }

    try {
      const fetched = await getKnowledgeReviewDetails(
        submitProjectId,
        submitProposalId,
        controller.signal,
      );
      if (
        !mountedRef.current ||
        seq !== detailReqSeqRef.current ||
        controller.signal.aborted ||
        currentOwnerRef.current.userId !== submitUserId ||
        currentOwnerRef.current.projectId !== submitProjectId ||
        currentOwnerRef.current.proposalId !== submitProposalId ||
        fetched.proposal.projectId !== submitProjectId ||
        fetched.proposal.id !== submitProposalId
      ) {
        return;
      }

      setDetailsState({
        userId: submitUserId,
        projectId: submitProjectId,
        proposalId: submitProposalId,
        details: fetched,
      });
      setDetailError(null);
      setNotFoundLocked(false);
      setUnsupportedLocked(false);
      setDecidedLocked(fetched.proposal.state !== 'pending');

      onProposalUpdatedRef.current(fetched.proposal);

      if (pendingDecisionRef.current) {
        onPendingDecisionChangeRef.current(null);
      }

      if (fetched.proposal.state === 'pending') {
        if (!draftRef.current || !isKnowledgeReviewDraftDirty(draftRef.current)) {
          onDraftChangeRef.current(createKnowledgeReviewDraft(fetched));
        }
      } else {
        onDraftClearRef.current();
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== detailReqSeqRef.current ||
        controller.signal.aborted ||
        currentOwnerRef.current.userId !== submitUserId ||
        currentOwnerRef.current.projectId !== submitProjectId ||
        currentOwnerRef.current.proposalId !== submitProposalId
      ) {
        return;
      }
      const kind = classifyKnowledgeReviewDecisionError(err);
      setDetailsState(null);
      setDetailError({
        userId: submitUserId,
        projectId: submitProjectId,
        proposalId: submitProposalId,
        kind,
        err,
      });
      if (kind === 'not_found') setNotFoundLocked(true);
      if (kind === 'unsupported') setUnsupportedLocked(true);
      if (kind === 'archived') setArchivedLocked(true);
    } finally {
      if (
        mountedRef.current &&
        seq === detailReqSeqRef.current &&
        !controller.signal.aborted &&
        currentOwnerRef.current.userId === submitUserId &&
        currentOwnerRef.current.projectId === submitProjectId &&
        currentOwnerRef.current.proposalId === submitProposalId
      ) {
        setLoadingDetails(false);
      }
    }
  }, []);

  useEffect(() => {
    detailAbortRef.current?.abort();
    decisionAbortRef.current?.abort();
    detailReqSeqRef.current += 1;
    decisionReqSeqRef.current += 1;

    setDetailsState(null);
    setDetailError(null);
    setDecisionError(null);
    setValidationCode(null);
    setSubmittingKind(null);
    setArchivedLocked(false);
    setNotFoundLocked(false);
    setUnsupportedLocked(false);
    setDecidedLocked(false);

    void loadDetails();
    return () => {
      detailAbortRef.current?.abort();
      decisionAbortRef.current?.abort();
    };
  }, [loadDetails, userId, proposal.projectId, proposal.id]);

  // Strict render-frame ownership verification: never render foreign or stale details/errors.
  const ownedDetails =
    detailsState &&
    detailsState.userId === userId &&
    detailsState.projectId === proposal.projectId &&
    detailsState.proposalId === proposal.id &&
    detailsState.details.proposal.projectId === proposal.projectId &&
    detailsState.details.proposal.id === proposal.id
      ? detailsState.details
      : null;

  const ownedDetailError =
    detailError &&
    detailError.userId === userId &&
    detailError.projectId === proposal.projectId &&
    detailError.proposalId === proposal.id
      ? detailError
      : null;

  const ownedDecisionError =
    decisionError &&
    decisionError.userId === userId &&
    decisionError.projectId === proposal.projectId &&
    decisionError.proposalId === proposal.id
      ? decisionError
      : null;

  const effectiveDraft = useMemo<KnowledgeReviewDraft>(() => {
    if (draft) return draft;
    if (ownedDetails) return createKnowledgeReviewDraft(ownedDetails);
    return { title: '', body: '', baseTitle: '', baseBody: '', dirty: false };
  }, [draft, ownedDetails]);

  const activeProposal = ownedDetails?.proposal ?? proposal;
  const bucket = classifyKnowledgeReviewProposalBucket(activeProposal);
  const isApproved = activeProposal.state === 'approved';
  const isRejected = activeProposal.state === 'rejected';
  const isDecided = isApproved || isRejected;
  const isStale = activeProposal.state === 'pending' && !activeProposal.current;
  const isSubmitting = submittingKind !== null;
  const mutationsLocked =
    isDecided || archivedLocked || notFoundLocked || unsupportedLocked || decidedLocked;
  const approveDisabled =
    isSubmitting || loadingDetails || Boolean(pendingDecision) || mutationsLocked || isStale || !ownedDetails;
  const rejectDisabled =
    isSubmitting || loadingDetails || Boolean(pendingDecision) || mutationsLocked || !ownedDetails;
  const draftDirty = isKnowledgeReviewDraftDirty(effectiveDraft);

  const titleBytes = utf8ByteLength(effectiveDraft.title.trim());
  const bodyBytes = utf8ByteLength(effectiveDraft.body.trim());
  const titleOverLimit = titleBytes > KNOWLEDGE_REVIEW_TITLE_MAX_BYTES;
  const bodyOverLimit = bodyBytes > KNOWLEDGE_REVIEW_BODY_MAX_BYTES;
  const validationMessage = describeKnowledgeReviewApprovalValidation(validationCode, krCopy);

  const draftDivergedFromPending =
    pendingDecision?.kind === 'approve' &&
    !isKnowledgeReviewDraftMatchingPayload(effectiveDraft, pendingDecision.payload);

  // Place `kr-detail-reload-${proposal.id}` on exactly one active Reload/Retry control
  // so callers and tests never hit duplicate test IDs.
  const reloadTestIdSlot: 'uncertain' | 'detail_error' | 'stale_error' | 'header' =
    pendingDecision
      ? 'uncertain'
      : ownedDetailError
        ? 'detail_error'
        : ownedDecisionError?.kind === 'stale'
          ? 'stale_error'
          : 'header';

  const submitDecision = useCallback(
    async (action: KnowledgeReviewPendingDecision) => {
      decisionAbortRef.current?.abort();
      const controller = new AbortController();
      decisionAbortRef.current = controller;
      const seq = ++decisionReqSeqRef.current;
      const {
        userId: submitUserId,
        projectId: submitProjectId,
        proposalId: submitProposalId,
      } = currentOwnerRef.current;

      setSubmittingKind(action.kind);
      setDecisionError(null);
      setValidationCode(null);

      try {
        const decidedProposal =
          action.kind === 'approve'
            ? await approveKnowledgeReviewProposal(
                submitProjectId,
                submitProposalId,
                action.payload,
                controller.signal,
              )
            : await rejectKnowledgeReviewProposal(
                submitProjectId,
                submitProposalId,
                controller.signal,
              );

        if (
          !mountedRef.current ||
          seq !== decisionReqSeqRef.current ||
          controller.signal.aborted ||
          currentOwnerRef.current.userId !== submitUserId ||
          currentOwnerRef.current.projectId !== submitProjectId ||
          currentOwnerRef.current.proposalId !== submitProposalId ||
          decidedProposal.projectId !== submitProjectId ||
          decidedProposal.id !== submitProposalId
        ) {
          return;
        }

        onPendingDecisionChangeRef.current(null);
        onDraftClearRef.current();
        setDecisionError(null);
        setValidationCode(null);
        onDecisionCommittedRef.current(decidedProposal);
      } catch (err) {
        if (
          !mountedRef.current ||
          seq !== decisionReqSeqRef.current ||
          controller.signal.aborted ||
          currentOwnerRef.current.userId !== submitUserId ||
          currentOwnerRef.current.projectId !== submitProjectId ||
          currentOwnerRef.current.proposalId !== submitProposalId
        ) {
          return;
        }

        const kind = classifyKnowledgeReviewDecisionError(err);
        if (kind === 'uncertain') {
          const errorCode = extractKnowledgeReviewErrorCode(err);
          onPendingDecisionChangeRef.current(
            errorCode ? { ...action, errorCode } : { ...action },
          );
          setDecisionError(null);
          return;
        }

        // Definite server response: clear any prior uncertain pending decision.
        onPendingDecisionChangeRef.current(null);

        if (kind === 'stale') {
          const staleProposal: KnowledgeReviewProposal = {
            ...activeProposalRef.current,
            current: false,
          };
          setDetailsState((prev) => {
            if (
              !prev ||
              prev.userId !== submitUserId ||
              prev.projectId !== submitProjectId ||
              prev.proposalId !== submitProposalId
            ) {
              return prev;
            }
            return {
              ...prev,
              details: {
                ...prev.details,
                proposal: {
                  ...prev.details.proposal,
                  current: false,
                },
              },
            };
          });
          onProposalUpdatedRef.current(staleProposal);
        } else if (kind === 'decided') {
          setDecidedLocked(true);
        } else if (kind === 'archived') {
          setArchivedLocked(true);
        } else if (kind === 'not_found') {
          setNotFoundLocked(true);
        } else if (kind === 'unsupported') {
          setUnsupportedLocked(true);
        }

        setDecisionError({
          userId: submitUserId,
          projectId: submitProjectId,
          proposalId: submitProposalId,
          kind,
          err,
        });

        if (kind === 'decided') {
          void loadDetails({ preserveDecisionBanner: true });
        }
      } finally {
        if (
          mountedRef.current &&
          seq === decisionReqSeqRef.current &&
          !controller.signal.aborted &&
          currentOwnerRef.current.userId === submitUserId &&
          currentOwnerRef.current.projectId === submitProjectId &&
          currentOwnerRef.current.proposalId === submitProposalId
        ) {
          setSubmittingKind(null);
        }
      }
    },
    [loadDetails],
  );

  const handleApproveClick = () => {
    if (approveDisabled) return;
    const code = validateApproveKnowledgeReviewInput({
      title: effectiveDraft.title,
      body: effectiveDraft.body,
    });
    if (code) {
      setValidationCode(code);
      return;
    }
    const payload = buildApproveKnowledgeReviewPayload({
      title: effectiveDraft.title,
      body: effectiveDraft.body,
    });
    void submitDecision({ kind: 'approve', payload });
  };

  const handleRejectClick = () => {
    if (rejectDisabled) return;
    void submitDecision({ kind: 'reject' });
  };

  const handleRetryPending = () => {
    if (!pendingDecision || isSubmitting) return;
    void submitDecision(pendingDecision);
  };

  const handleTitleChange = (value: string) => {
    setValidationCode(null);
    onDraftChange(updateKnowledgeReviewDraft(effectiveDraft, { title: value }));
  };

  const handleBodyChange = (value: string) => {
    setValidationCode(null);
    onDraftChange(updateKnowledgeReviewDraft(effectiveDraft, { body: value }));
  };

  const handleResetDraft = () => {
    if (!ownedDetails) return;
    setValidationCode(null);
    onDraftChange(createKnowledgeReviewDraft(ownedDetails));
  };

  const createdAtUtc = formatKnowledgeReviewTimestampUtc(activeProposal.createdAt, language);
  const decidedAtUtc = formatKnowledgeReviewTimestampUtc(activeProposal.decidedAt, language);
  const knowledgeApprovedAtUtc = ownedDetails?.knowledge.approvedAt
    ? formatKnowledgeReviewTimestampUtc(ownedDetails.knowledge.approvedAt, language)
    : '';
  const knowledgeCreatedAtUtc = ownedDetails?.knowledge.createdAt
    ? formatKnowledgeReviewTimestampUtc(ownedDetails.knowledge.createdAt, language)
    : '';

  return (
    <div
      id={id}
      data-testid={`kr-detail-panel-${proposal.id}`}
      className="border-t border-border bg-muted/20 px-4 py-4 space-y-4 rounded-b-xl min-w-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
        <div className="min-w-0 space-y-0.5">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-foreground">
            {krCopy.detailHeading}
          </h4>
          <p className="text-xs text-muted-foreground leading-relaxed break-words">
            {krCopy.detailSubtitle}
          </p>
        </div>
        {ownedDetails && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="min-h-11 sm:min-h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
            data-testid={
              reloadTestIdSlot === 'header'
                ? `kr-detail-reload-${proposal.id}`
                : `kr-detail-header-reload-${proposal.id}`
            }
            disabled={loadingDetails || isSubmitting}
            onClick={() => void loadDetails()}
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5 shrink-0', loadingDetails && 'animate-spin')}
              aria-hidden="true"
            />
            <span>{krCopy.reloadDetailsButton}</span>
          </Button>
        )}
      </div>

      {pendingDecision && (
        <section
          role="alert"
          data-testid={`kr-decision-uncertain-${proposal.id}`}
          className="rounded-xl border border-amber-500/40 bg-amber-500/[0.08] p-3.5 space-y-2.5 min-w-0"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-1">
              <h5 className="text-xs font-semibold text-foreground break-words">
                {pendingDecision.errorCode === INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE
                  ? krCopy.malformedResponseTitle
                  : pendingDecision.kind === 'approve'
                    ? krCopy.uncertainApproveTitle
                    : krCopy.uncertainRejectTitle}
              </h5>
              <p className="text-xs text-muted-foreground leading-relaxed break-words">
                {pendingDecision.errorCode === INVALID_KNOWLEDGE_REVIEW_RESPONSE_CODE
                  ? krCopy.errors.INVALID_KNOWLEDGE_REVIEW_RESPONSE
                  : pendingDecision.kind === 'approve'
                    ? krCopy.uncertainApproveDescription
                    : krCopy.uncertainRejectDescription}
              </p>
              {draftDivergedFromPending && (
                <p
                  data-testid={`kr-decision-uncertain-diverged-${proposal.id}`}
                  className="rounded-md border border-amber-500/35 bg-background/80 px-2.5 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-200 leading-relaxed break-words"
                >
                  {krCopy.uncertainApproveDraftChangedNote}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`kr-decision-retry-${proposal.id}`}
              disabled={isSubmitting || loadingDetails}
              onClick={handleRetryPending}
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5 shrink-0', isSubmitting && 'animate-spin')}
                aria-hidden="true"
              />
              <span>
                {pendingDecision.kind === 'approve'
                  ? isSubmitting
                    ? krCopy.approvingButton
                    : krCopy.retryApproveButton
                  : isSubmitting
                    ? krCopy.rejectingButton
                    : krCopy.retryRejectButton}
              </span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`kr-detail-reload-${proposal.id}`}
              disabled={loadingDetails || isSubmitting}
              onClick={() => void loadDetails()}
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5 shrink-0', loadingDetails && 'animate-spin')}
                aria-hidden="true"
              />
              <span>{krCopy.reloadDetailsButton}</span>
            </Button>
          </div>
        </section>
      )}

      {ownedDecisionError && !pendingDecision && (
        <section
          role="alert"
          data-testid={`kr-decision-error-${proposal.id}`}
          data-decision-error-kind={ownedDecisionError.kind}
          className={cn(
            'rounded-xl border p-3.5 space-y-2.5 min-w-0',
            ownedDecisionError.kind === 'stale' || ownedDecisionError.kind === 'archived'
              ? 'border-amber-500/40 bg-amber-500/[0.08]'
              : 'border-destructive/35 bg-destructive/10',
          )}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {ownedDecisionError.kind === 'archived' ? (
              <Lock
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
                aria-hidden="true"
              />
            ) : (
              <ShieldAlert
                className={cn(
                  'mt-0.5 h-4 w-4 shrink-0',
                  ownedDecisionError.kind === 'stale'
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-destructive',
                )}
                aria-hidden="true"
              />
            )}
            <div className="min-w-0 space-y-1">
              <h5 className="text-xs font-semibold text-foreground break-words">
                {decisionErrorTitle(ownedDecisionError.kind, krCopy)}
              </h5>
              <p className="text-xs text-foreground/90 leading-relaxed break-words">
                {describeKnowledgeReviewDecisionError(ownedDecisionError.err, krCopy)}
              </p>
            </div>
          </div>
          {(ownedDecisionError.kind === 'stale' ||
            ownedDecisionError.kind === 'decided' ||
            ownedDecisionError.kind === 'archived' ||
            ownedDecisionError.kind === 'not_found') && (
            <div className="flex flex-wrap items-center gap-2">
              {ownedDecisionError.kind === 'stale' && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid={
                    reloadTestIdSlot === 'stale_error'
                      ? `kr-detail-reload-${proposal.id}`
                      : `kr-stale-reload-${proposal.id}`
                  }
                  disabled={loadingDetails || isSubmitting}
                  onClick={() => void loadDetails()}
                >
                  <RefreshCw
                    className={cn('h-3.5 w-3.5 shrink-0', loadingDetails && 'animate-spin')}
                    aria-hidden="true"
                  />
                  <span>{krCopy.reloadDetailsButton}</span>
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                data-testid={`kr-error-refresh-inbox-${proposal.id}`}
                onClick={onRefreshInbox}
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{krCopy.refresh}</span>
              </Button>
            </div>
          )}
        </section>
      )}

      {loadingDetails && !ownedDetails ? (
        <div
          data-testid={`kr-detail-loading-${proposal.id}`}
          aria-busy="true"
          className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3.5 py-4 text-xs text-muted-foreground"
        >
          <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-foreground/70" aria-hidden="true" />
          <span className="break-words">{krCopy.loadingDetails}</span>
        </div>
      ) : ownedDetailError ? (
        <section
          role="alert"
          data-testid={`kr-detail-error-${proposal.id}`}
          data-detail-error-kind={ownedDetailError.kind}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-3.5 min-w-0"
        >
          <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <h5 className="text-xs font-semibold text-destructive break-words">
                {decisionErrorTitle(ownedDetailError.kind, krCopy)}
              </h5>
              <p className="text-xs text-foreground/90 leading-relaxed break-words">
                {describeKnowledgeReviewDecisionError(ownedDetailError.err, krCopy)}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="min-h-11 sm:min-h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
            data-testid={
              reloadTestIdSlot === 'detail_error'
                ? `kr-detail-reload-${proposal.id}`
                : `kr-detail-error-retry-${proposal.id}`
            }
            disabled={loadingDetails}
            onClick={() => void loadDetails()}
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5 shrink-0', loadingDetails && 'animate-spin')}
              aria-hidden="true"
            />
            <span>{krCopy.retry}</span>
          </Button>
        </section>
      ) : ownedDetails ? (
        <div className="space-y-4 min-w-0">
          {/* Source citations strip */}
          <div
            data-testid={`kr-detail-citations-${proposal.id}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-card px-3 py-2 text-[11px] text-muted-foreground min-w-0"
          >
            <span
              className={cn(
                'inline-flex items-center rounded-full border px-2 py-0.5 font-medium',
                bucket === 'pending_current'
                  ? 'border-violet-500/35 bg-violet-500/10 text-violet-800 dark:text-violet-300'
                  : bucket === 'pending_stale'
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                    : bucket === 'approved'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                      : 'border-border bg-muted text-muted-foreground',
              )}
            >
              {bucket === 'approved'
                ? `${describeKnowledgeReviewProposalBucket(bucket, krCopy)} · ${formatKnowledgeReviewText(krCopy.versionTag, { version: activeProposal.appliedVersion })}`
                : describeKnowledgeReviewProposalBucket(bucket, krCopy)}
            </span>
            <span className="font-mono break-all">
              {krCopy.entryLabel}: {activeProposal.entryId}{' '}
              {formatKnowledgeReviewText(krCopy.versionTag, { version: activeProposal.baseVersion })}
            </span>
            <span className="font-mono break-all">
              {krCopy.requirementLabel}: {activeProposal.requirementId}{' '}
              {formatKnowledgeReviewText(krCopy.revisionTransition, {
                sourceVersion: activeProposal.sourceVersion,
                targetVersion: activeProposal.targetVersion,
              })}
            </span>
            <span className="font-mono break-all">
              {krCopy.sweepLabel}: {activeProposal.sweepId}
            </span>
            {createdAtUtc && (
              <span className="tabular-nums break-words">
                {krCopy.createdAtLabel}: {createdAtUtc}
              </span>
            )}
          </div>

          {/* Authoritative state banner for decided / stale / archived proposals */}
          {isDecided && (
            <section
              data-testid={`kr-detail-decided-state-${proposal.id}`}
              className={cn(
                'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-3 min-w-0',
                isApproved
                  ? 'border-emerald-500/35 bg-emerald-500/[0.07]'
                  : 'border-border bg-muted/40',
              )}
            >
              <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
                {isApproved ? (
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-300"
                    aria-hidden="true"
                  />
                ) : (
                  <XCircle
                    className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h5 className="text-xs font-semibold text-foreground break-words">
                      {isApproved ? krCopy.approvedBannerTitle : krCopy.rejectedBannerTitle}
                    </h5>
                    <span
                      className={cn(
                        'inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium',
                        isApproved
                          ? 'border-emerald-500/35 bg-background/80 text-emerald-800 dark:text-emerald-300'
                          : 'border-border bg-background/80 text-muted-foreground',
                      )}
                    >
                      {isApproved
                        ? `${krCopy.proposalStates.approved} · ${formatKnowledgeReviewText(krCopy.versionTag, { version: activeProposal.appliedVersion })}`
                        : krCopy.proposalStates.rejected}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed break-words">
                    {isApproved
                      ? formatKnowledgeReviewText(krCopy.approvedBannerDescription, {
                          appliedVersion: activeProposal.appliedVersion,
                          decidedAt: decidedAtUtc,
                        })
                      : formatKnowledgeReviewText(krCopy.rejectedBannerDescription, {
                          decidedAt: decidedAtUtc,
                        })}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                data-testid={`kr-decided-refresh-inbox-${proposal.id}`}
                onClick={onRefreshInbox}
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{krCopy.refresh}</span>
              </Button>
            </section>
          )}

          {!isDecided && archivedLocked && !ownedDecisionError && (
            <section
              data-testid={`kr-detail-archived-state-${proposal.id}`}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/[0.07] px-3.5 py-3 min-w-0"
            >
              <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
                <Lock
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-1">
                  <h5 className="text-xs font-semibold text-foreground break-words">
                    {krCopy.archivedDecisionBannerTitle}
                  </h5>
                  <p className="text-xs text-muted-foreground leading-relaxed break-words">
                    {krCopy.archivedDecisionBannerDescription}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                data-testid={`kr-archived-refresh-inbox-${proposal.id}`}
                onClick={onRefreshInbox}
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{krCopy.refresh}</span>
              </Button>
            </section>
          )}

          {!isDecided && !archivedLocked && isStale && !ownedDecisionError && (
            <section
              data-testid={`kr-detail-stale-state-${proposal.id}`}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/[0.07] px-3.5 py-3 min-w-0"
            >
              <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-1">
                  <h5 className="text-xs font-semibold text-foreground break-words">
                    {krCopy.pendingStaleBannerTitle}
                  </h5>
                  <p className="text-xs text-muted-foreground leading-relaxed break-words">
                    {krCopy.pendingStaleBannerDescription}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                onClick={onRefreshInbox}
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{krCopy.refresh}</span>
              </Button>
            </section>
          )}

          {/* Old approved knowledge block */}
          <section
            data-testid={`kr-detail-old-knowledge-${proposal.id}`}
            className="rounded-xl border border-border bg-card p-3.5 space-y-2.5 min-w-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <h5 className="text-xs font-semibold text-foreground break-words">
                  {krCopy.oldKnowledgeHeading}
                </h5>
                <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground">
                  {formatKnowledgeReviewText(krCopy.versionTag, {
                    version: ownedDetails.knowledge.version,
                  })}
                </span>
                {ownedDetails.knowledge.withdrawn && (
                  <span className="rounded-full border border-rose-500/35 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-800 dark:text-rose-300">
                    {krCopy.oldKnowledgeWithdrawnBadge}
                  </span>
                )}
              </div>
              {(knowledgeApprovedAtUtc || knowledgeCreatedAtUtc) && (
                <span className="text-[11px] tabular-nums text-muted-foreground break-words">
                  {knowledgeApprovedAtUtc
                    ? `${krCopy.oldKnowledgeApprovedAtLabel}: ${knowledgeApprovedAtUtc}`
                    : `${krCopy.oldKnowledgeCreatedAtLabel}: ${knowledgeCreatedAtUtc}`}
                </span>
              )}
            </div>

            <div className="min-w-0 space-y-1">
              <div className="text-[11px] font-medium text-muted-foreground">
                {krCopy.oldKnowledgeTitleLabel}
              </div>
              <div className="text-sm font-medium text-foreground break-words">
                {ownedDetails.knowledge.title}
              </div>
            </div>

            <div className="min-w-0 space-y-1">
              <div className="text-[11px] font-medium text-muted-foreground">
                {krCopy.oldKnowledgeBodyLabel}
              </div>
              <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/80 bg-muted/30 p-3 font-sans text-xs leading-relaxed text-foreground elegant-scrollbar">
                {ownedDetails.knowledge.body}
              </pre>
            </div>
          </section>

          {/* Side-by-side requirement revisions */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
            <section
              data-testid={`kr-detail-source-spec-${proposal.id}`}
              className="rounded-xl border border-border bg-card p-3.5 space-y-2 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <GitCompareArrows
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <h5 className="text-xs font-semibold text-foreground break-words">
                    {krCopy.sourceRequirementHeading}
                  </h5>
                </div>
                <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                  {formatKnowledgeReviewText(krCopy.versionTag, {
                    version: activeProposal.sourceVersion,
                  })}
                </span>
              </div>
              <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/80 bg-muted/30 p-3 font-sans text-xs leading-relaxed text-foreground elegant-scrollbar">
                {ownedDetails.sourceSpecification || krCopy.emptySpecificationText}
              </pre>
            </section>

            <section
              data-testid={`kr-detail-target-spec-${proposal.id}`}
              className="rounded-xl border border-violet-500/35 bg-card p-3.5 space-y-2 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <GitCompareArrows
                    className="h-3.5 w-3.5 shrink-0 text-violet-700 dark:text-violet-300"
                    aria-hidden="true"
                  />
                  <h5 className="text-xs font-semibold text-foreground break-words">
                    {krCopy.targetRequirementHeading}
                  </h5>
                </div>
                <span className="rounded-full border border-violet-500/35 bg-violet-500/10 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-violet-800 dark:text-violet-300">
                  {formatKnowledgeReviewText(krCopy.versionTag, {
                    version: activeProposal.targetVersion,
                  })}
                </span>
              </div>
              <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-violet-500/25 bg-violet-500/[0.04] p-3 font-sans text-xs leading-relaxed text-foreground elegant-scrollbar">
                {ownedDetails.targetSpecification || krCopy.emptySpecificationText}
              </pre>
            </section>
          </div>

          {/* Editable approval editor & explicit Approve / Reject actions */}
          <section
            data-testid={`kr-decision-editor-${proposal.id}`}
            className="rounded-xl border border-border bg-card p-3.5 space-y-3 min-w-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h5 className="text-xs font-semibold text-foreground break-words">
                  {krCopy.editorHeading}
                </h5>
                {draftDirty && !isDecided && (
                  <span className="rounded-full border border-violet-500/35 bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-800 dark:text-violet-300">
                    {krCopy.dirtyBadge}
                  </span>
                )}
              </div>
              {draftDirty && !isDecided && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid={`kr-draft-reset-${proposal.id}`}
                  disabled={isSubmitting || loadingDetails || mutationsLocked || isStale}
                  onClick={handleResetDraft}
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{krCopy.resetToBaselineButton}</span>
                </Button>
              )}
            </div>

            {!isDecided && !isStale && !mutationsLocked && (
              <p className="text-xs text-muted-foreground leading-relaxed break-words">
                {formatKnowledgeReviewText(krCopy.nextApprovedVersionHint, {
                  version: activeProposal.baseVersion + 1,
                  targetVersion: activeProposal.targetVersion,
                })}
              </p>
            )}

            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor={`kr-approve-title-input-${proposal.id}`}
                  className="text-xs font-medium text-foreground"
                >
                  {krCopy.titleLabel}
                </label>
                <span
                  data-testid={`kr-approve-title-bytes-${proposal.id}`}
                  className={cn(
                    'font-mono text-[11px] tabular-nums',
                    titleOverLimit ? 'font-semibold text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {formatKnowledgeReviewText(krCopy.bytesCounter, {
                    used: formatByteCount(titleBytes),
                    max: formatByteCount(KNOWLEDGE_REVIEW_TITLE_MAX_BYTES),
                  })}
                </span>
              </div>
              <Input
                id={`kr-approve-title-input-${proposal.id}`}
                data-testid={`kr-approve-title-${proposal.id}`}
                value={effectiveDraft.title}
                onChange={(event) => handleTitleChange(event.target.value)}
                placeholder={krCopy.titlePlaceholder}
                readOnly={isStale}
                disabled={isSubmitting || mutationsLocked}
                aria-invalid={titleOverLimit || validationCode === 'KNOWLEDGE_REVIEW_TITLE_REQUIRED'}
                className="w-full min-w-0 bg-background"
              />
            </div>

            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor={`kr-approve-body-input-${proposal.id}`}
                  className="text-xs font-medium text-foreground"
                >
                  {krCopy.bodyLabel}
                </label>
                <span
                  data-testid={`kr-approve-body-bytes-${proposal.id}`}
                  className={cn(
                    'font-mono text-[11px] tabular-nums',
                    bodyOverLimit ? 'font-semibold text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {formatKnowledgeReviewText(krCopy.bytesCounter, {
                    used: formatByteCount(bodyBytes),
                    max: formatByteCount(KNOWLEDGE_REVIEW_BODY_MAX_BYTES),
                  })}
                </span>
              </div>
              <textarea
                id={`kr-approve-body-input-${proposal.id}`}
                data-testid={`kr-approve-body-${proposal.id}`}
                value={effectiveDraft.body}
                onChange={(event) => handleBodyChange(event.target.value)}
                placeholder={krCopy.bodyPlaceholder}
                rows={6}
                readOnly={isStale}
                disabled={isSubmitting || mutationsLocked}
                aria-invalid={bodyOverLimit || validationCode === 'KNOWLEDGE_REVIEW_BODY_REQUIRED'}
                className="w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed text-foreground shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 resize-y elegant-scrollbar"
              />
            </div>

            {validationMessage && (
              <div
                role="alert"
                data-testid={`kr-approve-validation-error-${proposal.id}`}
                className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive break-words"
              >
                {validationMessage}
              </div>
            )}

            {isStale && !isDecided && !mutationsLocked && (
              <p className="text-xs text-amber-800 dark:text-amber-300 break-words">
                {krCopy.approveBlockedStaleHint}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/80 pt-3">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                data-testid={`kr-reject-btn-${proposal.id}`}
                disabled={rejectDisabled}
                onClick={handleRejectClick}
              >
                <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {submittingKind === 'reject'
                    ? krCopy.rejectingButton
                    : isStale
                      ? krCopy.rejectStaleButton
                      : krCopy.rejectButton}
                </span>
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                data-testid={`kr-approve-btn-${proposal.id}`}
                disabled={approveDisabled}
                onClick={handleApproveClick}
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {submittingKind === 'approve' ? krCopy.approvingButton : krCopy.approveButton}
                </span>
              </Button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
