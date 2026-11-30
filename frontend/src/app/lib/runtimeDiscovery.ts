import type { Agent, BridgeCapabilities, BridgeCLICapability } from './types';
import type { Language, UIText } from './i18n';

export const SUPPORTED_RUNTIME_DISCOVERY_VERSION = 1 as const;

export type KnownRuntimeProviderID =
  | 'antigravity'
  | 'claude'
  | 'codebuddy'
  | 'codex'
  | 'copilot'
  | 'cursor'
  | 'gemini'
  | 'grok'
  | 'opencode'
  | 'pi';

export type RuntimeDiscoveryState =
  | 'offline'
  | 'legacy'
  | 'unsupported-version'
  | 'malformed'
  | 'empty'
  | 'detected';

export type RuntimeExecutionSurface = 'chat' | 'orchestration';

export type RuntimeExecutionState = 'executable' | 'blocked-by-approval' | 'detected-only';

export type RuntimeApprovalMode = 'strict-workspace' | 'auto-execute' | 'review-required';

export type RuntimeProviderCatalogEntry = {
  id: KnownRuntimeProviderID;
  en: string;
  zh: string;
};

export const KNOWN_RUNTIME_PROVIDERS: Readonly<Record<KnownRuntimeProviderID, RuntimeProviderCatalogEntry>> = {
  antigravity: { id: 'antigravity', en: 'Antigravity', zh: 'Antigravity' },
  claude: { id: 'claude', en: 'Claude Code', zh: 'Claude Code' },
  codebuddy: { id: 'codebuddy', en: 'CodeBuddy', zh: 'CodeBuddy' },
  codex: { id: 'codex', en: 'Codex', zh: 'Codex' },
  copilot: { id: 'copilot', en: 'GitHub Copilot', zh: 'GitHub Copilot' },
  cursor: { id: 'cursor', en: 'Cursor', zh: 'Cursor' },
  gemini: { id: 'gemini', en: 'Gemini CLI', zh: 'Gemini CLI' },
  grok: { id: 'grok', en: 'Grok', zh: 'Grok' },
  opencode: { id: 'opencode', en: 'OpenCode', zh: 'OpenCode' },
  pi: { id: 'pi', en: 'Pi', zh: 'Pi' },
};

export type DiscoveredRuntimeProvider = {
  id: string;
  displayName: string;
  knownProvider: boolean;
  executionState: RuntimeExecutionState;
  executableSurfaces: RuntimeExecutionSurface[];
  chatReportedAvailable: boolean;
  orchestrationReportedAvailable: boolean;
  chatExecutable: boolean;
  orchestrationExecutable: boolean;
  chatApprovalBlocked: boolean;
  orchestrationApprovalBlocked: boolean;
  approvalBlocked: boolean;
};

export type RuntimeDiscoveryInspection =
  | {
      status: 'offline';
      version: null;
      approvalMode: null;
      providers: [];
    }
  | {
      status: 'legacy';
      version: null;
      approvalMode: RuntimeApprovalMode | null;
      providers: [];
    }
  | {
      status: 'unsupported-version';
      version: number;
      approvalMode: RuntimeApprovalMode;
      providers: [];
    }
  | {
      status: 'malformed';
      version: number | null;
      approvalMode: RuntimeApprovalMode;
      providers: [];
    }
  | {
      status: 'empty';
      version: typeof SUPPORTED_RUNTIME_DISCOVERY_VERSION;
      approvalMode: RuntimeApprovalMode;
      providers: [];
    }
  | {
      status: 'detected';
      version: typeof SUPPORTED_RUNTIME_DISCOVERY_VERSION;
      approvalMode: RuntimeApprovalMode;
      providers: DiscoveredRuntimeProvider[];
    };

const MAX_SUMMARY_PREVIEW_PROVIDERS = 3;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isKnownRuntimeProvider(id: string): id is KnownRuntimeProviderID {
  const normalized = id.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(KNOWN_RUNTIME_PROVIDERS, normalized);
}

export function runtimeProviderDisplayName(id: string, language: Language = 'en'): string {
  const trimmed = id.trim();
  const normalized = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KNOWN_RUNTIME_PROVIDERS, normalized)) {
    const entry = KNOWN_RUNTIME_PROVIDERS[normalized as KnownRuntimeProviderID];
    return language === 'zh' ? entry.zh : entry.en;
  }
  return trimmed;
}

export function resolveRuntimeApprovalMode(capabilities: BridgeCapabilities): RuntimeApprovalMode {
  if (capabilities.metadata?.approvalMode === 'strict-workspace') {
    return 'strict-workspace';
  }
  if (
    (capabilities.approvalPolicy === 'never' && capabilities.sandbox === 'danger-full-access') ||
    capabilities.metadata?.approvalMode === 'auto-execute'
  ) {
    return 'auto-execute';
  }
  return 'review-required';
}

function readCapability(
  map: Record<string, BridgeCLICapability | undefined> | undefined,
  id: string,
): BridgeCLICapability | undefined {
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    return undefined;
  }
  if (!Object.prototype.hasOwnProperty.call(map, id)) {
    return undefined;
  }
  const entry = map[id];
  return entry && typeof entry === 'object' ? entry : undefined;
}

export function inspectRuntimeDiscovery(
  agent: Agent | null | undefined,
  language: Language = 'en',
): RuntimeDiscoveryInspection {
  if (!agent || !agent.online) {
    return {
      status: 'offline',
      version: null,
      approvalMode: null,
      providers: [],
    };
  }

  const caps = agent.capabilities;
  if (!caps || typeof caps !== 'object') {
    return {
      status: 'legacy',
      version: null,
      approvalMode: null,
      providers: [],
    };
  }

  const approvalMode = resolveRuntimeApprovalMode(caps);
  const raw: unknown = caps.runtimeDiscovery;
  if (raw === undefined || raw === null) {
    return {
      status: 'legacy',
      version: null,
      approvalMode,
      providers: [],
    };
  }

  if (!isPlainRecord(raw)) {
    return {
      status: 'malformed',
      version: null,
      approvalMode,
      providers: [],
    };
  }

  const rawVersion = raw.version;
  if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion)) {
    return {
      status: 'malformed',
      version: null,
      approvalMode,
      providers: [],
    };
  }

  if (rawVersion !== SUPPORTED_RUNTIME_DISCOVERY_VERSION) {
    return {
      status: 'unsupported-version',
      version: rawVersion,
      approvalMode,
      providers: [],
    };
  }

  const rawDetected = raw.detected;
  if (!Array.isArray(rawDetected)) {
    return {
      status: 'malformed',
      version: rawVersion,
      approvalMode,
      providers: [],
    };
  }

  const seen = new Set<string>();
  const providers: DiscoveredRuntimeProvider[] = [];
  const autoApproval = approvalMode === 'auto-execute' || approvalMode === 'strict-workspace';

  for (let index = 0; index < rawDetected.length; index += 1) {
    const entry = rawDetected[index];
    if (typeof entry !== 'string') {
      return {
        status: 'malformed',
        version: rawVersion,
        approvalMode,
        providers: [],
      };
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return {
        status: 'malformed',
        version: rawVersion,
        approvalMode,
        providers: [],
      };
    }

    const id = trimmed.toLowerCase();
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    const knownProvider = isKnownRuntimeProvider(id);
    const chatCap = readCapability(caps.chat, id);
    const orchestrationCap = readCapability(caps.orchestration, id);

    const chatReportedAvailable = Boolean(chatCap?.available);
    const orchestrationReportedAvailable = Boolean(orchestrationCap?.available);
    const chatExecutable = Boolean(chatCap?.available && (autoApproval || chatCap.browserApproval));
    const orchestrationExecutable = Boolean(
      orchestrationCap?.available && (autoApproval || orchestrationCap.browserApproval),
    );
    const chatApprovalBlocked = chatReportedAvailable && !chatExecutable;
    const orchestrationApprovalBlocked = orchestrationReportedAvailable && !orchestrationExecutable;

    const executableSurfaces: RuntimeExecutionSurface[] = [];
    if (chatExecutable) executableSurfaces.push('chat');
    if (orchestrationExecutable) executableSurfaces.push('orchestration');

    const approvalBlocked =
      !chatExecutable &&
      !orchestrationExecutable &&
      (chatReportedAvailable || orchestrationReportedAvailable);

    const executionState: RuntimeExecutionState =
      executableSurfaces.length > 0
        ? 'executable'
        : approvalBlocked
          ? 'blocked-by-approval'
          : 'detected-only';

    providers.push({
      id,
      displayName: knownProvider ? runtimeProviderDisplayName(id, language) : trimmed,
      knownProvider,
      executionState,
      executableSurfaces,
      chatReportedAvailable,
      orchestrationReportedAvailable,
      chatExecutable,
      orchestrationExecutable,
      chatApprovalBlocked,
      orchestrationApprovalBlocked,
      approvalBlocked,
    });
  }

  if (providers.length === 0) {
    return {
      status: 'empty',
      version: SUPPORTED_RUNTIME_DISCOVERY_VERSION,
      approvalMode,
      providers: [],
    };
  }

  return {
    status: 'detected',
    version: SUPPORTED_RUNTIME_DISCOVERY_VERSION,
    approvalMode,
    providers,
  };
}

export function formatRuntimeDiscoveryUnsupportedVersion(version: number, t: UIText): string {
  return t.runtimeDiscoveryUnsupportedVersion.replace('{version}', () => `v${version}`);
}

export function formatRuntimeDiscoveryDetectedCount(count: number, t: UIText): string {
  return t.runtimeDiscoveryDetectedCount.replace('{count}', () => String(count));
}

export function formatRuntimeExecutableSurfaces(
  surfaces: readonly RuntimeExecutionSurface[],
  t: UIText,
): string {
  return surfaces
    .map((surface) =>
      surface === 'chat' ? t.runtimeExecutionChat : t.runtimeExecutionOrchestration,
    )
    .join(' · ');
}

export function formatRuntimeDiscoverySummary(
  inspection: RuntimeDiscoveryInspection,
  t: UIText,
): string {
  const label = t.runtimeDiscoveryTitle;
  let detail: string;
  switch (inspection.status) {
    case 'offline':
      detail = t.runtimeDiscoveryOfflineSummary;
      break;
    case 'legacy':
      detail = t.runtimeDiscoveryLegacySummary;
      break;
    case 'unsupported-version':
      detail = t.runtimeDiscoveryUnsupportedVersionSummary.replace(
        '{version}',
        () => `v${inspection.version}`,
      );
      break;
    case 'malformed':
      detail = t.runtimeDiscoveryMalformedSummary;
      break;
    case 'empty':
      detail = t.runtimeDiscoveryEmptySummary;
      break;
    case 'detected': {
      const preview = inspection.providers
        .slice(0, MAX_SUMMARY_PREVIEW_PROVIDERS)
        .map((provider) => provider.displayName);
      const remaining = inspection.providers.length - preview.length;
      const names =
        remaining > 0
          ? `${preview.join(t.runtimeDiscoveryListSeparator)} +${remaining}`
          : preview.join(t.runtimeDiscoveryListSeparator);
      detail = t.runtimeDiscoveryDetectedPreview
        .replace('{count}', () => String(inspection.providers.length))
        .replace('{names}', () => names);
      break;
    }
  }
  return t.runtimeDiscoverySummaryTemplate
    .replace('{label}', () => label)
    .replace('{detail}', () => detail);
}
