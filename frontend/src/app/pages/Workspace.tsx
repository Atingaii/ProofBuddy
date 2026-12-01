import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  Command,
  FolderKanban,
  GitBranch,
  ImagePlus,
  Inbox,
  Menu,
  PanelLeft,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Send,
  Server,
  Share2,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type {
  Agent,
  ApprovalRequest,
  ChatItem,
  ChatRuntime,
  ChatUsagePage,
  Envelope,
  ImageAttachment,
  Message,
  Run,
  Session,
  ShareInfo,
  ToolEvent,
  UserAccount,
} from '../lib/types';
import type { Language, UIText } from '../lib/i18n';
import { actionInboxNavLabel } from '../lib/actionInboxI18n';
import {
  classifySessionDetailError,
  parseSessionDetailResponse,
  stripSidFromSearch,
  upsertSessionInList,
  type DeepLinkStatus,
  type SessionDetailLookupResult,
} from '../lib/chatDeepLink';
import { chatDraftTarget, useChatDraft } from '../lib/chatDrafts';
import {
  canPersistNavigationContinuity,
  chatScrollTargetKey,
  forgetChatSession,
  isDefinitiveInvalidationError,
  isOwnedByAccount,
  pickRecoveredChatSession,
  readChatContinuity,
  readInitialChatAgentId,
  readTranscriptScroll,
  rememberChatAgentSelection,
  rememberChatSession,
  writeTranscriptScroll,
  type TranscriptScrollSnapshot,
} from '../lib/navigationContinuity';
import {
  applyTranscriptScrollSnapshot,
  captureTranscriptScrollSnapshot,
} from '../lib/transcriptScroll';
import {
  availableExplicitChatRuntimes,
  buildCreateSessionBody,
  CHAT_RUNTIME_ANTIGRAVITY,
  CHAT_RUNTIME_OPENCODE,
  isChatRuntimeUnavailableError,
  isSessionRuntimeUnavailableOnAgent,
  normalizeSessionRuntime,
} from '../lib/chatRuntime';
import {
  describeChatUsageSummary,
  formatCompactTokenCount,
  isChatStatsUnsupportedError,
  normalizeChatUsagePage,
} from '../lib/chatUsage';
import { beginStatsRequest, StatsTimeoutError } from '../lib/statsRequest';
import { AgentSelector } from '../components/AgentSelector';
import { ApprovalCard } from '../components/chat/ApprovalCard';
import { ChatRuntimePicker } from '../components/chat/ChatRuntimePicker';
import { ChatUsagePanel } from '../components/chat/ChatUsagePanel';
import { TakeoverHint } from '../components/chat/TakeoverHint';
import { MessageItem, ToolItem } from '../components/chat/MessageItem';
import { RenameSessionModal, SettingsModal } from '../components/Settings';
import { MobileSurface, MobileViewport } from '../components/MobileSurface';
import { MoreHorizontal } from 'lucide-react';
import { SidebarContent } from '../components/SidebarContent';
import { Button } from '../components/ui';
import {
  activeStatus,
  approvalStatusFromDecision,
  cn,
  copyText,
  displaySessionTitle,
  isNearBottom,
  newID,
  preferredAgentID,
  readImageAttachment,
  sessionDateLabel,
  startWSHeartbeat,
  titleFromPrompt,
  waitForOpen,
} from '../lib/utils';

const CHAT_USAGE_PAGE_LIMIT = 100;
const SCROLL_SAVE_THROTTLE_MS = 100;

export function Workspace({
  user,
  onLogout,
  isDarkMode,
  setIsDarkMode,
  language,
  setLanguage,
  t,
  navigate,
  locationSearch,
}: {
  user: UserAccount;
  onLogout: () => void;
  isDarkMode: boolean;
  setIsDarkMode: (value: boolean) => void;
  language: Language;
  setLanguage: (value: Language) => void;
  t: UIText;
  navigate: (path: string, options?: { replace?: boolean }) => void;
  locationSearch?: string;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<'cli' | ''>('');
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState(() => readInitialChatAgentId(user.id));
  const draftTarget = chatDraftTarget(activeSessionId, selectedAgentId);
  const {
    text: inputVal,
    setText: setInputVal,
    clearSubmitted: clearSubmittedDraft,
  } = useChatDraft(user.id, draftTarget);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [runner, setRunner] = useState('-');
  const [thread, setThread] = useState('-');
  // Native local-takeover info for ACP-backed sessions (target B).
  const [nativeResumeCommand, setNativeResumeCommand] = useState('');
  const [nativeResumeId, setNativeResumeId] = useState('');
  const [takeoverCopied, setTakeoverCopied] = useState(false);
  const [takeoverExpanded, setTakeoverExpanded] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState(t.disconnected);
  const [activeRun, setActiveRun] = useState<Run | null>(null);
  const [pendingRuntime, setPendingRuntime] = useState<'' | ChatRuntime>('');
  const [createRuntimeError, setCreateRuntimeError] = useState('');
  const [wsRuntimeUnavailable, setWsRuntimeUnavailable] = useState<{ sid: string; message: string } | null>(null);
  const [reconnectingSession, setReconnectingSession] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [usagePage, setUsagePage] = useState<ChatUsagePage | null>(null);
  const [usageCursors, setUsageCursors] = useState<string[]>(['']);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState('');
  const [usageTimedOut, setUsageTimedOut] = useState(false);
  const [usageUnsupported, setUsageUnsupported] = useState(false);
  const [search, setSearch] = useState('');
  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [sharingSessionId, setSharingSessionId] = useState('');
  const [shareCopiedSessionId, setShareCopiedSessionId] = useState('');
  const [deletingSessionId, setDeletingSessionId] = useState('');
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [scrollHydrationTick, setScrollHydrationTick] = useState(0);
  const scrollHydrationTickRef = useRef(0);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [rememberedLookup, setRememberedLookup] = useState<{ agentId: string } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messageScrollRef = useRef<HTMLDivElement | null>(null);
  const messageEndRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const hydratedScrollSessionIdRef = useRef('');
  const pendingScrollRestoreRef = useRef<{ sessionId: string; snapshot: TranscriptScrollSnapshot | null } | null>(null);
  const restoringScrollRef = useRef(false);
  const restoreReleaseFrameRef = useRef<number | null>(null);
  const lastCapturedScrollRef = useRef<{ sessionId: string; snapshot: TranscriptScrollSnapshot } | null>(null);
  const scrollThrottleTimerRef = useRef<number | null>(null);
  const scrollThrottleLastWriteAtRef = useRef(0);
  const scrollThrottlePendingRef = useRef<{ sessionId: string; snapshot: TranscriptScrollSnapshot } | null>(null);
  const loggingOutRef = useRef(false);
  const mountedRef = useRef(false);
  const creatingSessionRef = useRef(false);
  const itemsCountRef = useRef(0);
  itemsCountRef.current = items.length;
  const activeSessionIdRef = useRef('');
  const selectedAgentIdRef = useRef(selectedAgentId);
  const assistantItemIdRef = useRef<string | null>(null);
  const assistantTextRef = useRef('');
  const refreshAllInFlightRef = useRef<Promise<void> | null>(null);
  const agentSelectionEpochRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const usageRequestRef = useRef<ReturnType<typeof beginStatsRequest<unknown>> | null>(null);
  const usageRequestSeqRef = useRef(0);
  const usageCursorsRef = useRef<string[]>(['']);
  const usageUnsupportedRef = useRef(false);
  const prevGeneratingRef = useRef<{ sid: string; generating: boolean }>({ sid: '', generating: false });
  const agentsRef = useRef<Agent[]>([]);
  const sessionsRef = useRef<Session[]>([]);
  const agentsLoadedRef = useRef(false);
  const sessionsLoadedRef = useRef(false);
  const agentsRequestSeqRef = useRef(0);
  const sessionsRequestSeqRef = useRef(0);
  const sessionLoadSeqRef = useRef(0);
  const sessionLoadInFlightSeqRef = useRef(0);
  const reconnectingSessionRef = useRef(false);
  agentsRef.current = agents;
  sessionsRef.current = sessions;
  const currentSearch = locationSearch ?? window.location.search;
  const requestedSid = useMemo(() => {
    const raw = new URLSearchParams(currentSearch).get('sid');
    return raw ? raw.trim() : '';
  }, [currentSearch]);
  const requestedSidRef = useRef(requestedSid);
  requestedSidRef.current = requestedSid;
  const currentSearchRef = useRef(currentSearch);
  currentSearchRef.current = currentSearch;
  const [deepLinkState, setDeepLinkState] = useState<DeepLinkStatus>(() =>
    requestedSid ? { kind: 'resolving', sid: requestedSid } : { kind: 'idle' },
  );
  const deepLinkStateRef = useRef<DeepLinkStatus>(deepLinkState);
  const deepLinkRequestSeqRef = useRef(0);
  const exitedDeepLinkSidRef = useRef('');
  const pinnedLinkedSessionRef = useRef<Session | null>(null);
  const sessionsInFlightPromiseRef = useRef<Promise<Session[]> | null>(null);
  const deepLinkCopyRef = useRef({
    unavailableBody: t.linkedSessionUnavailableBody,
    loadErrorBody: t.linkedSessionLoadErrorBody,
    connectionError: t.connectionError,
  });
  deepLinkCopyRef.current = {
    unavailableBody: t.linkedSessionUnavailableBody,
    loadErrorBody: t.linkedSessionLoadErrorBody,
    connectionError: t.connectionError,
  };

  const updateDeepLinkState = useCallback((next: DeepLinkStatus) => {
    deepLinkStateRef.current = next;
    setDeepLinkState(next);
  }, []);

  const isDeepLinkBlocking = Boolean(
    requestedSid &&
      exitedDeepLinkSidRef.current !== requestedSid &&
      (deepLinkState.kind !== 'resolved' || deepLinkState.sid !== requestedSid),
  );

  const isDeepLinkBlockingNow = useCallback(() => {
    const sid = requestedSidRef.current;
    if (!sid || exitedDeepLinkSidRef.current === sid) return false;
    const status = deepLinkStateRef.current;
    return status.kind !== 'resolved' || status.sid !== sid;
  }, []);

  const activeSession = sessions.find((session) => session.id === activeSessionId) || null;
  const awaitingTranscript = Boolean(activeSessionId && hydratedScrollSessionIdRef.current !== activeSessionId);
  const wrongAgent = Boolean(activeSession && activeSession.agentId !== selectedAgentId);
  const composerBlocked = isDeepLinkBlocking || awaitingTranscript || wrongAgent ||
    (!activeSessionId && (refreshingAll || rememberedLookup?.agentId === selectedAgentId));
  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId) || null;
  const activeSessionAgent = useMemo(
    () => agents.find((agent) => agent.id === activeSession?.agentId) || selectedAgent,
    [agents, activeSession?.agentId, selectedAgent],
  );
  const onlineAgent = selectedAgent?.online ? selectedAgent : agents.find((agent) => agent.online);
  const isGenerating = Boolean(activeRun && activeStatus(activeRun.status));
  const explicitChatRuntimes = useMemo(
    () => availableExplicitChatRuntimes(selectedAgent),
    [selectedAgent],
  );
  const antigravityAvailable = explicitChatRuntimes.includes(CHAT_RUNTIME_ANTIGRAVITY);
  const opencodeAvailable = explicitChatRuntimes.includes(CHAT_RUNTIME_OPENCODE);
  const activeSessionRuntime = normalizeSessionRuntime(activeSession?.runtime);
  const activeSessionRuntimeLabel =
    activeSessionRuntime === CHAT_RUNTIME_ANTIGRAVITY
      ? t.chatRuntimeAntigravity
      : activeSessionRuntime === CHAT_RUNTIME_OPENCODE
        ? t.chatRuntimeOpenCode
        : activeSessionRuntime;
  const proactiveRuntimeAvailability = useMemo(
    () => isSessionRuntimeUnavailableOnAgent(activeSession, activeSessionAgent),
    [activeSession, activeSessionAgent],
  );
  const activeWsRuntimeUnavailable = Boolean(activeSessionId && wsRuntimeUnavailable?.sid === activeSessionId);
  const showRuntimeUnavailableBanner = Boolean(
    activeSession && (activeWsRuntimeUnavailable || proactiveRuntimeAvailability.unavailable),
  );
  const runtimeUnavailableTitle = useMemo(() => {
    if (activeSessionRuntime === CHAT_RUNTIME_OPENCODE) {
      return t.chatRuntimeOpenCodeUnavailableTitle;
    }
    if (activeSessionRuntime === CHAT_RUNTIME_ANTIGRAVITY) {
      return t.chatRuntimeUnavailableTitle;
    }
    return t.chatRuntimeGenericUnavailableTitle;
  }, [
    activeSessionRuntime,
    t.chatRuntimeGenericUnavailableTitle,
    t.chatRuntimeOpenCodeUnavailableTitle,
    t.chatRuntimeUnavailableTitle,
  ]);
  const runtimeUnavailableBody = useMemo(() => {
    if (proactiveRuntimeAvailability.reason === 'offline' && !activeWsRuntimeUnavailable) {
      return t.chatRuntimeOfflineBody;
    }
    if (activeSessionRuntime === CHAT_RUNTIME_OPENCODE) {
      return t.chatRuntimeOpenCodeUnavailableBody;
    }
    if (activeSessionRuntime === CHAT_RUNTIME_ANTIGRAVITY) {
      return t.chatRuntimeUnavailableBody;
    }
    return t.chatRuntimeUnavailableGenericBody;
  }, [
    activeSessionRuntime,
    activeWsRuntimeUnavailable,
    proactiveRuntimeAvailability.reason,
    t.chatRuntimeOfflineBody,
    t.chatRuntimeOpenCodeUnavailableBody,
    t.chatRuntimeUnavailableBody,
    t.chatRuntimeUnavailableGenericBody,
  ]);
  const agentSessions = useMemo(() => {
    if (!selectedAgent?.id) return [];
    return sessions.filter((session) => session.agentId === selectedAgent.id);
  }, [sessions, selectedAgent?.id]);

  const fetchAgents = useCallback(async () => {
    const seq = ++agentsRequestSeqRef.current;
    const data = await api<{ agents: Agent[] }>('/api/agents');
    const nextAgents = (data.agents || []).filter((agent) => isOwnedByAccount(agent, user.id));
    if (seq !== agentsRequestSeqRef.current) return null;
    agentsLoadedRef.current = true;
    agentsRef.current = nextAgents;
    setAgents(nextAgents);
    setSelectedAgentId((current) => {
      const resolvedDeepLink =
        deepLinkStateRef.current.kind === 'resolved' &&
        activeSessionIdRef.current === deepLinkStateRef.current.sid
          ? deepLinkStateRef.current.session
          : null;
      const preferredCurrent = resolvedDeepLink?.agentId || current;
      const next =
        resolvedDeepLink?.agentId && !nextAgents.some((agent) => agent.id === resolvedDeepLink.agentId)
          ? resolvedDeepLink.agentId
          : preferredAgentID(nextAgents, preferredCurrent);
      selectedAgentIdRef.current = next;
      return next;
    });
    return nextAgents;
  }, [user.id]);

  const loadAgents = useCallback(async () => {
    const nextAgents = await fetchAgents();
    return nextAgents ?? agentsRef.current;
  }, [fetchAgents]);

  const refreshAgentsQuietly = useCallback(async () => {
    await fetchAgents();
  }, [fetchAgents]);

  const loadSessions = useCallback(async () => {
    const seq = ++sessionsRequestSeqRef.current;
    const promise = (async () => {
      const data = await api<{ sessions: Session[] }>('/api/sessions');
      let nextSessions = (data.sessions || []).filter((session) => isOwnedByAccount(session, user.id));
      if (seq !== sessionsRequestSeqRef.current) return sessionsRef.current;
      const pinned = pinnedLinkedSessionRef.current;
      if (
        pinned &&
        isOwnedByAccount(pinned, user.id) &&
        (activeSessionIdRef.current === pinned.id ||
          (requestedSidRef.current === pinned.id && exitedDeepLinkSidRef.current !== pinned.id))
      ) {
        const freshInList = nextSessions.find((session) => session.id === pinned.id);
        if (!freshInList) {
          nextSessions = upsertSessionInList(nextSessions, pinned);
        } else {
          const mergedPinned: Session = {
            ...pinned,
            ...freshInList,
            ...(freshInList.nativeResumeId
              ? { nativeResumeId: freshInList.nativeResumeId }
              : pinned.nativeResumeId
                ? { nativeResumeId: pinned.nativeResumeId }
                : {}),
          };
          pinnedLinkedSessionRef.current = mergedPinned;
          nextSessions = upsertSessionInList(nextSessions, mergedPinned);
        }
      }
      sessionsLoadedRef.current = true;
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      return nextSessions;
    })();
    sessionsInFlightPromiseRef.current = promise;
    try {
      return await promise;
    } finally {
      if (sessionsInFlightPromiseRef.current === promise) {
        sessionsInFlightPromiseRef.current = null;
      }
    }
  }, [user.id]);

  const appendSystem = useCallback((content: string) => {
    setItems((current) => [...current, { id: newID('sys'), type: 'message', role: 'system', content, createdAt: Math.floor(Date.now() / 1000) }]);
  }, []);

  const closeWS = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptRef.current = 0;
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  }, []);

  const loadMessages = useCallback(async (sessionId: string, expectedSeq = sessionLoadSeqRef.current) => {
    const data = await api<{ messages: Message[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/messages`);
    if (expectedSeq !== sessionLoadSeqRef.current || activeSessionIdRef.current !== sessionId) return false;
    setItems((data.messages || []).map((message) => ({
      id: message.id,
      type: 'message',
      role: message.role,
      content: message.content,
      createdAt: message.createdAt,
    })));
    assistantItemIdRef.current = null;
    assistantTextRef.current = '';
    return true;
  }, []);

  const cancelRestoreReleaseFrame = useCallback(() => {
    if (restoreReleaseFrameRef.current !== null) {
      window.cancelAnimationFrame(restoreReleaseFrameRef.current);
      restoreReleaseFrameRef.current = null;
    }
  }, []);

  const cancelPendingScrollSave = useCallback(() => {
    if (scrollThrottleTimerRef.current !== null) {
      window.clearTimeout(scrollThrottleTimerRef.current);
      scrollThrottleTimerRef.current = null;
    }
    scrollThrottlePendingRef.current = null;
  }, []);

  const persistScrollSnapshotNow = useCallback((sessionId: string, snapshot: TranscriptScrollSnapshot) => {
    if (loggingOutRef.current || !canPersistNavigationContinuity(user.id)) return;
    const targetKey = chatScrollTargetKey(sessionId);
    if (!targetKey) return;
    writeTranscriptScroll(user.id, targetKey, snapshot);
    scrollThrottleLastWriteAtRef.current = Date.now();
    lastCapturedScrollRef.current = { sessionId, snapshot };
  }, [user.id]);

  const persistBottomScrollSnapshot = useCallback((sessionId: string) => {
    if (loggingOutRef.current || !canPersistNavigationContinuity(user.id) || !sessionId) return;
    const container = messageScrollRef.current;
    const scrollHeight = container && Number.isFinite(container.scrollHeight) ? Math.max(0, container.scrollHeight) : 0;
    const clientHeight = container && Number.isFinite(container.clientHeight) ? Math.max(0, container.clientHeight) : 0;
    const maxTop = Math.max(0, Math.round(scrollHeight - clientHeight));
    cancelPendingScrollSave();
    persistScrollSnapshotNow(sessionId, {
      mode: 'bottom',
      scrollTop: maxTop,
      scrollHeight,
      clientHeight,
      updatedAt: Date.now(),
    });
  }, [cancelPendingScrollSave, persistScrollSnapshotNow, user.id]);

  const scheduleScrollSnapshotSave = useCallback((sessionId: string, snapshot: TranscriptScrollSnapshot) => {
    if (loggingOutRef.current || !canPersistNavigationContinuity(user.id)) return;
    lastCapturedScrollRef.current = { sessionId, snapshot };
    const now = Date.now();
    const elapsed = now - scrollThrottleLastWriteAtRef.current;
    if (elapsed >= SCROLL_SAVE_THROTTLE_MS && scrollThrottleTimerRef.current === null) {
      persistScrollSnapshotNow(sessionId, snapshot);
      return;
    }
    scrollThrottlePendingRef.current = { sessionId, snapshot };
    if (scrollThrottleTimerRef.current === null) {
      const remaining = Math.max(0, SCROLL_SAVE_THROTTLE_MS - elapsed);
      scrollThrottleTimerRef.current = window.setTimeout(() => {
        scrollThrottleTimerRef.current = null;
        const pending = scrollThrottlePendingRef.current;
        scrollThrottlePendingRef.current = null;
        if (
          !loggingOutRef.current &&
          canPersistNavigationContinuity(user.id) &&
          pending &&
          activeSessionIdRef.current === pending.sessionId &&
          hydratedScrollSessionIdRef.current === pending.sessionId &&
          !restoringScrollRef.current &&
          !pendingScrollRestoreRef.current
        ) {
          persistScrollSnapshotNow(pending.sessionId, pending.snapshot);
        }
      }, remaining);
    }
  }, [persistScrollSnapshotNow, user.id]);

  const flushActiveScrollSnapshot = useCallback(() => {
    const pending = scrollThrottlePendingRef.current;
    cancelPendingScrollSave();
    if (loggingOutRef.current || !canPersistNavigationContinuity(user.id)) return;
    const sessionId = activeSessionIdRef.current;
    if (
      !sessionId ||
      hydratedScrollSessionIdRef.current !== sessionId ||
      restoringScrollRef.current ||
      pendingScrollRestoreRef.current ||
      itemsCountRef.current === 0 ||
      isDeepLinkBlockingNow()
    ) {
      return;
    }
    const container = messageScrollRef.current;
    const liveSnapshot = container ? captureTranscriptScrollSnapshot(container) : null;
    if (liveSnapshot) {
      persistScrollSnapshotNow(sessionId, liveSnapshot);
      return;
    }
    if (pending && pending.sessionId === sessionId) {
      persistScrollSnapshotNow(sessionId, pending.snapshot);
      return;
    }
    if (lastCapturedScrollRef.current && lastCapturedScrollRef.current.sessionId === sessionId) {
      persistScrollSnapshotNow(sessionId, lastCapturedScrollRef.current.snapshot);
    }
  }, [cancelPendingScrollSave, isDeepLinkBlockingNow, persistScrollSnapshotNow, user.id]);

  const flushActiveScrollSnapshotRef = useRef(flushActiveScrollSnapshot);
  flushActiveScrollSnapshotRef.current = flushActiveScrollSnapshot;

  const scrollMessagesToBottom = useCallback((behavior: ScrollBehavior = 'smooth', options?: { persistBottom?: boolean }) => {
    const container = messageScrollRef.current;
    if (!container) return;
    if (behavior === 'auto') {
      const prevBehavior = container.style.scrollBehavior;
      container.style.scrollBehavior = 'auto';
      try {
        container.scrollTop = container.scrollHeight;
      } finally {
        container.style.scrollBehavior = prevBehavior;
      }
    } else {
      const target = messageEndRef.current;
      if (target) {
        target.scrollIntoView({ block: 'end', behavior });
      } else {
        container.scrollTo({ top: container.scrollHeight, behavior });
      }
    }
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
    if (options?.persistBottom) {
      const sessionId = activeSessionIdRef.current;
      if (
        sessionId &&
        hydratedScrollSessionIdRef.current === sessionId &&
        !pendingScrollRestoreRef.current &&
        !isDeepLinkBlockingNow()
      ) {
        persistBottomScrollSnapshot(sessionId);
      }
    }
  }, [isDeepLinkBlockingNow, persistBottomScrollSnapshot]);

  const updateMessageScrollState = useCallback(() => {
    if (restoringScrollRef.current) return;
    const container = messageScrollRef.current;
    if (!container) {
      setShowScrollBottom(false);
      return;
    }
    const nearBottom = isNearBottom(container);
    stickToBottomRef.current = nearBottom;
    setShowScrollBottom(items.length > 0 && !nearBottom);

    const sessionId = activeSessionIdRef.current;
    if (
      !sessionId ||
      hydratedScrollSessionIdRef.current !== sessionId ||
      pendingScrollRestoreRef.current ||
      items.length === 0 ||
      isDeepLinkBlockingNow()
    ) {
      return;
    }
    const snapshot = captureTranscriptScrollSnapshot(container);
    if (snapshot) {
      scheduleScrollSnapshotSave(sessionId, snapshot);
    }
  }, [isDeepLinkBlockingNow, items.length, scheduleScrollSnapshotSave]);

  const loadRuns = useCallback(async (sessionId: string, expectedSeq = sessionLoadSeqRef.current) => {
    const data = await api<{ runs: Run[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/runs`);
    if (expectedSeq !== sessionLoadSeqRef.current || activeSessionIdRef.current !== sessionId) return false;
    setActiveRun((data.runs || []).find((run) => activeStatus(run.status)) || null);
    return true;
  }, []);

  const cancelUsageRequest = useCallback(() => {
    usageRequestSeqRef.current += 1;
    usageRequestRef.current?.cancel();
    usageRequestRef.current = null;
  }, []);

  const resetUsageState = useCallback(() => {
    cancelUsageRequest();
    setUsagePage(null);
    setUsageCursors(['']);
    usageCursorsRef.current = [''];
    setUsageLoading(false);
    setUsageError('');
    setUsageTimedOut(false);
    setUsageUnsupported(false);
    usageUnsupportedRef.current = false;
  }, [cancelUsageRequest]);

  const loadUsagePage = useCallback((
    sessionId: string,
    cursor = '',
    options?: { resetUnsupported?: boolean },
  ) => {
    if (!sessionId) {
      resetUsageState();
      return;
    }
    if (!options?.resetUnsupported && usageUnsupportedRef.current) {
      return;
    }
    cancelUsageRequest();
    const seq = usageRequestSeqRef.current;
    setUsageLoading(true);
    setUsageError('');
    setUsageTimedOut(false);
    if (options?.resetUnsupported) {
      setUsageUnsupported(false);
      usageUnsupportedRef.current = false;
    }
    const query = new URLSearchParams({ limit: String(CHAT_USAGE_PAGE_LIMIT) });
    if (cursor) query.set('cursor', cursor);
    const request = beginStatsRequest((signal) =>
      api<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/stats?${query.toString()}`, { signal }),
    );
    usageRequestRef.current = request;
    void request.promise
      .then((raw) => {
        if (seq !== usageRequestSeqRef.current || activeSessionIdRef.current !== sessionId) return;
        setUsagePage(normalizeChatUsagePage(raw));
        setUsageError('');
        setUsageTimedOut(false);
        setUsageUnsupported(false);
        usageUnsupportedRef.current = false;
      })
      .catch((err) => {
        if (seq !== usageRequestSeqRef.current || activeSessionIdRef.current !== sessionId) return;
        if (err instanceof StatsTimeoutError) {
          setUsageTimedOut(true);
          setUsageError(t.chatUsageTimeout);
        } else if (isChatStatsUnsupportedError(err)) {
          setUsageUnsupported(true);
          usageUnsupportedRef.current = true;
          setUsageError('');
          setUsageTimedOut(false);
          setUsagePage(null);
        } else if (err instanceof ApiError && err.status === 404 && err.code === 'NOT_FOUND') {
          setUsagePage(null);
          setUsageError(err.message);
        } else {
          setUsageError(err instanceof Error ? err.message : t.chatUsageFailed);
        }
      })
      .finally(() => {
        if (seq !== usageRequestSeqRef.current) return;
        usageRequestRef.current = null;
        setUsageLoading(false);
      });
  }, [cancelUsageRequest, resetUsageState, t.chatUsageFailed, t.chatUsageTimeout]);

  const refreshUsageFirstPageIfApplicable = useCallback((sessionId: string) => {
    if (!sessionId || activeSessionIdRef.current !== sessionId) return;
    if (usageUnsupportedRef.current) return;
    if (usageCursorsRef.current.length !== 1) return;
    loadUsagePage(sessionId, '');
  }, [loadUsagePage]);

  const clearActiveChat = useCallback((options?: { preserveScroll?: boolean }) => {
    if (options?.preserveScroll !== false) {
      flushActiveScrollSnapshot();
    } else {
      cancelPendingScrollSave();
    }
    cancelRestoreReleaseFrame();
    pendingScrollRestoreRef.current = null;
    hydratedScrollSessionIdRef.current = '';
    restoringScrollRef.current = false;
    lastCapturedScrollRef.current = null;
    scrollThrottleLastWriteAtRef.current = 0;
    sessionLoadSeqRef.current += 1;
    sessionLoadInFlightSeqRef.current = 0;
    closeWS();
    resetUsageState();
    activeSessionIdRef.current = '';
    assistantItemIdRef.current = null;
    assistantTextRef.current = '';
    setActiveSessionId('');
    setItems([]);
    setRunner('-');
    setThread('-');
    setNativeResumeCommand('');
    setNativeResumeId('');
    setTakeoverCopied(false);
    setTakeoverExpanded(false);
    setActiveRun(null);
    setWsRuntimeUnavailable(null);
    setCreateRuntimeError('');
    setConnectionStatus(t.disconnected);
    setShowScrollBottom(false);
  }, [cancelPendingScrollSave, cancelRestoreReleaseFrame, closeWS, flushActiveScrollSnapshot, resetUsageState, t.disconnected]);

  const touchSession = useCallback((sessionId: string) => {
    setSessions((current) => {
      const session = current.find((item) => item.id === sessionId);
      if (!session) return current;
      const updated = { ...session, updatedAt: Math.floor(Date.now() / 1000) };
      return [updated, ...current.filter((item) => item.id !== sessionId)];
    });
  }, []);

  // captureNativeResume reads the optional native local-takeover fields that an
  // ACP-backed Bridge attaches to session_opened / prompt_complete, updates the
  // takeover UI, and persists the native resume id onto the session record so a
  // reopen can rehydrate the hint without waiting for the next turn.
  const captureNativeResume = useCallback((payload: any) => {
    const command = typeof payload?.nativeResumeCommand === 'string' ? payload.nativeResumeCommand : '';
    const nativeId = typeof payload?.nativeResumeId === 'string' ? payload.nativeResumeId : '';
    setNativeResumeCommand(command);
    setNativeResumeId(nativeId);
    setTakeoverCopied(false);
    if (nativeId && activeSessionIdRef.current) {
      const sid = activeSessionIdRef.current;
      if (pinnedLinkedSessionRef.current?.id === sid) {
        pinnedLinkedSessionRef.current = { ...pinnedLinkedSessionRef.current, nativeResumeId: nativeId };
      }
      setSessions((current) => current.map((item) => item.id === sid ? { ...item, nativeResumeId: nativeId } : item));
    }
  }, []);

  const handleEnvelope = useCallback((env: Envelope) => {
    if (!env.sid || env.sid !== activeSessionIdRef.current) return;
    const payload = env.payload || {};

    switch (env.type) {
      case 'status':
        setConnectionStatus(payload.status ? String(payload.status) : t.connected);
        if (payload.runId) {
          setActiveRun({ id: payload.runId, promptId: payload.promptId, status: payload.status || 'running' });
        }
        if (payload.status === 'canceling') {
          setActiveRun((current) => current ? { ...current, status: 'canceling' } : current);
        }
        break;
      case 'session_opened':
        setRunner(payload.runner || '-');
        setThread((prev) => payload.remoteThreadId || prev || '-');
        if (typeof payload.remoteThreadId === 'string' && payload.remoteThreadId) {
          const sid = env.sid;
          const nextRemoteThreadId = payload.remoteThreadId;
          if (pinnedLinkedSessionRef.current?.id === sid) {
            pinnedLinkedSessionRef.current = { ...pinnedLinkedSessionRef.current, remoteThreadId: nextRemoteThreadId };
          }
          setSessions((current) => current.map((item) => item.id === sid ? { ...item, remoteThreadId: nextRemoteThreadId } : item));
        }
        setWsRuntimeUnavailable((current) => (current?.sid === env.sid ? null : current));
        captureNativeResume(payload);
        setConnectionStatus(t.ready);
        break;
      case 'session_update':
        if (payload.runId) {
          setActiveRun((current) => ({
            id: payload.runId,
            promptId: payload.promptId,
            status: current?.status === 'canceling' ? 'canceling' : 'running',
          }));
        }
        if (payload.tool) {
          const tool = payload.tool as ToolEvent;
          const id = tool.id || tool.command || newID('tool');
          setItems((current) => {
            const existing = current.findIndex((item) => item.type === 'tool' && item.id === id);
            const next: ChatItem = { id, type: 'tool', tool };
            if (existing === -1) return [...current, next];
            return current.map((item, index) => index === existing ? next : item);
          });
        }
        if (payload.content) {
          const content = String(payload.content);
          if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
          assistantTextRef.current = content;
          const id = assistantItemIdRef.current;
          setItems((current) => upsertAssistant(current, id, content));
        } else if (payload.delta) {
          if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
          assistantTextRef.current += String(payload.delta);
          const id = assistantItemIdRef.current;
          const content = assistantTextRef.current;
          setItems((current) => upsertAssistant(current, id, content));
        }
        break;
      case 'approval_request':
        if (payload.requestId) {
          const approval = payload as ApprovalRequest;
          setItems((current) => {
            const existing = current.findIndex((item) => item.type === 'approval' && item.approval.requestId === approval.requestId);
            const next: ChatItem = { id: approval.requestId, type: 'approval', approval, status: 'pending' };
            if (existing === -1) return [...current, next];
            // A Bridge retry uses the same request id. Keep an already-clicked
            // decision visible instead of turning the card back into pending.
            return current.map((item, index) => index === existing ? { ...item, approval } : item);
          });
        }
        break;
      case 'prompt_complete':
        if (payload.content) {
          if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
          const content = String(payload.content);
          assistantTextRef.current = content;
          const id = assistantItemIdRef.current;
          setItems((current) => upsertAssistant(current, id, content));
        }
        setThread((prev) => payload.remoteThreadId || prev || '-');
        if (typeof payload.remoteThreadId === 'string' && payload.remoteThreadId) {
          const sid = env.sid;
          const nextRemoteThreadId = payload.remoteThreadId;
          if (pinnedLinkedSessionRef.current?.id === sid) {
            pinnedLinkedSessionRef.current = { ...pinnedLinkedSessionRef.current, remoteThreadId: nextRemoteThreadId };
          }
          setSessions((current) => current.map((item) => item.id === sid ? { ...item, remoteThreadId: nextRemoteThreadId } : item));
        }
        captureNativeResume(payload);
        setActiveRun(null);
        assistantItemIdRef.current = null;
        assistantTextRef.current = '';
        setConnectionStatus(t.ready);
        if (activeSessionIdRef.current) {
          touchSession(activeSessionIdRef.current);
          if (!prevGeneratingRef.current.generating) {
            refreshUsageFirstPageIfApplicable(activeSessionIdRef.current);
          }
        }
        break;
      case 'error':
        if (payload.code === 'SESSION_DELETED') {
          const deletedSid = env.sid;
          const deletedSession = sessionsRef.current.find((item) => item.id === deletedSid);
          if (pinnedLinkedSessionRef.current?.id === deletedSid) {
            pinnedLinkedSessionRef.current = null;
          }
          if (sessionsRef.current.some((item) => item.id === deletedSid)) {
            const remaining = sessionsRef.current.filter((item) => item.id !== deletedSid);
            sessionsRef.current = remaining;
            setSessions(remaining);
          }
          clearActiveChat({ preserveScroll: false });
          forgetChatSession(user.id, deletedSid, deletedSession?.agentId);
          if (requestedSidRef.current === deletedSid && exitedDeepLinkSidRef.current !== deletedSid) {
            updateDeepLinkState({
              kind: 'not_found',
              sid: deletedSid,
              message: deepLinkCopyRef.current.unavailableBody,
            });
          }
          return;
        }
        if (isChatRuntimeUnavailableError(env)) {
          setWsRuntimeUnavailable({
            sid: env.sid,
            message: typeof payload.message === 'string' ? payload.message : '',
          });
          setActiveRun(null);
          setConnectionStatus(payload.code || t.error);
          refreshAgentsQuietly().catch(() => undefined);
          return;
        }
        appendSystem(payload.message || payload.code || t.error);
        setActiveRun(null);
        setConnectionStatus(payload.code || t.error);
        break;
      default:
        break;
    }
  }, [appendSystem, captureNativeResume, clearActiveChat, refreshAgentsQuietly, refreshUsageFirstPageIfApplicable, t.connected, t.error, t.ready, touchSession, updateDeepLinkState, user.id]);

  const connectWS = useCallback((sessionId: string, reconnect = false, expectedSeq?: number) => {
    if (
      activeSessionIdRef.current !== sessionId ||
      (expectedSeq !== undefined && expectedSeq !== sessionLoadSeqRef.current)
    ) {
      return null;
    }
    if (!reconnect) {
      closeWS();
    } else {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const previous = wsRef.current;
      wsRef.current = null;
      if (previous) {
        previous.onclose = null;
        previous.close();
      }
    }
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${scheme}://${location.host}/ws/chat?sid=${encodeURIComponent(sessionId)}`);
    wsRef.current = ws;
    setConnectionStatus(t.connecting);
    let stopHeartbeat: (() => void) | null = null;
    ws.onopen = () => {
      if (activeSessionIdRef.current !== sessionId || wsRef.current !== ws) return;
      setConnectionStatus(t.connected);
      stopHeartbeat = startWSHeartbeat(ws, sessionId);
      reconnectAttemptRef.current = 0;
    };
    ws.onmessage = (event) => {
      if (activeSessionIdRef.current !== sessionId || wsRef.current !== ws) return;
      try {
        handleEnvelope(JSON.parse(event.data));
      } catch {
        // Ignore malformed frames.
      }
    };
    ws.onerror = () => {
      if (activeSessionIdRef.current === sessionId && wsRef.current === ws) setConnectionStatus(t.connectionError);
    };
    ws.onclose = () => {
      stopHeartbeat?.();
      if (activeSessionIdRef.current !== sessionId || wsRef.current !== ws) return;
      wsRef.current = null;
      setConnectionStatus(t.disconnected);
      const attempt = reconnectAttemptRef.current++;
      const delay = Math.min(15_000, 750 * (2 ** Math.min(attempt, 5)));
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        if (
          activeSessionIdRef.current !== sessionId ||
          !navigator.onLine ||
          wsRef.current ||
          sessionLoadInFlightSeqRef.current !== 0
        ) {
          return;
        }
        const seq = ++sessionLoadSeqRef.current;
        sessionLoadInFlightSeqRef.current = seq;
        const isCurrentLoad = () => seq === sessionLoadSeqRef.current && activeSessionIdRef.current === sessionId;
        Promise.all([loadMessages(sessionId), loadRuns(sessionId)])
          .then(() => {
            if (isCurrentLoad()) refreshUsageFirstPageIfApplicable(sessionId);
          })
          .catch(() => undefined)
          .finally(() => {
            if (sessionLoadInFlightSeqRef.current === seq) sessionLoadInFlightSeqRef.current = 0;
            if (isCurrentLoad() && !wsRef.current) connectWS(sessionId, true);
          });
      }, delay);
    };
    return ws;
  }, [closeWS, handleEnvelope, loadMessages, loadRuns, refreshUsageFirstPageIfApplicable, t.connected, t.connecting, t.connectionError, t.disconnected]);

  const selectLoadedSession = useCallback(async (session: Session) => {
    if (!mountedRef.current || loggingOutRef.current || !isOwnedByAccount(session, user.id)) {
      return;
    }
    flushActiveScrollSnapshot();
    cancelRestoreReleaseFrame();
    const seq = ++sessionLoadSeqRef.current;
    sessionLoadInFlightSeqRef.current = seq;
    const isCurrentLoad = () => mountedRef.current && !loggingOutRef.current &&
      seq === sessionLoadSeqRef.current && activeSessionIdRef.current === session.id;
    closeWS();
    const savedScroll = readTranscriptScroll(user.id, chatScrollTargetKey(session.id));
    pendingScrollRestoreRef.current = { sessionId: session.id, snapshot: savedScroll };
    hydratedScrollSessionIdRef.current = '';
    restoringScrollRef.current = false;
    lastCapturedScrollRef.current = null;
    scrollThrottleLastWriteAtRef.current = 0;
    stickToBottomRef.current = !savedScroll || savedScroll.mode === 'bottom';
    setShowScrollBottom(false);
    activeSessionIdRef.current = session.id;
    setActiveSessionId(session.id);
    assistantItemIdRef.current = null;
    assistantTextRef.current = '';
    setItems([]);
    setRunner('-');
    setThread(session.remoteThreadId || '-');
    // Hydrate the takeover hint from the stored native id until the next
    // session_opened / prompt_complete refreshes it (command is re-sent then).
    setNativeResumeId(session.nativeResumeId || '');
    setNativeResumeCommand('');
    setTakeoverCopied(false);
    setTakeoverExpanded(false);
    setActiveRun(null);
    setWsRuntimeUnavailable((current) => (current?.sid === session.id ? current : null));
    setCreateRuntimeError('');
    setMobileMenuOpen(false);
    try {
      await Promise.all([loadMessages(session.id, seq), loadRuns(session.id, seq)]);
      if (!isCurrentLoad()) return;
      rememberChatSession(user.id, session.agentId, session.id);
      const nextScrollHydrationTick = scrollHydrationTickRef.current + 1;
      scrollHydrationTickRef.current = nextScrollHydrationTick;
      hydratedScrollSessionIdRef.current = session.id;
      setScrollHydrationTick(nextScrollHydrationTick);
      connectWS(session.id, false, seq);
    } catch (err) {
      if (isCurrentLoad()) {
        if (isDefinitiveInvalidationError(err)) {
          forgetChatSession(user.id, session.id, session.agentId);
        }
        throw err;
      }
    } finally {
      if (sessionLoadInFlightSeqRef.current === seq) {
        sessionLoadInFlightSeqRef.current = 0;
      }
    }
  }, [cancelRestoreReleaseFrame, closeWS, connectWS, flushActiveScrollSnapshot, loadMessages, loadRuns, user.id]);

  const exitDeepLink = useCallback((options?: { keepSid?: string; clearUrl?: boolean }) => {
    deepLinkRequestSeqRef.current += 1;
    const currentRequestedSid = requestedSidRef.current;
    if (currentRequestedSid && currentRequestedSid !== options?.keepSid) {
      exitedDeepLinkSidRef.current = currentRequestedSid;
      if (options?.clearUrl !== false) {
        navigate(stripSidFromSearch(currentSearchRef.current), { replace: true });
      }
    }
    if (pinnedLinkedSessionRef.current && pinnedLinkedSessionRef.current.id !== options?.keepSid) {
      pinnedLinkedSessionRef.current = null;
    }
    if (deepLinkStateRef.current.kind !== 'idle') {
      updateDeepLinkState({ kind: 'idle' });
    }
  }, [navigate, updateDeepLinkState]);

  const fetchSessionDetail = useCallback(async (sid: string): Promise<SessionDetailLookupResult> => {
    try {
      const raw = await api<unknown>(`/api/sessions/${encodeURIComponent(sid)}`);
      const session = parseSessionDetailResponse(raw, sid);
      if (!session) {
        return { kind: 'unsupported' };
      }
      if (!isOwnedByAccount(session, user.id)) {
        return { kind: 'not_found', message: deepLinkCopyRef.current.unavailableBody };
      }
      return { kind: 'found', session };
    } catch (err) {
      return classifySessionDetailError(
        err,
        deepLinkCopyRef.current.loadErrorBody,
        deepLinkCopyRef.current.unavailableBody,
      );
    }
  }, [user.id]);

  const resolveDeepLink = useCallback(async (
    sid: string,
    options?: { sessionsPromise?: Promise<Session[]>; forceRefreshListOnUnsupported?: boolean },
  ) => {
    const lookupSeq = ++deepLinkRequestSeqRef.current;
    const alreadyResolvedActive =
      activeSessionIdRef.current === sid &&
      deepLinkStateRef.current.kind === 'resolved' &&
      deepLinkStateRef.current.sid === sid;

    if (activeSessionIdRef.current && activeSessionIdRef.current !== sid) {
      clearActiveChat();
    }
    if (!alreadyResolvedActive) {
      updateDeepLinkState({ kind: 'resolving', sid });
    }

    const startSessionSeq = sessionLoadSeqRef.current;
    const startAgentEpoch = agentSelectionEpochRef.current;
    const isCurrentLookup = () =>
      mountedRef.current && !loggingOutRef.current &&
      lookupSeq === deepLinkRequestSeqRef.current &&
      requestedSidRef.current === sid &&
      exitedDeepLinkSidRef.current !== sid &&
      sessionLoadSeqRef.current === startSessionSeq &&
      agentSelectionEpochRef.current === startAgentEpoch;

    const activateResolvedSession = async (session: Session, pin: boolean) => {
      if (!isOwnedByAccount(session, user.id)) {
        pinnedLinkedSessionRef.current = null;
        if (activeSessionIdRef.current || wsRef.current) {
          clearActiveChat();
        }
        updateDeepLinkState({
          kind: 'not_found',
          sid,
          message: deepLinkCopyRef.current.unavailableBody,
        });
        return;
      }
      pinnedLinkedSessionRef.current = pin ? session : null;
      const mergedSessions = upsertSessionInList(sessionsRef.current, session);
      sessionsRef.current = mergedSessions;
      setSessions((current) => upsertSessionInList(current, session));
      updateDeepLinkState({ kind: 'resolved', sid, session });
      if (session.agentId && session.agentId !== selectedAgentIdRef.current) {
        agentSelectionEpochRef.current += 1;
        selectedAgentIdRef.current = session.agentId;
        setSelectedAgentId(session.agentId);
      }
      if (activeSessionIdRef.current === session.id && hydratedScrollSessionIdRef.current === session.id) {
        rememberChatSession(user.id, session.agentId, session.id);
        if (session.remoteThreadId) {
          setThread(session.remoteThreadId);
        }
        return;
      }
      try {
        await selectLoadedSession(session);
      } catch (err) {
        if (activeSessionIdRef.current === session.id && requestedSidRef.current === sid) {
          updateDeepLinkState(isDefinitiveInvalidationError(err)
            ? { kind: 'not_found', sid, message: deepLinkCopyRef.current.unavailableBody }
            : { kind: 'error', sid, message: err instanceof Error ? err.message : deepLinkCopyRef.current.connectionError });
        }
      }
    };

    const detail = await fetchSessionDetail(sid);
    if (!isCurrentLookup()) return;

    if (detail.kind === 'found') {
      await activateResolvedSession(detail.session, true);
      return;
    }

    if (detail.kind === 'unsupported') {
      let loadedList: Session[];
      try {
        if (options?.sessionsPromise) {
          loadedList = await options.sessionsPromise;
        } else if (sessionsInFlightPromiseRef.current) {
          loadedList = await sessionsInFlightPromiseRef.current;
        } else if (
          !options?.forceRefreshListOnUnsupported &&
          sessionsLoadedRef.current &&
          sessionsRef.current.some((session) => session.id === sid)
        ) {
          loadedList = sessionsRef.current;
        } else {
          loadedList = await loadSessions();
        }
      } catch (err) {
        if (!isCurrentLookup()) return;
        const errorMessage = err instanceof Error && err.message.trim()
          ? err.message.trim()
          : deepLinkCopyRef.current.loadErrorBody;
        if (
          activeSessionIdRef.current === sid &&
          deepLinkStateRef.current.kind === 'resolved' &&
          deepLinkStateRef.current.sid === sid
        ) {
          appendSystem(errorMessage);
          return;
        }
        pinnedLinkedSessionRef.current = null;
        if (activeSessionIdRef.current || wsRef.current) {
          clearActiveChat();
        }
        updateDeepLinkState({ kind: 'error', sid, message: errorMessage });
        return;
      }
      if (!isCurrentLookup()) return;
      const exactMatch = loadedList.find((session) => session.id === sid);
      if (exactMatch) {
        await activateResolvedSession(exactMatch, false);
        return;
      }
      pinnedLinkedSessionRef.current = null;
      if (activeSessionIdRef.current || wsRef.current) {
        clearActiveChat();
      }
      updateDeepLinkState({
        kind: 'not_found',
        sid,
        message: deepLinkCopyRef.current.unavailableBody,
      });
      return;
    }

    if (detail.kind === 'not_found') {
      pinnedLinkedSessionRef.current = null;
      if (sessionsRef.current.some((session) => session.id === sid)) {
        const remaining = sessionsRef.current.filter((session) => session.id !== sid);
        sessionsRef.current = remaining;
        setSessions(remaining);
      }
      if (activeSessionIdRef.current || wsRef.current) {
        clearActiveChat();
      }
      updateDeepLinkState({
        kind: 'not_found',
        sid,
        message: detail.message || deepLinkCopyRef.current.unavailableBody,
      });
      return;
    }

    if (
      activeSessionIdRef.current === sid &&
      deepLinkStateRef.current.kind === 'resolved' &&
      deepLinkStateRef.current.sid === sid
    ) {
      appendSystem(detail.message);
      return;
    }
    pinnedLinkedSessionRef.current = null;
    if (activeSessionIdRef.current || wsRef.current) {
      clearActiveChat();
    }
    updateDeepLinkState({
      kind: 'error',
      sid,
      message: detail.message || deepLinkCopyRef.current.loadErrorBody,
    });
  }, [appendSystem, clearActiveChat, fetchSessionDetail, loadSessions, selectLoadedSession, updateDeepLinkState, user.id]);

  const selectSession = useCallback(async (sessionId: string) => {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (!session || !isOwnedByAccount(session, user.id)) {
      exitDeepLink();
      clearActiveChat();
      return;
    }
    if (requestedSidRef.current && requestedSidRef.current === sessionId) {
      deepLinkRequestSeqRef.current += 1;
      if (pinnedLinkedSessionRef.current && pinnedLinkedSessionRef.current.id !== sessionId) {
        pinnedLinkedSessionRef.current = null;
      }
      updateDeepLinkState({ kind: 'resolved', sid: session.id, session });
    } else {
      exitDeepLink({ keepSid: sessionId });
    }
    if (session.agentId !== selectedAgentIdRef.current) {
      agentSelectionEpochRef.current += 1;
      selectedAgentIdRef.current = session.agentId;
      setSelectedAgentId(session.agentId);
    }
    await selectLoadedSession(session);
  }, [clearActiveChat, exitDeepLink, selectLoadedSession, updateDeepLinkState, user.id]);

  const openRememberedSessionLink = useCallback((sid: string) => {
    const query = new URLSearchParams(currentSearchRef.current);
    query.set('sid', sid);
    navigate(`/?${query}`, { replace: true });
  }, [navigate]);

  const pinRecoveredSession = useCallback((session: Session) => {
    pinnedLinkedSessionRef.current = session;
    const sessions = upsertSessionInList(sessionsRef.current, session);
    sessionsRef.current = sessions;
    setSessions(sessions);
  }, []);

  const switchAgentSession = useCallback(async (
    agentId: string,
    availableSessions?: Session[],
    verifyRemembered = true,
  ) => {
    const selectionEpoch = agentSelectionEpochRef.current;
    const sessionSeq = sessionLoadSeqRef.current;
    const isCurrentSelection = () => mountedRef.current && !loggingOutRef.current &&
      selectionEpoch === agentSelectionEpochRef.current && sessionSeq === sessionLoadSeqRef.current &&
      selectedAgentIdRef.current === agentId;
    if (!isCurrentSelection()) return;
    if (!agentId) {
      clearActiveChat();
      return;
    }
    if (!availableSessions && !sessionsLoadedRef.current) {
      return;
    }
    const list = (availableSessions ?? sessionsRef.current).filter((session) => isOwnedByAccount(session, user.id));
    const scoped = list.filter((session) => session.agentId === agentId);
    const continuity = readChatContinuity(user.id);
    const remembered = continuity.sessionByAgent[agentId];
    if (verifyRemembered && remembered && !scoped.some((session) => session.id === remembered)) {
      const lookup = { agentId };
      setRememberedLookup(lookup);
      const detail = await fetchSessionDetail(remembered);
      if (mountedRef.current) setRememberedLookup((current) => current === lookup ? null : current);
      const explicitSid = requestedSidRef.current;
      if (!isCurrentSelection() || (explicitSid && explicitSid !== exitedDeepLinkSidRef.current)) return;
      if (detail.kind === 'found' && detail.session.agentId === agentId) {
        pinRecoveredSession(detail.session);
        await selectLoadedSession(detail.session);
        return;
      }
      if (detail.kind === 'error') {
        if (activeSessionIdRef.current === remembered) appendSystem(detail.message);
        else openRememberedSessionLink(remembered);
        return;
      }
      if (detail.kind === 'not_found') forgetChatSession(user.id, remembered);
    }
    const next = scoped.find((session) => session.id === remembered) || scoped[0];
    if (!isCurrentSelection()) return;
    if (next) {
      await selectLoadedSession(next);
    } else {
      if (!isCurrentSelection()) return;
      if (activeSessionIdRef.current || wsRef.current) {
        clearActiveChat();
      }
      if (sessionsLoadedRef.current) {
        rememberChatAgentSelection(user.id, agentId, { clearActiveSession: true });
      }
    }
  }, [appendSystem, clearActiveChat, fetchSessionDetail, openRememberedSessionLink, pinRecoveredSession, selectLoadedSession, user.id]);

  const refreshAll = useCallback(async () => {
    if (!mountedRef.current || loggingOutRef.current) return;
    if (refreshAllInFlightRef.current) return refreshAllInFlightRef.current;
    let switchTask: Promise<void> | null = null;
    const task = (async () => {
      setRefreshingAll(true);
      const startAgentEpoch = agentSelectionEpochRef.current;
      const startSessionSeq = sessionLoadSeqRef.current;
      try {
        const agentsPromise = loadAgents();
        const sessionsPromise = loadSessions();
        const pendingSid = requestedSidRef.current;
        if (pendingSid && exitedDeepLinkSidRef.current !== pendingSid) {
          // Resolve explicit ?sid= in parallel so the sidebar list populates immediately
          // and never waits behind a slow GET /api/sessions/{sid} lookup.
          void resolveDeepLink(pendingSid, { sessionsPromise });
        }
        const [loadedAgents, loadedSessions] = await Promise.all([agentsPromise, sessionsPromise]);
        if (!mountedRef.current || loggingOutRef.current || creatingSessionRef.current) return;
        const currentPendingSid = requestedSidRef.current;
        if (currentPendingSid && exitedDeepLinkSidRef.current !== currentPendingSid) {
          return;
        }
        const userChangedAgent = agentSelectionEpochRef.current !== startAgentEpoch;
        const userChangedSession = sessionLoadSeqRef.current !== startSessionSeq;
        const savedAgentId = userChangedAgent
          ? selectedAgentIdRef.current
          : (readInitialChatAgentId(user.id) || selectedAgentIdRef.current);
        const preferredSavedAgentId = loadedAgents.length
          ? preferredAgentID(loadedAgents, savedAgentId)
          : savedAgentId;
        if (!userChangedAgent && !userChangedSession) {
          const remembered = readChatContinuity(user.id);
          const rememberedSid = remembered.mode === 'session'
            ? remembered.sessionId
            : remembered.sessionByAgent[preferredSavedAgentId];
          let offListSession: Session | undefined;
          if (rememberedSid && !loadedSessions.some((session) => session.id === rememberedSid)) {
            const detail = await fetchSessionDetail(rememberedSid);
            if (
              !mountedRef.current || loggingOutRef.current || creatingSessionRef.current ||
              agentSelectionEpochRef.current !== startAgentEpoch ||
              sessionLoadSeqRef.current !== startSessionSeq ||
              (requestedSidRef.current && requestedSidRef.current !== exitedDeepLinkSidRef.current)
            ) {
              return;
            }
            if (detail.kind === 'found' && loadedAgents.some((agent) => agent.id === detail.session.agentId)) {
              offListSession = detail.session;
              pinRecoveredSession(offListSession);
            } else if (detail.kind === 'not_found') {
              if (rememberedSid === activeSessionIdRef.current) {
                cancelPendingScrollSave();
                lastCapturedScrollRef.current = null;
                hydratedScrollSessionIdRef.current = '';
              }
              forgetChatSession(user.id, rememberedSid);
            } else if (detail.kind === 'error') {
              if (activeSessionIdRef.current === rememberedSid) appendSystem(detail.message);
              else openRememberedSessionLink(rememberedSid);
              return;
            }
          }
          const recovered = offListSession
            ? { session: offListSession, agentId: offListSession.agentId }
            : pickRecoveredChatSession(user.id, loadedSessions, loadedAgents, preferredSavedAgentId);
          if (recovered.session) {
            if (recovered.agentId && recovered.agentId !== selectedAgentIdRef.current) {
              selectedAgentIdRef.current = recovered.agentId;
              setSelectedAgentId(recovered.agentId);
            }
            if (activeSessionIdRef.current !== recovered.session.id ||
              (hydratedScrollSessionIdRef.current !== recovered.session.id && !sessionLoadInFlightSeqRef.current)) {
              // Start session activation synchronously before clearing refreshAllInFlightRef so
              // activeSessionIdRef.current is already set before the sync effect can run,
              // without locking the Refresh button behind a slow or superseded /messages fetch.
              switchTask = selectLoadedSession(recovered.session);
            }
            return;
          }
          const agentId = preferredAgentID(loadedAgents, recovered.agentId || savedAgentId);
          if (agentId !== selectedAgentIdRef.current) {
            selectedAgentIdRef.current = agentId;
            setSelectedAgentId(agentId);
          }
          switchTask = switchAgentSession(agentId, loadedSessions, false);
          return;
        }
        const agentId = preferredAgentID(loadedAgents, savedAgentId);
        if (!userChangedAgent || agentId !== selectedAgentIdRef.current) {
          selectedAgentIdRef.current = agentId;
          setSelectedAgentId(agentId);
        }
        if (userChangedSession && activeSessionIdRef.current) {
          const chosen = sessionsRef.current.find((session) => session.id === activeSessionIdRef.current);
          if (chosen && (!agentId || chosen.agentId === agentId)) {
            return;
          }
        }
        const activeSession = loadedSessions.find((session) => session.id === activeSessionIdRef.current);
        if (activeSession && (!agentId || activeSession.agentId === agentId)) {
          return;
        }
        // Start session activation synchronously before clearing refreshAllInFlightRef so
        // activeSessionIdRef.current is already set before the sync effect can run,
        // without locking the Refresh button behind a slow or superseded /messages fetch.
        switchTask = switchAgentSession(agentId, loadedSessions);
      } finally {
        refreshAllInFlightRef.current = null;
        if (mountedRef.current) setRefreshingAll(false);
      }
    })();
    refreshAllInFlightRef.current = task;
    await task;
    if (switchTask) await switchTask;
  }, [appendSystem, cancelPendingScrollSave, fetchSessionDetail, loadAgents, loadSessions, openRememberedSessionLink, pinRecoveredSession, resolveDeepLink, selectLoadedSession, switchAgentSession, user.id]);

  const clearDeepLink = useCallback(() => {
    const clearedSid = requestedSidRef.current;
    if (clearedSid) forgetChatSession(user.id, clearedSid);
    exitDeepLink();
    refreshAll().catch((err) => appendSystem(err.message));
  }, [appendSystem, exitDeepLink, refreshAll, user.id]);

  useEffect(() => {
    refreshAll().catch((err) => appendSystem(err.message));
    return () => {
      deepLinkRequestSeqRef.current += 1;
      sessionLoadSeqRef.current += 1;
      sessionLoadInFlightSeqRef.current = 0;
      agentsRequestSeqRef.current += 1;
      sessionsRequestSeqRef.current += 1;
      cancelPendingScrollSave();
      cancelRestoreReleaseFrame();
      closeWS();
      cancelUsageRequest();
    };
  }, []);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (loggingOutRef.current || !canPersistNavigationContinuity(user.id)) {
        cancelPendingScrollSave();
        lastCapturedScrollRef.current = null;
        return;
      }
      flushActiveScrollSnapshotRef.current();
    };
  }, [cancelPendingScrollSave, user.id]);

  useEffect(() => {
    const handlePageFlush = () => {
      flushActiveScrollSnapshotRef.current();
    };
    window.addEventListener('pagehide', handlePageFlush);
    window.addEventListener('beforeunload', handlePageFlush);
    return () => {
      window.removeEventListener('pagehide', handlePageFlush);
      window.removeEventListener('beforeunload', handlePageFlush);
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    const syncAgents = () => {
      if (stopped || document.visibilityState !== 'visible') return;
      refreshAgentsQuietly().catch(() => undefined);
    };
    const interval = window.setInterval(syncAgents, 5000);
    document.addEventListener('visibilitychange', syncAgents);
    return () => {
      stopped = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', syncAgents);
    };
  }, [refreshAgentsQuietly]);

  useEffect(() => {
    usageCursorsRef.current = usageCursors;
  }, [usageCursors]);

  useEffect(() => {
    usageUnsupportedRef.current = usageUnsupported;
  }, [usageUnsupported]);

  useEffect(() => {
    if (!activeSessionId) {
      resetUsageState();
      return;
    }
    setUsagePage(null);
    setUsageCursors(['']);
    usageCursorsRef.current = [''];
    setUsageError('');
    setUsageTimedOut(false);
    setUsageUnsupported(false);
    usageUnsupportedRef.current = false;
    loadUsagePage(activeSessionId, '', { resetUnsupported: true });
    return () => {
      cancelUsageRequest();
    };
  }, [activeSessionId, cancelUsageRequest, loadUsagePage, resetUsageState]);

  useEffect(() => {
    const prev = prevGeneratingRef.current;
    prevGeneratingRef.current = { sid: activeSessionId, generating: isGenerating };
    if (activeSessionId && prev.sid === activeSessionId && prev.generating && !isGenerating) {
      refreshUsageFirstPageIfApplicable(activeSessionId);
    }
  }, [activeSessionId, isGenerating, refreshUsageFirstPageIfApplicable]);

  useEffect(() => {
    if (pendingRuntime !== '' && !explicitChatRuntimes.includes(pendingRuntime)) {
      setPendingRuntime('');
    }
  }, [explicitChatRuntimes, pendingRuntime]);

  useEffect(() => {
    setPendingRuntime('');
    setCreateRuntimeError('');
  }, [selectedAgentId]);

  useEffect(() => {
    const recover = () => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId || !navigator.onLine || document.visibilityState !== 'visible') return;
      if (sessionLoadInFlightSeqRef.current !== 0) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        if (ws && ws.readyState === WebSocket.CLOSED) {
          ws.onclose = null;
          wsRef.current = null;
        }
        reconnectAttemptRef.current = Math.max(1, reconnectAttemptRef.current);
        const seq = ++sessionLoadSeqRef.current;
        sessionLoadInFlightSeqRef.current = seq;
        const isCurrentLoad = () => seq === sessionLoadSeqRef.current && activeSessionIdRef.current === sessionId;
        Promise.all([loadMessages(sessionId), loadRuns(sessionId)])
          .then(() => {
            if (isCurrentLoad()) refreshUsageFirstPageIfApplicable(sessionId);
          })
          .catch(() => undefined)
          .finally(() => {
            if (sessionLoadInFlightSeqRef.current === seq) sessionLoadInFlightSeqRef.current = 0;
            if (isCurrentLoad() && !wsRef.current) connectWS(sessionId, true);
          });
      }
    };
    window.addEventListener('online', recover);
    document.addEventListener('visibilitychange', recover);
    return () => {
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
    };
  }, [connectWS, loadMessages, loadRuns, refreshUsageFirstPageIfApplicable]);

  useEffect(() => {
    selectedAgentIdRef.current = selectedAgentId;
  }, [selectedAgentId]);

  useEffect(() => {
    let releaseFrame: number | null = null;
    const frame = window.requestAnimationFrame(() => {
      const container = messageScrollRef.current;
      const sessionId = activeSessionIdRef.current;
      if (
        !container ||
        !sessionId ||
        hydratedScrollSessionIdRef.current !== sessionId ||
        scrollHydrationTick !== scrollHydrationTickRef.current ||
        isDeepLinkBlocking
      ) {
        return;
      }

      const pending = pendingScrollRestoreRef.current;
      if (pending && pending.sessionId === sessionId) {
        pendingScrollRestoreRef.current = null;
        cancelRestoreReleaseFrame();
        restoringScrollRef.current = true;
        const result = applyTranscriptScrollSnapshot(container, pending.snapshot, items.length > 0);
        stickToBottomRef.current = result.stickToBottom;
        setShowScrollBottom(result.showScrollBottom);
        releaseFrame = window.requestAnimationFrame(() => {
          releaseFrame = null;
          restoreReleaseFrameRef.current = null;
          restoringScrollRef.current = false;
        });
        restoreReleaseFrameRef.current = releaseFrame;
        return;
      }

      if (stickToBottomRef.current) {
        scrollMessagesToBottom('auto');
        return;
      }
      setShowScrollBottom(items.length > 0 && !isNearBottom(container));
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (releaseFrame !== null) {
        window.cancelAnimationFrame(releaseFrame);
        if (restoreReleaseFrameRef.current === releaseFrame) {
          restoreReleaseFrameRef.current = null;
        }
        restoringScrollRef.current = false;
      }
    };
  }, [activeSessionId, cancelRestoreReleaseFrame, isDeepLinkBlocking, items, scrollHydrationTick, scrollMessagesToBottom]);

  const createSession = async (title = t.newSession, runtime: '' | ChatRuntime = ''): Promise<Session | null> => {
    if (creatingSessionRef.current) return null;
    exitDeepLink();
    const agent = selectedAgent;
    if (!agent) {
      appendSystem(t.noBridgeConnected);
      return null;
    }
    const selectionEpoch = ++agentSelectionEpochRef.current;
    const sessionSeq = sessionLoadSeqRef.current;
    creatingSessionRef.current = true;
    setCreateRuntimeError('');
    try {
      const body = buildCreateSessionBody({ agentId: agent.id, title, runtime });
      const data = await api<{ session: Session }>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (!mountedRef.current || loggingOutRef.current) return null;
      sessionsRequestSeqRef.current += 1;
      const nextSessions = [data.session, ...sessionsRef.current.filter((session) => session.id !== data.session.id)];
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      if (selectionEpoch !== agentSelectionEpochRef.current || sessionSeq !== sessionLoadSeqRef.current) return null;
      setPendingRuntime('');
      await selectLoadedSession(data.session);
      return data.session;
    } catch (err) {
      if (!mountedRef.current || loggingOutRef.current) return null;
      if (isChatRuntimeUnavailableError(err)) {
        const requestedRuntime = normalizeSessionRuntime(runtime);
        setCreateRuntimeError(
          requestedRuntime === CHAT_RUNTIME_OPENCODE
            ? t.chatRuntimeOpenCodeCreateUnavailable
            : requestedRuntime === CHAT_RUNTIME_ANTIGRAVITY
              ? t.chatRuntimeCreateUnavailable
              : t.chatRuntimeGenericCreateUnavailable,
        );
        refreshAgentsQuietly().catch(() => undefined);
        return null;
      }
      throw err;
    } finally {
      creatingSessionRef.current = false;
    }
  };

  const reconnectActiveSession = useCallback(async () => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || reconnectingSessionRef.current) return;
    reconnectingSessionRef.current = true;
    setReconnectingSession(true);
    const seq = ++sessionLoadSeqRef.current;
    sessionLoadInFlightSeqRef.current = seq;
    const isCurrentLoad = () => seq === sessionLoadSeqRef.current && activeSessionIdRef.current === sessionId;
    try {
      await loadAgents();
      if (!isCurrentLoad()) return;
      setWsRuntimeUnavailable((current) => (current?.sid === sessionId ? null : current));
      await Promise.all([loadMessages(sessionId, seq), loadRuns(sessionId, seq)]);
      if (!isCurrentLoad()) return;
      refreshUsageFirstPageIfApplicable(sessionId);
      connectWS(sessionId, false, seq);
    } catch (err) {
      if (isCurrentLoad()) {
        appendSystem(err instanceof Error ? err.message : t.connectionError);
      }
    } finally {
      if (sessionLoadInFlightSeqRef.current === seq) {
        sessionLoadInFlightSeqRef.current = 0;
      }
      reconnectingSessionRef.current = false;
      setReconnectingSession(false);
    }
  }, [
    appendSystem,
    connectWS,
    loadAgents,
    loadMessages,
    loadRuns,
    refreshUsageFirstPageIfApplicable,
    t.connectionError,
  ]);

  const handleUsageOlderPage = useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    const nextCursor = usagePage?.nextCursor || '';
    if (!sessionId || !nextCursor || usageLoading) return;
    const nextCursors = [...usageCursorsRef.current, nextCursor];
    usageCursorsRef.current = nextCursors;
    setUsageCursors(nextCursors);
    loadUsagePage(sessionId, nextCursor);
  }, [loadUsagePage, usageLoading, usagePage?.nextCursor]);

  const handleUsageNewerPage = useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || usageCursorsRef.current.length <= 1 || usageLoading) return;
    const nextCursors = usageCursorsRef.current.slice(0, -1);
    const cursor = nextCursors[nextCursors.length - 1] || '';
    usageCursorsRef.current = nextCursors;
    setUsageCursors(nextCursors);
    loadUsagePage(sessionId, cursor);
  }, [loadUsagePage, usageLoading]);

  const handleUsageRefresh = useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return;
    const cursor = usageCursorsRef.current[usageCursorsRef.current.length - 1] || '';
    loadUsagePage(sessionId, cursor, { resetUnsupported: true });
  }, [loadUsagePage]);

  const toggleUsageOpen = useCallback(() => {
    setUsageOpen((current) => {
      const next = !current;
      if (next && typeof window !== 'undefined' && window.innerWidth >= 768 && window.innerWidth < 1280) {
        setSidebarOpen(false);
      }
      return next;
    });
  }, []);

  const toggleSidebarOpen = useCallback(() => {
    setSidebarOpen((current) => {
      const next = !current;
      if (next && typeof window !== 'undefined' && window.innerWidth >= 768 && window.innerWidth < 1280) {
        setUsageOpen(false);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const pendingSid = requestedSid;
    if (!pendingSid) {
      exitedDeepLinkSidRef.current = '';
      if (deepLinkStateRef.current.kind !== 'idle') {
        deepLinkRequestSeqRef.current += 1;
        updateDeepLinkState({ kind: 'idle' });
      }
    } else {
      if (exitedDeepLinkSidRef.current && exitedDeepLinkSidRef.current !== pendingSid) {
        exitedDeepLinkSidRef.current = '';
      }
      if (exitedDeepLinkSidRef.current !== pendingSid) {
        const currentDeepLink = deepLinkStateRef.current;
        if (currentDeepLink.kind === 'idle' || currentDeepLink.sid !== pendingSid) {
          void resolveDeepLink(pendingSid);
          return;
        }
        if (
          currentDeepLink.kind === 'resolving' ||
          currentDeepLink.kind === 'not_found' ||
          currentDeepLink.kind === 'error'
        ) {
          return;
        }
        if (currentDeepLink.kind === 'resolved' && activeSessionIdRef.current === pendingSid) {
          return;
        }
      }
    }

    if (!agentsLoadedRef.current || !sessionsLoadedRef.current || refreshAllInFlightRef.current || creatingSessionRef.current) return;
    if (!selectedAgent?.id) {
      if (activeSessionIdRef.current || wsRef.current) clearActiveChat();
      return;
    }
    const activeSession = sessions.find((session) => session.id === activeSessionIdRef.current);
    if (activeSession?.agentId === selectedAgent.id) return;
    const hasScopedSession = sessions.some((session) => session.agentId === selectedAgent.id);
    if (!activeSessionIdRef.current && !hasScopedSession) return;
    switchAgentSession(selectedAgent.id).catch((err) => appendSystem(err.message));
  }, [appendSystem, clearActiveChat, requestedSid, resolveDeepLink, selectedAgent?.id, sessions, switchAgentSession, updateDeepLinkState]);

  const renameSession = (session: Session) => {
    setRenameTarget(session);
    setRenameDraft(displaySessionTitle(session, t));
    setRenameError('');
  };

  const closeRenameModal = () => {
    if (renaming) return;
    setRenameTarget(null);
    setRenameDraft('');
    setRenameError('');
  };

  const saveRenameSession = async () => {
    if (!renameTarget) return;
    const title = renameDraft.trim();
    if (!title) {
      setRenameError(t.sessionNameRequired);
      return;
    }
    if (title === displaySessionTitle(renameTarget, t)) {
      closeRenameModal();
      return;
    }
    setRenaming(true);
    setRenameError('');
    try {
      const data = await api<{ session: Session }>(`/api/sessions/${encodeURIComponent(renameTarget.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      });
      sessionsRequestSeqRef.current += 1;
      if (pinnedLinkedSessionRef.current?.id === data.session.id) {
        pinnedLinkedSessionRef.current = {
          ...pinnedLinkedSessionRef.current,
          ...data.session,
        };
      }
      setSessions((current) => current.map((item) => item.id === data.session.id ? data.session : item));
      setRenameTarget(null);
      setRenameDraft('');
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : t.failedRenameSession);
    } finally {
      setRenaming(false);
    }
  };

  const deleteSession = async (session: Session) => {
    if (deletingSessionId || !window.confirm(t.deleteSessionConfirm)) return;
    const wasActive = activeSessionIdRef.current === session.id;
    setDeletingSessionId(session.id);
    try {
      await api(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' });
      sessionsRequestSeqRef.current += 1;
      if (pinnedLinkedSessionRef.current?.id === session.id) {
        pinnedLinkedSessionRef.current = null;
      }
      if (requestedSidRef.current === session.id) {
        exitDeepLink();
      }
      const remaining = sessionsRef.current.filter((item) => item.id !== session.id);
      sessionsRef.current = remaining;
      setSessions(remaining);
      if (wasActive) {
        cancelPendingScrollSave();
        hydratedScrollSessionIdRef.current = '';
      }
      forgetChatSession(user.id, session.id, session.agentId);
      if (wasActive) {
        closeWS();
        const sameAgent = remaining.filter((item) => item.agentId === session.agentId);
        if (sameAgent[0]) {
          await selectLoadedSession(sameAgent[0]);
        } else {
          clearActiveChat({ preserveScroll: false });
          rememberChatAgentSelection(user.id, session.agentId, { clearActiveSession: true });
        }
      }
    } catch (err) {
      appendSystem(err instanceof Error ? `${t.failedDeleteSession}: ${err.message}` : t.failedDeleteSession);
    } finally {
      setDeletingSessionId('');
    }
  };

  const shareSession = async (session: Session | null) => {
    if (!session || sharingSessionId) return;
    setSharingSessionId(session.id);
    try {
      const data = await api<{ share: ShareInfo }>(`/api/sessions/${encodeURIComponent(session.id)}/share`, { method: 'POST', body: '{}' });
      const url = data.share.url || `${window.location.origin}/share/${data.share.id}`;
      await copyText(url);
      setShareCopiedSessionId(session.id);
      window.setTimeout(() => setShareCopiedSessionId(''), 1400);
    } catch (err) {
      appendSystem(err instanceof Error ? `${t.failedCreateShare}: ${err.message}` : t.failedCreateShare);
    } finally {
      setSharingSessionId('');
    }
  };

  const addImages = async (files: FileList | null) => {
    if (!files?.length || composerBlocked || isDeepLinkBlockingNow()) return;
    const next = await Promise.all(Array.from(files).map(readImageAttachment));
    setAttachments((current) => [...current, ...next].slice(0, 4));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeAttachment = (id: string) => {
    setAttachments((current) => {
      const target = current.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return current.filter((item) => item.id !== id);
    });
  };

  const sendPrompt = async () => {
    if (composerBlocked || isDeepLinkBlockingNow() || creatingSessionRef.current) return;
    const text = inputVal.trim();
    if ((!text && !attachments.length) || isGenerating) return;
    if (activeSessionId && showRuntimeUnavailableBanner) return;
    let sessionId = activeSessionIdRef.current || activeSessionId;
    const currentSession = sessionsRef.current.find((item) => item.id === sessionId) || activeSession;
    const promptText = text || t.analyzeUploadedImage;
    const wasUntitled = !currentSession || currentSession.title === 'New chat' || currentSession.title === 'New Session' || currentSession.title === t.newSession;
    if (!sessionId) {
      const created = await createSession(titleFromPrompt(promptText, t), pendingRuntime);
      if (!created) return;
      sessionId = created.id;
    }
    if (!sessionId || activeSessionIdRef.current !== sessionId) return;
    const promptSeq = ++sessionLoadSeqRef.current;
    sessionLoadInFlightSeqRef.current = 0;
    const existingWs = wsRef.current;
    const ws =
      existingWs &&
      activeSessionIdRef.current === sessionId &&
      (existingWs.readyState === WebSocket.OPEN || existingWs.readyState === WebSocket.CONNECTING)
        ? existingWs
        : connectWS(sessionId, false, promptSeq);
    if (!ws) return;
    await waitForOpen(ws);
    if (activeSessionIdRef.current !== sessionId || wsRef.current !== ws) return;
    clearSubmittedDraft();
    setAttachments([]);
    const promptId = newID('prm');
    const userContent = attachments.length
      ? `${promptText}\n\n${attachments.map((item) => `![${item.name}](${item.previewUrl})`).join('\n')}`
      : promptText;
    pendingScrollRestoreRef.current = null;
    hydratedScrollSessionIdRef.current = sessionId;
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
    persistBottomScrollSnapshot(sessionId);
    setItems((current) => [...current, { id: promptId, type: 'message', role: 'user', content: userContent, createdAt: Math.floor(Date.now() / 1000) }]);
    assistantItemIdRef.current = null;
    assistantTextRef.current = '';
    setActiveRun({ id: '', promptId, status: 'running' });
    if (wasUntitled && promptText) {
      api<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: titleFromPrompt(promptText, t) }),
      })
        .then((data) => {
          if (pinnedLinkedSessionRef.current?.id === data.session.id) {
            pinnedLinkedSessionRef.current = {
              ...pinnedLinkedSessionRef.current,
              ...data.session,
            };
          }
          setSessions((current) => current.map((item) => item.id === data.session.id ? data.session : item));
        })
        .catch(() => undefined);
    }
    ws.send(JSON.stringify({
      type: 'prompt',
      sid: sessionId,
      payload: {
        content: promptText,
        promptId,
        attachments: attachments.map(({ name, mimeType, size, data }) => ({ name, mimeType, size, data })),
      },
    }));
  };

  const respondApproval = (requestId: string, decision: 'accept' | 'decline' | 'cancel') => {
    if (!wsRef.current || !activeSessionId) return;
    wsRef.current.send(JSON.stringify({
      type: 'approval_response',
      sid: activeSessionId,
      payload: { requestId, decision },
    }));
    setItems((current) => current.map((item) => {
      if (item.type !== 'approval' || item.approval.requestId !== requestId) return item;
      return { ...item, status: approvalStatusFromDecision(decision) };
    }));
  };

  const stopRun = () => {
    if (!wsRef.current || !activeSessionId) return;
    setActiveRun((current) => current ? { ...current, status: 'canceling' } : current);
    wsRef.current.send(JSON.stringify({ type: 'cancel', sid: activeSessionId }));
  };

  const logout = async () => {
    const previousHydratedSessionId = hydratedScrollSessionIdRef.current;
    loggingOutRef.current = true;
    cancelPendingScrollSave();
    lastCapturedScrollRef.current = null;
    hydratedScrollSessionIdRef.current = '';
    closeWS();
    try {
      await api('/api/logout', { method: 'POST', body: '{}' });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        loggingOutRef.current = false;
        if (previousHydratedSessionId && activeSessionIdRef.current === previousHydratedSessionId) {
          hydratedScrollSessionIdRef.current = previousHydratedSessionId;
        }
        throw err;
      }
    }
    onLogout();
  };

  const selectAgent = (agentId: string) => {
    exitDeepLink();
    agentSelectionEpochRef.current += 1;
    selectedAgentIdRef.current = agentId;
    setSelectedAgentId(agentId);
    rememberChatAgentSelection(user.id, agentId, { clearActiveSession: true });
    switchAgentSession(agentId).catch((err) => appendSystem(err.message));
  };

  const openSettings = (focus: 'cli' | '' = '') => {
    setSettingsFocus(focus);
    setSettingsOpen(true);
  };

  const usagePageIndex = usageCursors.length - 1;
  const usageCapsuleLabel = useMemo(() => {
    if (!activeSessionId || usageUnsupported) return '—';
    if (usageLoading && !usagePage) return '…';
    if (!usagePage || usagePage.turns.length === 0) return '—';
    const status = describeChatUsageSummary(usagePage, usagePageIndex);
    if (status.allUnknown) return '—';
    return formatCompactTokenCount(usagePage.summary.knownTokens.totalTokens, status.totalIsLowerBound);
  }, [activeSessionId, usageLoading, usagePage, usagePageIndex, usageUnsupported]);

  const groupedSessions = useMemo(() => {
    const query = search.trim().toLowerCase();
    return agentSessions
      .filter((session) => !query || displaySessionTitle(session, t).toLowerCase().includes(query))
      .reduce((acc, session) => {
        const label = sessionDateLabel(session.updatedAt || session.createdAt, t);
        if (!acc[label]) acc[label] = [];
        acc[label].push(session);
        return acc;
      }, {} as Record<string, Session[]>);
  }, [agentSessions, search, t]);

  return (
    <div className="phone-workspace h-screen w-full flex bg-background text-foreground overflow-hidden font-sans">
      <MobileViewport />
      <MobileSurface open={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} title={language === 'zh' ? '会话历史' : 'Chat history'} closeLabel={t.cancel} bodyClassName="min-h-0 flex flex-1 flex-col"
        className={cn(
          "hidden md:flex flex-col border-r border-sidebar-border bg-sidebar transition-all duration-300 ease-in-out",
          sidebarOpen ? "w-[260px]" : "w-0 opacity-0 overflow-hidden border-r-0"
        )}
      >
        <SidebarContent
          groupedSessions={groupedSessions}
          activeSession={activeSessionId}
          setActiveSession={(id) => { setMobileMenuOpen(false); selectSession(id).catch((err) => appendSystem(err.message)); }}
          createSession={() => { setMobileMenuOpen(false); createSession().catch((err) => appendSystem(err.message)); }}
          antigravityAvailable={antigravityAvailable}
          createAntigravitySession={() => { setMobileMenuOpen(false); createSession(t.newSession, CHAT_RUNTIME_ANTIGRAVITY).catch((err) => appendSystem(err.message)); }}
          opencodeAvailable={opencodeAvailable}
          createOpenCodeSession={() => { setMobileMenuOpen(false); createSession(t.newSession, CHAT_RUNTIME_OPENCODE).catch((err) => appendSystem(err.message)); }}
          shareSession={(session) => shareSession(session).catch((err) => appendSystem(err.message))}
          renameSession={renameSession}
          deleteSession={(session) => deleteSession(session).catch((err) => appendSystem(err.message))}
          search={search}
          setSearch={setSearch}
          openSettings={() => { setMobileMenuOpen(false); openSettings(); }}
          agentOnline={Boolean(onlineAgent)}
          openOrchestration={() => navigate('/orchestrate')}
          openWork={() => { setMobileMenuOpen(false); navigate('/work'); }}
          openInbox={() => { setMobileMenuOpen(false); navigate('/inbox'); }}
          openAssistant={() => { setMobileMenuOpen(false); navigate('/workspace'); }}
          inboxLabel={actionInboxNavLabel(language)}
          shareCopiedSessionId={shareCopiedSessionId}
          sharingSessionId={sharingSessionId}
          deletingSessionId={deletingSessionId}
          t={t}
        />
      </MobileSurface>

      <main className="flex-1 flex flex-col min-w-0 h-full">
        <header className="h-14 shrink-0 border-b border-border flex items-center justify-between gap-2 px-3 md:px-4 bg-background z-10">
          <div className="flex items-center gap-2 min-w-0 overflow-hidden">
            <Button variant="ghost" size="icon" className="phone-only shrink-0 text-muted-foreground" aria-label={language === 'zh' ? '会话历史' : 'Chat history'} onClick={() => setMobileMenuOpen(true)}>
              <Menu className="h-5 w-5" />
            </Button>
            <Button variant="ghost" size="icon" className="phone-desktop-only hidden md:flex shrink-0 text-muted-foreground" onClick={toggleSidebarOpen}>
              {sidebarOpen ? <PanelLeftClose className="h-5 w-5" /> : <PanelLeft className="h-5 w-5" />}
            </Button>

            <div className="h-4 w-px bg-border mx-1 hidden md:block" />

            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-medium truncate">
                {isDeepLinkBlocking
                  ? (deepLinkState.kind === 'error' && deepLinkState.sid === requestedSid
                    ? t.linkedSessionLoadErrorTitle
                    : deepLinkState.kind === 'not_found' && deepLinkState.sid === requestedSid
                      ? t.linkedSessionUnavailableTitle
                      : t.linkedSessionLoadingTitle)
                  : displaySessionTitle(activeSession, t)}
              </span>
              {!isDeepLinkBlocking && activeSessionRuntimeLabel && (
                <span
                  className="shrink-0 inline-flex items-center rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-[10px] font-medium text-foreground"
                  data-testid="chat-session-runtime-badge"
                  title={t.chatRuntimeImmutableHint}
                >
                  {activeSessionRuntimeLabel}
                </span>
              )}
            </div>
          </div>

          <div className={cn('flex items-center shrink-0', usageOpen ? 'gap-1.5 2xl:gap-2.5' : 'gap-1.5 md:gap-2.5')}>
            <button
              type="button"
              data-testid="chat-usage-toggle"
              aria-expanded={usageOpen}
              aria-controls="chat-usage-inspector"
              aria-label={t.chatUsageToggleLabel}
              title={
                isGenerating
                  ? `${t.chatUsageToggleLabel} · ${t.chatUsageRunningNotice}`
                  : usageUnsupported
                    ? t.chatUsageUnsupportedTitle
                    : t.chatUsageToggleLabel
              }
              onClick={toggleUsageOpen}
              className={cn(
                'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring shrink-0',
                usageOpen
                  ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                  : usageUnsupported || !activeSessionId
                    ? 'border-border/70 bg-muted/40 text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                    : 'border-border bg-secondary/60 text-foreground hover:bg-secondary',
              )}
            >
              <BarChart3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="tabular-nums whitespace-nowrap">{usageCapsuleLabel}</span>
              {isGenerating && (
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full shrink-0 animate-pulse',
                    usageOpen ? 'bg-primary-foreground' : 'bg-emerald-500',
                  )}
                  data-testid="chat-usage-running-dot"
                  aria-hidden="true"
                />
              )}
            </button>

            <Button variant="ghost" size="icon" className="phone-only shrink-0" aria-label={language === 'zh' ? '更多操作' : 'More actions'} onClick={() => setMobileActionsOpen(true)}><MoreHorizontal className="h-5 w-5" /></Button>
            <MobileSurface
              open={mobileActionsOpen}
              onClose={() => setMobileActionsOpen(false)}
              title={language === 'zh' ? '更多操作' : 'More actions'}
              closeLabel={t.cancel}
              className={cn(
                'flex items-center shrink-0 phone-action-surface',
                usageOpen ? 'gap-1 2xl:gap-2' : 'gap-1.5 xl:gap-2',
              )}
              bodyClassName="flex flex-col gap-3 p-4"
            >
              <AgentSelector
                agents={agents}
                selectedAgentId={selectedAgentId}
                onSelect={selectAgent}
                t={t}
                className={cn(
                  'hidden sm:inline-flex phone-short-show',
                  usageOpen
                    ? 'md:min-w-[104px] md:max-w-[120px] xl:min-w-[120px] xl:max-w-[144px] 2xl:min-w-[172px] 2xl:max-w-[210px]'
                    : 'md:min-w-[136px] md:max-w-[164px] xl:min-w-[168px] xl:max-w-[196px]',
                )}
              />

              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground rounded-full h-8 w-8"
                onClick={() => refreshAll().catch((err) => appendSystem(err.message))}
                disabled={refreshingAll}
                aria-label={t.refresh}
                title={t.refresh}
              >
                <RefreshCw className={cn("h-4 w-4", refreshingAll && "animate-spin")} />
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className={cn(
                  "h-8 gap-1.5 rounded-lg md:w-8 md:px-0 2xl:w-auto 2xl:px-2.5",
                  shareCopiedSessionId === activeSession?.id && "text-emerald-600 dark:text-emerald-400"
                )}
                onClick={() => shareSession(activeSession).catch((err) => appendSystem(err.message))}
                disabled={isDeepLinkBlocking || !activeSession || sharingSessionId === activeSession.id}
                aria-label={t.shareConversation}
                title={shareCopiedSessionId === activeSession?.id ? t.copied : t.shareConversation}
              >
                {sharingSessionId === activeSession?.id ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : shareCopiedSessionId === activeSession?.id ? <Check className="h-3.5 w-3.5" /> : <Share2 className="h-3.5 w-3.5" />}
                <span className="md:hidden 2xl:inline">{shareCopiedSessionId === activeSession?.id ? t.copied : t.shareConversation}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="hidden sm:inline-flex h-8 gap-1.5 rounded-lg md:w-8 md:px-0 2xl:w-auto 2xl:px-2.5"
                onClick={() => openSettings('cli')}
                aria-label={t.addCliEndpoint}
                title={t.addCliEndpoint}
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="md:hidden 2xl:inline">{t.addCliEndpoint}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className={cn(
                  "hidden sm:inline-flex h-8 gap-1.5 rounded-lg",
                  usageOpen
                    ? "md:w-8 md:px-0 2xl:w-auto 2xl:px-2.5"
                    : "md:w-8 md:px-0 xl:w-auto xl:px-2.5",
                )}
                onClick={() => navigate('/orchestrate')}
                aria-label={t.orchestrate}
                title={t.orchestrate}
              >
                <GitBranch className="h-3.5 w-3.5" />
                <span className={cn(usageOpen ? "md:hidden 2xl:inline" : "md:hidden xl:inline")}>{t.orchestrate}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className={cn(
                  "hidden sm:inline-flex h-8 gap-1.5 rounded-lg",
                  usageOpen
                    ? "md:w-8 md:px-0 2xl:w-auto 2xl:px-2.5"
                    : "md:w-8 md:px-0 xl:w-auto xl:px-2.5",
                )}
                onClick={() => { setMobileActionsOpen(false); navigate('/work'); }}
                aria-label={t.work}
                title={t.work}
                data-testid="workspace-work-btn"
              >
                <FolderKanban className="h-3.5 w-3.5" />
                <span className={cn(usageOpen ? "md:hidden 2xl:inline" : "md:hidden xl:inline")}>{t.work}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className={cn(
                  "hidden sm:inline-flex h-8 gap-1.5 rounded-lg",
                  usageOpen
                    ? "md:w-8 md:px-0 2xl:w-auto 2xl:px-2.5"
                    : "md:w-8 md:px-0 xl:w-auto xl:px-2.5",
                )}
                onClick={() => { setMobileActionsOpen(false); navigate('/inbox'); }}
                aria-label={actionInboxNavLabel(language)}
                title={actionInboxNavLabel(language)}
                data-testid="workspace-inbox-btn"
              >
                <Inbox className="h-3.5 w-3.5" />
                <span className={cn(usageOpen ? "md:hidden 2xl:inline" : "md:hidden xl:inline")}>{actionInboxNavLabel(language)}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className={cn(
                  "hidden sm:inline-flex h-8 gap-1.5 rounded-lg",
                  usageOpen
                    ? "md:w-8 md:px-0 2xl:w-auto 2xl:px-2.5"
                    : "md:w-8 md:px-0 xl:w-auto xl:px-2.5",
                )}
                onClick={() => { setMobileActionsOpen(false); navigate('/workspace'); }}
                aria-label={t.assistant}
                title={t.assistant}
                data-testid="workspace-assistant-btn"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span className={cn(usageOpen ? "md:hidden 2xl:inline" : "md:hidden xl:inline")}>{t.assistant}</span>
              </Button>
              {user.isAdmin && <Button variant="secondary" size="icon" className="h-8 w-8 rounded-lg" onClick={() => navigate('/admin/usage')} aria-label={t.adminDashboard} title={t.adminDashboard}><ShieldCheck className="h-3.5 w-3.5" /></Button>}
            </MobileSurface>
          </div>
        </header>

        <div className="phone-status bg-muted/30 border-b border-border px-4 py-2 flex items-center gap-4 text-xs text-muted-foreground overflow-x-auto whitespace-nowrap elegant-scrollbar">
          <div className="flex items-center gap-1.5">
            <Server className="h-3.5 w-3.5" />
            <span>{t.runner}: {runner}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5" />
            <span>{t.thread}: {thread}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Command className="h-3.5 w-3.5" />
            <span>{t.status}: {connectionStatus}</span>
          </div>
          {activeSessionRuntimeLabel && (
            <span
              className="phone-desktop-only inline-flex items-center gap-1 rounded-full border border-border bg-background/80 px-2 py-0.5 text-[10px] font-medium text-foreground"
              title={t.chatRuntimeImmutableHint}
            >
              {t.chatRuntimeBoundBadge}: {activeSessionRuntimeLabel}
            </span>
          )}
          {runner === 'acp' && (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide">
              {t.acpBadge}
            </span>
          )}
          <AgentSelector
            agents={agents}
            selectedAgentId={selectedAgentId}
            onSelect={selectAgent}
            t={t}
            className="sm:hidden min-w-[220px]"
          />
        </div>

        {(nativeResumeCommand || (runner === 'acp' && (nativeResumeId || activeSessionId))) && (
          <div className="border-b border-border bg-background px-3 py-1.5 md:px-4 md:py-2">
            <div className="hidden md:block">
              <TakeoverHint
                command={nativeResumeCommand}
                nativeId={nativeResumeId}
                available={!!nativeResumeCommand}
                copied={takeoverCopied}
                onCopy={() => {
                  if (!nativeResumeCommand) return;
                  copyText(nativeResumeCommand)
                    .then((ok) => {
                      if (ok) {
                        setTakeoverCopied(true);
                        window.setTimeout(() => setTakeoverCopied(false), 1500);
                      }
                    })
                    .catch(() => undefined);
                }}
                t={t}
              />
            </div>
            <div className="md:hidden">
              <button
                type="button"
                className="w-full flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground"
                aria-expanded={takeoverExpanded}
                onClick={() => setTakeoverExpanded((value) => !value)}
              >
                <span>{t.takeoverTitle}</span>
                {takeoverExpanded ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
              </button>
              {takeoverExpanded && (
                <div className="mt-2">
                  <TakeoverHint
                    command={nativeResumeCommand}
                    nativeId={nativeResumeId}
                    available={!!nativeResumeCommand}
                    copied={takeoverCopied}
                    onCopy={() => {
                      if (!nativeResumeCommand) return;
                      copyText(nativeResumeCommand)
                        .then((ok) => {
                          if (ok) {
                            setTakeoverCopied(true);
                            window.setTimeout(() => setTakeoverCopied(false), 1500);
                          }
                        })
                        .catch(() => undefined);
                    }}
                    t={t}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {showRuntimeUnavailableBanner && (
          <div
            role="alert"
            data-testid="chat-runtime-unavailable-banner"
            className="phone-compact-banner shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 md:px-4"
          >
            <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 flex items-start gap-2 text-xs text-amber-900 dark:text-amber-100">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium leading-snug">{runtimeUnavailableTitle}</div>
                  <p className="phone-short-hide text-[11px] leading-relaxed text-amber-800/90 dark:text-amber-200/90">
                    {runtimeUnavailableBody}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="shrink-0 gap-1.5"
                disabled={reconnectingSession}
                onClick={() => reconnectActiveSession().catch((err) => appendSystem(err.message))}
                data-testid="chat-runtime-reconnect-btn"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', reconnectingSession && 'animate-spin')} />
                <span>{t.chatRuntimeRetryReconnect}</span>
              </Button>
            </div>
          </div>
        )}

        {createRuntimeError && (
          <div
            role="alert"
            data-testid="chat-runtime-create-error"
            className="phone-compact-banner shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 md:px-4"
          >
            <div className="max-w-4xl mx-auto flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-100">
              <div className="min-w-0 flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <span className="leading-relaxed">{createRuntimeError}</span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-amber-900 dark:text-amber-100"
                onClick={() => setCreateRuntimeError('')}
                aria-label={t.cancel}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}

        <div className="relative flex-1 min-h-0">
          <div
            ref={messageScrollRef}
            onScroll={updateMessageScrollState}
            className="h-full overflow-y-auto p-4 md:p-6 space-y-4 scroll-smooth elegant-scrollbar"
          >
            {isDeepLinkBlocking ? (
              (deepLinkState.kind === 'not_found' || deepLinkState.kind === 'error') &&
              deepLinkState.sid === requestedSid ? (
                <div className="min-h-full flex items-center justify-center py-6">
                  <div
                    role="alert"
                    data-testid="chat-deeplink-unresolved"
                    data-deeplink-status={deepLinkState.kind}
                    data-requested-sid={deepLinkState.sid}
                    className="w-full max-w-lg rounded-xl border border-amber-500/30 bg-card p-5 sm:p-6 text-center shadow-sm space-y-4"
                  >
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10">
                      <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    </div>
                    <div className="space-y-2">
                      <h2 className="text-base sm:text-lg font-medium text-foreground">
                        {deepLinkState.kind === 'error'
                          ? t.linkedSessionLoadErrorTitle
                          : t.linkedSessionUnavailableTitle}
                      </h2>
                      <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 py-1 text-xs text-muted-foreground">
                        <span className="shrink-0 font-medium">{t.linkedSessionIdLabel}:</span>
                        <code data-testid="chat-deeplink-sid" className="font-mono text-foreground break-all">
                          {deepLinkState.sid}
                        </code>
                      </div>
                      <p className="text-sm text-muted-foreground leading-relaxed">
                        {deepLinkState.message}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t.linkedSessionSelectHint}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        className="gap-1.5"
                        data-testid="chat-deeplink-retry-btn"
                        onClick={() => void resolveDeepLink(requestedSid, { forceRefreshListOnUnsupported: true })}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t.retry}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid="chat-deeplink-clear-btn"
                        onClick={clearDeepLink}
                      >
                        {t.linkedSessionClearLink}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="min-h-full flex items-center justify-center py-6">
                  <div
                    role="status"
                    data-testid="chat-deeplink-loading"
                    data-requested-sid={requestedSid}
                    className="w-full max-w-lg rounded-xl border border-border bg-card p-5 sm:p-6 text-center shadow-sm space-y-4"
                  >
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-primary/5">
                      <RefreshCw className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
                    </div>
                    <div className="space-y-2">
                      <h2 className="text-base sm:text-lg font-medium text-foreground">
                        {t.linkedSessionLoadingTitle}
                      </h2>
                      <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 py-1 text-xs text-muted-foreground">
                        <span className="shrink-0 font-medium">{t.linkedSessionIdLabel}:</span>
                        <code data-testid="chat-deeplink-sid" className="font-mono text-foreground break-all">
                          {requestedSid}
                        </code>
                      </div>
                      <p className="text-sm text-muted-foreground leading-relaxed">
                        {t.linkedSessionLoadingBody}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid="chat-deeplink-clear-btn"
                        onClick={clearDeepLink}
                      >
                        {t.linkedSessionClearLink}
                      </Button>
                    </div>
                  </div>
                </div>
              )
            ) : !items.length ? (
              <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-4 animate-in fade-in zoom-in-95 duration-500">
                <div className="h-12 w-12 rounded-2xl bg-primary/5 border border-border flex items-center justify-center mb-2">
                  <Terminal className="h-6 w-6 text-primary" />
                </div>
                <h2 className="text-lg font-medium">{t.howCanIHelp}</h2>
                <div className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
                  <Server className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{selectedAgent?.name || t.noBridgeConnected}</span>
                  {!agentSessions.length && <span className="shrink-0">· {t.noSessions}</span>}
                </div>
                {!activeSessionId && explicitChatRuntimes.length > 0 && (
                  <ChatRuntimePicker
                    value={pendingRuntime}
                    availableRuntimes={explicitChatRuntimes}
                    onChange={setPendingRuntime}
                    disabled={isGenerating}
                    t={t}
                  />
                )}
                <p className="text-sm text-muted-foreground mb-4">
                  {t.codexCapability}
                </p>
                <div className="grid grid-cols-2 gap-2 w-full">
                  <Button variant="secondary" className="h-auto py-3 px-4 justify-start text-left flex-col items-start gap-1" onClick={() => setInputVal(t.readProjectFiles)}>
                    <span className="text-sm font-medium">{t.readProjectFiles}</span>
                    <span className="text-xs text-muted-foreground font-normal">{t.exploreCurrentDirectory}</span>
                  </Button>
                  <Button variant="secondary" className="h-auto py-3 px-4 justify-start text-left flex-col items-start gap-1" onClick={() => setInputVal(t.runTestSuite)}>
                    <span className="text-sm font-medium">{t.runTestSuite}</span>
                    <span className="text-xs text-muted-foreground font-normal">{t.executeConfiguredTests}</span>
                  </Button>
                </div>
              </div>
            ) : (
              items.map((item) => item.type === 'message'
                ? <MessageItem key={item.id} msg={item} t={t} />
                : item.type === 'tool'
                  ? <ToolItem key={item.id} tool={item.tool} t={t} anchorId={item.id} />
                  : <ApprovalCard key={item.id} item={item} t={t} onDecision={respondApproval} anchorId={item.id} />
              )
            )}
            <div ref={messageEndRef} className="h-4" />
          </div>

          {showScrollBottom && !isDeepLinkBlocking && (
            <Button
              variant="secondary"
              size="icon"
              type="button"
              className="phone-jump-latest absolute bottom-4 left-1/2 z-20 h-9 w-9 -translate-x-1/2 rounded-full border border-border bg-card/95 text-muted-foreground shadow-lg backdrop-blur hover:text-foreground"
              onClick={() => scrollMessagesToBottom('auto', { persistBottom: true })}
              aria-label={t.jumpToLatestMessage}
              title={t.jumpToBottom}
            >
              <ArrowDownToLine className="h-4 w-4" />
            </Button>
          )}
        </div>

        <div className="phone-compact-composer shrink-0 p-2 sm:p-4 border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              sendPrompt().catch((err) => appendSystem(err.message));
            }}
            className="max-w-4xl mx-auto flex flex-col bg-card border border-border rounded-xl shadow-sm focus-within:ring-1 focus-within:ring-ring focus-within:border-border transition-all"
          >
            <textarea
              className="w-full bg-transparent border-0 resize-none p-2 sm:p-3 text-sm focus:outline-none focus:ring-0 min-h-[44px] sm:min-h-[60px] max-h-[300px] elegant-scrollbar"
              placeholder={t.askCodex}
              value={awaitingTranscript ? '' : inputVal}
              onChange={(e) => setInputVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  sendPrompt().catch((err) => appendSystem(err.message));
                }
              }}
              disabled={isGenerating || composerBlocked}
            />
            {attachments.length > 0 && (
              <div className="flex gap-2 px-3 pb-2 overflow-x-auto elegant-scrollbar">
                {attachments.map((attachment) => (
                  <div key={attachment.id} className="relative h-14 w-14 shrink-0 overflow-hidden rounded-md border border-border bg-muted">
                    <img src={attachment.previewUrl} alt={attachment.name} className="h-full w-full object-cover" />
                    <button
                      type="button"
                      className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm hover:bg-background"
                      onClick={() => removeAttachment(attachment.id)}
                      aria-label={`${t.removeFile} ${attachment.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between p-1.5 sm:p-2 pt-0">
              <div className="flex items-center gap-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(event) => addImages(event.target.files).catch((err) => appendSystem(err.message))}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  className="h-8 w-8 text-muted-foreground rounded-lg"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isGenerating || composerBlocked}
                  aria-label={t.uploadImages}
                >
                  <ImagePlus className="h-4 w-4" />
                </Button>
              </div>

              <div className="flex items-center gap-2">
                {isGenerating && !isDeepLinkBlocking ? (
                  <Button variant="secondary" size="sm" type="button" className="h-8 px-3 rounded-lg gap-1.5 text-xs" onClick={stopRun}>
                    <Square className="h-3.5 w-3.5 fill-current" />
                    {activeRun?.status === 'canceling' ? t.stopping : t.stop}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    type="submit"
                    className="h-8 px-3 rounded-lg gap-1.5 text-xs font-medium"
                    disabled={composerBlocked || (!inputVal.trim() && !attachments.length) || (Boolean(activeSessionId) && showRuntimeUnavailableBanner)}
                  >
                    {t.send}
                    <Send className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          </form>
          <div className="phone-short-hide text-center mt-1.5 sm:mt-2">
            <span className="text-[10px] text-muted-foreground/60 font-medium">{t.verifyNotice}</span>
          </div>
        </div>
      </main>

      <ChatUsagePanel
        open={usageOpen}
        onClose={() => setUsageOpen(false)}
        sessionId={activeSessionId}
        sessionTitle={displaySessionTitle(activeSession, t)}
        page={usagePage}
        pageIndex={usagePageIndex}
        pageLimit={CHAT_USAGE_PAGE_LIMIT}
        hasNewerPage={usagePageIndex > 0}
        hasOlderPage={Boolean(usagePage?.nextCursor)}
        loading={usageLoading}
        error={usageError}
        timedOut={usageTimedOut}
        unsupported={usageUnsupported}
        isGenerating={isGenerating}
        onRefresh={handleUsageRefresh}
        onRetry={handleUsageRefresh}
        onNewerPage={handleUsageNewerPage}
        onOlderPage={handleUsageOlderPage}
        t={t}
      />

      {settingsOpen && (
        <SettingsModal
          user={user}
          agents={agents}
          selectedAgentId={selectedAgentId}
          onSelectAgent={selectAgent}
          onAgentsChanged={async () => { await loadAgents(); }}
          onPresetsChanged={() => undefined}
          onLogout={logout}
          isDarkMode={isDarkMode}
          setIsDarkMode={setIsDarkMode}
          language={language}
          setLanguage={setLanguage}
          t={t}
          initialFocus={settingsFocus}
          close={() => setSettingsOpen(false)}
        />
      )}

      {renameTarget && (
        <RenameSessionModal
          title={renameDraft}
          error={renameError}
          saving={renaming}
          onChange={(value) => {
            setRenameDraft(value);
            if (renameError) setRenameError('');
          }}
          onClose={closeRenameModal}
          onSave={saveRenameSession}
          t={t}
        />
      )}
    </div>
  );
}

function upsertAssistant(items: ChatItem[], id: string, content: string): ChatItem[] {
  const found = items.some((item) => item.id === id);
  if (!found) {
    return [...items, { id, type: 'message', role: 'assistant', content, createdAt: Math.floor(Date.now() / 1000) }];
  }
  return items.map((item) => item.id === id && item.type === 'message' ? { ...item, content } : item);
}
