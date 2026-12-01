import {
  ProjectWorkApiError,
  extractProjectHandoffErrorCode,
  isProjectHandoffUnsupportedHubError,
  type ProjectHandoffMismatchStatus,
  type ProjectHandoffSide,
  type ProjectHandoffSideStatus,
} from './projectHandoffPreflight';

export type ProjectHandoffErrorKey =
  | 'PROJECT_HANDOFF_SAME_MACHINE'
  | 'PROJECT_HANDOFF_SCOPE_CHANGED'
  | 'PROJECT_DIRECTORY_UNAVAILABLE'
  | 'PROJECT_ARCHIVED'
  | 'PROJECT_DELIVERY_UNVERIFIED'
  | 'BAD_TARGET_PROJECT'
  | 'BAD_REQUEST'
  | 'BAD_CURSOR'
  | 'NOT_FOUND'
  | 'STORE_ERROR'
  | 'INVALID_HANDOFF_RESPONSE'
  | 'UNAUTHORIZED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

type SideStatusCopy = {
  title: string;
  sourceDetail: string;
  targetDetail: string;
};

type MismatchStatusCopy = {
  title: string;
  detail: string;
};

const en = {
  toggleOpenButton: 'Check on another machine',
  toggleCloseButton: 'Hide cross-machine preflight',
  panelTitle: 'Cross-machine delivery preflight',
  panelSubtitle:
    'Read-only check of local Git repository identity, commit, and tree on both machines.',
  closePanel: 'Close preflight panel',
  refreshCandidates: 'Refresh target projects',
  copy: 'Copy',
  copied: 'Copied',

  sourceSectionLabel: 'Source',
  targetSectionLabel: 'Target project',
  projectLabel: 'Project',
  machineLabel: 'Machine',
  directoryLabel: 'Directory',

  machineOnline: 'Online',
  machineOffline: 'Offline',
  machineUnavailable: 'Machine unavailable',
  legacyBridgeBadge: 'Legacy Bridge',
  legacyBridgeHint:
    'This online machine’s Bridge does not advertise cross-machine preflight capability yet. You can still run the check to confirm live Hub/Bridge status; existing project and delivery flows continue normally.',
  offlineMachineHint:
    'Cached status shows this machine is offline. You can still run the check to verify live connection status from Hub.',

  targetSelectLabel: 'Target project on another machine',
  targetSelectPlaceholder: 'Select an active project on another machine...',
  loadingCandidates: 'Loading target projects...',
  loadMoreTargets: 'Load more target projects',
  loadingMoreTargets: 'Loading more target projects...',

  emptyMorePagesTitle: 'No cross-machine target projects in loaded pages yet',
  emptyMorePagesDescription:
    'The loaded project pages only contain archived projects or projects on the same machine. Load more target projects to check additional pages.',
  emptyNoTargetsTitle: 'No eligible target projects on another machine',
  emptyNoTargetsDescription:
    'Create or keep an active project on a different machine under this account to run cross-machine delivery preflight.',
  candidatesErrorTitle: 'Could not load target projects',
  retryLoadCandidates: 'Retry loading projects',

  runButton: 'Run preflight check',
  runningButton: 'Checking local Git objects...',
  checkingStatus: 'Checking local repository, commit, and tree on both machines...',
  retryButton: 'Retry',
  checkAgainButton: 'Check again',

  readyBadge: 'Ready · Local objects verified',
  readyTitle: 'Local Git evidence matches on both machines',
  readyRepositoryLabel: 'Canonical repository',
  readyCommitLabel: 'Verified commit',
  readyTreeLabel: 'Verified tree',
  readyLocalOnlyNotice:
    'Local-only point-in-time check: this only verifies local Git objects and origin identity at check time. It does not run git fetch, checkout, inspect remote branches, transfer files, or start/resume execution.',

  sideBadges: {
    source: 'Source machine',
    target: 'Target machine',
  } satisfies Record<ProjectHandoffSide, string>,
  mismatchBadge: 'Cross-machine mismatch',

  sideStatuses: {
    offline: {
      title: 'Machine offline',
      sourceDetail:
        'The source machine’s Bridge is offline or disconnected while running the preflight check. Reconnect the source machine and retry.',
      targetDetail:
        'The target machine’s Bridge is offline or disconnected while running the preflight check. Reconnect the target machine and retry.',
    },
    unsupported: {
      title: 'Older Bridge does not support preflight',
      sourceDetail:
        'The source machine is running an older Bridge that does not support cross-machine delivery preflight yet. Existing project and delivery flows continue normally; upgrade that Bridge to enable preflight.',
      targetDetail:
        'The target machine is running an older Bridge that does not support cross-machine delivery preflight yet. Existing project and delivery flows continue normally; upgrade that Bridge to enable preflight.',
    },
    busy: {
      title: 'Machine busy with another preflight check',
      sourceDetail:
        'The source machine is currently running another delivery preflight probe. Wait a moment and retry.',
      targetDetail:
        'The target machine is currently running another delivery preflight probe. Wait a moment and retry.',
    },
    timed_out: {
      title: 'Local Git preflight timed out',
      sourceDetail:
        'The local read-only Git check timed out on the source machine before completing. Retry when the machine is responsive.',
      targetDetail:
        'The local read-only Git check timed out on the target machine before completing. Retry when the machine is responsive.',
    },
    workspace_unavailable: {
      title: 'Project workspace directory unavailable',
      sourceDetail:
        'The source project directory is missing, inaccessible, or no longer in the source machine’s advertised working directories.',
      targetDetail:
        'The target project directory is missing, inaccessible, or no longer in the target machine’s advertised working directories.',
    },
    repository_unavailable: {
      title: 'Canonical GitHub repository unavailable',
      sourceDetail:
        'Could not verify a Git repository root with a single canonical GitHub origin remote on the source machine.',
      targetDetail:
        'Could not verify a Git repository root with a single canonical GitHub origin remote on the target machine.',
    },
    commit_unavailable: {
      title: 'Commit or tree not present locally',
      sourceDetail:
        'The accepted delivery commit or its readable Git tree object is not present locally on the source machine. Preflight does not run git fetch.',
      targetDetail:
        'The accepted delivery commit or its readable Git tree object is not present locally on the target machine. Preflight does not run git fetch.',
    },
  } satisfies Record<ProjectHandoffSideStatus, SideStatusCopy>,

  mismatchStatuses: {
    repository_mismatch: {
      title: 'Canonical GitHub repositories do not match',
      detail:
        'Both machines have readable Git repositories, but their canonical GitHub origin identities differ. No repository or object evidence is displayed.',
    },
    tree_mismatch: {
      title: 'Local Git tree objects do not match',
      detail:
        'Both machines have the commit locally, but their local Git tree hashes differ. No repository or object evidence is displayed.',
    },
  } satisfies Record<ProjectHandoffMismatchStatus, MismatchStatusCopy>,

  unsupportedHubTitle: 'This Hub does not support cross-machine preflight yet',
  unsupportedHubDescription:
    'The connected Hub version does not expose the cross-machine delivery preflight endpoint yet. Existing project, task execution, and delivery workflows continue normally.',

  errors: {
    PROJECT_HANDOFF_SAME_MACHINE:
      'The target project must belong to a different physical machine than the source project.',
    PROJECT_HANDOFF_SCOPE_CHANGED:
      'Project, machine, directory, or delivery state changed during the preflight check. Refresh and retry.',
    PROJECT_DIRECTORY_UNAVAILABLE:
      'Either the source or target project directory is no longer advertised by its machine.',
    PROJECT_ARCHIVED:
      'Either the source or target project is archived. Cross-machine preflight is only available for active projects.',
    PROJECT_DELIVERY_UNVERIFIED:
      'Only accepted deliveries with a valid full Git commit hash can run cross-machine preflight.',
    BAD_TARGET_PROJECT: 'Select a valid active target project on another machine.',
    BAD_REQUEST: 'Invalid cross-machine preflight request payload.',
    BAD_CURSOR: 'Target project pagination cursor is invalid. Refresh target projects and retry.',
    NOT_FOUND:
      'The source project, target project, task, delivery, or bound machine was not found under this account.',
    STORE_ERROR: 'The server could not read project handoff state. Retry shortly.',
    INVALID_HANDOFF_RESPONSE:
      'Received an invalid or untrusted preflight response from the server. Result was rejected and not treated as ready.',
    UNAUTHORIZED: 'Your session has expired. Sign in again to continue.',
    NETWORK_ERROR: 'Could not reach ProofBuddy Hub. Check your connection and retry.',
    UNKNOWN_ERROR: 'An unexpected error occurred during cross-machine preflight. Retry.',
  } satisfies Record<ProjectHandoffErrorKey, string>,
};

export type ProjectHandoffPreflightText = typeof en;

const zh: ProjectHandoffPreflightText = {
  toggleOpenButton: '跨机器预检',
  toggleCloseButton: '收起跨机器预检',
  panelTitle: '跨机器交付预检',
  panelSubtitle: '只读核验两端本地 Git 仓库身份、提交与树对象。',
  closePanel: '关闭预检面板',
  refreshCandidates: '刷新目标项目',
  copy: '复制',
  copied: '已复制',

  sourceSectionLabel: '源项目',
  targetSectionLabel: '目标项目',
  projectLabel: '项目',
  machineLabel: '机器',
  directoryLabel: '目录',

  machineOnline: '在线',
  machineOffline: '离线',
  machineUnavailable: '机器不可用',
  legacyBridgeBadge: '旧版端点',
  legacyBridgeHint:
    '该在线机器的端点尚未声明跨机器预检能力。仍可执行预检以获取 Hub/端点的实时状态；现有项目与交付流程不受影响。',
  offlineMachineHint:
    '缓存状态显示该机器当前离线。仍可执行预检以核对 Hub 的实时连接状态。',

  targetSelectLabel: '另一台机器上的目标项目',
  targetSelectPlaceholder: '请选择另一台机器上的活跃项目…',
  loadingCandidates: '正在加载目标项目…',
  loadMoreTargets: '加载更多目标项目',
  loadingMoreTargets: '正在加载更多目标项目…',

  emptyMorePagesTitle: '已加载页中暂无跨机器目标项目',
  emptyMorePagesDescription:
    '当前已加载的项目页仅包含已归档项目或同一台机器上的项目。请继续加载更多目标项目以查看后续分页。',
  emptyNoTargetsTitle: '暂无可用的跨机器目标项目',
  emptyNoTargetsDescription:
    '需要在当前账号下的另一台机器上创建或保留活跃项目，才能执行跨机器交付预检。',
  candidatesErrorTitle: '无法加载目标项目',
  retryLoadCandidates: '重试加载项目',

  runButton: '执行预检',
  runningButton: '正在核验本地 Git 对象…',
  checkingStatus: '正在核验两端本地仓库、提交与树对象…',
  retryButton: '重试',
  checkAgainButton: '重新检查',

  readyBadge: '已就绪 · 本地对象已核验',
  readyTitle: '两端本地 Git 证据一致',
  readyRepositoryLabel: '规范仓库',
  readyCommitLabel: '已核验提交',
  readyTreeLabel: '已核验树对象',
  readyLocalOnlyNotice:
    '仅限当次本地对象核验：本次预检只核实检查时两端的本地 Git 对象与 origin 仓库身份，不会执行 git fetch、checkout、检查远程分支、传输文件，也不会启动或恢复任务运行。',

  sideBadges: {
    source: '源机器',
    target: '目标机器',
  },
  mismatchBadge: '双端不一致',

  sideStatuses: {
    offline: {
      title: '机器离线',
      sourceDetail: '预检期间源机器端点离线或已断开连接。请重新连接源机器后重试。',
      targetDetail: '预检期间目标机器端点离线或已断开连接。请重新连接目标机器后重试。',
    },
    unsupported: {
      title: '旧版端点暂不支持预检',
      sourceDetail:
        '源机器正在运行旧版端点，暂不支持跨机器交付预检。原有项目与交付流程可继续正常使用；升级该端点后可开启预检。',
      targetDetail:
        '目标机器正在运行旧版端点，暂不支持跨机器交付预检。原有项目与交付流程可继续正常使用；升级该端点后可开启预检。',
    },
    busy: {
      title: '机器正忙于其他预检',
      sourceDetail: '源机器当前正在处理另一项交付预检探测，请稍后重试。',
      targetDetail: '目标机器当前正在处理另一项交付预检探测，请稍后重试。',
    },
    timed_out: {
      title: '本地 Git 预检超时',
      sourceDetail: '源机器上的只读本地 Git 检查未能在时限内完成，请稍后重试。',
      targetDetail: '目标机器上的只读本地 Git 检查未能在时限内完成，请稍后重试。',
    },
    workspace_unavailable: {
      title: '项目工作目录不可用',
      sourceDetail: '源项目目录不存在、无法访问，或已不在源机器公布的工作目录列表中。',
      targetDetail: '目标项目目录不存在、无法访问，或已不在目标机器公布的工作目录列表中。',
    },
    repository_unavailable: {
      title: '无法确认规范 GitHub 仓库',
      sourceDetail: '无法在源机器的项目根目录确认唯一的规范 GitHub origin 仓库地址。',
      targetDetail: '无法在目标机器的项目根目录确认唯一的规范 GitHub origin 仓库地址。',
    },
    commit_unavailable: {
      title: '本地缺少提交或树对象',
      sourceDetail: '源机器本地缺少该已验收提交或其可读树对象（预检不会自动执行 git fetch）。',
      targetDetail: '目标机器本地缺少该已验收提交或其可读树对象（预检不会自动执行 git fetch）。',
    },
  },

  mismatchStatuses: {
    repository_mismatch: {
      title: '两端规范 GitHub 仓库不一致',
      detail: '两端均可读出 Git 仓库，但其规范 GitHub origin 身份不同。为避免误判，不展示仓库或对象证据。',
    },
    tree_mismatch: {
      title: '两端本地 Git 树对象不一致',
      detail: '两端本地均存在该提交，但解析出的本地 Git 树对象哈希不一致。不展示仓库或对象证据。',
    },
  },

  unsupportedHubTitle: '当前 Hub 版本暂不支持跨机器预检',
  unsupportedHubDescription:
    '已连接的 Hub 尚未提供跨机器交付预检接口。原有的项目、任务执行与交付验收流程仍可正常使用。',

  errors: {
    PROJECT_HANDOFF_SAME_MACHINE: '目标项目必须位于与源项目不同的物理机器上。',
    PROJECT_HANDOFF_SCOPE_CHANGED: '预检期间项目、机器、目录或交付状态发生变化，请刷新后重试。',
    PROJECT_DIRECTORY_UNAVAILABLE: '源项目或目标项目的目录已不在对应机器的公布目录列表中。',
    PROJECT_ARCHIVED: '源项目或目标项目已归档，跨机器预检仅适用于活跃项目。',
    PROJECT_DELIVERY_UNVERIFIED: '只有包含有效完整 Git 提交哈希的已验收交付才能执行跨机器预检。',
    BAD_TARGET_PROJECT: '请选择另一台机器上有效的活跃目标项目。',
    BAD_REQUEST: '跨机器预检请求格式无效。',
    BAD_CURSOR: '目标项目分页游标无效，请刷新目标项目列表后重试。',
    NOT_FOUND: '当前账号下未找到对应的源项目、目标项目、任务、交付记录或绑定机器。',
    STORE_ERROR: '服务端暂时无法读取项目预检状态，请稍后重试。',
    INVALID_HANDOFF_RESPONSE:
      '服务端返回了无效或不可信的预检响应，已拒绝该结果且不会标记为就绪。',
    UNAUTHORIZED: '当前登录状态已失效，请重新登录后继续。',
    NETWORK_ERROR: '无法连接到 ProofBuddy Hub，请检查网络后重试。',
    UNKNOWN_ERROR: '执行跨机器预检时发生未知错误，请重试。',
  },
};

export const projectHandoffPreflightText: Record<'en' | 'zh', ProjectHandoffPreflightText> = {
  en,
  zh,
};

export function describeProjectHandoffSideDetail(
  status: ProjectHandoffSideStatus,
  side: ProjectHandoffSide,
  copy: ProjectHandoffPreflightText,
): string {
  const entry = copy.sideStatuses[status];
  return side === 'source' ? entry.sourceDetail : entry.targetDetail;
}

export function describeProjectHandoffError(
  err: unknown,
  copy: ProjectHandoffPreflightText,
): string {
  if (isProjectHandoffUnsupportedHubError(err)) {
    return copy.unsupportedHubDescription;
  }

  const code = extractProjectHandoffErrorCode(err);
  if (code) {
    if (code === 'INVALID_TOKEN' || code === 'UNAUTHORIZED') {
      return copy.errors.UNAUTHORIZED;
    }
    if (Object.prototype.hasOwnProperty.call(copy.errors, code)) {
      const mapped = (copy.errors as Record<string, string | undefined>)[code];
      if (mapped) {
        return mapped;
      }
    }
  }

  if (err instanceof ProjectWorkApiError) {
    if (err.status === 401) return copy.errors.UNAUTHORIZED;
    if (err.status >= 500) return copy.errors.STORE_ERROR;
    const msg = err.message.trim();
    if (msg && !/\bagents?\b/i.test(msg)) {
      return msg;
    }
    return copy.errors.UNKNOWN_ERROR;
  }

  if (err && typeof err === 'object') {
    const candidate = err as { status?: unknown; message?: unknown; name?: unknown };
    if (typeof candidate.status === 'number') {
      if (candidate.status === 401) return copy.errors.UNAUTHORIZED;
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
      const msg = candidate.message.trim();
      if (!/\bagents?\b/i.test(msg)) {
        return msg;
      }
    }
  }

  return copy.errors.UNKNOWN_ERROR;
}
