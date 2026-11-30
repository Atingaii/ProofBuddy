import React, { useEffect, useState } from 'react';
import { Activity, AlertTriangle, ArrowUpToLine, Check, ChevronDown, Clipboard, Command, GitBranch, RefreshCw, Terminal, User, X, Sparkles, CircleCheckBig, CircleX } from 'lucide-react';
import type { Agent, BridgeCLICapability, OrchestrationEvent, OrchestrationTimelineGroup, OrchestrationTimelineItem, OrchestrationVisibleEvent, VerifierVerdict } from '../lib/types';
import type { UIText } from '../lib/i18n';
import { Button } from './ui';
import { OrchestrationFileList } from './OrchestrationFiles';
import { MessageContent } from './chat/MessageContent';
import { ApprovalCard } from './chat/ApprovalCard';
import {
  cleanOrchestrationDisplayContent,
  cn,
  commandData,
  copyText,
  formatDuration,
  formatTime,
  orchestrationApprovalMode,
  orchestrationCapability,
  orchestrationEventKey,
  orchestrationParticipantLabel,
  orchestrationTurnLabel,
} from '../lib/utils';

export const orchestrationConclusionAnchor = 'orchestration-final-conclusion';

export function RunConclusionCard({ conclusion, status, t }: { conclusion: NonNullable<OrchestrationEvent['runConclusion']>; status?: string; t: UIText }) {
  const outcome = conclusion.outcome || status || t.ready;
  const positive = outcome === 'satisfied' || outcome === 'completed';
  const chinese = t.turnPrefix === '第';
  let outcomeLabel = outcome;
  if (positive) outcomeLabel = t.executionCompleted;
  else if (outcome === 'blocked') outcomeLabel = chinese ? '受阻' : 'Blocked';
  else if (outcome === 'unsatisfied') outcomeLabel = chinese ? '有未完成项' : 'Outstanding items';
  else if (outcome === 'errored' || outcome === 'failed') outcomeLabel = t.historyFailed;
  else if (outcome === 'canceled' || outcome === 'cancelled') outcomeLabel = t.historyCanceled;
  const verification = verificationStatusLabel(conclusion.verificationStatus, t);
  const obligations = [...new Set(conclusion.unmetObligations || [])];
  const commands = [...new Set(conclusion.buildOrAuditCommands || [])];
  const refs = [...new Set(conclusion.evidenceRefs || [])];
  return <section
    id={orchestrationConclusionAnchor}
    data-transcript-anchor-id="run-conclusion"
    tabIndex={-1}
    className={cn('mx-auto mt-5 w-full min-w-0 max-w-4xl scroll-mt-4 rounded-lg border-2 p-3 shadow-sm focus-visible:outline-2 focus-visible:outline-ring sm:p-5', positive ? 'border-emerald-500/50 bg-emerald-500/10' : 'border-destructive/45 bg-destructive/10')}
  >
    <div className="flex items-start gap-3">
      <div className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md sm:size-10', positive ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-destructive/15 text-destructive')}>
        {positive ? <CircleCheckBig className="size-5" aria-hidden="true" /> : <CircleX className="size-5" aria-hidden="true" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-bold">{t.runConclusion}</h2>
          <span className="max-w-full rounded-full border border-current/20 px-2 py-0.5 text-[11px] font-semibold [overflow-wrap:anywhere]">
            {outcomeLabel}
          </span>
          {verification && (
            <span className="rounded-full border border-current/20 px-2 py-0.5 text-[11px] text-muted-foreground">
              {chinese ? `独立验证：${verification}` : `Independent verification: ${verification}`}
            </span>
          )}
        </div>
        <div className="mt-2 [overflow-wrap:anywhere]"><MessageContent content={cleanOrchestrationDisplayContent(conclusion.summary) || t.noVisibleAnswer} t={t} /></div>
        {obligations.length > 0 && (
          <div className="mt-3 border-t border-current/15 pt-3 text-xs">
            <h3 className="mb-1 font-semibold">{positive ? t.verificationRecords : t.unmetObligations}</h3>
            <ul className="list-disc space-y-1 pl-4 [overflow-wrap:anywhere]">{obligations.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        )}
        {(commands.length > 0 || refs.length > 0) && (
          <details className="group/evidence mt-3 min-w-0 rounded-md border border-current/15 bg-background/40">
            <summary className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-xs font-medium marker:content-none hover:bg-muted/35">
              <span className="min-w-0 flex-1">{chinese ? '验证依据' : 'Verification evidence'}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{commands.length + refs.length}</span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/evidence:rotate-180" aria-hidden="true" />
            </summary>
            <div className="min-w-0 space-y-2 border-t border-current/15 p-2">
              {commands.map((command) => (
                <CommandEvidenceBlock key={command} value={command} label={chinese ? '命令' : 'Command'} copyLabel={chinese ? '复制命令' : 'Copy command'} t={t} />
              ))}
              {refs.length > 0 && (
                <div className="min-w-0 px-1 py-1 text-xs">
                  <h3 className="mb-1 font-medium">{chinese ? '相关文件' : 'Referenced files'}</h3>
                  <ul className="space-y-1 text-muted-foreground [overflow-wrap:anywhere]">
                    {refs.map((ref) => <li key={ref}><code>{ref}</code></li>)}
                  </ul>
                </div>
              )}
            </div>
          </details>
        )}
      </div>
    </div>
  </section>;
}

function verificationStatusLabel(status: string | undefined, t: UIText) {
  if (!status) return '';
  const chinese = t.turnPrefix === '第';
  switch (status.toLowerCase()) {
    case 'pass': return chinese ? '通过' : 'Passed';
    case 'continue': return chinese ? '待核实' : 'Needs follow-up';
    case 'fail':
    case 'failed':
    case 'error': return chinese ? '未通过' : 'Failed';
    default: return chinese ? '未确认' : 'Unconfirmed';
  }
}

export function CapabilityMatrix({ agent, t, showAntigravity = false }: { agent: Agent | null; t: UIText; showAntigravity?: boolean }) {
  const antigravityCap = orchestrationCapability(agent, 'antigravity');
  const rows: Array<{ cli: 'claude' | 'codex' | 'antigravity'; label: string; cap?: BridgeCLICapability }> = [
    { cli: 'claude', label: 'Claude', cap: orchestrationCapability(agent, 'claude') },
    { cli: 'codex', label: 'Codex', cap: orchestrationCapability(agent, 'codex') },
    ...(showAntigravity || antigravityCap
      ? [{ cli: 'antigravity' as const, label: t.antigravityRuntime || 'Antigravity', cap: antigravityCap }]
      : []),
  ];
  const approvalMode = orchestrationApprovalMode(agent);
  const auto = approvalMode === 'auto-execute' || approvalMode === 'strict-workspace';
  const modeLabel = approvalMode === 'strict-workspace' ? t.strictWorkspace : auto ? t.autoExecute : t.reviewRequired;
  return (
    <div className="rounded-md border border-border bg-muted/20 p-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{t.capabilityMatrix}</span>
        <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {modeLabel}
        </span>
      </div>
      <div className="space-y-1.5">
        {rows.map((row) => {
          const ok = row.cli === 'antigravity'
            ? Boolean(row.cap?.available && row.cap.browserApproval && row.cap.approvalMode === 'review-required')
            : Boolean(row.cap?.available && (auto || row.cap.browserApproval));
          const statusBadge = row.cli === 'antigravity'
            ? (ok ? t.browserApproval : t.notAvailable)
            : (ok ? (auto ? modeLabel : t.browserApproval) : t.notAvailable);
          return (
            <div key={row.cli} className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-2 text-xs">
              <span className="font-medium">{row.label}</span>
              <span className="truncate text-muted-foreground">{row.cap?.execution || t.notAvailable}</span>
              <span className={cn(
                "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]",
                ok ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-destructive/20 bg-destructive/10 text-destructive"
              )}>
                {ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
                {statusBadge}
              </span>
            </div>
          );
        })}

      </div>
    </div>
  );
}

export function OrchestrationEventItem({ item, t, inTurn = false }: {
  item: OrchestrationVisibleEvent & Pick<OrchestrationEvent, 'turnStartData' | 'data'>;
  t: UIText;
  inTurn?: boolean;
}) {
  const isUser = item.kind === 'user.message';
  const isRun = item.kind.startsWith('run.');
  const verdictItem = item.type === 'message' && item.kind === 'verifier.verdict' ? item : null;
  const isReply = inTurn && item.type === 'message' && item.kind === 'turn.delta';
  const avatar = orchestrationAvatar(item, t);
  const roleLabel = orchestrationRoleLabel(item.role, item.taskName, t);
  const participant = orchestrationParticipantLabel(item.cli, item.workerSlot);
  const verdictLabel = t.turnPrefix === '第' ? '独立验证' : 'Independent verification';
  const title = verdictItem ? verdictLabel : isUser ? t.user : isRun ? t.run : participant || roleLabel;
  const detailLabel = isUser || isRun || verdictItem ? '' : item.type === 'command' ? t.commands : participant ? roleLabel : '';
  const rawContent = item.content || item.error || '';
  const status = isUser ? '' : verdictItem ? verificationStatusLabel(verdictItem.verifierVerdict?.status || item.status, t) : item.status;
  const roleTone = orchestrationRoleTone(item.role, item.taskName);
	const model = item.turnStartData?.model || (typeof item.data?.model === 'string' ? item.data.model : '');
	const effort = item.turnStartData?.reasoningEffort || (typeof item.data?.reasoningEffort === 'string' ? item.data.reasoningEffort : '');
	const preset = item.turnStartData?.presetName || (typeof item.data?.presetName === 'string' ? item.data.presetName : '');

  return (
    <div
      data-worker-slot={item.workerSlot || undefined}
      data-cli={item.cli || undefined}
      className={cn(
      'group mx-auto flex w-full min-w-0 max-w-4xl gap-3 px-3 sm:gap-4',
      isReply ? 'py-2 sm:pl-12' : cn('rounded-lg border py-3', roleTone.card),
    )}>
      {!isReply && <div className="shrink-0 mt-1">
        <div className={cn(
          "h-6 w-6 rounded-md flex items-center justify-center shadow-sm border",
          avatar.className
        )}>
          {avatar.icon}
        </div>
      </div>}
      <div className="min-w-0 flex-1">
        {!isReply && <div className="mb-1 flex min-h-6 min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          <span className={cn('max-w-full rounded-md px-1.5 py-0.5 text-xs font-semibold', roleTone.badge)}>{title}</span>
          {detailLabel && <span className="max-w-full text-[10px] text-muted-foreground">{detailLabel}</span>}
          {item.turnInfo && <span className="text-[10px] font-medium text-muted-foreground">{orchestrationTurnLabel(item.turnInfo, t)}</span>}
          {model && !verdictItem && (
            <span className="max-w-full truncate font-mono text-[10px] text-muted-foreground sm:max-w-[18rem]" title={[preset, model, effort].filter(Boolean).join(' · ')}>
              {[preset, model, effort].filter(Boolean).join(' · ')}
            </span>
          )}
          {item.createdAt && <span className="text-[10px] text-muted-foreground">{formatTime(item.createdAt)}</span>}
          {status && <span className="ml-auto max-w-full rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">{status}</span>}
        </div>}
        {item.type === 'command' ? (
          <CommandEvent event={item.command} t={t} />
        ) : verdictItem ? (
          <VerifierVerdictBody item={verdictItem} t={t} />
        ) : rawContent ? (
          <MessageContent content={rawContent} t={t} />
        ) : item.type === 'message' && item.commands.length > 0 ? (
          <p className="text-sm text-muted-foreground">{t.noVisibleAnswer}</p>
        ) : null}
        {item.type === 'message' && item.files?.length ? (
          <OrchestrationFileList files={item.files} label={t.attachedFiles} />
        ) : null}
        {item.type === 'message' && item.commands.length > 0 && (
          <details className="mt-2 rounded-md border border-border bg-muted/10">
            <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[11px] text-muted-foreground hover:text-foreground">
              <Command className="h-3.5 w-3.5" />
              <span>{t.commandDetails}</span>
              <span className="rounded border border-border px-1.5 py-0.5 text-[10px]">{item.commands.length}</span>
            </summary>
            <div className="space-y-2 border-t border-border p-2">
              {item.commands.map((command, index) => (
                <CommandEvent key={orchestrationEventKey(command, index)} event={command} t={t} />
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

function VerifierVerdictBody({ item, t }: { item: Extract<OrchestrationVisibleEvent, { type: 'message' }>; t: UIText }) {
  const chinese = t.turnPrefix === '第';
  const verdict = item.verifierVerdict;
  const agents = item.verifierAgents || [];
  const legacyContent = item.content || item.error || '';
  const legacyPrefix = /^Verifier(?: \(([^\r\n)]*)\))?:[ \t]*/.exec(legacyContent);
  const legacyMetadata = agents.length === 0 ? legacyPrefix?.[1] : '';
  const checkers = verdict?.checkers || [];
  const evidence = verdict?.evidence || [];
  const reason = verdict?.reason || legacyContent.slice(legacyPrefix?.[0].length || 0);
  const visibleReason = chinese && reason === 'an independent Agent Verifier confirmed completion'
    ? '独立验证已确认完成。'
    : reason;

  return <div className="min-w-0 [overflow-wrap:anywhere]">
    {visibleReason && <MessageContent content={visibleReason} t={t} />}
    {(agents.length > 0 || checkers.length > 0 || evidence.length > 0 || legacyMetadata) && (
      <details className="group/verifier mt-2 rounded-md border border-border/70 bg-background/40">
        <summary className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-medium marker:content-none hover:bg-muted/35">
          {t.verificationRecords}
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/verifier:rotate-180" aria-hidden="true" />
        </summary>
        <div className="min-w-0 space-y-2 border-t border-border/70 px-3 py-2.5 text-xs">
          {legacyMetadata && <p className="font-mono text-muted-foreground">{legacyMetadata}</p>}
          {checkers.length > 0 && <VerifierCheckList checks={checkers} t={t} />}
          {evidence.length > 0 && (
            <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
              {evidence.map((entry, index) => <li key={index}>{entry}</li>)}
            </ul>
          )}
          {agents.map((agent, index) => {
            const participant = orchestrationParticipantLabel(agent.cli, agent.slot);
            const label = [agent.agent, participant, agent.model].filter(Boolean).join(' · ') || (chinese ? '验证者' : 'Verifier');
            const agentReason = agent.reason || agent.error;
            return <div key={index} className="space-y-1.5 rounded-md border border-border/70 p-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">{label}</span>
                {agent.status && <span className="text-muted-foreground">{verificationStatusLabel(agent.status, t)}</span>}
              </div>
              {agentReason && agentReason !== reason && <p className="text-muted-foreground">{agentReason}</p>}
              {agent.checks?.length ? <VerifierCheckList checks={agent.checks} t={t} /> : null}
            </div>;
          })}
        </div>
      </details>
    )}
  </div>;
}

function VerifierCheckList({ checks, t }: { checks: NonNullable<VerifierVerdict['checkers']>; t: UIText }) {
  return <ul className="list-disc space-y-1.5 pl-4">
    {checks.map((check, index) => {
      const title = [check.name, verificationStatusLabel(check.status, t)].filter(Boolean).join(' · ');
      return <li key={index}>
        {title && <p className="font-medium">{title}</p>}
        {check.reason && <p className="text-muted-foreground">{check.reason}</p>}
        {check.target && <p><code>{check.target}</code></p>}
        {check.evidence && <p className="text-muted-foreground">{check.evidence}</p>}
      </li>;
    })}
  </ul>;
}

export function reconcileCollapsedTimelineGroups(current: Record<string, boolean>, groups: OrchestrationTimelineGroup[]) {
  const next: Record<string, boolean> = {};
  for (const group of groups) if (current[group.key]) next[group.key] = true;
  return next;
}

function isTimelineActivity(item: OrchestrationTimelineItem) {
  return item.type === 'event' && (item.event.type === 'command' || item.event.internalActivity === true);
}

export function OrchestrationTimelineGroupItem({
  group,
  collapsed,
  onToggle,
  onJumpToFirstMessage,
  onApprovalDecision,
  t,
}: {
  group: OrchestrationTimelineGroup;
  collapsed: boolean;
  onToggle: () => void;
  onJumpToFirstMessage: (targetID: string) => void;
  onApprovalDecision: (requestId: string, decision: 'accept' | 'decline' | 'cancel') => void;
  t: UIText;
}) {
  const [activityOpen, setActivityOpen] = useState(false);
  const activity = group.items.filter(isTimelineActivity);
  const conversation = group.items.filter((item) => !isTimelineActivity(item));
  const hasPendingApproval = conversation.some((item) => item.type === 'approval' && item.approval.status === 'pending');
  const isCollapsed = collapsed && !hasPendingApproval;
  const activityDetails = activity.length > 0 && <details open={activityOpen} onToggle={(event) => setActivityOpen(event.currentTarget.open)} className="group/activity mx-auto w-full min-w-0 max-w-4xl rounded-lg border border-border/65 bg-muted/15">
    <summary className="flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted-foreground marker:content-none hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring">
      <Activity className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{t.orchestrationActivity}</span>
      {group.commandCount > 0 && <span className="tabular-nums">· {group.commandCount} {t.commands}</span>}
      <ChevronDown className="ml-auto size-3.5 shrink-0 transition-transform group-open/activity:rotate-180" aria-hidden="true" />
    </summary>
    {activityOpen && <div className="min-w-0 space-y-2 border-t border-border/60 p-2">
      {groupedOrchestrationTimelineItems(activity).map((block) => block.type === 'command-batch'
        ? <CommandEventBatch key={block.key} items={block.items} t={t} />
        : block.item.type === 'event' && <OrchestrationEventItem key={block.item.key} item={block.item.event} t={t} />)}
    </div>}
  </details>;
  if (group.type === 'standalone') {
    return (
      <>
        {conversation.map((item) => (
          <div key={item.key} data-transcript-anchor-id={item.key}>
            {item.type === 'event'
              ? <OrchestrationEventItem item={item.event} t={t} />
              : <ApprovalCard item={item.approval} t={t} onDecision={onApprovalDecision} />}
          </div>
        ))}
        {activityDetails}
      </>
    );
  }

  const avatar = orchestrationAvatar({ kind: 'turn.delta', cli: group.cli, role: group.role, workerSlot: group.workerSlot }, t);
  const turnLabel = orchestrationTurnLabel(group.turnInfo || {}, t) || group.turnId || t.thread;
  const roleLabel = orchestrationRoleLabel(group.role, group.taskName, t);
  const participant = orchestrationParticipantLabel(group.cli, group.workerSlot);
  const roleTone = orchestrationRoleTone(group.role, group.taskName);
  const roundTone = orchestrationRoundTone(group.turnInfo?.ordinal);
  const countLabel = orchestrationTimelineGroupCountLabel(group, t);
  const stateLabel = group.incomplete ? t.turnMissingEnd : group.active ? t.running : group.hasError ? t.error : group.complete ? t.ready : t.status;
  const durationLabel = formatDuration(group.durationMs);
  const firstMessage = conversation.find((item) => item.type === 'event' && item.event.type === 'message');

  return (
    <div className="space-y-2" data-worker-slot={group.workerSlot || undefined} data-cli={group.cli || undefined}>
      <div
        data-transcript-anchor-id={`group:${group.key}`}
        className="mx-auto flex w-full max-w-4xl items-center rounded-lg hover:bg-muted/35 focus-within:ring-1 focus-within:ring-ring"
      >
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left focus-visible:outline-none"
          aria-expanded={!isCollapsed}
          disabled={hasPendingApproval}
          title={isCollapsed ? t.expandTurn : t.collapseTurn}
        >
          <div className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-md border shadow-sm",
            group.incomplete || group.hasError ? "border-destructive/25 bg-destructive/10 text-destructive" : avatar.className,
          )}>
            {group.incomplete || group.hasError ? <AlertTriangle className="h-3.5 w-3.5" /> : avatar.icon}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className={cn('shrink-0 rounded-md px-2 py-0.5 text-xs font-bold', roundTone.badge)}>{turnLabel}</span>
              <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-xs font-semibold', roleTone.badge)}>{participant || roleLabel}</span>
              {participant && <span className="text-[10px] text-muted-foreground">{roleLabel}</span>}
              {group.createdAt && <span className="hidden text-[10px] text-muted-foreground sm:inline">{formatTime(group.createdAt)}</span>}
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[10px] text-muted-foreground">
              <span className="truncate">{countLabel}</span>
              {durationLabel && <span className="shrink-0 tabular-nums">{t.duration} {durationLabel}{group.durationLive ? '...' : ''}</span>}
              {(group.incomplete || group.hasError || group.active) && (
                <span className={cn(
                  "shrink-0 rounded border px-1.5 py-0.5",
                  group.incomplete || group.hasError ? "border-destructive/25 text-destructive" : "border-border text-muted-foreground",
                )}>
                  {stateLabel}
                </span>
              )}
            </div>
          </div>
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", isCollapsed && "-rotate-90")} />
        </button>
        {firstMessage && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="mr-1 h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => onJumpToFirstMessage(orchestrationTimelineItemAnchorID(firstMessage.key))}
            aria-label={t.jumpToFirstTurnMessage}
            title={t.jumpToFirstTurnMessage}
          >
            <ArrowUpToLine className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      {!isCollapsed && (
        <div className="space-y-3">
          {conversation.map((item) => (
              <div key={item.key} id={orchestrationTimelineItemAnchorID(item.key)} data-transcript-anchor-id={item.key} className="scroll-mt-4">
                {item.type === 'event'
                  ? <OrchestrationEventItem item={item.event} t={t} inTurn />
                  : <ApprovalCard item={item.approval} t={t} onDecision={onApprovalDecision} />}
              </div>
          ))}
          {activityDetails}
          {group.incomplete && (
            <div className="mx-auto flex w-full max-w-4xl items-start gap-2 rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t.turnMissingEndDescription}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function orchestrationTimelineItemAnchorID(key: string) {
  return `orchestration-timeline-item-${encodeURIComponent(key)}`;
}

type CommandTimelineItem = Extract<OrchestrationTimelineItem, { type: 'event' }> & {
  event: Extract<OrchestrationVisibleEvent, { type: 'command' }>;
};

type TimelineRenderBlock =
  | { type: 'item'; item: OrchestrationTimelineItem }
  | { type: 'command-batch'; key: string; items: CommandTimelineItem[] };

export function groupedOrchestrationTimelineItems(items: OrchestrationTimelineItem[]): TimelineRenderBlock[] {
  const blocks: TimelineRenderBlock[] = [];
  let pendingCommands: CommandTimelineItem[] = [];
  const flushCommands = () => {
    if (pendingCommands.length === 0) return;
    if (pendingCommands.length === 1) {
      blocks.push({ type: 'item', item: pendingCommands[0] });
    } else {
      blocks.push({
        type: 'command-batch',
        key: `command-batch:${pendingCommands[0].key}:${pendingCommands[pendingCommands.length - 1].key}`,
        items: pendingCommands,
      });
    }
    pendingCommands = [];
  };
  items.forEach((item) => {
    if (isCommandTimelineItem(item)) {
      pendingCommands.push(item);
      return;
    }
    flushCommands();
    blocks.push({ type: 'item', item });
  });
  flushCommands();
  return blocks;
}

function isCommandTimelineItem(item: OrchestrationTimelineItem): item is CommandTimelineItem {
  return item.type === 'event' && item.event.type === 'command';
}

function CommandEventBatch({ items, t }: { items: CommandTimelineItem[]; t: UIText }) {
  const commands = items.map((item) => item.event.command);
  const hasActive = commands.some(commandEventIsActive);
  const hasError = commands.some(commandEventHasError);
  const chinese = t.turnPrefix === '第';
  return (
    <details className="group/commands mx-auto w-full min-w-0 max-w-4xl rounded-lg border border-border/70 bg-card/50">
      <summary className="flex min-w-0 cursor-pointer items-center gap-2 rounded-lg bg-muted/20 px-3 py-2 text-xs marker:content-none hover:bg-muted/35">
        {hasActive ? (
          <RefreshCw className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
        ) : hasError ? (
          <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        ) : (
          <Command className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 font-medium">{t.commands} <span className="tabular-nums text-muted-foreground">{commands.length}</span></span>
        {hasActive && <span className="sr-only">{t.running}</span>}
        {hasError && <span className="sr-only">{chinese ? '有命令报告非零退出码或错误' : 'Some commands returned a nonzero exit code or an error'}</span>}
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/commands:rotate-180" aria-hidden="true" />
      </summary>
      <div className="min-w-0 space-y-2 border-t border-border p-2">
        {items.map((item) => (
          <CommandEvent key={item.key} event={item.event.command} t={t} />
        ))}
      </div>
    </details>
  );
}

function commandEventIsActive(event: OrchestrationEvent) {
  const data = commandData(event);
  const status = String(data.status || event.status || '').toLowerCase();
  return event.kind === 'command.start' || status === 'running' || status === 'in_progress';
}

function commandEventHasError(event: OrchestrationEvent) {
  const data = commandData(event);
  const status = String(data.status || event.status || '').toLowerCase();
  return Boolean(event.error) || status === 'failed' || status === 'error' || (typeof data.exitCode === 'number' && data.exitCode !== 0);
}

function orchestrationTimelineGroupCountLabel(group: OrchestrationTimelineGroup, t: UIText) {
  const parts: string[] = [];
  if (group.messageCount) parts.push(`${group.messageCount} ${t.messages}`);
  if (group.commandCount) parts.push(`${group.commandCount} ${t.commands}`);
  if (group.approvalCount) parts.push(`${group.approvalCount} ${t.approvals}`);
  if (group.statusCount) parts.push(`${group.statusCount} ${t.status}`);
  return parts.length ? parts.join(' · ') : t.noVisibleAnswer;
}

function orchestrationAvatar(event: Pick<OrchestrationEvent, 'kind' | 'cli' | 'role'> & { workerSlot?: string }, t: UIText) {
  const cli = (event.cli || '').toLowerCase();
  const slot = (event.workerSlot || '').trim().toLowerCase();
  const isAntigravity = cli === 'antigravity' || slot === 'antigravity' || slot === 'verifier:antigravity';
  if (event.kind === 'user.message') {
    return {
      label: t.user,
      className: 'bg-secondary border-border text-secondary-foreground',
      icon: <User className="h-3.5 w-3.5" />,
    };
  }
  if (event.kind.startsWith('run.')) {
    return {
      label: t.run,
      className: 'bg-secondary border-border text-muted-foreground',
      icon: <Activity className="h-3.5 w-3.5" />,
    };
  }
  if (event.kind.startsWith('command.')) {
    return {
      label: isAntigravity ? (t.antigravityRuntime || 'Antigravity') : cli === 'claude' ? 'Claude' : cli === 'codex' ? 'Codex' : 'Command',
      className: isAntigravity
        ? 'bg-indigo-500/10 border-indigo-500/25 text-indigo-700 dark:text-indigo-300'
        : cli === 'claude'
          ? 'bg-[#d97757]/10 border-[#d97757]/25 text-[#d97757]'
          : cli === 'codex'
            ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300'
            : 'bg-muted border-border text-muted-foreground',
      icon: isAntigravity ? <AntigravityMark /> : cli === 'claude' ? <ClaudeMark /> : cli === 'codex' ? <OpenAIMark /> : <Command className="h-3.5 w-3.5" />,
    };
  }
  if (isAntigravity) {
    return {
      label: t.antigravityRuntime || 'Antigravity',
      className: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-700 dark:text-indigo-300',
      icon: <AntigravityMark />,
    };
  }
  if (cli === 'ccb') {
    return {
      label: 'CCB',
      className: 'bg-sky-500/10 border-sky-500/20 text-sky-700 dark:text-sky-300',
      icon: <GitBranch className="h-3.5 w-3.5" />,
    };
  }
  if (cli === 'claude') {
    return {
      label: 'Claude',
      className: 'bg-[#d97757]/10 border-[#d97757]/25 text-[#d97757]',
      icon: <ClaudeMark />,
    };
  }
  if (cli === 'codex' || cli === 'gpt' || cli.startsWith('gpt-')) {
    return {
      label: 'Codex',
      className: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300',
      icon: <OpenAIMark />,
    };
  }
  return {
    label: event.cli || t.agent,
    className: 'bg-primary border-primary text-primary-foreground',
    icon: <Terminal className="h-3.5 w-3.5" />,
  };
}

function orchestrationRoleLabel(role: string | undefined, taskName: string | undefined, t: UIText) {
  const chinese = t.turnPrefix === '第';
  switch (taskName) {
    case 'candidate-a': return chinese ? '候选方案 A' : 'Candidate A';
    case 'candidate-b': return chinese ? '候选方案 B' : 'Candidate B';
    case 'integrate': return chinese ? '集成者' : 'Integrator';
    case 'review': return chinese ? '独立审查者' : 'Independent Reviewer';
  }
  switch (role) {
    case 'worker': return chinese ? '候选执行者' : 'Candidate';
    case 'integrator': return chinese ? '集成者' : 'Integrator';
    case 'reviewer': return chinese ? '独立审查者' : 'Independent Reviewer';
    default: return role || t.agent;
  }
}

function orchestrationRoleTone(role?: string, taskName?: string) {
  if (taskName === 'review' || role === 'reviewer') {
    return {
      card: 'border-violet-500/25 bg-violet-500/[0.035]',
      badge: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
    };
  }
  if (taskName === 'integrate' || role === 'integrator') {
    return {
      card: 'border-amber-500/25 bg-amber-500/[0.035]',
      badge: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
    };
  }
  if (taskName?.startsWith('candidate-') || role === 'worker') {
    return {
      card: 'border-sky-500/25 bg-sky-500/[0.035]',
      badge: 'bg-sky-500/10 text-sky-800 dark:text-sky-300',
    };
  }
  return {
    card: 'border-border/70 bg-card/50',
    badge: 'bg-muted/60 text-foreground',
  };
}

function orchestrationRoundTone(round?: number) {
  const tones = [
    { header: 'border-sky-500/30 bg-sky-500/[0.045]', badge: 'bg-sky-500/12 text-sky-800 dark:text-sky-300' },
    { header: 'border-teal-500/30 bg-teal-500/[0.045]', badge: 'bg-teal-500/12 text-teal-800 dark:text-teal-300' },
    { header: 'border-amber-500/30 bg-amber-500/[0.045]', badge: 'bg-amber-500/12 text-amber-800 dark:text-amber-300' },
    { header: 'border-violet-500/30 bg-violet-500/[0.045]', badge: 'bg-violet-500/12 text-violet-800 dark:text-violet-300' },
  ];
  return tones[((round || 1) - 1) % tones.length];
}

function ClaudeMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M11.2 2.5 9.1 9.1 2.5 11.2a.85.85 0 0 0 0 1.6l6.6 2.1 2.1 6.6a.85.85 0 0 0 1.6 0l2.1-6.6 6.6-2.1a.85.85 0 0 0 0-1.6l-6.6-2.1-2.1-6.6a.85.85 0 0 0-1.6 0Z"
      />
      <path
        fill="currentColor"
        opacity=".55"
        d="M5.4 3.6 8 8.1 3.6 5.4a.62.62 0 0 1 .7-1.02l1.1-.78Zm13.2 0 1.1.78a.62.62 0 0 1 .7 1.02L16 8.1l2.6-4.5ZM3.6 18.6 8.1 16l-2.7 4.4a.62.62 0 0 1-1.02-.7l-.78-1.1Zm16.8 0-.78 1.1a.62.62 0 0 1-1.02.7L16 16l4.4 2.6Z"
      />
    </svg>
  );
}

function OpenAIMark() {
  const petals = Array.from({ length: 6 }, (_, index) => index * 60);
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        {petals.map((angle) => (
          <path
            key={angle}
            d="M12 4.1c2 0 3.6 1.6 3.6 3.6 0 1.4-.8 2.6-2 3.2l-3.6 2.1"
            transform={`rotate(${angle} 12 12)`}
          />
        ))}
      </g>
      <circle cx="12" cy="12" r="1.35" fill="currentColor" />
    </svg>
  );
}

function AntigravityMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true" focusable="false">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M5.2 18.4 12 4.6l6.8 13.8"
      />
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        d="M8.1 13.8c2.4-1.3 5.4-1.3 7.8 0"
      />
      <circle cx="12" cy="18.1" r="1.45" fill="currentColor" />
    </svg>
  );
}

export function CommandEvent({ event, t }: { event: OrchestrationEvent; t: UIText }) {
  const [, setClockTick] = useState(0);
  const data = commandData(event);
  const chinese = t.turnPrefix === '第';
  const command = data.command || '';
  const status = String(data.status || event.status || '').toLowerCase();
  const exitCode = typeof data.exitCode === 'number' ? data.exitCode : undefined;
  const isActive = commandEventIsActive(event);
  const hasError = commandEventHasError(event);
  const startedAt = typeof data.startedAt === 'number' ? data.startedAt : event.createdAt;
  const completedAt = typeof data.completedAt === 'number' ? data.completedAt : undefined;
  const durationMs = typeof data.durationMs === 'number'
    ? data.durationMs
    : startedAt && completedAt
      ? Math.max(0, (completedAt - startedAt) * 1000)
      : isActive && startedAt
        ? Math.max(0, Date.now() - startedAt * 1000)
        : undefined;
  const durationLabel = formatDuration(durationMs);
  useEffect(() => {
    if (!isActive || !startedAt) return undefined;
    const timer = window.setInterval(() => setClockTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [isActive, startedAt]);

  let statusLabel = '';
  if (isActive) statusLabel = t.runningFor;
  else if (typeof exitCode === 'number') statusLabel = chinese ? `退出码 ${exitCode}` : `Exit ${exitCode}`;
  else if (['cancelled', 'canceled'].includes(status)) statusLabel = t.historyCanceled;
  else if (hasError) statusLabel = t.historyFailed;
  else if (['completed', 'success', 'succeeded'].includes(status)) statusLabel = t.executionCompleted;

  return (
    <details className="group/command min-w-0 rounded-md border border-border bg-background/70">
      <summary className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md bg-muted/30 px-3 py-2 text-xs marker:content-none hover:bg-muted/50">
        {isActive
          ? <RefreshCw className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
          : <Terminal className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
        <code className="min-w-0 flex-1 truncate text-foreground">{command || data.name || t.commandEvent}</code>
        {statusLabel && (
          <span className={cn('shrink-0 whitespace-nowrap text-[11px] tabular-nums', hasError ? 'text-destructive' : 'text-muted-foreground')}>{statusLabel}</span>
        )}
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/command:rotate-180" aria-hidden="true" />
      </summary>
      <div className="min-w-0 space-y-2 border-t border-border p-2">
        {(startedAt || durationLabel) && (
          <p className="flex flex-wrap gap-x-3 gap-y-1 px-1 text-[11px] tabular-nums text-muted-foreground">
            {startedAt ? <span>{formatTime(startedAt)}</span> : null}
            {durationLabel && <span>{isActive ? t.runningFor : t.duration} {durationLabel}</span>}
          </p>
        )}
        {command && <CommandEvidenceBlock value={command} label={chinese ? '命令' : 'Command'} copyLabel={chinese ? '复制命令' : 'Copy command'} t={t} />}
        {data.output && <CommandEvidenceBlock value={data.output} label={chinese ? '输出' : 'Output'} copyLabel={t.copyOutput} t={t} />}
        {event.error && event.error !== data.output && (
          <p className="px-1 text-xs text-destructive [overflow-wrap:anywhere]">{event.error}</p>
        )}
      </div>
    </details>
  );
}

function CommandEvidenceBlock({ label, copyLabel, value, t }: { label: string; copyLabel: string; value: string; t: UIText }) {
  const [copyResult, setCopyResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!copyResult) return;
    const timer = window.setTimeout(() => setCopyResult(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copyResult]);

  async function copyValue() {
    try {
      setCopyResult(await copyText(value) ? 'copied' : 'failed');
    } catch {
      setCopyResult('failed');
    }
  }

  const copyFeedback = copyResult === 'copied' ? t.copied : copyResult === 'failed' ? t.copyCodeFailed : '';
  return (
    <div className="min-w-0 rounded-md border border-border bg-muted/30">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 border-b border-border px-2 py-0.5 text-xs">
        <span className="font-medium">{label}</span>
        <Button type="button" variant="ghost" size="sm" className="ml-auto h-8 gap-1 px-2 text-xs" onClick={copyValue} aria-label={copyLabel}>
          {copyResult === 'copied' ? <Check className="size-3.5" aria-hidden="true" /> : <Clipboard className="size-3.5" aria-hidden="true" />}
          {copyFeedback || t.copy}
        </Button>
        <span role="status" className="sr-only">{copyFeedback}</span>
      </div>
      <pre className="elegant-scrollbar m-0 max-h-72 min-w-0 max-w-full overflow-auto whitespace-pre-wrap px-2 py-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]" tabIndex={0} aria-label={label}>
        <code>{value}</code>
      </pre>
    </div>
  );
}
