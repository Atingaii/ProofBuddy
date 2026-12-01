import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Folder,
  FolderKanban,
  GitBranch,
  GitCommitHorizontal,
  HelpCircle,
  Inbox,
  Info,
  MessageSquare,
  PackageCheck,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { Agent, UserAccount } from '../lib/types';
import type { Language } from '../lib/i18n';
import {
  buildActionInboxItems,
  buildInboxRunPath,
  emptyActionInboxSnapshot,
  fetchActionInbox,
  fetchInboxAgents,
  filterActionInboxItems,
  firstQuestionPreview,
  formatInboxParticipant,
  INBOX_RUN_LIMIT,
  isInboxUnsupportedError,
  resolveInboxMachine,
  shortGitSha,
  summarizeActionInbox,
  type ActionInboxApprovalItem,
  type ActionInboxDeliveryItem,
  type ActionInboxFilter,
  type ActionInboxItem,
  type ActionInboxKnowledgeReviewItem,
  type ActionInboxQuestionItem,
  type ActionInboxSnapshot,
} from '../lib/actionInbox';
import { formatActionInboxText, getActionInboxText } from '../lib/actionInboxI18n';
import {
  formatKnowledgeReviewTimestampUtc,
  hasScheduledKnowledgeReviewFeature,
  knowledgeReviewScopeKey,
  type KnowledgeReviewDraft,
  type KnowledgeReviewPendingDecision,
  type KnowledgeReviewProposal,
} from '../lib/knowledgeReview';
import { formatKnowledgeReviewText, knowledgeReviewText } from '../lib/knowledgeReviewI18n';
import { isEditableEventTarget } from '../lib/workspaceShell';
import {
  KnowledgeReviewCard,
  KnowledgeReviewsUnavailableBanner,
  MoreKnowledgeReviewsBanner,
} from '../components/action-inbox/KnowledgeReviewCard';
import {
  MoreScheduleIssuesBanner,
  ScheduleIssueCard,
  ScheduleIssuesUnavailableBanner,
} from '../components/action-inbox/ScheduleIssueCard';
import { useWorkspaceShell } from '../components/shell/WorkspaceShellContext';
import { Button } from '../components/ui';
import { cn, copyText } from '../lib/utils';

type ActionInboxWorkspaceProps = {
  user: UserAccount;
  isDarkMode: boolean;
  setIsDarkMode: (dark: boolean) => void;
  language: Language;
  setLanguage: (language: Language) => void;
  navigate: (path: string, options?: { replace?: boolean }) => void;
};

type KnowledgeReviewDecisionNotice = {
  userId: string;
  proposalId: string;
  projectId: string;
  entryId: string;
  entryTitle: string;
  state: 'approved' | 'rejected';
  appliedVersion: number;
  decidedAt: number;
};

const BASE_FILTER_ORDER: readonly ActionInboxFilter[] = [
  'all',
  'approvals',
  'questions',
  'deliveries',
  'schedule_issues',
];

const FULL_FILTER_ORDER: readonly ActionInboxFilter[] = [
  ...BASE_FILTER_ORDER,
  'knowledge_reviews',
];

const EMPTY_AGENTS: Agent[] = [];
const EMPTY_BOOL_MAP: Record<string, boolean> = {};
const EMPTY_DRAFT_MAP: Record<string, KnowledgeReviewDraft> = {};
const EMPTY_PENDING_MAP: Record<string, KnowledgeReviewPendingDecision> = {};
const EMPTY_PROPOSAL_MAP: Record<string, KnowledgeReviewProposal> = {};

function filterTabId(filter: ActionInboxFilter): string {
  if (filter === 'schedule_issues') return 'inbox-tab-schedule-issues';
  if (filter === 'knowledge_reviews') return 'inbox-tab-knowledge-reviews';
  return `inbox-tab-${filter}`;
}

function pruneMapByKeys<T>(
  map: Record<string, T>,
  allowedKeys: ReadonlySet<string>,
): Record<string, T> {
  const keys = Object.keys(map);
  if (keys.length === 0) return map;
  let changed = false;
  const next: Record<string, T> = {};
  for (const key of keys) {
    if (allowedKeys.has(key)) {
      next[key] = map[key];
    } else {
      changed = true;
    }
  }
  return changed ? next : map;
}

function formatClock(date: Date, language: Language): string {
  try {
    return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toTimeString().slice(0, 8);
  }
}

export function ActionInboxWorkspace({
  user,
  isDarkMode: _isDarkMode,
  setIsDarkMode: _setIsDarkMode,
  language,
  setLanguage: _setLanguage,
  navigate,
}: ActionInboxWorkspaceProps) {
  void _isDarkMode;
  void _setIsDarkMode;
  void _setLanguage;
  const { reportInboxCount } = useWorkspaceShell();
  const zh = language === 'zh';
  const copy = getActionInboxText(language);
  const krCopy = knowledgeReviewText[language];
  const knowledgeReviewEnabled = hasScheduledKnowledgeReviewFeature(user.features);
  const filterOrder = knowledgeReviewEnabled ? FULL_FILTER_ORDER : BASE_FILTER_ORDER;

  const [dataUserId, setDataUserId] = useState(user.id);
  const [snapshot, setSnapshot] = useState<ActionInboxSnapshot>(emptyActionInboxSnapshot);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [error, setError] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [activeFilter, setActiveFilter] = useState<ActionInboxFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemId, setSelectedItemId] = useState('');
  const [copiedInspectorKey, setCopiedInspectorKey] = useState('');

  // Ownership-scoped scheduled knowledge review UI state (wiped on account switch or rollout off).
  const [krStateUserId, setKrStateUserId] = useState(user.id);
  const [expandedKrKeys, setExpandedKrKeys] = useState<Record<string, boolean>>({});
  const [krDrafts, setKrDrafts] = useState<Record<string, KnowledgeReviewDraft>>({});
  const [krPendingDecisions, setKrPendingDecisions] = useState<
    Record<string, KnowledgeReviewPendingDecision>
  >({});
  const [krProposalOverrides, setKrProposalOverrides] = useState<
    Record<string, KnowledgeReviewProposal>
  >({});
  const [krDecisionNotice, setKrDecisionNotice] = useState<KnowledgeReviewDecisionNotice | null>(
    null,
  );

  const mountedRef = useRef(true);
  const currentUserIdRef = useRef(user.id);
  currentUserIdRef.current = user.id;
  const prevUserIdRef = useRef(user.id);
  const errorFallbackRef = useRef(copy.errorFallback);
  errorFallbackRef.current = copy.errorFallback;

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const tabRefs = useRef<Record<ActionInboxFilter, HTMLButtonElement | null>>({
    all: null,
    approvals: null,
    questions: null,
    deliveries: null,
    schedule_issues: null,
    knowledge_reviews: null,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadInbox = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;
    const submitUserId = currentUserIdRef.current;

    setLoading(true);
    setError('');

    const agentsPromise = fetchInboxAgents(controller.signal).catch(() => null);
    try {
      const [nextSnapshot, nextAgents] = await Promise.all([
        fetchActionInbox(controller.signal),
        agentsPromise,
      ]);
      if (
        !mountedRef.current ||
        seq !== requestSeqRef.current ||
        controller.signal.aborted ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      setDataUserId(submitUserId);
      setSnapshot(nextSnapshot);
      if (nextAgents !== null) {
        setAgents(nextAgents);
      }
      if (!nextSnapshot.knowledgeReviewsUnavailable) {
        const activeKeys = new Set(
          nextSnapshot.knowledgeReviews.map((proposal) =>
            knowledgeReviewScopeKey(submitUserId, proposal.projectId, proposal.id),
          ),
        );
        setExpandedKrKeys((prev) => pruneMapByKeys(prev, activeKeys));
        setKrProposalOverrides((prev) => pruneMapByKeys(prev, activeKeys));
        setKrDrafts((prev) => pruneMapByKeys(prev, activeKeys));
        setKrPendingDecisions((prev) => pruneMapByKeys(prev, activeKeys));
      }
      setUnsupported(false);
      setError('');
      setHasLoaded(true);
      setLastUpdatedAt(new Date());
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== requestSeqRef.current ||
        controller.signal.aborted ||
        currentUserIdRef.current !== submitUserId
      ) {
        return;
      }
      setDataUserId(submitUserId);
      if (isInboxUnsupportedError(err)) {
        setUnsupported(true);
        setError('');
        setSnapshot(emptyActionInboxSnapshot());
        setHasLoaded(true);
      } else {
        setUnsupported(false);
        setError(
          err instanceof Error && err.message.trim()
            ? err.message
            : errorFallbackRef.current,
        );
      }
    } finally {
      if (
        mountedRef.current &&
        seq === requestSeqRef.current &&
        !controller.signal.aborted &&
        currentUserIdRef.current === submitUserId
      ) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    currentUserIdRef.current = user.id;
    if (prevUserIdRef.current !== user.id) {
      prevUserIdRef.current = user.id;
      abortRef.current?.abort();
      requestSeqRef.current += 1;
      setDataUserId(user.id);
      setKrStateUserId(user.id);
      setSnapshot(emptyActionInboxSnapshot());
      setAgents([]);
      setActiveFilter('all');
      setExpandedKrKeys({});
      setKrDrafts({});
      setKrPendingDecisions({});
      setKrProposalOverrides({});
      setKrDecisionNotice(null);
      setLoading(true);
      setHasLoaded(false);
      setError('');
      setUnsupported(false);
      setLastUpdatedAt(null);
    }
    void loadInbox();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadInbox, user.id]);

  useEffect(() => {
    if (!knowledgeReviewEnabled) {
      setActiveFilter((prev) => (prev === 'knowledge_reviews' ? 'all' : prev));
      setExpandedKrKeys({});
      setKrDrafts({});
      setKrPendingDecisions({});
      setKrProposalOverrides({});
      setKrDecisionNotice(null);
    }
  }, [knowledgeReviewEnabled]);

  const userMismatch = dataUserId !== user.id;
  const scopedSnapshot = useMemo<ActionInboxSnapshot>(() => {
    if (userMismatch) return emptyActionInboxSnapshot();
    if (!knowledgeReviewEnabled) {
      return {
        ...snapshot,
        knowledgeReviews: [],
        hasMoreKnowledgeReviews: false,
        knowledgeReviewsUnavailable: false,
      };
    }
    return snapshot;
  }, [userMismatch, knowledgeReviewEnabled, snapshot]);
  const scopedAgents = userMismatch ? EMPTY_AGENTS : agents;
  const scopedLoading = userMismatch ? true : loading;
  const scopedHasLoaded = userMismatch ? false : hasLoaded;
  const scopedUnsupported = userMismatch ? false : unsupported;
  const scopedError = userMismatch ? '' : error;
  const scopedLastUpdatedAt = userMismatch ? null : lastUpdatedAt;
  const scopedActiveFilter: ActionInboxFilter =
    userMismatch || (!knowledgeReviewEnabled && activeFilter === 'knowledge_reviews')
      ? 'all'
      : activeFilter;

  const krScopeActive = !userMismatch && knowledgeReviewEnabled && krStateUserId === user.id;
  const scopedExpandedKrKeys = krScopeActive ? expandedKrKeys : EMPTY_BOOL_MAP;
  const scopedKrDrafts = krScopeActive ? krDrafts : EMPTY_DRAFT_MAP;
  const scopedKrPendingDecisions = krScopeActive ? krPendingDecisions : EMPTY_PENDING_MAP;
  const scopedKrProposalOverrides = krScopeActive ? krProposalOverrides : EMPTY_PROPOSAL_MAP;
  const scopedKrDecisionNotice =
    krScopeActive && krDecisionNotice && krDecisionNotice.userId === user.id
      ? krDecisionNotice
      : null;

  const items = useMemo(
    () =>
      buildActionInboxItems(scopedSnapshot, {
        includeKnowledgeReviews: knowledgeReviewEnabled,
      }),
    [scopedSnapshot, knowledgeReviewEnabled],
  );
  const counts = useMemo(
    () => summarizeActionInbox(scopedSnapshot, items),
    [scopedSnapshot, items],
  );
  const filteredItems = useMemo(
    () => filterActionInboxItems(items, scopedActiveFilter),
    [items, scopedActiveFilter],
  );

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return filteredItems;
    return filteredItems.filter((item) => {
      const parts: string[] = [item.kind, item.id];
      if (item.kind === 'approval') {
        const m = resolveInboxMachine(item.agentId, scopedAgents);
        parts.push(
          item.runTitle,
          item.runId,
          item.approval.requestId,
          item.approval.command || '',
          item.approval.cwd || '',
          item.approval.reason || '',
          m.name,
        );
      } else if (item.kind === 'question') {
        const m = resolveInboxMachine(item.agentId, scopedAgents);
        const preview = firstQuestionPreview(item.question);
        parts.push(
          item.runTitle,
          item.runId,
          item.question.requestId,
          preview.header || '',
          preview.question,
          m.name,
        );
      } else if (item.kind === 'delivery') {
        parts.push(
          item.delivery.title,
          item.delivery.projectId,
          item.delivery.taskId,
          item.delivery.deliveryId,
          item.delivery.gitHead,
          item.delivery.runId,
        );
      } else if (item.kind === 'schedule_issue') {
        parts.push(
          item.issue.projectName,
          item.issue.taskTitle,
          item.issue.reason,
          item.issue.state,
          item.issue.projectId,
        );
      } else {
        parts.push(
          item.proposal.projectName,
          item.proposal.entryTitle,
          item.proposal.entryId,
          item.proposal.id,
        );
      }
      return parts.join(' ').toLowerCase().includes(q);
    });
  }, [filteredItems, scopedAgents, searchQuery]);

  const selectedItem = useMemo(() => {
    if (visibleItems.length === 0) return null;
    return visibleItems.find((item) => item.id === selectedItemId) || visibleItems[0];
  }, [selectedItemId, visibleItems]);

  useEffect(() => {
    if (scopedHasLoaded && !scopedUnsupported && !scopedError) {
      reportInboxCount(user.id, counts.all);
    } else if (scopedUnsupported || scopedError) {
      reportInboxCount(user.id, null);
    }
  }, [counts.all, reportInboxCount, scopedError, scopedHasLoaded, scopedUnsupported, user.id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableEventTarget(event.target)) return;
      if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        void loadInbox();
        return;
      }
      if (visibleItems.length === 0) return;
      const currentIdx = Math.max(
        0,
        visibleItems.findIndex((item) => item.id === selectedItem?.id),
      );
      if (event.key === 'j' || event.key === 'J') {
        event.preventDefault();
        const next = visibleItems[(currentIdx + 1) % visibleItems.length];
        if (next) setSelectedItemId(next.id);
      } else if (event.key === 'k' || event.key === 'K') {
        event.preventDefault();
        const prev = visibleItems[(currentIdx - 1 + visibleItems.length) % visibleItems.length];
        if (prev) setSelectedItemId(prev.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loadInbox, selectedItem?.id, visibleItems]);

  const liveStatusText = useMemo(() => {
    if (scopedLoading) return copy.statusLoading;
    if (scopedUnsupported) return copy.statusUnsupported;
    if (scopedError) return copy.statusError;
    if (!scopedHasLoaded) return '';
    if (counts.all === 0) {
      if (scopedSnapshot.scheduleIssuesUnavailable && scopedSnapshot.knowledgeReviewsUnavailable) {
        return `${copy.summaryScheduleIssuesUnavailable} · ${copy.statusKnowledgeReviewsUnavailable}`;
      }
      if (scopedSnapshot.scheduleIssuesUnavailable) return copy.summaryScheduleIssuesUnavailable;
      if (scopedSnapshot.knowledgeReviewsUnavailable) {
        return copy.statusKnowledgeReviewsUnavailable;
      }
      return copy.statusEmpty;
    }
    if (counts.all === 1) return copy.statusReadySingle;
    return formatActionInboxText(copy.statusReadyPlural, { count: counts.all });
  }, [
    scopedLoading,
    scopedUnsupported,
    scopedError,
    scopedHasLoaded,
    scopedSnapshot.scheduleIssuesUnavailable,
    scopedSnapshot.knowledgeReviewsUnavailable,
    counts.all,
    copy.statusLoading,
    copy.statusUnsupported,
    copy.statusError,
    copy.summaryScheduleIssuesUnavailable,
    copy.statusKnowledgeReviewsUnavailable,
    copy.statusEmpty,
    copy.statusReadySingle,
    copy.statusReadyPlural,
  ]);

  const hasUnavailableSection =
    scopedSnapshot.scheduleIssuesUnavailable || scopedSnapshot.knowledgeReviewsUnavailable;
  const showIncompleteEmpty =
    filteredItems.length === 0 &&
    ((items.length === 0 && hasUnavailableSection) ||
      (scopedActiveFilter === 'schedule_issues' && scopedSnapshot.scheduleIssuesUnavailable) ||
      (scopedActiveFilter === 'knowledge_reviews' && scopedSnapshot.knowledgeReviewsUnavailable));

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: ActionInboxFilter) => {
    const idx = filterOrder.indexOf(current);
    if (idx < 0) return;
    let nextFilter: ActionInboxFilter | null = null;
    if (event.key === 'ArrowRight') {
      nextFilter = filterOrder[(idx + 1) % filterOrder.length];
    } else if (event.key === 'ArrowLeft') {
      nextFilter = filterOrder[(idx - 1 + filterOrder.length) % filterOrder.length];
    } else if (event.key === 'Home') {
      nextFilter = filterOrder[0];
    } else if (event.key === 'End') {
      nextFilter = filterOrder[filterOrder.length - 1];
    }
    if (!nextFilter) return;
    event.preventDefault();
    setActiveFilter(nextFilter);
    tabRefs.current[nextFilter]?.focus();
  };

  const handleToggleKnowledgeReview = useCallback((submitUserId: string, scopeKey: string) => {
    if (currentUserIdRef.current !== submitUserId) return;
    setKrStateUserId(submitUserId);
    setExpandedKrKeys((prev) => ({
      ...prev,
      [scopeKey]: !prev[scopeKey],
    }));
  }, []);

  const handleKnowledgeReviewDraftChange = useCallback(
    (submitUserId: string, scopeKey: string, nextDraft: KnowledgeReviewDraft) => {
      if (currentUserIdRef.current !== submitUserId) return;
      setKrStateUserId(submitUserId);
      setKrDrafts((prev) => ({
        ...prev,
        [scopeKey]: nextDraft,
      }));
    },
    [],
  );

  const handleKnowledgeReviewDraftClear = useCallback((submitUserId: string, scopeKey: string) => {
    if (currentUserIdRef.current !== submitUserId) return;
    setKrDrafts((prev) => {
      if (!(scopeKey in prev)) return prev;
      const next = { ...prev };
      delete next[scopeKey];
      return next;
    });
  }, []);

  const handleKnowledgeReviewPendingDecisionChange = useCallback(
    (
      submitUserId: string,
      scopeKey: string,
      decision: KnowledgeReviewPendingDecision | null,
    ) => {
      if (currentUserIdRef.current !== submitUserId) return;
      setKrStateUserId(submitUserId);
      setKrPendingDecisions((prev) => {
        if (!decision) {
          if (!(scopeKey in prev)) return prev;
          const next = { ...prev };
          delete next[scopeKey];
          return next;
        }
        return {
          ...prev,
          [scopeKey]: decision,
        };
      });
    },
    [],
  );

  const handleKnowledgeReviewProposalUpdated = useCallback(
    (submitUserId: string, scopeKey: string, updated: KnowledgeReviewProposal) => {
      if (currentUserIdRef.current !== submitUserId) return;
      setKrStateUserId(submitUserId);
      setKrProposalOverrides((prev) => ({
        ...prev,
        [scopeKey]: updated,
      }));
    },
    [],
  );

  const handleKnowledgeReviewDecisionCommitted = useCallback(
    (submitUserId: string, scopeKey: string, decided: KnowledgeReviewProposal) => {
      if (currentUserIdRef.current !== submitUserId) return;
      setKrStateUserId(submitUserId);
      setExpandedKrKeys((prev) => {
        if (!(scopeKey in prev)) return prev;
        const next = { ...prev };
        delete next[scopeKey];
        return next;
      });
      setKrDrafts((prev) => {
        if (!(scopeKey in prev)) return prev;
        const next = { ...prev };
        delete next[scopeKey];
        return next;
      });
      setKrPendingDecisions((prev) => {
        if (!(scopeKey in prev)) return prev;
        const next = { ...prev };
        delete next[scopeKey];
        return next;
      });
      setKrProposalOverrides((prev) => {
        if (!(scopeKey in prev)) return prev;
        const next = { ...prev };
        delete next[scopeKey];
        return next;
      });
      setKrDecisionNotice({
        userId: submitUserId,
        proposalId: decided.id,
        projectId: decided.projectId,
        entryId: decided.entryId,
        entryTitle: decided.entryTitle,
        state: decided.state === 'approved' ? 'approved' : 'rejected',
        appliedVersion: decided.appliedVersion,
        decidedAt: decided.decidedAt,
      });
      void loadInbox();
    },
    [loadInbox],
  );

  const renderMachineChip = (agentId: string) => {
    const machine = resolveInboxMachine(agentId, scopedAgents);
    const label = machine.name || copy.machineUnknown;
    const statusText =
      machine.online === true
        ? copy.machineOnline
        : machine.online === false
          ? copy.machineOffline
          : null;
    return (
      <span
        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground"
        data-testid="inbox-machine-chip"
      >
        <Server className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="truncate font-medium text-foreground/90">{label}</span>
        {statusText && (
          <>
            <span
              className={cn(
                'h-1.5 w-1.5 shrink-0 rounded-full',
                machine.online ? 'bg-emerald-500' : 'bg-muted-foreground/60',
              )}
              aria-hidden="true"
            />
            <span className="shrink-0">{statusText}</span>
          </>
        )}
      </span>
    );
  };

  const renderApprovalCard = (item: ActionInboxApprovalItem) => {
    const { approval } = item;
    const isSelected = selectedItem?.id === item.id;
    return (
      <li key={item.id}>
        <article
          data-testid={`inbox-item-approval-${approval.requestId}`}
          data-inbox-kind="approval"
          data-inbox-priority={item.priority}
          data-selected={isSelected ? 'true' : 'false'}
          onClick={() => setSelectedItemId(item.id)}
          style={{ ['--inbox-accent' as string]: 'var(--signal-approval)' }}
          className={cn(
            'inbox-priority-strip cursor-pointer rounded-xl border bg-card shadow-2xs transition-colors',
            isSelected
              ? 'border-[var(--brand-border)] ring-1 ring-[var(--brand-border)]'
              : 'border-amber-500/35 hover:border-amber-500/55',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/20 bg-amber-500/[0.06] px-4 py-2.5 rounded-t-xl">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{copy.approvalBadge}</span>
              </span>
              <span className="rounded-full border border-amber-500/25 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                {copy.approvalPriorityTag}
              </span>
              {approval.kind && (
                <span className="rounded border border-border bg-background/70 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {approval.kind}
                </span>
              )}
            </div>
            {renderMachineChip(item.agentId)}
          </div>

          <div className="p-4 space-y-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground break-words">
                {item.runTitle || copy.untitledRun}
              </h3>
            </div>

            {approval.command && (
              <div className="space-y-1">
                <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {copy.approvalCommandLabel}
                </div>
                <pre className="max-h-36 overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-foreground elegant-scrollbar">
                  {approval.command}
                </pre>
              </div>
            )}

            {approval.cwd && (
              <div className="flex items-start gap-2 text-xs text-muted-foreground min-w-0">
                <Folder className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="shrink-0 font-medium text-foreground/80">{copy.approvalCwdLabel}:</span>
                <code className="min-w-0 break-all font-mono text-foreground/90">{approval.cwd}</code>
              </div>
            )}

            {approval.reason && (
              <div className="rounded-lg border border-border/80 bg-muted/25 px-3 py-2 text-xs text-foreground/90 break-words">
                <span className="font-medium text-muted-foreground">{copy.approvalReasonLabel}: </span>
                <span>{approval.reason}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 pt-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground min-w-0">
                <span className="break-all">
                  {copy.requestIdLabel}: {approval.requestId}
                </span>
                <span className="break-all">
                  {copy.runIdLabel}: {item.runId}
                </span>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                data-testid={`inbox-open-approval-${approval.requestId}`}
                onClick={() => navigate(item.targetPath)}
              >
                <span>{copy.approvalOpenAction}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </article>
      </li>
    );
  };

  const renderQuestionCard = (item: ActionInboxQuestionItem) => {
    const { question, blocking } = item;
    const preview = firstQuestionPreview(question);
    const participant = formatInboxParticipant(question.cli, question.workerId);
    const isSelected = selectedItem?.id === item.id;
    const countLabel =
      preview.totalCount === 1
        ? copy.questionCountSingle
        : formatActionInboxText(copy.questionCountPlural, { count: preview.totalCount });

    return (
      <li key={item.id}>
        <article
          data-testid={`inbox-item-question-${question.requestId}`}
          data-inbox-kind="question"
          data-inbox-priority={item.priority}
          data-inbox-blocking={blocking ? 'true' : 'false'}
          data-selected={isSelected ? 'true' : 'false'}
          onClick={() => setSelectedItemId(item.id)}
          style={{ ['--inbox-accent' as string]: blocking ? 'var(--signal-question)' : 'var(--border)' }}
          className={cn(
            'inbox-priority-strip cursor-pointer rounded-xl border bg-card shadow-2xs transition-colors',
            isSelected
              ? 'border-[var(--brand-border)] ring-1 ring-[var(--brand-border)]'
              : blocking
                ? 'border-blue-500/35 hover:border-blue-500/55'
                : 'border-border hover:border-foreground/25',
          )}
        >
          <div
            className={cn(
              'flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 rounded-t-xl',
              blocking
                ? 'border-blue-500/20 bg-blue-500/[0.06]'
                : 'border-border bg-muted/35',
            )}
          >
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold',
                  blocking
                    ? 'border-blue-500/35 bg-blue-500/15 text-blue-800 dark:text-blue-300'
                    : 'border-border bg-secondary text-foreground',
                )}
              >
                <HelpCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{copy.questionBadge}</span>
              </span>
              <span
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[11px] font-medium',
                  blocking
                    ? 'border-indigo-500/35 bg-indigo-500/10 text-indigo-800 dark:text-indigo-300'
                    : 'border-border bg-background/80 text-muted-foreground',
                )}
              >
                {blocking ? copy.questionBlockingTag : copy.questionNonBlockingTag}
              </span>
              {participant && (
                <span className="rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[11px] text-foreground/85">
                  {participant}
                </span>
              )}
              {preview.totalCount > 0 && (
                <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                  {countLabel}
                </span>
              )}
            </div>
            {renderMachineChip(item.agentId)}
          </div>

          <div className="p-4 space-y-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground break-words">
                {item.runTitle || copy.untitledRun}
              </h3>
            </div>

            <div className="rounded-lg border border-border/80 bg-muted/25 px-3 py-2.5 space-y-1">
              {preview.header && (
                <div className="text-[11px] font-medium text-muted-foreground break-words">
                  {preview.header}
                </div>
              )}
              <p className="text-sm text-foreground break-words">
                {preview.question || copy.questionNoPreview}
              </p>
              {preview.remainingCount > 0 && (
                <p className="text-[11px] font-medium tabular-nums text-muted-foreground">
                  {formatActionInboxText(copy.questionMoreSuffix, { count: preview.remainingCount })}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 pt-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground min-w-0">
                <span className="break-all">
                  {copy.requestIdLabel}: {question.requestId}
                </span>
                <span className="break-all">
                  {copy.runIdLabel}: {item.runId}
                </span>
              </div>
              <Button
                type="button"
                variant={blocking ? 'primary' : 'secondary'}
                size="sm"
                className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                data-testid={`inbox-open-question-${question.requestId}`}
                onClick={() => navigate(item.targetPath)}
              >
                <span>{copy.questionOpenAction}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </article>
      </li>
    );
  };

  const renderDeliveryCard = (item: ActionInboxDeliveryItem) => {
    const { delivery } = item;
    const sha = shortGitSha(delivery.gitHead);
    const isSelected = selectedItem?.id === item.id;

    return (
      <li key={item.id}>
        <article
          data-testid={`inbox-item-delivery-${delivery.deliveryId}`}
          data-inbox-kind="delivery"
          data-inbox-priority={item.priority}
          data-selected={isSelected ? 'true' : 'false'}
          onClick={() => setSelectedItemId(item.id)}
          style={{ ['--inbox-accent' as string]: 'var(--signal-verified)' }}
          className={cn(
            'inbox-priority-strip cursor-pointer rounded-xl border bg-card shadow-2xs transition-colors',
            isSelected
              ? 'border-[var(--brand-border)] ring-1 ring-[var(--brand-border)]'
              : 'border-emerald-500/35 hover:border-emerald-500/55',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 bg-emerald-500/[0.06] px-4 py-2.5 rounded-t-xl">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                <PackageCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{copy.deliveryBadge}</span>
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-background/80 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-emerald-800 dark:text-emerald-300">
                {formatActionInboxText(copy.deliveryRequirementVersion, {
                  version: delivery.requirementVersion,
                })}
              </span>
              {sha && (
                <span
                  className="inline-flex items-center gap-1 rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                  title={`${copy.deliveryGitHeadLabel}: ${delivery.gitHead}`}
                >
                  <GitCommitHorizontal className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{sha}</span>
                </span>
              )}
            </div>
          </div>

          <div className="p-4 space-y-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground break-words">
                {delivery.title || copy.untitledDelivery}
              </h3>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 pt-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground min-w-0">
                <span className="break-all">
                  {copy.deliveryProjectIdLabel}: {delivery.projectId}
                </span>
                <span className="break-all">
                  {copy.deliveryTaskIdLabel}: {delivery.taskId}
                </span>
                <span className="break-all">
                  {copy.deliveryIdLabel}: {delivery.deliveryId}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {item.runPath && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                    data-testid={`inbox-open-delivery-run-${delivery.deliveryId}`}
                    onClick={() => navigate(item.runPath!)}
                  >
                    <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{copy.deliveryViewRunAction}</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                  data-testid={`inbox-open-delivery-${delivery.deliveryId}`}
                  onClick={() => navigate(item.targetPath)}
                >
                  <span>{copy.deliveryOpenProjectAction}</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </div>
        </article>
      </li>
    );
  };

  const renderKnowledgeReviewCard = (item: ActionInboxKnowledgeReviewItem) => {
    const scopeKey = knowledgeReviewScopeKey(user.id, item.proposal.projectId, item.proposal.id);
    const submitUserId = user.id;
    return (
      <KnowledgeReviewCard
        key={item.id}
        userId={user.id}
        item={item}
        authoritativeProposal={scopedKrProposalOverrides[scopeKey]}
        expanded={Boolean(scopedExpandedKrKeys[scopeKey])}
        onToggleExpanded={() => handleToggleKnowledgeReview(submitUserId, scopeKey)}
        draft={scopedKrDrafts[scopeKey]}
        onDraftChange={(nextDraft) =>
          handleKnowledgeReviewDraftChange(submitUserId, scopeKey, nextDraft)
        }
        onDraftClear={() => handleKnowledgeReviewDraftClear(submitUserId, scopeKey)}
        pendingDecision={scopedKrPendingDecisions[scopeKey]}
        onPendingDecisionChange={(decision) =>
          handleKnowledgeReviewPendingDecisionChange(submitUserId, scopeKey, decision)
        }
        onProposalUpdated={(updated) =>
          handleKnowledgeReviewProposalUpdated(submitUserId, scopeKey, updated)
        }
        onDecisionCommitted={(decided) =>
          handleKnowledgeReviewDecisionCommitted(submitUserId, scopeKey, decided)
        }
        onRefreshInbox={() => void loadInbox()}
        language={language}
      />
    );
  };

  const renderItem = (item: ActionInboxItem) => {
    if (item.kind === 'approval') return renderApprovalCard(item);
    if (item.kind === 'question') return renderQuestionCard(item);
    if (item.kind === 'delivery') return renderDeliveryCard(item);
    if (item.kind === 'knowledge_review') return renderKnowledgeReviewCard(item);
    return (
      <ScheduleIssueCard
        key={item.id}
        item={item}
        copy={copy}
        language={language}
        onNavigate={navigate}
      />
    );
  };

  const copyInspectorValue = (value: string, key: string) => {
    void copyText(value).then((ok) => {
      if (!ok) return;
      setCopiedInspectorKey(key);
      window.setTimeout(() => {
        setCopiedInspectorKey((current) => (current === key ? '' : current));
      }, 1500);
    });
  };

  const renderInspectorPanel = () => {
    if (!selectedItem) return null;
    const targetPath =
      selectedItem.kind === 'knowledge_review' ? null : selectedItem.targetPath;

    return (
      <aside
        data-testid="inbox-detail-inspector"
        aria-label={zh ? '待办详情检查器' : 'Action item inspector'}
        className="inbox-inspector-sticky hidden lg:flex flex-col rounded-xl border border-border bg-card text-card-foreground shadow-2xs overflow-hidden"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {zh ? '当前选中条目' : 'Selected item'}
            </div>
            <h2 className="mt-0.5 truncate text-sm font-semibold text-foreground">
              {selectedItem.kind === 'approval'
                ? selectedItem.runTitle || copy.untitledRun
                : selectedItem.kind === 'question'
                  ? selectedItem.runTitle || copy.untitledRun
                  : selectedItem.kind === 'delivery'
                    ? selectedItem.delivery.title || copy.untitledDelivery
                    : selectedItem.kind === 'schedule_issue'
                      ? selectedItem.issue.taskTitle || selectedItem.issue.projectName
                      : selectedItem.proposal.entryTitle || selectedItem.proposal.entryId}
            </h2>
          </div>
          <span className="shrink-0 rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">
            P{selectedItem.priority}
          </span>
        </div>

        <div className="p-4 space-y-4 text-xs">
          {selectedItem.kind === 'approval' && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {renderMachineChip(selectedItem.agentId)}
                {selectedItem.approval.kind && (
                  <span className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px]">
                    {selectedItem.approval.kind}
                  </span>
                )}
              </div>
              {selectedItem.approval.command && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      {copy.approvalCommandLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        copyInspectorValue(selectedItem.approval.command!, `cmd:${selectedItem.id}`)
                      }
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      {copiedInspectorKey === `cmd:${selectedItem.id}` ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedInspectorKey === `cmd:${selectedItem.id}` ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</span>
                    </button>
                  </div>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/50 p-3 font-mono text-[11.5px] text-foreground elegant-scrollbar">
                    {selectedItem.approval.command}
                  </pre>
                </div>
              )}
              {selectedItem.approval.cwd && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    {copy.approvalCwdLabel}
                  </div>
                  <code className="block break-all rounded-md border border-border bg-muted/35 px-2.5 py-1.5 font-mono text-[11.5px]">
                    {selectedItem.approval.cwd}
                  </code>
                </div>
              )}
              {selectedItem.approval.reason && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    {copy.approvalReasonLabel}
                  </div>
                  <p className="rounded-lg border border-border bg-muted/25 px-3 py-2 leading-relaxed text-foreground/90">
                    {selectedItem.approval.reason}
                  </p>
                </div>
              )}
            </>
          )}

          {selectedItem.kind === 'question' && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {renderMachineChip(selectedItem.agentId)}
                <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium">
                  {selectedItem.blocking ? copy.questionBlockingTag : copy.questionNonBlockingTag}
                </span>
                {formatInboxParticipant(selectedItem.question.cli, selectedItem.question.workerId) && (
                  <span className="rounded border border-border bg-muted/50 px-2 py-0.5 font-mono text-[11px]">
                    {formatInboxParticipant(selectedItem.question.cli, selectedItem.question.workerId)}
                  </span>
                )}
              </div>
              <div className="space-y-2">
                {(selectedItem.question.questions || []).map((q, idx) => (
                  <div
                    key={q.id || idx}
                    className="rounded-lg border border-border bg-muted/30 p-3 space-y-1"
                  >
                    {q.header && (
                      <div className="text-[11px] font-semibold text-muted-foreground">{q.header}</div>
                    )}
                    <p className="text-xs leading-relaxed text-foreground">{q.question}</p>
                  </div>
                ))}
              </div>
            </>
          )}

          {selectedItem.kind === 'delivery' && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-border bg-muted/30 p-2.5">
                  <div className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
                    {zh ? '需求版本' : 'Requirement'}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold">
                    v{selectedItem.delivery.requirementVersion}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-muted/30 p-2.5 min-w-0">
                  <div className="flex items-center justify-between gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground">
                    <span>Git HEAD</span>
                    {selectedItem.delivery.gitHead && (
                      <button
                        type="button"
                        onClick={() =>
                          copyInspectorValue(selectedItem.delivery.gitHead, `sha:${selectedItem.id}`)
                        }
                        className="inline-flex items-center gap-0.5 text-[10.5px] hover:text-foreground"
                      >
                        {copiedInspectorKey === `sha:${selectedItem.id}` ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    )}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-sm font-semibold">
                    {shortGitSha(selectedItem.delivery.gitHead) || '—'}
                  </div>
                </div>
              </div>
              <dl className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3 font-mono text-[11px]">
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{copy.deliveryProjectIdLabel}</dt>
                  <dd className="truncate text-foreground">{selectedItem.delivery.projectId}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{copy.deliveryTaskIdLabel}</dt>
                  <dd className="truncate text-foreground">{selectedItem.delivery.taskId}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{copy.deliveryIdLabel}</dt>
                  <dd className="truncate text-foreground">{selectedItem.delivery.deliveryId}</dd>
                </div>
              </dl>
            </>
          )}

          {selectedItem.kind === 'schedule_issue' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-border bg-muted px-2 py-0.5 font-medium">
                  {selectedItem.issue.state}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  req v{selectedItem.issue.requirementVersion}
                </span>
              </div>
              <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1">
                <div className="text-[11px] font-medium text-muted-foreground">
                  {selectedItem.issue.projectName}
                </div>
                <div className="font-mono text-xs text-foreground break-all">
                  {selectedItem.issue.reason}
                </div>
              </div>
            </div>
          )}

          {selectedItem.kind === 'knowledge_review' && (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5">
                <div className="font-medium text-foreground">{selectedItem.proposal.projectName}</div>
                <div className="font-mono text-[11px] text-muted-foreground">
                  v{selectedItem.proposal.baseVersion} → req v{selectedItem.proposal.targetVersion}
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {zh
                    ? '在左侧卡片展开详情以审阅来源变化、补充说明并批准或驳回。'
                    : 'Expand the card on the left to inspect source diffs, edit rationale, and approve or reject.'}
                </p>
              </div>
            </div>
          )}

          {targetPath && (
            <div className="space-y-2 border-t border-border pt-3">
              <div className="text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">
                {zh ? '权威处理入口' : 'Authoritative route'}
              </div>
              <code className="block truncate rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                {targetPath}
              </code>
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="w-full gap-1.5 rounded-lg"
                data-testid="inbox-inspector-open-btn"
                onClick={() => navigate(targetPath)}
              >
                <span>
                  {selectedItem.kind === 'approval'
                    ? copy.approvalOpenAction
                    : selectedItem.kind === 'question'
                      ? copy.questionOpenAction
                      : selectedItem.kind === 'delivery'
                        ? copy.deliveryOpenProjectAction
                        : zh ? '在工作台中打开' : 'Open in Work'}
                </span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border bg-muted/30 px-4 py-2 text-[11px] text-muted-foreground">
          <span>{zh ? '快捷键' : 'Keys'}</span>
          <span className="font-mono text-[10.5px]">
            {zh ? 'J/K 切换 · R 刷新' : 'J/K select · R refresh'}
          </span>
        </div>
      </aside>
    );
  };

  const scheduleIssuesCount = scopedSnapshot.scheduleIssuesUnavailable ? '—' : counts.scheduleIssues;
  const knowledgeReviewsCount = scopedSnapshot.knowledgeReviewsUnavailable
    ? '—'
    : counts.knowledgeReviews;
  const filterTabs: Array<{
    key: ActionInboxFilter;
    label: string;
    count: number | string;
    countTestId: string;
    dotClass: string;
    subText?: string;
  }> = [
    {
      key: 'all',
      label: copy.filterAll,
      count: counts.all,
      countTestId: 'inbox-count-all',
      dotClass: counts.all > 0 ? 'bg-[var(--brand)]' : 'bg-muted-foreground/40',
      subText:
        counts.unavailableRuns > 0
          ? formatActionInboxText(copy.summaryUnavailable, { count: counts.unavailableRuns })
          : undefined,
    },
    {
      key: 'approvals',
      label: copy.filterApprovals,
      count: counts.approvals,
      countTestId: 'inbox-count-approvals',
      dotClass: counts.approvals > 0 ? 'bg-amber-500' : 'bg-muted-foreground/40',
    },
    {
      key: 'questions',
      label: copy.filterQuestions,
      count: counts.questions,
      countTestId: 'inbox-count-questions',
      dotClass: counts.questions > 0 ? 'bg-blue-500' : 'bg-muted-foreground/40',
      subText:
        counts.blockingQuestions > 0
          ? formatActionInboxText(copy.summaryBlockingCount, { count: counts.blockingQuestions })
          : undefined,
    },
    {
      key: 'deliveries',
      label: copy.filterDeliveries,
      count: counts.deliveries,
      countTestId: 'inbox-count-deliveries',
      dotClass: counts.deliveries > 0 ? 'bg-emerald-500' : 'bg-muted-foreground/40',
    },
    {
      key: 'schedule_issues',
      label: copy.filterScheduleIssues,
      count: scheduleIssuesCount,
      countTestId: 'inbox-count-schedule-issues',
      dotClass:
        counts.blockedScheduleIssues > 0
          ? 'bg-rose-500'
          : counts.scheduleIssues > 0 || scopedSnapshot.scheduleIssuesUnavailable
            ? 'bg-amber-500'
            : 'bg-muted-foreground/40',
      subText:
        counts.blockedScheduleIssues > 0
          ? formatActionInboxText(copy.summaryBlockedCount, { count: counts.blockedScheduleIssues })
          : scopedSnapshot.scheduleIssuesUnavailable
            ? copy.summaryScheduleIssuesUnavailable
            : undefined,
    },
    ...(knowledgeReviewEnabled
      ? [
          {
            key: 'knowledge_reviews' as const,
            label: copy.filterKnowledgeReviews,
            count: knowledgeReviewsCount,
            countTestId: 'inbox-count-knowledge-reviews',
            dotClass: scopedSnapshot.knowledgeReviewsUnavailable
              ? 'bg-amber-500'
              : counts.knowledgeReviews > 0
                ? 'bg-violet-500'
                : 'bg-muted-foreground/40',
            subText: scopedSnapshot.knowledgeReviewsUnavailable
              ? copy.summaryKnowledgeReviewsUnavailable
              : undefined,
          },
        ]
      : []),
  ];

  const pageSubtitleText = knowledgeReviewEnabled
    ? copy.pageSubtitleWithKnowledgeReviews
    : copy.pageSubtitle;
  const readOnlyNoticeText = knowledgeReviewEnabled
    ? copy.readOnlyNoticeWithKnowledgeReviews
    : copy.readOnlyNotice;
  const emptyBodyText = knowledgeReviewEnabled ? copy.emptyBodyWithKnowledgeReviews : copy.emptyBody;

  return (
    <div className="phone-page min-h-full bg-background text-foreground flex flex-col overflow-x-clip font-sans">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 sm:px-6 sm:min-h-14">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-surface)] text-[var(--brand)]">
              <Inbox className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold tracking-tight">{copy.pageTitle}</h1>
              <div
                role="status"
                aria-live="polite"
                data-testid="inbox-live-status"
                className="truncate text-[11px] text-muted-foreground tabular-nums"
              >
                {scopedLoading
                  ? copy.statusLoading
                  : scopedLastUpdatedAt && !scopedError && !scopedUnsupported
                    ? `${liveStatusText} · ${formatActionInboxText(copy.lastUpdated, { time: formatClock(scopedLastUpdatedAt, language) })}`
                    : liveStatusText}
              </div>
            </div>
          </div>

          <div className="flex flex-1 sm:flex-initial items-center justify-end gap-2 min-w-[200px]">
            <div className="relative flex-1 sm:w-56 sm:flex-initial">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={zh ? '筛选待办、运行、机器…' : 'Filter items, runs, machines…'}
                aria-label={zh ? '筛选待办条目' : 'Filter inbox items'}
                data-testid="inbox-search-input"
                className="h-9 sm:h-8 w-full rounded-lg border border-border bg-card pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11 sm:min-h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-refresh-btn"
              disabled={scopedLoading}
              onClick={() => void loadInbox()}
            >
              <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', scopedLoading && 'animate-spin')} aria-hidden="true" />
              <span>{scopedLoading ? copy.refreshing : copy.refresh}</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-3 py-4 sm:px-6 sm:py-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p className="min-w-0 leading-relaxed">{pageSubtitleText}</p>
        </div>

        <div
          data-testid="inbox-readonly-note"
          className="flex items-start gap-2.5 rounded-lg border border-border bg-card/65 px-3.5 py-2 text-xs text-muted-foreground"
        >
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--brand)]" aria-hidden="true" />
          <p className="min-w-0 leading-relaxed">{readOnlyNoticeText}</p>
        </div>

        {scopedKrDecisionNotice && (
          <section
            role="status"
            data-testid="inbox-kr-decision-notice"
            data-decision-state={scopedKrDecisionNotice.state}
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs min-w-0',
              scopedKrDecisionNotice.state === 'approved'
                ? 'border-emerald-500/35 bg-emerald-500/[0.08]'
                : 'border-border bg-muted/40',
            )}
          >
            <div className="flex items-start gap-2.5 min-w-0 basis-full sm:basis-0 sm:flex-1">
              <CheckCircle2
                className={cn(
                  'mt-0.5 h-4 w-4 shrink-0',
                  scopedKrDecisionNotice.state === 'approved'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-foreground/70',
                )}
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-foreground break-words">
                    {scopedKrDecisionNotice.state === 'approved'
                      ? formatKnowledgeReviewText(krCopy.approvedAsVersionLabel, {
                          version: scopedKrDecisionNotice.appliedVersion,
                        })
                      : krCopy.proposalStates.rejected}
                  </span>
                  <span className="font-medium text-foreground/90 break-words">
                    {scopedKrDecisionNotice.entryTitle || scopedKrDecisionNotice.entryId}
                  </span>
                  {scopedKrDecisionNotice.entryTitle &&
                    scopedKrDecisionNotice.entryTitle !== scopedKrDecisionNotice.entryId && (
                      <code className="font-mono text-[11px] text-muted-foreground break-all">
                        {scopedKrDecisionNotice.entryId}
                      </code>
                    )}
                </div>
                <p className="text-muted-foreground leading-relaxed break-words">
                  {scopedKrDecisionNotice.state === 'approved'
                    ? formatKnowledgeReviewText(krCopy.approvedSuccessNotice, {
                        version: scopedKrDecisionNotice.appliedVersion,
                      })
                    : krCopy.rejectedSuccessNotice}
                  {scopedKrDecisionNotice.decidedAt > 0
                    ? ` · ${formatKnowledgeReviewTimestampUtc(scopedKrDecisionNotice.decidedAt, language)}`
                    : ''}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 sm:min-h-8 shrink-0 gap-1 rounded-lg px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-kr-decision-notice-dismiss"
              aria-label={krCopy.dismiss}
              onClick={() => setKrDecisionNotice(null)}
            >
              <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{krCopy.dismiss}</span>
            </Button>
          </section>
        )}

        {scopedError && (
          <section
            role="alert"
            data-testid="inbox-error-state"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-3.5 text-sm"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <h2 className="font-semibold text-destructive">{copy.errorTitle}</h2>
                <p className="text-xs text-foreground/90 break-words">{scopedError}</p>
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-retry-btn"
              disabled={scopedLoading}
              onClick={() => void loadInbox()}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', scopedLoading && 'animate-spin')} aria-hidden="true" />
              <span>{copy.retry}</span>
            </Button>
          </section>
        )}

        {scopedUnsupported ? (
          <section
            data-testid="inbox-unsupported-state"
            className="rounded-xl border border-border bg-card p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/50 text-muted-foreground">
                <Info className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0 space-y-1">
                <h2 className="text-base font-semibold">{copy.unsupportedTitle}</h2>
                <p className="text-sm text-muted-foreground leading-relaxed">{copy.unsupportedBody}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => navigate('/')}
              >
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.emptyOpenChat}</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => navigate('/orchestrate')}
              >
                <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.emptyOpenOrchestration}</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-3.5 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => navigate('/work')}
              >
                <FolderKanban className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.emptyOpenWork}</span>
              </Button>
            </div>
          </section>
        ) : scopedLoading && !scopedHasLoaded ? (
          <div className="space-y-3" data-testid="inbox-loading-skeleton" aria-busy="true">
            <div
              className={cn(
                'grid grid-cols-2 gap-2.5 sm:grid-cols-3',
                knowledgeReviewEnabled ? 'lg:grid-cols-6' : 'lg:grid-cols-5',
              )}
            >
              {(knowledgeReviewEnabled ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4]).map((slot) => (
                <div
                  key={slot}
                  className={cn(
                    'h-20 animate-pulse rounded-xl border border-border bg-muted/40',
                    !knowledgeReviewEnabled && slot === 4 && 'col-span-2 sm:col-span-1',
                  )}
                />
              ))}
            </div>
            <div className="h-36 animate-pulse rounded-xl border border-border bg-muted/30" />
            <div className="h-32 animate-pulse rounded-xl border border-border bg-muted/30" />
          </div>
        ) : scopedHasLoaded ? (
          <>
            <section
              aria-label={copy.summaryTotal}
              data-testid="inbox-summary-strip"
              className="border-b border-border pb-3"
            >
              <div
                role="tablist"
                aria-label={copy.filterAriaLabel}
                data-testid="inbox-filter-tabs"
                className="flex flex-wrap items-stretch gap-2"
              >
                {filterTabs.map((tab) => {
                  const selected = scopedActiveFilter === tab.key;
                  const tabId = filterTabId(tab.key);
                  return (
                    <button
                      key={tab.key}
                      ref={(el) => {
                        tabRefs.current[tab.key] = el;
                      }}
                      type="button"
                      role="tab"
                      id={tabId}
                      aria-selected={selected}
                      aria-controls="inbox-tabpanel"
                      data-testid={tabId}
                      onClick={() => setActiveFilter(tab.key)}
                      onKeyDown={(event) => handleTabKeyDown(event, tab.key)}
                      className={cn(
                        'inline-flex min-h-11 sm:min-h-10 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                        selected
                          ? 'border-[var(--brand-border)] bg-[var(--brand-surface)] text-foreground shadow-2xs'
                          : 'border-border bg-card text-muted-foreground hover:bg-accent/70 hover:text-foreground',
                      )}
                    >
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', tab.dotClass)} aria-hidden="true" />
                      <span>{tab.label}</span>
                      <span
                        data-testid={tab.countTestId}
                        className={cn(
                          'rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-none',
                          selected
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted text-foreground',
                        )}
                      >
                        {tab.count}
                      </span>
                      {tab.subText && (
                        <span className="text-[10.5px] font-medium text-muted-foreground tabular-nums">
                          {tab.subText}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>

            {scopedSnapshot.unavailableRunIds.length > 0 && (
              <section
                data-testid="inbox-unavailable-panel"
                className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-4 space-y-3"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 space-y-1">
                    <h2 className="text-sm font-semibold text-foreground">
                      {scopedSnapshot.unavailableRunIds.length === 1
                        ? copy.unavailableTitleSingle
                        : formatActionInboxText(copy.unavailableTitlePlural, {
                            count: scopedSnapshot.unavailableRunIds.length,
                          })}
                    </h2>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {copy.unavailableBody}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {scopedSnapshot.unavailableRunIds.map((runId) => (
                    <button
                      key={runId}
                      type="button"
                      data-testid={`inbox-unavailable-run-${runId}`}
                      onClick={() => navigate(buildInboxRunPath(runId))}
                      className="inline-flex min-h-11 sm:min-h-8 max-w-full items-center gap-1.5 rounded-lg border border-amber-500/35 bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="shrink-0 text-muted-foreground">{copy.unavailableOpenRun}:</span>
                      <code className="truncate font-mono">{runId}</code>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {scopedSnapshot.scheduleIssuesUnavailable && (
              <ScheduleIssuesUnavailableBanner copy={copy} onNavigate={navigate} />
            )}

            {knowledgeReviewEnabled && scopedSnapshot.knowledgeReviewsUnavailable && (
              <KnowledgeReviewsUnavailableBanner copy={copy} onNavigate={navigate} />
            )}

            {(scopedSnapshot.hasMoreRuns ||
              scopedSnapshot.hasMoreDeliveries ||
              scopedSnapshot.hasMoreScheduleIssues ||
              (knowledgeReviewEnabled && scopedSnapshot.hasMoreKnowledgeReviews)) && (
              <div className="space-y-2.5">
                {scopedSnapshot.hasMoreRuns && (
                  <div
                    data-testid="inbox-more-runs-banner"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-semibold text-foreground">
                          {formatActionInboxText(copy.moreRunsTitle, { limit: INBOX_RUN_LIMIT })}
                        </div>
                        <p className="text-xs text-muted-foreground">{copy.moreRunsBody}</p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="inbox-more-runs-link"
                      onClick={() => navigate('/orchestrate')}
                    >
                      <span>{copy.moreRunsAction}</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                )}

                {scopedSnapshot.hasMoreDeliveries && (
                  <div
                    data-testid="inbox-more-deliveries-banner"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-semibold text-foreground">{copy.moreDeliveriesTitle}</div>
                        <p className="text-xs text-muted-foreground">{copy.moreDeliveriesBody}</p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="inbox-more-deliveries-link"
                      onClick={() => navigate('/work')}
                    >
                      <span>{copy.moreDeliveriesAction}</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                )}

                {scopedSnapshot.hasMoreScheduleIssues && (
                  <MoreScheduleIssuesBanner copy={copy} onNavigate={navigate} />
                )}

                {knowledgeReviewEnabled && scopedSnapshot.hasMoreKnowledgeReviews && (
                  <MoreKnowledgeReviewsBanner copy={copy} />
                )}
              </div>
            )}

            <div
              id="inbox-tabpanel"
              role="tabpanel"
              aria-labelledby={filterTabId(scopedActiveFilter)}
              data-testid="inbox-items-region"
            >
              {showIncompleteEmpty ? null : items.length === 0 ? (
                <section
                  data-testid="inbox-empty-state"
                  className="rounded-xl border border-border bg-card px-6 py-10 text-center space-y-4"
                >
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <h2 className="text-base font-semibold">{copy.emptyTitle}</h2>
                    <p className="mx-auto max-w-md text-sm text-muted-foreground">{emptyBodyText}</p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-4 focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="inbox-empty-chat-btn"
                      onClick={() => navigate('/')}
                    >
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{copy.emptyOpenChat}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-4 focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="inbox-empty-orchestration-btn"
                      onClick={() => navigate('/orchestrate')}
                    >
                      <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{copy.emptyOpenOrchestration}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="min-h-11 sm:min-h-9 gap-1.5 rounded-lg px-4 focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="inbox-empty-work-btn"
                      onClick={() => navigate('/work')}
                    >
                      <FolderKanban className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{copy.emptyOpenWork}</span>
                    </Button>
                  </div>
                </section>
              ) : visibleItems.length === 0 ? (
                <section
                  data-testid="inbox-filter-empty-state"
                  className="rounded-xl border border-border bg-card px-6 py-8 text-center space-y-3"
                >
                  <h2 className="text-sm font-semibold">{copy.filterEmptyTitle}</h2>
                  <p className="text-xs text-muted-foreground">{copy.filterEmptyBody}</p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="min-h-11 sm:min-h-9 rounded-lg px-4 focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setActiveFilter('all');
                      setSearchQuery('');
                    }}
                  >
                    {copy.showAllItems}
                  </Button>
                </section>
              ) : (
                <div className="inbox-split-layout" data-testid="inbox-split-layout">
                  <ol className="space-y-3" data-testid="inbox-items-list">
                    {visibleItems.map(renderItem)}
                  </ol>
                  {renderInspectorPanel()}
                </div>
              )}
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}
