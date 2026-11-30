export const PROJECT_KNOWLEDGE_CANDIDATE_PENDING_STORAGE_PREFIX =
  'codexBridge.projectKnowledgeCandidatePending.v1:';

export function clearPendingKnowledgeCandidateStorage(storage: Storage, userId?: string): void {
  const cleanUserId = userId?.trim();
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
