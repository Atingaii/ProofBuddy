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

export function clearPendingKnowledgeCandidateStorage(storage: Storage, userId?: string): void {
  const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
  bumpPendingKnowledgeCandidateStorageGeneration(storage, cleanUserId);
  try {
    if (cleanUserId) {
      storage.removeItem(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX + cleanUserId);
      return;
    }
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (key?.startsWith(PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX)) {
        storage.removeItem(key);
      }
    }
  } catch {
    // Gracefully ignore storage errors during cleanup.
  }
}
