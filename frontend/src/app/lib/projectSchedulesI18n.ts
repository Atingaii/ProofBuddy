import {
  ProjectWorkApiError,
  isProjectSchedulesUnsupportedError,
  type ProjectScheduleOccurrenceState,
  type ProjectScheduleValidationCode,
  type ScheduleIntervalUnit,
} from './projectSchedules';

export type ProjectScheduleReasonKey =
  | 'CANCELED_BY_OWNER'
  | 'PROJECT_DISPATCH_PAUSED'
  | 'PROJECT_SCHEDULE_REVISION_CHANGED'
  | 'PROJECT_TASK_REVISION_CHANGED'
  | 'PROJECT_TASK_CHANGED'
  | 'PROJECT_SCHEDULE_UNBOUNDED_RUN'
  | 'PROJECT_ARCHIVED'
  | 'AGENT_OFFLINE'
  | 'RUN_ACTIVE'
  | 'PROJECT_DIRECTORY_UNAVAILABLE'
  | 'PROJECT_TASK_RUNTIME_UNAVAILABLE'
  | 'PROJECT_TASK_HISTORY_MISSING'
  | 'PROJECT_TASK_REQUEST_CONFLICT'
  | 'PROJECT_TASK_RECEIPT_UNCONFIRMED'
  | 'WORKSPACE_CONFLICT'
  | 'PROJECT_PARTICIPANT_CONFLICT'
  | 'ORCHESTRATION_CAPABILITY_UNAVAILABLE'
  | 'NOT_FOUND'
  | 'STORE_ERROR';

export type ProjectScheduleErrorKey =
  | 'BAD_PROJECT_SCHEDULE'
  | 'PROJECT_DISPATCH_PAUSED'
  | 'PROJECT_SCHEDULE_REVISION_CHANGED'
  | 'PROJECT_SCHEDULE_PAUSED'
  | 'PROJECT_SCHEDULE_OCCURRENCE_CLOSED'
  | 'PROJECT_SCHEDULE_REQUEST_CONFLICT'
  | 'PROJECT_SCHEDULE_UNBOUNDED_RUN'
  | 'REVISION_CONFLICT'
  | 'PROJECT_ARCHIVED'
  | 'NOT_FOUND'
  | 'BAD_CURSOR'
  | 'BAD_REQUEST'
  | 'STORE_ERROR'
  | 'UNAUTHORIZED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

const en = {
  // Section header & navigation
  tabLabel: 'Schedules',
  sectionTitle: 'Project Schedules',
  sectionSubtitle:
    'Authorize recurring bounded runs for existing project tasks, request immediate manual runs, and audit every occurrence.',
  refresh: 'Refresh',
  refreshing: 'Refreshing...',
  loading: 'Loading schedules...',
  loadMoreSchedules: 'Load more schedules',
  loadingMoreSchedules: 'Loading...',
  emptySchedulesTitle: 'No schedules yet',
  emptySchedulesDescription:
    'Create a paused schedule for any task in this project, review its interval and requirement version, and enable it explicitly when ready.',
  noTasksForScheduleHint: 'Create a task in this project before configuring a schedule.',

  // Older-Hub unsupported & archived read-only notices
  unsupportedTitle: 'Project scheduling is unavailable on this Hub',
  unsupportedDescription:
    'This Hub version does not expose the project scheduling endpoints yet. Requirements, tasks, executions, and deliveries remain usable; upgrade the Hub to manage schedules.',
  archivedReadOnlyTitle: 'Project is archived — schedules are read-only',
  archivedReadOnlyDescription:
    'Creating, editing, enabling, running now, and canceling occurrences are disabled. Existing schedules and occurrence history remain readable.',
  workspaceDispatchPausedTitle: 'Global project dispatch is paused',
  workspaceDispatchPausedDescription:
    'Scheduled due scans are suspended (and will coalesce into at most one due occurrence after resume) and new run-now requests return PROJECT_DISPATCH_PAUSED. Exact retries of interrupted run-now requests, schedule editing, occurrence history, canceling pending occurrences, already accepted tasks, manual task runs, and ordinary Assistant chat remain usable.',
  workspaceDispatchManageInAssistant: 'Manage in Assistant',
  workspaceDispatchPolicyRevPrefix: 'policy rev',

  // Status badges & metadata labels
  statusEnabled: 'Enabled',
  statusPaused: 'Paused',
  revisionLabel: 'Revision',
  authorizedVersionLabel: 'Authorized version',
  taskCurrentVersionLabel: 'Task current version',
  standaloneVersionLabel: 'Standalone (v0)',
  intervalLabel: 'Interval',
  maxTurnsLabel: 'Max turns',
  nextRunAtLabel: 'Next scheduled run',
  nextRunPaused: 'Paused — not scheduled',
  createdAtLabel: 'Created',
  taskLabel: 'Task',
  unknownTaskLabel: 'Task',
  promptLabel: 'Instruction',
  promptDefaultBadge: 'Uses task goal',
  driftBadge: 'Version drifted',
  driftBannerTitle: 'Task requirement version has moved ahead',
  driftBannerDescription:
    'This schedule still authorizes an earlier requirement version. Editing other fields preserves the authorized version unless you explicitly opt in to adopt the current version.',
  pausedAutoNote:
    'Pausing stops queuing new periodic ticks and rejects run-now requests until explicitly re-enabled. Any already active orchestration run continues uninterrupted and can be stopped on its run page.',

  // Interval units
  intervalUnits: {
    seconds: 'Seconds',
    minutes: 'Minutes',
    hours: 'Hours',
  } satisfies Record<ScheduleIntervalUnit, string>,

  // Create schedule form
  newScheduleButton: 'New schedule',
  createFormTitle: 'Create schedule',
  createTaskFieldLabel: 'Task',
  createTaskPlaceholder: 'Select a task',
  createVersionReadoutLabel: 'Requirement version to authorize',
  createPromptLabel: 'Instruction override (optional)',
  createPromptPlaceholder:
    'Leave blank to use the task’s saved goal on each scheduled run, or enter a custom recurring instruction...',
  createPromptHint: 'Leave blank to use the task’s saved goal. Maximum 32,768 UTF-8 bytes.',
  createIntervalLabel: 'Repeat interval',
  createIntervalUnitLabel: 'Unit',
  createIntervalHint:
    'Missed ticks during downtime coalesce into at most one due occurrence.',
  createMaxTurnsLabel: 'Max turns (1–12)',
  createMaxTurnsHint: 'Bounded turn budget per scheduled cycle (defaults to 2).',
  createEnableImmediatelyLabel: 'Enable schedule immediately',
  createEnableImmediatelyHint:
    'Off by default so you can inspect the schedule before periodic execution begins.',
  createSubmitButton: 'Create schedule',
  creatingSubmitButton: 'Creating...',
  cancelButton: 'Cancel',
  createReplayedNotice:
    'Recovered the previously created schedule using the same request key.',

  // Create uncertain retry banner
  createUncertainTitle: 'Schedule creation outcome uncertain — request key retained',
  createUncertainDescription:
    'The request may have reached the server before the connection failed. Retry the exact captured request below to recover the schedule idempotently without creating a duplicate, or edit any field to submit a fresh request.',
  createRetrySameRequestButton: 'Retry same request',
  createDiscardPendingButton: 'Dismiss',
  requestIdLabel: 'Request key',

  // Schedule detail, editor & actions
  selectSchedulePrompt:
    'Select a schedule to inspect its authorization, edit settings, or audit occurrence history.',
  editScheduleHeading: 'Schedule settings',
  saveChangesButton: 'Save changes',
  savingChangesButton: 'Saving...',
  resetDraftButton: 'Reset',
  enableScheduleButton: 'Enable',
  enablingScheduleButton: 'Enabling...',
  pauseScheduleButton: 'Pause',
  pausingScheduleButton: 'Pausing...',
  runNowButton: 'Run now',
  runningNowButton: 'Queuing...',
  runNowDisabledPausedHint: 'Enable this schedule before requesting an immediate run.',
  runNowReplayedNotice:
    'Recovered the previously queued manual occurrence using the same request key.',
  adoptVersionCheckboxLabel: 'Explicitly adopt current task requirement version',
  adoptVersionCheckboxHint:
    'Leave unchecked to keep the schedule’s existing authorized requirement version while updating other fields.',

  // Revision conflict recovery banner
  conflictTitle: 'Schedule changed on the server',
  conflictDescription:
    'Another edit or an automatic safety pause advanced this schedule’s revision while you were editing. Your local draft is preserved below; load the latest server schedule before re-applying changes.',
  conflictReloadButton: 'Load latest schedule',
  conflictServerRevisionLabel: 'Latest server revision',

  // Run-now uncertain retry banner
  runNowUncertainTitle: 'Run-now outcome uncertain — request key retained',
  runNowUncertainDescription:
    'The manual run request may have been queued before the connection dropped. Retry the exact captured request below to recover its occurrence idempotently without queuing a duplicate.',
  runNowUncertainRevisionMovedNote:
    'The schedule revision has since advanced. Retrying the captured key verifies whether the original revision’s occurrence was already queued without dispatching a new run.',
  runNowRetrySameRequestButton: 'Retry same run-now request',
  runNowDiscardPendingButton: 'Dismiss',

  // Occurrence history & actions
  occurrencesHeading: 'Occurrence history',
  occurrencesSubtitle:
    'Every periodic tick or manual run-now request records an occurrence with its dispatch state, reason, and linked orchestration run.',
  loadingOccurrences: 'Loading occurrences...',
  loadMoreOccurrences: 'Load more occurrences',
  loadingMoreOccurrences: 'Loading...',
  emptyOccurrencesTitle: 'No occurrences recorded yet',
  emptyOccurrencesDescription:
    'Enable the schedule or click Run now to queue an occurrence.',
  occurrenceTriggerScheduled: 'Scheduled',
  occurrenceTriggerManual: 'Manual run',
  occurrenceIdLabel: 'Occurrence',
  occurrenceRevisionLabel: 'Schedule rev',
  occurrenceVersionLabel: 'Version',
  occurrenceScheduledAtLabel: 'Scheduled slot',
  occurrenceCreatedAtLabel: 'Queued',
  occurrenceNextAttemptAtLabel: 'Next retry',
  occurrenceAttemptsLabel: 'Attempts',
  occurrenceMaxTurnsLabel: 'Max turns',
  occurrenceReasonLabel: 'Reason',
  occurrenceRunIdLabel: 'Run',
  occurrencePromptSeqLabel: 'Prompt seq',
  openRunButton: 'Open run',
  openTaskButton: 'Open task',
  cancelOccurrenceButton: 'Cancel occurrence',
  cancelingOccurrenceButton: 'Canceling...',
  cancelOccurrenceNote:
    'Canceling stops a pending or deferred occurrence before dispatch. Already accepted runs remain untouched.',

  // Deep-link resolution badges & status banners
  deepLinkResolvingTitle: 'Locating linked schedule occurrence...',
  deepLinkResolvingHint:
    'Checking read-only project schedule and occurrence pages for the exact linked target.',
  deepLinkFocusedScheduleBadge: 'Linked schedule',
  deepLinkFocusedOccurrenceBadge: 'Linked occurrence',
  deepLinkIncompleteTitle: 'Incomplete schedule link',
  deepLinkIncompleteHint:
    'This link specifies an occurrence without a schedule ID. No schedule was expanded automatically.',
  deepLinkUnsupportedTitle: 'Linked schedule unavailable on this Hub',
  deepLinkUnsupportedHint:
    'This Hub does not support project scheduling endpoints, so the linked schedule or occurrence cannot be inspected here.',
  deepLinkTaskNotFoundTitle: 'Linked task not found in this project',
  deepLinkTaskNotFoundHint:
    'The task referenced by this link does not exist in this project. No schedule was expanded automatically.',
  deepLinkTaskNotLoadedTitle: 'Linked task is beyond loaded pages',
  deepLinkTaskErrorTitle: 'Could not load linked task',
  deepLinkTaskErrorHint: 'The project tasks could not be loaded. Retry to find the linked task.',
  deepLinkTaskNotLoadedHint:
    'The task referenced by this link was not found within the automatically scanned pages. Load more tasks to verify ownership before expanding its schedule.',
  deepLinkTaskMismatchTitle: 'Linked schedule does not belong to the linked task',
  deepLinkTaskMismatchHint:
    'The schedule ID in this link belongs to a different task than the task ID in the URL, so no schedule was highlighted or expanded automatically.',
  deepLinkScheduleNotFoundTitle: 'Linked schedule not found in this project',
  deepLinkScheduleNotFoundHint:
    'All schedules in this project were checked and this schedule ID was not found. No other schedule was expanded.',
  deepLinkScheduleNotLoadedTitle: 'Linked schedule is beyond loaded pages',
  deepLinkScheduleNotLoadedHint:
    'This schedule was not found within the automatically scanned pages. Load more schedules to locate and highlight it.',
  deepLinkScheduleErrorTitle: 'Could not load linked schedule',
  deepLinkScheduleErrorHint:
    'Failed to load project schedules while locating the linked target. Retry to check again.',
  deepLinkOccurrenceNotFoundTitle: 'Linked occurrence not found for this schedule',
  deepLinkOccurrenceNotFoundHint:
    'All occurrences for this schedule were checked and this occurrence ID was not found. No other occurrence was highlighted.',
  deepLinkOccurrenceNotLoadedTitle: 'Linked occurrence is beyond loaded pages',
  deepLinkOccurrenceNotLoadedHint:
    'This occurrence was not found within the automatically scanned pages. Load more occurrences to locate and highlight it.',
  deepLinkOccurrenceErrorTitle: 'Could not load linked occurrence',
  deepLinkOccurrenceErrorHint:
    'Failed to load occurrence history while locating the linked target. Retry to check again.',
  deepLinkDismiss: 'Dismiss',
  deepLinkRetry: 'Retry',
  deepLinkScheduleLabel: 'Schedule',
  deepLinkOccurrenceLabel: 'Occurrence',
  deepLinkTaskLabel: 'Task',

  // Occurrence states
  occurrenceStates: {
    pending: 'Pending',
    deferred: 'Deferred',
    accepted: 'Accepted',
    blocked: 'Blocked',
    canceled: 'Canceled',
  } satisfies Record<ProjectScheduleOccurrenceState, string>,

  // Exhaustive backend occurrence reason descriptions (never use "Agent" in user copy)
  reasons: {
    CANCELED_BY_OWNER: 'Canceled by you before the occurrence was dispatched.',
    PROJECT_DISPATCH_PAUSED:
      'Paused because global project dispatch is currently paused in Assistant. Scheduled dispatch will resume automatically once project dispatch is resumed.',
    PROJECT_SCHEDULE_REVISION_CHANGED:
      'Suppressed because the schedule was paused or edited to a newer revision before dispatch.',
    PROJECT_TASK_REVISION_CHANGED:
      'Blocked because the task’s requirement version changed after this schedule was authorized. The schedule was automatically paused for your review.',
    PROJECT_TASK_CHANGED:
      'Blocked because the target task changed before dispatch was accepted.',
    PROJECT_SCHEDULE_UNBOUNDED_RUN:
      'Blocked because the task’s existing run does not enforce a bounded execution policy.',
    PROJECT_ARCHIVED:
      'Blocked because this project is archived and read-only. The schedule was automatically paused.',
    AGENT_OFFLINE:
      'The project’s machine is offline or could not receive dispatch.',
    RUN_ACTIVE:
      'Deferred because this task’s orchestration run is currently active. The scheduler will check again automatically.',
    PROJECT_DIRECTORY_UNAVAILABLE:
      'Blocked because the project’s directory is no longer reported by its machine. Reconnect the machine with that directory configured, then re-enable.',
    PROJECT_TASK_RUNTIME_UNAVAILABLE:
      'Blocked because the bound machine’s Bridge does not advertise durable Project Tasks v2+ support.',
    PROJECT_TASK_HISTORY_MISSING:
      'Blocked because the task’s saved orchestration run history is missing on the server.',
    PROJECT_TASK_REQUEST_CONFLICT:
      'Blocked because this occurrence’s task request key conflicted with a different recorded instruction.',
    PROJECT_TASK_RECEIPT_UNCONFIRMED:
      'Dispatch could not confirm a saved prompt receipt.',
    WORKSPACE_CONFLICT:
      'Blocked because continuing this task requires its original machine and working directory.',
    PROJECT_PARTICIPANT_CONFLICT:
      'Blocked because continuing this task requires keeping its original collaboration roles and runtime configuration.',
    ORCHESTRATION_CAPABILITY_UNAVAILABLE:
      'Blocked because the bound machine does not satisfy the required orchestration, template, or browser approval capabilities.',
    NOT_FOUND:
      'Blocked because the project, task, or bound machine could no longer be found.',
    STORE_ERROR:
      'A temporary server storage error interrupted dispatch.',
  } satisfies Record<ProjectScheduleReasonKey, string>,

  // Exhaustive backend HTTP error descriptions (never use "Agent" in user copy)
  errors: {
    BAD_PROJECT_SCHEDULE:
      'Invalid schedule settings. Check the required request key, revision, task, interval, and turn limit (1–12).',
    PROJECT_DISPATCH_PAUSED:
      'Global project dispatch is paused in Assistant. New run-now requests are blocked until you resume project dispatch (exact retries of an interrupted run-now request, schedule editing, history, and canceling pending occurrences remain usable).',
    PROJECT_SCHEDULE_REVISION_CHANGED:
      'This schedule was updated or paused elsewhere. Load the latest schedule before saving or running again.',
    PROJECT_SCHEDULE_PAUSED:
      'This schedule is paused. Enable it explicitly before requesting an immediate run.',
    PROJECT_SCHEDULE_OCCURRENCE_CLOSED:
      'This occurrence is no longer waiting for dispatch (it was already accepted, blocked, or canceled).',
    PROJECT_SCHEDULE_REQUEST_CONFLICT:
      'This creation request key was already used with different schedule settings. Review the schedules list and submit with a new key.',
    PROJECT_SCHEDULE_UNBOUNDED_RUN:
      'This task’s existing run uses an unbounded execution policy and cannot be authorized for scheduled runs.',
    REVISION_CONFLICT:
      'The task’s requirement version no longer matches the version you authorized. Refresh the project and confirm the current version.',
    PROJECT_ARCHIVED:
      'This project is archived and read-only. Schedule mutations are disabled.',
    NOT_FOUND:
      'The requested project, task, schedule, or occurrence was not found.',
    BAD_CURSOR: 'The pagination cursor is invalid. Refresh and try again.',
    BAD_REQUEST: 'The request payload was rejected by the server.',
    STORE_ERROR: 'The server could not read or save schedule data right now. Please retry.',
    UNAUTHORIZED: 'Your session is not authenticated. Sign in again to continue.',
    NETWORK_ERROR: 'Unable to reach ProofBuddy Hub. Check your network connection and retry.',
    UNKNOWN_ERROR: 'An unexpected error occurred while processing the schedule request.',
  } satisfies Record<ProjectScheduleErrorKey, string>,

  // Client-side validation messages
  validation: {
    SCHEDULE_TASK_REQUIRED: 'Select a project task for this schedule.',
    SCHEDULE_REQUIREMENT_VERSION_INVALID:
      'Requirement version must be a non-negative integer.',
    SCHEDULE_PROMPT_TOO_LONG: 'Instruction must be at most 32,768 UTF-8 bytes.',
    SCHEDULE_MAX_TURNS_INVALID: 'Max turns must be an integer between 1 and 12.',
    SCHEDULE_INTERVAL_INVALID: 'Repeat interval must be a positive whole number of seconds.',
    SCHEDULE_INTERVAL_TOO_LARGE:
      'Repeat interval exceeds the maximum supported limit (10 years).',
    SCHEDULE_REQUEST_ID_INVALID:
      'Request key must be a non-empty string of at most 128 UTF-8 bytes.',
    SCHEDULE_EXPECTED_REVISION_INVALID: 'Schedule revision must be a positive integer.',
    SCHEDULE_NO_CHANGES: 'Make at least one change before saving.',
  } satisfies Record<ProjectScheduleValidationCode, string>,
};

export type ProjectSchedulesText = typeof en;

const zh: ProjectSchedulesText = {
  // Section header & navigation
  tabLabel: '定时计划',
  sectionTitle: '项目定时计划',
  sectionSubtitle:
    '为已有项目任务授权有界定时执行，支持显式触发立即运行，并完整审阅每个执行批次的状态与关联运行。',
  refresh: '刷新',
  refreshing: '刷新中...',
  loading: '正在加载定时计划...',
  loadMoreSchedules: '加载更多计划',
  loadingMoreSchedules: '加载中...',
  emptySchedulesTitle: '暂无定时计划',
  emptySchedulesDescription:
    '为当前项目中的任意任务创建默认暂停的定时计划，确认间隔与需求版本后再显式启用。',
  noTasksForScheduleHint: '请先在当前项目中创建任务，再配置定时计划。',

  // Older-Hub unsupported & archived read-only notices
  unsupportedTitle: '当前 Hub 暂不支持项目定时计划',
  unsupportedDescription:
    '当前 Hub 版本尚未提供项目定时计划接口。已有需求、任务、执行与核验交付功能不受影响；请升级 Hub 后使用定时计划。',
  archivedReadOnlyTitle: '项目已归档 — 定时计划处于只读状态',
  archivedReadOnlyDescription:
    '已禁止创建、编辑、启用、立即运行与取消待执行批次。已有计划配置与批次历史仍可完整回看。',
  workspaceDispatchPausedTitle: '全局项目派发已暂停',
  workspaceDispatchPausedDescription:
    '定时计划到期扫描已挂起（恢复后最多合并为一次到期批次），新的立即运行请求会返回 PROJECT_DISPATCH_PAUSED。中断后立即运行请求的原键精确重试、定时计划编辑、批次历史查看、取消待执行批次、已接受任务、手动任务运行与普通助手对话仍保持可用。',
  workspaceDispatchManageInAssistant: '前往助手管理',
  workspaceDispatchPolicyRevPrefix: '策略修订',

  // Status badges & metadata labels
  statusEnabled: '已启用',
  statusPaused: '已暂停',
  revisionLabel: '修订号',
  authorizedVersionLabel: '已授权需求版本',
  taskCurrentVersionLabel: '任务当前版本',
  standaloneVersionLabel: '独立任务（v0）',
  intervalLabel: '执行间隔',
  maxTurnsLabel: '最大轮次',
  nextRunAtLabel: '下次定时触发',
  nextRunPaused: '已暂停 — 不再定时触发',
  createdAtLabel: '创建时间',
  taskLabel: '目标任务',
  unknownTaskLabel: '任务',
  promptLabel: '执行指令',
  promptDefaultBadge: '使用任务目标',
  driftBadge: '需求版本已漂移',
  driftBannerTitle: '任务需求版本已高于计划授权版本',
  driftBannerDescription:
    '该计划仍授权较早的需求版本。编辑其他字段时会保持原授权版本不变，除非你显式勾选采纳当前任务需求版本。',
  pausedAutoNote:
    '暂停计划会停止新的定时触发并拒绝立即运行，直到显式重新启用。已在执行中的编排运行不会被打断，如需停止请前往编排运行页操作。',

  // Interval units
  intervalUnits: {
    seconds: '秒',
    minutes: '分钟',
    hours: '小时',
  },

  // Create schedule form
  newScheduleButton: '新建计划',
  createFormTitle: '创建定时计划',
  createTaskFieldLabel: '目标任务',
  createTaskPlaceholder: '选择任务',
  createVersionReadoutLabel: '将授权的需求版本',
  createPromptLabel: '自定义指令（可选）',
  createPromptPlaceholder: '留空则每次触发自动使用该任务已保存的目标，或填写自定义定时执行指令...',
  createPromptHint: '留空将使用任务已保存的目标；最多 32,768 个 UTF-8 字节。',
  createIntervalLabel: '重复间隔',
  createIntervalUnitLabel: '单位',
  createIntervalHint: '停机或离线期间跨过的多个周期只会合并为最近一次到期批次。',
  createMaxTurnsLabel: '最大轮次（1–12）',
  createMaxTurnsHint: '每次定时触发的有界轮次上限（默认为 2）。',
  createEnableImmediatelyLabel: '创建后立即启用',
  createEnableImmediatelyHint: '默认关闭，便于你先核对配置再显式开启定时执行。',
  createSubmitButton: '创建计划',
  creatingSubmitButton: '正在创建...',
  cancelButton: '取消',
  createReplayedNotice: '已通过同一请求键安全恢复先前创建的定时计划。',

  // Create uncertain retry banner
  createUncertainTitle: '计划创建结果尚未确认 — 已保留原请求键',
  createUncertainDescription:
    '请求可能在连接中断前已到达服务端。点击下方使用原请求键重试可幂等恢复该计划而不重复创建；若修改任意配置，则会生成新的请求键。',
  createRetrySameRequestButton: '使用原请求键重试',
  createDiscardPendingButton: '忽略提示',
  requestIdLabel: '请求键',

  // Schedule detail, editor & actions
  selectSchedulePrompt: '请选择一条定时计划以查看授权详情、编辑设置或审阅批次历史。',
  editScheduleHeading: '计划设置',
  saveChangesButton: '保存更改',
  savingChangesButton: '保存中...',
  resetDraftButton: '重置',
  enableScheduleButton: '启用',
  enablingScheduleButton: '启用中...',
  pauseScheduleButton: '暂停',
  pausingScheduleButton: '暂停中...',
  runNowButton: '立即运行',
  runningNowButton: '正在排队...',
  runNowDisabledPausedHint: '请先显式启用该计划，再请求立即运行。',
  runNowReplayedNotice: '已通过同一请求键安全恢复先前排队的手动批次。',
  adoptVersionCheckboxLabel: '显式采纳当前任务需求版本',
  adoptVersionCheckboxHint:
    '保持未勾选即可在更新其他设置时保留原授权需求版本，不会隐式采纳新需求。',

  // Revision conflict recovery banner
  conflictTitle: '服务端上的计划已发生变更',
  conflictDescription:
    '在你编辑期间，另一处修改或自动安全暂停推进了该计划的修订号。你的本地草稿已完整保留，请先加载服务端最新计划后再重新应用更改。',
  conflictReloadButton: '加载最新计划',
  conflictServerRevisionLabel: '服务端最新修订号',

  // Run-now uncertain retry banner
  runNowUncertainTitle: '立即运行结果尚未确认 — 已保留原请求键',
  runNowUncertainDescription:
    '手动运行请求可能在断连前已排队。点击下方使用完全相同的请求键与原修订号重试，可幂等恢复该批次而不重复排队。',
  runNowUncertainRevisionMovedNote:
    '此后计划修订号已推进。重试原请求键只会核对原修订号是否已排队成功，不会误派新运行。',
  runNowRetrySameRequestButton: '重试原立即运行请求',
  runNowDiscardPendingButton: '忽略提示',

  // Occurrence history & actions
  occurrencesHeading: '执行批次历史',
  occurrencesSubtitle:
    '每次定时触发或手动立即运行都会记录独立批次，展示派发状态、原因及关联的编排运行。',
  loadingOccurrences: '正在加载批次历史...',
  loadMoreOccurrences: '加载更多批次',
  loadingMoreOccurrences: '加载中...',
  emptyOccurrencesTitle: '暂无执行批次记录',
  emptyOccurrencesDescription: '启用计划或点击“立即运行”后，执行批次将显示在此处。',
  occurrenceTriggerScheduled: '定时触发',
  occurrenceTriggerManual: '手动运行',
  occurrenceIdLabel: '批次编号',
  occurrenceRevisionLabel: '计划修订号',
  occurrenceVersionLabel: '需求版本',
  occurrenceScheduledAtLabel: '计划槽位时间',
  occurrenceCreatedAtLabel: '登记时间',
  occurrenceNextAttemptAtLabel: '下次重试时间',
  occurrenceAttemptsLabel: '尝试次数',
  occurrenceMaxTurnsLabel: '最大轮次',
  occurrenceReasonLabel: '状态原因',
  occurrenceRunIdLabel: '关联运行',
  occurrencePromptSeqLabel: '指令序号',
  openRunButton: '打开运行',
  openTaskButton: '查看任务',
  cancelOccurrenceButton: '取消待执行批次',
  cancelingOccurrenceButton: '正在取消...',
  cancelOccurrenceNote: '取消仅作用于尚未派发的待执行或已退避批次，已接受的运行不受影响。',

  // Deep-link resolution badges & status banners
  deepLinkResolvingTitle: '正在定位关联的定时计划批次...',
  deepLinkResolvingHint: '正在按只读分页查找与该链接精确匹配的定时计划及执行批次。',
  deepLinkFocusedScheduleBadge: '定位计划',
  deepLinkFocusedOccurrenceBadge: '定位批次',
  deepLinkIncompleteTitle: '定时计划链接信息不完整',
  deepLinkIncompleteHint: '该链接仅包含批次编号而缺少计划编号，未自动展开任何定时计划。',
  deepLinkUnsupportedTitle: '当前 Hub 不支持查看关联的定时计划',
  deepLinkUnsupportedHint:
    '当前 Hub 未提供项目定时计划接口，无法定位或查看该链接指向的计划与批次。',
  deepLinkTaskNotFoundTitle: '该项目中未找到链接指向的任务',
  deepLinkTaskNotFoundHint:
    '当前项目中不存在该链接指定的任务编号，未自动展开或高亮任何定时计划。',
  deepLinkTaskNotLoadedTitle: '链接指向的任务位于更早的分页中',
  deepLinkTaskErrorTitle: '加载关联任务失败',
  deepLinkTaskErrorHint: '读取项目任务时发生错误，请重试以查找链接指向的任务。',
  deepLinkTaskNotLoadedHint:
    '自动扫描的已加载任务页中未找到该任务。请继续加载更多任务以确认归属关系，再展开对应定时计划。',
  deepLinkTaskMismatchTitle: '链接中的定时计划与目标任务不匹配',
  deepLinkTaskMismatchHint:
    '该链接指定的定时计划不属于链接中的目标任务，已拒绝自动高亮或展开其他计划。',
  deepLinkScheduleNotFoundTitle: '该项目中未找到链接指向的定时计划',
  deepLinkScheduleNotFoundHint:
    '已检查该项目下的全部定时计划，未找到对应计划编号，且不会自动切换到其他计划。',
  deepLinkScheduleNotLoadedTitle: '链接指向的定时计划位于更早的分页中',
  deepLinkScheduleNotLoadedHint:
    '自动扫描的已加载计划页中未找到该计划。可点击“加载更多计划”继续查找并定位。',
  deepLinkScheduleErrorTitle: '加载关联定时计划失败',
  deepLinkScheduleErrorHint: '查找链接指向的定时计划时发生请求错误，请重试以重新检查。',
  deepLinkOccurrenceNotFoundTitle: '该计划下未找到链接指向的执行批次',
  deepLinkOccurrenceNotFoundHint:
    '已检查该计划的全部执行批次，未找到对应批次编号，且不会自动高亮其他批次。',
  deepLinkOccurrenceNotLoadedTitle: '链接指向的执行批次位于更早的分页中',
  deepLinkOccurrenceNotLoadedHint:
    '自动扫描的已加载批次页中未找到该批次。可继续加载更多批次以查找并高亮。',
  deepLinkOccurrenceErrorTitle: '加载关联执行批次失败',
  deepLinkOccurrenceErrorHint: '查找链接指向的执行批次时发生请求错误，请重试以重新检查。',
  deepLinkDismiss: '关闭提示',
  deepLinkRetry: '重试',
  deepLinkScheduleLabel: '计划',
  deepLinkOccurrenceLabel: '批次',
  deepLinkTaskLabel: '任务',

  // Occurrence states
  occurrenceStates: {
    pending: '待执行',
    deferred: '已退避',
    accepted: '已接受',
    blocked: '已阻塞',
    canceled: '已取消',
  },

  // Exhaustive backend occurrence reason descriptions (never use "Agent" in user copy)
  reasons: {
    CANCELED_BY_OWNER: '已由你在派发前主动取消。',
    PROJECT_DISPATCH_PAUSED:
      '因助手中的全局项目派发策略当前处于暂停状态而暂缓派发。在助手中恢复项目派发后将自动继续。',
    PROJECT_SCHEDULE_REVISION_CHANGED: '因计划在派发前被暂停或编辑至新修订号，该待执行批次已自动抑制。',
    PROJECT_TASK_REVISION_CHANGED:
      '任务需求版本已在计划授权后变更，批次被阻塞，且计划已自动暂停等待你复核并重新授权。',
    PROJECT_TASK_CHANGED: '目标任务在派发被接受前已发生变更，批次被阻塞。',
    PROJECT_SCHEDULE_UNBOUNDED_RUN: '目标任务已有运行缺少有界执行策略保证，无法定时派发。',
    PROJECT_ARCHIVED: '项目已归档为只读状态，批次被阻塞，且计划已自动暂停。',
    AGENT_OFFLINE: '项目绑定的机器离线或无法接收派发。',
    RUN_ACTIVE: '该任务的编排运行正在活跃执行中，批次已退避并将在稍后自动重新核对。',
    PROJECT_DIRECTORY_UNAVAILABLE:
      '项目目录已不在绑定机器的上报目录列表中，请配置目录并重连机器后再启用计划。',
    PROJECT_TASK_RUNTIME_UNAVAILABLE:
      '绑定机器的 Bridge 未声明支持持久化项目任务 v2+，无法执行定时派发。',
    PROJECT_TASK_HISTORY_MISSING: '该任务已保存的编排运行历史在服务端缺失，批次已阻塞。',
    PROJECT_TASK_REQUEST_CONFLICT: '该批次对应的任务请求键与已有不同指令发生冲突，批次已阻塞。',
    PROJECT_TASK_RECEIPT_UNCONFIRMED:
      '未能确认派发后的指令回执。',
    WORKSPACE_CONFLICT: '继续执行该任务必须沿用原始绑定的机器与工作目录，批次已阻塞。',
    PROJECT_PARTICIPANT_CONFLICT: '继续执行该任务必须保留原有的协作角色与运行时配置，批次已阻塞。',
    ORCHESTRATION_CAPABILITY_UNAVAILABLE:
      '绑定机器不满足所需的编排能力、协作模板或网页审批要求，批次已阻塞。',
    NOT_FOUND: '未找到对应的项目、任务或绑定机器，批次已阻塞。',
    STORE_ERROR: '服务端存储暂时出错，派发中断。',
  },

  // Exhaustive backend HTTP error descriptions (never use "Agent" in user copy)
  errors: {
    BAD_PROJECT_SCHEDULE:
      '定时计划参数无效，请检查请求键、修订号、目标任务、重复间隔与轮次上限（1–12）。',
    PROJECT_DISPATCH_PAUSED:
      '助手中的全局项目派发当前已暂停。在恢复项目派发前，新的立即运行请求会被拒绝（中断后立即运行请求的原键精确重试、定时计划编辑、历史查看与取消待执行批次仍可正常使用）。',
    PROJECT_SCHEDULE_REVISION_CHANGED:
      '该定时计划已在别处更新或自动暂停。请先加载最新计划后再保存或触发运行。',
    PROJECT_SCHEDULE_PAUSED: '该定时计划当前处于暂停状态，请先显式启用后再请求立即运行。',
    PROJECT_SCHEDULE_OCCURRENCE_CLOSED:
      '该执行批次已不再处于等待派发状态（可能已被接受、阻塞或取消）。',
    PROJECT_SCHEDULE_REQUEST_CONFLICT:
      '该创建请求键已被用于不同的计划参数。请核对计划列表后使用新的请求键提交。',
    PROJECT_SCHEDULE_UNBOUNDED_RUN:
      '该任务已有的动态运行缺少有界执行保证，无法创建或启用定时计划。',
    REVISION_CONFLICT: '任务当前需求版本与你授权的版本不一致，请刷新项目后确认当前版本。',
    PROJECT_ARCHIVED: '该项目已归档且为只读状态，不能修改定时计划。',
    NOT_FOUND: '未找到对应的项目、任务、定时计划或执行批次。',
    BAD_CURSOR: '分页游标无效，请刷新页面后重试。',
    BAD_REQUEST: '请求格式无效，无法被服务器解析。',
    STORE_ERROR: '服务端暂时无法读取或保存定时计划数据，请稍后重试。',
    UNAUTHORIZED: '当前登录状态已失效，请重新登录后继续。',
    NETWORK_ERROR: '无法连接到 ProofBuddy Hub，请检查网络后重试。',
    UNKNOWN_ERROR: '处理定时计划请求时发生未知错误，请重试。',
  },

  // Client-side validation messages
  validation: {
    SCHEDULE_TASK_REQUIRED: '请为该定时计划选择一个项目任务。',
    SCHEDULE_REQUIREMENT_VERSION_INVALID: '需求版本必须为非负整数。',
    SCHEDULE_PROMPT_TOO_LONG: '执行指令不能超过 32,768 个 UTF-8 字节。',
    SCHEDULE_MAX_TURNS_INVALID: '最大轮次必须为 1 到 12 之间的整数。',
    SCHEDULE_INTERVAL_INVALID: '重复间隔必须为正整数秒。',
    SCHEDULE_INTERVAL_TOO_LARGE: '重复间隔超出支持的最大上限（10 年）。',
    SCHEDULE_REQUEST_ID_INVALID: '请求键必须为不超过 128 个 UTF-8 字节的非空字符串。',
    SCHEDULE_EXPECTED_REVISION_INVALID: '计划修订号必须为正整数。',
    SCHEDULE_NO_CHANGES: '请至少修改一项设置后再保存。',
  },
};

export const projectSchedulesText: Record<'en' | 'zh', ProjectSchedulesText> = {
  en,
  zh,
};

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;

function extractScheduleErrorCode(err: unknown): string | undefined {
  if (err instanceof ProjectWorkApiError) {
    const code = err.code?.trim();
    return code || undefined;
  }
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return ERROR_CODE_PATTERN.test(trimmed) ? trimmed : undefined;
  }
  if (err && typeof err === 'object') {
    const record = err as { code?: unknown; payload?: { code?: unknown } };
    if (typeof record.code === 'string' && record.code.trim()) {
      return record.code.trim();
    }
    if (
      record.payload &&
      typeof record.payload === 'object' &&
      typeof record.payload.code === 'string' &&
      record.payload.code.trim()
    ) {
      return record.payload.code.trim();
    }
  }
  return undefined;
}

export function describeProjectScheduleValidation(
  code: string | null | undefined,
  copy: ProjectSchedulesText,
): string | null {
  if (!code) return null;
  const validationMap = copy.validation as Record<string, string | undefined>;
  return validationMap[code] ?? code;
}

export function describeScheduleOccurrenceState(
  state: ProjectScheduleOccurrenceState | string,
  copy: ProjectSchedulesText,
): string {
  const statesMap = copy.occurrenceStates as Record<string, string | undefined>;
  return statesMap[state] ?? state;
}

export function describeScheduleOccurrenceReason(
  reason: string | null | undefined,
  copy: ProjectSchedulesText,
): string {
  if (!reason) return '';
  const normalized = reason.trim();
  if (!normalized) return '';
  const reasonsMap = copy.reasons as Record<string, string | undefined>;
  if (reasonsMap[normalized]) {
    return reasonsMap[normalized]!;
  }
  const errorsMap = copy.errors as Record<string, string | undefined>;
  if (errorsMap[normalized]) {
    return errorsMap[normalized]!;
  }
  return normalized;
}

export function describeProjectScheduleError(
  err: unknown,
  copy: ProjectSchedulesText,
): string {
  if (isProjectSchedulesUnsupportedError(err)) {
    return copy.unsupportedDescription;
  }

  const extractedCode = extractScheduleErrorCode(err);
  if (extractedCode) {
    if (extractedCode === 'INVALID_TOKEN' || extractedCode === 'UNAUTHORIZED') {
      return copy.errors.UNAUTHORIZED;
    }
    const errorsMap = copy.errors as Record<string, string | undefined>;
    if (errorsMap[extractedCode]) {
      return errorsMap[extractedCode]!;
    }
    const reasonsMap = copy.reasons as Record<string, string | undefined>;
    if (reasonsMap[extractedCode]) {
      return reasonsMap[extractedCode]!;
    }
    const validationMap = copy.validation as Record<string, string | undefined>;
    if (validationMap[extractedCode]) {
      return validationMap[extractedCode]!;
    }
  }

  if (typeof err === 'string') {
    return err.trim() || copy.errors.UNKNOWN_ERROR;
  }

  if (err instanceof ProjectWorkApiError) {
    if (err.status === 401) return copy.errors.UNAUTHORIZED;
    if (err.status === 404) return copy.errors.NOT_FOUND;
    if (err.status >= 500) return copy.errors.STORE_ERROR;
    return err.message.trim() || copy.errors.UNKNOWN_ERROR;
  }

  if (err && typeof err === 'object') {
    const candidate = err as { status?: unknown; message?: unknown; name?: unknown };
    if (typeof candidate.status === 'number') {
      if (candidate.status === 401) return copy.errors.UNAUTHORIZED;
      if (candidate.status === 404) return copy.errors.NOT_FOUND;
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
