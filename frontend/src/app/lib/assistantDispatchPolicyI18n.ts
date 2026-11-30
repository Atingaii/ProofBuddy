import {
  ProjectWorkApiError,
  extractDispatchPolicyErrorCode,
  isDispatchPolicyUnsupportedError,
  type AssistantDispatchPolicyValidationCode,
} from './assistantDispatchPolicy';

export type AssistantDispatchPolicyErrorKey =
  | 'BAD_DISPATCH_POLICY'
  | 'BAD_PROJECT_DISPATCH_POLICY'
  | 'PROJECT_DISPATCH_POLICY_CHANGED'
  | 'INVALID_POLICY_RESPONSE'
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'STORE_ERROR'
  | 'UNAUTHORIZED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

const en = {
  // Header & common controls
  sectionTitle: 'Project Dispatch Policy',
  sectionSubtitle:
    'Account-wide safety switch for scheduled project task dispatch across all of your projects.',
  policyRevisionPrefix: 'policy rev',
  policyRevisionLabel: 'Policy revision',
  refresh: 'Refresh',
  refreshing: 'Refreshing...',
  dismiss: 'Dismiss',

  // Status badges
  statusActive: 'Dispatch active',
  statusPaused: 'Dispatch paused',
  statusLoading: 'Checking policy...',
  statusUnknown: 'Policy unconfirmed',
  statusUnavailable: 'Unavailable on this Hub',
  statusError: 'Refresh required',

  // Active & paused state copy with explicit scope communication
  activeHeadline: 'Scheduled project dispatch is active',
  activeDescription:
    'Enabled project schedules scan on cadence and accept new run-now requests. Pausing suspends scheduled due scans (missed ticks coalesce into at most one due occurrence after resume) and causes new schedule run-now requests to return PROJECT_DISPATCH_PAUSED, while exact retries of interrupted run-now requests, schedule editing, history, canceling pending occurrences, already accepted tasks, manual task runs, and ordinary Assistant chat remain usable.',
  pausedHeadline: 'Scheduled project dispatch is paused',
  pausedDescription:
    'Scheduled due scans are suspended and will coalesce into at most one due occurrence after resume, and new schedule run-now requests return PROJECT_DISPATCH_PAUSED. Exact retries of interrupted run-now requests, schedule editing, history, canceling pending occurrences, already accepted tasks, manual task runs, and ordinary Assistant chat remain usable.',

  // Structured scope breakdown
  scopeHeading: 'Dispatch scope',
  scopeSuspendedLabel: 'Paused by this switch',
  scopeSuspendedDetail:
    'Periodic due scans for enabled schedules (coalescing after resume) and new schedule run-now requests (returning PROJECT_DISPATCH_PAUSED).',
  scopeUnaffectedLabel: 'Always usable',
  scopeUnaffectedDetail:
    'Exact retries of interrupted run-now requests, schedule editing, occurrence history, canceling pending occurrences, already accepted tasks, manual task runs, and ordinary Assistant chat.',

  // Action buttons
  pauseButton: 'Pause project dispatch',
  pausingButton: 'Pausing...',
  resumeButton: 'Resume project dispatch',
  resumingButton: 'Resuming...',
  retrySameMutationButton: 'Retry same update',
  retryingMutationButton: 'Retrying...',

  // Guarded state copy: unknown/loading, unavailable, error, conflict, uncertain retry
  unknownTitle: 'Confirming project dispatch policy',
  unknownDescription:
    'Pause and resume controls stay disabled until ProofBuddy Hub confirms the current dispatch policy and policy revision.',
  unavailableTitle: 'Project dispatch policy is unavailable on this Hub',
  unavailableDescription:
    'This Hub version does not expose the project dispatch policy endpoint yet. Assistant chat, project tasks, and schedules remain usable; upgrade the Hub to pause or resume scheduled project dispatch globally.',
  loadErrorTitle: 'Unable to confirm project dispatch policy',
  loadErrorDescription:
    'Refresh the policy successfully before pausing or resuming so ProofBuddy can verify the latest policy revision.',
  staleRefreshRequiredNotice:
    'The last policy refresh failed, so the displayed state may be outdated. Refresh successfully before changing the policy.',
  conflictTitle: 'Dispatch policy changed elsewhere',
  conflictDescription:
    'Another tab or session updated the policy revision before your change completed. ProofBuddy refreshed the latest confirmed state below; review it before submitting a new update.',
  conflictRefetchFailedTitle: 'Dispatch policy changed and could not be refreshed',
  conflictRefetchFailedDescription:
    'Your previous policy revision is outdated and cannot be submitted again. Refresh the policy to confirm the latest server state.',
  uncertainTitle: 'Policy update outcome uncertain',
  uncertainDescription:
    'The request may have reached ProofBuddy Hub before the connection failed. Retry the exact captured update (same target state and expected policy revision) or refresh to inspect the server state.',
  pendingTargetPauseLabel: 'Pending target: Pause dispatch',
  pendingTargetResumeLabel: 'Pending target: Resume dispatch',
  expectedRevisionLabel: 'Expected policy rev',

  // Backend & transport error messages (never use "Agent" in user copy)
  errors: {
    BAD_DISPATCH_POLICY:
      'Invalid dispatch policy request. Provide a valid paused flag and positive policy revision.',
    BAD_PROJECT_DISPATCH_POLICY:
      'Invalid dispatch policy request. Provide a valid paused flag and positive policy revision.',
    PROJECT_DISPATCH_POLICY_CHANGED:
      'The dispatch policy was updated elsewhere. Review the latest refreshed policy revision before trying again.',
    INVALID_POLICY_RESPONSE:
      'ProofBuddy Hub returned an unexpected dispatch policy response. Refresh and verify your Hub version before changing the policy.',
    BAD_REQUEST: 'The dispatch policy request payload was rejected by the server.',
    NOT_FOUND: 'The requested dispatch policy resource was not found.',
    STORE_ERROR: 'ProofBuddy Hub could not read or save the dispatch policy right now. Please retry.',
    UNAUTHORIZED:
      'Your session is not authenticated. Sign in again to manage project dispatch policy.',
    NETWORK_ERROR: 'Unable to reach ProofBuddy Hub. Check your network connection and retry.',
    UNKNOWN_ERROR: 'An unexpected error occurred while processing the dispatch policy request.',
  } satisfies Record<AssistantDispatchPolicyErrorKey, string>,

  // Client-side validation messages
  validation: {
    DISPATCH_POLICY_PAUSED_INVALID: 'Dispatch paused state must be either true or false.',
    DISPATCH_POLICY_EXPECTED_REVISION_INVALID: 'Policy revision must be a positive integer.',
  } satisfies Record<AssistantDispatchPolicyValidationCode, string>,
};

export type AssistantDispatchPolicyText = typeof en;

const zh: AssistantDispatchPolicyText = {
  // Header & common controls
  sectionTitle: '项目派发策略',
  sectionSubtitle: '账号级全局安全开关，控制你名下所有项目的定时计划派发行为。',
  policyRevisionPrefix: '策略修订',
  policyRevisionLabel: '策略修订号',
  refresh: '刷新',
  refreshing: '刷新中...',
  dismiss: '关闭提示',

  // Status badges
  statusActive: '派发运行中',
  statusPaused: '派发已暂停',
  statusLoading: '正在检查策略...',
  statusUnknown: '策略未确认',
  statusUnavailable: '当前 Hub 不支持',
  statusError: '需要刷新',

  // Active & paused state copy with explicit scope communication
  activeHeadline: '项目定时派发运行中',
  activeDescription:
    '已启用的项目定时计划会按周期扫描并接受新的立即运行请求。暂停后会挂起定时到期扫描（恢复后错过的周期最多合并为一次到期批次），且新的定时计划立即运行请求会返回 PROJECT_DISPATCH_PAUSED；但中断后立即运行请求的原键精确重试、定时计划编辑、批次历史查看、取消待执行批次、已接受任务、手动任务运行与普通助手对话仍保持可用。',
  pausedHeadline: '项目定时派发已暂停',
  pausedDescription:
    '定时计划到期扫描已挂起，恢复后期间错过的周期最多合并为一次到期批次；新的定时计划立即运行请求会返回 PROJECT_DISPATCH_PAUSED。中断后立即运行请求的原键精确重试、定时计划编辑、批次历史查看、取消待执行批次、已接受任务、手动任务运行与普通助手对话均保持可用。',

  // Structured scope breakdown
  scopeHeading: '派发影响范围',
  scopeSuspendedLabel: '暂停期间受限',
  scopeSuspendedDetail:
    '所有已启用定时计划的周期到期扫描（恢复后自动合并），以及新的定时计划立即运行请求（返回 PROJECT_DISPATCH_PAUSED）。',
  scopeUnaffectedLabel: '始终保持可用',
  scopeUnaffectedDetail:
    '中断后立即运行请求的原键精确重试、定时计划编辑、批次历史查看、取消待执行批次、已接受任务、手动任务运行与普通助手对话。',

  // Action buttons
  pauseButton: '暂停项目派发',
  pausingButton: '正在暂停...',
  resumeButton: '恢复项目派发',
  resumingButton: '正在恢复...',
  retrySameMutationButton: '重试原策略变更',
  retryingMutationButton: '正在重试...',

  // Guarded state copy: unknown/loading, unavailable, error, conflict, uncertain retry
  unknownTitle: '正在确认项目派发策略',
  unknownDescription:
    '在 ProofBuddy Hub 确认当前派发策略与策略修订号之前，暂停与恢复按钮保持禁用。',
  unavailableTitle: '当前 Hub 暂不支持项目派发策略',
  unavailableDescription:
    '当前 Hub 版本尚未提供项目派发策略接口。助手对话、项目任务与定时计划仍可正常使用；请升级 Hub 后使用全局定时派发暂停与恢复功能。',
  loadErrorTitle: '无法确认项目派发策略',
  loadErrorDescription:
    '请先成功刷新策略以核对最新策略修订号，然后再执行暂停或恢复操作。',
  staleRefreshRequiredNotice:
    '最近一次策略刷新失败，当前显示状态可能已过期。请先成功刷新后再修改策略。',
  conflictTitle: '派发策略已在别处变更',
  conflictDescription:
    '在你的变更完成前，其他标签页或会话已更新了策略修订号。下方已刷新为服务端最新确认状态，请核对后再决定是否重新提交。',
  conflictRefetchFailedTitle: '派发策略已变更，且拉取最新状态失败',
  conflictRefetchFailedDescription:
    '先前的策略修订号已过期且不能再次提交。请点击刷新以确认服务端最新状态。',
  uncertainTitle: '策略更新结果尚未确认',
  uncertainDescription:
    '请求可能在连接中断前已到达 ProofBuddy Hub。可使用相同的目标状态与预期策略修订号重试，或刷新查看服务端最新状态。',
  pendingTargetPauseLabel: '待确认目标：暂停派发',
  pendingTargetResumeLabel: '待确认目标：恢复派发',
  expectedRevisionLabel: '预期策略修订',

  // Backend & transport error messages (never use "Agent" in user copy)
  errors: {
    BAD_DISPATCH_POLICY: '派发策略请求参数无效，请提供有效的暂停状态与正整数策略修订号。',
    BAD_PROJECT_DISPATCH_POLICY: '派发策略请求参数无效，请提供有效的暂停状态与正整数策略修订号。',
    PROJECT_DISPATCH_POLICY_CHANGED:
      '派发策略已在其他标签页或会话中更新，请查看刷新后的最新策略修订号后再试。',
    INVALID_POLICY_RESPONSE:
      'ProofBuddy Hub 返回了格式异常的派发策略响应。请刷新并确认 Hub 版本后再修改策略。',
    BAD_REQUEST: '派发策略请求格式无效，已被服务器拒绝。',
    NOT_FOUND: '未找到对应的派发策略资源。',
    STORE_ERROR: '服务端暂时无法读取或保存派发策略，请稍后重试。',
    UNAUTHORIZED: '当前登录状态已失效，请重新登录后再管理项目派发策略。',
    NETWORK_ERROR: '无法连接到 ProofBuddy Hub，请检查网络后重试。',
    UNKNOWN_ERROR: '处理派发策略请求时发生未知错误，请重试。',
  },

  // Client-side validation messages
  validation: {
    DISPATCH_POLICY_PAUSED_INVALID: '派发暂停状态必须为有效的布尔值。',
    DISPATCH_POLICY_EXPECTED_REVISION_INVALID: '策略修订号必须为正整数。',
  },
};

export const assistantDispatchPolicyText: Record<'en' | 'zh', AssistantDispatchPolicyText> = {
  en,
  zh,
};

export function describeDispatchPolicyValidation(
  code: string | null | undefined,
  copy: AssistantDispatchPolicyText,
): string | null {
  if (!code) return null;
  const validationMap = copy.validation as Record<string, string | undefined>;
  return validationMap[code] ?? code;
}

export function describeDispatchPolicyError(
  err: unknown,
  copy: AssistantDispatchPolicyText,
): string {
  if (isDispatchPolicyUnsupportedError(err)) {
    return copy.unavailableDescription;
  }

  const extractedCode = extractDispatchPolicyErrorCode(err);
  if (extractedCode) {
    if (extractedCode === 'INVALID_TOKEN' || extractedCode === 'UNAUTHORIZED') {
      return copy.errors.UNAUTHORIZED;
    }
    const errorsMap = copy.errors as Record<string, string | undefined>;
    if (errorsMap[extractedCode]) {
      return errorsMap[extractedCode]!;
    }
    const validationMap = copy.validation as Record<string, string | undefined>;
    if (validationMap[extractedCode]) {
      return validationMap[extractedCode]!;
    }
  }

  if (
    err &&
    typeof err === 'object' &&
    !(err instanceof Error) &&
    'raw' in err &&
    (err as { raw?: unknown }).raw !== undefined &&
    (err as { raw?: unknown }).raw !== err
  ) {
    return describeDispatchPolicyError((err as { raw: unknown }).raw, copy);
  }

  if (typeof err === 'string') {
    return err.trim() || copy.errors.UNKNOWN_ERROR;
  }

  if (err instanceof ProjectWorkApiError) {
    if (err.status === 401) return copy.errors.UNAUTHORIZED;
    if (err.status === 404) return copy.errors.NOT_FOUND;
    if (err.status === 409) return copy.errors.PROJECT_DISPATCH_POLICY_CHANGED;
    if (err.status === 0) return copy.errors.NETWORK_ERROR;
    if (err.status >= 500) return copy.errors.STORE_ERROR;
    return err.message.trim() || copy.errors.UNKNOWN_ERROR;
  }

  if (err && typeof err === 'object') {
    const candidate = err as { status?: unknown; message?: unknown; name?: unknown };
    if (typeof candidate.status === 'number' && Number.isFinite(candidate.status)) {
      if (candidate.status === 401) return copy.errors.UNAUTHORIZED;
      if (candidate.status === 404) return copy.errors.NOT_FOUND;
      if (candidate.status === 409) return copy.errors.PROJECT_DISPATCH_POLICY_CHANGED;
      if (candidate.status === 0) return copy.errors.NETWORK_ERROR;
      if (candidate.status >= 500) return copy.errors.STORE_ERROR;
    }
    if (
      candidate.name === 'TypeError' &&
      typeof candidate.message === 'string' &&
      /fetch|network/i.test(candidate.message)
    ) {
      return copy.errors.NETWORK_ERROR;
    }
    if (typeof candidate.message === 'string' && candidate.message.trim()) {
      return candidate.message.trim();
    }
  }

  return copy.errors.UNKNOWN_ERROR;
}
