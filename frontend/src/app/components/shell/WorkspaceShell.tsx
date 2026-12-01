import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  FolderKanban,
  GitBranch,
  Globe,
  History,
  Inbox,
  LogOut,
  MessageSquare,
  Moon,
  MoreHorizontal,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { Language, UIText } from '../../lib/i18n';
import type { Agent, UserAccount } from '../../lib/types';
import {
  destinationLabel,
  formatInboxBadgeCount,
  nextRovingIndex,
  PRIMARY_DESTINATIONS,
  resolveActiveSection,
  shouldOpenCommandPalette,
  shouldOpenSettingsShortcut,
  type WorkspaceDestinationId,
} from '../../lib/workspaceShell';
import { BrandIcon } from '../BrandIcon';
import { MobileViewport } from '../MobileSurface';
import { SettingsModal } from '../Settings';
import { Button } from '../ui';
import { CommandPalette } from './CommandPalette';
import {
  WorkspaceShellContext,
  type WorkspaceShellSettingsRequest,
} from './WorkspaceShellContext';

function destinationIcon(id: WorkspaceDestinationId, sizeClass = 'h-[18px] w-[18px]') {
  switch (id) {
    case 'chat':
      return <MessageSquare className={sizeClass} aria-hidden="true" />;
    case 'orchestration':
      return <GitBranch className={sizeClass} aria-hidden="true" />;
    case 'work':
      return <FolderKanban className={sizeClass} aria-hidden="true" />;
    case 'assistant':
      return <Sparkles className={sizeClass} aria-hidden="true" />;
    case 'inbox':
      return <Inbox className={sizeClass} aria-hidden="true" />;
  }
}

export function WorkspaceShell({
  user,
  routeUrl,
  navigate,
  onLogout,
  isDarkMode,
  setIsDarkMode,
  language,
  setLanguage,
  t,
  children,
}: {
  user: UserAccount;
  routeUrl: string;
  navigate: (nextPath: string, options?: { replace?: boolean }) => void;
  onLogout: () => void;
  isDarkMode: boolean;
  setIsDarkMode: (dark: boolean) => void;
  language: Language;
  setLanguage: (language: Language) => void;
  t: UIText;
  children: React.ReactNode;
}) {
  const zh = language === 'zh';
  const activeSection = useMemo(() => resolveActiveSection(routeUrl), [routeUrl]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<'cli' | ''>('');
  const [settingsAgents, setSettingsAgents] = useState<Agent[]>([]);
  const [selectedSettingsAgentId, setSelectedSettingsAgentId] = useState('');
  const [settingsChangeSeq, setSettingsChangeSeq] = useState(0);
  const [inboxBadgeState, setInboxBadgeState] = useState<{ userId: string; count: number | null }>({
    userId: user.id,
    count: null,
  });

  const railNavRef = useRef<HTMLElement | null>(null);
  const agentsReqGenRef = useRef(0);

  const loadSettingsAgents = useCallback(async () => {
    const gen = ++agentsReqGenRef.current;
    const expectedUserId = user.id;
    try {
      const data = await api<{ agents?: Agent[] }>('/api/agents');
      if (gen !== agentsReqGenRef.current || expectedUserId !== user.id) return;
      const list = Array.isArray(data?.agents) ? data.agents : [];
      setSettingsAgents(list);
      setSelectedSettingsAgentId((current) =>
        current && list.some((agent) => agent.id === current) ? current : list[0]?.id || '',
      );
    } catch {
      // Keep last known agent snapshot when settings refresh fails transiently.
    }
  }, [user.id]);

  const openSettings = useCallback(
    (options?: WorkspaceShellSettingsRequest) => {
      setMobileMenuOpen(false);
      setPaletteOpen(false);
      setSettingsFocus(options?.focus || '');
      if (options?.agentId) {
        setSelectedSettingsAgentId(options.agentId);
      }
      setSettingsOpen(true);
      void loadSettingsAgents();
    },
    [loadSettingsAgents],
  );

  const openCommandPalette = useCallback(() => {
    setMobileMenuOpen(false);
    setSettingsOpen(false);
    setPaletteOpen(true);
  }, []);

  const reportInboxCount = useCallback(
    (ownerId: string, count: number | null) => {
      if (ownerId !== user.id) return;
      setInboxBadgeState((current) => {
        if (current.userId === ownerId && current.count === count) return current;
        return { userId: ownerId, count };
      });
    },
    [user.id],
  );

  const handleGlobalLogout = useCallback(async () => {
    setSettingsOpen(false);
    setMobileMenuOpen(false);
    setPaletteOpen(false);
    try {
      await api('/api/logout', { method: 'POST', body: '{}' });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        throw err;
      }
    }
    onLogout();
  }, [onLogout]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && mobileMenuOpen && !paletteOpen && !settingsOpen) {
        event.preventDefault();
        setMobileMenuOpen(false);
        return;
      }
      if (shouldOpenCommandPalette(event)) {
        event.preventDefault();
        setSettingsOpen(false);
        setMobileMenuOpen(false);
        setPaletteOpen((prev) => !prev);
        return;
      }
      if (shouldOpenSettingsShortcut(event)) {
        event.preventDefault();
        openSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen, openSettings, paletteOpen, settingsOpen]);

  const handleRailKeyDown = (event: React.KeyboardEvent<HTMLElement>, index: number) => {
    const next = nextRovingIndex(index, event.key, PRIMARY_DESTINATIONS.length);
    if (next === null) return;
    event.preventDefault();
    const target = PRIMARY_DESTINATIONS[next];
    if (!target) return;
    const node = railNavRef.current?.querySelector<HTMLButtonElement>(
      `[data-testid="${target.testId}"]`,
    );
    node?.focus();
  };

  const inboxBadgeText =
    inboxBadgeState.userId === user.id ? formatInboxBadgeCount(inboxBadgeState.count) : '';

  const contextValue = useMemo(
    () => ({
      openSettings,
      openCommandPalette,
      reportInboxCount,
      settingsChangeSeq,
    }),
    [openCommandPalette, openSettings, reportInboxCount, settingsChangeSeq],
  );

  return (
    <WorkspaceShellContext.Provider value={contextValue}>
      <div className="workspace-shell font-sans" data-testid="workspace-shell">
        <MobileViewport />

        <aside
          className="workspace-shell-rail"
          aria-label={zh ? '主工作台导航' : 'Primary workbench navigation'}
          data-testid="workspace-shell-rail"
        >
          <button
            type="button"
            className="workspace-shell-rail-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => navigate('/')}
            aria-label={t.codexBridge}
            title={t.codexBridge}
            data-testid="shell-brand-btn"
          >
            <BrandIcon size={26} />
          </button>

          <button
            type="button"
            className="workspace-shell-rail-cmd focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openCommandPalette}
            aria-label={zh ? '快速跳转（Cmd+K 或 Ctrl+K）' : 'Quick jump (Cmd+K or Ctrl+K)'}
            title={zh ? '快速跳转 (⌘K)' : 'Quick jump (⌘K)'}
            data-testid="shell-command-palette-btn"
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="workspace-shell-rail-cmd-hint font-mono text-[9.5px]">⌘K</span>
          </button>

          <nav
            ref={railNavRef}
            className="workspace-shell-rail-nav"
            aria-label={zh ? '核心工作台入口' : 'Primary workspaces'}
          >
            {PRIMARY_DESTINATIONS.map((dest, index) => {
              const active = activeSection === dest.id;
              const fullLabel = destinationLabel(dest, language, 'full');
              const shortLabel = destinationLabel(dest, language, 'short');
              return (
                <button
                  key={dest.id}
                  type="button"
                  data-testid={dest.testId}
                  data-active={active ? 'true' : 'false'}
                  aria-current={active ? 'page' : undefined}
                  aria-label={fullLabel}
                  title={fullLabel}
                  onClick={() => navigate(dest.path)}
                  onKeyDown={(event) => handleRailKeyDown(event, index)}
                  className="workspace-shell-rail-item focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {destinationIcon(dest.id)}
                  <span className="workspace-shell-rail-label">{shortLabel}</span>
                  {dest.id === 'inbox' && inboxBadgeText && (
                    <span
                      className="workspace-shell-rail-badge"
                      data-testid="shell-inbox-badge"
                      aria-label={
                        zh ? `${inboxBadgeText} 项待办` : `${inboxBadgeText} inbox items`
                      }
                    >
                      {inboxBadgeText}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="workspace-shell-rail-footer">
            <button
              type="button"
              data-testid="shell-nav-usage"
              data-active={activeSection === 'usage' ? 'true' : 'false'}
              aria-current={activeSection === 'usage' ? 'page' : undefined}
              aria-label={t.usageOverview}
              title={t.usageOverview}
              onClick={() => navigate('/orchestrate/usage')}
              className="workspace-shell-util-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
            </button>

            {user.isAdmin && (
              <button
                type="button"
                data-testid="shell-nav-admin"
                data-active={activeSection === 'admin' ? 'true' : 'false'}
                aria-current={activeSection === 'admin' ? 'page' : undefined}
                aria-label={t.adminDashboard}
                title={t.adminDashboard}
                onClick={() => navigate('/admin/usage')}
                className="workspace-shell-util-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              data-testid="shell-theme-toggle"
              aria-label={isDarkMode ? t.light : t.dark}
              title={isDarkMode ? t.light : t.dark}
              onClick={() => setIsDarkMode(!isDarkMode)}
              className="workspace-shell-util-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {isDarkMode ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              data-testid="shell-lang-toggle"
              aria-label={t.language}
              title={language === 'zh' ? 'English' : '中文'}
              onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
              className="workspace-shell-util-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="text-[10.5px] font-semibold">
                {language === 'zh' ? 'EN' : '中文'}
              </span>
            </button>

            <button
              type="button"
              data-testid="shell-settings-btn"
              aria-label={t.settings}
              title={`${t.settings} (${user.username})`}
              onClick={() => openSettings()}
              className="workspace-shell-util-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </aside>

        <div className="workspace-shell-stage">{children}</div>

        <nav
          className="workspace-shell-mobile-nav"
          aria-label={zh ? '移动端底部导航' : 'Mobile navigation'}
          data-testid="workspace-shell-mobile-nav"
        >
          {PRIMARY_DESTINATIONS.map((dest) => {
            const active = activeSection === dest.id;
            const fullLabel = destinationLabel(dest, language, 'full');
            const shortLabel = destinationLabel(dest, language, 'short');
            return (
              <button
                key={dest.id}
                type="button"
                data-testid={dest.mobileTestId}
                data-active={active ? 'true' : 'false'}
                aria-current={active ? 'page' : undefined}
                aria-label={fullLabel}
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigate(dest.path);
                }}
                className="workspace-shell-mobile-tab focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {destinationIcon(dest.id, 'h-[18px] w-[18px]')}
                <span className="workspace-shell-mobile-tab-label truncate max-w-full px-0.5">
                  {shortLabel}
                </span>
                {dest.id === 'inbox' && inboxBadgeText && (
                  <span
                    className="workspace-shell-mobile-badge"
                    data-testid="shell-mobile-inbox-badge"
                  >
                    {inboxBadgeText}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            data-testid="shell-mobile-more-btn"
            data-active={mobileMenuOpen ? 'true' : 'false'}
            aria-expanded={mobileMenuOpen}
            aria-label={zh ? '更多与设置' : 'More and settings'}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="workspace-shell-mobile-tab focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />
            <span className="workspace-shell-mobile-tab-label">
              {zh ? '更多' : 'More'}
            </span>
          </button>
        </nav>

        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-50 flex items-end bg-black/50 backdrop-blur-[2px]"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setMobileMenuOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={zh ? '工作台工具与账号' : 'Workbench utilities and account'}
              data-testid="shell-mobile-utilities-sheet"
              className="w-full rounded-t-2xl border-t border-border bg-card p-4 pb-[max(16px,env(safe-area-inset-bottom,0px))] text-card-foreground shadow-2xl space-y-3"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <BrandIcon size={22} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{t.codexBridge}</div>
                    <div className="truncate text-xs text-muted-foreground">{user.username}</div>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="min-h-12 min-w-12"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label={zh ? '关闭' : 'Close'}
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-12 justify-start gap-2 rounded-xl px-3"
                  data-testid="shell-mobile-palette-btn"
                  onClick={openCommandPalette}
                >
                  <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{zh ? '快速跳转' : 'Quick jump'}</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-12 justify-start gap-2 rounded-xl px-3"
                  data-testid="shell-mobile-settings-btn"
                  onClick={() => openSettings()}
                >
                  <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t.settings}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-12 justify-start gap-2 rounded-xl border border-border px-3"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    navigate('/orchestrate/usage');
                  }}
                >
                  <BarChart3 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t.usageOverview}</span>
                </Button>
                {user.isAdmin && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-12 justify-start gap-2 rounded-xl border border-border px-3"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigate('/admin/usage');
                    }}
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{t.adminDashboard}</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-12 justify-start gap-2 rounded-xl border border-border px-3"
                  onClick={() => setIsDarkMode(!isDarkMode)}
                >
                  {isDarkMode ? (
                    <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">{isDarkMode ? t.light : t.dark}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-12 justify-start gap-2 rounded-xl border border-border px-3"
                  onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
                >
                  <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{language === 'zh' ? 'English' : '中文'}</span>
                </Button>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <a href="/help" className="inline-flex min-h-10 items-center gap-1 hover:text-foreground">
                    <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.help}</span>
                  </a>
                  <a href="/updates" className="inline-flex min-h-10 items-center gap-1 hover:text-foreground">
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.updates}</span>
                  </a>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-h-11 gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => void handleGlobalLogout()}
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>{t.logout}</span>
                </Button>
              </div>
            </div>
          </div>
        )}

        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          user={user}
          currentUrl={routeUrl}
          language={language}
          isDarkMode={isDarkMode}
          onNavigate={(target) => navigate(target)}
          onOpenSettings={(agentId) => openSettings({ agentId })}
          onToggleTheme={() => setIsDarkMode(!isDarkMode)}
          onToggleLanguage={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
        />

        {settingsOpen && (
          <SettingsModal
            user={user}
            agents={settingsAgents}
            selectedAgentId={selectedSettingsAgentId}
            onSelectAgent={(id) => setSelectedSettingsAgentId(id)}
            onAgentsChanged={async () => {
              await loadSettingsAgents();
              setSettingsChangeSeq((seq) => seq + 1);
            }}
            onPresetsChanged={() => setSettingsChangeSeq((seq) => seq + 1)}
            onLogout={() => void handleGlobalLogout()}
            isDarkMode={isDarkMode}
            setIsDarkMode={setIsDarkMode}
            language={language}
            setLanguage={setLanguage}
            t={t}
            initialFocus={settingsFocus}
            close={() => setSettingsOpen(false)}
          />
        )}
      </div>
    </WorkspaceShellContext.Provider>
  );
}
