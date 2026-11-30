import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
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
import type { Requirement } from '../../lib/projectWork';
import type { ProjectWorkText } from '../../lib/projectWorkI18n';
import {
  KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES,
  KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES,
  classifyKnowledgeCandidateBucket,
  formatWorkTimestamp,
  isDraftMatchingPendingApproval,
  isKnowledgeCandidateDraftDirty,
  orchestrationRunPath,
  shouldPreserveDirtyStaleDraft,
  utf8ByteLength,
  type KnowledgeCandidateBucket,
  type KnowledgeCandidateDraft,
  type PendingKnowledgeCandidateAction,
  type ProjectKnowledgeCandidate,
  type ProjectKnowledgeCandidateValidationCode,
} from '../../lib/projectKnowledgeCandidates';
import {
  describeKnowledgeCandidateBucket,
  describeProjectKnowledgeCandidateValidation,
  type ProjectKnowledgeCandidatesText,
} from '../../lib/projectKnowledgeCandidatesI18n';
import { cn } from '../../lib/utils';
import { Button, Input } from '../ui';
import {
  KnowledgeCandidateErrorAlert,
  type CandidateErrorState,
} from './KnowledgeCandidateErrorAlert';

export type SessionDecisionNotice =
  | {
      kind: 'approved';
      title: string;
      entryId?: string;
    }
  | {
      kind: 'rejected';
    };

export type KnowledgeCandidateCardProps = {
  candidate: ProjectKnowledgeCandidate;
  archived: boolean;
  decidedLocked?: boolean;
  loading: boolean;
  linkedRequirement: Requirement | null;
  language: Language;
  kt: ProjectKnowledgeCandidatesText;
  wt: ProjectWorkText;
  submitting: 'approve' | 'reject' | null;
  cardError: CandidateErrorState | null;
  validationCode: ProjectKnowledgeCandidateValidationCode | null;
  pendingAction: PendingKnowledgeCandidateAction | null;
  sessionNotice: SessionDecisionNotice | null;
  copiedSha: boolean;
  existingDraft: KnowledgeCandidateDraft | null;
  activeDraft: KnowledgeCandidateDraft | null;
  editorOpen: boolean;
  onSelectTask: (taskId: string, deliveryId?: string) => void;
  onSelectRequirement: (requirementId: string) => void;
  onSpaLinkClick: (event: React.MouseEvent<HTMLAnchorElement>, targetPath: string) => void;
  onCopySha: (deliveryId: string, sha: string) => void;
  onDismissSessionNotice: (deliveryId: string) => void;
  onStaleRefresh: (deliveryId: string) => void;
  onToggleEditor: (candidate: ProjectKnowledgeCandidate) => void;
  onDraftFieldChange: (
    candidate: ProjectKnowledgeCandidate,
    patch: Partial<{ title: string; body: string }>,
  ) => void;
  onResetDraftToTemplate: (candidate: ProjectKnowledgeCandidate) => void;
  onApproveCandidate: (candidate: ProjectKnowledgeCandidate) => void;
  onRejectCandidate: (candidate: ProjectKnowledgeCandidate) => void;
  onRetryPendingApprove: (deliveryId: string) => void;
  onRetryPendingReject: (deliveryId: string) => void;
  onDismissPendingAction: (deliveryId: string) => void;
  onDismissCardError: (deliveryId: string) => void;
};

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

export function KnowledgeCandidateCard({
  candidate,
  archived,
  decidedLocked = false,
  loading,
  linkedRequirement,
  language,
  kt,
  wt,
  submitting,
  cardError,
  validationCode,
  pendingAction,
  sessionNotice,
  copiedSha,
  existingDraft,
  activeDraft,
  editorOpen,
  onSelectTask,
  onSelectRequirement,
  onSpaLinkClick,
  onCopySha,
  onDismissSessionNotice,
  onStaleRefresh,
  onToggleEditor,
  onDraftFieldChange,
  onResetDraftToTemplate,
  onApproveCandidate,
  onRejectCandidate,
  onRetryPendingApprove,
  onRetryPendingReject,
  onDismissPendingAction,
  onDismissCardError,
}: KnowledgeCandidateCardProps) {
  const deliveryId = candidate.deliveryId;
  const bucket = classifyKnowledgeCandidateBucket(candidate);
  const acceptedFormatted =
    candidate.acceptedAt > 0 ? formatWorkTimestamp(candidate.acceptedAt, language) : '';
  const decidedFormatted =
    candidate.decidedAt && candidate.decidedAt > 0
      ? formatWorkTimestamp(candidate.decidedAt, language)
      : '';
  const validationMessage = describeProjectKnowledgeCandidateValidation(validationCode, kt);

  const controlsAllowed = !archived && !decidedLocked;
  const draftDirty = isKnowledgeCandidateDraftDirty(activeDraft);
  const titleBytes = activeDraft ? utf8ByteLength(activeDraft.title.trim()) : 0;
  const bodyBytes = activeDraft ? utf8ByteLength(activeDraft.body.trim()) : 0;

  const showPendingApproveBanner = Boolean(
    controlsAllowed &&
      bucket === 'pending_current' &&
      pendingAction?.uncertain &&
      pendingAction.kind === 'approve',
  );
  const showPendingRejectBanner = Boolean(
    controlsAllowed &&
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
    !decidedLocked && shouldPreserveDirtyStaleDraft(existingDraft, bucket),
  );

  return (
    <article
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
            {bucket === 'pending_stale' && <AlertTriangle className="h-3 w-3 shrink-0" />}
            {bucket === 'rejected' && <Ban className="h-3 w-3 shrink-0" />}
            <span>{describeKnowledgeCandidateBucket(bucket, kt)}</span>
          </span>

          <span
            data-testid={`work-kc-freshness-${deliveryId}`}
            className={cn(
              'work-badge',
              candidate.current ? 'work-badge-version' : 'work-badge-stale-version',
            )}
          >
            {candidate.current ? kt.currentBadge : kt.staleBadge}
          </span>

          {bucket === 'pending_current' && controlsAllowed && (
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
              title={`${linkedRequirement ? linkedRequirement.title : candidate.requirementId} (${kt.versionPrefix}${candidate.requirementVersion})`}
              className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 break-words text-left">
                {linkedRequirement ? linkedRequirement.title : candidate.requirementId}
              </span>
              <span className="work-badge work-badge-version py-0 shrink-0">
                {kt.versionPrefix}
                {candidate.requirementVersion}
              </span>
            </button>
          ) : (
            <span className="work-badge work-badge-standalone">{kt.standaloneVersionLabel}</span>
          )}

          {candidate.runId && (
            <a
              href={orchestrationRunPath(candidate.runId)}
              onClick={(event) => onSpaLinkClick(event, orchestrationRunPath(candidate.runId))}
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
            <span className="text-[11px] text-muted-foreground">{kt.gitHeadLabel}</span>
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
                onClick={() => onCopySha(deliveryId, candidate.gitHead)}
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
            <span className="text-[11px] text-muted-foreground">{kt.promptSeqLabel}</span>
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
            <span className="text-[11px] text-muted-foreground">{kt.evidenceSeqLabel}</span>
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
              <span className="text-[11px] text-muted-foreground">{kt.sourceDigestLabel}</span>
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
                onClick={() => onDismissSessionNotice(deliveryId)}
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
                <p className="leading-relaxed opacity-90">{kt.approvedBannerDescription}</p>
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
                <span className="leading-relaxed text-foreground">{kt.rejectedSuccessNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => onDismissSessionNotice(deliveryId)}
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
                <div className="font-semibold text-foreground">{kt.rejectedBannerTitle}</div>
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
                <p className="leading-relaxed opacity-90">{kt.staleBannerDescription}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="gap-1.5"
                onClick={() => onStaleRefresh(deliveryId)}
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
                <div className="text-[11px] font-medium text-muted-foreground">{kt.titleLabel}</div>
                <div className="rounded border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground break-words">
                  {existingDraft.title}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-muted-foreground">{kt.bodyLabel}</div>
                <pre className="work-spec-body rounded border border-border bg-background px-2.5 py-2 text-xs text-foreground font-sans">
                  {existingDraft.body}
                </pre>
              </div>
            </div>
          )}

          {controlsAllowed && (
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
                onClick={() => onRejectCandidate(candidate)}
                disabled={Boolean(submitting)}
                data-testid={`work-kc-reject-btn-${deliveryId}`}
              >
                {submitting === 'reject' ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Ban className="h-3.5 w-3.5" />
                )}
                <span>
                  {submitting === 'reject' ? kt.rejectingButton : kt.rejectStaleButton}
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
                onClick={() => onRetryPendingApprove(deliveryId)}
                disabled={Boolean(submitting)}
                data-testid={`work-kc-retry-approve-${deliveryId}`}
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5', submitting === 'approve' && 'animate-spin')}
                />
                <span>
                  {submitting === 'approve' ? kt.approvingButton : kt.retryApproveButton}
                </span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="gap-1.5"
                onClick={() => onRetryPendingReject(deliveryId)}
                disabled={Boolean(submitting)}
                data-testid={`work-kc-retry-reject-${deliveryId}`}
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5', submitting === 'reject' && 'animate-spin')}
                />
                <span>{submitting === 'reject' ? kt.rejectingButton : kt.retryRejectButton}</span>
              </Button>
            )}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onDismissPendingAction(deliveryId)}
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
          retryTestId={`work-kc-card-error-retry-${deliveryId}`}
          onRetry={
            cardError.code === 'KNOWLEDGE_CANDIDATE_STALE' ||
            cardError.code === 'KNOWLEDGE_CANDIDATE_DECIDED'
              ? () => onStaleRefresh(deliveryId)
              : undefined
          }
          retryDisabled={loading}
          retryLabel={kt.conflictRefreshButton}
          onDismiss={() => onDismissCardError(deliveryId)}
          dismissLabel={wt.deepLinkDismiss}
        />
      )}

      {/* State 4: Pending Current (Actionable Proposal Draft — hidden on archived projects or decided lock) */}
      {bucket === 'pending_current' && controlsAllowed && (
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
                onClick={() => onToggleEditor(candidate)}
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
                  onClick={() => onRejectCandidate(candidate)}
                  disabled={Boolean(submitting)}
                  data-testid={`work-kc-reject-btn-${deliveryId}`}
                >
                  {submitting === 'reject' ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Ban className="h-3.5 w-3.5" />
                  )}
                  <span>{submitting === 'reject' ? kt.rejectingButton : kt.rejectButton}</span>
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
                <span className="work-badge work-badge-kc-proposal py-0">{kt.proposalBadge}</span>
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
                    {titleBytes} / {KNOWLEDGE_CANDIDATE_TITLE_MAX_BYTES} {kt.bytesUnit}
                  </span>
                </div>
                <Input
                  id={`work-kc-title-${deliveryId}`}
                  type="text"
                  value={activeDraft.title}
                  onChange={(event) => onDraftFieldChange(candidate, { title: event.target.value })}
                  placeholder={kt.titlePlaceholder}
                  disabled={Boolean(submitting)}
                  data-testid={`work-kc-title-input-${deliveryId}`}
                  className="h-9 border-border bg-card text-xs"
                />
                <p className="text-[11px] text-muted-foreground">{kt.titleLimitHint}</p>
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
                    {KNOWLEDGE_CANDIDATE_BODY_MAX_BYTES.toLocaleString('en-US')} {kt.bytesUnit}
                  </span>
                </div>
                <textarea
                  id={`work-kc-body-${deliveryId}`}
                  rows={8}
                  value={activeDraft.body}
                  onChange={(event) => onDraftFieldChange(candidate, { body: event.target.value })}
                  placeholder={kt.bodyPlaceholder}
                  disabled={Boolean(submitting)}
                  data-testid={`work-kc-body-input-${deliveryId}`}
                  className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
                />
                <p className="text-[11px] text-muted-foreground">{kt.bodyLimitHint}</p>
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
                  <span className="min-w-0 break-words leading-relaxed">{validationMessage}</span>
                </div>
              )}

              {/* Explicit Editor Action Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 border border-border text-muted-foreground hover:text-foreground"
                  onClick={() => onResetDraftToTemplate(candidate)}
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
                    onClick={() => onRejectCandidate(candidate)}
                    disabled={Boolean(submitting)}
                    data-testid={`work-kc-reject-btn-${deliveryId}`}
                  >
                    {submitting === 'reject' ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Ban className="h-3.5 w-3.5" />
                    )}
                    <span>{submitting === 'reject' ? kt.rejectingButton : kt.rejectButton}</span>
                  </Button>

                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => onApproveCandidate(candidate)}
                    disabled={Boolean(submitting)}
                    data-testid={`work-kc-approve-btn-${deliveryId}`}
                  >
                    {submitting === 'approve' ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {submitting === 'approve' ? kt.approvingButton : kt.approveButton}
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
}
