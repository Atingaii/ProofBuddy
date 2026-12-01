import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, FolderPlus, Info, RefreshCw, X } from 'lucide-react';
import type { Agent } from '../../lib/types';
import {
  createProject,
  machineReportedDirs,
  PROJECT_WORK_LIMITS,
  utf8ByteLength,
  validateCreateProjectInput,
  type Project,
} from '../../lib/projectWork';
import {
  describeProjectWorkError,
  describeProjectWorkValidation,
  type ProjectWorkText,
} from '../../lib/projectWorkI18n';
import { cn } from '../../lib/utils';
import { useDialogFocus } from '../MobileSurface';
import { Button, Input } from '../ui';

type ProjectCreateDialogProps = {
  open: boolean;
  machines: Agent[];
  loadingMachines: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
  wt: ProjectWorkText;
};

function pickDefaultMachineId(machines: Agent[]): string {
  const onlineWithDir = machines.find((m) => m.online && machineReportedDirs(m).length > 0);
  if (onlineWithDir) return onlineWithDir.id;
  const anyWithDir = machines.find((m) => machineReportedDirs(m).length > 0);
  if (anyWithDir) return anyWithDir.id;
  return machines[0]?.id || '';
}

export function ProjectCreateDialog({
  open,
  machines,
  loadingMachines,
  onClose,
  onCreated,
  wt,
}: ProjectCreateDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLFormElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  useDialogFocus(dialogRef, open);

  const [agentId, setAgentId] = useState('');
  const [cwd, setCwd] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Reset form cleanly only when the dialog opens (never drop draft on submission errors).
  useEffect(() => {
    if (!open) return;
    const defaultId = pickDefaultMachineId(machines);
    const defaultMachine = machines.find((m) => m.id === defaultId) || null;
    const defaultDirs = machineReportedDirs(defaultMachine);
    setAgentId(defaultId);
    setCwd(defaultDirs[0] || '');
    setName('');
    setDescription('');
    setError('');
    setSubmitting(false);
    const timer = window.setTimeout(() => nameInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  // If machines finished loading while dialog is open and nothing was chosen yet, preselect safely.
  useEffect(() => {
    if (!open || agentId || machines.length === 0) return;
    const defaultId = pickDefaultMachineId(machines);
    const defaultMachine = machines.find((m) => m.id === defaultId) || null;
    const defaultDirs = machineReportedDirs(defaultMachine);
    setAgentId(defaultId);
    setCwd(defaultDirs[0] || '');
  }, [open, agentId, machines]);

  const selectedMachine = useMemo(
    () => machines.find((m) => m.id === agentId) || null,
    [agentId, machines],
  );
  const reportedDirs = useMemo(() => machineReportedDirs(selectedMachine), [selectedMachine]);

  const handleMachineChange = (nextMachineId: string) => {
    setAgentId(nextMachineId);
    const nextMachine = machines.find((m) => m.id === nextMachineId) || null;
    const nextDirs = machineReportedDirs(nextMachine);
    setCwd(nextDirs[0] || '');
    setError('');
  };

  if (!open) return null;

  const nameBytes = utf8ByteLength(name.trim());
  const descBytes = utf8ByteLength(description.trim());
  const nameOver = nameBytes > PROJECT_WORK_LIMITS.TITLE_MAX_BYTES;
  const descOver = descBytes > PROJECT_WORK_LIMITS.TEXT_MAX_BYTES;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const input = { name, description, agentId, cwd };
    const validationCode = validateCreateProjectInput(input, reportedDirs);
    if (validationCode) {
      setError(describeProjectWorkValidation(validationCode, wt) || wt.errors.BAD_PROJECT);
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const created = await createProject(input);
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
        data-testid="work-create-project-dialog"
        className="phone-modal work-modal bg-card text-card-foreground w-full max-w-lg rounded-xl border border-border shadow-xl flex flex-col overflow-hidden"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3 bg-muted/40 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-7 w-7 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <FolderPlus className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-sm font-semibold truncate">
                {wt.createProjectTitle}
              </h2>
              <p className="text-[11px] text-muted-foreground truncate">
                {wt.createProjectSubtitle}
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
          {/* Machine selector (online + offline machines) */}
          <div className="space-y-1.5">
            <label
              htmlFor="work-project-machine-select"
              className="block text-xs font-medium text-foreground"
            >
              {wt.machineLabel}
            </label>
            {loadingMachines && machines.length === 0 ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>{wt.loading}</span>
              </div>
            ) : machines.length === 0 ? (
              <div
                className="rounded-md border border-border bg-muted px-3 py-2.5 text-xs text-muted-foreground"
                data-testid="work-no-machines-hint"
              >
                {wt.noMachinesAvailable}
              </div>
            ) : (
              <select
                id="work-project-machine-select"
                value={agentId}
                onChange={(event) => handleMachineChange(event.target.value)}
                disabled={submitting}
                data-testid="work-create-project-machine"
                className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-foreground shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
              >
                {!agentId && <option value="">{wt.machinePlaceholder}</option>}
                {machines.map((machine) => {
                  const dirs = machineReportedDirs(machine);
                  const displayName = machine.name || machine.hostname || machine.id;
                  const statusLabel = machine.online ? wt.machineOnline : wt.machineOffline;
                  return (
                    <option key={machine.id} value={machine.id}>
                      {`${displayName} · ${statusLabel} (${dirs.length})`}
                    </option>
                  );
                })}
              </select>
            )}

            {selectedMachine && !selectedMachine.online && reportedDirs.length > 0 && (
              <div
                className="work-alert-amber flex items-start gap-2 rounded-md px-3 py-2 text-xs"
                data-testid="work-offline-machine-hint"
              >
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{wt.offlineMachineRecordedHint}</span>
              </div>
            )}

            {selectedMachine && reportedDirs.length === 0 && (
              <div
                className="work-alert-amber flex items-start gap-2 rounded-md px-3 py-2 text-xs"
                data-testid="work-no-reported-dirs-hint"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{wt.noReportedDirsHint}</span>
              </div>
            )}
          </div>

          {/* Reported directory selector (strictly from machine workingDirs) */}
          <div className="space-y-1.5">
            <label
              htmlFor="work-project-cwd-select"
              className="block text-xs font-medium text-foreground"
            >
              {wt.directoryLabel}
            </label>
            <select
              id="work-project-cwd-select"
              value={cwd}
              onChange={(event) => {
                setCwd(event.target.value);
                setError('');
              }}
              disabled={submitting || reportedDirs.length === 0}
              data-testid="work-create-project-cwd"
              className="work-mono flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-xs text-foreground shadow-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
            >
              {reportedDirs.length === 0 ? (
                <option value="">{wt.directoryPlaceholder}</option>
              ) : (
                reportedDirs.map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))
              )}
            </select>
            <p className="text-[11px] text-muted-foreground">{wt.directoryPolicyHint}</p>
          </div>

          {/* Project name */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="work-project-name-input"
                className="text-xs font-medium text-foreground"
              >
                {wt.projectNameLabel}
              </label>
              <span
                className={cn(
                  'work-tabular text-[11px]',
                  nameOver ? 'text-destructive font-medium' : 'text-muted-foreground',
                )}
              >
                {nameBytes} / {PROJECT_WORK_LIMITS.TITLE_MAX_BYTES} {wt.bytesUnit}
              </span>
            </div>
            <Input
              ref={nameInputRef}
              id="work-project-name-input"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError('');
              }}
              placeholder={wt.projectNamePlaceholder}
              disabled={submitting}
              data-testid="work-create-project-name"
              className="h-9 border-border bg-background"
            />
          </div>

          {/* Optional description */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="work-project-desc-input"
                className="text-xs font-medium text-foreground"
              >
                {wt.projectDescriptionLabel}
              </label>
              <span
                className={cn(
                  'work-tabular text-[11px]',
                  descOver ? 'text-destructive font-medium' : 'text-muted-foreground',
                )}
              >
                {descBytes} / {PROJECT_WORK_LIMITS.TEXT_MAX_BYTES} {wt.bytesUnit}
              </span>
            </div>
            <textarea
              id="work-project-desc-input"
              rows={3}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                setError('');
              }}
              placeholder={wt.projectDescriptionPlaceholder}
              disabled={submitting}
              data-testid="work-create-project-description"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 resize-y"
            />
          </div>

          {error && (
            <div
              role="alert"
              data-testid="work-create-project-error"
              className="flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2 bg-muted/40 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={submitting}
          >
            {wt.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={submitting || reportedDirs.length === 0 || !agentId}
            data-testid="work-create-project-submit"
          >
            {submitting && <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            <span>{submitting ? wt.creating : wt.createProjectSubmit}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}
