import {
  ProjectWorkApiError,
  extractKnowledgeCandidateErrorCode,
  isProjectKnowledgeCandidatesUnsupportedError,
  type KnowledgeCandidateBucket,
  type ProjectKnowledgeCandidateState,
  type ProjectKnowledgeCandidateValidationCode,
} from './projectKnowledgeCandidates';

export type ProjectKnowledgeCandidateErrorKey =
  | 'BAD_KNOWLEDGE'
  | 'KNOWLEDGE_CANDIDATE_STALE'
  | 'KNOWLEDGE_CANDIDATE_DECIDED'
  | 'PROJECT_ARCHIVED'
  | 'NOT_FOUND'
  | 'BAD_CURSOR'
  | 'BAD_REQUEST'
  | 'INVALID_CANDIDATE_RESPONSE'
  | 'STORE_ERROR'
  | 'UNAUTHORIZED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

const en = {
  // Section header & navigation
  tabLabel: 'Knowledge candidates',
  sectionTitle: 'Delivery Knowledge Candidates',
  sectionSubtitle:
    'Review accepted deliveries from this project, draft factual project knowledge proposals, and explicitly approve or reject each candidate.',
  refresh: 'Refresh',
  refreshing: 'Refreshing...',
  loading: 'Loading knowledge candidates...',
  loadMoreCandidates: 'Load more candidates',
  loadingMoreCandidates: 'Loading...',
  emptyCandidatesTitle: 'No knowledge candidates yet',
  emptyCandidatesDescription:
    'Accepted task deliveries appear here automatically as reviewable candidates. Accepting a delivery records verified facts only; approving a candidate creates project knowledge for future tasks.',
  emptyFilteredTitle: 'No candidates match this filter',
  emptyFilteredDescription:
    'Switch status filters or clear the task filter to view other delivery knowledge candidates in this project.',

  // Older-Hub unsupported & archived read-only notices
  unsupportedTitle: 'Delivery knowledge candidates are unavailable on this Hub',
  unsupportedDescription:
    'This Hub version does not expose the delivery knowledge candidate endpoints yet. Requirements, tasks, executions, and deliveries remain usable; upgrade the Hub to review and approve delivery knowledge candidates.',
  archivedReadOnlyTitle: 'Project is archived — knowledge candidates are read-only',
  archivedReadOnlyDescription:
    'Approving and rejecting candidates are disabled for archived projects. Historical candidates, recorded decisions, linked knowledge entries, and accepted deliveries remain readable.',

  // Status filters, buckets & states
  filterAll: 'All',
  buckets: {
    pending_current: 'Ready to review',
    pending_stale: 'Stale version',
    approved: 'Approved',
    rejected: 'Rejected',
  } satisfies Record<KnowledgeCandidateBucket, string>,
  states: {
    pending: 'Pending',
    approved: 'Approved',
    rejected: 'Rejected',
  } satisfies Record<ProjectKnowledgeCandidateState, string>,

  // Provenance & metadata labels
  selectCandidatePrompt:
    'Select a candidate to inspect its accepted delivery provenance and review, approve, or reject a project knowledge proposal.',
  provenanceHeading: 'Verified delivery provenance',
  taskLabel: 'Task',
  deliveryIdLabel: 'Delivery',
  requirementLabel: 'Requirement',
  requirementVersionLabel: 'Requirement version',
  standaloneVersionLabel: 'Standalone task (v0)',
  runIdLabel: 'Run',
  promptSeqLabel: 'Prompt seq',
  evidenceSeqLabel: 'Evidence seq',
  gitHeadLabel: 'Git SHA',
  sourceDigestLabel: 'Source digest',
  acceptedAtLabel: 'Accepted',
  decidedAtLabel: 'Decided',
  knowledgeEntryIdLabel: 'Knowledge entry',
  versionPrefix: 'v',
  currentBadge: 'Current version',
  staleBadge: 'Earlier version',
  openDeliveryButton: 'Inspect delivery',
  openTaskButton: 'Open task',
  openRunButton: 'Open run',
  copyShaButton: 'Copy SHA',
  copiedShaButton: 'Copied',

  // Proposal vs owner-approved vs rejected vs stale banners
  proposalBadge: 'Proposal draft — not yet approved',
  proposalBannerTitle: 'Proposal draft (not yet approved project knowledge)',
  proposalBannerDescription:
    'This draft cites persisted delivery facts only and does not enter project task snapshots until you explicitly approve it. Review and edit the title and body below before approving.',
  staleBannerTitle: 'Task requirement version has moved ahead',
  staleBannerDescription:
    'This accepted delivery belongs to an earlier requirement version of the task, so approving it into project knowledge is blocked. Refresh to confirm the latest state, or explicitly reject this stale candidate.',
  approvedBannerTitle: 'Owner-approved project knowledge',
  approvedBannerDescription:
    'Approved text is saved as a versioned project knowledge entry and enters subsequent project task snapshots. Withdrawal follows versioned project knowledge rules while keeping delivery receipts and historical snapshots readable.',
  rejectedBannerTitle: 'Candidate rejected — no project knowledge created',
  rejectedBannerDescription:
    'This delivery candidate was explicitly rejected, so no project knowledge entry was created. The accepted delivery receipt and its verified facts remain readable.',

  // Proposal editor & decision actions
  editorHeading: 'Knowledge proposal',
  titleLabel: 'Knowledge title',
  titlePlaceholder: 'Concise factual title for this project knowledge entry...',
  titleLimitHint: 'Maximum 480 UTF-8 bytes.',
  bodyLabel: 'Knowledge body',
  bodyPlaceholder:
    'Review and edit the verified facts, constraints, or workspace lessons that subsequent project tasks should inherit...',
  bodyLimitHint: 'Maximum 32,768 UTF-8 bytes.',
  bytesUnit: 'bytes',
  resetTemplateButton: 'Reset to factual template',
  approveButton: 'Approve as project knowledge',
  approvingButton: 'Approving...',
  rejectButton: 'Reject candidate',
  rejectingButton: 'Rejecting...',
  rejectStaleButton: 'Reject stale candidate',
  approveBlockedStaleHint:
    'Approval is disabled because this delivery belongs to an earlier task requirement version.',
  approvedSuccessNotice: 'Approved candidate and saved owner-approved project knowledge.',
  rejectedSuccessNotice: 'Rejected knowledge candidate. No project knowledge entry was created.',

  // Uncertain retry & conflict recovery notices
  pendingApproveUncertainTitle: 'Approval outcome uncertain — exact submission retained',
  pendingApproveUncertainDescription:
    'The request may have reached the server before the connection dropped. Retry the exact captured approval below to recover idempotently without creating a duplicate knowledge entry, or refresh the list to verify the server state.',
  pendingApproveDraftChangedNote:
    'Your current editor text differs from the captured approval attempt. Retrying below sends the exact captured title and body so the server can replay safely; refresh first if you want to check whether the earlier submission already succeeded.',
  retryApproveButton: 'Retry exact approval',
  pendingRejectUncertainTitle: 'Rejection outcome uncertain',
  pendingRejectUncertainDescription:
    'The request may have reached the server before the connection dropped. Retry rejecting this candidate idempotently, or refresh the list to verify the server state.',
  retryRejectButton: 'Retry rejection',
  dismissPendingButton: 'Dismiss',
  conflictRefreshButton: 'Refresh candidates',

  // Exhaustive backend HTTP error descriptions (never use "Agent" / "Agents" in user copy)
  errors: {
    BAD_KNOWLEDGE:
      'Supply a non-empty knowledge title (at most 480 UTF-8 bytes) and body (at most 32,768 UTF-8 bytes).',
    KNOWLEDGE_CANDIDATE_STALE:
      'This delivery belongs to an earlier requirement version of the task and can no longer be approved into project knowledge. Refresh the list or explicitly reject the stale candidate.',
    KNOWLEDGE_CANDIDATE_DECIDED:
      'This knowledge candidate already has a different recorded decision or different approved text. Refresh the candidates list to view the persisted decision.',
    PROJECT_ARCHIVED:
      'This project is archived and read-only. Knowledge candidate approvals and rejections are disabled.',
    NOT_FOUND: 'The requested project or accepted delivery candidate was not found.',
    BAD_CURSOR: 'The pagination cursor is invalid. Refresh and try again.',
    BAD_REQUEST: 'The request payload was rejected by the server.',
    INVALID_CANDIDATE_RESPONSE:
      'Received an invalid or unexpected response from ProofBuddy Hub while loading or updating knowledge candidates. Please refresh or retry.',
    STORE_ERROR: 'The server could not read or save knowledge candidate data right now. Please retry.',
    UNAUTHORIZED: 'Your session is not authenticated. Sign in again to continue.',
    NETWORK_ERROR: 'Unable to reach ProofBuddy Hub. Check your network connection and retry.',
    UNKNOWN_ERROR: 'An unexpected error occurred while processing the knowledge candidate request.',
  } satisfies Record<ProjectKnowledgeCandidateErrorKey, string>,

  // Client-side validation messages
  validation: {
    KNOWLEDGE_TITLE_REQUIRED: 'Enter a title for this project knowledge entry.',
    KNOWLEDGE_TITLE_TOO_LONG: 'Knowledge title must be at most 480 UTF-8 bytes.',
    KNOWLEDGE_BODY_REQUIRED: 'Enter the knowledge body before approving.',
    KNOWLEDGE_BODY_TOO_LONG: 'Knowledge body must be at most 32,768 UTF-8 bytes.',
  } satisfies Record<ProjectKnowledgeCandidateValidationCode, string>,
};

export type ProjectKnowledgeCandidatesText = typeof en;

const zh: ProjectKnowledgeCandidatesText = {
  // Section header & navigation
  tabLabel: '交付知识候选',
  sectionTitle: '交付知识候选',
  sectionSubtitle:
    '审阅当前项目的已验收交付，基于持久化验收事实起草项目知识提案，并显式批准或拒绝每条候选。',
  refresh: '刷新',
  refreshing: '刷新中...',
  loading: '正在加载知识候选...',
  loadMoreCandidates: '加载更多候选',
  loadingMoreCandidates: '加载中...',
  emptyCandidatesTitle: '暂无交付知识候选',
  emptyCandidatesDescription:
    '已验收的任务交付会自动出现在此处作为可审阅候选。验收交付仅记录核验事实；显式批准候选后才会生成供后续任务使用的项目知识。',
  emptyFilteredTitle: '没有符合当前筛选条件的候选',
  emptyFilteredDescription: '请切换状态筛选或清除任务筛选，以查看该项目中的其他交付知识候选。',

  // Older-Hub unsupported & archived read-only notices
  unsupportedTitle: '当前 Hub 暂不支持交付知识候选',
  unsupportedDescription:
    '当前 Hub 版本尚未提供交付知识候选接口。已有需求、任务、执行与核验交付功能不受影响；请升级 Hub 后审阅和批准交付知识候选。',
  archivedReadOnlyTitle: '项目已归档 — 知识候选处于只读状态',
  archivedReadOnlyDescription:
    '归档项目已禁止批准或拒绝知识候选。历史候选、决定记录、关联知识条目与已验收交付仍可完整回看。',

  // Status filters, buckets & states
  filterAll: '全部',
  buckets: {
    pending_current: '待审阅',
    pending_stale: '旧版本待处理',
    approved: '已批准',
    rejected: '已拒绝',
  },
  states: {
    pending: '待决定',
    approved: '已批准',
    rejected: '已拒绝',
  },

  // Provenance & metadata labels
  selectCandidatePrompt: '请选择一条候选以核对已验收交付来源，并审阅、批准或拒绝项目知识提案。',
  provenanceHeading: '已验收交付来源',
  taskLabel: '任务',
  deliveryIdLabel: '交付编号',
  requirementLabel: '需求',
  requirementVersionLabel: '需求版本',
  standaloneVersionLabel: '独立任务（v0）',
  runIdLabel: '关联运行',
  promptSeqLabel: '指令序号',
  evidenceSeqLabel: '核验证据序号',
  gitHeadLabel: 'Git SHA',
  sourceDigestLabel: '来源摘要',
  acceptedAtLabel: '验收时间',
  decidedAtLabel: '决定时间',
  knowledgeEntryIdLabel: '知识条目',
  versionPrefix: 'v',
  currentBadge: '当前版本',
  staleBadge: '较早版本',
  openDeliveryButton: '查看交付',
  openTaskButton: '查看任务',
  openRunButton: '打开运行',
  copyShaButton: '复制 SHA',
  copiedShaButton: '已复制',

  // Proposal vs owner-approved vs rejected vs stale banners
  proposalBadge: '提案草稿 — 尚未批准',
  proposalBannerTitle: '提案草稿（尚未批准为项目知识）',
  proposalBannerDescription:
    '该草稿仅引用持久化的验收事实，在你显式批准前不会进入任务上下文快照。请在批准前审阅并按需编辑下方的标题和正文。',
  staleBannerTitle: '任务需求版本已高于该交付版本',
  staleBannerDescription:
    '该已验收交付对应任务较早的需求版本，因此无法批准写入项目知识。你可以刷新确认最新状态，或显式拒绝该过期候选。',
  approvedBannerTitle: '已由所有者批准为项目知识',
  approvedBannerDescription:
    '已批准的正文已保存为带版本的项目知识条目，并将进入后续项目任务的上下文快照。撤回遵循项目知识的版本规则，原交付回执与历史快照继续保持可读。',
  rejectedBannerTitle: '候选已拒绝 — 未创建项目知识',
  rejectedBannerDescription:
    '该交付候选已被显式拒绝，未创建项目知识条目。原已验收交付回执及其核验事实仍完整可读。',

  // Proposal editor & decision actions
  editorHeading: '知识提案编辑',
  titleLabel: '知识标题',
  titlePlaceholder: '输入简明、准确的项目知识标题...',
  titleLimitHint: '最多 480 个 UTF-8 字节。',
  bodyLabel: '知识正文',
  bodyPlaceholder: '审阅并编辑经核验的事实、约束或仓库经验，批准后将供后续项目任务继承...',
  bodyLimitHint: '最多 32,768 个 UTF-8 字节。',
  bytesUnit: '字节',
  resetTemplateButton: '重置为事实模板',
  approveButton: '批准为项目知识',
  approvingButton: '正在批准...',
  rejectButton: '拒绝候选',
  rejectingButton: '正在拒绝...',
  rejectStaleButton: '拒绝过期候选',
  approveBlockedStaleHint: '该交付属于任务较早的需求版本，已禁用批准操作。',
  approvedSuccessNotice: '已批准该候选并保存为所有者批准的项目知识。',
  rejectedSuccessNotice: '已拒绝该知识候选，未创建项目知识条目。',

  // Uncertain retry & conflict recovery notices
  pendingApproveUncertainTitle: '批准结果尚未确认 — 已保留原提交内容',
  pendingApproveUncertainDescription:
    '请求可能在断连前已到达服务端。点击下方重试完全相同的原批准内容可幂等恢复结果而不重复创建知识条目，也可刷新列表核对服务端状态。',
  pendingApproveDraftChangedNote:
    '当前编辑框内容与先前捕获的批准提交不同。点击下方重试将发送原捕获的标题和正文以安全幂等核对；如需确认先前提交是否已生效，请先刷新列表。',
  retryApproveButton: '重试原批准提交',
  pendingRejectUncertainTitle: '拒绝结果尚未确认',
  pendingRejectUncertainDescription:
    '请求可能在断连前已到达服务端。你可以幂等重试拒绝该候选，或刷新列表核对服务端状态。',
  retryRejectButton: '重试拒绝',
  dismissPendingButton: '忽略提示',
  conflictRefreshButton: '刷新候选列表',

  // Exhaustive backend HTTP error descriptions (never use "Agent" / "Agents" in user copy)
  errors: {
    BAD_KNOWLEDGE: '请填写非空的知识标题（最多 480 个 UTF-8 字节）与知识正文（最多 32,768 个 UTF-8 字节）。',
    KNOWLEDGE_CANDIDATE_STALE:
      '该交付对应任务较早的需求版本，已无法批准写入项目知识。请刷新列表核对最新状态，或显式拒绝该过期候选。',
    KNOWLEDGE_CANDIDATE_DECIDED:
      '该知识候选已有不同的决定或不同的已批准正文。请刷新候选列表查看服务端已持久化的结果。',
    PROJECT_ARCHIVED: '该项目已归档且为只读状态，已禁止批准或拒绝知识候选。',
    NOT_FOUND: '未找到对应的项目或已验收交付候选。',
    BAD_CURSOR: '分页游标无效，请刷新页面后重试。',
    BAD_REQUEST: '请求格式无效，无法被服务器解析。',
    INVALID_CANDIDATE_RESPONSE:
      '从 ProofBuddy Hub 收到无效或异常的知识候选响应，请刷新列表或稍后重试。',
    STORE_ERROR: '服务端暂时无法读取或保存知识候选数据，请稍后重试。',
    UNAUTHORIZED: '当前登录状态已失效，请重新登录后继续。',
    NETWORK_ERROR: '无法连接到 ProofBuddy Hub，请检查网络后重试。',
    UNKNOWN_ERROR: '处理交付知识候选请求时发生未知错误，请重试。',
  },

  // Client-side validation messages
  validation: {
    KNOWLEDGE_TITLE_REQUIRED: '请输入项目知识标题。',
    KNOWLEDGE_TITLE_TOO_LONG: '知识标题不能超过 480 个 UTF-8 字节。',
    KNOWLEDGE_BODY_REQUIRED: '批准前请输入知识正文。',
    KNOWLEDGE_BODY_TOO_LONG: '知识正文不能超过 32,768 个 UTF-8 字节。',
  },
};

export const projectKnowledgeCandidatesText: Record<'en' | 'zh', ProjectKnowledgeCandidatesText> = {
  en,
  zh,
};

export function describeProjectKnowledgeCandidateValidation(
  code: string | null | undefined,
  copy: ProjectKnowledgeCandidatesText,
): string | null {
  if (!code) return null;
  const validationMap = copy.validation as Record<string, string | undefined>;
  return validationMap[code] ?? code;
}

export function describeKnowledgeCandidateState(
  state: ProjectKnowledgeCandidateState | string,
  copy: ProjectKnowledgeCandidatesText,
): string {
  const statesMap = copy.states as Record<string, string | undefined>;
  return statesMap[state] ?? state;
}

export function describeKnowledgeCandidateBucket(
  bucket: KnowledgeCandidateBucket | string,
  copy: ProjectKnowledgeCandidatesText,
): string {
  const bucketsMap = copy.buckets as Record<string, string | undefined>;
  return bucketsMap[bucket] ?? bucket;
}

export function describeProjectKnowledgeCandidateError(
  err: unknown,
  copy: ProjectKnowledgeCandidatesText,
): string {
  if (isProjectKnowledgeCandidatesUnsupportedError(err)) {
    return copy.unsupportedDescription;
  }

  const extractedCode = extractKnowledgeCandidateErrorCode(err);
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
