export const CHAT_DRAFT_NAMESPACE = 'codexBridge.chatDraft.v1:';

export type ChatDraftSnapshot = {
  text: string;
  persisted: boolean;
};

const drafts = new Map<string, ChatDraftSnapshot>();
const listeners = new Set<() => void>();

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

export function readChatDraftByKey(key: string): ChatDraftSnapshot {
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
  keys.forEach((key) => {
    writeChatDraftByKey(key, '');
  });
}

export function resetChatDraftMemoryForTest(): void {
  drafts.clear();
  listeners.clear();
}
