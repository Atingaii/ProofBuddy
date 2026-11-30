import type { TranscriptScrollSnapshot } from './navigationContinuity';

export const TRANSCRIPT_ANCHOR_ATTR = 'data-transcript-anchor-id';
export const NEAR_BOTTOM_THRESHOLD_PX = 120;

export type RestoredScrollComputation = {
  scrollTop: number;
  stickToBottom: boolean;
  showScrollBottom: boolean;
};

export type ApplyTranscriptScrollResult = {
  stickToBottom: boolean;
  showScrollBottom: boolean;
};

export function computeRestoredScrollTop(params: {
  snapshot: TranscriptScrollSnapshot;
  scrollHeight: number;
  clientHeight: number;
  currentScrollTop?: number;
  anchorDeltaFromContainerTop?: number | null;
}): RestoredScrollComputation {
  const safeScrollHeight = Number.isFinite(params.scrollHeight)
    ? Math.max(0, params.scrollHeight)
    : 0;
  const safeClientHeight = Number.isFinite(params.clientHeight)
    ? Math.max(0, params.clientHeight)
    : 0;
  const maxScrollTop = Math.max(0, safeScrollHeight - safeClientHeight);

  if (params.snapshot.mode === 'bottom') {
    return {
      scrollTop: maxScrollTop,
      stickToBottom: true,
      showScrollBottom: false,
    };
  }

  let rawTop: number;
  if (
    params.anchorDeltaFromContainerTop !== null &&
    params.anchorDeltaFromContainerTop !== undefined &&
    Number.isFinite(params.anchorDeltaFromContainerTop) &&
    typeof params.snapshot.anchorOffset === 'number' &&
    Number.isFinite(params.snapshot.anchorOffset)
  ) {
    const baseScrollTop =
      typeof params.currentScrollTop === 'number' && Number.isFinite(params.currentScrollTop)
        ? params.currentScrollTop
        : 0;
    rawTop = baseScrollTop + params.anchorDeltaFromContainerTop - params.snapshot.anchorOffset;
  } else {
    rawTop = Number.isFinite(params.snapshot.scrollTop) ? params.snapshot.scrollTop : 0;
  }

  const clamped = Math.max(0, Math.min(maxScrollTop, Math.round(rawTop)));
  const nearBottom = maxScrollTop - clamped <= NEAR_BOTTOM_THRESHOLD_PX;

  if (maxScrollTop <= 0) {
    return {
      scrollTop: 0,
      stickToBottom: true,
      showScrollBottom: false,
    };
  }

  return {
    scrollTop: clamped,
    stickToBottom: false,
    showScrollBottom: !nearBottom,
  };
}

export function captureTranscriptScrollSnapshot(
  container: HTMLElement,
  threshold = NEAR_BOTTOM_THRESHOLD_PX,
): TranscriptScrollSnapshot | null {
  if (!container) return null;
  const { scrollHeight, clientHeight, scrollTop } = container;
  if (
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(clientHeight) ||
    !Number.isFinite(scrollTop) ||
    clientHeight <= 0 ||
    scrollHeight <= 0
  ) {
    return null;
  }

  const safeThreshold = Number.isFinite(threshold) ? Math.max(0, threshold) : NEAR_BOTTOM_THRESHOLD_PX;
  const nearBottom = scrollHeight - scrollTop - clientHeight <= safeThreshold;
  const normalizedScrollTop = Math.max(0, Math.round(scrollTop));
  const updatedAt = Date.now();

  if (nearBottom) {
    return {
      mode: 'bottom',
      scrollTop: normalizedScrollTop,
      scrollHeight,
      clientHeight,
      updatedAt,
    };
  }

  let anchorId: string | undefined;
  let anchorOffset: number | undefined;
  const containerRect = container.getBoundingClientRect();
  const candidates = container.querySelectorAll(`[${TRANSCRIPT_ANCHOR_ATTR}]`);
  for (let index = 0; index < candidates.length; index += 1) {
    const element = candidates[index];
    const id = (element.getAttribute(TRANSCRIPT_ANCHOR_ATTR) || '').trim();
    if (!id) continue;
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.bottom > containerRect.top + 4) {
      anchorId = id;
      anchorOffset = Math.round(rect.top - containerRect.top);
      break;
    }
  }

  return {
    mode: 'position',
    scrollTop: normalizedScrollTop,
    scrollHeight,
    clientHeight,
    ...(anchorId !== undefined ? { anchorId, anchorOffset } : {}),
    updatedAt,
  };
}

function setScrollTopImmediately(container: HTMLElement, nextScrollTop: number): void {
  const prevBehavior = container.style.scrollBehavior;
  container.style.scrollBehavior = 'auto';
  try {
    container.scrollTop = nextScrollTop;
  } finally {
    container.style.scrollBehavior = prevBehavior;
  }
}

export function applyTranscriptScrollSnapshot(
  container: HTMLElement,
  snapshot: TranscriptScrollSnapshot | null,
  hasItems: boolean,
): ApplyTranscriptScrollResult {
  if (!snapshot || snapshot.mode === 'bottom') {
    setScrollTopImmediately(container, container.scrollHeight);
    return {
      stickToBottom: true,
      showScrollBottom: false,
    };
  }

  let anchorDelta: number | null = null;
  const targetAnchorId = typeof snapshot.anchorId === 'string' ? snapshot.anchorId.trim() : '';
  if (targetAnchorId) {
    const containerRect = container.getBoundingClientRect();
    const candidates = container.querySelectorAll(`[${TRANSCRIPT_ANCHOR_ATTR}]`);
    for (let index = 0; index < candidates.length; index += 1) {
      const element = candidates[index];
      const currentId = (element.getAttribute(TRANSCRIPT_ANCHOR_ATTR) || '').trim();
      if (currentId === targetAnchorId) {
        const rect = element.getBoundingClientRect();
        if (Number.isFinite(rect.top) && Number.isFinite(containerRect.top)) {
          anchorDelta = rect.top - containerRect.top;
        }
        break;
      }
    }
  }

  const computed = computeRestoredScrollTop({
    snapshot,
    scrollHeight: container.scrollHeight,
    clientHeight: container.clientHeight,
    currentScrollTop: container.scrollTop,
    anchorDeltaFromContainerTop: anchorDelta,
  });

  setScrollTopImmediately(container, computed.scrollTop);
  return {
    stickToBottom: computed.stickToBottom,
    showScrollBottom: hasItems && computed.showScrollBottom,
  };
}
