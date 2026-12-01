export const PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX =
  'codexBridge.projectKnowledgeCandidatePending.v1:';

type PendingKnowledgeCandidateStorageGenerationState = {
  global: number;
  byUser: Map<string, number>;
};

const pendingKnowledgeCandidateStorageGenerations = new WeakMap<
  Storage,
  PendingKnowledgeCandidateStorageGenerationState
>();

function bumpPendingKnowledgeCandidateStorageGeneration(
  storage: Storage,
  cleanUserId: string,
): void {
  if (!storage || typeof storage !== 'object') {
    return;
  }
  let state = pendingKnowledgeCandidateStorageGenerations.get(storage);
  if (!state) {
    state = { global: 0, byUser: new Map<string, number>() };
    pendingKnowledgeCandidateStorageGenerations.set(storage, state);
  }
  if (cleanUserId) {
    state.byUser.set(cleanUserId, (state.byUser.get(cleanUserId) ?? 0) + 1);
  } else {
    state.global += 1;
  }
}

export function getPendingKnowledgeCandidateStorageGeneration(
  storage: Storage,
  userId: string,
): number {
  if (!storage || typeof storage !== 'object') {
    return 0;
  }
  const state = pendingKnowledgeCandidateStorageGenerations.get(storage);
  if (!state) {
    return 0;
  }
  const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
  return state.global + (cleanUserId ? (state.byUser.get(cleanUserId) ?? 0) : 0);
}

export type ClearPendingKnowledgeCandidateStorageOptions = {
  exceptUserId?: string | null;
  previousUserId?: string | null;
  onForeignRemoved?: () => void;
};

export function clearPendingKnowledgeCandidateStorage(
  storage: Storage,
  userIdOrOptions?: string | ClearPendingKnowledgeCandidateStorageOptions,
): void {
  if (userIdOrOptions && typeof userIdOrOptions === 'object') {
    const cleanKeep =
      typeof userIdOrOptions.exceptUserId === 'string' ? userIdOrOptions.exceptUserId.trim() : '';
    if (!cleanKeep) {
      if (userIdOrOptions.onForeignRemoved) {
        try {
          const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
          if (keys.some((key) => Boolean(key?.startsWith(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX)))) {
            userIdOrOptions.onForeignRemoved();
          }
        } catch {
          // Ignore probe errors; global cleanup still runs below.
        }
      }
      clearPendingKnowledgeCandidateStorage(storage);
      return;
    }
    const cleanPrevious =
      typeof userIdOrOptions.previousUserId === 'string'
        ? userIdOrOptions.previousUserId.trim()
        : '';
    const bumpedUsers = new Set<string>();
    if (cleanPrevious && cleanPrevious !== cleanKeep) {
      bumpPendingKnowledgeCandidateStorageGeneration(storage, cleanPrevious);
      bumpedUsers.add(cleanPrevious);
    }
    const keepKey = PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX + cleanKeep;
    let foundForeign = false;
    let keys: Array<string | null> = [];
    try {
      keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    } catch {
      // Gracefully ignore storage enumeration errors during cleanup.
    }
    for (const key of keys) {
      if (key?.startsWith(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX) && key !== keepKey) {
        foundForeign = true;
        const foreignUserId = key
          .slice(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX.length)
          .trim();
        if (foreignUserId && foreignUserId !== cleanKeep && !bumpedUsers.has(foreignUserId)) {
          bumpPendingKnowledgeCandidateStorageGeneration(storage, foreignUserId);
          bumpedUsers.add(foreignUserId);
        }
        try {
          storage.removeItem(key);
        } catch {
          // Continue clearing remaining keys when one removal fails.
        }
      }
    }
    if (foundForeign) {
      userIdOrOptions.onForeignRemoved?.();
    }
    return;
  }

  const cleanUserId = typeof userIdOrOptions === 'string' ? userIdOrOptions.trim() : '';
  bumpPendingKnowledgeCandidateStorageGeneration(storage, cleanUserId);
  try {
    if (cleanUserId) {
      storage.removeItem(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX + cleanUserId);
      return;
    }
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (key?.startsWith(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX)) {
        try {
          storage.removeItem(key);
        } catch {
          // Continue clearing remaining keys when one removal fails.
        }
      }
    }
  } catch {
    // Gracefully ignore storage errors during cleanup.
  }
}
