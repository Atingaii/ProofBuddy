import { useMemo } from 'react';
import {
  AlertCircle,
  Archive,
  Folder,
  FolderKanban,
  GitBranch,
  Globe,
  Inbox,
  MessageSquare,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
} from 'lucide-react';
import type { Agent, Language } from '../../lib/types';
import {
  directoryBasename,
  isProjectArchived,
  type Project,
} from '../../lib/projectWork';
import { projectWorkExecutionText } from '../../lib/projectWorkExecutionI18n';
import type { ProjectWorkText } from '../../lib/projectWorkI18n';
import { cn } from '../../lib/utils';
import { BrandIcon } from '../BrandIcon';
import { Button } from '../ui';

export type ProjectListFilter = 'active' | 'archived' | 'all';

type ProjectSidebarProps = {
  projects: Project[];
  machinesById: Record<string, Agent>;
  selectedProjectId: string;
  loading: boolean;
  loadingMore: boolean;
  nextBeforeId: string;
  error: string;
  filter: ProjectListFilter;
  onFilterChange: (next: ProjectListFilter) => void;
  query: string;
  onQueryChange: (next: string) => void;
  onSelectProject: (projectId: string) => void;
  onNewProject: () => void;
  onLoadMore: () => void;
  onRefresh: () => void;
  onNavigateSurface: (path: '/' | '/orchestrate' | '/work' | '/inbox' | '/workspace') => void;
  activeSurface?: '/' | '/orchestrate' | '/work' | '/inbox' | '/workspace';
  isDarkMode: boolean;
  setIsDarkMode: (value: boolean) => void;
  language: Language;
  setLanguage: (value: Language) => void;
  wt: ProjectWorkText;
};

export function ProjectSidebar({
  projects,
  machinesById,
  selectedProjectId,
  loading,
  loadingMore,
  nextBeforeId,
  error,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  onSelectProject,
  onNewProject,
  onLoadMore,
  onRefresh,
  onNavigateSurface,
  activeSurface = '/work',
  isDarkMode,
  setIsDarkMode,
  language,
  setLanguage,
  wt,
}: ProjectSidebarProps) {
  const et = projectWorkExecutionText[language];
  const counts = useMemo(() => {
    let active = 0;
    let archived = 0;
    for (const project of projects) {
      if (isProjectArchived(project)) archived += 1;
      else active += 1;
    }
    return { active, archived, all: projects.length };
  }, [projects]);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((project) => {
      const archived = isProjectArchived(project);
      if (filter === 'active' && archived) return false;
      if (filter === 'archived' && !archived) return false;
      if (!q) return true;
      const machine = machinesById[project.agentId];
      const haystack = [
        project.name,
        project.cwd,
        directoryBasename(project.cwd),
        project.agentId,
        machine?.name || '',
        machine?.hostname || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [filter, machinesById, projects, query]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground">
      {/* Desktop brand header (hidden on phone where MobileSurface provides the drawer header) */}
      <div className="phone-desktop-only h-14 shrink-0 items-center justify-between border-b border-sidebar-border px-4 flex">
        <div className="flex items-center gap-2 font-medium min-w-0">
          <BrandIcon size={22} className="shrink-0" />
          <span className="text-sm tracking-tight truncate">{wt.brandName}</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 text-muted-foreground"
          onClick={onRefresh}
          disabled={loading}
          aria-label={wt.refresh}
          title={wt.refresh}
          data-testid="work-sidebar-refresh-btn"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </Button>
      </div>

      {/* Unified 5-surface workbench rail (2x2 + full-width Action Inbox row) */}
      <div className="shrink-0 border-b border-sidebar-border px-3 py-2.5 space-y-2.5">
        <nav aria-label={wt.surfaceSwitcherAria} className="work-surface-switcher">
          <button
            type="button"
            className="work-surface-btn"
            data-active={activeSurface === '/workspace' ? 'true' : 'false'}
            aria-current={activeSurface === '/workspace' ? 'page' : undefined}
            onClick={() => onNavigateSurface('/workspace')}
            data-testid="work-surface-assistant"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{et.surfaceAssistant}</span>
          </button>
          <button
            type="button"
            className="work-surface-btn"
            data-active={activeSurface === '/' ? 'true' : 'false'}
            aria-current={activeSurface === '/' ? 'page' : undefined}
            onClick={() => onNavigateSurface('/')}
            data-testid="work-surface-chat"
          >
            <MessageSquare className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{wt.surfaceChat}</span>
          </button>
          <button
            type="button"
            className="work-surface-btn"
            data-active={activeSurface === '/orchestrate' ? 'true' : 'false'}
            aria-current={activeSurface === '/orchestrate' ? 'page' : undefined}
            onClick={() => onNavigateSurface('/orchestrate')}
            data-testid="work-surface-orchestration"
          >
            <GitBranch className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{wt.surfaceOrchestration}</span>
          </button>
          <button
            type="button"
            className="work-surface-btn"
            data-active={activeSurface === '/work' ? 'true' : 'false'}
            aria-current={activeSurface === '/work' ? 'page' : undefined}
            onClick={() => onNavigateSurface('/work')}
            data-testid="work-surface-work"
          >
            <FolderKanban className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{wt.surfaceWork}</span>
          </button>
          <button
            type="button"
            className="work-surface-btn work-surface-btn-full"
            data-active={activeSurface === '/inbox' ? 'true' : 'false'}
            aria-current={activeSurface === '/inbox' ? 'page' : undefined}
            onClick={() => onNavigateSurface('/inbox')}
            data-testid="work-nav-inbox"
          >
            <Inbox className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{wt.surfaceInbox}</span>
          </button>
        </nav>

        <Button
          type="button"
          variant="primary"
          className="w-full justify-start gap-2 h-9 rounded-lg"
          onClick={onNewProject}
          data-testid="work-new-project-btn"
        >
          <Plus className="h-4 w-4 shrink-0" />
          <span>{wt.newProject}</span>
        </Button>

        {/* Active / Archived / All filter tabs */}
        <div
          role="tablist"
          aria-label={wt.projects}
          className="grid grid-cols-3 gap-1 rounded-md border border-sidebar-border bg-muted p-0.5"
        >
          {(
            [
              { id: 'active', label: wt.filterActive, count: counts.active },
              { id: 'archived', label: wt.filterArchived, count: counts.archived },
              { id: 'all', label: wt.filterAll, count: counts.all },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onFilterChange(tab.id)}
                data-testid={`work-project-filter-${tab.id}`}
                className={cn(
                  'inline-flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium transition-colors min-w-0',
                  active
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="truncate">{tab.label}</span>
                <span className="work-tabular text-[10px] opacity-70">{tab.count}</span>
              </button>
            );
          })}
        </div>

        {/* Quick text filter over loaded projects */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={wt.filterProjectsPlaceholder}
            aria-label={wt.filterProjectsAria}
            data-testid="work-project-search"
            className="w-full h-8 rounded-md border border-sidebar-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      </div>

      {/* Scrollable project list */}
      <div
        className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2.5 space-y-1 elegant-scrollbar"
        data-testid="work-project-list"
      >
        {error && (
          <div
            role="alert"
            className="mb-2 flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        {loading && projects.length === 0 ? (
          <div className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
            <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
            <span>{wt.loadingProjects}</span>
          </div>
        ) : projects.length === 0 ? (
          <div className="rounded-lg border border-dashed border-sidebar-border px-3 py-5 text-center space-y-2.5">
            <p className="text-xs font-medium text-foreground">{wt.noProjectsTitle}</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {wt.noProjectsDescription}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={onNewProject}
              data-testid="work-empty-new-project-btn"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{wt.newProject}</span>
            </Button>
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="px-2 py-4 text-xs text-muted-foreground text-center">
            {wt.noMatchingProjects}
          </div>
        ) : (
          filteredProjects.map((project) => {
            const selected = project.id === selectedProjectId;
            const archived = isProjectArchived(project);
            const machine = machinesById[project.agentId];
            const machineLabel = machine?.name || machine?.hostname || project.agentId;
            const dotClass = !machine
              ? 'work-dot-unknown'
              : machine.online
                ? 'work-dot-online'
                : 'work-dot-offline';
            const machineStatusTitle = !machine
              ? `${wt.machineUnavailable} (${project.agentId})`
              : machine.online
                ? `${machineLabel} · ${wt.machineOnline}`
                : `${machineLabel} · ${wt.machineOffline}`;
            const dirBase = directoryBasename(project.cwd) || project.cwd;

            return (
              <button
                key={project.id}
                type="button"
                onClick={() => onSelectProject(project.id)}
                aria-current={selected ? 'page' : undefined}
                data-project-id={project.id}
                data-testid={`work-project-item-${project.id}`}
                className={cn(
                  'w-full rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  selected
                    ? 'border-border bg-sidebar-accent text-sidebar-accent-foreground shadow-2xs'
                    : 'border-transparent hover:border-sidebar-border/80 hover:bg-sidebar-accent/55 text-sidebar-foreground',
                )}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate text-sm font-medium flex-1">{project.name}</span>
                  {archived && (
                    <span className="work-badge work-badge-archived px-1.5 py-0 text-[10px]">
                      <Archive className="h-2.5 w-2.5" />
                      {wt.statusArchived}
                    </span>
                  )}
                </div>

                <div
                  className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground min-w-0"
                  title={machineStatusTitle}
                >
                  <span className={cn('work-dot', dotClass)} aria-hidden="true" />
                  <span className="truncate">{machineLabel}</span>
                  <span className="shrink-0 text-[10px] opacity-80">
                    · {!machine ? wt.machineUnavailable : machine.online ? wt.machineOnline : wt.machineOffline}
                  </span>
                </div>

                <div
                  className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground min-w-0"
                  title={project.cwd}
                >
                  <Folder className="h-3 w-3 shrink-0 opacity-75" />
                  <span className="work-mono truncate">{dirBase}</span>
                </div>
              </button>
            );
          })
        )}

        {Boolean(nextBeforeId) && (
          <div className="pt-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full gap-1.5"
              onClick={onLoadMore}
              disabled={loadingMore}
              data-testid="work-load-more-projects-btn"
            >
              {loadingMore && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              <span>{loadingMore ? wt.loadingProjects : wt.loadMoreProjects}</span>
            </Button>
          </div>
        )}
      </div>

      {/* Bottom utility strip: theme & language */}
      <div className="shrink-0 border-t border-sidebar-border px-3 py-2 flex items-center gap-2 bg-sidebar">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="flex-1 justify-center gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={() => setIsDarkMode(!isDarkMode)}
          aria-label={wt.toggleThemeAria}
          data-testid="work-theme-toggle"
        >
          {isDarkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          <span>{isDarkMode ? wt.themeLight : wt.themeDark}</span>
        </Button>
        <div className="h-4 w-px bg-sidebar-border shrink-0" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="flex-1 justify-center gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
          aria-label={wt.toggleLanguageAria}
          data-testid="work-lang-toggle"
        >
          <Globe className="h-3.5 w-3.5" />
          <span>{language === 'zh' ? 'EN' : '中文'}</span>
        </Button>
      </div>
    </div>
  );
}
