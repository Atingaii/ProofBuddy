import {
  ProjectWorkApiError,
  extractKnowledgeReviewErrorCode,
  isKnowledgeReviewUnsupportedError,
  type KnowledgeReviewApprovalValidationCode,
  type KnowledgeReviewPolicyValidationCode,
  type KnowledgeReviewProposalBucket,
  type KnowledgeReviewProposalState,
  type KnowledgeReviewSweepState,
} from './knowledgeReview';

export type KnowledgeReviewErrorKey =
  | 'BAD_KNOWLEDGE_REVIEW_POLICY'
  | 'KNOWLEDGE_REVIEW_POLICY_CHANGED'
  | 'BAD_KNOWLEDGE'
  | 'KNOWLEDGE_REVIEW_STALE'
  | 'KNOWLEDGE_REVIEW_DECIDED'
  | 'PROJECT_ARCHIVED'
  | 'NOT_FOUND'
  | 'BAD_REQUEST'
  | 'INVALID_KNOWLEDGE_REVIEW_RESPONSE'
  | 'STORE_ERROR'
  | 'UNAUTHORIZED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

const en = {
  // Settings -> Automation section header & shared actions
  sectionTitle: 'Scheduled Knowledge Review',
  sectionSubtitle:
    'Periodically scan approved project knowledge whose source requirement has moved to a newer revision, and queue proposals for explicit owner review in Action Inbox.',
  refresh: 'Refresh',
  refreshing: 'Refreshing...',
  loading: 'Loading scheduled knowledge review...',
  retry: 'Retry',
  dismiss: 'Dismiss',
  loadMore: 'Load more',
  loadingMore: 'Loading...',
  close: 'Close',
  back: 'Back',
  openProjectWork: 'Open Project Work',
  openAutomationSettings: 'Open Automation Settings',

  // Project selector (Settings -> Automation)
  projectSelectorLabel: 'Project',
  projectSelectorPlaceholder: 'Select a project...',
  loadingProjects: 'Loading projects...',
  loadMoreProjects: 'Load more projects',
  emptyProjectsTitle: 'No projects yet',
  emptyProjectsDescription:
    'Create a project in Project Work first to configure scheduled knowledge review and inspect sweep history.',
  projectActiveBadge: 'Active',
  projectArchivedBadge: 'Archived',
  selectProjectPrompt:
    'Select a project to inspect or configure its scheduled knowledge review policy, sweep receipts, and proposal history.',

  // Policy status badges & controls
  policyHeading: 'Review schedule policy',
  policyRevisionLabel: 'Policy revision',
  policyRevisionValue: 'rev {revision}',
  statusEnabled: 'Enabled',
  statusDisabled: 'Disabled',
  statusLoading: 'Loading policy...',
  statusUnknown: 'Unconfirmed',
  statusUnsupported: 'Unavailable on this Hub',
  statusArchived: 'Archived (read-only)',
  statusError: 'Refresh required',
  enabledToggleLabel: 'Enable scheduled knowledge review',
  enabledToggleHint:
    'Disabled by default. Enabling starts counting from the save timestamp and runs read-only scans of approved knowledge entries with same-project requirement sources.',
  intervalLabel: 'Scan interval (UTC seconds)',
  intervalPresetsLabel: 'Presets',
  intervalPresetDay: '{days}d',
  intervalCustomPlaceholder: '86400 to 2592000',
  intervalRangeHint: 'Allowed range: 86,400 to 2,592,000 UTC seconds (1 to 30 days).',
  intervalPreviewLabel: 'Effective cadence',
  nextAtLabel: 'Next scheduled scan (UTC)',
  nextAtNotScheduled: 'Not scheduled (disabled)',
  dispatchPauseNote:
    'Pausing project dispatch suspends new scheduled scans, while existing proposals remain reviewable. Changing the interval or disabling ends an active scan cleanly.',
  unsavedChangesBadge: 'Unsaved changes',
  savePolicyButton: 'Save policy',
  savingPolicyButton: 'Saving...',
  resetPolicyButton: 'Reset changes',
  savedScheduleNotice: 'Saved policy revision {revision}. Next scheduled scan: {nextAt}.',
  savedDisabledNotice: 'Saved policy revision {revision}. Scheduled knowledge review is disabled.',

  // Policy conflict, uncertain retry, archived, unavailable, malformed notices
  conflictTitle: 'Review policy changed elsewhere',
  conflictDescription:
    'Another tab or session updated this project policy before your save completed. The latest confirmed policy is loaded below; review it before saving again.',
  conflictRefetchFailedTitle: 'Review policy changed and could not be reloaded',
  conflictRefetchFailedDescription:
    'Your previous policy revision is outdated and cannot be submitted again. Refresh to load the current policy revision.',
  uncertainPolicyTitle: 'Policy save outcome uncertain',
  uncertainPolicyDescription:
    'The update may have reached ProofBuddy Hub before the connection failed. Retry the exact captured policy update or refresh to confirm the saved policy.',
  uncertainPolicyDraftChangedNote:
    'Your form inputs now differ from the captured policy update. Retry the exact captured update or refresh first before submitting a new policy change.',
  retryPolicyUpdateButton: 'Retry exact update',
  retryingPolicyUpdateButton: 'Retrying...',
  archivedReadOnlyTitle: 'Project is archived — read-only history',
  archivedReadOnlyDescription:
    'Scheduled scans, policy edits, approvals, and rejections are disabled for archived projects. Historical sweep receipts, proposals, and decisions remain readable.',
  unsupportedTitle: 'Scheduled knowledge review is unavailable on this Hub',
  unsupportedDescription:
    'This Hub version does not expose the scheduled knowledge review endpoints yet. Upgrade ProofBuddy Hub to manage scheduled knowledge review.',
  notFoundTitle: 'Scheduled knowledge review is not available for this project',
  notFoundDescription:
    'Either scheduled knowledge review is not enabled for your account rollout, or the selected project could not be found.',
  malformedResponseTitle: 'Unexpected response from ProofBuddy Hub',
  malformedResponseDescription:
    'ProofBuddy Hub returned an invalid knowledge review payload. Refresh to confirm server state before retrying.',

  // Sweep receipts & states
  sweepsHeading: 'Sweep receipts',
  sweepsSubtitle:
    'Bounded read-only scan receipts recording policy revision, UTC schedule slot, progress, and newly queued proposals.',
  emptySweepsTitle: 'No sweep receipts yet',
  emptySweepsDescription:
    'Sweep receipts appear here after the policy is enabled and its scheduled UTC slot becomes due.',
  loadMoreSweeps: 'Load more receipts',
  sweepIdLabel: 'Sweep',
  sweepPolicyRevisionLabel: 'Policy rev',
  sweepScheduledAtLabel: 'Scheduled (UTC)',
  sweepStartedAtLabel: 'Started (UTC)',
  sweepFinishedAtLabel: 'Finished (UTC)',
  sweepInProgressValue: 'In progress',
  sweepScannedLabel: 'Scanned',
  sweepCreatedLabel: 'New proposals',
  sweepStateLabel: 'State',
  sweepCountsSummary: '{scanned} scanned · {created} proposals',
  sweepStates: {
    scanning: 'Scanning',
    completed: 'Completed',
    canceled: 'Canceled',
  } satisfies Record<KnowledgeReviewSweepState, string>,

  // Proposal history & buckets
  proposalsHeading: 'Proposal & decision history',
  proposalsSubtitle:
    'Every review proposal created for this project, including current pending items, superseded baselines, approvals, and rejections.',
  emptyProposalsTitle: 'No review proposals yet',
  emptyProposalsDescription:
    'When a sweep finds approved project knowledge whose source requirement has a newer revision, a reviewable proposal appears here and in Action Inbox.',
  emptyFilteredProposalsTitle: 'No proposals match this filter',
  emptyFilteredProposalsDescription:
    'Switch status filters to inspect other knowledge review proposals for this project.',
  loadMoreProposals: 'Load more proposals',
  filterAll: 'All',
  proposalBuckets: {
    pending_current: 'Ready to review',
    pending_stale: 'Superseded baseline',
    approved: 'Approved',
    rejected: 'Rejected',
  } satisfies Record<KnowledgeReviewProposalBucket, string>,
  proposalStates: {
    pending: 'Pending',
    approved: 'Approved',
    rejected: 'Rejected',
  } satisfies Record<KnowledgeReviewProposalState, string>,

  // Proposal metadata & Inbox card copy
  inboxBadge: 'Knowledge review',
  inboxDriftTag: 'Requirement updated',
  inboxReviewAction: 'Review proposal',
  inboxInspectAction: 'Inspect details',
  proposalLabel: 'Proposal',
  projectLabel: 'Project',
  entryLabel: 'Knowledge entry',
  baseVersionLabel: 'Approved baseline',
  requirementLabel: 'Source requirement',
  sourceRevisionLabel: 'Linked revision',
  targetRevisionLabel: 'Target revision',
  revisionTransition: 'v{sourceVersion} → v{targetVersion}',
  versionTag: 'v{version}',
  sweepLabel: 'Sweep',
  createdAtLabel: 'Detected (UTC)',
  decidedAtLabel: 'Decided (UTC)',
  appliedVersionLabel: 'Published version',
  currentBadge: 'Current baseline',
  staleBadge: 'Stale baseline',
  untitledProject: 'Untitled project',
  untitledEntry: 'Untitled knowledge entry',

  // Inbox detail & decision UI
  detailHeading: 'Knowledge Review Proposal',
  detailSubtitle:
    'Compare the previously approved knowledge against the original and updated requirement revisions, then explicitly approve updated text or reject the proposal.',
  loadingDetails: 'Loading proposal evidence...',
  reloadDetailsButton: 'Reload details',
  provenanceHeading: 'Proposal provenance',
  oldKnowledgeHeading: 'Previously approved knowledge',
  oldKnowledgeTitleLabel: 'Approved title',
  oldKnowledgeBodyLabel: 'Approved body',
  oldKnowledgeApprovedAtLabel: 'Approved (UTC)',
  oldKnowledgeCreatedAtLabel: 'Created (UTC)',
  oldKnowledgeWithdrawnBadge: 'Withdrawn',
  sourceRequirementHeading: 'Source requirement revision',
  targetRequirementHeading: 'Target requirement revision',
  emptySpecificationText: '(Empty specification)',

  // Decision state banners
  pendingCurrentBannerTitle: 'Explicit owner review required',
  pendingCurrentBannerDescription:
    'Review the requirement changes below and submit your confirmed title and body to publish the next approved knowledge version, or explicitly reject this proposal.',
  nextApprovedVersionHint:
    'Approving publishes v{version} linked to requirement v{targetVersion}. Only subsequent search and task snapshots use it.',
  pendingStaleBannerTitle: 'Proposal baseline is no longer current',
  pendingStaleBannerDescription:
    'The knowledge entry, its draft state, or the source requirement changed after this proposal was created. Approval is disabled; you may still explicitly reject this superseded proposal on an active project.',
  approvedBannerTitle: 'Approved and published',
  approvedBannerDescription:
    'Published as knowledge v{appliedVersion} on {decidedAt}. Only subsequent search and task snapshots use the new version; earlier snapshots stay unchanged.',
  rejectedBannerTitle: 'Proposal rejected',
  rejectedBannerDescription:
    'Rejected on {decidedAt}. No new knowledge version was created.',
  archivedDecisionBannerTitle: 'Archived project — decisions disabled',
  archivedDecisionBannerDescription:
    'This project is archived and read-only. You can inspect the proposal evidence and recorded decision, but approving and rejecting are disabled.',

  // Editable approval form & actions
  editorHeading: 'Confirmed knowledge update',
  titleLabel: 'Knowledge title',
  titlePlaceholder: 'Enter the confirmed title for the next approved knowledge version...',
  titleLimitHint: 'Maximum 480 UTF-8 bytes.',
  bodyLabel: 'Knowledge body',
  bodyPlaceholder:
    'Edit and confirm the updated knowledge text reflecting the newer requirement revision...',
  bodyLimitHint: 'Maximum 32,768 UTF-8 bytes.',
  bytesCounter: '{used} / {max} bytes',
  dirtyBadge: 'Edited',
  resetToBaselineButton: 'Reset to approved baseline',
  approveButton: 'Approve updated knowledge',
  approvingButton: 'Approving...',
  rejectButton: 'Reject proposal',
  rejectingButton: 'Rejecting...',
  rejectStaleButton: 'Reject stale proposal',
  approveBlockedStaleHint:
    'Approval is disabled because this proposal baseline is no longer current.',
  approvedAsVersionLabel: 'Approved as v{version}',
  approvedSuccessNotice: 'Approved and published knowledge v{version}.',
  rejectedSuccessNotice: 'Proposal rejected. No new knowledge version was created.',

  // Decision error recovery notices (stale, decided, uncertain replay, not found)
  uncertainApproveTitle: 'Approval outcome uncertain — exact submission retained',
  uncertainApproveDescription:
    'The approval request may have reached ProofBuddy Hub before the connection dropped. Retry the exact captured title and body for idempotent recovery, or reload the proposal to verify server state.',
  uncertainApproveDraftChangedNote:
    'Your editor text now differs from the captured approval attempt. Retrying sends the exact captured title and body to replay safely without triggering a conflict; reload first to check whether the earlier submission succeeded.',
  retryApproveButton: 'Retry exact approval',
  uncertainRejectTitle: 'Rejection outcome uncertain',
  uncertainRejectDescription:
    'The rejection request may have reached ProofBuddy Hub before the connection dropped. Retry rejecting idempotently, or reload the proposal to confirm server state.',
  retryRejectButton: 'Retry rejection',
  staleConflictTitle: 'Baseline changed before approval',
  staleConflictDescription:
    'The underlying knowledge entry or requirement moved ahead before your approval completed. Reload the proposal to inspect the current state.',
  decidedConflictTitle: 'Proposal already decided differently',
  decidedConflictDescription:
    'This proposal already has a different decision or different approved content recorded on the server. Reload to inspect the persisted outcome.',
  proposalNotFoundTitle: 'Proposal not found',
  proposalNotFoundDescription:
    'This knowledge review proposal could not be found or is no longer accessible for your account.',

  // Client-side validation messages
  policyValidation: {
    KNOWLEDGE_REVIEW_ENABLED_INVALID: 'Choose whether scheduled knowledge review is enabled.',
    KNOWLEDGE_REVIEW_EXPECTED_REVISION_INVALID:
      'Policy revision must be a positive integer. Refresh the policy before saving.',
    KNOWLEDGE_REVIEW_INTERVAL_INVALID: 'Scan interval must be a whole number of UTC seconds.',
    KNOWLEDGE_REVIEW_INTERVAL_OUT_OF_RANGE:
      'Scan interval must be between 86,400 and 2,592,000 UTC seconds (1 to 30 days).',
  } satisfies Record<KnowledgeReviewPolicyValidationCode, string>,

  approvalValidation: {
    KNOWLEDGE_REVIEW_TITLE_REQUIRED: 'Enter a knowledge title before approving.',
    KNOWLEDGE_REVIEW_TITLE_TOO_LONG: 'Knowledge title must be at most 480 UTF-8 bytes.',
    KNOWLEDGE_REVIEW_BODY_REQUIRED: 'Enter the confirmed knowledge body before approving.',
    KNOWLEDGE_REVIEW_BODY_TOO_LONG: 'Knowledge body must be at most 32,768 UTF-8 bytes.',
  } satisfies Record<KnowledgeReviewApprovalValidationCode, string>,

  // Exhaustive backend HTTP & transport error descriptions
  errors: {
    BAD_KNOWLEDGE_REVIEW_POLICY:
      'Invalid review policy request. Supply an enabled toggle, a valid policy revision, and an interval between 86,400 and 2,592,000 UTC seconds.',
    KNOWLEDGE_REVIEW_POLICY_CHANGED:
      'The review policy was updated elsewhere. Reload the latest policy revision before saving again.',
    BAD_KNOWLEDGE:
      'Supply a non-empty knowledge title (at most 480 UTF-8 bytes) and body (at most 32,768 UTF-8 bytes).',
    KNOWLEDGE_REVIEW_STALE:
      'This proposal baseline is no longer current because the knowledge entry or requirement changed. Refresh to check the latest state or reject the stale proposal.',
    KNOWLEDGE_REVIEW_DECIDED:
      'This proposal already has a different decision or different approved content on the server. Reload to view the persisted decision.',
    PROJECT_ARCHIVED:
      'This project is archived and read-only. Policy changes, approvals, and rejections are disabled.',
    NOT_FOUND:
      'The requested project, knowledge review capability, or proposal was not found.',
    BAD_REQUEST: 'The request payload was rejected by ProofBuddy Hub.',
    INVALID_KNOWLEDGE_REVIEW_RESPONSE:
      'ProofBuddy Hub returned an invalid or unexpected knowledge review response. Refresh and verify server state before retrying.',
    STORE_ERROR:
      'ProofBuddy Hub could not read or save knowledge review data right now. Please retry.',
    UNAUTHORIZED: 'Your session is not authenticated. Sign in again to continue.',
    NETWORK_ERROR: 'Unable to reach ProofBuddy Hub. Check your network connection and retry.',
    UNKNOWN_ERROR: 'An unexpected error occurred while processing the knowledge review request.',
  } satisfies Record<KnowledgeReviewErrorKey, string>,
};

export type KnowledgeReviewText = typeof en;

const zh: KnowledgeReviewText = {
  // Settings -> Automation section header & shared actions
  sectionTitle: '项目知识定时复核',
  sectionSubtitle:
    '按计划只读扫描来源需求已更新的已批准项目知识，并将可核对的提案放入待办收件箱等待所有者显式确认。',
  refresh: '刷新',
  refreshing: '刷新中...',
  loading: '正在加载定时知识复核...',
  retry: '重试',
  dismiss: '关闭提示',
  loadMore: '加载更多',
  loadingMore: '加载中...',
  close: '关闭',
  back: '返回',
  openProjectWork: '前往项目工作',
  openAutomationSettings: '前往自动化设置',

  // Project selector (Settings -> Automation)
  projectSelectorLabel: '项目',
  projectSelectorPlaceholder: '请选择项目...',
  loadingProjects: '正在加载项目列表...',
  loadMoreProjects: '加载更多项目',
  emptyProjectsTitle: '暂无项目',
  emptyProjectsDescription:
    '请先在项目工作中创建项目，然后在此配置项目知识定时复核计划并查看扫描回执。',
  projectActiveBadge: '活跃',
  projectArchivedBadge: '已归档',
  selectProjectPrompt:
    '请选择一个项目以查看或配置定时知识复核计划、扫描回执与提案历史。',

  // Policy status badges & controls
  policyHeading: '复核计划策略',
  policyRevisionLabel: '策略修订号',
  policyRevisionValue: '修订 {revision}',
  statusEnabled: '已启用',
  statusDisabled: '已停用',
  statusLoading: '正在加载策略...',
  statusUnknown: '未确认',
  statusUnsupported: '当前 Hub 不支持',
  statusArchived: '已归档（只读）',
  statusError: '需要刷新',
  enabledToggleLabel: '启用项目知识定时复核',
  enabledToggleHint:
    '默认关闭。首次启用后从保存时间开始计时，按批次只读扫描带同项目需求来源的已批准知识条目。',
  intervalLabel: '扫描间隔（UTC 秒）',
  intervalPresetsLabel: '快捷周期',
  intervalPresetDay: '{days} 天',
  intervalCustomPlaceholder: '86400 至 2592000',
  intervalRangeHint: '允许范围：86,400 至 2,592,000 UTC 秒（1 至 30 天）。',
  intervalPreviewLabel: '实际周期',
  nextAtLabel: '下次计划扫描（UTC）',
  nextAtNotScheduled: '未排期（已停用）',
  dispatchPauseNote:
    '暂停项目派发会挂起新的计划扫描，已有提案仍可正常审阅决定；修改间隔或停用计划会正常结束已开始的扫描。',
  unsavedChangesBadge: '有未保存更改',
  savePolicyButton: '保存策略',
  savingPolicyButton: '正在保存...',
  resetPolicyButton: '还原更改',
  savedScheduleNotice: '已保存策略修订 {revision}，下次计划扫描：{nextAt}。',
  savedDisabledNotice: '已保存策略修订 {revision}，定时知识复核已停用。',

  // Policy conflict, uncertain retry, archived, unavailable, malformed notices
  conflictTitle: '复核策略已在别处变更',
  conflictDescription:
    '在你的保存完成前，其他标签页或会话已更新了该项目的复核策略。下方已刷新为最新确认策略，请核对后再决定是否重新保存。',
  conflictRefetchFailedTitle: '复核策略已变更，且拉取最新状态失败',
  conflictRefetchFailedDescription:
    '先前的策略修订号已过期且不能再次提交。请点击刷新以加载最新策略修订号。',
  uncertainPolicyTitle: '策略保存结果尚未确认',
  uncertainPolicyDescription:
    '请求可能在连接中断前已到达 ProofBuddy Hub。可使用完全相同的原更新内容重试，或刷新确认服务端已保存的策略。',
  uncertainPolicyDraftChangedNote:
    '当前表单值与先前捕获的策略更新不同。请先重试已捕获的更新或刷新核对服务端状态，再提交新的策略修改。',
  retryPolicyUpdateButton: '重试原策略更新',
  retryingPolicyUpdateButton: '正在重试...',
  archivedReadOnlyTitle: '项目已归档 — 仅可查看历史',
  archivedReadOnlyDescription:
    '归档项目已禁止计划扫描、策略修改、批准与拒绝操作。历史扫描回执、提案记录与决定仍完整可读。',
  unsupportedTitle: '当前 Hub 暂不支持项目知识定时复核',
  unsupportedDescription:
    '当前 Hub 版本尚未提供定时知识复核接口。请升级 ProofBuddy Hub 后管理项目知识定时复核。',
  notFoundTitle: '当前项目不可使用定时知识复核',
  notFoundDescription:
    '你的账号尚未开启定时知识复核能力开关，或所选项目不存在。',
  malformedResponseTitle: 'ProofBuddy Hub 返回了格式异常的响应',
  malformedResponseDescription:
    '服务端返回了无效的定时知识复核数据结构。请先刷新核对服务端状态后再重试。',

  // Sweep receipts & states
  sweepsHeading: '扫描回执',
  sweepsSubtitle:
    '记录每次分批只读扫描所用的策略修订、UTC 到期槽、扫描进度与新增提案数量。',
  emptySweepsTitle: '暂无扫描回执',
  emptySweepsDescription:
    '启用复核计划并到达计划的 UTC 时间槽后，扫描回执会显示在此处。',
  loadMoreSweeps: '加载更多回执',
  sweepIdLabel: '回执编号',
  sweepPolicyRevisionLabel: '策略修订',
  sweepScheduledAtLabel: '计划槽位（UTC）',
  sweepStartedAtLabel: '开始时间（UTC）',
  sweepFinishedAtLabel: '结束时间（UTC）',
  sweepInProgressValue: '进行中',
  sweepScannedLabel: '已扫描',
  sweepCreatedLabel: '新增提案',
  sweepStateLabel: '状态',
  sweepCountsSummary: '扫描 {scanned} 条 · 新增 {created} 条提案',
  sweepStates: {
    scanning: '扫描中',
    completed: '已完成',
    canceled: '已取消',
  },

  // Proposal history & buckets
  proposalsHeading: '提案与决定历史',
  proposalsSubtitle:
    '展示该项目生成的全部复核提案，包括当前待审阅项、已过时基线、已批准与已拒绝记录。',
  emptyProposalsTitle: '暂无复核提案',
  emptyProposalsDescription:
    '当扫描发现已批准知识的来源需求已有更高修订版本时，可核对的复核提案会出现在此处与待办收件箱中。',
  emptyFilteredProposalsTitle: '没有符合当前筛选条件的提案',
  emptyFilteredProposalsDescription: '请切换状态筛选以查看该项目的其他知识复核提案。',
  loadMoreProposals: '加载更多提案',
  filterAll: '全部',
  proposalBuckets: {
    pending_current: '待审阅',
    pending_stale: '基线已过时',
    approved: '已批准',
    rejected: '已拒绝',
  },
  proposalStates: {
    pending: '待决定',
    approved: '已批准',
    rejected: '已拒绝',
  },

  // Proposal metadata & Inbox card copy
  inboxBadge: '知识复核',
  inboxDriftTag: '需求已更新',
  inboxReviewAction: '审阅提案',
  inboxInspectAction: '查看详情',
  proposalLabel: '提案',
  projectLabel: '项目',
  entryLabel: '知识条目',
  baseVersionLabel: '原批准基线',
  requirementLabel: '来源需求',
  sourceRevisionLabel: '原关联修订',
  targetRevisionLabel: '目标修订',
  revisionTransition: 'v{sourceVersion} → v{targetVersion}',
  versionTag: 'v{version}',
  sweepLabel: '发现回执',
  createdAtLabel: '发现时间（UTC）',
  decidedAtLabel: '决定时间（UTC）',
  appliedVersionLabel: '已发布版本',
  currentBadge: '当前基线',
  staleBadge: '过时基线',
  untitledProject: '未命名项目',
  untitledEntry: '未命名知识条目',

  // Inbox detail & decision UI
  detailHeading: '知识复核提案',
  detailSubtitle:
    '对照原批准知识正文与来源/目标需求修订，显式提交你确认后的新知识正文或拒绝该提案。',
  loadingDetails: '正在加载提案核对证据...',
  reloadDetailsButton: '重新加载详情',
  provenanceHeading: '提案来源信息',
  oldKnowledgeHeading: '原已批准知识',
  oldKnowledgeTitleLabel: '原批准标题',
  oldKnowledgeBodyLabel: '原批准正文',
  oldKnowledgeApprovedAtLabel: '批准时间（UTC）',
  oldKnowledgeCreatedAtLabel: '创建时间（UTC）',
  oldKnowledgeWithdrawnBadge: '已撤回',
  sourceRequirementHeading: '来源需求修订',
  targetRequirementHeading: '目标需求修订',
  emptySpecificationText: '（空说明）',

  // Decision state banners
  pendingCurrentBannerTitle: '需要所有者显式确认',
  pendingCurrentBannerDescription:
    '请核对下方需求修订差异，编辑并提交你确认后的知识标题与正文以发布下一版已批准知识，或显式拒绝该提案。',
  nextApprovedVersionHint:
    '批准后将发布 v{version}，并关联需求 v{targetVersion}。仅影响后续检索与任务快照。',
  pendingStaleBannerTitle: '该提案基线已不再是最新状态',
  pendingStaleBannerDescription:
    '在提案生成后，该知识条目、未批准草案或来源需求已发生变化，因此已禁止批准。若项目未归档，你仍可显式拒绝该过时提案。',
  approvedBannerTitle: '已批准并发布新版本',
  approvedBannerDescription:
    '已于 {decidedAt} 发布为知识版本 v{appliedVersion}。仅后续检索与任务快照使用新版本，历史快照保持不变。',
  rejectedBannerTitle: '提案已拒绝',
  rejectedBannerDescription: '已于 {decidedAt} 拒绝，未创建新的知识版本。',
  archivedDecisionBannerTitle: '项目已归档 — 已禁用决定操作',
  archivedDecisionBannerDescription:
    '该项目已归档且为只读状态。你仍可查看提案依据与已有决定，但批准与拒绝操作均已禁用。',

  // Editable approval form & actions
  editorHeading: '确认后的知识更新',
  titleLabel: '知识标题',
  titlePlaceholder: '输入确认后的下一版知识标题...',
  titleLimitHint: '最多 480 个 UTF-8 字节。',
  bodyLabel: '知识正文',
  bodyPlaceholder: '结合目标需求修订编辑并确认新的项目知识正文...',
  bodyLimitHint: '最多 32,768 个 UTF-8 字节。',
  bytesCounter: '{used} / {max} 字节',
  dirtyBadge: '已编辑',
  resetToBaselineButton: '还原为原批准版本',
  approveButton: '批准更新后的知识',
  approvingButton: '正在批准...',
  rejectButton: '拒绝提案',
  rejectingButton: '正在拒绝...',
  rejectStaleButton: '拒绝过时提案',
  approveBlockedStaleHint: '该提案基线已过时，已禁用批准操作。',
  approvedAsVersionLabel: '已批准为 v{version}',
  approvedSuccessNotice: '已批准并发布知识版本 v{version}。',
  rejectedSuccessNotice: '已拒绝该提案，未创建新的知识版本。',

  // Decision error recovery notices (stale, decided, uncertain replay, not found)
  uncertainApproveTitle: '批准结果尚未确认 — 已保留原提交内容',
  uncertainApproveDescription:
    '批准请求可能在断连前已到达 ProofBuddy Hub。点击下方重试完全相同的原标题和正文可幂等恢复结果，也可重新加载提案核对服务端状态。',
  uncertainApproveDraftChangedNote:
    '当前编辑框内容与先前捕获的批准提交不同。点击下方重试将发送原捕获的标题和正文以安全幂等重放，避免触发冲突；如需确认先前提交是否已生效，请先重新加载提案。',
  retryApproveButton: '重试原批准提交',
  uncertainRejectTitle: '拒绝结果尚未确认',
  uncertainRejectDescription:
    '拒绝请求可能在断连前已到达 ProofBuddy Hub。你可以幂等重试拒绝，或重新加载提案核对服务端状态。',
  retryRejectButton: '重试拒绝',
  staleConflictTitle: '批准前基线已变化',
  staleConflictDescription:
    '在你的批准完成前，原知识条目或来源需求已发生变更。请重新加载提案以查看当前状态。',
  decidedConflictTitle: '该提案已有不同的决定',
  decidedConflictDescription:
    '服务端已记录该提案的其他决定或不同的批准正文。请重新加载以查看已持久化的结果。',
  proposalNotFoundTitle: '未找到该复核提案',
  proposalNotFoundDescription: '无法找到该知识复核提案，或当前账号无权访问。',

  // Client-side validation messages
  policyValidation: {
    KNOWLEDGE_REVIEW_ENABLED_INVALID: '请选择是否启用项目知识定时复核。',
    KNOWLEDGE_REVIEW_EXPECTED_REVISION_INVALID: '策略修订号必须为正整数，请刷新策略后再保存。',
    KNOWLEDGE_REVIEW_INTERVAL_INVALID: '扫描间隔必须为整数 UTC 秒。',
    KNOWLEDGE_REVIEW_INTERVAL_OUT_OF_RANGE:
      '扫描间隔必须在 86,400 至 2,592,000 UTC 秒（1 至 30 天）之间。',
  },

  approvalValidation: {
    KNOWLEDGE_REVIEW_TITLE_REQUIRED: '批准前请输入知识标题。',
    KNOWLEDGE_REVIEW_TITLE_TOO_LONG: '知识标题不能超过 480 个 UTF-8 字节。',
    KNOWLEDGE_REVIEW_BODY_REQUIRED: '批准前请输入确认后的知识正文。',
    KNOWLEDGE_REVIEW_BODY_TOO_LONG: '知识正文不能超过 32,768 个 UTF-8 字节。',
  },

  // Exhaustive backend HTTP & transport error descriptions
  errors: {
    BAD_KNOWLEDGE_REVIEW_POLICY:
      '复核策略参数无效。请提供有效的启用状态、正整数策略修订号，以及 86,400 至 2,592,000 UTC 秒之间的扫描间隔。',
    KNOWLEDGE_REVIEW_POLICY_CHANGED:
      '复核策略已在其他标签页或会话中更新，请刷新最新策略修订号后再保存。',
    BAD_KNOWLEDGE:
      '请提供非空的知识标题（最多 480 个 UTF-8 字节）与正文（最多 32,768 个 UTF-8 字节）。',
    KNOWLEDGE_REVIEW_STALE:
      '该提案基线已过时（知识条目或需求已变更），无法批准。请刷新确认最新状态或显式拒绝该过时提案。',
    KNOWLEDGE_REVIEW_DECIDED:
      '该提案在服务端已有不同的决定或不同的已批准正文，请重新加载查看已持久化结果。',
    PROJECT_ARCHIVED: '该项目已归档且为只读状态，已禁止策略修改、批准与拒绝操作。',
    NOT_FOUND: '未找到对应的项目、定时知识复核能力或复核提案。',
    BAD_REQUEST: '请求格式无效，已被 ProofBuddy Hub 拒绝。',
    INVALID_KNOWLEDGE_REVIEW_RESPONSE:
      '从 ProofBuddy Hub 收到无效或异常的知识复核响应，请先刷新核对服务端状态后再重试。',
    STORE_ERROR: '服务端暂时无法读取或保存知识复核数据，请稍后重试。',
    UNAUTHORIZED: '当前登录状态已失效，请重新登录后继续。',
    NETWORK_ERROR: '无法连接到 ProofBuddy Hub，请检查网络后重试。',
    UNKNOWN_ERROR: '处理知识复核请求时发生未知错误，请重试。',
  },
};

export const knowledgeReviewText: Record<'en' | 'zh', KnowledgeReviewText> = {
  en,
  zh,
};

export function formatKnowledgeReviewText(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

export function describeKnowledgeReviewPolicyValidation(
  code: string | null | undefined,
  copy: KnowledgeReviewText,
): string | null {
  if (!code) return null;
  const validationMap = copy.policyValidation as Record<string, string | undefined>;
  return validationMap[code] ?? code;
}

export function describeKnowledgeReviewApprovalValidation(
  code: string | null | undefined,
  copy: KnowledgeReviewText,
): string | null {
  if (!code) return null;
  const validationMap = copy.approvalValidation as Record<string, string | undefined>;
  return validationMap[code] ?? code;
}

export function describeKnowledgeReviewSweepState(
  state: KnowledgeReviewSweepState | string,
  copy: KnowledgeReviewText,
): string {
  const statesMap = copy.sweepStates as Record<string, string | undefined>;
  return statesMap[state] ?? state;
}

export function describeKnowledgeReviewProposalBucket(
  bucket: KnowledgeReviewProposalBucket | string,
  copy: KnowledgeReviewText,
): string {
  const bucketsMap = copy.proposalBuckets as Record<string, string | undefined>;
  return bucketsMap[bucket] ?? bucket;
}

function describeKnowledgeReviewErrorInternal(
  err: unknown,
  copy: KnowledgeReviewText,
  mode: 'policy' | 'decision',
): string {
  if (isKnowledgeReviewUnsupportedError(err)) {
    return copy.unsupportedDescription;
  }

  const extractedCode = extractKnowledgeReviewErrorCode(err);
  if (extractedCode) {
    if (extractedCode === 'INVALID_TOKEN' || extractedCode === 'UNAUTHORIZED') {
      return copy.errors.UNAUTHORIZED;
    }
    const errorsMap = copy.errors as Record<string, string | undefined>;
    if (errorsMap[extractedCode]) {
      return errorsMap[extractedCode]!;
    }
    const validationMap = (
      mode === 'policy' ? copy.policyValidation : copy.approvalValidation
    ) as Record<string, string | undefined>;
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
    return describeKnowledgeReviewErrorInternal((err as { raw: unknown }).raw, copy, mode);
  }

  if (typeof err === 'string') {
    return err.trim() || copy.errors.UNKNOWN_ERROR;
  }

  if (err instanceof ProjectWorkApiError) {
    if (err.status === 401) return copy.errors.UNAUTHORIZED;
    if (err.status === 404) return copy.errors.NOT_FOUND;
    if (err.status === 409) {
      return mode === 'policy'
        ? copy.errors.KNOWLEDGE_REVIEW_POLICY_CHANGED
        : copy.errors.KNOWLEDGE_REVIEW_DECIDED;
    }
    if (err.status === 0) return copy.errors.NETWORK_ERROR;
    if (err.status >= 500) return copy.errors.STORE_ERROR;
    return err.message.trim() || copy.errors.UNKNOWN_ERROR;
  }

  if (err && typeof err === 'object') {
    const candidate = err as { status?: unknown; message?: unknown; name?: unknown };
    if (typeof candidate.status === 'number' && Number.isFinite(candidate.status)) {
      if (candidate.status === 401) return copy.errors.UNAUTHORIZED;
      if (candidate.status === 404) return copy.errors.NOT_FOUND;
      if (candidate.status === 409) {
        return mode === 'policy'
          ? copy.errors.KNOWLEDGE_REVIEW_POLICY_CHANGED
          : copy.errors.KNOWLEDGE_REVIEW_DECIDED;
      }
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

export function describeKnowledgeReviewPolicyError(
  err: unknown,
  copy: KnowledgeReviewText,
): string {
  return describeKnowledgeReviewErrorInternal(err, copy, 'policy');
}

export function describeKnowledgeReviewDecisionError(
  err: unknown,
  copy: KnowledgeReviewText,
): string {
  return describeKnowledgeReviewErrorInternal(err, copy, 'decision');
}
