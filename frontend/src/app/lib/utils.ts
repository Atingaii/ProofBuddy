import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { uiText, type UIText } from './i18n';
import type {
  Agent,
  ApprovalItemState,
  ApprovalRequest,
  ApprovalStatus,
  ChatItem,
  CommandData,
  ImageAttachment,
  OrchestrationEvent,
  OrchestrationFile,
  OrchestrationRun,
  OrchestrationTimelineGroup,
  OrchestrationTimelineItem,
  OrchestrationTurnInfo,
  OrchestrationVerifierAgent,
  OrchestrationVisibleEvent,
  PublicOrchestrationRun,
  Session,
  UploadAttachment,
  VerifierVerdict,
  WorkerPair,
} from './types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function newID(prefix: string) {
  if (!window.crypto?.getRandomValues) {
    return `${prefix}_${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  }
  const random = window.crypto.getRandomValues(new Uint32Array(4));
  return `${prefix}_${Array.from(random, (part) => part.toString(16).padStart(8, '0')).join('')}`;
}

// randomUUID requires a secure context; getRandomValues also works on HTTP.
// Native CLI message identities must keep their UUID format on either origin.
export function newUUID(): string {
  if (typeof window.crypto?.randomUUID === 'function') return window.crypto.randomUUID();
  const bytes = window.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (part) => part.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function displaySessionTitle(session: Session | null | undefined, t: UIText = uiText.en) {
  if (!session?.title || session.title === 'New chat') return t.newSession;
  return session.title;
}

export function titleFromPrompt(prompt: string, t: UIText = uiText.en) {
  const compact = prompt.replace(/\s+/g, ' ').trim();
  if (!compact) return t.newSession;
  return compact.length > 48 ? `${compact.slice(0, 48)}...` : compact;
}

export function formatTime(timestamp?: number) {
  if (!timestamp) return '';
  const date = new Date(timestamp * 1000);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDuration(ms?: number) {
  if (!Number.isFinite(ms || NaN) || !ms || ms < 0) return '';
  const totalSeconds = Math.max(1, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function sessionDateLabel(timestamp: number, t: UIText = uiText.en) {
  const date = new Date(timestamp * 1000);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / 86400000);
  const calendarDate = date.toLocaleDateString([], { year: 'numeric', month: '2-digit', day: '2-digit' });
  if (diffDays <= 0) return `${t.today} · ${calendarDate}`;
  if (diffDays === 1) return `${t.yesterday} · ${calendarDate}`;
  return calendarDate;
}

export function initials(username: string) {
  return (username || 'CB')
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

export function activeStatus(status?: string) {
  return status === 'queued' || status === 'running' || status === 'canceling';
}

export function activeOrchestrationStatus(status?: string) {
  return status === 'queued' || status === 'running' || status === 'canceling';
}

export function terminalOrchestrationStatus(status?: string) {
  return status === 'completed' || status === 'failed' || status === 'canceled';
}

export const activeOrchestrationRunStorageKey = 'codexBridge.activeOrchestrationRunId';
export const activeOrchestrationRunByAgentStorageKey = 'codexBridge.activeOrchestrationRunByAgent';

export function readActiveOrchestrationRunByAgent(): Record<string, string> {
  try {
    const raw = localStorage.getItem(activeOrchestrationRunByAgentStorageKey);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {};
  } catch {
    return {};
  }
}

export function rememberActiveOrchestrationRunForAgent(agentId: string, runId: string) {
  if (!agentId || !runId) return;
  const current = readActiveOrchestrationRunByAgent();
  current[agentId] = runId;
  localStorage.setItem(activeOrchestrationRunByAgentStorageKey, JSON.stringify(current));
}

export function forgetActiveOrchestrationRunForAgent(agentId: string, runId?: string) {
  if (!agentId) return;
  const current = readActiveOrchestrationRunByAgent();
  if (!runId || current[agentId] === runId) {
    delete current[agentId];
    localStorage.setItem(activeOrchestrationRunByAgentStorageKey, JSON.stringify(current));
  }
}

export function canCancelOrchestrationStatus(status?: string) {
  return status === 'queued' || status === 'running';
}

export function orchestrationRunStatusFromEvent(event: OrchestrationEvent) {
  if (event.task) return '';
	switch (event.kind) {
    case 'run.start':
      return 'running';
    case 'run.end':
      return 'completed';
    case 'run.error':
      return 'failed';
    case 'run.cancelled':
      return 'canceled';
    case 'run.canceling':
      return 'canceling';
    default:
      return '';
  }
}

export function orchestrationEventKey(event: OrchestrationEvent, index = 0) {
  if (event.id) return `id:${event.id}`;
  if (event.seq && event.runId) return `seq:${event.runId}:${event.seq}`;
  return `fallback:${event.runId}:${event.kind}:${event.turnId || ''}:${event.role || ''}:${event.cli || ''}:${event.createdAt || ''}:${index}`;
}

export function compareOrchestrationEvents(a: OrchestrationEvent, b: OrchestrationEvent) {
  if (a.runId !== b.runId) return a.runId.localeCompare(b.runId);
  if (a.seq && b.seq && a.seq !== b.seq) return a.seq - b.seq;
  if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return orchestrationEventKey(a).localeCompare(orchestrationEventKey(b));
}

export function orchestrationEventSource(event: OrchestrationEvent) {
  if (event.source === 'cli' || event.source === 'bridge' || event.source === 'user' || event.source === 'verifier') return event.source;
  if (event.kind === 'user.message') return 'user';
  if (event.kind === 'run.start' || event.kind === 'run.end' || event.kind === 'run.error' || event.kind === 'run.cancelled' || event.kind === 'run.canceling' || event.kind === 'run.conclusion' || event.kind === 'turn.start') return 'bridge';
  return 'cli';
}

export function isBridgeRelayNotice(event: Pick<OrchestrationEvent, 'kind' | 'source' | 'severity'>) {
  return orchestrationEventSource(event as OrchestrationEvent) === 'bridge' && (event.kind === 'turn.delta' || event.kind === 'run.conclusion' || Boolean(event.severity));
}

export function commandData(event: OrchestrationEvent): CommandData {
  return event.commandData || {};
}

export function bridgeConclusionContent(event: OrchestrationEvent) {
  return event.runConclusion?.summary || event.content || event.error || '';
}

export function mergeOrchestrationEvents(current: OrchestrationEvent[], incoming: OrchestrationEvent[]) {
  const merged = new Map<string, OrchestrationEvent>();
  current.forEach((event, index) => merged.set(orchestrationEventKey(event, index), event));
  incoming.forEach((event, index) => {
    const key = orchestrationEventKey(event, current.length + index);
    const previous = merged.get(key);
    merged.set(key, previous ? {
      ...previous,
      ...event,
      commandData: event.commandData || previous.commandData,
      runStartData: event.runStartData || previous.runStartData,
      turnStartData: event.turnStartData || previous.turnStartData,
      turnEndData: event.turnEndData || previous.turnEndData,
      runEndData: event.runEndData || previous.runEndData,
      bridgeNoteData: event.bridgeNoteData || previous.bridgeNoteData,
      runConclusion: event.runConclusion || previous.runConclusion,
      data: event.data || previous.data,
      timelineOrder: firstNumber(previous.timelineOrder, event.timelineOrder),
    } : event);
  });
  return Array.from(merged.values()).sort(compareOrchestrationEvents);
}

export function isOrchestrationRun(value: unknown): value is OrchestrationRun {
  return Boolean(value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string' && (value as { id: string }).id.trim());
}

export function upsertOrchestrationRun(current: Array<OrchestrationRun | null | undefined>, next?: OrchestrationRun | null) {
  const validCurrent = current.filter(isOrchestrationRun);
  if (!isOrchestrationRun(next)) return validCurrent;
  const found = validCurrent.some((run) => run.id === next.id);
  const runs = found ? validCurrent.map((run) => run.id === next.id ? { ...run, ...next } : run) : [next, ...validCurrent];
  return runs.slice().sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
}

export function upsertApprovalItem(current: ApprovalItemState[], approval: ApprovalRequest, timelineOrder?: number): ApprovalItemState[] {
  const semanticKey = approvalSemanticKey(approval);
  const createdAt = Math.floor(Date.now() / 1000);
  const next: ApprovalItemState = { id: approval.requestId, approval, status: 'pending', timelineOrder, createdAt };
  let replaced = false;
  const updated = current.map((item) => {
    if (item.approval.requestId === approval.requestId) {
      replaced = true;
      return {
        ...item,
        approval,
        timelineOrder: firstNumber(item.timelineOrder, timelineOrder),
        createdAt: item.createdAt || createdAt,
      };
    }
    if (approvalSemanticKey(item.approval) === semanticKey) {
      replaced = true;
      return {
        ...next,
        status: item.status || next.status,
        timelineOrder: firstNumber(item.timelineOrder, timelineOrder),
        createdAt: item.createdAt || createdAt,
      };
    }
    return item;
  });
  return replaced ? updated : [...current, next];
}

export function updateApprovalItemStatus(current: ApprovalItemState[], requestId: string, status: ApprovalStatus): ApprovalItemState[] {
  return current.map((item) => item.approval.requestId === requestId ? { ...item, status } : item);
}

export function approvalSemanticKey(approval: ApprovalRequest) {
  const command = stringsTrim(approval.command).replace(/\s+/g, ' ');
  const cwd = stringsTrim(approval.cwd);
  const reason = stringsTrim(approval.reason).replace(/\s+/g, ' ');
  return [approval.runId || '', approval.turnId || approval.promptId || '', approval.kind || '', command, cwd, reason].join('\u001f');
}

export function approvalStatusFromDecision(decision: 'accept' | 'decline' | 'cancel'): ApprovalStatus {
  return decision === 'accept' ? 'accepted' : decision === 'decline' ? 'declined' : 'canceled';
}

function hasNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function firstNumber(...values: Array<number | undefined>) {
  return values.find(hasNumber);
}

function minNumber(current?: number, next?: number) {
  if (!hasNumber(next)) return current;
  return hasNumber(current) ? Math.min(current, next) : next;
}

export function visibleEventTimelineOrder(event: OrchestrationVisibleEvent) {
  if (hasNumber(event.timelineOrder)) return event.timelineOrder;
  if (event.type === 'command') return event.command.timelineOrder;
  if (event.type === 'message' && event.commands.length > 0) {
    return event.commands.reduce<number | undefined>((best, command) => {
      return minNumber(best, command.timelineOrder);
    }, undefined);
  }
  return undefined;
}

export function compareOrchestrationTimelineItems(a: OrchestrationTimelineItem, b: OrchestrationTimelineItem) {
  if (hasNumber(a.timelineOrder) && hasNumber(b.timelineOrder) && a.timelineOrder !== b.timelineOrder) return a.timelineOrder - b.timelineOrder;
  if (hasNumber(a.timelineOrder) && !hasNumber(b.timelineOrder)) return 1;
  if (!hasNumber(a.timelineOrder) && hasNumber(b.timelineOrder)) return -1;
  if (hasNumber(a.createdAt) && hasNumber(b.createdAt) && a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (a.sortIndex !== b.sortIndex) return a.sortIndex - b.sortIndex;
  return a.key.localeCompare(b.key);
}

export function orchestrationTimelineItems(events: OrchestrationVisibleEvent[], approvals: ApprovalItemState[]): OrchestrationTimelineItem[] {
  return [
    ...events.map((event, index) => ({
      type: 'event' as const,
      key: `event:${event.key}`,
      event,
      sortIndex: index,
      timelineOrder: visibleEventTimelineOrder(event),
      createdAt: event.createdAt,
    })),
    ...approvals.map((approval, index) => ({
      type: 'approval' as const,
      key: `approval:${approval.id}`,
      approval,
      sortIndex: events.length + index,
      timelineOrder: approval.timelineOrder,
      createdAt: approval.createdAt,
    })),
  ].sort(compareOrchestrationTimelineItems);
}

export function orchestrationTimelineGroups(
  items: OrchestrationTimelineItem[],
  run?: Pick<OrchestrationRun | PublicOrchestrationRun, 'id' | 'status' | 'maxTurns' | 'executionMode'> | null,
  events: OrchestrationEvent[] = [],
): OrchestrationTimelineGroup[] {
  const groups: OrchestrationTimelineGroup[] = [];
  const turnGroups = new Map<string, OrchestrationTimelineGroup>();
  const terminalRun = terminalOrchestrationStatus(run?.status);
  const activeRun = activeOrchestrationStatus(run?.status);
  const completeTurnKeys = completedOrchestrationTurnGroupKeys(events, run?.id);
  const terminalClosedTurnKeys = terminalClosedOrchestrationTurnGroupKeys(events, run?.id);

  const ensureTurnGroup = (item: OrchestrationTimelineItem, meta: { runId?: string; turnId?: string; role?: string; cli?: string; taskName?: string; workerSlot?: string; turnInfo?: OrchestrationTurnInfo }) => {
    const key = orchestrationTimelineTurnGroupKey(meta);
    let group = turnGroups.get(key);
    if (!group) {
      const parsedTurnInfo = parseOrchestrationTurnInfo(meta.turnId);
      const rawTurnInfo = meta.turnInfo || (typeof parsedTurnInfo.ordinal === 'number' && run?.maxTurns ? { ...parsedTurnInfo, total: run.maxTurns } : parsedTurnInfo);
      const turnInfo = run?.executionMode === 'dynamic' ? { ...rawTurnInfo, total: undefined } : rawTurnInfo;
      group = {
        type: 'turn',
        key,
        runId: meta.runId,
        turnId: meta.turnId,
        role: meta.role,
        cli: meta.cli,
        taskName: meta.taskName,
        workerSlot: meta.workerSlot,
        turnInfo,
        items: [],
        messageCount: 0,
        commandCount: 0,
        approvalCount: 0,
        statusCount: 0,
        createdAt: item.createdAt,
        timelineOrder: item.timelineOrder,
        complete: false,
        active: false,
        incomplete: false,
      hasError: false,
      durationMs: undefined,
      durationLive: false,
      };
      turnGroups.set(key, group);
      groups.push(group);
    } else {
      group.role = group.role || meta.role;
      group.cli = group.cli || meta.cli;
      group.taskName = group.taskName || meta.taskName;
      group.workerSlot = group.workerSlot || meta.workerSlot;
      if (meta.turnInfo) group.turnInfo = meta.turnInfo;
    }
    return group;
  };

  items.forEach((item) => {
    const meta = orchestrationTimelineItemTurnMeta(item);
    if (!meta.turnId) {
      groups.push(standaloneTimelineGroup(item));
      return;
    }
    const group = ensureTurnGroup(item, meta);
    addTimelineItemToGroup(group, item);
  });

  groups.forEach((group) => {
    if (group.type !== 'turn') return;
    group.items.sort(compareOrchestrationTimelineItems);
    const lastItem = group.items[group.items.length - 1];
    const lastEvent = lastItem?.type === 'event' ? lastItem.event : undefined;
    const activeCommand = group.items.some((item) => item.type === 'event' && timelineEventIsActiveCommand(item.event));
    const closedByTerminalRun = terminalClosedTurnKeys.has(group.key);
    group.complete = group.complete || completeTurnKeys.has(group.key) || closedByTerminalRun;
    if (closedByTerminalRun) group.hasError = true;
    group.active = activeCommand || (activeRun && Boolean(lastEvent && !group.complete && lastEvent.kind !== 'turn.end'));
    group.incomplete = terminalRun && !group.complete && group.items.length > 0;

    const start = events.find((event) => event.runId === group.runId && event.turnId === group.turnId && event.kind === 'turn.start');
    const end = events.find((event) => event.runId === group.runId && event.turnId === group.turnId && event.kind === 'turn.end');
    const startedAt = end?.turnEndData?.startedAt || start?.turnStartData?.startedAt || (start?.createdAt ? start.createdAt * 1000 : 0);
    if (end?.turnEndData?.durationMs !== undefined) {
      group.durationMs = end.turnEndData.durationMs;
      group.durationLive = false;
    } else if (startedAt > 0 && (group.active || group.incomplete)) {
      group.durationMs = Math.max(0, Date.now() - startedAt);
      group.durationLive = group.active;
    } else if (start?.createdAt && end?.createdAt && end.createdAt >= start.createdAt) {
      group.durationMs = (end.createdAt - start.createdAt) * 1000;
      group.durationLive = false;
    }
    group.createdAt = group.items.reduce<number | undefined>((best, item) => {
      return minNumber(best, item.createdAt);
    }, group.createdAt);
    group.timelineOrder = group.items.reduce<number | undefined>((best, item) => {
      return minNumber(best, item.timelineOrder);
    }, group.timelineOrder);
  });

  return groups.sort(compareOrchestrationTimelineGroups);
}

function orchestrationTimelineTurnGroupKey(meta: { runId?: string; turnId?: string }) {
  return `turn:${meta.runId || ''}:${meta.turnId || ''}`;
}

function completedOrchestrationTurnGroupKeys(events: OrchestrationEvent[], runId?: string) {
  const keys = new Set<string>();
  events.forEach((event) => {
    if (event.kind !== 'turn.end' || !event.turnId) return;
    if (runId && event.runId !== runId) return;
    keys.add(orchestrationTimelineTurnGroupKey({ runId: event.runId, turnId: event.turnId }));
  });
  return keys;
}

function terminalClosedOrchestrationTurnGroupKeys(events: OrchestrationEvent[], runId?: string) {
  const keys = new Set<string>();
  const completed = completedOrchestrationTurnGroupKeys(events, runId);
  let latestTurn: { runId?: string; turnId?: string } | null = null;
  events
    .filter((event) => !runId || event.runId === runId)
    .slice()
    .sort(compareOrchestrationEvents)
    .forEach((event) => {
      if (event.turnId) {
        latestTurn = { runId: event.runId, turnId: event.turnId };
      }
      if ((event.kind !== 'run.error' && event.kind !== 'run.cancelled') || !latestTurn?.turnId) return;
      const key = orchestrationTimelineTurnGroupKey(latestTurn);
      if (!completed.has(key)) keys.add(key);
    });
  return keys;
}

function orchestrationTimelineItemTurnMeta(item: OrchestrationTimelineItem) {
  if (item.type === 'event') {
    return {
      runId: item.event.runId,
      turnId: item.event.turnId,
      role: item.event.role,
      cli: item.event.cli,
      taskName: item.event.taskName,
      workerSlot: item.event.workerSlot,
      turnInfo: item.event.turnInfo,
    };
  }
  return {
    runId: item.approval.approval.runId,
    turnId: item.approval.approval.turnId || item.approval.approval.promptId,
  };
}

function standaloneTimelineGroup(item: OrchestrationTimelineItem): OrchestrationTimelineGroup {
  const hasError = item.type === 'event' ? timelineEventHasError(item.event) : false;
  return {
    type: 'standalone',
    key: `standalone:${item.key}`,
    runId: item.type === 'event' ? item.event.runId : item.approval.approval.runId,
    items: [item],
    messageCount: item.type === 'event' && item.event.type === 'message' ? 1 : 0,
    commandCount: item.type === 'event' && item.event.type === 'command' ? 1 : 0,
    approvalCount: item.type === 'approval' ? 1 : 0,
    statusCount: item.type === 'event' && item.event.type === 'status' ? 1 : 0,
    createdAt: item.createdAt,
    timelineOrder: item.timelineOrder,
    complete: true,
    active: false,
    incomplete: false,
    hasError,
  };
}

function addTimelineItemToGroup(group: OrchestrationTimelineGroup, item: OrchestrationTimelineItem) {
  group.items.push(item);
  group.createdAt = minNumber(group.createdAt, item.createdAt);
  group.timelineOrder = minNumber(group.timelineOrder, item.timelineOrder);
  if (item.type === 'approval') {
    group.approvalCount += 1;
    if (!item.approval.status || item.approval.status === 'pending') group.active = true;
    return;
  }
  const event = item.event;
  if (event.type === 'message') group.messageCount += 1;
  if (event.type === 'command') group.commandCount += 1;
  if (event.type === 'status') group.statusCount += 1;
  if (event.kind === 'turn.end') group.complete = true;
  if (timelineEventHasError(event)) group.hasError = true;
  if (timelineEventIsActiveCommand(event)) group.active = true;
}

function timelineEventHasError(event: OrchestrationVisibleEvent) {
  return Boolean(event.error) || event.status === 'error' || event.status === 'failed' || (event.type === 'command' && commandEventFailed(event.command));
}

function timelineEventIsActiveCommand(event: OrchestrationVisibleEvent) {
  if (event.type !== 'command') return false;
  const data = commandData(event.command);
  const status = String(data.status || event.status || '').toLowerCase();
  return event.kind === 'command.start' || status === 'running' || status === 'in_progress';
}

function compareOrchestrationTimelineGroups(a: OrchestrationTimelineGroup, b: OrchestrationTimelineGroup) {
  if (hasNumber(a.timelineOrder) && hasNumber(b.timelineOrder) && a.timelineOrder !== b.timelineOrder) return a.timelineOrder - b.timelineOrder;
  if (hasNumber(a.timelineOrder) && !hasNumber(b.timelineOrder)) return 1;
  if (!hasNumber(a.timelineOrder) && hasNumber(b.timelineOrder)) return -1;
  if (hasNumber(a.createdAt) && hasNumber(b.createdAt) && a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.key.localeCompare(b.key);
}

export function orchestrationToolID(event: OrchestrationEvent) {
  return commandData(event).id || '';
}

export function mergeOrchestrationToolEvents(events: OrchestrationEvent[]): OrchestrationEvent[] {
  const merged: OrchestrationEvent[] = [];
  const toolIndexes = new Map<string, number>();
  events.forEach((event) => {
    const toolID = event.kind.startsWith('command.') ? orchestrationToolID(event) : '';
    if (!toolID) {
      merged.push(event);
      return;
    }
    const key = `${event.runId}:${event.turnId || ''}:${event.cli || ''}:${toolID}`;
    const index = toolIndexes.get(key);
    if (typeof index !== 'number') {
      toolIndexes.set(key, merged.length);
      merged.push(event);
      return;
    }
    const previous = merged[index];
    merged[index] = {
      ...previous,
      ...event,
      commandData: mergeCommandData(previous.commandData, event.commandData),
      data: event.data || previous.data,
      content: event.content || previous.content,
      error: event.error || previous.error,
      createdAt: event.createdAt || previous.createdAt,
      seq: event.seq || previous.seq,
      timelineOrder: firstNumber(previous.timelineOrder, event.timelineOrder),
    };
  });
  return merged;
}

export function mergeCommandData(previous?: CommandData, next?: CommandData): CommandData | undefined {
  if (!previous && !next) return undefined;
  const merged = { ...(previous || {}), ...(next || {}) };
  for (const field of ['command', 'input', 'name'] as const) {
    if (typeof merged[field] === 'string' && !merged[field]?.trim() && typeof previous?.[field] === 'string' && previous[field]?.trim()) {
      merged[field] = previous[field];
    }
  }
  // Long-running CLIs report progress by repeatedly updating the same command
  // id. Keep a bounded transcript rather than replacing it with only the last
  // line, otherwise loading older event pages produces no visible change.
  merged.output = mergeCommandOutput(previous?.output, next?.output);
  return merged;
}

const commandOutputHistoryLimit = 24000;

export function mergeCommandOutput(previous?: string, next?: string) {
  const earlier = String(previous || '');
  const later = String(next || '');
  if (!earlier) return later;
  if (!later || later === earlier) return earlier;
  if (later.startsWith(earlier)) return trimCommandOutputHistory(later);
  if (earlier.endsWith(later)) return trimCommandOutputHistory(earlier);
  return trimCommandOutputHistory(`${earlier}${earlier.endsWith('\n') || later.startsWith('\n') ? '' : '\n'}${later}`);
}

function trimCommandOutputHistory(output: string) {
  if (output.length <= commandOutputHistoryLimit) return output;
  const retained = commandOutputHistoryLimit - 80;
  return `${output.slice(0, Math.floor(retained / 2))}\n\n... earlier command progress omitted ...\n\n${output.slice(-Math.ceil(retained / 2))}`;
}

export function orchestrationTurnKey(event: OrchestrationEvent) {
  return `${event.runId}:${event.turnId || ''}:${event.role || ''}:${event.cli || ''}`;
}

export function parseOrchestrationTurnInfo(turnId?: string): OrchestrationTurnInfo {
  const value = String(turnId || '');
  if (!value) return {};
  if (/(?:^|-)verifier$/.test(value)) return { verifier: true };
  const match = value.match(/-(\d{2,})$/);
  if (!match) return {};
  const ordinal = Number(match[1]);
  return Number.isFinite(ordinal) && ordinal > 0 ? { ordinal } : {};
}

export function orchestrationTurnInfoFromEvents(events: OrchestrationEvent[], runId: string, maxTurns?: number, includeTotal = true): OrchestrationTurnInfo {
  let latest: OrchestrationEvent | null = null;
  let latestRound: OrchestrationEvent | null = null;
  for (const event of events) {
    if (event.runId !== runId) continue;
    if ((event.runStartData?.round || event.turnStartData?.round) && (!latestRound || compareOrchestrationEvents(latestRound, event) <= 0)) latestRound = event;
    if (event.turnId && (!latest || compareOrchestrationEvents(latest, event) <= 0)) latest = event;
  }
  if (latestRound) {
    const round = latestRound.turnStartData?.round || latestRound.runStartData?.round;
    const rounds = latestRound.turnStartData?.maxRounds || latestRound.runStartData?.maxRounds || maxTurns;
    if (round) return includeTotal && rounds ? { ordinal: round, total: rounds } : { ordinal: round };
  }
  if (!latest) return {};
  const info = parseOrchestrationTurnInfo(latest.turnId);
  const turn = latest.turnStartData?.round || latest.runStartData?.round || latest.turnStartData?.turn;
  const total = latest.turnStartData?.maxRounds || latest.runStartData?.maxRounds || latest.turnStartData?.maxTurns || maxTurns;
  const ordinal = typeof turn === 'number' && turn > 0 ? turn : info.ordinal;
  if (typeof ordinal !== 'number') return info;
  if (includeTotal && total) {
    return { ...info, ordinal, total };
  }
  return { ...info, ordinal };
}

export function orchestrationTurnLabel(info: OrchestrationTurnInfo, t: UIText) {
  if (info.verifier) return t.verifierTurn;
  if (info.stage === 'planning') return t.turnPrefix === '第' ? '计划阶段' : 'Planning stage';
  if (info.stage === 'plan-review') return t.turnPrefix === '第' ? '计划审核' : 'Plan review';
  if (typeof info.ordinal !== 'number') return '';
  const suffix = info.total ? `/${info.total}` : '';
  if (t.turnPrefix === '第') return `${t.turnPrefix}${info.ordinal}${suffix}${t.turnSuffix}`;
  return `${t.turnPrefix} ${info.ordinal}${suffix}`;
}

export function orchestrationParticipantLabel(cli?: string, workerSlot?: string) {
  const slot = (workerSlot || '').trim();
  const match = slot.match(/^(verifier:)?(codex|claude|antigravity)(?:-([ab]))?$/i);
  if (match) {
    const runtime = match[2].toLowerCase();
    const name = runtime === 'codex' ? 'Codex' : runtime === 'claude' ? 'Claude' : 'Antigravity';
    return `${name}${match[3] ? ` ${match[3].toUpperCase()}` : ''}${match[1] ? ' · Verifier' : ''}`;
  }
  const normalizedCli = (cli || '').trim().toLowerCase();
  const name = normalizedCli === 'codex'
    ? 'Codex'
    : normalizedCli === 'claude'
      ? 'Claude'
      : normalizedCli === 'antigravity'
        ? 'Antigravity'
        : cli || '';
  return [name, slot].filter(Boolean).join(' · ');
}

export function visibleOrchestrationEvents(events: OrchestrationEvent[], runId: string, run?: OrchestrationRun | PublicOrchestrationRun | null, t?: UIText): OrchestrationVisibleEvent[] {
  const ordered = finalizeClosedCommandSegments(mergeOrchestrationDeltaEvents(
    mergeOrchestrationToolEvents(mergeOrchestrationEvents([], events.filter((event) => event.runId === runId)))
      .filter((event) => !isEmptyPagesReadFailureEvent(event))
  ));
  const showHandoffs = Boolean(run && 'agentId' in run);
  const turnDeltaContent = orchestrationTurnDeltaContentByKey(ordered);
  const terminalReplies = new Map<string, { event: OrchestrationEvent; reply: OrchestrationReply; stream: OrchestrationReply; canonical: boolean }>();
  for (const event of ordered) {
    if (event.kind !== 'turn.end') continue;
    const turn = orchestrationTurnKey(event);
    const reply = projectOrchestrationReply(event.content);
    const stream = projectOrchestrationReply(turnDeltaContent.get(turn));
    terminalReplies.set(turn, { event, reply, stream, canonical: canonicalTurnAnswer(event, reply, stream) });
  }
  const visible: OrchestrationVisibleEvent[] = [];
  // Starts may be hidden from the timeline, but own the stable worker identity.
  const turnMeta = new Map<string, ReturnType<typeof orchestrationVisibleTaskMeta>>();
  for (const event of ordered) {
    if (!event.turnId) continue;
    const meta = orchestrationVisibleTaskMeta(event);
    const previous = turnMeta.get(event.turnId);
    turnMeta.set(event.turnId, {
      taskName: previous?.taskName || meta.taskName,
      workerSlot: previous?.workerSlot || meta.workerSlot,
      turnInfo: previous?.turnInfo || meta.turnInfo,
    });
  }
  let segmentVisibleStart = 0;

  ordered.forEach((event, index) => {
    if (isInternalOrchestrationBootstrapEvent(event)) return;
    if (event.kind === 'user.message') {
      const content = event.content || '';
      if (!content.trim()) return;
      visible.push({
        type: 'message',
        key: orchestrationEventKey(event, index),
        runId: event.runId,
        kind: event.kind,
        role: event.role,
        cli: event.cli,
        ...orchestrationVisibleTaskMeta(event),
        turnId: event.turnId,
        content,
        status: event.status,
        error: event.error,
        createdAt: event.createdAt,
        timelineOrder: event.timelineOrder,
        files: orchestrationEventFiles(event),
        commands: [],
      });
      return;
    }

    if (event.kind === 'turn.delta') {
      const relay = isBridgeRelayNotice(event);
      const terminal = relay ? undefined : terminalReplies.get(orchestrationTurnKey(event));
      const reply = projectOrchestrationReply(event.content || (relay ? event.error : ''), !terminal);
      const answer = terminal?.canonical ? terminal.reply : undefined;
      const covered = Boolean(answer && orchestrationReplyIncludes(answer.content, reply.content));
      if (reply.content && !covered) {
        const internal = Boolean(answer || reply.planOnly || (relay && internalOrchestrationNotice(event)));
        visible.push(orchestrationReplyMessage(event, index, reply.content, internal));
      }
      if (showHandoffs && reply.handoffs && !answer?.handoffs.includes(reply.handoffs)) {
        visible.push(orchestrationReplyMessage(event, index, reply.handoffs, true, ':handoff'));
      }
      return;
    }

    if (event.kind === 'verifier.verdict') {
      const verifierVerdict = event.data?.verdict as VerifierVerdict | undefined;
      const verifierAgents = Array.isArray(event.data?.verifiers) ? event.data.verifiers as OrchestrationVerifierAgent[] : undefined;
      const content = cleanOrchestrationDisplayContent(event.content) || verifierVerdict?.reason || '';
      if (!content && !verifierVerdict?.status && !event.status) return;
      visible.push({
        type: 'message',
        key: orchestrationEventKey(event, index),
        runId: event.runId,
        kind: event.kind,
        role: 'verifier',
        cli: event.cli,
        ...orchestrationVisibleTaskMeta(event),
        turnId: event.turnId,
        content,
        status: event.status,
        error: event.error,
        createdAt: event.createdAt,
        timelineOrder: event.timelineOrder,
        commands: [],
        verifierVerdict,
        verifierAgents,
      });
      return;
    }

    if (event.kind === 'bridge.note' && event.role === 'verifier') {
      const content = cleanOrchestrationDisplayContent(event.content || event.error);
      if (!content) return;
      visible.push({
        type: 'message',
        key: orchestrationEventKey(event, index),
        runId: event.runId,
        kind: event.kind,
        category: event.bridgeNoteData?.category || (typeof event.data?.category === 'string' ? event.data.category : undefined),
        role: 'verifier',
        cli: 'bridge',
        ...orchestrationVisibleTaskMeta(event),
        turnId: event.turnId,
        content,
        status: event.status || 'warning',
        error: event.error,
        createdAt: event.createdAt,
        timelineOrder: event.timelineOrder,
        commands: [],
      });
      return;
    }

    if (event.kind.startsWith('command.')) {
      const content = orchestrationCommandSummary(event);
      visible.push({
        type: 'command',
        key: orchestrationEventKey(event, index),
        runId: event.runId,
        kind: event.kind,
        role: event.role,
        cli: event.cli,
        ...orchestrationVisibleTaskMeta(event),
        turnId: event.turnId,
        content,
        status: event.status,
        error: event.error,
        createdAt: event.createdAt,
        timelineOrder: event.timelineOrder,
        command: event,
      });
      if (event.status === 'error' || event.error) {
        visible.push(statusVisibleEvent(event, index, ':status'));
      }
      return;
    }

    if (event.kind === 'turn.end') {
      const turn = orchestrationTurnKey(event);
      const terminal = terminalReplies.get(turn);
      if (terminal?.event === event) {
        const { reply, stream, canonical } = terminal;
        if (reply.content && (canonical || !orchestrationReplyIncludes(stream.content, reply.content))) {
          visible.push(orchestrationReplyMessage(event, index, reply.content, reply.planOnly));
        }
        if (showHandoffs && reply.handoffs && (canonical || !stream.handoffs.includes(reply.handoffs))) {
          visible.push(orchestrationReplyMessage(event, index, reply.handoffs, true, ':handoff'));
        }
      }
      if (shouldShowOrchestrationStatus(event)) visible.push(statusVisibleEvent(event, index, ':status'));
      return;
    }

    if (event.kind === 'run.conclusion') {
      const content = cleanOrchestrationDisplayContent(bridgeConclusionContent(event));
      if (content) {
        visible.push({
          type: 'message',
          key: orchestrationEventKey(event, index),
          runId: event.runId,
          kind: event.kind,
          role: 'summary',
          cli: event.cli,
          ...orchestrationVisibleTaskMeta(event),
          turnId: event.turnId,
          content,
          status: event.status,
          error: event.error,
          createdAt: event.createdAt,
          timelineOrder: event.timelineOrder,
          commands: [],
        });
      }
      return;
    }

    if (event.kind === 'run.end' || event.kind === 'run.error' || event.kind === 'run.cancelled') {
      if (event.task) return;
      if (!ordered.some((candidate) => candidate.kind === 'run.conclusion' && candidate.runId === event.runId)) {
        const content = cleanOrchestrationDisplayContent(orchestrationStatusContent(event));
        const hasEquivalentVisibleConclusion = visible
          .slice(segmentVisibleStart)
          .some((item) => item.type === 'message' && stringsTrim(item.content) === stringsTrim(content));
        if (content && !hasEquivalentVisibleConclusion) {
          visible.push({
            type: 'message',
            key: orchestrationEventKey(event, index),
            runId: event.runId,
            kind: event.kind,
            role: 'summary',
            cli: event.cli,
            ...orchestrationVisibleTaskMeta(event),
            turnId: event.turnId,
            content,
            status: event.status,
            error: event.error,
            createdAt: event.createdAt,
            timelineOrder: event.timelineOrder,
            commands: [],
          });
        } else if (shouldShowOrchestrationStatus(event)) {
          visible.push(statusVisibleEvent(event, index));
        }
      } else if (shouldShowOrchestrationStatus(event) && event.kind !== 'run.end') {
        visible.push(statusVisibleEvent(event, index));
      }
      segmentVisibleStart = visible.length;
      return;
    }

    if (shouldShowOrchestrationStatus(event)) {
      visible.push(statusVisibleEvent(event, index));
    }

  });
  return visible.map((event) => {
    const meta = event.turnId ? turnMeta.get(event.turnId) : undefined;
    return { ...event, taskName: event.taskName || meta?.taskName,
      workerSlot: event.workerSlot || meta?.workerSlot, turnInfo: event.turnInfo || meta?.turnInfo };
  });
}

function orchestrationReplyMessage(event: OrchestrationEvent, index: number, content: string, internal: boolean, keySuffix = ''): OrchestrationVisibleEvent {
  return {
    type: 'message',
    key: `${orchestrationEventKey(event, index)}${keySuffix}`,
    runId: event.runId,
    kind: event.kind,
    role: event.role,
    cli: event.cli,
    ...orchestrationVisibleTaskMeta(event),
    turnId: event.turnId,
    content,
    status: event.status,
    error: event.error,
    createdAt: event.createdAt,
    timelineOrder: event.timelineOrder,
    commands: [],
    internalActivity: internal ? true : undefined,
  };
}

function internalOrchestrationNotice(event: OrchestrationEvent) {
  if (event.severity === 'error' || event.status === 'error') return false;
  if (!event.error && event.severity !== 'warning' && event.status !== 'warning') return true;
  return event.data?.recoverable === true || event.data?.category === 'cli-transport-retry-wait';
}

function canonicalTurnAnswer(event: OrchestrationEvent, reply: OrchestrationReply, stream: OrchestrationReply) {
  if (!reply.content || reply.planOnly || event.error || event.severity === 'error') return false;
  if (event.status === 'error' || event.status === 'failed') return false;
  // Saved events can carry only a terminal summary. A complete snapshot covers
  // the preceding stream, including a paginated tail, without losing evidence.
  if (stream.content && (
    !orchestrationReplyIncludes(reply.content, stream.content)
    || reply.content.trim().split('\n').length < stream.content.trim().split('\n').length
  )) return false;
  return !/^CLI (?:returned without a final text response|process failed before returning a final text response)\b/.test(reply.content.trimStart());
}

function orchestrationReplyIncludes(complete: string, candidate: string) {
  const compact = candidate.replace(/\s+/g, '');
  return Boolean(compact) && complete.replace(/\s+/g, '').includes(compact);
}

function isInternalOrchestrationBootstrapEvent(event: OrchestrationEvent) {
  return event.bridgeNoteData?.category === 'formal-proof-harness-bootstrap'
    || event.data?.category === 'formal-proof-harness-bootstrap'
    || (event.role === 'bootstrap' && event.cli === 'bridge');
}

function orchestrationVisibleTaskMeta(event: OrchestrationEvent): {
  taskName?: string;
  workerSlot?: string;
  turnInfo?: OrchestrationTurnInfo;
} {
  const role = event.task?.role || event.role;
  const taskName = event.task?.name;
  const stage = role === 'planner' || taskName === 'plan'
    ? 'planning'
    : role === 'plan-reviewer' || taskName === 'plan-review'
      ? 'plan-review'
      : undefined;
  const round = firstNumber(event.task?.round, event.turnStartData?.round, event.runStartData?.round, numberFromRecord(event.data, 'round'));
  const maxRounds = firstNumber(event.task?.maxRounds, event.turnStartData?.maxRounds, event.runStartData?.maxRounds, numberFromRecord(event.data, 'maxRounds'));
  return {
    taskName: event.task?.name,
    workerSlot: event.task?.workerSlot || event.turnStartData?.workerSlot,
    turnInfo: stage ? { stage } : hasNumber(round) ? { ordinal: round, ...(hasNumber(maxRounds) ? { total: maxRounds } : {}) } : undefined,
  };
}

function numberFromRecord(data: Record<string, any> | undefined, key: string) {
  const value = data?.[key];
  return hasNumber(value) ? value : undefined;
}

export function finalizeClosedCommandSegments(events: OrchestrationEvent[]): OrchestrationEvent[] {
  let terminalEvent: OrchestrationEvent | undefined;
  const finalized = events.slice();
  for (let index = finalized.length - 1; index >= 0; index -= 1) {
    const event = finalized[index];
    if (event.kind === 'user.message' || event.kind === 'run.start') {
      terminalEvent = undefined;
      continue;
    }
    if (event.kind === 'run.end' || event.kind === 'run.error' || event.kind === 'run.cancelled') {
      terminalEvent = event;
      continue;
    }
    if (terminalEvent) finalized[index] = finalizeTerminalCommandEvent(event, terminalEvent);
  }
  return finalized;
}

export function finalizeTerminalCommandEvent(event: OrchestrationEvent, terminalEvent: OrchestrationEvent): OrchestrationEvent {
  if (!event.kind.startsWith('command.')) return event;
  const data = commandData(event);
  const status = data.status || event.status || '';
  const active = event.kind === 'command.start' || status === 'running' || status === 'in_progress';
  if (!active || typeof data.completedAt === 'number') return event;
  const terminalStatus = terminalEvent.kind === 'run.cancelled' || terminalEvent.status === 'canceled' ? 'canceled' : 'interrupted';
  const completedAt = terminalEvent.createdAt || data.startedAt || event.createdAt || 0;
  return {
    ...event,
    kind: 'command.end',
    status: terminalStatus,
    commandData: {
      ...event.commandData,
      status: terminalStatus,
      completedAt,
    },
  };
}

export function commandEventFailed(event: OrchestrationEvent) {
  const data = commandData(event);
  const status = String(data.status || event.status || '').toLowerCase();
  const exitCode = data.exitCode;
  return Boolean(event.error) || status === 'failed' || status === 'error' || (typeof exitCode === 'number' && exitCode !== 0);
}

export function mergeOrchestrationDeltaEvents(events: OrchestrationEvent[]): OrchestrationEvent[] {
  const merged: OrchestrationEvent[] = [];
  events.forEach((event) => {
    if (event.kind !== 'turn.delta') {
      merged.push(event);
      return;
    }
    const content = event.content || '';
    if (!content && !event.error) return;
    if (isBridgeRelayNotice(event)) {
      merged.push({ ...event, content });
      return;
    }
    const previous = merged[merged.length - 1];
    if (!canMergeAdjacentOrchestrationDelta(previous, event)) {
      merged.push({ ...event, content });
      return;
    }
    merged[merged.length - 1] = {
      ...previous,
      content: (previous.content || '') + content,
      status: event.status || previous.status,
      error: event.error || previous.error,
      createdAt: previous.createdAt || event.createdAt,
      seq: previous.seq || event.seq,
      timelineOrder: firstNumber(previous.timelineOrder, event.timelineOrder),
    };
  });
  return merged;
}

export function canMergeAdjacentOrchestrationDelta(previous: OrchestrationEvent | undefined, event: OrchestrationEvent) {
  if (!previous || previous.kind !== 'turn.delta' || !event.turnId) return false;
  return orchestrationTurnKey(previous) === orchestrationTurnKey(event)
    && isBridgeRelayNotice(previous) === isBridgeRelayNotice(event);
}

export function orchestrationTurnDeltaContentByKey(events: OrchestrationEvent[]) {
  const out = new Map<string, string>();
  events.forEach((event) => {
    if (event.kind !== 'turn.delta' || isBridgeRelayNotice(event)) return;
    const key = orchestrationTurnKey(event);
    out.set(key, (out.get(key) || '') + (event.content || ''));
  });
  return out;
}

export function cleanOrchestrationDisplayContent(content?: string) {
  return projectOrchestrationReply(content).content;
}

export function stringsTrim(value?: string) {
  return decodeEscapedLineBreaks(String(value || '')).trim();
}

export function stripMachineContractLines(content?: string) {
  const value = decodeEscapedLineBreaks(String(content || ''));
  if (!value) return '';
  const lines = value.split(/\r?\n/);
  const prose = lines.filter((line) => !isMachineContractLine(line));
  return prose.length === lines.length ? value : prose.join('\n').trim();
}

export function isMachineContractLine(line: string) {
  const value = line.trim();
  return /^Msg:\s*to=[^;]+;\s*intent=[^;]+;\s*need=/i.test(value)
    || /^Handoff:\s*status=(needs_next|blocked|resolved)\b/i.test(value);
}

function isReplyHandoffLine(line: string) {
  const match = /^ {0,3}(Msg|Handoff):[ \t]*(.*)$/i.exec(line.trimEnd());
  if (!match) return false;
  const fields = new Map([...match[2].matchAll(/(?:^|;)[ \t]*([a-z_]+)[ \t]*=[ \t]*([^;]*)/gi)]
    .map((field) => [field[1].toLowerCase(), field[2].trim().toLowerCase()]));
  if (match[1].toLowerCase() === 'msg') {
    return Boolean(fields.get('to')) && /^(review|continue|revise|final)$/.test(fields.get('intent') || '') && fields.has('need');
  }
  return /^(needs_next|blocked|resolved)$/.test(fields.get('status') || '')
    && ['changed', 'verified', 'next', 'risks'].every((field) => fields.has(field));
}

type OrchestrationReply = { content: string; handoffs: string; planOnly: boolean };

function projectOrchestrationReply(content?: string, streaming = false): OrchestrationReply {
  const lines = (content || '').split('\n');
  const prose: string[] = [];
  const handoffs: string[] = [];
  let fence = '';
  let inlineDelimiterLength = 0;
  let sawPlan = false;
  let sawOtherProse = false;
  lines.forEach((line, index) => {
    const match = /^ {0,3}(`+|~+)([^\n]*)$/.exec(line);
    const delimiter = match?.[1] || '';
    if (fence) {
      prose.push(line);
      if (delimiter[0] === fence[0] && delimiter.length >= fence.length && !match?.[2].trim()) fence = '';
      return;
    }
    if (delimiter.length >= 3 && (delimiter[0] === '~' || !match?.[2].includes('`'))) {
      prose.push(line);
      sawOtherProse = true;
      fence = delimiter;
      inlineDelimiterLength = 0;
      return;
    }
    if (!line.trim()) inlineDelimiterLength = 0;
    if (!inlineDelimiterLength && isReplyHandoffLine(line)) {
      handoffs.push(line);
      return;
    }
    const isCodeOrQuote = /^(?: {4}|\t| {0,3}>)/.test(line);
    const projected = !isCodeOrQuote
      ? stripPlanMarkersFromLine(line, inlineDelimiterLength, streaming && index === lines.length - 1)
      : { line, startsWithUpdate: false, delimiterLength: inlineDelimiterLength };
    inlineDelimiterLength = projected.delimiterLength;
    if (projected.line.trim()) {
      if (projected.startsWithUpdate && !/(?:^|\s)(?:#{1,6}\s|最终(?:结论|总结|测试结果)|审查结论|final (?:conclusion|summary)\b)/i.test(projected.line)) sawPlan = true;
      else sawOtherProse = true;
    }
    prose.push(projected.line);
  });
  const text = prose.join('\n');
  return { content: text.trim() ? text : '', handoffs: handoffs.join('\n'), planOnly: sawPlan && !sawOtherProse };
}

function stripPlanMarkersFromLine(line: string, delimiterLength: number, streaming: boolean) {
  let cursor = 0;
  let text = '';
  let startsWithUpdate = false;
  for (const token of line.matchAll(/`+|\[(PLAN_GOAL|PLAN_ITEM|PLAN_UPDATE)([^\]\r\n]*)\]/g)) {
    const index = token.index;
    if (escapedReplyToken(line, index)) continue;
    if (token[0][0] === '`') {
      if (!delimiterLength) delimiterLength = token[0].length;
      else if (delimiterLength === token[0].length) delimiterLength = 0;
      continue;
    }
    if (delimiterLength) continue;
    const atStart = !line.slice(0, index).trim();
    if (!isPlanMarker(token[1], token[2], atStart)) continue;
    if (atStart && token[1] === 'PLAN_UPDATE') startsWithUpdate = true;
    if (!atStart) text += line.slice(cursor, index);
    cursor = index + token[0].length;
    if (atStart || /[ \t]$/.test(text)) cursor += /^[ \t]*/.exec(line.slice(cursor))?.[0].length || 0;
  }
  let end = line.length;
  if (streaming && !delimiterLength) {
    const start = line.lastIndexOf('[');
    if (start >= cursor && !escapedReplyToken(line, start)) {
      const pending = line.slice(start);
      if (pending.startsWith('[PLAN') && !pending.includes(']') && (
        ['[PLAN_GOAL]', '[PLAN_ITEM ', '[PLAN_UPDATE '].some((marker) => marker.startsWith(pending))
        || /^\[PLAN_(?:ITEM|UPDATE)[ \t][^\]\r\n]*$/.test(pending)
      )) end = start;
    }
  }
  return { line: text + line.slice(cursor, end), startsWithUpdate, delimiterLength };
}

function isPlanMarker(kind: string, attributes: string, atStart: boolean) {
  if (kind === 'PLAN_GOAL') return atStart && attributes === '';
  if (!/^(?:[ \t]+[a-zA-Z][a-zA-Z0-9_-]*="[^"]*")+[ \t]*$/.test(attributes)) return false;
  const fields = new Map([...attributes.matchAll(/([a-zA-Z][a-zA-Z0-9_-]*)="([^"]*)"/g)]
    .map((field) => [field[1].toLowerCase(), field[2].trim()]));
  return /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(fields.get('id') || '')
    && /^(pending|in_progress|completed|blocked)$/.test(fields.get('status') || '');
}

function escapedReplyToken(line: string, index: number) {
  let escapes = 0;
  while (line[index - escapes - 1] === '\\') escapes += 1;
  return escapes % 2 === 1;
}

export function orchestrationEventFiles(event: OrchestrationEvent): OrchestrationFile[] {
  const raw = event.data?.files;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name) return [];
    const mimeType = typeof record.mimeType === 'string' ? record.mimeType.trim() : '';
    const parsedSize = Number(record.size);
    const size = Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : 0;
    return [{ name, mimeType, size }];
  });
}

export function mergeOrchestrationFiles(...groups: Array<OrchestrationFile[] | undefined>): OrchestrationFile[] {
  const seen = new Set<string>();
  const out: OrchestrationFile[] = [];
  groups.forEach((group) => {
    (group || []).forEach((file) => {
      const name = stringsTrim(file.name);
      if (!name) return;
      const mimeType = stringsTrim(file.mimeType);
      const size = Number.isFinite(Number(file.size)) && Number(file.size) > 0 ? Number(file.size) : 0;
      const key = `${name}\u001f${mimeType}\u001f${size}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ name, mimeType, size });
    });
  });
  return out;
}

export function orchestrationRunFilesFromEvents(events: OrchestrationEvent[], runId: string): OrchestrationFile[] {
  return mergeOrchestrationFiles(
    ...events
      .filter((event) => event.runId === runId && event.kind === 'user.message')
      .map(orchestrationEventFiles)
  );
}

export function decodeEscapedLineBreaks(value: string) {
  if (/[\r\n]/.test(value)) return value;
  const escapedBreaks = value.match(/\\r\\n|\\n|\\r/g);
  if (!escapedBreaks || escapedBreaks.length < 2) return value;
  return value
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, '\t');
}

export function orchestrationCommandSummary(event: OrchestrationEvent) {
  const data = commandData(event);
  const command = stringsTrim(data.command);
  const output = stringsTrim(data.output);
  const fallback = stringsTrim(event.error || event.content || data.status || event.status || event.kind);
  if (command && output) return `${command}\n\n${output}`;
  return command || output || fallback;
}

export function isEmptyPagesReadFailureEvent(event: OrchestrationEvent) {
  if (!event.kind.startsWith('command.')) return false;
  const data = commandData(event);
  const command = stringsTrim(data.command);
  const output = data.output || '';
  const status = data.status || event.status || '';
  return (
    status.toLowerCase() === 'failed' &&
    command.startsWith('Read ') &&
    output.includes('Invalid pages parameter: ""') &&
    output.includes('Pages are 1-indexed')
  );
}

export function shouldShowOrchestrationStatus(event: OrchestrationEvent) {
  if (event.task && (event.kind === 'run.end' || event.kind === 'run.error' || event.kind === 'run.cancelled')) return false;
  if (event.kind === 'run.start' || event.kind === 'turn.start') return true;
  if (event.kind === 'run.conclusion') return false;
  if (event.kind === 'run.end') {
    const content = stringsTrim(event.content);
    return Boolean(event.error || (content && content !== 'Orchestration completed.'));
  }
  return event.kind === 'run.error' || event.kind === 'run.cancelled' || event.kind === 'run.canceling' || Boolean(event.error);
}

export function statusVisibleEvent(event: OrchestrationEvent, index: number, keySuffix = ''): OrchestrationVisibleEvent {
  return {
    type: 'status',
    key: `${orchestrationEventKey(event, index)}${keySuffix}`,
    runId: event.runId,
    kind: event.kind,
    role: event.role,
    cli: event.cli,
    ...orchestrationVisibleTaskMeta(event),
    turnId: event.turnId,
    content: orchestrationStatusContent(event),
    status: event.status,
    error: event.error,
    createdAt: event.createdAt,
    timelineOrder: event.timelineOrder,
    internalActivity: !event.error && (event.kind === 'run.start' || event.kind === 'turn.start') ? true : undefined,
  };
}

export function orchestrationStatusContent(event: OrchestrationEvent) {
  if (event.kind === 'run.conclusion') return bridgeConclusionContent(event);
  const content = stringsTrim(event.content);
  const error = stringsTrim(event.error);
  if ((event.kind === 'run.end' || event.kind === 'run.error') && content) return content;
  return error || content || stringsTrim(event.status) || event.kind;
}

export function applyOrchestrationEventToRun(run: OrchestrationRun, event: OrchestrationEvent): OrchestrationRun {
  const status = orchestrationRunStatusFromEvent(event);
  const updatedAt = Math.max(run.updatedAt || 0, event.createdAt || Math.floor(Date.now() / 1000));
  const next: OrchestrationRun = {
    ...run,
    updatedAt,
    error: event.error || run.error,
  };
  if (status) {
    next.status = status;
    if (!next.finishedAt && !activeOrchestrationStatus(status)) {
      next.finishedAt = event.createdAt || updatedAt;
    }
  }
  return next;
}

export function isNearBottom(element: HTMLElement, threshold = 120) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= threshold;
}

export async function copyText(value: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall back for WebViews or browsers that expose clipboard but deny it.
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);
  return copied;
}

export function waitForOpen(ws: WebSocket, timeout = 3000) {
  if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
  if (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
    return Promise.reject(new Error('WebSocket is disconnected'));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('WebSocket connection timed out'));
    }, timeout);
    const cleanup = () => {
      window.clearTimeout(timer);
      ws.removeEventListener('open', handleOpen);
      ws.removeEventListener('error', handleError);
      ws.removeEventListener('close', handleClose);
    };
    const handleOpen = () => {
      cleanup();
      resolve();
    };
    const handleError = () => {
      cleanup();
      reject(new Error('WebSocket connection failed'));
    };
    const handleClose = () => {
      cleanup();
      reject(new Error('WebSocket is disconnected'));
    };
    ws.addEventListener('open', handleOpen);
    ws.addEventListener('error', handleError);
    ws.addEventListener('close', handleClose);
  });
}

export function startWSHeartbeat(ws: WebSocket, sid?: string) {
  const send = () => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'heartbeat', sid, payload: { ts: Date.now() } }));
    }
  };
  send();
  const id = window.setInterval(send, 15000);
  return () => window.clearInterval(id);
}

export function defaultAgentID(agents: Agent[]) {
  return (agents.find((agent) => agent.online) || agents[0])?.id || '';
}

export function preferredAgentID(agents: Agent[], current: string) {
  const selected = agents.find((agent) => agent.id === current);
  // A selected endpoint remains useful for reading its persisted history while
  // offline. Only fall back when it no longer exists (for example, deletion).
  return selected?.id || defaultAgentID(agents);
}

export function orchestrationApprovalMode(agent?: Agent | null) {
  const caps = agent?.capabilities;
  if (!caps) return agent?.online ? 'unknown' : 'offline';
  if (caps.metadata?.approvalMode === 'strict-workspace') return 'strict-workspace';
  if (caps.approvalPolicy === 'never' && caps.sandbox === 'danger-full-access') return 'auto-execute';
  if (caps.metadata?.approvalMode === 'auto-execute') return 'auto-execute';
  return 'review-required';
}

export function orchestrationWorkerLabel(agent: Agent | null | undefined, t: UIText) {
  return t.manualOrchestration;
}

export function orchestrationCapability(agent: Agent | null | undefined, cli: 'claude' | 'codex' | 'antigravity') {
  return agent?.capabilities?.orchestration?.[cli];
}

export function normalizeOrchestrationWorkerPair(value?: string): WorkerPair {
	if (value === 'codex-codex' || value === 'claude-claude') return value;
	return 'claude-codex';
}

export function orchestrationCapabilityProblems(agent: Agent | null | undefined, t: UIText, workerPair: WorkerPair = 'claude-codex') {
  if (!agent) return [t.noBridgeConnected];
  if (!agent.online) return [t.agentOffline];
  if (bridgeVersionBefore(agent.version, [0, 3, 1])) return [t.bridgeUpdateRequired];
  if (orchestrationApprovalMode(agent) !== 'review-required') return [];
  const problems: string[] = [];
	const pair = normalizeOrchestrationWorkerPair(workerPair);
	const required = pair === 'codex-codex' ? ['codex'] : pair === 'claude-claude' ? ['claude'] : ['claude', 'codex'];
  if (required.includes('claude') && !orchestrationCapability(agent, 'claude')?.browserApproval) problems.push(t.claudeOrchestrationApprovalMissing);
  if (required.includes('codex') && !orchestrationCapability(agent, 'codex')?.browserApproval) problems.push(t.codexOrchestrationApprovalMissing);
  return problems;
}

function bridgeVersionBefore(value: string | undefined, minimum: [number, number, number]) {
  const match = value?.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) return false;
  const current = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (let index = 0; index < current.length; index += 1) {
    if (current[index] !== minimum[index]) return current[index] < minimum[index];
  }
  return false;
}

export const activeSessionByAgentStorageKey = 'codexBridge.activeSessionByAgent';

export function readActiveSessionByAgent(): Record<string, string> {
  try {
    const raw = localStorage.getItem(activeSessionByAgentStorageKey);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {};
  } catch {
    return {};
  }
}

export function rememberActiveSessionForAgent(agentId: string, sessionId: string) {
  if (!agentId || !sessionId) return;
  const current = readActiveSessionByAgent();
  current[agentId] = sessionId;
  localStorage.setItem(activeSessionByAgentStorageKey, JSON.stringify(current));
}

export function forgetActiveSessionForAgent(agentId: string, sessionId?: string) {
  if (!agentId) return;
  const current = readActiveSessionByAgent();
  if (!sessionId || current[agentId] === sessionId) {
    delete current[agentId];
    localStorage.setItem(activeSessionByAgentStorageKey, JSON.stringify(current));
  }
}

export function agentStatusClass(agent?: Agent) {
  return cn("h-2 w-2 rounded-full", agent?.online ? "bg-emerald-500" : "bg-muted-foreground");
}

export function escapeBasic(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch] || ch);
}

export type MarkdownTableAlignment = 'left' | 'center' | 'right';

export const markdownClasses = {
  codeBlock: 'my-3 overflow-x-auto rounded-lg border border-border bg-muted/70 p-3 text-xs leading-relaxed text-foreground dark:bg-[#0f172a] dark:text-slate-200 elegant-scrollbar',
  paragraph: 'my-2 first:mt-0 last:mb-0',
  tableWrap: 'my-3 overflow-x-auto rounded-lg border border-border elegant-scrollbar',
  table: 'w-full min-w-max border-collapse text-sm',
  tableHeadCell: 'border-b border-border bg-muted/70 px-3 py-2 text-left font-semibold text-foreground align-top',
  tableCell: 'border-border px-3 py-2 align-top text-foreground/90',
  list: 'my-3 space-y-1 pl-5',
  listItem: 'pl-1',
  taskListWrap: 'inline-flex items-start gap-2',
  taskCheckbox: 'mt-1 size-3 rounded border-border accent-primary',
  blockquote: 'my-3 border-l-2 border-border pl-3 text-muted-foreground',
  horizontalRule: 'my-4 border-t border-border',
  inlineCode: 'rounded bg-muted px-1 py-0.5 font-mono text-[0.92em]',
  inlineImage: 'mt-2 max-h-64 rounded-lg border border-border object-contain',
  inlineLink: 'font-medium underline decoration-border underline-offset-2 hover:text-foreground',
} as const;

export function markdownHeadingClass(level: number) {
  if (level <= 1) return 'my-3 text-base font-semibold leading-snug text-foreground';
  if (level === 2) return 'my-3 text-[15px] font-semibold leading-snug text-foreground';
  return 'my-2 text-sm font-semibold leading-snug text-foreground';
}

export function markdownTableAlignmentClass(alignment: MarkdownTableAlignment) {
  return alignment === 'right' ? 'text-right' : alignment === 'center' ? 'text-center' : 'text-left';
}

const maxMarkdownBlockDepth = 16;
const maxMarkdownInlineDepth = 16;
const unsafeMarkdownUrlCharPattern = /[\u0000-\u0020\u007F\s]/;
const safeMarkdownDataImagePattern = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/;

const inlineFenceInfoPrefixes = [
  'typescript',
  'javascript',
  'plaintext',
  'markdown',
  'isabelle',
  'dockerfile',
  'makefile',
  'python',
  'shell',
  'bash',
  'zsh',
  'json',
  'yaml',
  'html',
  'scss',
  'diff',
  'patch',
  'text',
  'lean4',
  'lean',
  'coq',
  'rocq',
  'tsx',
  'jsx',
  'txt',
  'css',
  'xml',
  'toml',
  'ini',
  'sql',
  'sh',
  'md',
  'py',
  'go',
  'rs',
].sort((a, b) => b.length - a.length);

export type MarkdownCodeBlock = { source: string; language: string; fileName?: string; filePath?: string };

export type MarkdownInlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; code: string }
  | { type: 'image'; alt: string; src: string }
  | { type: 'fileReference'; label: string; path: string }
  | { type: 'link'; href: string; children: MarkdownInlineNode[] }
  | { type: 'strong'; children: MarkdownInlineNode[] }
  | { type: 'del'; children: MarkdownInlineNode[] }
  | { type: 'em'; children: MarkdownInlineNode[] };

export type MarkdownListItemNode = {
  children: MarkdownInlineNode[];
  task?: { checked: boolean };
};

export type MarkdownBlockNode =
  | { type: 'code'; block: MarkdownCodeBlock }
  | { type: 'table'; alignments: MarkdownTableAlignment[]; headers: MarkdownInlineNode[][]; rows: MarkdownInlineNode[][][] }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInlineNode[] }
  | { type: 'hr' }
  | { type: 'blockquote'; children: MarkdownBlockNode[] }
  | { type: 'list'; ordered: boolean; items: MarkdownListItemNode[] }
  | { type: 'paragraph'; lines: MarkdownInlineNode[][] };

type MarkdownFenceOpen = Omit<MarkdownCodeBlock, 'source'> & {
  marker: string;
  inlineContent?: string;
};

const renderPlainMarkdownCode = ({ source, language, filePath }: MarkdownCodeBlock) => {
  const path = filePath ? `<p><code>${escapeBasic(filePath)}</code></p>` : '';
  return `${path}<pre class="${markdownClasses.codeBlock}"><code data-language="${escapeBasic(language)}">${escapeBasic(source)}</code></pre>`;
};

export function parseMarkdown(text: string, repairJoinedHeadings = true): MarkdownBlockNode[] {
  return parseMarkdownBlocks(text, repairJoinedHeadings, 0);
}

function parseMarkdownBlocks(text: string, repairJoinedHeadings: boolean, depth: number): MarkdownBlockNode[] {
  const parts = String(text || '').split(/(\r\n|\r|\n)/);
  const lines = parts.filter((_part, index) => index % 2 === 0);
  const lineBreaks = parts.filter((_part, index) => index % 2 === 1);
  const blocks: MarkdownBlockNode[] = [];
  let index = 0;

  while (index < lines.length) {
    if (isBlankLine(lines[index])) {
      index += 1;
      continue;
    }

    let fence = readMarkdownFenceOpen(lines[index]);
    let filePath: string | undefined;
    if (!fence) {
      const file = readMarkdownFileReference(lines[index]);
      if (file && file.label === file.fileName) {
        let next = index + 1;
        while (next < lines.length && isBlankLine(lines[next])) next += 1;
        const followingFence = readMarkdownFenceOpen(lines[next] ?? '');
        if (followingFence && (!followingFence.fileName || followingFence.fileName === file.fileName)) {
          fence = followingFence;
          filePath = file.path;
          index = next;
        }
      }
    }
    if (fence) {
      const fileName = fence.fileName || readPrecedingMarkdownFileName(lines, index);
      const codeParts: string[] = [];
      if (fence.inlineContent) codeParts.push(fence.inlineContent, lineBreaks[index] || '');
      index += 1;
      while (index < lines.length) {
        if (isMarkdownFenceClose(lines[index], fence.marker)) {
          index += 1;
          break;
        }
        const joinedClose = readJoinedMarkdownFenceClose(lines, index, fence.marker);
        if (joinedClose !== undefined) {
          codeParts.push(joinedClose);
          index += 1;
          break;
        }
        codeParts.push(lines[index], lineBreaks[index] || '');
        index += 1;
      }
      const source = codeParts.join('');
      blocks.push({
        type: 'code',
        block: { source, language: markdownCodeLanguage(fence.language, fileName, source), fileName, filePath },
      });
      continue;
    }

    const table = readMarkdownTable(lines, index);
    if (table) {
      blocks.push(buildMarkdownTableNode(table));
      index = table.nextIndex;
      continue;
    }

    const heading = lines[index].match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      blocks.push(buildMarkdownHeadingNode(heading[1].length, heading[2]));
      index += 1;
      continue;
    }

    if (isHorizontalRule(lines[index])) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    if (depth < maxMarkdownBlockDepth && /^\s{0,3}>\s?/.test(lines[index])) {
      const quoteLines: string[] = [];
      while (index < lines.length && (/^\s{0,3}>\s?/.test(lines[index]) || isBlankLine(lines[index]))) {
        quoteLines.push(lines[index].replace(/^\s{0,3}>[ \t]?/, ''), lineBreaks[index] || '');
        index += 1;
      }
      blocks.push({
        type: 'blockquote',
        children: parseMarkdownBlocks(quoteLines.join(''), false, depth + 1),
      });
      continue;
    }

    const list = readMarkdownList(lines, index);
    if (list) {
      blocks.push(buildMarkdownListNode(list));
      index = list.nextIndex;
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length && !isBlankLine(lines[index]) && !startsMarkdownBlock(lines, index, depth)) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    if (paragraphLines.length > 0) {
      blocks.push(...buildMarkdownParagraphNodes(paragraphLines, repairJoinedHeadings));
      continue;
    }

    blocks.push({ type: 'paragraph', lines: [parseInlineMarkdown(lines[index])] });
    index += 1;
  }

  return blocks;
}

export function renderMarkdown(text: string, renderCodeBlock = renderPlainMarkdownCode, repairJoinedHeadings = true) {
  return serializeMarkdownBlocks(parseMarkdown(text, repairJoinedHeadings), renderCodeBlock);
}

export function parseInlineMarkdown(text: string): MarkdownInlineNode[] {
  return parseInlineNodes(String(text || ''), 0, true);
}

export function renderInlineMarkdown(text: string) {
  return serializeMarkdownInline(parseInlineMarkdown(text));
}

function serializeMarkdownBlocks(
  blocks: MarkdownBlockNode[],
  renderCodeBlock: (block: MarkdownCodeBlock) => string,
): string {
  return blocks.map((block) => {
    switch (block.type) {
      case 'code':
        return renderCodeBlock(block.block);
      case 'table': {
        const headerCells = block.headers.map((cell, index) => (
          `<th class="${markdownClasses.tableHeadCell} ${markdownTableAlignmentClass(block.alignments[index] || 'left')}">${serializeMarkdownInline(cell)}</th>`
        ));
        const bodyRows = block.rows.map((row, rowIndex) => {
          const cellClass = rowIndex === block.rows.length - 1 ? markdownClasses.tableCell : `${markdownClasses.tableCell} border-b`;
          const cells = row.map((cell, colIndex) => (
            `<td class="${cellClass} ${markdownTableAlignmentClass(block.alignments[colIndex] || 'left')}">${serializeMarkdownInline(cell)}</td>`
          ));
          return `<tr>${cells.join('')}</tr>`;
        }).join('');
        return `<div class="${markdownClasses.tableWrap}"><table class="${markdownClasses.table}"><thead><tr>${headerCells.join('')}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
      }
      case 'heading':
        return `<h${block.level} class="${markdownHeadingClass(block.level)}">${serializeMarkdownInline(block.children)}</h${block.level}>`;
      case 'hr':
        return `<hr class="${markdownClasses.horizontalRule}" />`;
      case 'blockquote':
        return `<blockquote class="${markdownClasses.blockquote}">${serializeMarkdownBlocks(block.children, renderCodeBlock)}</blockquote>`;
      case 'list': {
        const tag = block.ordered ? 'ol' : 'ul';
        const markerClass = block.ordered ? 'list-decimal' : 'list-disc';
        const items = block.items.map((item) => {
          if (item.task) {
            const checked = item.task.checked ? ' checked' : '';
            return `<li class="${markdownClasses.listItem}"><span class="${markdownClasses.taskListWrap}"><input type="checkbox" disabled${checked} class="${markdownClasses.taskCheckbox}" /> <span>${serializeMarkdownInline(item.children)}</span></span></li>`;
          }
          return `<li class="${markdownClasses.listItem}">${serializeMarkdownInline(item.children)}</li>`;
        }).join('');
        return `<${tag} class="${markdownClasses.list} ${markerClass}">${items}</${tag}>`;
      }
      case 'paragraph':
        return `<p class="${markdownClasses.paragraph}">${block.lines.map(serializeMarkdownInline).join('<br />')}</p>`;
    }
  }).join('');
}

function serializeMarkdownInline(nodes: MarkdownInlineNode[]): string {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text':
        return escapeBasic(node.text);
      case 'code':
        return `<code class="${markdownClasses.inlineCode}">${escapeBasic(node.code)}</code>`;
      case 'image':
        return `<img alt="${escapeBasic(node.alt)}" src="${escapeBasic(node.src)}" class="${markdownClasses.inlineImage}" />`;
      case 'fileReference':
        return `<span class="markdown-file-reference"><code>${escapeBasic(node.label)}</code><code>${escapeBasic(node.path)}</code></span>`;
      case 'link':
        return `<a href="${escapeBasic(node.href)}" target="_blank" rel="noreferrer" class="${markdownClasses.inlineLink}">${serializeMarkdownInline(node.children)}</a>`;
      case 'strong':
        return `<strong>${serializeMarkdownInline(node.children)}</strong>`;
      case 'del':
        return `<del>${serializeMarkdownInline(node.children)}</del>`;
      case 'em':
        return `<em>${serializeMarkdownInline(node.children)}</em>`;
    }
  }).join('');
}

function pushInlineText(nodes: MarkdownInlineNode[], chunk: string) {
  if (!chunk) return;
  const last = nodes[nodes.length - 1];
  if (last?.type === 'text') {
    last.text += chunk;
    return;
  }
  nodes.push({ type: 'text', text: chunk });
}

function isSafeMarkdownHttpUrl(value: string): boolean {
  if (!value || unsafeMarkdownUrlCharPattern.test(value) || !/^https?:\/\//i.test(value)) return false;
  if (typeof URL !== 'function') {
    return /^https?:\/\/[^/\s?#]+(?:[/?#][^\s]*)?$/i.test(value);
  }
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isSafeMarkdownImageUrl(value: string): boolean {
  if (!value || unsafeMarkdownUrlCharPattern.test(value)) return false;
  if (safeMarkdownDataImagePattern.test(value)) return true;
  if (/^blob:/i.test(value)) {
    const rest = value.slice(5);
    if (!rest) return false;
    if (typeof URL !== 'function') return /^[^)\s]+$/.test(rest);
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'blob:' && Boolean(parsed.pathname);
    } catch {
      return false;
    }
  }
  return isSafeMarkdownHttpUrl(value);
}

type InlineScanMemo = {
  codeCloseMatches: Map<number, number> | null;
  noSingleClose: Record<'*' | '_', { from: number; until: number }>;
  bracketMatches: Map<number, number> | null;
  parenMatches: Map<number, number> | null;
  bracketSpanEnd: Map<number, number>;
};

function createInlineScanMemo(): InlineScanMemo {
  return {
    codeCloseMatches: null,
    noSingleClose: {
      '*': { from: -1, until: -1 },
      _: { from: -1, until: -1 },
    },
    bracketMatches: null,
    parenMatches: null,
    bracketSpanEnd: new Map<number, number>(),
  };
}

function getInlineCodeCloseMatches(text: string, memo: InlineScanMemo): Map<number, number> {
  if (memo.codeCloseMatches) return memo.codeCloseMatches;
  const matches = new Map<number, number>();
  let nextTick = -1;
  for (let pos = text.length - 1; pos >= 0; pos -= 1) {
    const ch = text[pos];
    if (ch === '\n' || ch === '\r') {
      nextTick = -1;
      continue;
    }
    if (ch === '`') {
      if (nextTick > pos + 1) {
        matches.set(pos, nextTick);
      }
      nextTick = pos;
    }
  }
  memo.codeCloseMatches = matches;
  return matches;
}

function findInlineCodeClose(text: string, openIndex: number, memo: InlineScanMemo): number {
  const closePos = getInlineCodeCloseMatches(text, memo).get(openIndex);
  return closePos === undefined ? -1 : closePos;
}

function getInlineBracketMatches(text: string, memo: InlineScanMemo): Map<number, number> {
  if (memo.bracketMatches) return memo.bracketMatches;
  const matches = new Map<number, number>();
  const stack: number[] = [];
  for (let pos = 0; pos < text.length; pos += 1) {
    const ch = text[pos];
    if (ch === '\n' || ch === '\r') {
      stack.length = 0;
      continue;
    }
    if (ch === '`') {
      const closeTick = findInlineCodeClose(text, pos, memo);
      if (closeTick !== -1) {
        pos = closeTick;
        continue;
      }
    }
    if (ch === '[') {
      stack.push(pos);
    } else if (ch === ']' && stack.length > 0) {
      const openPos = stack.pop()!;
      matches.set(openPos, pos);
    }
  }
  memo.bracketMatches = matches;
  return matches;
}

function getInlineParenMatches(text: string, memo: InlineScanMemo): Map<number, number> {
  if (memo.parenMatches) return memo.parenMatches;
  const matches = new Map<number, number>();
  const stack: number[] = [];
  for (let pos = 0; pos < text.length; pos += 1) {
    const ch = text[pos];
    if (ch === '\n' || ch === '\r') {
      stack.length = 0;
      continue;
    }
    if (ch === '(') {
      stack.push(pos);
    } else if (ch === ')' && stack.length > 0) {
      const openPos = stack.pop()!;
      matches.set(openPos, pos);
    }
  }
  memo.parenMatches = matches;
  return matches;
}

function findInlineClosingBracket(
  text: string,
  openBracketIndex: number,
  allowEmpty: boolean,
  memo: InlineScanMemo,
): number {
  const closePos = getInlineBracketMatches(text, memo).get(openBracketIndex);
  if (closePos === undefined) return -1;
  return allowEmpty || closePos > openBracketIndex + 1 ? closePos : -1;
}

function findInlineClosingParen(
  text: string,
  openParenIndex: number,
  memo: InlineScanMemo,
): number {
  const closePos = getInlineParenMatches(text, memo).get(openParenIndex);
  return closePos === undefined ? -1 : closePos;
}

function trySkipInlineBracketSpan(text: string, index: number, memo: InlineScanMemo): number {
  const cached = memo.bracketSpanEnd.get(index);
  if (cached !== undefined) return cached;
  const isImage = text[index] === '!' && text[index + 1] === '[';
  const openBracket = isImage ? index + 1 : index;
  if (text[openBracket] !== '[') {
    memo.bracketSpanEnd.set(index, -1);
    return -1;
  }
  const closeBracket = findInlineClosingBracket(text, openBracket, isImage, memo);
  if (closeBracket === -1 || text[closeBracket + 1] !== '(') {
    memo.bracketSpanEnd.set(index, -1);
    return -1;
  }
  const closeParen = findInlineClosingParen(text, closeBracket + 1, memo);
  if (closeParen === -1) {
    memo.bracketSpanEnd.set(index, -1);
    return -1;
  }
  const target = text.slice(closeBracket + 2, closeParen);
  const valid = isImage
    ? isSafeMarkdownImageUrl(target)
    : isMarkdownWorkspacePath(target) || isSafeMarkdownHttpUrl(target);
  const result = valid ? closeParen + 1 : -1;
  memo.bracketSpanEnd.set(index, result);
  return result;
}

function findClosingDoubleDelimiter(
  text: string,
  openIndex: number,
  delim: '**' | '__' | '~~',
  memo: InlineScanMemo,
): number {
  const ch = delim[0];
  for (let pos = openIndex + 2; pos + 1 < text.length; pos += 1) {
    if (text[pos] === '`') {
      const closeTick = findInlineCodeClose(text, pos, memo);
      if (closeTick !== -1) {
        pos = closeTick;
        continue;
      }
    }
    if (text[pos] === '[' || (text[pos] === '!' && text[pos + 1] === '[')) {
      const skipped = trySkipInlineBracketSpan(text, pos, memo);
      if (skipped !== -1) {
        pos = skipped - 1;
        continue;
      }
    }
    if (text[pos] === ch && text[pos + 1] === ch) {
      let closePos = pos;
      if (delim !== '~~' && text[openIndex + 2] === ch && text[closePos + 2] === ch && text[closePos + 3] !== ch) {
        closePos += 1;
      }
      if (closePos > openIndex + 2 && !/\s/.test(text[closePos - 1])) {
        if (delim === '__') {
          const after = closePos + 2 < text.length ? text[closePos + 2] : '';
          if (/\w/.test(after) || after === '_') continue;
        }
        return closePos;
      }
    }
  }
  return -1;
}

function findClosingSingleDelimiter(
  text: string,
  openIndex: number,
  ch: '*' | '_',
  memo: InlineScanMemo,
): number {
  const cachedMiss = memo.noSingleClose[ch];
  if (openIndex >= cachedMiss.from && openIndex < cachedMiss.until) return -1;
  for (let pos = openIndex + 1; pos < text.length; pos += 1) {
    const current = text[pos];
    if (current === '\n' || current === '\r') {
      memo.noSingleClose[ch] = { from: openIndex, until: pos };
      return -1;
    }
    if (current === '`') {
      const closeTick = findInlineCodeClose(text, pos, memo);
      if (closeTick !== -1) {
        pos = closeTick;
        continue;
      }
    }
    if (current === '[' || (current === '!' && text[pos + 1] === '[')) {
      const skipped = trySkipInlineBracketSpan(text, pos, memo);
      if (skipped !== -1) {
        pos = skipped - 1;
        continue;
      }
    }
    if (current === ch) {
      if (text[pos + 1] === ch) {
        while (pos + 1 < text.length && text[pos + 1] === ch) pos += 1;
        continue;
      }
      if (pos > openIndex + 1 && !/\s/.test(text[pos - 1])) {
        const after = pos + 1 < text.length ? text[pos + 1] : '';
        if (!after || !/\w/.test(after)) return pos;
      }
    }
  }
  memo.noSingleClose[ch] = { from: openIndex, until: text.length };
  return -1;
}

function parseInlineNodes(text: string, depth: number, allowLinks: boolean): MarkdownInlineNode[] {
  if (!text) return [];
  if (depth >= maxMarkdownInlineDepth) return [{ type: 'text', text }];

  const nodes: MarkdownInlineNode[] = [];
  const memo = createInlineScanMemo();
  const noClosingDelimiter = new Set<string>();
  let index = 0;

  while (index < text.length) {
    const ch = text[index];

    if (ch === '`') {
      const closeTick = findInlineCodeClose(text, index, memo);
      if (closeTick !== -1) {
        nodes.push({ type: 'code', code: text.slice(index + 1, closeTick) });
        index = closeTick + 1;
        continue;
      }
      pushInlineText(nodes, ch);
      index += 1;
      continue;
    }

    if (ch === '!' && text[index + 1] === '[') {
      const closeBracket = findInlineClosingBracket(text, index + 1, true, memo);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = findInlineClosingParen(text, closeBracket + 1, memo);
        if (closeParen !== -1) {
          const alt = text.slice(index + 2, closeBracket);
          const src = text.slice(closeBracket + 2, closeParen);
          if (isSafeMarkdownImageUrl(src)) {
            nodes.push({ type: 'image', alt, src });
            index = closeParen + 1;
            continue;
          }
          if (!alt.includes('[')) {
            pushInlineText(nodes, text.slice(index, closeParen + 1));
            index = closeParen + 1;
            continue;
          }
        }
      }
      pushInlineText(nodes, ch);
      index += 1;
      continue;
    }

    if (ch === '[') {
      const closeBracket = findInlineClosingBracket(text, index, false, memo);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = findInlineClosingParen(text, closeBracket + 1, memo);
        if (closeParen !== -1) {
          const rawLabel = text.slice(index + 1, closeBracket);
          const rawTarget = text.slice(closeBracket + 2, closeParen);
          if (isMarkdownWorkspacePath(rawTarget)) {
            nodes.push({
              type: 'fileReference',
              label: rawLabel.replace(/^`([^`]+)`$/, '$1'),
              path: rawTarget,
            });
            index = closeParen + 1;
            continue;
          }
          if (allowLinks && isSafeMarkdownHttpUrl(rawTarget)) {
            nodes.push({
              type: 'link',
              href: rawTarget,
              children: parseInlineNodes(rawLabel, depth + 1, false),
            });
            index = closeParen + 1;
            continue;
          }
          if (!rawLabel.includes('[')) {
            pushInlineText(nodes, text.slice(index, closeParen + 1));
            index = closeParen + 1;
            continue;
          }
        }
      }
      pushInlineText(nodes, ch);
      index += 1;
      continue;
    }

    if ((ch === '*' || ch === '_' || ch === '~') && text[index + 1] === ch) {
      const delim = `${ch}${ch}` as '**' | '__' | '~~';
      const prev = index > 0 ? text[index - 1] : '';
      const validOpenBoundary = delim !== '__' || (!/\w/.test(prev) && prev !== '_');
      if (
        validOpenBoundary
        && !noClosingDelimiter.has(delim)
        && index + 2 < text.length
        && !/\s/.test(text[index + 2])
      ) {
        const closePos = findClosingDoubleDelimiter(text, index, delim, memo);
        if (closePos !== -1) {
          const children = parseInlineNodes(text.slice(index + 2, closePos), depth + 1, allowLinks);
          nodes.push({ type: delim === '~~' ? 'del' : 'strong', children });
          index = closePos + 2;
          continue;
        }
        noClosingDelimiter.add(delim);
      }
      pushInlineText(nodes, ch);
      index += 1;
      continue;
    }

    if (ch === '*' || ch === '_') {
      const prev = index > 0 ? text[index - 1] : '';
      if (
        (!prev || (!/\w/.test(prev) && prev !== ch))
        && text[index + 1] !== ch
        && index + 1 < text.length
        && !/\s/.test(text[index + 1])
      ) {
        const closePos = findClosingSingleDelimiter(text, index, ch, memo);
        if (closePos !== -1) {
          const children = parseInlineNodes(text.slice(index + 1, closePos), depth + 1, allowLinks);
          nodes.push({ type: 'em', children });
          index = closePos + 1;
          continue;
        }
      }
      pushInlineText(nodes, ch);
      index += 1;
      continue;
    }

    pushInlineText(nodes, ch);
    index += 1;
  }

  return nodes;
}

function buildMarkdownHeadingNode(level: number, title: string): MarkdownBlockNode {
  const clamped = Math.min(6, Math.max(1, level)) as 1 | 2 | 3 | 4 | 5 | 6;
  return { type: 'heading', level: clamped, children: parseInlineMarkdown(title) };
}

function buildMarkdownParagraphNodes(lines: string[], repairJoinedHeadings: boolean): MarkdownBlockNode[] {
  const blocks: MarkdownBlockNode[] = [];
  let prose: string[] = [];
  const appendProse = () => {
    if (prose.length) {
      blocks.push({ type: 'paragraph', lines: prose.map((line) => parseInlineMarkdown(line)) });
    }
    prose = [];
  };
  for (const line of lines) {
    const joined = repairJoinedHeadings && readJoinedMarkdownHeading(line);
    if (!joined) {
      prose.push(line);
      continue;
    }
    prose.push(joined.before);
    appendProse();
    blocks.push(buildMarkdownHeadingNode(joined.level, joined.title));
    if (joined.after) prose.push(joined.after);
  }
  appendProse();
  return blocks;
}

function readJoinedMarkdownHeading(line: string) {
  // Historical agent output can join a fixed section heading onto the preceding sentence.
  const match = line.match(/^(.+?[。！？!?\.])[ \t]*(#{2,4})[ \t]+(最终测试结果|最终结论|最终代码|验证结果|Final (?:verification|conclusion|code)(?=[ \t:]|$))(.*)$/i);
  if (!match) return;
  const [, before, hashes, title, remaining] = match;
  // Do not interpret hash signs inside inline code or within a referenced URL.
  const remainingBackticks = before.replace(/(?<!\\)(`+)[^`]+\1(?!`)/g, '');
  if (/(?<!\\)`/.test(remainingBackticks) || /\]\([^)]*$/.test(before) || /^(?:与|和|及|的|、|（)/.test(remaining)) return;
  return { before, level: hashes.length, title, after: remaining.trimStart().replace(/^[：:][ \t]*/, '') };
}

function isBlankLine(line: string) {
  return /^\s*$/.test(line);
}

function isHorizontalRule(line: string) {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function readMarkdownFenceOpen(line: string): MarkdownFenceOpen | null {
  const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if (!fence) return null;
  const [, marker, info] = fence;
  const value = info.trimStart();
  if (marker.startsWith('`') && value.includes('`')) return null;
  if (!value.trim()) return { marker, language: '' };

  // Older transcripts sometimes joined the Isabelle info string to its first command.
  if (/^isabelletheory\s/i.test(value)) {
    return { marker, language: 'isabelle', inlineContent: value.slice('isabelle'.length) };
  }

  const metadata = value.match(/^([A-Za-z0-9_.+#-]+)(?:[ \t]+(.*))?$/);
  if (metadata) {
    const fileAttribute = metadata[2]?.trim();
    const fileMatch = fileAttribute?.match(/^(?:(title|filename)=)?(?:"([^"]+)"|'([^']+)'|([^\s]+))$/);
    const fileName = fileMatch?.[2] || fileMatch?.[3] || fileMatch?.[4];
    const infoName = !fileAttribute && metadata[1].includes('.') && markdownFileLanguage(metadata[1]) ? metadata[1] : undefined;
    const specifiedFile = fileName && (fileMatch?.[1] || markdownFileLanguage(fileName) || fileName === 'ROOT');
    return { marker, language: infoName ? '' : metadata[1], fileName: infoName || (specifiedFile ? fileName : undefined) };
  }
  const language = inlineFenceInfoPrefixes.find((prefix) => value.toLowerCase().startsWith(prefix)) || '';
  return { marker, language, inlineContent: value.slice(language.length) };
}

function isMarkdownFenceClose(line: string, marker: string) {
  const closing = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
  return Boolean(closing && closing[0] === marker[0] && closing.length >= marker.length);
}

function readJoinedMarkdownFenceClose(lines: string[], index: number, marker: string) {
  const line = lines[index].trimEnd();
  if (!line.endsWith(marker) || !isBlankLine(lines[index + 1] ?? '')) return;
  const code = line.slice(0, -marker.length);
  if (!code.trim() || code.endsWith('\\') || code.endsWith(marker[0])) return;
  let next = index + 2;
  while (next < lines.length && isBlankLine(lines[next])) next += 1;
  // A clear Markdown heading after a blank line is required for legacy records.
  if (!/^ {0,3}#{1,6}[ \t]+\S/.test(lines[next] ?? '')) return;
  for (let after = next + 1; after < lines.length; after += 1) {
    if (isMarkdownFenceClose(lines[after], marker)) return;
    const nextOpen = readMarkdownFenceOpen(lines[after]);
    if (nextOpen?.language && nextOpen.marker[0] === marker[0]) break;
  }
  return code;
}

function isMarkdownWorkspacePath(path: string) {
  return /^(?:\/(?!\/)|~\/|\.\.?\/|[A-Za-z]:[\\/])\S/.test(path);
}

function readPrecedingMarkdownFileName(lines: string[], index: number) {
  let previous = index - 1;
  while (previous >= 0 && isBlankLine(lines[previous])) previous -= 1;
  return readMarkdownFileReference(lines[previous] ?? '')?.fileName;
}

function readMarkdownFileReference(line: string) {
  const match = line.match(/^ {0,3}(?:#{1,6}\s+)?\[([^\]]+)\]\(([^)]+)\)[ \t]*$/);
  if (!match || !isMarkdownWorkspacePath(match[2])) return;
  const fileName = match[2].split(/[\\/]/).pop();
  if (fileName) return { label: match[1].replace(/^`([^`]+)`$/, '$1'), path: match[2], fileName };
}

const extensionLanguages: Readonly<Record<string, string>> = {
  thy: 'isabelle', lean: 'lean', py: 'python', pyi: 'python', ts: 'typescript', tsx: 'tsx', js: 'javascript',
  jsx: 'jsx', mjs: 'javascript', cjs: 'javascript', go: 'go', rs: 'rust', sh: 'bash', bash: 'bash', zsh: 'bash',
  json: 'json', yaml: 'yaml', yml: 'yaml', md: 'markdown', css: 'css', html: 'html', xml: 'xml', svg: 'svg',
  sql: 'sql', rb: 'ruby', java: 'java', kt: 'kotlin', kts: 'kotlin', cs: 'csharp', c: 'c', cpp: 'cpp',
  cc: 'cpp', cxx: 'cpp', hpp: 'cpp', lua: 'lua', diff: 'diff', patch: 'diff',
};

function markdownFileLanguage(path?: string) {
  const fileName = path?.split(/[\\/]/).pop() || '';
  if (fileName === 'Dockerfile') return 'dockerfile';
  if (/^(?:GNUmakefile|[Mm]akefile)$/.test(fileName)) return 'makefile';
  const extension = fileName.match(/\.([A-Za-z0-9]+)$/)?.[1].toLowerCase();
  return extension && Object.prototype.hasOwnProperty.call(extensionLanguages, extension) ? extensionLanguages[extension] : '';
}

function markdownCodeLanguage(language: string, fileName: string | undefined, source: string) {
  if (language && !/^(?:plain(?:text)?|text|txt)$/i.test(language)) return language;
  const fileLanguage = markdownFileLanguage(fileName);
  if (fileLanguage) return fileLanguage;

  const start = source.trimStart();
  if (/^session[ \t]+[\w'."-]+[ \t]*=[ \t]*[\w'."-]+[ \t]*\+[ \t]*(?:\r?\n|$)/.test(start)
      && /^\s*(?:theories|options|directories|sessions)\b/m.test(start)) return 'isabelle';
  if (/^theory[ \t]+[\w'."-]+\s+imports\s+[^\r\n]+\s+begin\b/.test(start)) return 'isabelle';
  if (/^(?:private[ \t]+)?(?:theorem|lemma|example)\b[^\r\n]*:=[ \t]*by\b/.test(start)) return 'lean';
  if (/^(?:(?:From[ \t]+[\w.]+[ \t]+)?Require[ \t]+(?:Import|Export)[ \t]+|(?:Theorem|Lemma|Example)[ \t]+\w+[ \t]*:)/.test(start)
      && /^\s*(?:Proof|Qed|Defined)\.[ \t]*$/m.test(start)) return 'coq';
  if (/^#![^\r\n]*\b(?:bash|zsh|sh)(?:[ \t]|\r?\n|$)/.test(start)) return 'bash';
  if (/^#![^\r\n]*\bpython(?:3(?:\.\d+)?)?(?:[ \t]|\r?\n|$)/.test(start)) return 'python';
  if (/^package[ \t]+\w+[ \t]*\r?\n/.test(start) && /^func[ \t]+(?:\w+|\()/m.test(start)) return 'go';
  return '';
}

function startsMarkdownBlock(lines: string[], index: number, depth = 0) {
  const line = lines[index];
  return Boolean(readMarkdownFenceOpen(line))
    || Boolean(readMarkdownTable(lines, index))
    || /^\s{0,3}#{1,6}\s+/.test(line)
    || isHorizontalRule(line)
    || (depth < maxMarkdownBlockDepth && /^\s{0,3}>\s?/.test(line))
    || /^\s{0,3}(?:[-+*])\s+/.test(line)
    || /^\s{0,3}\d+[.)]\s+/.test(line);
}

type MarkdownTable = {
  alignments: MarkdownTableAlignment[];
  headers: string[];
  nextIndex: number;
  rows: string[][];
};

function readMarkdownTable(lines: string[], index: number): MarkdownTable | null {
  if (index + 1 >= lines.length || !hasUnescapedPipe(lines[index])) return null;
  const delimiterCells = splitMarkdownTableRow(lines[index + 1]);
  if (delimiterCells.length < 2 || !delimiterCells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))) return null;

  const headers = splitMarkdownTableRow(lines[index]);
  if (headers.length < 2) return null;

  const rows: string[][] = [];
  let nextIndex = index + 2;
  while (nextIndex < lines.length && hasUnescapedPipe(lines[nextIndex]) && !isBlankLine(lines[nextIndex])) {
    if (splitMarkdownTableRow(lines[nextIndex]).every((cell) => /^:?-{3,}:?$/.test(cell.trim()))) break;
    rows.push(splitMarkdownTableRow(lines[nextIndex]));
    nextIndex += 1;
  }

  return {
    alignments: delimiterCells.map(markdownTableAlignment),
    headers,
    rows,
    nextIndex,
  };
}

function buildMarkdownTableNode(table: MarkdownTable): Extract<MarkdownBlockNode, { type: 'table' }> {
  const columnCount = Math.max(table.headers.length, table.alignments.length, ...table.rows.map((row) => row.length));
  const alignments = Array.from({ length: columnCount }, (_value, index) => table.alignments[index] || 'left');
  const headers = Array.from({ length: columnCount }, (_value, index) => parseInlineMarkdown((table.headers[index] || '').trim()));
  const rows = table.rows.map((row) => (
    Array.from({ length: columnCount }, (_value, index) => parseInlineMarkdown((row[index] || '').trim()))
  ));
  return { type: 'table', alignments, headers, rows };
}

function markdownTableAlignment(cell: string): MarkdownTableAlignment {
  const trimmed = cell.trim();
  if (trimmed.startsWith(':') && trimmed.endsWith(':')) return 'center';
  if (trimmed.endsWith(':')) return 'right';
  return 'left';
}

function hasUnescapedPipe(line: string) {
  let inCode = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const previous = index > 0 ? line[index - 1] : '';
    if (char === '`' && previous !== '\\') inCode = !inCode;
    if (char === '|' && previous !== '\\' && !inCode) return true;
  }
  return false;
}

function splitMarkdownTableRow(line: string) {
  const cells: string[] = [];
  let current = '';
  let inCode = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = index + 1 < line.length ? line[index + 1] : '';

    if (char === '\\' && next === '|') {
      current += '|';
      index += 1;
      continue;
    }
    if (char === '`') {
      inCode = !inCode;
      current += char;
      continue;
    }
    if (char === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());

  if (line.trimStart().startsWith('|') && cells[0] === '') cells.shift();
  if (line.trimEnd().endsWith('|') && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

type MarkdownList = {
  items: string[];
  nextIndex: number;
  ordered: boolean;
};

function readMarkdownList(lines: string[], index: number): MarkdownList | null {
  const firstOrdered = /^\s{0,3}\d+[.)]\s+/.test(lines[index]);
  const firstUnordered = /^\s{0,3}[-+*]\s+/.test(lines[index]);
  if (!firstOrdered && !firstUnordered) return null;

  const items: string[] = [];
  let nextIndex = index;
  const itemPattern = firstOrdered ? /^\s{0,3}\d+[.)]\s+(.+)$/ : /^\s{0,3}[-+*]\s+(.+)$/;
  while (nextIndex < lines.length) {
    const item = lines[nextIndex].match(itemPattern);
    if (!item) break;
    items.push(item[1]);
    nextIndex += 1;
  }

  return { items, nextIndex, ordered: firstOrdered };
}

function buildMarkdownListNode(list: MarkdownList): Extract<MarkdownBlockNode, { type: 'list' }> {
  return {
    type: 'list',
    ordered: list.ordered,
    items: list.items.map((item) => {
      const task = item.match(/^\[( |x|X)\]\s+(.+)$/);
      if (!task) return { children: parseInlineMarkdown(item) };
      return {
        children: parseInlineMarkdown(task[2]),
        task: { checked: task[1].toLowerCase() === 'x' },
      };
    }),
  };
}

export function readImageAttachment(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Only image files can be uploaded'));
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('Image must be 8 MB or smaller'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const value = String(reader.result || '');
      const comma = value.indexOf(',');
      resolve({
        id: newID('att'),
        name: file.name,
        mimeType: file.type,
        size: file.size,
        data: comma === -1 ? value : value.slice(comma + 1),
        previewUrl: URL.createObjectURL(file),
      });
    };
    reader.readAsDataURL(file);
  });
}

export function readUploadAttachment(file: File): Promise<UploadAttachment> {
  return new Promise((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('Each file must be 8 MB or smaller'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.onload = () => {
      const value = String(reader.result || '');
      const comma = value.indexOf(',');
      resolve({
        id: newID('file'),
        name: file.name,
        mimeType: inferredUploadMimeType(file),
        size: file.size,
        data: comma === -1 ? value : value.slice(comma + 1),
      });
    };
    reader.readAsDataURL(file);
  });
}

export function formatBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export const orchestrationArchiveMimeTypes = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-tar',
  'application/gzip',
  'application/x-gzip',
  'application/x-bzip2',
  'application/x-xz',
  'application/x-7z-compressed',
  'application/vnd.rar',
  'application/x-rar-compressed',
]);

export const orchestrationArchiveExtensions = [
  '.zip',
  '.tar',
  '.tar.gz',
  '.tgz',
  '.gz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
];

export function inferredUploadMimeType(file: File) {
  const browserType = stringsTrim(file.type);
  if (browserType && browserType !== 'application/octet-stream') return browserType;
  const name = file.name.toLowerCase();
  if (name.endsWith('.tar.gz') || name.endsWith('.tgz')) return 'application/gzip';
  if (name.endsWith('.zip')) return 'application/zip';
  if (name.endsWith('.tar')) return 'application/x-tar';
  if (name.endsWith('.gz')) return 'application/gzip';
  if (name.endsWith('.bz2')) return 'application/x-bzip2';
  if (name.endsWith('.xz')) return 'application/x-xz';
  if (name.endsWith('.7z')) return 'application/x-7z-compressed';
  if (name.endsWith('.rar')) return 'application/vnd.rar';
  return browserType || 'application/octet-stream';
}

export function isArchiveUpload(file: Pick<OrchestrationFile, 'name' | 'mimeType'>) {
  const mimeType = stringsTrim(file.mimeType).toLowerCase();
  const name = file.name.toLowerCase();
  return orchestrationArchiveMimeTypes.has(mimeType) || orchestrationArchiveExtensions.some((ext) => name.endsWith(ext));
}
