export type WorkspaceDestinationId =
  | 'chat'
  | 'orchestration'
  | 'work'
  | 'assistant'
  | 'inbox';

export type WorkspaceUtilityId = 'usage' | 'admin';

export type WorkspaceActiveSection = WorkspaceDestinationId | WorkspaceUtilityId | null;

export type WorkspaceDestination = {
  readonly id: WorkspaceDestinationId;
  readonly path: '/' | '/orchestrate' | '/work' | '/workspace' | '/inbox';
  readonly testId: string;
  readonly mobileTestId: string;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly shortLabelEn: string;
  readonly shortLabelZh: string;
};

export const PRIMARY_DESTINATIONS: readonly WorkspaceDestination[] = [
  {
    id: 'chat',
    path: '/',
    testId: 'shell-nav-chat',
    mobileTestId: 'shell-mobile-nav-chat',
    labelEn: 'Chat',
    labelZh: '单聊',
    shortLabelEn: 'Chat',
    shortLabelZh: '单聊',
  },
  {
    id: 'orchestration',
    path: '/orchestrate',
    testId: 'shell-nav-orchestration',
    mobileTestId: 'shell-mobile-nav-orchestration',
    labelEn: 'Orchestration',
    labelZh: '协作编排',
    shortLabelEn: 'Orch',
    shortLabelZh: '协作',
  },
  {
    id: 'work',
    path: '/work',
    testId: 'shell-nav-work',
    mobileTestId: 'shell-mobile-nav-work',
    labelEn: 'Work',
    labelZh: '工作',
    shortLabelEn: 'Work',
    shortLabelZh: '工作',
  },
  {
    id: 'assistant',
    path: '/workspace',
    testId: 'shell-nav-assistant',
    mobileTestId: 'shell-mobile-nav-assistant',
    labelEn: 'Assistant',
    labelZh: '助手',
    shortLabelEn: 'Assist',
    shortLabelZh: '助手',
  },
  {
    id: 'inbox',
    path: '/inbox',
    testId: 'shell-nav-inbox',
    mobileTestId: 'shell-mobile-nav-inbox',
    labelEn: 'Action Inbox',
    labelZh: '待办',
    shortLabelEn: 'Inbox',
    shortLabelZh: '待办',
  },
] as const;

export function resolveActiveSection(routeUrl: string): WorkspaceActiveSection {
  const path = routeUrl.split(/[?#]/, 1)[0] || '/';
  if (path.startsWith('/admin')) return 'admin';
  if (path.startsWith('/orchestrate/stats') || path.startsWith('/orchestrate/usage')) {
    return 'usage';
  }
  if (path === '/orchestrate' || path.startsWith('/orchestrate/')) {
    return 'orchestration';
  }
  if (path === '/work' || path.startsWith('/work/')) {
    return 'work';
  }
  if (path === '/workspace' || path.startsWith('/workspace/')) {
    return 'assistant';
  }
  if (path === '/inbox' || path.startsWith('/inbox/')) {
    return 'inbox';
  }
  if (
    path.startsWith('/share/') ||
    path === '/help' ||
    path === '/help/' ||
    path === '/hlep' ||
    path === '/hlep/' ||
    path === '/updates' ||
    path === '/updates/' ||
    path === '/blog/orchestration-design' ||
    path === '/blog/orchestration-design/' ||
    path.startsWith('/conversation-snapshot')
  ) {
    return null;
  }
  return 'chat';
}

export function formatInboxBadgeCount(count: number | null | undefined): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return '';
  }
  const rounded = Math.trunc(count);
  return rounded > 99 ? '99+' : String(rounded);
}

type EditableTargetLike = {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
};

export function isEditableEventTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const node = target as EditableTargetLike;
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (node.isContentEditable === true) {
    return true;
  }
  if (typeof node.getAttribute === 'function') {
    const role = node.getAttribute('role');
    if (role === 'textbox' || role === 'combobox') return true;
  }
  if (typeof node.closest === 'function') {
    return Boolean(node.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
  }
  return false;
}

export type ShortcutKeyEventLike = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
};

export function shouldOpenCommandPalette(event: ShortcutKeyEventLike): boolean {
  if (event.defaultPrevented || event.altKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.key.toLowerCase() === 'k';
}

export function shouldOpenSettingsShortcut(event: ShortcutKeyEventLike): boolean {
  if (event.defaultPrevented || event.altKey || event.shiftKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.key === ',';
}

export function nextRovingIndex(current: number, key: string, total: number): number | null {
  if (total <= 0) return null;
  if (key === 'ArrowDown' || key === 'ArrowRight') {
    return (current + 1 + total) % total;
  }
  if (key === 'ArrowUp' || key === 'ArrowLeft') {
    return (current - 1 + total) % total;
  }
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}

export function destinationLabel(
  destination: WorkspaceDestination,
  language: 'en' | 'zh',
  variant: 'full' | 'short' = 'full',
): string {
  if (language === 'zh') {
    return variant === 'short' ? destination.shortLabelZh : destination.labelZh;
  }
  return variant === 'short' ? destination.shortLabelEn : destination.labelEn;
}
