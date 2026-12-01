import { useCallback, useSyncExternalStore } from 'react';
import {
  chatDraftKey,
  readChatDraftByKey,
  subscribeChatDrafts,
  writeChatDraftByKey,
} from './chatDraftStore';

export {
  CHAT_DRAFT_NAMESPACE,
  canPersistChatDraftAccount,
  chatDraftAccountPrefix,
  chatDraftKey,
  chatDraftTarget,
  clearAccountChatDrafts,
  hasForeignChatDrafts,
  readChatDraft,
  reconcileChatDraftsForAccount,
  subscribeChatDrafts,
  writeChatDraft,
  type ChatDraftSnapshot,
} from './chatDraftStore';

export function useChatDraft(userId: string, target: string) {
  const key = chatDraftKey(userId, target);
  const snapshot = useCallback(() => readChatDraftByKey(key), [key]);
  const draft = useSyncExternalStore(subscribeChatDrafts, snapshot);
  const setText = useCallback((text: string) => {
    writeChatDraftByKey(key, text);
  }, [key]);
  // Tied to the exact render snapshot submitted by the caller so later edits or
  // target switches are never wiped by a late send completion.
  const clearSubmitted = useCallback(() => {
    if (readChatDraftByKey(key) !== draft) return false;
    writeChatDraftByKey(key, '');
    return true;
  }, [draft, key]);
  return {
    text: draft.text,
    setText,
    clearSubmitted,
    persistenceFailed: !draft.persisted,
  };
}
