import React, { useCallback, useEffect, useReducer, useRef } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import type { Language } from '../../lib/types';
import {
  INITIAL_ASSISTANT_DISPATCH_POLICY_STATE,
  canMutateDispatchPolicy,
  canRetryPendingDispatchPolicyMutation,
  classifyDispatchPolicyMutationError,
  extractDispatchPolicyErrorCode,
  getAssistantDispatchPolicy,
  isDispatchPolicyUnsupportedError,
  resolveDispatchPolicyTransition,
  updateAssistantDispatchPolicy,
  validateUpdateAssistantDispatchPolicyInput,
} from '../../lib/assistantDispatchPolicy';
import {
  assistantDispatchPolicyText,
  describeDispatchPolicyError,
} from '../../lib/assistantDispatchPolicyI18n';
import { cn } from '../../lib/utils';
import { Button } from '../ui';

export type AssistantDispatchPolicyControlProps = {
  userId: string;
  language: Language;
  refreshNonce?: number;
};

type ActiveMutationMode = 'pause' | 'resume' | 'retry';

export function AssistantDispatchPolicyControl({
  userId,
  language,
  refreshNonce = 0,
}: AssistantDispatchPolicyControlProps) {
  const pt = assistantDispatchPolicyText[language];
  const [state, dispatch] = useReducer(
    resolveDispatchPolicyTransition,
    INITIAL_ASSISTANT_DISPATCH_POLICY_STATE,
  );

  const mountedRef = useRef(true);
  const currentUserIdRef = useRef(userId);
  currentUserIdRef.current = userId;
  const reqGenRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prevUserIdRef = useRef<string | null>(null);
  const activeMutationModeRef = useRef<ActiveMutationMode | null>(null);

  const isCurrentRequest = useCallback(
    (gen: number, submitUserId: string, signal: AbortSignal): boolean =>
      mountedRef.current &&
      !signal.aborted &&
      reqGenRef.current === gen &&
      currentUserIdRef.current === submitUserId,
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqGenRef.current += 1;
      activeMutationModeRef.current = null;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
    };
  }, []);

  const loadPolicy = useCallback(
    async (submitUserId: string, options: { resetFirst?: boolean } = {}) => {
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      const gen = ++reqGenRef.current;
      activeMutationModeRef.current = null;

      if (options.resetFirst) {
        dispatch({ type: 'reset' });
      } else {
        dispatch({ type: 'load_started' });
      }

      try {
        const policy = await getAssistantDispatchPolicy(controller.signal);
        if (!isCurrentRequest(gen, submitUserId, controller.signal)) return;
        dispatch({ type: 'load_succeeded', policy });
      } catch (err) {
        if (!isCurrentRequest(gen, submitUserId, controller.signal)) return;
        if (isDispatchPolicyUnsupportedError(err)) {
          dispatch({ type: 'load_unavailable' });
          return;
        }
        dispatch({
          type: 'load_failed',
          code: extractDispatchPolicyErrorCode(err),
          raw: err,
        });
      }
    },
    [isCurrentRequest],
  );

  useEffect(() => {
    const userChanged = prevUserIdRef.current !== null && prevUserIdRef.current !== userId;
    prevUserIdRef.current = userId;
    void loadPolicy(userId, { resetFirst: userChanged });
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [userId, refreshNonce, loadPolicy]);

  const submitMutation = useCallback(
    async (targetPaused: boolean, expectedRevision: number, mode: ActiveMutationMode) => {
      const validationCode = validateUpdateAssistantDispatchPolicyInput({
        paused: targetPaused,
        expectedRevision,
      });
      if (validationCode) {
        dispatch({
          type: 'mutation_rejected',
          code: validationCode,
          raw: validationCode,
        });
        return;
      }

      const submitUserId = currentUserIdRef.current;
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      const gen = ++reqGenRef.current;
      activeMutationModeRef.current = mode;

      dispatch({ type: 'mutation_started' });

      try {
        const updated = await updateAssistantDispatchPolicy(
          { paused: targetPaused, expectedRevision },
          controller.signal,
        );
        if (!isCurrentRequest(gen, submitUserId, controller.signal)) return;
        activeMutationModeRef.current = null;
        dispatch({ type: 'mutation_succeeded', policy: updated });
      } catch (err) {
        if (!isCurrentRequest(gen, submitUserId, controller.signal)) return;
        activeMutationModeRef.current = null;

        const kind = classifyDispatchPolicyMutationError(err);
        const code = extractDispatchPolicyErrorCode(err);

        if (kind === 'unavailable') {
          dispatch({ type: 'mutation_unavailable' });
          return;
        }

        if (kind === 'conflict') {
          dispatch({ type: 'mutation_conflict_refetching' });
          try {
            const latest = await getAssistantDispatchPolicy(controller.signal);
            if (!isCurrentRequest(gen, submitUserId, controller.signal)) return;
            dispatch({
              type: 'mutation_conflict_reconciled',
              code: code ?? 'PROJECT_DISPATCH_POLICY_CHANGED',
              attemptedPaused: targetPaused,
              attemptedRevision: expectedRevision,
              reconciledPolicy: latest,
            });
          } catch (refetchErr) {
            if (!isCurrentRequest(gen, submitUserId, controller.signal)) return;
            if (isDispatchPolicyUnsupportedError(refetchErr)) {
              dispatch({ type: 'load_unavailable' });
              return;
            }
            dispatch({
              type: 'mutation_conflict_refetch_failed',
              code: code ?? 'PROJECT_DISPATCH_POLICY_CHANGED',
              raw: refetchErr,
            });
          }
          return;
        }

        if (kind === 'uncertain') {
          dispatch({
            type: 'mutation_uncertain',
            paused: targetPaused,
            expectedRevision,
            code,
            raw: err,
          });
          return;
        }

        dispatch({
          type: 'mutation_rejected',
          code,
          raw: err,
        });
      }
    },
    [isCurrentRequest],
  );

  const handleRefreshPolicy = () => {
    if (state.loading || state.mutating) return;
    void loadPolicy(currentUserIdRef.current);
  };

  const handleTogglePolicy = () => {
    if (!canMutateDispatchPolicy(state) || !state.policy || activeMutationModeRef.current !== null) {
      return;
    }
    const nextPaused = !state.policy.paused;
    void submitMutation(nextPaused, state.policy.revision, nextPaused ? 'pause' : 'resume');
  };

  const handleRetryPendingMutation = () => {
    if (
      !canRetryPendingDispatchPolicyMutation(state) ||
      !state.pendingRetry ||
      activeMutationModeRef.current !== null
    ) {
      return;
    }
    void submitMutation(state.pendingRetry.paused, state.pendingRetry.expectedRevision, 'retry');
  };

  const canMutate = canMutateDispatchPolicy(state);
  const canRetry = canRetryPendingDispatchPolicyMutation(state);
  const isPaused = Boolean(state.policy?.paused);
  const isRetrying = state.mutating && activeMutationModeRef.current === 'retry';
  const isToggling = state.mutating && activeMutationModeRef.current !== 'retry';

  const statusBadgeText =
    state.status === 'ready' && state.policy
      ? state.policy.paused
        ? pt.statusPaused
        : pt.statusActive
      : state.status === 'unavailable'
        ? pt.statusUnavailable
        : state.status === 'error'
          ? pt.statusError
          : state.loading
            ? pt.statusLoading
            : pt.statusUnknown;

  const statusBadgeClass =
    state.status === 'ready' && state.policy
      ? state.policy.paused
        ? 'asst-badge-warning'
        : 'asst-badge-online'
      : state.status === 'error'
        ? 'asst-badge-error-code'
        : 'asst-badge-neutral';

  const statusDotClass =
    state.status === 'ready' && state.policy
      ? state.policy.paused
        ? 'asst-dot-offline'
        : 'asst-dot-online'
      : 'asst-dot-unknown';

  const toggleButtonLabel = isToggling
    ? isPaused
      ? pt.resumingButton
      : pt.pausingButton
    : isPaused
      ? pt.resumeButton
      : pt.pauseButton;

  return (
    <section
      className={cn(
        'assistant-dispatch-policy shrink-0 border-b border-border px-3 py-2 md:px-4 space-y-1.5 min-w-0',
        state.status === 'ready' && isPaused ? 'asst-policy-strip-paused' : 'bg-card/40',
      )}
      data-testid="assistant-dispatch-policy-control"
      data-policy-status={state.status}
      data-policy-paused={state.policy ? String(state.policy.paused) : ''}
      data-policy-revision={state.policy ? String(state.policy.revision) : ''}
      data-needs-refresh={state.needsRefresh ? 'true' : 'false'}
    >
      {/* Header Row: Title, Status, Policy Revision & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 min-w-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {state.status === 'ready' && isPaused ? (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : state.status === 'ready' ? (
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          ) : state.status === 'unavailable' ? (
            <ShieldOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          ) : state.status === 'error' ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
          ) : (
            <RefreshCw
              className={cn(
                'h-3.5 w-3.5 shrink-0 text-muted-foreground',
                state.loading && 'animate-spin',
              )}
            />
          )}

          <h2 className="text-xs font-semibold tracking-tight text-foreground">
            {pt.sectionTitle}
          </h2>

          <span
            data-testid="assistant-dispatch-policy-status"
            className={cn('asst-badge', statusBadgeClass)}
          >
            <span className={cn('asst-dot', statusDotClass)} />
            <span>{statusBadgeText}</span>
          </span>

          {state.policy !== null && (
            <span
              data-testid="assistant-dispatch-policy-revision"
              className="asst-badge asst-badge-version"
              title={pt.policyRevisionLabel}
            >
              {pt.policyRevisionPrefix} {state.policy.revision}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 gap-1 text-xs text-muted-foreground hover:text-foreground border border-border/80"
            onClick={handleRefreshPolicy}
            disabled={state.loading || state.mutating}
            aria-label={state.loading ? pt.refreshing : pt.refresh}
            title={pt.refresh}
            data-testid="assistant-dispatch-policy-refresh-btn"
          >
            <RefreshCw className={cn('h-3 w-3 shrink-0', state.loading && 'animate-spin')} />
            <span>{state.loading ? pt.refreshing : pt.refresh}</span>
          </Button>

          {state.policy !== null && (
            <Button
              type="button"
              variant={isPaused ? 'primary' : 'secondary'}
              size="sm"
              className="h-7 px-2.5 gap-1.5 text-xs border border-border/80"
              onClick={handleTogglePolicy}
              disabled={!canMutate}
              data-testid="assistant-dispatch-policy-toggle-btn"
            >
              {isToggling ? (
                <RefreshCw className="h-3 w-3 shrink-0 animate-spin" />
              ) : isPaused ? (
                <Play className="h-3 w-3 shrink-0" />
              ) : (
                <Pause className="h-3 w-3 shrink-0" />
              )}
              <span>{toggleButtonLabel}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Explicit Dispatch Scope (always visible on desktop) */}
      <div
        data-testid="assistant-dispatch-policy-scope"
        className="assistant-dispatch-policy-scope text-[11px] leading-snug text-muted-foreground space-y-0.5 min-w-0"
      >
        <p className="break-words">
          <span className="font-medium text-foreground">{pt.scopeSuspendedLabel}:</span>{' '}
          <span>{pt.scopeSuspendedDetail}</span>
        </p>
        <p className="break-words">
          <span className="font-medium text-foreground">{pt.scopeUnaffectedLabel}:</span>{' '}
          <span>{pt.scopeUnaffectedDetail}</span>
        </p>
      </div>

      {/* Unconfirmed Initial Check Hint */}
      {state.status === 'unknown' && (
        <p className="text-[11px] leading-snug text-muted-foreground break-words">
          {pt.unknownDescription}
        </p>
      )}

      {/* Older-Hub Feature-Unavailable Notice */}
      {state.status === 'unavailable' && (
        <div
          role="status"
          data-testid="assistant-dispatch-policy-unavailable"
          className="asst-alert-muted rounded-md px-2.5 py-2 text-xs flex items-start gap-2 min-w-0"
        >
          <ShieldOff className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium text-foreground">{pt.unavailableTitle}</div>
            <p className="text-[11px] leading-relaxed break-words">{pt.unavailableDescription}</p>
          </div>
        </div>
      )}

      {/* Reconciled 409 Conflict Notice (never auto-retries write) */}
      {state.conflictNotice !== null && (
        <div
          role="alert"
          data-testid="assistant-dispatch-policy-conflict"
          data-error-code={state.conflictNotice.code}
          className="asst-alert-amber rounded-md px-2.5 py-2 text-xs flex items-start justify-between gap-2 min-w-0"
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold">{pt.conflictTitle}</span>
                <code className="asst-badge asst-badge-error-code">
                  {state.conflictNotice.code}
                </code>
                <span className="asst-badge asst-badge-version">
                  {pt.policyRevisionPrefix} {state.conflictNotice.reconciledPolicy.revision}
                </span>
                <span
                  className={cn(
                    'asst-badge',
                    state.conflictNotice.reconciledPolicy.paused
                      ? 'asst-badge-warning'
                      : 'asst-badge-online',
                  )}
                >
                  {state.conflictNotice.reconciledPolicy.paused
                    ? pt.statusPaused
                    : pt.statusActive}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed break-words">{pt.conflictDescription}</p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="asst-icon-btn h-6 w-6 shrink-0"
            onClick={() => dispatch({ type: 'dismiss_conflict_notice' })}
            aria-label={pt.dismiss}
            title={pt.dismiss}
            data-testid="assistant-dispatch-policy-conflict-dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {/* Uncertain Transport Outcome Retry Banner */}
      {state.pendingRetry !== null && (
        <div
          role="alert"
          data-testid="assistant-dispatch-policy-uncertain"
          data-error-code={state.error?.kind === 'uncertain' ? state.error.code || '' : ''}
          className="asst-alert-amber rounded-md px-2.5 py-2 text-xs space-y-1.5 min-w-0"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold">{pt.uncertainTitle}</span>
                {state.error?.kind === 'uncertain' && state.error.code && (
                  <code className="asst-badge asst-badge-error-code">{state.error.code}</code>
                )}
              </div>
              <p className="text-[11px] leading-relaxed break-words">{pt.uncertainDescription}</p>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="asst-badge asst-badge-warning">
                  {state.pendingRetry.paused
                    ? pt.pendingTargetPauseLabel
                    : pt.pendingTargetResumeLabel}
                </span>
                <span className="asst-badge asst-badge-version">
                  {pt.expectedRevisionLabel}: {state.pendingRetry.expectedRevision}
                </span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 px-2.5 gap-1.5 text-xs"
              onClick={handleRetryPendingMutation}
              disabled={!canRetry}
              data-testid="assistant-dispatch-policy-retry-btn"
            >
              <RefreshCw className={cn('h-3 w-3 shrink-0', isRetrying && 'animate-spin')} />
              <span>{isRetrying ? pt.retryingMutationButton : pt.retrySameMutationButton}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2.5 gap-1 text-xs border border-border/80"
              onClick={handleRefreshPolicy}
              disabled={state.loading || state.mutating}
            >
              <RefreshCw className={cn('h-3 w-3 shrink-0', state.loading && 'animate-spin')} />
              <span>{state.loading ? pt.refreshing : pt.refresh}</span>
            </Button>
          </div>
        </div>
      )}

      {/* Guarded Load / Rejected / Conflict-Refetch-Failed Error Alert */}
      {state.error && state.error.kind !== 'uncertain' && (
        <div
          role="alert"
          data-testid="assistant-dispatch-policy-error"
          data-error-code={state.error.code || ''}
          className="asst-alert-error rounded-md px-2.5 py-2 text-xs flex items-start gap-2 min-w-0"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">
                {state.error.kind === 'conflict'
                  ? pt.conflictRefetchFailedTitle
                  : state.error.kind === 'load'
                    ? pt.loadErrorTitle
                    : pt.sectionTitle}
              </span>
              {state.error.code && (
                <code className="asst-badge asst-badge-error-code">{state.error.code}</code>
              )}
            </div>
            <p className="text-[11px] leading-relaxed break-words">
              {state.error.kind === 'conflict'
                ? pt.conflictRefetchFailedDescription
                : state.error.kind === 'load' && state.needsRefresh && state.policy !== null
                  ? pt.staleRefreshRequiredNotice
                  : describeDispatchPolicyError(state.error, pt)}
            </p>
            {state.error.kind === 'load' && state.policy === null && (
              <p className="text-[11px] leading-relaxed opacity-90 break-words">
                {pt.loadErrorDescription}
              </p>
            )}
            {state.error.kind === 'load' && state.needsRefresh && state.policy !== null && (
              <p className="text-[11px] leading-relaxed opacity-90 break-words">
                {describeDispatchPolicyError(state.error, pt)}
              </p>
            )}
            {state.error.kind === 'conflict' && (
              <p className="text-[11px] leading-relaxed opacity-90 break-words">
                {describeDispatchPolicyError(state.error.raw, pt)}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
