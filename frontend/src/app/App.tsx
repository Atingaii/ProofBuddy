import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, ApiError } from './lib/api';
import { beginStatsRequest, StatsTimeoutError } from './lib/statsRequest';
import { clearUserInputStorageExcept } from './lib/userInput';
import { clearPendingTaskRunStorageExcept } from './lib/projectTaskExecution';
import { clearPendingScheduleStorageExcept } from './lib/projectSchedules';
import { clearPendingKnowledgeCandidateStorage } from './lib/projectKnowledgeCandidateStorage';
import {
  hasForeignOrchestrationDrafts,
  reconcileOrchestrationDraftsForAccount,
} from './lib/orchestrationDrafts';
import {
  hasForeignChatDrafts,
  reconcileChatDraftsForAccount,
} from './lib/chatDrafts';
import {
  readRememberedOrchestrationRunId,
  reconcileNavigationContinuityForAccount,
} from './lib/navigationContinuity';
import type { UserAccount } from './lib/types';
import { initialLanguage, uiText, type Language } from './lib/i18n';
import { WorkspaceShell } from './components/shell/WorkspaceShell';

// Page modules are independent interaction surfaces. Loading them on demand
// keeps initial login and workspace navigation responsive on slower networks.
const ConversationSnapshotPage = lazy(() => import('./pages/ConversationSnapshotPage').then(({ ConversationSnapshotPage }) => ({ default: ConversationSnapshotPage })));
const HelpPage = lazy(() => import('./pages/HelpPage').then(({ HelpPage }) => ({ default: HelpPage })));
const BlogOrchestrationDesignPage = lazy(() => import('./pages/BlogOrchestrationDesignPage').then(({ BlogOrchestrationDesignPage }) => ({ default: BlogOrchestrationDesignPage })));
const LoginScreen = lazy(() => import('./pages/LoginScreen').then(({ LoginScreen }) => ({ default: LoginScreen })));
const OrchestrationWorkspace = lazy(() => import('./pages/OrchestrationWorkspace').then(({ OrchestrationWorkspace }) => ({ default: OrchestrationWorkspace })));
const OrchestrationStatsPage = lazy(() => import('./pages/OrchestrationStatsPage').then(({ OrchestrationStatsPage }) => ({ default: OrchestrationStatsPage })));
const PublicSharePage = lazy(() => import('./pages/PublicSharePage').then(({ PublicSharePage }) => ({ default: PublicSharePage })));
const ProjectWorkWorkspace = lazy(() => import('./pages/ProjectWorkWorkspace').then(({ ProjectWorkWorkspace }) => ({ default: ProjectWorkWorkspace })));
const AssistantWorkspace = lazy(() => import('./pages/AssistantWorkspace').then(({ AssistantWorkspace }) => ({ default: AssistantWorkspace })));
const ActionInboxWorkspace = lazy(() => import('./pages/ActionInboxWorkspace').then(({ ActionInboxWorkspace }) => ({ default: ActionInboxWorkspace })));
const UpdatesPage = lazy(() => import('./pages/UpdatesPage').then(({ UpdatesPage }) => ({ default: UpdatesPage })));
const Workspace = lazy(() => import('./pages/Workspace').then(({ Workspace }) => ({ default: Workspace })));
const AdminUsagePage = lazy(() => import('./pages/AdminUsagePage').then(({ AdminUsagePage }) => ({ default: AdminUsagePage })));
const AdminUserUsagePage = lazy(() => import('./pages/AdminUserUsagePage').then(({ AdminUserUsagePage }) => ({ default: AdminUserUsagePage })));

function PageLoading() {
  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-background text-foreground">
      <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground" />
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<UserAccount | null>(null);
  const [nativeUserInputProtocolVersion, setNativeUserInputProtocolVersion] = useState(0);
  const [booting, setBooting] = useState(true);
  const [authError, setAuthError] = useState<'unavailable' | 'timeout' | ''>('');
  const [authChecking, setAuthChecking] = useState(false);
  const retryAuthRef = useRef<() => void>(() => undefined);
  const authGeneration = useRef(0);
  const accountId = useRef<string | null>(null);
  const pendingPostUnmountSweepRef = useRef<{ nextId: string | null; previousId: string | null } | null>(null);
  const [accountTransitionSeq, setAccountTransitionSeq] = useState(0);
  const [isDarkMode, setIsDarkMode] = useState(() => {
    try { return localStorage.getItem('codexBridge.theme') !== 'light'; } catch { return true; }
  });
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const [routeUrl, setRouteUrl] = useState(() => window.location.pathname + window.location.search);
  const path = routeUrl.split(/[?#]/, 1)[0];
  const locationSearch = routeUrl.includes('?') ? routeUrl.slice(routeUrl.indexOf('?')) : '';
  const t = uiText[language];
  const isSnapshotRoute = path.startsWith('/conversation-snapshot');
  const isShareRoute = path.startsWith('/share/');
  const isHelpRoute = path === '/help' || path === '/help/' || path === '/hlep' || path === '/hlep/';
  const isUpdatesRoute = path === '/updates' || path === '/updates/';
  const isDesignArticleRoute = path === '/blog/orchestration-design' || path === '/blog/orchestration-design/';

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.classList.toggle('dark', isDarkMode);
    void window.getComputedStyle(root).backgroundColor;
    const raf = window.requestAnimationFrame(() => {
      root.classList.remove('theme-switching');
    });
    try { localStorage.setItem('codexBridge.theme', isDarkMode ? 'dark' : 'light'); } catch { /* Preferences are optional. */ }
    return () => {
      window.cancelAnimationFrame(raf);
      root.classList.remove('theme-switching');
    };
  }, [isDarkMode]);

  useEffect(() => {
    document.documentElement.lang = isDesignArticleRoute || language === 'zh' ? 'zh-CN' : 'en';
    try { localStorage.setItem('codexBridge.language', language); } catch { /* Preferences are optional. */ }
  }, [language, isDesignArticleRoute]);

  const navigate = useCallback((nextPath: string, options: { replace?: boolean } = {}) => {
    const parsed = new URL(nextPath, window.location.origin);
    const normalizedTarget = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const currentTarget = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentTarget !== normalizedTarget) {
      if (options.replace) {
        window.history.replaceState({}, '', normalizedTarget);
      } else {
        window.history.pushState({}, '', normalizedTarget);
      }
    }
    setRouteUrl(`${parsed.pathname}${parsed.search}`);
  }, []);

  const reconcileBrowserAccountStorage = useCallback((nextId: string | null, previousId: string | null) => {
    const hadForeignDrafts =
      hasForeignChatDrafts(nextId) || hasForeignOrchestrationDrafts(nextId);

    let hadForeignSessionData = false;
    try {
      if (clearUserInputStorageExcept(window.sessionStorage, nextId)) {
        hadForeignSessionData = true;
      }
    } catch { /* Storage is optional. */ }
    try {
      if (clearPendingTaskRunStorageExcept(window.sessionStorage, nextId)) {
        hadForeignSessionData = true;
      }
    } catch { /* Storage is optional. */ }
    try {
      if (clearPendingScheduleStorageExcept(window.sessionStorage, nextId)) {
        hadForeignSessionData = true;
      }
    } catch { /* Storage is optional. */ }
    try {
      clearPendingKnowledgeCandidateStorage(window.sessionStorage, {
        exceptUserId: nextId,
        previousUserId: previousId,
        onForeignRemoved: () => {
          hadForeignSessionData = true;
        },
      });
    } catch { /* Storage is optional. */ }

    reconcileOrchestrationDraftsForAccount(nextId);
    reconcileChatDraftsForAccount(nextId);
    reconcileNavigationContinuityForAccount(nextId, {
      hasForeignDrafts: hadForeignDrafts || hadForeignSessionData,
      previousUserId: previousId,
    });
  }, []);

  const applyAccount = useCallback((account: UserAccount | null) => {
    const previousId = accountId.current;
    const nextId = account?.id ?? null;

    // Fence and purge synchronously before setUser so child unmount
    // useLayoutEffect cleanups see the revoked active-account write fence.
    reconcileBrowserAccountStorage(nextId, previousId);

    accountId.current = nextId;
    if (previousId && previousId !== nextId) {
      navigate('/', { replace: true });
    }
    if ((previousId && previousId !== nextId) || nextId === null) {
      pendingPostUnmountSweepRef.current = { nextId, previousId };
      setAccountTransitionSeq((seq) => seq + 1);
    }
    setUser(account);
  }, [navigate, reconcileBrowserAccountStorage]);

  useLayoutEffect(() => {
    const sweep = pendingPostUnmountSweepRef.current;
    if (!sweep) return;
    pendingPostUnmountSweepRef.current = null;
    if (sweep.nextId !== accountId.current) return;
    reconcileBrowserAccountStorage(sweep.nextId, sweep.previousId);
  }, [accountTransitionSeq, reconcileBrowserAccountStorage]);

  useEffect(() => {
    const generation = ++authGeneration.current;
    if (isShareRoute || isHelpRoute || isUpdatesRoute || isDesignArticleRoute) {
      setBooting(false);
      return;
    }
    let disposed = false;
    let retryable = false;
    let failures = 0;
    let lastStart = 0;
    let retryTimer: number | null = null;
    let pending: ReturnType<typeof beginStatsRequest<{ user: UserAccount; nativeUserInputProtocolVersion?: number }>> | null = null;
    const isCurrent = () => !disposed && generation === authGeneration.current;
    const canRecover = () => isCurrent() && retryable && document.visibilityState === 'visible' && navigator.onLine;
    const clearRetry = () => { if (retryTimer !== null) window.clearTimeout(retryTimer); retryTimer = null; };
    const schedule = (delay: number) => {
      clearRetry();
      if (!canRecover() || pending) return;
      retryTimer = window.setTimeout(() => { retryTimer = null; if (canRecover()) check(); }, delay);
    };
    const check = () => {
      if (!isCurrent() || pending) return;
      clearRetry();
      lastStart = Date.now();
      setAuthChecking(true);
      const request = beginStatsRequest(signal => api<{ user: UserAccount; nativeUserInputProtocolVersion?: number }>('/api/me', { signal }), 12000);
      pending = request;
      void request.promise.then(data => {
        if (!isCurrent()) return;
        if (!data.user?.id) throw new Error('Invalid session response');
        retryable = false;
        setAuthError('');
        applyAccount(data.user);
        setNativeUserInputProtocolVersion(data.nativeUserInputProtocolVersion === 3 ? 3 : 0);
      }).catch(err => {
        if (!isCurrent()) return;
        if (err instanceof ApiError && err.status === 401) {
          retryable = false;
          setAuthError('');
          applyAccount(null);
          setNativeUserInputProtocolVersion(0);
        } else {
          retryable = true;
          setAuthError(err instanceof StatsTimeoutError ? 'timeout' : 'unavailable');
        }
      }).finally(() => {
        if (!isCurrent()) return;
        pending = null;
        setAuthChecking(false);
        setBooting(false);
        if (retryable) schedule([2000, 5000, 10000, 30000][Math.min(failures++, 3)]);
      });
    };
    const recover = () => {
      if (!canRecover()) { clearRetry(); return; }
      // Repeated browser events cannot create parallel or rapid-fire probes.
      schedule(Math.max(0, 2000 - (Date.now() - lastStart)));
    };
    retryAuthRef.current = check;
    setBooting(true);
    setAuthError('');
    check();
    window.addEventListener('online', recover);
    window.addEventListener('offline', recover);
    document.addEventListener('visibilitychange', recover);
    return () => {
      disposed = true; clearRetry(); pending?.cancel(); retryAuthRef.current = () => undefined;
      window.removeEventListener('online', recover);
      window.removeEventListener('offline', recover);
      document.removeEventListener('visibilitychange', recover);
    };
  }, [applyAccount, isHelpRoute, isShareRoute, isUpdatesRoute, isDesignArticleRoute]);

  useEffect(() => {
    const handlePop = () => setRouteUrl(window.location.pathname + window.location.search);
    window.addEventListener('popstate', handlePop);
    return () => window.removeEventListener('popstate', handlePop);
  }, []);

  useEffect(() => {
    if (!booting && user && path.startsWith('/admin') && !user.isAdmin) {
      window.history.replaceState({}, '', '/');
      setRouteUrl('/');
    }
  }, [booting, path, user]);

  const onLogin = useCallback((account: UserAccount) => {
    const generation = ++authGeneration.current;
    setAuthError('');
    applyAccount(account);
    setNativeUserInputProtocolVersion(0);
    void api<{ user?: UserAccount; nativeUserInputProtocolVersion?: number }>('/api/me')
      .then((data) => {
        if (generation !== authGeneration.current) return;
        if (data.user?.id && data.user.id !== accountId.current) {
          applyAccount(data.user);
        }
        setNativeUserInputProtocolVersion(data.nativeUserInputProtocolVersion === 3 ? 3 : 0);
      })
      .catch((err) => {
        if (generation !== authGeneration.current) return;
        setNativeUserInputProtocolVersion(0);
        if (err instanceof ApiError && err.status === 401) {
          applyAccount(null);
        }
      });
  }, [applyAccount]);

  const onLogout = useCallback(() => {
    authGeneration.current += 1;
    setNativeUserInputProtocolVersion(0);
    applyAccount(null);
  }, [applyAccount]);

  if (booting) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-background text-foreground">
        <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  let page: React.ReactNode;
  if (isShareRoute) {
    page = <PublicSharePage shareID={decodeURIComponent(path.replace(/^\/share\/?/, '').split('/')[0] || '')} t={t} />;
  } else if (isHelpRoute) {
    page = <HelpPage language={language} setLanguage={setLanguage} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} />;
  } else if (isUpdatesRoute) {
    page = <UpdatesPage language={language} setLanguage={setLanguage} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} />;
  } else if (isDesignArticleRoute) {
    page = <BlogOrchestrationDesignPage />;
  } else if (authError) {
    page = <div className="proofbuddy-auth-backdrop min-h-screen flex items-center justify-center p-6 text-foreground">
      <div className="proofbuddy-auth-card max-w-md space-y-4 p-6">
        <h1 className="text-lg font-semibold">{t.authUnavailable}</h1>
        <p role="alert" className="text-sm text-muted-foreground">{authError === 'timeout' ? t.authTimedOut : t.authRetryHint}</p>
        <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground" disabled={authChecking} onClick={() => retryAuthRef.current()}>
          <RefreshCw className={authChecking ? "h-4 w-4 animate-spin" : "h-4 w-4"} />{t.retry}
        </button>
        <p role="status" className="text-xs text-muted-foreground">{authChecking ? (language === 'zh' ? '正在重新验证登录状态…' : 'Checking your session again…') : (language === 'zh' ? '服务恢复后将自动重试，也可手动重试。' : 'We will retry automatically when available. You can also retry manually.')}</p>
      </div>
    </div>;
  } else if (!user) {
    page = <LoginScreen onLogin={onLogin} language={language} setLanguage={setLanguage} t={t} />;
  } else if (isSnapshotRoute) {
    page = <ConversationSnapshotPage t={t} />;
  } else {
    let workspaceView: React.ReactNode;
    if (path.startsWith('/admin')) {
      if (!user.isAdmin) return null;
      const adminUserMatch = path.match(/^\/admin\/usage\/users\/([^/]+)$/);
      workspaceView = adminUserMatch
        ? <AdminUserUsagePage userID={decodeURIComponent(adminUserMatch[1])} t={t} navigate={navigate} />
        : <AdminUsagePage t={t} navigate={navigate} />;
    } else if (path.startsWith('/orchestrate')) {
      if (path.startsWith('/orchestrate/stats') || path.startsWith('/orchestrate/usage')) {
        let runId = '';
        if (path.startsWith('/orchestrate/stats')) {
          const searchPart = routeUrl.includes('?') ? routeUrl.slice(routeUrl.indexOf('?')) : window.location.search;
          runId = new URLSearchParams(searchPart).get('run') || '';
          if (!runId) {
            runId = readRememberedOrchestrationRunId(user.id);
          }
        }
        workspaceView = <OrchestrationStatsPage t={t} navigate={navigate} runId={runId} />;
      } else {
        workspaceView = <OrchestrationWorkspace key={user.id} user={user} nativeUserInputProtocolVersion={nativeUserInputProtocolVersion} onLogout={onLogout} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} language={language} setLanguage={setLanguage} t={t} canOpenMain path={path} navigate={navigate} />;
      }
    } else if (path === '/work' || path.startsWith('/work/')) {
      workspaceView = <ProjectWorkWorkspace key={user.id} user={user} onLogout={onLogout} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} language={language} setLanguage={setLanguage} t={t} path={routeUrl} navigate={navigate} />;
    } else if (path === '/workspace' || path.startsWith('/workspace/')) {
      workspaceView = <AssistantWorkspace key={user.id} user={user} onLogout={onLogout} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} language={language} setLanguage={setLanguage} t={t} path={routeUrl} navigate={navigate} />;
    } else if (path === '/inbox' || path.startsWith('/inbox/')) {
      workspaceView = <ActionInboxWorkspace key={user.id} user={user} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} language={language} setLanguage={setLanguage} navigate={navigate} />;
    } else {
      workspaceView = <Workspace key={user.id} user={user} onLogout={onLogout} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} language={language} setLanguage={setLanguage} t={t} navigate={navigate} locationSearch={locationSearch} />;
    }
    page = (
      <WorkspaceShell
        key={user.id}
        user={user}
        routeUrl={routeUrl}
        navigate={navigate}
        onLogout={onLogout}
        isDarkMode={isDarkMode}
        setIsDarkMode={setIsDarkMode}
        language={language}
        setLanguage={setLanguage}
        t={t}
      >
        <Suspense fallback={<PageLoading />}>{workspaceView}</Suspense>
      </WorkspaceShell>
    );
  }
  return <Suspense fallback={<PageLoading />}>{page}</Suspense>;
}
