import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  Copy,
  ExternalLink,
  FolderKanban,
  GitBranch,
  Globe,
  Inbox,
  Menu,
  MessageSquare,
  Moon,
  RefreshCw,
  Route,
  Send,
  Server,
  Sparkles,
  Square,
  Sun,
  X,
} from 'lucide-react';
import type {
  Agent,
  ApprovalRequest,
  ChatItem,
  Envelope,
  Language,
  Message,
  Run,
  ToolEvent,
  UserAccount,
} from '../lib/types';
import type { UIText } from '../lib/i18n';
import { actionInboxNavLabel } from '../lib/actionInboxI18n';
import {
  listProjectMachines,
  listProjects,
  mergeById,
  projectWorkFetch,
  ProjectWorkApiError,
  type Project,
} from '../lib/projectWork';
import {
  ASSISTANT_SUPPORTED_RUNTIMES,
  INITIAL_ASSISTANT_LOAD_SNAPSHOT,
  assessAssistantRuntimeCapability,
  chatSessionPath,
  createDefaultAssistant,
  getDefaultAssistant,
  getProjectTaskExecution,
  listAssistantRoutes,
  resolveAssistantLoadTransition,
  validateCreateDefaultAssistantInput,
  type AssistantLoadSnapshot,
  type AssistantRoute,
  type AssistantRuntime,
  type ProjectTaskExecutionDetail,
} from '../lib/projectTaskExecution';
import {
  describeExecutionAssistantError,
  describeExecutionAssistantValidation,
  extractApiErrorCode,
  projectWorkExecutionText,
} from '../lib/projectWorkExecutionI18n';
import {
  activeStatus,
  approvalStatusFromDecision,
  cn,
  copyText,
  isNearBottom,
  newID,
  startWSHeartbeat,
  waitForOpen,
} from '../lib/utils';
import { BrandIcon } from '../components/BrandIcon';
import { MobileSurface, MobileViewport } from '../components/MobileSurface';
import { ApprovalCard } from '../components/chat/ApprovalCard';
import { MessageItem, ToolItem } from '../components/chat/MessageItem';
import { TakeoverHint } from '../components/chat/TakeoverHint';
import {
  AssistantRoutesPanel,
  taskExecutionKey,
} from '../components/assistant/AssistantRoutesPanel';
import { AssistantDispatchPolicyControl } from '../components/assistant/AssistantDispatchPolicyControl';
import { Button } from '../components/ui';
import '../components/assistant/assistant.css';

export type AssistantWorkspaceProps = {
  user: UserAccount;
  onLogout: () => void;
  isDarkMode: boolean;
  setIsDarkMode: (value: boolean) => void;
  language: Language;
  setLanguage: (value: Language) => void;
  t: UIText;
  path: string;
  navigate: (nextPath: string, options?: { replace?: boolean }) => void;
};

type BindErrorState = {
  code: string;
  message: string;
};

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

function isSessionMissingError(err: unknown): boolean {
  if (err instanceof ProjectWorkApiError) {
    return err.status === 404 || err.code === 'NOT_FOUND' || err.code === 'SESSION_DELETED';
  }
  const code = extractApiErrorCode(err);
  if (code === 'NOT_FOUND' || code === 'SESSION_DELETED') return true;
  if (err && typeof err === 'object' && (err as { status?: unknown }).status === 404) return true;
  return false;
}

function runtimeDisplayLabel(runtime: string | undefined, language: Language): string {
  const clean = (runtime || '').trim().toLowerCase();
  if (clean === 'antigravity') return 'Antigravity';
  if (clean === 'opencode') return 'OpenCode';
  return language === 'zh' ? '默认' : 'Default';
}

function upsertAssistantMessage(items: ChatItem[], id: string, content: string): ChatItem[] {
  const found = items.some((item) => item.id === id);
  if (!found) {
    return [
      ...items,
      { id, type: 'message', role: 'assistant', content, createdAt: Math.floor(Date.now() / 1000) },
    ];
  }
  return items.map((item) => (item.id === id && item.type === 'message' ? { ...item, content } : item));
}

export function AssistantWorkspace({
  user,
  isDarkMode,
  setIsDarkMode,
  language,
  setLanguage,
  t,
  navigate,
}: AssistantWorkspaceProps) {
  const et = projectWorkExecutionText[language];
  const etRef = useRef(et);
  etRef.current = et;
  const zh = language === 'zh';

  // Mobile / compact navigation state
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileView, setMobileView] = useState<'chat' | 'routes'>('chat');

  // Core workspace data
  const [assistantLoad, setAssistantLoad] = useState<AssistantLoadSnapshot>(
    INITIAL_ASSISTANT_LOAD_SNAPSHOT,
  );
  const {
    loadState: assistantLoadState,
    assistant,
    unboundAfterDelete,
    loadError: assistantLoadError,
  } = assistantLoad;
  const [machines, setMachines] = useState<Agent[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [routes, setRoutes] = useState<AssistantRoute[]>([]);
  const [nextRoutesBeforeId, setNextRoutesBeforeId] = useState('');
  const [taskDetailsByKey, setTaskDetailsByKey] = useState<Record<string, ProjectTaskExecutionDetail>>({});
  const [taskHydrationNonce, setTaskHydrationNonce] = useState(0);
  const [dispatchPolicyRefreshNonce, setDispatchPolicyRefreshNonce] = useState(0);

  const [loadingInitial, setLoadingInitial] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMoreRoutes, setLoadingMoreRoutes] = useState(false);
  const [routesError, setRoutesError] = useState('');

  // Unbound setup form state
  const [selectedMachineId, setSelectedMachineId] = useState('');
  const [selectedRuntime, setSelectedRuntime] = useState<AssistantRuntime>('');
  const [binding, setBinding] = useState(false);
  const [bindError, setBindError] = useState<BindErrorState | null>(null);
  const [alreadyBoundNotice, setAlreadyBoundNotice] = useState<BindErrorState | null>(null);

  // Bound assistant identity & real ordinary chat state
  const [copiedSid, setCopiedSid] = useState(false);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [loadingChat, setLoadingChat] = useState(false);
  const [inputVal, setInputVal] = useState('');
  const [runner, setRunner] = useState('-');
  const [nativeResumeCommand, setNativeResumeCommand] = useState('');
  const [nativeResumeId, setNativeResumeId] = useState('');
  const [takeoverCopied, setTakeoverCopied] = useState(false);
  const [connectionState, setConnectionState] = useState<'disconnected' | 'connecting' | 'connected' | 'error'>('disconnected');
  const [connectionDetail, setConnectionDetail] = useState('');
  const [activeRun, setActiveRun] = useState<Run | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Guards & refs
  const loadGenRef = useRef(0);
  const taskHydrationGenRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const activeSessionIdRef = useRef('');
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const assistantItemIdRef = useRef<string | null>(null);
  const assistantTextRef = useRef('');
  const pendingPromptDraftRef = useRef<{ sid: string; promptId: string; text: string } | null>(null);
  const messageScrollRef = useRef<HTMLDivElement | null>(null);
  const messageEndRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const assistantId = assistant?.id || '';
  activeSessionIdRef.current = assistantId;

  const machinesById = useMemo(() => {
    const map: Record<string, Agent> = {};
    for (const machine of machines) {
      map[machine.id] = machine;
    }
    return map;
  }, [machines]);

  const projectsById = useMemo(() => {
    const map: Record<string, Project> = {};
    for (const project of projects) {
      map[project.id] = project;
    }
    return map;
  }, [projects]);

  const selectedMachine = useMemo(
    () => (selectedMachineId ? machinesById[selectedMachineId] || null : null),
    [machinesById, selectedMachineId],
  );

  const runtimeAssessment = useMemo(
    () => assessAssistantRuntimeCapability(selectedMachine, selectedRuntime),
    [selectedMachine, selectedRuntime],
  );

  const boundMachine = assistant ? machinesById[assistant.agentId] || null : null;
  const isGenerating = Boolean(activeRun && activeStatus(activeRun.status));
  const pendingRouteCount = useMemo(
    () => routes.reduce((acc, item) => acc + (item.state === 'pending' ? 1 : 0), 0),
    [routes],
  );

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  // Keep unbound form's machine selection pointed at a valid machine (never auto-submitting).
  useEffect(() => {
    if (machines.length === 0) {
      setSelectedMachineId('');
      return;
    }
    setSelectedMachineId((current) => {
      if (current && machines.some((machine) => machine.id === current)) {
        return current;
      }
      const firstOnline = machines.find((machine) => machine.online);
      return firstOnline ? firstOnline.id : machines[0].id;
    });
  }, [machines]);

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

  const appendSystem = useCallback((content: string) => {
    setItems((current) => [
      ...current,
      { id: newID('sys'), type: 'message', role: 'system', content, createdAt: Math.floor(Date.now() / 1000) },
    ]);
  }, []);

  const resetChatState = useCallback(() => {
    closeWS();
    assistantItemIdRef.current = null;
    assistantTextRef.current = '';
    pendingPromptDraftRef.current = null;
    setItems([]);
    setRunner('-');
    setNativeResumeCommand('');
    setNativeResumeId('');
    setTakeoverCopied(false);
    setActiveRun(null);
    setConnectionState('disconnected');
    setConnectionDetail('');
    setShowScrollBottom(false);
  }, [closeWS]);

  const recheckDefaultAssistantAfterDelete = useCallback(async () => {
    closeWS();
    try {
      const current = await getDefaultAssistant();
      if (!current) {
        resetChatState();
        setAlreadyBoundNotice(null);
        setAssistantLoad((prev) =>
          resolveAssistantLoadTransition(prev, {
            type: 'load_succeeded',
            assistant: null,
            markUnboundAfterDelete: true,
          }),
        );
      } else {
        setAssistantLoad((prev) =>
          resolveAssistantLoadTransition(prev, {
            type: 'load_succeeded',
            assistant: current,
          }),
        );
      }
    } catch (err) {
      if (isAbortError(err)) return;
      // Leave confirmed state undisturbed on transient read errors; surface error so user can retry.
      setAssistantLoad((prev) =>
        resolveAssistantLoadTransition(prev, {
          type: 'load_failed',
          error: describeExecutionAssistantError(err, etRef.current),
        }),
      );
    }
  }, [closeWS, resetChatState]);

  // Parallel workspace load (strictly read-only: NEVER creates assistant or mutates routes).
  const loadWorkspaceData = useCallback(async (signal?: AbortSignal, initial = false) => {
    const gen = ++loadGenRef.current;
    if (initial) {
      setLoadingInitial(true);
    } else {
      setRefreshing(true);
    }
    setRoutesError('');

    const [assistantRes, machinesRes, routesRes, projectsRes] = await Promise.allSettled([
      getDefaultAssistant(signal),
      listProjectMachines(signal),
      listAssistantRoutes(undefined, signal),
      listProjects(undefined, signal),
    ]);

    if (signal?.aborted || gen !== loadGenRef.current) return;

    if (assistantRes.status === 'fulfilled') {
      const nextAssistant = assistantRes.value;
      setAssistantLoad((prev) =>
        resolveAssistantLoadTransition(prev, {
          type: 'load_succeeded',
          assistant: nextAssistant,
        }),
      );
    } else if (!isAbortError(assistantRes.reason)) {
      const errorMessage = describeExecutionAssistantError(assistantRes.reason, etRef.current);
      setAssistantLoad((prev) =>
        resolveAssistantLoadTransition(prev, {
          type: 'load_failed',
          error: errorMessage,
        }),
      );
    }

    if (machinesRes.status === 'fulfilled') {
      setMachines(machinesRes.value);
    }

    if (routesRes.status === 'fulfilled') {
      setRoutes(routesRes.value.routes);
      setNextRoutesBeforeId(routesRes.value.nextBeforeId);
    } else if (!isAbortError(routesRes.reason)) {
      setRoutesError(describeExecutionAssistantError(routesRes.reason, etRef.current));
    }

    if (projectsRes.status === 'fulfilled') {
      setProjects(projectsRes.value.projects);
    }

    setLoadingInitial(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadWorkspaceData(controller.signal, true);
    return () => controller.abort();
  }, [loadWorkspaceData]);

  // Read-only live task execution context hydration for unique (projectId, taskId) pairs in routes.
  useEffect(() => {
    const uniquePairs = new Map<string, { projectId: string; taskId: string }>();
    for (const route of routes) {
      if (!route.projectId || !route.taskId) continue;
      const key = taskExecutionKey(route.projectId, route.taskId);
      if (!uniquePairs.has(key)) {
        uniquePairs.set(key, { projectId: route.projectId, taskId: route.taskId });
      }
    }
    if (uniquePairs.size === 0) return;

    const controller = new AbortController();
    const gen = ++taskHydrationGenRef.current;

    void Promise.allSettled(
      Array.from(uniquePairs.entries()).map(async ([key, pair]) => {
        const detail = await getProjectTaskExecution(pair.projectId, pair.taskId, controller.signal);
        return { key, detail };
      }),
    ).then((results) => {
      if (controller.signal.aborted || gen !== taskHydrationGenRef.current) return;
      const updates: Record<string, ProjectTaskExecutionDetail> = {};
      for (const result of results) {
        if (result.status === 'fulfilled') {
          updates[result.value.key] = result.value.detail;
        }
      }
      if (Object.keys(updates).length > 0) {
        setTaskDetailsByKey((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => controller.abort();
  }, [routes, taskHydrationNonce]);

  const refreshTaskExecution = useCallback(async (projectId: string, taskId: string) => {
    if (!projectId || !taskId) return;
    try {
      const detail = await getProjectTaskExecution(projectId, taskId);
      setTaskDetailsByKey((prev) => ({
        ...prev,
        [taskExecutionKey(projectId, taskId)]: detail,
      }));
    } catch {
      // Gracefully ignore missing/unavailable task details.
    }
  }, []);

  // Load ordinary chat messages & runs for the bound assistant session.
  const loadSessionMessages = useCallback(
    async (sid: string, signal?: AbortSignal) => {
      try {
        const data = await projectWorkFetch<{ messages?: Message[] }>(
          `/api/sessions/${encodeURIComponent(sid)}/messages`,
          { signal },
        );
        if (signal?.aborted || activeSessionIdRef.current !== sid) return true;
        pendingPromptDraftRef.current = null;
        setItems(
          (Array.isArray(data.messages) ? data.messages : []).map((message) => ({
            id: message.id,
            type: 'message',
            role: message.role,
            content: message.content,
            createdAt: message.createdAt,
          })),
        );
        assistantItemIdRef.current = null;
        assistantTextRef.current = '';
        return true;
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return false;
        if (isSessionMissingError(err)) {
          await recheckDefaultAssistantAfterDelete();
          return false;
        }
        throw err;
      }
    },
    [recheckDefaultAssistantAfterDelete],
  );

  const loadSessionRuns = useCallback(
    async (sid: string, signal?: AbortSignal) => {
      try {
        const data = await projectWorkFetch<{ runs?: Run[] }>(
          `/api/sessions/${encodeURIComponent(sid)}/runs`,
          { signal },
        );
        if (signal?.aborted || activeSessionIdRef.current !== sid) return true;
        const runs = Array.isArray(data.runs) ? data.runs : [];
        setActiveRun(runs.find((run) => activeStatus(run.status)) || null);
        return true;
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return false;
        if (isSessionMissingError(err)) {
          await recheckDefaultAssistantAfterDelete();
          return false;
        }
        throw err;
      }
    },
    [recheckDefaultAssistantAfterDelete],
  );

  const captureNativeResume = useCallback((payload: Record<string, unknown>) => {
    const command = typeof payload?.nativeResumeCommand === 'string' ? payload.nativeResumeCommand : '';
    const nativeId = typeof payload?.nativeResumeId === 'string' ? payload.nativeResumeId : '';
    setNativeResumeCommand(command);
    setNativeResumeId(nativeId);
    setTakeoverCopied(false);
    if (nativeId) {
      setAssistantLoad((prev) =>
        prev.assistant ? { ...prev, assistant: { ...prev.assistant, nativeResumeId: nativeId } } : prev,
      );
    }
  }, []);

  const handleEnvelope = useCallback(
    (env: Envelope) => {
      const sid = activeSessionIdRef.current;
      if (!sid || (env.sid && env.sid !== sid)) return;
      const payload = (env.payload || {}) as Record<string, any>;

      switch (env.type) {
        case 'status':
        case 'run_status': {
          const status = typeof payload.status === 'string' ? payload.status : '';
          setConnectionState('connected');
          setConnectionDetail(status);
          if (payload.runId) {
            pendingPromptDraftRef.current = null;
            if (status && !activeStatus(status)) {
              setActiveRun(null);
            } else {
              setActiveRun({
                id: String(payload.runId),
                promptId: typeof payload.promptId === 'string' ? payload.promptId : '',
                status: status || 'running',
              });
            }
          } else if (
            typeof payload.promptId === 'string' &&
            pendingPromptDraftRef.current?.promptId === payload.promptId
          ) {
            pendingPromptDraftRef.current = null;
          } else if (status === 'canceling') {
            setActiveRun((current) => (current ? { ...current, status: 'canceling' } : current));
          } else if (status && ['completed', 'failed', 'canceled'].includes(status)) {
            setActiveRun(null);
          }
          break;
        }
        case 'session_opened': {
          setRunner(typeof payload.runner === 'string' && payload.runner ? payload.runner : '-');
          if (typeof payload.remoteThreadId === 'string' && payload.remoteThreadId.trim()) {
            const nextThreadId = payload.remoteThreadId.trim();
            setAssistantLoad((prev) =>
              prev.assistant && prev.assistant.id === sid
                ? { ...prev, assistant: { ...prev.assistant, remoteThreadId: nextThreadId } }
                : prev,
            );
          }
          captureNativeResume(payload);
          setConnectionState('connected');
          setConnectionDetail('');
          break;
        }
        case 'session_update': {
          pendingPromptDraftRef.current = null;
          if (payload.runId) {
            setActiveRun((current) => ({
              id: String(payload.runId),
              promptId: typeof payload.promptId === 'string' ? payload.promptId : current?.promptId || '',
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
              return current.map((item, index) => (index === existing ? next : item));
            });
          }
          if (payload.content) {
            const content = String(payload.content);
            if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
            assistantTextRef.current = content;
            const id = assistantItemIdRef.current;
            setItems((current) => upsertAssistantMessage(current, id, content));
          } else if (payload.delta) {
            if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
            assistantTextRef.current += String(payload.delta);
            const id = assistantItemIdRef.current;
            const content = assistantTextRef.current;
            setItems((current) => upsertAssistantMessage(current, id, content));
          }
          break;
        }
        case 'assistant_delta': {
          pendingPromptDraftRef.current = null;
          if (payload.content) {
            const content = String(payload.content);
            if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
            assistantTextRef.current = content;
            const id = assistantItemIdRef.current;
            setItems((current) => upsertAssistantMessage(current, id, content));
          } else if (payload.delta) {
            if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
            assistantTextRef.current += String(payload.delta);
            const id = assistantItemIdRef.current;
            const content = assistantTextRef.current;
            setItems((current) => upsertAssistantMessage(current, id, content));
          }
          break;
        }
        case 'tool_event': {
          pendingPromptDraftRef.current = null;
          const tool = (payload.tool || payload) as ToolEvent;
          const id = tool.id || tool.command || newID('tool');
          setItems((current) => {
            const existing = current.findIndex((item) => item.type === 'tool' && item.id === id);
            const next: ChatItem = { id, type: 'tool', tool };
            if (existing === -1) return [...current, next];
            return current.map((item, index) => (index === existing ? next : item));
          });
          break;
        }
        case 'approval_request': {
          pendingPromptDraftRef.current = null;
          if (payload.requestId) {
            const approval = payload as ApprovalRequest;
            setItems((current) => {
              const existing = current.findIndex(
                (item) => item.type === 'approval' && item.approval.requestId === approval.requestId,
              );
              const next: ChatItem = { id: approval.requestId, type: 'approval', approval, status: 'pending' };
              if (existing === -1) return [...current, next];
              return current.map((item, index) => (index === existing ? { ...item, approval } : item));
            });
          }
          break;
        }
        case 'prompt_complete':
        case 'assistant_done': {
          pendingPromptDraftRef.current = null;
          if (payload.content) {
            if (!assistantItemIdRef.current) assistantItemIdRef.current = newID('msg');
            const finalContent = String(payload.content);
            assistantTextRef.current = finalContent;
            const id = assistantItemIdRef.current;
            setItems((current) => upsertAssistantMessage(current, id, finalContent));
          }
          if (typeof payload.remoteThreadId === 'string' && payload.remoteThreadId.trim()) {
            const nextThreadId = payload.remoteThreadId.trim();
            setAssistantLoad((prev) =>
              prev.assistant && prev.assistant.id === sid
                ? { ...prev, assistant: { ...prev.assistant, remoteThreadId: nextThreadId } }
                : prev,
            );
          }
          captureNativeResume(payload);
          setActiveRun(null);
          assistantItemIdRef.current = null;
          assistantTextRef.current = '';
          setConnectionState('connected');
          setConnectionDetail('');
          break;
        }
        case 'error': {
          const code = typeof payload.code === 'string' ? payload.code.trim() : '';
          if (code === 'SESSION_DELETED') {
            pendingPromptDraftRef.current = null;
            void recheckDefaultAssistantAfterDelete();
            return;
          }
          const pendingDraft = pendingPromptDraftRef.current;
          if (pendingDraft && pendingDraft.sid === sid) {
            pendingPromptDraftRef.current = null;
            setInputVal((current) => (current ? current : pendingDraft.text));
            setItems((current) => current.filter((item) => item.id !== pendingDraft.promptId));
          }
          const msg = code
            ? describeExecutionAssistantError({ code, message: payload.message }, etRef.current)
            : typeof payload.message === 'string' && payload.message.trim()
              ? payload.message.trim()
              : etRef.current.errors.UNKNOWN_ERROR;
          appendSystem(msg);
          setActiveRun(null);
          setConnectionState('error');
          setConnectionDetail(code);
          break;
        }
        default:
          break;
      }
    },
    [appendSystem, captureNativeResume, recheckDefaultAssistantAfterDelete],
  );

  const connectWS = useCallback(
    (sid: string, reconnect = false) => {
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
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${scheme}://${window.location.host}/ws/chat?sid=${encodeURIComponent(sid)}`);
      wsRef.current = ws;
      setConnectionState('connecting');
      setConnectionDetail('');
      let stopHeartbeat: (() => void) | null = null;

      ws.onopen = () => {
        if (activeSessionIdRef.current !== sid || wsRef.current !== ws) return;
        setConnectionState('connected');
        stopHeartbeat = startWSHeartbeat(ws, sid);
        reconnectAttemptRef.current = 0;
      };
      ws.onmessage = (event) => {
        if (activeSessionIdRef.current !== sid || wsRef.current !== ws) return;
        try {
          handleEnvelope(JSON.parse(event.data));
        } catch {
          // Ignore malformed frames.
        }
      };
      ws.onerror = () => {
        if (activeSessionIdRef.current === sid && wsRef.current === ws) {
          setConnectionState('error');
        }
      };
      ws.onclose = () => {
        stopHeartbeat?.();
        if (activeSessionIdRef.current !== sid || wsRef.current !== ws) return;
        wsRef.current = null;
        setConnectionState('disconnected');
        const attempt = reconnectAttemptRef.current++;
        const delay = Math.min(15_000, 750 * (2 ** Math.min(attempt, 5)));
        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectTimerRef.current = null;
          if (activeSessionIdRef.current !== sid || !navigator.onLine) return;
          Promise.all([loadSessionMessages(sid), loadSessionRuns(sid)])
            .then(([messagesOk, runsOk]) => {
              if (messagesOk && runsOk && activeSessionIdRef.current === sid && !wsRef.current) {
                connectWS(sid, true);
              }
            })
            .catch(() => {
              if (activeSessionIdRef.current === sid && !wsRef.current) {
                connectWS(sid, true);
              }
            });
        }, delay);
      };
      return ws;
    },
    [closeWS, handleEnvelope, loadSessionMessages, loadSessionRuns],
  );

  // Hydrate ordinary chat session & connect WS whenever bound assistantId changes.
  useEffect(() => {
    if (!assistantId) {
      resetChatState();
      return;
    }
    const controller = new AbortController();
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
    setLoadingChat(true);
    setRunner('-');
    setNativeResumeCommand('');
    setNativeResumeId('');
    setTakeoverCopied(false);
    setActiveRun(null);

    void Promise.all([
      loadSessionMessages(assistantId, controller.signal),
      loadSessionRuns(assistantId, controller.signal),
    ])
      .then(([messagesOk, runsOk]) => {
        if (controller.signal.aborted || activeSessionIdRef.current !== assistantId) return;
        if (messagesOk && runsOk) {
          connectWS(assistantId);
        }
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        appendSystem(describeExecutionAssistantError(err, etRef.current));
      })
      .finally(() => {
        if (!controller.signal.aborted && activeSessionIdRef.current === assistantId) {
          setLoadingChat(false);
        }
      });

    return () => {
      controller.abort();
      closeWS();
    };
  }, [appendSystem, assistantId, closeWS, connectWS, loadSessionMessages, loadSessionRuns, resetChatState]);

  // Recover WS cleanly on browser online/visibility events.
  useEffect(() => {
    const recover = () => {
      const sid = activeSessionIdRef.current;
      if (!sid || !navigator.onLine || document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        reconnectAttemptRef.current = Math.max(1, reconnectAttemptRef.current);
        Promise.all([loadSessionMessages(sid), loadSessionRuns(sid)])
          .then(([messagesOk, runsOk]) => {
            if (messagesOk && runsOk && activeSessionIdRef.current === sid && !wsRef.current) {
              connectWS(sid, true);
            }
          })
          .catch(() => undefined);
      }
    };
    window.addEventListener('online', recover);
    document.addEventListener('visibilitychange', recover);
    return () => {
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
    };
  }, [connectWS, loadSessionMessages, loadSessionRuns]);

  const scrollMessagesToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const container = messageScrollRef.current;
    if (!container) return;
    const target = messageEndRef.current;
    if (target) {
      target.scrollIntoView({ block: 'end', behavior });
    } else {
      container.scrollTo({ top: container.scrollHeight, behavior });
    }
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
  }, []);

  const updateMessageScrollState = useCallback(() => {
    const container = messageScrollRef.current;
    if (!container) {
      setShowScrollBottom(false);
      return;
    }
    const nearBottom = isNearBottom(container);
    stickToBottomRef.current = nearBottom;
    setShowScrollBottom(items.length > 0 && !nearBottom);
  }, [items.length]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const container = messageScrollRef.current;
      if (!container) return;
      if (stickToBottomRef.current) {
        scrollMessagesToBottom('auto');
        return;
      }
      setShowScrollBottom(items.length > 0 && !isNearBottom(container));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [assistantId, items, scrollMessagesToBottom]);

  // Actions
  const handleRefresh = useCallback(() => {
    setTaskHydrationNonce((n) => n + 1);
    setDispatchPolicyRefreshNonce((n) => n + 1);
    void loadWorkspaceData(undefined, false);
    const sid = activeSessionIdRef.current;
    if (sid) {
      void Promise.all([loadSessionMessages(sid), loadSessionRuns(sid)]).catch(() => undefined);
    }
  }, [loadSessionMessages, loadSessionRuns, loadWorkspaceData]);

  const handleLoadMoreRoutes = async () => {
    if (!nextRoutesBeforeId || loadingMoreRoutes) return;
    setLoadingMoreRoutes(true);
    setRoutesError('');
    try {
      const page = await listAssistantRoutes(nextRoutesBeforeId);
      setRoutes((prev) => mergeById(prev, page.routes));
      setNextRoutesBeforeId(page.nextBeforeId);
    } catch (err) {
      setRoutesError(describeExecutionAssistantError(err, et));
    } finally {
      setLoadingMoreRoutes(false);
    }
  };

  const handleRouteUpdated = useCallback(
    (updated: AssistantRoute, shouldRefreshTask: boolean) => {
      setRoutes((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      if (shouldRefreshTask) {
        void refreshTaskExecution(updated.projectId, updated.taskId);
      }
    },
    [refreshTaskExecution],
  );

  const handleBindSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (binding) return;
    setBindError(null);
    setAlreadyBoundNotice(null);

    const validationCode = validateCreateDefaultAssistantInput({
      agentId: selectedMachineId,
      runtime: selectedRuntime,
    });
    if (validationCode) {
      setBindError({
        code: validationCode,
        message: describeExecutionAssistantValidation(validationCode, et) || et.errors.BAD_ASSISTANT_BINDING,
      });
      return;
    }

    if (!runtimeAssessment.available) {
      setBindError({
        code: 'CHAT_RUNTIME_UNAVAILABLE',
        message: et.assistantRuntimeReasons[runtimeAssessment.reason],
      });
      return;
    }

    setBinding(true);
    try {
      const created = await createDefaultAssistant({
        agentId: selectedMachineId,
        runtime: selectedRuntime,
      });
      setBindError(null);
      setAlreadyBoundNotice(null);
      setAssistantLoad((prev) =>
        resolveAssistantLoadTransition(prev, {
          type: 'bound',
          assistant: created,
        }),
      );
    } catch (err) {
      const code = extractApiErrorCode(err) || 'UNKNOWN_ERROR';
      const message = describeExecutionAssistantError(err, et);
      if (code === 'ASSISTANT_ALREADY_BOUND') {
        setBindError({ code, message });
        try {
          const existing = await getDefaultAssistant();
          if (existing) {
            setAlreadyBoundNotice({ code, message });
            setBindError(null);
            setAssistantLoad((prev) =>
              resolveAssistantLoadTransition(prev, {
                type: 'bound',
                assistant: existing,
              }),
            );
            return;
          }
        } catch {
          // Keep bindError visible in setup view if refresh fails.
        }
      } else {
        setBindError({ code, message });
      }
    } finally {
      setBinding(false);
    }
  };

  const handleCopySessionId = () => {
    if (!assistant?.id) return;
    copyText(assistant.id)
      .then((ok) => {
        if (!ok) return;
        setCopiedSid(true);
        if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = window.setTimeout(() => setCopiedSid(false), 1500);
      })
      .catch(() => undefined);
  };

  const sendPrompt = async () => {
    const sid = activeSessionIdRef.current;
    const rawInput = inputVal;
    const text = rawInput.trim();
    if (!sid || !text || isGenerating) return;
    const ws = wsRef.current?.readyState === WebSocket.OPEN ? wsRef.current : connectWS(sid);
    await waitForOpen(ws);
    if (activeSessionIdRef.current !== sid) return;
    if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) {
      throw new Error(etRef.current.assistantChatDisconnected);
    }

    const promptId = newID('prm');
    // Strictly reuse the bound persistent Assistant sid; NEVER call POST /api/sessions.
    ws.send(
      JSON.stringify({
        type: 'prompt',
        sid,
        payload: {
          content: text,
          promptId,
          attachments: [],
        },
      }),
    );

    pendingPromptDraftRef.current = { sid, promptId, text: rawInput };
    setInputVal('');
    stickToBottomRef.current = true;
    setItems((current) => [
      ...current,
      { id: promptId, type: 'message', role: 'user', content: text, createdAt: Math.floor(Date.now() / 1000) },
    ]);
    assistantItemIdRef.current = null;
    assistantTextRef.current = '';
    setActiveRun({ id: '', promptId, status: 'running' });
  };

  const respondApproval = (requestId: string, decision: 'accept' | 'decline' | 'cancel') => {
    const sid = activeSessionIdRef.current;
    if (!wsRef.current || !sid) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'approval_response',
        sid,
        payload: { requestId, decision },
      }),
    );
    setItems((current) =>
      current.map((item) => {
        if (item.type !== 'approval' || item.approval.requestId !== requestId) return item;
        return { ...item, status: approvalStatusFromDecision(decision) };
      }),
    );
  };

  const stopRun = () => {
    const sid = activeSessionIdRef.current;
    if (!wsRef.current || !sid) return;
    setActiveRun((current) => (current ? { ...current, status: 'canceling' } : current));
    wsRef.current.send(JSON.stringify({ type: 'cancel', sid }));
  };

  const navigateSurface = (target: string) => {
    setMobileNavOpen(false);
    navigate(target);
  };

  const connectionStatusText = useMemo(() => {
    if (isGenerating) return activeRun?.status === 'canceling' ? t.stopping : et.assistantChatWaiting;
    if (connectionState === 'connecting') return et.assistantChatConnecting;
    if (connectionState === 'connected') return et.assistantChatConnected;
    if (connectionState === 'error') return connectionDetail || t.connectionError;
    return et.assistantChatDisconnected;
  }, [
    activeRun?.status,
    connectionDetail,
    connectionState,
    et.assistantChatConnected,
    et.assistantChatConnecting,
    et.assistantChatDisconnected,
    et.assistantChatWaiting,
    isGenerating,
    t.connectionError,
    t.stopping,
  ]);

  const chatPath = assistant ? chatSessionPath(assistant.id) : '/';
  const surfaceChatLabel = zh ? '单聊' : 'Chat';

  return (
    <div
      className="assistant-workspace phone-workspace h-screen w-full flex flex-col bg-background text-foreground overflow-hidden font-sans"
      data-testid="assistant-workspace"
    >
      <MobileViewport />

      {/* Top Navigation Rail */}
      <header className="assistant-topbar shrink-0 flex items-center justify-between gap-2 px-3 md:px-4 z-10">
        <div className="flex items-center gap-2 min-w-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="phone-only asst-icon-btn shrink-0 text-muted-foreground"
            onClick={() => setMobileNavOpen(true)}
            aria-label={zh ? '切换页面与设置' : 'Navigation and preferences'}
          >
            <Menu className="h-5 w-5" />
          </Button>
          <div className="flex items-center gap-2 min-w-0 font-medium">
            <BrandIcon size={22} className="shrink-0" />
            <span className="text-sm tracking-tight truncate">{et.assistantPageTitle}</span>
          </div>
        </div>

        {/* Desktop inline switcher + controls; becomes full-screen MobileSurface drawer on phone */}
        <MobileSurface
          open={mobileNavOpen}
          onClose={() => setMobileNavOpen(false)}
          title={et.assistantPageTitle}
          closeLabel={et.close}
          className="flex items-center gap-2 shrink-0"
          bodyClassName="flex flex-col gap-3 p-4"
        >
          <nav
            aria-label={zh ? '工作台切换' : 'Workbench surfaces'}
            className="asst-surface-switcher flex-col md:flex-row w-full md:w-auto"
          >
            <button
              type="button"
              className="asst-surface-btn w-full md:w-auto"
              data-active="true"
              aria-current="page"
              onClick={() => navigateSurface('/workspace')}
              data-testid="assistant-surface-assistant"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>{t.assistant}</span>
            </button>
            <button
              type="button"
              className="asst-surface-btn w-full md:w-auto"
              data-active="false"
              onClick={() => navigateSurface('/')}
              data-testid="assistant-surface-chat"
            >
              <MessageSquare className="h-3.5 w-3.5 shrink-0" />
              <span>{surfaceChatLabel}</span>
            </button>
            <button
              type="button"
              className="asst-surface-btn w-full md:w-auto"
              data-active="false"
              onClick={() => navigateSurface('/orchestrate')}
              data-testid="assistant-surface-orchestration"
            >
              <GitBranch className="h-3.5 w-3.5 shrink-0" />
              <span>{t.orchestration}</span>
            </button>
            <button
              type="button"
              className="asst-surface-btn w-full md:w-auto"
              data-active="false"
              onClick={() => navigateSurface('/work')}
              data-testid="assistant-surface-work"
            >
              <FolderKanban className="h-3.5 w-3.5 shrink-0" />
              <span>{t.work}</span>
            </button>
            <button
              type="button"
              className="asst-surface-btn w-full md:w-auto"
              data-active="false"
              onClick={() => navigateSurface('/inbox')}
              data-testid="assistant-surface-inbox"
            >
              <Inbox className="h-3.5 w-3.5 shrink-0" />
              <span>{actionInboxNavLabel(language)}</span>
            </button>
          </nav>

          <div className="flex items-center gap-1.5 w-full md:w-auto">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 text-xs text-muted-foreground flex-1 md:flex-none"
              onClick={() => setIsDarkMode(!isDarkMode)}
              aria-label={t.theme}
              title={isDarkMode ? t.light : t.dark}
              data-testid="assistant-theme-btn"
            >
              {isDarkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span className="md:hidden">{isDarkMode ? t.light : t.dark}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 text-xs text-muted-foreground flex-1 md:flex-none"
              onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
              aria-label={t.language}
              title={language === 'zh' ? 'English' : '中文'}
              data-testid="assistant-lang-btn"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>{language === 'zh' ? 'EN' : '中文'}</span>
            </Button>
          </div>
        </MobileSurface>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="asst-icon-btn h-8 w-8 shrink-0 text-muted-foreground"
          onClick={handleRefresh}
          disabled={refreshing || loadingInitial}
          aria-label={et.refreshAssistantButton}
          title={et.refreshAssistantButton}
          data-testid="assistant-refresh-btn"
        >
          <RefreshCw className={cn('h-4 w-4', (refreshing || loadingInitial) && 'animate-spin')} />
        </Button>
      </header>

      {/* Compact/Mobile Chat <-> Routes Segmented Toggle (< 1024px) */}
      <div className="assistant-mobile-tabs" role="tablist" aria-label={et.assistantPageTitle}>
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'chat'}
          className="asst-tab-btn flex-1"
          data-active={mobileView === 'chat' ? 'true' : 'false'}
          onClick={() => setMobileView('chat')}
          data-testid="assistant-mobile-tab-chat"
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{et.assistantChatHeading}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'routes'}
          className="asst-tab-btn flex-1"
          data-active={mobileView === 'routes' ? 'true' : 'false'}
          onClick={() => setMobileView('routes')}
          data-testid="assistant-mobile-tab-routes"
        >
          <Route className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{et.routesHeading}</span>
          {pendingRouteCount > 0 && (
            <span className="asst-badge asst-badge-pending asst-tabular">{pendingRouteCount}</span>
          )}
        </button>
      </div>

      {/* Main Split Columns */}
      <div className="assistant-body-columns" data-mobile-view={mobileView}>
        {/* Left / Primary Pane: Global Project Dispatch Policy + Load Error OR Unbound Setup OR Bound Identity + Real Chat */}
        <main className="assistant-main-pane">
          <AssistantDispatchPolicyControl
            userId={user.id}
            language={language}
            refreshNonce={dispatchPolicyRefreshNonce}
          />

          {assistantLoadError && assistantLoadState !== 'unknown' && (
            <div className="shrink-0 px-4 pt-3">
              <div
                role="alert"
                className="asst-alert-error rounded-lg p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                data-testid="assistant-refresh-error-banner"
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span className="leading-relaxed break-words">{assistantLoadError}</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-7 text-xs shrink-0"
                  disabled={refreshing}
                  onClick={handleRefresh}
                  data-testid="assistant-refresh-retry-btn"
                >
                  <RefreshCw className={cn('h-3 w-3 mr-1.5', refreshing && 'animate-spin')} />
                  {refreshing ? et.assistantRetryingLoad : et.assistantRetryLoadButton}
                </Button>
              </div>
            </div>
          )}

          {loadingInitial ? (
            <div className="flex-1 flex items-center justify-center gap-2 text-sm text-muted-foreground p-6">
              <RefreshCw className="h-4 w-4 animate-spin" />
              <span>{et.loading}</span>
            </div>
          ) : assistantLoadState === 'unknown' ? (
            /* Unconfirmed Initial Load Failure: retry-only state (never show unbound setup until explicit null) */
            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-6 md:px-8 md:py-10 elegant-scrollbar">
              <div className="max-w-xl mx-auto space-y-5">
                <section
                  role="alert"
                  className="asst-card p-5 md:p-6 space-y-5"
                  data-testid="assistant-load-error-state"
                >
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      <AlertCircle className="h-4 w-4 text-destructive shrink-0" />
                      <span>{et.assistantPageTitle}</span>
                    </div>
                    <h1 className="text-lg font-semibold tracking-tight text-foreground">
                      {et.assistantLoadFailedTitle}
                    </h1>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      {et.assistantLoadFailedDescription}
                    </p>
                  </div>

                  {assistantLoadError && (
                    <div
                      className="asst-alert-error rounded-md p-3 text-xs flex items-start gap-2 min-w-0"
                      data-testid="assistant-load-error-detail"
                    >
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span className="leading-relaxed break-words min-w-0">
                        {assistantLoadError}
                      </span>
                    </div>
                  )}

                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      disabled={refreshing}
                      onClick={handleRefresh}
                      className="h-9 px-4 gap-2 text-sm"
                      data-testid="assistant-load-retry-btn"
                    >
                      <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
                      <span>
                        {refreshing ? et.assistantRetryingLoad : et.assistantRetryLoadButton}
                      </span>
                    </Button>
                  </div>
                </section>
              </div>
            </div>
          ) : assistantLoadState === 'confirmed_unbound' || assistant === null ? (
            /* State A: Unbound Default Assistant */
            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-6 md:px-8 md:py-10 elegant-scrollbar">
              <div className="max-w-xl mx-auto space-y-5">
                <section
                  className="asst-card p-5 md:p-6 space-y-5"
                  data-testid="assistant-setup-card"
                >
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      <Sparkles className="h-4 w-4 text-foreground" />
                      <span>{et.assistantPageTitle}</span>
                    </div>
                    <h1 className="text-lg font-semibold tracking-tight text-foreground">
                      {et.assistantUnboundTitle}
                    </h1>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      {et.assistantUnboundDescription}
                    </p>
                  </div>

                  {unboundAfterDelete && (
                    <div
                      className="asst-alert-muted rounded-md px-3 py-2.5 text-xs leading-relaxed"
                      data-testid="assistant-deleted-notice"
                    >
                      {et.assistantDeletedHint}
                    </div>
                  )}

                  <form onSubmit={(e) => void handleBindSubmit(e)} className="space-y-4">
                    {/* Machine selector */}
                    <div className="space-y-1.5">
                      <label
                        htmlFor="assistant-machine-select"
                        className="block text-xs font-medium text-foreground"
                      >
                        {et.assistantMachineLabel}
                      </label>
                      {machines.length === 0 ? (
                        <div className="asst-alert-muted rounded-md px-3 py-2.5 text-xs">
                          {et.assistantNoMachinesHint}
                        </div>
                      ) : (
                        <select
                          id="assistant-machine-select"
                          value={selectedMachineId}
                          onChange={(e) => {
                            setSelectedMachineId(e.target.value);
                            setBindError(null);
                          }}
                          disabled={binding}
                          className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                          data-testid="assistant-machine-select"
                        >
                          {machines.map((machine) => (
                            <option key={machine.id} value={machine.id}>
                              {machine.name} ({machine.online ? et.machineOnline : et.machineOffline})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {/* Runtime selector */}
                    <div className="space-y-1.5">
                      <label
                        htmlFor="assistant-runtime-select"
                        className="block text-xs font-medium text-foreground"
                      >
                        {et.assistantRuntimeLabel}
                      </label>
                      <select
                        id="assistant-runtime-select"
                        value={selectedRuntime}
                        onChange={(e) => {
                          setSelectedRuntime(e.target.value as AssistantRuntime);
                          setBindError(null);
                        }}
                        disabled={binding}
                        className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                        data-testid="assistant-runtime-select"
                      >
                        {ASSISTANT_SUPPORTED_RUNTIMES.map((runtimeOption) => (
                          <option key={runtimeOption || 'default'} value={runtimeOption}>
                            {runtimeOption === ''
                              ? et.assistantRuntimeDefaultOption
                              : runtimeOption === 'antigravity'
                                ? et.assistantRuntimeAntigravityOption
                                : et.assistantRuntimeOpenCodeOption}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Honest runtime capability status */}
                    <div
                      className={cn(
                        'rounded-md px-3 py-2.5 text-xs space-y-1.5 leading-relaxed',
                        runtimeAssessment.available ? 'asst-alert-muted' : 'asst-alert-amber',
                      )}
                      data-testid="assistant-runtime-status"
                      data-available={runtimeAssessment.available ? 'true' : 'false'}
                      data-reason={runtimeAssessment.reason}
                    >
                      <div className="flex items-center gap-2 font-medium text-foreground">
                        <span
                          className={cn(
                            'asst-dot',
                            runtimeAssessment.available ? 'asst-dot-online' : 'asst-dot-offline',
                          )}
                        />
                        <span>{et.assistantRuntimeReasons[runtimeAssessment.reason]}</span>
                      </div>
                      {selectedRuntime === '' && selectedMachine && !selectedMachine.online && (
                        <p className="text-muted-foreground">
                          {et.assistantRuntimeDefaultOfflineHint}
                        </p>
                      )}
                    </div>

                    {/* Bind error banner */}
                    {bindError && (
                      <div
                        role="alert"
                        className="asst-alert-error rounded-md p-3 text-xs space-y-1.5"
                        data-testid="assistant-bind-error"
                        data-error-code={bindError.code}
                      >
                        <div className="flex items-center gap-1.5">
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          <code className="asst-badge asst-badge-error-code">{bindError.code}</code>
                        </div>
                        <p className="leading-relaxed break-words">{bindError.message}</p>
                      </div>
                    )}

                    <div className="pt-1 flex flex-wrap items-center gap-2">
                      <Button
                        type="submit"
                        disabled={binding || !selectedMachineId || !runtimeAssessment.available}
                        className="h-9 px-4 gap-2 text-sm"
                        data-testid="assistant-bind-submit-btn"
                      >
                        {binding ? (
                          <RefreshCw className="h-4 w-4 animate-spin" />
                        ) : (
                          <Sparkles className="h-4 w-4" />
                        )}
                        <span>{binding ? et.bindingAssistant : et.bindAssistantButton}</span>
                      </Button>
                    </div>
                  </form>
                </section>
              </div>
            </div>
          ) : (
            /* State B: Bound Default Assistant + Real Ordinary Chat Reuse */
            <div className="flex-1 min-h-0 flex flex-col">
              {/* If a concurrent bind returned 409 ASSISTANT_ALREADY_BOUND, preserve exact code notice */}
              {alreadyBoundNotice && (
                <div className="shrink-0 px-3 pt-2.5 md:px-4">
                  <div
                    role="alert"
                    className="asst-alert-amber rounded-md px-3 py-2 text-xs flex items-start justify-between gap-2"
                    data-testid="assistant-bind-error"
                    data-error-code={alreadyBoundNotice.code}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <code className="asst-badge asst-badge-error-code">
                          {alreadyBoundNotice.code}
                        </code>
                      </div>
                      <p className="leading-relaxed break-words">{alreadyBoundNotice.message}</p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0"
                      onClick={() => setAlreadyBoundNotice(null)}
                      aria-label={et.close}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}

              {/* Persistent Identity Strip */}
              <section
                className="assistant-identity-strip shrink-0 border-b border-border bg-card/60 px-3 py-2.5 md:px-4 space-y-2"
                data-testid="assistant-identity-card"
              >
                <div className="flex flex-wrap items-center gap-2 justify-between">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="asst-badge asst-badge-neutral">
                      <Sparkles className="h-3 w-3 shrink-0" />
                      <span>{et.assistantBoundBadge}</span>
                    </span>

                    <span
                      className={cn(
                        'asst-badge',
                        boundMachine
                          ? boundMachine.online
                            ? 'asst-badge-online'
                            : 'asst-badge-offline'
                          : 'asst-badge-neutral',
                      )}
                    >
                      <span
                        className={cn(
                          'asst-dot',
                          boundMachine
                            ? boundMachine.online
                              ? 'asst-dot-online'
                              : 'asst-dot-offline'
                            : 'asst-dot-unknown',
                        )}
                      />
                      <Server className="h-3 w-3 shrink-0" />
                      <span className="truncate max-w-[160px]">
                        {boundMachine?.name || assistant.agentId}
                      </span>
                      <span className="opacity-80">
                        ·{' '}
                        {boundMachine
                          ? boundMachine.online
                            ? et.machineOnline
                            : et.machineOffline
                          : et.machineUnavailable}
                      </span>
                    </span>

                    <span className="asst-badge asst-badge-version">
                      {et.assistantRuntimeBadgeLabel}:{' '}
                      {runtimeDisplayLabel(assistant.runtime, language)}
                    </span>

                    <span className="asst-badge asst-badge-neutral">
                      {connectionStatusText}
                    </span>
                  </div>

                  <a
                    href={chatPath}
                    onClick={(event) => {
                      if (
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey ||
                        event.button !== 0
                      ) {
                        return;
                      }
                      event.preventDefault();
                      navigate(chatPath);
                    }}
                    className="asst-touch-link inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-border bg-secondary text-secondary-foreground hover:bg-secondary/80 text-xs font-medium shrink-0 transition-colors"
                    data-testid="assistant-open-in-chat-btn"
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                    <span>{et.openInChatButton}</span>
                    <ExternalLink className="h-3 w-3 opacity-70 shrink-0" />
                  </a>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                  <div className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
                    <span className="shrink-0">{et.assistantSessionIdLabel}:</span>
                    <code
                      className="asst-code-pill truncate"
                      data-testid="assistant-session-id"
                      title={assistant.id}
                    >
                      {assistant.id}
                    </code>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
                      onClick={handleCopySessionId}
                      aria-label={copiedSid ? et.copied : et.copy}
                      title={copiedSid ? et.copied : et.copy}
                    >
                      {copiedSid ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </div>

                  <div className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
                    <span className="shrink-0">{et.assistantThreadIdLabel}:</span>
                    <code
                      className="asst-code-pill truncate"
                      data-testid="assistant-remote-thread-id"
                      title={assistant.remoteThreadId || et.assistantThreadPending}
                    >
                      {assistant.remoteThreadId || et.assistantThreadPending}
                    </code>
                  </div>

                  {runner !== '-' && (
                    <span className="text-[11px] asst-mono">
                      {t.runner}: {runner}
                    </span>
                  )}
                </div>

                <p className="assistant-identity-hint text-[11px] text-muted-foreground leading-relaxed">
                  {et.assistantImmutableBindingHint}
                </p>
              </section>

              {/* Optional ACP local takeover hint */}
              {(nativeResumeCommand || (runner === 'acp' && (nativeResumeId || assistant.id))) && (
                <div className="shrink-0 border-b border-border bg-background px-3 py-2 md:px-4">
                  <TakeoverHint
                    command={nativeResumeCommand}
                    nativeId={nativeResumeId}
                    available={Boolean(nativeResumeCommand)}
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

              {/* Real Ordinary Chat Panel reusing assistant.id */}
              <div
                className="flex-1 min-h-0 flex flex-col"
                data-testid="assistant-chat-panel"
              >
                <div className="relative flex-1 min-h-[120px]">
                  <div
                    ref={messageScrollRef}
                    onScroll={updateMessageScrollState}
                    className="h-full overflow-y-auto p-3 md:p-5 space-y-4 scroll-smooth elegant-scrollbar"
                  >
                    {loadingChat && items.length === 0 ? (
                      <div className="h-full flex items-center justify-center gap-2 text-xs text-muted-foreground">
                        <RefreshCw className="h-4 w-4 animate-spin" />
                        <span>{et.loading}</span>
                      </div>
                    ) : items.length === 0 ? (
                      <div
                        className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-3 py-6"
                        data-testid="assistant-chat-empty"
                      >
                        <div className="h-10 w-10 rounded-xl bg-muted border border-border flex items-center justify-center">
                          <Sparkles className="h-5 w-5 text-foreground" />
                        </div>
                        <h2 className="text-base font-medium text-foreground">
                          {et.assistantChatEmptyTitle}
                        </h2>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {et.assistantChatEmptyDescription}
                        </p>
                        <p className="text-[11px] text-muted-foreground/90 leading-relaxed">
                          {et.routesEmptyDescription}
                        </p>
                      </div>
                    ) : (
                      items.map((item) =>
                        item.type === 'message' ? (
                          <MessageItem key={item.id} msg={item} t={t} />
                        ) : item.type === 'tool' ? (
                          <ToolItem key={item.id} tool={item.tool} t={t} />
                        ) : (
                          <ApprovalCard key={item.id} item={item} t={t} onDecision={respondApproval} />
                        ),
                      )
                    )}
                    <div ref={messageEndRef} className="h-2" />
                  </div>

                  {showScrollBottom && (
                    <Button
                      variant="secondary"
                      size="icon"
                      type="button"
                      className="phone-jump-latest absolute bottom-3 left-1/2 z-20 h-9 w-9 -translate-x-1/2 rounded-full border border-border bg-card/95 text-muted-foreground shadow-lg backdrop-blur hover:text-foreground"
                      onClick={() => scrollMessagesToBottom()}
                      aria-label={t.jumpToLatestMessage}
                      title={t.jumpToBottom}
                    >
                      <ArrowDownToLine className="h-4 w-4" />
                    </Button>
                  )}
                </div>

                {/* Chat Composer */}
                <div className="assistant-chat-composer-wrap shrink-0 p-3 md:p-4 border-t border-border bg-background/95 space-y-2">
                  {boundMachine && !boundMachine.online && (
                    <div className="max-w-4xl mx-auto asst-alert-amber rounded-md px-3 py-1.5 text-xs leading-relaxed">
                      {et.assistantChatOfflineHint}
                    </div>
                  )}

                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      sendPrompt().catch((err) =>
                        appendSystem(describeExecutionAssistantError(err, et)),
                      );
                    }}
                    className="max-w-4xl mx-auto flex flex-col bg-card border border-border rounded-xl shadow-sm focus-within:ring-1 focus-within:ring-ring transition-all"
                  >
                    <textarea
                      className="assistant-chat-textarea w-full bg-transparent border-0 resize-none p-3 text-sm focus:outline-none focus:ring-0 min-h-[56px] max-h-[220px] elegant-scrollbar"
                      placeholder={et.assistantChatPlaceholder}
                      value={inputVal}
                      onChange={(event) => setInputVal(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          sendPrompt().catch((err) =>
                            appendSystem(describeExecutionAssistantError(err, et)),
                          );
                        }
                      }}
                      disabled={isGenerating}
                      data-testid="assistant-chat-input"
                    />
                    <div className="flex items-center justify-end gap-2 px-2 pb-2">
                      {isGenerating ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          className="h-8 px-3 rounded-lg gap-1.5 text-xs"
                          onClick={stopRun}
                          data-testid="assistant-chat-stop-btn"
                        >
                          <Square className="h-3.5 w-3.5 fill-current" />
                          <span>
                            {activeRun?.status === 'canceling' ? t.stopping : et.assistantChatStop}
                          </span>
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          type="submit"
                          className="h-8 px-3 rounded-lg gap-1.5 text-xs font-medium"
                          disabled={!inputVal.trim()}
                          data-testid="assistant-chat-send-btn"
                        >
                          <span>{et.assistantChatSend}</span>
                          <Send className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </form>
                </div>
              </div>
            </div>
          )}
        </main>

        {/* Right Docked Pane: Approved Structured Project Routes */}
        <AssistantRoutesPanel
          routes={routes}
          nextBeforeId={nextRoutesBeforeId}
          loading={loadingInitial || refreshing}
          loadingMore={loadingMoreRoutes}
          error={routesError}
          projectsById={projectsById}
          taskDetailsByKey={taskDetailsByKey}
          onLoadMore={() => void handleLoadMoreRoutes()}
          onRefresh={handleRefresh}
          onRouteUpdated={handleRouteUpdated}
          onNavigate={navigate}
          language={language}
          et={et}
        />
      </div>
    </div>
  );
}
