import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  GitCommitHorizontal,
  RefreshCw,
  X,
} from 'lucide-react';
import type { Language } from '../../lib/types';
import {
  formatWorkTimestamp,
  PROJECT_WORK_LIMITS,
  ProjectWorkApiError,
  reviseRequirement,
  sanitizeAffectedTaskIds,
  tasksForRequirement,
  utf8ByteLength,
  validateReviseRequirementInput,
  type ProjectTask,
  type ProjectTaskStatus,
  type Requirement,
  type RequirementHistoryDetail,
  type RequirementRevision,
} from '../../lib/projectWork';
import {
  describeProjectWorkError,
  describeProjectWorkValidation,
  type ProjectWorkText,
} from '../../lib/projectWorkI18n';
import { cn } from '../../lib/utils';
import { Button, Input } from '../ui';

type ConflictState = {
  staleBaseVersion: number;
  loadingLatest: boolean;
  refreshed: boolean;
  latestVersion?: number;
  latestRevision?: RequirementRevision;
};

type RequirementDetailPanelProps = {
  projectId: string;
  requirementId: string;
  archived: boolean;
  requirement: Requirement | null;
  revisions: RequirementRevision[];
  nextBeforeVersion: number;
  loading: boolean;
  loadingOlder: boolean;
  error: string;
  allProjectTasks: ProjectTask[];
  hasMoreProjectTasks: boolean;
  loadingMoreTasks: boolean;
  onLoadMoreTasks: () => void;
  onLoadOlderVersions: () => void;
  onRefreshHistory: () => Promise<RequirementHistoryDetail | null>;
  onRevisionSaved: (revision: RequirementRevision) => Promise<void>;
  onProjectArchivedDetected: () => void;
  onClose: () => void;
  language: Language;
  wt: ProjectWorkText;
};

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

export function RequirementDetailPanel({
  projectId,
  requirementId,
  archived,
  requirement,
  revisions,
  nextBeforeVersion,
  loading,
  loadingOlder,
  error,
  allProjectTasks,
  hasMoreProjectTasks,
  loadingMoreTasks,
  onLoadMoreTasks,
  onLoadOlderVersions,
  onRefreshHistory,
  onRevisionSaved,
  onProjectArchivedDetected,
  onClose,
  language,
  wt,
}: RequirementDetailPanelProps) {
  const [initializedForId, setInitializedForId] = useState('');
  const [baseVersion, setBaseVersion] = useState(0);
  const [specification, setSpecification] = useState('');
  const [reason, setReason] = useState('');
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [draftTouched, setDraftTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [conflict, setConflict] = useState<ConflictState | null>(null);

  const taskById = useMemo(() => {
    const map = new Map<string, ProjectTask>();
    for (const task of allProjectTasks) {
      map.set(task.id, task);
    }
    return map;
  }, [allProjectTasks]);

  const requirementTasks = useMemo(
    () => tasksForRequirement(allProjectTasks, requirementId),
    [allProjectTasks, requirementId],
  );

  // Reset composer cleanly when switching to a different requirement.
  useEffect(() => {
    setInitializedForId('');
    setBaseVersion(requirement?.currentVersion || 0);
    setSpecification('');
    setReason('');
    setSelectedTaskIds([]);
    setDraftTouched(false);
    setSubmitting(false);
    setSubmitError('');
    setConflict(null);
  }, [requirementId]);

  // Seed/sync draft while untouched and not in conflict (never clobbering user edits or conflict recovery).
  useEffect(() => {
    if (!requirementId) return;
    const latest = revisions.find((rev) => rev.requirementId === requirementId);
    if (!latest) return;
    const latestVersion = requirement?.currentVersion || latest.version;
    if (!draftTouched && !conflict) {
      if (initializedForId !== requirementId || baseVersion !== latestVersion) {
        setBaseVersion(latestVersion);
        setSpecification(latest.specification);
        setInitializedForId(requirementId);
      }
    }
  }, [baseVersion, conflict, draftTouched, initializedForId, requirement?.currentVersion, requirementId, revisions]);

  const currentVersion = requirement?.currentVersion || revisions[0]?.version || 0;
  const effectiveBaseVersion = baseVersion || currentVersion;

  const toggleTaskSelection = (taskId: string) => {
    setDraftTouched(true);
    setSubmitError('');
    setSelectedTaskIds((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId],
    );
  };

  const selectAllReqTasks = () => {
    setDraftTouched(true);
    setSubmitError('');
    setSelectedTaskIds(
      requirementTasks.slice(0, PROJECT_WORK_LIMITS.AFFECTED_TASKS_MAX).map((task) => task.id),
    );
  };

  const clearAllReqTasks = () => {
    setDraftTouched(true);
    setSubmitError('');
    setSelectedTaskIds([]);
  };

  const handleLoadLatestForConflict = async () => {
    if (!conflict || conflict.loadingLatest) return;
    setConflict((prev) => (prev ? { ...prev, loadingLatest: true } : null));
    setSubmitError('');
    try {
      const detail = await onRefreshHistory();
      if (!detail) {
        setConflict((prev) => (prev ? { ...prev, loadingLatest: false } : null));
        return;
      }
      const latestRev = detail.revisions[0];
      setConflict((prev) =>
        prev
          ? {
              ...prev,
              loadingLatest: false,
              refreshed: true,
              latestVersion: detail.requirement.currentVersion,
              latestRevision: latestRev,
            }
          : null,
      );
    } catch (err) {
      setSubmitError(describeProjectWorkError(err, wt));
      setConflict((prev) => (prev ? { ...prev, loadingLatest: false } : null));
    }
  };

  const handleRebaseOntoLatest = () => {
    if (!conflict?.latestVersion) return;
    setBaseVersion(conflict.latestVersion);
    setConflict(null);
    setSubmitError('');
  };

  const handleSubmitRevision = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || archived || !requirementId) return;

    const sanitizedIds = sanitizeAffectedTaskIds(selectedTaskIds, requirementTasks);
    const input = {
      baseVersion: effectiveBaseVersion,
      specification,
      reason,
      affectedTaskIds: sanitizedIds,
    };

    const validationCode = validateReviseRequirementInput(input, requirementTasks);
    if (validationCode) {
      setSubmitError(describeProjectWorkValidation(validationCode, wt) || wt.errors.BAD_REVISION);
      return;
    }

    setSubmitting(true);
    setSubmitError('');
    try {
      const saved = await reviseRequirement(projectId, requirementId, input);
      setConflict(null);
      setBaseVersion(saved.version);
      setSpecification(saved.specification);
      setReason('');
      setSelectedTaskIds([]);
      setDraftTouched(false);
      await onRevisionSaved(saved);
    } catch (err) {
      if (err instanceof ProjectWorkApiError && (err.code === 'REVISION_CONFLICT' || err.status === 409 && err.code !== 'PROJECT_ARCHIVED')) {
        // Preserve draft specification, reason, and affected task selection intact!
        setConflict({
          staleBaseVersion: effectiveBaseVersion,
          loadingLatest: false,
          refreshed: false,
        });
        setSubmitError('');
      } else {
        setSubmitError(describeProjectWorkError(err, wt));
        if (err instanceof ProjectWorkApiError && err.code === 'PROJECT_ARCHIVED') {
          onProjectArchivedDetected();
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const specBytes = utf8ByteLength(specification.trim());
  const reasonBytes = utf8ByteLength(reason.trim());
  const sanitizedCount = sanitizeAffectedTaskIds(selectedTaskIds, requirementTasks).length;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-card text-card-foreground"
      data-testid="work-requirement-inspector"
    >
      {/* Desktop docked inspector header (phone uses MobileSurface heading) */}
      <div className="phone-desktop-only shrink-0 h-14 border-b border-border px-4 flex items-center justify-between gap-2 bg-card">
        <div className="min-w-0 flex items-center gap-2">
          <h2 className="text-sm font-semibold truncate" title={requirement?.title || wt.requirementInspectorTitle}>
            {requirement?.title || wt.requirementInspectorTitle}
          </h2>
          {currentVersion > 0 && (
            <span className="work-badge work-badge-version" data-testid="work-inspector-current-version">
              {wt.versionPrefix}
              {currentVersion}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground"
            onClick={() => {
              void onRefreshHistory();
            }}
            disabled={loading}
            aria-label={wt.refresh}
            title={wt.refresh}
            data-testid="work-inspector-refresh-btn"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground"
            onClick={onClose}
            aria-label={wt.closeInspector}
            title={wt.closeInspector}
            data-testid="work-close-inspector-btn"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Scrollable inspector body: Revision Composer + Immutable Version History */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-5 elegant-scrollbar">
        {error && (
          <div
            role="alert"
            data-testid="work-inspector-error"
            className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        {loading && revisions.length === 0 ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            <span>{wt.loading}</span>
          </div>
        ) : (
          <>
            {/* Revision Composer (hidden when archived) */}
            {archived ? (
              <div
                className="work-alert-muted flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs"
                data-testid="work-inspector-archived-notice"
              >
                <Archive className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium text-foreground">{wt.archivedBannerTitle}</div>
                  <p className="leading-relaxed">{wt.archivedBannerDescription}</p>
                </div>
              </div>
            ) : currentVersion > 0 ? (
              <form
                onSubmit={(event) => {
                  void handleSubmitRevision(event);
                }}
                data-testid="work-revision-form"
                className="rounded-lg border border-border bg-background p-3.5 space-y-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-foreground">
                    {wt.reviseRequirementHeading}
                  </div>
                  <div
                    className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
                    data-testid="work-revision-base-version"
                  >
                    <span className="work-badge work-badge-version">
                      {wt.reviseBasedOn} {wt.versionPrefix}
                      {effectiveBaseVersion}
                    </span>
                    <span className="work-mono opacity-80">
                      → {wt.versionPrefix}
                      {effectiveBaseVersion + 1}
                    </span>
                  </div>
                </div>

                {/* 409 Revision Conflict Recovery Banner */}
                {conflict && (
                  <div
                    role="alert"
                    data-testid="work-revision-conflict-banner"
                    className="work-alert-amber rounded-lg p-3 space-y-2.5 text-xs"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="space-y-1 min-w-0">
                        <div className="font-semibold">{wt.revisionConflictTitle}</div>
                        <p className="leading-relaxed opacity-90">{wt.revisionConflictDescription}</p>
                      </div>
                    </div>

                    {!conflict.refreshed ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="w-full gap-1.5"
                        onClick={() => {
                          void handleLoadLatestForConflict();
                        }}
                        disabled={conflict.loadingLatest}
                        data-testid="work-conflict-load-latest-btn"
                      >
                        <RefreshCw className={cn('h-3.5 w-3.5', conflict.loadingLatest && 'animate-spin')} />
                        <span>
                          {conflict.loadingLatest ? wt.loadingLatestVersion : wt.loadLatestVersion}
                        </span>
                      </Button>
                    ) : (
                      <div
                        className="space-y-2.5 rounded-md border border-border bg-card p-2.5 text-card-foreground"
                        data-testid="work-conflict-latest-preview"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-foreground">
                            {wt.latestServerVersionLabel}
                          </span>
                          {conflict.latestVersion && (
                            <span className="work-badge work-badge-version">
                              {wt.versionPrefix}
                              {conflict.latestVersion}
                            </span>
                          )}
                        </div>
                        {conflict.latestRevision && (
                          <div className="space-y-1.5">
                            <div className="text-[11px] text-muted-foreground">
                              <span className="font-medium text-foreground">{wt.revisionReasonLabel}:</span>{' '}
                              {conflict.latestRevision.reason || wt.initialVersionReason}
                            </div>
                            <div className="work-spec-body max-h-28 overflow-y-auto rounded border border-border bg-muted/40 px-2 py-1.5 text-[11px] text-foreground">
                              {conflict.latestRevision.specification}
                            </div>
                          </div>
                        )}
                        <p className="text-[11px] text-muted-foreground">{wt.rebaseDraftHint}</p>
                        {conflict.latestVersion && (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            className="w-full"
                            onClick={handleRebaseOntoLatest}
                            data-testid="work-conflict-rebase-btn"
                          >
                            {`${wt.rebaseDraftButton} ${wt.versionPrefix}${conflict.latestVersion}`}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Specification textarea */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="work-revise-spec" className="text-xs font-medium text-foreground">
                      {wt.reviseSpecLabel}
                    </label>
                    <span
                      className={cn(
                        'work-tabular text-[11px]',
                        specBytes > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES
                          ? 'text-destructive font-medium'
                          : 'text-muted-foreground',
                      )}
                    >
                      {specBytes} / {PROJECT_WORK_LIMITS.TEXT_MAX_BYTES} {wt.bytesUnit}
                    </span>
                  </div>
                  <textarea
                    id="work-revise-spec"
                    rows={5}
                    value={specification}
                    onChange={(event) => {
                      setDraftTouched(true);
                      setSpecification(event.target.value);
                      setSubmitError('');
                    }}
                    disabled={submitting}
                    data-testid="work-revision-spec-input"
                    className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
                  />
                </div>

                {/* Revision reason */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="work-revise-reason" className="text-xs font-medium text-foreground">
                      {wt.reviseReasonLabel}
                    </label>
                    <span
                      className={cn(
                        'work-tabular text-[11px]',
                        reasonBytes > PROJECT_WORK_LIMITS.REASON_MAX_BYTES
                          ? 'text-destructive font-medium'
                          : 'text-muted-foreground',
                      )}
                    >
                      {reasonBytes} / {PROJECT_WORK_LIMITS.REASON_MAX_BYTES} {wt.bytesUnit}
                    </span>
                  </div>
                  <Input
                    id="work-revise-reason"
                    value={reason}
                    onChange={(event) => {
                      setDraftTouched(true);
                      setReason(event.target.value);
                      setSubmitError('');
                    }}
                    placeholder={wt.reviseReasonPlaceholder}
                    disabled={submitting}
                    data-testid="work-revision-reason-input"
                    className="h-9 border-border bg-card text-xs"
                  />
                </div>

                {/* Explicit Affected Tasks Checklist (strictly tasks linked to THIS requirement) */}
                <div className="space-y-2 rounded-md border border-border bg-muted/35 p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {wt.reviseAffectedTasksHeading}
                      <span className="work-tabular ml-1.5 text-[11px] text-muted-foreground">
                        ({sanitizedCount}/{requirementTasks.length})
                      </span>
                    </span>
                    {requirementTasks.length > 0 && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={selectAllReqTasks}
                          disabled={submitting}
                          data-testid="work-revision-select-all-tasks"
                          className="rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent disabled:opacity-50"
                        >
                          {wt.selectAllTasks}
                        </button>
                        <button
                          type="button"
                          onClick={clearAllReqTasks}
                          disabled={submitting}
                          data-testid="work-revision-clear-all-tasks"
                          className="rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-50"
                        >
                          {wt.clearAllTasks}
                        </button>
                      </div>
                    )}
                  </div>

                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {wt.reviseAffectedTasksHint}
                  </p>

                  {requirementTasks.length === 0 ? (
                    <div className="rounded border border-dashed border-border bg-background/70 px-2.5 py-2 text-[11px] text-muted-foreground">
                      {wt.noRequirementTasksToReopen}
                    </div>
                  ) : (
                    <div className="space-y-1 max-h-44 overflow-y-auto elegant-scrollbar pr-0.5">
                      {requirementTasks.map((task) => {
                        const checked = selectedTaskIds.includes(task.id);
                        return (
                          <label
                            key={task.id}
                            className={cn(
                              'work-checkbox-row flex items-start gap-2.5 rounded-md border px-2.5 py-2 text-xs cursor-pointer transition-colors',
                              checked
                                ? 'border-primary/40 bg-primary/5'
                                : 'border-border bg-background hover:bg-accent/40',
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleTaskSelection(task.id)}
                              disabled={submitting}
                              data-testid={`work-revision-task-checkbox-${task.id}`}
                              className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-primary"
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="font-medium text-foreground break-words leading-snug">
                                {task.title}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {typeof task.requirementVersion === 'number' && (
                                  <span className="work-badge work-badge-version py-0 text-[10px]">
                                    {wt.versionPrefix}
                                    {task.requirementVersion}
                                  </span>
                                )}
                                <span
                                  className={cn(
                                    'work-badge py-0 text-[10px]',
                                    taskStatusBadgeClass(task.status),
                                  )}
                                >
                                  {taskStatusLabel(task.status, wt)}
                                </span>
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {hasMoreProjectTasks && (
                    <div
                      className="work-alert-amber flex flex-col gap-2 rounded-md p-2.5 text-[11px]"
                      data-testid="work-revision-unloaded-tasks-notice"
                    >
                      <div className="flex items-start gap-1.5">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="leading-relaxed">{wt.unloadedTasksNotice}</span>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="w-full gap-1.5"
                        onClick={onLoadMoreTasks}
                        disabled={loadingMoreTasks}
                        data-testid="work-revision-load-more-tasks-btn"
                      >
                        {loadingMoreTasks && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                        <span>{loadingMoreTasks ? wt.loadingTasks : wt.loadMoreTasks}</span>
                      </Button>
                    </div>
                  )}
                </div>

                {submitError && (
                  <div
                    role="alert"
                    data-testid="work-revision-error"
                    className="flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="min-w-0 break-words">{submitError}</span>
                  </div>
                )}

                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  className="w-full gap-1.5"
                  disabled={submitting || Boolean(conflict)}
                  data-testid="work-revision-submit-btn"
                >
                  {submitting && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                  <span>{submitting ? wt.submittingRevision : wt.submitRevision}</span>
                </Button>
              </form>
            ) : null}

            {/* Immutable Version History (newest first) */}
            <section className="space-y-3" data-testid="work-revision-history">
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {wt.versionHistory}
                  </h3>
                  <span className="work-tabular text-[11px] text-muted-foreground">
                    {revisions.length}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">{wt.versionHistoryHint}</p>
              </div>

              <div className="space-y-3">
                {revisions.map((rev) => {
                  const isCurrent = rev.version === currentVersion;
                  const timestamp = formatWorkTimestamp(rev.createdAt, language);
                  return (
                    <article
                      key={rev.version}
                      data-testid={`work-revision-card-v${rev.version}`}
                      className={cn(
                        'rounded-lg border p-3.5 space-y-2.5 bg-background',
                        isCurrent ? 'border-foreground/25' : 'border-border',
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <GitCommitHorizontal className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="work-badge work-badge-version">
                            {wt.versionPrefix}
                            {rev.version}
                          </span>
                          {isCurrent && (
                            <span className="work-badge work-badge-ready">
                              <CheckCircle2 className="h-3 w-3" />
                              {wt.currentVersion}
                            </span>
                          )}
                        </div>
                        {timestamp && (
                          <span className="work-tabular inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                            <Clock className="h-3 w-3 shrink-0" />
                            {timestamp}
                          </span>
                        )}
                      </div>

                      <div className="text-xs">
                        <span className="font-medium text-muted-foreground">
                          {wt.revisionReasonLabel}:{' '}
                        </span>
                        <span className="text-foreground break-words">
                          {rev.reason || wt.initialVersionReason}
                        </span>
                      </div>

                      <div className="rounded-md border border-border bg-muted/35 px-3 py-2.5">
                        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                          {wt.revisionSpecLabel}
                        </div>
                        <div className="work-spec-body text-foreground">{rev.specification}</div>
                      </div>

                      {(rev.version > 1 || rev.affectedTaskIds.length > 0) && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-muted-foreground">
                            {wt.affectedTasksLabel}
                          </div>
                          {rev.affectedTaskIds.length === 0 ? (
                            <div className="text-[11px] text-muted-foreground italic">
                              {wt.noAffectedTasksRecorded}
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {rev.affectedTaskIds.map((taskId) => {
                                const matchedTask = taskById.get(taskId);
                                return (
                                  <span
                                    key={taskId}
                                    title={taskId}
                                    className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 text-[11px] text-foreground"
                                  >
                                    <span className={cn('truncate', !matchedTask && 'work-mono')}>
                                      {matchedTask ? matchedTask.title : taskId}
                                    </span>
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {nextBeforeVersion > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="w-full gap-1.5"
                  onClick={onLoadOlderVersions}
                  disabled={loadingOlder}
                  data-testid="work-load-older-versions-btn"
                >
                  {loadingOlder && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                  <span>{loadingOlder ? wt.loadingOlderVersions : wt.loadOlderVersions}</span>
                </Button>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
