import type { Language } from './types';
import type {
  RuntimeAssetIdErrorCode,
  RuntimeAssetListErrorCode,
  RuntimeAssetStatus,
  RuntimeBearerEnvErrorCode,
  RuntimeMCPUrlErrorCode,
  RuntimeSkillMarkdownErrorCode,
} from './runtimeAssets';

export const runtimeAssetsText = {
  en: {
    sectionTitle: 'Runtime assets (MCP & Skills)',
    sectionSubtitle: 'Declarative HTTP MCP servers and Markdown skills synced to this machine.',
    manage: 'Manage assets',
    configure: 'Configure assets',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    loading: 'Loading runtime assets…',
    loadFailed: 'Could not load runtime assets for this machine.',
    retry: 'Retry',
    close: 'Close',
    save: 'Save changes',
    saving: 'Saving…',
    statusUnconfigured: 'Unconfigured',
    statusPending: 'Pending sync',
    statusApplied: 'Applied',
    statusError: 'Apply failed',
    desiredRevision: 'Desired',
    appliedRevision: 'Applied',
    editingBase: 'Draft base',
    updatedAt: 'Updated',
    mcpCountLabel: 'MCP',
    skillCountLabel: 'Skills',
    online: 'Online',
    offline: 'Offline',
    offlineNoticeTitle: 'Machine is offline — saving still works',
    offlineNoticeBody:
      'Saving now increments the desired revision (pending) on the Hub. This machine will automatically sync and apply it upon reconnecting.',
    legacyOnlineNotice:
      'This Bridge does not currently report runtime asset sync support. Saved changes will stay pending until the Bridge upgrades and reconnects.',
    continuityHint:
      'Changes take effect on the next runtime turn without breaking session continuity. In-flight turns keep their starting snapshot.',
    zeroSecretTitle: 'Zero-secret policy',
    zeroSecretBody:
      'Never paste API keys, bearer tokens, or passwords here. Credentials remain exclusively on the Bridge machine in PROOFBUDDY_MCP_* environment variables; ProofBuddy only stores the variable name.',
    mcpSectionTitle: 'HTTP MCP Servers',
    addMcp: 'Add MCP server',
    noMcpServers: 'No managed HTTP MCP servers configured for this machine.',
    mcpIdLabel: 'Server ID',
    mcpIdPlaceholder: 'docs',
    mcpRegisteredPrefix: 'Registered as',
    mcpUrlLabel: 'HTTP(S) Endpoint URL',
    mcpUrlPlaceholder: 'https://docs.example.com/mcp',
    mcpBearerEnvLabel: 'Bearer env variable (optional)',
    mcpBearerEnvPlaceholder: 'PROOFBUDDY_MCP_DOCS',
    mcpBearerEnvHint: 'Variable name on the Bridge host only (PROOFBUDDY_MCP_*).',
    removeMcp: 'Remove MCP server',
    skillsSectionTitle: 'Markdown Skills',
    addSkill: 'Add skill',
    noSkills: 'No managed skills configured for this machine.',
    skillsHint:
      'Each skill is written to <id>/SKILL.md with YAML front matter (name & description) and a Markdown body. Max 32 KiB per skill, 256 KiB total.',
    skillIdLabel: 'Skill ID',
    skillIdPlaceholder: 'standards',
    skillPathPrefix: 'Bridge path',
    skillMarkdownLabel: 'SKILL.md content',
    skillPreviewLabel: 'Front matter preview',
    skillBytesLabel: 'UTF-8 size',
    skillsTotalBytesLabel: 'Bundle total',
    removeSkill: 'Remove skill',
    savedPending: 'Saved revision {revision}. Sync is pending Bridge acknowledgement.',
    savedOffline: 'Saved revision {revision} while offline. It will sync when the machine reconnects.',
    savedUnchanged: 'Configuration matches revision {revision}.',
    refreshedClean: 'Refreshed latest sync status (rev {revision}, applied rev {applied}).',
    refreshedPreservedDraft:
      'Refreshed latest status (rev {revision}, applied rev {applied}). Your unsaved draft was preserved.',
    conflictTitle: 'Revision conflict — your unsaved draft was preserved',
    conflictBody:
      'Another update advanced this machine to revision {serverRev} ({status}, {mcpCount} MCP, {skillCount} Skills) while your draft was based on revision {baseRev}.',
    conflictKeepDraft: 'Update base to rev {revision} & keep my draft',
    conflictReloadServer: 'Reload server rev {revision} (discard draft)',
    conflictResolvedKeep: 'Base updated to rev {revision}. Your draft is ready to save.',
    conflictResolvedReload: 'Reloaded server revision {revision}.',
    conflictFetchFailed:
      'Revision conflict detected, and fetching the latest server revision failed. Your unsaved draft is intact — refresh and try again.',
    saveFailed: 'Could not save runtime assets.',
    unsavedChanges: 'Unsaved changes',
    upToDate: 'Up to date',
    validationIssuesSingle: '1 validation issue to fix before saving',
    validationIssuesPlural: '{count} validation issues to fix before saving',
    errIdRequired: 'Identifier is required.',
    errIdReserved: '"proofbridge" and "proofbuddy" are reserved identifiers.',
    errIdFormat: 'Use 1–48 lowercase ASCII letters, digits, or hyphens, starting with a letter.',
    errIdDuplicate: 'Identifiers must be unique within this list.',
    errUrlRequired: 'Endpoint URL is required.',
    errUrlWhitespace: 'URL must not contain leading, trailing, or embedded whitespace.',
    errUrlTooLong: 'URL must be 2048 bytes or fewer.',
    errUrlCredentials: 'URL must not embed username/password credentials.',
    errUrlQueryOrFragment: 'URL must not include ?query parameters or #fragments.',
    errUrlInvalid: 'Enter a valid absolute URL with a hostname.',
    errUrlScheme: 'Use https://, or http:// only for loopback hosts (localhost, 127.0.0.1, [::1]).',
    errBearerSecretLike:
      'Do not enter secret tokens, passwords, or key=value pairs here. Credentials stay on the Bridge machine — enter only a PROOFBUDDY_MCP_* environment variable name.',
    errBearerPrefix:
      'Only dedicated PROOFBUDDY_MCP_* environment variable names are allowed (credentials stay on the Bridge machine).',
    errBearerFormat:
      'Must match PROOFBUDDY_MCP_[A-Z0-9_]{1,48} (uppercase letters, digits, and underscores only).',
    errSkillEmpty: 'Skill Markdown cannot be empty.',
    errSkillNulByte: 'Skill Markdown must not contain NUL bytes.',
    errSkillTooLarge: 'Each skill must be 32 KiB (32,768 UTF-8 bytes) or smaller.',
    errSkillFrontMatterMissing:
      'Start with standard YAML front matter enclosed by --- lines and followed by body content.',
    errSkillFrontMatterInvalid:
      'YAML front matter could not be parsed. Use simple key: value pairs for name and description.',
    errSkillNameMissing: 'YAML front matter must include a non-empty name field.',
    errSkillDescriptionMissing: 'YAML front matter must include a non-empty description field.',
    errSkillBodyEmpty: 'Add non-empty Markdown instructions below the closing --- line.',
    errMcpLimit: 'At most 24 MCP servers can be configured per machine.',
    errSkillLimit: 'At most 24 skills can be configured per machine.',
    errSkillsBundleLimit: 'Total skill bundle size exceeds 256 KiB (262,144 UTF-8 bytes).',
  },
  zh: {
    sectionTitle: '运行时资产（MCP 与 Skill）',
    sectionSubtitle: '为当前机器声明式同步 HTTP MCP 服务与 Markdown Skill。',
    manage: '管理资产',
    configure: '配置资产',
    refresh: '刷新',
    refreshing: '刷新中…',
    loading: '正在读取运行时资产…',
    loadFailed: '无法读取当前机器的运行时资产。',
    retry: '重试',
    close: '关闭',
    save: '保存配置',
    saving: '保存中…',
    statusUnconfigured: '未配置',
    statusPending: '待同步',
    statusApplied: '已应用',
    statusError: '应用失败',
    desiredRevision: '期望版本',
    appliedRevision: '已应用',
    editingBase: '草稿基准',
    updatedAt: '更新时间',
    mcpCountLabel: 'MCP',
    skillCountLabel: 'Skill',
    online: '在线',
    offline: '离线',
    offlineNoticeTitle: '机器当前离线——仍可保存配置',
    offlineNoticeBody:
      '现在保存会在 Hub 递增期望版本（待同步）。该机器重新上线后将自动拉取并应用最新配置。',
    legacyOnlineNotice:
      '当前 Bridge 尚未声明支持运行时资产同步。保存的更新将保持待同步状态，待升级并重新连接后生效。',
    continuityHint:
      '更新将在下一轮对话生效且不中断会话续接；正在执行的轮次保持启动时的快照。',
    zeroSecretTitle: '零凭据策略',
    zeroSecretBody:
      '切勿在此粘贴 API Key、Bearer Token 或密码。凭据仅保留在 Bridge 所在机器的 PROOFBUDDY_MCP_* 环境变量中，ProofBuddy 只保存变量名。',
    mcpSectionTitle: 'HTTP MCP 服务',
    addMcp: '添加 MCP 服务',
    noMcpServers: '此机器尚未配置受管 HTTP MCP 服务。',
    mcpIdLabel: '服务 ID',
    mcpIdPlaceholder: 'docs',
    mcpRegisteredPrefix: '运行时注册名',
    mcpUrlLabel: 'HTTP(S) 服务地址',
    mcpUrlPlaceholder: 'https://docs.example.com/mcp',
    mcpBearerEnvLabel: 'Bearer 环境变量名（可选）',
    mcpBearerEnvPlaceholder: 'PROOFBUDDY_MCP_DOCS',
    mcpBearerEnvHint: '仅填写 Bridge 主机上的环境变量名（PROOFBUDDY_MCP_*）。',
    removeMcp: '移除 MCP 服务',
    skillsSectionTitle: 'Markdown Skill',
    addSkill: '添加 Skill',
    noSkills: '此机器尚未配置受管 Skill。',
    skillsHint:
      '每个 Skill 按 <id>/SKILL.md 写入 Bridge，需含标准 YAML front matter（name 与 description）及正文。单个不超过 32 KiB，总计不超过 256 KiB。',
    skillIdLabel: 'Skill ID',
    skillIdPlaceholder: 'standards',
    skillPathPrefix: 'Bridge 路径',
    skillMarkdownLabel: 'SKILL.md 内容',
    skillPreviewLabel: 'Front matter 预览',
    skillBytesLabel: 'UTF-8 大小',
    skillsTotalBytesLabel: 'Skill 总大小',
    removeSkill: '移除 Skill',
    savedPending: '已保存版本 rev {revision}，等待 Bridge 应用回执。',
    savedOffline: '已在离线状态下保存版本 rev {revision}，机器重连后将自动同步。',
    savedUnchanged: '配置与服务端版本 rev {revision} 一致。',
    refreshedClean: '已刷新同步状态（期望 rev {revision}，已应用 rev {applied}）。',
    refreshedPreservedDraft:
      '已刷新同步状态（期望 rev {revision}，已应用 rev {applied}），你的未保存草稿已保留。',
    conflictTitle: '检测到版本冲突——你的未保存草稿已保留',
    conflictBody:
      '其他客户端已将该机器推进至版本 rev {serverRev}（{status}，{mcpCount} 个 MCP，{skillCount} 个 Skill），而你的草稿基于 rev {baseRev}。',
    conflictKeepDraft: '更新基准至 rev {revision} 并保留我的草稿',
    conflictReloadServer: '重新加载服务端 rev {revision}（放弃草稿）',
    conflictResolvedKeep: '已将基准更新为 rev {revision}，你的草稿可直接保存。',
    conflictResolvedReload: '已重新加载服务端版本 rev {revision}。',
    conflictFetchFailed:
      '检测到版本冲突，但拉取最新服务端版本失败。你的未保存草稿仍完整保留，请刷新后重试。',
    saveFailed: '保存运行时资产失败。',
    unsavedChanges: '有未保存更改',
    upToDate: '已同步最新',
    validationIssuesSingle: '保存前需修复 1 处校验问题',
    validationIssuesPlural: '保存前需修复 {count} 处校验问题',
    errIdRequired: '请填写标识符。',
    errIdReserved: '"proofbridge" 和 "proofbuddy" 为保留名称，不可使用。',
    errIdFormat: '需以小写字母开头，仅含小写 ASCII 字母、数字和连字符，长度 1–48。',
    errIdDuplicate: '同一列表中的标识符必须唯一。',
    errUrlRequired: '请填写服务地址 URL。',
    errUrlWhitespace: 'URL 不能包含首尾或内部空白字符。',
    errUrlTooLong: 'URL 长度不能超过 2048 字节。',
    errUrlCredentials: 'URL 不能内嵌用户名或密码凭据。',
    errUrlQueryOrFragment: 'URL 不能包含 ? 查询参数或 # 片段。',
    errUrlInvalid: '请输入包含有效主机名的完整 URL。',
    errUrlScheme: '仅支持 https://，或指向本机回环地址（localhost、127.0.0.1、[::1]）的 http://。',
    errBearerSecretLike:
      '切勿输入真实 Token、密码或键值对。凭据只保留在 Bridge 机器上——此处仅填写 PROOFBUDDY_MCP_* 环境变量名。',
    errBearerPrefix: '仅允许专用的 PROOFBUDDY_MCP_* 环境变量名（凭据保留在 Bridge 机器上）。',
    errBearerFormat: '必须符合 PROOFBUDDY_MCP_[A-Z0-9_]{1,48}（仅限大写字母、数字和下划线）。',
    errSkillEmpty: 'Skill Markdown 内容不能为空。',
    errSkillNulByte: 'Skill Markdown 不能包含 NUL 空字符。',
    errSkillTooLarge: '单个 Skill 不能超过 32 KiB（32,768 UTF-8 字节）。',
    errSkillFrontMatterMissing: '必须以 --- 包裹的标准 YAML front matter 开头，并附带正文内容。',
    errSkillFrontMatterInvalid:
      '无法解析 YAML front matter，请为 name 和 description 使用标准的 key: value 写法。',
    errSkillNameMissing: 'YAML front matter 必须包含非空的 name 字段。',
    errSkillDescriptionMissing: 'YAML front matter 必须包含非空的 description 字段。',
    errSkillBodyEmpty: '请在结束的 --- 分隔线之后填写非空 Markdown 正文。',
    errMcpLimit: '每台机器最多配置 24 个 MCP 服务。',
    errSkillLimit: '每台机器最多配置 24 个 Skill。',
    errSkillsBundleLimit: '所有 Skill 总大小不能超过 256 KiB（262,144 UTF-8 字节）。',
  },
} as const;

export type RuntimeAssetsText = (typeof runtimeAssetsText)[Language];

export function formatRuntimeAssetTemplate(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key: string) =>
    key in vars ? String(vars[key]) : `{${key}}`,
  );
}

export function runtimeAssetStatusLabel(
  status: RuntimeAssetStatus,
  copy: RuntimeAssetsText,
): string {
  switch (status) {
    case 'pending':
      return copy.statusPending;
    case 'applied':
      return copy.statusApplied;
    case 'error':
      return copy.statusError;
    default:
      return copy.statusUnconfigured;
  }
}

export function runtimeAssetIdErrorMessage(
  code: RuntimeAssetIdErrorCode,
  copy: RuntimeAssetsText,
): string {
  switch (code) {
    case 'id_required':
      return copy.errIdRequired;
    case 'id_reserved':
      return copy.errIdReserved;
    case 'id_duplicate':
      return copy.errIdDuplicate;
    default:
      return copy.errIdFormat;
  }
}

export function runtimeMCPUrlErrorMessage(
  code: RuntimeMCPUrlErrorCode,
  copy: RuntimeAssetsText,
): string {
  switch (code) {
    case 'url_required':
      return copy.errUrlRequired;
    case 'url_whitespace':
      return copy.errUrlWhitespace;
    case 'url_too_long':
      return copy.errUrlTooLong;
    case 'url_credentials':
      return copy.errUrlCredentials;
    case 'url_query_or_fragment':
      return copy.errUrlQueryOrFragment;
    case 'url_scheme':
      return copy.errUrlScheme;
    default:
      return copy.errUrlInvalid;
  }
}

export function runtimeBearerEnvErrorMessage(
  code: RuntimeBearerEnvErrorCode,
  copy: RuntimeAssetsText,
): string {
  switch (code) {
    case 'bearer_env_secret_like':
      return copy.errBearerSecretLike;
    case 'bearer_env_prefix':
      return copy.errBearerPrefix;
    default:
      return copy.errBearerFormat;
  }
}

export function runtimeSkillMarkdownErrorMessage(
  code: RuntimeSkillMarkdownErrorCode,
  copy: RuntimeAssetsText,
): string {
  switch (code) {
    case 'skill_empty':
      return copy.errSkillEmpty;
    case 'skill_nul_byte':
      return copy.errSkillNulByte;
    case 'skill_too_large':
      return copy.errSkillTooLarge;
    case 'skill_frontmatter_missing':
      return copy.errSkillFrontMatterMissing;
    case 'skill_frontmatter_invalid':
      return copy.errSkillFrontMatterInvalid;
    case 'skill_name_missing':
      return copy.errSkillNameMissing;
    case 'skill_description_missing':
      return copy.errSkillDescriptionMissing;
    default:
      return copy.errSkillBodyEmpty;
  }
}

export function runtimeAssetListErrorMessage(
  code: RuntimeAssetListErrorCode,
  copy: RuntimeAssetsText,
): string {
  switch (code) {
    case 'mcp_limit_exceeded':
      return copy.errMcpLimit;
    case 'skill_limit_exceeded':
      return copy.errSkillLimit;
    default:
      return copy.errSkillsBundleLimit;
  }
}
