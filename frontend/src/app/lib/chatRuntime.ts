import type { Agent, BridgeCLICapability, ChatRuntime, Session } from './types';

export const CHAT_RUNTIME_ANTIGRAVITY: ChatRuntime = 'antigravity';
export const CHAT_RUNTIME_UNAVAILABLE_CODE = 'CHAT_RUNTIME_UNAVAILABLE';
export const CHAT_RUNTIME_REQUIRED_APPROVAL_MODE = 'review-required';

export type CreateSessionBodyInput = {
  agentId?: string;
  title?: string;
  runtime?: string | null;
};

export type CreateSessionBody = {
  agentId?: string;
  title?: string;
  runtime?: ChatRuntime;
};

export type SessionRuntimeAvailability = {
  unavailable: boolean;
  reason: 'offline' | 'runtime_disabled' | 'ok';
  runtime: string;
};

export function normalizeSessionRuntime(runtime: unknown): string {
  if (typeof runtime !== 'string') return '';
  const trimmed = runtime.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase() === CHAT_RUNTIME_ANTIGRAVITY) {
    return CHAT_RUNTIME_ANTIGRAVITY;
  }
  return trimmed;
}

export function hasChatRuntimeCapability(
  capability: BridgeCLICapability | undefined | null,
): boolean {
  return (
    capability?.available === true &&
    capability?.browserApproval === true &&
    capability?.approvalMode === CHAT_RUNTIME_REQUIRED_APPROVAL_MODE
  );
}

export function isChatRuntimeAvailableOnAgent(
  agent: Pick<Agent, 'online' | 'capabilities'> | null | undefined,
  runtime: string | null | undefined,
): boolean {
  const normalized = normalizeSessionRuntime(runtime);
  if (!normalized) return agent?.online === true;
  if (agent?.online !== true) return false;
  // Strictly check execution capabilities declared in capabilities.chat[runtime].
  // Never consult runtimeDiscovery.detected.
  return hasChatRuntimeCapability(agent.capabilities?.chat?.[normalized]);
}

export function isAntigravityChatAvailable(
  agent: Pick<Agent, 'online' | 'capabilities'> | null | undefined,
): boolean {
  return isChatRuntimeAvailableOnAgent(agent, CHAT_RUNTIME_ANTIGRAVITY);
}

export function buildCreateSessionBody(input: CreateSessionBodyInput): CreateSessionBody {
  const body: CreateSessionBody = {};
  if (input.agentId !== undefined && input.agentId !== '') {
    body.agentId = input.agentId;
  }
  if (input.title !== undefined) {
    body.title = input.title;
  }
  if (normalizeSessionRuntime(input.runtime) === CHAT_RUNTIME_ANTIGRAVITY) {
    body.runtime = CHAT_RUNTIME_ANTIGRAVITY;
  }
  return body;
}

export function isChatRuntimeUnavailableError(errOrCode: unknown): boolean {
  if (typeof errOrCode === 'string') {
    return errOrCode.trim() === CHAT_RUNTIME_UNAVAILABLE_CODE;
  }
  if (!errOrCode || typeof errOrCode !== 'object') {
    return false;
  }
  const record = errOrCode as { code?: unknown; payload?: { code?: unknown } };
  if (typeof record.code === 'string' && record.code.trim() === CHAT_RUNTIME_UNAVAILABLE_CODE) {
    return true;
  }
  if (
    record.payload &&
    typeof record.payload === 'object' &&
    typeof record.payload.code === 'string' &&
    record.payload.code.trim() === CHAT_RUNTIME_UNAVAILABLE_CODE
  ) {
    return true;
  }
  return false;
}

export function isSessionRuntimeUnavailableOnAgent(
  session: Pick<Session, 'runtime'> | null | undefined,
  agent: Pick<Agent, 'online' | 'capabilities'> | null | undefined,
): SessionRuntimeAvailability {
  const runtime = normalizeSessionRuntime(session?.runtime);
  if (!runtime) {
    return { unavailable: false, reason: 'ok', runtime: '' };
  }
  if (!agent || agent.online !== true) {
    return { unavailable: true, reason: 'offline', runtime };
  }
  if (!hasChatRuntimeCapability(agent.capabilities?.chat?.[runtime])) {
    return { unavailable: true, reason: 'runtime_disabled', runtime };
  }
  return { unavailable: false, reason: 'ok', runtime };
}
