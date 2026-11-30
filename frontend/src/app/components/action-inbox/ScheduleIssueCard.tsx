import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Clock,
  FolderKanban,
  Info,
} from 'lucide-react';
import type { Language } from '../../lib/i18n';
import {
  INBOX_SCHEDULE_ISSUE_LIMIT,
  type ActionInboxScheduleIssueItem,
} from '../../lib/actionInbox';
import { formatActionInboxText, type ActionInboxText } from '../../lib/actionInboxI18n';
import { formatScheduleTimestamp } from '../../lib/projectSchedules';
import {
  describeScheduleOccurrenceReason,
  projectSchedulesText,
} from '../../lib/projectSchedulesI18n';
import { cn } from '../../lib/utils';

const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;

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

type ScheduleIssueCardProps = {
  item: ActionInboxScheduleIssueItem;
  copy: ActionInboxText;
  language: Language;
  onNavigate: (path: string) => void;
};

export function ScheduleIssueCard({
  item,
  copy,
  language,
  onNavigate,
}: ScheduleIssueCardProps) {
  const { issue } = item;
  const isBlocked = issue.state === 'blocked';
  const rawReason = issue.reason.trim();
  const isReasonCode = REASON_CODE_PATTERN.test(rawReason);
  const localizedReason = rawReason
    ? describeScheduleOccurrenceReason(rawReason, projectSchedulesText[language])
    : '';
  const hasDistinctExplanation =
    isReasonCode && localizedReason.length > 0 && localizedReason !== rawReason;
  const formattedNextAttempt =
    !isBlocked && typeof issue.nextAttemptAt === 'number' && issue.nextAttemptAt > 0
      ? formatScheduleTimestamp(issue.nextAttemptAt, language)
      : '';
  const projectLabel = issue.projectName || issue.projectId || copy.untitledProject;
  const taskLabel = issue.taskTitle || issue.taskId || copy.untitledTask;

  return (
    <li>
      <article
        data-testid={`inbox-item-schedule-issue-${issue.occurrenceId}`}
        data-inbox-kind="schedule_issue"
        data-inbox-priority={item.priority}
        data-schedule-issue-state={issue.state}
        data-schedule-id={issue.scheduleId}
        data-occurrence-id={issue.occurrenceId}
        className={cn(
          'rounded-xl border bg-card shadow-xs transition-colors',
          isBlocked ? 'border-rose-500/40' : 'border-amber-500/40',
        )}
      >
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 rounded-t-xl',
            isBlocked
              ? 'border-rose-500/20 bg-rose-500/[0.06]'
              : 'border-amber-500/20 bg-amber-500/[0.06]',
          )}
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold',
                isBlocked
                  ? 'border-rose-500/35 bg-rose-500/15 text-rose-800 dark:text-rose-300'
                  : 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300',
              )}
            >
              <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.scheduleIssueBadge}</span>
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full border bg-background/80 px-2 py-0.5 text-[11px] font-medium',
                isBlocked
                  ? 'border-rose-500/30 text-rose-800 dark:text-rose-300'
                  : 'border-amber-500/30 text-amber-800 dark:text-amber-300',
              )}
            >
              {isBlocked ? (
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span>{isBlocked ? copy.scheduleIssueBlockedTag : copy.scheduleIssueDeferredTag}</span>
            </span>
            <span
              className={cn(
                'rounded-full border bg-background/80 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums',
                isBlocked
                  ? 'border-rose-500/25 text-rose-800 dark:text-rose-300'
                  : 'border-amber-500/25 text-amber-800 dark:text-amber-300',
              )}
            >
              {formatActionInboxText(copy.deliveryRequirementVersion, {
                version: issue.requirementVersion,
              })}
            </span>
          </div>

          <span
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground"
            data-testid="inbox-schedule-issue-project-chip"
          >
            <FolderKanban className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate font-medium text-foreground/90">{projectLabel}</span>
          </span>
        </div>

        <div className="p-4 space-y-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground break-words">{taskLabel}</h3>
          </div>

          <div
            data-testid={`inbox-schedule-issue-reason-${issue.occurrenceId}`}
            className={cn(
              'rounded-lg border px-3 py-2.5 text-xs space-y-1.5 min-w-0',
              isBlocked
                ? 'border-rose-500/25 bg-rose-500/[0.04]'
                : 'border-amber-500/25 bg-amber-500/[0.04]',
            )}
          >
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-medium text-muted-foreground">
                {copy.scheduleIssueReasonLabel}
              </span>
              {isReasonCode && (
                <code className="max-w-full break-all rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  {rawReason}
                </code>
              )}
            </div>
            {!rawReason ? (
              <p className="text-muted-foreground leading-relaxed break-words">
                {copy.scheduleIssueNoReason}
              </p>
            ) : hasDistinctExplanation ? (
              <p className="text-foreground/90 leading-relaxed break-words">{localizedReason}</p>
            ) : !isReasonCode ? (
              <p className="text-foreground/90 leading-relaxed break-words">{localizedReason}</p>
            ) : null}
          </div>

          {formattedNextAttempt && (
            <div
              data-testid={`inbox-schedule-issue-next-attempt-${issue.occurrenceId}`}
              className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground min-w-0"
            >
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="font-medium text-foreground/80">
                {copy.scheduleIssueNextRetryLabel}:
              </span>
              <span className="tabular-nums text-foreground/90 break-words">
                {formattedNextAttempt}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 pt-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground min-w-0">
              <span className="break-all">
                {copy.scheduleIssueProjectLabel}: {issue.projectId}
              </span>
              <span className="break-all">
                {copy.scheduleIssueTaskLabel}: {issue.taskId}
              </span>
              <span className="break-all">
                {copy.scheduleIssueScheduleLabel}: {issue.scheduleId}
              </span>
              <span className="break-all">
                {copy.scheduleIssueOccurrenceLabel}: {issue.occurrenceId}
              </span>
            </div>
            <a
              href={item.targetPath}
              data-testid={`inbox-open-schedule-issue-${issue.occurrenceId}`}
              onClick={(event) => handleSpaClick(event, item.targetPath, onNavigate)}
              className={cn(
                'inline-flex min-h-11 sm:min-h-9 max-w-full items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                isBlocked
                  ? 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm'
                  : 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
              )}
            >
              <span>{copy.scheduleIssueOpenAction}</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </a>
          </div>
        </div>
      </article>
    </li>
  );
}

type ScheduleIssueBannerProps = {
  copy: ActionInboxText;
  onNavigate: (path: string) => void;
};

export function ScheduleIssuesUnavailableBanner({
  copy,
  onNavigate,
}: ScheduleIssueBannerProps) {
  return (
    <section
      data-testid="inbox-schedule-issues-unavailable-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/[0.06] px-4 py-3.5"
    >
      <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-1">
          <h2 className="text-sm font-semibold text-foreground break-words">
            {copy.scheduleIssuesUnavailableTitle}
          </h2>
          <p className="text-xs text-muted-foreground leading-relaxed break-words">
            {copy.scheduleIssuesUnavailableBody}
          </p>
        </div>
      </div>
      <a
        href="/work"
        data-testid="inbox-schedule-issues-unavailable-link"
        onClick={(event) => handleSpaClick(event, '/work', onNavigate)}
        className="inline-flex min-h-11 sm:min-h-8 max-w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-500/35 bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>{copy.scheduleIssuesUnavailableAction}</span>
        <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      </a>
    </section>
  );
}

export function MoreScheduleIssuesBanner({
  copy,
  onNavigate,
}: ScheduleIssueBannerProps) {
  return (
    <div
      data-testid="inbox-more-schedule-issues-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3"
    >
      <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-semibold text-foreground break-words">
            {formatActionInboxText(copy.moreScheduleIssuesTitle, {
              limit: INBOX_SCHEDULE_ISSUE_LIMIT,
            })}
          </div>
          <p className="text-xs text-muted-foreground break-words">
            {copy.moreScheduleIssuesBody}
          </p>
        </div>
      </div>
      <a
        href="/work"
        data-testid="inbox-more-schedule-issues-link"
        onClick={(event) => handleSpaClick(event, '/work', onNavigate)}
        className="inline-flex min-h-11 sm:min-h-8 max-w-full shrink-0 items-center justify-center gap-1.5 rounded-lg bg-secondary px-3 text-xs font-medium text-secondary-foreground transition-colors hover:bg-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>{copy.moreScheduleIssuesAction}</span>
        <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      </a>
    </div>
  );
}
