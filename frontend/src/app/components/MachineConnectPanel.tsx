import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clipboard,
  Clock,
  Info,
  Laptop,
  Plus,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  Agent,
  BridgeTokenResponse,
  Language,
  PermissionProfileId,
  UserAccount,
} from '../lib/types';
import type { UIText } from '../lib/i18n';
import {
  MACHINE_CONNECTION_MODE,
  buildCreateMachineTokenPayload,
  captureAgentsBaseline,
  classifyAgentConnectionMode,
  evaluateConnectConfirmation,
  evaluateRepairConfirmation,
  formatRemainingTime,
  getConnectPermissionProfileIds,
  hasStrictWorkspaceFeature,
  parseBridgeTokenResponse,
  type AgentBaselineEntry,
  type AgentConnectionModeClassification,
  type ParsedBridgeTokenCommandSet,
  type RepairBaseline,
  type TokenExpirationInspection,
} from '../lib/machineConnect';
import { cn, copyText } from '../lib/utils';
import { Button, Input } from './ui';

const POLL_INTERVAL_MS = 3000;
const CLOCK_TICK_MS = 1000;
const COPY_RESET_MS = 1500;

function currentEpochSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function formatConnectionModeLabel(
  classification: AgentConnectionModeClassification,
  t: UIText,
): string {
  switch (classification.kind) {
    case 'machine':
      return t.connectionModeMachine;
    case 'legacy-directory':
      return t.connectionModeLegacy;
    case 'unknown':
      return classification.rawMode;
  }
}

function formatParsedTokenModeLabel(
  parsed: ParsedBridgeTokenCommandSet,
  t: UIText,
): string {
  switch (parsed.kind) {
    case 'machine':
      return t.connectionModeMachine;
    case 'legacy-fallback':
      return t.connectionModeLegacyFallback;
    case 'legacy-directory':
      return t.connectionModeLegacy;
    case 'unknown-mode':
      return parsed.rawConnectionMode;
    case 'malformed':
      return parsed.rawConnectionMode || t.error;
  }
}

function formatPermissionProfileLabel(
  profileId: PermissionProfileId | null,
  rawProfile: string,
  t: UIText,
): string {
  switch (profileId) {
    case 'review-required':
      return t.reviewRequired;
    case 'strict-workspace':
      return t.strictWorkspace;
    case 'auto-execute':
      return t.autoExecute;
    default:
      return rawProfile || t.machineConnectHubProfileNotReported;
  }
}

function getPermissionProfileOption(
  id: PermissionProfileId,
  t: UIText,
): { id: PermissionProfileId; title: string; description: string } {
  switch (id) {
    case 'strict-workspace':
      return {
        id,
        title: t.strictWorkspace,
        description: t.strictWorkspaceDescription,
      };
    case 'auto-execute':
      return {
        id,
        title: t.autoExecute,
        description: t.autoExecuteDescription,
      };
    case 'review-required':
    default:
      return {
        id: 'review-required',
        title: t.reviewRequired,
        description: t.reviewRequiredDescription,
      };
  }
}

function formatExpirationText(
  expiration: TokenExpirationInspection,
  language: Language,
  t: UIText,
): string {
  switch (expiration.status) {
    case 'active':
      return t.machineConnectExpiresIn.replace('{time}', () =>
        formatRemainingTime(expiration.remainingSeconds ?? 0, language),
      );
    case 'expiring-soon':
      return t.machineConnectExpiringSoon.replace('{time}', () =>
        formatRemainingTime(expiration.remainingSeconds ?? 0, language),
      );
    case 'expired':
      return t.machineConnectExpired;
    case 'unknown':
      return t.machineConnectExpirationUnknown;
  }
}

function StepCommandCard({
  stepLabel,
  command,
  commandTestId,
  copyTestId,
  copied,
  dimmed,
  onCopy,
  t,
}: {
  stepLabel: string;
  command: string;
  commandTestId: string;
  copyTestId: string;
  copied: boolean;
  dimmed?: boolean;
  onCopy: () => void;
  t: UIText;
}) {
  return (
    <div
      className={cn(
        'min-w-0 max-w-full overflow-hidden rounded-md border border-border bg-background/80 transition-opacity',
        dimmed && 'opacity-60',
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 text-xs font-medium text-foreground [overflow-wrap:anywhere]">
            {stepLabel}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid={copyTestId}
          aria-label={`${copied ? t.copied : t.copy} · ${stepLabel}`}
          onClick={onCopy}
          className="h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span className="text-emerald-600 dark:text-emerald-400">{t.copied}</span>
            </>
          ) : (
            <>
              <Clipboard className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.copy}</span>
            </>
          )}
        </Button>
      </div>
      <pre
        data-testid={commandTestId}
        className="max-w-full overflow-x-auto whitespace-pre-wrap px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground select-all elegant-scrollbar"
      >
        {command}
      </pre>
    </div>
  );
}

type GeneratedConnectSession = {
  parsed: ParsedBridgeTokenCommandSet;
  baseline: Record<string, AgentBaselineEntry>;
  requestedName: string;
  requestedProfile: PermissionProfileId;
};

export type MachineConnectPanelProps = {
  user: UserAccount;
  agents: Agent[];
  onAgentsChanged: () => Promise<void>;
  onSelectAndExpandAgent: (agentId: string) => void;
  language: Language;
  t: UIText;
};

export function MachineConnectPanel({
  user,
  agents,
  onAgentsChanged,
  onSelectAndExpandAgent,
  language,
  t,
}: MachineConnectPanelProps) {
  const nameInputId = useId();
  const profileLabelId = useId();

  const allowStrictWorkspace = hasStrictWorkspaceFeature(user);
  const profileIds = useMemo(() => getConnectPermissionProfileIds(user), [user]);
  const profileOptions = useMemo(
    () => profileIds.map((id) => getPermissionProfileOption(id, t)),
    [profileIds, t],
  );

  const [name, setName] = useState('');
  const [permissionProfile, setPermissionProfile] = useState<PermissionProfileId>('review-required');
  const [generating, setGenerating] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [generated, setGenerated] = useState<GeneratedConnectSession | null>(null);
  const [nowSec, setNowSec] = useState<number>(() => currentEpochSec());
  const [copiedKey, setCopiedKey] = useState('');
  const [copyError, setCopyError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const refreshingRef = useRef(false);
  const onAgentsChangedRef = useRef(onAgentsChanged);
  onAgentsChangedRef.current = onAgentsChanged;
  const radioRefs = useRef<Partial<Record<PermissionProfileId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!allowStrictWorkspace && permissionProfile === 'strict-workspace') {
      setPermissionProfile('review-required');
    }
  }, [allowStrictWorkspace, permissionProfile]);

  const effectiveSelectedProfile: PermissionProfileId =
    !allowStrictWorkspace && permissionProfile === 'strict-workspace'
      ? 'review-required'
      : permissionProfile;

  const confirmation = useMemo(() => {
    if (!generated) return null;
    return evaluateConnectConfirmation({
      baseline: generated.baseline,
      agents,
      parsedToken: generated.parsed,
      nowSec,
    });
  }, [generated, agents, nowSec]);

  const expirationStatus = confirmation?.expiration.status ?? null;
  const parsedExpiresAt = generated?.parsed.expiresAt ?? null;
  const parsedKind = generated?.parsed.kind ?? null;
  const confirmationStatus = confirmation?.status ?? null;

  useEffect(() => {
    if (!generated || parsedExpiresAt === null || expirationStatus === 'expired') {
      return;
    }
    const timer = window.setInterval(() => {
      setNowSec(currentEpochSec());
    }, CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [generated, parsedExpiresAt, expirationStatus]);

  useEffect(() => {
    if (!generated || parsedKind === 'malformed' || confirmationStatus !== 'waiting') {
      return;
    }
    const poll = window.setInterval(() => {
      if (document.hidden || refreshingRef.current) return;
      refreshingRef.current = true;
      void Promise.resolve(onAgentsChangedRef.current())
        .then(() => {
          if (mountedRef.current) {
            setRefreshError('');
          }
        })
        .catch((err: unknown) => {
          if (mountedRef.current) {
            setRefreshError(
              err instanceof Error && err.message ? err.message : t.machineConnectRefreshFailed,
            );
          }
        })
        .finally(() => {
          refreshingRef.current = false;
        });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(poll);
  }, [generated, parsedKind, confirmationStatus, t.machineConnectRefreshFailed]);

  const generateToken = async () => {
    if (generating) return;
    const reqSeq = ++requestSeqRef.current;
    const payload = buildCreateMachineTokenPayload({
      name,
      permissionProfile: effectiveSelectedProfile,
      allowStrictWorkspace,
    });
    const baseline = captureAgentsBaseline(agents);
    setGenerating(true);
    setRequestError('');
    setCopyError('');
    setCopiedKey('');
    setRefreshError('');
    try {
      const raw = await api<unknown>('/api/bridge-tokens', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!mountedRef.current || requestSeqRef.current !== reqSeq) return;
      const parsed = parseBridgeTokenResponse(raw, {
        requestedMode: MACHINE_CONNECTION_MODE,
        requestedProfile: payload.permissionProfile,
      });
      setNowSec(currentEpochSec());
      setGenerated({
        parsed,
        baseline,
        requestedName: payload.name,
        requestedProfile: payload.permissionProfile,
      });
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current !== reqSeq) return;
      setGenerated(null);
      setRequestError(
        err instanceof Error && err.message ? err.message : t.failedCreateBridgeToken,
      );
    } finally {
      if (mountedRef.current && requestSeqRef.current === reqSeq) {
        setGenerating(false);
      }
    }
  };

  const handleCopy = async (value: string, key: string) => {
    setCopyError('');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    try {
      const ok = await copyText(value);
      if (!mountedRef.current) return;
      if (ok === true) {
        setCopiedKey(key);
        copyTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) {
            setCopiedKey((current) => (current === key ? '' : current));
          }
          copyTimerRef.current = null;
        }, COPY_RESET_MS);
      } else {
        setCopiedKey('');
        setCopyError(t.machineConnectCopyFailed);
      }
    } catch {
      if (!mountedRef.current) return;
      setCopiedKey('');
      setCopyError(t.machineConnectCopyFailed);
    }
  };

  const handleManualRefresh = async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setRefreshError('');
    try {
      await onAgentsChangedRef.current();
      if (mountedRef.current) {
        setNowSec(currentEpochSec());
      }
    } catch (err) {
      if (mountedRef.current) {
        setRefreshError(
          err instanceof Error && err.message ? err.message : t.machineConnectRefreshFailed,
        );
      }
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) {
        setRefreshing(false);
      }
    }
  };

  const handleRadioKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    let nextIndex = -1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = (index + 1) % profileOptions.length;
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + profileOptions.length) % profileOptions.length;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      const nextOption = profileOptions[nextIndex];
      setPermissionProfile(nextOption.id);
      radioRefs.current[nextOption.id]?.focus();
    }
  };

  const formChangedAfterGeneration = Boolean(
    generated &&
      (effectiveSelectedProfile !== generated.requestedProfile ||
        name.trim() !== generated.requestedName),
  );
  const showProfileMismatch = Boolean(
    generated &&
      generated.parsed.kind !== 'malformed' &&
      (generated.parsed.permissionProfileChangedByHub || formChangedAfterGeneration),
  );
  const isExpiredUnconfirmed = confirmation?.status === 'expired';

  return (
    <section
      data-testid="machine-connect-panel"
      aria-label={t.connectMachine}
      className="min-w-0 max-w-full rounded-lg border border-border bg-muted/20 p-3.5 space-y-3.5"
    >
      <div className="flex min-w-0 items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Laptop className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <h4 className="text-sm font-semibold text-foreground">{t.connectMachine}</h4>
            <span className="inline-flex items-center rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              {t.connectionModeMachine}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {t.connectMachineSubtitle}
          </p>
        </div>
      </div>

      <form
        className="min-w-0 space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void generateToken();
        }}
      >
        <div className="min-w-0 space-y-1.5">
          <label
            htmlFor={nameInputId}
            className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider"
          >
            {t.machineConnectNameLabel}
          </label>
          <Input
            id={nameInputId}
            data-testid="machine-connect-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t.machineConnectNamePlaceholder}
            disabled={generating}
            className="h-9 bg-background/70"
          />
          <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {t.machineConnectNameHint}
          </p>
        </div>

        <div className="min-w-0 space-y-2">
          <div
            id={profileLabelId}
            className="text-xs font-semibold text-muted-foreground uppercase tracking-wider"
          >
            {t.permissionProfile}
          </div>
          <div
            role="radiogroup"
            aria-labelledby={profileLabelId}
            className="grid min-w-0 gap-2"
          >
            {profileOptions.map((option, index) => {
              const selected = effectiveSelectedProfile === option.id;
              return (
                <button
                  key={option.id}
                  ref={(node) => {
                    radioRefs.current[option.id] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`machine-connect-profile-${option.id}`}
                  disabled={generating}
                  onClick={() => setPermissionProfile(option.id)}
                  onKeyDown={(event) => handleRadioKeyDown(event, index)}
                  className={cn(
                    'min-w-0 w-full rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
                    selected
                      ? 'border-primary/50 bg-primary/5'
                      : 'border-border bg-background/60 hover:bg-muted/40',
                  )}
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="min-w-0 text-sm font-medium text-foreground [overflow-wrap:anywhere]">
                      {option.title}
                    </span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {option.description}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 pt-0.5">
          <span className="text-xs text-muted-foreground">{t.expiresIn24h}</span>
          <Button
            type="submit"
            size="sm"
            data-testid="machine-connect-generate"
            disabled={generating}
            className="h-8 gap-1.5 shrink-0"
          >
            {generating ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {generating
              ? t.generating
              : generated
                ? t.machineConnectRegenerate
                : t.machineConnectGenerate}
          </Button>
        </div>
      </form>

      {requestError && (
        <div
          role="alert"
          data-testid="machine-connect-error"
          className="min-w-0 flex flex-wrap items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">{requestError}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="machine-connect-retry"
            disabled={generating}
            onClick={() => void generateToken()}
            className="h-7 shrink-0 px-2.5 text-xs"
          >
            {t.retry}
          </Button>
        </div>
      )}

      {generated && confirmation && (
        <div
          data-testid="machine-connect-result"
          data-token-kind={generated.parsed.kind}
          className="min-w-0 max-w-full space-y-3 border-t border-border pt-3"
        >
          {generated.parsed.kind === 'malformed' ? (
            <div
              role="alert"
              data-testid="machine-connect-malformed"
              className="min-w-0 space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <div className="flex min-w-0 items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <div className="font-medium">{t.machineConnectMalformedTitle}</div>
                  <p className="leading-relaxed [overflow-wrap:anywhere]">
                    {generated.parsed.malformedReason === 'invalid-payload'
                      ? t.machineConnectMalformedInvalidPayload
                      : t.machineConnectMalformedMissingCommands}
                  </p>
                </div>
              </div>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="machine-connect-regenerate"
                  disabled={generating}
                  onClick={() => void generateToken()}
                  className="h-7 gap-1.5 px-2.5 text-xs"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  {t.machineConnectRegenerate}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                <span
                  data-testid="machine-connect-mode-badge"
                  className={cn(
                    'inline-flex max-w-full items-center rounded border px-2 py-0.5 text-[11px] font-medium [overflow-wrap:anywhere]',
                    generated.parsed.kind === 'machine'
                      ? 'border-primary/25 bg-primary/10 text-primary'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                    generated.parsed.kind === 'unknown-mode' && 'font-mono',
                  )}
                >
                  {formatParsedTokenModeLabel(generated.parsed, t)}
                </span>

                <span
                  data-testid="machine-connect-hub-profile"
                  className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-background/70 px-2 py-0.5 text-[11px] text-foreground [overflow-wrap:anywhere]"
                >
                  <span className="text-muted-foreground">{t.machineConnectHubProfileLabel}:</span>
                  <span
                    className={cn(
                      'font-medium',
                      !generated.parsed.effectivePermissionProfile &&
                        generated.parsed.rawPermissionProfile &&
                        'font-mono',
                    )}
                  >
                    {formatPermissionProfileLabel(
                      generated.parsed.effectivePermissionProfile,
                      generated.parsed.rawPermissionProfile,
                      t,
                    )}
                  </span>
                </span>

                <span
                  data-testid="machine-connect-expiry"
                  data-expiry-state={confirmation.expiration.status}
                  className={cn(
                    'inline-flex max-w-full items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium tabular-nums',
                    confirmation.expiration.status === 'expired'
                      ? 'border-destructive/30 bg-destructive/10 text-destructive'
                      : confirmation.expiration.status === 'expiring-soon'
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-border bg-background/70 text-muted-foreground',
                  )}
                >
                  <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{formatExpirationText(confirmation.expiration, language, t)}</span>
                </span>
              </div>

              {generated.parsed.kind === 'legacy-fallback' && (
                <div
                  role="status"
                  data-testid="machine-connect-legacy-notice"
                  className="min-w-0 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold">{t.machineConnectLegacyFallbackTitle}</div>
                    <p className="leading-relaxed [overflow-wrap:anywhere]">
                      {t.machineConnectLegacyFallbackNotice}
                    </p>
                  </div>
                </div>
              )}

              {generated.parsed.kind === 'unknown-mode' && (
                <div
                  role="status"
                  data-testid="machine-connect-unknown-notice"
                  className="min-w-0 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <p className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                    {t.machineConnectUnknownModeNotice.replace('{mode}', () => generated.parsed.rawConnectionMode)}
                  </p>
                </div>
              )}

              {generated.parsed.kind === 'machine' &&
                !generated.parsed.hasMachineScopeFlag &&
                generated.parsed.connectCommand && (
                  <div className="min-w-0 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                      {t.machineConnectMissingScopeFlagNotice}
                    </span>
                  </div>
                )}

              {showProfileMismatch && (
                <div
                  role="status"
                  data-testid="machine-connect-profile-mismatch"
                  className="min-w-0 flex flex-wrap items-start justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 space-y-1 leading-relaxed [overflow-wrap:anywhere]">
                      {generated.parsed.permissionProfileChangedByHub && (
                        <p>
                          {t.machineConnectProfileChangedByHub
                            .replace('{actual}', () =>
                              formatPermissionProfileLabel(
                                generated.parsed.effectivePermissionProfile,
                                generated.parsed.rawPermissionProfile,
                                t,
                              ),
                            )
                            .replace('{requested}', () =>
                              formatPermissionProfileLabel(
                                generated.requestedProfile,
                                generated.requestedProfile,
                                t,
                              ),
                            )}
                        </p>
                      )}
                      {formChangedAfterGeneration && <p>{t.machineConnectFormChanged}</p>}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={generating}
                    onClick={() => void generateToken()}
                    className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    {t.machineConnectRegenerate}
                  </Button>
                </div>
              )}

              <div className="min-w-0 max-w-full space-y-2">
                {generated.parsed.installCommand && generated.parsed.connectCommand ? (
                  <>
                    <StepCommandCard
                      stepLabel={t.machineConnectStep1Title}
                      command={generated.parsed.installCommand}
                      commandTestId="machine-connect-command-1"
                      copyTestId="machine-connect-copy-1"
                      copied={copiedKey === 'cmd-1'}
                      dimmed={isExpiredUnconfirmed}
                      onCopy={() => void handleCopy(generated.parsed.installCommand, 'cmd-1')}
                      t={t}
                    />
                    <StepCommandCard
                      stepLabel={t.machineConnectStep2Title}
                      command={generated.parsed.connectCommand}
                      commandTestId="machine-connect-command-2"
                      copyTestId="machine-connect-copy-2"
                      copied={copiedKey === 'cmd-2'}
                      dimmed={isExpiredUnconfirmed}
                      onCopy={() => void handleCopy(generated.parsed.connectCommand, 'cmd-2')}
                      t={t}
                    />
                  </>
                ) : generated.parsed.singleFallbackCommand ? (
                  <StepCommandCard
                    stepLabel={t.machineConnectFallbackCommandTitle}
                    command={generated.parsed.singleFallbackCommand}
                    commandTestId="machine-connect-command-fallback"
                    copyTestId="machine-connect-copy-fallback"
                    copied={copiedKey === 'cmd-fallback'}
                    dimmed={isExpiredUnconfirmed}
                    onCopy={() => void handleCopy(generated.parsed.singleFallbackCommand, 'cmd-fallback')}
                    t={t}
                  />
                ) : null}
              </div>

              {copyError && (
                <div
                  role="alert"
                  data-testid="machine-connect-copy-error"
                  className="min-w-0 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">{copyError}</span>
                </div>
              )}

              <ul className="min-w-0 space-y-1 rounded-md border border-border/70 bg-background/50 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground list-disc list-inside">
                <li className="[overflow-wrap:anywhere]">{t.machineConnectGuidanceFirstRun}</li>
                <li className="[overflow-wrap:anywhere]">{t.machineConnectGuidanceZeroCli}</li>
                {generated.parsed.kind === 'machine' && (
                  <li className="[overflow-wrap:anywhere]">{t.machineConnectGuidanceRepeatRun}</li>
                )}
              </ul>

              <div
                data-testid="machine-connect-confirmation"
                data-confirmation-state={confirmation.status}
                className={cn(
                  'min-w-0 max-w-full space-y-2 rounded-md border p-2.5 text-xs',
                  confirmation.status === 'confirmed'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                    : confirmation.status === 'expired'
                      ? 'border-destructive/30 bg-destructive/10 text-destructive'
                      : 'border-border bg-background/60 text-foreground',
                )}
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 font-medium">
                    {confirmation.status === 'confirmed' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    ) : confirmation.status === 'expired' ? (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <RefreshCw
                        className={cn(
                          'h-3.5 w-3.5 shrink-0 text-muted-foreground',
                          refreshing && 'animate-spin',
                        )}
                        aria-hidden="true"
                      />
                    )}
                    <span className="min-w-0 [overflow-wrap:anywhere]">{t.machineConnectStatusTitle}</span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="machine-connect-refresh"
                    disabled={refreshing}
                    onClick={() => void handleManualRefresh()}
                    className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
                  >
                    <RefreshCw
                      className={cn('h-3 w-3', refreshing && 'animate-spin')}
                      aria-hidden="true"
                    />
                    {t.refresh}
                  </Button>
                </div>

                {confirmation.status === 'waiting' && (
                  <div className="min-w-0 space-y-1.5">
                    <p className="leading-relaxed text-foreground [overflow-wrap:anywhere]">
                      {t.machineConnectWaiting}
                    </p>
                    <p className="text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                      {t.machineConnectWaitingPollingHint}
                    </p>
                    {confirmation.existingOnlineMachineAgents.length > 0 && (
                      <div className="flex min-w-0 items-start gap-1.5 rounded border border-border bg-muted/40 px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {t.machineConnectExistingOnlineHint.replace('{count}', () =>
                            String(confirmation.existingOnlineMachineAgents.length),
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {confirmation.status === 'confirmed' && confirmation.matchedAgent && (
                  <div className="min-w-0 space-y-2">
                    <p className="font-medium leading-relaxed [overflow-wrap:anywhere]">
                      {confirmation.matchReason === 'new-agent'
                        ? t.machineConnectConfirmedNew
                        : confirmation.matchReason === 'came-online'
                          ? t.machineConnectConfirmedOnline
                          : t.machineConnectConfirmedReconnected}
                    </p>
                    <div className="grid min-w-0 grid-cols-1 gap-1 rounded border border-emerald-500/20 bg-background/70 px-2.5 py-2 text-[11px] text-foreground">
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="shrink-0 text-muted-foreground">{t.cliEndpoint}</span>
                        <span className="min-w-0 truncate font-medium">
                          {confirmation.matchedAgent.name}
                        </span>
                      </div>
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="shrink-0 text-muted-foreground">{t.machineId}</span>
                        <span className="min-w-0 truncate font-mono">
                          {confirmation.matchedAgent.machineId}
                        </span>
                      </div>
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="shrink-0 text-muted-foreground">{t.connectionType}</span>
                        <span className="min-w-0 truncate font-medium">
                          {formatConnectionModeLabel(
                            classifyAgentConnectionMode(confirmation.matchedAgent),
                            t,
                          )}
                        </span>
                      </div>
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="shrink-0 text-muted-foreground">
                          {t.machineConnectAuthorizedDir}
                        </span>
                        <span className="min-w-0 truncate font-mono">
                          {confirmation.matchedAgent.workingDirs?.[0] || t.noWorkingDirs}
                        </span>
                      </div>
                    </div>
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        data-testid="machine-connect-select-confirmed"
                        onClick={() => onSelectAndExpandAgent(confirmation.matchedAgent!.id)}
                        className="h-7 gap-1.5 px-2.5 text-xs"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.machineConnectViewMachine}
                      </Button>
                    </div>
                  </div>
                )}

                {confirmation.status === 'expired' && (
                  <div className="min-w-0 flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 flex-1 leading-relaxed [overflow-wrap:anywhere]">
                      {t.machineConnectExpiredNotice}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-testid="machine-connect-expired-regenerate"
                      disabled={generating}
                      onClick={() => void generateToken()}
                      className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      {t.machineConnectRegenerate}
                    </Button>
                  </div>
                )}

                {refreshError && (
                  <div
                    role="alert"
                    data-testid="machine-connect-refresh-error"
                    className="min-w-0 flex items-start gap-1.5 rounded border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{refreshError}</span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export type MachineRepairFeedbackProps = {
  agent: Agent;
  agents: Agent[];
  repairInfo: BridgeTokenResponse;
  baseline: RepairBaseline;
  requestedProfile: PermissionProfileId;
  onAgentsChanged: () => Promise<void>;
  onRegenerate: () => void;
  regenerating: boolean;
  language: Language;
  t: UIText;
};

export function MachineRepairFeedback({
  agent,
  agents,
  repairInfo,
  baseline,
  requestedProfile,
  onAgentsChanged,
  onRegenerate,
  regenerating,
  language,
  t,
}: MachineRepairFeedbackProps) {
  const agentMode = useMemo(() => classifyAgentConnectionMode(agent), [agent]);
  const parsedRepair = useMemo(
    () =>
      parseBridgeTokenResponse(repairInfo, {
        requestedMode: agentMode.kind === 'machine' ? MACHINE_CONNECTION_MODE : 'legacy',
        requestedProfile,
      }),
    [repairInfo, agentMode.kind, requestedProfile],
  );

  const [nowSec, setNowSec] = useState<number>(() => currentEpochSec());
  const [copiedKey, setCopiedKey] = useState('');
  const [copyError, setCopyError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');

  const mountedRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const refreshingRef = useRef(false);
  const onAgentsChangedRef = useRef(onAgentsChanged);
  onAgentsChangedRef.current = onAgentsChanged;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setNowSec(currentEpochSec());
    setCopiedKey('');
    setCopyError('');
    setRefreshError('');
  }, [repairInfo]);

  const confirmation = useMemo(
    () =>
      evaluateRepairConfirmation({
        baseline,
        agents,
        parsedRepair,
        nowSec,
      }),
    [baseline, agents, parsedRepair, nowSec],
  );

  useEffect(() => {
    if (parsedRepair.expiresAt === null || confirmation.expiration.status === 'expired') {
      return;
    }
    const timer = window.setInterval(() => {
      setNowSec(currentEpochSec());
    }, CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [parsedRepair.expiresAt, confirmation.expiration.status]);

  useEffect(() => {
    if (
      parsedRepair.kind === 'malformed' ||
      confirmation.targetMismatch ||
      confirmation.status !== 'waiting'
    ) {
      return;
    }
    const poll = window.setInterval(() => {
      if (document.hidden || refreshingRef.current) return;
      refreshingRef.current = true;
      void Promise.resolve(onAgentsChangedRef.current())
        .then(() => {
          if (mountedRef.current) {
            setRefreshError('');
          }
        })
        .catch((err: unknown) => {
          if (mountedRef.current) {
            setRefreshError(
              err instanceof Error && err.message ? err.message : t.machineConnectRefreshFailed,
            );
          }
        })
        .finally(() => {
          refreshingRef.current = false;
        });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(poll);
  }, [
    parsedRepair.kind,
    confirmation.targetMismatch,
    confirmation.status,
    t.machineConnectRefreshFailed,
  ]);

  const handleCopy = async (value: string, key: string) => {
    setCopyError('');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    try {
      const ok = await copyText(value);
      if (!mountedRef.current) return;
      if (ok === true) {
        setCopiedKey(key);
        copyTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) {
            setCopiedKey((current) => (current === key ? '' : current));
          }
          copyTimerRef.current = null;
        }, COPY_RESET_MS);
      } else {
        setCopiedKey('');
        setCopyError(t.machineConnectCopyFailed);
      }
    } catch {
      if (!mountedRef.current) return;
      setCopiedKey('');
      setCopyError(t.machineConnectCopyFailed);
    }
  };

  const handleManualRefresh = async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setRefreshError('');
    try {
      await onAgentsChangedRef.current();
      if (mountedRef.current) {
        setNowSec(currentEpochSec());
      }
    } catch (err) {
      if (mountedRef.current) {
        setRefreshError(
          err instanceof Error && err.message ? err.message : t.machineConnectRefreshFailed,
        );
      }
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) {
        setRefreshing(false);
      }
    }
  };

  const isExpired = confirmation.status === 'expired';
  const expectedTargetSummary = [baseline.agentId, baseline.machineId].filter(Boolean).join(' / ');
  const returnedTargetSummary = [parsedRepair.agentId, parsedRepair.machineId]
    .filter(Boolean)
    .join(' / ');

  return (
    <div
      data-testid={`machine-repair-panel-${agent.id}`}
      data-repair-kind={parsedRepair.kind}
      data-repair-confirmation={confirmation.status}
      className="min-w-0 max-w-full space-y-2.5 rounded-lg border border-border bg-background/60 p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t.machineRepairTitle}</span>
        <span
          data-testid={`machine-repair-expiry-${agent.id}`}
          data-expiry-state={confirmation.expiration.status}
          className={cn(
            'inline-flex max-w-full items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium tabular-nums',
            confirmation.expiration.status === 'expired'
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : confirmation.expiration.status === 'expiring-soon'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-border bg-muted/40 text-muted-foreground',
          )}
        >
          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{formatExpirationText(confirmation.expiration, language, t)}</span>
        </span>
      </div>

      {parsedRepair.kind === 'malformed' ? (
        <div
          role="alert"
          data-testid={`machine-repair-malformed-${agent.id}`}
          className="min-w-0 space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
        >
          <div className="flex min-w-0 items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <div className="font-medium">{t.machineConnectMalformedTitle}</div>
              <p className="leading-relaxed [overflow-wrap:anywhere]">
                {parsedRepair.malformedReason === 'invalid-payload'
                  ? t.machineConnectMalformedInvalidPayload
                  : t.machineConnectMalformedMissingCommands}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={regenerating}
            onClick={onRegenerate}
            className="h-7 gap-1.5 px-2.5 text-xs"
          >
            <RefreshCw className={cn('h-3 w-3', regenerating && 'animate-spin')} aria-hidden="true" />
            {t.machineRepairRegenerate}
          </Button>
        </div>
      ) : (
        <>
          {confirmation.targetMismatch && (
            <div
              role="alert"
              data-testid={`machine-repair-mismatch-${agent.id}`}
              className="min-w-0 flex flex-wrap items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold">{t.machineRepairTargetMismatchTitle}</div>
                  <p className="leading-relaxed [overflow-wrap:anywhere]">
                    {t.machineRepairTargetMismatchNotice
                      .replace('{returned}', () => returnedTargetSummary || '—')
                      .replace('{expected}', () => expectedTargetSummary || '—')}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={regenerating}
                onClick={onRegenerate}
                className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
              >
                <RefreshCw className={cn('h-3 w-3', regenerating && 'animate-spin')} aria-hidden="true" />
                {t.machineRepairRegenerate}
              </Button>
            </div>
          )}

          <div className="grid min-w-0 grid-cols-1 gap-1 rounded-md border border-border/70 bg-muted/20 px-2.5 py-2 text-[11px]">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="shrink-0 text-muted-foreground">{t.machineRepairTargetLabel}</span>
              <span className="min-w-0 truncate font-medium text-foreground">{agent.name}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="shrink-0 text-muted-foreground">{t.machineId}</span>
              <span className="min-w-0 truncate font-mono text-foreground">{agent.machineId}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="shrink-0 text-muted-foreground">{t.machineConnectAuthorizedDir}</span>
              <span className="min-w-0 truncate font-mono text-foreground">
                {agent.workingDirs?.[0] || t.noWorkingDirs}
              </span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="shrink-0 text-muted-foreground">{t.machineRepairPreservedMode}</span>
              <span
                className={cn(
                  'min-w-0 truncate font-medium text-foreground',
                  parsedRepair.kind === 'unknown-mode' && 'font-mono',
                )}
              >
                {formatParsedTokenModeLabel(parsedRepair, t)}
              </span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="shrink-0 text-muted-foreground">{t.machineConnectHubProfileLabel}</span>
              <span
                className={cn(
                  'min-w-0 truncate font-medium text-foreground',
                  !parsedRepair.effectivePermissionProfile &&
                    parsedRepair.rawPermissionProfile &&
                    'font-mono',
                )}
              >
                {formatPermissionProfileLabel(
                  parsedRepair.effectivePermissionProfile,
                  parsedRepair.rawPermissionProfile,
                  t,
                )}
              </span>
            </div>
          </div>

          {parsedRepair.kind === 'legacy-fallback' && (
            <div className="min-w-0 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                {t.machineRepairLegacyNotice}
              </span>
            </div>
          )}

          {parsedRepair.kind === 'unknown-mode' && (
            <div className="min-w-0 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                {t.machineConnectUnknownModeNotice.replace('{mode}', () => parsedRepair.rawConnectionMode)}
              </span>
            </div>
          )}

          {parsedRepair.permissionProfileChangedByHub && (
            <div className="min-w-0 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                {t.machineConnectProfileChangedByHub
                  .replace('{actual}', () =>
                    formatPermissionProfileLabel(
                      parsedRepair.effectivePermissionProfile,
                      parsedRepair.rawPermissionProfile,
                      t,
                    ),
                  )
                  .replace('{requested}', () =>
                    formatPermissionProfileLabel(requestedProfile, requestedProfile, t),
                  )}
              </span>
            </div>
          )}

          <div className="min-w-0 flex items-start gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{t.machineRepairStopFirstNotice}</span>
          </div>

          <div className="min-w-0 max-w-full space-y-2">
            {parsedRepair.installCommand && parsedRepair.connectCommand ? (
              <>
                <StepCommandCard
                  stepLabel={t.machineRepairStep1Title}
                  command={parsedRepair.installCommand}
                  commandTestId={`machine-repair-command-1-${agent.id}`}
                  copyTestId={`machine-repair-copy-1-${agent.id}`}
                  copied={copiedKey === 'repair-1'}
                  dimmed={isExpired}
                  onCopy={() => void handleCopy(parsedRepair.installCommand, 'repair-1')}
                  t={t}
                />
                <StepCommandCard
                  stepLabel={t.machineRepairStep2Title}
                  command={parsedRepair.connectCommand}
                  commandTestId={`machine-repair-command-2-${agent.id}`}
                  copyTestId={`machine-repair-copy-2-${agent.id}`}
                  copied={copiedKey === 'repair-2'}
                  dimmed={isExpired}
                  onCopy={() => void handleCopy(parsedRepair.connectCommand, 'repair-2')}
                  t={t}
                />
              </>
            ) : parsedRepair.singleFallbackCommand ? (
              <StepCommandCard
                stepLabel={t.machineConnectFallbackCommandTitle}
                command={parsedRepair.singleFallbackCommand}
                commandTestId={`machine-repair-command-fallback-${agent.id}`}
                copyTestId={`machine-repair-copy-fallback-${agent.id}`}
                copied={copiedKey === 'repair-fallback'}
                dimmed={isExpired}
                onCopy={() => void handleCopy(parsedRepair.singleFallbackCommand, 'repair-fallback')}
                t={t}
              />
            ) : null}
          </div>

          {copyError && (
            <div
              role="alert"
              data-testid={`machine-repair-copy-error-${agent.id}`}
              className="min-w-0 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">{copyError}</span>
            </div>
          )}

          <div
            data-testid={`machine-repair-confirmation-${agent.id}`}
            data-confirmation-state={confirmation.status}
            className={cn(
              'min-w-0 max-w-full space-y-2 rounded-md border p-2.5 text-xs',
              confirmation.status === 'confirmed'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                : confirmation.status === 'expired' || confirmation.status === 'missing'
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : 'border-border bg-muted/20 text-foreground',
            )}
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 font-medium">
                {confirmation.status === 'confirmed' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                ) : confirmation.status === 'expired' || confirmation.status === 'missing' ? (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <RefreshCw
                    className={cn(
                      'h-3.5 w-3.5 shrink-0 text-muted-foreground',
                      refreshing && 'animate-spin',
                    )}
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 [overflow-wrap:anywhere]">{t.machineConnectStatusTitle}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid={`machine-repair-refresh-${agent.id}`}
                disabled={refreshing}
                onClick={() => void handleManualRefresh()}
                className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
              >
                <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} aria-hidden="true" />
                {t.refresh}
              </Button>
            </div>

            {confirmation.status === 'waiting' && (
              <div className="min-w-0 space-y-1.5">
                <p className="leading-relaxed [overflow-wrap:anywhere]">{t.machineRepairWaiting}</p>
                {confirmation.stillRunningUnchanged && (
                  <div className="flex min-w-0 items-start gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {t.machineRepairStillRunningNotice}
                    </span>
                  </div>
                )}
              </div>
            )}

            {confirmation.status === 'confirmed' && (
              <p className="font-medium leading-relaxed [overflow-wrap:anywhere]">
                {confirmation.matchReason === 'came-online'
                  ? t.machineRepairConfirmedOnline
                  : t.machineRepairConfirmedReconnected}
              </p>
            )}

            {confirmation.status === 'expired' && (
              <div className="min-w-0 flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 flex-1 leading-relaxed [overflow-wrap:anywhere]">
                  {t.machineRepairExpiredNotice}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={regenerating}
                  onClick={onRegenerate}
                  className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
                >
                  <RefreshCw className={cn('h-3 w-3', regenerating && 'animate-spin')} aria-hidden="true" />
                  {t.machineRepairRegenerate}
                </Button>
              </div>
            )}

            {confirmation.status === 'missing' && (
              <p role="alert" className="leading-relaxed [overflow-wrap:anywhere]">
                {t.machineRepairMissingNotice}
              </p>
            )}

            {refreshError && (
              <div
                role="alert"
                className="min-w-0 flex items-start gap-1.5 rounded border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{refreshError}</span>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function LegacyRepairStatus({
  agent,
  agents,
  repairInfo,
  baseline,
  requestedProfile,
  onAgentsChanged,
  onRegenerate,
  regenerating,
  language,
  t,
}: MachineRepairFeedbackProps) {
  const parsedRepair = useMemo(
    () =>
      parseBridgeTokenResponse(repairInfo, {
        requestedMode: 'legacy',
        requestedProfile,
      }),
    [repairInfo, requestedProfile],
  );

  const [nowSec, setNowSec] = useState<number>(() => currentEpochSec());
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');

  const mountedRef = useRef(true);
  const refreshingRef = useRef(false);
  const onAgentsChangedRef = useRef(onAgentsChanged);
  onAgentsChangedRef.current = onAgentsChanged;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setNowSec(currentEpochSec());
    setRefreshError('');
  }, [repairInfo]);

  const confirmation = useMemo(
    () =>
      evaluateRepairConfirmation({
        baseline,
        agents,
        parsedRepair,
        nowSec,
      }),
    [baseline, agents, parsedRepair, nowSec],
  );

  useEffect(() => {
    if (parsedRepair.expiresAt === null || confirmation.expiration.status === 'expired') {
      return;
    }
    const timer = window.setInterval(() => {
      setNowSec(currentEpochSec());
    }, CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [parsedRepair.expiresAt, confirmation.expiration.status]);

  useEffect(() => {
    if (
      parsedRepair.kind === 'malformed' ||
      confirmation.targetMismatch ||
      confirmation.status !== 'waiting'
    ) {
      return;
    }
    const poll = window.setInterval(() => {
      if (document.hidden || refreshingRef.current) return;
      refreshingRef.current = true;
      void Promise.resolve(onAgentsChangedRef.current())
        .then(() => {
          if (mountedRef.current) setRefreshError('');
        })
        .catch((err: unknown) => {
          if (mountedRef.current) {
            setRefreshError(
              err instanceof Error && err.message ? err.message : t.machineConnectRefreshFailed,
            );
          }
        })
        .finally(() => {
          refreshingRef.current = false;
        });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(poll);
  }, [
    parsedRepair.kind,
    confirmation.targetMismatch,
    confirmation.status,
    t.machineConnectRefreshFailed,
  ]);

  const handleManualRefresh = async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setRefreshError('');
    try {
      await onAgentsChangedRef.current();
      if (mountedRef.current) setNowSec(currentEpochSec());
    } catch (err) {
      if (mountedRef.current) {
        setRefreshError(
          err instanceof Error && err.message ? err.message : t.machineConnectRefreshFailed,
        );
      }
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  };

  const expectedTargetSummary = [baseline.agentId, baseline.machineId].filter(Boolean).join(' / ');
  const returnedTargetSummary = [parsedRepair.agentId, parsedRepair.machineId]
    .filter(Boolean)
    .join(' / ');

  return (
    <div
      data-testid={`legacy-repair-status-${agent.id}`}
      data-repair-kind={parsedRepair.kind}
      data-repair-confirmation={confirmation.status}
      className="min-w-0 max-w-full space-y-2"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center rounded border border-border bg-background/60 px-1.5 py-0.5 font-medium text-muted-foreground">
          {formatParsedTokenModeLabel(parsedRepair, t)}
        </span>
        <span
          data-expiry-state={confirmation.expiration.status}
          className={cn(
            'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium tabular-nums',
            confirmation.expiration.status === 'expired'
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : confirmation.expiration.status === 'expiring-soon'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-border bg-background/60 text-muted-foreground',
          )}
        >
          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{formatExpirationText(confirmation.expiration, language, t)}</span>
        </span>
      </div>

      {confirmation.targetMismatch && (
        <div
          role="alert"
          className="min-w-0 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
            {t.machineRepairTargetMismatchNotice
              .replace('{returned}', () => returnedTargetSummary || '—')
              .replace('{expected}', () => expectedTargetSummary || '—')}
          </span>
        </div>
      )}

      <div
        data-confirmation-state={confirmation.status}
        className={cn(
          'min-w-0 space-y-1.5 rounded-md border p-2 text-xs',
          confirmation.status === 'confirmed'
            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
            : confirmation.status === 'expired' || confirmation.status === 'missing'
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : 'border-border bg-background/60 text-foreground',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
            {confirmation.status === 'confirmed'
              ? confirmation.matchReason === 'came-online'
                ? t.machineRepairConfirmedOnline
                : t.machineRepairConfirmedReconnected
              : confirmation.status === 'expired'
                ? t.machineRepairExpiredNotice
                : confirmation.status === 'missing'
                  ? t.machineRepairMissingNotice
                  : t.machineRepairWaiting}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {confirmation.status === 'expired' && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={regenerating}
                onClick={onRegenerate}
                className="h-7 gap-1 px-2 text-xs"
              >
                <RefreshCw className={cn('h-3 w-3', regenerating && 'animate-spin')} aria-hidden="true" />
                {t.machineRepairRegenerate}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid={`machine-repair-refresh-${agent.id}`}
              disabled={refreshing}
              onClick={() => void handleManualRefresh()}
              className="h-7 gap-1 px-2 text-xs"
            >
              <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} aria-hidden="true" />
              {t.refresh}
            </Button>
          </div>
        </div>
        {confirmation.status === 'waiting' && confirmation.stillRunningUnchanged && (
          <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-200 [overflow-wrap:anywhere]">
            {t.machineRepairStillRunningNotice}
          </p>
        )}
        {refreshError && (
          <div role="alert" className="text-[11px] text-destructive [overflow-wrap:anywhere]">
            {refreshError}
          </div>
        )}
      </div>
    </div>
  );
}
