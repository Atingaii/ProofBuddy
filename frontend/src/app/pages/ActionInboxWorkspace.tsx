import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Folder,
  FolderKanban,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  HelpCircle,
  Inbox,
  Info,
  MessageSquare,
  Moon,
  PackageCheck,
  RefreshCw,
  Server,
  Shield,
  ShieldCheck,
  Sparkles,
  Sun,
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
import { BrandIcon } from '../components/BrandIcon';
import { MobileViewport } from '../components/MobileSurface';
import { Button } from '../components/ui';
import { cn } from '../lib/utils';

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
  isDarkMode,
  setIsDarkMode,
  language,
  setLanguage,
  navigate,
}: ActionInboxWorkspaceProps) {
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
    return (
      <li key={item.id}>
        <article
          data-testid={`inbox-item-approval-${approval.requestId}`}
          data-inbox-kind="approval"
          data-inbox-priority={item.priority}
          className="rounded-xl border border-amber-500/40 bg-card shadow-xs transition-colors"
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
          className={cn(
            'rounded-xl border bg-card shadow-xs transition-colors',
            blocking ? 'border-blue-500/40' : 'border-border',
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

    return (
      <li key={item.id}>
        <article
          data-testid={`inbox-item-delivery-${delivery.deliveryId}`}
          data-inbox-kind="delivery"
          data-inbox-priority={item.priority}
          className="rounded-xl border border-emerald-500/35 bg-card shadow-xs transition-colors"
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

  const scheduleIssuesCount = scopedSnapshot.scheduleIssuesUnavailable ? '—' : counts.scheduleIssues;
  const knowledgeReviewsCount = scopedSnapshot.knowledgeReviewsUnavailable
    ? '—'
    : counts.knowledgeReviews;
  const filterTabs: Array<{ key: ActionInboxFilter; label: string; count: number | string }> = [
    { key: 'all', label: copy.filterAll, count: counts.all },
    { key: 'approvals', label: copy.filterApprovals, count: counts.approvals },
    { key: 'questions', label: copy.filterQuestions, count: counts.questions },
    { key: 'deliveries', label: copy.filterDeliveries, count: counts.deliveries },
    { key: 'schedule_issues', label: copy.filterScheduleIssues, count: scheduleIssuesCount },
    ...(knowledgeReviewEnabled
      ? [
          {
            key: 'knowledge_reviews' as const,
            label: copy.filterKnowledgeReviews,
            count: knowledgeReviewsCount,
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
    <div className="phone-page min-h-screen bg-background text-foreground flex flex-col overflow-x-clip font-sans">
      <MobileViewport />
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-6 sm:min-h-14">
          <div className="flex min-w-0 items-center gap-2">
            <BrandIcon size={24} className="shrink-0" />
            <span className="text-sm font-semibold tracking-tight">{copy.brand}</span>
            <span className="text-border" aria-hidden="true">/</span>
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground truncate">
              <Inbox className="h-4 w-4 shrink-0 text-foreground" aria-hidden="true" />
              <span className="truncate">{copy.pageTitle}</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-nav-chat"
              onClick={() => navigate('/')}
            >
              <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.navChat}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-nav-orchestration"
              onClick={() => navigate('/orchestrate')}
            >
              <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.navOrchestration}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-nav-work"
              onClick={() => navigate('/work')}
            >
              <FolderKanban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.navWork}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-nav-assistant"
              onClick={() => navigate('/workspace')}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.navAssistant}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1.5 rounded-lg px-3 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-refresh-btn"
              disabled={scopedLoading}
              onClick={() => void loadInbox()}
            >
              <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', scopedLoading && 'animate-spin')} aria-hidden="true" />
              <span>{scopedLoading ? copy.refreshing : copy.refresh}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11 sm:h-8 sm:w-8 sm:min-h-8 sm:min-w-8 rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-theme-toggle"
              aria-label={isDarkMode ? copy.toggleThemeLight : copy.toggleThemeDark}
              title={isDarkMode ? copy.toggleThemeLight : copy.toggleThemeDark}
              onClick={() => setIsDarkMode(!isDarkMode)}
            >
              {isDarkMode ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 sm:min-h-8 gap-1 rounded-lg px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="inbox-language-toggle"
              aria-label={copy.switchLanguageAria}
              onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
            >
              <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.switchLanguage}</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-3 py-4 sm:px-6 sm:py-6 space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h1 className="text-xl font-semibold tracking-tight">{copy.pageTitle}</h1>
            <p className="text-sm text-muted-foreground">{pageSubtitleText}</p>
          </div>
          <div
            role="status"
            aria-live="polite"
            data-testid="inbox-live-status"
            className="text-xs text-muted-foreground tabular-nums"
          >
            {scopedLoading
              ? copy.statusLoading
              : scopedLastUpdatedAt && !scopedError && !scopedUnsupported
                ? `${liveStatusText} · ${formatActionInboxText(copy.lastUpdated, { time: formatClock(scopedLastUpdatedAt, language) })}`
                : liveStatusText}
          </div>
        </div>

        <div
          data-testid="inbox-readonly-note"
          className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground"
        >
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-foreground/70" aria-hidden="true" />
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
              className={cn(
                'grid grid-cols-2 gap-2.5 sm:grid-cols-3',
                knowledgeReviewEnabled ? 'lg:grid-cols-6' : 'lg:grid-cols-5',
              )}
            >
              <div className="min-w-0 rounded-xl border border-border bg-card px-3.5 py-3">
                <div className="truncate text-xs text-muted-foreground">{copy.summaryTotal}</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums" data-testid="inbox-count-all">
                  {counts.all}
                </div>
                {counts.unavailableRuns > 0 && (
                  <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400 tabular-nums break-words">
                    {formatActionInboxText(copy.summaryUnavailable, { count: counts.unavailableRuns })}
                  </div>
                )}
              </div>

              <div className="min-w-0 rounded-xl border border-amber-500/30 bg-card px-3.5 py-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      counts.approvals > 0 ? 'bg-amber-500' : 'bg-muted-foreground/40',
                    )}
                    aria-hidden="true"
                  />
                  <span className="truncate">{copy.summaryApprovals}</span>
                </div>
                <div className="mt-1 text-2xl font-semibold tabular-nums" data-testid="inbox-count-approvals">
                  {counts.approvals}
                </div>
              </div>

              <div className="min-w-0 rounded-xl border border-blue-500/30 bg-card px-3.5 py-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      counts.questions > 0 ? 'bg-blue-500' : 'bg-muted-foreground/40',
                    )}
                    aria-hidden="true"
                  />
                  <span className="truncate">{copy.summaryQuestions}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-2xl font-semibold tabular-nums" data-testid="inbox-count-questions">
                    {counts.questions}
                  </span>
                  {counts.blockingQuestions > 0 && (
                    <span className="text-[11px] font-medium text-blue-700 dark:text-blue-300 tabular-nums">
                      {formatActionInboxText(copy.summaryBlockingCount, {
                        count: counts.blockingQuestions,
                      })}
                    </span>
                  )}
                </div>
              </div>

              <div className="min-w-0 rounded-xl border border-emerald-500/30 bg-card px-3.5 py-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      counts.deliveries > 0 ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                    )}
                    aria-hidden="true"
                  />
                  <span className="truncate">{copy.summaryDeliveries}</span>
                </div>
                <div className="mt-1 text-2xl font-semibold tabular-nums" data-testid="inbox-count-deliveries">
                  {counts.deliveries}
                </div>
              </div>

              <div
                className={cn(
                  'min-w-0 rounded-xl border bg-card px-3.5 py-3',
                  !knowledgeReviewEnabled && 'col-span-2 sm:col-span-1',
                  counts.blockedScheduleIssues > 0
                    ? 'border-rose-500/35'
                    : counts.scheduleIssues > 0 || scopedSnapshot.scheduleIssuesUnavailable
                      ? 'border-amber-500/35'
                      : 'border-border',
                )}
              >
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      counts.blockedScheduleIssues > 0
                        ? 'bg-rose-500'
                        : counts.scheduleIssues > 0 || scopedSnapshot.scheduleIssuesUnavailable
                          ? 'bg-amber-500'
                          : 'bg-muted-foreground/40',
                    )}
                    aria-hidden="true"
                  />
                  <span className="truncate">{copy.summaryScheduleIssues}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span
                    className="text-2xl font-semibold tabular-nums"
                    data-testid="inbox-count-schedule-issues"
                  >
                    {scheduleIssuesCount}
                  </span>
                  {counts.blockedScheduleIssues > 0 && (
                    <span className="text-[11px] font-medium text-rose-700 dark:text-rose-300 tabular-nums">
                      {formatActionInboxText(copy.summaryBlockedCount, {
                        count: counts.blockedScheduleIssues,
                      })}
                    </span>
                  )}
                </div>
                {scopedSnapshot.scheduleIssuesUnavailable && (
                  <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400 break-words">
                    {copy.summaryScheduleIssuesUnavailable}
                  </div>
                )}
              </div>

              {knowledgeReviewEnabled && (
                <div
                  className={cn(
                    'min-w-0 rounded-xl border bg-card px-3 py-3',
                    scopedSnapshot.knowledgeReviewsUnavailable
                      ? 'border-amber-500/35'
                      : counts.knowledgeReviews > 0
                        ? 'border-violet-500/35'
                        : 'border-border',
                  )}
                >
                  <div
                    className="flex items-center gap-1.5 text-xs text-muted-foreground"
                    title={copy.summaryKnowledgeReviews}
                  >
                    <span
                      className={cn(
                        'h-2 w-2 shrink-0 rounded-full',
                        scopedSnapshot.knowledgeReviewsUnavailable
                          ? 'bg-amber-500'
                          : counts.knowledgeReviews > 0
                            ? 'bg-violet-500'
                            : 'bg-muted-foreground/40',
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate">{copy.summaryKnowledgeReviews}</span>
                  </div>
                  <div
                    className="mt-1 text-2xl font-semibold tabular-nums"
                    data-testid="inbox-count-knowledge-reviews"
                  >
                    {knowledgeReviewsCount}
                  </div>
                  {scopedSnapshot.knowledgeReviewsUnavailable && (
                    <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400 break-words">
                      {copy.summaryKnowledgeReviewsUnavailable}
                    </div>
                  )}
                </div>
              )}
            </section>

            <div
              role="tablist"
              aria-label={copy.filterAriaLabel}
              data-testid="inbox-filter-tabs"
              className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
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
                      'inline-flex min-h-11 sm:min-h-9 items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                      selected
                        ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                        : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-none',
                        selected
                          ? 'bg-primary-foreground/20 text-primary-foreground'
                          : 'bg-muted text-foreground',
                      )}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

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
              ) : filteredItems.length === 0 ? (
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
                    onClick={() => setActiveFilter('all')}
                  >
                    {copy.showAllItems}
                  </Button>
                </section>
              ) : (
                <ol className="space-y-3" data-testid="inbox-items-list">
                  {filteredItems.map(renderItem)}
                </ol>
              )}
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}
