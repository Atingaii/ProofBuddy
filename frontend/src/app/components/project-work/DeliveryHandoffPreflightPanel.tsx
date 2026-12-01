import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Copy,
  Folder,
  GitCommitHorizontal,
  Info,
  RefreshCw,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { Agent, Language } from '../../lib/types';
import { listProjectMachines, mergeById, type Project } from '../../lib/projectWork';
import type { ProjectDelivery } from '../../lib/projectTaskExecution';
import {
  buildHandoffTargetCandidates,
  canShowDeliveryHandoffPreflight,
  checkProjectDeliveryHandoff,
  classifyProjectHandoffError,
  extractProjectHandoffErrorCode,
  isLegacyHandoffBridge,
  listProjectHandoffTargetProjectsPage,
  projectHandoffScopeKey,
  type ProjectHandoffCheckResult,
  type ProjectHandoffErrorKind,
} from '../../lib/projectHandoffPreflight';
import {
  describeProjectHandoffError,
  describeProjectHandoffSideDetail,
  projectHandoffPreflightText,
  type ProjectHandoffPreflightText,
} from '../../lib/projectHandoffPreflightI18n';
import { cn, copyText } from '../../lib/utils';
import { Button } from '../ui';

type HandoffErrorState = {
  kind: ProjectHandoffErrorKind;
  code?: string;
  raw: unknown;
};

export type DeliveryHandoffPreflightPanelProps = {
  userId?: string;
  projectId: string;
  projectName: string;
  projectCwd: string;
  projectArchived: boolean;
  sourceAgentId: string;
  sourceMachine: Agent | null;
  machines: Agent[];
  machinesLoaded: boolean;
  loadingMachines?: boolean;
  taskId: string;
  delivery: ProjectDelivery;
  language: Language;
  onClose: () => void;
};

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

function formatMachineName(
  machine: Agent | null,
  ht: ProjectHandoffPreflightText,
): { primary: string; secondary: string } {
  if (!machine) {
    return { primary: ht.machineUnavailable, secondary: '' };
  }
  const name = typeof machine.name === 'string' ? machine.name.trim() : '';
  const hostname = typeof machine.hostname === 'string' ? machine.hostname.trim() : '';
  if (name && hostname && name.toLowerCase() !== hostname.toLowerCase()) {
    return { primary: name, secondary: hostname };
  }
  return { primary: name || hostname || ht.machineUnavailable, secondary: '' };
}

function formatTargetOptionLabel(
  project: Project,
  machine: Agent | null,
  legacyBridge: boolean,
  ht: ProjectHandoffPreflightText,
): string {
  const { primary } = formatMachineName(machine, ht);
  const statusText = !machine
    ? ht.machineUnavailable
    : !machine.online
      ? ht.machineOffline
      : legacyBridge
        ? `${ht.machineOnline} · ${ht.legacyBridgeBadge}`
        : ht.machineOnline;
  return `${project.name} · ${primary} (${statusText})`;
}

export function DeliveryHandoffPreflightPanel({
  userId,
  projectId,
  projectName,
  projectCwd,
  projectArchived,
  sourceAgentId,
  sourceMachine,
  machines,
  machinesLoaded,
  loadingMachines = false,
  taskId,
  delivery,
  language,
  onClose,
}: DeliveryHandoffPreflightPanelProps) {
  const ht = projectHandoffPreflightText[language];
  const scopeKey = projectHandoffScopeKey(userId, projectId, taskId, delivery.id);
  const selectId = `work-handoff-target-select-${delivery.id}`;

  // Candidate project list state (strictly lazy: loaded only when this panel is explicitly mounted)
  const [loadedProjects, setLoadedProjects] = useState<Project[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState('');
  const [candidatesLoaded, setCandidatesLoaded] = useState(false);
  const [loadingCandidates, setLoadingCandidates] = useState(true);
  const [loadingMoreCandidates, setLoadingMoreCandidates] = useState(false);
  const [candidatesError, setCandidatesError] = useState<HandoffErrorState | null>(null);
  const [fallbackMachines, setFallbackMachines] = useState<Agent[] | null>(null);

  // Explicit target selection (NEVER auto-selected) & point-in-time check result (NEVER persisted)
  const [selectedTargetProjectId, setSelectedTargetProjectId] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<ProjectHandoffCheckResult | null>(null);
  const [checkError, setCheckError] = useState<HandoffErrorState | null>(null);
  const [copiedField, setCopiedField] = useState<'' | 'repository' | 'commit' | 'tree'>('');

  const mountedRef = useRef(true);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const machinesLoadedRef = useRef(machinesLoaded);
  machinesLoadedRef.current = machinesLoaded;
  const loadingMachinesRef = useRef(loadingMachines);
  loadingMachinesRef.current = loadingMachines;

  const candidatesGenRef = useRef(0);
  const candidatesAbortRef = useRef<AbortController | null>(null);
  const seenCursorsRef = useRef<Set<string>>(new Set());
  const lastFailedCandidateModeRef = useRef<'initial' | 'refresh' | 'more'>('initial');
  const nextBeforeIdRef = useRef('');
  nextBeforeIdRef.current = nextBeforeId;

  const checkGenRef = useRef(0);
  const checkAbortRef = useRef<AbortController | null>(null);
  const selectedTargetIdRef = useRef('');
  selectedTargetIdRef.current = selectedTargetProjectId;
  const copiedTimerRef = useRef<number | null>(null);

  const abortCheckInFlight = useCallback(() => {
    checkGenRef.current += 1;
    checkAbortRef.current?.abort();
    checkAbortRef.current = null;
  }, []);

  const abortAllInFlight = useCallback(() => {
    candidatesGenRef.current += 1;
    candidatesAbortRef.current?.abort();
    candidatesAbortRef.current = null;
    abortCheckInFlight();
  }, [abortCheckInFlight]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortAllInFlight();
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, [abortAllInFlight]);

  useEffect(() => {
    if (projectArchived) {
      abortAllInFlight();
    }
  }, [abortAllInFlight, projectArchived]);

  const effectiveMachines = machinesLoaded ? machines : (fallbackMachines ?? machines);

  const machinesById = useMemo(() => {
    const map: Record<string, Agent> = {};
    for (const item of effectiveMachines) {
      map[item.id] = item;
    }
    return map;
  }, [effectiveMachines]);

  const loadedSourceProject = useMemo(
    () => loadedProjects.find((item) => item.id === projectId) || null,
    [loadedProjects, projectId],
  );

  const resolvedSourceAgentId = sourceAgentId.trim() || loadedSourceProject?.agentId || '';
  const resolvedSourceName = projectName.trim() || loadedSourceProject?.name || projectId;
  const resolvedSourceCwd = projectCwd.trim() || loadedSourceProject?.cwd || '';
  const resolvedSourceMachine =
    sourceMachine || (resolvedSourceAgentId ? machinesById[resolvedSourceAgentId] || null : null);
  const sourceLegacyBridge = isLegacyHandoffBridge(resolvedSourceMachine);
  const sourceMachineLabel = formatMachineName(resolvedSourceMachine, ht);

  const sourceContext = useMemo(
    () => ({
      id: projectId,
      agentId: resolvedSourceAgentId,
      archivedAt: projectArchived ? 1 : 0,
    }),
    [projectArchived, projectId, resolvedSourceAgentId],
  );

  const eligibleCandidates = useMemo(
    () => buildHandoffTargetCandidates(loadedProjects, sourceContext, machinesById),
    [loadedProjects, machinesById, sourceContext],
  );

  const selectedCandidate = useMemo(
    () =>
      selectedTargetProjectId
        ? eligibleCandidates.find((item) => item.project.id === selectedTargetProjectId) || null
        : null,
    [eligibleCandidates, selectedTargetProjectId],
  );

  // If dynamic machine or project refresh renders the currently selected target ineligible,
  // clear selection and abort any in-flight check so stale state can never be shown.
  useEffect(() => {
    if (!candidatesLoaded || !selectedTargetProjectId) return;
    if (!eligibleCandidates.some((item) => item.project.id === selectedTargetProjectId)) {
      abortCheckInFlight();
      selectedTargetIdRef.current = '';
      setSelectedTargetProjectId('');
      setChecking(false);
      setCheckResult(null);
      setCheckError(null);
    }
  }, [abortCheckInFlight, candidatesLoaded, eligibleCandidates, selectedTargetProjectId]);

  const loadCandidatesPage = useCallback(
    async (mode: 'initial' | 'refresh' | 'more') => {
      const submitScopeKey = scopeKeyRef.current;
      const requestedBeforeId = mode === 'more' ? nextBeforeIdRef.current.trim() : '';
      if (mode === 'more' && !requestedBeforeId) {
        return;
      }

      candidatesAbortRef.current?.abort();
      const controller = new AbortController();
      candidatesAbortRef.current = controller;
      const gen = ++candidatesGenRef.current;

      if (mode === 'more') {
        setLoadingMoreCandidates(true);
      } else {
        setLoadingMoreCandidates(false);
        setLoadingCandidates(true);
      }
      setCandidatesError(null);

      try {
        const shouldFetchFallbackMachines =
          mode !== 'more' && !machinesLoadedRef.current && !loadingMachinesRef.current;

        const seenBeforeIds =
          mode === 'more'
            ? new Set<string>([...seenCursorsRef.current, requestedBeforeId])
            : new Set<string>();

        const pagePromise = listProjectHandoffTargetProjectsPage({
          beforeId: requestedBeforeId || undefined,
          seenBeforeIds,
          signal: controller.signal,
        });

        const machinesPromise = shouldFetchFallbackMachines
          ? listProjectMachines(controller.signal).catch(() => null)
          : Promise.resolve<Agent[] | null>(null);

        const [page, maybeMachines] = await Promise.all([pagePromise, machinesPromise]);

        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== candidatesGenRef.current ||
          scopeKeyRef.current !== submitScopeKey
        ) {
          return;
        }

        if (maybeMachines) {
          setFallbackMachines(maybeMachines);
        }

        if (mode === 'more') {
          seenCursorsRef.current.add(requestedBeforeId);
          setLoadedProjects((prev) => mergeById(prev, page.projects));
        } else {
          seenCursorsRef.current = new Set();
          setLoadedProjects(page.projects);
        }
        setNextBeforeId(page.nextBeforeId);
        setCandidatesLoaded(true);
        setCandidatesError(null);
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== candidatesGenRef.current ||
          scopeKeyRef.current !== submitScopeKey
        ) {
          return;
        }
        lastFailedCandidateModeRef.current = mode;
        setCandidatesError({
          kind: classifyProjectHandoffError(err),
          code: extractProjectHandoffErrorCode(err),
          raw: err,
        });
      } finally {
        if (
          mountedRef.current &&
          gen === candidatesGenRef.current &&
          scopeKeyRef.current === submitScopeKey
        ) {
          if (candidatesAbortRef.current === controller) {
            candidatesAbortRef.current = null;
          }
          setLoadingCandidates(false);
          setLoadingMoreCandidates(false);
        }
      }
    },
    [],
  );

  // Reset & fetch page 1 when scopeKey mounts/changes; abort all in-flight requests on cleanup.
  useEffect(() => {
    abortAllInFlight();
    seenCursorsRef.current = new Set();
    lastFailedCandidateModeRef.current = 'initial';
    selectedTargetIdRef.current = '';
    setLoadedProjects([]);
    setNextBeforeId('');
    setCandidatesLoaded(false);
    setLoadingCandidates(true);
    setLoadingMoreCandidates(false);
    setCandidatesError(null);
    setSelectedTargetProjectId('');
    setChecking(false);
    setCheckResult(null);
    setCheckError(null);
    setCopiedField('');

    void loadCandidatesPage('initial');

    return () => {
      abortAllInFlight();
    };
  }, [abortAllInFlight, loadCandidatesPage, scopeKey]);

  const handleSelectTarget = (nextTargetId: string) => {
    abortCheckInFlight();
    selectedTargetIdRef.current = nextTargetId;
    setSelectedTargetProjectId(nextTargetId);
    setChecking(false);
    setCheckResult(null);
    setCheckError(null);
    setCopiedField('');
  };

  const handleRunPreflight = async () => {
    const submitTargetId = selectedTargetIdRef.current.trim();
    if (
      !submitTargetId ||
      projectArchived ||
      !canShowDeliveryHandoffPreflight(delivery, projectArchived)
    ) {
      return;
    }

    const submitScopeKey = scopeKeyRef.current;
    const expectedCommit = delivery.gitHead;

    abortCheckInFlight();
    const controller = new AbortController();
    checkAbortRef.current = controller;
    const gen = ++checkGenRef.current;

    setChecking(true);
    setCheckResult(null);
    setCheckError(null);
    setCopiedField('');

    try {
      const result = await checkProjectDeliveryHandoff({
        projectId,
        taskId,
        deliveryId: delivery.id,
        targetProjectId: submitTargetId,
        expectedCommit,
        signal: controller.signal,
      });

      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        gen !== checkGenRef.current ||
        scopeKeyRef.current !== submitScopeKey ||
        selectedTargetIdRef.current !== submitTargetId
      ) {
        return;
      }

      setCheckResult(result);
      setCheckError(null);
    } catch (err) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        !mountedRef.current ||
        gen !== checkGenRef.current ||
        scopeKeyRef.current !== submitScopeKey ||
        selectedTargetIdRef.current !== submitTargetId
      ) {
        return;
      }

      setCheckResult(null);
      setCheckError({
        kind: classifyProjectHandoffError(err),
        code: extractProjectHandoffErrorCode(err),
        raw: err,
      });
    } finally {
      if (
        mountedRef.current &&
        gen === checkGenRef.current &&
        scopeKeyRef.current === submitScopeKey &&
        selectedTargetIdRef.current === submitTargetId
      ) {
        if (checkAbortRef.current === controller) {
          checkAbortRef.current = null;
        }
        setChecking(false);
      }
    }
  };

  const handleCopyValue = async (
    field: 'repository' | 'commit' | 'tree',
    value: string,
  ) => {
    try {
      await copyText(value);
      setCopiedField(field);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setCopiedField('');
        }
      }, 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleRetryCandidates = () => {
    if (candidatesError?.code === 'BAD_CURSOR') {
      void loadCandidatesPage('refresh');
      return;
    }
    const mode = lastFailedCandidateModeRef.current;
    if (mode === 'more' && nextBeforeId) {
      void loadCandidatesPage('more');
    } else if (mode === 'initial' && !candidatesLoaded) {
      void loadCandidatesPage('initial');
    } else {
      void loadCandidatesPage('refresh');
    }
  };

  const runDisabled =
    !selectedCandidate ||
    checking ||
    projectArchived ||
    !canShowDeliveryHandoffPreflight(delivery, projectArchived);

  const selectedTargetMachineLabel = selectedCandidate
    ? formatMachineName(selectedCandidate.machine, ht)
    : null;

  return (
    <div
      data-testid="work-handoff-panel"
      data-delivery-id={delivery.id}
      data-scope-key={scopeKey}
      className="work-handoff-panel rounded-md border border-border bg-muted/25 p-3 space-y-3 text-xs"
    >
      {/* Panel Header */}
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5 min-w-0 font-semibold text-foreground">
            <ArrowLeftRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{ht.panelTitle}</span>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground break-words">
            {ht.panelSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="work-icon-btn h-7 w-7 text-muted-foreground"
            onClick={() => {
              void loadCandidatesPage('refresh');
            }}
            disabled={loadingCandidates}
            aria-label={ht.refreshCandidates}
            title={ht.refreshCandidates}
            data-testid="work-handoff-refresh-candidates"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loadingCandidates && 'animate-spin')} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="work-icon-btn h-7 w-7 text-muted-foreground"
            onClick={() => {
              abortAllInFlight();
              onClose();
            }}
            aria-label={ht.closePanel}
            title={ht.closePanel}
            data-testid="work-handoff-close"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Source Project & Machine Summary */}
      <div
        data-testid="work-handoff-source-summary"
        className="work-handoff-summary-card rounded border border-border bg-card px-2.5 py-2 space-y-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
            {ht.sourceSectionLabel}
          </span>
          <div className="flex flex-wrap items-center gap-1 min-w-0 max-w-full">
            <span
              className={cn(
                'work-badge work-handoff-badge py-0 text-[10.5px]',
                !resolvedSourceMachine
                  ? 'work-badge-archived'
                  : resolvedSourceMachine.online
                    ? 'work-badge-online'
                    : 'work-badge-offline',
              )}
            >
              <span
                className={cn(
                  'work-dot',
                  !resolvedSourceMachine
                    ? 'work-dot-unknown'
                    : resolvedSourceMachine.online
                      ? 'work-dot-online'
                      : 'work-dot-offline',
                )}
              />
              <span>
                {!resolvedSourceMachine
                  ? ht.machineUnavailable
                  : resolvedSourceMachine.online
                    ? ht.machineOnline
                    : ht.machineOffline}
              </span>
            </span>
            {sourceLegacyBridge && (
              <span className="work-badge work-handoff-badge work-badge-stale-version py-0 text-[10.5px]">
                {ht.legacyBridgeBadge}
              </span>
            )}
          </div>
        </div>
        <div className="space-y-1 text-[11px] min-w-0">
          <div className="font-medium text-foreground break-words">{resolvedSourceName}</div>
          <div className="flex items-center gap-1.5 text-muted-foreground min-w-0">
            <Server className="h-3 w-3 shrink-0" />
            <span className="break-words min-w-0">
              {sourceMachineLabel.primary}
              {sourceMachineLabel.secondary ? ` (${sourceMachineLabel.secondary})` : ''}
            </span>
          </div>
          {resolvedSourceCwd && (
            <div className="flex items-start gap-1.5 text-muted-foreground min-w-0">
              <Folder className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="work-code-wrap min-w-0 flex-1 text-foreground/90">
                {resolvedSourceCwd}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Target Candidate Selection & Cursor Pagination */}
      <div className="space-y-2 min-w-0">
        <label htmlFor={selectId} className="block text-[11px] font-medium text-foreground">
          {ht.targetSelectLabel}
        </label>

        {loadingCandidates && !candidatesLoaded ? (
          <div
            role="status"
            data-testid="work-handoff-loading-candidates"
            className="flex items-center gap-2 rounded border border-border bg-card px-2.5 py-2 text-[11px] text-muted-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span>{ht.loadingCandidates}</span>
          </div>
        ) : null}

        {candidatesError && (
          <div
            role="alert"
            data-testid="work-handoff-candidates-error"
            data-error-code={candidatesError.code || ''}
            className="work-alert-error rounded-md p-2.5 space-y-2 text-[11px]"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold">{ht.candidatesErrorTitle}</div>
                {candidatesError.code && (
                  <div>
                    <code className="work-error-code-pill">{candidatesError.code}</code>
                  </div>
                )}
                <p className="leading-relaxed break-words">
                  {describeProjectHandoffError(candidatesError.raw, ht)}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={handleRetryCandidates}
              disabled={loadingCandidates || loadingMoreCandidates}
              data-testid="work-handoff-candidates-retry"
            >
              <RefreshCw
                className={cn(
                  'h-3.5 w-3.5',
                  (loadingCandidates || loadingMoreCandidates) && 'animate-spin',
                )}
              />
              <span>{ht.retryLoadCandidates}</span>
            </Button>
          </div>
        )}

        {eligibleCandidates.length > 0 ? (
          <div className="space-y-2 min-w-0">
            <select
              id={selectId}
              value={selectedTargetProjectId}
              onChange={(event) => handleSelectTarget(event.target.value)}
              disabled={loadingCandidates}
              data-testid="work-handoff-target-select"
              className="work-handoff-select w-full h-9 rounded-md border border-border bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
            >
              <option value="">{ht.targetSelectPlaceholder}</option>
              {eligibleCandidates.map((candidate) => (
                <option key={candidate.project.id} value={candidate.project.id}>
                  {formatTargetOptionLabel(
                    candidate.project,
                    candidate.machine,
                    candidate.legacyBridge,
                    ht,
                  )}
                </option>
              ))}
            </select>

            {selectedCandidate && selectedTargetMachineLabel && (
              <div
                data-testid="work-handoff-target-summary"
                className="work-handoff-summary-card rounded border border-border bg-card px-2.5 py-2 space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                  <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {ht.targetSectionLabel}
                  </span>
                  <div className="flex flex-wrap items-center gap-1 min-w-0 max-w-full">
                    <span
                      data-testid="work-handoff-target-machine-status"
                      data-machine-online={selectedCandidate.machineOnline ? 'true' : 'false'}
                      data-legacy-bridge={selectedCandidate.legacyBridge ? 'true' : 'false'}
                      className={cn(
                        'work-badge work-handoff-badge py-0 text-[10.5px]',
                        !selectedCandidate.machineKnown
                          ? 'work-badge-archived'
                          : selectedCandidate.machineOnline
                            ? 'work-badge-online'
                            : 'work-badge-offline',
                      )}
                    >
                      <span
                        className={cn(
                          'work-dot',
                          !selectedCandidate.machineKnown
                            ? 'work-dot-unknown'
                            : selectedCandidate.machineOnline
                              ? 'work-dot-online'
                              : 'work-dot-offline',
                        )}
                      />
                      <span>
                        {!selectedCandidate.machineKnown
                          ? ht.machineUnavailable
                          : selectedCandidate.machineOnline
                            ? ht.machineOnline
                            : ht.machineOffline}
                      </span>
                    </span>
                    {selectedCandidate.legacyBridge && (
                      <span className="work-badge work-handoff-badge work-badge-stale-version py-0 text-[10.5px]">
                        {ht.legacyBridgeBadge}
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-1 text-[11px] min-w-0">
                  <div className="font-medium text-foreground break-words">
                    {selectedCandidate.project.name}
                  </div>
                  <div className="flex items-center gap-1.5 text-muted-foreground min-w-0">
                    <Server className="h-3 w-3 shrink-0" />
                    <span className="break-words min-w-0">
                      {selectedTargetMachineLabel.primary}
                      {selectedTargetMachineLabel.secondary
                        ? ` (${selectedTargetMachineLabel.secondary})`
                        : ''}
                    </span>
                  </div>
                  <div className="flex items-start gap-1.5 text-muted-foreground min-w-0">
                    <Folder className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="work-code-wrap min-w-0 flex-1 text-foreground/90">
                      {selectedCandidate.project.cwd}
                    </span>
                  </div>
                </div>

                {selectedCandidate.legacyBridge && (
                  <div
                    role="status"
                    data-testid="work-handoff-target-legacy-hint"
                    className="work-alert-amber rounded px-2 py-1.5 text-[11px] leading-relaxed flex items-start gap-1.5"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{ht.legacyBridgeHint}</span>
                  </div>
                )}

                {selectedCandidate.machineKnown && !selectedCandidate.machineOnline && (
                  <div
                    role="status"
                    data-testid="work-handoff-target-offline-hint"
                    className="work-alert-muted rounded px-2 py-1.5 text-[11px] leading-relaxed flex items-start gap-1.5"
                  >
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{ht.offlineMachineHint}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : candidatesLoaded && !candidatesError ? (
          nextBeforeId ? (
            <div
              role="status"
              data-testid="work-handoff-empty-more-pages"
              className="work-alert-muted rounded-md p-2.5 space-y-1 text-[11px]"
            >
              <div className="font-medium text-foreground">{ht.emptyMorePagesTitle}</div>
              <p className="leading-relaxed break-words">{ht.emptyMorePagesDescription}</p>
            </div>
          ) : (
            <div
              role="status"
              data-testid="work-handoff-empty"
              className="work-alert-muted rounded-md p-2.5 space-y-2 text-[11px]"
            >
              <div className="space-y-1">
                <div className="font-medium text-foreground">{ht.emptyNoTargetsTitle}</div>
                <p className="leading-relaxed break-words">{ht.emptyNoTargetsDescription}</p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full gap-1.5"
                onClick={() => {
                  void loadCandidatesPage('refresh');
                }}
                disabled={loadingCandidates}
                data-testid="work-handoff-empty-refresh"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', loadingCandidates && 'animate-spin')} />
                <span>{ht.refreshCandidates}</span>
              </Button>
            </div>
          )
        ) : null}

        {Boolean(nextBeforeId) && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full gap-1.5"
            onClick={() => {
              void loadCandidatesPage('more');
            }}
            disabled={loadingMoreCandidates || loadingCandidates}
            data-testid="work-handoff-load-more-targets"
          >
            {loadingMoreCandidates && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
            <span>
              {loadingMoreCandidates ? ht.loadingMoreTargets : ht.loadMoreTargets}
            </span>
          </Button>
        )}
      </div>

      {/* Explicit Run Preflight Action */}
      <Button
        type="button"
        variant="primary"
        size="sm"
        className="w-full gap-1.5"
        disabled={runDisabled}
        onClick={() => {
          void handleRunPreflight();
        }}
        data-testid="work-handoff-run-btn"
      >
        {checking ? (
          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <ShieldCheck className="h-3.5 w-3.5" />
        )}
        <span>{checking ? ht.runningButton : ht.runButton}</span>
      </Button>

      {checking && (
        <div
          role="status"
          data-testid="work-handoff-checking"
          className="flex items-center gap-2 rounded border border-border bg-card px-2.5 py-2 text-[11px] text-muted-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span className="min-w-0 break-words">{ht.checkingStatus}</span>
        </div>
      )}

      {/* Point-in-time Preflight Result */}
      {!checking && checkResult && (
        checkResult.status === 'ready' ? (
          <div
            role="status"
            data-testid="work-handoff-result"
            data-handoff-status="ready"
            data-handoff-side=""
            className="work-alert-green rounded-md p-2.5 space-y-2.5 text-xs"
          >
            <div className="space-y-1 min-w-0">
              <span className="work-badge work-handoff-badge work-badge-ready">
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                <span>{ht.readyBadge}</span>
              </span>
              <div className="font-semibold leading-snug break-words">{ht.readyTitle}</div>
            </div>

            <dl
              data-testid="work-handoff-ready-evidence"
              className="space-y-2 border-t border-current/15 pt-2 text-[11px]"
            >
              {/* Canonical Repository */}
              <div className="space-y-1 min-w-0">
                <dt className="font-medium opacity-85">{ht.readyRepositoryLabel}</dt>
                <dd className="work-handoff-evidence-row">
                  <code
                    data-testid="work-handoff-ready-repository"
                    className="work-code-wrap flex-1 min-w-0 text-foreground"
                  >
                    {checkResult.repository}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopyValue('repository', checkResult.repository);
                    }}
                    aria-label={copiedField === 'repository' ? ht.copied : ht.copy}
                    title={copiedField === 'repository' ? ht.copied : ht.copy}
                    data-testid="work-handoff-copy-repository"
                    className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent"
                  >
                    {copiedField === 'repository' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </dd>
              </div>

              {/* Verified Commit */}
              <div className="space-y-1 min-w-0">
                <dt className="font-medium opacity-85">{ht.readyCommitLabel}</dt>
                <dd className="work-handoff-evidence-row">
                  <code
                    data-testid="work-handoff-ready-commit"
                    className="work-code-wrap flex-1 min-w-0 text-foreground"
                  >
                    {checkResult.commit}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopyValue('commit', checkResult.commit);
                    }}
                    aria-label={copiedField === 'commit' ? ht.copied : ht.copy}
                    title={copiedField === 'commit' ? ht.copied : ht.copy}
                    data-testid="work-handoff-copy-commit"
                    className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent"
                  >
                    {copiedField === 'commit' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </dd>
              </div>

              {/* Verified Tree */}
              <div className="space-y-1 min-w-0">
                <dt className="font-medium opacity-85">{ht.readyTreeLabel}</dt>
                <dd className="work-handoff-evidence-row">
                  <code
                    data-testid="work-handoff-ready-tree"
                    className="work-code-wrap flex-1 min-w-0 text-foreground"
                  >
                    {checkResult.tree}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopyValue('tree', checkResult.tree);
                    }}
                    aria-label={copiedField === 'tree' ? ht.copied : ht.copy}
                    title={copiedField === 'tree' ? ht.copied : ht.copy}
                    data-testid="work-handoff-copy-tree"
                    className="work-icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent"
                  >
                    {copiedField === 'tree' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </dd>
              </div>
            </dl>

            <p
              data-testid="work-handoff-local-only-notice"
              className="rounded border border-current/20 bg-card/60 px-2 py-1.5 text-[11px] leading-relaxed break-words"
            >
              {ht.readyLocalOnlyNotice}
            </p>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={() => {
                void handleRunPreflight();
              }}
              disabled={runDisabled}
              data-testid="work-handoff-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{ht.checkAgainButton}</span>
            </Button>
          </div>
        ) : 'side' in checkResult ? (
          <div
            role="status"
            data-testid="work-handoff-result"
            data-handoff-status={checkResult.status}
            data-handoff-side={checkResult.side}
            className="work-alert-amber rounded-md p-2.5 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span
                data-testid="work-handoff-result-side"
                data-side={checkResult.side}
                className="work-badge work-handoff-badge work-badge-stale-version"
              >
                <Server className="h-3 w-3 shrink-0" />
                <span>{ht.sideBadges[checkResult.side]}</span>
              </span>
              <code className="work-error-code-pill">{checkResult.status}</code>
            </div>
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold leading-snug break-words">
                  {ht.sideStatuses[checkResult.status].title}
                </div>
                <p className="text-[11px] leading-relaxed break-words opacity-95">
                  {describeProjectHandoffSideDetail(checkResult.status, checkResult.side, ht)}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={() => {
                void handleRunPreflight();
              }}
              disabled={runDisabled}
              data-testid="work-handoff-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{ht.retryButton}</span>
            </Button>
          </div>
        ) : (
          <div
            role="alert"
            data-testid="work-handoff-result"
            data-handoff-status={checkResult.status}
            data-handoff-side=""
            className="work-alert-error rounded-md p-2.5 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span
                data-testid="work-handoff-result-mismatch"
                className="work-badge work-handoff-badge work-badge-error"
              >
                <GitCommitHorizontal className="h-3 w-3 shrink-0" />
                <span>{ht.mismatchBadge}</span>
              </span>
              <code className="work-error-code-pill">{checkResult.status}</code>
            </div>
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold leading-snug break-words">
                  {ht.mismatchStatuses[checkResult.status].title}
                </div>
                <p className="text-[11px] leading-relaxed break-words">
                  {ht.mismatchStatuses[checkResult.status].detail}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={() => {
                void handleRunPreflight();
              }}
              disabled={runDisabled}
              data-testid="work-handoff-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{ht.retryButton}</span>
            </Button>
          </div>
        )
      )}

      {/* Older Hub Unsupported Notice (plain 404/405/501 with NO JSON error code) */}
      {!checking && checkError?.kind === 'unsupported_hub' && (
        <div
          role="status"
          data-testid="work-handoff-unsupported-hub"
          className="work-alert-amber rounded-md p-2.5 space-y-2 text-xs"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="font-semibold leading-snug break-words">
                {ht.unsupportedHubTitle}
              </div>
              <p className="text-[11px] leading-relaxed break-words opacity-95">
                {ht.unsupportedHubDescription}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full gap-1.5"
            onClick={() => {
              void handleRunPreflight();
            }}
            disabled={runDisabled}
            data-testid="work-handoff-retry-btn"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{ht.retryButton}</span>
          </Button>
        </div>
      )}

      {/* Domain / Validation / Malformed Response / Network Errors */}
      {!checking && checkError && checkError.kind !== 'unsupported_hub' && (
        <div
          role="alert"
          data-testid="work-handoff-error"
          data-error-code={checkError.code || ''}
          data-error-kind={checkError.kind}
          className="work-alert-error rounded-md p-2.5 space-y-2 text-xs"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              {checkError.code && (
                <div>
                  <code className="work-error-code-pill">{checkError.code}</code>
                </div>
              )}
              <p className="text-[11px] leading-relaxed break-words">
                {describeProjectHandoffError(checkError.raw, ht)}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full gap-1.5"
            onClick={() => {
              void handleRunPreflight();
            }}
            disabled={runDisabled}
            data-testid="work-handoff-retry-btn"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{ht.retryButton}</span>
          </Button>
        </div>
      )}
    </div>
  );
}
