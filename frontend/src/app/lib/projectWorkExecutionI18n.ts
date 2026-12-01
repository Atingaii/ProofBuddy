import {
  ProjectWorkApiError,
  type AssistantRouteState,
  type AssistantRuntimeAssessment,
  type DeliveryEvidenceClassification,
  type DeliveryEvidenceState,
  type DeliverySubmissionReadiness,
  type ProjectTaskCapabilityAssessment,
  type ProjectTaskExecutionValidationCode,
} from './projectTaskExecution';

export type ExecutionAssistantErrorKey =
  | 'PROJECT_TASK_REVISION_CHANGED'
  | 'PROJECT_TASK_REQUEST_CONFLICT'
  | 'BAD_PROJECT_TASK_REQUEST_ID'
  | 'PROJECT_TASK_RUNTIME_UNAVAILABLE'
  | 'PROJECT_TASK_HISTORY_MISSING'
  | 'PROJECT_TASK_CHANGED'
  | 'PROJECT_DIRECTORY_UNAVAILABLE'
  | 'PROJECT_PARTICIPANT_CONFLICT'
  | 'WORKSPACE_CONFLICT'
  | 'PROJECT_ARCHIVED'
  | 'BAD_DELIVERY'
  | 'PROJECT_DELIVERY_UNVERIFIED'
  | 'PROJECT_DELIVERY_STALE'
  | 'RUN_ACTIVE'
  | 'AGENT_OFFLINE'
  | 'BAD_AGENT'
  | 'BAD_COLLABORATION_TEMPLATE'
  | 'BAD_EXECUTION_MODE'
  | 'ORCHESTRATION_CAPABILITY_UNAVAILABLE'
  | 'VERIFICATION_CAPABILITY_UNAVAILABLE'
  | 'BAD_ASSISTANT_BINDING'
  | 'ASSISTANT_ALREADY_BOUND'
  | 'CHAT_RUNTIME_UNAVAILABLE'
  | 'BAD_ASSISTANT_ROUTE'
  | 'ASSISTANT_ROUTE_CONFLICT'
  | 'ASSISTANT_ROUTE_CLOSED'
  | 'ASSISTANT_ROUTE_UNCONFIRMED'
  | 'BAD_REQUEST'
  | 'BAD_CURSOR'
  | 'PROMPT_TOO_LARGE'
  | 'BAD_NATIVE_RECOVERY'
  | 'NATIVE_RECOVERY_UNAVAILABLE'
  | 'REQUEST_CONFLICT'
  | 'OPERATION_FAILED'
  | 'REVISION_CONFLICT'
  | 'NOT_FOUND'
  | 'STORE_ERROR'
  | 'UNAUTHORIZED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

const en = {
  // Surface & common
  surfaceAssistant: 'Assistant',
  refresh: 'Refresh',
  loading: 'Loading...',
  copy: 'Copy',
  copied: 'Copied',
  close: 'Close',
  backToTasks: 'Back to tasks',
  machineOnline: 'Online',
  machineOffline: 'Offline',
  machineUnavailable: 'Machine unavailable',

  // Work Task Execution Inspector
  taskExecutionTitle: 'Task Execution & Delivery',
  inspectTaskExecution: 'Inspect execution & delivery',
  closeTaskInspector: 'Close task execution inspector',
  copyTaskLink: 'Copy task link',
  openInOrchestration: 'Open in Orchestration',
  executionSectionHeading: 'Execution',
  taskRequirementVersionLabel: 'Current task version',
  standaloneVersionLabel: 'Standalone (v0)',
  boundRunIdLabel: 'Original run',
  runRequirementVersionLabel: 'Run last executed on',
  lastPromptSeqLabel: 'Last accepted prompt seq',
  noRunBoundYet: 'Not started yet — starting creates the task’s single durable run.',
  runStatusLabel: 'Run status',
  runStatus: {
    notStarted: 'Not started',
    queued: 'Queued',
    running: 'Running',
    canceling: 'Stopping',
    completed: 'Completed',
    failed: 'Failed',
    canceled: 'Canceled',
    missing: 'History missing',
  },

  // Drift & lifecycle state banners
  revisionDriftTitle: 'Requirement version updated since last run',
  revisionDriftDescription:
    'The task’s current requirement version is ahead of the version used in the last run. Continue explicitly from this task to adopt the current version on the same original run.',
  archivedReadOnlyTitle: 'Project is archived — read-only',
  archivedReadOnlyDescription:
    'Starting or continuing execution, submitting deliveries, and accepting deliveries are disabled. Existing run references and delivery evidence remain readable.',
  recoverableEmptyRunTitle: 'Bound run has no recorded prompt yet',
  recoverableEmptyRunDescription:
    'The task’s run was reserved before its first prompt was recorded. Retry below to reuse this same run ID and original template with your current instruction.',
  missingRunHistoryTitle: 'Saved run history is unavailable',
  missingRunHistoryDescription:
    'This task’s original orchestration run record is missing on the server. ProofBuddy will not silently create a replacement run.',
  activeRunBannerTitle: 'Run is currently active',
  activeRunBannerDescription:
    'Wait for the active run to finish before sending a follow-up from this task or submitting verified delivery evidence. Open the run in Orchestration to inspect live progress.',

  // Start / Continue Execution form
  startExecutionHeading: 'Start task execution',
  continueExecutionHeading: 'Continue on original run',
  recoverExecutionHeading: 'Recover initial bound run',
  startExecutionSubmit: 'Start execution',
  startingExecution: 'Starting...',
  continueExecutionSubmit: 'Continue execution',
  continuingExecution: 'Continuing...',
  recoverExecutionSubmit: 'Recover bound run',
  recoveringExecution: 'Recovering...',
  explicitVersionNotice: 'Explicitly targets current task requirement version',
  executionPromptLabel: 'Instruction',
  executionPromptOptionalLabel: 'Instruction (optional on first start)',
  executionPromptPlaceholderStart:
    'Leave blank to execute the saved task goal, or enter a specific initial instruction...',
  executionPromptPlaceholderContinue:
    'Describe the follow-up work or revisions to carry forward on this task’s original run...',
  executionPromptDefaultHint:
    'When left blank, ProofBuddy uses the task’s saved goal.',
  templateLabel: 'Collaboration template',
  templateStandardOption: 'Standard bounded collaboration (Claude + Codex)',
  templateThreeRuntimesOption:
    'Three-runtime collaboration (Claude + Codex + Antigravity reviewer)',
  templateThreeRuntimesDescription:
    'Runs Claude and Codex with an independent Antigravity reviewer under review-required browser approval.',
  templateLockedOnContinueHint:
    'Continuation always retains the original run’s collaboration template and participant configuration.',
  maxTurnsLabel: 'Max turns (1–12)',
  maxTurnsHint: 'Bounded turn budget per execution cycle (defaults to 2).',
  runUncertainTitle: 'Submission outcome uncertain — same request key retained',
  runUncertainDescription:
    'The request may have reached the server before the connection failed. Retry the exact captured request below to recover its receipt safely without dispatching a duplicate prompt, or edit your instruction to send a new request.',
  runUncertainVersionDriftedNote:
    'The task version refreshed since this attempt. Retrying the same key replays the exact captured version safely; submitting the edited form sends a new request key.',
  runRetrySameRequestButton: 'Retry same request',
  runRequestIdLabel: 'Request key',
  runReceiptLabel: 'Receipt prompt seq',

  // Honest machine capability readiness (Work Task Execution)
  capabilityHeading: 'Machine readiness',
  missingRuntimesLabel: 'Missing review-required runtimes',
  capabilityReasons: {
    ready: 'Machine is online with durable Project Tasks v2+ support and reported project directory.',
    machine_unavailable: 'The bound machine could not be found under your account.',
    machine_offline: 'The bound machine is offline. Reconnect its Bridge before running this task.',
    directory_unavailable:
      'This project’s directory is no longer in the machine’s reported directories. Reconnect the machine with this directory configured.',
    durable_runtime_unavailable:
      'This machine’s Bridge does not advertise durable Project Tasks v2+ support. Connect a Bridge that supports durable project tasks.',
    legacy_bridge_upgrade_required:
      'This machine is running a legacy Project Tasks v1 Bridge. Existing task and delivery history remain readable, but starting or continuing project task runs requires upgrading Bridge to v2+.',
    missing_orchestration_clis:
      'Both Claude and Codex orchestration runtimes must be available on this machine.',
    approval_mode_unavailable:
      'Browser approval is required for both Claude and Codex in review-required mode (or switch the machine to auto-execute / strict-workspace).',
  } satisfies Record<ProjectTaskCapabilityAssessment['baseOrchestrationReason'], string>,
  templateReasons: {
    ready:
      'Three-runtime template is ready (Claude, Codex, and Antigravity all support review-required browser approval).',
    machine_unavailable: 'Bound machine is unavailable.',
    machine_offline: 'Bound machine is offline.',
    durable_runtime_unavailable:
      'Three-runtime project task execution requires durable task graph and Project Tasks v2+ Bridge support.',
    template_not_advertised:
      'This machine’s Bridge does not advertise the three-runtime collaboration template (codex-claude-antigravity-v1).',
    runtime_review_approval_unavailable:
      'Three-runtime template requires Claude, Codex, and Antigravity to all run in review-required mode with browser approval enabled.',
  } satisfies Record<ProjectTaskCapabilityAssessment['templateThreeRuntimesReason'], string>,

  // Delivery Evidence & Acceptance
  deliverySectionHeading: 'Verified Delivery & Acceptance',
  submitDeliveryHeading: 'Submit verified delivery',
  deliveryHeadLabel: 'Server-verified Git commit SHA',
  deliveryHeadPlaceholder: 'Full 40-char SHA-1 or 64-char SHA-256 commit hash...',
  deliveryHeadHint:
    'Only the exact Git HEAD attested by the server for the latest completed prompt on this task’s current requirement version can be submitted.',
  deliveryCandidateUnsupportedTitle: 'Verified delivery evidence unavailable',
  deliveryCandidateNoneTitle: 'No verified delivery candidate ready',
  deliveryCandidateAlreadySubmitted: 'This server-verified commit has already been recorded below.',
  submitDeliveryButton: 'Submit delivery',
  submittingDelivery: 'Submitting...',
  deliverySubmitReadiness: {
    ready: 'Server attested a verified Git commit for the current completed prompt and requirement version. Ready to submit delivery.',
    project_archived: 'Project is archived and read-only; new deliveries cannot be submitted.',
    no_run: 'Start and complete an execution run before submitting a delivery.',
    run_not_completed: 'The task’s run must finish with status Completed before submitting delivery evidence.',
    no_prompt: 'No accepted task prompt has been recorded on this run yet.',
    revision_drift:
      'The task’s requirement version changed after the last run. Continue execution on the current version before submitting a delivery.',
    candidate_unsupported:
      'Verified delivery evidence is unavailable on this Hub version. Upgrade the Hub to inspect server-attested commits and submit deliveries.',
    no_verified_candidate:
      'No server-verified delivery candidate is available for the current completed run and requirement version.',
    candidate_stale:
      'The reported delivery candidate no longer matches the task’s latest prompt or requirement version. Refresh the task to reconcile.',
  } satisfies Record<DeliverySubmissionReadiness['reason'], string>,

  deliveryHistoryHeading: 'Delivery evidence history',
  noDeliveriesTitle: 'No verified deliveries yet',
  noDeliveriesDescription:
    'After the task’s execution finishes with a passing reviewer check, submit the verified full Git commit hash to record immutable delivery evidence.',
  loadMoreDeliveries: 'Load more deliveries',
  loadingDeliveries: 'Loading deliveries...',
  deliveryIdLabel: 'Delivery',
  deliveryCommitLabel: 'Git HEAD',
  deliverySourceDigestLabel: 'Source digest',
  deliveryRunIdLabel: 'Run',
  deliveryPromptSeqLabel: 'Prompt seq',
  deliveryEvidenceSeqLabel: 'Evidence seq',
  deliveryRequirementVersionLabel: 'Requirement version',
  deliveryCreatedAtLabel: 'Recorded',
  deliveryAcceptedAtLabel: 'Accepted',
  verifiedCommandsHeading: 'Verified reviewer commands',
  commandExitCodeLabel: 'Exit code',
  commandEventSeqLabel: 'Event seq',
  noVerifiedCommands: 'No command records attached.',
  deliveryStates: {
    current_accepted: 'Current · Accepted',
    current_ready: 'Current · Ready to accept',
    stale_revision: 'Superseded · Requirement changed',
    stale_prompt: 'Superseded · Newer prompt',
    stale_run: 'Superseded · Different run',
  } satisfies Record<DeliveryEvidenceState, string>,
  deliveryReasons: {
    current: 'Matches the task’s current run, prompt sequence, and requirement version.',
    project_archived: 'Matches the latest task evidence, but the project is archived and read-only.',
    requirement_version_changed:
      'Superseded because the task moved to a newer requirement version after this delivery was recorded.',
    run_version_mismatch:
      'Superseded because the task’s latest run version no longer matches this delivery’s requirement version.',
    superseded_prompt:
      'Superseded by a newer accepted prompt on this task’s run.',
    different_run:
      'Recorded against a different run than the task’s current bound run.',
  } satisfies Record<DeliveryEvidenceClassification['reason'], string>,
  acceptDeliveryButton: 'Accept delivery',
  acceptingDelivery: 'Accepting...',
  deliveryAcceptedBadge: 'Accepted',
  acceptDeliveryHint:
    'Explicitly accepting this current verified delivery marks the task as Accepted.',
  deliveryFocusedBadge: 'From Action Inbox',
  deliveryFocusedNotLoadedHint:
    'Linked delivery is not in the loaded page yet — load older deliveries to inspect it.',
  deliveryFocusedNotFoundHint:
    'Linked delivery was not found among this task’s loaded deliveries.',

  // Default Assistant (/workspace) & Structured Routes
  assistantPageTitle: 'Assistant',
  assistantPageSubtitle:
    'Your single persistent personal assistant conversation and explicit approval queue for structured project task route proposals.',
  assistantLoadFailedTitle: 'Unable to confirm Assistant status',
  assistantLoadFailedDescription:
    'ProofBuddy could not verify whether your default Assistant is already bound. Retry loading before setting up a new binding.',
  assistantRetryLoadButton: 'Retry',
  assistantRetryingLoad: 'Retrying...',
  assistantUnboundTitle: 'Set up your default Assistant',
  assistantUnboundDescription:
    'Bind your default Assistant to one of your machines. This creates one ordinary persistent chat session that retains its machine and native conversation thread until explicitly deleted.',
  assistantDeletedHint:
    'No default Assistant is currently bound. If you previously deleted its chat session, you can bind a new one below.',
  assistantMachineLabel: 'Machine',
  assistantMachinePlaceholder: 'Select a machine',
  assistantNoMachinesHint: 'No machines are enrolled under your account yet.',
  assistantRuntimeLabel: 'Chat runtime',
  assistantRuntimeDefaultOption: 'Default machine chat runtime',
  assistantRuntimeAntigravityOption: 'Antigravity (review-required)',
  assistantRuntimeOpenCodeOption: 'OpenCode (review-required)',
  assistantRuntimeDefaultOfflineHint:
    'Default runtime can be bound while the machine is offline; reconnect the machine before sending live messages.',
  assistantRuntimeReasons: {
    ready: 'Runtime is available for binding on the selected machine.',
    machine_unavailable: 'Select an enrolled machine under your account.',
    machine_offline:
      'This machine is offline. Online Bridge verification is required to bind this chat runtime.',
    runtime_unavailable:
      'This machine’s Bridge does not report this chat runtime as available.',
    approval_mode_unavailable:
      'This chat runtime requires review-required mode with browser approval enabled on the machine.',
  } satisfies Record<AssistantRuntimeAssessment['reason'], string>,
  bindAssistantButton: 'Bind Assistant',
  bindingAssistant: 'Binding...',

  assistantBoundBadge: 'Persistent Assistant',
  assistantSessionIdLabel: 'Session ID',
  assistantThreadIdLabel: 'Native thread',
  assistantThreadPending: 'Assigned after first turn',
  assistantRuntimeBadgeLabel: 'Runtime',
  assistantMachineLabelShort: 'Machine',
  openInChatButton: 'Open in Chat',
  refreshAssistantButton: 'Refresh',
  assistantImmutableBindingHint:
    'This Assistant keeps its original machine, runtime, and native conversation. Delete the session in Chat if you explicitly want to rebind.',

  assistantChatHeading: 'Assistant conversation',
  assistantChatPlaceholder: 'Ask your Assistant to inspect projects, discuss work, or draft a route proposal...',
  assistantChatEmptyTitle: 'Start talking with your Assistant',
  assistantChatEmptyDescription:
    'Messages here use your persistent Assistant chat session and stay in sync if you open the same session in Chat.',
  assistantChatOfflineHint:
    'The bound machine is offline. Conversation history remains readable; reconnect the machine to send new messages.',
  assistantChatSend: 'Send',
  assistantChatStop: 'Stop',
  assistantChatConnecting: 'Connecting...',
  assistantChatConnected: 'Connected',
  assistantChatDisconnected: 'Disconnected',
  assistantChatWaiting: 'Running...',

  routesHeading: 'Structured route proposals',
  routesSubtitle:
    'Review and explicitly approve or reject project task execution instructions proposed by your Assistant.',
  routeFilterAll: 'All',
  routeFilterPending: 'Pending',
  routeFilterApplied: 'Applied',
  routeFilterRejected: 'Rejected',
  routeStates: {
    pending: 'Pending approval',
    applied: 'Applied',
    rejected: 'Rejected',
  } satisfies Record<AssistantRouteState, string>,
  routeRequestIdLabel: 'Request ID',
  routeProjectLabel: 'Project',
  routeTaskLabel: 'Task',
  routeVersionLabel: 'Requirement version',
  routePromptLabel: 'Proposed instruction',
  routeRunIdLabel: 'Recorded run',
  routePromptSeqLabel: 'Prompt seq',
  routeCreatedAtLabel: 'Proposed',
  routeUpdatedAtLabel: 'Updated',
  routeOpenTaskButton: 'Open task',
  routeOpenRunButton: 'Open run',
  routeApplyButton: 'Approve & Apply',
  routeApplying: 'Applying...',
  routeRejectButton: 'Reject',
  routeRejecting: 'Rejecting...',
  routePendingApprovalHint:
    'Approving applies this exact instruction once to the target task only if its requirement version still matches.',
  routeAppliedSummaryHint:
    'Approved and recorded on the task’s run. Re-applying is idempotent and never dispatches a duplicate prompt.',
  routeRejectedSummaryHint: 'Rejected and closed without starting or continuing any run.',
  routesEmptyTitle: 'No route proposals yet',
  routesEmptyDescription:
    'When your Assistant calls MCP tool proofbridge_propose_project_route, the proposed task instruction appears here for your explicit approval. Proposals never execute automatically.',
  routesNoFilterMatches: 'No loaded route proposals match this filter.',
  loadMoreRoutes: 'Load more proposals',
  loadingRoutes: 'Loading proposals...',

  // Exhaustive backend error copy keyed by Go error code (never use "Agent" in user copy)
  errors: {
    PROJECT_TASK_REVISION_CHANGED:
      'This task’s requirement version changed. Reload the task and explicitly submit against its current requirement version.',
    PROJECT_TASK_REQUEST_CONFLICT:
      'This submission key was already used with a different instruction, template, or requirement version. Review the refreshed task scope and submit as a new request.',
    BAD_PROJECT_TASK_REQUEST_ID:
      'The submission request key must be a non-empty string of at most 128 bytes.',
    PROJECT_TASK_RUNTIME_UNAVAILABLE:
      'The bound machine’s Bridge does not support durable Project Tasks v2+. Upgrade and reconnect Bridge before running this task.',
    PROJECT_TASK_HISTORY_MISSING:
      'This task’s saved orchestration run record is missing on the server, so execution cannot continue automatically.',
    PROJECT_TASK_CHANGED:
      'The project task changed before execution was accepted. Reload the task and try again.',
    PROJECT_DIRECTORY_UNAVAILABLE:
      'This project’s original directory is no longer reported by its machine. Reconnect the machine with that directory configured.',
    PROJECT_PARTICIPANT_CONFLICT:
      'Project task continuation must keep the original collaboration roles and runtime configuration.',
    WORKSPACE_CONFLICT:
      'Project task continuation requires the original machine and working directory.',
    PROJECT_ARCHIVED:
      'This project is archived and read-only. Execution, delivery submission, and acceptance are disabled.',
    BAD_DELIVERY:
      'Provide a full 40-character SHA-1 or 64-character SHA-256 Git commit hash and the task’s valid requirement version.',
    PROJECT_DELIVERY_UNVERIFIED:
      'No passing reviewer verification evidence matches this commit on the task’s latest completed prompt.',
    PROJECT_DELIVERY_STALE:
      'This delivery belongs to an earlier task prompt or requirement version and can no longer be submitted or accepted.',
    RUN_ACTIVE:
      'This task’s orchestration run is still active. Wait for it to finish or stop it before sending another instruction.',
    AGENT_OFFLINE:
      'The selected machine is currently offline or could not receive the dispatch. Reconnect its Bridge and retry.',
    BAD_AGENT:
      'The selected machine is invalid or does not match the original run’s machine.',
    BAD_COLLABORATION_TEMPLATE:
      'This collaboration template is invalid or does not match the original run’s fixed bounded collaboration policy.',
    BAD_EXECUTION_MODE:
      'The execution mode is invalid or conflicts with the original run’s execution mode.',
    ORCHESTRATION_CAPABILITY_UNAVAILABLE:
      'The selected machine does not satisfy the required orchestration, template, or browser approval capabilities.',
    VERIFICATION_CAPABILITY_UNAVAILABLE:
      'The selected verification capability is unavailable on this machine.',
    BAD_ASSISTANT_BINDING:
      'Select a valid machine and supported Assistant runtime.',
    ASSISTANT_ALREADY_BOUND:
      'Your default Assistant is already bound and keeps its existing machine, runtime, and native conversation.',
    CHAT_RUNTIME_UNAVAILABLE:
      'The selected chat runtime is unavailable on this machine (requires an online machine with review-required browser approval).',
    BAD_ASSISTANT_ROUTE:
      'The route proposal requires a valid request ID, owned project task, requirement version, and instruction.',
    ASSISTANT_ROUTE_CONFLICT:
      'This request ID already belongs to a different route proposal.',
    ASSISTANT_ROUTE_CLOSED:
      'This route proposal has already been applied or rejected and is closed.',
    ASSISTANT_ROUTE_UNCONFIRMED:
      'No accepted task prompt was confirmed for this route proposal. Check the task status and retry if needed.',
    BAD_REQUEST: 'The request payload was rejected by the server.',
    BAD_CURSOR: 'The pagination cursor is invalid. Refresh and try again.',
    PROMPT_TOO_LARGE: 'The instruction exceeds the maximum allowed size.',
    BAD_NATIVE_RECOVERY:
      'Select valid, distinct first-round native task names when recovering a follow-up on an existing project or template run.',
    NATIVE_RECOVERY_UNAVAILABLE:
      'This run has no saved native task graph available for native lane recovery.',
    REQUEST_CONFLICT:
      'This request key was already used for different content, or the saved request changed before this follow-up was accepted. Refresh and verify before retrying.',
    OPERATION_FAILED:
      'The operation could not be completed right now. Retry querying status; already accepted work will not be canceled.',
    REVISION_CONFLICT: 'A concurrent revision conflict occurred. Refresh and try again.',
    NOT_FOUND: 'The requested project, task, delivery, route proposal, or machine was not found.',
    STORE_ERROR: 'The server could not read or save data right now. Please retry.',
    UNAUTHORIZED: 'Your session is not authenticated. Sign in again to continue.',
    NETWORK_ERROR: 'Unable to reach ProofBuddy Hub. Check your network connection and retry.',
    UNKNOWN_ERROR: 'An unexpected error occurred while processing the request.',
  } satisfies Record<ExecutionAssistantErrorKey, string>,

  validation: {
    TASK_REQUIREMENT_VERSION_INVALID: 'Task requirement version must be a non-negative integer.',
    TASK_PROMPT_TOO_LONG: 'Instruction must be at most 32,768 UTF-8 bytes.',
    TASK_TEMPLATE_INVALID: 'Select a supported collaboration template.',
    TASK_MAX_TURNS_INVALID: 'Max turns must be an integer between 1 and 12.',
    TASK_REQUEST_ID_INVALID: 'Submission request key must be a non-empty string up to 128 bytes.',
    DELIVERY_HEAD_REQUIRED: 'Enter the verified full Git commit hash.',
    DELIVERY_HEAD_INVALID:
      'Commit hash must be a full 40-character SHA-1 or 64-character SHA-256 hexadecimal string.',
    DELIVERY_REQUIREMENT_VERSION_INVALID:
      'Delivery requirement version must be a non-negative integer.',
    ASSISTANT_MACHINE_REQUIRED: 'Select a machine for your default Assistant.',
    ASSISTANT_RUNTIME_INVALID: 'Select a supported Assistant runtime.',
  } satisfies Record<ProjectTaskExecutionValidationCode, string>,
};

export type ProjectWorkExecutionText = typeof en;

const zh: ProjectWorkExecutionText = {
  // Surface & common
  surfaceAssistant: '助手',
  refresh: '刷新',
  loading: '加载中...',
  copy: '复制',
  copied: '已复制',
  close: '关闭',
  backToTasks: '返回任务列表',
  machineOnline: '在线',
  machineOffline: '离线',
  machineUnavailable: '机器不可用',

  // Work Task Execution Inspector
  taskExecutionTitle: '任务执行与核验交付',
  inspectTaskExecution: '查看执行与交付',
  closeTaskInspector: '关闭任务执行详情',
  copyTaskLink: '复制任务链接',
  openInOrchestration: '在编排页打开',
  executionSectionHeading: '任务执行',
  taskRequirementVersionLabel: '当前任务需求版本',
  standaloneVersionLabel: '独立维护任务（v0）',
  boundRunIdLabel: '原始运行',
  runRequirementVersionLabel: '上次执行采用版本',
  lastPromptSeqLabel: '最近已接受指令序号',
  noRunBoundYet: '尚未启动 — 首次启动将为该任务创建唯一的持久化运行。',
  runStatusLabel: '运行状态',
  runStatus: {
    notStarted: '未启动',
    queued: '排队中',
    running: '运行中',
    canceling: '停止中',
    completed: '已完成',
    failed: '失败',
    canceled: '已取消',
    missing: '历史记录缺失',
  },

  // Drift & lifecycle state banners
  revisionDriftTitle: '需求版本已更新（高于上次执行版本）',
  revisionDriftDescription:
    '该任务当前绑定的需求版本已高于上次运行采用的版本。请在此任务页显式继续执行，以在同一原始运行上采纳最新需求版本。',
  archivedReadOnlyTitle: '项目已归档（只读）',
  archivedReadOnlyDescription:
    '已禁止启动或继续执行、提交交付及验收交付。已有运行关联与核验交付历史仍可完整回看。',
  recoverableEmptyRunTitle: '已绑定运行尚未记录首条指令',
  recoverableEmptyRunDescription:
    '该任务的运行已创建预留，但首条指令尚未落盘。可在下方使用当前指令重试，并沿用同一运行编号与原始模板。',
  missingRunHistoryTitle: '已保存的运行历史不可用',
  missingRunHistoryDescription:
    '该任务关联的原始编排运行记录在服务端不可用。ProofBuddy 不会静默创建新的替代运行。',
  activeRunBannerTitle: '运行正在进行中',
  activeRunBannerDescription:
    '请等待当前运行结束后再发起后续指令或提交核验交付。可前往编排页查看实时执行过程。',

  // Start / Continue Execution form
  startExecutionHeading: '启动任务执行',
  continueExecutionHeading: '在原始运行上继续执行',
  recoverExecutionHeading: '恢复初始绑定运行',
  startExecutionSubmit: '启动执行',
  startingExecution: '正在启动...',
  continueExecutionSubmit: '继续执行',
  continuingExecution: '正在继续...',
  recoverExecutionSubmit: '恢复绑定运行',
  recoveringExecution: '正在恢复...',
  explicitVersionNotice: '将显式采用当前任务需求版本',
  executionPromptLabel: '执行指令',
  executionPromptOptionalLabel: '执行指令（首次启动可选）',
  executionPromptPlaceholderStart: '留空将直接执行已保存的任务目标，或填写更具体的初始指令...',
  executionPromptPlaceholderContinue: '输入后续要求或修订说明，在当前任务的原始运行上继续推进...',
  executionPromptDefaultHint: '留空时 ProofBuddy 将自动使用该任务已保存的目标。',
  templateLabel: '协作模板',
  templateStandardOption: '标准有界协作（Claude + Codex）',
  templateThreeRuntimesOption: '三运行时协作（Claude + Codex + Antigravity 独立审阅）',
  templateThreeRuntimesDescription:
    '在需要网页审批（review-required）模式下运行 Claude、Codex 及独立 Antigravity 审阅者。',
  templateLockedOnContinueHint: '继续执行始终沿用原始运行的协作模板与参与者配置。',
  maxTurnsLabel: '最大轮次（1–12）',
  maxTurnsHint: '单次执行周期的有界轮次上限（默认为 2）。',
  runUncertainTitle: '提交结果尚未确认 — 已保留原请求键',
  runUncertainDescription:
    '请求可能在连接中断前已到达服务端。点击下方使用完全相同的请求键重试，可安全找回原回执而不重复派发指令；若编辑指令，则会生成新的请求键。',
  runUncertainVersionDriftedNote:
    '任务需求版本在此期间已刷新。按原请求键重试只会安全重放原版本的捕获请求；提交修改后的表单将使用新的请求键。',
  runRetrySameRequestButton: '使用同一请求键重试',
  runRequestIdLabel: '请求键',
  runReceiptLabel: '回执指令序号',

  // Honest machine capability readiness (Work Task Execution)
  capabilityHeading: '机器就绪状态',
  missingRuntimesLabel: '缺少 review-required 支持的运行时',
  capabilityReasons: {
    ready: '机器在线，已上报项目目录，且支持持久化项目任务 v2+。',
    machine_unavailable: '当前账号下未找到该项目绑定的机器。',
    machine_offline: '项目绑定的机器当前离线，请重新连接该机器的 Bridge 后再执行。',
    directory_unavailable:
      '项目目录已不在该机器上报的目录列表中，请在机器配置该目录并重新连接。',
    durable_runtime_unavailable:
      '该机器的 Bridge 未声明支持持久化项目任务 v2+，请连接支持持久化项目任务的 Bridge。',
    legacy_bridge_upgrade_required:
      '该机器当前运行旧版项目任务 v1 Bridge。已有任务与交付记录仍保持可读，但启动或继续新的项目任务运行需要先将 Bridge 升级至 v2+。',
    missing_orchestration_clis: '该机器必须同时具备可用的 Claude 与 Codex 编排运行时。',
    approval_mode_unavailable:
      '需要确认模式下 Claude 与 Codex 均须支持网页审批（或将机器切换为自动执行 / 仅工作区模式）。',
  },
  templateReasons: {
    ready: '三运行时模板已就绪（Claude、Codex 与 Antigravity 均支持 review-required 网页审批）。',
    machine_unavailable: '绑定的机器不可用。',
    machine_offline: '绑定的机器当前离线。',
    durable_runtime_unavailable:
      '三运行时项目任务执行要求 Bridge 同时支持持久化任务图与项目任务 v2+。',
    template_not_advertised:
      '该机器的 Bridge 未声明支持三运行时协作模板（codex-claude-antigravity-v1）。',
    runtime_review_approval_unavailable:
      '三运行时模板要求 Claude、Codex 与 Antigravity 全部运行在开启网页审批的 review-required 模式下。',
  },

  // Delivery Evidence & Acceptance
  deliverySectionHeading: '核验交付与验收',
  submitDeliveryHeading: '提交核验交付',
  deliveryHeadLabel: '服务端已核验 Git 提交哈希',
  deliveryHeadPlaceholder: '输入完整的 40 位 SHA-1 或 64 位 SHA-256 提交哈希...',
  deliveryHeadHint:
    '仅允许提交服务端为当前需求版本最近一次已完成指令认证的 Git HEAD。',
  deliveryCandidateUnsupportedTitle: '核验交付证据不可用',
  deliveryCandidateNoneTitle: '暂无可提交的核验交付候选',
  deliveryCandidateAlreadySubmitted: '该服务端核验提交已记录在下方交付历史中。',
  submitDeliveryButton: '提交交付',
  submittingDelivery: '正在提交...',
  deliverySubmitReadiness: {
    ready: '服务端已认证当前已完成指令及需求版本对应的 Git 提交，可提交核验交付。',
    project_archived: '项目已归档且为只读状态，不能提交新交付。',
    no_run: '请先启动并完成任务执行，再提交核验交付。',
    run_not_completed: '必须等待任务运行达到“已完成”状态后才能提交交付证据。',
    no_prompt: '当前运行尚未记录已接受的任务指令。',
    revision_drift: '任务需求版本已在上次运行后变更，请先在当前版本继续执行后再提交交付。',
    candidate_unsupported:
      '当前 Hub 版本未提供服务端核验交付证据，无法查看已认证提交或提交交付。请升级 Hub 后再操作。',
    no_verified_candidate: '当前已完成的运行与需求版本尚未产生通过服务端核验的可提交交付候选。',
    candidate_stale: '已上报的交付候选与当前任务的最新指令序号或需求版本不一致，请刷新任务重新核对。',
  },

  deliveryHistoryHeading: '交付核验记录',
  noDeliveriesTitle: '暂无核验交付记录',
  noDeliveriesDescription:
    '待任务执行完成并通过审阅者命令核验后，在此提交完整的 Git 提交哈希以冻结不可变交付证据。',
  loadMoreDeliveries: '加载更多交付记录',
  loadingDeliveries: '正在加载交付记录...',
  deliveryIdLabel: '交付编号',
  deliveryCommitLabel: 'Git HEAD',
  deliverySourceDigestLabel: '源码摘要',
  deliveryRunIdLabel: '运行编号',
  deliveryPromptSeqLabel: '指令序号',
  deliveryEvidenceSeqLabel: '证据序号',
  deliveryRequirementVersionLabel: '需求版本',
  deliveryCreatedAtLabel: '记录时间',
  deliveryAcceptedAtLabel: '验收时间',
  verifiedCommandsHeading: '已核验审阅命令',
  commandExitCodeLabel: '退出码',
  commandEventSeqLabel: '事件序号',
  noVerifiedCommands: '未附带命令记录。',
  deliveryStates: {
    current_accepted: '当前有效 · 已验收',
    current_ready: '当前有效 · 待验收',
    stale_revision: '已过期 · 需求已变更',
    stale_prompt: '已过期 · 已有新指令',
    stale_run: '已过期 · 非当前运行',
  },
  deliveryReasons: {
    current: '与当前任务的绑定运行、最新指令序号及需求版本完全一致。',
    project_archived: '与最新任务证据一致，但项目已归档为只读状态，不能再执行验收。',
    requirement_version_changed: '该交付记录后任务已升级至更新的需求版本，因此已过期。',
    run_version_mismatch: '任务最近一次执行的需求版本与该交付记录不一致，因此已过期。',
    superseded_prompt: '该任务的运行已接受更新的指令，本交付已被取代。',
    different_run: '该交付属于与当前绑定运行不同的运行记录。',
  },
  acceptDeliveryButton: '验收交付',
  acceptingDelivery: '正在验收...',
  deliveryAcceptedBadge: '已验收',
  acceptDeliveryHint: '显式验收这份当前有效的核验交付后，任务状态将更新为“已验收”。',
  deliveryFocusedBadge: '来自待办收件箱',
  deliveryFocusedNotLoadedHint: '链接的交付尚未加载，请加载更早的交付记录。',
  deliveryFocusedNotFoundHint: '在该任务已加载的全部交付记录中未找到链接的交付。',

  // Default Assistant (/workspace) & Structured Routes
  assistantPageTitle: '助手',
  assistantPageSubtitle: '你的单一持久个人助手会话，以及需要显式审批的项目任务结构化路由建议队列。',
  assistantLoadFailedTitle: '无法确认默认助手状态',
  assistantLoadFailedDescription:
    'ProofBuddy 暂未确认你是否已绑定默认助手。请先重试加载，避免误入重新绑定流程。',
  assistantRetryLoadButton: '重试',
  assistantRetryingLoad: '正在重试...',
  assistantUnboundTitle: '绑定你的默认助手',
  assistantUnboundDescription:
    '将默认助手绑定到账号下的一台机器。这会创建一个持久化的普通单聊会话，在显式删除前始终保留其机器与原生对话线程。',
  assistantDeletedHint: '当前尚未绑定默认助手。若此前已删除其会话，可在下方重新绑定。',
  assistantMachineLabel: '机器',
  assistantMachinePlaceholder: '选择机器',
  assistantNoMachinesHint: '当前账号下暂无已连接的机器。',
  assistantRuntimeLabel: '对话运行时',
  assistantRuntimeDefaultOption: '机器默认对话运行时',
  assistantRuntimeAntigravityOption: 'Antigravity（需要网页审批）',
  assistantRuntimeOpenCodeOption: 'OpenCode（需要网页审批）',
  assistantRuntimeDefaultOfflineHint:
    '默认运行时支持在机器离线时完成绑定；发送实时消息前需等待机器重新上线。',
  assistantRuntimeReasons: {
    ready: '所选机器支持绑定该运行时。',
    machine_unavailable: '请先选择当前账号下的机器。',
    machine_offline: '该机器当前离线。绑定此对话运行时需要机器在线以核验能力。',
    runtime_unavailable: '该机器的 Bridge 未上报此对话运行时可用。',
    approval_mode_unavailable: '此对话运行时要求机器处于开启网页审批的 review-required 模式。',
  },
  bindAssistantButton: '绑定助手',
  bindingAssistant: '正在绑定...',

  assistantBoundBadge: '持久默认助手',
  assistantSessionIdLabel: '会话 ID',
  assistantThreadIdLabel: '原生线程',
  assistantThreadPending: '首轮对话后自动记录',
  assistantRuntimeBadgeLabel: '运行时',
  assistantMachineLabelShort: '机器',
  openInChatButton: '在单聊中打开',
  refreshAssistantButton: '刷新',
  assistantImmutableBindingHint:
    '默认助手始终保留原始机器、运行时与原生对话线程。如需更换绑定，请先在单聊中显式删除该会话。',

  assistantChatHeading: '助手对话',
  assistantChatPlaceholder: '让助手帮你查阅项目、讨论任务，或起草结构化路由建议...',
  assistantChatEmptyTitle: '开始与默认助手对话',
  assistantChatEmptyDescription:
    '此处的消息直接复用你的持久默认助手单聊会话，在“单聊”页面打开同一会话时完全同步。',
  assistantChatOfflineHint: '绑定的机器当前离线。历史消息仍可阅读，机器重新上线后即可发送新消息。',
  assistantChatSend: '发送',
  assistantChatStop: '停止',
  assistantChatConnecting: '连接中...',
  assistantChatConnected: '已连接',
  assistantChatDisconnected: '已断开',
  assistantChatWaiting: '处理中...',

  routesHeading: '结构化路由建议',
  routesSubtitle: '审阅并显式批准或拒绝助手提交的项目任务执行指令建议。',
  routeFilterAll: '全部',
  routeFilterPending: '待审批',
  routeFilterApplied: '已应用',
  routeFilterRejected: '已拒绝',
  routeStates: {
    pending: '待审批',
    applied: '已应用',
    rejected: '已拒绝',
  },
  routeRequestIdLabel: '请求 ID',
  routeProjectLabel: '项目',
  routeTaskLabel: '任务',
  routeVersionLabel: '需求版本',
  routePromptLabel: '建议指令',
  routeRunIdLabel: '已记录运行',
  routePromptSeqLabel: '指令序号',
  routeCreatedAtLabel: '提交时间',
  routeUpdatedAtLabel: '更新时间',
  routeOpenTaskButton: '打开任务',
  routeOpenRunButton: '打开运行',
  routeApplyButton: '批准并应用',
  routeApplying: '正在应用...',
  routeRejectButton: '拒绝',
  routeRejecting: '正在拒绝...',
  routePendingApprovalHint:
    '批准后仅在目标任务的需求版本仍一致时，将这条指令准确派发一次。',
  routeAppliedSummaryHint: '已批准并记录到任务运行中；重复点击保持幂等，不会派发重复指令。',
  routeRejectedSummaryHint: '已拒绝并关闭，未启动或继续任何运行。',
  routesEmptyTitle: '暂无结构化路由建议',
  routesEmptyDescription:
    '当助手通过 MCP 工具 proofbridge_propose_project_route 提交项目任务路由建议时，建议会出现在此处等待你的显式审批，不会在未经批准时自动执行。',
  routesNoFilterMatches: '当前筛选条件下暂无已加载的路由建议。',
  loadMoreRoutes: '加载更多建议',
  loadingRoutes: '正在加载建议...',

  // Exhaustive backend error copy keyed by Go error code (never use "Agent" in user copy)
  errors: {
    PROJECT_TASK_REVISION_CHANGED:
      '该任务的需求版本已变更。请刷新任务并显式使用其当前需求版本提交。',
    PROJECT_TASK_REQUEST_CONFLICT:
      '该提交请求键已被用于不同的指令、模板或需求版本。请确认刷新后的任务范围后作为新请求重新提交。',
    BAD_PROJECT_TASK_REQUEST_ID: '提交请求键必须为 1 到 128 字节的非空字符串。',
    PROJECT_TASK_RUNTIME_UNAVAILABLE:
      '所选机器的 Bridge 不支持持久化项目任务 v2+，请升级并重新连接 Bridge 后重试。',
    PROJECT_TASK_HISTORY_MISSING:
      '该任务已保存的编排运行记录在服务端缺失，无法自动继续执行。',
    PROJECT_TASK_CHANGED: '执行被接受前项目任务已发生变更，请刷新任务后重试。',
    PROJECT_DIRECTORY_UNAVAILABLE:
      '该项目原本绑定的目录已不在其机器上报的目录列表中，请检查机器目录配置并重连。',
    PROJECT_PARTICIPANT_CONFLICT:
      '项目任务继续执行必须保持原有的协作角色与运行时配置不变。',
    WORKSPACE_CONFLICT: '项目任务继续执行必须使用原始绑定的机器与工作目录。',
    PROJECT_ARCHIVED: '该项目已归档且为只读状态，不能再启动执行、提交或验收交付。',
    BAD_DELIVERY: '请提供完整的 40 位 SHA-1 或 64 位 SHA-256 Git 提交哈希以及有效的需求版本。',
    PROJECT_DELIVERY_UNVERIFIED:
      '该任务最近一次已完成指令中未找到与该提交匹配的审阅通过命令证据。',
    PROJECT_DELIVERY_STALE: '该交付属于较早的任务指令或需求版本，已过期且不可提交或验收。',
    RUN_ACTIVE: '该任务的编排运行仍在活跃执行中，请等待完成或先停止后再发送新指令。',
    AGENT_OFFLINE: '所选机器当前离线或无法接收派发，请重新连接 Bridge 后重试。',
    BAD_AGENT: '所选机器无效，或与原始运行绑定的机器不一致。',
    BAD_COLLABORATION_TEMPLATE:
      '协作模板无效，或与原始运行的有界协作策略不一致。',
    BAD_EXECUTION_MODE: '执行模式无效，或与原始运行的执行模式冲突。',
    ORCHESTRATION_CAPABILITY_UNAVAILABLE:
      '所选机器不满足所需的编排能力、协作模板或网页审批要求。',
    VERIFICATION_CAPABILITY_UNAVAILABLE: '所选核验能力在当前机器上不可用。',
    BAD_ASSISTANT_BINDING: '请选择有效的机器及受支持的助手运行时。',
    ASSISTANT_ALREADY_BOUND:
      '默认助手已绑定，并会保留其现有的机器、运行时与原生对话会话。',
    CHAT_RUNTIME_UNAVAILABLE:
      '所选对话运行时在当前机器不可用（需要机器在线并启用 review-required 网页审批）。',
    BAD_ASSISTANT_ROUTE:
      '路由建议必须包含有效的请求 ID、本人项目任务、需求版本与执行指令。',
    ASSISTANT_ROUTE_CONFLICT: '该请求 ID 已归属于另一条不同的路由建议。',
    ASSISTANT_ROUTE_CLOSED: '该路由建议已被应用或拒绝，现已关闭。',
    ASSISTANT_ROUTE_UNCONFIRMED:
      '未能确认该路由建议对应的已接受任务指令，请检查任务状态后重试。',
    BAD_REQUEST: '请求格式无效，无法被服务器解析。',
    BAD_CURSOR: '分页游标无效，请刷新页面后重试。',
    PROMPT_TOO_LARGE: '指令内容超出允许的最大长度限制。',
    BAD_NATIVE_RECOVERY:
      '在现有项目或模板运行的后续推进中恢复原生任务时，请指定有效且不重复的首轮任务名称。',
    NATIVE_RECOVERY_UNAVAILABLE: '该运行没有已保存的原生任务图，无法执行原生通道恢复。',
    REQUEST_CONFLICT:
      '此请求键已用于其他内容，或已保存的请求在本次提交被接受前已变更。请刷新核对后再重试。',
    OPERATION_FAILED: '操作暂时无法完成。请稍后重试查询；已提交的工作不会因此取消。',
    REVISION_CONFLICT: '发生了并发版本冲突，请刷新后重试。',
    NOT_FOUND: '未找到对应的项目、任务、交付记录、路由建议或机器。',
    STORE_ERROR: '服务端暂时无法读取或保存数据，请稍后重试。',
    UNAUTHORIZED: '当前登录状态已失效，请重新登录后继续。',
    NETWORK_ERROR: '无法连接到 ProofBuddy Hub，请检查网络后重试。',
    UNKNOWN_ERROR: '处理请求时发生未知错误，请重试。',
  },

  validation: {
    TASK_REQUIREMENT_VERSION_INVALID: '任务需求版本必须为非负整数。',
    TASK_PROMPT_TOO_LONG: '执行指令不能超过 32,768 个 UTF-8 字节。',
    TASK_TEMPLATE_INVALID: '请选择受支持的协作模板。',
    TASK_MAX_TURNS_INVALID: '最大轮次必须为 1 到 12 之间的整数。',
    TASK_REQUEST_ID_INVALID: '提交请求键必须为不超过 128 字节的非空字符串。',
    DELIVERY_HEAD_REQUIRED: '请输入已核验的完整 Git 提交哈希。',
    DELIVERY_HEAD_INVALID: '提交哈希必须为完整的 40 位 SHA-1 或 64 位 SHA-256 十六进制字符串。',
    DELIVERY_REQUIREMENT_VERSION_INVALID: '交付需求版本必须为非负整数。',
    ASSISTANT_MACHINE_REQUIRED: '请选择要绑定默认助手的机器。',
    ASSISTANT_RUNTIME_INVALID: '请选择受支持的助手运行时。',
  },
};

export const projectWorkExecutionText: Record<'en' | 'zh', ProjectWorkExecutionText> = {
  en,
  zh,
};

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]+$/;

export function extractApiErrorCode(err: unknown): string | undefined {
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

function lookupExecutionAssistantCode(
  code: string | undefined,
  copy: ProjectWorkExecutionText,
): string | null {
  if (!code) return null;
  const normalized = code.trim();
  if (!normalized) return null;
  if (normalized === 'INVALID_TOKEN' || normalized === 'UNAUTHORIZED') {
    return copy.errors.UNAUTHORIZED;
  }
  const errorsMap = copy.errors as Record<string, string | undefined>;
  if (errorsMap[normalized]) {
    return errorsMap[normalized]!;
  }
  const validationMap = copy.validation as Record<string, string | undefined>;
  if (validationMap[normalized]) {
    return validationMap[normalized]!;
  }
  return null;
}

export function describeExecutionAssistantValidation(
  code: string | null | undefined,
  copy: ProjectWorkExecutionText,
): string | null {
  if (!code) return null;
  const validationMap = copy.validation as Record<string, string | undefined>;
  return validationMap[code] ?? code;
}

export function describeExecutionAssistantError(
  err: unknown,
  copy: ProjectWorkExecutionText,
): string {
  const extractedCode = extractApiErrorCode(err);
  if (extractedCode) {
    const mapped = lookupExecutionAssistantCode(extractedCode, copy);
    if (mapped) return mapped;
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
