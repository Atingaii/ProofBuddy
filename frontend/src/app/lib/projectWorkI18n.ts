import {
  ProjectWorkApiError,
  type ProjectWorkValidationCode,
} from './projectWork';

type ProjectWorkErrorMessageKey =
  | 'BAD_REQUEST'
  | 'BAD_PROJECT'
  | 'PROJECT_DIRECTORY_UNAVAILABLE'
  | 'BAD_REQUIREMENT'
  | 'BAD_CURSOR'
  | 'BAD_REVISION'
  | 'BAD_TASK'
  | 'NOT_FOUND'
  | 'PROJECT_ARCHIVED'
  | 'REVISION_CONFLICT'
  | 'STORE_ERROR'
  | 'UNAUTHORIZED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

const en = {
  // Surface navigation
  brandName: 'ProofBuddy',
  surfaceWork: 'Work',
  surfaceChat: 'Chat',
  surfaceOrchestration: 'Orchestration',
  surfaceInbox: 'Action Inbox',
  surfaceSwitcherAria: 'Workspace surfaces',

  // Sidebar & project list
  projects: 'Projects',
  newProject: 'New project',
  filterActive: 'Active',
  filterArchived: 'Archived',
  filterAll: 'All',
  filterProjectsPlaceholder: 'Filter loaded projects...',
  filterProjectsAria: 'Filter loaded projects',
  loadMoreProjects: 'Load more projects',
  loadingProjects: 'Loading projects...',
  loading: 'Loading...',
  refresh: 'Refresh',
  machineOnline: 'Online',
  machineOffline: 'Offline',
  machineUnavailable: 'Machine unavailable',
  statusActive: 'Active',
  statusArchived: 'Archived',
  noProjectsTitle: 'No projects yet',
  noProjectsDescription:
    'Create a project by picking one of your machines and a directory it reported to track immutable requirement versions and tasks.',
  noMatchingProjects: 'No loaded projects match this filter.',
  selectProjectTitle: 'Select a project',
  selectProjectDescription:
    'Choose a project from the sidebar or create a new one to manage requirements, version history, and tasks.',

  // Create project dialog
  createProjectTitle: 'New project',
  createProjectSubtitle:
    'Bind a project to one of your machines and a directory reported by that machine.',
  projectNameLabel: 'Project name',
  projectNamePlaceholder: 'e.g. ProofBuddy Hub',
  projectDescriptionLabel: 'Description (optional)',
  projectDescriptionPlaceholder: 'Scope, repository notes, or workspace context...',
  machineLabel: 'Machine',
  machinePlaceholder: 'Select a machine',
  noMachinesAvailable: 'No machines are enrolled under this account yet.',
  offlineMachineRecordedHint:
    'Offline machine — previously reported directories remain available for selection.',
  noReportedDirsHint:
    'This machine has not reported any directories yet. Connect its Bridge with workspace directories configured.',
  directoryLabel: 'Reported directory',
  directoryPlaceholder: 'Select a reported directory',
  directoryPolicyHint:
    'Only absolute directories recorded from the selected machine can be bound.',
  bytesUnit: 'bytes',
  createProjectSubmit: 'Create project',
  creating: 'Creating...',
  cancel: 'Cancel',

  // Project workspace header & archive
  copyPath: 'Copy path',
  copied: 'Copied',
  createdAt: 'Created',
  archivedAt: 'Archived',
  archiveProject: 'Archive project',
  archiveDialogTitle: 'Archive this project?',
  archiveDialogDescription:
    'Archiving makes this project permanently read-only. Requirements, immutable version history, and tasks remain readable, but no new requirements, revisions, or tasks can be created.',
  archiveDialogConfirm: 'Archive project',
  archiving: 'Archiving...',
  archivedBannerTitle: 'Archived project — read-only',
  archivedBannerDescription:
    'All requirements, version history, and tasks remain readable. Creating requirements, submitting revisions, and adding tasks are disabled.',
  projectNotFoundTitle: 'Project not found',
  projectNotFoundDescription:
    'This project does not exist or is not accessible under your current account.',
  backToWork: 'Back to Work',

  // Requirements section & creation
  requirements: 'Requirements',
  newRequirement: 'New requirement',
  noRequirementsTitle: 'No requirements yet',
  noRequirementsDescription:
    'Create a requirement to store immutable version v1 and link tasks to it.',
  versionPrefix: 'v',
  currentVersion: 'Current',
  linkedTasksCount: 'tasks',
  needsReviewCount: 'needs review',
  noLinkedTasks: 'No linked tasks',
  inspectRequirement: 'Inspect history',
  loadMoreRequirements: 'Load more requirements',
  loadingRequirements: 'Loading requirements...',
  createRequirementTitle: 'New requirement',
  createRequirementSubtitle: 'Saves immutable version v1 atomically.',
  requirementTitleLabel: 'Title',
  requirementTitlePlaceholder: 'e.g. Session token rotation',
  requirementSpecLabel: 'Specification (v1)',
  requirementSpecPlaceholder: 'Write the initial specification, invariants, and boundaries...',
  createRequirementSubmit: 'Create requirement',

  // Tasks section & creation
  tasks: 'Tasks',
  newTask: 'New task',
  taskFilterAll: 'All',
  taskFilterLinked: 'Linked',
  taskFilterStandalone: 'Standalone',
  taskFilterNeedsReview: 'Needs review',
  taskFilterSelectedRequirement: 'Selected requirement',
  taskStatusReady: 'Ready',
  taskStatusNeedsReview: 'Needs review',
  taskStatusAccepted: 'Accepted',
  taskStandaloneBadge: 'Standalone',
  taskPriorVersionBadge: 'Prior version',
  taskPriorVersionTitle: 'Task remains bound to an earlier requirement version.',
  taskStatusReadOnlyHint:
    'Task status is read-only here: revisions move selected tasks to Needs review, and Accepted requires verified delivery acceptance.',
  noTasksTitle: 'No tasks yet',
  noTasksDescription:
    'Create a task bound to a requirement version or omit the requirement for a standalone maintenance task.',
  noMatchingTasks: 'No loaded tasks match the current filter.',
  loadMoreTasks: 'Load more tasks',
  loadingTasks: 'Loading tasks...',
  deepLinkFocusedBadge: 'Linked task',
  deepLinkDeliveryLabel: 'Delivery',
  deepLinkTaskLabel: 'Task',
  deepLinkScheduleLabel: 'Schedule',
  deepLinkOccurrenceLabel: 'Occurrence',
  deepLinkBannerTitle: 'Linked task not in loaded page',
  deepLinkBannerNotFoundTitle: 'Linked task not found in this project',
  deepLinkBannerDeliveryOnlyTitle: 'Linked delivery context',
  deepLinkBannerLoadMoreHint:
    'This deep-linked task is not in the currently loaded page of tasks. Load more tasks to locate and highlight it.',
  deepLinkBannerNotFoundHint:
    'All tasks in this project are loaded, and this task ID was not found.',
  deepLinkBannerDeliveryOnlyHint:
    'Opened from Action Inbox with a delivery reference. Select a task or dismiss this notice.',
  deepLinkDismiss: 'Dismiss',
  createTaskTitle: 'New task',
  createTaskSubtitle:
    'Link to a requirement to bind its current version, or leave standalone for maintenance work.',
  taskRequirementLabel: 'Requirement',
  taskStandaloneOption: 'Standalone maintenance task (no requirement)',
  taskBindVersionHint: 'Will bind to current version',
  taskTitleLabel: 'Title',
  taskTitlePlaceholder: 'e.g. Add cursor pagination regression test',
  taskGoalLabel: 'Goal',
  taskGoalPlaceholder: 'Describe what this task should accomplish...',
  createTaskSubmit: 'Create task',

  // Requirement inspector, immutable history & revision composer
  requirementInspectorTitle: 'Requirement history',
  closeInspector: 'Close requirement history',
  versionHistory: 'Immutable versions',
  versionHistoryHint:
    'Every saved revision is immutable. Earlier specifications and affected task lists stay readable.',
  initialVersionReason: 'Initial version',
  revisionReasonLabel: 'Reason',
  revisionSpecLabel: 'Specification',
  affectedTasksLabel: 'Affected tasks',
  noAffectedTasksRecorded: 'No tasks reopened (kept prior versions)',
  loadOlderVersions: 'Load older versions',
  loadingOlderVersions: 'Loading older versions...',
  reviseRequirementHeading: 'Revise requirement',
  reviseBasedOn: 'Based on',
  reviseNextVersion: 'Creates',
  reviseSpecLabel: 'Updated specification',
  reviseReasonLabel: 'Revision reason',
  reviseReasonPlaceholder: 'Explain why the specification changed...',
  reviseAffectedTasksHeading: 'Affected tasks to reopen',
  reviseAffectedTasksHint:
    'Checked tasks move to Needs review on the new version. Leaving all unchecked ([]) explicitly keeps every task on its prior version.',
  selectAllTasks: 'Select all',
  clearAllTasks: 'Clear all (keep existing versions)',
  noRequirementTasksToReopen:
    'No loaded tasks are linked to this requirement. Submitting sends an empty list ([]).',
  unloadedTasksNotice:
    'More project tasks exist on the server. Load more tasks so earlier linked tasks are visible before submitting.',
  submitRevision: 'Submit revision',
  submittingRevision: 'Submitting revision...',

  // 409 Revision conflict recovery
  revisionConflictTitle: 'Revision conflict — newer version exists',
  revisionConflictDescription:
    'A newer version of this requirement was saved while you were editing. Your draft specification, reason, and task selection have been preserved.',
  loadLatestVersion: 'Load latest version',
  loadingLatestVersion: 'Loading latest version...',
  latestServerVersionLabel: 'Latest on server',
  rebaseDraftButton: 'Rebase draft onto',
  rebaseDraftHint:
    'Inspect the latest version above, then rebase your preserved draft to resubmit against the new baseline.',

  // Mobile, dialogs & accessibility
  openProjectsDrawerAria: 'Open projects drawer',
  closeProjectsDrawerAria: 'Close projects drawer',
  projectsDrawerTitle: 'Projects',
  closeDialogAria: 'Close dialog',
  toggleThemeAria: 'Toggle color theme',
  toggleLanguageAria: 'Switch language',
  backToProjects: 'Projects',
  overviewTab: 'Overview',
  requirementsTab: 'Requirements',
  tasksTab: 'Tasks',
  themeLight: 'Light',
  themeDark: 'Dark',
  languageLabel: 'Language',

  // Backend error messages keyed by ProjectWorkErrorCode
  errors: {
    BAD_REQUEST: 'The request payload could not be accepted by the server.',
    BAD_PROJECT: 'Provide a valid project name, machine, and clean absolute directory.',
    PROJECT_DIRECTORY_UNAVAILABLE:
      'That directory is not in the server-recorded reported directories for the selected machine.',
    BAD_REQUIREMENT: 'A non-empty requirement title and specification within size limits are required.',
    BAD_CURSOR: 'The pagination cursor is invalid. Refresh and try again.',
    BAD_REVISION:
      'Provide a valid base version, specification, reason, and an explicit list of affected tasks.',
    BAD_TASK: 'A non-empty task title and goal within size limits are required.',
    NOT_FOUND: 'The requested project, requirement, task, or machine was not found.',
    PROJECT_ARCHIVED: 'This project is archived and read-only. No new changes can be saved.',
    REVISION_CONFLICT:
      'This requirement already has a newer version. Load the latest version and rebase your draft.',
    STORE_ERROR: 'Project work data could not be read or saved. Please retry.',
    UNAUTHORIZED: 'Your session is not authenticated. Sign in again to continue.',
    NETWORK_ERROR: 'Unable to reach the ProofBuddy Hub. Check your connection and retry.',
    UNKNOWN_ERROR: 'An unexpected error occurred while processing the request.',
  } satisfies Record<ProjectWorkErrorMessageKey, string>,

  // Client validation messages keyed by ProjectWorkValidationCode
  validation: {
    PROJECT_NAME_REQUIRED: 'Project name is required.',
    PROJECT_NAME_TOO_LONG: 'Project name must be at most 480 UTF-8 bytes.',
    PROJECT_DESCRIPTION_TOO_LONG: 'Project description must be at most 32,768 UTF-8 bytes.',
    PROJECT_MACHINE_REQUIRED: 'Select a machine for this project.',
    PROJECT_DIRECTORY_REQUIRED: 'Select a reported directory for this project.',
    PROJECT_DIRECTORY_INVALID: 'Project directory must be a clean absolute path.',
    PROJECT_DIRECTORY_UNAVAILABLE:
      'Select a directory reported by the chosen machine.',
    REQUIREMENT_TITLE_REQUIRED: 'Requirement title is required.',
    REQUIREMENT_TITLE_TOO_LONG: 'Requirement title must be at most 480 UTF-8 bytes.',
    REQUIREMENT_SPEC_REQUIRED: 'Requirement specification is required.',
    REQUIREMENT_SPEC_TOO_LONG: 'Requirement specification must be at most 32,768 UTF-8 bytes.',
    REVISION_BASE_VERSION_INVALID: 'Base version must be a positive integer.',
    REVISION_SPEC_REQUIRED: 'Updated specification is required.',
    REVISION_SPEC_TOO_LONG: 'Updated specification must be at most 32,768 UTF-8 bytes.',
    REVISION_REASON_REQUIRED: 'Revision reason is required.',
    REVISION_REASON_TOO_LONG: 'Revision reason must be at most 2,560 UTF-8 bytes.',
    REVISION_AFFECTED_TASKS_INVALID: 'Affected tasks must be a valid list of task IDs.',
    REVISION_AFFECTED_TASKS_TOO_MANY: 'At most 500 affected tasks can be selected per revision.',
    REVISION_AFFECTED_TASKS_DUPLICATE: 'Duplicate affected task IDs are not allowed.',
    REVISION_AFFECTED_TASK_UNRELATED:
      'Only tasks linked to this requirement can be marked as affected.',
    TASK_TITLE_REQUIRED: 'Task title is required.',
    TASK_TITLE_TOO_LONG: 'Task title must be at most 480 UTF-8 bytes.',
    TASK_GOAL_REQUIRED: 'Task goal is required.',
    TASK_GOAL_TOO_LONG: 'Task goal must be at most 32,768 UTF-8 bytes.',
  } satisfies Record<ProjectWorkValidationCode, string>,
};

export type ProjectWorkText = typeof en;

const zh: ProjectWorkText = {
  // Surface navigation
  brandName: 'ProofBuddy',
  surfaceWork: '工作',
  surfaceChat: '单聊',
  surfaceOrchestration: '协作',
  surfaceInbox: '行动收件箱',
  surfaceSwitcherAria: '切换工作台',

  // Sidebar & project list
  projects: '项目',
  newProject: '新建项目',
  filterActive: '进行中',
  filterArchived: '已归档',
  filterAll: '全部',
  filterProjectsPlaceholder: '筛选已加载项目...',
  filterProjectsAria: '筛选已加载项目',
  loadMoreProjects: '加载更多项目',
  loadingProjects: '正在加载项目...',
  loading: '加载中...',
  refresh: '刷新',
  machineOnline: '在线',
  machineOffline: '离线',
  machineUnavailable: '机器不可用',
  statusActive: '进行中',
  statusArchived: '已归档',
  noProjectsTitle: '暂无项目',
  noProjectsDescription:
    '选择账号下的机器及其已报告目录创建项目，开始管理不可变需求版本与关联任务。',
  noMatchingProjects: '已加载项目中没有符合筛选条件的记录。',
  selectProjectTitle: '选择一个项目',
  selectProjectDescription:
    '从左侧列表选择项目，或新建项目来管理需求版本历史与任务。',

  // Create project dialog
  createProjectTitle: '新建项目',
  createProjectSubtitle:
    '将项目绑定到当前账号下的机器，并选择该机器已上报的目录。',
  projectNameLabel: '项目名称',
  projectNamePlaceholder: '例如：ProofBuddy 核心仓库',
  projectDescriptionLabel: '项目说明（可选）',
  projectDescriptionPlaceholder: '记录项目范围、仓库用途或协作背景...',
  machineLabel: '机器',
  machinePlaceholder: '选择机器',
  noMachinesAvailable: '当前账号下暂无已连接的机器。',
  offlineMachineRecordedHint:
    '机器当前离线 — 服务器已记录的历史上报目录仍可选择。',
  noReportedDirsHint:
    '该机器尚未上报工作目录。请配置工作目录并连接该机器的 Bridge。',
  directoryLabel: '已报告目录',
  directoryPlaceholder: '选择已报告目录',
  directoryPolicyHint:
    '仅支持从服务器记录的该机器已报告绝对路径中选择。',
  bytesUnit: '字节',
  createProjectSubmit: '创建项目',
  creating: '创建中...',
  cancel: '取消',

  // Project workspace header & archive
  copyPath: '复制路径',
  copied: '已复制',
  createdAt: '创建于',
  archivedAt: '归档于',
  archiveProject: '归档项目',
  archiveDialogTitle: '确认归档此项目？',
  archiveDialogDescription:
    '归档后该项目将永久变为只读。已有需求、不可变版本历史与任务仍可查阅，但不能再新建需求、提交修订或创建任务。',
  archiveDialogConfirm: '确认归档',
  archiving: '归档中...',
  archivedBannerTitle: '项目已归档（只读）',
  archivedBannerDescription:
    '已有需求、版本历史与任务均可继续回看，但已禁止新增需求、提交修订或新建任务。',
  projectNotFoundTitle: '未找到该项目',
  projectNotFoundDescription:
    '该项目不存在，或不属于当前登录账号。',
  backToWork: '返回工作台',

  // Requirements section & creation
  requirements: '需求',
  newRequirement: '新建需求',
  noRequirementsTitle: '暂无需求',
  noRequirementsDescription:
    '创建需求后会自动保存不可变版本 v1，后续可将任务关联到该版本。',
  versionPrefix: 'v',
  currentVersion: '当前版本',
  linkedTasksCount: '个任务',
  needsReviewCount: '待复核',
  noLinkedTasks: '暂无关联任务',
  inspectRequirement: '查看版本历史',
  loadMoreRequirements: '加载更多需求',
  loadingRequirements: '正在加载需求...',
  createRequirementTitle: '新建需求',
  createRequirementSubtitle: '创建时将原子化保存不可变初始版本 v1。',
  requirementTitleLabel: '需求标题',
  requirementTitlePlaceholder: '例如：会话令牌轮换规则',
  requirementSpecLabel: '需求正文（v1）',
  requirementSpecPlaceholder: '填写清晰的需求规格、不变量与边界条件...',
  createRequirementSubmit: '创建需求',

  // Tasks section & creation
  tasks: '任务',
  newTask: '新建任务',
  taskFilterAll: '全部',
  taskFilterLinked: '关联需求',
  taskFilterStandalone: '独立维护',
  taskFilterNeedsReview: '待复核',
  taskFilterSelectedRequirement: '仅当前需求',
  taskStatusReady: '就绪',
  taskStatusNeedsReview: '待复核',
  taskStatusAccepted: '已验收',
  taskStandaloneBadge: '独立维护',
  taskPriorVersionBadge: '保留旧版本',
  taskPriorVersionTitle: '该任务未受最新修订影响，仍绑定在较早需求版本。',
  taskStatusReadOnlyHint:
    '任务状态在此页面为只读：提交修订会将选中任务置为“待复核”，“已验收”需通过核验交付验收。',
  noTasksTitle: '暂无任务',
  noTasksDescription:
    '可创建绑定到当前需求版本的任务，或省略需求创建独立维护任务。',
  noMatchingTasks: '当前筛选条件下暂无已加载任务。',
  loadMoreTasks: '加载更多任务',
  loadingTasks: '正在加载任务...',
  deepLinkFocusedBadge: '定位任务',
  deepLinkDeliveryLabel: '交付',
  deepLinkTaskLabel: '任务',
  deepLinkScheduleLabel: '计划',
  deepLinkOccurrenceLabel: '批次',
  deepLinkBannerTitle: '当前已加载任务页中未找到关联任务',
  deepLinkBannerNotFoundTitle: '该项目中未找到关联任务',
  deepLinkBannerDeliveryOnlyTitle: '来自行动收件箱的交付引用',
  deepLinkBannerLoadMoreHint:
    '该深链指向的任务不在当前已加载的任务页中。可点击“加载更多任务”继续查找并定位。',
  deepLinkBannerNotFoundHint:
    '该项目的所有任务已加载完毕，但未找到对应任务 ID。',
  deepLinkBannerDeliveryOnlyHint:
    '当前通过交付引用从行动收件箱打开。可查阅下方任务或关闭此提示。',
  deepLinkDismiss: '关闭提示',
  createTaskTitle: '新建任务',
  createTaskSubtitle:
    '关联需求时将绑定其当前版本；不关联需求则创建独立维护任务。',
  taskRequirementLabel: '关联需求',
  taskStandaloneOption: '独立维护任务（不关联需求）',
  taskBindVersionHint: '将绑定至当前版本',
  taskTitleLabel: '任务标题',
  taskTitlePlaceholder: '例如：补充游标分页回归测试',
  taskGoalLabel: '任务目标',
  taskGoalPlaceholder: '描述该任务需要完成的具体目标...',
  createTaskSubmit: '创建任务',

  // Requirement inspector, immutable history & revision composer
  requirementInspectorTitle: '需求版本历史',
  closeInspector: '关闭需求详情',
  versionHistory: '不可变版本记录',
  versionHistoryHint:
    '每个已保存版本均不可变，历史需求正文与受影响任务可随时回看。',
  initialVersionReason: '初始版本',
  revisionReasonLabel: '修订原因',
  revisionSpecLabel: '需求正文',
  affectedTasksLabel: '受影响任务',
  noAffectedTasksRecorded: '未重开任务（保留原版本）',
  loadOlderVersions: '加载更早版本',
  loadingOlderVersions: '正在加载更早版本...',
  reviseRequirementHeading: '提交需求修订',
  reviseBasedOn: '基于版本',
  reviseNextVersion: '将创建',
  reviseSpecLabel: '修订后正文',
  reviseReasonLabel: '修订原因',
  reviseReasonPlaceholder: '说明本次修订的背景与变更点...',
  reviseAffectedTasksHeading: '需要重开复核的关联任务',
  reviseAffectedTasksHint:
    '仅勾选的关联任务会升级到新版本并变为“待复核”；全部不选（[]）将明确保留所有任务的原有版本。',
  selectAllTasks: '全选',
  clearAllTasks: '全部取消（保留原版本）',
  noRequirementTasksToReopen:
    '该需求下暂无已加载的关联任务。提交修订将发送空列表（[]）。',
  unloadedTasksNotice:
    '服务端还有更多项目任务未加载。建议先加载更多任务，避免遗漏更早关联的任务。',
  submitRevision: '提交修订',
  submittingRevision: '正在提交修订...',

  // 409 Revision conflict recovery
  revisionConflictTitle: '修订冲突 — 已有更新版本',
  revisionConflictDescription:
    '在你编辑期间，该需求已保存了更新版本。你草拟的正文、修订原因与受影响任务勾选已完整保留。',
  loadLatestVersion: '加载最新版本',
  loadingLatestVersion: '正在加载最新版本...',
  latestServerVersionLabel: '服务端最新版本',
  rebaseDraftButton: '将草稿变基到',
  rebaseDraftHint:
    '请先查看上方最新版本，确认无误后将保留的草稿变基到新基线并重新提交。',

  // Mobile, dialogs & accessibility
  openProjectsDrawerAria: '打开项目列表',
  closeProjectsDrawerAria: '关闭项目列表',
  projectsDrawerTitle: '项目列表',
  closeDialogAria: '关闭弹窗',
  toggleThemeAria: '切换深浅主题',
  toggleLanguageAria: '切换界面语言',
  backToProjects: '项目',
  overviewTab: '概览',
  requirementsTab: '需求',
  tasksTab: '任务',
  themeLight: '浅色',
  themeDark: '深色',
  languageLabel: '语言',

  // Backend error messages keyed by ProjectWorkErrorCode
  errors: {
    BAD_REQUEST: '请求格式无效，无法被服务器解析。',
    BAD_PROJECT: '请提供有效的项目名称、机器以及规范的绝对目录路径。',
    PROJECT_DIRECTORY_UNAVAILABLE:
      '所选目录不在服务器记录的该机器已报告目录列表中。',
    BAD_REQUIREMENT: '请填写非空且未超限的需求标题与需求正文。',
    BAD_CURSOR: '分页游标无效，请刷新页面后重试。',
    BAD_REVISION: '请提供有效的基线版本、需求正文、修订原因以及明确的受影响任务列表。',
    BAD_TASK: '请填写非空且未超限的任务标题与任务目标。',
    NOT_FOUND: '未找到对应的项目、需求、任务或机器。',
    PROJECT_ARCHIVED: '该项目已归档且为只读状态，不能再保存新变更。',
    REVISION_CONFLICT: '该需求已有更新版本。请加载最新版本并将草稿变基后再提交。',
    STORE_ERROR: '项目工作数据暂时无法读取或保存，请稍后重试。',
    UNAUTHORIZED: '当前登录状态已失效，请重新登录后继续。',
    NETWORK_ERROR: '无法连接到 ProofBuddy Hub，请检查网络后重试。',
    UNKNOWN_ERROR: '处理请求时发生未知错误，请重试。',
  },

  // Client validation messages keyed by ProjectWorkValidationCode
  validation: {
    PROJECT_NAME_REQUIRED: '请填写项目名称。',
    PROJECT_NAME_TOO_LONG: '项目名称不能超过 480 个 UTF-8 字节。',
    PROJECT_DESCRIPTION_TOO_LONG: '项目说明不能超过 32,768 个 UTF-8 字节。',
    PROJECT_MACHINE_REQUIRED: '请选择项目绑定的机器。',
    PROJECT_DIRECTORY_REQUIRED: '请选择项目绑定的已报告目录。',
    PROJECT_DIRECTORY_INVALID: '项目目录必须是规范的绝对路径。',
    PROJECT_DIRECTORY_UNAVAILABLE: '请从所选机器已上报的目录中选择。',
    REQUIREMENT_TITLE_REQUIRED: '请填写需求标题。',
    REQUIREMENT_TITLE_TOO_LONG: '需求标题不能超过 480 个 UTF-8 字节。',
    REQUIREMENT_SPEC_REQUIRED: '请填写需求正文。',
    REQUIREMENT_SPEC_TOO_LONG: '需求正文不能超过 32,768 个 UTF-8 字节。',
    REVISION_BASE_VERSION_INVALID: '基线版本必须为正整数。',
    REVISION_SPEC_REQUIRED: '请填写修订后的需求正文。',
    REVISION_SPEC_TOO_LONG: '修订后的需求正文不能超过 32,768 个 UTF-8 字节。',
    REVISION_REASON_REQUIRED: '请填写修订原因。',
    REVISION_REASON_TOO_LONG: '修订原因不能超过 2,560 个 UTF-8 字节。',
    REVISION_AFFECTED_TASKS_INVALID: '受影响任务列表格式无效。',
    REVISION_AFFECTED_TASKS_TOO_MANY: '单次修订最多选择 500 个受影响任务。',
    REVISION_AFFECTED_TASKS_DUPLICATE: '受影响任务列表中不能包含重复任务。',
    REVISION_AFFECTED_TASK_UNRELATED: '仅可选择关联到当前需求的任务。',
    TASK_TITLE_REQUIRED: '请填写任务标题。',
    TASK_TITLE_TOO_LONG: '任务标题不能超过 480 个 UTF-8 字节。',
    TASK_GOAL_REQUIRED: '请填写任务目标。',
    TASK_GOAL_TOO_LONG: '任务目标不能超过 32,768 个 UTF-8 字节。',
  },
};

export const projectWorkText: Record<'en' | 'zh', ProjectWorkText> = { en, zh };

function lookupCodeMessage(code: string | undefined, wt: ProjectWorkText): string | null {
  if (!code) return null;
  const normalized = code.trim();
  if (!normalized) return null;
  if (normalized === 'INVALID_TOKEN' || normalized === 'UNAUTHORIZED') {
    return wt.errors.UNAUTHORIZED;
  }
  const errorsMap = wt.errors as Record<string, string | undefined>;
  if (errorsMap[normalized]) {
    return errorsMap[normalized]!;
  }
  const validationMap = wt.validation as Record<string, string | undefined>;
  if (validationMap[normalized]) {
    return validationMap[normalized]!;
  }
  return null;
}

export function describeProjectWorkValidation(
  code: string | null | undefined,
  wt: ProjectWorkText,
): string | null {
  if (!code) return null;
  const validationMap = wt.validation as Record<string, string | undefined>;
  return validationMap[code] ?? code;
}

export function describeProjectWorkError(err: unknown, wt: ProjectWorkText): string {
  if (typeof err === 'string') {
    return lookupCodeMessage(err, wt) ?? (err.trim() || wt.errors.UNKNOWN_ERROR);
  }

  if (err instanceof ProjectWorkApiError) {
    const mapped = lookupCodeMessage(err.code, wt);
    if (mapped) return mapped;
    if (err.status === 401) return wt.errors.UNAUTHORIZED;
    if (err.status === 404) return wt.errors.NOT_FOUND;
    if (err.status >= 500) return wt.errors.STORE_ERROR;
    return err.message.trim() || wt.errors.UNKNOWN_ERROR;
  }

  if (err && typeof err === 'object') {
    const candidate = err as { code?: unknown; status?: unknown; message?: unknown; name?: unknown };
    if (typeof candidate.code === 'string') {
      const mapped = lookupCodeMessage(candidate.code, wt);
      if (mapped) return mapped;
    }
    if (typeof candidate.status === 'number') {
      if (candidate.status === 401) return wt.errors.UNAUTHORIZED;
      if (candidate.status === 404) return wt.errors.NOT_FOUND;
      if (candidate.status >= 500) return wt.errors.STORE_ERROR;
    }
    if (candidate.name === 'TypeError' && typeof candidate.message === 'string' && /fetch|network/i.test(candidate.message)) {
      return wt.errors.NETWORK_ERROR;
    }
    if (typeof candidate.message === 'string' && candidate.message.trim()) {
      return candidate.message.trim();
    }
  }

  return wt.errors.UNKNOWN_ERROR;
}
