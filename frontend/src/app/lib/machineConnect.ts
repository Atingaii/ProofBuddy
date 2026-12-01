import type {
  Agent,
  BridgeConnectionMode,
  BridgePermissionProfile,
  Language,
  PermissionProfileId,
  UserAccount,
} from './types';

export const MACHINE_CONNECTION_MODE = 'machine' as const;
export const STRICT_WORKSPACE_FEATURE = 'strict-workspace' as const;
export const EXPIRING_SOON_THRESHOLD_SEC = 600;

export type AgentConnectionModeKind = 'machine' | 'legacy-directory' | 'unknown';

export type AgentConnectionModeClassification = {
  kind: AgentConnectionModeKind;
  rawMode: string;
};

export type CreateMachineTokenPayload = {
  label: string;
  name: string;
  permissionProfile: PermissionProfileId;
  connectionMode: BridgeConnectionMode;
};

export type ParsedBridgeTokenKind =
  | 'machine'
  | 'legacy-fallback'
  | 'legacy-directory'
  | 'unknown-mode'
  | 'malformed';

export type ParsedBridgeTokenMalformedReason = 'invalid-payload' | 'missing-commands';

export type ParseBridgeTokenOptions = {
  requestedMode?: 'machine' | 'legacy';
  requestedProfile?: PermissionProfileId;
};

export type ParsedBridgeTokenCommandSet = {
  kind: ParsedBridgeTokenKind;
  malformedReason: ParsedBridgeTokenMalformedReason | null;
  commands: string[];
  installCommand: string;
  connectCommand: string;
  singleFallbackCommand: string;
  setupCommand: string;
  rawConnectionMode: string;
  hasMachineScopeFlag: boolean;
  effectivePermissionProfile: PermissionProfileId | null;
  rawPermissionProfile: string;
  permissionProfileChangedByHub: boolean;
  expiresAt: number | null;
  agentId: string;
  machineId: string;
  token: string;
  label: string;
  hubUrl: string;
  permissionProfiles: BridgePermissionProfile[];
};

export type TokenExpirationStatus = 'active' | 'expiring-soon' | 'expired' | 'unknown';

export type TokenExpirationInspection = {
  status: TokenExpirationStatus;
  remainingSeconds: number | null;
};

export type AgentBaselineEntry = {
  id: string;
  machineId: string;
  name: string;
  online: boolean;
  connectedAt: number;
  connectionModeKind: AgentConnectionModeKind;
};

export type ConnectConfirmationStatus = 'confirmed' | 'expired' | 'waiting';

export type ConnectConfirmationMatchReason = 'new-agent' | 'came-online' | 'reconnected';

export type ConnectConfirmationResult = {
  status: ConnectConfirmationStatus;
  matchedAgent: Agent | null;
  matchReason: ConnectConfirmationMatchReason | null;
  existingOnlineMachineAgents: Agent[];
  expiration: TokenExpirationInspection;
};

export type RepairBaseline = {
  agentId: string;
  machineId: string;
  name: string;
  online: boolean;
  connectedAt: number;
  connectionModeKind: AgentConnectionModeKind;
};

export type RepairConfirmationStatus = 'confirmed' | 'expired' | 'waiting' | 'missing';

export type RepairConfirmationMatchReason = 'came-online' | 'reconnected';

export type RepairConfirmationResult = {
  status: RepairConfirmationStatus;
  targetAgent: Agent | null;
  matchReason: RepairConfirmationMatchReason | null;
  targetMismatch: boolean;
  stillRunningUnchanged: boolean;
  expiration: TokenExpirationInspection;
};

const KNOWN_PERMISSION_PROFILES: ReadonlySet<string> = new Set<PermissionProfileId>([
  'review-required',
  'strict-workspace',
  'auto-execute',
]);

const MACHINE_SCOPE_FLAG_PATTERN = /(?:^|\s)--machine-scope(?:\s|=|$)/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isPermissionProfileId(value: string): value is PermissionProfileId {
  return KNOWN_PERMISSION_PROFILES.has(value);
}

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parsePositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function normalizeConnectedAt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function stripSingleQuotedSegments(command: string): string {
  let out = '';
  let inSingle = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
        out += ' ';
      }
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      out += ' ';
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function hasMachineScopeArgument(connectCommand: string): boolean {
  if (!connectCommand) {
    return false;
  }
  return MACHINE_SCOPE_FLAG_PATTERN.test(stripSingleQuotedSegments(connectCommand));
}

function parsePermissionProfiles(raw: unknown): BridgePermissionProfile[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<PermissionProfileId>();
  const profiles: BridgePermissionProfile[] = [];
  for (const entry of raw) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    const id = trimString(entry.id);
    if (!isPermissionProfileId(id) || seen.has(id)) {
      continue;
    }
    const setupCommand = trimString(entry.setupCommand);
    const connectCommand = trimString(entry.connectCommand);
    if (!setupCommand && !connectCommand) {
      continue;
    }
    seen.add(id);
    profiles.push({
      id,
      setupCommand,
      connectCommand,
    });
  }
  return profiles;
}

function makeMalformedResult(
  malformedReason: ParsedBridgeTokenMalformedReason,
  partial?: Partial<ParsedBridgeTokenCommandSet>,
): ParsedBridgeTokenCommandSet {
  return {
    kind: 'malformed',
    malformedReason,
    commands: [],
    installCommand: '',
    connectCommand: '',
    singleFallbackCommand: '',
    setupCommand: '',
    rawConnectionMode: '',
    hasMachineScopeFlag: false,
    effectivePermissionProfile: null,
    rawPermissionProfile: '',
    permissionProfileChangedByHub: false,
    expiresAt: null,
    agentId: '',
    machineId: '',
    token: '',
    label: '',
    hubUrl: '',
    permissionProfiles: [],
    ...partial,
  };
}

export function classifyAgentConnectionMode(
  agent: Pick<Agent, 'connectionMode'> | null | undefined,
): AgentConnectionModeClassification {
  const rawMode = trimString(agent?.connectionMode);
  if (!rawMode) {
    return { kind: 'legacy-directory', rawMode: '' };
  }
  if (rawMode === MACHINE_CONNECTION_MODE) {
    return { kind: 'machine', rawMode: MACHINE_CONNECTION_MODE };
  }
  return { kind: 'unknown', rawMode };
}

export function hasStrictWorkspaceFeature(
  user: Pick<UserAccount, 'features'> | null | undefined,
): boolean {
  return Array.isArray(user?.features) && user.features.includes(STRICT_WORKSPACE_FEATURE);
}

export function getConnectPermissionProfileIds(
  user: Pick<UserAccount, 'features'> | null | undefined,
): PermissionProfileId[] {
  return hasStrictWorkspaceFeature(user)
    ? ['review-required', 'strict-workspace', 'auto-execute']
    : ['review-required', 'auto-execute'];
}

export function buildCreateMachineTokenPayload(params: {
  name: string;
  permissionProfile: PermissionProfileId;
  allowStrictWorkspace: boolean;
}): CreateMachineTokenPayload {
  const trimmedName = trimString(params.name);
  let permissionProfile: PermissionProfileId = 'review-required';
  if (params.permissionProfile === 'auto-execute') {
    permissionProfile = 'auto-execute';
  } else if (params.permissionProfile === 'strict-workspace' && params.allowStrictWorkspace) {
    permissionProfile = 'strict-workspace';
  }
  return {
    label: trimmedName || MACHINE_CONNECTION_MODE,
    name: trimmedName,
    permissionProfile,
    connectionMode: MACHINE_CONNECTION_MODE,
  };
}

export function parseBridgeTokenResponse(
  raw: unknown,
  options?: ParseBridgeTokenOptions,
): ParsedBridgeTokenCommandSet {
  if (!isPlainRecord(raw)) {
    return makeMalformedResult('invalid-payload');
  }

  if (
    raw.connectionMode !== undefined &&
    raw.connectionMode !== null &&
    typeof raw.connectionMode !== 'string'
  ) {
    return makeMalformedResult('invalid-payload');
  }

  const rawConnectionMode = trimString(raw.connectionMode);
  const rawPermissionProfile = trimString(raw.permissionProfile);
  const effectivePermissionProfile = isPermissionProfileId(rawPermissionProfile)
    ? rawPermissionProfile
    : null;
  const permissionProfileChangedByHub = Boolean(
    options?.requestedProfile &&
      rawPermissionProfile &&
      rawPermissionProfile !== options.requestedProfile,
  );
  const expiresAt = parsePositiveInt(raw.expiresAt);
  const agentId = trimString(raw.agentId);
  const machineId = trimString(raw.machineId);
  const token = trimString(raw.token);
  const label = trimString(raw.label);
  const hubUrl = trimString(raw.hubUrl);
  const setupCommand = trimString(raw.setupCommand);
  const permissionProfiles = parsePermissionProfiles(raw.permissionProfiles);

  let installCommand = '';
  let connectCommand = '';
  let singleFallbackCommand = '';
  let commands: string[] = [];

  if (Array.isArray(raw.commands) && raw.commands.length === 2) {
    const first = trimString(raw.commands[0]);
    const second = trimString(raw.commands[1]);
    if (first && second) {
      installCommand = first;
      connectCommand = second;
      commands = [first, second];
    }
  }

  if (commands.length === 0) {
    const rawInstall = trimString(raw.installCommand);
    const rawConnect = trimString(raw.connectCommand);
    if (rawInstall && rawConnect) {
      installCommand = rawInstall;
      connectCommand = rawConnect;
      commands = [rawInstall, rawConnect];
    }
  }

  if (commands.length === 0 && setupCommand) {
    singleFallbackCommand = setupCommand;
    commands = [setupCommand];
  }

  if (commands.length === 0) {
    return makeMalformedResult('missing-commands', {
      rawConnectionMode,
      effectivePermissionProfile,
      rawPermissionProfile,
      permissionProfileChangedByHub,
      expiresAt,
      agentId,
      machineId,
      token,
      label,
      hubUrl,
      permissionProfiles,
    });
  }

  let kind: ParsedBridgeTokenKind;
  if (rawConnectionMode === MACHINE_CONNECTION_MODE) {
    kind = 'machine';
  } else if (!rawConnectionMode) {
    kind = options?.requestedMode === MACHINE_CONNECTION_MODE ? 'legacy-fallback' : 'legacy-directory';
  } else {
    kind = 'unknown-mode';
  }

  return {
    kind,
    malformedReason: null,
    commands,
    installCommand,
    connectCommand,
    singleFallbackCommand,
    setupCommand,
    rawConnectionMode,
    hasMachineScopeFlag: hasMachineScopeArgument(connectCommand),
    effectivePermissionProfile,
    rawPermissionProfile,
    permissionProfileChangedByHub,
    expiresAt,
    agentId,
    machineId,
    token,
    label,
    hubUrl,
    permissionProfiles,
  };
}

export function inspectTokenExpiration(
  expiresAt: number | null | undefined,
  nowSec: number,
): TokenExpirationInspection {
  if (
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= 0 ||
    typeof nowSec !== 'number' ||
    !Number.isFinite(nowSec)
  ) {
    return { status: 'unknown', remainingSeconds: null };
  }
  const diff = expiresAt - nowSec;
  if (diff <= 0) {
    return { status: 'expired', remainingSeconds: 0 };
  }
  const remainingSeconds = Math.ceil(diff);
  if (remainingSeconds <= EXPIRING_SOON_THRESHOLD_SEC) {
    return { status: 'expiring-soon', remainingSeconds };
  }
  return { status: 'active', remainingSeconds };
}

export function formatRemainingTime(remainingSeconds: number, language: Language): string {
  const secs =
    typeof remainingSeconds === 'number' && Number.isFinite(remainingSeconds)
      ? Math.max(0, Math.floor(remainingSeconds))
      : 0;
  if (secs < 60) {
    return language === 'zh' ? `${secs} 秒` : `${secs}s`;
  }
  if (secs < 3600) {
    const mins = Math.floor(secs / 60);
    const remSecs = secs % 60;
    if (remSecs === 0) {
      return language === 'zh' ? `${mins} 分钟` : `${mins}m`;
    }
    return language === 'zh' ? `${mins} 分 ${remSecs} 秒` : `${mins}m ${remSecs}s`;
  }
  const hours = Math.floor(secs / 3600);
  const remMins = Math.floor((secs % 3600) / 60);
  if (remMins === 0) {
    return language === 'zh' ? `${hours} 小时` : `${hours}h`;
  }
  return language === 'zh' ? `${hours} 小时 ${remMins} 分钟` : `${hours}h ${remMins}m`;
}

export function captureAgentsBaseline(agents: readonly Agent[]): Record<string, AgentBaselineEntry> {
  const baseline: Record<string, AgentBaselineEntry> = Object.create(null);
  for (const agent of agents) {
    if (!agent || typeof agent.id !== 'string' || !agent.id) {
      continue;
    }
    baseline[agent.id] = {
      id: agent.id,
      machineId: typeof agent.machineId === 'string' ? agent.machineId : '',
      name: typeof agent.name === 'string' ? agent.name : '',
      online: Boolean(agent.online),
      connectedAt: normalizeConnectedAt(agent.connectedAt),
      connectionModeKind: classifyAgentConnectionMode(agent).kind,
    };
  }
  return baseline;
}

function matchesTokenModeForConnect(
  agent: Agent,
  parsedToken: ParsedBridgeTokenCommandSet,
): boolean {
  const mode = classifyAgentConnectionMode(agent);
  switch (parsedToken.kind) {
    case 'machine':
      return mode.kind === 'machine';
    case 'legacy-fallback':
    case 'legacy-directory':
      return mode.kind === 'legacy-directory';
    case 'unknown-mode':
      return mode.kind === 'unknown' && mode.rawMode === parsedToken.rawConnectionMode;
    case 'malformed':
      return false;
  }
}

function matchPriority(reason: ConnectConfirmationMatchReason): number {
  switch (reason) {
    case 'new-agent':
      return 3;
    case 'came-online':
      return 2;
    case 'reconnected':
      return 1;
  }
}

export function evaluateConnectConfirmation(params: {
  baseline: Record<string, AgentBaselineEntry>;
  agents: readonly Agent[];
  parsedToken: ParsedBridgeTokenCommandSet;
  nowSec: number;
}): ConnectConfirmationResult {
  const { baseline, agents, parsedToken, nowSec } = params;
  const expiration = inspectTokenExpiration(parsedToken.expiresAt, nowSec);
  const existingOnlineMachineAgents = agents.filter(
    (agent) => Boolean(agent?.online) && classifyAgentConnectionMode(agent).kind === 'machine',
  );

  let bestAgent: Agent | null = null;
  let bestReason: ConnectConfirmationMatchReason | null = null;
  let bestPriority = 0;
  let bestConnectedAt = -1;

  if (parsedToken.kind !== 'malformed') {
    for (const agent of agents) {
      if (!agent || !agent.id || !agent.online) {
        continue;
      }
      if (!matchesTokenModeForConnect(agent, parsedToken)) {
        continue;
      }
      const hasBaseline = Object.prototype.hasOwnProperty.call(baseline, agent.id);
      const prev = hasBaseline ? baseline[agent.id] : undefined;
      const currentConnectedAt = normalizeConnectedAt(agent.connectedAt);

      let reason: ConnectConfirmationMatchReason | null = null;
      if (!prev) {
        reason = 'new-agent';
      } else if (!prev.online) {
        reason = 'came-online';
      } else if (currentConnectedAt > prev.connectedAt) {
        reason = 'reconnected';
      }

      if (!reason) {
        continue;
      }

      const priority = matchPriority(reason);
      if (priority > bestPriority || (priority === bestPriority && currentConnectedAt > bestConnectedAt)) {
        bestAgent = agent;
        bestReason = reason;
        bestPriority = priority;
        bestConnectedAt = currentConnectedAt;
      }
    }
  }

  if (bestAgent && bestReason) {
    return {
      status: 'confirmed',
      matchedAgent: bestAgent,
      matchReason: bestReason,
      existingOnlineMachineAgents,
      expiration,
    };
  }

  if (expiration.status === 'expired') {
    return {
      status: 'expired',
      matchedAgent: null,
      matchReason: null,
      existingOnlineMachineAgents,
      expiration,
    };
  }

  return {
    status: 'waiting',
    matchedAgent: null,
    matchReason: null,
    existingOnlineMachineAgents,
    expiration,
  };
}

export function captureRepairBaseline(agent: Agent): RepairBaseline {
  return {
    agentId: agent.id,
    machineId: typeof agent.machineId === 'string' ? agent.machineId : '',
    name: typeof agent.name === 'string' ? agent.name : '',
    online: Boolean(agent.online),
    connectedAt: normalizeConnectedAt(agent.connectedAt),
    connectionModeKind: classifyAgentConnectionMode(agent).kind,
  };
}

export function evaluateRepairConfirmation(params: {
  baseline: RepairBaseline;
  agents: readonly Agent[];
  parsedRepair: ParsedBridgeTokenCommandSet;
  nowSec: number;
}): RepairConfirmationResult {
  const { baseline, agents, parsedRepair, nowSec } = params;
  const expiration = inspectTokenExpiration(parsedRepair.expiresAt, nowSec);
  const agentIdMismatch = Boolean(parsedRepair.agentId && parsedRepair.agentId !== baseline.agentId);
  const machineIdMismatch = Boolean(
    parsedRepair.machineId && parsedRepair.machineId !== baseline.machineId,
  );
  const targetMismatch = agentIdMismatch || machineIdMismatch;

  const target = agents.find((agent) => agent && agent.id === baseline.agentId) ?? null;
  if (!target) {
    return {
      status: 'missing',
      targetAgent: null,
      matchReason: null,
      targetMismatch,
      stillRunningUnchanged: false,
      expiration,
    };
  }

  const currentConnectedAt = normalizeConnectedAt(target.connectedAt);
  const stillRunningUnchanged = Boolean(
    target.online && baseline.online && currentConnectedAt <= baseline.connectedAt,
  );

  if (!targetMismatch && parsedRepair.kind !== 'malformed' && target.online) {
    if (!baseline.online) {
      return {
        status: 'confirmed',
        targetAgent: target,
        matchReason: 'came-online',
        targetMismatch: false,
        stillRunningUnchanged: false,
        expiration,
      };
    }
    if (currentConnectedAt > baseline.connectedAt) {
      return {
        status: 'confirmed',
        targetAgent: target,
        matchReason: 'reconnected',
        targetMismatch: false,
        stillRunningUnchanged: false,
        expiration,
      };
    }
  }

  if (expiration.status === 'expired') {
    return {
      status: 'expired',
      targetAgent: target,
      matchReason: null,
      targetMismatch,
      stillRunningUnchanged,
      expiration,
    };
  }

  return {
    status: 'waiting',
    targetAgent: target,
    matchReason: null,
    targetMismatch,
    stillRunningUnchanged,
    expiration,
  };
}
