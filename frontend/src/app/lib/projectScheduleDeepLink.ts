import type { ProjectSchedule, ProjectScheduleOccurrence } from './projectSchedules';

/** Bounded pagination cap for read-only schedule/task/occurrence deep-link auto-resolution. */
export const PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES = 10;

export type DeepLinkScanBudgetState = {
  budgetKey: string;
  pagesRequested: number;
  settled: boolean;
};

export function createDeepLinkScanBudget(budgetKey = ''): DeepLinkScanBudgetState {
  return {
    budgetKey,
    pagesRequested: 0,
    settled: false,
  };
}

export function syncDeepLinkScanBudget(
  current: DeepLinkScanBudgetState,
  budgetKey: string,
): DeepLinkScanBudgetState {
  if (current.budgetKey === budgetKey) {
    return current;
  }
  return createDeepLinkScanBudget(budgetKey);
}

export function remainingDeepLinkScanPages(
  budget: DeepLinkScanBudgetState,
  maxPages = PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES,
): number {
  return Math.max(0, maxPages - budget.pagesRequested);
}

export function canRequestNextDeepLinkPage(
  budget: DeepLinkScanBudgetState,
  maxPages = PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES,
): boolean {
  return Boolean(budget.budgetKey) && !budget.settled && budget.pagesRequested < maxPages;
}

export function consumeDeepLinkScanPage(
  budget: DeepLinkScanBudgetState,
  maxPages = PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES,
): DeepLinkScanBudgetState {
  const nextCount = budget.pagesRequested + 1;
  return {
    budgetKey: budget.budgetKey,
    pagesRequested: nextCount,
    settled: budget.settled || nextCount >= maxPages,
  };
}

export function settleDeepLinkScanBudget(
  budget: DeepLinkScanBudgetState,
): DeepLinkScanBudgetState {
  if (budget.settled) return budget;
  return {
    ...budget,
    settled: true,
  };
}

export type ScheduleDeepLinkTarget = {
  projectId: string;
  taskId: string;
  scheduleId: string;
  occurrenceId: string;
};

export type DeepLinkTaskResolutionState =
  | 'none'
  | 'loading'
  | 'found'
  | 'not_found'
  | 'not_loaded'
  | 'error';

export type ScheduleDeepLinkStatus =
  | 'idle'
  | 'resolving'
  | 'resolved'
  | 'unsupported'
  | 'incomplete'
  | 'task_not_found'
  | 'task_not_loaded'
  | 'task_error'
  | 'task_mismatch'
  | 'schedule_not_found'
  | 'schedule_not_loaded'
  | 'schedule_error'
  | 'occurrence_not_found'
  | 'occurrence_not_loaded'
  | 'occurrence_error';

export type ScheduleDeepLinkResolution = {
  active: boolean;
  status: ScheduleDeepLinkStatus;
  target: ScheduleDeepLinkTarget;
  matchedSchedule: ProjectSchedule | null;
  matchedOccurrence: ProjectScheduleOccurrence | null;
  shouldHighlightSchedule: boolean;
  shouldHighlightOccurrence: boolean;
};

export type ScheduleDeepLinkOccurrencesSnapshot = {
  items: readonly ProjectScheduleOccurrence[];
  nextBeforeId: string;
  loading: boolean;
  loadingMore: boolean;
  loaded: boolean;
  error: boolean;
};

export type ResolveScheduleDeepLinkInput = {
  projectId: string;
  taskId: string;
  scheduleId: string;
  occurrenceId: string;
  taskResolutionState: DeepLinkTaskResolutionState;
  schedules: readonly ProjectSchedule[];
  schedulesLoading: boolean;
  schedulesResolvingPages: boolean;
  schedulesHasMore: boolean;
  schedulesUnsupported: boolean;
  schedulesError: boolean;
  occurrencesByScheduleId: Record<string, ScheduleDeepLinkOccurrencesSnapshot | undefined>;
  occurrencesResolvingPages: boolean;
};

export function hasScheduleDeepLinkTarget(scheduleId?: string, occurrenceId?: string): boolean {
  return Boolean(scheduleId?.trim() || occurrenceId?.trim());
}

export function buildScheduleDeepLinkScopeKey(
  userId: string,
  projectId: string,
  taskId: string,
  scheduleId: string,
  occurrenceId: string,
): string {
  return [
    userId.trim(),
    projectId.trim(),
    taskId.trim(),
    scheduleId.trim(),
    occurrenceId.trim(),
  ].join('|');
}

export function resolveScheduleDeepLinkState(
  input: ResolveScheduleDeepLinkInput,
): ScheduleDeepLinkResolution {
  const projectId = input.projectId.trim();
  const taskId = input.taskId.trim();
  const scheduleId = input.scheduleId.trim();
  const occurrenceId = input.occurrenceId.trim();
  const target: ScheduleDeepLinkTarget = {
    projectId,
    taskId,
    scheduleId,
    occurrenceId,
  };

  const unresolved = (
    status: ScheduleDeepLinkStatus,
    active = true,
  ): ScheduleDeepLinkResolution => ({
    active,
    status,
    target,
    matchedSchedule: null,
    matchedOccurrence: null,
    shouldHighlightSchedule: false,
    shouldHighlightOccurrence: false,
  });

  // 1. No schedule/occurrence deep-link params present.
  if (!scheduleId && !occurrenceId) {
    return unresolved('idle', false);
  }

  // 2. Older Hub without Project Schedules support.
  if (input.schedulesUnsupported) {
    return unresolved('unsupported');
  }

  // 3. Occurrence without scheduleId is incomplete; never guess or hop.
  if (!scheduleId && occurrenceId) {
    return unresolved('incomplete');
  }

  // 4. When taskId is present, enforce task resolution before matching any schedule.
  if (taskId) {
    if (input.taskResolutionState === 'loading') {
      return unresolved('resolving');
    }
    if (input.taskResolutionState === 'not_found') {
      return unresolved('task_not_found');
    }
    if (input.taskResolutionState === 'not_loaded') {
      return unresolved('task_not_loaded');
    }
    if (input.taskResolutionState === 'error') {
      return unresolved('task_error');
    }
  }

  // 5. Locate the exact owned schedule within the active project.
  const exactSchedule =
    input.schedules.find(
      (schedule) => projectId !== '' && schedule.id === scheduleId && schedule.projectId === projectId,
    ) ?? null;

  if (!exactSchedule) {
    if (input.schedulesLoading || input.schedulesResolvingPages) {
      return unresolved('resolving');
    }
    if (input.schedulesError) {
      return unresolved('schedule_error');
    }
    if (input.schedulesHasMore) {
      return unresolved('schedule_not_loaded');
    }
    return unresolved('schedule_not_found');
  }

  // Never hop to a schedule owned by a different task when taskId is specified.
  if (taskId && exactSchedule.taskId !== taskId) {
    return unresolved('task_mismatch');
  }

  // 6. Exact owned schedule confirmed.
  if (!occurrenceId) {
    return {
      active: true,
      status: 'resolved',
      target,
      matchedSchedule: exactSchedule,
      matchedOccurrence: null,
      shouldHighlightSchedule: true,
      shouldHighlightOccurrence: false,
    };
  }

  const occState = input.occurrencesByScheduleId[exactSchedule.id];
  const exactOccurrence =
    occState?.items.find(
      (occ) => occ.id === occurrenceId && occ.scheduleId === exactSchedule.id,
    ) ?? null;

  if (exactOccurrence) {
    return {
      active: true,
      status: 'resolved',
      target,
      matchedSchedule: exactSchedule,
      matchedOccurrence: exactOccurrence,
      shouldHighlightSchedule: true,
      shouldHighlightOccurrence: true,
    };
  }

  if (
    !occState ||
    occState.loading ||
    occState.loadingMore ||
    input.occurrencesResolvingPages ||
    (!occState.loaded && !occState.error)
  ) {
    return {
      active: true,
      status: 'resolving',
      target,
      matchedSchedule: exactSchedule,
      matchedOccurrence: null,
      shouldHighlightSchedule: true,
      shouldHighlightOccurrence: false,
    };
  }

  if (occState.error) {
    return {
      active: true,
      status: 'occurrence_error',
      target,
      matchedSchedule: exactSchedule,
      matchedOccurrence: null,
      shouldHighlightSchedule: true,
      shouldHighlightOccurrence: false,
    };
  }

  if (occState.nextBeforeId) {
    return {
      active: true,
      status: 'occurrence_not_loaded',
      target,
      matchedSchedule: exactSchedule,
      matchedOccurrence: null,
      shouldHighlightSchedule: true,
      shouldHighlightOccurrence: false,
    };
  }

  return {
    active: true,
    status: 'occurrence_not_found',
    target,
    matchedSchedule: exactSchedule,
    matchedOccurrence: null,
    shouldHighlightSchedule: true,
    shouldHighlightOccurrence: false,
  };
}
