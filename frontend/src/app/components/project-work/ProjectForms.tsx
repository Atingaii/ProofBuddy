import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, Archive, FileText, ListTodo, RefreshCw, X } from 'lucide-react';
import {
  archiveProject,
  createProjectTask,
  createRequirement,
  PROJECT_WORK_LIMITS,
  utf8ByteLength,
  validateCreateRequirementInput,
  validateCreateTaskInput,
  type Project,
  type ProjectTask,
  type Requirement,
  type RequirementRevision,
} from '../../lib/projectWork';
import {
  describeProjectWorkError,
  describeProjectWorkValidation,
  type ProjectWorkText,
} from '../../lib/projectWorkI18n';
import { cn } from '../../lib/utils';
import { useDialogFocus } from '../MobileSurface';
import { Button, Input } from '../ui';

type CreateRequirementDialogProps = {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onCreated: (result: { requirement: Requirement; revision: RequirementRevision }) => void;
  wt: ProjectWorkText;
};

export function CreateRequirementDialog({
  open,
  projectId,
  onClose,
  onCreated,
  wt,
}: CreateRequirementDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLFormElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  useDialogFocus(dialogRef, open);

  const [title, setTitle] = useState('');
  const [specification, setSpecification] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setSpecification('');
    setError('');
    setSubmitting(false);
    const timer = window.setTimeout(() => titleInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const titleBytes = utf8ByteLength(title.trim());
  const specBytes = utf8ByteLength(specification.trim());

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const code = validateCreateRequirementInput({ title, specification });
    if (code) {
      setError(describeProjectWorkValidation(code, wt) || wt.errors.BAD_REQUIREMENT);
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const result = await createRequirement(projectId, { title, specification });
      onCreated(result);
    } catch (err) {
      setError(describeProjectWorkError(err, wt));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="phone-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !submitting) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="work-create-requirement-dialog"
        className="phone-modal work-modal bg-card text-card-foreground w-full max-w-lg rounded-xl border border-border shadow-xl flex flex-col overflow-hidden"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3 bg-muted/40 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-7 w-7 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-sm font-semibold truncate">
                {wt.createRequirementTitle}
              </h2>
              <p className="text-[11px] text-muted-foreground truncate">
                {wt.createRequirementSubtitle}
              </p>
            </div>
          </div>
          <Button
            data-mobile-close
            type="button"
            variant="ghost"
            size="icon"
            className="work-icon-btn h-8 w-8 shrink-0"
            onClick={onClose}
            disabled={submitting}
            aria-label={wt.closeDialogAria}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="phone-modal-body min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="work-req-title-input" className="text-xs font-medium text-foreground">
                {wt.requirementTitleLabel}
              </label>
              <span
                className={cn(
                  'work-tabular text-[11px]',
                  titleBytes > PROJECT_WORK_LIMITS.TITLE_MAX_BYTES
                    ? 'text-destructive font-medium'
                    : 'text-muted-foreground',
                )}
              >
                {titleBytes} / {PROJECT_WORK_LIMITS.TITLE_MAX_BYTES} {wt.bytesUnit}
              </span>
            </div>
            <Input
              ref={titleInputRef}
              id="work-req-title-input"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                setError('');
              }}
              placeholder={wt.requirementTitlePlaceholder}
              disabled={submitting}
              data-testid="work-create-requirement-title"
              className="h-9 border-border bg-background"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="work-req-spec-input" className="text-xs font-medium text-foreground">
                {wt.requirementSpecLabel}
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
              id="work-req-spec-input"
              rows={6}
              value={specification}
              onChange={(event) => {
                setSpecification(event.target.value);
                setError('');
              }}
              placeholder={wt.requirementSpecPlaceholder}
              disabled={submitting}
              data-testid="work-create-requirement-spec"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
            />
          </div>

          {error && (
            <div
              role="alert"
              data-testid="work-create-requirement-error"
              className="flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2 bg-muted/40 shrink-0">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={submitting}>
            {wt.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={submitting}
            data-testid="work-create-requirement-submit"
          >
            {submitting && <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            <span>{submitting ? wt.creating : wt.createRequirementSubmit}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}

type CreateTaskDialogProps = {
  open: boolean;
  projectId: string;
  requirements: Requirement[];
  defaultRequirementId?: string;
  onClose: () => void;
  onCreated: (task: ProjectTask) => void;
  wt: ProjectWorkText;
};

export function CreateTaskDialog({
  open,
  projectId,
  requirements,
  defaultRequirementId = '',
  onClose,
  onCreated,
  wt,
}: CreateTaskDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLFormElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  useDialogFocus(dialogRef, open);

  const [requirementId, setRequirementId] = useState('');
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setRequirementId(defaultRequirementId);
    setTitle('');
    setGoal('');
    setError('');
    setSubmitting(false);
    const timer = window.setTimeout(() => titleInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, defaultRequirementId]);

  const selectedRequirement = useMemo(
    () => requirements.find((req) => req.id === requirementId) || null,
    [requirementId, requirements],
  );

  if (!open) return null;

  const titleBytes = utf8ByteLength(title.trim());
  const goalBytes = utf8ByteLength(goal.trim());

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const payload = {
      title,
      goal,
      ...(requirementId.trim() ? { requirementId: requirementId.trim() } : {}),
    };
    const code = validateCreateTaskInput(payload);
    if (code) {
      setError(describeProjectWorkValidation(code, wt) || wt.errors.BAD_TASK);
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const created = await createProjectTask(projectId, payload);
      onCreated(created);
    } catch (err) {
      setError(describeProjectWorkError(err, wt));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="phone-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !submitting) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="work-create-task-dialog"
        className="phone-modal work-modal bg-card text-card-foreground w-full max-w-lg rounded-xl border border-border shadow-xl flex flex-col overflow-hidden"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3 bg-muted/40 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-7 w-7 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <ListTodo className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-sm font-semibold truncate">
                {wt.createTaskTitle}
              </h2>
              <p className="text-[11px] text-muted-foreground truncate">
                {wt.createTaskSubtitle}
              </p>
            </div>
          </div>
          <Button
            data-mobile-close
            type="button"
            variant="ghost"
            size="icon"
            className="work-icon-btn h-8 w-8 shrink-0"
            onClick={onClose}
            disabled={submitting}
            aria-label={wt.closeDialogAria}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="phone-modal-body min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="work-task-req-select" className="block text-xs font-medium text-foreground">
              {wt.taskRequirementLabel}
            </label>
            <select
              id="work-task-req-select"
              value={requirementId}
              onChange={(event) => {
                setRequirementId(event.target.value);
                setError('');
              }}
              disabled={submitting}
              data-testid="work-create-task-requirement"
              className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-foreground shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
            >
              <option value="">{wt.taskStandaloneOption}</option>
              {requirements.map((req) => (
                <option key={req.id} value={req.id}>
                  {`${req.title} (${wt.versionPrefix}${req.currentVersion})`}
                </option>
              ))}
            </select>
            {selectedRequirement && (
              <div
                className="flex items-center gap-2 text-xs text-muted-foreground"
                data-testid="work-create-task-bind-hint"
              >
                <span>{wt.taskBindVersionHint}</span>
                <span className="work-badge work-badge-version">
                  {wt.versionPrefix}
                  {selectedRequirement.currentVersion}
                </span>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="work-task-title-input" className="text-xs font-medium text-foreground">
                {wt.taskTitleLabel}
              </label>
              <span
                className={cn(
                  'work-tabular text-[11px]',
                  titleBytes > PROJECT_WORK_LIMITS.TITLE_MAX_BYTES
                    ? 'text-destructive font-medium'
                    : 'text-muted-foreground',
                )}
              >
                {titleBytes} / {PROJECT_WORK_LIMITS.TITLE_MAX_BYTES} {wt.bytesUnit}
              </span>
            </div>
            <Input
              ref={titleInputRef}
              id="work-task-title-input"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                setError('');
              }}
              placeholder={wt.taskTitlePlaceholder}
              disabled={submitting}
              data-testid="work-create-task-title"
              className="h-9 border-border bg-background"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="work-task-goal-input" className="text-xs font-medium text-foreground">
                {wt.taskGoalLabel}
              </label>
              <span
                className={cn(
                  'work-tabular text-[11px]',
                  goalBytes > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES
                    ? 'text-destructive font-medium'
                    : 'text-muted-foreground',
                )}
              >
                {goalBytes} / {PROJECT_WORK_LIMITS.TEXT_MAX_BYTES} {wt.bytesUnit}
              </span>
            </div>
            <textarea
              id="work-task-goal-input"
              rows={4}
              value={goal}
              onChange={(event) => {
                setGoal(event.target.value);
                setError('');
              }}
              placeholder={wt.taskGoalPlaceholder}
              disabled={submitting}
              data-testid="work-create-task-goal"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
            />
          </div>

          {error && (
            <div
              role="alert"
              data-testid="work-create-task-error"
              className="flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2 bg-muted/40 shrink-0">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={submitting}>
            {wt.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={submitting}
            data-testid="work-create-task-submit"
          >
            {submitting && <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            <span>{submitting ? wt.creating : wt.createTaskSubmit}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}

type ArchiveProjectDialogProps = {
  open: boolean;
  project: Project | null;
  onClose: () => void;
  onArchived: (project: Project) => void;
  wt: ProjectWorkText;
};

export function ArchiveProjectDialog({
  open,
  project,
  onClose,
  onArchived,
  wt,
}: ArchiveProjectDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, open);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setSubmitting(false);
  }, [open, project?.id]);

  if (!open || !project) return null;

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const updated = await archiveProject(project.id);
      onArchived(updated);
    } catch (err) {
      setError(describeProjectWorkError(err, wt));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="phone-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !submitting) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="work-archive-project-dialog"
        className="phone-modal work-modal bg-card text-card-foreground w-full max-w-md rounded-xl border border-border shadow-xl flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3 bg-muted/40 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-7 w-7 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <Archive className="h-4 w-4" />
            </div>
            <h2 id={titleId} className="text-sm font-semibold truncate">
              {wt.archiveDialogTitle}
            </h2>
          </div>
          <Button
            data-mobile-close
            type="button"
            variant="ghost"
            size="icon"
            className="work-icon-btn h-8 w-8 shrink-0"
            onClick={onClose}
            disabled={submitting}
            aria-label={wt.closeDialogAria}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="phone-modal-body min-h-0 flex-1 overflow-y-auto p-4 space-y-3">
          <div className="rounded-md border border-border bg-muted/50 px-3 py-2">
            <div className="text-sm font-medium text-foreground break-words">{project.name}</div>
            <div className="work-mono mt-0.5 text-[11px] text-muted-foreground break-all">
              {project.cwd}
            </div>
          </div>

          <p className="text-xs leading-relaxed text-muted-foreground">
            {wt.archiveDialogDescription}
          </p>

          {error && (
            <div
              role="alert"
              data-testid="work-archive-error"
              className="flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2 bg-muted/40 shrink-0">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={submitting}>
            {wt.cancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              void handleConfirm();
            }}
            disabled={submitting}
            data-testid="work-archive-confirm-btn"
          >
            {submitting && <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            <span>{submitting ? wt.archiving : wt.archiveDialogConfirm}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
