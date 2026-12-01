import type React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  Link2,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  ScheduleDeepLinkResolution,
  ScheduleDeepLinkStatus,
} from '../../lib/projectScheduleDeepLink';
import type { ProjectSchedulesText } from '../../lib/projectSchedulesI18n';
import type { ProjectWorkText } from '../../lib/projectWorkI18n';
import { cn } from '../../lib/utils';
import { Button } from '../ui';

const PANEL_BANNER_STATUSES: ReadonlySet<ScheduleDeepLinkStatus> = new Set<ScheduleDeepLinkStatus>([
  'resolving',
  'unsupported',
  'incomplete',
  'task_not_found',
  'task_not_loaded',
  'task_error',
  'task_mismatch',
  'schedule_not_found',
  'schedule_not_loaded',
  'schedule_error',
]);

const OCCURRENCE_BANNER_STATUSES: ReadonlySet<ScheduleDeepLinkStatus> =
  new Set<ScheduleDeepLinkStatus>([
    'occurrence_not_found',
    'occurrence_not_loaded',
    'occurrence_error',
  ]);

export type ScheduleDeepLinkBannerProps = {
  resolution: ScheduleDeepLinkResolution;
  st: ProjectSchedulesText;
  wt: ProjectWorkText;
  bannerRef?: React.Ref<HTMLDivElement>;
  hasMoreTasks?: boolean;
  loadingMoreTasks?: boolean;
  onLoadMoreTasks?: () => void;
  hasMoreSchedules?: boolean;
  loadingMoreSchedules?: boolean;
  onLoadMoreSchedules?: () => void;
  retrying?: boolean;
  onRetry?: () => void;
  onDismiss?: () => void;
};

function describePanelBannerCopy(
  status: ScheduleDeepLinkStatus,
  st: ProjectSchedulesText,
): { title: string; hint: string; tone: 'focus' | 'amber' | 'error'; isAlert: boolean } {
  switch (status) {
    case 'resolving':
      return {
        title: st.deepLinkResolvingTitle,
        hint: st.deepLinkResolvingHint,
        tone: 'focus',
        isAlert: false,
      };
    case 'unsupported':
      return {
        title: st.deepLinkUnsupportedTitle,
        hint: st.deepLinkUnsupportedHint,
        tone: 'amber',
        isAlert: false,
      };
    case 'incomplete':
      return {
        title: st.deepLinkIncompleteTitle,
        hint: st.deepLinkIncompleteHint,
        tone: 'amber',
        isAlert: false,
      };
    case 'task_not_found':
      return {
        title: st.deepLinkTaskNotFoundTitle,
        hint: st.deepLinkTaskNotFoundHint,
        tone: 'amber',
        isAlert: false,
      };
    case 'task_not_loaded':
      return {
        title: st.deepLinkTaskNotLoadedTitle,
        hint: st.deepLinkTaskNotLoadedHint,
        tone: 'focus',
        isAlert: false,
      };
    case 'task_mismatch':
      return {
        title: st.deepLinkTaskMismatchTitle,
        hint: st.deepLinkTaskMismatchHint,
        tone: 'amber',
        isAlert: true,
      };
    case 'task_error':
      return {
        title: st.deepLinkTaskErrorTitle,
        hint: st.deepLinkTaskErrorHint,
        tone: 'error',
        isAlert: true,
      };
    case 'schedule_not_found':
      return {
        title: st.deepLinkScheduleNotFoundTitle,
        hint: st.deepLinkScheduleNotFoundHint,
        tone: 'amber',
        isAlert: false,
      };
    case 'schedule_not_loaded':
      return {
        title: st.deepLinkScheduleNotLoadedTitle,
        hint: st.deepLinkScheduleNotLoadedHint,
        tone: 'focus',
        isAlert: false,
      };
    case 'schedule_error':
    default:
      return {
        title: st.deepLinkScheduleErrorTitle,
        hint: st.deepLinkScheduleErrorHint,
        tone: 'error',
        isAlert: true,
      };
  }
}

export function ScheduleDeepLinkBanner({
  resolution,
  st,
  wt,
  bannerRef,
  hasMoreTasks,
  loadingMoreTasks,
  onLoadMoreTasks,
  hasMoreSchedules,
  loadingMoreSchedules,
  onLoadMoreSchedules,
  retrying,
  onRetry,
  onDismiss,
}: ScheduleDeepLinkBannerProps) {
  if (!resolution.active || !PANEL_BANNER_STATUSES.has(resolution.status)) {
    return null;
  }

  const copy = describePanelBannerCopy(resolution.status, st);
  const { taskId, scheduleId, occurrenceId } = resolution.target;
  const alertClass =
    copy.tone === 'error'
      ? 'work-alert-error'
      : copy.tone === 'amber'
        ? 'work-alert-amber'
        : 'work-alert-focus';

  return (
    <div className="px-4 py-3 border-b border-border bg-muted/15">
      <div
        ref={bannerRef}
        role={copy.isAlert ? 'alert' : 'status'}
        data-testid="work-schedule-deeplink-banner"
        data-deeplink-status={resolution.status}
        className={cn(
          alertClass,
          'rounded-lg px-3.5 py-3 flex flex-wrap items-start justify-between gap-3 text-xs',
        )}
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          {resolution.status === 'resolving' ? (
            <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary" />
          ) : copy.tone === 'error' ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : copy.tone === 'amber' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          )}

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="font-semibold">{copy.title}</div>
            <p className="leading-relaxed opacity-90 break-words">{copy.hint}</p>

            {(taskId || scheduleId || occurrenceId) && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {taskId && (
                  <span
                    data-testid="work-schedule-deeplink-target-task"
                    className="work-badge work-badge-delivery"
                    title={taskId}
                  >
                    <span className="truncate max-w-[220px]">
                      {st.deepLinkTaskLabel}: {taskId}
                    </span>
                  </span>
                )}
                {scheduleId && (
                  <span
                    data-testid="work-schedule-deeplink-target-schedule"
                    className="work-badge work-badge-delivery"
                    title={scheduleId}
                  >
                    <CalendarClock className="h-3 w-3 shrink-0" />
                    <span className="truncate max-w-[220px]">
                      {st.deepLinkScheduleLabel}: {scheduleId}
                    </span>
                  </span>
                )}
                {occurrenceId && (
                  <span
                    data-testid="work-schedule-deeplink-target-occurrence"
                    className="work-badge work-badge-delivery"
                    title={occurrenceId}
                  >
                    <span className="truncate max-w-[220px]">
                      {st.deepLinkOccurrenceLabel}: {occurrenceId}
                    </span>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {resolution.status === 'task_not_loaded' && hasMoreTasks && onLoadMoreTasks && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="gap-1.5"
              onClick={onLoadMoreTasks}
              disabled={Boolean(loadingMoreTasks)}
              data-testid="work-schedule-deeplink-load-more-tasks"
            >
              {loadingMoreTasks && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              <span>{loadingMoreTasks ? wt.loadingTasks : wt.loadMoreTasks}</span>
            </Button>
          )}

          {resolution.status === 'schedule_not_loaded' &&
            hasMoreSchedules &&
            onLoadMoreSchedules && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="gap-1.5"
                onClick={onLoadMoreSchedules}
                disabled={Boolean(loadingMoreSchedules)}
                data-testid="work-schedule-deeplink-load-more-schedules"
              >
                {loadingMoreSchedules && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {loadingMoreSchedules ? st.loadingMoreSchedules : st.loadMoreSchedules}
                </span>
              </Button>
            )}

          {(resolution.status === 'task_error' || resolution.status === 'schedule_error') && onRetry && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="gap-1.5"
              onClick={onRetry}
              disabled={Boolean(retrying)}
              data-testid="work-schedule-deeplink-retry"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', retrying && 'animate-spin')} />
              <span>{st.deepLinkRetry}</span>
            </Button>
          )}

          {onDismiss && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1 text-muted-foreground hover:text-foreground"
              onClick={onDismiss}
              data-testid="work-schedule-deeplink-dismiss"
            >
              <X className="h-3.5 w-3.5" />
              <span>{st.deepLinkDismiss}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export type OccurrenceDeepLinkMissingBannerProps = {
  resolution: ScheduleDeepLinkResolution;
  scheduleId: string;
  st: ProjectSchedulesText;
  bannerRef?: React.Ref<HTMLDivElement>;
  hasMoreOccurrences?: boolean;
  loadingMoreOccurrences?: boolean;
  onLoadMoreOccurrences?: () => void;
  retryingOccurrences?: boolean;
  onRetryOccurrences?: () => void;
  onDismiss?: () => void;
};

export function OccurrenceDeepLinkMissingBanner({
  resolution,
  scheduleId,
  st,
  bannerRef,
  hasMoreOccurrences,
  loadingMoreOccurrences,
  onLoadMoreOccurrences,
  retryingOccurrences,
  onRetryOccurrences,
  onDismiss,
}: OccurrenceDeepLinkMissingBannerProps) {
  if (
    !resolution.active ||
    resolution.matchedSchedule?.id !== scheduleId ||
    !OCCURRENCE_BANNER_STATUSES.has(resolution.status)
  ) {
    return null;
  }

  const isError = resolution.status === 'occurrence_error';
  const isNotFound = resolution.status === 'occurrence_not_found';
  const alertClass = isError
    ? 'work-alert-error'
    : isNotFound
      ? 'work-alert-amber'
      : 'work-alert-focus';
  const title = isError
    ? st.deepLinkOccurrenceErrorTitle
    : isNotFound
      ? st.deepLinkOccurrenceNotFoundTitle
      : st.deepLinkOccurrenceNotLoadedTitle;
  const hint = isError
    ? st.deepLinkOccurrenceErrorHint
    : isNotFound
      ? st.deepLinkOccurrenceNotFoundHint
      : st.deepLinkOccurrenceNotLoadedHint;
  const occurrenceId = resolution.target.occurrenceId;

  return (
    <div
      ref={bannerRef}
      role={isError ? 'alert' : 'status'}
      data-testid="work-highlighted-occurrence-missing"
      data-deeplink-status={resolution.status}
      className={cn(
        alertClass,
        'rounded-md px-3 py-2.5 flex flex-wrap items-start justify-between gap-2.5 text-xs',
      )}
    >
      <div className="flex items-start gap-2 min-w-0 flex-1">
        {isError ? (
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        ) : isNotFound ? (
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        ) : (
          <Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
        )}

        <div className="min-w-0 flex-1 space-y-1">
          <div className="font-semibold">{title}</div>
          <p className="leading-relaxed opacity-90 break-words">{hint}</p>
          {occurrenceId && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span
                data-testid="work-highlighted-occurrence-missing-id"
                className="work-badge work-badge-delivery"
                title={occurrenceId}
              >
                <span className="truncate max-w-[240px]">
                  {st.deepLinkOccurrenceLabel}: {occurrenceId}
                </span>
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {resolution.status === 'occurrence_not_loaded' &&
          hasMoreOccurrences &&
          onLoadMoreOccurrences && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="gap-1.5"
              onClick={onLoadMoreOccurrences}
              disabled={Boolean(loadingMoreOccurrences)}
              data-testid="work-highlighted-occurrence-load-more"
            >
              {loadingMoreOccurrences && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {loadingMoreOccurrences ? st.loadingMoreOccurrences : st.loadMoreOccurrences}
              </span>
            </Button>
          )}

        {isError && onRetryOccurrences && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="gap-1.5"
            onClick={onRetryOccurrences}
            disabled={Boolean(retryingOccurrences)}
            data-testid="work-highlighted-occurrence-retry"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', retryingOccurrences && 'animate-spin')} />
            <span>{st.deepLinkRetry}</span>
          </Button>
        )}

        {onDismiss && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1 text-muted-foreground hover:text-foreground"
            onClick={onDismiss}
            data-testid="work-highlighted-occurrence-dismiss"
          >
            <X className="h-3.5 w-3.5" />
            <span>{st.deepLinkDismiss}</span>
          </Button>
        )}
      </div>
    </div>
  );
}
