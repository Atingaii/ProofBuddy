import type { Session } from './types';

export type DeepLinkStatus =
  | { kind: 'idle' }
  | { kind: 'resolving'; sid: string }
  | { kind: 'resolved'; sid: string; session: Session }
  | { kind: 'not_found'; sid: string; message: string }
  | { kind: 'error'; sid: string; message: string };

export type SessionDetailLookupResult =
  | { kind: 'found'; session: Session }
  | { kind: 'not_found'; message: string }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string };

function errorStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' && Number.isFinite(status) ? status : null;
}

function normalizedErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code.trim().toUpperCase() : '';
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (err && typeof err === 'object') {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) {
      return message.trim();
    }
  }
  return '';
}

export function isSessionDetailEndpointUnsupportedError(err: unknown): boolean {
  const status = errorStatus(err);
  if (status === 405 || status === 501) return true;
  if (status === 404) {
    return normalizedErrorCode(err) !== 'NOT_FOUND';
  }
  return false;
}

export function isSessionDetailNotFoundError(err: unknown): boolean {
  return errorStatus(err) === 404 && normalizedErrorCode(err) === 'NOT_FOUND';
}

export function parseSessionDetailResponse(raw: unknown, expectedSid: string): Session | null {
  if (!expectedSid || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const candidate = (raw as { session?: unknown }).session;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  if (record.id !== expectedSid || typeof record.agentId !== 'string') {
    return null;
  }
  return candidate as Session;
}

export function upsertSessionInList(sessions: Session[], target: Session): Session[] {
  const index = sessions.findIndex((session) => session.id === target.id);
  if (index === -1) {
    return [...sessions, target];
  }
  const existing = sessions[index];
  const merged: Session = {
    ...existing,
    ...target,
    ...(target.nativeResumeId
      ? { nativeResumeId: target.nativeResumeId }
      : existing.nativeResumeId
        ? { nativeResumeId: existing.nativeResumeId }
        : {}),
  };
  return sessions.map((session, i) => (i === index ? merged : session));
}

export function stripSidFromSearch(search: string): string {
  const params = new URLSearchParams(search || '');
  params.delete('sid');
  const next = params.toString();
  return next ? `/?${next}` : '/';
}

export function classifySessionDetailError(
  err: unknown,
  fallbackErrorMessage: string,
  notFoundMessage: string,
): Exclude<SessionDetailLookupResult, { kind: 'found' }> {
  if (isSessionDetailEndpointUnsupportedError(err)) {
    return { kind: 'unsupported' };
  }
  if (isSessionDetailNotFoundError(err)) {
    return {
      kind: 'not_found',
      message: notFoundMessage || extractErrorMessage(err) || fallbackErrorMessage,
    };
  }
  return {
    kind: 'error',
    message: extractErrorMessage(err) || fallbackErrorMessage,
  };
}
