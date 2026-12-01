import { useCallback, useSyncExternalStore } from 'react';

export const ORCHESTRATION_DRAFT_NAMESPACE = 'codexBridge.orchestrationDraft.v1:';
const namespace = ORCHESTRATION_DRAFT_NAMESPACE;
type Draft = { text: string; persisted: boolean };
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();
let activeAccountGate: string | null | undefined = undefined;
const EMPTY_FENCED_DRAFT: Draft = Object.freeze({ text: '', persisted: true });
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function normalizeAccountId(userId: string | null | undefined): string {
  return typeof userId === 'string' ? userId.trim() : '';
}

function accountPrefix(userId: string) {
  return `${namespace}${encodeURIComponent(userId)}:`;
}

export function canPersistOrchestrationDraftAccount(userId: string): boolean {
  const normalized = normalizeAccountId(userId);
  if (!normalized) return false;
  if (activeAccountGate === undefined) return true;
  return activeAccountGate === normalized;
}

function isKeyAllowedByAccountGate(key: string): boolean {
  if (activeAccountGate === undefined) return true;
  if (activeAccountGate === null) return false;
  return key.startsWith(accountPrefix(activeAccountGate));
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

function readDraft(key: string): Draft {
  if (!isKeyAllowedByAccountGate(key)) return EMPTY_FENCED_DRAFT;
  const cached = drafts.get(key);
  if (cached) return cached;
  let draft: Draft;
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

function writeDraft(key: string, text: string) {
  if (!isKeyAllowedByAccountGate(key)) return;
  let persisted = true;
  try {
    const storage = globalThis.localStorage;
    if (!storage) persisted = false;
    else if (text) storage.setItem(key, text);
    else storage.removeItem(key);
  } catch {
    persisted = false;
  }
  // A new object records an edit, even if the user types the same text again.
  drafts.set(key, { text, persisted });
  notify();
}

export function hasForeignOrchestrationDrafts(activeUserId: string | null | undefined): boolean {
  const normalized = normalizeAccountId(activeUserId);
  const ownPrefix = normalized ? accountPrefix(normalized) : '';
  for (const [key, snapshot] of drafts.entries()) {
    if (!key.startsWith(namespace)) continue;
    if (ownPrefix && key.startsWith(ownPrefix)) continue;
    if (snapshot.text !== '') return true;
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key || !key.startsWith(namespace)) continue;
        if (ownPrefix && key.startsWith(ownPrefix)) continue;
        const cached = drafts.get(key);
        if (cached && !cached.persisted && cached.text === '') continue;
        return true;
      }
    }
  } catch { /* Ignore storage errors when probing foreign drafts. */ }
  return false;
}

export function reconcileOrchestrationDraftsForAccount(activeUserId: string | null | undefined) {
  const normalized = normalizeAccountId(activeUserId);
  const nextGate: string | null = normalized || null;
  const gateChanged = activeAccountGate !== nextGate;
  activeAccountGate = nextGate;
  const ownPrefix = normalized ? accountPrefix(normalized) : '';

  const keysToRemove = new Set<string>();
  for (const key of drafts.keys()) {
    if (!key.startsWith(namespace)) continue;
    if (ownPrefix && key.startsWith(ownPrefix)) continue;
    keysToRemove.add(key);
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key || !key.startsWith(namespace)) continue;
        if (ownPrefix && key.startsWith(ownPrefix)) continue;
        keysToRemove.add(key);
      }
    }
  } catch { /* Memory-only drafts must still be cleared when storage is unavailable. */ }

  let changed = false;
  keysToRemove.forEach((key) => {
    if (removeDraftKey(key)) changed = true;
  });
  if (changed || gateChanged) {
    notify();
  }
}

export function clearAccountOrchestrationDrafts(userId: string) {
  const prefix = accountPrefix(userId);
  const keys = new Set([...drafts.keys()].filter((key) => key.startsWith(prefix)));
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) keys.add(key);
      }
    }
  } catch { /* Memory-only drafts must still be cleared when storage is unavailable. */ }
  let changed = false;
  keys.forEach((key) => {
    if (removeDraftKey(key)) changed = true;
  });
  if (changed) notify();
}

export function resetOrchestrationDraftMemoryForTest() {
  drafts.clear();
  listeners.clear();
  activeAccountGate = undefined;
}

export function useOrchestrationDraft(userId: string, target: string) {
  const key = `${accountPrefix(userId)}${target}`;
  const snapshot = useCallback(() => readDraft(key), [key]);
  const draft = useSyncExternalStore(subscribe, snapshot);
  const setText = useCallback((text: string) => writeDraft(key, text), [key]);
  // This callback belongs to the exact render submitted by the caller. It stays
  // safe after switching targets, editing again, unmounting, or logging out.
  const clearSubmitted = useCallback(() => {
    if (readDraft(key) !== draft) return false;
    writeDraft(key, '');
    return true;
  }, [draft, key]);
  return { text: draft.text, setText, clearSubmitted, persistenceFailed: !draft.persisted };
}
