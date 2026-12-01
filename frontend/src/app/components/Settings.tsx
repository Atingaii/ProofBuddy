import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronDown, Edit2, Library, LogOut, RefreshCw, Trash2, Wrench, X } from 'lucide-react';
import { api } from '../lib/api';
import type { Agent, BridgeTokenResponse, PermissionProfileId, UserAccount } from '../lib/types';
import type { Language, UIText } from '../lib/i18n';
import { cn, copyText, initials, orchestrationApprovalMode, orchestrationCapabilityProblems } from '../lib/utils';
import {
  captureRepairBaseline,
  classifyAgentConnectionMode,
  parseBridgeTokenResponse,
  type RepairBaseline,
} from '../lib/machineConnect';
import { formatRuntimeDiscoverySummary, inspectRuntimeDiscovery } from '../lib/runtimeDiscovery';
import { CapabilityMatrix } from './OrchestrationComponents';
import { RuntimeAssetsSection } from './RuntimeAssetsSection';
import {
  formatConnectionModeLabel,
  LegacyRepairStatus,
  MachineConnectPanel,
  MachineRepairFeedback,
} from './MachineConnectPanel';
import { RuntimeDiscoveryCard } from './RuntimeDiscoveryCard';
import { CommandBlock } from './chat/CommandBlock';
import { CLIConfigSwitcher } from './CLIConfigSwitcher';
import { AutomationSettings } from './AutomationSettings';
import { Button, Input } from './ui';
import { useDialogFocus } from './MobileSurface';

export function SettingsModal({
  user,
  agents,
  selectedAgentId,
  onSelectAgent,
  onAgentsChanged,
	 onPresetsChanged,
  onLogout,
  isDarkMode,
  setIsDarkMode,
  language,
  setLanguage,
  t,
  initialFocus,
  close,
}: {
  user: UserAccount;
  agents: Agent[];
  selectedAgentId: string;
  onSelectAgent: (agentId: string) => void;
  onAgentsChanged: () => Promise<void>;
	 onPresetsChanged: () => Promise<void> | void;
  onLogout: () => void;
  isDarkMode: boolean;
  setIsDarkMode: (value: boolean) => void;
  language: Language;
  setLanguage: (value: Language) => void;
  t: UIText;
  initialFocus: 'cli' | '';
  close: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef);
  const [tokenError, setTokenError] = useState('');
  const [deletingAgentId, setDeletingAgentId] = useState('');
  const [expandedAgentId, setExpandedAgentId] = useState(selectedAgentId || '');
  const [repairingAgentId, setRepairingAgentId] = useState('');
  const [repairTokens, setRepairTokens] = useState<Record<string, BridgeTokenResponse>>({});
  const [repairBaselines, setRepairBaselines] = useState<Record<string, RepairBaseline>>({});
  const [repairRequestedProfiles, setRepairRequestedProfiles] = useState<Record<string, PermissionProfileId>>({});
  const [repairErrorByAgent, setRepairErrorByAgent] = useState<Record<string, string>>({});
  const [copiedCommand, setCopiedCommand] = useState('');
  const [copyErrorByScope, setCopyErrorByScope] = useState<Record<string, string>>({});
  const [modelLibraryOpen, setModelLibraryOpen] = useState(false);
  const agentCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const copyTimerRef = useRef<number | null>(null);
  const onAgentsChangedRef = useRef(onAgentsChanged);
  onAgentsChangedRef.current = onAgentsChanged;

  useEffect(() => {
    try {
      void Promise.resolve(onAgentsChangedRef.current()).catch(() => undefined);
    } catch {
      // Ignore transient refresh errors when opening Settings.
    }
  }, []);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const repairProfileCommand = (info: BridgeTokenResponse | undefined, profileId: PermissionProfileId) =>
    info?.permissionProfiles?.find((profile) => profile.id === profileId)?.setupCommand || '';
  const copyCommand = async (value: string, key: string, errorScope?: string) => {
    const scope = errorScope || key;
    setCopyErrorByScope((prev) => ({ ...prev, [scope]: '' }));
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    try {
      const ok = await copyText(value);
      if (ok === true) {
        setCopiedCommand(key);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedCommand((current) => (current === key ? '' : current));
          copyTimerRef.current = null;
        }, 1200);
      } else {
        setCopiedCommand((current) => (current === key ? '' : current));
        setCopyErrorByScope((prev) => ({ ...prev, [scope]: t.machineConnectCopyFailed }));
      }
    } catch {
      setCopiedCommand((current) => (current === key ? '' : current));
      setCopyErrorByScope((prev) => ({ ...prev, [scope]: t.machineConnectCopyFailed }));
    }
  };
  const selectAndExpandAgent = (agentId: string) => {
    onSelectAgent(agentId);
    setExpandedAgentId(agentId);
    window.setTimeout(() => {
      const node = agentCardRefs.current[agentId];
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 0);
  };
  const deleteAgent = async (agent: Agent) => {
    if (!window.confirm(t.deleteCliEndpointConfirm)) return;
    setDeletingAgentId(agent.id);
    setTokenError('');
    try {
      await api(`/api/agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
      if (selectedAgentId === agent.id) {
        localStorage.removeItem('codexBridge.selectedAgentId');
        onSelectAgent('');
      }
      if (expandedAgentId === agent.id) setExpandedAgentId('');
      setRepairTokens((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
      setRepairBaselines((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
      setRepairRequestedProfiles((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
      setRepairErrorByAgent((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
      await onAgentsChanged();
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : t.failedDeleteAgent);
    } finally {
      setDeletingAgentId('');
    }
  };
  const generateRepairToken = async (agent: Agent) => {
    const baseline = captureRepairBaseline(agent);
    setRepairingAgentId(agent.id);
    setRepairErrorByAgent((prev) => ({ ...prev, [agent.id]: '' }));
    setCopyErrorByScope((prev) => ({ ...prev, [`legacy-repair-${agent.id}`]: '' }));
    try {
      const mode = orchestrationApprovalMode(agent);
      const currentProfile: PermissionProfileId = mode === 'auto-execute' || mode === 'strict-workspace' ? mode : 'review-required';
      const data = await api<BridgeTokenResponse>(`/api/agents/${encodeURIComponent(agent.id)}/repair-token`, {
        method: 'POST',
        body: JSON.stringify({ permissionProfile: currentProfile }),
      });
      setRepairBaselines((prev) => ({ ...prev, [agent.id]: baseline }));
      setRepairRequestedProfiles((prev) => ({ ...prev, [agent.id]: currentProfile }));
      setRepairTokens((prev) => ({ ...prev, [agent.id]: data }));
    } catch (err) {
      setRepairTokens((prev) => {
        const next = { ...prev };
        delete next[agent.id];
        return next;
      });
      setRepairErrorByAgent((prev) => ({
        ...prev,
        [agent.id]: err instanceof Error ? err.message : t.failedCreateRepairToken,
      }));
    } finally {
      setRepairingAgentId('');
    }
  };
  const permissionOptions: Array<{ id: PermissionProfileId; title: string; description: string }> = [
    { id: 'review-required', title: t.reviewRequired, description: t.reviewRequiredDescription },
    { id: 'auto-execute', title: t.autoExecute, description: t.autoExecuteDescription },
  ];
  useEffect(() => {
    if (initialFocus !== 'cli') return;
    const id = window.setTimeout(() => setModelLibraryOpen(true), 0);
    return () => window.clearTimeout(id);
  }, [initialFocus]);

  return (
    <div className="phone-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={t.settings} onKeyDown={(event) => { if (event.key === 'Escape' && !modelLibraryOpen && event.target instanceof Element && event.target.closest('[role="dialog"]') === event.currentTarget) { event.stopPropagation(); close(); } }} className="phone-modal bg-card w-full max-w-xl rounded-xl border border-border shadow-lg flex flex-col overflow-hidden animate-in zoom-in-95">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between bg-muted/30">
          <h2 className="font-medium">{t.settings}</h2>
          <Button variant="ghost" size="icon" className="h-7 w-7 rounded-md" aria-label={t.cancel} onClick={close}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="phone-modal-body min-h-0 min-w-0 p-4 space-y-6 overflow-y-auto max-h-[78vh] elegant-scrollbar">
          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{t.account}</h3>
            <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-muted/20">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-full bg-primary/10 flex items-center justify-center text-primary font-medium">
                  {initials(user.username)}
                </div>
                <div>
                  <div className="text-sm font-medium">{user.username}</div>
                  <div className="text-xs text-muted-foreground">{t.localAdministrator}</div>
                </div>
              </div>
              <Button variant="ghost" size="sm" className="h-8 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={onLogout}>
                <LogOut className="h-4 w-4 mr-1.5" />
                {t.logout}
              </Button>
            </div>
          </div>

          <AutomationSettings key={user.id} userId={user.id} userFeatures={user.features} language={language} agents={agents} />

          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{t.appearance}</h3>
            <div className="space-y-2">
              <div className="flex items-center justify-between py-2">
                <span className="text-sm">{t.theme}</span>
                <div className="flex items-center gap-1 bg-muted p-1 rounded-lg border border-border/50">
                  <button
                    className={cn("px-2.5 py-1 text-xs rounded-md font-medium transition-colors", !isDarkMode ? "bg-background shadow-sm border border-border/50" : "text-muted-foreground hover:text-foreground")}
                    onClick={() => setIsDarkMode(false)}
                  >
                    {t.light}
                  </button>
                  <button
                    className={cn("px-2.5 py-1 text-xs rounded-md font-medium transition-colors", isDarkMode ? "bg-background shadow-sm border border-border/50" : "text-muted-foreground hover:text-foreground")}
                    onClick={() => setIsDarkMode(true)}
                  >
                    {t.dark}
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between py-2">
                <span className="text-sm">{t.language}</span>
                <div className="flex items-center gap-1 bg-muted p-1 rounded-lg border border-border/50">
                  <button
                    className={cn("px-2.5 py-1 text-xs rounded-md font-medium transition-colors", language === 'en' ? "bg-background shadow-sm border border-border/50" : "text-muted-foreground hover:text-foreground")}
                    onClick={() => setLanguage('en')}
                  >
                    {t.english}
                  </button>
                  <button
                    className={cn("px-2.5 py-1 text-xs rounded-md font-medium transition-colors", language === 'zh' ? "bg-background shadow-sm border border-border/50" : "text-muted-foreground hover:text-foreground")}
                    onClick={() => setLanguage('zh')}
                  >
                    {t.chinese}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="min-w-0 space-y-3">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{t.agentsRuntime}</h3>

            <MachineConnectPanel
              user={user}
              agents={agents}
              onAgentsChanged={onAgentsChanged}
              onSelectAndExpandAgent={selectAndExpandAgent}
              language={language}
              t={t}
            />

            <div className="min-w-0 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  {t.connectedMachines}
                </span>
                <span className="text-[11px] tabular-nums text-muted-foreground">{agents.length}</span>
              </div>
              {tokenError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{tokenError}</span>
                </div>
              )}
              {agents.length ? agents.map((agent) => {
                const expanded = expandedAgentId === agent.id;
                const connectionMode = classifyAgentConnectionMode(agent);
                const connectionModeLabel = formatConnectionModeLabel(connectionMode, t);
                const repairInfo = repairTokens[agent.id];
                const repairRequestedProfile = repairRequestedProfiles[agent.id] || 'review-required';
                const parsedRepair = repairInfo
                  ? parseBridgeTokenResponse(repairInfo, {
                      requestedMode: connectionMode.kind === 'machine' ? 'machine' : 'legacy',
                      requestedProfile: repairRequestedProfile,
                    })
                  : null;
                const isMachineRepair = Boolean(
                  repairInfo && (connectionMode.kind === 'machine' || parsedRepair?.kind === 'machine'),
                );
                const repairBaseline = repairBaselines[agent.id] || captureRepairBaseline(agent);
                const selectedRepairCommand =
                  repairProfileCommand(repairInfo, repairInfo?.permissionProfile || 'review-required') ||
                  repairInfo?.setupCommand ||
                  (repairInfo?.installCommand && repairInfo?.connectCommand
                    ? `${repairInfo.installCommand} && ${repairInfo.connectCommand}`
                    : '') ||
                  '';
                const alternateRepairCommands = repairInfo
                  ? permissionOptions
                      .filter((option) => option.id !== repairInfo.permissionProfile)
                      .map((option) => ({ id: option.id, title: option.title, command: repairProfileCommand(repairInfo, option.id) }))
                      .filter((option) => option.command)
                  : [];
                const discoverySummary = formatRuntimeDiscoverySummary(inspectRuntimeDiscovery(agent, language), t);
                return (
                  <div
                    key={agent.id}
                    ref={(node) => {
                      agentCardRefs.current[agent.id] = node;
                    }}
                    data-testid={`agent-card-${agent.id}`}
                    className={cn(
                      "min-w-0 rounded-lg border bg-muted/20 transition-colors",
                      selectedAgentId === agent.id ? "border-primary/40 bg-primary/5" : "border-border"
                    )}
                  >
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={`agent-details-${agent.id}`}
                      onClick={() => {
                        onSelectAgent(agent.id);
                        setExpandedAgentId(expanded ? '' : agent.id);
                      }}
                      className="w-full flex cursor-pointer items-center justify-between gap-2 p-2.5 text-left"
                    >
                      <span className="flex flex-col min-w-0 flex-1 text-left">
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="min-w-0 text-sm font-medium truncate">{agent.name}</span>
                          <span
                            data-testid={`agent-connection-mode-${agent.id}`}
                            data-connection-mode={connectionMode.kind}
                            className={cn(
                              "inline-flex max-w-full items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-tight [overflow-wrap:anywhere]",
                              connectionMode.kind === 'machine'
                                ? "border-primary/25 bg-primary/10 text-primary"
                                : connectionMode.kind === 'unknown'
                                  ? "border-amber-500/30 bg-amber-500/10 font-mono text-amber-700 dark:text-amber-300"
                                  : "border-border bg-background/60 text-muted-foreground"
                            )}
                          >
                            {connectionModeLabel}
                          </span>
                        </span>
                        <span className="text-xs text-muted-foreground font-mono mt-0.5 truncate">{agent.hostname || agent.machineId}</span>
                        <span className="mt-1 text-[10px] text-muted-foreground truncate">
                          {t.browserApproval}: {orchestrationApprovalMode(agent) === 'auto-execute' ? t.autoExecute : orchestrationApprovalMode(agent) === 'strict-workspace' ? t.strictWorkspace : orchestrationCapabilityProblems(agent, t).length ? t.notAvailable : t.available}
                        </span>
                        <span
                          data-testid={`agent-discovery-summary-${agent.id}`}
                          className="mt-0.5 text-[11px] text-muted-foreground [overflow-wrap:anywhere]"
                        >
                          {discoverySummary}
                        </span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {selectedAgentId === agent.id && <Check className="h-3.5 w-3.5 text-primary" />}
                        <div className={cn(
                          "px-2 py-0.5 rounded-full text-[10px] font-medium border uppercase tracking-wide",
                          agent.online
                            ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:text-emerald-400"
                            : "bg-muted text-muted-foreground border-border"
                        )}>
                          {agent.online ? t.online : t.offline}
                        </div>
                        <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", expanded && "rotate-180")} />
                      </div>
                    </button>
                    {expanded && (
                      <div id={`agent-details-${agent.id}`} className="min-w-0 max-w-full space-y-3 border-t border-border px-2.5 py-3">
                        <div className="grid min-w-0 grid-cols-1 gap-1.5 text-xs text-muted-foreground">
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <span className="shrink-0">{t.connectionType}</span>
                            <span
                              className={cn(
                                "min-w-0 truncate",
                                connectionMode.kind === 'unknown'
                                  ? "font-mono text-amber-700 dark:text-amber-300"
                                  : "font-medium text-foreground"
                              )}
                            >
                              {connectionModeLabel}
                            </span>
                          </div>
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <span className="shrink-0">{t.machineId}</span>
                            <span className="min-w-0 truncate font-mono" title={agent.machineId || undefined}>{agent.machineId}</span>
                          </div>
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <span className="shrink-0">{t.runner}</span>
                            <span className="min-w-0 truncate font-mono">{agent.capabilities?.runner || t.notAvailable}</span>
                          </div>
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <span className="shrink-0">{t.workingDirectory}</span>
                            <span className="min-w-0 truncate font-mono" title={agent.workingDirs?.[0] || undefined}>{agent.workingDirs?.[0] || t.noWorkingDirs}</span>
                          </div>
                        </div>
                        <RuntimeDiscoveryCard agent={agent} language={language} t={t} />
                        {!agent.capabilities && agent.online && (
                          <div className="flex items-start gap-2 rounded-md border border-amber-500/20 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-700 dark:text-amber-300">
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{t.noCapabilitiesReported}</span>
                          </div>
                        )}
                        {agent.capabilities && <CapabilityMatrix agent={agent} t={t} />}
                        <RuntimeAssetsSection agent={agent} language={language} />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-8 gap-1.5"
                              onClick={() => generateRepairToken(agent)}
                              disabled={repairingAgentId === agent.id}
                            >
                              {repairingAgentId === agent.id ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5" />}
                              {repairingAgentId === agent.id ? t.generating : t.generateRepairCommand}
                            </Button>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            type="button"
                            className="h-8 w-8 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                            onClick={() => deleteAgent(agent)}
                            disabled={deletingAgentId === agent.id}
                            aria-label={t.deleteCliEndpoint}
                            title={t.deleteCliEndpoint}
                          >
                            {deletingAgentId === agent.id ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          </Button>
                        </div>
                        {repairErrorByAgent[agent.id] && (
                          <div
                            role="alert"
                            data-testid={`machine-repair-error-${agent.id}`}
                            className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                          >
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span className="min-w-0 [overflow-wrap:anywhere]">{repairErrorByAgent[agent.id]}</span>
                          </div>
                        )}
                        {repairInfo && isMachineRepair && (
                          <MachineRepairFeedback
                            agent={agent}
                            agents={agents}
                            repairInfo={repairInfo}
                            baseline={repairBaseline}
                            requestedProfile={repairRequestedProfile}
                            onAgentsChanged={onAgentsChanged}
                            onRegenerate={() => void generateRepairToken(agent)}
                            regenerating={repairingAgentId === agent.id}
                            language={language}
                            t={t}
                          />
                        )}
                        {repairInfo && !isMachineRepair && (
                          <div
                            data-testid={`legacy-repair-panel-${agent.id}`}
                            className="min-w-0 max-w-full space-y-2.5 rounded-lg border border-border bg-background/60 p-3"
                          >
                            {parsedRepair?.kind === 'malformed' ? (
                              <div
                                role="alert"
                                data-testid={`machine-repair-malformed-${agent.id}`}
                                className="min-w-0 space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
                              >
                                <div className="flex min-w-0 items-start gap-2">
                                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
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
                                  disabled={repairingAgentId === agent.id}
                                  onClick={() => generateRepairToken(agent)}
                                  className="h-7 gap-1.5 px-2.5 text-xs"
                                >
                                  <RefreshCw className={cn("h-3 w-3", repairingAgentId === agent.id && "animate-spin")} />
                                  {t.machineRepairRegenerate}
                                </Button>
                              </div>
                            ) : (
                              <>
                                <LegacyRepairStatus
                                  agent={agent}
                                  agents={agents}
                                  repairInfo={repairInfo}
                                  baseline={repairBaseline}
                                  requestedProfile={repairRequestedProfile}
                                  onAgentsChanged={onAgentsChanged}
                                  onRegenerate={() => void generateRepairToken(agent)}
                                  regenerating={repairingAgentId === agent.id}
                                  language={language}
                                  t={t}
                                />
                                <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{t.repairCommandHint}</p>
                                <div className="min-w-0 space-y-2">
                                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t.normalUserCommands}</div>
                                  <CommandBlock
                                    label={`${t.repairConnectionCommand} · ${t.selectedProfileCommand}`}
                                    value={selectedRepairCommand}
                                    copied={copiedCommand === `repair-${agent.id}`}
                                    onCopy={() => copyCommand(selectedRepairCommand, `repair-${agent.id}`, `legacy-repair-${agent.id}`).catch(() => undefined)}
                                    t={t}
                                  />
                                  {alternateRepairCommands.map((alternate) => (
                                    <CommandBlock
                                      key={alternate.id}
                                      label={`${t.repairConnectionCommand} · ${alternate.title}`}
                                      value={alternate.command}
                                      copied={copiedCommand === `repair-${agent.id}-${alternate.id}`}
                                      onCopy={() => copyCommand(alternate.command, `repair-${agent.id}-${alternate.id}`, `legacy-repair-${agent.id}`).catch(() => undefined)}
                                      t={t}
                                    />
                                  ))}
                                </div>
                                {copyErrorByScope[`legacy-repair-${agent.id}`] && (
                                  <div
                                    role="alert"
                                    data-testid={`legacy-repair-copy-error-${agent.id}`}
                                    className="min-w-0 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
                                  >
                                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                    <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">
                                      {copyErrorByScope[`legacy-repair-${agent.id}`]}
                                    </span>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              }) : (
                <div className="text-sm text-muted-foreground p-2.5 rounded-lg border border-border bg-muted/20">{t.noAgentsEnrolled}</div>
              )}
            </div>

            <div className="rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{t.modelLibrary}</div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t.modelLibraryHint}</p>
                </div>
                <Button size="sm" variant="secondary" className="h-8 shrink-0 gap-1.5" onClick={() => setModelLibraryOpen(true)}>
                  <Library className="h-3.5 w-3.5" />
                  {t.modelLibrary}
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-border flex justify-end gap-2 bg-muted/30">
          <Button variant="ghost" size="sm" onClick={close}>{t.cancel}</Button>
          <Button size="sm" onClick={close}>{t.savePreferences}</Button>
        </div>
      </div>
		{modelLibraryOpen && <CLIConfigSwitcher agents={agents} preferredAgentId={selectedAgentId} t={t} onPresetsChanged={onPresetsChanged} close={() => setModelLibraryOpen(false)} />}
    </div>
  );
}

export function RenameSessionModal({
  title,
  error,
  saving,
  onChange,
  onClose,
  onSave,
  t,
}: {
  title: string;
  error: string;
  saving: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
  t: UIText;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  useDialogFocus(dialogRef);

  useEffect(() => {
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <div
      className="phone-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t.renameSession}
        className="phone-modal bg-card w-full max-w-sm rounded-xl border border-border shadow-lg flex flex-col overflow-hidden animate-in zoom-in-95"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between bg-muted/30">
          <div className="flex items-center gap-2">
            <div className="h-7 w-7 rounded-md bg-primary/10 text-primary flex items-center justify-center">
              <Edit2 className="h-3.5 w-3.5" />
            </div>
            <h2 className="font-medium">{t.renameSession}</h2>
          </div>
          <Button variant="ghost" size="icon" type="button" className="h-7 w-7 rounded-md" onClick={onClose} disabled={saving} aria-label={t.cancel}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="phone-modal-body min-h-0 overflow-y-auto p-4 space-y-3">
          <label className="space-y-1.5 block">
            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{t.sessionName}</span>
            <Input
              ref={inputRef}
              value={title}
              onChange={(event) => onChange(event.target.value)}
              maxLength={80}
              disabled={saving}
              className="h-10 bg-background border-border"
            />
          </label>

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-border flex justify-end gap-2 bg-muted/30">
          <Button variant="ghost" size="sm" type="button" onClick={onClose} disabled={saving}>{t.cancel}</Button>
          <Button size="sm" type="submit" disabled={saving || !title.trim()}>
            {saving ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : t.save}
          </Button>
        </div>
      </form>
    </div>
  );
}
