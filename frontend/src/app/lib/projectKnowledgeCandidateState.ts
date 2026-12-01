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
  detachedDeliveryIds?: string[];
};

export type ReconcileKnowledgeCandidatePage1Options = {
  preservePagination: boolean;
  preservedDeliveryIds?: ReadonlySet<string>;
};

export function compareProjectKnowledgeCandidatesDesc(
  a: Pick<ProjectKnowledgeCandidate, 'acceptedAt' | 'deliveryId'>,
  b: Pick<ProjectKnowledgeCandidate, 'acceptedAt' | 'deliveryId'>,
): number {
  if (b.acceptedAt !== a.acceptedAt) {
    return b.acceptedAt - a.acceptedAt;
  }
  if (a.deliveryId < b.deliveryId) return 1;
  if (a.deliveryId > b.deliveryId) return -1;
  return 0;
}

function splitListState(state: ProjectKnowledgeCandidateListState): {
  contiguous: ProjectKnowledgeCandidate[];
  detached: ProjectKnowledgeCandidate[];
} {
  if (!state.detachedDeliveryIds || state.detachedDeliveryIds.length === 0) {
    return {
      contiguous: state.candidates.slice(),
      detached: [],
    };
  }
  const detachedSet = new Set(state.detachedDeliveryIds);
  const contiguous: ProjectKnowledgeCandidate[] = [];
  const detached: ProjectKnowledgeCandidate[] = [];
  for (const item of state.candidates) {
    if (detachedSet.has(item.deliveryId)) {
      detached.push(item);
    } else {
      contiguous.push(item);
    }
  }
  return { contiguous, detached };
}

function composeListState(
  contiguous: ProjectKnowledgeCandidate[],
  nextBeforeId: string,
  detached: ProjectKnowledgeCandidate[],
): ProjectKnowledgeCandidateListState {
  let nextContiguous = contiguous.slice();
  if (detached.length === 0) {
    return {
      candidates: nextContiguous,
      nextBeforeId,
    };
  }

  const contiguousIds = new Set(nextContiguous.map((item) => item.deliveryId));
  const seenDetached = new Set<string>();
  const uniqueDetached: ProjectKnowledgeCandidate[] = [];
  for (const item of detached) {
    if (contiguousIds.has(item.deliveryId) || seenDetached.has(item.deliveryId)) {
      continue;
    }
    seenDetached.add(item.deliveryId);
    uniqueDetached.push(item);
  }

  if (uniqueDetached.length === 0) {
    return {
      candidates: nextContiguous,
      nextBeforeId,
    };
  }

  uniqueDetached.sort(compareProjectKnowledgeCandidatesDesc);

  const trailingDetached: ProjectKnowledgeCandidate[] = [];
  if (nextContiguous.length === 0) {
    trailingDetached.push(...uniqueDetached);
  } else {
    const tail = nextContiguous[nextContiguous.length - 1];
    for (const item of uniqueDetached) {
      if (compareProjectKnowledgeCandidatesDesc(item, tail) < 0) {
        nextContiguous = replaceKnowledgeCandidateByDeliveryId(nextContiguous, item);
      } else {
        trailingDetached.push(item);
      }
    }
  }

  if (trailingDetached.length === 0) {
    return {
      candidates: nextContiguous,
      nextBeforeId,
    };
  }

  return {
    candidates: [...nextContiguous, ...trailingDetached],
    nextBeforeId,
    detachedDeliveryIds: trailingDetached.map((item) => item.deliveryId),
  };
}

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
  const insertAt = existing.findIndex(
    (item) => compareProjectKnowledgeCandidatesDesc(updated, item) < 0,
  );
  if (insertAt < 0) {
    return [...existing, updated];
  }
  const next = existing.slice();
  next.splice(insertAt, 0, updated);
  return next;
}

/**
 * Reconciles a freshly fetched page-1 response against existing loaded list state.
 * Preserves pagination seamlessly across exact 50-item boundaries when new items arrive,
 * and avoids skipping gaps when >= 50 new items arrive (retaining only explicitly
 * preserved delivery IDs such as open/dirty editors, pending uncertain retries, or
 * in-flight submissions as detached items that re-integrate cleanly on subsequent pages).
 */
export function reconcileKnowledgeCandidatePage1(
  prev: ProjectKnowledgeCandidateListState,
  incoming: ProjectKnowledgeCandidateListPage,
  options: ReconcileKnowledgeCandidatePage1Options = { preservePagination: false },
): ProjectKnowledgeCandidateListState {
  if (incoming.candidates.length === 0 && incoming.nextBeforeId !== '') {
    return prev;
  }

  const freshById = new Map<string, ProjectKnowledgeCandidate>();
  for (const item of incoming.candidates) {
    freshById.set(item.deliveryId, item);
  }

  if (!options.preservePagination || prev.candidates.length === 0) {
    if (
      prev.candidates.length > 0 &&
      options.preservedDeliveryIds &&
      options.preservedDeliveryIds.size > 0
    ) {
      const preserved = prev.candidates.filter(
        (item) =>
          options.preservedDeliveryIds!.has(item.deliveryId) && !freshById.has(item.deliveryId),
      );
      return composeListState(incoming.candidates.slice(), incoming.nextBeforeId, preserved);
    }
    return {
      candidates: incoming.candidates.slice(),
      nextBeforeId: incoming.nextBeforeId,
    };
  }

  if (incoming.candidates.length === 0) {
    return { candidates: [], nextBeforeId: '' };
  }

  const { contiguous: prevContiguous, detached: prevDetached } = splitListState(prev);
  const prevContiguousIds = new Set<string>();
  let hasOverlap = false;
  for (const item of prevContiguous) {
    prevContiguousIds.add(item.deliveryId);
    if (freshById.has(item.deliveryId)) {
      hasOverlap = true;
    }
  }

  if (hasOverlap) {
    const newlyAdded = incoming.candidates.filter(
      (item) => !prevContiguousIds.has(item.deliveryId),
    );
    const updatedContiguous = prevContiguous.map(
      (item) => freshById.get(item.deliveryId) ?? item,
    );
    const mergedContiguous =
      newlyAdded.length > 0 ? [...newlyAdded, ...updatedContiguous] : updatedContiguous;
    const nextBeforeId =
      mergedContiguous.length > incoming.candidates.length
        ? prev.nextBeforeId
        : incoming.nextBeforeId;
    return composeListState(mergedContiguous, nextBeforeId, prevDetached);
  }

  const preserved =
    options.preservedDeliveryIds && options.preservedDeliveryIds.size > 0
      ? prev.candidates.filter(
          (item) =>
            options.preservedDeliveryIds!.has(item.deliveryId) && !freshById.has(item.deliveryId),
        )
      : [];

  return composeListState(incoming.candidates.slice(), incoming.nextBeforeId, preserved);
}

export function reconcileKnowledgeCandidateLoadMore(
  prev: ProjectKnowledgeCandidateListState,
  page: ProjectKnowledgeCandidateListPage,
  requestedCursor?: string,
): ProjectKnowledgeCandidateListState {
  if (requestedCursor !== undefined) {
    const cleanCursor = requestedCursor.trim();
    if (!cleanCursor || prev.nextBeforeId !== cleanCursor) {
      return prev;
    }
  }
  if (page.candidates.length === 0 && page.nextBeforeId !== '') {
    return prev;
  }
  const { contiguous, detached } = splitListState(prev);
  const nextContiguous = mergeKnowledgeCandidatesByDeliveryId(contiguous, page.candidates);
  return composeListState(nextContiguous, page.nextBeforeId, detached);
}

export function reconcileKnowledgeCandidateWalkedPage(
  prev: ProjectKnowledgeCandidateListState,
  page: ProjectKnowledgeCandidateListPage,
  requestedCursor: string,
): ProjectKnowledgeCandidateListState {
  const cleanCursor = requestedCursor.trim();
  if (!cleanCursor) {
    return prev;
  }
  if (page.candidates.length === 0 && page.nextBeforeId !== '') {
    return prev;
  }
  if (prev.nextBeforeId !== '' && prev.nextBeforeId === cleanCursor) {
    return reconcileKnowledgeCandidateLoadMore(prev, page, cleanCursor);
  }

  const { contiguous, detached } = splitListState(prev);
  if (!contiguous.some((item) => item.deliveryId === cleanCursor)) {
    return prev;
  }

  const pageById = new Map<string, ProjectKnowledgeCandidate>();
  for (const item of page.candidates) {
    pageById.set(item.deliveryId, item);
  }

  if (prev.nextBeforeId === '') {
    const updatedContiguous = contiguous.map((item) => pageById.get(item.deliveryId) ?? item);
    const updatedDetached = detached.map((item) => pageById.get(item.deliveryId) ?? item);
    return composeListState(updatedContiguous, '', updatedDetached);
  }

  const tailIdxInPage = page.candidates.findIndex((item) => item.deliveryId === prev.nextBeforeId);
  if (tailIdxInPage >= 0) {
    const nextContiguous = mergeKnowledgeCandidatesByDeliveryId(contiguous, page.candidates);
    return composeListState(nextContiguous, page.nextBeforeId, detached);
  }

  const updatedContiguous = contiguous.map((item) => pageById.get(item.deliveryId) ?? item);
  const updatedDetached = detached.map((item) => pageById.get(item.deliveryId) ?? item);
  return composeListState(updatedContiguous, prev.nextBeforeId, updatedDetached);
}

export function applyAuthoritativeKnowledgeCandidate(
  existing: ProjectKnowledgeCandidate[],
  authoritative: ProjectKnowledgeCandidate,
): ProjectKnowledgeCandidate[] {
  return replaceKnowledgeCandidateByDeliveryId(existing, authoritative);
}

export function applyAuthoritativeKnowledgeCandidateToListState(
  prev: ProjectKnowledgeCandidateListState,
  authoritative: ProjectKnowledgeCandidate,
): ProjectKnowledgeCandidateListState {
  const { contiguous, detached } = splitListState(prev);

  const contiguousIdx = contiguous.findIndex(
    (item) => item.deliveryId === authoritative.deliveryId,
  );
  if (contiguousIdx >= 0) {
    const nextContiguous = contiguous.slice();
    nextContiguous[contiguousIdx] = authoritative;
    return composeListState(nextContiguous, prev.nextBeforeId, detached);
  }

  const detachedIdx = detached.findIndex((item) => item.deliveryId === authoritative.deliveryId);
  if (detachedIdx >= 0) {
    const nextDetached = detached.slice();
    nextDetached[detachedIdx] = authoritative;
    return composeListState(contiguous, prev.nextBeforeId, nextDetached);
  }

  if (
    prev.nextBeforeId !== '' &&
    contiguous.length > 0 &&
    compareProjectKnowledgeCandidatesDesc(authoritative, contiguous[contiguous.length - 1]) > 0
  ) {
    return composeListState(contiguous, prev.nextBeforeId, [...detached, authoritative]);
  }

  const nextContiguous = replaceKnowledgeCandidateByDeliveryId(contiguous, authoritative);
  return composeListState(nextContiguous, prev.nextBeforeId, detached);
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
