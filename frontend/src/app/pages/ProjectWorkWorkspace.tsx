import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  Folder,
  FolderKanban,
  Inbox,
  Link2,
  ListTodo,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
  Server,
  X,
} from 'lucide-react';
import type { Agent, Language, UserAccount } from '../lib/types';
import type { UIText } from '../lib/i18n';
import {
  buildProjectTaskWorkPath,
  buildProjectWorkPath,
  directoryBasename,
  formatWorkTimestamp,
  getProjectWork,
  getRequirementHistory,
  isProjectArchived,
  listProjectMachines,
  listProjects,
  mergeById,
  mergeRevisionsByVersion,
  parseProjectWorkPath,
  prependOrReplaceById,
  standaloneTasks,
  tasksForRequirement,
  type Project,
  type ProjectTask,
  type ProjectTaskStatus,
  type ProjectWorkDetail,
  type Requirement,
  type RequirementHistoryDetail,
  type RequirementRevision,
} from '../lib/projectWork';
import {
  PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES,
  hasScheduleDeepLinkTarget,
  type DeepLinkTaskResolutionState,
} from '../lib/projectScheduleDeepLink';
import { projectWorkExecutionText } from '../lib/projectWorkExecutionI18n';
import { describeProjectWorkError, projectWorkText } from '../lib/projectWorkI18n';
import { cn, copyText } from '../lib/utils';
import { MobileSurface, MobileViewport, phoneQuery } from '../components/MobileSurface';
import { Button } from '../components/ui';
import { ProjectSidebar, type ProjectListFilter } from '../components/project-work/ProjectSidebar';
import { ProjectCreateDialog } from '../components/project-work/ProjectCreateDialog';
import {
  ArchiveProjectDialog,
  CreateRequirementDialog,
  CreateTaskDialog,
} from '../components/project-work/ProjectForms';
import { RequirementDetailPanel } from '../components/project-work/RequirementDetailPanel';
import { TaskExecutionInspector } from '../components/project-work/TaskExecutionInspector';
import {
  ProjectSchedulesPanel,
  type ScheduleCreateTrigger,
} from '../components/project-work/ProjectSchedulesPanel';
import { ProjectKnowledgeCandidatesPanel } from '../components/project-work/ProjectKnowledgeCandidatesPanel';
import '../components/project-work/project-work.css';

type TaskFilterMode = 'all' | 'linked' | 'standalone' | 'needs_review';

export type ProjectWorkWorkspaceProps = {
  user: UserAccount;
  onLogout: () => void;
  isDarkMode: boolean;
  setIsDarkMode: (value: boolean) => void;
  language: Language;
  setLanguage: (value: Language) => void;
  t: UIText;
  path: string;
  navigate: (nextPath: string, options?: { replace?: boolean }) => void;
};

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

function taskStatusLabel(status: ProjectTaskStatus, wt: (typeof projectWorkText)['en']): string {
  if (status === 'needs_review') return wt.taskStatusNeedsReview;
  if (status === 'accepted') return wt.taskStatusAccepted;
  return wt.taskStatusReady;
}

function taskStatusBadgeClass(status: ProjectTaskStatus): string {
  if (status === 'needs_review') return 'work-badge-needs-review';
  if (status === 'accepted') return 'work-badge-accepted';
  return 'work-badge-ready';
}

export function ProjectWorkWorkspace({
  user,
  isDarkMode,
  setIsDarkMode,
  language,
  setLanguage,
  path,
  navigate,
}: ProjectWorkWorkspaceProps) {
  const wt = projectWorkText[language];
  const et = projectWorkExecutionText[language];
  const wtRef = useRef(wt);
  wtRef.current = wt;
  const route = useMemo(() => parseProjectWorkPath(path), [path]);
  const routeProjectId = route.kind === 'project' ? route.projectId : '';
  const routeRequirementId = route.kind === 'project' ? route.requirementId || '' : '';
  const routeTaskId = route.kind === 'project' ? route.taskId || '' : '';
  const routeDeliveryId = route.kind === 'project' ? route.deliveryId || '' : '';
  const routeScheduleId = route.kind === 'project' ? route.scheduleId || '' : '';
  const routeOccurrenceId = route.kind === 'project' ? route.occurrenceId || '' : '';
  const isScheduleDeepLink = hasScheduleDeepLinkTarget(routeScheduleId, routeOccurrenceId);
  const routeTaskInPath = useMemo(
    () => /^\/work\/projects\/[^/]+\/tasks\/[^/]+\/?$/.test(path.split(/[?#]/, 1)[0]),
    [path],
  );

  // Responsive viewport state
  const [isPhone, setIsPhone] = useState(() => window.matchMedia(phoneQuery).matches);
  const [isWideDesktop, setIsWideDesktop] = useState(() => window.matchMedia('(min-width: 1280px)').matches);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  // Sidebar data: machines + paginated projects
  const [machines, setMachines] = useState<Agent[]>([]);
  const [loadingMachines, setLoadingMachines] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [nextProjectsBeforeId, setNextProjectsBeforeId] = useState('');
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingMoreProjects, setLoadingMoreProjects] = useState(false);
  const [projectsError, setProjectsError] = useState('');
  const [projectFilter, setProjectFilter] = useState<ProjectListFilter>('active');
  const [projectQuery, setProjectQuery] = useState('');

  // Active project detail + independent pagination states
  const [projectDetail, setProjectDetail] = useState<ProjectWorkDetail | null>(null);
  const [loadingProject, setLoadingProject] = useState(false);
  const [loadingMoreReqs, setLoadingMoreReqs] = useState(false);
  const [loadingMoreTasks, setLoadingMoreTasks] = useState(false);
  const [projectError, setProjectError] = useState('');
  const [projectNotFound, setProjectNotFound] = useState(false);
  const [copiedCwd, setCopiedCwd] = useState(false);
  const [taskFilter, setTaskFilter] = useState<TaskFilterMode>('all');
  const [onlySelectedRequirementTasks, setOnlySelectedRequirementTasks] = useState(false);

  // Requirement inspector history state
  const [reqHistory, setReqHistory] = useState<RequirementHistoryDetail | null>(null);
  const [loadingReqHistory, setLoadingReqHistory] = useState(false);
  const [loadingOlderVersions, setLoadingOlderVersions] = useState(false);
  const [reqHistoryError, setReqHistoryError] = useState('');
  const [taskRefreshKey, setTaskRefreshKey] = useState(0);
  const [scheduleRefreshKey, setScheduleRefreshKey] = useState(0);
  const [knowledgeCandidateRefreshKey, setKnowledgeCandidateRefreshKey] = useState(0);
  const [scheduleDraftRequest, setScheduleDraftRequest] = useState<ScheduleCreateTrigger | null>(null);

  // Single-layer modal dialog state (at most one active at a time)
  const [activeDialog, setActiveDialog] = useState<
    null | 'create-project' | 'create-requirement' | 'create-task' | 'archive-project'
  >(null);

  const copiedTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const currentUserIdRef = useRef(user.id);
  currentUserIdRef.current = user.id;
  const currentProjectIdRef = useRef(routeProjectId);
  currentProjectIdRef.current = routeProjectId;
  const projectDetailRef = useRef<ProjectWorkDetail | null>(projectDetail);
  projectDetailRef.current = projectDetail;
  const projectReqGenRef = useRef(0);
  const deepLinkTaskReqGenRef = useRef(0);
  const deepLinkTaskAbortRef = useRef<AbortController | null>(null);
  const completedTaskDeepLinkKeyRef = useRef('');
  const historyReqGenRef = useRef(0);
  const focusedTaskRef = useRef<HTMLElement | null>(null);
  const lastScrolledDeepLinkRef = useRef('');
  const scheduleDraftNonceRef = useRef(0);

  const [projectLoadSeq, setProjectLoadSeq] = useState(0);
  const [resolvingDeepLinkTask, setResolvingDeepLinkTask] = useState(false);
  const [completedTaskDeepLinkKey, setCompletedTaskDeepLinkKey] = useState('');

  // Ensure a deep-linked task is never hidden behind a stale task or requirement filter.
  useEffect(() => {
    if (routeTaskId) {
      setTaskFilter('all');
      setOnlySelectedRequirementTasks(false);
    }
  }, [routeProjectId, routeTaskId, routeDeliveryId, routeScheduleId, routeOccurrenceId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      deepLinkTaskReqGenRef.current += 1;
      deepLinkTaskAbortRef.current?.abort();
      deepLinkTaskAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    const phoneMql = window.matchMedia(phoneQuery);
    const wideMql = window.matchMedia('(min-width: 1280px)');
    const sync = () => {
      setIsPhone(phoneMql.matches);
      setIsWideDesktop(wideMql.matches);
    };
    sync();
    phoneMql.addEventListener('change', sync);
    wideMql.addEventListener('change', sync);
    return () => {
      phoneMql.removeEventListener('change', sync);
      wideMql.removeEventListener('change', sync);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const machinesById = useMemo(() => {
    const map: Record<string, Agent> = {};
    for (const machine of machines) {
      map[machine.id] = machine;
    }
    return map;
  }, [machines]);

  const loadSidebarData = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingMachines(true);
      setLoadingProjects(true);
      setProjectsError('');
      try {
        const [machineList, projectPage] = await Promise.all([
          listProjectMachines(signal).catch(() => [] as Agent[]),
          listProjects(undefined, signal),
        ]);
        if (signal?.aborted) return;
        setMachines(machineList);
        setProjects(projectPage.projects);
        setNextProjectsBeforeId(projectPage.nextBeforeId);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setProjectsError(describeProjectWorkError(err, wtRef.current));
      } finally {
        if (!signal?.aborted) {
          setLoadingMachines(false);
          setLoadingProjects(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSidebarData(controller.signal);
    return () => controller.abort();
  }, [loadSidebarData]);

  const handleLoadMoreProjects = async () => {
    if (!nextProjectsBeforeId || loadingMoreProjects) return;
    setLoadingMoreProjects(true);
    setProjectsError('');
    try {
      const page = await listProjects(nextProjectsBeforeId);
      setProjects((prev) => mergeById(prev, page.projects));
      setNextProjectsBeforeId(page.nextBeforeId);
    } catch (err) {
      setProjectsError(describeProjectWorkError(err, wt));
    } finally {
      setLoadingMoreProjects(false);
    }
  };

  // Load selected project detail whenever routeProjectId changes.
  const loadProjectDetail = useCallback(
    async (projectId: string, signal?: AbortSignal) => {
      const submitUserId = currentUserIdRef.current;
      const gen = ++projectReqGenRef.current;
      deepLinkTaskReqGenRef.current += 1;
      deepLinkTaskAbortRef.current?.abort();
      deepLinkTaskAbortRef.current = null;
      completedTaskDeepLinkKeyRef.current = '';
      setCompletedTaskDeepLinkKey('');
      setResolvingDeepLinkTask(false);
      setLoadingProject(true);
      setProjectError('');
      setProjectNotFound(false);
      try {
        const detail = await getProjectWork(projectId, undefined, signal);
        if (
          signal?.aborted ||
          !mountedRef.current ||
          gen !== projectReqGenRef.current ||
          currentUserIdRef.current !== submitUserId
        ) {
          return;
        }
        setProjectDetail(detail);
        setProjectLoadSeq((prev) => prev + 1);
        setProjects((prev) => {
          const exists = prev.some((item) => item.id === detail.project.id);
          return exists ? prev.map((item) => (item.id === detail.project.id ? detail.project : item)) : prev;
        });
      } catch (err) {
        if (
          isAbortError(err) ||
          signal?.aborted ||
          !mountedRef.current ||
          gen !== projectReqGenRef.current ||
          currentUserIdRef.current !== submitUserId
        ) {
          return;
        }
        if (
          err &&
          typeof err === 'object' &&
          (((err as { status?: number }).status === 404) || (err as { code?: string }).code === 'NOT_FOUND')
        ) {
          setProjectDetail(null);
          setProjectNotFound(true);
        } else {
          setProjectError(describeProjectWorkError(err, wtRef.current));
        }
      } finally {
        if (
          !signal?.aborted &&
          mountedRef.current &&
          gen === projectReqGenRef.current &&
          currentUserIdRef.current === submitUserId
        ) {
          setLoadingProject(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    deepLinkTaskReqGenRef.current += 1;
    deepLinkTaskAbortRef.current?.abort();
    deepLinkTaskAbortRef.current = null;
    completedTaskDeepLinkKeyRef.current = '';
    setCompletedTaskDeepLinkKey('');
    setResolvingDeepLinkTask(false);

    if (!routeProjectId) {
      projectReqGenRef.current += 1;
      setProjectDetail(null);
      setProjectError('');
      setProjectNotFound(false);
      setLoadingProject(false);
      setTaskFilter('all');
      setOnlySelectedRequirementTasks(false);
      setScheduleDraftRequest(null);
      return;
    }
    setProjectDetail((prev) => (prev?.project.id === routeProjectId ? prev : null));
    setTaskFilter('all');
    setOnlySelectedRequirementTasks(false);
    setScheduleDraftRequest(null);
    const controller = new AbortController();
    void loadProjectDetail(routeProjectId, controller.signal);
    return () => controller.abort();
  }, [routeProjectId, user.id, loadProjectDetail]);

  // Load requirement history whenever routeProjectId + routeRequirementId changes.
  const loadRequirementHistoryData = useCallback(
    async (projectId: string, requirementId: string, signal?: AbortSignal): Promise<RequirementHistoryDetail | null> => {
      const gen = ++historyReqGenRef.current;
      setLoadingReqHistory(true);
      setReqHistoryError('');
      try {
        const detail = await getRequirementHistory(projectId, requirementId, undefined, signal);
        if (signal?.aborted || gen !== historyReqGenRef.current) return null;
        setReqHistory(detail);
        // Keep the project requirements list's currentVersion synchronized with the freshly fetched requirement.
        setProjectDetail((prev) => {
          if (!prev || prev.project.id !== projectId) return prev;
          return {
            ...prev,
            requirements: prev.requirements.map((item) =>
              item.id === detail.requirement.id ? detail.requirement : item,
            ),
          };
        });
        return detail;
      } catch (err) {
        if (isAbortError(err) || signal?.aborted || gen !== historyReqGenRef.current) return null;
        setReqHistoryError(describeProjectWorkError(err, wtRef.current));
        return null;
      } finally {
        if (!signal?.aborted && gen === historyReqGenRef.current) {
          setLoadingReqHistory(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!routeProjectId || !routeRequirementId) {
      historyReqGenRef.current += 1;
      setReqHistory(null);
      setReqHistoryError('');
      setLoadingReqHistory(false);
      setOnlySelectedRequirementTasks(false);
      return;
    }
    setReqHistory((prev) => (prev?.requirement.id === routeRequirementId ? prev : null));
    const controller = new AbortController();
    void loadRequirementHistoryData(routeProjectId, routeRequirementId, controller.signal);
    return () => controller.abort();
  }, [routeProjectId, routeRequirementId, loadRequirementHistoryData]);

  // Pagination: load more requirements while preserving already-loaded tasks!
  const handleLoadMoreRequirements = async () => {
    if (
      !projectDetail ||
      projectDetail.project.id !== routeProjectId ||
      !projectDetail.nextRequirementBeforeId ||
      loadingMoreReqs
    ) {
      return;
    }
    const projectId = projectDetail.project.id;
    setLoadingMoreReqs(true);
    setProjectError('');
    try {
      const next = await getProjectWork(projectId, {
        requirementBeforeId: projectDetail.nextRequirementBeforeId,
      });
      setProjectDetail((prev) => {
        if (!prev || prev.project.id !== projectId) return prev;
        return {
          ...prev,
          project: next.project,
          requirements: mergeById(prev.requirements, next.requirements),
          nextRequirementBeforeId: next.nextRequirementBeforeId,
        };
      });
    } catch (err) {
      setProjectError(describeProjectWorkError(err, wt));
    } finally {
      setLoadingMoreReqs(false);
    }
  };

  // Pagination: load more tasks while preserving already-loaded requirements!
  const handleLoadMoreTasks = async () => {
    if (
      !projectDetail ||
      projectDetail.project.id !== routeProjectId ||
      !projectDetail.nextTaskBeforeId ||
      loadingMoreTasks
    ) {
      return;
    }
    const projectId = projectDetail.project.id;
    setLoadingMoreTasks(true);
    setProjectError('');
    try {
      const next = await getProjectWork(projectId, {
        taskBeforeId: projectDetail.nextTaskBeforeId,
      });
      setProjectDetail((prev) => {
        if (!prev || prev.project.id !== projectId) return prev;
        return {
          ...prev,
          project: next.project,
          tasks: mergeById(prev.tasks, next.tasks),
          nextTaskBeforeId: next.nextTaskBeforeId,
        };
      });
    } catch (err) {
      setProjectError(describeProjectWorkError(err, wt));
    } finally {
      setLoadingMoreTasks(false);
    }
  };

  // Pagination: load older requirement versions via beforeVersion cursor.
  const handleLoadOlderVersions = async () => {
    if (!routeProjectId || !routeRequirementId || !reqHistory || reqHistory.nextBeforeVersion <= 0 || loadingOlderVersions) {
      return;
    }
    setLoadingOlderVersions(true);
    setReqHistoryError('');
    try {
      const older = await getRequirementHistory(
        routeProjectId,
        routeRequirementId,
        reqHistory.nextBeforeVersion,
      );
      setReqHistory((prev) => {
        if (!prev || prev.requirement.id !== older.requirement.id) return older;
        return {
          requirement: older.requirement,
          revisions: mergeRevisionsByVersion(prev.revisions, older.revisions),
          nextBeforeVersion: older.nextBeforeVersion,
        };
      });
    } catch (err) {
      setReqHistoryError(describeProjectWorkError(err, wt));
    } finally {
      setLoadingOlderVersions(false);
    }
  };

  const openSingleDialog = (
    dialog: 'create-project' | 'create-requirement' | 'create-task' | 'archive-project',
  ) => {
    // Guarantee single-layer dialog contract on mobile: always close drawer before opening modal.
    setMobileDrawerOpen(false);
    setActiveDialog(dialog);
  };

  const handleSelectProject = (projectId: string) => {
    setMobileDrawerOpen(false);
    navigate(buildProjectWorkPath(projectId));
  };

  const handleSelectRequirement = (requirementId: string) => {
    if (!routeProjectId) return;
    setMobileDrawerOpen(false);
    navigate(buildProjectWorkPath(routeProjectId, requirementId));
  };

  const handleSelectTask = (taskId: string, deliveryId?: string) => {
    if (!routeProjectId) return;
    setMobileDrawerOpen(false);
    const explicitDeliveryId = deliveryId?.trim();
    const targetDeliveryId =
      explicitDeliveryId || (taskId === routeTaskId && routeDeliveryId ? routeDeliveryId : '');
    navigate(
      buildProjectTaskWorkPath(
        routeProjectId,
        taskId,
        targetDeliveryId ? { deliveryId: targetDeliveryId } : undefined,
      ),
    );
  };

  const handleCloseInspector = useCallback(() => {
    if (!routeProjectId) return;
    navigate(buildProjectWorkPath(routeProjectId));
  }, [navigate, routeProjectId]);

  const handleDismissTaskDeepLink = () => {
    if (!routeProjectId) return;
    navigate(buildProjectWorkPath(routeProjectId, routeRequirementId || undefined), { replace: true });
  };

  const handleProjectCreated = (created: Project) => {
    setActiveDialog(null);
    setProjects((prev) => prependOrReplaceById(prev, created));
    if (projectFilter === 'archived') {
      setProjectFilter('active');
    }
    navigate(buildProjectWorkPath(created.id));
  };

  const handleProjectArchived = (updated: Project) => {
    setActiveDialog(null);
    setProjects((prev) =>
      prev.some((item) => item.id === updated.id)
        ? prev.map((item) => (item.id === updated.id ? updated : item))
        : prependOrReplaceById(prev, updated),
    );
    setProjectDetail((prev) =>
      prev && prev.project.id === updated.id ? { ...prev, project: updated } : prev,
    );
    setKnowledgeCandidateRefreshKey((prev) => prev + 1);
  };

  const handleRequirementCreated = (result: {
    requirement: Requirement;
    revision: RequirementRevision;
  }) => {
    setActiveDialog(null);
    setProjectDetail((prev) => {
      if (!prev || prev.project.id !== result.requirement.projectId) return prev;
      return {
        ...prev,
        requirements: prependOrReplaceById(prev.requirements, result.requirement),
      };
    });
    setReqHistory({
      requirement: result.requirement,
      revisions: [result.revision],
      nextBeforeVersion: 0,
    });
    navigate(buildProjectWorkPath(result.requirement.projectId, result.requirement.id));
  };

  const handleTaskCreated = (task: ProjectTask) => {
    setActiveDialog(null);
    setProjectDetail((prev) => {
      if (!prev || prev.project.id !== task.projectId) return prev;
      return {
        ...prev,
        tasks: prependOrReplaceById(prev.tasks, task),
      };
    });
  };

  const reconcileFreshProjectWork = useCallback(async (projectId: string) => {
    try {
      const freshWork = await getProjectWork(projectId);
      setProjectDetail((prev) => {
        if (!prev || prev.project.id !== projectId) return freshWork;
        const freshReqsById = new Map(freshWork.requirements.map((r) => [r.id, r]));
        const freshTasksById = new Map(freshWork.tasks.map((t) => [t.id, t]));
        const hadExtraReqs = prev.requirements.length > freshWork.requirements.length;
        const hadExtraTasks = prev.tasks.length > freshWork.tasks.length;
        return {
          project: freshWork.project,
          requirements: mergeById(freshWork.requirements, prev.requirements).map(
            (req) => freshReqsById.get(req.id) ?? req,
          ),
          tasks: mergeById(freshWork.tasks, prev.tasks).map(
            (task) => freshTasksById.get(task.id) ?? task,
          ),
          nextRequirementBeforeId: hadExtraReqs
            ? prev.nextRequirementBeforeId
            : freshWork.nextRequirementBeforeId,
          nextTaskBeforeId: hadExtraTasks
            ? prev.nextTaskBeforeId
            : freshWork.nextTaskBeforeId,
        };
      });
      setProjects((prev) =>
        prev.some((item) => item.id === freshWork.project.id)
          ? prev.map((item) => (item.id === freshWork.project.id ? freshWork.project : item))
          : prev,
      );
    } catch {
      // Non-fatal reconciliation error; existing/history state remains intact.
    }
  }, []);

  const handleRevisionSaved = async (savedRevision: RequirementRevision) => {
    if (!routeProjectId || !routeRequirementId) return;
    const affectedSet = new Set(savedRevision.affectedTaskIds);
    // Immediately update local history & affected tasks (even tasks loaded on later pages).
    setReqHistory((prev) => {
      if (!prev || prev.requirement.id !== savedRevision.requirementId) return prev;
      return {
        ...prev,
        requirement: { ...prev.requirement, currentVersion: savedRevision.version },
        revisions: mergeRevisionsByVersion(prev.revisions, [savedRevision]),
      };
    });
    setProjectDetail((prev) => {
      if (!prev || prev.project.id !== routeProjectId) return prev;
      return {
        ...prev,
        requirements: prev.requirements.map((req) =>
          req.id === savedRevision.requirementId
            ? { ...req, currentVersion: savedRevision.version }
            : req,
        ),
        tasks: prev.tasks.map((task) =>
          affectedSet.has(task.id)
            ? {
                ...task,
                requirementVersion: savedRevision.version,
                status: 'needs_review',
                updatedAt: savedRevision.createdAt || task.updatedAt,
              }
            : task,
        ),
      };
    });

    // Reconcile cleanly with server state while preserving any multi-page items already loaded.
    try {
      const [, freshHistory] = await Promise.all([
        reconcileFreshProjectWork(routeProjectId),
        getRequirementHistory(routeProjectId, routeRequirementId),
      ]);
      setReqHistory((prev) => {
        if (!prev || prev.requirement.id !== freshHistory.requirement.id) return freshHistory;
        const hadExtraRevisions = prev.revisions.length > freshHistory.revisions.length;
        return {
          requirement: freshHistory.requirement,
          revisions: mergeRevisionsByVersion(prev.revisions, freshHistory.revisions),
          nextBeforeVersion: hadExtraRevisions
            ? prev.nextBeforeVersion
            : freshHistory.nextBeforeVersion,
        };
      });
    } catch {
      // Optimistic reconciliation already reflects the persisted revision response.
    }
    setScheduleRefreshKey((prev) => prev + 1);
    setKnowledgeCandidateRefreshKey((prev) => prev + 1);
  };

  const handleCopyCwd = async (cwd: string) => {
    try {
      await copyText(cwd);
      setCopiedCwd(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedCwd(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleRefreshWorkspace = () => {
    void loadSidebarData();
    if (routeProjectId) {
      void loadProjectDetail(routeProjectId);
      setScheduleRefreshKey((prev) => prev + 1);
      setKnowledgeCandidateRefreshKey((prev) => prev + 1);
      if (routeRequirementId) {
        void loadRequirementHistoryData(routeProjectId, routeRequirementId);
      }
      if (routeTaskId) {
        setTaskRefreshKey((prev) => prev + 1);
      }
    }
  };

  const handleTaskMutated = useCallback(() => {
    if (routeProjectId) {
      void reconcileFreshProjectWork(routeProjectId);
      setScheduleRefreshKey((prev) => prev + 1);
      setKnowledgeCandidateRefreshKey((prev) => prev + 1);
    }
    void listProjectMachines()
      .then((machineList) => {
        setMachines(machineList);
      })
      .catch(() => {
        // Non-fatal machine refresh failure.
      });
  }, [reconcileFreshProjectWork, routeProjectId]);

  const scopedProjectDetail =
    projectDetail && projectDetail.project.id === routeProjectId ? projectDetail : null;
  const activeProject = scopedProjectDetail?.project || null;
  const activeProjectArchived = isProjectArchived(activeProject);
  const activeMachine = activeProject ? machinesById[activeProject.agentId] || null : null;

  const requirements = scopedProjectDetail?.requirements || [];
  const tasks = scopedProjectDetail?.tasks || [];
  const nextRequirementBeforeId = scopedProjectDetail?.nextRequirementBeforeId || '';
  const nextTaskBeforeId = scopedProjectDetail?.nextTaskBeforeId || '';

  const requirementsById = useMemo(() => {
    const map = new Map<string, Requirement>();
    for (const req of requirements) {
      map.set(req.id, req);
    }
    return map;
  }, [requirements]);

  const selectedRequirement: Requirement | null = useMemo(() => {
    if (!routeRequirementId) return null;
    return reqHistory?.requirement || requirementsById.get(routeRequirementId) || null;
  }, [reqHistory?.requirement, requirementsById, routeRequirementId]);

  const selectedTask: ProjectTask | null = useMemo(() => {
    if (!routeTaskId) return null;
    return tasks.find((item) => item.id === routeTaskId) || null;
  }, [routeTaskId, tasks]);

  const taskCounts = useMemo(() => {
    let linked = 0;
    let needsReview = 0;
    for (const task of tasks) {
      if (task.requirementId) linked += 1;
      if (task.status === 'needs_review') needsReview += 1;
    }
    return {
      all: tasks.length,
      linked,
      standalone: standaloneTasks(tasks).length,
      needsReview,
    };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    return tasks.filter((task) => {
      if (onlySelectedRequirementTasks && routeRequirementId && task.requirementId !== routeRequirementId) {
        return false;
      }
      if (taskFilter === 'linked' && !task.requirementId) return false;
      if (taskFilter === 'standalone' && task.requirementId) return false;
      if (taskFilter === 'needs_review' && task.status !== 'needs_review') return false;
      return true;
    });
  }, [onlySelectedRequirementTasks, routeRequirementId, taskFilter, tasks]);

  const projectMatchesRoute = Boolean(activeProject && activeProject.id === routeProjectId);
  const focusedTaskLoaded = Boolean(
    projectMatchesRoute && routeTaskId && tasks.some(
      (task) => task.id === routeTaskId && (!isScheduleDeepLink || task.projectId === routeProjectId),
    ),
  );
  const focusedTaskVisible = Boolean(
    projectMatchesRoute && routeTaskId && filteredTasks.some((task) => task.id === routeTaskId),
  );

  const taskDeepLinkResolveKey =
    projectMatchesRoute && isScheduleDeepLink && routeTaskId
      ? `${user.id}|${routeProjectId}|${routeTaskId}|${routeScheduleId}|${routeOccurrenceId}|${projectLoadSeq}`
      : '';
  const needsTaskDeepLinkAutoResolve = Boolean(
    taskDeepLinkResolveKey &&
      !loadingProject &&
      !projectError &&
      !focusedTaskLoaded &&
      Boolean(nextTaskBeforeId) &&
      completedTaskDeepLinkKey !== taskDeepLinkResolveKey,
  );
  const isResolvingDeepLinkTask = resolvingDeepLinkTask || needsTaskDeepLinkAutoResolve;

  // Bounded read-only auto-pagination for routeTaskId when a schedule deep link targets a task beyond page 1.
  useEffect(() => {
    if (!taskDeepLinkResolveKey || loadingProject || projectError) {
      return;
    }
    if (completedTaskDeepLinkKeyRef.current === taskDeepLinkResolveKey) return;

    const currentDetail = projectDetailRef.current;
    if (!currentDetail || currentDetail.project.id !== routeProjectId) return;
    if (
      currentDetail.tasks.some((item) => item.id === routeTaskId && item.projectId === routeProjectId) ||
      !currentDetail.nextTaskBeforeId
    ) {
      completedTaskDeepLinkKeyRef.current = taskDeepLinkResolveKey;
      setCompletedTaskDeepLinkKey(taskDeepLinkResolveKey);
      return;
    }

    deepLinkTaskAbortRef.current?.abort();
    const controller = new AbortController();
    deepLinkTaskAbortRef.current = controller;
    const gen = ++deepLinkTaskReqGenRef.current;
    const startProjectReqGen = projectReqGenRef.current;
    const submitUserId = user.id;
    const targetProjectId = routeProjectId;
    const targetTaskId = routeTaskId;
    const initialCursor = currentDetail.nextTaskBeforeId;

    setResolvingDeepLinkTask(true);

    void (async () => {
      let cursor = initialCursor;
      let pagesWalked = 0;
      try {
        while (cursor && pagesWalked < PROJECT_SCHEDULE_DEEP_LINK_MAX_PAGES) {
          pagesWalked += 1;
          const next = await getProjectWork(
            targetProjectId,
            { taskBeforeId: cursor },
            controller.signal,
          );
          if (
            controller.signal.aborted ||
            !mountedRef.current ||
            gen !== deepLinkTaskReqGenRef.current ||
            projectReqGenRef.current !== startProjectReqGen ||
            currentUserIdRef.current !== submitUserId ||
            currentProjectIdRef.current !== targetProjectId
          ) {
            return;
          }
          setProjectDetail((prev) => {
            if (!prev || prev.project.id !== targetProjectId) return prev;
            return {
              ...prev,
              project: next.project,
              tasks: mergeById(prev.tasks, next.tasks),
              nextTaskBeforeId: next.nextTaskBeforeId,
            };
          });
          if (
            next.tasks.some((item) => item.id === targetTaskId && item.projectId === targetProjectId) ||
            !next.nextTaskBeforeId ||
            next.nextTaskBeforeId === cursor
          ) {
            break;
          }
          cursor = next.nextTaskBeforeId;
        }
      } catch (err) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          !mountedRef.current ||
          gen !== deepLinkTaskReqGenRef.current ||
          projectReqGenRef.current !== startProjectReqGen ||
          currentUserIdRef.current !== submitUserId ||
          currentProjectIdRef.current !== targetProjectId
        ) {
          return;
        }
        setProjectError(describeProjectWorkError(err, wtRef.current));
      } finally {
        if (
          !controller.signal.aborted &&
          mountedRef.current &&
          gen === deepLinkTaskReqGenRef.current &&
          projectReqGenRef.current === startProjectReqGen &&
          currentUserIdRef.current === submitUserId &&
          currentProjectIdRef.current === targetProjectId
        ) {
          completedTaskDeepLinkKeyRef.current = taskDeepLinkResolveKey;
          setCompletedTaskDeepLinkKey(taskDeepLinkResolveKey);
          setResolvingDeepLinkTask(false);
        }
      }
    })();

    return () => {
      deepLinkTaskReqGenRef.current += 1;
      controller.abort();
      if (mountedRef.current) {
        setResolvingDeepLinkTask(false);
      }
    };
  }, [loadingProject, projectError, routeProjectId, routeTaskId, taskDeepLinkResolveKey, user.id]);

  const deepLinkTaskResolutionState: DeepLinkTaskResolutionState = useMemo(() => {
    if (!routeTaskId) return 'none';
    if (focusedTaskLoaded) return 'found';
    if (!projectMatchesRoute || loadingProject || isResolvingDeepLinkTask) {
      return projectError ? 'error' : 'loading';
    }
    if (projectError) return 'error';
    if (nextTaskBeforeId) return 'not_loaded';
    return 'not_found';
  }, [
    focusedTaskLoaded,
    isResolvingDeepLinkTask,
    loadingProject,
    nextTaskBeforeId,
    projectError,
    projectMatchesRoute,
    routeTaskId,
  ]);

  const showDeepLinkBanner = Boolean(
    projectMatchesRoute &&
      !loadingProject &&
      !isResolvingDeepLinkTask &&
      ((routeTaskId && !focusedTaskLoaded) || (!routeTaskId && routeDeliveryId)),
  );

  // Smoothly scroll the deep-linked task card into view once rendered
  // (yield scroll focus to ProjectSchedulesPanel when a schedule/occurrence deep link is active).
  useEffect(() => {
    if (!routeProjectId || !routeTaskId || isScheduleDeepLink) {
      lastScrolledDeepLinkRef.current = '';
      return;
    }
    if (!focusedTaskVisible) return;
    const key = `${routeProjectId}|${routeTaskId}|${routeDeliveryId}`;
    if (lastScrolledDeepLinkRef.current === key) return;
    const el = focusedTaskRef.current;
    if (!el) return;
    lastScrolledDeepLinkRef.current = key;
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [focusedTaskVisible, isScheduleDeepLink, routeDeliveryId, routeProjectId, routeTaskId]);

  const inspectorOpen = Boolean(routeProjectId && routeRequirementId && !projectNotFound);
  const taskInspectorOpen = Boolean(
    routeProjectId &&
      routeTaskId &&
      !routeRequirementId &&
      !projectNotFound &&
      !(isScheduleDeepLink && !routeDeliveryId && !routeTaskInPath) &&
      (routeTaskInPath || focusedTaskLoaded),
  );
  const anyInspectorOpen = inspectorOpen || taskInspectorOpen;

  // On compact desktop (768-1279px), yield sidebar automatically when either inspector opens so center pane stays spacious.
  useEffect(() => {
    if (!isPhone && !isWideDesktop && anyInspectorOpen) {
      setSidebarOpen(false);
    }
  }, [isPhone, isWideDesktop, anyInspectorOpen]);

  // Escape closes whichever right inspector is open on desktop (phone Escape is handled by MobileSurface).
  useEffect(() => {
    if (isPhone || !anyInspectorOpen || activeDialog) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      handleCloseInspector();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDialog, anyInspectorOpen, handleCloseInspector, isPhone]);

  const handleToggleDesktopSidebar = () => {
    if (!isPhone && !isWideDesktop && !sidebarOpen && anyInspectorOpen) {
      // Yield inspector on compact desktop when user explicitly reopens sidebar so center stays roomy.
      handleCloseInspector();
    }
    setSidebarOpen((prev) => !prev);
  };

  return (
    <div
      data-testid="work-workspace"
      className="work-workspace phone-workspace h-screen w-full flex bg-background text-foreground overflow-hidden font-sans"
    >
      <MobileViewport />

      {/* Left Sidebar (docked on desktop, full-screen MobileSurface drawer on phone) */}
      <MobileSurface
        id="work-projects-drawer"
        open={mobileDrawerOpen}
        onClose={() => setMobileDrawerOpen(false)}
        title={wt.projectsDrawerTitle}
        closeLabel={wt.closeProjectsDrawerAria}
        className={cn('work-sidebar', !isPhone && !sidebarOpen && 'work-sidebar-collapsed')}
        bodyClassName="flex min-h-0 flex-1 flex-col"
      >
        <ProjectSidebar
          projects={projects}
          machinesById={machinesById}
          selectedProjectId={routeProjectId}
          loading={loadingProjects}
          loadingMore={loadingMoreProjects}
          nextBeforeId={nextProjectsBeforeId}
          error={projectsError}
          filter={projectFilter}
          onFilterChange={setProjectFilter}
          query={projectQuery}
          onQueryChange={setProjectQuery}
          onSelectProject={handleSelectProject}
          onNewProject={() => openSingleDialog('create-project')}
          onLoadMore={() => {
            void handleLoadMoreProjects();
          }}
          onRefresh={() => {
            void loadSidebarData();
          }}
          onNavigateSurface={(target) => {
            setMobileDrawerOpen(false);
            navigate(target);
          }}
          activeSurface="/work"
          isDarkMode={isDarkMode}
          setIsDarkMode={setIsDarkMode}
          language={language}
          setLanguage={setLanguage}
          wt={wt}
        />
      </MobileSurface>

      {/* Main Column + Docked Right Requirement Inspector */}
      <div className="work-body-columns">
        <main className="work-main-pane">
          {/* Compact Top Bar */}
          <header className="work-top-header h-14 shrink-0 border-b border-border bg-background px-3 md:px-5 flex items-center justify-between gap-2 z-10">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="phone-only work-icon-btn shrink-0 text-muted-foreground"
                aria-label={wt.openProjectsDrawerAria}
                onClick={() => setMobileDrawerOpen(true)}
                data-testid="work-mobile-menu-btn"
              >
                <Menu className="h-5 w-5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="phone-desktop-only shrink-0 h-8 w-8 text-muted-foreground"
                aria-label={sidebarOpen ? wt.closeProjectsDrawerAria : wt.openProjectsDrawerAria}
                onClick={handleToggleDesktopSidebar}
                data-testid="work-desktop-sidebar-toggle"
              >
                {sidebarOpen ? (
                  <PanelLeftClose className="h-4 w-4" />
                ) : (
                  <PanelLeftOpen className="h-4 w-4" />
                )}
              </Button>

              <FolderKanban className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-sm font-semibold truncate">
                {activeProject ? activeProject.name : wt.surfaceWork}
              </span>
              {!isPhone && activeProject && (
                <span
                  className={cn(
                    'phone-desktop-only work-badge',
                    activeProjectArchived ? 'work-badge-archived' : 'work-badge-online',
                  )}
                >
                  {activeProjectArchived ? wt.statusArchived : wt.statusActive}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="work-icon-btn h-8 w-8 text-muted-foreground"
                onClick={handleRefreshWorkspace}
                disabled={loadingProject || loadingProjects}
                aria-label={wt.refresh}
                title={wt.refresh}
                data-testid="work-refresh-btn"
              >
                <RefreshCw
                  className={cn(
                    'h-4 w-4',
                    (loadingProject || loadingProjects) && 'animate-spin',
                  )}
                />
              </Button>
            </div>
          </header>

          {/* Scrollable Main Content Viewport */}
          <div
            className="work-main-scroll elegant-scrollbar"
            data-testid="work-main-scroll"
          >
            <div className="work-main-content max-w-5xl mx-auto px-4 md:px-6 py-5 space-y-6">
              {/* Case 1: /work index */}
              {!routeProjectId && (
                <section
                  className="space-y-5"
                  data-testid="work-index-view"
                >
                  {loadingProjects && projects.length === 0 ? (
                    <div className="work-section-card p-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      <span>{wt.loadingProjects}</span>
                    </div>
                  ) : projects.length === 0 ? (
                    <div className="work-section-card px-6 py-12 text-center space-y-4">
                      <div className="mx-auto h-11 w-11 rounded-xl border border-border bg-muted flex items-center justify-center text-foreground">
                        <FolderKanban className="h-5 w-5" />
                      </div>
                      <div className="space-y-1.5 max-w-md mx-auto">
                        <h1 className="text-base font-semibold tracking-tight">
                          {wt.noProjectsTitle}
                        </h1>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {wt.noProjectsDescription}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        className="gap-2"
                        onClick={() => openSingleDialog('create-project')}
                        data-testid="work-main-new-project-btn"
                      >
                        <Plus className="h-4 w-4" />
                        <span>{wt.newProject}</span>
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <h1 className="text-lg font-semibold tracking-tight">
                            {wt.selectProjectTitle}
                          </h1>
                          <p className="text-xs text-muted-foreground">
                            {wt.selectProjectDescription}
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          className="gap-1.5"
                          onClick={() => openSingleDialog('create-project')}
                          data-testid="work-main-new-project-btn"
                        >
                          <Plus className="h-4 w-4" />
                          <span>{wt.newProject}</span>
                        </Button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {projects.map((project) => {
                          const archived = isProjectArchived(project);
                          const machine = machinesById[project.agentId];
                          const machineName = machine?.name || machine?.hostname || project.agentId;
                          return (
                            <button
                              key={project.id}
                              type="button"
                              onClick={() => handleSelectProject(project.id)}
                              className="work-section-card p-4 text-left hover:border-foreground/30 transition-colors space-y-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-sm font-semibold truncate">{project.name}</span>
                                <span
                                  className={cn(
                                    'work-badge',
                                    archived ? 'work-badge-archived' : 'work-badge-online',
                                  )}
                                >
                                  {archived ? wt.statusArchived : wt.statusActive}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 text-xs text-muted-foreground min-w-0">
                                <span
                                  className={cn(
                                    'work-dot',
                                    !machine
                                      ? 'work-dot-unknown'
                                      : machine.online
                                        ? 'work-dot-online'
                                        : 'work-dot-offline',
                                  )}
                                />
                                <span className="truncate">{machineName}</span>
                                <span className="shrink-0">
                                  · {!machine ? wt.machineUnavailable : machine.online ? wt.machineOnline : wt.machineOffline}
                                </span>
                              </div>
                              <div
                                className="flex items-center gap-1.5 text-xs text-muted-foreground min-w-0"
                                title={project.cwd}
                              >
                                <Folder className="h-3.5 w-3.5 shrink-0 opacity-75" />
                                <span className="work-mono truncate">
                                  {directoryBasename(project.cwd) || project.cwd}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </section>
              )}

              {/* Case 2: 404 Project Not Found */}
              {routeProjectId && projectNotFound && (
                <section
                  className="work-section-card px-6 py-12 text-center space-y-4"
                  data-testid="work-project-not-found"
                >
                  <div className="mx-auto h-11 w-11 rounded-xl border border-border bg-muted flex items-center justify-center text-muted-foreground">
                    <AlertCircle className="h-5 w-5" />
                  </div>
                  <div className="space-y-1.5 max-w-md mx-auto">
                    <h1 className="text-base font-semibold tracking-tight">
                      {wt.projectNotFoundTitle}
                    </h1>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {wt.projectNotFoundDescription}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => navigate('/work')}
                    data-testid="work-back-to-work-btn"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>{wt.backToWork}</span>
                  </Button>
                </section>
              )}

              {/* Case 3: Project load error */}
              {routeProjectId && !projectNotFound && projectError && (
                <div
                  role="alert"
                  data-testid="work-project-error"
                  className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{projectError}</span>
                </div>
              )}

              {/* Case 4: Loading active project */}
              {routeProjectId && !projectNotFound && !projectError && (loadingProject || !activeProject) && (
                <div className="work-section-card p-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  <span>{wt.loading}</span>
                </div>
              )}

              {/* Case 5: Active Project Detail */}
              {activeProject && (
                <>
                  {/* Project Overview Header Card */}
                  <section
                    className="work-section-card p-4 md:p-5 space-y-3.5"
                    data-testid="work-project-header"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h1 className="text-lg font-semibold tracking-tight break-words">
                            {activeProject.name}
                          </h1>
                          <span
                            data-testid="work-project-status-badge"
                            className={cn(
                              'work-badge',
                              activeProjectArchived ? 'work-badge-archived' : 'work-badge-online',
                            )}
                          >
                            {activeProjectArchived ? (
                              <>
                                <Archive className="h-3 w-3" />
                                {wt.statusArchived}
                              </>
                            ) : (
                              wt.statusActive
                            )}
                          </span>
                        </div>
                        {activeProject.description && (
                          <p className="text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
                            {activeProject.description}
                          </p>
                        )}
                      </div>

                      {!activeProjectArchived && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="gap-1.5 shrink-0"
                          onClick={() => openSingleDialog('archive-project')}
                          data-testid="work-archive-project-btn"
                        >
                          <Archive className="h-3.5 w-3.5" />
                          <span>{wt.archiveProject}</span>
                        </Button>
                      )}
                    </div>

                    {/* Metadata rail: Machine badge, reported cwd with copy, timestamps */}
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border">
                      <span
                        data-testid="work-project-machine-badge"
                        className={cn(
                          'work-badge',
                          !activeMachine
                            ? 'work-badge-archived'
                            : activeMachine.online
                              ? 'work-badge-online'
                              : 'work-badge-offline',
                        )}
                        title={activeProject.agentId}
                      >
                        <Server className="h-3 w-3 shrink-0" />
                        <span className="truncate max-w-[180px]">
                          {activeMachine?.name || activeMachine?.hostname || activeProject.agentId}
                        </span>
                        <span>
                          · {!activeMachine ? wt.machineUnavailable : activeMachine.online ? wt.machineOnline : wt.machineOffline}
                        </span>
                      </span>

                      <div className="work-path-pill" title={activeProject.cwd} data-testid="work-project-cwd">
                        <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <span className="work-path-pill-text">{activeProject.cwd}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void handleCopyCwd(activeProject.cwd);
                          }}
                          aria-label={copiedCwd ? wt.copied : wt.copyPath}
                          title={copiedCwd ? wt.copied : wt.copyPath}
                          data-testid="work-copy-cwd-btn"
                          className="work-icon-btn inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent shrink-0"
                        >
                          {copiedCwd ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      {activeProject.createdAt > 0 && (
                        <span className="work-tabular inline-flex items-center gap-1 text-[11px] text-muted-foreground ml-auto">
                          <Clock className="h-3 w-3 shrink-0" />
                          {wt.createdAt} {formatWorkTimestamp(activeProject.createdAt, language)}
                          {activeProjectArchived && activeProject.archivedAt
                            ? ` · ${wt.archivedAt} ${formatWorkTimestamp(activeProject.archivedAt, language)}`
                            : ''}
                        </span>
                      )}
                    </div>
                  </section>

                  {/* Archived Read-Only Banner */}
                  {activeProjectArchived && (
                    <div
                      role="status"
                      data-testid="work-archived-banner"
                      className="work-alert-amber rounded-lg px-4 py-3 flex items-start gap-2.5 text-xs"
                    >
                      <Archive className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-semibold">{wt.archivedBannerTitle}</div>
                        <p className="leading-relaxed opacity-90">{wt.archivedBannerDescription}</p>
                      </div>
                    </div>
                  )}

                  {/* Contextual Task / Delivery Deep-Link Banner (when target task is not in loaded page or delivery-only) */}
                  {showDeepLinkBanner && (
                    <div
                      role="status"
                      data-testid="work-task-deeplink-banner"
                      className="work-alert-focus rounded-lg px-4 py-3 flex flex-wrap items-start justify-between gap-3 text-xs"
                    >
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="font-semibold text-foreground">
                            {routeTaskId
                              ? nextTaskBeforeId
                                ? wt.deepLinkBannerTitle
                                : wt.deepLinkBannerNotFoundTitle
                              : wt.deepLinkBannerDeliveryOnlyTitle}
                          </div>
                          <p className="leading-relaxed text-muted-foreground">
                            {routeTaskId
                              ? nextTaskBeforeId
                                ? wt.deepLinkBannerLoadMoreHint
                                : wt.deepLinkBannerNotFoundHint
                              : wt.deepLinkBannerDeliveryOnlyHint}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {routeTaskId && (
                              <span
                                data-testid="work-deeplink-banner-task"
                                className="work-badge work-badge-delivery"
                                title={routeTaskId}
                              >
                                <span className="truncate max-w-[220px]">
                                  {wt.deepLinkTaskLabel}: {routeTaskId}
                                </span>
                              </span>
                            )}
                            {routeDeliveryId && (
                              <span
                                data-testid="work-deeplink-banner-delivery"
                                className="work-badge work-badge-delivery"
                                title={routeDeliveryId}
                              >
                                <Inbox className="h-3 w-3 shrink-0" />
                                <span className="truncate max-w-[220px]">
                                  {wt.deepLinkDeliveryLabel}: {routeDeliveryId}
                                </span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {routeTaskId && Boolean(nextTaskBeforeId) && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="gap-1.5"
                            onClick={() => {
                              void handleLoadMoreTasks();
                            }}
                            disabled={loadingMoreTasks}
                            data-testid="work-deeplink-load-more-btn"
                          >
                            {loadingMoreTasks && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                            <span>{loadingMoreTasks ? wt.loadingTasks : wt.loadMoreTasks}</span>
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="gap-1 text-muted-foreground hover:text-foreground"
                          onClick={handleDismissTaskDeepLink}
                          data-testid="work-deeplink-dismiss-btn"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>{wt.deepLinkDismiss}</span>
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Requirements Section */}
                  <section
                    className="work-section-card overflow-hidden"
                    data-testid="work-requirements-section"
                  >
                    <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2 bg-muted/25">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                        <h2 className="text-sm font-semibold">{wt.requirements}</h2>
                        <span className="work-badge work-badge-version py-0">
                          {requirements.length}
                        </span>
                      </div>
                      {!activeProjectArchived && (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          className="gap-1.5"
                          onClick={() => openSingleDialog('create-requirement')}
                          data-testid="work-create-requirement-btn"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>{wt.newRequirement}</span>
                        </Button>
                      )}
                    </div>

                    <div className="divide-y divide-border" data-testid="work-requirements-list">
                      {requirements.length === 0 ? (
                        <div className="px-4 py-8 text-center space-y-1.5">
                          <div className="text-sm font-medium text-foreground">
                            {wt.noRequirementsTitle}
                          </div>
                          <p className="text-xs text-muted-foreground max-w-md mx-auto">
                            {wt.noRequirementsDescription}
                          </p>
                        </div>
                      ) : (
                        requirements.map((req) => {
                          const selected = req.id === routeRequirementId;
                          const linked = tasksForRequirement(tasks, req.id);
                          const needsReviewCount = linked.filter(
                            (task) => task.status === 'needs_review',
                          ).length;
                          const summaryText =
                            linked.length === 0
                              ? wt.noLinkedTasks
                              : needsReviewCount > 0
                                ? `${linked.length} ${wt.linkedTasksCount} · ${needsReviewCount} ${wt.needsReviewCount}`
                                : `${linked.length} ${wt.linkedTasksCount}`;

                          return (
                            <button
                              key={req.id}
                              type="button"
                              onClick={() => handleSelectRequirement(req.id)}
                              aria-current={selected ? 'true' : undefined}
                              data-requirement-id={req.id}
                              data-testid={`work-requirement-item-${req.id}`}
                              className={cn(
                                'w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                                selected
                                  ? 'bg-accent/70 text-foreground'
                                  : 'hover:bg-accent/35 text-foreground',
                              )}
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-medium break-words">
                                    {req.title}
                                  </span>
                                  <span
                                    className="work-badge work-badge-version"
                                    data-testid={`work-requirement-version-${req.id}`}
                                  >
                                    {wt.versionPrefix}
                                    {req.currentVersion}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                  <span className="work-tabular">{summaryText}</span>
                                  {req.createdAt > 0 && (
                                    <span className="work-tabular opacity-80">
                                      · {formatWorkTimestamp(req.createdAt, language)}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                            </button>
                          );
                        })
                      )}
                    </div>

                    {Boolean(nextRequirementBeforeId) && (
                      <div className="px-4 py-3 border-t border-border bg-muted/20">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="w-full gap-1.5"
                          onClick={() => {
                            void handleLoadMoreRequirements();
                          }}
                          disabled={loadingMoreReqs}
                          data-testid="work-load-more-requirements-btn"
                        >
                          {loadingMoreReqs && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                          <span>
                            {loadingMoreReqs ? wt.loadingRequirements : wt.loadMoreRequirements}
                          </span>
                        </Button>
                      </div>
                    )}
                  </section>

                  {/* Tasks Section */}
                  <section
                    className="work-section-card overflow-hidden"
                    data-testid="work-tasks-section"
                  >
                    <div className="px-4 py-3 border-b border-border space-y-2.5 bg-muted/25">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <ListTodo className="h-4 w-4 text-muted-foreground shrink-0" />
                          <h2 className="text-sm font-semibold">{wt.tasks}</h2>
                          <span className="work-badge work-badge-version py-0">
                            {tasks.length}
                          </span>
                        </div>
                        {!activeProjectArchived && (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            className="gap-1.5"
                            onClick={() => openSingleDialog('create-task')}
                            data-testid="work-create-task-btn"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>{wt.newTask}</span>
                          </Button>
                        )}
                      </div>

                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {wt.taskStatusReadOnlyHint}
                      </p>

                      {/* Task Filter Pills */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { id: 'all', label: wt.taskFilterAll, count: taskCounts.all },
                            { id: 'linked', label: wt.taskFilterLinked, count: taskCounts.linked },
                            { id: 'standalone', label: wt.taskFilterStandalone, count: taskCounts.standalone },
                            { id: 'needs_review', label: wt.taskFilterNeedsReview, count: taskCounts.needsReview },
                          ] as const
                        ).map((pill) => {
                          const active = taskFilter === pill.id;
                          return (
                            <button
                              key={pill.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setTaskFilter(pill.id)}
                              data-testid={`work-task-filter-${pill.id}`}
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                                active
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60',
                              )}
                            >
                              <span>{pill.label}</span>
                              <span className="work-tabular text-[11px] opacity-80">{pill.count}</span>
                            </button>
                          );
                        })}

                        {routeRequirementId && (
                          <button
                            type="button"
                            aria-pressed={onlySelectedRequirementTasks}
                            onClick={() => setOnlySelectedRequirementTasks((prev) => !prev)}
                            data-testid="work-task-filter-selected-req"
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                              onlySelectedRequirementTasks
                                ? 'border-foreground bg-foreground text-background'
                                : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60',
                            )}
                          >
                            <span>{wt.taskFilterSelectedRequirement}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="divide-y divide-border" data-testid="work-tasks-list">
                      {tasks.length === 0 ? (
                        <div className="px-4 py-8 text-center space-y-1.5">
                          <div className="text-sm font-medium text-foreground">
                            {wt.noTasksTitle}
                          </div>
                          <p className="text-xs text-muted-foreground max-w-md mx-auto">
                            {wt.noTasksDescription}
                          </p>
                        </div>
                      ) : filteredTasks.length === 0 ? (
                        <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                          {wt.noMatchingTasks}
                        </div>
                      ) : (
                        filteredTasks.map((task) => {
                          const linkedReq = task.requirementId
                            ? requirementsById.get(task.requirementId) || null
                            : null;
                          const isPriorVersion = Boolean(
                            linkedReq &&
                              typeof task.requirementVersion === 'number' &&
                              task.requirementVersion < linkedReq.currentVersion,
                          );

                          const isFocusedTask = Boolean(routeTaskId && task.id === routeTaskId);

                          return (
                            <article
                              key={task.id}
                              ref={isFocusedTask ? focusedTaskRef : undefined}
                              tabIndex={isFocusedTask ? -1 : undefined}
                              data-task-id={task.id}
                              data-testid={`work-task-item-${task.id}`}
                              data-focused-task={isFocusedTask ? 'true' : undefined}
                              className={cn(
                                'px-4 py-3.5 space-y-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                                isFocusedTask && 'work-task-focused',
                              )}
                            >
                              {isFocusedTask && (
                                <div
                                  className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border/70"
                                  data-testid="work-focused-task-bar"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                    <span
                                      className="work-badge work-badge-delivery"
                                      data-testid="work-focused-task-badge"
                                    >
                                      <Link2 className="h-3 w-3 shrink-0" />
                                      <span>{wt.deepLinkFocusedBadge}</span>
                                    </span>
                                    {routeDeliveryId && (
                                      <span
                                        className="work-badge work-badge-delivery"
                                        data-testid="work-focused-delivery-pill"
                                        title={routeDeliveryId}
                                      >
                                        <Inbox className="h-3 w-3 shrink-0" />
                                        <span className="truncate max-w-[220px]">
                                          {wt.deepLinkDeliveryLabel}: {routeDeliveryId}
                                        </span>
                                      </span>
                                    )}
                                    {routeScheduleId && (
                                      <span
                                        className="work-badge work-badge-delivery"
                                        data-testid="work-focused-schedule-pill"
                                        title={
                                          routeOccurrenceId
                                            ? `${routeScheduleId} · ${routeOccurrenceId}`
                                            : routeScheduleId
                                        }
                                      >
                                        <CalendarClock className="h-3 w-3 shrink-0" />
                                        <span className="truncate max-w-[280px]">
                                          {wt.deepLinkScheduleLabel}: {routeScheduleId}
                                          {routeOccurrenceId
                                            ? ` · ${wt.deepLinkOccurrenceLabel}: ${routeOccurrenceId}`
                                            : ''}
                                        </span>
                                      </span>
                                    )}
                                  </div>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 gap-1 text-[11px] text-muted-foreground hover:text-foreground shrink-0"
                                    onClick={handleDismissTaskDeepLink}
                                    data-testid="work-focused-task-dismiss"
                                  >
                                    <X className="h-3 w-3 shrink-0" />
                                    <span>{wt.deepLinkDismiss}</span>
                                  </Button>
                                </div>
                              )}
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <h3 className="text-sm font-medium text-foreground break-words min-w-0 flex-1">
                                  {task.title}
                                </h3>
                                {/* Strictly read-only status badge */}
                                <span
                                  data-testid={`work-task-status-${task.id}`}
                                  data-task-status={task.status}
                                  className={cn('work-badge', taskStatusBadgeClass(task.status))}
                                >
                                  {task.status === 'accepted' && <CheckCircle2 className="h-3 w-3" />}
                                  {taskStatusLabel(task.status, wt)}
                                </span>
                              </div>

                              <p className="text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
                                {task.goal}
                              </p>

                              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                {task.requirementId ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleSelectRequirement(task.requirementId!)}
                                      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs text-foreground hover:bg-accent transition-colors"
                                    >
                                      <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                                      <span className="truncate max-w-[220px]">
                                        {linkedReq ? linkedReq.title : task.requirementId}
                                      </span>
                                    </button>

                                    {typeof task.requirementVersion === 'number' && (
                                      <span
                                        data-testid={`work-task-version-${task.id}`}
                                        className={cn(
                                          'work-badge',
                                          isPriorVersion
                                            ? 'work-badge-stale-version work-mono'
                                            : 'work-badge-version',
                                        )}
                                        title={isPriorVersion ? wt.taskPriorVersionTitle : undefined}
                                      >
                                        {wt.versionPrefix}
                                        {task.requirementVersion}
                                      </span>
                                    )}

                                    {isPriorVersion && (
                                      <span
                                        data-testid={`work-task-prior-version-${task.id}`}
                                        className="work-badge work-badge-stale-version"
                                        title={wt.taskPriorVersionTitle}
                                      >
                                        {wt.taskPriorVersionBadge}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span
                                    data-testid={`work-task-standalone-${task.id}`}
                                    className="work-badge work-badge-standalone"
                                  >
                                    {wt.taskStandaloneBadge}
                                  </span>
                                )}

                                {(task.updatedAt || task.createdAt) > 0 && (
                                  <span className="work-tabular text-[11px] text-muted-foreground ml-auto">
                                    {formatWorkTimestamp(task.updatedAt || task.createdAt, language)}
                                  </span>
                                )}
                              </div>

                              <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Button
                                    type="button"
                                    variant={isFocusedTask ? 'primary' : 'secondary'}
                                    size="sm"
                                    className="gap-1.5"
                                    onClick={() => handleSelectTask(task.id)}
                                    aria-current={isFocusedTask ? 'true' : undefined}
                                    data-testid={`work-task-inspect-${task.id}`}
                                  >
                                    <Play className="h-3 w-3 shrink-0" />
                                    <span>{et.inspectTaskExecution}</span>
                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" />
                                  </Button>
                                  {!activeProjectArchived && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="gap-1.5 border border-border text-muted-foreground hover:text-foreground"
                                      onClick={() => {
                                        const nonce = ++scheduleDraftNonceRef.current;
                                        setScheduleDraftRequest({ taskId: task.id, nonce });
                                      }}
                                      data-testid={`work-task-schedule-${task.id}`}
                                    >
                                      <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                                      <span>{language === 'zh' ? '定时计划' : 'Schedule'}</span>
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </article>
                          );
                        })
                      )}
                    </div>

                    {Boolean(nextTaskBeforeId) && (
                      <div className="px-4 py-3 border-t border-border bg-muted/20">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="w-full gap-1.5"
                          onClick={() => {
                            void handleLoadMoreTasks();
                          }}
                          disabled={loadingMoreTasks}
                          data-testid="work-load-more-tasks-btn"
                        >
                          {loadingMoreTasks && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                          <span>{loadingMoreTasks ? wt.loadingTasks : wt.loadMoreTasks}</span>
                        </Button>
                      </div>
                    )}
                  </section>

                  {/* Project Schedules Section */}
                  <ProjectSchedulesPanel
                    userId={user.id}
                    project={activeProject}
                    archived={activeProjectArchived}
                    tasks={tasks}
                    requirementsById={requirementsById}
                    selectedRequirementId={routeRequirementId}
                    selectedTaskId={routeTaskId}
                    deepLinkScheduleId={routeScheduleId}
                    deepLinkOccurrenceId={routeOccurrenceId}
                    taskResolutionState={deepLinkTaskResolutionState}
                    onRetryTaskResolution={() => {
                      if (routeProjectId) void loadProjectDetail(routeProjectId);
                    }}
                    onDismissDeepLink={handleDismissTaskDeepLink}
                    hasMoreTasks={Boolean(nextTaskBeforeId)}
                    loadingMoreTasks={loadingMoreTasks}
                    refreshKey={scheduleRefreshKey}
                    createForTaskRequest={scheduleDraftRequest}
                    onLoadMoreTasks={() => {
                      void handleLoadMoreTasks();
                    }}
                    onSelectTask={handleSelectTask}
                    onSelectRequirement={handleSelectRequirement}
                    onNavigate={navigate}
                    onRefreshProject={() =>
                      routeProjectId ? reconcileFreshProjectWork(routeProjectId) : Promise.resolve()
                    }
                    onProjectArchivedDetected={() => {
                      if (routeProjectId) void loadProjectDetail(routeProjectId);
                    }}
                    language={language}
                    wt={wt}
                  />

                  {/* Delivery Knowledge Candidates Section */}
                  <ProjectKnowledgeCandidatesPanel
                    userId={user.id}
                    project={activeProject}
                    archived={activeProjectArchived}
                    requirementsById={requirementsById}
                    selectedRequirementId={routeRequirementId}
                    selectedTaskId={routeTaskId}
                    refreshKey={knowledgeCandidateRefreshKey}
                    onSelectTask={handleSelectTask}
                    onSelectRequirement={handleSelectRequirement}
                    onNavigate={navigate}
                    onRefreshProject={() =>
                      routeProjectId ? reconcileFreshProjectWork(routeProjectId) : Promise.resolve()
                    }
                    onProjectArchivedDetected={() => {
                      if (routeProjectId) void loadProjectDetail(routeProjectId);
                    }}
                    language={language}
                    wt={wt}
                  />
                </>
              )}
            </div>
          </div>
        </main>

        {/* Right Requirement Inspector (docked on desktop, full-height MobileSurface dialog on phone) */}
        <MobileSurface
          id="work-requirement-inspector-surface"
          open={inspectorOpen}
          onClose={handleCloseInspector}
          title={selectedRequirement?.title || wt.requirementInspectorTitle}
          closeLabel={wt.closeInspector}
          className={cn('work-inspector', !inspectorOpen && 'work-inspector-closed')}
          bodyClassName="flex min-h-0 flex-1 flex-col"
        >
          {inspectorOpen && (
            <RequirementDetailPanel
              projectId={routeProjectId}
              requirementId={routeRequirementId}
              archived={activeProjectArchived}
              requirement={selectedRequirement}
              revisions={reqHistory?.revisions || []}
              nextBeforeVersion={reqHistory?.nextBeforeVersion || 0}
              loading={loadingReqHistory}
              loadingOlder={loadingOlderVersions}
              error={reqHistoryError}
              allProjectTasks={tasks}
              hasMoreProjectTasks={Boolean(nextTaskBeforeId)}
              loadingMoreTasks={loadingMoreTasks}
              onLoadMoreTasks={() => {
                void handleLoadMoreTasks();
              }}
              onLoadOlderVersions={() => {
                void handleLoadOlderVersions();
              }}
              onRefreshHistory={async () => {
                const [detail] = await Promise.all([
                  loadRequirementHistoryData(routeProjectId, routeRequirementId),
                  reconcileFreshProjectWork(routeProjectId),
                ]);
                return detail;
              }}
              onRevisionSaved={handleRevisionSaved}
              onProjectArchivedDetected={() => {
                if (routeProjectId) void loadProjectDetail(routeProjectId);
              }}
              onClose={handleCloseInspector}
              language={language}
              wt={wt}
            />
          )}
        </MobileSurface>

        {/* Right Task Execution & Delivery Inspector (mutually exclusive with Requirement Inspector) */}
        <MobileSurface
          id="work-task-inspector-surface"
          open={taskInspectorOpen}
          onClose={handleCloseInspector}
          title={selectedTask?.title || et.taskExecutionTitle}
          closeLabel={et.closeTaskInspector}
          className={cn('work-inspector', !taskInspectorOpen && 'work-inspector-closed')}
          bodyClassName="flex min-h-0 flex-1 flex-col"
        >
          {taskInspectorOpen && (
            <TaskExecutionInspector
              userId={user.id}
              projectId={routeProjectId}
              taskId={routeTaskId}
              projectArchived={activeProjectArchived}
              projectCwd={activeProject?.cwd || ''}
              machine={activeMachine}
              taskSummary={selectedTask}
              requirementsById={requirementsById}
              highlightedDeliveryId={routeDeliveryId}
              refreshKey={taskRefreshKey}
              onSelectRequirement={handleSelectRequirement}
              onNavigate={navigate}
              onTaskMutated={handleTaskMutated}
              onClose={handleCloseInspector}
              language={language}
              wt={wt}
            />
          )}
        </MobileSurface>
      </div>

      {/* Single-layer Modals */}
      <ProjectCreateDialog
        open={activeDialog === 'create-project'}
        machines={machines}
        loadingMachines={loadingMachines}
        onClose={() => setActiveDialog(null)}
        onCreated={handleProjectCreated}
        wt={wt}
      />

      {activeProject && !activeProjectArchived && (
        <>
          <CreateRequirementDialog
            open={activeDialog === 'create-requirement'}
            projectId={activeProject.id}
            onClose={() => setActiveDialog(null)}
            onCreated={handleRequirementCreated}
            wt={wt}
          />
          <CreateTaskDialog
            open={activeDialog === 'create-task'}
            projectId={activeProject.id}
            requirements={requirements}
            onClose={() => setActiveDialog(null)}
            onCreated={handleTaskCreated}
            wt={wt}
          />
          <ArchiveProjectDialog
            open={activeDialog === 'archive-project'}
            project={activeProject}
            onClose={() => setActiveDialog(null)}
            onArchived={handleProjectArchived}
            wt={wt}
          />
        </>
      )}
    </div>
  );
}
