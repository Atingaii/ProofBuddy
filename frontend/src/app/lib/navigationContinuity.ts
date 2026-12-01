export const NAV_CONTINUITY_NAMESPACE = 'codexBridge.navContinuity.v1:';
export const NAV_CONTINUITY_LEGACY_OWNER_KEY = 'codexBridge.navContinuity.v1:legacyOwner';
export const NAV_CONTINUITY_MAX_RECENT_IDS = 12;
export const NAV_CONTINUITY_MAX_SCROLL_SNAPSHOTS = 60;

const LEGACY_SELECTED_AGENT_KEY = 'codexBridge.selectedAgentId';
const LEGACY_ACTIVE_SESSION_BY_AGENT_KEY = 'codexBridge.activeSessionByAgent';
const LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY = 'codexBridge.activeOrchestrationRunId';
const LEGACY_ACTIVE_ORCHESTRATION_RUN_BY_AGENT_KEY = 'codexBridge.activeOrchestrationRunByAgent';

const LEGACY_CONTINUITY_KEYS = [
  LEGACY_SELECTED_AGENT_KEY,
  LEGACY_ACTIVE_SESSION_BY_AGENT_KEY,
  LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY,
  LEGACY_ACTIVE_ORCHESTRATION_RUN_BY_AGENT_KEY,
] as const;

export type ChatContinuityRecord = {
  version: 1;
  mode: 'session' | 'new';
  sessionId: string;
  agentId: string;
  sessionByAgent: Record<string, string>;
  recentSessionIds: string[];
  updatedAt: number;
};

export type OrchestrationContinuityRecord = {
  version: 1;
  mode: 'run' | 'new';
  runId: string;
  agentId: string;
  runByAgent: Record<string, string>;
  recentRunIds: string[];
  updatedAt: number;
};

export type TranscriptScrollSnapshot = {
  mode: 'bottom' | 'position';
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  anchorId?: string;
  anchorOffset?: number;
  updatedAt: number;
};

type MemoryStorageEntry = {
  value: string | null;
  persisted: boolean;
};

const memoryStorage = new Map<string, MemoryStorageEntry>();
let activeAccountGate: string | null | undefined = undefined;

function normalizeId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function canPersistNavigationContinuity(userId: string): boolean {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId) return false;
  if (activeAccountGate === undefined) return true;
  return activeAccountGate === normalizedUserId;
}

function getBrowserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readRawStorage(key: string): string | null {
  const cached = memoryStorage.get(key);
  if (cached && !cached.persisted) {
    return cached.value;
  }
  const storage = getBrowserStorage();
  if (storage) {
    try {
      const value = storage.getItem(key);
      if (value === null) {
        memoryStorage.delete(key);
      } else {
        memoryStorage.set(key, { value, persisted: true });
      }
      return value;
    } catch {
      return cached ? cached.value : null;
    }
  }
  return cached ? cached.value : null;
}

function writeRawStorage(key: string, value: string): boolean {
  let persisted = false;
  const storage = getBrowserStorage();
  if (storage) {
    try {
      storage.setItem(key, value);
      persisted = true;
    } catch {
      persisted = false;
    }
  }
  memoryStorage.set(key, { value, persisted });
  return persisted;
}

function removeRawStorage(key: string): boolean {
  const storage = getBrowserStorage();
  if (!storage) {
    memoryStorage.delete(key);
    return false;
  }
  try {
    storage.removeItem(key);
    memoryStorage.delete(key);
    return true;
  } catch {
    memoryStorage.set(key, { value: null, persisted: false });
    return false;
  }
}

function accountPrefix(userId: string): string {
  return `${NAV_CONTINUITY_NAMESPACE}${encodeURIComponent(userId)}:`;
}

function chatStorageKey(userId: string): string {
  return `${accountPrefix(userId)}chat`;
}

function orchestrationStorageKey(userId: string): string {
  return `${accountPrefix(userId)}orchestration`;
}

function scrollStorageKey(userId: string): string {
  return `${accountPrefix(userId)}scroll`;
}

function emptyChatContinuity(): ChatContinuityRecord {
  return {
    version: 1,
    mode: 'new',
    sessionId: '',
    agentId: '',
    sessionByAgent: {},
    recentSessionIds: [],
    updatedAt: 0,
  };
}

function emptyOrchestrationContinuity(): OrchestrationContinuityRecord {
  return {
    version: 1,
    mode: 'new',
    runId: '',
    agentId: '',
    runByAgent: {},
    recentRunIds: [],
    updatedAt: 0,
  };
}

function sanitizeStringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
    const key = normalizeId(rawKey);
    const val = normalizeId(rawVal);
    if (key && val) {
      result[key] = val;
    }
  }
  return result;
}

function parseJsonStringMap(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    return sanitizeStringMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

function dedupeIds(values: Iterable<unknown>, limit = NAV_CONTINUITY_MAX_RECENT_IDS): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const id = normalizeId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= limit) break;
  }
  return result;
}

function sanitizeTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function sanitizeScrollSnapshot(value: unknown): TranscriptScrollSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (raw.mode !== 'bottom' && raw.mode !== 'position') {
    return null;
  }
  if (
    typeof raw.scrollTop !== 'number' ||
    !Number.isFinite(raw.scrollTop) ||
    typeof raw.scrollHeight !== 'number' ||
    !Number.isFinite(raw.scrollHeight) ||
    typeof raw.clientHeight !== 'number' ||
    !Number.isFinite(raw.clientHeight)
  ) {
    return null;
  }
  const snapshot: TranscriptScrollSnapshot = {
    mode: raw.mode,
    scrollTop: Math.max(0, raw.scrollTop),
    scrollHeight: Math.max(0, raw.scrollHeight),
    clientHeight: Math.max(0, raw.clientHeight),
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
        ? raw.updatedAt
        : Date.now(),
  };
  const anchorId = normalizeId(raw.anchorId);
  if (anchorId) {
    snapshot.anchorId = anchorId;
  }
  if (typeof raw.anchorOffset === 'number' && Number.isFinite(raw.anchorOffset)) {
    snapshot.anchorOffset = raw.anchorOffset;
  }
  return snapshot;
}

function claimLegacyOwnership(userId: string): void {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) return;
  const previousOwner = normalizeId(readRawStorage(NAV_CONTINUITY_LEGACY_OWNER_KEY));
  if (previousOwner && previousOwner !== normalizedUserId) {
    for (const legacyKey of LEGACY_CONTINUITY_KEYS) {
      removeRawStorage(legacyKey);
    }
  }
  writeRawStorage(NAV_CONTINUITY_LEGACY_OWNER_KEY, normalizedUserId);
}

export function canReadLegacyContinuity(userId: string): boolean {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) return false;
  const legacyOwner = normalizeId(readRawStorage(NAV_CONTINUITY_LEGACY_OWNER_KEY));
  return legacyOwner === '' || legacyOwner === normalizedUserId;
}

export type ReconcileNavigationContinuityOptions = {
  hasForeignDrafts?: boolean;
  previousUserId?: string | null;
};

export function reconcileNavigationContinuityForAccount(
  activeUserId: string | null | undefined,
  options?: ReconcileNavigationContinuityOptions,
): void {
  const normalizedUserId = normalizeId(activeUserId);
  const normalizedPreviousUserId = normalizeId(options?.previousUserId);
  activeAccountGate = normalizedUserId || null;

  const ownPrefix = normalizedUserId ? accountPrefix(normalizedUserId) : '';
  const keysToRemove = new Set<string>();
  let foundForeignContinuity = false;

  if (normalizedPreviousUserId && normalizedPreviousUserId !== normalizedUserId) {
    keysToRemove.add(chatStorageKey(normalizedPreviousUserId));
    keysToRemove.add(orchestrationStorageKey(normalizedPreviousUserId));
    keysToRemove.add(scrollStorageKey(normalizedPreviousUserId));
  }

  for (const [key, entry] of memoryStorage.entries()) {
    if (!key.startsWith(NAV_CONTINUITY_NAMESPACE)) continue;
    if (!normalizedUserId) {
      keysToRemove.add(key);
      continue;
    }
    if (key === NAV_CONTINUITY_LEGACY_OWNER_KEY) continue;
    if (key.startsWith(ownPrefix)) continue;
    keysToRemove.add(key);
    if (entry.value !== null) {
      foundForeignContinuity = true;
    }
  }

  const storage = getBrowserStorage();
  if (storage) {
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key || !key.startsWith(NAV_CONTINUITY_NAMESPACE)) continue;
        if (!normalizedUserId) {
          keysToRemove.add(key);
          continue;
        }
        if (key === NAV_CONTINUITY_LEGACY_OWNER_KEY) continue;
        if (key.startsWith(ownPrefix)) continue;
        keysToRemove.add(key);
        const cached = memoryStorage.get(key);
        if (!(cached && !cached.persisted && cached.value === null)) {
          foundForeignContinuity = true;
        }
      }
    } catch {
      // Memory keys and known suffixes are still purged when storage enumeration fails.
    }
  }

  if (!normalizedUserId) {
    keysToRemove.add(NAV_CONTINUITY_LEGACY_OWNER_KEY);
    for (const legacyKey of LEGACY_CONTINUITY_KEYS) {
      keysToRemove.add(legacyKey);
    }
  } else {
    const legacyOwner = normalizeId(readRawStorage(NAV_CONTINUITY_LEGACY_OWNER_KEY));
    const hasForeignLegacyOwner = legacyOwner !== '' && legacyOwner !== normalizedUserId;
    const switchedFromDifferentAccount =
      normalizedPreviousUserId !== '' && normalizedPreviousUserId !== normalizedUserId;
    const isTaintedUnownedLegacy =
      legacyOwner === '' &&
      (foundForeignContinuity || Boolean(options?.hasForeignDrafts) || switchedFromDifferentAccount);
    if (hasForeignLegacyOwner || isTaintedUnownedLegacy) {
      keysToRemove.add(NAV_CONTINUITY_LEGACY_OWNER_KEY);
      for (const legacyKey of LEGACY_CONTINUITY_KEYS) {
        keysToRemove.add(legacyKey);
      }
    }
  }

  keysToRemove.forEach((key) => {
    removeRawStorage(key);
  });
}

export function clearAccountNavigationContinuity(userId: string): void {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId) return;
  const prefix = accountPrefix(normalizedUserId);
  const keys = new Set<string>([
    chatStorageKey(normalizedUserId),
    orchestrationStorageKey(normalizedUserId),
    scrollStorageKey(normalizedUserId),
  ]);
  for (const key of memoryStorage.keys()) {
    if (key.startsWith(prefix)) {
      keys.add(key);
    }
  }
  const storage = getBrowserStorage();
  if (storage) {
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key && key.startsWith(prefix)) {
          keys.add(key);
        }
      }
    } catch {
      // Scoped memory keys and known suffixes are still cleared when storage enumeration fails.
    }
  }
  keys.forEach((key) => {
    removeRawStorage(key);
  });

  const legacyOwner = normalizeId(readRawStorage(NAV_CONTINUITY_LEGACY_OWNER_KEY));
  if (!legacyOwner || legacyOwner === normalizedUserId) {
    for (const legacyKey of LEGACY_CONTINUITY_KEYS) {
      removeRawStorage(legacyKey);
    }
    removeRawStorage(NAV_CONTINUITY_LEGACY_OWNER_KEY);
  }
}

export function isOwnedByAccount(
  record: { userId?: string | null } | null | undefined,
  userId: string,
): boolean {
  const normalizedUserId = normalizeId(userId);
  if (!record || !normalizedUserId) return false;
  if (
    typeof record.userId === 'string' &&
    record.userId.trim() !== '' &&
    record.userId.trim() !== normalizedUserId
  ) {
    return false;
  }
  return true;
}

export function isDefinitiveInvalidationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: unknown }).status;
  return status === 403 || status === 404 || status === 410;
}

export function chatScrollTargetKey(sessionId: string): string {
  const normalized = normalizeId(sessionId);
  return normalized ? `chat:session:${encodeURIComponent(normalized)}` : '';
}

export function orchestrationScrollTargetKey(runId: string): string {
  const normalized = normalizeId(runId);
  return normalized ? `orch:run:${encodeURIComponent(normalized)}` : '';
}

function parseChatContinuity(raw: string | null): ChatContinuityRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const data = parsed as Record<string, unknown>;
    const sessionId = normalizeId(data.sessionId);
    const agentId = normalizeId(data.agentId);
    const sessionByAgent = sanitizeStringMap(data.sessionByAgent);
    const recentSessionIds = Array.isArray(data.recentSessionIds)
      ? dedupeIds(data.recentSessionIds, NAV_CONTINUITY_MAX_RECENT_IDS)
      : sessionId
        ? [sessionId]
        : [];
    const mode: 'session' | 'new' =
      data.mode === 'session' || data.mode === 'new'
        ? data.mode
        : sessionId
          ? 'session'
          : 'new';
    return {
      version: 1,
      mode,
      sessionId,
      agentId,
      sessionByAgent,
      recentSessionIds,
      updatedAt: sanitizeTimestamp(data.updatedAt),
    };
  } catch {
    return null;
  }
}

export function readChatContinuity(userId: string): ChatContinuityRecord {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId) return emptyChatContinuity();
  const scoped = parseChatContinuity(readRawStorage(chatStorageKey(normalizedUserId)));
  if (scoped) {
    return scoped;
  }
  if (!canReadLegacyContinuity(normalizedUserId)) {
    return emptyChatContinuity();
  }
  const legacyAgentId = normalizeId(readRawStorage(LEGACY_SELECTED_AGENT_KEY));
  const legacySessionByAgent = parseJsonStringMap(
    readRawStorage(LEGACY_ACTIVE_SESSION_BY_AGENT_KEY),
  );
  let agentId = legacyAgentId;
  let sessionId = '';
  let recentSessionIds: string[] = [];

  if (legacyAgentId) {
    sessionId = legacySessionByAgent[legacyAgentId] || '';
    if (sessionId) {
      recentSessionIds = [sessionId];
    }
  } else {
    const entries = Object.entries(legacySessionByAgent);
    if (entries.length > 0) {
      agentId = entries[0][0];
      sessionId = entries[0][1];
      recentSessionIds = dedupeIds(Object.values(legacySessionByAgent), NAV_CONTINUITY_MAX_RECENT_IDS);
    }
  }

  return {
    version: 1,
    mode: sessionId ? 'session' : 'new',
    sessionId,
    agentId,
    sessionByAgent: legacySessionByAgent,
    recentSessionIds,
    updatedAt: 0,
  };
}

export function readInitialChatAgentId(userId: string): string {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId) return '';
  const continuity = readChatContinuity(normalizedUserId);
  if (continuity.agentId) return continuity.agentId;
  if (canReadLegacyContinuity(normalizedUserId)) {
    return normalizeId(readRawStorage(LEGACY_SELECTED_AGENT_KEY));
  }
  return '';
}

export function rememberChatSession(
  userId: string,
  agentId: string,
  sessionId: string,
): ChatContinuityRecord {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) {
    return emptyChatContinuity();
  }
  const current = readChatContinuity(normalizedUserId);
  const normalizedSessionId = normalizeId(sessionId);
  const normalizedAgentId = normalizeId(agentId);
  if (!normalizedSessionId) {
    return current;
  }

  const effectiveAgentId = normalizedAgentId || current.agentId;
  const nextSessionByAgent = { ...current.sessionByAgent };
  if (effectiveAgentId) {
    nextSessionByAgent[effectiveAgentId] = normalizedSessionId;
  }
  const nextRecent = dedupeIds(
    [normalizedSessionId, ...current.recentSessionIds],
    NAV_CONTINUITY_MAX_RECENT_IDS,
  );
  const next: ChatContinuityRecord = {
    version: 1,
    mode: 'session',
    sessionId: normalizedSessionId,
    agentId: effectiveAgentId,
    sessionByAgent: nextSessionByAgent,
    recentSessionIds: nextRecent,
    updatedAt: Date.now(),
  };

  writeRawStorage(chatStorageKey(normalizedUserId), JSON.stringify(next));
  claimLegacyOwnership(normalizedUserId);
  writeRawStorage(LEGACY_ACTIVE_SESSION_BY_AGENT_KEY, JSON.stringify(nextSessionByAgent));
  if (effectiveAgentId) {
    writeRawStorage(LEGACY_SELECTED_AGENT_KEY, effectiveAgentId);
  }
  return next;
}

export function rememberChatAgentSelection(
  userId: string,
  agentId: string,
  options?: { clearActiveSession?: boolean },
): ChatContinuityRecord {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) {
    return emptyChatContinuity();
  }
  const current = readChatContinuity(normalizedUserId);
  const normalizedAgentId = normalizeId(agentId);
  const clearActive = Boolean(options?.clearActiveSession);

  const next: ChatContinuityRecord = {
    version: 1,
    mode: clearActive ? 'new' : current.mode,
    sessionId: clearActive ? '' : current.sessionId,
    agentId: normalizedAgentId,
    sessionByAgent: { ...current.sessionByAgent },
    recentSessionIds: [...current.recentSessionIds],
    updatedAt: Date.now(),
  };

  writeRawStorage(chatStorageKey(normalizedUserId), JSON.stringify(next));
  claimLegacyOwnership(normalizedUserId);
  if (normalizedAgentId) {
    writeRawStorage(LEGACY_SELECTED_AGENT_KEY, normalizedAgentId);
  } else {
    removeRawStorage(LEGACY_SELECTED_AGENT_KEY);
  }
  return next;
}

export function forgetChatSession(
  userId: string,
  sessionId: string,
  agentId?: string,
): ChatContinuityRecord {
  void agentId;
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) {
    return emptyChatContinuity();
  }
  const current = readChatContinuity(normalizedUserId);
  const normalizedSessionId = normalizeId(sessionId);
  if (!normalizedSessionId) {
    return current;
  }

  const nextRecent = current.recentSessionIds.filter((id) => id !== normalizedSessionId);
  const nextSessionByAgent: Record<string, string> = {};
  for (const [key, val] of Object.entries(current.sessionByAgent)) {
    if (val === normalizedSessionId) continue;
    nextSessionByAgent[key] = val;
  }

  let nextMode: 'session' | 'new' = current.mode;
  let nextSessionId = current.sessionId;
  let nextAgentId = current.agentId;
  if (current.sessionId === normalizedSessionId) {
    if (current.mode === 'session' && nextRecent.length > 0) {
      nextSessionId = nextRecent[0];
      nextMode = 'session';
      const promotedAgent = Object.entries(nextSessionByAgent).find(
        ([, val]) => val === nextSessionId,
      )?.[0];
      if (promotedAgent) {
        nextAgentId = promotedAgent;
      }
    } else {
      nextSessionId = '';
      nextMode = 'new';
    }
  }

  const next: ChatContinuityRecord = {
    version: 1,
    mode: nextMode,
    sessionId: nextSessionId,
    agentId: nextAgentId,
    sessionByAgent: nextSessionByAgent,
    recentSessionIds: nextRecent,
    updatedAt: Date.now(),
  };

  writeRawStorage(chatStorageKey(normalizedUserId), JSON.stringify(next));
  deleteTranscriptScroll(normalizedUserId, chatScrollTargetKey(normalizedSessionId));

  if (canReadLegacyContinuity(normalizedUserId)) {
    const legacyMap = parseJsonStringMap(readRawStorage(LEGACY_ACTIVE_SESSION_BY_AGENT_KEY));
    let changed = false;
    for (const [key, val] of Object.entries(legacyMap)) {
      if (val === normalizedSessionId) {
        delete legacyMap[key];
        changed = true;
      }
    }
    if (changed) {
      writeRawStorage(LEGACY_ACTIVE_SESSION_BY_AGENT_KEY, JSON.stringify(legacyMap));
    }
  }

  return next;
}

export function pickRecoveredChatSession<
  T extends { id: string; agentId: string; userId?: string },
>(
  userId: string,
  sessions: T[],
  agents: Array<{ id: string; userId?: string }>,
  preferredAgentId?: string,
): { session: T | null; agentId: string } {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId) {
    return { session: null, agentId: '' };
  }

  const ownedSessions = sessions.filter((session) => isOwnedByAccount(session, normalizedUserId));
  const ownedAgents = agents.filter((agent) => isOwnedByAccount(agent, normalizedUserId));
  const sessionById = new Map<string, T>();
  for (const session of ownedSessions) {
    if (session.id) {
      sessionById.set(session.id, session);
    }
  }
  const ownedAgentIds = new Set(ownedAgents.map((agent) => agent.id).filter(Boolean));
  const hasOwnedAgents = ownedAgentIds.size > 0;

  const continuity = readChatContinuity(normalizedUserId);
  if (continuity.mode === 'session') {
    const candidates = dedupeIds(
      [continuity.sessionId, ...continuity.recentSessionIds],
      NAV_CONTINUITY_MAX_RECENT_IDS + 1,
    );
    for (const candidateId of candidates) {
      const candidate = sessionById.get(candidateId);
      if (candidate && (!hasOwnedAgents || ownedAgentIds.has(candidate.agentId))) {
        return { session: candidate, agentId: candidate.agentId };
      }
    }
  }

  const normalizedPreferred = normalizeId(preferredAgentId);
  let resolvedAgentId = '';
  if (hasOwnedAgents) {
    if (normalizedPreferred && ownedAgentIds.has(normalizedPreferred)) {
      resolvedAgentId = normalizedPreferred;
    } else if (continuity.agentId && ownedAgentIds.has(continuity.agentId)) {
      resolvedAgentId = continuity.agentId;
    } else {
      resolvedAgentId = ownedAgents[0]?.id || '';
    }
  } else if (agents.length === 0) {
    resolvedAgentId = normalizedPreferred || continuity.agentId || '';
  }

  if (!resolvedAgentId) {
    return { session: null, agentId: '' };
  }

  const scopedSessions = ownedSessions.filter((session) => session.agentId === resolvedAgentId);
  const rememberedForAgent = continuity.sessionByAgent[resolvedAgentId];
  if (rememberedForAgent) {
    const matchedForAgent = scopedSessions.find((session) => session.id === rememberedForAgent);
    if (matchedForAgent) {
      return { session: matchedForAgent, agentId: resolvedAgentId };
    }
  }

  return {
    session: scopedSessions[0] ?? null,
    agentId: resolvedAgentId,
  };
}

function parseOrchestrationContinuity(raw: string | null): OrchestrationContinuityRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const data = parsed as Record<string, unknown>;
    const runId = normalizeId(data.runId);
    const agentId = normalizeId(data.agentId);
    const runByAgent = sanitizeStringMap(data.runByAgent);
    const recentRunIds = Array.isArray(data.recentRunIds)
      ? dedupeIds(data.recentRunIds, NAV_CONTINUITY_MAX_RECENT_IDS)
      : runId
        ? [runId]
        : [];
    const mode: 'run' | 'new' =
      data.mode === 'run' || data.mode === 'new' ? data.mode : runId ? 'run' : 'new';
    return {
      version: 1,
      mode,
      runId,
      agentId,
      runByAgent,
      recentRunIds,
      updatedAt: sanitizeTimestamp(data.updatedAt),
    };
  } catch {
    return null;
  }
}

export function readOrchestrationContinuity(userId: string): OrchestrationContinuityRecord {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId) return emptyOrchestrationContinuity();
  const scoped = parseOrchestrationContinuity(
    readRawStorage(orchestrationStorageKey(normalizedUserId)),
  );
  if (scoped) {
    return scoped;
  }
  if (!canReadLegacyContinuity(normalizedUserId)) {
    return emptyOrchestrationContinuity();
  }

  const legacyAgentId = normalizeId(readRawStorage(LEGACY_SELECTED_AGENT_KEY));
  const legacyRunId = normalizeId(readRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY));
  const legacyRunByAgent = parseJsonStringMap(
    readRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_BY_AGENT_KEY),
  );

  let agentId = legacyAgentId;
  let runId = legacyRunId;
  let recentRunIds: string[] = [];

  if (runId) {
    if (!agentId || legacyRunByAgent[agentId] !== runId) {
      const matchingAgent = Object.entries(legacyRunByAgent).find(([, val]) => val === runId)?.[0];
      if (matchingAgent) {
        agentId = matchingAgent;
      }
    }
    recentRunIds = dedupeIds(
      [runId, ...Object.values(legacyRunByAgent)],
      NAV_CONTINUITY_MAX_RECENT_IDS,
    );
  } else if (legacyAgentId && legacyRunByAgent[legacyAgentId]) {
    runId = legacyRunByAgent[legacyAgentId];
    recentRunIds = dedupeIds(
      [runId, ...Object.values(legacyRunByAgent)],
      NAV_CONTINUITY_MAX_RECENT_IDS,
    );
  } else if (!legacyAgentId) {
    const entries = Object.entries(legacyRunByAgent);
    if (entries.length > 0) {
      agentId = entries[0][0];
      runId = entries[0][1];
      recentRunIds = dedupeIds(Object.values(legacyRunByAgent), NAV_CONTINUITY_MAX_RECENT_IDS);
    }
  }

  return {
    version: 1,
    mode: runId ? 'run' : 'new',
    runId,
    agentId,
    runByAgent: legacyRunByAgent,
    recentRunIds,
    updatedAt: 0,
  };
}

export function readInitialOrchestrationAgentId(userId: string): string {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId) return '';
  const continuity = readOrchestrationContinuity(normalizedUserId);
  if (continuity.agentId) return continuity.agentId;
  if (canReadLegacyContinuity(normalizedUserId)) {
    return normalizeId(readRawStorage(LEGACY_SELECTED_AGENT_KEY));
  }
  return '';
}

export function readRememberedOrchestrationRunId(userId: string): string {
  const continuity = readOrchestrationContinuity(userId);
  return continuity.mode === 'run' ? continuity.runId : '';
}

export function listOrchestrationRecoveryCandidates(userId: string): string[] {
  const continuity = readOrchestrationContinuity(userId);
  if (continuity.mode !== 'run') return [];
  return dedupeIds(
    [continuity.runId, ...continuity.recentRunIds],
    NAV_CONTINUITY_MAX_RECENT_IDS + 1,
  );
}

export function rememberOrchestrationRun(
  userId: string,
  agentId: string,
  runId: string,
): OrchestrationContinuityRecord {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) {
    return emptyOrchestrationContinuity();
  }
  const current = readOrchestrationContinuity(normalizedUserId);
  const normalizedRunId = normalizeId(runId);
  const normalizedAgentId = normalizeId(agentId);
  if (!normalizedRunId) {
    return current;
  }

  const effectiveAgentId = normalizedAgentId || current.agentId;
  const nextRunByAgent = { ...current.runByAgent };
  if (effectiveAgentId) {
    nextRunByAgent[effectiveAgentId] = normalizedRunId;
  }
  const nextRecent = dedupeIds(
    [normalizedRunId, ...current.recentRunIds],
    NAV_CONTINUITY_MAX_RECENT_IDS,
  );
  const next: OrchestrationContinuityRecord = {
    version: 1,
    mode: 'run',
    runId: normalizedRunId,
    agentId: effectiveAgentId,
    runByAgent: nextRunByAgent,
    recentRunIds: nextRecent,
    updatedAt: Date.now(),
  };

  writeRawStorage(orchestrationStorageKey(normalizedUserId), JSON.stringify(next));
  claimLegacyOwnership(normalizedUserId);
  writeRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY, normalizedRunId);
  writeRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_BY_AGENT_KEY, JSON.stringify(nextRunByAgent));
  if (effectiveAgentId) {
    writeRawStorage(LEGACY_SELECTED_AGENT_KEY, effectiveAgentId);
  }
  return next;
}

export function rememberOrchestrationNewDraft(
  userId: string,
  agentId: string,
): OrchestrationContinuityRecord {
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) {
    return emptyOrchestrationContinuity();
  }
  const current = readOrchestrationContinuity(normalizedUserId);
  const normalizedAgentId = normalizeId(agentId);

  const next: OrchestrationContinuityRecord = {
    version: 1,
    mode: 'new',
    runId: '',
    agentId: normalizedAgentId,
    runByAgent: { ...current.runByAgent },
    recentRunIds: [...current.recentRunIds],
    updatedAt: Date.now(),
  };

  writeRawStorage(orchestrationStorageKey(normalizedUserId), JSON.stringify(next));
  claimLegacyOwnership(normalizedUserId);
  removeRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY);
  if (normalizedAgentId) {
    writeRawStorage(LEGACY_SELECTED_AGENT_KEY, normalizedAgentId);
  }
  return next;
}

export function forgetOrchestrationRun(
  userId: string,
  runId: string,
  agentId?: string,
): OrchestrationContinuityRecord {
  void agentId;
  const normalizedUserId = normalizeId(userId);
  if (!normalizedUserId || !canPersistNavigationContinuity(normalizedUserId)) {
    return emptyOrchestrationContinuity();
  }
  const current = readOrchestrationContinuity(normalizedUserId);
  const normalizedRunId = normalizeId(runId);
  if (!normalizedRunId) {
    return current;
  }

  const nextRecent = current.recentRunIds.filter((id) => id !== normalizedRunId);
  const nextRunByAgent: Record<string, string> = {};
  for (const [key, val] of Object.entries(current.runByAgent)) {
    if (val === normalizedRunId) continue;
    nextRunByAgent[key] = val;
  }

  let nextMode: 'run' | 'new' = current.mode;
  let nextRunId = current.runId;
  let nextAgentId = current.agentId;
  if (current.runId === normalizedRunId) {
    if (current.mode === 'run' && nextRecent.length > 0) {
      nextRunId = nextRecent[0];
      nextMode = 'run';
      const promotedAgent = Object.entries(nextRunByAgent).find(([, val]) => val === nextRunId)?.[0];
      if (promotedAgent) {
        nextAgentId = promotedAgent;
      }
    } else {
      nextRunId = '';
      nextMode = 'new';
    }
  }

  const next: OrchestrationContinuityRecord = {
    version: 1,
    mode: nextMode,
    runId: nextRunId,
    agentId: nextAgentId,
    runByAgent: nextRunByAgent,
    recentRunIds: nextRecent,
    updatedAt: Date.now(),
  };

  writeRawStorage(orchestrationStorageKey(normalizedUserId), JSON.stringify(next));
  deleteTranscriptScroll(normalizedUserId, orchestrationScrollTargetKey(normalizedRunId));

  if (canReadLegacyContinuity(normalizedUserId)) {
    const legacyMap = parseJsonStringMap(
      readRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_BY_AGENT_KEY),
    );
    let mapChanged = false;
    for (const [key, val] of Object.entries(legacyMap)) {
      if (val === normalizedRunId) {
        delete legacyMap[key];
        mapChanged = true;
      }
    }
    if (mapChanged) {
      writeRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_BY_AGENT_KEY, JSON.stringify(legacyMap));
    }

    const legacyActiveRun = normalizeId(readRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY));
    if (legacyActiveRun === normalizedRunId || current.runId === normalizedRunId) {
      if (nextMode === 'run' && nextRunId) {
        writeRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY, nextRunId);
      } else {
        removeRawStorage(LEGACY_ACTIVE_ORCHESTRATION_RUN_ID_KEY);
      }
    }
  }

  return next;
}

function readScrollMap(userId: string): Record<string, TranscriptScrollSnapshot> {
  const raw = readRawStorage(scrollStorageKey(userId));
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, TranscriptScrollSnapshot> = {};
    for (const [rawKey, rawVal] of Object.entries(parsed as Record<string, unknown>)) {
      const key = normalizeId(rawKey);
      const snapshot = sanitizeScrollSnapshot(rawVal);
      if (key && snapshot) {
        result[key] = snapshot;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function readTranscriptScroll(
  userId: string,
  targetKey: string,
): TranscriptScrollSnapshot | null {
  const normalizedUserId = normalizeId(userId);
  const normalizedTargetKey = normalizeId(targetKey);
  if (!normalizedUserId || !normalizedTargetKey) return null;
  const map = readScrollMap(normalizedUserId);
  const found = map[normalizedTargetKey];
  return found ? { ...found } : null;
}

export function writeTranscriptScroll(
  userId: string,
  targetKey: string,
  snapshot: TranscriptScrollSnapshot,
): void {
  const normalizedUserId = normalizeId(userId);
  const normalizedTargetKey = normalizeId(targetKey);
  if (
    !normalizedUserId ||
    !normalizedTargetKey ||
    !canPersistNavigationContinuity(normalizedUserId)
  ) {
    return;
  }
  const sanitized = sanitizeScrollSnapshot(snapshot);
  if (!sanitized) return;

  const map = readScrollMap(normalizedUserId);
  // Delete and re-insert so equal-timestamp entries maintain strict recency order.
  delete map[normalizedTargetKey];
  map[normalizedTargetKey] = sanitized;

  const entries = Object.entries(map).map(([key, value], order) => ({ key, value, order }));
  if (entries.length > NAV_CONTINUITY_MAX_SCROLL_SNAPSHOTS) {
    entries.sort((a, b) => {
      if (b.value.updatedAt !== a.value.updatedAt) {
        return b.value.updatedAt - a.value.updatedAt;
      }
      return b.order - a.order;
    });
    const kept = entries.slice(0, NAV_CONTINUITY_MAX_SCROLL_SNAPSHOTS);
    kept.sort((a, b) => a.order - b.order);
    const bounded: Record<string, TranscriptScrollSnapshot> = {};
    for (const entry of kept) {
      bounded[entry.key] = entry.value;
    }
    writeRawStorage(scrollStorageKey(normalizedUserId), JSON.stringify(bounded));
    return;
  }

  writeRawStorage(scrollStorageKey(normalizedUserId), JSON.stringify(map));
}

export function deleteTranscriptScroll(userId: string, targetKey: string): void {
  const normalizedUserId = normalizeId(userId);
  const normalizedTargetKey = normalizeId(targetKey);
  if (
    !normalizedUserId ||
    !normalizedTargetKey ||
    !canPersistNavigationContinuity(normalizedUserId)
  ) {
    return;
  }

  const map = readScrollMap(normalizedUserId);
  if (!(normalizedTargetKey in map)) return;
  delete map[normalizedTargetKey];

  const key = scrollStorageKey(normalizedUserId);
  if (Object.keys(map).length === 0) {
    removeRawStorage(key);
  } else {
    writeRawStorage(key, JSON.stringify(map));
  }
}

export function resetNavigationContinuityMemoryForTest(): void {
  memoryStorage.clear();
  activeAccountGate = undefined;
}
