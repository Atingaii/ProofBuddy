import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Blocks,
  CheckCircle2,
  Clock,
  FileCode2,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import type { Agent, Language } from '../lib/types';
import { cn } from '../lib/utils';
import {
  applyConflictResolutionKeepDraft,
  applyConflictResolutionReloadServer,
  applyServerRefreshToEditor,
  areRuntimeAssetsEqual,
  buildPutRuntimeAssetsBody,
  cloneRuntimeAssetsManifest,
  DEFAULT_SKILL_MARKDOWN_TEMPLATE,
  defaultRuntimeAssetState,
  hasHistoricalRuntimeAssets,
  hasRuntimeAssetSyncCapability,
  isRuntimeAssetsConflictError,
  isRuntimeAssetsNotFoundError,
  MAX_RUNTIME_MCP_SERVERS,
  MAX_RUNTIME_SKILL_BYTES,
  MAX_RUNTIME_SKILLS,
  MAX_RUNTIME_SKILLS_TOTAL_BYTES,
  normalizeRuntimeAssetState,
  runtimeAssetsApiPath,
  validateRuntimeAssets,
  type RuntimeAssetsManifest,
  type RuntimeAssetState,
  type RuntimeAssetStatus,
} from '../lib/runtimeAssets';
import {
  formatRuntimeAssetTemplate,
  runtimeAssetIdErrorMessage,
  runtimeAssetListErrorMessage,
  runtimeAssetStatusLabel,
  runtimeAssetsText,
  runtimeBearerEnvErrorMessage,
  runtimeMCPUrlErrorMessage,
  runtimeSkillMarkdownErrorMessage,
} from '../lib/runtimeAssetsI18n';
import { Button, Input } from './ui';
import { useDialogFocus } from './MobileSurface';

type ProbeState = 'idle' | 'loading' | 'ready' | 'hidden' | 'error';

function formatByteCount(bytes: number): string {
  return bytes.toLocaleString('en-US');
}

function formatUpdatedTimestamp(updatedAt: number | undefined, language: Language): string {
  if (!updatedAt || updatedAt <= 0) return '';
  const ms = updatedAt < 1e12 ? updatedAt * 1000 : updatedAt;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function statusBadgeClasses(status: RuntimeAssetStatus): string {
  switch (status) {
    case 'applied':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'pending':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'error':
      return 'border-destructive/30 bg-destructive/10 text-destructive';
    default:
      return 'border-border bg-muted text-muted-foreground';
  }
}

function StatusIcon({ status }: { status: RuntimeAssetStatus }) {
  switch (status) {
    case 'applied':
      return <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case 'pending':
      return <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case 'error':
      return <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />;
    default:
      return <Blocks className="h-3 w-3 shrink-0" aria-hidden="true" />;
  }
}

export function RuntimeAssetsSection({
  agent,
  language,
}: {
  agent: Agent;
  language: Language;
}) {
  const copy = runtimeAssetsText[language];
  const capable = hasRuntimeAssetSyncCapability(agent);

  const [probeState, setProbeState] = useState<ProbeState>('loading');
  const [serverState, setServerState] = useState<RuntimeAssetState>(() => defaultRuntimeAssetState());
  const [draft, setDraft] = useState<RuntimeAssetsManifest>(() => defaultRuntimeAssetState().assets);
  const [baseRevision, setBaseRevision] = useState(0);
  const [conflictServerState, setConflictServerState] = useState<RuntimeAssetState | null>(null);

  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [showRequiredErrors, setShowRequiredErrors] = useState(false);
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});

  const openTriggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const scrollBodyToTop = useCallback(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, []);
  const titleId = useId();
  const capableRef = useRef(capable);
  capableRef.current = capable;
  const legacy404Ref = useRef(false);
  const stateRef = useRef({
    serverState,
    draft,
    baseRevision,
    conflictServerState,
  });
  stateRef.current = {
    serverState,
    draft,
    baseRevision,
    conflictServerState,
  };

  useDialogFocus(dialogRef, editorOpen);

  const loadAgentAssets = useCallback(async (agentId: string, signal?: AbortSignal) => {
    const raw = await api<unknown>(runtimeAssetsApiPath(agentId), { signal });
    return normalizeRuntimeAssetState(raw);
  }, []);

  // Initial load or silent single probe when an agent card expands.
  // Keyed only on agent.id so live online/offline toggles never wipe an open draft.
  useEffect(() => {
    legacy404Ref.current = false;
    setEditorOpen(false);
    setConflictServerState(null);
    setSaveError('');
    setStatusMessage('');
    setLoadError('');
    setShowRequiredErrors(false);
    setTouchedFields({});

    const controller = new AbortController();
    setProbeState('loading');

    loadAgentAssets(agent.id, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setServerState(loaded);
        setDraft(cloneRuntimeAssetsManifest(loaded.assets));
        setBaseRevision(loaded.revision);
        if (capableRef.current || hasHistoricalRuntimeAssets(loaded)) {
          setProbeState('ready');
        } else {
          setProbeState('hidden');
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (isRuntimeAssetsNotFoundError(err)) {
          legacy404Ref.current = true;
          setProbeState('hidden');
          return;
        }
        if (!capableRef.current) {
          // Silently hide on transient probe errors for machines without capability.
          setProbeState('hidden');
          return;
        }
        setLoadError(err instanceof Error ? err.message : copy.loadFailed);
        setProbeState('error');
      });

    return () => controller.abort();
  }, [agent.id, loadAgentAssets]);

  // If the same agent later comes online with runtimeAssetSync: 1, reveal without losing draft.
  useEffect(() => {
    if (capable && probeState === 'hidden' && !legacy404Ref.current) {
      setProbeState('ready');
    }
  }, [capable, probeState]);

  // Focus management when opening / closing the portaled dialog on desktop & keyboard.
  useEffect(() => {
    if (!editorOpen) return;
    const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
        closeButtonRef.current?.focus({ preventScroll: true });
      }
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (prevActive?.isConnected && prevActive.getClientRects().length > 0) {
        prevActive.focus({ preventScroll: true });
      } else {
        openTriggerRef.current?.focus({ preventScroll: true });
      }
    };
  }, [editorOpen]);

  const closeEditor = useCallback(() => {
    if (saving) return;
    setEditorOpen(false);
  }, [saving]);

  const focusDialogControl = useCallback((preferDialogContainer = false) => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!preferDialogContainer && closeButtonRef.current && !closeButtonRef.current.disabled) {
      closeButtonRef.current.focus({ preventScroll: true });
      return;
    }
    dlg.focus({ preventScroll: true });
  }, []);

  const transferFocusBeforeDisablingActiveButton = useCallback(
    (preferDialogContainer = false) => {
      const dlg = dialogRef.current;
      const active = document.activeElement;
      if (dlg && active instanceof HTMLButtonElement && dlg.contains(active)) {
        focusDialogControl(preferDialogContainer);
      }
    },
    [focusDialogControl],
  );

  // Capture-phase Escape & Tab handler keeps keyboard navigation strictly inside the
  // Runtime Assets dialog (even after Save disables its button or an item unmounts)
  // and ensures Escape closes ONLY this dialog while leaving SettingsModal open.
  useEffect(() => {
    if (!editorOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeEditor();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const dlg = dialogRef.current;
        const focusable = Array.from(
          dlg.querySelectorAll<HTMLElement>(
            'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
          ),
        ).filter((el) => el.getClientRects().length > 0);
        if (focusable.length === 0) {
          event.preventDefault();
          event.stopImmediatePropagation();
          dlg.focus({ preventScroll: true });
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (!active || !dlg.contains(active) || active === dlg) {
          event.preventDefault();
          event.stopImmediatePropagation();
          (event.shiftKey ? last : first).focus({ preventScroll: true });
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          event.stopImmediatePropagation();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          event.stopImmediatePropagation();
          first.focus({ preventScroll: true });
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [editorOpen, closeEditor]);

  const isDirty = useMemo(
    () => !areRuntimeAssetsEqual(draft, serverState.assets),
    [draft, serverState.assets],
  );
  const validation = useMemo(() => validateRuntimeAssets(draft), [draft]);

  // Commit-synchronous focus repair: after React commits state transitions that
  // disable Save/Refresh or unmount conflict/item buttons, keep focus inside the
  // dialog without touching focus on any enabled form input.
  useLayoutEffect(() => {
    if (!editorOpen) return;
    const dlg = dialogRef.current;
    if (!dlg) return;
    const active = document.activeElement;
    const isInside = Boolean(active && dlg.contains(active));
    const isDisabled = Boolean(active instanceof HTMLElement && active.matches(':disabled'));
    if (!isInside || isDisabled || (!saving && active === dlg)) {
      const target =
        closeButtonRef.current && !closeButtonRef.current.disabled ? closeButtonRef.current : dlg;
      target.focus({ preventScroll: true });
    }
  }, [
    editorOpen,
    saving,
    refreshing,
    isDirty,
    conflictServerState,
    draft.mcpServers.length,
    draft.skills.length,
  ]);

  const handleRefresh = useCallback(async () => {
    transferFocusBeforeDisablingActiveButton(false);
    setRefreshing(true);
    setLoadError('');
    setSaveError('');
    try {
      const latest = await loadAgentAssets(agent.id);
      const { next, preservedDraft } = applyServerRefreshToEditor(stateRef.current, latest);
      setServerState(next.serverState);
      setDraft(next.draft);
      setBaseRevision(next.baseRevision);
      setConflictServerState(next.conflictServerState);
      setProbeState(capable || hasHistoricalRuntimeAssets(latest) ? 'ready' : 'hidden');
      setStatusMessage(
        formatRuntimeAssetTemplate(
          preservedDraft ? copy.refreshedPreservedDraft : copy.refreshedClean,
          {
            revision: latest.revision,
            applied: latest.appliedRevision,
          },
        ),
      );
    } catch (err: unknown) {
      if (isRuntimeAssetsNotFoundError(err)) {
        legacy404Ref.current = true;
        setProbeState('hidden');
        return;
      }
      const message = err instanceof Error ? err.message : copy.loadFailed;
      if (probeState === 'error') {
        setLoadError(message);
      } else {
        setSaveError(message);
      }
    } finally {
      setRefreshing(false);
    }
  }, [agent.id, capable, copy, loadAgentAssets, probeState, transferFocusBeforeDisablingActiveButton]);

  const handleSave = useCallback(async () => {
    setShowRequiredErrors(true);
    if (!validation.valid || conflictServerState !== null) {
      return;
    }
    transferFocusBeforeDisablingActiveButton(true);
    setSaving(true);
    setSaveError('');
    setStatusMessage('');
    try {
      const body = buildPutRuntimeAssetsBody(baseRevision, draft);
      const raw = await api<unknown>(runtimeAssetsApiPath(agent.id), {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      const saved = normalizeRuntimeAssetState(raw);
      const unchanged = saved.revision === serverState.revision && saved.digest === serverState.digest;
      setServerState(saved);
      setDraft(cloneRuntimeAssetsManifest(saved.assets));
      setBaseRevision(saved.revision);
      setConflictServerState(null);
      setShowRequiredErrors(false);
      setTouchedFields({});
      if (unchanged) {
        setStatusMessage(formatRuntimeAssetTemplate(copy.savedUnchanged, { revision: saved.revision }));
      } else if (!agent.online) {
        setStatusMessage(formatRuntimeAssetTemplate(copy.savedOffline, { revision: saved.revision }));
      } else {
        setStatusMessage(formatRuntimeAssetTemplate(copy.savedPending, { revision: saved.revision }));
      }
      scrollBodyToTop();
    } catch (err: unknown) {
      if (isRuntimeAssetsConflictError(err)) {
        // Never clear or overwrite draft on HTTP 409; pull latest server revision into conflictServerState.
        try {
          const latest = await loadAgentAssets(agent.id);
          setServerState(latest);
          setConflictServerState(latest);
          setSaveError('');
        } catch {
          setSaveError(copy.conflictFetchFailed);
        }
        scrollBodyToTop();
      } else {
        setSaveError(err instanceof Error ? err.message : copy.saveFailed);
        scrollBodyToTop();
      }
    } finally {
      setSaving(false);
    }
  }, [
    agent.id,
    agent.online,
    baseRevision,
    conflictServerState,
    copy,
    draft,
    loadAgentAssets,
    scrollBodyToTop,
    serverState.digest,
    serverState.revision,
    transferFocusBeforeDisablingActiveButton,
    validation.valid,
  ]);

  const handleResolveKeepDraft = useCallback(() => {
    if (!conflictServerState) return;
    transferFocusBeforeDisablingActiveButton(false);
    const resolved = applyConflictResolutionKeepDraft(stateRef.current, conflictServerState);
    setServerState(resolved.serverState);
    setBaseRevision(resolved.baseRevision);
    setConflictServerState(null);
    setSaveError('');
    setStatusMessage(
      formatRuntimeAssetTemplate(copy.conflictResolvedKeep, {
        revision: resolved.baseRevision,
      }),
    );
  }, [conflictServerState, copy.conflictResolvedKeep, transferFocusBeforeDisablingActiveButton]);

  const handleResolveReloadServer = useCallback(() => {
    if (!conflictServerState) return;
    transferFocusBeforeDisablingActiveButton(false);
    const resolved = applyConflictResolutionReloadServer(conflictServerState);
    setServerState(resolved.serverState);
    setDraft(resolved.draft);
    setBaseRevision(resolved.baseRevision);
    setConflictServerState(null);
    setSaveError('');
    setShowRequiredErrors(false);
    setTouchedFields({});
    setStatusMessage(
      formatRuntimeAssetTemplate(copy.conflictResolvedReload, {
        revision: resolved.baseRevision,
      }),
    );
    scrollBodyToTop();
  }, [conflictServerState, copy.conflictResolvedReload, scrollBodyToTop, transferFocusBeforeDisablingActiveButton]);

  const markTouched = useCallback((key: string) => {
    setTouchedFields((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const addMCPServer = () => {
    if (draft.mcpServers.length >= MAX_RUNTIME_MCP_SERVERS) return;
    setDraft((prev) => ({
      ...prev,
      mcpServers: [...prev.mcpServers, { id: '', url: '' }],
    }));
    setStatusMessage('');
  };

  const updateMCPServer = (
    index: number,
    patch: Partial<{ id: string; url: string; bearerEnv: string }>,
  ) => {
    setDraft((prev) => {
      const nextServers = prev.mcpServers.map((item, idx) => {
        if (idx !== index) return item;
        const merged = { ...item, ...patch };
        if (!merged.bearerEnv) {
          delete merged.bearerEnv;
        }
        return merged;
      });
      return { ...prev, mcpServers: nextServers };
    });
    setStatusMessage('');
  };

  const removeMCPServer = (index: number) => {
    transferFocusBeforeDisablingActiveButton(false);
    setDraft((prev) => ({
      ...prev,
      mcpServers: prev.mcpServers.filter((_, idx) => idx !== index),
    }));
    setStatusMessage('');
  };

  const addSkill = () => {
    if (draft.skills.length >= MAX_RUNTIME_SKILLS) return;
    setDraft((prev) => ({
      ...prev,
      skills: [...prev.skills, { id: '', markdown: DEFAULT_SKILL_MARKDOWN_TEMPLATE }],
    }));
    setStatusMessage('');
  };

  const updateSkill = (index: number, patch: Partial<{ id: string; markdown: string }>) => {
    setDraft((prev) => ({
      ...prev,
      skills: prev.skills.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    }));
    setStatusMessage('');
  };

  const removeSkill = (index: number) => {
    transferFocusBeforeDisablingActiveButton(false);
    setDraft((prev) => ({
      ...prev,
      skills: prev.skills.filter((_, idx) => idx !== index),
    }));
    setStatusMessage('');
  };

  // Strict gating: hide completely on legacy-404 or non-capable unconfigured machines.
  if (probeState === 'hidden' || (!capable && probeState !== 'ready')) {
    return null;
  }

  const updatedLabel = formatUpdatedTimestamp(serverState.updatedAt, language);
  const statusLabel = runtimeAssetStatusLabel(serverState.status, copy);
  const canSave =
    !saving &&
    probeState === 'ready' &&
    validation.valid &&
    conflictServerState === null &&
    (isDirty || serverState.status === 'error');

  const summaryCard = (
    <section
      data-testid={`runtime-assets-card-${agent.id}`}
      data-status={serverState.status}
      data-revision={serverState.revision}
      data-applied-revision={serverState.appliedRevision}
      aria-label={copy.sectionTitle}
      className="min-w-0 max-w-full space-y-2.5 rounded-lg border border-border bg-background/60 p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Blocks className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate text-xs font-semibold text-foreground">
            {copy.sectionTitle}
          </span>
        </div>
        {probeState === 'ready' && (
          <span
            data-testid={`runtime-assets-status-${agent.id}`}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium leading-tight',
              statusBadgeClasses(serverState.status),
            )}
          >
            <StatusIcon status={serverState.status} />
            {statusLabel}
          </span>
        )}
      </div>

      {probeState === 'loading' && (
        <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <span>{copy.loading}</span>
        </div>
      )}

      {probeState === 'error' && (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{loadError || copy.loadFailed}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="h-8 gap-1.5"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} aria-hidden="true" />
            {copy.retry}
          </Button>
        </div>
      )}

      {probeState === 'ready' && (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span data-testid={`runtime-assets-revisions-${agent.id}`} className="font-mono tabular-nums">
              {copy.desiredRevision}: rev {serverState.revision} · {copy.appliedRevision}: rev{' '}
              {serverState.appliedRevision}
            </span>
            <span data-testid={`runtime-assets-counts-${agent.id}`} className="tabular-nums">
              {serverState.assets.mcpServers.length} {copy.mcpCountLabel} ·{' '}
              {serverState.assets.skills.length} {copy.skillCountLabel}
            </span>
            {updatedLabel && (
              <span className="tabular-nums">
                {copy.updatedAt}: {updatedLabel}
              </span>
            )}
          </div>

          {serverState.status === 'error' && serverState.error && (
            <div
              role="alert"
              data-testid={`runtime-assets-server-error-${agent.id}`}
              className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                {serverState.error}
              </span>
            </div>
          )}

          {!agent.online && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
              <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                {copy.offlineNoticeTitle}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button
              ref={openTriggerRef}
              type="button"
              size="sm"
              variant="secondary"
              data-testid={`runtime-assets-open-${agent.id}`}
              onClick={() => {
                setSaveError('');
                setEditorOpen(true);
              }}
              className="h-8 gap-1.5 max-sm:min-h-[44px]"
            >
              <Blocks className="h-3.5 w-3.5" aria-hidden="true" />
              {serverState.status === 'unconfigured' ? copy.configure : copy.manage}
              {isDirty && (
                <span className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid={`runtime-assets-refresh-${agent.id}`}
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="h-8 gap-1.5 text-muted-foreground max-sm:min-h-[44px]"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} aria-hidden="true" />
              {refreshing ? copy.refreshing : copy.refresh}
            </Button>
          </div>
        </>
      )}
    </section>
  );

  const editorDialog = editorOpen ? (
          <div
            data-testid="runtime-assets-overlay"
            className="phone-modal-overlay fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm animate-in fade-in"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                closeEditor();
              }
            }}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              tabIndex={-1}
              data-testid="runtime-assets-dialog"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  closeEditor();
                }
              }}
              className="phone-modal flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl outline-none animate-in zoom-in-95"
            >
              {/* Dialog Header */}
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h2 id={titleId} className="min-w-0 truncate text-sm font-semibold text-foreground">
                      {copy.sectionTitle}
                    </h2>
                    <span className="truncate rounded border border-border bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {agent.name}
                    </span>
                    <span
                      className={cn(
                        'rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide',
                        agent.online
                          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-border bg-muted text-muted-foreground',
                      )}
                    >
                      {agent.online ? copy.online : copy.offline}
                    </span>
                  </div>
                </div>
                <Button
                  ref={closeButtonRef}
                  data-mobile-close
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={saving}
                  onClick={closeEditor}
                  aria-label={copy.close}
                  className="h-8 w-8 shrink-0 rounded-md max-sm:min-h-[44px] max-sm:min-w-[44px]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>

              {/* Scrollable Dialog Body */}
              <div
                ref={bodyRef}
                className="phone-modal-body min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4 elegant-scrollbar"
              >
                {/* Status & Revision Strip */}
                <div
                  data-testid="runtime-assets-editor-status"
                  className="min-w-0 space-y-2 rounded-lg border border-border bg-muted/20 p-3"
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span
                        data-testid="runtime-assets-editor-status-badge"
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                          statusBadgeClasses(serverState.status),
                        )}
                      >
                        <StatusIcon status={serverState.status} />
                        {statusLabel}
                      </span>
                      <span
                        data-testid="runtime-assets-editor-revisions"
                        className="font-mono text-xs tabular-nums text-foreground"
                      >
                        {copy.desiredRevision}: rev {serverState.revision} · {copy.appliedRevision}: rev{' '}
                        {serverState.appliedRevision}
                      </span>
                      {baseRevision !== serverState.revision && (
                        <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:text-amber-300">
                          {copy.editingBase}: rev {baseRevision}
                        </span>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="runtime-assets-editor-refresh"
                      disabled={refreshing || saving}
                      onClick={() => void handleRefresh()}
                      className="h-8 gap-1.5 max-sm:min-h-[44px]"
                    >
                      <RefreshCw
                        className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')}
                        aria-hidden="true"
                      />
                      {refreshing ? copy.refreshing : copy.refresh}
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span>
                      {serverState.assets.mcpServers.length} {copy.mcpCountLabel} ·{' '}
                      {serverState.assets.skills.length} {copy.skillCountLabel}
                    </span>
                    {updatedLabel && (
                      <span>
                        {copy.updatedAt}: {updatedLabel}
                      </span>
                    )}
                    <span className="min-w-0 [overflow-wrap:anywhere]">{copy.continuityHint}</span>
                  </div>
                  {serverState.status === 'error' && serverState.error && (
                    <div
                      role="alert"
                      data-testid="runtime-assets-editor-server-error"
                      className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                        {serverState.error}
                      </span>
                    </div>
                  )}
                </div>

                {/* Offline Save Notice */}
                {!agent.online && (
                  <div
                    data-testid="runtime-assets-offline-notice"
                    className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold">{copy.offlineNoticeTitle}</div>
                      <p className="leading-relaxed [overflow-wrap:anywhere]">
                        {copy.offlineNoticeBody}
                      </p>
                    </div>
                  </div>
                )}

                {agent.online && !capable && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <p className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                      {copy.legacyOnlineNotice}
                    </p>
                  </div>
                )}

                {/* HTTP 409 Conflict Recovery Banner (preserves draft 100% intact) */}
                {conflictServerState && (
                  <div
                    role="alert"
                    data-testid="runtime-assets-conflict-banner"
                    className="min-w-0 space-y-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-950 dark:text-amber-200"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                      <div className="min-w-0 space-y-1">
                        <div className="font-semibold">{copy.conflictTitle}</div>
                        <p className="leading-relaxed [overflow-wrap:anywhere]">
                          {formatRuntimeAssetTemplate(copy.conflictBody, {
                            serverRev: conflictServerState.revision,
                            status: runtimeAssetStatusLabel(conflictServerState.status, copy),
                            mcpCount: conflictServerState.assets.mcpServers.length,
                            skillCount: conflictServerState.assets.skills.length,
                            baseRev: baseRevision,
                          })}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        data-testid="runtime-assets-conflict-keep-draft"
                        onClick={handleResolveKeepDraft}
                        className="h-8 max-sm:min-h-[44px]"
                      >
                        {formatRuntimeAssetTemplate(copy.conflictKeepDraft, {
                          revision: conflictServerState.revision,
                        })}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        data-testid="runtime-assets-conflict-reload"
                        onClick={handleResolveReloadServer}
                        className="h-8 max-sm:min-h-[44px]"
                      >
                        {formatRuntimeAssetTemplate(copy.conflictReloadServer, {
                          revision: conflictServerState.revision,
                        })}
                      </Button>
                    </div>
                  </div>
                )}

                {saveError && (
                  <div
                    role="alert"
                    data-testid="runtime-assets-save-error"
                    className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">{saveError}</span>
                  </div>
                )}

                {statusMessage && (
                  <div
                    role="status"
                    data-testid="runtime-assets-status-message"
                    className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                      {statusMessage}
                    </span>
                  </div>
                )}

                {/* List-level validation alerts */}
                {validation.listErrors.length > 0 && (
                  <div
                    role="alert"
                    data-testid="runtime-assets-list-errors"
                    className="space-y-1 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {validation.listErrors.map((code) => (
                      <div key={code} className="flex items-start gap-2">
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{runtimeAssetListErrorMessage(code, copy)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* MCP Servers Section */}
                <section className="min-w-0 space-y-3" aria-label={copy.mcpSectionTitle}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Server className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {copy.mcpSectionTitle}
                      </h3>
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                        {draft.mcpServers.length}/{MAX_RUNTIME_MCP_SERVERS}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="runtime-assets-add-mcp"
                      disabled={saving || draft.mcpServers.length >= MAX_RUNTIME_MCP_SERVERS}
                      onClick={addMCPServer}
                      className="h-8 gap-1.5 max-sm:min-h-[44px]"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      {copy.addMcp}
                    </Button>
                  </div>

                  {/* Zero-Secret Policy Guidance */}
                  <div
                    data-testid="runtime-assets-zero-secret-notice"
                    className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                  >
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <div className="min-w-0 space-y-0.5">
                      <span className="font-semibold text-foreground">{copy.zeroSecretTitle}: </span>
                      <span className="[overflow-wrap:anywhere]">{copy.zeroSecretBody}</span>
                    </div>
                  </div>

                  {draft.mcpServers.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                      {copy.noMcpServers}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {draft.mcpServers.map((server, index) => {
                        const rowErr = validation.mcpErrors[index] || {};
                        const idKey = `mcp-${index}-id`;
                        const urlKey = `mcp-${index}-url`;
                        const showIdError =
                          Boolean(rowErr.id) &&
                          (rowErr.id !== 'id_required' || showRequiredErrors || touchedFields[idKey]);
                        const showUrlError =
                          Boolean(rowErr.url) &&
                          (rowErr.url !== 'url_required' || showRequiredErrors || touchedFields[urlKey]);
                        const showBearerError = Boolean(rowErr.bearerEnv);

                        return (
                          <div
                            key={`mcp-${index}`}
                            data-testid={`runtime-mcp-row-${index}`}
                            className="min-w-0 space-y-2.5 rounded-lg border border-border bg-muted/15 p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[11px] font-medium text-muted-foreground">
                                #{index + 1}
                                {server.id && !rowErr.id
                                  ? ` · ${copy.mcpRegisteredPrefix}: proofbuddy-${server.id}`
                                  : ''}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                data-testid={`runtime-mcp-remove-${index}`}
                                disabled={saving}
                                onClick={() => removeMCPServer(index)}
                                aria-label={`${copy.removeMcp} ${server.id || index + 1}`}
                                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive max-sm:min-h-[44px]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{copy.removeMcp}</span>
                              </Button>
                            </div>

                            <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                              <label className="block min-w-0 space-y-1 text-xs">
                                <span className="font-medium text-foreground">{copy.mcpIdLabel}</span>
                                <Input
                                  type="text"
                                  autoComplete="off"
                                  spellCheck={false}
                                  data-testid={`runtime-mcp-id-${index}`}
                                  value={server.id}
                                  disabled={saving}
                                  placeholder={copy.mcpIdPlaceholder}
                                  aria-invalid={showIdError || undefined}
                                  onBlur={() => markTouched(idKey)}
                                  onChange={(event) => updateMCPServer(index, { id: event.target.value })}
                                  className={cn(
                                    'h-9 bg-background font-mono text-xs max-sm:min-h-[44px]',
                                    showIdError && 'border-destructive focus-visible:ring-destructive',
                                  )}
                                />
                                {showIdError && rowErr.id && (
                                  <p
                                    role="alert"
                                    data-testid={`runtime-mcp-error-${index}-id`}
                                    className="text-[11px] text-destructive [overflow-wrap:anywhere]"
                                  >
                                    {runtimeAssetIdErrorMessage(rowErr.id, copy)}
                                  </p>
                                )}
                              </label>

                              <label className="block min-w-0 space-y-1 text-xs">
                                <span className="font-medium text-foreground">{copy.mcpBearerEnvLabel}</span>
                                <Input
                                  type="text"
                                  autoComplete="off"
                                  spellCheck={false}
                                  data-testid={`runtime-mcp-bearer-env-${index}`}
                                  value={server.bearerEnv || ''}
                                  disabled={saving}
                                  placeholder={copy.mcpBearerEnvPlaceholder}
                                  aria-invalid={showBearerError || undefined}
                                  onChange={(event) =>
                                    updateMCPServer(index, { bearerEnv: event.target.value })
                                  }
                                  className={cn(
                                    'h-9 bg-background font-mono text-xs max-sm:min-h-[44px]',
                                    showBearerError &&
                                      'border-destructive focus-visible:ring-destructive',
                                  )}
                                />
                                {!showBearerError && (
                                  <span className="block text-[11px] text-muted-foreground">
                                    {copy.mcpBearerEnvHint}
                                  </span>
                                )}
                                {showBearerError && rowErr.bearerEnv && (
                                  <p
                                    role="alert"
                                    data-testid={`runtime-mcp-error-${index}-bearerEnv`}
                                    className="flex items-start gap-1 text-[11px] text-destructive [overflow-wrap:anywhere]"
                                  >
                                    {rowErr.bearerEnv === 'bearer_env_secret_like' && (
                                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    )}
                                    <span>{runtimeBearerEnvErrorMessage(rowErr.bearerEnv, copy)}</span>
                                  </p>
                                )}
                              </label>
                            </div>

                            <label className="block min-w-0 space-y-1 text-xs">
                              <span className="font-medium text-foreground">{copy.mcpUrlLabel}</span>
                              <Input
                                type="url"
                                autoComplete="off"
                                spellCheck={false}
                                data-testid={`runtime-mcp-url-${index}`}
                                value={server.url}
                                disabled={saving}
                                placeholder={copy.mcpUrlPlaceholder}
                                aria-invalid={showUrlError || undefined}
                                onBlur={() => markTouched(urlKey)}
                                onChange={(event) => updateMCPServer(index, { url: event.target.value })}
                                className={cn(
                                  'h-9 bg-background font-mono text-xs max-sm:min-h-[44px]',
                                  showUrlError && 'border-destructive focus-visible:ring-destructive',
                                )}
                              />
                              {showUrlError && rowErr.url && (
                                <p
                                  role="alert"
                                  data-testid={`runtime-mcp-error-${index}-url`}
                                  className="text-[11px] text-destructive [overflow-wrap:anywhere]"
                                >
                                  {runtimeMCPUrlErrorMessage(rowErr.url, copy)}
                                </p>
                              )}
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Skills Section */}
                <section
                  className="min-w-0 space-y-3 border-t border-border pt-4"
                  aria-label={copy.skillsSectionTitle}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <FileCode2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {copy.skillsSectionTitle}
                      </h3>
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                        {draft.skills.length}/{MAX_RUNTIME_SKILLS}
                      </span>
                      <span
                        data-testid="runtime-skills-total-bytes"
                        className={cn(
                          'rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums',
                          validation.totalSkillBytes > MAX_RUNTIME_SKILLS_TOTAL_BYTES
                            ? 'bg-destructive/10 text-destructive'
                            : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {copy.skillsTotalBytesLabel}: {formatByteCount(validation.totalSkillBytes)} /{' '}
                        {formatByteCount(MAX_RUNTIME_SKILLS_TOTAL_BYTES)} B
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="runtime-assets-add-skill"
                      disabled={saving || draft.skills.length >= MAX_RUNTIME_SKILLS}
                      onClick={addSkill}
                      className="h-8 gap-1.5 max-sm:min-h-[44px]"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      {copy.addSkill}
                    </Button>
                  </div>

                  <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {copy.skillsHint}
                  </p>

                  {draft.skills.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                      {copy.noSkills}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {draft.skills.map((skill, index) => {
                        const rowErr = validation.skillErrors[index] || {
                          bytes: 0,
                          frontMatter: null,
                        };
                        const idKey = `skill-${index}-id`;
                        const mdKey = `skill-${index}-md`;
                        const showIdError =
                          Boolean(rowErr.id) &&
                          (rowErr.id !== 'id_required' || showRequiredErrors || touchedFields[idKey]);
                        const showMdError =
                          Boolean(rowErr.markdown) &&
                          (rowErr.markdown !== 'skill_empty' ||
                            showRequiredErrors ||
                            touchedFields[mdKey]);

                        return (
                          <div
                            key={`skill-${index}`}
                            data-testid={`runtime-skill-row-${index}`}
                            className="min-w-0 space-y-2.5 rounded-lg border border-border bg-muted/15 p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono text-[11px] font-medium text-muted-foreground">
                                #{index + 1}
                                {skill.id && !rowErr.id
                                  ? ` · ${copy.skillPathPrefix}: ${skill.id}/SKILL.md`
                                  : ''}
                              </span>
                              <div className="flex items-center gap-2">
                                <span
                                  data-testid={`runtime-skill-bytes-${index}`}
                                  className={cn(
                                    'rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums',
                                    rowErr.bytes > MAX_RUNTIME_SKILL_BYTES
                                      ? 'bg-destructive/10 text-destructive'
                                      : 'bg-muted text-muted-foreground',
                                  )}
                                >
                                  {formatByteCount(rowErr.bytes)} /{' '}
                                  {formatByteCount(MAX_RUNTIME_SKILL_BYTES)} B
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  data-testid={`runtime-skill-remove-${index}`}
                                  disabled={saving}
                                  onClick={() => removeSkill(index)}
                                  aria-label={`${copy.removeSkill} ${skill.id || index + 1}`}
                                  className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive max-sm:min-h-[44px]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>{copy.removeSkill}</span>
                                </Button>
                              </div>
                            </div>

                            <label className="block min-w-0 space-y-1 text-xs">
                              <span className="font-medium text-foreground">{copy.skillIdLabel}</span>
                              <Input
                                type="text"
                                autoComplete="off"
                                spellCheck={false}
                                data-testid={`runtime-skill-id-${index}`}
                                value={skill.id}
                                disabled={saving}
                                placeholder={copy.skillIdPlaceholder}
                                aria-invalid={showIdError || undefined}
                                onBlur={() => markTouched(idKey)}
                                onChange={(event) => updateSkill(index, { id: event.target.value })}
                                className={cn(
                                  'h-9 bg-background font-mono text-xs max-sm:min-h-[44px]',
                                  showIdError && 'border-destructive focus-visible:ring-destructive',
                                )}
                              />
                              {showIdError && rowErr.id && (
                                <p
                                  role="alert"
                                  data-testid={`runtime-skill-error-${index}-id`}
                                  className="text-[11px] text-destructive [overflow-wrap:anywhere]"
                                >
                                  {runtimeAssetIdErrorMessage(rowErr.id, copy)}
                                </p>
                              )}
                            </label>

                            {rowErr.frontMatter?.ok && (
                              <div
                                data-testid={`runtime-skill-preview-${index}`}
                                className="min-w-0 rounded-md border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5 text-[11px]"
                              >
                                <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                  {rowErr.frontMatter.name}
                                </span>
                                <span className="mx-1.5 text-muted-foreground">—</span>
                                <span className="text-muted-foreground [overflow-wrap:anywhere]">
                                  {rowErr.frontMatter.description}
                                </span>
                              </div>
                            )}

                            <label className="block min-w-0 space-y-1 text-xs">
                              <span className="font-medium text-foreground">
                                {copy.skillMarkdownLabel}
                              </span>
                              <textarea
                                rows={7}
                                spellCheck={false}
                                data-testid={`runtime-skill-markdown-${index}`}
                                value={skill.markdown}
                                disabled={saving}
                                aria-invalid={showMdError || undefined}
                                onBlur={() => markTouched(mdKey)}
                                onChange={(event) =>
                                  updateSkill(index, { markdown: event.target.value })
                                }
                                className={cn(
                                  'w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                                  showMdError && 'border-destructive focus-visible:ring-destructive',
                                )}
                              />
                              {showMdError && rowErr.markdown && (
                                <p
                                  role="alert"
                                  data-testid={`runtime-skill-error-${index}-markdown`}
                                  className="text-[11px] text-destructive [overflow-wrap:anywhere]"
                                >
                                  {runtimeSkillMarkdownErrorMessage(rowErr.markdown, copy)}
                                </p>
                              )}
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>

              {/* Dialog Footer */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-4 py-2.5">
                <div className="min-w-0 text-xs text-muted-foreground">
                  {!validation.valid ? (
                    <span className="text-destructive">
                      {validation.issueCount === 1
                        ? copy.validationIssuesSingle
                        : formatRuntimeAssetTemplate(copy.validationIssuesPlural, {
                            count: validation.issueCount,
                          })}
                    </span>
                  ) : isDirty ? (
                    <span className="font-medium text-amber-700 dark:text-amber-300">
                      {copy.unsavedChanges}
                    </span>
                  ) : (
                    <span>{copy.upToDate}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="runtime-assets-close"
                    disabled={saving}
                    onClick={closeEditor}
                    className="h-8 max-sm:min-h-[44px]"
                  >
                    {copy.close}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    data-testid="runtime-assets-save"
                    disabled={!canSave}
                    onClick={() => void handleSave()}
                    className="h-8 gap-1.5 max-sm:min-h-[44px]"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    {saving ? copy.saving : copy.save}
                  </Button>
                </div>
              </div>
            </div>
          </div>
      ) : null;

  return (
    <>
      {summaryCard}
      {editorDialog}
    </>
  );
}
