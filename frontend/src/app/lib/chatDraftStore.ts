export const CHAT_DRAFT_NAMESPACE = 'codexBridge.chatDraft.v1:';

export type ChatDraftSnapshot = {
  text: string;
  persisted: boolean;
};

const drafts = new Map<string, ChatDraftSnapshot>();
const listeners = new Set<() => void>();
let activeAccountGate: string | null | undefined = undefined;
const EMPTY_FENCED_DRAFT: ChatDraftSnapshot = Object.freeze({ text: '', persisted: true });

function normalizeAccountId(userId: string | null | undefined): string {
  return typeof userId === 'string' ? userId.trim() : '';
}

function notify() {
  listeners.forEach((listener) => listener());
}

export function subscribeChatDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function chatDraftTarget(
  sessionId: string | null | undefined,
  agentId?: string | null,
): string {
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (normalizedSessionId) {
    return `session:${normalizedSessionId}`;
  }
  const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
  return `new:${normalizedAgentId || 'none'}`;
}

export function chatDraftAccountPrefix(userId: string): string {
  return `${CHAT_DRAFT_NAMESPACE}${encodeURIComponent(userId)}:`;
}

export function chatDraftKey(userId: string, target: string): string {
  return `${chatDraftAccountPrefix(userId)}${target}`;
}

export function canPersistChatDraftAccount(userId: string): boolean {
  const normalized = normalizeAccountId(userId);
  if (!normalized) return false;
  if (activeAccountGate === undefined) return true;
  return activeAccountGate === normalized;
}

function isKeyAllowedByAccountGate(key: string): boolean {
  if (activeAccountGate === undefined) return true;
  if (activeAccountGate === null) return false;
  return key.startsWith(chatDraftAccountPrefix(activeAccountGate));
}

function removeDraftKey(key: string): boolean {
  let changed = drafts.has(key);
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      if (storage.getItem(key) !== null) changed = true;
      storage.removeItem(key);
    }
    drafts.delete(key);
  } catch {
    const existing = drafts.get(key);
    if (!existing || existing.text !== '' || existing.persisted !== false) {
      changed = true;
    }
    drafts.set(key, { text: '', persisted: false });
  }
  return changed;
}

export function readChatDraftByKey(key: string): ChatDraftSnapshot {
  if (!isKeyAllowedByAccountGate(key)) {
    return EMPTY_FENCED_DRAFT;
  }
  const cached = drafts.get(key);
  if (cached) return cached;
  let draft: ChatDraftSnapshot;
  try {
    const storage = globalThis.localStorage;
    draft = storage
      ? { text: storage.getItem(key) || '', persisted: true }
      : { text: '', persisted: false };
  } catch {
    draft = { text: '', persisted: false };
  }
  drafts.set(key, draft);
  return draft;
}

export function writeChatDraftByKey(key: string, text: string): ChatDraftSnapshot {
  if (!isKeyAllowedByAccountGate(key)) {
    return { text: '', persisted: false };
  }
  let persisted = true;
  try {
    const storage = globalThis.localStorage;
    if (!storage) {
      persisted = false;
    } else if (text) {
      storage.setItem(key, text);
    } else {
      storage.removeItem(key);
    }
  } catch {
    persisted = false;
  }
  // A fresh object records every edit even if the text repeats, keeping clearSubmitted safe.
  const next: ChatDraftSnapshot = { text, persisted };
  drafts.set(key, next);
  notify();
  return next;
}

export function readChatDraft(userId: string, target: string): ChatDraftSnapshot {
  return readChatDraftByKey(chatDraftKey(userId, target));
}

export function writeChatDraft(
  userId: string,
  target: string,
  text: string,
): ChatDraftSnapshot {
  return writeChatDraftByKey(chatDraftKey(userId, target), text);
}

export function hasForeignChatDrafts(activeUserId: string | null | undefined): boolean {
  const normalized = normalizeAccountId(activeUserId);
  const ownPrefix = normalized ? chatDraftAccountPrefix(normalized) : '';
  for (const [key, snapshot] of drafts.entries()) {
    if (!key.startsWith(CHAT_DRAFT_NAMESPACE)) continue;
    if (ownPrefix && key.startsWith(ownPrefix)) continue;
    if (snapshot.text !== '') return true;
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key || !key.startsWith(CHAT_DRAFT_NAMESPACE)) continue;
        if (ownPrefix && key.startsWith(ownPrefix)) continue;
        const cached = drafts.get(key);
        if (cached && !cached.persisted && cached.text === '') continue;
        return true;
      }
    }
  } catch {
    // Ignore storage enumeration errors when probing foreign drafts.
  }
  return false;
}

export function reconcileChatDraftsForAccount(activeUserId: string | null | undefined): void {
  const normalized = normalizeAccountId(activeUserId);
  const nextGate: string | null = normalized || null;
  const gateChanged = activeAccountGate !== nextGate;
  activeAccountGate = nextGate;
  const ownPrefix = normalized ? chatDraftAccountPrefix(normalized) : '';

  const keysToRemove = new Set<string>();
  for (const key of drafts.keys()) {
    if (!key.startsWith(CHAT_DRAFT_NAMESPACE)) continue;
    if (ownPrefix && key.startsWith(ownPrefix)) continue;
    keysToRemove.add(key);
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key || !key.startsWith(CHAT_DRAFT_NAMESPACE)) continue;
        if (ownPrefix && key.startsWith(ownPrefix)) continue;
        keysToRemove.add(key);
      }
    }
  } catch {
    // Memory-only drafts must still be cleared when browser storage is unavailable.
  }

  let changed = false;
  keysToRemove.forEach((key) => {
    if (removeDraftKey(key)) changed = true;
  });
  if (changed || gateChanged) {
    notify();
  }
}

export function clearAccountChatDrafts(userId: string): void {
  const prefix = chatDraftAccountPrefix(userId);
  const keys = new Set([...drafts.keys()].filter((key) => key.startsWith(prefix)));
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) keys.add(key);
      }
    }
  } catch {
    // Memory-only drafts must still be cleared when browser storage is unavailable.
  }
  let changed = false;
  keys.forEach((key) => {
    if (removeDraftKey(key)) changed = true;
  });
  if (changed) {
    notify();
  }
}

export function resetChatDraftMemoryForTest(): void {
  drafts.clear();
  listeners.clear();
  activeAccountGate = undefined;
}
