import type {
  KnowledgeCandidateBucket,
  KnowledgeCandidateDraft,
  ProjectKnowledgeCandidate,
  ProjectKnowledgeCandidateListPage,
  ProjectKnowledgeCandidateState,
} from './projectKnowledgeCandidates';

export type ProjectKnowledgeCandidateListState = {
  candidates: ProjectKnowledgeCandidate[];
  nextBeforeId: string;
};

export type ReconcileKnowledgeCandidatePage1Options = {
  preservePagination: boolean;
  preservedDeliveryIds?: ReadonlySet<string>;
};

export function isKnowledgeCandidateDraftDirty(
  draft:
    | Pick<KnowledgeCandidateDraft, 'title' | 'body' | 'templateTitle' | 'templateBody' | 'dirty'>
    | null
    | undefined,
): boolean {
  if (!draft) return false;
  return (
    draft.dirty === true ||
    draft.title !== draft.templateTitle ||
    draft.body !== draft.templateBody
  );
}

export function mergeKnowledgeCandidatesByDeliveryId(
  existing: ProjectKnowledgeCandidate[],
  incoming: ProjectKnowledgeCandidate[],
): ProjectKnowledgeCandidate[] {
  if (incoming.length === 0) return existing.slice();
  const result = existing.slice();
  const indexById = new Map<string, number>();
  for (let i = 0; i < result.length; i += 1) {
    indexById.set(result[i].deliveryId, i);
  }
  for (const item of incoming) {
    const idx = indexById.get(item.deliveryId);
    if (idx !== undefined) {
      result[idx] = item;
    } else {
      indexById.set(item.deliveryId, result.length);
      result.push(item);
    }
  }
  return result;
}

export function replaceKnowledgeCandidateByDeliveryId(
  existing: ProjectKnowledgeCandidate[],
  updated: ProjectKnowledgeCandidate,
): ProjectKnowledgeCandidate[] {
  const idx = existing.findIndex((item) => item.deliveryId === updated.deliveryId);
  if (idx >= 0) {
    const next = existing.slice();
    next[idx] = updated;
    return next;
  }
  return [updated, ...existing];
}

/**
 * Reconciles a freshly fetched page-1 response against existing loaded list state.
 * Preserves pagination seamlessly across exact 50-item boundaries when new items arrive,
 * and avoids skipping gaps when >= 50 new items arrive (retaining only explicitly
 * preserved delivery IDs such as open/dirty editors or pending uncertain retries).
 */
export function reconcileKnowledgeCandidatePage1(
  prev: ProjectKnowledgeCandidateListState,
  incoming: ProjectKnowledgeCandidateListPage,
  options: ReconcileKnowledgeCandidatePage1Options = { preservePagination: false },
): ProjectKnowledgeCandidateListState {
  if (!options.preservePagination || prev.candidates.length === 0) {
    return {
      candidates: incoming.candidates.slice(),
      nextBeforeId: incoming.nextBeforeId,
    };
  }

  if (incoming.candidates.length === 0) {
    if (incoming.nextBeforeId === '') {
      return { candidates: [], nextBeforeId: '' };
    }
    return prev;
  }

  const freshById = new Map<string, ProjectKnowledgeCandidate>();
  for (const item of incoming.candidates) {
    freshById.set(item.deliveryId, item);
  }

  const prevIds = new Set<string>();
  let hasOverlap = false;
  for (const item of prev.candidates) {
    prevIds.add(item.deliveryId);
    if (freshById.has(item.deliveryId)) {
      hasOverlap = true;
    }
  }

  if (hasOverlap) {
    const newlyAdded = incoming.candidates.filter((item) => !prevIds.has(item.deliveryId));
    const updatedPrev = prev.candidates.map((item) => freshById.get(item.deliveryId) ?? item);
    const merged = newlyAdded.length > 0 ? [...newlyAdded, ...updatedPrev] : updatedPrev;
    const nextBeforeId =
      merged.length > incoming.candidates.length ? prev.nextBeforeId : incoming.nextBeforeId;
    return {
      candidates: merged,
      nextBeforeId,
    };
  }

  const preserved =
    options.preservedDeliveryIds && options.preservedDeliveryIds.size > 0
      ? prev.candidates.filter(
          (item) =>
            options.preservedDeliveryIds!.has(item.deliveryId) && !freshById.has(item.deliveryId),
        )
      : [];

  return {
    candidates:
      preserved.length > 0 ? [...incoming.candidates, ...preserved] : incoming.candidates.slice(),
    nextBeforeId: incoming.nextBeforeId,
  };
}

export function reconcileKnowledgeCandidateLoadMore(
  prev: ProjectKnowledgeCandidateListState,
  page: ProjectKnowledgeCandidateListPage,
): ProjectKnowledgeCandidateListState {
  return {
    candidates: mergeKnowledgeCandidatesByDeliveryId(prev.candidates, page.candidates),
    nextBeforeId: page.nextBeforeId,
  };
}

export function applyAuthoritativeKnowledgeCandidate(
  existing: ProjectKnowledgeCandidate[],
  authoritative: ProjectKnowledgeCandidate,
): ProjectKnowledgeCandidate[] {
  return replaceKnowledgeCandidateByDeliveryId(existing, authoritative);
}

export function candidateScopeKey(userId: string, projectId: string): string {
  return JSON.stringify([userId.trim(), projectId.trim()]);
}

export function shouldPreserveDirtyStaleDraft(
  draft:
    | Pick<KnowledgeCandidateDraft, 'title' | 'body' | 'templateTitle' | 'templateBody' | 'dirty'>
    | null
    | undefined,
  bucket: KnowledgeCandidateBucket,
): boolean {
  return bucket === 'pending_stale' && isKnowledgeCandidateDraftDirty(draft);
}

export function pruneDraftOnCandidateTransition(
  drafts: Record<string, KnowledgeCandidateDraft>,
  deliveryId: string,
  nextCandidateState: ProjectKnowledgeCandidateState,
): Record<string, KnowledgeCandidateDraft> {
  if (!(deliveryId in drafts)) {
    return drafts;
  }
  if (nextCandidateState === 'pending' && isKnowledgeCandidateDraftDirty(drafts[deliveryId])) {
    return drafts;
  }
  const next = { ...drafts };
  delete next[deliveryId];
  return next;
}
