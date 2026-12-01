import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Command,
  FolderKanban,
  GitBranch,
  MessageSquare,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { listProjects, type Project } from '../../lib/projectWork';
import type { Agent, Language, OrchestrationRun, Session, UserAccount } from '../../lib/types';
import {
  buildCommandPaletteItems,
  buildCommandPaletteSections,
  COMMAND_PALETTE_TABS,
  rotateCommandPaletteTab,
  type CommandPaletteItem,
  type CommandPaletteSnapshot,
  type CommandPaletteTab,
} from '../../lib/commandPalette';
import { cn } from '../../lib/utils';
import { Button } from '../ui';

const EMPTY_SNAPSHOT: CommandPaletteSnapshot = {
  sessions: [],
  runs: [],
  projects: [],
  agents: [],
};

function tabLabel(tab: CommandPaletteTab, language: Language): string {
  const zh = language === 'zh';
  switch (tab) {
    case 'all':
      return zh ? '全部' : 'All';
    case 'sessions':
      return zh ? '单聊' : 'Sessions';
    case 'runs':
      return zh ? '协作' : 'Runs';
    case 'projects':
      return zh ? '项目' : 'Projects';
    case 'machines':
      return zh ? '机器' : 'Machines';
    case 'actions':
      return zh ? '操作' : 'Actions';
  }
}

function itemIcon(item: CommandPaletteItem) {
  switch (item.kind) {
    case 'session':
      return <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />;
    case 'run':
      return <GitBranch className="h-4 w-4 shrink-0" aria-hidden="true" />;
    case 'project':
      return <FolderKanban className="h-4 w-4 shrink-0" aria-hidden="true" />;
    case 'machine':
      return <Server className="h-4 w-4 shrink-0" aria-hidden="true" />;
    default:
      return <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
}

function badgeClass(tone: CommandPaletteItem['statusTone']): string {
  switch (tone) {
    case 'online':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'active':
      return 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300';
    case 'offline':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300';
    case 'archived':
      return 'border-border bg-muted text-muted-foreground';
    default:
      return 'border-border bg-muted/60 text-muted-foreground';
  }
}

export function CommandPalette({
  open,
  onClose,
  user,
  currentUrl,
  language,
  isDarkMode,
  onNavigate,
  onOpenSettings,
  onToggleTheme,
  onToggleLanguage,
}: {
  open: boolean;
  onClose: () => void;
  user: UserAccount;
  currentUrl: string;
  language: Language;
  isDarkMode: boolean;
  onNavigate: (path: string) => void;
  onOpenSettings: (agentId?: string) => void;
  onToggleTheme: () => void;
  onToggleLanguage: () => void;
}) {
  const zh = language === 'zh';
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<CommandPaletteTab>('all');
  const [snapshot, setSnapshot] = useState<CommandPaletteSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(false);
  const [failedSources, setFailedSources] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const reqGenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const prevFocusedRef = useRef<HTMLElement | null>(null);

  const loadSnapshot = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const gen = ++reqGenRef.current;
    const expectedUserId = user.id;

    setLoading(true);
    setFailedSources([]);

    const [sessionsRes, runsRes, projectsRes, agentsRes] = await Promise.allSettled([
      api<{ sessions?: Session[] }>('/api/sessions', { signal: controller.signal }),
      api<{ runs?: OrchestrationRun[] }>('/api/orchestrations?limit=40&archived=all', {
        signal: controller.signal,
      }),
      listProjects(undefined, controller.signal),
      api<{ agents?: Agent[] }>('/api/agents', { signal: controller.signal }),
    ]);

    if (controller.signal.aborted || gen !== reqGenRef.current || expectedUserId !== user.id) {
      return;
    }

    const errors: string[] = [];
    const nextSessions =
      sessionsRes.status === 'fulfilled' && Array.isArray(sessionsRes.value?.sessions)
        ? sessionsRes.value.sessions
        : (errors.push(zh ? '单聊会话' : 'sessions'), []);
    const nextRuns =
      runsRes.status === 'fulfilled' && Array.isArray(runsRes.value?.runs)
        ? runsRes.value.runs
        : (errors.push(zh ? '协作运行' : 'runs'), []);
    const nextProjects: Project[] =
      projectsRes.status === 'fulfilled' && Array.isArray(projectsRes.value?.projects)
        ? projectsRes.value.projects
        : (errors.push(zh ? '项目' : 'projects'), []);
    const nextAgents =
      agentsRes.status === 'fulfilled' && Array.isArray(agentsRes.value?.agents)
        ? agentsRes.value.agents
        : (errors.push(zh ? '机器' : 'machines'), []);

    setSnapshot({
      sessions: nextSessions,
      runs: nextRuns,
      projects: nextProjects,
      agents: nextAgents,
    });
    setFailedSources(errors);
    setLoading(false);
  }, [user.id, zh]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }
    prevFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setTab('all');
    setActiveIndex(0);
    void loadSnapshot();
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      abortRef.current?.abort();
      abortRef.current = null;
      const prev = prevFocusedRef.current;
      if (prev?.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open, loadSnapshot]);

  const allItems = useMemo(
    () =>
      buildCommandPaletteItems({
        snapshot,
        language,
        isAdmin: Boolean(user.isAdmin),
        isDarkMode,
        currentUrl,
      }),
    [currentUrl, isDarkMode, language, snapshot, user.isAdmin],
  );

  const sections = useMemo(
    () =>
      buildCommandPaletteSections({
        items: allItems,
        tab,
        query,
        currentUrl,
        language,
      }),
    [allItems, currentUrl, language, query, tab],
  );

  const flatItems = useMemo(
    () => sections.flatMap((section) => section.items),
    [sections],
  );

  useEffect(() => {
    setActiveIndex((current) => {
      if (flatItems.length === 0) return 0;
      return Math.min(current, flatItems.length - 1);
    });
  }, [flatItems.length]);

  useEffect(() => {
    if (!open || flatItems.length === 0) return;
    const activeItem = flatItems[activeIndex];
    if (!activeItem || !listRef.current) return;
    const node = listRef.current.querySelector<HTMLElement>(
      `[data-palette-item-id="${CSS.escape(activeItem.id)}"]`,
    );
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, flatItems, open]);

  const activateItem = useCallback(
    (item: CommandPaletteItem) => {
      onClose();
      switch (item.actionId) {
        case 'navigate':
          if (item.targetPath) onNavigate(item.targetPath);
          break;
        case 'open-settings':
          onOpenSettings();
          break;
        case 'open-machine':
          onOpenSettings(item.agentId);
          break;
        case 'toggle-theme':
          onToggleTheme();
          break;
        case 'toggle-language':
          onToggleLanguage();
          break;
      }
    },
    [onClose, onNavigate, onOpenSettings, onToggleLanguage, onToggleTheme],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      setTab((current) => rotateCommandPaletteTab(current, event.shiftKey ? 'previous' : 'next'));
      setActiveIndex(0);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((current) => (current + 1) % flatItems.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
      }
      return;
    }
    if (event.key === 'Enter' && flatItems[activeIndex]) {
      event.preventDefault();
      activateItem(flatItems[activeIndex]);
    }
  };

  if (!open) return null;

  let runningIndex = 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-3 pt-[8vh] backdrop-blur-[2px] sm:px-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={zh ? '快速跳转与命令面板' : 'Quick jump and command palette'}
        data-testid="command-palette-dialog"
        onKeyDown={handleKeyDown}
        className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder={
              zh
                ? '搜索会话、协作运行、项目、机器或操作…'
                : 'Jump to sessions, runs, projects, machines, or actions…'
            }
            aria-label={zh ? '搜索工作台目标' : 'Search workspace targets'}
            data-testid="command-palette-input"
            className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          {loading && (
            <RefreshCw
              className="h-4 w-4 shrink-0 animate-spin text-muted-foreground"
              aria-label={zh ? '加载中' : 'Loading'}
              data-testid="command-palette-loading"
            />
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground"
            onClick={onClose}
            aria-label={zh ? '关闭命令面板' : 'Close command palette'}
            data-testid="command-palette-close-btn"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <div
          role="tablist"
          aria-label={zh ? '结果分类' : 'Result categories'}
          className="flex items-center gap-1 overflow-x-auto border-b border-border bg-muted/45 px-3 py-1.5"
        >
          {COMMAND_PALETTE_TABS.map((candidate) => {
            const selected = tab === candidate;
            return (
              <button
                key={candidate}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`command-palette-tab-${candidate}`}
                onClick={() => {
                  setTab(candidate);
                  setActiveIndex(0);
                }}
                className={cn(
                  'shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  selected
                    ? 'bg-card text-foreground shadow-2xs ring-1 ring-border'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {tabLabel(candidate, language)}
              </button>
            );
          })}
        </div>

        {failedSources.length > 0 && (
          <div
            role="alert"
            data-testid="command-palette-error"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {zh
                  ? `部分数据读取失败（${failedSources.join('、')}），本地导航操作仍可用。`
                  : `Some workspace data could not be loaded (${failedSources.join(', ')}). Navigation actions remain available.`}
              </span>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              data-testid="command-palette-retry-btn"
              onClick={() => void loadSnapshot()}
            >
              <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} aria-hidden="true" />
              <span>{zh ? '重试' : 'Retry'}</span>
            </Button>
          </div>
        )}

        <div
          ref={listRef}
          role="listbox"
          aria-label={zh ? '匹配结果' : 'Matching results'}
          className="min-h-0 flex-1 overflow-y-auto p-2 elegant-scrollbar"
        >
          {sections.length === 0 ? (
            <div
              data-testid="command-palette-empty"
              className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center"
            >
              <Command className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">
                {zh ? '没有匹配的结果' : 'No matching items'}
              </p>
              <p className="text-xs text-muted-foreground">
                {zh
                  ? '可尝试其他关键词，或按 Tab 切换分类。'
                  : 'Try another keyword or press Tab to switch categories.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sections.map((section) => (
                <section key={section.id} aria-label={section.title} className="space-y-0.5">
                  <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {section.title}
                  </div>
                  {section.items.map((item) => {
                    const idx = runningIndex++;
                    const selected = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-palette-item-id={item.id}
                        data-testid={`command-palette-item-${item.id}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => activateItem(item)}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                          selected
                            ? 'bg-accent text-accent-foreground ring-1 ring-inset ring-[var(--brand-border)]'
                            : 'text-foreground hover:bg-muted/70',
                        )}
                      >
                        <span
                          className={cn(
                            'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-background/80',
                            selected ? 'text-[var(--brand)]' : 'text-muted-foreground',
                          )}
                        >
                          {itemIcon(item)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{item.title}</span>
                          {item.subtitle && (
                            <span className="block truncate text-xs text-muted-foreground">
                              {item.subtitle}
                            </span>
                          )}
                        </span>
                        {item.badge && (
                          <span
                            className={cn(
                              'shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                              badgeClass(item.statusTone),
                            )}
                          >
                            {item.badge}
                          </span>
                        )}
                        <ArrowRight
                          className={cn(
                            'h-3.5 w-3.5 shrink-0 transition-opacity',
                            selected ? 'opacity-90 text-[var(--brand)]' : 'opacity-0',
                          )}
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })}
                </section>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/35 px-3.5 py-2 text-[11px] text-muted-foreground">
          <span>
            {zh
              ? '实时读取当前账号已加载会话（最多 100）、近期运行（40）、项目（50）与机器'
              : 'Live scope: up to 100 sessions, 40 recent runs, 50 projects, and enrolled machines'}
          </span>
          <span className="hidden sm:inline-flex items-center gap-2 font-mono text-[10.5px]">
            <span>↑↓</span>
            <span>Tab</span>
            <span>↵</span>
            <span>Esc</span>
          </span>
        </div>
      </div>
    </div>
  );
}
