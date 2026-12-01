import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpenCheck,
  ChevronDown,
  ChevronUp,
  FolderKanban,
  Info,
} from 'lucide-react';
import type { Language } from '../../lib/i18n';
import {
  INBOX_KNOWLEDGE_REVIEW_LIMIT,
  type ActionInboxKnowledgeReviewItem,
} from '../../lib/actionInbox';
import { formatActionInboxText, type ActionInboxText } from '../../lib/actionInboxI18n';
import {
  classifyKnowledgeReviewProposalBucket,
  formatKnowledgeReviewTimestampUtc,
  knowledgeReviewScopeKey,
  type KnowledgeReviewDraft,
  type KnowledgeReviewPendingDecision,
  type KnowledgeReviewProposal,
} from '../../lib/knowledgeReview';
import {
  describeKnowledgeReviewProposalBucket,
  formatKnowledgeReviewText,
  knowledgeReviewText,
} from '../../lib/knowledgeReviewI18n';
import { Button } from '../ui';
import { cn } from '../../lib/utils';
import { KnowledgeReviewDetailPanel } from './KnowledgeReviewDetailPanel';

function handleSpaClick(
  event: React.MouseEvent<HTMLAnchorElement>,
  targetPath: string,
  onNavigate: (path: string) => void,
) {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  ) {
    return;
  }
  event.preventDefault();
  onNavigate(targetPath);
}

export type KnowledgeReviewCardProps = {
  userId: string;
  item: ActionInboxKnowledgeReviewItem;
  authoritativeProposal?: KnowledgeReviewProposal;
  expanded: boolean;
  onToggleExpanded: () => void;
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

export function KnowledgeReviewCard({
  userId,
  item,
  authoritativeProposal,
  expanded,
  onToggleExpanded,
  draft,
  onDraftChange,
  onDraftClear,
  pendingDecision,
  onPendingDecisionChange,
  onProposalUpdated,
  onDecisionCommitted,
  onRefreshInbox,
  language,
}: KnowledgeReviewCardProps) {
  const krCopy = knowledgeReviewText[language];
  const { proposal } = item;
  const displayProposal: KnowledgeReviewProposal = authoritativeProposal ?? proposal;
  const bucket = classifyKnowledgeReviewProposalBucket(displayProposal);
  const scopeKey = knowledgeReviewScopeKey(userId, proposal.projectId, proposal.id);
  const detailPanelId = `kr-detail-panel-${proposal.id}`;

  const projectLabel =
    displayProposal.projectName || displayProposal.projectId || krCopy.untitledProject;
  const entryLabel = displayProposal.entryTitle || displayProposal.entryId;
  const createdAtUtc = formatKnowledgeReviewTimestampUtc(displayProposal.createdAt, language);
  const proposalIdLabel = krCopy.proposalLabel;

  const bucketLabel =
    bucket === 'pending_current'
      ? krCopy.currentBadge
      : bucket === 'approved'
        ? `${describeKnowledgeReviewProposalBucket(bucket, krCopy)} · ${formatKnowledgeReviewText(krCopy.versionTag, { version: displayProposal.appliedVersion })}`
        : describeKnowledgeReviewProposalBucket(bucket, krCopy);

  const borderTone =
    bucket === 'pending_current'
      ? 'border-violet-500/35'
      : bucket === 'pending_stale'
        ? 'border-amber-500/40'
        : bucket === 'approved'
          ? 'border-emerald-500/35'
          : 'border-border';

  const headerTone =
    bucket === 'pending_current'
      ? 'border-violet-500/20 bg-violet-500/[0.06]'
      : bucket === 'pending_stale'
        ? 'border-amber-500/20 bg-amber-500/[0.06]'
        : bucket === 'approved'
          ? 'border-emerald-500/20 bg-emerald-500/[0.06]'
          : 'border-border bg-muted/35';

  const badgeTone =
    bucket === 'pending_current'
      ? 'border-violet-500/35 bg-violet-500/15 text-violet-800 dark:text-violet-300'
      : bucket === 'pending_stale'
        ? 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300'
        : bucket === 'approved'
          ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
          : 'border-border bg-secondary text-foreground';

  const bucketPillTone =
    bucket === 'pending_current'
      ? 'border-violet-500/30 text-violet-800 dark:text-violet-300'
      : bucket === 'pending_stale'
        ? 'border-amber-500/30 text-amber-800 dark:text-amber-300'
        : bucket === 'approved'
          ? 'border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
          : 'border-border text-muted-foreground';

  return (
    <li>
      <article
        data-testid={`inbox-item-knowledge-review-${proposal.id}`}
        data-inbox-kind="knowledge_review"
        data-inbox-priority={item.priority}
        data-project-id={proposal.projectId}
        data-proposal-id={proposal.id}
        data-knowledge-review-bucket={bucket}
        className={cn('rounded-xl border bg-card shadow-xs transition-colors min-w-0', borderTone)}
      >
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 rounded-t-xl min-w-0',
            headerTone,
          )}
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold',
                badgeTone,
              )}
            >
              <BookOpenCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{krCopy.inboxBadge}</span>
            </span>
            <span
              data-testid={`inbox-knowledge-review-bucket-${proposal.id}`}
              className={cn(
                'inline-flex items-center rounded-full border bg-background/80 px-2 py-0.5 text-[11px] font-medium',
                bucketPillTone,
              )}
            >
              {bucketLabel}
            </span>
            <span className="rounded-full border border-border bg-background/80 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground/90">
              {formatKnowledgeReviewText(krCopy.versionTag, {
                version: displayProposal.baseVersion,
              })}
            </span>
            <span className="rounded-full border border-violet-500/25 bg-background/80 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-violet-800 dark:text-violet-300">
              {formatKnowledgeReviewText(krCopy.revisionTransition, {
                sourceVersion: displayProposal.sourceVersion,
                targetVersion: displayProposal.targetVersion,
              })}
            </span>
          </div>

          <span
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground"
            data-testid="inbox-knowledge-review-project-chip"
          >
            <FolderKanban className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate font-medium text-foreground/90">{projectLabel}</span>
          </span>
        </div>

        <div className="p-4 space-y-3 min-w-0">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground break-words">{entryLabel}</h3>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 pt-3 min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground min-w-0">
              <span className="break-all">
                {krCopy.projectLabel}: {displayProposal.projectId}
              </span>
              <span className="break-all">
                {krCopy.entryLabel}: {displayProposal.entryId}
              </span>
              <span className="break-all">
                {krCopy.requirementLabel}: {displayProposal.requirementId}
              </span>
              <span className="break-all">
                {krCopy.sweepLabel}: {displayProposal.sweepId}
              </span>
              <span className="break-all">
                {proposalIdLabel}: {displayProposal.id}
              </span>
              {createdAtUtc && (
                <span className="tabular-nums break-words">
                  {krCopy.createdAtLabel}: {createdAtUtc}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant={expanded ? 'secondary' : 'primary'}
              size="sm"
              className="min-h-11 sm:min-h-9 max-w-full shrink-0 gap-1.5 rounded-lg px-3.5 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
              data-testid={`inbox-open-knowledge-review-${proposal.id}`}
              aria-expanded={expanded}
              aria-controls={detailPanelId}
              onClick={onToggleExpanded}
            >
              <span>{expanded ? krCopy.close : krCopy.inboxReviewAction}</span>
              {expanded ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>

        {expanded && (
          <KnowledgeReviewDetailPanel
            key={scopeKey}
            id={detailPanelId}
            userId={userId}
            proposal={displayProposal}
            draft={draft}
            onDraftChange={onDraftChange}
            onDraftClear={onDraftClear}
            pendingDecision={pendingDecision}
            onPendingDecisionChange={onPendingDecisionChange}
            onProposalUpdated={onProposalUpdated}
            onDecisionCommitted={onDecisionCommitted}
            onRefreshInbox={onRefreshInbox}
            language={language}
          />
        )}
      </article>
    </li>
  );
}

type KnowledgeReviewsUnavailableBannerProps = {
  copy: ActionInboxText;
  onNavigate: (path: string) => void;
};

export function KnowledgeReviewsUnavailableBanner({
  copy,
  onNavigate,
}: KnowledgeReviewsUnavailableBannerProps) {
  return (
    <section
      data-testid="inbox-knowledge-reviews-unavailable-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/[0.06] px-4 py-3.5 min-w-0"
    >
      <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-1">
          <h2 className="text-sm font-semibold text-foreground break-words">
            {copy.knowledgeReviewsUnavailableTitle}
          </h2>
          <p className="text-xs text-muted-foreground leading-relaxed break-words">
            {copy.knowledgeReviewsUnavailableBody}
          </p>
        </div>
      </div>
      <a
        href="/work"
        data-testid="inbox-knowledge-reviews-unavailable-link"
        onClick={(event) => handleSpaClick(event, '/work', onNavigate)}
        className="inline-flex min-h-11 sm:min-h-8 max-w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-500/35 bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>{copy.knowledgeReviewsUnavailableAction}</span>
        <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      </a>
    </section>
  );
}

type MoreKnowledgeReviewsBannerProps = {
  copy: ActionInboxText;
};

export function MoreKnowledgeReviewsBanner({ copy }: MoreKnowledgeReviewsBannerProps) {
  return (
    <div
      data-testid="inbox-more-knowledge-reviews-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3 min-w-0"
    >
      <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-semibold text-foreground break-words">
            {formatActionInboxText(copy.moreKnowledgeReviewsTitle, {
              limit: INBOX_KNOWLEDGE_REVIEW_LIMIT,
            })}
          </div>
          <p className="text-xs text-muted-foreground break-words">
            {copy.moreKnowledgeReviewsBody}
          </p>
        </div>
      </div>
    </div>
  );
}
