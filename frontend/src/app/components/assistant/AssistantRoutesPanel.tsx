import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  Clock,
  ExternalLink,
  Folder,
  GitBranch,
  ListTodo,
  RefreshCw,
  Route,
  X,
} from 'lucide-react';
import type { Language } from '../../lib/types';
import {
  buildProjectTaskWorkPath,
  buildProjectWorkPath,
  formatWorkTimestamp,
  type Project,
} from '../../lib/projectWork';
import {
  acceptAssistantRoute,
  orchestrationRunPath,
  rejectAssistantRoute,
  type AssistantRoute,
  type AssistantRouteState,
  type ProjectTaskExecutionDetail,
} from '../../lib/projectTaskExecution';
import {
  describeExecutionAssistantError,
  extractApiErrorCode,
  type ProjectWorkExecutionText,
} from '../../lib/projectWorkExecutionI18n';
import { cn } from '../../lib/utils';
import { Button } from '../ui';

export type AssistantRouteFilter = 'all' | AssistantRouteState;

type RouteActionError = {
  code: string;
  message: string;
};

type AssistantRoutesPanelProps = {
  routes: AssistantRoute[];
  nextBeforeId: string;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  projectsById: Record<string, Project>;
  taskDetailsByKey: Record<string, ProjectTaskExecutionDetail>;
  onLoadMore: () => void;
  onRefresh: () => void;
  onRouteUpdated: (updated: AssistantRoute, refreshTask: boolean) => void;
  onNavigate: (nextPath: string) => void;
  language: Language;
  et: ProjectWorkExecutionText;
};

export function taskExecutionKey(projectId: string, taskId: string): string {
  return `${projectId}::${taskId}`;
}

function routeStateBadgeClass(state: AssistantRouteState): string {
  if (state === 'applied') return 'asst-badge-applied';
  if (state === 'rejected') return 'asst-badge-rejected';
  return 'asst-badge-pending';
}

function handleSpaLinkClick(
  event: React.MouseEvent<HTMLAnchorElement>,
  targetPath: string,
  onNavigate: (nextPath: string) => void,
) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
    return;
  }
  event.preventDefault();
  onNavigate(targetPath);
}

export function AssistantRoutesPanel({
  routes,
  nextBeforeId,
  loading,
  loadingMore,
  error,
  projectsById,
  taskDetailsByKey,
  onLoadMore,
  onRefresh,
  onRouteUpdated,
  onNavigate,
  language,
  et,
}: AssistantRoutesPanelProps) {
  const [filter, setFilter] = useState<AssistantRouteFilter>('all');
  const [inFlightByRouteId, setInFlightByRouteId] = useState<Record<string, 'apply' | 'reject'>>({});
  const [errorByRouteId, setErrorByRouteId] = useState<Record<string, RouteActionError>>({});

  const counts = useMemo(() => {
    let pending = 0;
    let applied = 0;
    let rejected = 0;
    for (const route of routes) {
      if (route.state === 'pending') pending += 1;
      else if (route.state === 'applied') applied += 1;
      else if (route.state === 'rejected') rejected += 1;
    }
    return { all: routes.length, pending, applied, rejected };
  }, [routes]);

  const filteredRoutes = useMemo(() => {
    if (filter === 'all') return routes;
    return routes.filter((route) => route.state === filter);
  }, [filter, routes]);

  const filterTabs: Array<{ id: AssistantRouteFilter; label: string; count: number }> = [
    { id: 'all', label: et.routeFilterAll, count: counts.all },
    { id: 'pending', label: et.routeFilterPending, count: counts.pending },
    { id: 'applied', label: et.routeFilterApplied, count: counts.applied },
    { id: 'rejected', label: et.routeFilterRejected, count: counts.rejected },
  ];

  const handleApply = async (route: AssistantRoute) => {
    if (inFlightByRouteId[route.id]) return;
    setInFlightByRouteId((prev) => ({ ...prev, [route.id]: 'apply' }));
    setErrorByRouteId((prev) => {
      if (!prev[route.id]) return prev;
      const next = { ...prev };
      delete next[route.id];
      return next;
    });
    try {
      const updated = await acceptAssistantRoute(route.id);
      onRouteUpdated(updated, true);
    } catch (err) {
      const code = extractApiErrorCode(err) || 'UNKNOWN_ERROR';
      const message = describeExecutionAssistantError(err, et);
      setErrorByRouteId((prev) => ({
        ...prev,
        [route.id]: { code, message },
      }));
    } finally {
      setInFlightByRouteId((prev) => {
        const next = { ...prev };
        delete next[route.id];
        return next;
      });
    }
  };

  const handleReject = async (route: AssistantRoute) => {
    if (inFlightByRouteId[route.id]) return;
    setInFlightByRouteId((prev) => ({ ...prev, [route.id]: 'reject' }));
    setErrorByRouteId((prev) => {
      if (!prev[route.id]) return prev;
      const next = { ...prev };
      delete next[route.id];
      return next;
    });
    try {
      const updated = await rejectAssistantRoute(route.id);
      onRouteUpdated(updated, false);
    } catch (err) {
      const code = extractApiErrorCode(err) || 'UNKNOWN_ERROR';
      const message = describeExecutionAssistantError(err, et);
      setErrorByRouteId((prev) => ({
        ...prev,
        [route.id]: { code, message },
      }));
    } finally {
      setInFlightByRouteId((prev) => {
        const next = { ...prev };
        delete next[route.id];
        return next;
      });
    }
  };

  const clearRouteErrorAndRefresh = (routeId: string) => {
    setErrorByRouteId((prev) => {
      if (!prev[routeId]) return prev;
      const next = { ...prev };
      delete next[routeId];
      return next;
    });
    onRefresh();
  };

  const zh = language === 'zh';

  return (
    <section
      className="assistant-routes-pane"
      aria-label={et.routesHeading}
      data-testid="assistant-routes-panel"
    >
      <div className="assistant-routes-header shrink-0 border-b border-border px-4 py-3 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Route className="h-4 w-4 text-muted-foreground shrink-0" />
              <h2 className="text-sm font-semibold tracking-tight truncate">{et.routesHeading}</h2>
              {counts.pending > 0 && (
                <span className="asst-badge asst-badge-pending asst-tabular">
                  {counts.pending}
                </span>
              )}
            </div>
            <p className="assistant-routes-subtitle mt-1 text-xs text-muted-foreground leading-relaxed">
              {et.routesSubtitle}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="asst-icon-btn h-7 w-7 shrink-0 text-muted-foreground"
            onClick={onRefresh}
            disabled={loading}
            aria-label={et.refresh}
            title={et.refresh}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
        </div>

        <div
          className="grid grid-cols-4 gap-1 rounded-md border border-border bg-muted p-0.5"
          role="group"
          aria-label={et.routesHeading}
        >
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="asst-tab-btn px-1.5 text-[11.5px]"
              data-active={filter === tab.id ? 'true' : 'false'}
              aria-pressed={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              data-testid={`assistant-routes-filter-${tab.id}`}
            >
              <span className="truncate">{tab.label}</span>
              <span className="asst-tabular text-[10.5px] opacity-75">{tab.count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3 elegant-scrollbar">
        {error && (
          <div
            role="alert"
            className="asst-alert-error rounded-lg p-3 text-xs space-y-2"
            data-testid="assistant-routes-load-error"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <p className="min-w-0 flex-1 leading-relaxed break-words">{error}</p>
            </div>
            <Button type="button" size="sm" variant="secondary" className="h-7 text-xs" onClick={onRefresh}>
              <RefreshCw className="h-3 w-3 mr-1.5" />
              {et.refresh}
            </Button>
          </div>
        )}

        {loading && routes.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin" />
            <span>{et.loadingRoutes}</span>
          </div>
        ) : filteredRoutes.length === 0 ? (
          <div
            className="asst-card p-5 text-center space-y-2.5"
            data-testid="assistant-routes-empty"
          >
            <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
              <Route className="h-4 w-4" />
            </div>
            <div className="text-sm font-medium text-foreground">
              {routes.length === 0 ? et.routesEmptyTitle : et.routesNoFilterMatches}
            </div>
            {routes.length === 0 && (
              <p className="text-xs text-muted-foreground leading-relaxed break-words">
                {et.routesEmptyDescription}
              </p>
            )}
          </div>
        ) : (
          filteredRoutes.map((route) => {
            const project = projectsById[route.projectId];
            const taskDetail = taskDetailsByKey[taskExecutionKey(route.projectId, route.taskId)];
            const projectPath = buildProjectWorkPath(route.projectId);
            const taskPath = buildProjectTaskWorkPath(route.projectId, route.taskId);
            const projectLabel = project?.name || route.projectId;
            const taskLabel = taskDetail?.title || route.taskId;
            const versionMismatch = Boolean(
              taskDetail && taskDetail.requirementVersion !== route.requirementVersion,
            );
            const isArchived = Boolean(taskDetail?.archived);
            const inFlight = inFlightByRouteId[route.id];
            const routeError = errorByRouteId[route.id];
            const createdLabel = formatWorkTimestamp(route.createdAt, language);
            const updatedLabel = formatWorkTimestamp(route.updatedAt, language);

            return (
              <article
                key={route.id}
                className="asst-card p-3.5 space-y-3"
                data-testid={`assistant-route-card-${route.id}`}
                data-route-state={route.state}
              >
                {/* Header: state badge + requirement version + requestId */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={cn('asst-badge', routeStateBadgeClass(route.state))}>
                    {et.routeStates[route.state]}
                  </span>
                  <span className="asst-badge asst-badge-version" title={et.routeVersionLabel}>
                    v{route.requirementVersion}
                  </span>
                  {isArchived && (
                    <span className="asst-badge asst-badge-rejected">
                      <Archive className="h-3 w-3" />
                      {zh ? '项目已归档' : 'Archived'}
                    </span>
                  )}
                  <span
                    className="ml-auto asst-mono text-[11px] text-muted-foreground truncate max-w-[160px]"
                    title={`${et.routeRequestIdLabel}: ${route.requestId}`}
                  >
                    {route.requestId}
                  </span>
                </div>

                {/* Target Project & Task Links */}
                <div className="space-y-1.5 rounded-md border border-border/80 bg-muted/40 p-2.5 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Folder className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground shrink-0">{et.routeProjectLabel}:</span>
                    <a
                      href={projectPath}
                      onClick={(event) => handleSpaLinkClick(event, projectPath, onNavigate)}
                      className="min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline"
                      title={projectLabel}
                    >
                      {projectLabel}
                    </a>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <ListTodo className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground shrink-0">{et.routeTaskLabel}:</span>
                    <a
                      href={taskPath}
                      onClick={(event) => handleSpaLinkClick(event, taskPath, onNavigate)}
                      className="min-w-0 flex-1 truncate font-medium text-foreground underline-offset-2 hover:underline inline-flex items-center gap-1"
                      title={taskLabel}
                      data-testid={`assistant-route-task-link-${route.id}`}
                    >
                      <span className="truncate">{taskLabel}</span>
                      <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
                    </a>
                  </div>
                </div>

                {/* Pre-flight informational warnings (never mutates, never hides Apply) */}
                {route.state === 'pending' && versionMismatch && taskDetail && (
                  <div className="asst-alert-amber rounded-md px-2.5 py-2 text-[11.5px] flex items-start gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span className="leading-relaxed break-words">
                      {zh
                        ? `需求版本已变化：该建议针对 v${route.requirementVersion}，任务当前版本为 v${taskDetail.requirementVersion}。`
                        : `Requirement version changed: proposed for v${route.requirementVersion}, while live task is at v${taskDetail.requirementVersion}.`}
                    </span>
                  </div>
                )}

                {route.state === 'pending' && isArchived && (
                  <div className="asst-alert-muted rounded-md px-2.5 py-2 text-[11.5px] flex items-start gap-2">
                    <Archive className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span className="leading-relaxed break-words">
                      {zh
                        ? '该项目已归档且为只读状态，批准应用将被服务端拒绝。'
                        : 'This project is archived and read-only; applying this route will be rejected by the server.'}
                    </span>
                  </div>
                )}

                {/* Pending route on a task that already has a prior bound runId */}
                {route.state === 'pending' && taskDetail?.runId && (
                  <div
                    className="rounded-md border border-border bg-muted/50 px-2.5 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                    data-testid={`assistant-route-prior-run-${route.id}`}
                  >
                    <div className="min-w-0 flex items-center gap-1.5">
                      <GitBranch className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                      <span className="text-muted-foreground shrink-0">
                        {zh ? '原绑定运行:' : 'Prior run:'}
                      </span>
                      <code className="asst-mono text-[11.5px] text-foreground break-all">
                        {taskDetail.runId}
                      </code>
                    </div>
                    <a
                      href={orchestrationRunPath(taskDetail.runId)}
                      onClick={(event) =>
                        handleSpaLinkClick(event, orchestrationRunPath(taskDetail.runId), onNavigate)
                      }
                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-foreground underline-offset-2 hover:underline shrink-0"
                    >
                      <span>{et.routeOpenRunButton}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                )}

                {/* Applied route recorded runId & promptSeq */}
                {route.state === 'applied' && route.runId && (
                  <div
                    className="rounded-md border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                    data-testid={`assistant-route-applied-run-${route.id}`}
                  >
                    <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                      <GitBranch className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="text-muted-foreground shrink-0">{et.routeRunIdLabel}:</span>
                      <code className="asst-mono text-[11.5px] text-foreground break-all">
                        {route.runId}
                      </code>
                      {typeof route.promptSeq === 'number' && route.promptSeq > 0 && (
                        <span className="asst-badge asst-badge-applied asst-mono">
                          #{route.promptSeq}
                        </span>
                      )}
                    </div>
                    <a
                      href={orchestrationRunPath(route.runId)}
                      onClick={(event) =>
                        handleSpaLinkClick(event, orchestrationRunPath(route.runId!), onNavigate)
                      }
                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-foreground underline-offset-2 hover:underline shrink-0"
                    >
                      <span>{et.routeOpenRunButton}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                )}

                {/* Proposed prompt */}
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    {et.routePromptLabel}
                  </div>
                  <div className="rounded-md border border-border bg-background px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words">
                    {route.prompt}
                  </div>
                </div>

                {/* Timestamps + status summary */}
                <div className="space-y-1 text-[11px] text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {createdLabel && (
                      <span className="inline-flex items-center gap-1 asst-tabular">
                        <Clock className="h-3 w-3 shrink-0" />
                        <span>
                          {et.routeCreatedAtLabel}: {createdLabel}
                        </span>
                      </span>
                    )}
                    {updatedLabel && route.updatedAt !== route.createdAt && (
                      <span className="asst-tabular">
                        {et.routeUpdatedAtLabel}: {updatedLabel}
                      </span>
                    )}
                  </div>
                  <p className="leading-relaxed">
                    {route.state === 'pending'
                      ? et.routePendingApprovalHint
                      : route.state === 'applied'
                        ? et.routeAppliedSummaryHint
                        : et.routeRejectedSummaryHint}
                  </p>
                </div>

                {/* Code-specific conflict banner */}
                {routeError && (
                  <div
                    role="alert"
                    className="asst-alert-error rounded-md p-2.5 text-xs space-y-2"
                    data-testid={`assistant-route-error-${route.id}`}
                    data-error-code={routeError.code}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <code className="asst-badge asst-badge-error-code">{routeError.code}</code>
                    </div>
                    <p className="leading-relaxed break-words">{routeError.message}</p>
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="h-7 px-2.5 text-xs gap-1.5"
                        onClick={() => clearRouteErrorAndRefresh(route.id)}
                      >
                        <RefreshCw className="h-3 w-3" />
                        {et.refresh}
                      </Button>
                    </div>
                  </div>
                )}

                {/* Pending explicit actions (ONLY when pending) */}
                {route.state === 'pending' && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 gap-1.5 text-xs flex-1 min-w-[120px]"
                      disabled={Boolean(inFlight)}
                      onClick={() => void handleApply(route)}
                      data-testid={`assistant-route-apply-${route.id}`}
                    >
                      {inFlight === 'apply' ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      <span>{inFlight === 'apply' ? et.routeApplying : et.routeApplyButton}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-8 gap-1.5 text-xs"
                      disabled={Boolean(inFlight)}
                      onClick={() => void handleReject(route)}
                      data-testid={`assistant-route-reject-${route.id}`}
                    >
                      {inFlight === 'reject' ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <X className="h-3.5 w-3.5" />
                      )}
                      <span>{inFlight === 'reject' ? et.routeRejecting : et.routeRejectButton}</span>
                    </Button>
                  </div>
                )}
              </article>
            );
          })
        )}

        {nextBeforeId && (
          <div className="pt-1 pb-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full h-8 text-xs gap-1.5"
              disabled={loadingMore}
              onClick={onLoadMore}
              data-testid="assistant-routes-load-more"
            >
              {loadingMore && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              <span>{loadingMore ? et.loadingRoutes : et.loadMoreRoutes}</span>
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
