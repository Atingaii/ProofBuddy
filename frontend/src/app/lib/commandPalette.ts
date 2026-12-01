import type { Agent, Language, OrchestrationRun, Session } from './types';
import type { Project } from './projectWork';
import { directoryBasename, isProjectArchived } from './projectWork';
import { PRIMARY_DESTINATIONS, destinationLabel } from './workspaceShell';

export const COMMAND_PALETTE_TABS = [
  'all',
  'sessions',
  'runs',
  'projects',
  'machines',
  'actions',
] as const;

export type CommandPaletteTab = (typeof COMMAND_PALETTE_TABS)[number];

export type CommandPaletteItemKind =
  | 'session'
  | 'run'
  | 'project'
  | 'machine'
  | 'action';

export type CommandPaletteActionId =
  | 'navigate'
  | 'open-settings'
  | 'open-machine'
  | 'toggle-theme'
  | 'toggle-language';

export type CommandPaletteItem = {
  readonly id: string;
  readonly kind: CommandPaletteItemKind;
  readonly title: string;
  readonly subtitle?: string;
  readonly meta?: string;
  readonly badge?: string;
  readonly statusTone?: 'online' | 'offline' | 'active' | 'archived' | 'default';
  readonly archived?: boolean;
  readonly targetPath?: string;
  readonly actionId: CommandPaletteActionId;
  readonly agentId?: string;
  readonly searchTerms: readonly string[];
  readonly updatedAt: number;
};

export type CommandPaletteSection = {
  readonly id: string;
  readonly kind: CommandPaletteItemKind | 'recent';
  readonly title: string;
  readonly items: readonly CommandPaletteItem[];
};

export type CommandPaletteSnapshot = {
  readonly sessions: readonly Session[];
  readonly runs: readonly OrchestrationRun[];
  readonly projects: readonly Project[];
  readonly agents: readonly Agent[];
};

export type BuildCommandPaletteInput = {
  readonly snapshot: CommandPaletteSnapshot;
  readonly language: Language;
  readonly isAdmin: boolean;
  readonly isDarkMode: boolean;
  readonly currentUrl: string;
};

export function rotateCommandPaletteTab(
  current: CommandPaletteTab,
  direction: 'next' | 'previous',
): CommandPaletteTab {
  const index = COMMAND_PALETTE_TABS.indexOf(current);
  const delta = direction === 'next' ? 1 : -1;
  const count = COMMAND_PALETTE_TABS.length;
  return COMMAND_PALETTE_TABS[(index + delta + count) % count];
}

export function normalizePaletteSearch(raw: string): string[] {
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function normalizeUrlForComparison(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '/';
  return trimmed.endsWith('/') && trimmed.length > 1 ? trimmed.slice(0, -1) : trimmed;
}

export function buildCommandPaletteItems(input: BuildCommandPaletteInput): CommandPaletteItem[] {
  const zh = input.language === 'zh';
  const agentsById = new Map<string, Agent>();
  for (const agent of input.snapshot.agents) {
    if (agent.id) agentsById.set(agent.id, agent);
  }

  const items: CommandPaletteItem[] = [];

  for (const session of input.snapshot.sessions) {
    if (!session.id) continue;
    const machine = agentsById.get(session.agentId);
    const machineName = machine?.name || machine?.hostname || session.agentId;
    const title = (session.title || '').trim() || (zh ? '未命名对话' : 'Untitled session');
    const runtime = (session.runtime || '').trim();
    items.push({
      id: `session:${session.id}`,
      kind: 'session',
      title,
      subtitle: machineName,
      meta: session.id,
      badge: runtime || undefined,
      statusTone: machine?.online ? 'online' : 'default',
      archived: false,
      targetPath: `/?sid=${encodeURIComponent(session.id)}`,
      actionId: 'navigate',
      searchTerms: [title, session.id, machineName, runtime, 'chat', 'session', '单聊'],
      updatedAt: session.updatedAt || session.createdAt || 0,
    });
  }

  for (const run of input.snapshot.runs) {
    if (!run.id) continue;
    const machine = agentsById.get(run.agentId);
    const machineName = machine?.name || machine?.hostname || run.agentId;
    const title = (run.title || '').trim() || (zh ? '未命名运行' : 'Untitled run');
    const archived = Boolean(run.archivedAt && run.archivedAt > 0);
    const running = run.status === 'running' || run.status === 'queued';
    items.push({
      id: `run:${run.id}`,
      kind: 'run',
      title,
      subtitle: `${machineName}${run.cwd ? ` · ${directoryBasename(run.cwd)}` : ''}`,
      meta: run.id,
      badge: archived ? (zh ? '已归档' : 'Archived') : run.status,
      statusTone: archived ? 'archived' : running ? 'active' : 'default',
      archived,
      targetPath: `/orchestrate/runs/${encodeURIComponent(run.id)}`,
      actionId: 'navigate',
      searchTerms: [title, run.id, machineName, run.status, run.cwd || '', run.mode, 'orchestration', 'run', '协作'],
      updatedAt: run.updatedAt || run.createdAt || 0,
    });
  }

  for (const project of input.snapshot.projects) {
    if (!project.id) continue;
    const machine = agentsById.get(project.agentId);
    const machineName = machine?.name || machine?.hostname || project.agentId;
    const archived = isProjectArchived(project);
    items.push({
      id: `project:${project.id}`,
      kind: 'project',
      title: project.name,
      subtitle: `${machineName} · ${directoryBasename(project.cwd) || project.cwd}`,
      meta: project.cwd,
      badge: archived ? (zh ? '已归档' : 'Archived') : (zh ? '活跃' : 'Active'),
      statusTone: archived ? 'archived' : machine?.online ? 'online' : 'default',
      archived,
      targetPath: `/work/projects/${encodeURIComponent(project.id)}`,
      actionId: 'navigate',
      searchTerms: [project.name, project.id, project.cwd, machineName, 'project', 'work', '项目'],
      updatedAt: project.createdAt || 0,
    });
  }

  for (const agent of input.snapshot.agents) {
    if (!agent.id) continue;
    const title = agent.name || agent.hostname || agent.id;
    items.push({
      id: `machine:${agent.id}`,
      kind: 'machine',
      title,
      subtitle: agent.hostname && agent.hostname !== title ? agent.hostname : agent.machineId || agent.id,
      meta: agent.version ? `v${agent.version}` : agent.id,
      badge: agent.online ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline'),
      statusTone: agent.online ? 'online' : 'offline',
      archived: false,
      actionId: 'open-machine',
      agentId: agent.id,
      searchTerms: [title, agent.hostname || '', agent.id, agent.machineId || '', ...(agent.workingDirs || []), 'machine', 'bridge', 'endpoint', '机器'],
      updatedAt: agent.lastSeenAt || 0,
    });
  }

  for (const dest of PRIMARY_DESTINATIONS) {
    const label = destinationLabel(dest, input.language, 'full');
    items.push({
      id: `action:nav:${dest.id}`,
      kind: 'action',
      title: zh ? `前往 ${label}` : `Go to ${label}`,
      subtitle: dest.path,
      actionId: 'navigate',
      targetPath: dest.path,
      statusTone: 'default',
      archived: false,
      searchTerms: [label, dest.labelEn, dest.labelZh, dest.path, dest.id],
      updatedAt: 0,
    });
  }

  items.push(
    {
      id: 'action:nav:usage',
      kind: 'action',
      title: zh ? '打开用量总览' : 'Open Usage Overview',
      subtitle: '/orchestrate/usage',
      actionId: 'navigate',
      targetPath: '/orchestrate/usage',
      statusTone: 'default',
      archived: false,
      searchTerms: ['usage', 'stats', 'tokens', 'cost', '用量', '统计'],
      updatedAt: 0,
    },
    ...(input.isAdmin
      ? [
          {
            id: 'action:nav:admin',
            kind: 'action' as const,
            title: zh ? '打开管理员用量面板' : 'Open Admin Dashboard',
            subtitle: '/admin/usage',
            actionId: 'navigate' as const,
            targetPath: '/admin/usage',
            statusTone: 'default' as const,
            archived: false,
            searchTerms: ['admin', 'users', 'dashboard', '管理员'],
            updatedAt: 0,
          },
        ]
      : []),
    {
      id: 'action:settings',
      kind: 'action',
      title: zh ? '打开设置与机器管理' : 'Open Settings & Machines',
      subtitle: zh ? '连接 Bridge、CLI 预设、MCP 自动化与账号' : 'Connect Bridge, CLI presets, MCP automation, and account',
      actionId: 'open-settings',
      statusTone: 'default',
      archived: false,
      searchTerms: ['settings', 'machines', 'bridge', 'mcp', 'logout', 'preferences', '设置', '机器', '退出'],
      updatedAt: 0,
    },
    {
      id: 'action:theme',
      kind: 'action',
      title: input.isDarkMode
        ? zh ? '切换到浅色主题' : 'Switch to Light theme'
        : zh ? '切换到深色主题' : 'Switch to Dark theme',
      actionId: 'toggle-theme',
      statusTone: 'default',
      archived: false,
      searchTerms: ['theme', 'dark', 'light', 'appearance', '主题', '深色', '浅色'],
      updatedAt: 0,
    },
    {
      id: 'action:language',
      kind: 'action',
      title: zh ? '切换界面语言为 English' : 'Switch language to 中文',
      actionId: 'toggle-language',
      statusTone: 'default',
      archived: false,
      searchTerms: ['language', 'english', 'chinese', 'zh', 'en', '语言', '中文'],
      updatedAt: 0,
    },
    {
      id: 'action:help',
      kind: 'action',
      title: zh ? '打开帮助与使用指南' : 'Open Help & Guide',
      subtitle: '/help',
      actionId: 'navigate',
      targetPath: '/help',
      statusTone: 'default',
      archived: false,
      searchTerms: ['help', 'guide', 'docs', '帮助', '指南'],
      updatedAt: 0,
    },
    {
      id: 'action:updates',
      kind: 'action',
      title: zh ? '查看版本更新记录' : 'Open Updates',
      subtitle: '/updates',
      actionId: 'navigate',
      targetPath: '/updates',
      statusTone: 'default',
      archived: false,
      searchTerms: ['updates', 'changelog', 'release', '更新'],
      updatedAt: 0,
    },
  );

  return items;
}

export function scoreCommandPaletteItem(item: CommandPaletteItem, terms: readonly string[]): number {
  if (terms.length === 0) return 1;
  const titleLower = item.title.toLowerCase();
  const haystack = [
    titleLower,
    (item.subtitle || '').toLowerCase(),
    (item.meta || '').toLowerCase(),
    ...item.searchTerms.map((term) => term.toLowerCase()),
  ].join(' ');

  let score = 0;
  for (const term of terms) {
    if (!haystack.includes(term)) {
      return -1;
    }
    if (titleLower === term) {
      score += 120;
    } else if (titleLower.startsWith(term)) {
      score += 80;
    } else if (titleLower.includes(term)) {
      score += 48;
    } else {
      score += 18;
    }
  }
  if (item.statusTone === 'online' || item.statusTone === 'active') {
    score += 6;
  }
  return score;
}

function matchesTab(item: CommandPaletteItem, tab: CommandPaletteTab): boolean {
  if (tab === 'all') return true;
  if (tab === 'sessions') return item.kind === 'session';
  if (tab === 'runs') return item.kind === 'run';
  if (tab === 'projects') return item.kind === 'project';
  if (tab === 'machines') return item.kind === 'machine';
  return item.kind === 'action';
}

export function buildCommandPaletteSections(input: {
  readonly items: readonly CommandPaletteItem[];
  readonly tab: CommandPaletteTab;
  readonly query: string;
  readonly currentUrl: string;
  readonly language: Language;
}): CommandPaletteSection[] {
  const zh = input.language === 'zh';
  const terms = normalizePaletteSearch(input.query);
  const currentNormalized = normalizeUrlForComparison(input.currentUrl);

  const scored: Array<{ item: CommandPaletteItem; score: number }> = [];
  for (const item of input.items) {
    if (!matchesTab(item, input.tab)) continue;
    const score = scoreCommandPaletteItem(item, terms);
    if (score < 0) continue;
    scored.push({ item, score });
  }

  scored.sort((a, b) => {
    const aArchived = a.item.archived ? 1 : 0;
    const bArchived = b.item.archived ? 1 : 0;
    if (aArchived !== bArchived) return aArchived - bArchived;
    if (terms.length > 0 && a.score !== b.score) return b.score - a.score;
    if (a.item.updatedAt !== b.item.updatedAt) return b.item.updatedAt - a.item.updatedAt;
    return a.item.title.localeCompare(b.item.title);
  });

  if (input.tab !== 'all') {
    const list = scored.map((entry) => entry.item);
    if (list.length === 0) return [];
    const titles: Record<Exclude<CommandPaletteTab, 'all'>, string> = {
      sessions: zh ? '单聊会话' : 'Chat sessions',
      runs: zh ? '协作运行' : 'Orchestration runs',
      projects: zh ? '项目' : 'Projects',
      machines: zh ? '机器端点' : 'Machines',
      actions: zh ? '快捷操作' : 'Actions',
    };
    const kindMap: Record<Exclude<CommandPaletteTab, 'all'>, CommandPaletteItemKind> = {
      sessions: 'session',
      runs: 'run',
      projects: 'project',
      machines: 'machine',
      actions: 'action',
    };
    return [
      {
        id: input.tab,
        kind: kindMap[input.tab],
        title: titles[input.tab],
        items: list.slice(0, 40),
      },
    ];
  }

  const sections: CommandPaletteSection[] = [];

  if (terms.length === 0) {
    const recentCandidates = scored
      .map((entry) => entry.item)
      .filter(
        (item) =>
          (item.kind === 'session' || item.kind === 'run' || item.kind === 'project') &&
          !item.archived &&
          (!item.targetPath || normalizeUrlForComparison(item.targetPath) !== currentNormalized),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 5);
    if (recentCandidates.length > 0) {
      sections.push({
        id: 'recent',
        kind: 'recent',
        title: zh ? '最近访问' : 'Recent',
        items: recentCandidates,
      });
    }
  }

  const recentIds = new Set(sections[0]?.items.map((item) => item.id) || []);
  const order: Array<{ kind: CommandPaletteItemKind; title: string; limit: number }> = [
    { kind: 'project', title: zh ? '项目' : 'Projects', limit: terms.length ? 8 : 5 },
    { kind: 'run', title: zh ? '协作运行' : 'Orchestration runs', limit: terms.length ? 8 : 5 },
    { kind: 'session', title: zh ? '单聊会话' : 'Chat sessions', limit: terms.length ? 8 : 5 },
    { kind: 'machine', title: zh ? '机器端点' : 'Machines', limit: terms.length ? 8 : 4 },
    { kind: 'action', title: zh ? '快捷操作' : 'Actions', limit: terms.length ? 10 : 8 },
  ];

  for (const group of order) {
    const list = scored
      .map((entry) => entry.item)
      .filter((item) => item.kind === group.kind && !recentIds.has(item.id))
      .slice(0, group.limit);
    if (list.length > 0) {
      sections.push({
        id: group.kind,
        kind: group.kind,
        title: group.title,
        items: list,
      });
    }
  }

  return sections;
}
