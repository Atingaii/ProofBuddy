import type {
  Agent,
  BridgeCLICapability,
  CollaborationTemplateId,
  NativeContextCompaction,
  OrchestrationRun,
  OrchestrationTask,
  TaskAttemptRef,
  VerificationMode,
  WorkerPair,
} from './types';

export const COLLABORATION_TEMPLATE_THREE_RUNTIMES: CollaborationTemplateId = 'codex-claude-antigravity-v1';
export const ANTIGRAVITY_WORKER_SLOT = 'antigravity';
export const COLLABORATION_TEMPLATE_REQUIRED_RUNTIMES = ['codex', 'claude', 'antigravity'] as const;
export const COLLABORATION_TEMPLATE_REQUIRED_APPROVAL_MODE = 'review-required';

export type CollaborationTemplateRuntime = (typeof COLLABORATION_TEMPLATE_REQUIRED_RUNTIMES)[number];

export type CollaborationTemplateCapabilityReason =
  | 'ok'
  | 'offline'
  | 'durable_task_graph_missing'
  | 'unsupported_template'
  | 'runtime_unavailable'
  | 'browser_approval_missing'
  | 'approval_mode_mismatch';

export type CollaborationTemplateCapabilityState = {
  available: boolean;
  reason: CollaborationTemplateCapabilityReason;
  missingRuntimes: CollaborationTemplateRuntime[];
  template: string;
};

export type CollaborationTemplateRunDegradation = {
  degraded: boolean;
  reason: 'ok' | 'offline' | 'capability_unavailable';
  detailReason: CollaborationTemplateCapabilityReason;
  missingRuntimes: CollaborationTemplateRuntime[];
  template: string;
};

export type CollaborationTemplateParticipant = {
  slot: 'claude' | 'codex' | 'antigravity';
  runtime: CollaborationTemplateRuntime;
  role: 'candidate-a-integrator' | 'candidate-b' | 'independent-reviewer';
  configurableOnCreate: boolean;
  fixedNative: boolean;
};

export type OrchestrationUploadFilePayload = {
  name: string;
  mimeType: string;
  size: number;
  data: string;
};

export type TemplateCreateBodyInput = {
  template?: string | null;
  agentId: string;
  prompt: string;
  title: string;
  cwd?: string;
  maxTurns?: number;
  files?: OrchestrationUploadFilePayload[];
  nativeContextCompaction?: NativeContextCompaction;
  workerProfilePresetIds?: Record<string, string>;
  workerProfileEfforts?: Record<string, string>;
  workerProfileModels?: Record<string, string>;
};

export type TemplateFollowUpBodyInput = {
  activeRun: Pick<OrchestrationRun, 'id' | 'agentId' | 'template' | 'maxTurns'>;
  prompt: string;
  title: string;
  maxTurns?: number;
  files?: OrchestrationUploadFilePayload[];
  nativeContextCompaction?: NativeContextCompaction;
};

export type OrchestrationSubmitBodyInput = {
  activeRun?: Pick<OrchestrationRun, 'id' | 'agentId' | 'template' | 'maxTurns'> | null;
  template?: string | null;
  agentId: string;
  mode: 'collaboration' | 'debate';
  workerPair: WorkerPair;
  firstCli: 'claude' | 'codex';
  profile: 'default' | 'formal-proof';
  verificationMode: VerificationMode;
  nativeContextCompaction: NativeContextCompaction;
  prompt: string;
  title: string;
  cwd: string;
  dynamicExecution: boolean;
  maxTurns: number;
  files: OrchestrationUploadFilePayload[];
  workerProfilesTouched: boolean;
  workerProfilePresetIds?: Record<string, string>;
  workerProfileEfforts?: Record<string, string>;
  workerProfileModels?: Record<string, string>;
};

export type OrchestrationSubmitRequest = {
  endpoint: string;
  body: Record<string, unknown>;
};

export function normalizeCollaborationTemplate(template: unknown): string {
  if (typeof template !== 'string') return '';
  return template.trim();
}

export function isThreeRuntimeTemplate(template: unknown): template is CollaborationTemplateId {
  return normalizeCollaborationTemplate(template) === COLLABORATION_TEMPLATE_THREE_RUNTIMES;
}

function hasTemplateOrchestrationRuntimeCapability(
  capability: BridgeCLICapability | undefined | null,
): CollaborationTemplateCapabilityReason {
  if (capability?.available !== true) return 'runtime_unavailable';
  if (capability?.browserApproval !== true) return 'browser_approval_missing';
  if (capability?.approvalMode !== COLLABORATION_TEMPLATE_REQUIRED_APPROVAL_MODE) {
    return 'approval_mode_mismatch';
  }
  return 'ok';
}

/**
 * Mirrors internal/hub/pool.go:collaborationTemplateAvailable exactly.
 * Passive runtimeDiscovery.detected never grants execution capability.
 */
export function collaborationTemplateCapability(
  agent: Pick<Agent, 'online' | 'capabilities'> | null | undefined,
  template: string | null | undefined = COLLABORATION_TEMPLATE_THREE_RUNTIMES,
): CollaborationTemplateCapabilityState {
  const normalized = normalizeCollaborationTemplate(template);
  if (!isThreeRuntimeTemplate(normalized)) {
    return {
      available: false,
      reason: 'unsupported_template',
      missingRuntimes: [],
      template: normalized,
    };
  }
  if (!agent || agent.online !== true) {
    return {
      available: false,
      reason: 'offline',
      missingRuntimes: [...COLLABORATION_TEMPLATE_REQUIRED_RUNTIMES],
      template: normalized,
    };
  }
  const caps = agent.capabilities;
  if (!caps || caps.durableTaskGraph !== true) {
    return {
      available: false,
      reason: 'durable_task_graph_missing',
      missingRuntimes: [],
      template: normalized,
    };
  }
  if (!Array.isArray(caps.collaborationTemplates) || !caps.collaborationTemplates.includes(normalized)) {
    return {
      available: false,
      reason: 'unsupported_template',
      missingRuntimes: [],
      template: normalized,
    };
  }

  const missingRuntimes: CollaborationTemplateRuntime[] = [];
  let primaryReason: CollaborationTemplateCapabilityReason = 'ok';
  for (const runtime of COLLABORATION_TEMPLATE_REQUIRED_RUNTIMES) {
    const check = hasTemplateOrchestrationRuntimeCapability(caps.orchestration?.[runtime]);
    if (check !== 'ok') {
      missingRuntimes.push(runtime);
      if (primaryReason === 'ok') primaryReason = check;
    }
  }
  if (missingRuntimes.length > 0) {
    return {
      available: false,
      reason: primaryReason,
      missingRuntimes,
      template: normalized,
    };
  }
  return {
    available: true,
    reason: 'ok',
    missingRuntimes: [],
    template: normalized,
  };
}

export function collaborationTemplateRunDegradation(
  run: Pick<OrchestrationRun, 'template'> | null | undefined,
  agent: Pick<Agent, 'online' | 'capabilities'> | null | undefined,
): CollaborationTemplateRunDegradation {
  const template = normalizeCollaborationTemplate(run?.template);
  if (!isThreeRuntimeTemplate(template)) {
    return {
      degraded: false,
      reason: 'ok',
      detailReason: 'ok',
      missingRuntimes: [],
      template: '',
    };
  }
  const capability = collaborationTemplateCapability(agent, template);
  if (capability.available) {
    return {
      degraded: false,
      reason: 'ok',
      detailReason: 'ok',
      missingRuntimes: [],
      template,
    };
  }
  return {
    degraded: true,
    reason: capability.reason === 'offline' ? 'offline' : 'capability_unavailable',
    detailReason: capability.reason,
    missingRuntimes: capability.missingRuntimes,
    template,
  };
}

export function collaborationTemplateParticipants(
  template: string | null | undefined = COLLABORATION_TEMPLATE_THREE_RUNTIMES,
): CollaborationTemplateParticipant[] {
  if (!isThreeRuntimeTemplate(template)) return [];
  return [
    {
      slot: 'claude',
      runtime: 'claude',
      role: 'candidate-a-integrator',
      configurableOnCreate: true,
      fixedNative: false,
    },
    {
      slot: 'codex',
      runtime: 'codex',
      role: 'candidate-b',
      configurableOnCreate: true,
      fixedNative: false,
    },
    {
      slot: ANTIGRAVITY_WORKER_SLOT,
      runtime: 'antigravity',
      role: 'independent-reviewer',
      configurableOnCreate: false,
      fixedNative: true,
    },
  ];
}

function filterAllowedSlotRecord(
  values: Record<string, string> | undefined,
  allowedSlots: ReadonlyArray<string>,
): Record<string, string> {
  if (!values) return {};
  const allowed = new Set(allowedSlots);
  const filtered: Record<string, string> = {};
  for (const [rawSlot, rawValue] of Object.entries(values)) {
    const slot = rawSlot.trim();
    const value = typeof rawValue === 'string' ? rawValue.trim() : '';
    if (!slot || !value || !allowed.has(slot)) continue;
    filtered[slot] = value;
  }
  return filtered;
}

function positiveBoundedTurns(maxTurns?: number, fallback = 2): number {
  if (typeof maxTurns === 'number' && Number.isFinite(maxTurns) && maxTurns > 0) {
    return Math.min(12, Math.floor(maxTurns));
  }
  return fallback;
}

const TEMPLATE_CONFIGURABLE_SLOTS = ['claude', 'codex'] as const;

export function buildTemplateCreateBody(input: TemplateCreateBodyInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    template: COLLABORATION_TEMPLATE_THREE_RUNTIMES,
    mode: 'collaboration',
    profile: 'default',
    workerPair: 'claude-codex',
    firstCli: 'claude',
    executionMode: 'bounded',
    maxTurns: positiveBoundedTurns(input.maxTurns, 2),
    verificationMode: 'agent',
    nativeContextCompaction: input.nativeContextCompaction || 'off',
    nativeUserInputClientVersion: 3,
    prompt: input.prompt,
    title: input.title,
    cwd: (input.cwd || '').trim(),
    agentId: input.agentId,
    files: input.files || [],
  };

  // Initial Claude & Codex preset/official parameters are allowed on create;
  // Antigravity is always fixed native ACP and must never carry profile overrides.
  const presetIds = filterAllowedSlotRecord(input.workerProfilePresetIds, TEMPLATE_CONFIGURABLE_SLOTS);
  const efforts = filterAllowedSlotRecord(input.workerProfileEfforts, TEMPLATE_CONFIGURABLE_SLOTS);
  const models = filterAllowedSlotRecord(input.workerProfileModels, ['codex']);
  if (Object.keys(presetIds).length > 0) {
    body.workerProfilePresetIds = presetIds;
    body.workerProfileEfforts = efforts;
    if (Object.keys(models).length > 0) {
      body.workerProfileModels = models;
    }
  }
  return body;
}

/**
 * Mirrors internal/hub/automation_operations.go:validateTemplateFollowUp:
 * keeps the original runID, template, and fixed policy while omitting cwd and
 * workerProfilePresetIds / workerProfileEfforts / workerProfileModels.
 */
export function buildTemplateFollowUpBody(input: TemplateFollowUpBodyInput): Record<string, unknown> {
  const template = normalizeCollaborationTemplate(input.activeRun.template) || COLLABORATION_TEMPLATE_THREE_RUNTIMES;
  return {
    template,
    mode: 'collaboration',
    workerPair: 'claude-codex',
    firstCli: 'claude',
    profile: 'default',
    verificationMode: 'agent',
    executionMode: 'bounded',
    maxTurns: positiveBoundedTurns(input.maxTurns, positiveBoundedTurns(input.activeRun.maxTurns, 2)),
    prompt: input.prompt,
    title: input.title,
    agentId: input.activeRun.agentId,
    files: input.files || [],
    nativeContextCompaction: input.nativeContextCompaction || 'off',
    nativeUserInputClientVersion: 3,
  };
}

export function buildOrchestrationSubmitBody(input: OrchestrationSubmitBodyInput): OrchestrationSubmitRequest {
  const endpoint = input.activeRun
    ? `/api/orchestrations/${encodeURIComponent(input.activeRun.id)}/prompts`
    : '/api/orchestrations';

  if (input.activeRun) {
    if (isThreeRuntimeTemplate(input.activeRun.template)) {
      return {
        endpoint,
        body: buildTemplateFollowUpBody({
          activeRun: input.activeRun,
          prompt: input.prompt,
          title: input.title,
          maxTurns: input.maxTurns,
          files: input.files,
          nativeContextCompaction: input.nativeContextCompaction,
        }),
      };
    }
  } else if (isThreeRuntimeTemplate(input.template)) {
    return {
      endpoint,
      body: buildTemplateCreateBody({
        template: input.template,
        agentId: input.agentId,
        prompt: input.prompt,
        title: input.title,
        cwd: input.cwd,
        maxTurns: input.maxTurns,
        files: input.files,
        nativeContextCompaction: input.nativeContextCompaction,
        workerProfilePresetIds: input.workerProfilePresetIds,
        workerProfileEfforts: input.workerProfileEfforts,
        workerProfileModels: input.workerProfileModels,
      }),
    };
  }

  // Standard dual-runtime create or follow-up: omit template and preserve existing behavior 100%.
  const body: Record<string, unknown> = {
    mode: input.mode,
    workerPair: input.workerPair,
    firstCli: input.workerPair === 'codex-codex' ? 'codex' : input.workerPair === 'claude-claude' ? 'claude' : input.firstCli,
    profile: input.profile,
    verificationMode: input.verificationMode,
    nativeContextCompaction: input.nativeContextCompaction,
    nativeUserInputClientVersion: 3,
    prompt: input.prompt,
    title: input.title,
    cwd: input.cwd.trim(),
    ...(input.dynamicExecution ? { executionMode: 'dynamic' } : { maxTurns: input.maxTurns }),
    agentId: input.agentId,
    files: input.files,
  };

  if (!input.activeRun || input.workerProfilesTouched) {
    body.workerProfilePresetIds = input.workerProfilePresetIds || {};
    body.workerProfileEfforts = input.workerProfileEfforts || {};
    if (input.workerProfileModels && Object.keys(input.workerProfileModels).length > 0) {
      body.workerProfileModels = input.workerProfileModels;
    }
  }

  return { endpoint, body };
}

type TaskRuntimeSource = Partial<Pick<OrchestrationTask, 'name' | 'role' | 'workerSlot' | 'runtime'>>
  & Partial<Pick<TaskAttemptRef, 'name' | 'role' | 'workerSlot' | 'runtime'>>;

export function collaborationTaskSlot(
  task: TaskRuntimeSource | null | undefined,
  runTemplate?: string | null,
): string {
  const slot = typeof task?.workerSlot === 'string' ? task.workerSlot.trim() : '';
  if (slot) return slot;
  if (isThreeRuntimeTemplate(runTemplate) && (task?.name === 'review' || task?.role === 'reviewer')) {
    return ANTIGRAVITY_WORKER_SLOT;
  }
  return '';
}

/**
 * Resolves the safe public runtime for an orchestration task without ever
 * touching or exposing private nativeBinding receipts.
 */
export function collaborationTaskRuntime(
  task: TaskRuntimeSource | null | undefined,
  runTemplate?: string | null,
): string {
  const explicit = typeof task?.runtime === 'string' ? task.runtime.trim().toLowerCase() : '';
  if (explicit === 'antigravity' || explicit === 'codex' || explicit === 'claude') {
    return explicit;
  }
  const slot = collaborationTaskSlot(task, runTemplate).toLowerCase();
  if (slot === ANTIGRAVITY_WORKER_SLOT || slot === `verifier:${ANTIGRAVITY_WORKER_SLOT}`) {
    return 'antigravity';
  }
  if (slot === 'codex' || slot.startsWith('codex-') || slot.startsWith('verifier:codex')) {
    return 'codex';
  }
  if (slot === 'claude' || slot.startsWith('claude-') || slot.startsWith('verifier:claude')) {
    return 'claude';
  }
  if (isThreeRuntimeTemplate(runTemplate) && (task?.name === 'review' || task?.role === 'reviewer')) {
    return 'antigravity';
  }
  return explicit;
}

export function projectOrchestrationProgressTask(
  task: OrchestrationTask,
  runTemplate?: string | null,
): {
  id: string;
  name: string;
  role: string;
  workerSlot?: string;
  runtime?: string;
  status: string;
  position: number;
  dependencies: string[];
} {
  const workerSlot = collaborationTaskSlot(task, runTemplate);
  const runtime = collaborationTaskRuntime(task, runTemplate);
  return {
    id: task.id,
    name: task.name,
    role: task.role,
    ...(workerSlot ? { workerSlot } : {}),
    ...(runtime ? { runtime } : {}),
    status: task.status,
    position: task.position,
    dependencies: Array.isArray(task.dependencies) ? [...task.dependencies] : [],
  };
}
